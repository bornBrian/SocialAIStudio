import test from "node:test";
import assert from "node:assert/strict";

import { buildApproval, buildCampaignManifest, renderSummary } from "./manifest.mjs";

const brand = {
  id: "clearskin-test",
  name: "ClearSkin AI",
  publishing: { approved: false },
};

const catalogue = [
  {
    filename: "clip-a.mp4",
    pexelsVideoId: 123,
    technicalQualityStatus: "technical-check-passed",
    rightsReview: "not-reviewed",
    modelReleaseStatus: "not-verified",
    propertyReleaseStatus: "not-verified",
    trademarkReviewStatus: "not-verified",
    approvedForPublishing: false,
  },
];

const selection = {
  assets: [{ filename: "clip-a.mp4", creator: "A Creator", sourceUrl: "https://example.com/a" }],
};

test("approval is always blocked and names every open gate", () => {
  const approval = buildApproval({
    campaignBrand: brand,
    catalogueAssets: catalogue,
    selection,
    platform: "tiktok",
    now: new Date("2026-12-12T00:00:00Z"),
  });

  assert.equal(approval.publishingApproved, false);
  assert.equal(approval.publishingEnabled, false);
  assert.equal(approval.schedulingEnabled, false);
  assert.equal(approval.publishable, false);
  assert.ok(approval.openGates.includes("licenseVerified"));
  assert.ok(approval.openGates.includes("humanApproval"));
  assert.ok(approval.openGates.includes("brandPolicy"));
  assert.ok(!approval.openGates.includes("technicalQuality"));
  assert.ok(approval.blockers.length > 0);
  assert.equal(approval.assets[0].assetKey, "pexels:123");
});

test("an empty selection produces an explicit approval blocker, not a silent pass", () => {
  const approval = buildApproval({
    campaignBrand: brand,
    catalogueAssets: catalogue,
    selection: { assets: [] },
    platform: "tiktok",
  });

  assert.equal(approval.publishable, false);
  assert.equal(approval.noSelectedAssets, true);
  assert.ok(approval.openGates.includes("selection"));
  assert.equal(approval.openGates.includes("licenseVerified"), false);
  assert.ok(
    approval.blockers.some((blocker) => blocker.gate === "selection"),
    "an empty selection must name its own blocker",
  );
});

test("missing asset records cannot be approved", () => {
  const approval = buildApproval({
    campaignBrand: brand,
    catalogueAssets: [],
    selection: { assets: [{ filename: "unknown.mp4" }] },
    platform: "tiktok",
  });

  assert.equal(approval.publishable, false);
  assert.ok(approval.openGates.includes("licenseVerified"));
});

test("manifest connects brief, concept, script, media, render and approval", () => {
  const selected = {
    id: "clearskin-ai-tiktok-skin-barrier-repair-2026-12-12-1",
    hook: { type: "curiosity", text: "Nobody talks about this." },
    evaluation: { score: 72, grade: "promising" },
    platform: "tiktok",
    durationSeconds: 18,
  };

  const manifest = buildCampaignManifest({
    brief: {
      campaignId: "clearskin-test",
      briefHash: "abc123",
      brand: "clearskin-ai",
      brandName: "ClearSkin AI",
      productOrTopic: "skin barrier repair",
      objective: "education",
      audience: "beginners",
      platforms: ["tiktok"],
      durationDays: 14,
      category: "skincare",
      campaignWindow: { startDate: "2026-12-12", endDate: "2026-12-26" },
    },
    research: {
      status: "live",
      statusLabel: "live public sources",
      reused: false,
      query: "skin barrier",
      sources: [{ id: "googlenews", label: "Google News RSS", status: "ok", itemCount: 2 }],
      collectedAt: "2026-12-12T00:00:00Z",
      newestPublishedAt: "2026-12-11T00:00:00Z",
      newestAgeDays: 1,
      signals: { status: "live-derived" },
      caveats: ["context only"],
      itemCount: 2,
      items: [{ title: "Barrier story", url: "https://example.com/story", source: "googlenews", publishedAt: "2026-12-11T00:00:00Z" }],
    },
    conceptPlan: {
      generationMode: "deterministic-template",
      aiUsed: false,
      note: "no model",
      candidates: [selected, { id: "alt" }],
      selection: {
        selected,
        reasons: ["highest score"],
        alternatives: [{ id: "alt", score: 60, rejectionReason: "lower score" }],
        ranking: [{ position: 1, id: selected.id, score: 72 }],
      },
    },
    script: {
      scenes: [{ order: 1, purpose: "hook", durationSeconds: 5, headline: "HOOK" }],
      totalDurationSeconds: 8,
      endCard: { title: "ClearSkin AI", cta: "Search", durationSeconds: 3 },
      footageUsage: { note: "one clip per scene" },
    },
    platformCopy: { platforms: { tiktok: { platform: "tiktok", caption: "copy", characterCount: 4, captionLimit: 2200 } } },
    media: {
      availability: { eligibleCount: 4 },
      selection: { assets: [{ filename: "clip-a.mp4" }], eligibleCount: 4, provenanceExclusions: [] },
      stages: [],
    },
    render: { videoName: "video.mp4", provenanceName: "video.provenance.json", properties: null },
    approval: {
      publishingEnabled: false,
      schedulingEnabled: false,
      publishingApproved: false,
      publishable: false,
      openGates: ["licenseVerified"],
      blockers: [{ gate: "licenseVerified", reason: "not reviewed" }],
    },
    generatedAt: "2026-12-12T00:00:00Z",
    runId: "run-1",
    options: { briefPath: "brief.json" },
  });

  assert.equal(manifest.generation.aiUsed, false);
  assert.equal(manifest.concepts.selectedId, selected.id);
  assert.equal(manifest.concepts.alternatives.length, 1);
  assert.equal(manifest.research.sourceReferences[0].url, "https://example.com/story");
  assert.equal(manifest.approval.publishingApproved, false);

  const summary = renderSummary(manifest);
  assert.match(summary, /Campaign package: clearskin-test/);
  assert.match(summary, /Publishing approved: no/);
  assert.match(summary, /clip-a\.mp4/);
});
