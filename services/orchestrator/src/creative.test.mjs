import test from "node:test";
import assert from "node:assert/strict";

import { buildCreativePlan } from "./creative-plan.mjs";
import {
  CreativeSequenceError,
  selectCreativeSequence,
} from "./creative-media.mjs";
import {
  buildCreativeQuality,
  assertCreativeQuality,
  CreativeQualityError,
} from "./creative-quality.mjs";
import { buildCampaignBrandProfile } from "./render.mjs";
import { loadBrand } from "../../../apps/renderer/src/lib/brand.mjs";
import { PROJECT_ROOT } from "./campaign.mjs";
import {
  buildFreshnessContext,
  summarizeFreshness,
} from "./freshness.mjs";

const scenes = [
  { order: 1, purpose: "hook", durationSeconds: 3.2, eyebrow: "BARRIER 101", headline: "Your skin barrier is not a wall" },
  { order: 2, purpose: "development", durationSeconds: 5.6, eyebrow: "WHAT HAPPENS", headline: "Irritation builds when the barrier is stripped" },
  { order: 3, purpose: "payoff", durationSeconds: 5.2, eyebrow: "RESET", headline: "Simplify before you add another active" },
];

const brief = {
  campaignId: "creative-test",
  brandName: "ClearSkin",
  objective: "education",
  audience: "Adults with sensitive skin",
  category: "skincare",
  callToAction: "Check your routine in ClearSkin",
  platforms: ["tiktok"],
};

const concept = {
  platform: "tiktok",
  aspect: "9:16",
  structureLabel: "Three-beat explainer",
};

const assets = [
  {
    filename: "hook.mp4",
    category: "skincare",
    creator: "Creator A",
    sourceUrl: "https://example.test/a",
    licenseSource: "Pexels",
    licenseStatus: "pexels-license-family-declared",
    pexelsVideoId: 1,
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    relativePath: "assets/hook.mp4",
    motionStability: { translationMedian: 14, stabilityScore: 20, medianTrackingConfidence: 0.9 },
  },
  {
    filename: "explain.mp4",
    category: "skincare",
    creator: "Creator B",
    sourceUrl: "https://example.test/b",
    licenseSource: "Pexels",
    licenseStatus: "pexels-license-family-declared",
    pexelsVideoId: 2,
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    relativePath: "assets/explain.mp4",
    motionStability: { translationMedian: 4, stabilityScore: 27, medianTrackingConfidence: 0.8 },
  },
  {
    filename: "payoff.mp4",
    category: "skincare",
    creator: "Creator C",
    sourceUrl: "https://example.test/c",
    licenseSource: "Pexels",
    licenseStatus: "pexels-license-family-declared",
    pexelsVideoId: 3,
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    relativePath: "assets/payoff.mp4",
    motionStability: { translationMedian: 9, stabilityScore: 24, medianTrackingConfidence: 0.75 },
  },
  {
    filename: "spare.mp4",
    category: "skincare",
    creator: "Creator D",
    sourceUrl: "https://example.test/d",
    licenseSource: "Pexels",
    licenseStatus: "pexels-license-family-declared",
    pexelsVideoId: 4,
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    relativePath: "assets/spare.mp4",
    motionStability: { translationMedian: 6, stabilityScore: 25, medianTrackingConfidence: 0.7 },
  },
];

const motionReport = Object.fromEntries(
  assets.map((asset) => [
    asset.filename,
    {
      trackedTransitions: 30,
      medianTrackingConfidence: asset.motionStability.medianTrackingConfidence,
      translationPixels: { median: asset.motionStability.translationMedian, p95: 10 },
      rotationDegrees: { median: 0.2, p95: 0.8 },
    },
  ]),
);

function makePlan(overrides = {}) {
  return buildCreativePlan({
    brief,
    brand: { name: "ClearSkin" },
    concept,
    research: { signals: { status: "unavailable", freshness: 0 } },
    scenes,
    assets,
    endCardDuration: 3,
    ...overrides,
  });
}

test("educational objective selects the problem/solution format with a full blueprint", () => {
  const plan = makePlan();

  assert.equal(plan.format.id, "educational-problem-solution");
  assert.equal(plan.storyArc.beats.length, 3);
  assert.equal(plan.typography.scenes.length, 3);
  assert.equal(plan.audio.cues.length >= 3, true);
  assert.equal(plan.hook.openingVisual.direction.includes("most dynamic"), true);
  assert.equal(typeof plan.pending[0], "string");
  assert.equal(plan.formatAlternatives.find((entry) => entry.id === "product-demonstration").rejectionReason.includes("first-party"), true);
});

