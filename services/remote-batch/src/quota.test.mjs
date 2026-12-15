import assert from "node:assert/strict";
import test from "node:test";

import { evaluateQuota, canAffordRun, DEFAULTS } from "./quota.mjs";

test("a run is allowed well below the stop line", () => {
  const result = evaluateQuota({
    actions: { usedMinutes: 400, includedMinutes: 2000 },
    kv: { usedBytes: 100 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024, writesUsed: 100, writesLimit: 1000 },
  });

  assert.equal(result.allowProduction, true);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.reasons, []);
  assert.equal(result.usage.actionsMinutes.ratio, 0.2);
});

test("Actions minutes at 90 percent pause production and keep the queue", () => {
  const result = evaluateQuota({
    actions: { usedMinutes: 1800, includedMinutes: 2000 },
    kv: { usedBytes: 0, limitBytes: 1024 * 1024 * 1024, writesUsed: 0, writesLimit: 1000 },
  });

  assert.equal(result.allowProduction, false);
  assert.equal(result.status, "paused_quota");
  assert.match(result.reasons[0], /Actions minutes at 90%/);
  assert.equal(result.policy.queuePreserved, true);
  assert.equal(result.policy.upgradeAllowed, false);
});

test("KV storage at the stop line pauses production", () => {
  const result = evaluateQuota({
    kv: { usedBytes: 0.95 * 1024 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024, writesUsed: 0 },
  });
  assert.equal(result.allowProduction, false);
  assert.match(result.reasons.join(" "), /KV storage/);
});

test("KV daily writes at the stop line pause production", () => {
  const result = evaluateQuota({ kv: { writesUsed: 950, writesLimit: 1000 } });
  assert.equal(result.allowProduction, false);
  assert.match(result.reasons.join(" "), /KV writes/);
});

test("a payment method on the account stops expensive work", () => {
  const result = evaluateQuota({ actions: { paymentMethodPresent: true } });
  assert.equal(result.allowProduction, false);
  assert.match(result.reasons.join(" "), /payment method/);
});

test("the stop ratio is configurable but never above one", () => {
  assert.equal(evaluateQuota({}, { stopRatio: 0.5 }).policy.stopRatio, 0.5);
  assert.equal(evaluateQuota({}, { stopRatio: 2 }).policy.stopRatio, DEFAULTS.stopRatio);
});

test("a run is refused when the remaining minutes cannot cover it", () => {
  const allowed = canAffordRun(12, { actions: { usedMinutes: 100, includedMinutes: 2000 } });
  assert.equal(allowed.allowed, true);

  const refused = canAffordRun(12, { actions: { usedMinutes: 1790, includedMinutes: 2000 } });
  assert.equal(refused.allowed, false);
  assert.match(refused.reason, /only 10 minutes remain/);
});

test("missing Actions usage pauses production instead of assuming zero", () => {
  const result = evaluateQuota({ kv: { usedBytes: 0, writesUsed: 0 } });
  assert.equal(result.allowProduction, false);
  assert.equal(result.status, "paused_quota");
  assert.equal(result.unknownActionsUsage, true);
  assert.equal(result.usage.actionsMinutes.known, false);
  assert.equal(result.usage.actionsMinutes.used, null);
  assert.match(result.reasons.join(" "), /monthly usage is unknown/);
});

test("explicit zero Actions usage is accepted as measured", () => {
  const result = evaluateQuota({ actions: { usedMinutes: 0, includedMinutes: 2000 } });
  assert.equal(result.allowProduction, true);
  assert.equal(result.unknownActionsUsage, false);
});

test("the affordability check fails closed when usage is unknown", () => {
  const result = canAffordRun(12, { actions: { includedMinutes: 2000 } });
  assert.equal(result.allowed, false);
  assert.equal(result.usageKnown, false);
  assert.match(result.reason, /monthly usage is unknown/);
});
