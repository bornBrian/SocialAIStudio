import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createTokenVault } from "./tokens.mjs";

async function withVault(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-tokens-"));
  try {
    await run({ directory, vault: createTokenVault({ directory }) });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("tokens are encrypted at rest and absent from the stored file", async () => {
  await withVault(async ({ directory, vault }) => {
    const token = "act.1234567890-secret-token-value";
    const stored = await vault.put("tiktok", {
      accessToken: token,
      refreshToken: "refresh-secret-value",
      expiresAt: "2027-01-01T00:00:00.000Z",
      scopes: ["video.publish"],
      accountId: "acct-1",
    });

    assert.equal(stored.status, "stored");
    const raw = await readFile(path.join(directory, "credentials.json"), "utf8");
    assert.equal(raw.includes(token), false);
    assert.equal(raw.includes("refresh-secret-value"), false);
    assert.ok(await readFile(path.join(directory, "credentials.key")));
  });
});

test("status never exposes the token and reports expiry", async () => {
  await withVault(async ({ vault }) => {
    await vault.put("instagram", {
      accessToken: "long-lived-instagram-token",
      expiresAt: "2020-01-01T00:00:00.000Z",
    });

    const status = await vault.status("instagram");
    assert.equal(status.configured, true);
    assert.equal(status.expired, true);
    assert.equal(status.fingerprint.length, 8);
    assert.equal(JSON.stringify(status).includes("long-lived-instagram-token"), false);
    assert.equal("accessToken" in status, false);
  });
});

test("reveal is available to adapters and remove deletes the record", async () => {
  await withVault(async ({ vault }) => {
    await vault.put("youtube", { accessToken: "youtube-access-token-123" });
    assert.equal((await vault.reveal("youtube")).accessToken, "youtube-access-token-123");

    const removed = await vault.remove("youtube");
    assert.equal(removed.removed, true);
    assert.equal((await vault.status("youtube")).configured, false);
  });
});

test("short tokens and unknown platforms are rejected", async () => {
  await withVault(async ({ vault }) => {
    assert.ok((await vault.put("tiktok", { accessToken: "short" })).error);
    assert.ok((await vault.put("myspace", { accessToken: "a".repeat(20) })).error);
  });
});
