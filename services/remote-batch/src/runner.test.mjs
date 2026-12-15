import assert from "node:assert/strict";
import test from "node:test";

import { createRunner, emptyState } from "./runner.mjs";
import { publicationId } from "./idempotency.mjs";

function createFakeState(initial = emptyState(), { blockedBy = null } = {}) {
  let doc = structuredClone(initial);
  let lease = null;
  const calls = { reads: 0, writes: 0 };

  return {
    get doc() {
      return doc;
    },
    get lease() {
      return lease;
    },
    calls,
    async readDocument() {
      calls.reads += 1;
      return { value: structuredClone(doc) };
    },
    async updateDocument(_file, mutator) {
      const outcome = await mutator(structuredClone(doc));
      if (!outcome || outcome.next == null) return { ok: true, unchanged: true, result: outcome?.result };
      doc = structuredClone(outcome.next);
      calls.writes += 1;
      return { ok: true, result: outcome.result, sha: `sha-${calls.writes}` };
    },
    async acquireLease({ owner, ttlMs }) {
      if (blockedBy) return blockedBy;
      if (lease && lease.owner !== owner && new Date(lease.expiresAt) > new Date()) {
        return { acquired: false, holder: lease.owner, expiresAt: lease.expiresAt };
      }
      lease = {
        owner,
        sequence: (lease?.sequence ?? 0) + 1,
        acquiredAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      };
      return { acquired: true, lease };
    },
    async releaseLease({ owner, sequence }) {
      const released = Boolean(lease && lease.owner === owner && lease.sequence === sequence);
      if (released) lease = null;
      return { released };
    },
  };
}

const now = () => new Date("2026-12-14T10:00:00.000Z");

function queuedCampaign(overrides = {}) {
  return {
    campaignId: "camp-1",
    brandId: "clearskin-ai",
    dueAt: "2026-12-14T09:00:00.000Z",
    status: "queued",
    platforms: ["tiktok"],
    attempts: 0,
    brief: { brand: "clearskin-ai" },
    ...overrides,
  };
}

function runnerFor(state, options = {}) {
  return createRunner({
    state,
    leaseOwner: "run-test",
    leaseTtlMs: 3_600_000,
    quotaInput: options.quotaInput ?? (async () => ({ actions: { usedMinutes: 10, includedMinutes: 2000 } })),
    runCampaign: options.runCampaign ?? (async () => ({ status: "succeeded", render: { path: "render.mp4", bytes: 11_000_000 } })),
    publish: options.publish ?? (async () => ({ published: false, blocked: true, reasons: ["Live publishing is disabled by policy."] })),
    now,
    dryRun: options.dryRun ?? false,
    platforms: ["tiktok", "instagram", "youtube"],
    logger: () => {},
    limits: options.limits,
    maxJobsPerRun: options.maxJobsPerRun ?? 2,
  });
}

test("a quota stop pauses production and keeps every queued campaign", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });
  let campaignsRun = 0;

  const report = await runnerFor(state, {
    quotaInput: async () => ({ actions: { usedMinutes: 1900, includedMinutes: 2000 } }),
    runCampaign: async () => {
      campaignsRun += 1;
      return { status: "succeeded" };
    },
  }).runOnce();

  assert.equal(report.status, "paused_quota");
  assert.equal(campaignsRun, 0);
  assert.equal(report.queuedAfter, 1);
  assert.equal(state.doc.queue.campaigns[0].status, "queued");
  assert.equal(state.doc.paused.status, "paused_quota");
  assert.match(report.note, /No plan was upgraded/);
});

test("a second owner does nothing while the lease is held", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } }, {
    blockedBy: { acquired: false, holder: "run-other", expiresAt: "2026-12-14T11:00:00.000Z" },
  });
  let campaignsRun = 0;

  const report = await runnerFor(state, {
    runCampaign: async () => {
      campaignsRun += 1;
      return { status: "succeeded" };
    },
  }).runOnce();

  assert.equal(report.status, "locked");
  assert.equal(report.holder, "run-other");
  assert.equal(campaignsRun, 0);
});

test("a successful campaign is rendered and every platform passes through the closed gate", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });
  const published = [];

  const report = await runnerFor(state, {
    publish: async ({ publication }) => {
      published.push(publication.platform);
      return { published: false, blocked: true, reasons: ["Live publishing is disabled by code."] };
    },
  }).runOnce();

  assert.equal(report.status, "ok");
  assert.equal(report.campaigns[0].status, "rendered");
  assert.deepEqual(published, ["tiktok"]);
  assert.equal(report.publishing[0].action, "blocked_or_failed");
  assert.match(report.publishing[0].reason, /disabled/);

  const id = publicationId({ brandId: "clearskin-ai", platform: "tiktok", campaignId: "camp-1" });
  assert.equal(state.doc.ledger[id].state, "failed");
  assert.equal(state.doc.queue.campaigns[0].status, "rendered");
  assert.equal(state.doc.counters["2026-12-14"]["clearskin-ai"].tiktok, 0, "a blocked call gives its slot back");
});

