import test from "node:test";
import assert from "node:assert/strict";

import { buildLearning, recordExperimentOutcome } from "./learning.mjs";

const campaigns = [
  { campaignId: "a1", brandId: "brand-a", format: "short-form-tips", objective: "retention", qualityOverall: 88 },
  { campaignId: "a2", brandId: "brand-a", format: "myth-vs-fact", objective: "education", qualityOverall: 82 },
  { campaignId: "b1", brandId: "brand-b", format: "short-form-tips", objective: "retention", qualityOverall: 90 },
];

function record(campaignId, brandId, views, likes, measuredAt = "2026-12-10T00:00:00Z") {
  return {
    platform: "tiktok",
    campaignId,
    brandId,
    measuredAt,
    metrics: { views, likes, comments: 1 },
  };
}

const now = new Date("2026-12-14T12:00:00Z");

test("no data is reported as no data, not as zero performance", () => {
  const learning = buildLearning({ brandId: "brand-a", analyticsRecords: [], campaigns, now });
  assert.equal(learning.dataState, "no-data");
  assert.equal(learning.recordCount, 0);
  assert.equal(learning.recommendations[0].type, "collect-baseline");
  assert.equal(learning.recommendations[0].confidence, "none");
});

test("zero-valued records are identified without pretending they are results", () => {
  const learning = buildLearning({
    brandId: "brand-a",
    analyticsRecords: [{ ...record("a1", "brand-a", 0, 0), metrics: { views: 0, likes: 0 } }],
    campaigns,
    now,
  });
  assert.equal(learning.dataState, "zero-valued");
  assert.equal(learning.observations.length, 0);
  assert.ok(learning.recommendations.some((entry) => entry.type === "collect-more-data"));
});

test("low data does not produce a format winner", () => {
  const learning = buildLearning({
    brandId: "brand-a",
    analyticsRecords: [record("a1", "brand-a", 1000, 100), record("a2", "brand-a", 400, 20)],
    campaigns,
    now,
  });
  assert.equal(learning.dataState, "low-data");
  assert.equal(learning.observations.length, 0);
  assert.ok(learning.recommendations.every((entry) => entry.type !== "test-format"));
});

test("sufficient data yields correlations and experiments, never causation", () => {
  const records = [
    record("a1", "brand-a", 1000, 100),
    record("a1", "brand-a", 1200, 120),
    record("a2", "brand-a", 1000, 10),
    record("a2", "brand-a", 1100, 12),
    record("a1", "brand-a", 900, 90),
    record("a2", "brand-a", 1000, 9),
  ];
  const learning = buildLearning({ brandId: "brand-a", analyticsRecords: records, campaigns, now });

  assert.equal(learning.dataState, "sufficient-data");
  assert.ok(learning.observations.length > 0);
  assert.ok(learning.observations.every((entry) => entry.interpretation === "correlation, not evidence of causation"));
  const recommendation = learning.recommendations.find((entry) => entry.type === "test-format");
  assert.ok(recommendation);
  assert.equal(recommendation.causation, "not established");
  assert.equal(recommendation.confidence, "low");
});

test("brand isolation: another brand's records and campaigns are excluded", () => {
  const learning = buildLearning({
    brandId: "brand-a",
    analyticsRecords: [
      record("a1", "brand-a", 100, 5),
      record("b1", "brand-b", 999999, 90000),
    ],
    campaigns,
    now,
  });

  assert.equal(learning.recordCount, 1);
  assert.equal(learning.byFormat.length, 1);
  assert.equal(learning.byFormat[0].format, "short-form-tips");
  assert.ok(learning.totals.views.total < 999999);
});

test("an experiment outcome needs measured records", () => {
  const learning = buildLearning({ brandId: "brand-a", analyticsRecords: [], campaigns, now });
  const missing = recordExperimentOutcome({ experiment: { intendedMetric: "views" }, learning });
  assert.equal(missing.status, 409);

  const present = recordExperimentOutcome({
    experiment: { intendedMetric: "views" },
    learning: { dataState: "low-data" },
    outcomeRecords: [record("a1", "brand-a", 500, 10)],
    now,
  });
  assert.equal(present.status, 200);
  assert.equal(present.experiment.outcome.result, "inconclusive-low-sample");
});
