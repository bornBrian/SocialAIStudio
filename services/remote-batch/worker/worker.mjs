/**
 * Cloudflare Worker: public media delivery and persistent OAuth callbacks.
 *
 * Routes
 *   GET|HEAD /m/<token>                  signed, expiring media
 *   GET      /oauth/<platform>/start     begin an OAuth connection
 *   GET      /oauth/<platform>/callback  exchange the code, seal the tokens
 *   GET      /healthz                    liveness, no secrets
 *
 * Bindings (Free plan, no card)
 *   MEDIA_KV   KV namespace for media objects, key `media:<id>`
 *   VAULT_KV   KV namespace for encrypted OAuth entries, key `vault:entry:<platform>`
 *   OAUTH_STATE_KV  KV namespace for single-use OAuth state (TTL 10 minutes)
 *
 * Media token format is the one the existing publisher already produces:
 *   <id>.<expiresAtMs>.<base64url HMAC-SHA256 of "<id>.<expiresAtMs>">
 *
 * Nothing in this file logs a token, a code, a client secret or a key.
 */

const MEDIA_PREFIX = "media:";
const VAULT_PREFIX = "vault:entry:";
const STATE_PREFIX = "oauth:state:";
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const STATE_TTL_SECONDS = 600;
const ALLOWED_TYPES = ["video/mp4", "video/quicktime", "image/jpeg", "image/png"];
const ALLOWED_PLATFORMS = ["tiktok", "instagram", "youtube"];

const PROVIDERS = {
  tiktok: {
    authorizeUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    scope: "user.info.basic,video.publish,video.upload",
    identityUrl: "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,display_name",
    clientIdKey: "TIKTOK_CLIENT_KEY",
    clientSecretKey: "TIKTOK_CLIENT_SECRET",
  },
  instagram: {
    authorizeUrl: "https://www.facebook.com/v21.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v21.0/oauth/access_token",
    scope: "instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,business_management",
    identityUrl: "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account",
    clientIdKey: "META_APP_ID",
    clientSecretKey: "META_APP_SECRET",
  },
  youtube: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
    identityUrl: "https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true",
    clientIdKey: "YOUTUBE_CLIENT_ID",
    clientSecretKey: "YOUTUBE_CLIENT_SECRET",
  },
};

// ---------- encoding helpers ----------

const encoder = new TextEncoder();

function base64UrlEncodeBytes(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeBytes(value) {
  const normalised = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(String(value));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodeKey(secret) {
  if (!secret) return null;
  try {
    const bytes = fromBase64(String(secret));
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return base64UrlEncodeBytes(new Uint8Array(signature));
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(left, right) {
  const a = String(left);
  const b = String(right);
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

// ---------- AES-256-GCM sealing, compatible with the Node vault ----------

async function sealTokens(keyBytes, payload) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128 }, key, encoder.encode(JSON.stringify(payload))),
  );
  const tag = sealed.slice(sealed.length - 16);
  const ciphertext = sealed.slice(0, sealed.length - 16);
  return {
    iv: toBase64(iv),
    tag: toBase64(tag),
    ciphertext: toBase64(ciphertext),
  };
}

async function fingerprint(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return (await sha256Hex(digest)).slice(0, 12);
}

// ---------- responses ----------

function text(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ---------- media ----------

export function parseMediaToken(token) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) return { error: "malformed", status: 400 };
  const [id, expiryRaw, signature] = parts;
  const expiresAt = Number(expiryRaw);
  if (!id || !Number.isFinite(expiresAt)) return { error: "malformed", status: 400 };
  return { id, expiresAt, signature };
}

export async function verifyMediaToken(token, keyBytes, nowMs = Date.now()) {
  const parsed = parseMediaToken(token);
  if (parsed.error) return parsed;

  const expected = await hmac(keyBytes, `${parsed.id}.${parsed.expiresAt}`);
  if (!safeEqual(parsed.signature, expected)) return { error: "signature", status: 403 };
  if (parsed.expiresAt <= nowMs) return { error: "expired", status: 410 };
  return { id: parsed.id, expiresAt: parsed.expiresAt };
}

