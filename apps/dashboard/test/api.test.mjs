import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createDashboard } from "../server/app.mjs";

let root;
let dashboard;
let base;
let outRoot;

const attempts = new Map();

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writePackage(directory, campaignId, { topic = "demo topic", quality = 88 } = {}) {
  await mkdir(path.join(directory, "render"), { recursive: true });
  await writeFile(path.join(directory, "render", "demo.mp4"), "0123456789abcdef", "utf8");

  const brief = {
    campaignId,
    brand: "acme",
    productOrTopic: topic,
    objective: "education",
    audience: "test audience",
    platforms: ["tiktok"],
    durationDays: 7,
    category: "skincare",
    creativeDirection: { format: "myth-vs-fact" },
    briefHash: "abc123",
  };

  await writeJson(path.join(directory, "brief.json"), brief);
  await writeJson(path.join(directory, "campaign-status.json"), {
    campaignId,
    current: "approval_required",
    updatedAt: "2026-12-13T10:00:00.000Z",
    history: [
      { state: "research", at: "2026-12-13T09:58:00.000Z", actor: "automation", reason: "started" },
      { state: "approval_required", at: "2026-12-13T10:00:00.000Z", actor: "automation", reason: "review required" },
    ],
    publishingEnabled: false,
    schedulingEnabled: false,
    approvalRequired: true,
  });
  await writeJson(path.join(directory, "creative-quality.json"), {
    overall: quality,
    grade: quality >= 85 ? "strong" : "solid",
    format: "myth-vs-fact",
    dimensions: {
      technical: { score: 80, reason: "technically valid" },
      story: { score: 90, reason: "clear story" },
      visualDiversity: { score: 87, reason: "diverse cast" },
      scriptOriginality: { score: 95, reason: "unique script" },
      audio: { score: 84, reason: "levels measured", levels: { available: true, integratedLufs: -14, truePeakDbfs: -1 }, humanListeningReview: "pending" },
      platform: { score: 100, reason: "portrait" },
      provenanceRights: { score: 92, reason: "provenance present", musicRights: { rightsStatus: "verified" } },
    },
    weaknesses: ["human listening pending"],
    hardFailures: [],
    note: "test fixture",
  });
  await writeJson(path.join(directory, "approval.json"), {
    publishingEnabled: false,
    schedulingEnabled: false,
    publishingApproved: false,
    publishable: false,
    openGates: ["humanApproval", "licenseVerified"],
    blockers: [
      { gate: "humanApproval", reason: "Named human approval is required" },
      { gate: "licenseVerified", reason: "Rights review is not approved" },
    ],
  });
  await writeJson(path.join(directory, "campaign-manifest.json"), {
    schemaVersion: 1,
    campaignId,
    generatedAt: "2026-12-13T10:00:00.000Z",
    runId: "run-1",
    brief,
    generation: { mode: "deterministic-orchestration", aiUsed: false },
    reproducibility: { briefHash: "abc123" },
    research: {
      status: "live",
      stausLabel: "live",
      query: topic,
      itemCount: 3,
      newestAgeDays: 2,
      sources: [{ id: "googlenews", label: "Google News RSS", status: "ok", itemCount: 3 }],
    },
    render: {
      videoFile: "render/demo.mp4",
      verified: true,
      properties: { width: 1080, height: 1920, durationSeconds: 12.4, bytes: 16 },
    },
    creative: { format: { id: "myth-vs-fact", label: "Myth versus fact", score: 1 } },
    media: {
      selection: {
        assets: [
          {
            filename: "Pexels-1.mp4",
            creator: "Test Creator",
            source: "Pexels",
            sourceUrl: "https://www.pexels.com/video/1/",
            licenseSource: "Pexels License",
            licenseStatus: "declared",
            rightsReview: "not-reviewed",
            attributionText: "Footage by Test Creator on Pexels",
          },
        ],
      },
      attribution: { text: "Footage by Test Creator on Pexels" },
    },
    limitations: ["test limitation"],
  });
  await writeJson(path.join(directory, "platform-copy.json"), {
    platforms: {
      tiktok: {
        platform: "tiktok",
        aspect: "9:16",
        hook: "A test hook",
        body: "A test body",
        callToAction: "Search Acme",
        hashtags: ["#test"],
        caption: "A test hook\n\nA test body\n\n#test",
        characterCount: 33,
        captionLimit: 2200,
        warnings: [],
        attributionIncluded: true,
      },
    },
  });
  await writeJson(path.join(directory, "creative-media.json"), {
    assets: [
      {
        filename: "Pexels-1.mp4",
        creator: "Test Creator",
        sourceUrl: "https://www.pexels.com/video/1/",
        licenseSource: "Pexels License",
        licenseStatus: "declared",
        rightsReview: "not-reviewed",
        attributionText: "Footage by Test Creator on Pexels",
      },
    ],
  });
}

