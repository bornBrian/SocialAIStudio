import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";

import {
  acquireMedia,
  candidateRejectionReasons,
  downloadCandidates,
  resolveAcquisitionLimits,
} from "./acquire-media.mjs";
import { isEligible, missingProvenance } from "./select-media.mjs";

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

function candidateFor(id, { creator = "Test Creator", duration = 12 } = {}) {
  return {
    video: {
      id,
      url: `https://www.pexels.com/video/example-${id}/`,
      duration,
      width: 1080,
      height: 1920,
      user: creator === null ? null : {
        name: creator,
        url: `https://www.pexels.com/@creator-${id}`,
      },
      video_files: [
        { file_type: "video/mp4", width: 1080, height: 1920, link: `https://cdn.example.com/${id}.mp4` },
      ],
    },
    bestFile: { link: `https://cdn.example.com/${id}.mp4`, width: 1080, height: 1920 },
    duration,
  };
}

function pexelsSearchPayload(ids, options = {}) {
  return {
    videos: ids.map((id) => {
      const candidate = candidateFor(id, options);
      return {
        ...candidate.video,
        user: candidate.video.user,
      };
    }),
  };
}

function fakePexelsFetch({ searchIds = [], payload = Buffer.from("clip-bytes") } = {}) {
  return async (url) => {
    if (String(url).includes("api.pexels.com")) {
      return new Response(JSON.stringify(pexelsSearchPayload(searchIds)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(payload, {
      status: 200,
      headers: { "content-length": String(payload.length) },
    });
  };
}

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

test("an accepted download leaves no temporary or partial file behind", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const payload = Buffer.from("atomic-clip-bytes");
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

  assert.equal(result.downloaded, 1);
  assert.equal(metadata.assets[0].sha256, createHash("sha256").update(payload).digest("hex"));

  const incoming = await readdir(path.join(testRoot, ".incoming"));
  assert.deepEqual(incoming, [], "no .part files remain after promotion");
});

test("a provenance write failure removes the promoted file", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const payload = Buffer.from("metadata-failure-clip");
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
    writeMetadata: async () => {
      throw new Error("disk full");
    },
  });

  assert.equal(result.downloaded, 0);
  assert.equal(result.metadataWriteFailures, 1);
  assert.equal(metadata.assets.length, 0, "metadata is not mutated by a failed write");
  await assert.rejects(readFile(path.join(testRoot, "skincare", "Pexels-123456.mp4")));
});

test("content-identical files are not downloaded twice", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const payload = Buffer.from("duplicate-content");
  const sha256 = createHash("sha256").update(payload).digest("hex");
  globalThis.fetch = async () =>
    new Response(payload, {
      status: 200,
      headers: { "content-length": String(payload.length) },
    });

  const metadata = { schemaVersion: 1, assets: [] };
  const result = await downloadCandidates({
    candidates: [{ ...candidate, video: { ...candidate.video, id: 777777 }, bestFile: candidate.bestFile }],
    category: "skincare",
    metadata,
    maxDownloads: 5,
    footageDir: testRoot,
    knownHashes: new Set([sha256]),
  });

  assert.equal(result.downloaded, 0);
  assert.equal(result.duplicates, 1);
  assert.equal(metadata.assets.length, 0);
  await assert.rejects(readFile(path.join(testRoot, "skincare", "Pexels-777777.mp4")));
});

test("unknown creators are rejected before any download", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const downloads = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.pexels.com")) {
      return new Response(
        JSON.stringify(pexelsSearchPayload([555555], { creator: null })),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    downloads.push(String(url));
    return new Response("should-not-download", { status: 200 });
  };

  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare routine"],
    footageDir: testRoot,
    metadataFile: path.join(testRoot, "asset-metadata.json"),
    dataDirectory: testRoot,
    apiKey: "test-key",
    logger: () => {},
  });

  assert.equal(report.downloaded, 0);
  assert.equal(report.rejected.unknownCreator, 1);
  assert.deepEqual(downloads, [], "a creator-less clip must never be transferred");

  assert.ok(
    candidateRejectionReasons(candidateFor(1, { creator: "Unknown creator" })).includes(
      "unknown-creator",
    ),
  );
});