test("a different objective selects a visibly different format and typography system", () => {
  const plan = makePlan({ brief: { ...brief, objective: "awareness" } });

  assert.equal(plan.format.id, "myth-vs-fact");
  const anchors = new Set(plan.typography.scenes.map((scene) => scene.verticalAnchor));
  assert.equal(anchors.size >= 2, true);
});

test("trend-responsive is rejected when live trend evidence is unavailable", () => {
  const plan = makePlan();
  const trend = plan.formatAlternatives.find((entry) => entry.id === "trend-responsive");

  assert.match(trend.rejectionReason, /Live trend data is unavailable/);
});

test("the creative plan is deterministic", () => {
  assert.deepEqual(makePlan(), makePlan());
});

test("casting gives the hook the most dynamic clip and never reuses a creator", () => {
  const plan = makePlan();
  const result = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport,
    category: "skincare",
    scenes,
    requirements: plan.footageRequirements,
    recentFiles: [],
  });

  assert.equal(result.selection.assets[0].filename, "hook.mp4");
  assert.equal(new Set(result.selection.assets.map((asset) => asset.creator)).size, 3);
  assert.equal(result.diversity.score, 1);
  assert.equal(result.selection.assets.every((asset) => asset.approvedForPublishing === false), true);
});

test("a weak sequence is rejected instead of forcing repeated creators", () => {
  const repeated = assets.map((asset) => ({ ...asset, creator: "Same Creator" }));

  assert.throws(
    () =>
      selectCreativeSequence({
        catalogueAssets: repeated,
        motionReport,
        category: "skincare",
        scenes,
        requirements: makePlan().footageRequirements,
      }),
    CreativeSequenceError,
  );
});

test("the campaign brand profile carries per-scene typography, weight and audio design", async () => {
  const plan = makePlan();
  const brand = await loadBrand(PROJECT_ROOT, "clearskin-ai");

  const profile = buildCampaignBrandProfile({
    brand,
    brief: { ...brief, platforms: ["tiktok"] },
    script: { scenes, endCard: { durationSeconds: 3 } },
    platformCopy: {},
    creativePlan: plan,
    audioConfig: { enabled: true, music: [{ file: "C:/audio/bed.wav" }], sfx: [] },
  });

  assert.equal(profile.scenes[0].typography.emphasis, plan.typography.scenes[0].emphasis);
  assert.equal(Boolean(profile.scenes[0].typography.emphasis), true);
  assert.equal(profile.scenes[1].typography.fontWeight, "regular");
  assert.equal(profile.scenes[2].typography.verticalAnchor, "lower-third");
  assert.equal(profile.audio.enabled, true);
  assert.equal(profile.publishing.approved, false);
});

test("each requested format has a different story, copy, typography and audio direction", () => {
  const cases = [
    ["educational-problem-solution", "education"],
    ["myth-vs-fact", "education"],
    ["short-form-tips", "retention"],
    ["cinematic-story", "awareness"],
    ["relatable-meme", "awareness"],
  ];
  const plans = cases.map(([format, objective]) =>
    makePlan({
      brief: { ...brief, objective, creativeDirection: { format } },
      concept: { ...concept, platform: format === "short-form-tips" || format === "cinematic-story" ? "reels" : "tiktok" },
    }),
  );

  assert.deepEqual(plans.map((plan) => plan.format.id), cases.map(([format]) => format));
  assert.equal(new Set(plans.map((plan) => plan.storyArc.structure)).size, 5);
  assert.equal(new Set(plans.map((plan) => plan.scenePlan.map((scene) => scene.headline).join("|"))).size, 5);
  assert.equal(new Set(plans.map((plan) => plan.typography.scenes.map((scene) => scene.id).join("|"))).size, 5);
  assert.equal(new Set(plans.map((plan) => plan.audio.bedVariation)).size >= 4, true);
});

test("format cues are scene-aware and placed on boundaries or explicit lead-ins", () => {
  const plans = [makePlan(), makePlan({ brief: { ...brief, creativeObjective: undefined, creativeDirection: { format: "myth-vs-fact" } } })];

  for (const plan of plans) {
    const boundaries = new Set();
    let cursor = 0;
    for (const scene of plan.scenePlan) {
      boundaries.add(Math.round(cursor * 100) / 100);
      cursor += scene.durationSeconds;
    }
    boundaries.add(plan.audio.endCardAt);

    for (const cue of plan.audio.cues) {
      const aligned = [...boundaries].some((boundary) => Math.abs(boundary - cue.at) <= 0.2);
      const intentionalLead = cue.boundaryIntent === "end-card-approach" && plan.audio.endCardAt - cue.at <= 2;
      assert.equal(aligned || intentionalLead, true, `${cue.type}@${cue.at} is not motivated`);
    }

    assert.equal(plan.audio.sceneAware.length, plan.scenePlan.length);
    assert.equal(plan.audio.cueTypes.length >= 2, true);
  }
});

