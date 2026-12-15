/**
 * OAuth 2.0 authorization-code service for TikTok, Meta and Google.
 *
 * Security properties:
 * - a random, single-use, ten-minute state value protects every callback;
 * - PKCE is used where the provider supports it (Google);
 * - the redirect URI is taken verbatim from the environment and must match
 *   the configured callback path exactly;
 * - tokens are encrypted by the local vault before they are written;
 * - provider errors and status responses are redacted;
 * - no token, code or client secret is logged or returned by an HTTP route.
 */
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";

import { adapterFor, CREDENTIAL_ENV, PLATFORM_IDS } from "./platforms.mjs";
import { PlatformApiError, request, safeMessage } from "./http.mjs";
import { createTikTokClient } from "./tiktok.mjs";
import { createInstagramClient } from "./instagram.mjs";
import { createYouTubeClient } from "./youtube.mjs";
import { readJsonFile, writeJsonAtomic } from "./store-utils.mjs";

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_STATES = 12;
const EVENTS = "oauth-events.json";
const STATES = "oauth-states.json";

function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

export function pkceChallenge(verifier) {
  return base64url(createHash("sha256").update(verifier).digest());
}

function isLoopback(hostname) {
  return hostname === "127.0.0.1" || hostname === "::1" || hostname === "localhost";
}

/**
 * A redirect URI must be an absolute HTTPS URL (HTTP is accepted only on
 * loopback), with no fragment or query, and its path must be the adapter's
 * documented callback path.
 */
export function validateRedirectUri(platform, value) {
  const adapter = adapterFor(platform);
  if (!adapter) return { error: `Unknown platform "${platform}".` };
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    return { error: `${platform} redirect URI is not a valid absolute URL.` };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    return { error: `${platform} redirect URI must use HTTPS, except on loopback.` };
  }
  if (url.hash || url.search) return { error: `${platform} redirect URI must not contain a query or fragment.` };
  if (url.pathname !== adapter.auth.redirectPath) {
    return { error: `${platform} redirect URI path must be exactly ${adapter.auth.redirectPath}.` };
  }
  return { redirectUri: url.toString() };
}

export function readProviderConfig(platform, env = process.env) {
  const adapter = adapterFor(platform);
  const names = CREDENTIAL_ENV[platform];
  if (!adapter || !names) return { error: `Unknown platform "${platform}".` };

  const clientId = String(env?.[names.clientId] ?? "").trim();
  const clientSecret = String(env?.[names.clientSecret] ?? "").trim();
  const rawRedirect = String(env?.[names.redirectUri] ?? "").trim();
  const missing = [
    [names.clientId, clientId],
    [names.clientSecret, clientSecret],
    [names.redirectUri, rawRedirect],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length) return { missing, configured: false };

  const redirect = validateRedirectUri(platform, rawRedirect);
  if (redirect.error) return { error: redirect.error, configured: false };

  return {
    configured: true,
    platform,
    adapter,
    clientId,
    clientSecret,
    redirectUri: redirect.redirectUri,
    scopes: [...adapter.auth.scopes],
  };
}

function securityHeaders() {
  return { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" };
}

function tokenRequest(platform, fields, fetchImpl) {
  return request(adapterFor(platform).api.tokenUrl, {
    method: "POST",
    headers: securityHeaders(),
    body: new URLSearchParams(fields).toString(),
    fetchImpl,
    platform,
  });
}

function normalizeToken(payload, platform, config) {
  const accessToken = payload?.access_token;
  if (!accessToken || typeof accessToken !== "string") {
    throw new PlatformApiError("The authorization server did not return an access token.", {
      platform,
      code: "missing_access_token",
      details: { keys: Object.keys(payload ?? {}).slice(0, 12) },
    });
  }

  const expiresIn = Number(payload.expires_in);
  const now = Date.now();
  const granted = String(payload.scope ?? "")
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const expected = config.scopes;
  const missingScopes = granted.length ? expected.filter((scope) => !granted.includes(scope)) : [];

  return {
    accessToken,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
    tokenType: payload.token_type ?? "Bearer",
    scopes: granted.length ? granted : [...expected],
    scopesVerified: granted.length > 0,
    missingScopes,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now + expiresIn * 1000).toISOString() : null,
    rawAccountId: payload.open_id ? String(payload.open_id) : null,
  };
}