test("a campaign failure is requeued, never discarded", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });

  const report = await runnerFor(state, {
    runCampaign: async () => ({ status: "failed", reason: "ffmpeg exited with code 1" }),
  }).runOnce();

  assert.equal(report.status, "ok");
  assert.equal(report.campaigns[0].status, "requeued");
  assert.equal(state.doc.queue.campaigns.length, 1);
  assert.equal(state.doc.queue.campaigns[0].status, "queued");
  assert.equal(state.doc.queue.campaigns[0].lastError, "ffmpeg exited with code 1");
  assert.ok(state.doc.queue.campaigns[0].nextAttemptAt);
});

test("the third failure marks the campaign failed but keeps the record", async () => {
  const state = createFakeState({
    ...emptyState(),
    queue: { campaigns: [queuedCampaign({ attempts: 2 })], publications: [] },
  });

  const report = await runnerFor(state, {
    runCampaign: async () => ({ status: "failed", reason: "still failing" }),
  }).runOnce();

  assert.equal(report.campaigns[0].status, "failed");
  assert.equal(state.doc.queue.campaigns.length, 1);
  assert.equal(state.doc.queue.campaigns[0].status, "failed");
});

test("a published publication is never sent twice", async () => {
  const id = publicationId({ brandId: "clearskin-ai", platform: "tiktok", campaignId: "camp-1" });
  const state = createFakeState({
    ...emptyState(),
    queue: { campaigns: [queuedCampaign()], publications: [] },
    ledger: { [id]: { id, state: "published", platformPostId: "post-9", attempts: 1 } },
  });
  let publishCalls = 0;

  const report = await runnerFor(state, {
    publish: async () => {
      publishCalls += 1;
      return { published: true, platformPostId: "should-not-happen" };
    },
  }).runOnce();

  assert.equal(publishCalls, 0);
  assert.equal(report.publishing[0].action, "skip_published");
  assert.equal(state.doc.ledger[id].platformPostId, "post-9");
});

test("the daily limit defers a campaign and keeps it queued", async () => {
  const state = createFakeState({
    ...emptyState(),
    queue: { campaigns: [queuedCampaign()], publications: [] },
    counters: { "2026-12-14": { "clearskin-ai": { tiktok: 1 }, __total: 1 } },
  });

  const report = await runnerFor(state, { limits: { perPlatformPerDay: 1, totalPerDay: 5 } }).runOnce();
  assert.equal(report.deferredLimits.length, 1);
  assert.match(report.deferredLimits[0].reasons.join(" "), /limit 1/);
});

test("a dry run starts no process and sends nothing", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });
  let started = 0;
  let published = 0;

  const report = await runnerFor(state, {
    dryRun: true,
    runCampaign: async () => {
      started += 1;
      return { status: "succeeded" };
    },
    publish: async () => {
      published += 1;
      return { published: true, platformPostId: "x" };
    },
  }).runOnce();

  assert.equal(report.dryRun, true);
  assert.equal(started, 0);
  assert.equal(published, 0);
  assert.equal(state.doc.queue.campaigns[0].status, "queued");
  assert.equal(state.doc.queue.campaigns[0].attempts, 0);
});

test("the lease is released after a run", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [], publications: [] } });
  await runnerFor(state).runOnce();
  assert.equal(state.lease, null);
});

test("a state read error aborts without writing", async () => {
  const state = createFakeState();
  state.readDocument = async () => ({ error: "state_corrupt", quarantinedTo: "quarantine/x.json" });

  const report = await runnerFor(state).runOnce();
  assert.equal(report.status, "aborted");
  assert.equal(report.note, "State was not overwritten.");
});

test("unknown Actions usage pauses autonomous production", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });
  let campaignsRun = 0;

  const report = await runnerFor(state, {
    quotaInput: async () => ({ actions: { includedMinutes: 2000 } }),
    runCampaign: async () => {
      campaignsRun += 1;
      return { status: "succeeded" };
    },
  }).runOnce();

  assert.equal(report.status, "paused_quota");
  assert.equal(report.quotaUnknown, true);
  assert.equal(campaignsRun, 0);
  assert.equal(state.doc.paused.status, "paused_quota");
  assert.equal(state.doc.queue.campaigns[0].status, "queued");
  assert.match(report.note, /Manual dry-runs are permitted/);
});

test("a manual dry run is permitted while Actions usage is unknown", async () => {
  const state = createFakeState({ ...emptyState(), queue: { campaigns: [queuedCampaign()], publications: [] } });
  let started = 0;

  const report = await runnerFor(state, {
    dryRun: true,
    quotaInput: async () => ({ actions: { includedMinutes: 2000 } }),
    runCampaign: async () => {
      started += 1;
      return { status: "succeeded" };
    },
  }).runOnce();

  assert.equal(report.status, "ok");
  assert.equal(report.dryRun, true);
  assert.equal(report.quotaUnknown, true);
  assert.equal(started, 0);
  assert.match(report.note, /Dry run only/);
  assert.equal(state.doc.queue.campaigns[0].status, "queued");
});
