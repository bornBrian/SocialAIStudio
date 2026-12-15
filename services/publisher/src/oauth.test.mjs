import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createOAuthService, pkceChallenge, validateRedirectUri } from "./oauth.mjs";
import { createTokenVault } from "./tokens.mjs";
import { emptyResponse, jsonResponse, recordingFetch, tiktokTokenPayload } from "./test-support.mjs";

async function withOAuth(run, { env = {}, routes = [] } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-oauth-"));
  let clock = new Date("2026-12-14T10:00:00.000Z");
  const now = () => new Date(clock);
  const fetchImpl = recordingFetch(routes);
  const vault = createTokenVault({ directory: path.join(directory, "credentials"), now });
  const oauth = createOAuthService({
    directory: path.join(directory, "oauth"),
    vault,
    env,
    now,
    fetchImpl,
    sleep: async () => {},
  });
  try {
    await run({
      directory,
      oauth,
      vault,
      fetchImpl,
      now,
      advance: (ms) => {
        clock = new Date(clock.getTime() + ms);
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const tiktokEnv = {
  TIKTOK_CLIENT_KEY: "client-key",
  TIKTOK_CLIENT_SECRET: "client-secret",
  TIKTOK_REDIRECT_URI: "https://studio.test/oauth/tiktok/callback",
};

const tiktokRoutes = [
  { match: (call) => call.url.includes("/v2/oauth/token/"), respond: () => jsonResponse(tiktokTokenPayload) },
  {
    match: (call) => call.url.includes("/v2/user/info/"),
    respond: () => jsonResponse({ data: { user: { open_id: "open-123", display_name: "Studio" } } }),
  },
];

function stateFrom(url) {
  return new URL(url).searchParams.get("state");
}

test("redirect URI validation requires the exact HTTPS callback path", () => {
  assert.equal(validateRedirectUri("tiktok", "https://studio.test/oauth/tiktok/callback").redirectUri, "https://studio.test/oauth/tiktok/callback");
  assert.ok(validateRedirectUri("tiktok", "http://studio.test/oauth/tiktok/callback").error);
  assert.ok(validateRedirectUri("tiktok", "https://studio.test/oauth/other/callback").error);
  assert.ok(validateRedirectUri("tiktok", "https://studio.test/oauth/tiktok/callback?next=x").error);
  assert.equal(validateRedirectUri("tiktok", "http://127.0.0.1:4317/oauth/tiktok/callback").redirectUri.startsWith("http://127.0.0.1"), true);
});

test("start refuses without credentials and makes no network call", async () => {
  await withOAuth(async ({ oauth, fetchImpl }) => {
    const result = await oauth.start("tiktok");
    assert.equal(result.status, 409);
    assert.deepEqual(result.missing, ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"]);
    assert.equal(fetchImpl.calls.length, 0);
  });
});

test("start creates a single-use state and a TikTok authorization URL", async () => {
  await withOAuth(async ({ oauth }) => {
    const result = await oauth.start("tiktok");
    const url = new URL(result.authorizeUrl);
    assert.equal(url.hostname, "www.tiktok.com");
    assert.equal(url.searchParams.get("client_key"), "client-key");
    assert.equal(url.searchParams.get("redirect_uri"), tiktokEnv.TIKTOK_REDIRECT_URI);
    assert.ok(stateFrom(result.authorizeUrl).length >= 40);
    assert.match(url.searchParams.get("scope"), /video\.publish/);

    const status = await oauth.status("tiktok");
    assert.equal(status.state, "pending");
  }, { env: tiktokEnv });
});

test("a valid callback verifies the account, encrypts the token and hides secrets", async () => {
  await withOAuth(
    async ({ oauth, directory }) => {
      const started = await oauth.start("tiktok");
      const result = await oauth.handleCallback("tiktok", { code: "code-123", state: stateFrom(started.authorizeUrl) });
      assert.equal(result.ok, true);
      assert.equal(result.account.accountId, "open-123");
      assert.equal(result.token.scopesVerified, true);

      const status = await oauth.status("tiktok");
      assert.equal(status.state, "connected");
      assert.equal(status.token.accountId, "open-123");
      const serialized = JSON.stringify(status);
      assert.equal(serialized.includes(tiktokTokenPayload.access_token), false);
      assert.equal(serialized.includes(tiktokTokenPayload.refresh_token), false);

      const vaultFile = await readFile(path.join(directory, "credentials", "credentials.json"), "utf8");
      assert.equal(vaultFile.includes(tiktokTokenPayload.access_token), false);
      assert.equal(vaultFile.includes(tiktokTokenPayload.refresh_token), false);

      const events = await readFile(path.join(directory, "oauth", "oauth-events.json"), "utf8");
      assert.equal(events.includes(tiktokTokenPayload.access_token), false);
      assert.equal(events.includes("code-123"), false);

      const replay = await oauth.handleCallback("tiktok", { code: "code-123", state: stateFrom(started.authorizeUrl) });
      assert.equal(replay.status, 400);
      assert.equal(replay.code, "invalid_state");
    },
    { env: tiktokEnv, routes: tiktokRoutes },
  );
});

test("invalid and expired states never reach the token endpoint", async () => {
  await withOAuth(
    async ({ oauth, fetchImpl, advance }) => {
      const invalid = await oauth.handleCallback("tiktok", { code: "code", state: "not-a-real-state" });
      assert.equal(invalid.code, "invalid_state");
      assert.equal(fetchImpl.calls.length, 0);

      const started = await oauth.start("tiktok");
      advance(11 * 60 * 1000);
      const expired = await oauth.handleCallback("tiktok", { code: "code", state: stateFrom(started.authorizeUrl) });
      assert.equal(expired.code, "expired_state");
      assert.equal(fetchImpl.calls.length, 0);
    },
    { env: tiktokEnv, routes: tiktokRoutes },
  );
});

test("a changed redirect URI at callback time is rejected", async () => {
  const env = { ...tiktokEnv };
  await withOAuth(
    async ({ oauth, fetchImpl }) => {
      const started = await oauth.start("tiktok");
      env.TIKTOK_REDIRECT_URI = "https://other.test/oauth/tiktok/callback";
      const result = await oauth.handleCallback("tiktok", { code: "code", state: stateFrom(started.authorizeUrl) });
      assert.equal(result.code, "redirect_mismatch");
      assert.equal(fetchImpl.calls.length, 0);
    },
    { env, routes: tiktokRoutes },
  );
});

test("a token with missing scopes is refused instead of half-connected", async () => {
  const routes = [
    {
      match: (call) => call.url.includes("/v2/oauth/token/"),
      respond: () => jsonResponse({ ...tiktokTokenPayload, scope: "video.publish" }),
    },
  ];
  await withOAuth(
    async ({ oauth }) => {
      const started = await oauth.start("tiktok");
      const result = await oauth.handleCallback("tiktok", { code: "code", state: stateFrom(started.authorizeUrl) });
      assert.equal(result.code, "missing_scopes");
      assert.equal((await oauth.status("tiktok")).state, "failed");
    },
    { env: tiktokEnv, routes },
  );
});

test("expired access tokens refresh before use and stay encrypted", async () => {
  const routes = [
    {
      match: (call) => call.url.includes("/v2/oauth/token/"),
      respond: () =>
        jsonResponse({
          ...tiktokTokenPayload,
          access_token: "act.refreshed-token-1234567890",
          refresh_token: "rft.refreshed-token-1234567890",
          expires_in: 3600,
        }),
    },
  ];

  await withOAuth(
    async ({ oauth, vault }) => {
      await vault.put("tiktok", {
        accessToken: tiktokTokenPayload.access_token,
        refreshToken: tiktokTokenPayload.refresh_token,
        expiresAt: "2026-12-14T09:59:00.000Z",
        scopes: ["video.publish"],
        accountId: "open-123",
      });
      const token = await oauth.getAccessToken("tiktok");
      assert.equal(token.accessToken, "act.refreshed-token-1234567890");
      const status = await oauth.status("tiktok");
      assert.equal(status.state, "connected");
      assert.equal(status.token.expired, false);
    },
    { env: tiktokEnv, routes },
  );
});

test("disconnect revokes remotely and always deletes the local token", async () => {
  const routes = [
    ...tiktokRoutes,
    { match: (call) => call.url.includes("/v2/oauth/revoke/"), respond: () => jsonResponse({}) },
  ];
  await withOAuth(
    async ({ oauth }) => {
      const started = await oauth.start("tiktok");
      await oauth.handleCallback("tiktok", { code: "code", state: stateFrom(started.authorizeUrl) });
      const result = await oauth.disconnect("tiktok");
      assert.equal(result.revoked, true);
      assert.equal((await oauth.status("tiktok")).state, "disconnected");
    },
    { env: tiktokEnv, routes },
  );
});

test("Google uses PKCE and sends the verifier only to the token endpoint", async () => {
  const env = {
    YOUTUBE_CLIENT_ID: "google-client",
    YOUTUBE_CLIENT_SECRET: "google-secret",
    YOUTUBE_REDIRECT_URI: "https://studio.test/oauth/youtube/callback",
  };
  const routes = [
    {
      match: (call) => call.url === "https://oauth2.googleapis.com/token",
      respond: () => jsonResponse({ access_token: "google-access-1234567890", refresh_token: "google-refresh", expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" }),
    },
    {
      match: (call) => call.url.includes("/youtube/v3/channels"),
      respond: () => jsonResponse({ items: [{ id: "channel-1", snippet: { title: "Studio" } }] }),
    },
  ];

  await withOAuth(
    async ({ oauth, fetchImpl }) => {
      const started = await oauth.start("youtube");
      const authUrl = new URL(started.authorizeUrl);
      assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
      assert.equal(authUrl.searchParams.get("access_type"), "offline");

      const state = stateFrom(started.authorizeUrl);
      const result = await oauth.handleCallback("youtube", { code: "code", state });
      assert.equal(result.ok, true);

      const tokenCall = fetchImpl.calls.find((call) => call.url === "https://oauth2.googleapis.com/token");
      const form = new URLSearchParams(tokenCall.body);
      assert.ok(form.get("code_verifier"));
      assert.equal(pkceChallenge(form.get("code_verifier")), authUrl.searchParams.get("code_challenge"));
    },
    { env, routes },
  );
});

test("Instagram exchanges the short-lived code token for a long-lived token", async () => {
  const env = {
    META_APP_ID: "meta-app",
    META_APP_SECRET: "meta-secret",
    META_REDIRECT_URI: "https://studio.test/oauth/instagram/callback",
  };
  let tokenCalls = 0;
  const routes = [
    {
      match: (call) => call.url.includes("/oauth/access_token"),
      respond: () => {
        tokenCalls += 1;
        return jsonResponse(
          tokenCalls === 1
            ? { access_token: "short-lived-token-1234567890", expires_in: 3600 }
            : { access_token: "long-lived-token-1234567890", expires_in: 5_184_000 },
        );
      },
    },
    {
      match: (call) => call.url.includes("/me/accounts"),
      respond: () => jsonResponse({ data: [{ id: "page", instagram_business_account: { id: "ig-9", username: "studio" } }] }),
    },
  ];

  await withOAuth(
    async ({ oauth, vault }) => {
      const started = await oauth.start("instagram");
      const result = await oauth.handleCallback("instagram", { code: "code", state: stateFrom(started.authorizeUrl) });
      assert.equal(result.ok, true);
      assert.equal(tokenCalls, 2);
      assert.equal((await vault.reveal("instagram")).accessToken, "long-lived-token-1234567890");
      assert.equal((await oauth.status("instagram")).state, "connected");
    },
    { env, routes },
  );
});

test("a pending authorization state survives a service restart", async () => {
  await withOAuth(
    async ({ oauth, directory, fetchImpl, now }) => {
      const started = await oauth.start("tiktok");
      const restarted = createOAuthService({
        directory: path.join(directory, "oauth"),
        vault: createTokenVault({ directory: path.join(directory, "credentials"), now }),
        env: tiktokEnv,
        now,
        fetchImpl,
        sleep: async () => {},
      });
      const result = await restarted.handleCallback("tiktok", { code: "code", state: stateFrom(started.authorizeUrl) });
      assert.equal(result.ok, true);
      assert.equal((await restarted.status("tiktok")).state, "connected");
    },
    { env: tiktokEnv, routes: tiktokRoutes },
  );
});

test("Meta disconnect uses the permissions deletion endpoint", async () => {
  const env = {
    META_APP_ID: "meta-app",
    META_APP_SECRET: "meta-secret",
    META_REDIRECT_URI: "https://studio.test/oauth/instagram/callback",
  };
  const routes = [
    { match: (call) => call.url.includes("/oauth/access_token"), respond: () => jsonResponse({ access_token: "meta-token-1234567890", expires_in: 3600 }) },
    { match: (call) => call.url.includes("/me/accounts"), respond: () => jsonResponse({ data: [{ id: "page", instagram_business_account: { id: "ig-9" } }] }) },
    { match: (call) => call.url.includes("/me/permissions"), respond: () => emptyResponse({ status: 200 }) },
  ];
  await withOAuth(
    async ({ oauth }) => {
      const started = await oauth.start("instagram");
      await oauth.handleCallback("instagram", { code: "code", state: stateFrom(started.authorizeUrl) });
      const result = await oauth.disconnect("instagram");
      assert.equal(result.revoked, true);
    },
    { env, routes },
  );
});
