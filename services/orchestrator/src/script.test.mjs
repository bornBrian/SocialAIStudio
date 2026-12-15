import test from "node:test";
import assert from "node:assert/strict";

import { buildConcepts } from "../../content-engine/src/creative.mjs";
import {
  MAX_HEADLINE_CHARACTERS,
  buildPlatformCopy,
  buildScenePlan,
  headlineOverlap,
} from "./script.mjs";

const brand = {
  id: "clearskin-ai",
  name: "ClearSkin AI",
  copy: { hashtags: ["#skincare", "#skincaretips"] },
  endCard: {
    title: "ClearSkin AI",
    tagline: "YOUR SKIN, MEASURED.",
    label: "AVAILABLE ON GOOGLE PLAY",
    background: "0x101010",
  },
};

const brief = {
  campaignId: "clearskin-test",
  brand: "clearskin-ai",
  productOrTopic: "skin barrier repair",
  objective: "education",
  audience: "skincare beginners",
  platforms: ["tiktok", "reels", "shorts"],
  durationDays: 14,
  category: "skincare",
  researchQueries: ["skin barrier"],
  callToAction: "Search: ClearSkin AI",
};

function conceptWith(structure) {
  const concepts = buildConcepts({
    brand,
    topic: brief.productOrTopic,
    platform: "tiktok",
    count: 5,
    date: "2026-12-12",
  });

  const found = concepts.find((concept) => concept.structure === structure);
  assert.ok(found, `missing structure ${structure}`);
  return found;
}

test("three-beat concept maps to three scenes that sum to the target duration", () => {
  const concept = conceptWith("hook-proof-cta");
  const script = buildScenePlan({ concept, brief, brand });

  assert.equal(script.scenes.length, 3);
  assert.equal(script.footageUsage.clipsRequired, 3);
  assert.equal(script.footageUsage.repeatedClips, 0);
  assert.ok(Math.abs(script.totalDurationSeconds - concept.durationSeconds) < 0.05);

  const sceneSum = script.scenes.reduce((total, scene) => total + scene.durationSeconds, 0);
  assert.ok(Math.abs(sceneSum + script.endCard.durationSeconds - script.totalDurationSeconds) < 0.05);

  for (const scene of script.scenes) {
    assert.ok(scene.headline.length > 0);
    assert.ok(scene.headline.length <= MAX_HEADLINE_CHARACTERS);
    assert.ok(scene.eyebrow.length > 0);
    assert.ok(scene.voiceoverLine.length > 0);
    assert.ok(scene.durationSeconds >= 2);
    assert.equal(scene.generationMode, "deterministic-template");
  }

  assert.equal(script.endCard.cta, brief.callToAction);
  assert.equal(script.aiUsed, false);
  assert.deepEqual(script.copyWarnings, []);

  // The hook raises the tension; the development scene must add detail rather
  // than restate the same sentence.
  assert.ok(headlineOverlap(script.scenes[0].headline, script.scenes[1].headline) < 0.7);
});

test("two-beat structures do not pad the timeline with a repeated clip", () => {
  const concept = conceptWith("myth-truth");
  const script = buildScenePlan({ concept, brief, brand });

  assert.equal(script.scenes.length, 2);
  assert.equal(script.footageUsage.repeatedClips, 0);
  assert.ok(Math.abs(script.totalDurationSeconds - concept.durationSeconds) < 0.05);
});

test("platform copy exists for every requested platform with counted characters", () => {
  const concept = conceptWith("hook-proof-cta");
  const copy = buildPlatformCopy({ brief, concept, brand });

  assert.deepEqual(Object.keys(copy.platforms), brief.platforms);

  for (const [platform, entry] of Object.entries(copy.platforms)) {
    assert.equal(entry.platform, platform);
    assert.equal(entry.characterCount, entry.caption.length);
    assert.ok(entry.characterCount <= entry.captionLimit);
    assert.equal(entry.callToAction, brief.callToAction);
    assert.ok(entry.hashtags.includes("#skincare"));
    assert.match(entry.caption, /skin barrier/i);
    assert.match(entry.caption, /Search: ClearSkin AI/);
    assert.equal(entry.generationMode, "deterministic-template");
  }

  assert.equal(copy.aiUsed, false);
  assert.match(copy.note, /not trend-derived/);

  assert.notEqual(copy.platforms.tiktok.caption, copy.platforms.reels.caption);
  assert.notEqual(copy.platforms.reels.caption, copy.platforms.shorts.caption);
  assert.ok(copy.platforms.reels.hashtags.includes("#reels"));
  assert.ok(copy.platforms.shorts.hashtags.includes("#shorts"));
  assert.match(copy.platforms.shorts.caption, /^Quick breakdown:/);
});

test("headline overlap catches a reused sentence", () => {
  assert.ok(
    headlineOverlap(
      "The skin barrier step almost everyone skips",
      "THE SKIN BARRIER STEP ALMOST EVERYONE SKIPS",
    ) >= 0.7,
  );
  assert.equal(
    headlineOverlap("The skin barrier step almost everyone skips", "THE BASICS, MEASURED"),
    0,
  );
});
