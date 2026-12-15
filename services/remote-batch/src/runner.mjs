/**
 * Headless campaign runner.
 *
 * It reuses the existing Phase 8.1 logic. It does not reimplement rendering,
 * quality checks, validation or publishing: `runCampaign` spawns the real
 * `services/orchestrator/src/campaign.mjs`, and `publish` calls the real
 * `executePublication` gate, which still refuses every upload in this phase.
 *
 * Safety order:
 *  1. quota governor  -> stop before expensive work, keep the queue
 *  2. lease           -> one owner only
 *  3. daily limits    -> per brand and per platform
 *  4. claim persisted -> a crash cannot silently lose a queued campaign
 *  5. idempotent send -> a retry cannot duplicate a public post
 */

import { evaluateQuota, canAffordRun, UNKNOWN_ACTIONS_REASON } from "./quota.mjs";
import { checkLimit, reserve, release, dayKey, DEFAULT_LIMITS } from "./limits.mjs";
import { decide, claim, confirmPublished, markFailed, markSkipped, publicationId, DEFAULT_POLICY } from "./idempotency.mjs";

export const STATE_FILE = "studio-state.json";
export const STATE_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_JOBS_PER_RUN = 2;
export const MAX_ATTEMPTS = 3;

export function emptyState() {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAt: null,
    paused: null,
    queue: { campaigns: [], publications: [] },
    counters: {},
    ledger: {},
    history: [],
  };
}

function iso(now) {
  return now().toISOString();
}

function due(campaign, nowMs) {
  if (!campaign || typeof campaign !== "object") return false;
  if (campaign.status !== "queued") return false;
  const at = campaign.dueAt ? new Date(campaign.dueAt).getTime() : 0;
  return Number.isFinite(at) ? at <= nowMs : true;
}

