/**
 * Publication idempotency ledger.
 *
 * A publication id is derived from the campaign and the platform slot, so the
 * same intended post always maps to the same record, across runs, restarts and
 * retries. The rule is simple: a record that may already be public is never
 * uploaded again. An unknown outcome is reconciled, not repeated.
 */

import { createHash } from "node:crypto";

export const STATES = Object.freeze([
  "planned",
  "claimed",
  "uploading",
  "published",
  "failed",
  "needs_reconcile",
  "skipped",
]);

export const DEFAULT_POLICY = Object.freeze({
  maxAttempts: 3,
  staleClaimMs: 45 * 60 * 1000,
  staleUploadMs: 30 * 60 * 1000,
});

export function publicationId({ brandId, platform, campaignId, slot = "primary" }) {
  const digest = createHash("sha256")
    .update([brandId, platform, campaignId, slot].map((value) => String(value ?? "")).join("\u0000"))
    .digest("hex")
    .slice(0, 24);
  return `pub_${digest}`;
}

function recordFor(ledger, id) {
  return ledger?.[id] ?? null;
}

/**
 * Decide what to do without touching a platform.
 * `publish` is the only action that can create a public post.
 */
export function decide({ ledger = {}, id, now = new Date(), policy = {} } = {}) {
  const resolved = { ...DEFAULT_POLICY, ...policy };
  const record = recordFor(ledger, id);
  const nowMs = now.getTime();

  if (!record) return { action: "publish", reason: "first_attempt", attempts: 0, id };
  if (record.state === "published") {
    return { action: "skip_published", reason: "already_published", attempts: record.attempts ?? 1, platformPostId: record.platformPostId ?? null, id };
  }
  if (record.state === "skipped") return { action: "skip_published", reason: record.reason ?? "skipped", attempts: record.attempts ?? 0, id };

  if (record.state === "needs_reconcile") {
    return { action: "reconcile", reason: record.reason ?? "unknown_outcome", attempts: record.attempts ?? 0, id };
  }

  if (record.state === "uploading" || record.state === "claimed") {
    const startedAt = new Date(record.startedAt ?? record.updatedAt ?? 0).getTime();
    const stale = nowMs - startedAt > resolved.staleClaimMs;
    if (!stale) {
      return { action: "wait", reason: "in_flight", attempts: record.attempts ?? 1, id };
    }
    return { action: "reconcile", reason: "stale_claim", attempts: record.attempts ?? 1, id };
  }

  const attempts = Number(record.attempts) || 0;
  if (attempts >= resolved.maxAttempts) {
    return { action: "exhausted", reason: "attempt_limit_reached", attempts, id };
  }
  return { action: "retry", reason: record.reason ?? "retry_after_failure", attempts, id };
}

/** Reserve the attempt before any network call. Persisted by the caller. */
export function claim({ ledger = {}, id, at = new Date(), platform, campaignId, brandId } = {}) {
  const next = structuredClone(ledger);
  const existing = next[id] ?? {};
  next[id] = {
    ...existing,
    id,
    platform: platform ?? existing.platform ?? null,
    campaignId: campaignId ?? existing.campaignId ?? null,
    brandId: brandId ?? existing.brandId ?? null,
    state: "uploading",
    attempts: (Number(existing.attempts) || 0) + 1,
    startedAt: at.toISOString(),
    updatedAt: at.toISOString(),
    history: [...(existing.history ?? []), { state: "uploading", at: at.toISOString() }].slice(-20),
  };
  return next;
}

export function confirmPublished({ ledger = {}, id, platformPostId, at = new Date(), confirmed = false } = {}) {
  const next = structuredClone(ledger);
  const existing = next[id] ?? { id, attempts: 1 };
  if (!confirmed || !platformPostId) {
    next[id] = {
      ...existing,
      state: "needs_reconcile",
      reason: "missing_platform_confirmation",
      updatedAt: at.toISOString(),
      history: [...(existing.history ?? []), { state: "needs_reconcile", at: at.toISOString() }].slice(-20),
    };
    return { ledger: next, record: next[id] };
  }
  next[id] = {
    ...existing,
    state: "published",
    platformPostId: String(platformPostId).slice(0, 200),
    publishedAt: at.toISOString(),
    updatedAt: at.toISOString(),
    history: [...(existing.history ?? []), { state: "published", at: at.toISOString() }].slice(-20),
  };
  return { ledger: next, record: next[id] };
}

/**
 * `definite: true` means the platform proved that no post exists, so a retry
 * is safe. Otherwise the outcome is unknown and the record needs reconciling.
 */
export function markFailed({ ledger = {}, id, reason, at = new Date(), definite = false, retryable = true } = {}) {
  const next = structuredClone(ledger);
  const existing = next[id] ?? { id };
  const state = definite ? "failed" : "needs_reconcile";
  next[id] = {
    ...existing,
    state,
    reason: String(reason ?? "unknown").slice(0, 200),
    retryable: definite ? retryable : false,
    updatedAt: at.toISOString(),
    history: [...(existing.history ?? []), { state, at: at.toISOString(), definite }].slice(-20),
  };
  return { ledger: next, record: next[id] };
}

export function markSkipped({ ledger = {}, id, reason, at = new Date() } = {}) {
  const next = structuredClone(ledger);
  const existing = next[id] ?? { id };
  next[id] = {
    ...existing,
    state: "skipped",
    reason: String(reason ?? "skipped").slice(0, 200),
    updatedAt: at.toISOString(),
  };
  return { ledger: next, record: next[id] };
}

export function summarize(ledger = {}) {
  const counts = {};
  for (const record of Object.values(ledger)) {
    counts[record.state] = (counts[record.state] ?? 0) + 1;
  }
  return {
    records: Object.keys(ledger).length,
    byState: counts,
    neverRepublished: !Object.values(ledger).some(
      (record) => record.state === "published" && (record.attempts ?? 0) > 1 && record.platformPostId == null,
    ),
  };
}
