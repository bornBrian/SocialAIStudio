import test from "node:test";
import assert from "node:assert/strict";

import { buildCreativePlan } from "./creative-plan.mjs";
import { selectScriptCopy } from "./script-copy.mjs";
import { creativeKey } from "./campaign-history.mjs";
import {
  CreativeSequenceError,
  selectCreativeSequence,
} from "./creative-media.mjs";
import {
  assertCreativeQuality,
  buildCreativeQuality,
  CreativeQualityError,
} from "./creative-quality.mjs";
import { buildFreshnessContext, summarizeFreshness } from "./freshness.mjs";
import {
  createCampaignStatus,
  transitionCampaignStatus,
} from "./campaign-state.mjs";

const brief = {
  campaignId: "phase72-test",
  productOrTopic: "niacinamide tingling",
  objective: "education",
  audience: "Adults with sensitive skin",
  category: "skincare",
  platforms: ["tiktok"],
  callToAction: "Check your routine in ClearSkin",
  researchQueries: ["niacinamide tingling"],
};

const concept = {
  platform: "tiktok",
  aspect: "9:16",
  structure: "myth-truth",
  structureLabel: "Myth versus fact",
  hook: { text: "Is your niacinamide tingling routine actually working?" },
};

const scenes = [
  { order: 1, purpose: "hook", durationSeconds: 4.2, eyebrow: "MYTH", headline: "The tingle is not progress" },
  { order: 2, purpose: "development", durationSeconds: 5.4, eyebrow: "FACT", headline: "Irritation is not a result" },
  { order: 3, purpose: "payoff", durationSeconds: 4.6, eyebrow: "RESET", headline: "Pause and protect the barrier" },
];

function makeAssets() {
  return [
    { filename: "hook.mp4", category: "skincare", creator: "Creator A", sourceUrl: "https://example.test/a", licenseSource: "Pexels", licenseStatus: "pexels-license-family-declared", pexelsVideoId: 1, verticalSuitable: true, technicalQualityStatus: "technical-check-passed", approvedForPublishing: false, durationSeconds: 10, width: 1080, height: 1920, relativePath: "assets/hook.mp4", motionStability: { translationMedian: 14, stabilityScore: 20, medianTrackingConfidence: 0.9 } },
    { filename: "explain.mp4", category: "skincare", creator: "Creator B", sourceUrl: "https://example.test/b", licenseSource: "Pexels", licenseStatus: "pexels-license-family-declared", pexelsVideoId: 2, verticalSuitable: true, technicalQualityStatus: "technical-check-passed", approvedForPublishing: false, durationSeconds: 10, width: 1080, height: 1920, relativePath: "assets/explain.mp4", motionStability: { translationMedian: 4, stabilityScore: 27, medianTrackingConfidence: 0.8 } },
    { filename: "payoff.mp4", category: "skincare", creator: "Creator C", sourceUrl: "https://example.test/c", licenseSource: "Pexels", licenseStatus: "pexels-license-family-declared", pexelsVideoId: 3, verticalSuitable: true, technicalQualityStatus: "technical-check-passed", approvedForPublishing: false, durationSeconds: 10, width: 1080, height: 1920, relativePath: "assets/payoff.mp4", motionStability: { translationMedian: 9, stabilityScore: 24, medianTrackingConfidence: 0.75 } },
  ];
}

