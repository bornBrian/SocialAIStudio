import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac, randomBytes } from "node:crypto";

import { handleRequest, verifyMediaToken, parseMediaToken } from "../worker/worker.mjs";

const KEY = randomBytes(32);
const KEY_B64 = KEY.toString("base64");

function createKv() {
  const store = new Map();
  return {
    store,
    async put(key, value, options = {}) {
      store.set(key, { value, options });
    },
    async get(key, options = {}) {
      const entry = store.get(key);
      if (!entry) return null;
      if (options.type === "json") return typeof entry.value === "string" ? JSON.parse(entry.value) : entry.value;
      return entry.value;
    },
    async delete(key) {
      store.delete(key);
    },
    async getWithMetadata(key) {
      const entry = store.get(key);
      if (!entry) return { value: null, metadata: null };
      return { value: entry.value, metadata: entry.options.metadata ?? null };
    },
  };
}

function tokenFor(id, expiresAt) {
  const signature = createHmac("sha256", KEY).update(`${id}.${expiresAt}`).digest("base64url");
  return `${id}.${expiresAt}.${signature}`;
}

function mediaEnv(overrides = {}) {
  return {
    MEDIA_SIGNING_KEY: KEY_B64,
    MEDIA_KV: createKv(),
    VAULT_KV: createKv(),
    OAUTH_STATE_KV: createKv(),
    PUBLIC_ORIGIN: "https://studio.example",
    ...overrides,
  };
}

function storeMedia(env, { id = "media-1", expiresAt, bytes, contentType = "video/mp4" }) {
  env.MEDIA_KV.store.set(`media:${id}`, {
    value: bytes,
    options: {
      metadata: {
        bytes: bytes.byteLength,
        contentType,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    },
  });
  return tokenFor(id, expiresAt);
}

const future = () => Date.now() + 3_600_000;

test("a malformed token is rejected", () => {
  assert.equal(parseMediaToken("nope").error, "malformed");
  assert.equal(parseMediaToken("a.b.c.d").error, "malformed");
});

test("a valid token serves the video with integrity headers", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("fake-mp4-bytes");
  const expiresAt = future();
  const token = storeMedia(env, { expiresAt, bytes });

  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "video/mp4");
  assert.equal(response.headers.get("Content-Length"), String(bytes.byteLength));
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(response.headers.get("Cache-Control"), /private, max-age=/);
  assert.equal(Buffer.from(await response.arrayBuffer()).toString(), "fake-mp4-bytes");

  const verified = await verifyMediaToken(token, KEY);
  assert.equal(verified.id, "media-1");
});

test("HEAD returns the same headers without a body", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("head-test");
  const token = storeMedia(env, { expiresAt: future(), bytes });

  const response = await handleRequest(new Request(`https://media.example/m/${token}`, { method: "HEAD" }), env);
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
});

test("an expired token returns 410", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("old");
  const token = storeMedia(env, { expiresAt: Date.now() - 1000, bytes });

  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 410);
});

test("a tampered signature returns 403", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("tampered");
  const expiresAt = future();
  storeMedia(env, { expiresAt, bytes });
  const [id, expiry, signature] = tokenFor("media-1", expiresAt).split(".");
  // Flip the first signature character, so the change is always a real change.
  const tampered = `${id}.${expiry}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  const token = tampered;

  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 403);
});

test("a size mismatch returns 409", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("size-test");
  const expiresAt = future();
  const token = storeMedia(env, { expiresAt, bytes });
  env.MEDIA_KV.store.get("media:media-1").options.metadata.bytes = bytes.byteLength + 1;

  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 409);
});

test("a hash mismatch returns 409", async () => {
  const env = mediaEnv();
  const bytes = Buffer.from("hash-test");
  const expiresAt = future();
  const token = storeMedia(env, { expiresAt, bytes });
  env.MEDIA_KV.store.get("media:media-1").options.metadata.sha256 = "0".repeat(64);

  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 409);
});

test("a missing object returns 404", async () => {
  const env = mediaEnv();
  const token = tokenFor("media-absent", future());
  const response = await handleRequest(new Request(`https://media.example/m/${token}`), env);
  assert.equal(response.status, 404);
});

test("a POST to a media route is refused", async () => {
  const env = mediaEnv();
  const response = await handleRequest(new Request(`https://media.example/m/${tokenFor("x", future())}`, { method: "POST" }), env);
  assert.equal(response.status, 405);
});