async function verifyAccount(platform, accessToken, fetchImpl) {
  if (platform === "tiktok") {
    const account = await createTikTokClient({ accessToken, fetchImpl }).getAccount();
    if (!account.accountId) throw new PlatformApiError("TikTok did not return an account id.", { platform, code: "missing_account" });
    return account;
  }
  if (platform === "instagram") {
    const account = await createInstagramClient({ accessToken, fetchImpl }).getProfessionalAccount();
    if (!account.accountId) throw new PlatformApiError("Instagram did not return a professional account id.", { platform, code: "missing_account" });
    return account;
  }
  const channel = await createYouTubeClient({ accessToken, fetchImpl }).getChannel();
  if (!channel.accountId) throw new PlatformApiError("YouTube did not return a channel id.", { platform, code: "missing_account" });
  return channel;
}

async function revokeRemote(platform, token, config, fetchImpl) {
  if (platform === "tiktok") {
    await tokenRequest(
      platform,
      {
        client_key: config.clientId,
        client_secret: config.clientSecret,
        token,
      },
      fetchImpl,
    );
    return { revoked: true };
  }

  if (platform === "instagram") {
    await request(`https://graph.facebook.com/v27.0/me/permissions?access_token=${encodeURIComponent(token)}`, {
      method: "DELETE",
      fetchImpl,
      platform,
    });
    return { revoked: true };
  }

  await request(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "",
    fetchImpl,
    platform,
  });
  return { revoked: true };
}