test("accepted acquisition provenance feeds the existing selector unchanged", async () => {
  await rm(testRoot, { recursive: true, force: true });
  globalThis.fetch = fakePexelsFetch({ searchIds: [501] });

  const metadataFile = path.join(testRoot, "asset-metadata.json");
  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare"],
    footageDir: testRoot,
    metadataFile,
    dataDirectory: testRoot,
    apiKey: "test-key",
    logger: () => {},
  });

  assert.equal(report.downloaded, 1);
  assert.equal(report.provenanceValidated, 1);

  const accepted = report.accepted[0];
  const selectable = {
    ...accepted,
    category: "skincare",
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    durationSeconds: 12,
    approvedForPublishing: false,
  };

  assert.deepEqual(missingProvenance(selectable), []);
  assert.equal(isEligible(selectable, "skincare", { stabilityScore: 20 }), true);

  // The persisted metadata is the same record the catalogue will read.
  const stored = JSON.parse(await readFile(metadataFile, "utf8"));
  assert.equal(stored.assets.length, 1);
  assert.equal(stored.assets[0].sha256, accepted.sha256);
  assert.equal(stored.assets[0].licenseStatus, "pexels-license-family-declared");
  assert.equal(stored.assets[0].approvedForPublishing, false);
});

test("a Pexels ID already present locally is not downloaded again", async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(path.join(testRoot, "skincare"), { recursive: true });
  await writeFile(path.join(testRoot, "skincare", "Pexels-401.mp4"), "existing");
  const metadataFile = path.join(testRoot, "asset-metadata.json");
  await writeFile(
    metadataFile,
    JSON.stringify({
      schemaVersion: 1,
      assets: [
        { pexelsVideoId: 401, filename: "Pexels-401.mp4", category: "skincare" },
      ],
    }),
  );

  const downloads = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.pexels.com")) {
      return new Response(JSON.stringify(pexelsSearchPayload([401])), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    downloads.push(String(url));
    return new Response("different", { status: 200 });
  };

  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare"],
    footageDir: testRoot,
    metadataFile,
    dataDirectory: testRoot,
    apiKey: "test-key",
    logger: () => {},
  });

  assert.equal(report.downloaded, 0);
  assert.equal(report.rejected.duplicateIds, 1);
  assert.deepEqual(downloads, []);
});

test("the download count limit stops acquisition", async () => {
  await rm(testRoot, { recursive: true, force: true });

  globalThis.fetch = fakePexelsFetch({ searchIds: [101, 102, 103] });

  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare"],
    footageDir: testRoot,
    metadataFile: path.join(testRoot, "asset-metadata.json"),
    dataDirectory: testRoot,
    apiKey: "test-key",
    limits: { maxDownloadsPerRun: 1 },
    logger: () => {},
  });

  assert.equal(report.downloaded, 1);
  assert.equal(report.stoppedReason, "max-downloads");
  assert.equal(report.accepted.length, 1);
  assert.match(report.accepted[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(report.accepted[0].licenseStatus, "pexels-license-family-declared");
  assert.equal(report.accepted[0].approvedForPublishing, false);
});

test("the total byte budget stops further transfers", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const payload = Buffer.from("1234567890");
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.pexels.com")) {
      return new Response(JSON.stringify(pexelsSearchPayload([201, 202])), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const id = String(url).match(/(\d+)\.mp4/)?.[1] ?? "0";
    const body = Buffer.concat([payload, Buffer.from(id)]);

    return new Response(body, {
      status: 200,
      headers: { "content-length": String(body.length) },
    });
  };

  const metadata = { schemaVersion: 1, assets: [] };
  const result = await downloadCandidates({
    candidates: [candidateFor(201), candidateFor(202)],
    category: "skincare",
    metadata,
    maxDownloads: 5,
    maxTotalBytes: payload.length + 3,
    footageDir: testRoot,
  });

  assert.equal(result.downloaded, 1);
  assert.equal(result.totalBytes, payload.length + 3);
  assert.equal(result.stoppedReason, "total-bytes");
});

test("more search queries than the request limit are rejected", async () => {
  await assert.rejects(
    () =>
      acquireMedia({
        category: "skincare",
        queries: ["a", "b", "c", "d", "e", "f"],
        footageDir: testRoot,
        metadataFile: path.join(testRoot, "asset-metadata.json"),
        dataDirectory: testRoot,
        apiKey: "test-key",
        logger: () => {},
      }),
    /at most 5 search queries/,
  );
});

