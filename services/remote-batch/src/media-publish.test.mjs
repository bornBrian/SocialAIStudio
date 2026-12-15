import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createMediaPublisher,
  ttlForPlatform,
  verifyMediaToken,
  INSTAGRAM_URL_TTL_SECONDS,
  MIN_RETENTION_SECONDS,
  DEFAULT_URL_TTL_SECONDS,
  MAX_MEDIA_BYTES,
} from "./media-publish.mjs";

const KEY = randomBytes(32);
const START = new Date("2026-12-14T10:00:00.000Z");

function createFakeKv({ budgetBytes = 0, room = true } = {}) {
  const store = new Map();
  const writes = [];
  return {
    store,
    writes,
    async putBuffer(key, buffer, options = {}) {
      store.set(key, { buffer, options });
      writes.push({ key, bytes: buffer.byteLength, options });
      return { ok: true };
    },
    async hasRoom() {
      return { allowed: room, before: budgetBytes, after: budgetBytes + 1, limitBytes: 1024 ** 3 };
    },
  };
}

function publisherFor(kv, overrides = {}) {
  return createMediaPublisher({
    kv,
    signingKey: KEY,
    workerBaseUrl: "https://studio-media.example/",
    now: () => START,
    fetchImpl: async () => new Response(null, { status: 200, headers: { "Content-Type": "video/mp4" } }),
    ...overrides,
  });
}

async function withFile(bytes, run) {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-media-"));
  const file = path.join(directory, "clearskin.mp4");
  await writeFile(file, bytes);
  try {
    return await run(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("Instagram uses a 3600 second signed URL", () => {
  assert.equal(ttlForPlatform("instagram"), 3600);
  assert.equal(INSTAGRAM_URL_TTL_SECONDS, 3600);
  assert.equal(ttlForPlatform("tiktok"), DEFAULT_URL_TTL_SECONDS);
});

test("retention is at least six hours and is enforced at construction", () => {
  assert.equal(MIN_RETENTION_SECONDS, 21600);
  assert.throws(
    () => createMediaPublisher({ kv: createFakeKv(), signingKey: KEY, workerBaseUrl: "https://x.example", retentionSeconds: 1800 }),
    /at least 21600/,
  );
});

test("a published video keeps its link valid for delayed Instagram processing", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("real-mp4-bytes"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-1" });

    assert.equal(published.lifetimeSeconds, 3600);
    assert.equal(published.kvRetentionSeconds, 21600);
    assert.match(published.url, /^https:\/\/studio-media\.example\/m\/media-camp-1-[0-9a-f]{12}\./);
    assert.equal(media.verify(published.token).id, published.id);

    const stored = kv.store.get(`media:${published.id}`);
    assert.equal(stored.options.expirationTtl, 21600);
    assert.equal(stored.options.metadata.bytes, 14);
    assert.equal(stored.options.metadata.sha256, published.sha256);
    assert.equal(stored.options.metadata.contentType, "video/mp4");
  });
});

test("the link still works after 59 of the 60 minutes", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("delayed-fetch"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-2" });

    assert.equal(media.verify(published.token, new Date(START.getTime() + 1800_000)).status, undefined);
    assert.equal(media.verify(published.token, new Date(START.getTime() + 3599_000)).id, published.id);
  });
});

test("an expired link is rejected and the object is still stored", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("expiry"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-3" });
    const expired = media.verify(published.token, new Date(START.getTime() + 3600_000));
    assert.equal(expired.error, "expired");
    assert.equal(expired.status, 410);

    const stillStored = kv.store.get(`media:${published.id}`);
    assert.ok(stillStored, "KV retention outlives the URL, so a retry can fetch it");
  });
});

test("a tampered token is rejected", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("tamper"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-4" });
    const [id, expiry, signature] = published.token.split(".");
    const tampered = `${id}.${expiry}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    assert.equal(media.verify(tampered).error, "signature");
  });
});

test("a retry reuses the same object instead of storing a second copy", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("retry-bytes"), async (file) => {
    const first = await media.publish({ file, campaignId: "camp-5" });
    const second = await media.publish({ file, campaignId: "camp-5" });

    assert.equal(second.id, first.id);
    assert.equal(kv.store.size, 1, "one object, not two");
    assert.equal(kv.writes.length, 2, "the retry rewrites the same key, it does not duplicate it");
    assert.equal(second.sha256, first.sha256);
    assert.equal(media.verify(second.token).id, first.id);
  });
});

test("two different videos for one campaign get different keys", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("version-a"), async (first) => {
    const a = await media.publish({ file: first, campaignId: "camp-6" });
    await withFile(Buffer.from("version-b"), async (second) => {
      const b = await media.publish({ file: second, campaignId: "camp-6" });
      assert.notEqual(a.id, b.id);
      assert.equal(kv.store.size, 2);
    });
  });
});

test("a file above 25 MiB is refused before any write", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.alloc(MAX_MEDIA_BYTES + 1), async (file) => {
    const result = await media.publish({ file, campaignId: "camp-7" });
    assert.equal(result.code, "value_too_large");
    assert.equal(kv.writes.length, 0);
  });
});

test("a missing file is reported and writes nothing", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  const result = await media.publish({ file: path.join(tmpdir(), "absent.mp4"), campaignId: "camp-8" });
  assert.equal(result.code, "missing_file");
  assert.equal(kv.writes.length, 0);
});

test("a full KV budget refuses the upload", async () => {
  const kv = createFakeKv({ room: false });
  const media = publisherFor(kv);

  await withFile(Buffer.from("budget"), async (file) => {
    const result = await media.publish({ file, campaignId: "camp-9" });
    assert.equal(result.code, "budget_exceeded");
    assert.equal(kv.writes.length, 0);
  });
});

test("the stored hash matches the file, so the Worker integrity check passes", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv);

  await withFile(Buffer.from("hash-check-payload"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-10" });
    const expected = createHash("sha256").update(Buffer.from("hash-check-payload")).digest("hex");
    assert.equal(published.sha256, expected);
    assert.equal(kv.store.get(`media:${published.id}`).options.metadata.sha256, expected);
  });
});

test("the remote check reports the Worker status", async () => {
  const kv = createFakeKv();
  const media = publisherFor(kv, {
    fetchImpl: async () => new Response(null, { status: 404 }),
  });

  await withFile(Buffer.from("remote"), async (file) => {
    const published = await media.publish({ file, campaignId: "camp-11" });
    const check = await media.fetchCheck(published.url);
    assert.equal(check.status, 404);
    assert.equal(check.ok, false);
  });
});

test("verifyMediaToken rejects a malformed value", () => {
  assert.equal(verifyMediaToken("nope", KEY).error, "malformed");
  assert.equal(verifyMediaToken("a.b.c.d", KEY).error, "malformed");
});