test("cooldown prefers unseen footage and decays after the configured window", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  const history = {
    entries: [
      {
        campaignId: "previous",
        format: "educational-problem-solution",
        at: "2026-12-11T12:00:00Z",
        assets: assets.slice(0, 3).map((asset) => ({ filename: asset.filename, creator: asset.creator })),
      },
    ],
  };

  const recent = buildFreshnessContext({ history, now, cooldownDays: 14 });
  assert.equal(recent.classify(assets[0]).file.cooling, true);
  assert.equal(recent.classify(assets[0]).penalty > 0, true);

  const expired = buildFreshnessContext({
    history,
    now: new Date("2026-12-30T12:00:00Z"),
    cooldownDays: 14,
  });
  assert.equal(expired.classify(assets[0]).file.cooling, false);
  assert.equal(expired.classify(assets[0]).penalty, 0);

  const result = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport,
    category: "skincare",
    scenes,
    requirements: makePlan().footageRequirements,
    freshness: recent,
  });

  assert.equal(result.selection.assets.some((asset) => asset.filename === "spare.mp4"), true);
  const summary = summarizeFreshness({ context: recent, selection: result.selection, casting: result.casting });
  assert.equal(summary.policy.cooldownDays, 14);
  assert.equal(summary.reuseClassification !== "fresh", true);
});

test("consecutive campaigns run out of unseen footage honestly", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  let history = { entries: [] };
  const summaries = [];

  for (let campaign = 0; campaign < 3; campaign += 1) {
    const context = buildFreshnessContext({ history, now, cooldownDays: 14 });
    const result = selectCreativeSequence({
      catalogueAssets: assets,
      motionReport,
      category: "skincare",
      scenes,
      requirements: makePlan().footageRequirements,
      freshness: context,
    });
    const summary = summarizeFreshness({ context, selection: result.selection, casting: result.casting });
    summaries.push(summary);

    history = {
      entries: [
        ...history.entries,
        {
          campaignId: `campaign-${campaign}`,
          format: "educational-problem-solution",
          at: now.toISOString(),
          assets: result.selection.assets.map((asset) => ({
            filename: asset.filename,
            creator: asset.creator,
            shotSignature: asset.shotSignature,
            sourceUrl: asset.sourceUrl,
          })),
        },
      ],
    };
  }

  assert.equal(summaries[0].reuseClassification, "fresh");
  assert.equal(summaries[0].unseenClips >= 1, true);
  assert.equal(summaries[2].unseenClips, 0);
  assert.equal(summaries[2].reuseClassification, "unavoidable");
});

test("quality scores are measured and hard failures are enforced", () => {
  const plan = makePlan();
  const casting = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport,
    category: "skincare",
    scenes,
    requirements: plan.footageRequirements,
  });

  const sidecar = {
    durationSeconds: plan.pacing.totalDurationSeconds,
    frame: { width: 1080, height: 1920 },
    safeZone: { x: 120, y: 300, w: 840, h: 1180 },
    captions: scenes.map(() => ({
      block: { x: 130, y: 900, w: 800, h: 180 },
      segments: [
        { text: "The", emphasis: false, color: "white" },
        { text: "barrier", emphasis: true, color: "0xFFD400" },
      ],
    })),
    warnings: [],
    attribution: { required: true, assetFilenames: casting.selection.assets.map((asset) => asset.filename) },
  };

  const report = buildCreativeQuality({
    plan,
    selection: casting.selection,
    casting: casting.casting,
    renderSidecar: sidecar,
    audioLevels: { available: true, integratedLufs: -14.2, truePeakDbfs: -1.5 },
  });

  assert.equal(report.overall >= 70, true);
  assert.deepEqual(report.hardFailures, []);
  assert.equal(report.scores.diversity.score, 100);
  assert.equal(typeof report.scores.audio.score, "number");
  assert.equal(typeof report.dimensions.technical.score, "number");
  assert.equal(typeof report.dimensions.creativeCoherence.score, "number");
  assert.equal(typeof report.dimensions.visual.score, "number");
  assert.equal(typeof report.dimensions.originality.score, "number");
  assert.equal(report.dimensions.audio.humanListeningReview, "pending");
  assert.equal(report.scores.typography.inlineMixed, true);

  const outside = buildCreativeQuality({
    plan,
    selection: casting.selection,
    casting: casting.casting,
    renderSidecar: { ...sidecar, captions: scenes.map(() => ({ block: { x: 0, y: 0, w: 800, h: 200 } })) },
    audioLevels: { available: true, integratedLufs: -14, truePeakDbfs: -1 },
  });

  assert.throws(() => assertCreativeQuality(outside), CreativeQualityError);
});
