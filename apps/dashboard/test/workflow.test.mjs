/**
 * Phase 7.7 workflow tests: multi-brand isolation, brand creation,
 * publication planning and analytics attribution.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createDashboard } from "../server/app.mjs";

let root;
let dashboard;
let base;
let outRoot;

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function brand(id, name) {
  return {
    id,
    name,
    description: `${name} test brand`,
    outputStem: id,
    defaultPlatform: "tiktok",
    defaultAspect: "9:16",
    defaultCategory: "lifestyle",
    voice: { tone: ["calm"], avoid: ["medical claims"], language: "en" },
    typography: {
      headlineSize: 58,
      eyebrowSize: 22,
      maxHeadlineLines: 2,
      scrimOpacity: 0.14,
      verticalAnchor: "lower-third",
    },
    copy: { hashtags: [`#${id}`], disclaimer: "Preview only." },
    endCard: { title: name, tagline: "TEST", label: "LABEL", cta: `Follow ${name}`, background: "0x101010" },
    scenes: [{ duration: 3, eyebrow: "EYEBROW", headline: "HEADLINE" }],
    publishing: { requiresHumanApproval: true, approved: false },
  };
}

async function writePackage(campaignId, brandId) {
  const directory = path.join(outRoot, campaignId);
  await mkdir(path.join(directory, "render"), { recursive: true });
  await writeFile(path.join(directory, "render", "demo.mp4"), "not-a-real-video", "utf8");

  const brief = {
    campaignId,
    brand: brandId,
    brandName: `${brandId} name`,
    productOrTopic: `${brandId} topic`,
    objective: "education",
    audience: "test audience",
    platforms: ["tiktok", "reels", "shorts"],
    durationDays: 7,
    category: "lifestyle",
    creativeDirection: { format: "myth-vs-fact" },
    briefHash: "abc123",
    callToAction: "Follow the studio",
  };

  await writeJson(path.join(directory, "brief.json"), brief);
  await writeJson(path.join(directory, "campaign-status.json"), {
    campaignId,
    current: "approval_required",
    updatedAt: "2026-12-14T10:00:00.000Z",
    publishingEnabled: false,
    schedulingEnabled: false,
    approvalRequired: true,
  });
  await writeJson(path.join(directory, "creative-quality.json"), {
    overall: 74,
    grade: "solid",
    format: "myth-vs-fact",
    dimensions: {},
    weaknesses: [],
    hardFailures: [],
  });
  await writeJson(path.join(directory, "approval.json"), {
    publishingEnabled: false,
    schedulingEnabled: false,
    publishingApproved: false,
    publishable: false,
    openGates: ["humanApproval"],
    blockers: [{ gate: "humanApproval", reason: "Named human approval is required" }],
  });
  await writeJson(path.join(directory, "campaign-manifest.json"), {
    schemaVersion: 1,
    campaignId,
    generatedAt: "2026-12-14T10:00:00.000Z",
    brief,
    render: {
      videoFile: "render/demo.mp4",
      verified: true,
      properties: { width: 1080, height: 1920, durationSeconds: 18, bytes: 6_000_000 },
    },
    creative: {
      format: { id: "myth-vs-fact" },
      plan: { format: { id: "myth-vs-fact" }, storyArc: { variantId: "myth-claim-check-rule" } },
    },
    media: { selection: { assets: [] }, attribution: { text: "Footage by Test on Pexels" } },
  });
  await writeJson(path.join(directory, "platform-copy.json"), {
    platforms: Object.fromEntries(
      ["tiktok", "reels", "shorts"].map((platform) => [
        platform,
        {
          platform,
          hook: `${brandId} hook`,
          hashtags: [`#${brandId}`],
          caption: `${brandId} hook\n\nCaption for ${platform}.\n\nFootage by Pexels`,
          characterCount: 60,
          captionLimit: 2200,
          warnings: [],
        },
      ]),
    ),
    attribution: { provider: "Pexels" },
  });
}

function stubProbe() {
  return {
    ok: true,
    width: 1080,
    height: 1920,
    durationSeconds: 18,
    bytes: 6_000_000,
    container: "mp4",
    videoCodec: "h264",
    audioCodec: "aac",
  };
}

async function json(pathname, options) {
  const response = await fetch(`${base}${pathname}`, options);
  const data = await response.json().catch(() => null);
  return { response, data };
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "social-ai-workflow-"));
  outRoot = path.join(root, "exports", "campaigns");
  await mkdir(path.join(root, "config", "brands"), { recursive: true });
  await mkdir(outRoot, { recursive: true });

  await writeJson(path.join(root, "config", "brands", "acme.json"), brand("acme", "Acme Skin"));
  await writeJson(path.join(root, "config", "brands", "beta.json"), brand("beta", "Beta Ritual"));

  await writePackage("acme-campaign", "acme");
  await writePackage("beta-campaign", "beta");

  dashboard = await createDashboard({
    projectRoot: root,
    dataDir: path.join(root, "apps", "dashboard", "data"),
    outRoot,
    runner: () => ({ cancel() {} }),
    mediaProbe: stubProbe,
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await dashboard?.close();
  await rm(root, { recursive: true, force: true });
});

test("campaign index is isolated by brand", async () => {
  const all = await json("/api/campaigns");
  assert.equal(all.data.campaigns.length, 2);
  assert.equal(all.data.campaigns[0].brandId !== undefined, true);

  const acme = await json("/api/campaigns?brandId=acme");
  assert.deepEqual(acme.data.campaigns.map((entry) => entry.campaignId), ["acme-campaign"]);

  const beta = await json("/api/campaigns?brandId=beta");
  assert.deepEqual(beta.data.campaigns.map((entry) => entry.campaignId), ["beta-campaign"]);
});

test("brands can be created independently and duplicates are refused", async () => {
  const created = await json("/api/brands", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "gamma", name: "Gamma Studio", defaultCategory: "lifestyle" }),
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.brand.id, "gamma");
  assert.equal(created.data.brand.publishing.approved, false);
  assert.equal(created.data.brand.publishing.requiresHumanApproval, true);

  const duplicate = await json("/api/brands", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "gamma", name: "Gamma Again" }),
  });
  assert.equal(duplicate.response.status, 409);

  const invalid = await json("/api/brands", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "Bad ID", name: "Bad" }),
  });
  assert.equal(invalid.response.status, 400);

  const list = await json("/api/brands");
  assert.equal(list.data.brands.length, 3);
});

test("publication plans are brand-scoped and validated from the real package facts", async () => {
  const created = await json("/api/publishing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ campaignId: "beta-campaign", platform: "tiktok" }),
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.publication.brandId, "beta");
  assert.equal(created.data.publication.status, "draft");
  assert.equal(created.data.publication.media.audioCodec, "aac");

  const acmePlans = await json("/api/publishing?brandId=acme");
  assert.equal(acmePlans.data.publications.length, 0);

  const betaPlans = await json("/api/publishing?brandId=beta");
  assert.equal(betaPlans.data.publications.length, 1);
});

test("a wrong campaign platform is refused", async () => {
  await writeJson(path.join(outRoot, "acme-campaign", "campaign-status.json"), {
    campaignId: "acme-campaign",
    current: "approval_required",
    publishingEnabled: false,
    schedulingEnabled: false,
  });
  const result = await json("/api/publishing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ campaignId: "acme-campaign", platform: "unknown" }),
  });
  assert.equal(result.response.status, 400);
});

test("approval and validation pass, but publishing is refused without a fake success", async () => {
  const list = await json("/api/publishing?brandId=beta");
  const plan = list.data.publications[0];

  const attemptBeforeApproval = await json(`/api/publishing/${plan.id}/publish`, { method: "POST" });
  assert.equal(attemptBeforeApproval.response.status, 409);
  assert.match(attemptBeforeApproval.data.error, /approval/i);

  const approval = await json(`/api/publishing/${plan.id}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer: "Ada Reviewer", confirmed: true, notes: "Checked the cut." }),
  });
  assert.equal(approval.response.status, 200);
  assert.equal(approval.data.validation.ok, true);
  assert.equal(approval.data.publication.status, "ready");
  assert.equal(approval.data.publication.publishable, false);

  const attempt = await json(`/api/publishing/${plan.id}/publish`, { method: "POST" });
  assert.equal(attempt.response.status, 409);
  assert.equal(attempt.data.blocked, true);
  assert.match(attempt.data.error, /disabled by policy/i);
  assert.equal(attempt.data.publication.publishedAt, null);
  assert.equal(attempt.data.livePublishingEnabled, false);

  const validation = await json(`/api/publishing/${plan.id}/validate`, { method: "POST" });
  assert.equal(validation.data.validation.ok, true);
  assert.equal(validation.data.publication.publishedAt, null);
});

test("approval confirmation is mandatory", async () => {
  const list = await json("/api/publishing?brandId=beta");
  const plan = list.data.publications[0];
  const result = await json(`/api/publishing/${plan.id}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer: "Ada Reviewer", confirmed: false }),
  });
  assert.equal(result.response.status, 400);
});

test("analytics import is validated, deduplicated and brand-scoped", async () => {
  const csv = [
    "platform,campaignId,brandId,variantId,measuredAt,views,likes,comments,shares,saves",
    "tiktok,acme-campaign,acme,myth-claim-check-rule,2026-12-14,1200,80,5,12,30",
    "instagram,beta-campaign,beta,myth-claim-check-rule,2026-12-14,500,20,2,4,9",
    "tiktok,beta-campaign,beta,myth-claim-check-rule,bad-date,500,20,2,4,9",
  ].join("\n");

  const imported = await json("/api/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csv, importedBy: "Ada", label: "test export" }),
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.data.accepted, 2);
  assert.equal(imported.data.rejected.length, 1);

  const again = await json("/api/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csv, importedBy: "Ada" }),
  });
  assert.equal(again.data.accepted, 0);
  assert.equal(again.data.duplicates.length, 2);

  const acme = await json("/api/analytics?brandId=acme");
  assert.equal(acme.data.summary.recordCount, 1);
  assert.equal(acme.data.summary.totals.views, 1200);
  assert.deepEqual(acme.data.summary.byCampaign["acme-campaign"].variantIds, ["myth-claim-check-rule"]);

  const beta = await json("/api/analytics?brandId=beta");
  assert.equal(beta.data.summary.totals.views, 500);
  assert.equal(beta.data.summary.availability.saves, true);
  assert.equal(beta.data.summary.availability.watchTimeSeconds, false);

  const template = await fetch(`${base}/api/analytics/template`);
  assert.match(await template.text(), /platform,campaignId/);
});

test("analytics rejects an import without measured rows", async () => {
  const result = await json("/api/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csv: "platform,campaignId\n" }),
  });
  assert.equal(result.response.status, 400);
});

test("connections report disconnected states without credentials or tokens", async () => {
  const result = await json("/api/connections");
  assert.equal(result.response.status, 200);
  assert.equal(result.data.connections.length, 3);
  assert.equal(result.data.policy.livePublishingEnabled, false);
  assert.equal(result.data.policy.officialAnalyticsEnabled, false);
  assert.equal(result.data.mediaHosting.publicHostConfigured, false);
  assert.equal(JSON.stringify(result.data).includes("client_secret"), false);

  for (const connection of result.data.connections) {
    assert.equal(connection.state, "disconnected");
    assert.equal(connection.token.configured, false);
    assert.equal(connection.configured, false);
  }
});

test("a connection start is refused with the exact missing credential names", async () => {
  const result = await json("/api/connections/tiktok/start", { method: "POST" });
  assert.equal(result.response.status, 409);
  assert.deepEqual(result.data.missing, ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"]);
});

test("an invalid OAuth callback redirects with a safe failure reason", async () => {
  const response = await fetch(`${base}/oauth/tiktok/callback?code=stolen&state=unknown`, { redirect: "manual" });
  assert.equal(response.status, 303);
  const location = response.headers.get("location");
  assert.match(location, /connectionStatus=failed/);
  assert.equal(location.includes("stolen"), false);
});

test("a signed local preview serves the real campaign file and rejects tampering", async () => {
  const list = await json("/api/publishing?brandId=beta");
  const plan = list.data.publications[0];
  const created = await json(`/api/publishing/${plan.id}/media-link`, { method: "POST" });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.publicUrl, null);
  assert.match(created.data.hosting.limitation, /No public media host/);
  assert.equal(created.data.delivery.bytes, "not-a-real-video".length);

  const served = await fetch(`${base}${created.data.localUrl}`);
  assert.equal(served.status, 200);
  assert.equal(await served.text(), "not-a-real-video");
  assert.equal(served.headers.get("x-content-sha256"), created.data.delivery.sha256);

  const tampered = created.data.localUrl.slice(0, -1) + (created.data.localUrl.endsWith("A") ? "B" : "A");
  const refused = await fetch(`${base}${tampered}`);
  assert.equal(refused.status, 403);
});

test("official analytics retrieval is refused and manual import remains available", async () => {
  const result = await json("/api/connections/tiktok/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ campaignId: "beta-campaign", platformPostId: "post-1" }),
  });
  assert.equal(result.response.status, 409);
  assert.equal(result.data.blocked, true);
  assert.match(result.data.error, /disabled by policy/);

  const manual = await json("/api/analytics?brandId=beta");
  assert.equal(manual.response.status, 200);
  assert.ok(manual.data.summary.recordCount >= 1);
});

test("readiness hides credential values and keeps every adapter closed", async () => {
  const readiness = await json("/api/publishing/readiness");
  assert.equal(readiness.data.livePublishingEnabled, false);
  assert.equal(readiness.data.schedulingEnabled, false);
  assert.equal(readiness.data.platforms.length, 3);
  assert.equal(JSON.stringify(readiness.data).includes("CLIENT_SECRET="), false);

  for (const platform of readiness.data.platforms) {
    assert.equal(platform.ready, false);
    assert.ok(platform.missing.length > 0);
  }
});
