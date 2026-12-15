import assert from "node:assert/strict";
import test from "node:test";

import {
  publicationId,
  decide,
  claim,
  confirmPublished,
  markFailed,
  markSkipped,
  summarize,
} from "./idempotency.mjs";

const now = new Date("2026-12-14T10:00:00.000Z");

test("the publication id is stable for the same intent", () => {
  const a = publicationId({ brandId: "clearskin-ai", platform: "tiktok", campaignId: "camp-1" });
  const b = publicationId({ brandId: "clearskin-ai", platform: "tiktok", campaignId: "camp-1" });
  const c = publicationId({ brandId: "clearskin-ai", platform: "tiktok", campaignId: "camp-2" });

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^pub_[0-9a-f]{24}$/);
});

test("a first attempt is published", () => {
  const decision = decide({ ledger: {}, id: "pub_a", now });
  assert.equal(decision.action, "publish");
});

test("a published record is never published again", () => {
  const { ledger } = confirmPublished({
    ledger: claim({ ledger: {}, id: "pub_a", at: now }),
    id: "pub_a",
    platformPostId: "post-123",
    confirmed: true,
    at: now,
  });

  const decision = decide({ ledger, id: "pub_a", now });
  assert.equal(decision.action, "skip_published");
  assert.equal(decision.platformPostId, "post-123");
});

test("a confirmation without a platform id becomes a reconciliation, not a publish", () => {
  const { ledger, record } = confirmPublished({
    ledger: claim({ ledger: {}, id: "pub_a", at: now }),
    id: "pub_a",
    platformPostId: null,
    confirmed: true,
  });

  assert.equal(record.state, "needs_reconcile");
  assert.equal(decide({ ledger, id: "pub_a", now }).action, "reconcile");
});

test("an in-flight upload is not started twice", () => {
  const ledger = claim({ ledger: {}, id: "pub_a", at: new Date("2026-12-14T09:55:00.000Z") });
  assert.equal(decide({ ledger, id: "pub_a", now }).action, "wait");
});

test("a stale claim is reconciled, never blindly repeated", () => {
  const ledger = claim({ ledger: {}, id: "pub_a", at: new Date("2026-12-14T08:00:00.000Z") });
  const decision = decide({ ledger, id: "pub_a", now });
  assert.equal(decision.action, "reconcile");
  assert.equal(decision.reason, "stale_claim");
});

test("a definite failure may be retried", () => {
  const claimed = claim({ ledger: {}, id: "pub_a", at: now });
  const { ledger } = markFailed({ ledger: claimed, id: "pub_a", reason: "http_500", at: now, definite: true });
  assert.equal(decide({ ledger, id: "pub_a", now }).action, "retry");
});

test("an unknown failure is reconciled, not retried", () => {
  const claimed = claim({ ledger: {}, id: "pub_a", at: now });
  const { ledger } = markFailed({ ledger: claimed, id: "pub_a", reason: "timeout", at: now, definite: false });
  assert.equal(decide({ ledger, id: "pub_a", now }).action, "reconcile");
});

test("the attempt limit stops an endless retry loop", () => {
  let ledger = {};
  for (let index = 0; index < 3; index += 1) {
    ledger = claim({ ledger, id: "pub_a", at: now });
    ledger = markFailed({ ledger, id: "pub_a", reason: "http_500", at: now, definite: true }).ledger;
  }
  const decision = decide({ ledger, id: "pub_a", now });
  assert.equal(decision.action, "exhausted");
});

test("a claim increments the attempt count and records history", () => {
  const ledger = claim({ ledger: {}, id: "pub_a", at: now, platform: "tiktok", brandId: "clearskin-ai" });
  assert.equal(ledger.pub_a.attempts, 1);
  assert.equal(ledger.pub_a.state, "uploading");
  assert.equal(ledger.pub_a.history.length, 1);
});

test("a skipped record is not published and keeps its reason", () => {
  const { ledger } = markSkipped({ ledger: {}, id: "pub_a", reason: "publishing gate closed", at: now });
  const decision = decide({ ledger, id: "pub_a", now });
  assert.equal(decision.action, "skip_published");
  assert.equal(decision.reason, "publishing gate closed");
});

test("the summary counts states and flags duplicate risk", () => {
  let ledger = claim({ ledger: {}, id: "pub_a", at: now });
  ledger = confirmPublished({ ledger, id: "pub_a", platformPostId: "p1", confirmed: true, at: now }).ledger;
  ledger = claim({ ledger, id: "pub_b", at: now });

  const summary = summarize(ledger);
  assert.equal(summary.records, 2);
  assert.equal(summary.byState.published, 1);
  assert.equal(summary.byState.uploading, 1);
  assert.equal(summary.neverRepublished, true);
});
