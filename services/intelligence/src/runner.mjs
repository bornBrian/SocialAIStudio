/**
 * Autonomous campaign runner (Phase 7.9).
 *
 * The runner never invents a platform result. It asks the existing production
 * queue for a real campaign package, inspects the package, and records an
 * evidence-based accept/reject decision. Publishing and scheduling remain
 * disabled at every step.
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { validateBrief } from "../../orchestrator/src/brief.mjs";
import {
  buildProposals,
  briefFromProposal,
  explainCreativePlan,
} from "./proposals.mjs";
import { buildLearning } from "./learning.mjs";
import { evaluateGate, usageFromRuns } from "./controls.mjs";
import { runBrandResearch } from "./research.mjs";

export const QUALITY_THRESHOLD = 80;
const MAX_SYNC_RUNS = 25;

function iso(now) {
  return now().toISOString();
}

function sum(items, selector) {
  return items.reduce((total, item) => total + (Number(selector(item)) || 0), 0);
}

async function packageEvaluation({ detail, brandId, now = new Date() }) {
  const summary = detail?.summary ?? {};
  const quality = detail?.quality?.overall ?? summary.qualityOverall ?? null;
  const verified = summary.verifiedRender === true;
  const status = summary.status ?? "unknown";
  const duration = summary.durationSeconds ?? null;
  const reasons = [];
  let decision = "accepted";

  if (!detail) {
    decision = "rejected";
    reasons.push("The campaign package could not be read.");
  }
  if (!verified) {
    decision = "rejected";
    reasons.push("The render is not verified, so the package is not a usable production result.");
  }
  if (!Number.isFinite(quality)) {
    decision = "rejected";
    reasons.push("No creative quality score exists.");
  } else if (quality < QUALITY_THRESHOLD) {
    decision = "rejected";
    reasons.push(`Creative quality ${quality} is below the internal threshold ${QUALITY_THRESHOLD}.`);
  }
  if (status !== "approval_required") {
    decision = "rejected";
    reasons.push(`Campaign status is ${status}; expected approval_required.`);
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    decision = "rejected";
    reasons.push("The rendered duration is missing or zero.");
  }

  if (decision === "accepted") {
    reasons.push(`Creative quality ${quality} meets the threshold ${QUALITY_THRESHOLD}.`);
    reasons.push("The render is verified and the package still waits for human review.");
  }

  return {
    decision,
    threshold: QUALITY_THRESHOLD,
    quality,
    qualityGrade: detail?.quality?.grade ?? summary.qualityGrade ?? null,
    verifiedRender: verified,
    campaignStatus: status,
    durationSeconds: duration,
    reasons,
    evaluatedAt: now.toISOString(),
    brandId,
  };
}

export function createCampaignRunner({
  store,
  brandStore,
  campaignStore,
  queue,
  analytics,
  now = () => new Date(),
  idFactory = () => randomUUID().slice(0, 8),
} = {}) {
  if (!store || !brandStore || !campaignStore || !queue || !analytics) {
    throw new Error("createCampaignRunner needs store, brandStore, campaignStore, queue and analytics.");
  }

  async function brandOrThrow(brandId) {
    const brand = await brandStore.get(brandId);
    if (!brand) {
      const error = new Error(`Brand "${brandId}" was not found.`);
      error.status = 404;
      throw error;
    }
    return brand;
  }

  function productionOptions(brandId) {
    const directory = path.join(store.root, "brands", brandId, "production");
    return {
      historyFile: path.join(directory, "campaign-history.json"),
      trendHistoryFile: path.join(directory, "trend-history.json"),
      usageFile: path.join(directory, "creative-usage.json"),
      avoidAssetsFile: path.join(directory, "avoid-assets.json"),
    };
  }

  /**
   * Collects footage used by every other brand so this brand cannot reuse it.
   * Filenames only; no campaign content crosses the brand boundary.
   */
  async function writeCrossBrandAvoidList(brandId) {
    const directory = path.join(store.root, "brands", brandId, "production");
    const brands = await store.listBrands();
    const used = new Set();

    for (const otherId of brands) {
      if (otherId === brandId) continue;
      const file = path.join(store.root, "brands", otherId, "production", "campaign-history.json");
      try {
        const history = JSON.parse(await readFile(file, "utf8"));
        for (const campaign of history.campaigns ?? []) {
          for (const asset of campaign.assets ?? []) {
            if (asset?.filename) used.add(asset.filename);
          }
        }
      } catch {
        // No history for that brand yet.
      }
    }

    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "avoid-assets.json"),
      `${JSON.stringify([...used], null, 2)}\n`,
      "utf8",
    );
    return [...used];
  }

  async function campaignsFor(brandId) {
    const { campaigns } = await campaignStore.list();
    return campaigns.filter((campaign) => campaign.brandId === brandId);
  }

  async function recomputeLearning(brandId) {
    const [records, campaigns] = await Promise.all([
      analytics.records({ brandId }),
      campaignsFor(brandId),
    ]);
    return buildLearning({ brandId, analyticsRecords: records, campaigns, now: now() });
  }

  async function persistLearning(brandId, learning) {
    const state = await store.brand(brandId);
    const snapshots = [...(state.learning?.snapshots ?? []), learning].slice(-20);
    await store.setDoc(brandId, "learning", { snapshots });
    return learning;
  }

  async function checkGate(action, brandId, { runs = null } = {}) {
    const controls = await store.controls();
    const allRuns = runs ?? (await store.recentRuns({ limit: 200 }));
    const usage = usageFromRuns(allRuns, { now: now(), brandId });
    return evaluateGate({ controls, action, usage, brandId });
  }

  return {
    async controls() {
      return store.controls();
    },

    async updateControls(patch, { updatedBy } = {}) {
      return store.updateControls(patch, { updatedBy });
    },

    async workspace(brandId) {
      await brandOrThrow(brandId);
      const state = await store.brand(brandId);
      const learning = await recomputeLearning(brandId);
      return {
        ...state,
        learning: {
          ...state.learning,
          current: learning,
        },
        controls: await store.controls(),
        publishingEnabled: false,
        schedulingEnabled: false,
        humanReviewRequired: true,
      };
    },

    async overview() {
      const brands = await brandStore.list();
      const controls = await store.controls();
      const runs = await store.recentRuns({ limit: 100 });
      const workspaces = [];

      for (const brand of brands) {
        const state = await store.brand(brand.id);
        const learning = await recomputeLearning(brand.id);
        workspaces.push({
          brandId: brand.id,
          brandName: brand.name,
          research: state.research
            ? {
                generatedAt: state.research.generatedAt,
                status: state.research.status,
                statusLabel: state.research.statusLabel,
                queries: state.research.queries,
                opportunityCount: state.opportunities?.items?.length ?? 0,
                rejectedCount: state.opportunities?.rejected?.length ?? 0,
                metricsAvailable: false,
              }
            : null,
          opportunities: state.opportunities?.items?.slice(0, 8) ?? [],
          rejectedOpportunities: state.opportunities?.rejected?.slice(0, 8) ?? [],
          proposals: state.proposals?.items?.slice(-8).reverse() ?? [],
          runs: state.runs?.items?.slice(-8).reverse() ?? [],
          decisions: state.decisions?.items?.slice(-12).reverse() ?? [],
          experiments: state.experiments?.items?.slice(-8).reverse() ?? [],
          learning,
          latestAudit: state.audit?.items?.slice(-5).reverse() ?? [],
        });
      }

      return {
        generatedAt: iso(now),
        controls,
        brands,
        workspaces,
        runs,
        usage: {
          brand: usageFromRuns(runs, { now: now() }),
          attemptsLast24h: sum(runs, (run) => Math.max(1, Number(run.attempts) || 1)),
          paused: controls.paused,
        },
        policy: {
          publishingEnabled: false,
          schedulingEnabled: false,
          humanReviewRequired: true,
          livePlatformCalls: 0,
          paidServices: 0,
        },
        note:
          "Research uses keyless public headlines only. Learning uses measured analytics imports only. No metric or platform result is fabricated.",
      };
    },

    async research(brandId, { offline = false, fetchImpl } = {}) {
      const brand = await brandOrThrow(brandId);
      const gate = await checkGate("research", brandId, { runs: [] });
      if (!gate.allowed) return { status: 409, error: "Research automation is not allowed.", gate };

      const state = await store.brand(brandId);
      const result = await runBrandResearch({
        brand,
        brandId,
        offline,
        fetchImpl,
        now: now(),
        priorResearch: state.research,
      });

      const history = [
        ...(state.research?.history ?? []),
        {
          at: result.generatedAt,
          status: result.status,
          itemCount: result.research?.itemCount ?? 0,
          opportunityCount: result.opportunities.length,
        },
      ].slice(-20);

      await store.setDoc(brandId, "research", { ...result, history });
      await store.setDoc(brandId, "opportunities", {
        brandId,
        generatedAt: result.generatedAt,
        items: result.opportunities,
        rejected: result.rejected,
      });
      await store.audit(brandId, {
        action: "research",
        actor: "automation",
        offline,
        status: result.status,
        opportunityCount: result.opportunities.length,
      });

      return {
        status: 200,
        research: {
          generatedAt: result.generatedAt,
          status: result.status,
          statusLabel: result.statusLabel,
          queries: result.queries,
          opportunities: result.opportunities,
          rejected: result.rejected,
          caveats: result.caveats,
          metricsAvailable: false,
        },
      };
    },

    async propose(brandId, { max = 3 } = {}) {
      const brand = await brandOrThrow(brandId);
      const gate = await checkGate("proposals", brandId, { runs: [] });
      if (!gate.allowed) return { status: 409, error: "Proposal generation is not allowed.", gate };

      const state = await store.brand(brandId);
      if (!state.research) {
        return { status: 409, error: "Run research before generating proposals." };
      }

      const campaigns = await campaignsFor(brandId);
      const learning = await recomputeLearning(brandId);
      const built = buildProposals({
        brand,
        brandId,
        opportunities: state.opportunities?.items ?? [],
        proposals: state.proposals?.items ?? [],
        campaigns,
        learning,
        now: now(),
        max,
      });

      if (built.proposals.length > 0) {
        await store.updateCollection(brandId, "proposals", (existing) => ({
          ...existing,
          items: [...(existing.items ?? []), ...built.proposals].slice(-100),
        }));
        const decisions = built.proposals.flatMap((proposal) =>
          proposal.decisions.map((decision) => ({
            ...decision,
            proposalId: proposal.id,
            brandId,
            at: proposal.createdAt,
          })),
        );
        await store.updateCollection(brandId, "decisions", (existing) => ({
          ...existing,
          items: [...(existing.items ?? []), ...decisions].slice(-400),
        }));
      }

      await store.audit(brandId, {
        action: "propose",
        actor: "automation",
        created: built.proposals.map((proposal) => proposal.id),
        skipped: built.skipped,
      });

      return {
        status: built.proposals.length > 0 ? 201 : 200,
        proposals: built.proposals,
        skipped: built.skipped,
        reason: built.reason,
        learningState: learning.dataState,
      };
    },

    async startRun({ brandId, proposalId, offline = false, concepts = 3 }) {
      const brand = await brandOrThrow(brandId);
      const gate = await checkGate("production", brandId);
      if (!gate.allowed) {
        return { status: 409, error: "Production automation is not allowed.", gate };
      }
      if (gate.limits.maxProductionRetries < 0) {
        return { status: 409, error: "Retry policy is invalid." };
      }

      const state = await store.brand(brandId);
      const proposal = (state.proposals?.items ?? []).find((entry) => entry.id === proposalId);
      if (!proposal) return { status: 404, error: `Proposal "${proposalId}" was not found.` };
      if (proposal.status !== "proposed") {
        return { status: 409, error: `Proposal is ${proposal.status}, not proposed.` };
      }

      const date = iso(now).slice(0, 10).replace(/-/g, "");
      let sequence = 1;
      let campaignId = `${brand.id}-ai-${date}-${String(sequence).padStart(2, "0")}`;
      while (await campaignStore.has(campaignId)) {
        sequence += 1;
        campaignId = `${brand.id}-ai-${date}-${String(sequence).padStart(2, "0")}`;
        if (sequence > 50) return { status: 409, error: "Could not allocate a unique campaign id." };
      }

      let brief;
      try {
        brief = validateBrief(briefFromProposal({ proposal, brand, campaignId }), { brand, now: now() });
      } catch (error) {
        return { status: 400, error: `The proposal could not become a valid brief: ${error.message}` };
      }

      await writeCrossBrandAvoidList(brandId);
      const result = await queue.enqueue({
        brief,
        campaignId,
        options: {
          creative: true,
          offline: Boolean(offline),
          acquire: false,
          maxDownloads: null,
          concepts: Math.min(6, Math.max(2, Number(concepts) || 3)),
          ...productionOptions(brandId),
        },
      });

      if (result.error) return { status: result.status ?? 500, error: result.error };

      const run = {
        id: `run-${now().getTime()}-${idFactory()}`,
        brandId,
        proposalId,
        campaignId,
        createdAt: iso(now),
        updatedAt: iso(now),
        status: "queued",
        stageLabel: "Queued in the production pipeline",
        attempts: 1,
        maxAttempts: 1 + (await store.controls()).maxProductionRetries,
        jobIds: [result.job?.id ?? null].filter(Boolean),
        lastJobId: result.job?.id ?? null,
        brief,
        evaluation: null,
        reviewPackage: null,
        recovery: null,
        history: [
          {
            at: iso(now),
            status: "queued",
            actor: "automation",
            reason: `Proposal ${proposalId} handed to the existing production queue as ${campaignId}.`,
          },
        ],
      };

      await store.updateCollection(brandId, "runs", (existing) => ({
        ...existing,
        items: [...(existing.items ?? []), run].slice(-100),
      }));
      await store.updateCollection(brandId, "proposals", (existing) => ({
        ...existing,
        items: (existing.items ?? []).map((entry) =>
          entry.id === proposalId
            ? { ...entry, status: "in_production", runId: run.id, campaignId, updatedAt: iso(now) }
            : entry,
        ),
      }));
      await store.audit(brandId, {
        action: "production-start",
        actor: "automation",
        runId: run.id,
        campaignId,
        jobId: result.job?.id ?? null,
      });

      return { status: 202, run, job: result.job };
    },

    async sync({ brandId = null, runId = null } = {}) {
      const brandIds = brandId ? [brandId] : await store.listBrands();
      const updates = [];

      for (const id of brandIds) {
        const state = await store.brand(id);
        const runs = (state.runs?.items ?? [])
          .filter((run) => !runId || run.id === runId)
          .filter((run) => ["queued", "running", "retrying"].includes(run.status))
          .slice(-MAX_SYNC_RUNS);

        for (const run of runs) {
          const job = run.lastJobId ? await queue.get(run.lastJobId) : null;
          const campaign = await campaignStore.get(run.campaignId).catch(() => null);
          const next = { ...run, updatedAt: iso(now) };

          if (job && ["queued", "starting", "running", "cancelling"].includes(job.status)) {
            next.status = "running";
            next.stageLabel = job.stageLabel ?? "Production running";
            next.progress = job.progress ?? 0;
            next.history = [
              ...(run.history ?? []),
              { at: iso(now), status: "running", actor: "automation", reason: job.stageLabel ?? "stage update" },
            ].slice(-30);
            await replaceRun(id, next);
            updates.push(next);
            continue;
          }

          if (campaign && (job?.status === "succeeded" || !job)) {
            const evaluation = await packageEvaluation({ detail: campaign, brandId: id, now: now() });
            next.status = evaluation.decision === "accepted" ? "review_ready" : "rejected";
            next.stageLabel =
              evaluation.decision === "accepted" ? "Internal review package ready" : "Rejected by quality rules";
            next.progress = 100;
            next.evaluation = evaluation;
            next.reviewPackage = {
              runId: run.id,
              brandId: id,
              campaignId: run.campaignId,
              preparedAt: iso(now),
              decision: evaluation.decision,
              reasons: evaluation.reasons,
              evidence: {
                quality: evaluation.quality,
                verifiedRender: evaluation.verifiedRender,
                durationSeconds: evaluation.durationSeconds,
                campaignStatus: evaluation.campaignStatus,
              },
              humanReviewRequired: true,
              publishingEnabled: false,
              schedulingEnabled: false,
              note: "This package is ready for a person. It does not publish or schedule anything.",
            };
            next.history = [
              ...(run.history ?? []),
              {
                at: iso(now),
                status: next.status,
                actor: "automation",
                reason: evaluation.reasons.join(" "),
              },
            ].slice(-30);

            await replaceRun(id, next);
            await store.updateCollection(id, "proposals", (existing) => ({
              ...existing,
              items: (existing.items ?? []).map((entry) =>
                entry.id === run.proposalId
                  ? {
                      ...entry,
                      status: evaluation.decision === "accepted" ? "produced" : "quality_rejected",
                      updatedAt: iso(now),
                    }
                  : entry,
              ),
            }));
            if (campaign?.creativePlan) {
              const decisions = explainCreativePlan({
                plan: campaign.creativePlan,
                brief: run.brief,
                campaignId: run.campaignId,
                now: now(),
              });
              await store.updateCollection(id, "decisions", (existing) => ({
                ...existing,
                items: [...(existing.items ?? []), ...decisions].slice(-400),
              }));
            }
            await store.audit(id, {
              action: "production-evaluated",
              actor: "automation",
              runId: run.id,
              campaignId: run.campaignId,
              decision: evaluation.decision,
              quality: evaluation.quality,
            });
            updates.push(next);
            continue;
          }

          const failed = job && ["failed", "cancelled", "interrupted"].includes(job.status);
          if (failed) {
            const controls = await store.controls();
            const allRuns = await store.recentRuns({ limit: 200 });
            const usage = usageFromRuns(allRuns, { now: now(), brandId: id });
            const canRetry =
              !controls.paused &&
              controls.productionAutomation &&
              next.attempts < next.maxAttempts &&
              usage.attempts < controls.maxResourceUnits;

            if (canRetry) {
              const retry = await queue.enqueue({
                brief: run.brief,
                campaignId: run.campaignId,
                options: {
                  creative: true,
                  offline: false,
                  acquire: false,
                  maxDownloads: null,
                  concepts: 3,
                  ...productionOptions(id),
                },
              });
              if (!retry.error) {
                next.status = "retrying";
                next.attempts += 1;
                next.maxAttempts = 1 + controls.maxProductionRetries;
                next.lastJobId = retry.job?.id ?? null;
                next.jobIds = [...(run.jobIds ?? []), retry.job?.id].filter(Boolean);
                next.stageLabel = `Retry ${next.attempts} queued`;
                next.history = [
                  ...(run.history ?? []),
                  {
                    at: iso(now),
                    status: "retrying",
                    actor: "automation",
                    reason: `Production failed (${job.error ?? job.status}); retry ${next.attempts} of ${next.maxAttempts} queued. History kept.`,
                  },
                ].slice(-30);
                await replaceRun(id, next);
                await store.audit(id, {
                  action: "production-retry",
                  actor: "automation",
                  runId: run.id,
                  attempt: next.attempts,
                  jobId: retry.job?.id ?? null,
                });
                updates.push(next);
                continue;
              }
            }

            next.status = "failed";
            next.stageLabel = "Production failed";
            next.evaluation = null;
            next.recovery = {
              required: true,
              reason:
                job.error ??
                `Production job ended as ${job.status}; no verified package exists.`,
              attempts: next.attempts,
              maxAttempts: next.maxAttempts,
              detectedAt: iso(now),
              operatorAction: null,
            };
            next.history = [
              ...(run.history ?? []),
              {
                at: iso(now),
                status: "failed",
                actor: "automation",
                reason: `${next.recovery.reason} Recovery required before another attempt.`,
              },
            ].slice(-30);
            await replaceRun(id, next);
            await store.updateCollection(id, "proposals", (existing) => ({
              ...existing,
              items: (existing.items ?? []).map((entry) =>
                entry.id === run.proposalId ? { ...entry, status: "production_failed", updatedAt: iso(now) } : entry,
              ),
            }));
            await store.audit(id, {
              action: "production-failed",
              actor: "automation",
              runId: run.id,
              reason: next.recovery.reason,
            });
            updates.push(next);
            continue;
          }

          await replaceRun(id, next);
          updates.push(next);
        }
      }

      return { status: 200, runs: updates };
    },

    async retryRun({ runId, brandId }) {
      const id = brandId ?? (await findBrandForRun(store, runId));
      if (!id) return { status: 404, error: `Run "${runId}" was not found.` };
      const state = await store.brand(id);
      const run = (state.runs?.items ?? []).find((entry) => entry.id === runId);
      if (!run) return { status: 404, error: `Run "${runId}" was not found.` };
      if (run.status !== "failed") return { status: 409, error: `Only failed runs can be retried (this run is ${run.status}).` };
      if (run.recovery?.operatorAction === "acknowledge" && run.recovery?.required) {
        return { status: 409, error: "Acknowledge the recovery record before retrying." };
      }

      // A retry belongs to a campaign that already exists, so the daily new-
      // campaign limit does not apply. Pause, retry count and total resource
      // use still apply.
      const controls = await store.controls();
      const usage = usageFromRuns(await store.recentRuns({ limit: 200 }), { now: now(), brandId: id });
      const reasons = [];
      if (controls.paused) reasons.push("Automation is paused by the operator.");
      if (!controls.productionAutomation) reasons.push("Production automation is switched off.");
      if (run.attempts >= 1 + controls.maxProductionRetries) {
        reasons.push("The retry limit for this run has been reached.");
      }
      if (usage.attempts >= controls.maxResourceUnits) {
        reasons.push("The production resource limit is reached.");
      }
      if (reasons.length > 0) {
        return {
          status: 409,
          error: "Production retry is not allowed.",
          gate: { allowed: false, action: "production-retry", brandId: id, reasons },
        };
      }
      if (await campaignStore.has(run.campaignId)) {
        return { status: 409, error: "A campaign package already exists for this run. Sync it instead of retrying." };
      }

      await writeCrossBrandAvoidList(id);
      const result = await queue.enqueue({
        brief: run.brief,
        campaignId: run.campaignId,
        options: {
          creative: true,
          offline: false,
          acquire: false,
          maxDownloads: null,
          concepts: 3,
          ...productionOptions(id),
        },
      });
      if (result.error) return { status: result.status ?? 500, error: result.error };

      const next = {
        ...run,
        status: "retrying",
        updatedAt: iso(now),
        attempts: run.attempts + 1,
        lastJobId: result.job?.id ?? null,
        jobIds: [...(run.jobIds ?? []), result.job?.id].filter(Boolean),
        recovery: { ...(run.recovery ?? {}), operatorAction: "retry", required: false },
        history: [
          ...(run.history ?? []),
          {
            at: iso(now),
            status: "retrying",
            actor: "operator",
            reason: `Operator queued retry ${run.attempts + 1}. Campaign history was preserved.`,
          },
        ].slice(-30),
      };
      await replaceRun(id, next);
      await store.audit(id, { action: "production-retry", actor: "operator", runId, attempt: next.attempts });
      return { status: 202, run: next, job: result.job };
    },

    async decision({ runId, brandId, decision, note = "" }) {
      const id = brandId ?? (await findBrandForRun(store, runId));
      if (!id) return { status: 404, error: `Run "${runId}" was not found.` };
      if (!["accepted", "rejected", "changes_requested"].includes(decision)) {
        return { status: 400, error: "decision must be accepted, rejected or changes_requested." };
      }
      const state = await store.brand(id);
      const run = (state.runs?.items ?? []).find((entry) => entry.id === runId);
      if (!run) return { status: 404, error: `Run "${runId}" was not found.` };
      if (!["review_ready", "rejected"].includes(run.status)) {
        return { status: 409, error: `Run is ${run.status}; a review decision is not available.` };
      }

      const next = {
        ...run,
        status: decision === "accepted" ? "approved_for_review" : decision,
        updatedAt: iso(now),
        reviewDecision: {
          decision,
          note: String(note ?? "").slice(0, 1000),
          actor: "operator",
          at: iso(now),
          publishingEnabled: false,
          schedulingEnabled: false,
        },
        history: [
          ...(run.history ?? []),
          {
            at: iso(now),
            status: decision,
            actor: "operator",
            reason: String(note ?? "").slice(0, 500) || `Operator marked the review package ${decision}.`,
          },
        ].slice(-30),
      };
      await replaceRun(id, next);
      await store.audit(id, {
        action: "review-decision",
        actor: "operator",
        runId,
        decision,
        note: next.reviewDecision.note,
        publishingEnabled: false,
      });
      return {
        status: 200,
        run: next,
        note: "The review decision is recorded. Publishing and scheduling remain disabled.",
      };
    },

    async learning(brandId) {
      await brandOrThrow(brandId);
      const learning = await recomputeLearning(brandId);
      await persistLearning(brandId, learning);
      return learning;
    },

    async acceptRecommendation({ brandId, recommendationId, note = "" }) {
      await brandOrThrow(brandId);
      const learning = await recomputeLearning(brandId);
      const recommendation = learning.recommendations.find((entry) => entry.id === recommendationId);
      if (!recommendation) {
        return {
          status: 409,
          error:
            "This recommendation is not current. Refresh learning before accepting it; a zero-data recommendation cannot be invented.",
        };
      }

      const state = await store.brand(brandId);
      if ((state.experiments?.items ?? []).some((entry) => entry.recommendationId === recommendationId && entry.status !== "rejected")) {
        return { status: 409, error: "An experiment for this recommendation already exists." };
      }

      const experiment = {
        id: `exp-${now().getTime()}-${idFactory()}`,
        brandId,
        recommendationId,
        recommendation: recommendation.statement,
        hypothesis: recommendation.statement,
        intendedMetric: recommendation.metric ?? "views",
        evidenceLevel: recommendation.evidenceLevel,
        status: "accepted",
        acceptedAt: iso(now),
        acceptedBy: "operator",
        note: String(note ?? "").slice(0, 500),
        outcome: null,
        causation: "not established",
        publishingEnabled: false,
      };

      await store.updateCollection(brandId, "experiments", (existing) => ({
        ...existing,
        items: [...(existing.items ?? []), experiment].slice(-100),
      }));
      await store.audit(brandId, {
        action: "experiment-accepted",
        actor: "operator",
        experimentId: experiment.id,
        recommendationId,
      });
      return { status: 201, experiment };
    },

    async rejectRecommendation({ brandId, recommendationId, note = "" }) {
      await brandOrThrow(brandId);
      const experiment = {
        id: `exp-${now().getTime()}-${idFactory()}`,
        brandId,
        recommendationId,
        status: "rejected",
        rejectedAt: iso(now),
        rejectedBy: "operator",
        note: String(note ?? "").slice(0, 500),
        outcome: null,
        publishingEnabled: false,
      };
      await store.updateCollection(brandId, "experiments", (existing) => ({
        ...existing,
        items: [...(existing.items ?? []), experiment].slice(-100),
      }));
      await store.audit(brandId, {
        action: "experiment-rejected",
        actor: "operator",
        recommendationId,
      });
      return { status: 201, experiment };
    },

    async recordExperimentOutcome({ brandId, experimentId }) {
      await brandOrThrow(brandId);
      const state = await store.brand(brandId);
      const experiment = (state.experiments?.items ?? []).find((entry) => entry.id === experimentId);
      if (!experiment) return { status: 404, error: `Experiment "${experimentId}" was not found.` };
      if (experiment.status !== "accepted") {
        return { status: 409, error: `Experiment is ${experiment.status}; only an accepted experiment can receive an outcome.` };
      }

      const records = await analytics.records({ brandId });
      const metric = experiment.intendedMetric ?? "views";
      const withMetric = records.filter((record) => Number.isFinite(record.metrics?.[metric]));
      if (withMetric.length === 0) {
        return {
          status: 409,
          error: "No measured analytics value exists for this experiment. Import real analytics; outcome evidence is never invented.",
        };
      }

      const learning = await recomputeLearning(brandId);
      const values = withMetric.map((record) => record.metrics[metric]);
      const outcome = {
        at: iso(now),
        metric,
        mean: Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100,
        sampleSize: values.length,
        result: values.length >= 3 ? "reported" : "inconclusive-low-sample",
        conclusion:
          values.length >= 3
            ? "A measured result is recorded. It is evidence from this sample, not proof of causation."
            : "The sample is too small for a conclusion.",
        learningDataState: learning.dataState,
      };
      const next = { ...experiment, status: "completed", outcome };
      await store.updateCollection(brandId, "experiments", (existing) => ({
        ...existing,
        items: (existing.items ?? []).map((entry) => (entry.id === experimentId ? next : entry)),
      }));
      await store.audit(brandId, {
        action: "experiment-outcome",
        actor: "automation",
        experimentId,
        sampleSize: outcome.sampleSize,
      });
      return { status: 200, experiment: next };
    },
  };

  async function replaceRun(brandId, run) {
    await store.updateCollection(brandId, "runs", (existing) => ({
      ...existing,
      items: (existing.items ?? []).map((entry) => (entry.id === run.id ? run : entry)),
    }));
  }
}

async function findBrandForRun(store, runId) {
  const brands = await store.listBrands();
  for (const brandId of brands) {
    const state = await store.brand(brandId);
    if ((state.runs?.items ?? []).some((run) => run.id === runId)) return brandId;
  }
  return null;
}
