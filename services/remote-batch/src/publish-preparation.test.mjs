import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMediaPublisher, prepareMediaInput } from "./media-publish.mjs";
import { publishThroughGate } from "./main.mjs";

const KEY = randomBytes(32);
const NOW = new Date("2026-12-14T10:00:00.000Z");

function fakeKv() {
  const store = new Map();
  return {
    store,
    async putBuffer(key, buffer, options = {}) {
      store.set(key, { buffer, options });
      return { ok: true };
    },
    async hasRoom() {
      return { allowed: true, before: 0, after: 1, limitBytes: 1024 ** 3 };
    },
  };
}

function publisherFor(kv) {
  return createMediaPublisher({
    kv,
    signingKey: KEY,
    workerBaseUrl: "https://studio-media.example",
    now: () => NOW,
  });
}

async function withFile(bytes, run) {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-prep-"));
  try {
    const file = path.join(directory, "render.mp4");
    await writeFile(file, bytes);
    return await run(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("TikTok and YouTube receive a local file, Instagram receives a 3600 s URL with six-hour retention", async () => {
  const kv = fakeKv();
  const mediaPublisher = publisherFor(kv);

  await withFile(Buffer.from("media-bytes"), async (file) => {
    const tiktok = await prepareMediaInput({ platform: "tiktok", render: { path: file }, campaignId: "camp-1", mediaPublisher });
    const youtube = await prepareMediaInput({ platform: "youtube", render: { path: file }, campaignId: "camp-1", mediaPublisher });
    const instagram = await prepareMediaInput({ platform: "instagram", render: { path: file }, campaignId: "camp-1", mediaPublisher });

    assert.equal(tiktok.kind, "file");
    assert.equal(tiktok.path, file);
    assert.equal(tiktok.transport, "FILE_UPLOAD");
    assert.equal(youtube.kind, "file");
    assert.equal(youtube.path, file);
    assert.equal(youtube.transport, "RESUMABLE_UPLOAD");

    assert.equal(instagram.kind, "url");
    assert.match(instagram.url, /^https:\/\/studio-media\.example\/m\/media-camp-1-/);
    assert.equal(instagram.lifetimeSeconds, 3600);
    assert.equal(instagram.kvRetentionSeconds, 21600);
    assert.equal(kv.store.size, 1, "only Instagram needs the KV media store");
    assert.equal([...kv.store.values()][0].options.expirationTtl, 21600);
  });
});

test("the gate stays closed after preparation and returns no token", async () => {
  const mediaPublisher = publisherFor(fakeKv());
  const tokenProvider = {
    async ensure() {
      return { ok: true, refreshed: true, expiresAt: "2026-12-14T11:00:00.000Z", accountId: "ig-1", accessToken: "must-not-leak" };
    },
  };

  await withFile(Buffer.from("gate-media"), async (file) => {
    for (const platform of ["tiktok", "instagram", "youtube"]) {
      const result = await publishThroughGate(
        {
          publication: {
            id: `pub-${platform}`,
            platform,
            brandId: "clearskin-ai",
            campaignId: "camp-2",
            render: { path: file, bytes: 10 },
          },
        },
        { mediaPublisher, tokenProvider },
      );

      assert.equal(result.published, false);
      assert.equal(result.blocked, true);
      assert.equal(result.livePublishingEnabled, false);
      assert.match(result.reasons.join(" "), /Live publishing is disabled by code/);
      assert.equal(result.mediaInput.platform, platform);
      assert.equal(result.mediaInput.kind, platform === "instagram" ? "url" : "file");
      assert.equal(result.credential.ok, true);
      assert.equal(result.credential.refreshed, true);
      assert.ok(!JSON.stringify(result).includes("must-not-leak"));
    }
  });
});

test("a failed credential or media preparation adds a reason and the gate still refuses", async () => {
  const tokenProvider = {
    async ensure() {
      return { ok: false, code: "needs_reauth", needsReconnect: true, reason: "Connect the account again." };
    },
  };

  const result = await publishThroughGate(
    {
      publication: {
        id: "pub-missing",
        platform: "instagram",
        brandId: "clearskin-ai",
        campaignId: "camp-3",
        render: null,
      },
    },
    { mediaPublisher: null, tokenProvider },
  );

  assert.equal(result.published, false);
  assert.equal(result.blocked, true);
  assert.equal(result.credential.needsReconnect, true);
  assert.match(result.reasons.join(" "), /Credential not ready/);
  assert.match(result.reasons.join(" "), /Media not ready/);
});
