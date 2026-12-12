import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, rm } from "node:fs/promises";

import { downloadCandidates } from "./acquire-media.mjs";

const testRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "tmp",
  "acquire-media-test",
);

const candidate = {
  video: {
    id: 123456,
    url: "https://www.pexels.com/video/example-123456/",
    duration: 12,
    user: {
      name: "Test Creator",
      url: "https://www.pexels.com/@test-creator",
    },
  },
  bestFile: { link: "https://cdn.example.com/123456.mp4", width: 1080, height: 1920 },
};

const failingCandidate = {
  video: { ...candidate.video, id: 999999 },
  bestFile: { link: "https://cdn.example.com/999999.mp4", width: 1080, height: 1920 },
};

const originalFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = originalFetch;
  await rm(testRoot, { recursive: true, force: true });
});

test("a completed transfer is counted and persisted with provenance", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const payload = Buffer.from("fake-mp4-bytes-for-download-regression");
  globalThis.fetch = async () =>
    new Response(payload, {
      status: 200,
      headers: { "content-length": String(payload.length) },
    });

  const metadata = { schemaVersion: 1, assets: [] };
  const result = await downloadCandidates({
    candidates: [candidate],
    category: "skincare",
    metadata,
    maxDownloads: 5,
    footageDir: testRoot,
  });

  assert.equal(result.downloaded, 1, "successful download is counted");
  assert.equal(result.skipped, 0);

  const file = path.join(testRoot, "skincare", "Pexels-123456.mp4");
  const bytes = await readFile(file);
  assert.equal(bytes.length, payload.length, "file has the transferred byte count");
  assert.deepEqual(bytes, payload);

  assert.equal(metadata.assets.length, 1, "metadata record is persisted");
  const entry = metadata.assets[0];
  assert.equal(entry.pexelsVideoId, 123456);
  assert.equal(entry.creator, "Test Creator");
  assert.equal(entry.sourceUrl, candidate.video.url);
  assert.equal(entry.licenseFamily, "pexels");
  assert.equal(entry.licenseSource, "Pexels License");
  assert.equal(entry.approvedForPublishing, false);
  assert.equal(entry.relativePath, undefined);
  assert.match(entry.downloadedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("a failed transfer creates no file and no metadata record", async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(testRoot, { recursive: true });

  globalThis.fetch = async () => new Response("missing", { status: 404 });

  const metadata = { schemaVersion: 1, assets: [] };
  const result = await downloadCandidates({
    candidates: [failingCandidate],
    category: "skincare",
    metadata,
    maxDownloads: 5,
    footageDir: testRoot,
  });

  assert.equal(result.downloaded, 0);
  assert.equal(result.skipped, 1);
  assert.equal(metadata.assets.length, 0, "no success record for a failed transfer");
  await assert.rejects(readFile(path.join(testRoot, "skincare", "Pexels-999999.mp4")));
});

test("a partially written download is removed before the next candidate", async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(testRoot, { recursive: true });

  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"));
        controller.error(new Error("connection reset"));
      },
    });

    return new Response(stream, { status: 200 });
  };

  const metadata = { schemaVersion: 1, assets: [] };
  const result = await downloadCandidates({
    candidates: [failingCandidate],
    category: "skincare",
    metadata,
    maxDownloads: 5,
    footageDir: testRoot,
  });

  assert.equal(result.downloaded, 0);
  assert.equal(metadata.assets.length, 0);
  await assert.rejects(readFile(path.join(testRoot, "skincare", "Pexels-999999.mp4")));
});
