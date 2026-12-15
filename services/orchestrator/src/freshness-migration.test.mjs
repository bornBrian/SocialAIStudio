import test from "node:test";
import assert from "node:assert/strict";

import {
  buildHistoricalMigration,
  derivedShotSignature,
  verifyIdempotency,
} from "./freshness-migration.mjs";
import {
  buildFreshnessContext,
  summarizeFreshness,
} from "./freshness.mjs";

const catalogue = {
  assets: [
    { filename: "A.mp4", creator: "Alice", width: 1080, height: 1920, durationSeconds: 12, sourceUrl: "https://a" },
    { filename: "B.mp4", creator: "Bob", width: 1080, height: 1920, durationSeconds: 8, sourceUrl: "https://b" },
    { filename: "C.mp4", creator: "Cara", width: 720, height: 1280, durationSeconds: 20, sourceUrl: "https://c" },
    { filename: "D.mp4", creator: "Dana", width: 1080, height: 1920, durationSeconds: 5, sourceUrl: "https://d" },
  ],
};

function manifest({ campaignId, at, format = "educational-problem-solution", clips = ["A.mp4", "B.mp4"], render = true }) {
  return {
    campaignId,
    generatedAt: at,
    creative: format ? { format: { id: format } } : null,
    media: {
      selection: {
        assets: clips.map((filename) => {
          const asset = catalogue.assets.find((entry) => entry.filename === filename);
          return { filename, creator: asset.creator, width: asset.width, height: asset.height, durationSeconds: asset.durationSeconds, sourceUrl: asset.sourceUrl };
        }),
      },
    },
    render: render ? { videoFile: `render/${campaignId}.mp4` } : null,
  };
}

const manifests = [
  { file: "D:/repo/exports/one/campaign-manifest.json", manifest: manifest({ campaignId: "campaign-a", at: "2026-12-01T10:00:00.000Z" }) },
  { file: "D:/repo/exports/two/campaign-manifest.json", manifest: manifest({ campaignId: "campaign-a", at: "2026-12-02T10:00:00.000Z", clips: ["B.mp4", "C.mp4"] }) },
  { file: "D:/repo/exports/three/campaign-manifest.json", manifest: manifest({ campaignId: "campaign-b", at: "2026-12-03T10:00:00.000Z", format: "myth-vs-fact", clips: ["C.mp4"] }) },
  { file: "D:/repo/exports/four/campaign-manifest.json", manifest: manifest({ campaignId: "failed", at: "2026-12-04T10:00:00.000Z", render: false }) },
];

const usage = {
  schemaVersion: 1,
  entries: [
    {
      schemaVersion: 1,
      campaignId: "original-61",
      format: "cinematic-story",
      at: "2026-12-10T10:00:00.000Z",
      assets: [{ filename: "A.mp4", creator: "Alice", shotSignature: "alice:1080x1920:2", sourceUrl: "https://a" }],
    },
  ],
};

const selectionHistory = {
  selections: [
    { generatedAt: "2026-11-01T10:00:00.000Z", category: "skincare", files: ["A.mp4", "C.mp4"] },
    { generatedAt: "2026-11-02T10:00:00.000Z", category: "skincare", files: ["D.mp4"] },
  ],
};

test("derived signatures follow the documented deterministic formula", () => {
  assert.equal(derivedShotSignature({ creator: "Alice", width: 1080, height: 1920, durationSeconds: 12 }), "alice:1080x1920:2");
  assert.equal(derivedShotSignature({ creator: "Alice", width: 1080, height: 1920, durationSeconds: null }), null);
});

