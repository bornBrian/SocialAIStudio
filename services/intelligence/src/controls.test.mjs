import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_CONTROLS,
  evaluateGate,
  normalizeControls,
  usageFromRuns,
  validateControlsPatch,
} from "./controls.mjs";

test("controls default closed for production and always require human review", () => {
  const controls = normalizeControls({});
  assert.equal(controls.productionAutomation, false);
  assert.equal(controls.researchAutomation, true);
  assert.equal(controls.humanReviewRequired, true);
  assert.equal(controls.paused, false);
});

test("human review cannot be disabled", () => {
  const result = validateControlsPatch(DEFAULT_CONTROLS, { humanReviewRequired: false });
  assert.ok(result.errors.some((error) => error.field === "humanReviewRequired"));
});

test("invalid numeric limits are rejected", () => {
  const result = validateControlsPatch(DEFAULT_CONTROLS, { maxCampaignsPerDay: 0 });
  assert.ok(result.errors.some((error) => error.field === "maxCampaignsPerDay"));
});

test("paused blocks research, proposals and production", () => {
  const controls = { ...DEFAULT_CONTROLS, paused: true, productionAutomation: true };
  for (const action of ["research", "proposals", "production"]) {
    const gate = evaluateGate({ controls, action, brandId: "brand-a" });
    assert.equal(gate.allowed, false);
    assert.ok(gate.reasons.some((reason) => /paused/i.test(reason)));
  }
});

test("daily campaign and resource limits are enforced", () => {
  const controls = { ...DEFAULT_CONTROLS, productionAutomation: true, maxCampaignsPerDay: 1, maxResourceUnits: 2 };
  const now = new Date("2026-12-14T12:00:00Z");
  const runs = [
    { brandId: "brand-a", createdAt: "2026-12-14T10:00:00Z", attempts: 2, campaignId: "c1" },
    { brandId: "brand-a", createdAt: "2026-12-12T10:00:00Z", attempts: 5, campaignId: "old" },
  ];
  const usage = usageFromRuns(runs, { now, brandId: "brand-a" });
  assert.equal(usage.campaigns, 1);
  assert.equal(usage.attempts, 2);

  const gate = evaluateGate({ controls, action: "production", usage, brandId: "brand-a" });
  assert.equal(gate.allowed, false);
  assert.ok(gate.reasons.some((reason) => /campaign limit/i.test(reason)));
  assert.ok(gate.reasons.some((reason) => /resource limit/i.test(reason)));
});

test("another brand's usage does not consume this brand's campaign limit", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const usage = usageFromRuns(
    [{ brandId: "brand-b", createdAt: "2026-12-14T10:00:00Z", attempts: 1, campaignId: "other" }],
    { now, brandId: "brand-a" },
  );
  assert.equal(usage.campaigns, 0);
  assert.equal(usage.attempts, 0);
});