/**
 * Runner stub: behaves like the campaign CLI's observable interface without
 * spending minutes rendering. It writes a package for successful runs so job
 * enrichment and campaign discovery are exercised end to end.
 */
function stubRunner({ briefPath, options, onLog, onExit }) {
  let cancelled = false;
  let settled = false;
  const settle = (result) => {
    if (settled) return;
    settled = true;
    onExit(result);
  };

  void (async () => {
    const brief = JSON.parse(await readFile(briefPath, "utf8"));
    const campaignId = brief.campaignId;
    const topic = String(brief.productOrTopic ?? "");
    const attempt = (attempts.get(campaignId) ?? 0) + 1;
    attempts.set(campaignId, attempt);

    onLog(`[1/7] Research (${options.offline ? "offline" : "live"})`, "stdout");
    onLog("[2/7] Media availability probe", "stdout");

    if (topic.includes("cancel")) {
      return;
    }

    if (topic.includes("fail") && attempt === 1) {
      onLog("CAMPAIGN FAILED: simulated stage failure", "stderr");
      settle({ code: 1, signal: null, error: null });
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
    onLog("[7/7] Manifest and approval", "stdout");
    await writePackage(path.join(outRoot, campaignId), campaignId, { topic });
    onLog("CAMPAIGN PACKAGE COMPLETE", "stdout");
    if (!cancelled) settle({ code: 0, signal: null, error: null });
  })();

  return {
    cancel() {
      cancelled = true;
      settle({ code: null, signal: "SIGTERM", error: null });
    },
  };
}

async function waitForJob(jobId, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const response = await fetch(`${base}/api/jobs/${jobId}`);
    const data = await response.json();
    last = data.job;
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for job ${jobId}: ${JSON.stringify(last)}`);
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "social-ai-dashboard-"));
  outRoot = path.join(root, "exports", "campaigns");
  await mkdir(path.join(root, "config", "brands"), { recursive: true });
  await mkdir(outRoot, { recursive: true });

  await writeJson(path.join(root, "config", "brands", "acme.json"), {
    id: "acme",
    name: "Acme Skin",
    description: "Test brand",
    outputStem: "acme",
    defaultPlatform: "tiktok",
    defaultAspect: "9:16",
    voice: { tone: ["calm"], avoid: ["medical claims"], language: "en" },
    typography: {
      headlineSize: 62,
      eyebrowSize: 25,
      maxHeadlineLines: 2,
      scrimOpacity: 0.13,
      verticalAnchor: "lower-third",
    },
    copy: { hashtags: ["#skincare"], disclaimer: "Preview only." },
    endCard: { title: "Acme", tagline: "TEST", label: "LABEL", cta: "Search Acme", background: "0x101010" },
    scenes: [{ duration: 3, eyebrow: "EYEBROW", headline: "HEADLINE" }],
    publishing: { requiresHumanApproval: true, approved: false },
  });

  await writePackage(path.join(outRoot, "demo-campaign"), "demo-campaign");

  dashboard = await createDashboard({
    projectRoot: root,
    dataDir: path.join(root, "apps", "dashboard", "data"),
    outRoot,
    runner: stubRunner,
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await dashboard?.close();
  await rm(root, { recursive: true, force: true });
});

test("health and the control centre shell are served", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.publishingEnabled, false);
  assert.equal(health.schedulingEnabled, false);

  const index = await (await fetch(`${base}/`)).text();
  assert.match(index, /Production control centre/i);
  assert.match(index, /app\.js/);

  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /\/api\/campaigns/);
  assert.doesNotMatch(app, /mockCampaign|fakeProgress/i);
});

test("overview and campaign list derive from real packages", async () => {
  const overview = await (await fetch(`${base}/api/overview`)).json();
  assert.equal(overview.totals.campaigns, 1);
  assert.equal(overview.totals.averageQuality, 88);
  assert.equal(overview.totals.strong, 1);
  assert.equal(overview.publishingEnabled, false);

  const list = await (await fetch(`${base}/api/campaigns?q=demo`)).json();
  assert.equal(list.total, 1);
  assert.equal(list.campaigns[0].campaignId, "demo-campaign");
  assert.equal(list.campaigns[0].qualityOverall, 88);
  assert.equal(list.campaigns[0].publishingEnabled, false);
});

test("campaign detail exposes quality, copy, provenance and artifacts", async () => {
  const response = await fetch(`${base}/api/campaigns/demo-campaign`);
  assert.equal(response.status, 200);
  const detail = await response.json();

  assert.equal(detail.summary.campaignId, "demo-campaign");
  assert.equal(detail.quality.overall, 88);
  assert.equal(detail.platformCopy.platforms.tiktok.caption.startsWith("A test hook"), true);
  assert.equal(detail.creativeMedia.assets[0].creator, "Test Creator");
  assert.equal(detail.manifest.render.verified, true);
  assert.equal(detail.gates.length, 2);
  assert.ok(detail.artifacts.some((artifact) => artifact.path === "render/demo.mp4"));
  assert.equal(detail.publishingEnabled, false);
  assert.equal(detail.schedulingEnabled, false);
});

test("artifact streaming supports ranges and refuses traversal", async () => {
  const full = await fetch(`${base}/api/campaigns/demo-campaign/file?path=render%2Fdemo.mp4`);
  assert.equal(full.status, 200);
  assert.equal(await full.text(), "0123456789abcdef");

  const ranged = await fetch(`${base}/api/campaigns/demo-campaign/file?path=render%2Fdemo.mp4`, {
    headers: { Range: "bytes=0-3" },
  });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-range"), "bytes 0-3/16");
  assert.equal(await ranged.text(), "0123");

  const traversal = await fetch(`${base}/api/campaigns/demo-campaign/file?path=..%2Fbrief.json`);
  assert.equal(traversal.status, 404);

  const missing = await fetch(`${base}/api/campaigns/demo-campaign/file?path=nope.mp4`);
  assert.equal(missing.status, 404);
});

test("brand configuration validates and saves without publishing edits", async () => {
  const brands = await (await fetch(`${base}/api/brands`)).json();
  assert.equal(brands.brands.length, 1);

  const saved = await fetch(`${base}/api/brands/acme`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Acme Skin Updated", copy: { hashtags: ["#skin", "#acme"], disclaimer: "Preview only." } }),
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.brand.name, "Acme Skin Updated");
  assert.equal(savedBody.brand.publishing.approved, false);

  const onDisk = JSON.parse(await readFile(path.join(root, "config", "brands", "acme.json"), "utf8"));
  assert.equal(onDisk.name, "Acme Skin Updated");

  const blocked = await fetch(`${base}/api/brands/acme`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publishing: { approved: true } }),
  });
  assert.equal(blocked.status, 400);

  const invalid = await fetch(`${base}/api/brands/acme`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ copy: { hashtags: ["not-a-hashtag"] } }),
  });
  assert.equal(invalid.status, 400);
  const invalidBody = await invalid.json();
  assert.ok(invalidBody.fields.some((field) => field.field === "copy.hashtags"));
});

test("campaign creation rejects invalid briefs and runs the real job interface", async () => {
  const invalid = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ brand: "acme", objective: "education", audience: "people", platforms: ["tiktok"], category: "skincare" }),
  });
  assert.equal(invalid.status, 400);
  const invalidBody = await invalid.json();
  assert.ok(invalidBody.fields.length > 0);

  const badPlatform = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "acme",
      campaignId: "bad-platform",
      productOrTopic: "topic",
      objective: "education",
      audience: "people",
      platforms: ["myspace"],
      category: "skincare",
    }),
  });
  assert.equal(badPlatform.status, 400);

  const created = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "acme",
      campaignId: "created-campaign",
      productOrTopic: "barrier hydration",
      objective: "education",
      audience: "skincare users",
      platforms: ["tiktok", "reels"],
      category: "skincare",
      creativeFormat: "educational-problem-solution",
      researchQueries: "barrier, hydration",
      concepts: 3,
      creative: true,
      offline: true,
    }),
  });
  assert.equal(created.status, 202);
  const createdBody = await created.json();
  assert.equal(createdBody.campaignId, "created-campaign");
  assert.equal(createdBody.brief.platforms.length, 2);
  assert.equal(createdBody.publishingEnabled, false);

  const job = await waitForJob(createdBody.job.id, (entry) => entry.status === "succeeded");
  assert.equal(job.campaignId, "created-campaign");
  assert.equal(job.summary.qualityOverall, 88);
  assert.ok(job.logs.some((entry) => entry.line.includes("[1/7] Research")));

  const detail = await (await fetch(`${base}/api/campaigns/created-campaign`)).json();
  assert.equal(detail.summary.campaignId, "created-campaign");
  assert.equal(detail.latestJob.status, "succeeded");

  const duplicate = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "acme",
      campaignId: "created-campaign",
      productOrTopic: "barrier hydration",
      objective: "education",
      audience: "skincare users",
      platforms: ["tiktok"],
      category: "skincare",
    }),
  });
  assert.equal(duplicate.status, 409);
});

test("review workflow validates and never enables publishing", async () => {
  const approvalFile = path.join(outRoot, "demo-campaign", "approval.json");
  const before = await readFile(approvalFile, "utf8");

  const incomplete = await fetch(`${base}/api/campaigns/demo-campaign/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer: "Q", decision: "approved", checklist: {} }),
  });
  assert.equal(incomplete.status, 400);

  const saved = await fetch(`${base}/api/campaigns/demo-campaign/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reviewer: "Quality Reviewer",
      decision: "approved",
      notes: "Checked fixture evidence.",
      checklist: {
        rightsAndLicensing: true,
        brandAndClaims: true,
        technicalQuality: true,
        creativeQuality: true,
        provenanceReviewed: true,
      },
    }),
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.review.decision, "approved");
  assert.equal(savedBody.publishingEnabled, false);
  assert.equal(savedBody.schedulingEnabled, false);

  const review = await (await fetch(`${base}/api/campaigns/demo-campaign/review`)).json();
  assert.equal(review.review.reviewer, "Quality Reviewer");
  assert.equal(review.publishingEnabled, false);

  const rejected = await fetch(`${base}/api/campaigns/demo-campaign/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reviewer: "Quality Reviewer",
      decision: "rejected",
      notes: "Footage relevance is too weak for use.",
      checklist: { rightsAndLicensing: true, brandAndClaims: true },
    }),
  });
  assert.equal(rejected.status, 200);
  const rejectedBody = await rejected.json();
  assert.equal(rejectedBody.review.decision, "rejected");
  assert.equal(rejectedBody.publishingEnabled, false);
  assert.equal(rejectedBody.schedulingEnabled, false);

  assert.equal(await readFile(approvalFile, "utf8"), before, "approval.json must not be modified");
});

