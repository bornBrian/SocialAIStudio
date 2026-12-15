import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createTokenProvider, createBatchOAuth } from "./token-provider.mjs";

const NOW = new Date("2026-12-14T10:00:00.000Z");
const now = () => NOW;

function createFakeVault(initial = null) {
  let entry = initial;
  const calls = [];
  return {
    get entry() {
      return entry;
    },
    calls,
    async reveal(platform) {
      if (!entry || entry.platform !== platform) return { status: "missing", reason: "not_connected" };
      return { ...entry, status: "ok" };
    },
    async put(platform, record) {
      calls.push({ method: "put", platform });
      entry = { platform, ...record };
      return { status: "stored", platform };
    },
    async replaceAfterRefresh(platform, record) {
      calls.push({ method: "replaceAfterRefresh", platform });
      entry = {
        ...entry,
        ...record,
        refreshToken: record.refreshToken ?? entry.refreshToken ?? null,
      };
      return { status: "stored", platform };
    },
  };
}

function connectedEntry(overrides = {}) {
  return {
    platform: "tiktok",
    accessToken: "old-access-token-value-123456",
    refreshToken: "old-refresh-token-value-12345",
    scopes: ["video.publish"],
    accountId: "open-1",
    expiresAt: "2026-12-14T11:00:00.000Z",
    fingerprint: "a1b2c3d4e5f6",
    ...overrides,
  };
}

function tiktokEnv(overrides = {}) {
  return {
    TIKTOK_CLIENT_KEY: "client-key",
    TIKTOK_CLIENT_SECRET: "client-secret-value",
    ...overrides,
  };
}

async function withBatchOAuth({ vault, env = tiktokEnv(), fetchImpl, run }) {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-oauth-"));
  try {
    const oauth = createBatchOAuth({
      vault,
      workerBaseUrl: "https://studio.example",
      env,
      directory,
      fetchImpl: fetchImpl ?? (async () => new Response("{}", { status: 200 })),
      now,
    });
    const provider = createTokenProvider({ vault, oauth, now });
    return await run(provider);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a valid token needs no refresh and returns no token value", async () => {
  const vault = createFakeVault(connectedEntry());
  let calls = 0;

  await withBatchOAuth({
    vault,
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
    run: async (provider) => {
      const result = await provider.ensure("tiktok");
      assert.equal(result.ok, true);
      assert.equal(result.refreshed, false);
      assert.equal(calls, 0);
      assert.equal("accessToken" in result, false);
      assert.ok(!JSON.stringify(result).includes("old-access-token"));
    },
  });
});

test("an expired refreshable token is refreshed and keeps the old refresh token", async () => {
  const vault = createFakeVault(connectedEntry({ expiresAt: "2026-12-14T09:59:00.000Z" }));
  let requested = null;

  await withBatchOAuth({
    vault,
    fetchImpl: async (url, init) => {
      requested = { url: String(url), body: String(init.body ?? "") };
      return new Response(
        JSON.stringify({ access_token: "new-access-token-value-99999", expires_in: 3600, token_type: "bearer" }),
        { status: 200 },
      );
    },
    run: async (provider) => {
      const result = await provider.ensure("tiktok");
      assert.equal(result.ok, true);
      assert.equal(result.refreshed, true);
      assert.equal("accessToken" in result, false);
      assert.ok(!JSON.stringify(result).includes("new-access-token"));
      assert.ok(!JSON.stringify(result).includes("old-refresh-token"));

      assert.match(requested.url, /oauth\/token/);
      assert.match(requested.body, /grant_type=refresh_token/);
      assert.equal(vault.entry.accessToken, "new-access-token-value-99999");
      assert.equal(vault.entry.refreshToken, "old-refresh-token-value-12345");
      assert.ok(vault.calls.some((call) => call.method === "replaceAfterRefresh"));
    },
  });
});

test("a revoked refresh is reported as needsReconnect without exposing the token", async () => {
  const vault = createFakeVault(connectedEntry({ expiresAt: "2026-12-14T09:59:00.000Z" }));

  await withBatchOAuth({
    vault,
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token revoked" }), { status: 400 }),
    run: async (provider) => {
      const result = await provider.ensure("tiktok");
      assert.equal(result.ok, false);
      assert.equal(result.needsReconnect, true);
      assert.equal(result.retryable, false);
      assert.ok(!JSON.stringify(result).includes("old-access-token"));
      assert.ok(!JSON.stringify(result).includes("old-refresh-token"));
    },
  });
});

test("unrecoverable stored credentials require a new connection", async () => {
  const vault = {
    async reveal() {
      return { status: "needs_reauth", reason: "decrypt_failed" };
    },
  };
  const provider = createTokenProvider({
    vault,
    oauth: { async getAccessToken() { throw new Error("must not be called"); } },
    now,
  });

  const result = await provider.ensure("tiktok");
  assert.equal(result.ok, false);
  assert.equal(result.code, "needs_reauth");
  assert.equal(result.needsReconnect, true);
});

test("a missing connection requires OAuth connect", async () => {
  const vault = createFakeVault(null);
  const provider = createTokenProvider({
    vault,
    oauth: { async getAccessToken() { throw new Error("must not be called"); } },
    now,
  });

  const result = await provider.ensure("youtube");
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_connected");
  assert.equal(result.needsReconnect, true);
});
