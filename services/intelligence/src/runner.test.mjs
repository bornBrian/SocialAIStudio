import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, rm } from "node:fs/promises";

import { createIntelligenceStore } from "./workspace.mjs";
import { createCampaignRunner } from "./runner.mjs";

const brand = {
  id: "brand-a",
  name: "Brand A",
  description: "Skincare app",
  defaultCategory: "skincare",
  defaultPlatform: "tiktok",
  voice: { tone: ["calm", "clinical"] },
  copy: { hashtags: ["#skincare"], disclaimer: "Preview only." },
  endCard: { cta: "Learn more" },
};

async function harness() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "intel-runner-"));
  const store = createIntelligenceStore({ dataDir, now: () => new Date("2026-12-14T12:00:00Z") });
  const packages = new Map();
  const jobs = new Map();
  let jobCounter = 0;
  const enqueued = [];
  const queue = {
    async enqueue({ brief, campaignId, options }) {
      enqueued.push({ brief, campaignId, options });
      jobCounter += 1;
      const job = { id: `job-${jobCounter}`, campaignId, status: "queued", stageLabel: "Queued", progress: 0 };
      jobs.set(job.id, job);
      packages.set(campaignId, { kind: "placeholder", brief, quality: 88 });
      packages.delete(campaignId);
      return { status: 202, job };
    },
    async get(id) {
      return jobs.get(id) ?? null;
    },
  };
  const campaignStore = {
    async list() {
      return { campaigns: [...packages.values()].map((entry) => entry.summary) };
    },
    async get(campaignId) {
      return packages.get(campaignId) ?? null;
    },
    async has(campaignId) {
      return packages.has(campaignId);
    },
  };
  const analytics = { async records() { return []; } };
  const runner = createCampaignRunner({
    store,
    brandStore: { async get(id) { return id === brand.id ? brand : null; }, async list() { return [brand]; } },
    campaignStore,
    queue,
    analytics,
    now: () => new Date("2026-12-14T12:00:00Z"),
    idFactory: () => "test",
  });

  await store.updateControls({ productionAutomation: true, maxProductionRetries: 1, maxResourceUnits: 5, maxCampaignsPerDay: 2 });

  const opportunity = {
    id: "opp-skin-barrier",
    kind: "verified",
    topic: "skin barrier repair",
    angle: "A measured look.",
    evidence: [{ title: "Skin barrier headline", url: "https://news.example/a", source: "Google News", ageDays: 1 }],
    relevance: 0.9,
    why: "Repeated headlines.",
  };

  await store.setDoc(brand.id, "research", { generatedAt: new Date().toISOString(), status: "live", history: [] });
  await store.setDoc(brand.id, "opportunities", { items: [opportunity], rejected: [] });

  return {
    dataDir,
    store,
    packages,
    jobs,
    queue,
    campaignStore,
    enqueued,
    runner,
    async createProposal() {
      const result = await runner.propose(brand.id, { max: 1 });
      return result.proposals[0];
    },
    async cleanup() {
      await rm(dataDir, { recursive: true, force: true });
    },
    setCampaign(campaignId, evaluation = {}) {
      packages.set(campaignId, {
        summary: {
          campaignId,
          brandId: brand.id,
          status: "approval_required",
          verifiedRender: evaluation.verified ?? true,
          qualityOverall: evaluation.quality ?? 88,
          qualityGrade: "A",
          durationSeconds: 20,
          createdAt: new Date().toISOString(),
        },
        quality: { overall: evaluation.quality ?? 88, grade: "A" },
        manifest: { render: { verified: evaluation.verified ?? true } },
        creativePlan: null,
      });
    },
  };
}

test("paused automation blocks a production run", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    await h.store.updateControls({ paused: true });
    const result = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    assert.equal(result.status, 409);
    assert.ok(result.gate.reasons.some((reason) => /paused/i.test(reason)));
  } finally {
    await h.cleanup();
  }
});

test("a run is queued and accepted only with a verified package above threshold", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    const started = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    assert.equal(started.status, 202);
    assert.equal(started.run.status, "queued");
    const options = h.enqueued.at(-1).options;
    assert.ok(options.historyFile.includes(`brands${path.sep}brand-a`));
    assert.ok(options.trendHistoryFile.includes(`brands${path.sep}brand-a`));
    assert.ok(options.usageFile.includes(`brands${path.sep}brand-a`));
    assert.ok(options.avoidAssetsFile.includes(`brands${path.sep}brand-a`));

    h.jobs.get(started.run.lastJobId).status = "succeeded";
    h.setCampaign(started.run.campaignId, { quality: 88 });
    const synced = await h.runner.sync({ brandId: brand.id });
    const run = synced.runs[0];

    assert.equal(run.status, "review_ready");
    assert.equal(run.evaluation.decision, "accepted");
    assert.equal(run.reviewPackage.humanReviewRequired, true);
    assert.equal(run.reviewPackage.publishingEnabled, false);

    const state = await h.store.brand(brand.id);
    assert.equal(state.proposals.items[0].status, "produced");
    assert.ok(state.runs.items[0].reviewPackage);
  } finally {
    await h.cleanup();
  }
});

