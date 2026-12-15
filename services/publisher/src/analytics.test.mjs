import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import {
  createAnalyticsStore,
  parseCsv,
  summarizeAnalytics,
  validateAnalyticsRecord,
} from "./analytics.mjs";

async function withStore(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-analytics-"));
  try {
    await run({ store: createAnalyticsStore({ directory }) });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const row = {
  platform: "tiktok",
  campaignId: "campaign-a",
  brandId: "brand-a",
  variantId: "edu-question-signal-action",
  publicationId: "pub-1",
  measuredAt: "2026-12-14T08:00:00.000Z",
  views: 1200,
  reach: 900,
  likes: 80,
  comments: 5,
  shares: 12,
  saves: 30,
  watchTimeSeconds: 3000,
  averageWatchTimeSeconds: 2.5,
  retentionPercent: 41.5,
};

test("CSV parses quoted fields and escaped quotes", () => {
  const rows = parseCsv('platform,caption\r\ntiktok,"a, b ""quoted"""\n');
  assert.deepEqual(rows, [
    ["platform", "caption"],
    ["tiktok", 'a, b "quoted"'],
  ]);
});

test("a complete analytics row is accepted", () => {
  const result = validateAnalyticsRecord(row);
  assert.equal(result.errors, undefined);
  assert.equal(result.record.metrics.views, 1200);
  assert.equal(result.record.platform, "tiktok");
});

test("invalid rows are rejected with reasons", () => {
  const missingMetric = validateAnalyticsRecord({
    platform: row.platform,
    campaignId: row.campaignId,
    measuredAt: row.measuredAt,
  });
  assert.ok(missingMetric.errors.some((entry) => /At least one measured metric/.test(entry.message)));

  const badPlatform = validateAnalyticsRecord({ ...row, platform: "myspace" });
  assert.ok(badPlatform.errors.some((entry) => /platform must be/.test(entry.message)));

  const badDate = validateAnalyticsRecord({ ...row, measuredAt: "yesterday" });
  assert.ok(badDate.errors.some((entry) => /measuredAt/.test(entry.message)));

  const negative = validateAnalyticsRecord({ ...row, views: -3 });
  assert.ok(negative.errors.some((entry) => /non-negative/.test(entry.message)));

  const badRetention = validateAnalyticsRecord({ ...row, retentionPercent: 140 });
  assert.ok(badRetention.errors.some((entry) => /cannot exceed 100/.test(entry.message)));
});

test("JSON import records attribution and rejects duplicates", async () => {
  await withStore(async ({ store }) => {
    const first = await store.import([row], { importedBy: "operator" });
    assert.equal(first.accepted, 1);
    assert.equal(first.records[0].brandId, "brand-a");
    assert.equal(first.records[0].variantId, "edu-question-signal-action");

    const second = await store.import([row, { ...row, campaignId: "campaign-b" }]);
    assert.equal(second.accepted, 1);
    assert.equal(second.duplicates.length, 1);
    assert.equal((await store.records()).length, 2);
  });
});

test("CSV import works and reports rejected rows", async () => {
  await withStore(async ({ store }) => {
    const csv = [
      "platform,campaignId,brandId,variantId,measuredAt,views,likes",
      "instagram,campaign-a,brand-a,variant-1,2026-12-14,500,20",
      "instagram,campaign-a,brand-a,variant-1,not-a-date,500,20",
    ].join("\n");

    const result = await store.import(csv, { importedBy: "operator", label: "week 50" });
    assert.equal(result.accepted, 1);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.batch.format, "csv");
    assert.equal(result.batch.label, "week 50");
  });
});

test("summary keeps platforms and campaigns separate", async () => {
  const summary = summarizeAnalytics([
    { platform: "tiktok", campaignId: "a", brandId: "brand-a", variantId: "v1", measuredAt: "2026-12-14T00:00:00.000Z", metrics: { views: 100, likes: 5 } },
    { platform: "instagram", campaignId: "a", brandId: "brand-a", variantId: "v1", measuredAt: "2026-12-14T00:00:00.000Z", metrics: { views: 50 } },
    { platform: "tiktok", campaignId: "b", brandId: "brand-b", variantId: "v2", measuredAt: "2026-12-15T00:00:00.000Z", metrics: { views: 10, saves: 2 } },
  ]);

  assert.equal(summary.recordCount, 3);
  assert.equal(summary.totals.views, 160);
  assert.equal(summary.byPlatform.tiktok.metrics.views, 110);
  assert.equal(summary.byCampaign.a.metrics.views, 150);
  assert.deepEqual(summary.byCampaign.a.variantIds, ["v1"]);
  assert.equal(summary.availability.saves, true);
  assert.equal(summary.availability.reach, false);
});

test("an import without any valid rows is refused", async () => {
  await withStore(async ({ store }) => {
    const result = await store.import([{ platform: "tiktok" }]);
    assert.equal(result.status, 400);
    assert.ok(result.error);
  });
});