async function serveMedia(request, env, token) {
  const keyBytes = decodeKey(env.MEDIA_SIGNING_KEY);
  if (!keyBytes) return text("Media signing key is not configured.\n", 503);

  const verified = await verifyMediaToken(token, keyBytes);
  if (verified.error === "malformed") return text("Malformed media token.\n", 400);
  if (verified.error === "signature") return text("Invalid media signature.\n", 403);
  if (verified.error === "expired") return text("This media link expired.\n", 410);

  const stored = await env.MEDIA_KV.getWithMetadata(`${MEDIA_PREFIX}${verified.id}`, { type: "arrayBuffer" });
  if (!stored || !stored.value) return text("Media not found.\n", 404);

  const bytes = stored.value;
  const metadata = stored.metadata ?? {};
  if (bytes.byteLength > MAX_MEDIA_BYTES) return text("Media exceeds the 25 MiB limit.\n", 413);
  if (Number(metadata.bytes) && Number(metadata.bytes) !== bytes.byteLength) {
    return text("Media size does not match its record.\n", 409);
  }
  if (metadata.sha256) {
    const digest = await sha256Hex(bytes);
    if (!safeEqual(digest, metadata.sha256)) return text("Media integrity check failed.\n", 409);
  }

  const contentType = ALLOWED_TYPES.includes(metadata.contentType) ? metadata.contentType : "video/mp4";
  const remaining = Math.max(60, Math.floor((verified.expiresAt - Date.now()) / 1000));

  return new Response(request.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": `private, max-age=${remaining}`,
      ETag: metadata.sha256 ? `"${metadata.sha256}"` : `"${verified.id}"`,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// ---------- OAuth ----------

function redirectUri(env, platform) {
  const origin = String(env.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
  return `${origin}/oauth/${platform}/callback`;
}

function providerCredentials(env, provider) {
  return {
    clientId: String(env[provider.clientIdKey] ?? ""),
    clientSecret: String(env[provider.clientSecretKey] ?? ""),
  };
}

async function startOAuth(request, env, platform) {
  if (!ALLOWED_PLATFORMS.includes(platform)) return text("Unknown platform.\n", 404);
  const provider = PROVIDERS[platform];
  const credentials = providerCredentials(env, provider);
  if (!credentials.clientId) return text("This platform is not configured on the server.\n", 503);

  const state = base64UrlEncodeBytes(crypto.getRandomValues(new Uint8Array(32)));
  const nowMs = Date.now();
  await env.OAUTH_STATE_KV.put(
    `${STATE_PREFIX}${state}`,
    JSON.stringify({ platform, redirectUri: redirectUri(env, platform), createdAt: nowMs, expiresAt: nowMs + STATE_TTL_SECONDS * 1000 }),
    { expirationTtl: STATE_TTL_SECONDS },
  );

  const url = new URL(provider.authorizeUrl);
  if (platform === "tiktok") {
    url.searchParams.set("client_key", credentials.clientId);
    url.searchParams.set("scope", provider.scope);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri(env, platform));
    url.searchParams.set("state", state);
  } else if (platform === "instagram") {
    url.searchParams.set("client_id", credentials.clientId);
    url.searchParams.set("redirect_uri", redirectUri(env, platform));
    url.searchParams.set("scope", provider.scope);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("state", state);
  } else {
    url.searchParams.set("client_id", credentials.clientId);
    url.searchParams.set("redirect_uri", redirectUri(env, platform));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", provider.scope);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", state);
  }

  return new Response(null, { status: 302, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

async function exchangeCode(env, platform, provider, credentials, code, redirect) {
  const body = new URLSearchParams({
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirect,
  });
  if (platform === "tiktok") {
    body.set("client_key", credentials.clientId);
    body.delete("client_id");
  }

  const response = await fetch(provider.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) return { error: `Token exchange failed with status ${response.status}.` };

  const container = payload.data ?? payload;
  const accessToken = container.access_token;
  if (typeof accessToken !== "string" || accessToken.length < 10) {
    return { error: "The provider returned no access token." };
  }

  return {
    accessToken,
    refreshToken: typeof container.refresh_token === "string" ? container.refresh_token : null,
    tokenType: container.token_type ?? "bearer",
    scope: container.scope ?? null,
    expiresIn: Number(container.expires_in) || Number(container.expires_in_seconds) || null,
  };
}

async function readIdentity(env, platform, provider, accessToken) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const response = await fetch(provider.identityUrl, { headers });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) return { error: `Identity check failed with status ${response.status}.` };

  if (platform === "tiktok") {
    const user = payload.data?.user ?? null;
    if (!user?.open_id) return { error: "TikTok returned no account id." };
    return { accountId: user.open_id, accountLabel: user.display_name ?? null };
  }
  if (platform === "instagram") {
    const pages = Array.isArray(payload.data) ? payload.data : [];
    const page = pages.find((entry) => entry?.instagram_business_account?.id) ?? pages[0] ?? null;
    if (!page?.id) return { error: "No Facebook Page with an Instagram business account was found." };
    return {
      accountId: page.instagram_business_account?.id ?? page.id,
      accountLabel: page.name ?? null,
    };
  }
  const channel = Array.isArray(payload.items) ? payload.items[0] : null;
  if (!channel?.id) return { error: "No YouTube channel is linked to this account." };
  return { accountId: channel.id, accountLabel: channel.snippet?.title ?? null };
}

async function finishOAuth(request, env, platform, url) {
  if (!ALLOWED_PLATFORMS.includes(platform)) return text("Unknown platform.\n", 404);
  const provider = PROVIDERS[platform];
  const credentials = providerCredentials(env, provider);
  if (!credentials.clientId || !credentials.clientSecret) return text("This platform is not configured on the server.\n", 503);

  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");

  if (error) return text(`The provider returned an error: ${String(error).slice(0, 80)}.\n`, 400);
  if (!state || !code) return text("The callback is missing a state or a code.\n", 400);

  const record = await env.OAUTH_STATE_KV.get(`${STATE_PREFIX}${state}`, { type: "json" });
  await env.OAUTH_STATE_KV.delete(`${STATE_PREFIX}${state}`);

  if (!record) return text("This connection link is unknown or was already used.\n", 400);
  if (record.platform !== platform) return text("The state does not match the platform.\n", 400);
  if (Number(record.expiresAt) <= Date.now()) return text("This connection link expired. Start again.\n", 410);
  if (String(record.redirectUri) !== redirectUri(env, platform)) return text("The redirect URI does not match.\n", 400);

  const tokens = await exchangeCode(env, platform, provider, credentials, code, record.redirectUri);
  if (tokens.error) return text(`${tokens.error}\n`, 502);

  const identity = await readIdentity(env, platform, provider, tokens.accessToken);
  if (identity.error) return text(`${identity.error} No token was stored.\n`, 502);

  const keyBytes = decodeKey(env.OAUTH_VAULT_KEY);
  if (!keyBytes) return text("The vault key is not configured. No token was stored.\n", 503);

  const nowMs = Date.now();
  const obtainedAt = new Date(nowMs).toISOString();
  const expiresAt = tokens.expiresIn ? new Date(nowMs + tokens.expiresIn * 1000).toISOString() : null;
  const sealed = await sealTokens(keyBytes, {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenType: tokens.tokenType,
    scopes: tokens.scope ? String(tokens.scope).split(/[,\s]+/).filter(Boolean) : [],
    accountId: identity.accountId,
    accountLabel: identity.accountLabel,
    obtainedAt,
    expiresAt,
  });

  const entry = {
    schemaVersion: 2,
    platform,
    algorithm: "aes-256-gcm",
    ...sealed,
    fingerprint: await fingerprint(tokens.accessToken),
    refreshFingerprint: tokens.refreshToken ? await fingerprint(tokens.refreshToken) : null,
    expiresAt,
    scopes: tokens.scope ? String(tokens.scope).split(/[,\s]+/).filter(Boolean) : [],
    accountId: identity.accountId,
    accountLabel: identity.accountLabel,
    obtainedAt,
    updatedAt: obtainedAt,
    versions: 1,
    source: "worker-callback",
  };

  await env.VAULT_KV.put(`${VAULT_PREFIX}${platform}`, JSON.stringify(entry));
  await env.VAULT_KV.put(
    `vault:status:${platform}`,
    JSON.stringify({
      platform,
      status: "connected",
      reason: null,
      checkedAt: obtainedAt,
      fingerprint: entry.fingerprint,
      accountId: entry.accountId,
    }),
  );

  return html(
    `<!doctype html><html><head><meta charset="utf-8"><title>Connected</title></head><body>
<h1>${platform} connected</h1>
<p>Account: ${String(identity.accountLabel ?? identity.accountId).replace(/[<>&]/g, "")}</p>
<p>Tokens are stored encrypted. You can close this page.</p>
</body></html>`,
  );
}

async function oauthStatus(env, platform) {
  if (!ALLOWED_PLATFORMS.includes(platform)) return json({ error: "Unknown platform." }, 404);
  const raw = await env.VAULT_KV.get(`${VAULT_PREFIX}${platform}`, { type: "json" });
  if (!raw) return json({ platform, configured: false, status: "missing" });
  const expiresAt = raw.expiresAt ? new Date(raw.expiresAt).getTime() : null;
  return json({
    platform,
    configured: true,
    status: "connected",
    accountId: raw.accountId ?? null,
    accountLabel: raw.accountLabel ?? null,
    fingerprint: raw.fingerprint ?? null,
    expiresAt: raw.expiresAt ?? null,
    expired: expiresAt != null ? expiresAt <= Date.now() : null,
  });
}

// ---------- router ----------

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/healthz") return json({ ok: true, service: "studio-media", time: new Date().toISOString() });

  const media = path.match(/^\/m\/(.+)$/);
  if (media) {
    if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed.\n", 405);
    return serveMedia(request, env, decodeURIComponent(media[1]));
  }

  const oauth = path.match(/^\/oauth\/([a-z]+)\/(start|callback|status)$/);
  if (oauth) {
    const [, platform, step] = oauth;
    if (step === "start") return startOAuth(request, env, platform);
    if (step === "callback") return finishOAuth(request, env, platform, url);
    return oauthStatus(env, platform);
  }

  return text("Not found.\n", 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