test("health and unknown routes behave", async () => {
  const env = mediaEnv();
  const health = await handleRequest(new Request("https://media.example/healthz"), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const missing = await handleRequest(new Request("https://media.example/nope"), env);
  assert.equal(missing.status, 404);
});

test("the OAuth start route creates single-use state and a valid redirect", async () => {
  const env = mediaEnv({ META_APP_ID: "app-id", META_APP_SECRET: "app-secret" });

  const response = await handleRequest(new Request("https://media.example/oauth/instagram/start"), env);
  assert.equal(response.status, 302);

  const location = new URL(response.headers.get("Location"));
  const state = location.searchParams.get("state");
  assert.ok(state);
  assert.equal(location.searchParams.get("redirect_uri"), "https://studio.example/oauth/instagram/callback");
  assert.ok(location.searchParams.get("scope").includes("instagram_content_publish"));
  assert.ok(env.OAUTH_STATE_KV.store.has(`oauth:state:${state}`));
});

test("an unknown platform is refused", async () => {
  const env = mediaEnv();
  const response = await handleRequest(new Request("https://media.example/oauth/myspace/start"), env);
  assert.equal(response.status, 404);
});

test("a callback without state or code is refused", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback"), env);
  assert.equal(response.status, 400);
});

test("an unknown or already used state is refused", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback?state=abc&code=xyz"), env);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /unknown or was already used/);
});

test("a state from another platform is refused", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  await env.OAUTH_STATE_KV.put(
    "oauth:state:state-1",
    JSON.stringify({ platform: "tiktok", redirectUri: "https://studio.example/oauth/instagram/callback", expiresAt: Date.now() + 60_000 }),
  );

  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback?state=state-1&code=xyz"), env);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /does not match the platform/);
});

test("an expired state is refused", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  await env.OAUTH_STATE_KV.put(
    "oauth:state:state-2",
    JSON.stringify({ platform: "instagram", redirectUri: "https://studio.example/oauth/instagram/callback", expiresAt: Date.now() - 1000 }),
  );

  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback?state=state-2&code=xyz"), env);
  assert.equal(response.status, 410);
});

test("a redirect URI mismatch is refused before any token exchange", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  await env.OAUTH_STATE_KV.put(
    "oauth:state:state-3",
    JSON.stringify({ platform: "instagram", redirectUri: "https://evil.example/callback", expiresAt: Date.now() + 60_000 }),
  );

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };

  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback?state=state-3&code=xyz"), env);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /redirect URI does not match/);
  assert.equal(calls, 0);
});

test("a good callback seals the token in the vault and is single use", async () => {
  const env = mediaEnv({ META_APP_ID: "app-id", META_APP_SECRET: "app-secret", OAUTH_VAULT_KEY: KEY_B64 });

  const start = await handleRequest(new Request("https://media.example/oauth/instagram/start"), env);
  const state = new URL(start.headers.get("Location")).searchParams.get("state");

  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth/access_token")) {
      return new Response(JSON.stringify({ access_token: "instagram-access-token-value", token_type: "bearer", expires_in: 3600 }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ data: [{ id: "page-1", name: "ClearSkin Page", instagram_business_account: { id: "ig-42" } }] }),
      { status: 200 },
    );
  };

  const response = await handleRequest(
    new Request(`https://media.example/oauth/instagram/callback?state=${state}&code=auth-code-1`),
    env,
  );

  assert.equal(response.status, 200);
  assert.match(await response.text(), /instagram connected/);

  const stored = env.VAULT_KV.store.get("vault:entry:instagram");
  assert.ok(stored, "the encrypted entry must exist");
  assert.ok(!stored.value.includes("instagram-access-token-value"), "the token must not be stored in clear text");

  const entry = JSON.parse(stored.value);
  assert.equal(entry.accountId, "ig-42");
  assert.equal(entry.schemaVersion, 2);
  assert.ok(entry.iv && entry.tag && entry.ciphertext);
  assert.ok(!("accessToken" in entry));

  const replay = await handleRequest(
    new Request(`https://media.example/oauth/instagram/callback?state=${state}&code=auth-code-1`),
    env,
  );
  assert.equal(replay.status, 400, "the state must be single use");
});

test("a failed identity check stores no token", async () => {
  const env = mediaEnv({ META_APP_ID: "app-id", META_APP_SECRET: "app-secret", OAUTH_VAULT_KEY: KEY_B64 });

  const start = await handleRequest(new Request("https://media.example/oauth/instagram/start"), env);
  const state = new URL(start.headers.get("Location")).searchParams.get("state");

  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth/access_token")) {
      return new Response(JSON.stringify({ access_token: "instagram-access-token-value" }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const response = await handleRequest(
    new Request(`https://media.example/oauth/instagram/callback?state=${state}&code=auth-code-2`),
    env,
  );

  assert.equal(response.status, 502);
  assert.equal(env.VAULT_KV.store.has("vault:entry:instagram"), false);
});

test("a provider error is refused without a token exchange attempt", async () => {
  const env = mediaEnv({ META_APP_ID: "id", META_APP_SECRET: "secret" });
  const response = await handleRequest(new Request("https://media.example/oauth/instagram/callback?error=access_denied"), env);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /access_denied/);
});
