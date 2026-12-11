import test from "node:test";
import assert from "node:assert/strict";

import {
  assetKeyFor,
  evaluatePublishing,
  formatGateReport,
  GATE_IDS,
} from "./publishing-gate.mjs";

const approvedAsset = {
  assetKey: "pexels:4351016",
  pexelsVideoId: 4351016,
  approvedForPublishing: true,
  rightsReview: "approved",
  modelReleaseStatus: "verified",
  propertyReleaseStatus: "not-required",
  trademarkReviewStatus: "approved",
};

const brand = { publishing: { approved: true } };

function allGates() {
  return Object.fromEntries(GATE_IDS.map((id) => [id, true]));
}

const approval = {
  assetKey: "pexels:4351016",
  approvedBy: "human@example.com",
  approvedAt: "2026-12-11T00:00:00.000Z",
  scope: "tiktok",
};

test("publishing is blocked with no approvals at all", () => {
  const result = evaluatePublishing({});

  assert.equal(result.publishable, false);
  assert.deepEqual(result.openGates.sort(), [...GATE_IDS].sort());
});

test("all gates plus complete asset evidence allows publishing", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: approvedAsset,
    brand,
    platform: "tiktok",
    approval,
  });

  assert.equal(result.publishable, true, result.summary);
  assert.deepEqual(result.blockers, []);
});

test("a Pexels licence alone never clears release gates", () => {
  const result = evaluatePublishing({
    gates: { ...allGates(), modelRelease: false, propertyRelease: false },
    asset: {
      pexelsVideoId: 1,
      licenseStatus: "pexels-license-family-declared",
      approvedForPublishing: true,
      rightsReview: "approved",
      modelReleaseStatus: "not-verified",
      propertyReleaseStatus: "not-verified",
      trademarkReviewStatus: "approved",
    },
    brand,
    platform: "tiktok",
    approval: { ...approval, assetKey: "pexels:1" },
  });

  assert.equal(result.publishable, false);
  assert.ok(result.openGates.includes("modelRelease"));
  assert.ok(result.openGates.includes("propertyRelease"));
});

test("missing asset evidence fails closed even when gates are asserted", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    brand,
    platform: "tiktok",
    approval,
  });

  assert.equal(result.publishable, false);
  assert.ok(result.openGates.includes("licenseVerified"));
  assert.ok(result.openGates.includes("modelRelease"));
  assert.ok(result.openGates.includes("propertyRelease"));
  assert.ok(result.openGates.includes("trademarkReview"));
});

test("absent individual evidence fields fail closed", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: {
      pexelsVideoId: 2,
      approvedForPublishing: true,
      rightsReview: "approved",
      // modelReleaseStatus, propertyReleaseStatus, trademarkReviewStatus missing
    },
    brand,
    platform: "tiktok",
    approval: { ...approval, assetKey: "pexels:2" },
  });

  assert.equal(result.publishable, false);
  assert.ok(result.openGates.includes("modelRelease"));
  assert.ok(result.openGates.includes("propertyRelease"));
  assert.ok(result.openGates.includes("trademarkReview"));
});

test("an approval for a different asset is rejected", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: approvedAsset,
    brand,
    platform: "tiktok",
    approval: { ...approval, assetKey: "pexels:999" },
  });

  assert.equal(result.publishable, false);
  assert.ok(
    result.blockers.some((blocker) =>
      /Approval is for "pexels:999", not "pexels:4351016"/.test(blocker.reason),
    ),
  );
});

test("an approval without an asset key is rejected", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: approvedAsset,
    brand,
    platform: "tiktok",
    approval: { ...approval, assetKey: undefined },
  });

  assert.equal(result.publishable, false);
  assert.ok(
    result.blockers.some((blocker) => /missing "assetKey"/.test(blocker.reason)),
  );
});

test("an approval scoped to one platform does not cover another", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: approvedAsset,
    brand,
    platform: "reels",
    approval,
  });

  assert.equal(result.publishable, false);
  assert.ok(result.openGates.includes("platformIntegration"));
});

test("expired approval is rejected", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: approvedAsset,
    brand,
    platform: "tiktok",
    approval: { ...approval, expiresAt: "2026-01-01T00:00:00.000Z" },
    now: new Date("2026-12-11T00:00:00.000Z"),
  });

  assert.equal(result.publishable, false);
  assert.ok(result.blockers.some((blocker) => /expired/.test(blocker.reason)));
});

test("asset-level provenance overrides optimistic booleans", () => {
  const result = evaluatePublishing({
    gates: allGates(),
    asset: { ...approvedAsset, rightsReview: "not-reviewed" },
    brand,
    platform: "tiktok",
    approval,
  });

  assert.equal(result.publishable, false);
  assert.ok(result.openGates.includes("licenseVerified"));
});

test("asset identity falls back to the Pexels id", () => {
  assert.equal(assetKeyFor({ pexelsVideoId: 7 }), "pexels:7");
  assert.equal(assetKeyFor({ pexelsVideoId: "7" }), "pexels:7");
  assert.equal(assetKeyFor({ pexelsVideoId: "" }), null);
  assert.equal(assetKeyFor({}), null);
  assert.equal(assetKeyFor(null), null);
});

test("gate report lists every gate", () => {
  const report = formatGateReport(
    evaluatePublishing({
      gates: allGates(),
      asset: approvedAsset,
      brand,
      platform: "tiktok",
      approval,
    }),
  );

  for (const id of GATE_IDS) {
    assert.match(report, new RegExp(id));
  }

  assert.match(report, /ALLOWED/);
});
