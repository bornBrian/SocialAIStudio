import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

import { createMediaDelivery } from "./media-delivery.mjs";

async function withDelivery(run, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-media-"));
  const source = path.join(directory, "source.mp4");
  await writeFile(source, "real-preview-bytes");
  try {
    await run({
      directory,
      source,
      delivery: createMediaDelivery({ directory: path.join(directory, "delivery"), ...options }),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a delivery token serves a verified private copy with a short expiry", async () => {
  await withDelivery(async ({ source, delivery }) => {
    const created = await delivery.create({ file: source, campaignId: "campaign-1", ttlSeconds: 60 });
    assert.equal(created.delivery.bytes, 18);
    assert.equal(created.delivery.sha256, createHash("sha256").update("real-preview-bytes").digest("hex"));
    assert.equal(created.localUrl.startsWith("/api/media/preview/"), true);
    assert.equal(created.publicUrl, null);
    assert.equal(created.hosting.mode, "local-preview");

    const resolved = await delivery.resolve(created.token);
    assert.equal(resolved.bytes, 18);
    assert.equal(resolved.sha256, created.delivery.sha256);
    assert.equal("sourcePath" in (await delivery.list())[0], false);
  });
});

test("a tampered token and an expired token are refused", async () => {
  let clock = new Date("2026-12-14T10:00:00.000Z");
  await withDelivery(
    async ({ source, delivery }) => {
      const created = await delivery.create({ file: source, campaignId: "campaign-1", ttlSeconds: 30 });
      const [id, expiry, signature] = created.token.split(".");
      const tampered = `${id}.${expiry}.${signature.slice(0, -1)}x`;
      assert.equal((await delivery.resolve(tampered)).status, 403);

      clock = new Date("2026-12-14T10:01:00.000Z");
      const expired = await delivery.resolve(created.token);
      assert.equal(expired.status, 410);
      assert.equal(expired.code, "expired");
    },
    { now: () => new Date(clock) },
  );
});

test("cleanup removes expired delivery copies", async () => {
  let clock = new Date("2026-12-14T10:00:00.000Z");
  await withDelivery(
    async ({ source, delivery }) => {
      await delivery.create({ file: source, campaignId: "campaign-1", ttlSeconds: 30 });
      assert.equal((await delivery.list()).length, 1);
      clock = new Date("2026-12-15T12:00:00.000Z");
      const cleaned = await delivery.cleanup();
      assert.equal(cleaned.removed, 1);
      assert.equal((await delivery.list()).length, 0);
    },
    { now: () => new Date(clock) },
  );
});

test("an optional public host is reported but never provisioned", async () => {
  await withDelivery(
    async ({ source, delivery }) => {
      const created = await delivery.create({ file: source, campaignId: "campaign-1" });
      assert.match(created.publicUrl, /^https:\/\/media\.test\/oauth-media\//);
      assert.equal(created.hosting.mode, "configured-public-host");
      assert.match(created.hosting.warning, /must serve/);
    },
    { publicBaseUrl: "https://media.test" },
  );
});