export function createRunner({
  state,
  leaseOwner,
  leaseTtlMs = 5_400_000,
  quotaInput = async () => ({}),
  runCampaign,
  publish,
  now = () => new Date(),
  logger = () => {},
  dryRun = true,
  limits = {},
  policy = {},
  maxJobsPerRun = DEFAULT_MAX_JOBS_PER_RUN,
  estimatedRunMinutes = 12,
  platforms = null,
} = {}) {
  if (!state) throw new Error("createRunner requires a state store.");
  if (typeof runCampaign !== "function") throw new Error("createRunner requires runCampaign.");
  if (typeof publish !== "function") throw new Error("createRunner requires publish.");

  const resolvedLimits = { ...DEFAULT_LIMITS, ...limits };
  const resolvedPolicy = { ...DEFAULT_POLICY, maxAttempts: MAX_ATTEMPTS, ...policy };

  async function loadState() {
    const read = await state.readDocument(STATE_FILE, emptyState());
    if (read.error) return read;
    const value = { ...emptyState(), ...(read.value ?? {}) };
    value.queue ??= { campaigns: [], publications: [] };
    value.queue.campaigns ??= [];
    value.queue.publications ??= [];
    value.counters ??= {};
    value.ledger ??= {};
    return { value };
  }

  async function saveState(mutator, message) {
    return state.updateDocument(
      STATE_FILE,
      (current) => {
        const value = { ...emptyState(), ...(current ?? {}) };
        value.queue ??= { campaigns: [], publications: [] };
        value.queue.campaigns ??= [];
        value.queue.publications ??= [];
        const next = mutator(value);
        if (next == null) return { next: null, result: { changed: false } };
        next.updatedAt = iso(now);
        return { next, result: { changed: true } };
      },
      { message: message ?? "chore(state): runner update" },
    );
  }

  function publishingPlatformsFor(campaign) {
    const wanted = Array.isArray(campaign.platforms) && campaign.platforms.length
      ? campaign.platforms
      : platforms ?? [];
    return wanted.filter((platform) => typeof platform === "string");
  }

  async function publishCampaign({ campaign, render, report }) {
    const brandId = String(campaign.brandId ?? "unknown");
    for (const platform of publishingPlatformsFor(campaign)) {
      const id = publicationId({ brandId, platform, campaignId: campaign.campaignId });
      const ledger = (await loadState()).value.ledger;
      const decision = decide({ ledger, id, now: now(), policy: resolvedPolicy });

      if (decision.action === "skip_published" || decision.action === "wait" || decision.action === "reconcile" || decision.action === "exhausted") {
        report.publishing.push({ id, platform, action: decision.action, reason: decision.reason, duplicated: false });
        continue;
      }

      const day = dayKey(now());
      const limit = checkLimit({
        counters: (await loadState()).value.counters,
        brandId,
        platform,
        day,
        limits: resolvedLimits,
      });
      if (!limit.allowed) {
        report.publishing.push({ id, platform, action: "deferred_limit", reason: limit.reasons.join(" "), duplicated: false });
        continue;
      }

      if (dryRun) {
        report.publishing.push({ id, platform, action: "dry_run_would_publish", duplicated: false });
        continue;
      }

      await saveState((value) => {
        value.counters = reserve({ counters: value.counters, brandId, platform, day, publicationId: id });
        value.ledger = claim({ ledger: value.ledger, id, at: now(), platform, campaignId: campaign.campaignId, brandId });
        return value;
      }, `chore(state): claim publication ${id}`);

      const result = await publish({
        publication: {
          id,
          platform,
          brandId,
          campaignId: campaign.campaignId,
          render: render ?? null,
          approval: campaign.approval ?? null,
        },
      });

      const published = Boolean(result?.published && result?.platformPostId);
      if (published) {
        await saveState((value) => {
          value.ledger = confirmPublished({
            ledger: value.ledger,
            id,
            platformPostId: result.platformPostId,
            confirmed: true,
            at: now(),
          }).ledger;
          return value;
        }, `chore(state): confirmed publication ${id}`);
        report.publishing.push({ id, platform, action: "published", platformPostId: result.platformPostId, duplicated: false });
        continue;
      }

      const reasons = Array.isArray(result?.reasons) ? result.reasons.join(" ") : "The publisher returned no confirmation.";
      await saveState((value) => {
        value.counters = release({ counters: value.counters, brandId, platform, day, publicationId: id });
        value.ledger = markFailed({ ledger: value.ledger, id, reason: reasons, at: now(), definite: true }).ledger;
        return value;
      }, `chore(state): publication ${id} not published`);
      report.publishing.push({ id, platform, action: "blocked_or_failed", reason: reasons, duplicated: false });
    }
  }

  async function runCampaignEntry({ campaign, report }) {
    const claimedAt = iso(now);
    const claimed = await saveState((value) => {
      const entry = value.queue.campaigns.find((item) => item.campaignId === campaign.campaignId);
      if (!entry) return null;
      if (entry.status !== "queued") return null;
      entry.status = "running";
      entry.claimedBy = leaseOwner;
      entry.claimedAt = claimedAt;
      entry.attempts = (Number(entry.attempts) || 0) + 1;
      return value;
    }, `chore(state): claim campaign ${campaign.campaignId}`);

    if (claimed?.result?.changed === false) {
      report.campaigns.push({ campaignId: campaign.campaignId, status: "skipped_claim", reason: "The campaign was claimed by another run." });
      return;
    }

    let outcome;
    try {
      outcome = dryRun
        ? { status: "dry_run", note: "The campaign process was not started." }
        : await runCampaign({ campaign });
    } catch (error) {
      outcome = { status: "failed", reason: String(error?.message ?? error).slice(0, 300) };
    }

    if (outcome?.status === "dry_run") {
      await saveState((value) => {
        const entry = value.queue.campaigns.find((item) => item.campaignId === campaign.campaignId);
        if (entry) {
          entry.status = "queued";
          entry.claimedBy = null;
          entry.claimedAt = null;
          entry.attempts = Math.max(0, (Number(entry.attempts) || 1) - 1);
        }
        return value;
      }, `chore(state): release dry-run claim ${campaign.campaignId}`);
      report.campaigns.push({ campaignId: campaign.campaignId, status: "dry_run" });
      return;
    }

    if (outcome?.status === "succeeded") {
      await saveState((value) => {
        const entry = value.queue.campaigns.find((item) => item.campaignId === campaign.campaignId);
        if (entry) {
          entry.status = "rendered";
          entry.renderedAt = iso(now);
          entry.render = outcome.render ?? null;
        }
        return value;
      }, `chore(state): campaign ${campaign.campaignId} rendered`);
      report.campaigns.push({ campaignId: campaign.campaignId, status: "rendered" });
      await publishCampaign({ campaign, render: outcome.render ?? null, report });
      return;
    }

    const attempts = (Number(campaign.attempts) || 0) + 1;
    const exhausted = attempts >= resolvedPolicy.maxAttempts;
    await saveState((value) => {
      const entry = value.queue.campaigns.find((item) => item.campaignId === campaign.campaignId);
      if (!entry) return null;
      entry.status = exhausted ? "failed" : "queued";
      entry.claimedBy = null;
      entry.claimedAt = null;
      entry.lastError = String(outcome?.reason ?? "The campaign did not complete.").slice(0, 300);
      entry.nextAttemptAt = exhausted ? null : new Date(now().getTime() + 30 * 60 * 1000).toISOString();
      return value;
    }, `chore(state): campaign ${campaign.campaignId} ${exhausted ? "failed" : "requeued"}`);

    report.campaigns.push({
      campaignId: campaign.campaignId,
      status: exhausted ? "failed" : "requeued",
      reason: String(outcome?.reason ?? "unknown").slice(0, 300),
    });
  }

  async function work() {
    const loaded = await loadState();
    if (loaded.error) {
      return { status: "aborted", reason: loaded.error, queued: null, note: "State was not overwritten." };
    }

    const before = loaded.value.queue.campaigns.length;
    const quotaSnapshot = await quotaInput();
    const quota = evaluateQuota(quotaSnapshot);
    const affordable = canAffordRun(estimatedRunMinutes, quotaSnapshot);
    const unknownOnly =
      quota.unknownActionsUsage &&
      quota.reasons.length === 1 &&
      quota.reasons[0] === UNKNOWN_ACTIONS_REASON;
    const dryRunOnUnknown = dryRun === true && unknownOnly;

    if ((!quota.allowProduction || !affordable.allowed) && !dryRunOnUnknown) {
      const reasons = [...new Set([...quota.reasons, ...(affordable.reason ? [affordable.reason] : [])])];
      await saveState((value) => {
        value.paused = {
          status: "paused_quota",
          reasons,
          at: iso(now),
          queuedCampaigns: value.queue.campaigns.length,
        };
        return value;
      }, "chore(state): pause for quota");
      logger("[batch] paused: free quota at the stop line. Queued work is preserved.");
      return {
        status: "paused_quota",
        reasons,
        queued: before,
        queuedAfter: before,
        usage: quota.usage,
        quotaUnknown: quota.unknownActionsUsage === true,
        note: quota.unknownActionsUsage
          ? "GitHub Actions monthly usage is unknown. Manual dry-runs are permitted; autonomous scheduling is not yet safe. No campaign was started. No plan was upgraded and no charge can start."
          : "No campaign was started. No plan was upgraded and no charge can start.",
      };
    }

    const nowMs = now().getTime();
    const runnable = loaded.value.queue.campaigns
      .filter((campaign) => due(campaign, nowMs))
      .sort((a, b) => String(a.dueAt ?? "").localeCompare(String(b.dueAt ?? "")))
      .slice(0, maxJobsPerRun);

    const report = {
      status: "ok",
      startedAt: iso(now),
      dryRun,
      queueBefore: before,
      quota: quota.usage,
      quotaUnknown: quota.unknownActionsUsage === true,
      campaigns: [],
      publishing: [],
      deferredLimits: [],
    };
    if (dryRunOnUnknown) {
      report.note =
        "Dry run only: GitHub Actions monthly usage is unknown, so autonomous scheduling is disabled. Manual dry-runs are permitted.";
    }

    for (const campaign of runnable) {
      const brandId = String(campaign.brandId ?? "unknown");
      const day = dayKey(now());
      const blocked = publishingPlatformsFor(campaign)
        .map((platform) => ({ platform, decision: checkLimit({ counters: loaded.value.counters, brandId, platform, day, limits: resolvedLimits }) }))
        .filter((entry) => !entry.decision.allowed);
      if (blocked.length) {
        report.deferredLimits.push({
          campaignId: campaign.campaignId,
          reasons: blocked.map((entry) => entry.decision.reasons.join(" ")),
        });
      }
      await runCampaignEntry({ campaign, report });
    }

    const after = await loadState();
    report.queueAfter = after.value?.queue?.campaigns?.length ?? null;
    report.queueDelta = (report.queueAfter ?? 0) - before;
    report.ledger = Object.keys(after.value?.ledger ?? {}).length;
    report.finishedAt = iso(now);
    return report;
  }

  return {
    async runOnce() {
      const lease = await state.acquireLease({ owner: leaseOwner, ttlMs: leaseTtlMs, runId: null });
      if (lease.error) return { status: "error", reason: lease.error };
      if (!lease.acquired) {
        return {
          status: "locked",
          holder: lease.holder ?? null,
          expiresAt: lease.expiresAt ?? null,
          note: "Another run holds the lease. This run did nothing.",
        };
      }

      try {
        const report = await work();
        return { ...report, lease: { owner: leaseOwner, sequence: lease.lease?.sequence ?? null } };
      } finally {
        const released = await state.releaseLease({ owner: leaseOwner, sequence: lease.lease?.sequence ?? null });
        logger(`[batch] lease released: ${released?.released === true ? "yes" : "no"}`);
      }
    },
  };
}