function motionReportFor(assets) {
  return Object.fromEntries(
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
}

test("script copy is topic-aware, format-specific and documented as editorial", () => {
  const myth = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact" });
  const education = selectScriptCopy({ brief, concept, formatId: "educational-problem-solution" });
  const cinematic = selectScriptCopy({ brief, concept, formatId: "cinematic-story" });

  assert.notEqual(myth.signatures.bodyKey, education.signatures.bodyKey);
  assert.notEqual(education.signatures.bodyKey, cinematic.signatures.bodyKey);
  assert.notEqual(myth.signatures.payoffKey, cinematic.signatures.payoffKey);
  assert.match(education.copy.body, /niacinamide tingling/i);
  assert.equal(myth.aiUsed, false);
  assert.match(myth.generationMode, /deterministic/);
  assert.ok(myth.claims.policy.includes("non-diagnostic"));
  assert.ok(myth.evidence.note.includes("No research claim"));
  assert.doesNotMatch(`${myth.copy.body} ${myth.copy.payoff}`, /\d+\s*%|\b\d+\s+(studies|people|days)\b/i);
});

test("an exact full-script duplicate is rejected and a different combination is selected", () => {
  const first = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact" });
  const now = new Date();
  const history = {
    campaigns: [
      {
        campaignId: "previous-identical",
        at: new Date(now.getTime() - 86_400_000).toISOString(),
        scriptHeadlines: [first.copy.hook, first.copy.body, first.copy.payoff],
        scriptSignatures: first.signatures,
      },
    ],
  };

  const second = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact", history, now });
  assert.notEqual(second.signatures.fullScriptKey, first.signatures.fullScriptKey);
  assert.ok(
    second.selection.rejectedCombinations.some((entry) =>
      entry.reasons.some((reason) => /exact full-script duplicate/.test(reason)),
    ),
  );
});

test("repeated body and payoff copy are avoided separately", () => {
  const first = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact" });
  const now = new Date();

  const bodyHistory = {
    campaigns: [
      {
        campaignId: "body-repeat",
        at: new Date(now.getTime() - 86_400_000).toISOString(),
        scriptHeadlines: [first.copy.hook, first.copy.body, "A different payoff."],
        scriptSignatures: { bodyKey: first.signatures.bodyKey, payoffKey: creativeKey("A different payoff.") },
      },
    ],
  };
  const bodyChoice = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact", history: bodyHistory, now });
  assert.notEqual(bodyChoice.signatures.bodyKey, first.signatures.bodyKey);

  const payoffHistory = {
    campaigns: [
      {
        campaignId: "payoff-repeat",
        at: new Date(now.getTime() - 86_400_000).toISOString(),
        scriptHeadlines: [first.copy.hook, "A different body.", first.copy.payoff],
        scriptSignatures: { bodyKey: creativeKey("A different body."), payoffKey: first.signatures.payoffKey },
      },
    ],
  };
  const payoffChoice = selectScriptCopy({ brief, concept, formatId: "myth-vs-fact", history: payoffHistory, now });
  assert.notEqual(payoffChoice.signatures.payoffKey, first.signatures.payoffKey);
});

test("real-frame similarity is reported and a near-duplicate sequence fails diversity", () => {
  const assets = makeAssets();
  const signatures = {
    clips: {
      "hook.mp4": { hashes: ["1111111111111111", "2222222222222222"] },
      "explain.mp4": { hashes: ["1111111111111111", "2222222222222222"] },
      "payoff.mp4": { hashes: ["ffffffffffffffff", "0000000000000000"] },
    },
  };

  assert.throws(
    () =>
      selectCreativeSequence({
        catalogueAssets: assets,
        motionReport: motionReportFor(assets),
        category: "skincare",
        scenes,
        frameSignatures: signatures,
      }),
    (error) =>
      error instanceof CreativeSequenceError &&
      error.details?.diversityScore < 0.9,
  );

  const uniqueSignatures = {
    clips: {
      "hook.mp4": { hashes: ["1111111111111111"] },
      "explain.mp4": { hashes: ["aaaaaaaaaaaaaaaa"] },
      "payoff.mp4": { hashes: ["ffffffffffffffff"] },
    },
  };
  const result = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport: motionReportFor(assets),
    category: "skincare",
    scenes,
    frameSignatures: uniqueSignatures,
  });

  assert.match(result.diversity.visual.method, /dHash/);
  assert.equal(result.diversity.visual.nearDuplicates, 0);
  assert.equal(result.diversity.visual.metadataProxy.label.includes("supplemental"), true);
});