test("migration preserves originals, imports successes, dedupes and separates selection-only", () => {
  const result = buildHistoricalMigration({
    usage,
    manifests,
    selectionHistory,
    catalogue,
    now: new Date("2026-12-13T00:00:00.000Z"),
    projectRoot: "D:/repo",
  });

  assert.deepEqual(result.migration.originalEntries, usage.entries);
  assert.equal(result.entries.some((entry) => entry.campaignId === "original-61"), true);
  assert.equal(result.entries.some((entry) => entry.campaignId === "campaign-a"), true);
  assert.equal(result.entries.find((entry) => entry.campaignId === "campaign-a").at, "2026-12-02T10:00:00.000Z");
  assert.equal(result.entries.some((entry) => entry.campaignId === "failed"), false);
  assert.equal(result.migration.supersededRuns.length, 1);
  assert.equal(result.migration.supersededRuns[0].at, "2026-12-01T10:00:00.000Z");
  assert.equal(result.migration.selectionOnly.length, 2);
  assert.ok(result.migration.selectionOnly.every((entry) => entry.confidence === "low"));
  assert.ok(result.migration.selectionOnly.every((entry) => entry.renderOutcome === "unknown"));
  assert.ok(result.migration.selectionOnly.every((entry) => entry.campaignId === null && entry.format === null));
  assert.match(result.migration.signatureLogic, /Math\.round\(durationSeconds \/ 5\)/);

  const importedA = result.entries.find((entry) => entry.campaignId === "campaign-a");
  assert.equal(importedA.evidence, "successful-manifest");
  assert.match(importedA.signatureNote, /reconstructed deterministically/);
});

test("migration is idempotent across a second build", () => {
  const inputs = { manifests, selectionHistory, catalogue };
  const first = buildHistoricalMigration({
    usage,
    ...inputs,
    now: new Date("2026-12-13T00:00:00.000Z"),
    projectRoot: "D:/repo",
  });
  const check = verifyIdempotency({
    migrated: first,
    inputs,
    now: new Date("2026-12-13T00:00:00.000Z"),
    projectRoot: "D:/repo",
  });
  assert.equal(check.ok, true, check.note);

  const second = buildHistoricalMigration({
    usage: first,
    ...inputs,
    now: new Date("2026-12-13T00:00:00.000Z"),
    projectRoot: "D:/repo",
  });
  assert.deepEqual(second.entries, first.entries);
  assert.deepEqual(second.migration.selectionOnly, first.migration.selectionOnly);
  assert.deepEqual(second.migration.supersededRuns, first.migration.supersededRuns);
});

test("selection-only evidence cannot make an unseen clip look fresh", () => {
  const migrated = buildHistoricalMigration({
    usage,
    manifests,
    selectionHistory,
    catalogue,
    now: new Date("2026-12-13T00:00:00.000Z"),
    projectRoot: "D:/repo",
  });
  const context = buildFreshnessContext({
    history: migrated,
    now: new Date("2026-12-13T00:00:00.000Z"),
    cooldownDays: 14,
  });
  const selection = { assets: [{ filename: "D.mp4", creator: "Dana", shotSignature: "dana:1080x1920:1" }] };
  const summary = summarizeFreshness({
    context,
    selection,
    casting: [{ filename: "D.mp4", reuseClass: "fresh" }],
  });

  assert.equal(summary.unseenClips, 0);
  assert.equal(summary.selectionOnlyClips, 1);
  assert.equal(summary.reuseClassification, "uncertain");
  assert.equal(summary.clips[0].selectionOnly, true);
  assert.match(summary.evidenceNote, /cannot certify a render/);
  assert.ok(summary.freshnessScore < 100);
});

test("successful-use history remains distinct and cooling", () => {
  const context = buildFreshnessContext({
    history: usage,
    now: new Date("2026-12-13T00:00:00.000Z"),
    cooldownDays: 14,
  });
  const selection = { assets: [{ filename: "A.mp4", creator: "Alice", shotSignature: "alice:1080x1920:2" }] };
  const summary = summarizeFreshness({
    context,
    selection,
    casting: [{ filename: "A.mp4", reuseClass: "unavoidable" }],
  });

  assert.equal(summary.unseenClips, 0);
  assert.equal(summary.coolingClips, 1);
  assert.equal(summary.reuseClassification, "unavoidable");
  assert.equal(summary.clips[0].evidenceStatus, "successful-use");
  assert.ok(summary.clips[0].lastUsedAgeDays > 2.5 && summary.clips[0].lastUsedAgeDays < 4);
});