export function createOAuthService({ directory, vault, env = process.env, fetchImpl = globalThis.fetch, now = () => new Date(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  if (!directory) throw new Error("createOAuthService requires a directory.");
  if (!vault) throw new Error("createOAuthService requires the token vault.");

  const stateFile = path.join(directory, STATES);
  const eventsFile = path.join(directory, EVENTS);
  let stateCache = null;
  let eventCache = null;
  const refreshing = new Map();

  async function loadStates() {
    if (stateCache) return stateCache;
    const parsed = await readJsonFile(stateFile, null);
    stateCache = { entries: Array.isArray(parsed?.entries) ? parsed.entries : [] };
    return stateCache;
  }

  async function saveStates() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => {});
    await writeJsonAtomic(stateFile, stateCache);
    await chmod(stateFile, 0o600).catch(() => {});
  }

  async function loadEvents() {
    if (eventCache) return eventCache;
    const parsed = await readJsonFile(eventsFile, null);
    eventCache = { events: Array.isArray(parsed?.events) ? parsed.events : [] };
    return eventCache;
  }

  async function record(type, fields = {}) {
    await loadEvents();
    eventCache.events.unshift({
      type,
      at: now().toISOString(),
      ...fields,
    });
    if (eventCache.events.length > 100) eventCache.events.length = 100;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => {});
    await writeJsonAtomic(eventsFile, eventCache);
    await chmod(eventsFile, 0o600).catch(() => {});
  }

  async function lastFailure(platform) {
    const events = await loadEvents();
    return events.events.find((event) => event.platform === platform && event.type === "connection_failed") ?? null;
  }

  async function publicStatus(platform) {
    const config = readProviderConfig(platform, env);
    const token = await vault.status(platform);
    const states = await loadStates();
    const pending = states.entries.find((entry) => entry.platform === platform && new Date(entry.expiresAt).getTime() > now().getTime());
    const failure = await lastFailure(platform);

    let state = "disconnected";
    if (token.configured && token.expired === true) state = "expired";
    else if (token.configured) state = "connected";
    else if (pending) state = "pending";
    else if (failure && (!token.updatedAt || failure.at > token.updatedAt)) state = "failed";

    return {
      platform,
      label: adapterFor(platform)?.label ?? platform,
      configured: config.configured === true,
      missing: config.missing ?? [],
      configError: config.error ?? null,
      state,
      token: {
        configured: token.configured,
        fingerprint: token.fingerprint,
        accountId: token.accountId ?? null,
        scopes: token.scopes ?? [],
        expiresAt: token.expiresAt ?? null,
        expired: token.expired ?? null,
        updatedAt: token.updatedAt ?? null,
      },
      pendingAuthorizationExpiresAt: pending?.expiresAt ?? null,
      lastFailure: failure ? { at: failure.at, code: failure.code ?? null, message: failure.message ?? null } : null,
      redirectPath: adapterFor(platform)?.auth.redirectPath ?? null,
      scopes: adapterFor(platform)?.auth.scopes ?? [],
    };
  }

  return {
    vault,

    async statuses() {
      return Promise.all(PLATFORM_IDS.map((platform) => publicStatus(platform)));
    },

    async status(platform) {
      if (!PLATFORM_IDS.includes(platform)) return { error: `Unknown platform "${platform}".`, status: 400 };
      return publicStatus(platform);
    },

    async start(platform) {
      if (!PLATFORM_IDS.includes(platform)) return { error: `Unknown platform "${platform}".`, status: 400 };
      const config = readProviderConfig(platform, env);
      if (config.error) return { error: config.error, status: 409 };
      if (!config.configured) {
        return {
          error: `${platform} is not configured. Set ${config.missing.join(", ")}.`,
          missing: config.missing,
          status: 409,
        };
      }

      await loadStates();
      stateCache.entries = stateCache.entries.filter((entry) => new Date(entry.expiresAt).getTime() > now().getTime());

      const state = base64url(randomBytes(32));
      const verifier = base64url(randomBytes(48));
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + STATE_TTL_MS).toISOString();

      stateCache.entries.unshift({
        state,
        platform,
        redirectUri: config.redirectUri,
        verifier,
        createdAt: createdAt.toISOString(),
        expiresAt,
      });
      if (stateCache.entries.length > MAX_STATES) stateCache.entries.length = MAX_STATES;
      await saveStates();

      const params = new URLSearchParams({
        response_type: "code",
        redirect_uri: config.redirectUri,
        state,
      });

      if (platform === "tiktok") {
        params.set("client_key", config.clientId);
        params.set("scope", config.scopes.join(","));
      } else {
        params.set("client_id", config.clientId);
        params.set("scope", platform === "youtube" ? config.scopes.join(" ") : config.scopes.join(","));
      }

      if (config.adapter.auth.pkce) {
        params.set("code_challenge", pkceChallenge(verifier));
        params.set("code_challenge_method", "S256");
      }
      if (platform === "youtube") {
        params.set("access_type", "offline");
        params.set("prompt", "consent");
        params.set("include_granted_scopes", "true");
      }

      await record("authorization_started", { platform, expiresAt });

      return {
        platform,
        authorizeUrl: `${config.adapter.api.authorizationUrl}?${params}`,
        expiresAt,
        redirectUri: config.redirectUri,
        note: "Open the provider page and approve the listed scopes. No token exists until the callback succeeds.",
      };
    },

    /**
     * Consumes the state before any network call. A replayed, unknown,
     * expired or wrong-platform state never reaches the token endpoint.
     */
    async handleCallback(platform, query = {}) {
      if (!PLATFORM_IDS.includes(platform)) return { error: "Unknown callback platform.", status: 404 };
      await loadStates();

      const suppliedState = String(query.state ?? "");
      const index = stateCache.entries.findIndex((entry) => entry.state === suppliedState);
      if (index === -1) {
        await record("connection_failed", { platform, code: "invalid_state", message: "OAuth state was unknown or already used." });
        return { error: "OAuth state is invalid or was already used.", status: 400, code: "invalid_state" };
      }

      const [entry] = stateCache.entries.splice(index, 1);
      await saveStates();

      if (new Date(entry.expiresAt).getTime() <= now().getTime()) {
        await record("connection_failed", { platform, code: "expired_state", message: "OAuth state expired." });
        return { error: "OAuth state expired. Start the connection again.", status: 400, code: "expired_state" };
      }
      if (entry.platform !== platform) {
        await record("connection_failed", { platform, code: "state_platform_mismatch", message: "OAuth state belonged to another platform." });
        return { error: "OAuth state does not belong to this platform.", status: 400, code: "state_platform_mismatch" };
      }
      if (query.error) {
        const code = safeMessage(query.error, 80);
        const message = safeMessage(query.error_description ?? "The provider refused the authorization.", 300);
        await record("connection_failed", { platform, code, message });
        return { error: message, status: 400, code };
      }
      if (!query.code) {
        await record("connection_failed", { platform, code: "missing_code", message: "The callback did not include an authorization code." });
        return { error: "The callback did not include an authorization code.", status: 400, code: "missing_code" };
      }

      const config = readProviderConfig(platform, env);
      if (!config.configured) {
        await record("connection_failed", { platform, code: "not_configured", message: "Credentials are missing at callback time." });
        return { error: "The platform credentials are no longer configured.", status: 409, code: "not_configured" };
      }
      if (entry.redirectUri !== config.redirectUri) {
        await record("connection_failed", { platform, code: "redirect_mismatch", message: "Stored redirect URI differs from the configured value." });
        return { error: "The redirect URI changed during authorization.", status: 400, code: "redirect_mismatch" };
      }

      try {
        const fields = {
          grant_type: "authorization_code",
          code: String(query.code),
          redirect_uri: entry.redirectUri,
        };

        if (platform === "tiktok") {
          fields.client_key = config.clientId;
          fields.client_secret = config.clientSecret;
        } else {
          fields.client_id = config.clientId;
          fields.client_secret = config.clientSecret;
        }
        if (config.adapter.auth.pkce) fields.code_verifier = entry.verifier;

        let result = await tokenRequest(platform, fields, fetchImpl);
        let tokenPayload = result.payload;

        // Meta authorization codes produce a short-lived token. Exchange it
        // for a long-lived token before it is stored.
        if (platform === "instagram" && tokenPayload?.access_token) {
          try {
            const longLived = await tokenRequest(
              platform,
              {
                grant_type: "fb_exchange_token",
                client_id: config.clientId,
                client_secret: config.clientSecret,
                fb_exchange_token: tokenPayload.access_token,
              },
              fetchImpl,
            );
            tokenPayload = { ...tokenPayload, ...longLived.payload };
          } catch (error) {
            // Keep the short-lived token only if the exchange failed, and say so.
            tokenPayload = { ...tokenPayload, long_lived_exchange_failed: true };
          }
        }

        const token = normalizeToken(tokenPayload, platform, config);
        if (token.missingScopes.length > 0) {
          throw new PlatformApiError(`The authorization is missing required scopes: ${token.missingScopes.join(", ")}`, {
            platform,
            code: "missing_scopes",
          });
        }

        const account = await verifyAccount(platform, token.accessToken, fetchImpl);
        const stored = await vault.put(platform, {
          accessToken: token.accessToken,
          refreshToken: token.refreshToken,
          expiresAt: token.expiresAt,
          scopes: token.scopes,
          accountId: account.accountId,
        });
        if (stored.error) throw new PlatformApiError(stored.error, { platform, code: "vault_write_failed" });

        await record("connected", {
          platform,
          accountId: account.accountId,
          tokenFingerprint: stored.fingerprint,
          scopesVerified: token.scopesVerified,
        });

        return {
          ok: true,
          platform,
          account: {
            accountId: account.accountId,
            displayName: account.displayName ?? account.username ?? null,
            pageName: account.pageName ?? null,
          },
          token: {
            fingerprint: stored.fingerprint,
            expiresAt: token.expiresAt,
            scopes: token.scopes,
            scopesVerified: token.scopesVerified,
            longLived: platform === "instagram" ? tokenPayload.long_lived_exchange_failed !== true : null,
          },
          note: "The account was verified and the token is encrypted locally. No content was uploaded.",
        };
      } catch (error) {
        const code = error?.code ?? "oauth_exchange_failed";
        const message = safeMessage(error?.message ?? "Token exchange failed.");
        await record("connection_failed", { platform, code, message });
        return { error: message, status: 502, code };
      }
    },

    async getAccessToken(platform, { forceRefresh = false } = {}) {
      const token = await vault.reveal(platform);
      if (!token) return { error: "No connected account. Start OAuth first.", status: 409, code: "not_connected" };
      if (token.corrupt) return { error: "The stored token could not be decrypted.", status: 500, code: "token_corrupt" };

      const expiresAt = token.expiresAt ? new Date(token.expiresAt).getTime() : null;
      const expiring = expiresAt !== null && expiresAt - now().getTime() < 120_000;
      if (!forceRefresh && !expiring) return { accessToken: token.accessToken, accountId: token.accountId };

      if (refreshing.has(platform)) return refreshing.get(platform);
      const job = (async () => {
        const refreshed = await this.refresh(platform);
        if (refreshed.error) return refreshed;
        const next = await vault.reveal(platform);
        return { accessToken: next.accessToken, accountId: next.accountId };
      })().finally(() => refreshing.delete(platform));
      refreshing.set(platform, job);
      return job;
    },

    async refresh(platform) {
      const token = await vault.reveal(platform);
      if (!token || token.corrupt) return { error: "No usable token to refresh.", status: 409, code: "not_connected" };
      const config = readProviderConfig(platform, env);
      if (!config.configured) return { error: "Platform credentials are missing.", status: 409, code: "not_configured" };

      try {
        const fields = { grant_type: "refresh_token" };
        if (platform === "tiktok") {
          fields.client_key = config.clientId;
          fields.client_secret = config.clientSecret;
          fields.refresh_token = token.refreshToken ?? "";
          if (!token.refreshToken) return { error: "TikTok did not issue a refresh token.", status: 409, code: "no_refresh_token" };
        } else if (platform === "instagram") {
          fields.grant_type = "fb_exchange_token";
          fields.client_id = config.clientId;
          fields.client_secret = config.clientSecret;
          fields.fb_exchange_token = token.accessToken;
        } else {
          fields.client_id = config.clientId;
          fields.client_secret = config.clientSecret;
          fields.refresh_token = token.refreshToken ?? "";
          if (!token.refreshToken) return { error: "Google did not issue a refresh token.", status: 409, code: "no_refresh_token" };
        }

        const result = await tokenRequest(platform, fields, fetchImpl);
        const next = normalizeToken(result.payload, platform, config);
        const stored = await vault.put(platform, {
          accessToken: next.accessToken,
          refreshToken: next.refreshToken ?? token.refreshToken ?? null,
          expiresAt: next.expiresAt,
          scopes: next.scopes.length ? next.scopes : token.scopes,
          accountId: token.accountId,
        });
        if (stored.error) return { error: stored.error, status: 500, code: "vault_write_failed" };
        await record("token_refreshed", { platform, tokenFingerprint: stored.fingerprint });
        return { refreshed: true, platform, fingerprint: stored.fingerprint, expiresAt: next.expiresAt };
      } catch (error) {
        await record("connection_failed", { platform, code: error?.code ?? "refresh_failed", message: "Token refresh failed." });
        return { error: safeMessage(error?.message ?? "Token refresh failed."), status: 502, code: error?.code ?? "refresh_failed" };
      }
    },

    /**
     * Revokes at the provider when supported, then always removes the local
     * token. A failed remote revocation is reported, not hidden.
     */
    async disconnect(platform) {
      if (!PLATFORM_IDS.includes(platform)) return { error: `Unknown platform "${platform}".`, status: 400 };
      const token = await vault.reveal(platform);
      if (!token) {
        await vault.remove(platform);
        return { disconnected: true, revoked: false, note: "No local token was stored." };
      }

      let revoked = false;
      let warning = null;
      const config = readProviderConfig(platform, env);
      if (config.configured && token.accessToken) {
        try {
          await revokeRemote(platform, token.accessToken, config, fetchImpl);
          revoked = true;
        } catch (error) {
          warning = `The provider did not confirm revocation: ${safeMessage(error?.message ?? "remote revoke failed")}. The local token was deleted.`;
        }
      } else {
        warning = "Credentials are not configured, so remote revocation could not be attempted. The local token was deleted.";
      }

      await vault.remove(platform);
      await record("disconnected", { platform, revoked });
      return { disconnected: true, revoked, warning, platform };
    },

    async events(platform = null) {
      const events = await loadEvents();
      return events.events.filter((event) => !platform || event.platform === platform).slice(0, 50);
    },
  };
}

/** Constant-time comparison for callbacks that compare an opaque value. */
export function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  return a.length === b.length && timingSafeEqual(a, b);
}