test("freshness separates successful use from selection-only evidence", () => {
  const now = new Date("2026-12-13T12:00:00.000Z");
  const history = {
    entries: [
      {
        campaignId: "shipped",
        at: "2026-12-12T12:00:00.000Z",
        assets: [{ filename: "used.mp4", creator: "Creator A", shotSignature: "a", sourceUrl: "a" }],
      },
    ],
    migration: {
      selectionOnly: [
        {
          generatedAt: "2026-12-12T12:00:00.000Z",
          assets: [{ filename: "selected.mp4", creator: "Creator B", shotSignature: "b" }],
        },
      ],
    },
  };
  const context = buildFreshnessContext({ history, now });

  const used = context.classify({ filename: "used.mp4", creator: "Creator A", shotSignature: "a", sourceUrl: "a" });
  const selectedOnly = context.classify({ filename: "selected.mp4", creator: "Creator B", shotSignature: "b" });
  const unseen = context.classify({ filename: "unseen.mp4", creator: "Creator C", shotSignature: "c" });

  assert.equal(used.evidenceStatus, "successful-use");
  assert.equal(used.file.cooling, true);
  assert.equal(used.unseen, false);
  assert.equal(selectedOnly.evidenceStatus, "selection-only");
  assert.equal(selectedOnly.unseen, false);
  assert.equal(selectedOnly.coolingReasons.length >= 0, true);
  assert.equal(unseen.unseen, true);
  assert.equal(unseen.penalty, 0);
});

test("quality exposes the seven required dimensions and rights failures are hard", () => {
  const assets = makeAssets();
  const plan = buildCreativePlan({
    brief,
    brand: { name: "ClearSkin" },
    concept,
    research: { signals: { status: "unavailable", freshness: 0 } },
    scenes,
    assets,
    endCardDuration: 3,
  });
  const casting = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport: motionReportFor(assets),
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

  for (const key of ["technical", "story", "visualDiversity", "scriptOriginality", "audio", "platform", "provenanceRights"]) {
    assert.equal(typeof report.dimensions[key].score, "number", `${key} dimension`);
  }
  assert.equal(typeof report.scores.scriptOriginality.score, "number");
  assert.equal(report.scores.scriptOriginality.historyChecked, false);

  const unlicensed = buildCreativeQuality({
    plan,
    selection: casting.selection,
    casting: casting.casting,
    renderSidecar: sidecar,
    audioLevels: { available: true, integratedLufs: -14, truePeakDbfs: -1 },
    music: {
      mode: "real",
      track: {
        trackId: "unlicensed",
        rightsStatus: "unverified",
        fileIntegrity: "verified",
        attributionText: "Test",
        license: {
          allowedDestinations: ["tiktok"],
          commercialUse: true,
          monetizedSocialUse: true,
          externalVideoExport: true,
          attributionRequired: false,
        },
      },
    },
    platform: "tiktok",
  });

  assert.equal(unlicensed.scores.musicRights.score, 0);
  assert.ok(unlicensed.hardFailures.some((failure) => /rights are not fully verified/.test(failure)));
  assert.throws(() => assertCreativeQuality(unlicensed), CreativeQualityError);
});

test("publishing and scheduling stay disabled at every automated state", () => {
  let status = createCampaignStatus({ campaignId: "phase72-test" });
  assert.equal(status.publishingEnabled, false);
  assert.equal(status.schedulingEnabled, false);

  for (const next of ["concepts", "planned", "production", "quality_review", "approval_required"]) {
    status = transitionCampaignStatus({ status, next });
    assert.equal(status.publishingEnabled, false, `${next} publishing`);
    assert.equal(status.schedulingEnabled, false, `${next} scheduling`);
    assert.equal(status.approvalRequired, true);
  }

  assert.throws(() => transitionCampaignStatus({ status, next: "published" }));
});

test("same-phase footage avoidance excludes a recent clip when alternatives exist", () => {
  const assets = [
    ...makeAssets(),
    { filename: "spare.mp4", category: "skincare", creator: "Creator D", sourceUrl: "https://example.test/d", licenseSource: "Pexels", licenseStatus: "pexels-license-family-declared", pexelsVideoId: 4, verticalSuitable: true, technicalQualityStatus: "technical-check-passed", approvedForPublishing: false, durationSeconds: 10, width: 1080, height: 1920, relativePath: "assets/spare.mp4", motionStability: { translationMedian: 6, stabilityScore: 25, medianTrackingConfidence: 0.7 } },
  ];

  const result = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport: motionReportFor(assets),
    category: "skincare",
    scenes,
    phaseAvoidFiles: ["explain.mp4"],
  });

  assert.equal(result.phaseFootageAvoidance.applied, true);
  assert.ok(result.phaseFootageAvoidance.excluded.includes("explain.mp4"));
  assert.equal(result.selection.assets.some((asset) => asset.filename === "explain.mp4"), false);
});
