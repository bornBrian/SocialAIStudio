import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";

import { createVault, ENTRY_PREFIX } from "./vault.mjs";

function createFakeKv() {
  const store = new Map();
  return {
    store,
    async getJson(key) {
      return { value: store.has(key) ? JSON.parse(store.get(key)) : null };
    },
    async putJson(key, value) {
      store.set(key, JSON.stringify(value));
      return { ok: true };
    },
    async delete(key) {
      const existed = store.delete(key);
      return { ok: true, missing: !existed };
    },
  };
}

const now = () => new Date("2026-12-14T10:00:00.000Z");

function record(overrides = {}) {
  return {
    accessToken: "access-token-value-123456",
    refreshToken: "refresh-token-value-123456",
    scopes: ["video.publish"],
    accountId: "account-1",
    expiresAt: "2026-12-14T11:00:00.000Z",
    ...overrides,
  };
}

test("tokens round-trip through encryption and are not stored in clear text", async () => {
  const kv = createFakeKv();
  const key = randomBytes(32);
  const vault = createVault({ kv, key, now });

  const stored = await vault.put("tiktok", record());
  assert.equal(stored.status, "stored");
  assert.ok(stored.fingerprint);

  const raw = kv.store.get(`${ENTRY_PREFIX}tiktok`);
  assert.ok(raw.includes("ciphertext"));
  assert.ok(!raw.includes("access-token-value-123456"), "the access token must not be in the stored value");
  assert.ok(!raw.includes("refresh-token-value-123456"), "the refresh token must not be in the stored value");

  const opened = await vault.reveal("tiktok");
  assert.equal(opened.status, "ok");
  assert.equal(opened.accessToken, "access-token-value-123456");
  assert.equal(opened.refreshToken, "refresh-token-value-123456");
  assert.equal(opened.accountId, "account-1");
  assert.equal(opened.expired, false);
});

test("status never returns a token", async () => {
  const kv = createFakeKv();
  const vault = createVault({ kv, key: randomBytes(32), now });
  await vault.put("instagram", record());

  const status = await vault.status("instagram");
  const serialised = JSON.stringify(status);
  assert.equal(status.status, "connected");
  assert.ok(!serialised.includes("access-token-value"), "status must not leak a token");
  assert.ok(!serialised.includes("ciphertext"), "status must not leak ciphertext");
});

test("a wrong key reports needs_reauth and does not delete the entry", async () => {
  const kv = createFakeKv();
  await createVault({ kv, key: randomBytes(32), now }).put("youtube", record());

  const other = createVault({ kv, key: randomBytes(32), now });
  const opened = await other.reveal("youtube");

  assert.equal(opened.status, "needs_reauth");
  assert.equal(opened.reason, "decrypt_failed");
  assert.ok(kv.store.has(`${ENTRY_PREFIX}youtube`), "the encrypted entry must be kept for recovery");
});

test("tampered ciphertext fails the auth tag", async () => {
  const kv = createFakeKv();
  const key = randomBytes(32);
  const vault = createVault({ kv, key, now });
  await vault.put("tiktok", record());

  const entry = JSON.parse(kv.store.get(`${ENTRY_PREFIX}tiktok`));
  const bytes = Buffer.from(entry.ciphertext, "base64");
  bytes[0] ^= 0xff;
  entry.ciphertext = bytes.toString("base64");
  kv.store.set(`${ENTRY_PREFIX}tiktok`, JSON.stringify(entry));

  const opened = await vault.reveal("tiktok");
  assert.equal(opened.status, "needs_reauth");
  assert.equal(opened.reason, "decrypt_failed");
});

test("rotation re-seals entries with the new key and keeps them readable", async () => {
  const kv = createFakeKv();
  const oldKey = randomBytes(32);
  const newKey = randomBytes(32);

  const oldVault = createVault({ kv, key: oldKey, now });
  await oldVault.put("tiktok", record());

  const rotating = createVault({ kv, key: newKey, previousKeys: [oldKey], now });
  const results = await rotating.rotate(["tiktok", "instagram"]);

  assert.deepEqual(results[0], { platform: "tiktok", status: "rotated", keyId: rotating.keyId });
  assert.equal(results[1].status, "missing");

  const afterNewKey = await createVault({ kv, key: newKey, now }).reveal("tiktok");
  assert.equal(afterNewKey.status, "ok");
  assert.equal(afterNewKey.accessToken, "access-token-value-123456");

  const afterOldKey = await createVault({ kv, key: oldKey, now }).reveal("tiktok");
  assert.equal(afterOldKey.status, "needs_reauth", "the old key must no longer open the entry");
});

test("replaceAfterRefresh keeps the refresh token when the provider omits it", async () => {
  const kv = createFakeKv();
  const vault = createVault({ kv, key: randomBytes(32), now });
  await vault.put("tiktok", record());

  await vault.replaceAfterRefresh("tiktok", {
    accessToken: "new-access-token-abcdef",
    expiresAt: "2026-12-14T12:00:00.000Z",
  });

  const opened = await vault.reveal("tiktok");
  assert.equal(opened.accessToken, "new-access-token-abcdef");
  assert.equal(opened.refreshToken, "refresh-token-value-123456");
});

test("an expired token is reported but still readable for a refresh", async () => {
  const kv = createFakeKv();
  const vault = createVault({ kv, key: randomBytes(32), now });
  await vault.put("tiktok", record({ expiresAt: "2026-12-14T09:00:00.000Z" }));

  const opened = await vault.reveal("tiktok");
  assert.equal(opened.status, "ok");
  assert.equal(opened.expired, true);
  assert.equal(opened.refreshable, true);
});

test("a short access token is refused before any write", async () => {
  const kv = createFakeKv();
  const vault = createVault({ kv, key: randomBytes(32), now });
  const result = await vault.put("tiktok", record({ accessToken: "short" }));

  assert.equal(result.code, "invalid_token");
  assert.equal(kv.store.size, 0);
});