test("acquisition never prints or returns the API key", async () => {
  await rm(testRoot, { recursive: true, force: true });

  const messages = [];
  const payload = Buffer.from("secret-safe");
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("api.pexels.com")) {
      assert.equal(options.headers.Authorization, "super-secret-key");
      return new Response(JSON.stringify(pexelsSearchPayload([301])), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(payload, {
      status: 200,
      headers: { "content-length": String(payload.length) },
    });
  };

  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare"],
    footageDir: testRoot,
    metadataFile: path.join(testRoot, "asset-metadata.json"),
    dataDirectory: testRoot,
    apiKey: "super-secret-key",
    logger: (message) => messages.push(String(message)),
  });

  assert.equal(report.downloaded, 1);
  assert.equal(messages.some((message) => message.includes("super-secret-key")), false);
  assert.equal(JSON.stringify(report).includes("super-secret-key"), false);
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

  const incoming = await readdir(path.join(testRoot, ".incoming"));
  assert.deepEqual(incoming, [], "an interrupted transfer leaves no .part file");
});

test("the phase acquisition cap is cumulative across runs", async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(testRoot, { recursive: true });

  const phaseFile = path.join(testRoot, "acquisition-phase.json");
  const prior = Array.from({ length: 9 }, (_, index) => ({
    pexelsVideoId: 900 + index,
    filename: `Pexels-${900 + index}.mp4`,
    creator: `Creator ${index}`,
    sourceUrl: `https://www.pexels.com/video/example-${900 + index}/`,
    sha256: String(index).padStart(64, "0"),
  }));
  await writeFile(
    phaseFile,
    JSON.stringify({ schemaVersion: 1, phases: [{ phaseId: "phase-test", cap: 10, accepted: prior }] }, null, 2),
    "utf8",
  );

  globalThis.fetch = fakePexelsFetch({ searchIds: [701, 702, 703] });

  const report = await acquireMedia({
    category: "skincare",
    queries: ["skincare"],
    footageDir: testRoot,
    metadataFile: path.join(testRoot, "asset-metadata.json"),
    dataDirectory: testRoot,
    apiKey: "test-key",
    phaseId: "phase-test",
    phaseCap: 10,
    phaseFile,
    maxDownloads: 3,
    logger: () => {},
  });

  assert.equal(report.downloaded, 1, "only the remaining clip may be accepted");
  assert.equal(report.phase.acceptedBefore, 9);
  assert.equal(report.phase.acceptedNow, 1);
  assert.equal(report.phase.acceptedTotal, 10);
  assert.equal(report.phase.remaining, 0);

  const persisted = JSON.parse(await readFile(phaseFile, "utf8"));
  assert.equal(persisted.phases[0].accepted.length, 10);
});

test("a full phase refuses to download anything else", async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(testRoot, { recursive: true });

  const phaseFile = path.join(testRoot, "acquisition-phase.json");
  const prior = Array.from({ length: 10 }, (_, index) => ({
    pexelsVideoId: 800 + index,
    filename: `Pexels-${800 + index}.mp4`,
    creator: `Creator ${index}`,
    sourceUrl: `https://www.pexels.com/video/example-${800 + index}/`,
    sha256: String(index).padStart(64, "0"),
  }));
  await writeFile(
    phaseFile,
    JSON.stringify({ schemaVersion: 1, phases: [{ phaseId: "full", cap: 10, accepted: prior }] }, null, 2),
    "utf8",
  );

  await assert.rejects(
    acquireMedia({
      category: "skincare",
      queries: ["skincare"],
      footageDir: testRoot,
      metadataFile: path.join(testRoot, "asset-metadata.json"),
      dataDirectory: testRoot,
      apiKey: "test-key",
      phaseId: "full",
      phaseCap: 10,
      phaseFile,
      logger: () => {},
    }),
    /already accepted 10/,
  );
});

test("a phase cap above the absolute maximum is rejected", () => {
  assert.throws(
    () => resolveAcquisitionLimits({ overrides: { maxAcceptedPerPhase: 11 } }),
    /between 1 and 10/,
  );
  assert.equal(resolveAcquisitionLimits({ overrides: { maxAcceptedPerPhase: 4 } }).maxAcceptedPerPhase, 4);
});
