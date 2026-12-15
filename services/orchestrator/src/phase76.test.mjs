import test from "node:test";
import assert from "node:assert/strict";

import {
  FORMAT_VARIANTS,
  blueprintFor,
  blueprintVariantsFor,
} from "./format-blueprints.mjs";
import { buildCreativePlan } from "./creative-plan.mjs";
import { selectCreativeSequence } from "./creative-media.mjs";
import { buildCreativeQuality } from "./creative-quality.mjs";
import { buildMusicMix } from "./music-library.mjs";

const category = "skincare";
const scenes = [
  {
    order: 1,
    purpose: "hook",
    sceneLabel: "QUESTION",
    durationSeconds: 4,
    headline: "What is your routine asking your skin to do?",
    visualIntent: "direct mirrored gaze, still face",
    searchTerms: ["mirror", "face"],
  },
  {
    order: 2,
    purpose: "development",
    sceneLabel: "SIGNAL",
    durationSeconds: 5,
    headline: "Hot water and scrubbing can leave the barrier raw.",
    visualIntent: "water and scrubbing at the sink",
    searchTerms: ["water", "scrubbing"],
  },
  {
    order: 3,
    purpose: "payoff",
    sceneLabel: "ACTION",
    durationSeconds: 5,
    headline: "Lower the temperature and add moisturiser after.",
    visualIntent: "cream applied gently",
    searchTerms: ["cream", "applying"],
  },
];

const fixtures = [
  ["mirror.mp4", "Creator Mirror", "a woman checking her face in the mirror", 12],
  ["water.mp4", "Creator Water", "woman scrubbing her face with soap and water", 12],
  ["cream.mp4", "Creator Cream", "woman applying moisturizer and cream", 12],
];

function assetFor([filename, creator, phrase, duration], index) {
  return {
    filename,
    category,
    creator,
    sourceUrl: `https://www.pexels.com/video/${phrase.replace(/\s+/g, "-")}-${index + 1}/`,
    source: "Pexels",
    licenseSource: "Pexels",
    licenseStatus: "pexels-license-family-declared",
    pexelsVideoId: index + 1,
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: duration,
    width: 1080,
    height: 1920,
    relativePath: `assets/footage/${filename}`,
  };
}

const assets = fixtures.map(assetFor);
const motionReport = Object.fromEntries(
  assets.map((asset, index) => [
    asset.filename,
    {
      trackedTransitions: 20,
      translationPixels: { median: 10 + index, p95: 12 + index },
      rotationDegrees: { median: 0.2, p95: 0.4 },
      medianTrackingConfidence: 0.84,
    },
  ]),
);

test("every format has at least two materially different narrative variants", () => {
  assert.ok(Object.keys(FORMAT_VARIANTS).length >= 5);

  for (const [formatId, variants] of Object.entries(FORMAT_VARIANTS)) {
    assert.ok(variants.length >= 2, `${formatId} needs more than one structure`);
    assert.equal(new Set(variants.map((entry) => entry.storyStructure)).size, variants.length);
    assert.equal(new Set(variants.map((entry) => entry.variantId)).size, variants.length);

    for (const variant of variants) {
      assert.ok(variant.scenes.length >= 3);
      assert.ok(variant.scenes.every((scene) => scene.visualIntent && scene.searchTerms.length > 0));
      assert.ok(variant.scenes.every((scene) => scene.sceneLabel));
    }
  }

  const total = Object.values(FORMAT_VARIANTS).flat().length;
  assert.ok(total >= 12, `expected a larger structure library, found ${total}`);
});

test("blueprint selection avoids the most recent structure for a format", () => {
  const variants = blueprintVariantsFor("educational-problem-solution");
  const history = {
    campaigns: [
      { format: "educational-problem-solution", structure: variants[0].storyStructure },
    ],
  };
  const selected = blueprintFor("educational-problem-solution", { history });
  assert.notEqual(selected.storyStructure, variants[0].storyStructure);
  assert.equal(selected.variantId, variants[1].variantId);
});

test("casting records scene-intent matches and scarcity instead of pretending relevance", () => {
  const result = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport,
    category,
    scenes,
  });

  assert.equal(result.casting.length, 3);
  assert.equal(result.casting[0].intentMatch.matched.includes("mirror"), true);
  assert.equal(result.casting[1].intentMatch.matched.includes("water"), true);
  assert.equal(result.casting[2].intentMatch.matched.includes("cream"), true);
  assert.equal(
    result.casting.every((entry) => ["single-option", "limited", "adequate"].includes(entry.scarcity.level)),
    true,
  );
  assert.equal(result.casting.every((entry) => entry.scarcity.matchingClips >= 1), true);
  assert.equal(result.casting.every((entry) => entry.scarcity.note.includes("matched")), true);
  assert.equal(result.diversity.sourceCount, 1);
});

test("low freshness caps the overall score and is exposed as a weakness", () => {
  const plan = buildCreativePlan({
    brief: {
      campaignId: "phase76-quality",
      objective: "education",
      audience: "adults",
      category,
      productOrTopic: "barrier repair",
      platforms: ["tiktok"],
      callToAction: "Check your routine",
    },
    brand: { name: "ClearSkin" },
    concept: { platform: "tiktok", aspect: "9:16", hook: { text: "What is your routine asking your skin to do?" } },
    research: {},
    scenes,
    assets,
    endCardDuration: 3,
  });
  const casting = selectCreativeSequence({
    catalogueAssets: assets,
    motionReport,
    category,
    scenes: plan.scenePlan,
    requirements: plan.footageRequirements,
  });
  const sidecar = {
    durationSeconds: plan.pacing.totalDurationSeconds,
    frame: { width: 1080, height: 1920 },
    safeZone: { x: 90, y: 240, w: 900, h: 1320 },
    captions: plan.scenePlan.map(() => ({
      block: { x: 120, y: 900, w: 800, h: 180 },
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
    audioLevels: { available: true, integratedLufs: -14, truePeakDbfs: -1.5 },
    freshness: {
      freshnessScore: 10,
      unseenClips: 0,
      selectedClips: 3,
      coolingClips: 3,
      reuseClassification: "unavoidable",
      unavoidableReuse: casting.selection.assets.map((asset) => asset.filename),
      policy: { cooldownDays: 14 },
    },
  });

  assert.ok(report.overall <= 55, `expected the cap, got ${report.overall}`);
  assert.ok(report.scoreCaps.some((entry) => entry.max === 55));
  assert.ok(report.weaknesses.some((entry) => entry.startsWith("overall capped at 55")));
  assert.equal(report.assessment.technical.basis, "measured");
  assert.match(report.assessment.subjective.note, /human/i);
});

test("music section selection uses a verified section rather than always the opening", () => {
  const track = {
    trackId: "mixkit-test",
    durationSeconds: 160,
    localPath: "assets/music/test.mp3",
    beatGridAvailable: false,
  };
  const first = buildMusicMix({ track, durationSeconds: 20, formatId: "cinematic-story" });
  const repeat = buildMusicMix({ track, durationSeconds: 20, formatId: "cinematic-story" });
  const other = buildMusicMix({ track, durationSeconds: 20, formatId: "short-form-tips" });

  assert.equal(first.start, repeat.start);
  assert.ok(first.start >= 0 && first.start <= 140);
  assert.notEqual(first.start, other.start);
  assert.match(first.section.basis, /verified local recording/);
});
