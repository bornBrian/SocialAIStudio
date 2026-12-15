import test from "node:test";
import assert from "node:assert/strict";

import {
  brandFitFor,
  brandSafetyFor,
  evaluateConcepts,
  planConcepts,
  selectConcept,
} from "./concepts.mjs";
import { buildConcepts } from "../../content-engine/src/creative.mjs";

const brief = {
  brand: "clearskin-ai",
  productOrTopic: "skin barrier repair",
  objective: "education",
  audience: "skincare beginners",
  platforms: ["tiktok"],
  durationDays: 14,
  category: "skincare",
  researchQueries: ["skin barrier"],
};

const brand = {
  id: "clearskin-ai",
  name: "ClearSkin AI",
  voice: { tone: ["calm", "clinical"], avoid: ["miracle cures"] },
  copy: { hashtags: ["#skincare"] },
  endCard: { cta: "Search: ClearSkin AI" },
};

const liveResearch = {
  status: "live",
  signals: { status: "live-derived", searchDemand: 0.7, freshness: 0.8, competition: 0.4 },
};

test("three distinct concepts are generated and ranked", () => {
  const plan = planConcepts({
    brief,
    brand,
    research: liveResearch,
    eligibleClipCount: 8,
    count: 3,
    date: "2026-12-12",
  });

  assert.equal(plan.candidates.length, 3);
  assert.equal(new Set(plan.candidates.map((concept) => concept.structure)).size, 3);
  assert.equal(plan.selection.ranking.length, 3);
  assert.equal(plan.selection.alternatives.length, 2);
  assert.ok(plan.selection.reasons.length >= 3);
  assert.equal(plan.aiUsed, false);
  assert.equal(plan.generationMode, "deterministic-template");

  const scores = plan.selection.ranking.map((entry) => entry.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
});

test("selection is reproducible for identical inputs", () => {
  const options = {
    brief,
    brand,
    research: liveResearch,
    eligibleClipCount: 8,
    count: 3,
    date: "2026-12-12",
  };

  const first = planConcepts(options);
  const second = planConcepts(options);

  assert.equal(first.selection.selected.id, second.selection.selected.id);
  assert.deepEqual(
    first.selection.ranking.map((entry) => entry.id),
    second.selection.ranking.map((entry) => entry.id),
  );
});

test("equal scores keep the earlier candidate instead of shuffling", () => {
  const concepts = buildConcepts({
    brand,
    topic: "skin barrier",
    platform: "tiktok",
    count: 2,
    date: "2026-12-12",
  });
  const evaluated = evaluateConcepts({
    concepts,
    brief,
    brand,
    research: liveResearch,
    eligibleClipCount: 3,
  }).map((concept) => ({
    ...concept,
    evaluation: { ...concept.evaluation, score: 70, grade: "promising" },
  }));

  const selection = selectConcept(evaluated);

  assert.equal(selection.selected.id, evaluated[0].id);
  assert.match(selection.alternatives[0].rejectionReason, /equal score/);
});

test("brand-avoided phrasing lowers brand safety and the score", () => {
  const concept = buildConcepts({
    brand,
    topic: "miracle cures for skin",
    platform: "tiktok",
    count: 1,
    date: "2026-12-12",
  })[0];

  const safety = brandSafetyFor({
    concept,
    brief: { ...brief, productOrTopic: "miracle cures for skin" },
    brand,
  });

  assert.equal(safety.value, 0.2);
  assert.match(safety.basis, /miracle cures/);
});

test("unavailable research is labelled, not fabricated", () => {
  const plan = planConcepts({
    brief,
    brand,
    research: {
      status: "unavailable",
      signals: {
        status: "unavailable-neutral",
        searchDemand: 0.5,
        freshness: 0.5,
        competition: 0.5,
      },
    },
    eligibleClipCount: null,
    count: 2,
  });

  for (const concept of plan.candidates) {
    assert.equal(concept.evaluation.signalStatus, "unavailable-neutral");
    assert.match(concept.evaluation.footageAvailability.status, /neutral baseline/);
  }
});

test("brand fit documents its basis and rewards an objective-matching structure", () => {
  const concepts = buildConcepts({
    brand,
    topic: "skin barrier",
    platform: "tiktok",
    count: 3,
    date: "2026-12-12",
  });

  const matching = concepts.find((concept) => concept.structure === "problem-agitate-solve");
  assert.ok(matching, "expected the problem-agitate-solve concept");

  const fit = brandFitFor({ concept: matching, brief, brand });

  assert.ok(fit.value > 0.5 && fit.value <= 1);
  assert.ok(fit.basis.matchedTags.length > 0);
  assert.match(fit.basis.formula, /0\.5/);

  const productFirst = brandFitFor({ concept: concepts[0], brief, brand });
  assert.ok(productFirst.value < fit.value);
  assert.deepEqual(productFirst.basis.matchedTags, []);
});
