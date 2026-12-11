import test from "node:test";
import assert from "node:assert/strict";

import {
  abVariants,
  buildConcepts,
  scoreOpportunity,
  PLATFORM_FORMATS,
  STRUCTURES,
} from "./creative.mjs";

const brand = {
  id: "clearskin-ai",
  voice: { tone: ["curiosity", "specificity"] },
  endCard: { cta: "Search: ClearSkin AI" },
  copy: { hashtags: ["#skincare"] },
};

test("opportunity score is bounded and graded", () => {
  const strong = scoreOpportunity({
    searchDemand: 0.9,
    brandFit: 0.9,
    freshness: 0.8,
    competition: 0.2,
    footageAvailability: 0.8,
  });

  assert.ok(strong.score >= 75);
  assert.equal(strong.grade, "strong");

  const weak = scoreOpportunity({
    searchDemand: 0.1,
    brandFit: 0.2,
    freshness: 0.1,
    competition: 0.9,
    footageAvailability: 0.1,
  });

  assert.ok(weak.score < 30);
  assert.equal(weak.grade, "skip");
});

test("opportunity scoring inverts competition and flags unsafe sources", () => {
  const lowCompetition = scoreOpportunity({ searchDemand: 0.5, competition: 0.1 });
  const highCompetition = scoreOpportunity({ searchDemand: 0.5, competition: 0.9 });

  assert.ok(lowCompetition.score > highCompetition.score);

  const unsafe = scoreOpportunity({ brandSafety: 0.1, footageAvailability: 0.2 });
  assert.equal(unsafe.blockingSignals, "insufficient-safe-source");
});

test("concepts use distinct structures and platform formats", () => {
  const concepts = buildConcepts({ brand, topic: "skin barrier", platform: "reels", count: 3 });

  assert.equal(concepts.length, 3);
  assert.equal(new Set(concepts.map((c) => c.structure)).size, 3);

  for (const concept of concepts) {
    assert.equal(concept.aspect, "9:16");
    assert.ok(concept.durationSeconds >= PLATFORM_FORMATS.reels.minSeconds);
    assert.ok(concept.durationSeconds <= PLATFORM_FORMATS.reels.maxSeconds);
    assert.equal(concept.publishingApproved, false);
    assert.ok(STRUCTURES[concept.structure]);
    assert.ok(concept.hook.text.length > 10);
    assert.equal(concept.beats.length, STRUCTURES[concept.structure].beats.length);
    assert.equal(concept.assetStrategy, "real-footage-first");
  }
});

test("concept ids are deterministic for the same inputs", () => {
  const first = buildConcepts({ brand, topic: "skin barrier", date: "2026-12-11" });
  const second = buildConcepts({ brand, topic: "skin barrier", date: "2026-12-11" });

  assert.deepEqual(first.map((c) => c.id), second.map((c) => c.id));
});

test("A/B variants keep the topic and change the hook", () => {
  const [concept] = buildConcepts({ brand, topic: "skin barrier", count: 1 });
  const variants = abVariants(concept, 2);

  assert.equal(variants.length, 2);

  for (const variant of variants) {
    assert.equal(variant.topic, concept.topic);
    assert.equal(variant.variantOf, concept.id);
    assert.notEqual(variant.hook.type, concept.hook.type);
    assert.equal(variant.publishingApproved, false);
  }
});

test("brand tone words are not mislabelled as hook types", () => {
  const clearSkin = {
    ...brand,
    voice: { tone: ["calm", "clinical", "reassuring"] },
  };

  const concepts = buildConcepts({
    brand: clearSkin,
    topic: "skin barrier",
    platform: "tiktok",
    count: 3,
  });
  const hooks = concepts.map((concept) => concept.hook);

  for (const hook of hooks) {
    assert.ok(
      ["curiosity", "specificity", "contrast", "question", "demonstration"].includes(
        hook.type,
      ),
      `unexpected hook type ${hook.type}`,
    );
  }

  assert.equal(new Set(hooks.map((hook) => hook.text)).size, 3, "hooks must differ");
  assert.equal(hooks[0].tone, "calm", "tone is retained as metadata");
});

test("concept ids include the topic and never collide across topics", () => {
  const barrier = buildConcepts({ brand, topic: "skin barrier", date: "2026-12-11" });
  const acne = buildConcepts({ brand, topic: "acne", date: "2026-12-11" });

  assert.match(barrier[0].id, /skin-barrier/);
  assert.match(acne[0].id, /acne/);
  assert.notEqual(barrier[0].id, acne[0].id);
});

test("unsupported platforms and missing topics fail loudly", () => {
  assert.throws(() => buildConcepts({ brand, topic: "x", platform: "myspace" }), /Unsupported platform/);
  assert.throws(() => buildConcepts({ brand }), /needs a topic/);
});