test("weak quality is rejected with explicit reasons", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    const started = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    h.jobs.get(started.run.lastJobId).status = "succeeded";
    h.setCampaign(started.run.campaignId, { quality: 50 });
    const synced = await h.runner.sync({ brandId: brand.id });
    const run = synced.runs[0];

    assert.equal(run.status, "rejected");
    assert.equal(run.evaluation.decision, "rejected");
    assert.ok(run.evaluation.reasons.some((reason) => /below the internal threshold/i.test(reason)));
    assert.equal(run.reviewPackage.decision, "rejected");
    const state = await h.store.brand(brand.id);
    assert.equal(state.proposals.items[0].status, "quality_rejected");
  } finally {
    await h.cleanup();
  }
});

test("a failed stage retries without losing campaign history", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    const started = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    h.jobs.get(started.run.lastJobId).status = "failed";
    h.jobs.get(started.run.lastJobId).error = "render process failed";

    const firstSync = await h.runner.sync({ brandId: brand.id });
    const retried = firstSync.runs[0];
    assert.equal(retried.status, "retrying");
    assert.equal(retried.attempts, 2);
    assert.ok(retried.history.length >= 2);

    h.jobs.get(retried.lastJobId).status = "succeeded";
    h.setCampaign(retried.campaignId, { quality: 88 });
    const secondSync = await h.runner.sync({ brandId: brand.id });
    assert.equal(secondSync.runs[0].status, "review_ready");
    assert.equal(secondSync.runs[0].campaignId, started.run.campaignId);
    assert.ok(secondSync.runs[0].history.some((entry) => entry.status === "retrying"));
  } finally {
    await h.cleanup();
  }
});

test("after retries are exhausted the run requires operator recovery", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    const started = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    h.jobs.get(started.run.lastJobId).status = "failed";
    h.jobs.get(started.run.lastJobId).error = "first failure";
    await h.runner.sync({ brandId: brand.id });

    const state = await h.store.brand(brand.id);
    const retried = state.runs.items[0];
    h.jobs.get(retried.lastJobId).status = "failed";
    h.jobs.get(retried.lastJobId).error = "second failure";
    const synced = await h.runner.sync({ brandId: brand.id });
    const failed = synced.runs[0];

    assert.equal(failed.status, "failed");
    assert.equal(failed.recovery.required, true);
    assert.ok(/second failure/.test(failed.recovery.reason));

    await h.store.updateControls({ paused: true });
    const resume = await h.runner.sync({ brandId: brand.id });
    assert.equal(resume.runs.length, 0, "a paused runner does not start work");
  } finally {
    await h.cleanup();
  }
});

test("review decision is recorded without publishing", async () => {
  const h = await harness();
  try {
    const proposal = await h.createProposal();
    const started = await h.runner.startRun({ brandId: brand.id, proposalId: proposal.id });
    h.jobs.get(started.run.lastJobId).status = "succeeded";
    h.setCampaign(started.run.campaignId, { quality: 88 });
    await h.runner.sync({ brandId: brand.id });

    const result = await h.runner.decision({
      runId: started.run.id,
      decision: "accepted",
      note: "Checked quality and rights.",
    });
    assert.equal(result.status, 200);
    assert.equal(result.run.status, "approved_for_review");
    assert.equal(result.run.reviewDecision.publishingEnabled, false);
  } finally {
    await h.cleanup();
  }
});

test("zero-data learning creates a baseline experiment that needs measured outcomes", async () => {
  const h = await harness();
  try {
    const learning = await h.runner.learning(brand.id);
    assert.equal(learning.dataState, "no-data");
    const recommendation = learning.recommendations[0];
    const accepted = await h.runner.acceptRecommendation({
      brandId: brand.id,
      recommendationId: recommendation.id,
    });
    assert.equal(accepted.status, 201);

    const outcome = await h.runner.recordExperimentOutcome({
      brandId: brand.id,
      experimentId: accepted.experiment.id,
    });
    assert.equal(outcome.status, 409);
  } finally {
    await h.cleanup();
  }
});
