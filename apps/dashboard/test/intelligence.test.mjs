/**
 * Phase 7.9 API tests: controls, independent brand research, proposals,
 * learning and the closed publishing boundary.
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

function brand(id, name, { platform = "tiktok", tone = ["calm"], description = "test brand" } = {}) {
  return {
    id,
    name,
    description,
    outputStem: id,
    defaultPlatform: platform,
    defaultAspect: "9:16",
    defaultCategory: "skincare",
    voice: { tone, avoid: ["medical claims"], language: "en" },
    typography: { headlineSize: 58, eyebrowSize: 22, maxHeadlineLines: 2, scrimOpacity: 0.14, verticalAnchor: "lower-third" },
    copy: { hashtags: [`#${id}`], disclaimer: "Preview only." },
    endCard: { title: name, tagline: "TEST", label: "LABEL", cta: `Follow ${name}`, background: "0x101010" },
    scenes: [{ duration: 3, eyebrow: "EYEBROW", headline: "HEADLINE" }],
    publishing: { requiresHumanApproval: true, approved: false },
  };
}

async function request(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "social-ai-intelligence-"));
  outRoot = path.join(root, "exports", "campaigns");
  await mkdir(path.join(root, "config", "brands"), { recursive: true });
  await mkdir(outRoot, { recursive: true });
  await writeJson(path.join(root, "config", "brands", "acme.json"), brand("acme", "Acme Skin", { description: "skincare app for sensitive skin" }));
  await writeJson(
    path.join(root, "config", "brands", "beta.json"),
    brand("beta", "Beta Ritual", { platform: "reels", tone: ["quiet", "warm"], description: "slow routine studio" }),
  );

  dashboard = await createDashboard({
    projectRoot: root,
    dataDir: path.join(root, "apps", "dashboard", "data"),
    outRoot,
    runner: () => ({ cancel() {} }),
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await dashboard?.close();
  await rm(root, { recursive: true, force: true });
});

test("intelligence overview reports both brands and closed publishing", async () => {
  const { status, body } = await request("/api/intelligence");
  assert.equal(status, 200);
  assert.equal(body.brands.length, 2);
  assert.equal(body.controls.productionAutomation, false);
  assert.equal(body.controls.humanReviewRequired, true);
  assert.equal(body.policy.publishingEnabled, false);
  assert.equal(body.policy.schedulingEnabled, false);
});

test("research runs independently for each brand and makes no metric claim", async () => {
  const acme = await request("/api/intelligence/brands/acme/research", {
    method: "POST",
    body: JSON.stringify({ offline: true }),
  });
  const beta = await request("/api/intelligence/brands/beta/research", {
    method: "POST",
    body: JSON.stringify({ offline: true }),
  });

  assert.equal(acme.status, 200);
  assert.equal(beta.status, 200);
  assert.equal(acme.body.research.status, "unavailable");
  assert.ok(acme.body.research.opportunities.length > 0);
  assert.ok(acme.body.research.opportunities.every((entry) => entry.metricsAvailable === false));
  assert.equal(beta.body.research.opportunities[0].brandId, "beta");

  const acmeWorkspace = await request("/api/intelligence/brands/acme");
  assert.equal(acmeWorkspace.status, 200);
  assert.equal(acmeWorkspace.body.research.brandId, "acme");
  assert.ok(acmeWorkspace.body.opportunities.items.every((entry) => entry.brandId === "acme"));
});

test("proposals are brand-scoped and differ between brands", async () => {
  const acme = await request("/api/intelligence/brands/acme/proposals", {
    method: "POST",
    body: JSON.stringify({ max: 1 }),
  });
  const beta = await request("/api/intelligence/brands/beta/proposals", {
    method: "POST",
    body: JSON.stringify({ max: 1 }),
  });

  assert.equal(acme.status, 201);
  assert.equal(beta.status, 201);
  assert.equal(acme.body.proposals[0].brandId, "acme");
  assert.equal(beta.body.proposals[0].brandId, "beta");
  assert.notEqual(acme.body.proposals[0].format.id, beta.body.proposals[0].format.id);
  assert.notEqual(acme.body.proposals[0].objective, beta.body.proposals[0].objective);

  const betaWorkspace = await request("/api/intelligence/brands/beta");
  assert.ok(betaWorkspace.body.proposals.items.every((entry) => entry.brandId === "beta"));
  assert.ok(betaWorkspace.body.decisions.items.every((entry) => entry.brandId === "beta"));
});

test("learning starts from zero data and offers a baseline experiment", async () => {
  const learning = await request("/api/intelligence/brands/acme/learning");
  assert.equal(learning.status, 200);
  assert.equal(learning.body.dataState, "no-data");
  assert.equal(learning.body.recommendations[0].type, "collect-baseline");

  const accepted = await request(
    `/api/intelligence/recommendations/${encodeURIComponent(learning.body.recommendations[0].id)}/accept`,
    { method: "POST", body: JSON.stringify({ brandId: "acme" }) },
  );
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.publishingEnabled, false);
});

test("production automation starts a real queue job and pause blocks the next run", async () => {
  const control = await request("/api/intelligence/controls", {
    method: "PUT",
    body: JSON.stringify({ productionAutomation: true, maxCampaignsPerDay: 2, maxResourceUnits: 4 }),
  });
  assert.equal(control.status, 200);
  assert.equal(control.body.controls.productionAutomation, true);

  const workspace = await request("/api/intelligence/brands/acme");
  const proposal = workspace.body.proposals.items.find((entry) => entry.status === "proposed");
  assert.ok(proposal);

  const started = await request("/api/intelligence/runs", {
    method: "POST",
    body: JSON.stringify({ brandId: "acme", proposalId: proposal.id }),
  });
  assert.equal(started.status, 202);
  assert.equal(started.body.publishingEnabled, false);
  assert.equal(started.body.run.status, "queued");

  const paused = await request("/api/intelligence/controls", {
    method: "PUT",
    body: JSON.stringify({ paused: true }),
  });
  assert.equal(paused.status, 200);

  const betaWorkspace = await request("/api/intelligence/brands/beta");
  const betaProposal = betaWorkspace.body.proposals.items.find((entry) => entry.status === "proposed");
  const blocked = await request("/api/intelligence/runs", {
    method: "POST",
    body: JSON.stringify({ brandId: "beta", proposalId: betaProposal.id }),
  });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.body.gate.reasons.some((reason) => /paused/i.test(reason)));
});

test("human review cannot be disabled through the API", async () => {
  const result = await request("/api/intelligence/controls", {
    method: "PUT",
    body: JSON.stringify({ humanReviewRequired: false }),
  });
  assert.equal(result.status, 400);
  assert.ok(result.body.fields.some((field) => field.field === "humanReviewRequired"));
});