test("failed jobs can be retried and finished jobs dismissed", async () => {
  const created = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "acme",
      campaignId: "retry-campaign",
      productOrTopic: "fail once topic",
      objective: "education",
      audience: "test",
      platforms: ["tiktok"],
      category: "skincare",
      offline: true,
    }),
  });
  assert.equal(created.status, 202);
  const body = await created.json();
  const failed = await waitForJob(body.job.id, (job) => job.status === "failed");
  assert.match(failed.error, /simulated|exited/i);

  const retried = await fetch(`${base}/api/jobs/${body.job.id}/retry`, { method: "POST" });
  assert.equal(retried.status, 202);
  const retriedBody = await retried.json();
  const succeeded = await waitForJob(retriedBody.job.id, (job) => job.status === "succeeded");
  assert.equal(succeeded.campaignId, "retry-campaign");

  const dismissed = await fetch(`${base}/api/jobs/${body.job.id}/dismiss`, { method: "POST" });
  assert.equal(dismissed.status, 200);
  const remaining = await (await fetch(`${base}/api/jobs`)).json();
  assert.equal(remaining.jobs.some((job) => job.id === body.job.id), false);
});

test("running jobs can be cancelled", async () => {
  const created = await fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "acme",
      campaignId: "cancel-campaign",
      productOrTopic: "cancel this topic",
      objective: "education",
      audience: "test",
      platforms: ["tiktok"],
      category: "skincare",
      offline: true,
    }),
  });
  assert.equal(created.status, 202);
  const body = await created.json();
  await waitForJob(body.job.id, (job) => job.status === "running");

  const cancelled = await fetch(`${base}/api/jobs/${body.job.id}/cancel`, { method: "POST" });
  assert.ok([200, 202].includes(cancelled.status));
  const job = await waitForJob(body.job.id, (entry) => entry.status === "cancelled");
  assert.equal(job.status, "cancelled");
});
