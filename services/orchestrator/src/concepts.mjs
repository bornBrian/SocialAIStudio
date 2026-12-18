/**
 * Concept generation and evaluation.
 *
 * Generation reuses the content engine's deterministic concept builder. This
 * module adds campaign-specific evaluation: each candidate is scored with the
 * existing `scoreOpportunity` primitives using only real signals (public
 * headline volume/recency and actual eligible footage), plus explicit
 * brand-fit and brand-safety checks from the brief and brand profile.
 *
 * Deterministic templates are never presented as original creative work or as
 * output from an AI model. Every concept carries `generationMode`.
 */

import {
  PLATFORM_FORMATS,
  STRUCTURES,
  buildConcepts,
  scoreOpportunity,
} from "../../content-engine/src/creative.mjs";
import {
  creativeKey,
  historyPenaltyForConcept,
  normalizeCreativeText,
} from "./campaign-history.mjs";

const OBJECTIVE_TAGS = Object.freeze({
  awareness: ["product", "app", "lifestyle"],
  consideration: ["problem-aware", "education", "demo"],
  conversion: ["product", "app", "demo"],
  education: ["education", "authority", "problem-aware"],
  retention: ["routine", "lifestyle", "education"],
});

const OBJECTIVE_ANGLES = Object.freeze({
  awareness: "Show a familiar routine in a way the audience has not seen before.",
  consideration: "Explain the specific step that changes the outcome, with proof on screen.",
  conversion: "Demonstrate the product doing the job, then make the next step unmistakable.",
  education: "Replace a common misconception with a clear, measured explanation.",
  retention: "Show a repeatable routine the audience can keep using after the first watch.",
});

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

/**
 * Per-concept brand fit. The structure's documented best-fit tags are compared
 * with the objective's expected tags; the hook tone contributes when the brand
 * voice lists it. The basis is recorded so the number is auditable.
 */
export function brandFitFor({ concept, brief, brand }) {
  const structure = STRUCTURES[concept.structure];
  const objectiveTags = OBJECTIVE_TAGS[brief.objective] ?? [];
  const matched = (structure?.bestFor ?? []).filter((tag) => objectiveTags.includes(tag));
  const toneMatch =
    concept.hook.tone && (brand?.voice?.tone ?? []).includes(concept.hook.tone);

  const value = clamp01(0.5 + 0.15 * matched.length + (toneMatch ? 0.05 : 0));

  return {
    value: Math.round(value * 100) / 100,
    basis: {
      structure: concept.structure,
      structureBestFor: structure?.bestFor ?? [],
      objectiveTags,
      matchedTags: matched,
      hookToneMatchedBrand: Boolean(toneMatch),
      formula: "0.5 + 0.15 per matched best-fit tag + 0.05 for a brand-voice tone match",
    },
  };
}

/**
 * Brand safety is a hard signal: if the brief's topic repeats a phrase the
 * brand voice explicitly avoids, the concept cannot be selected as strong.
 */
export function brandSafetyFor({ concept, brief, brand }) {
  const avoid = (brand?.voice?.avoid ?? []).map((phrase) => String(phrase).toLowerCase());
  const haystack = `${brief.productOrTopic} ${concept.hook.text}`.toLowerCase();
  const hits = avoid.filter((phrase) => phrase && haystack.includes(phrase));

  return {
    value: hits.length > 0 ? 0.2 : 1,
    basis:
      hits.length > 0
        ? `contains brand-avoided phrasing: ${hits.join(", ")}`
        : "no brand-avoided phrasing detected in topic or hook",
  };
}

export function deriveAngle({ concept, brief }) {
  const structure = STRUCTURES[concept.structure];
  return {
    text: OBJECTIVE_ANGLES[brief.objective] ?? OBJECTIVE_ANGLES.awareness,
    narrative: `${structure.label}: ${OBJECTIVE_ANGLES[brief.objective] ?? ""}`.trim(),
    topic: brief.productOrTopic,
  };
}

/**
 * Scores every candidate with the shared opportunity model.
 *
 * @param {object} input
 * @param {object[]} input.concepts
 * @param {object} input.brief
 * @param {object} input.brand
 * @param {object} input.research   output of gatherResearch
 * @param {number|null} input.eligibleClipCount real eligible clips, null when unknown
 */
export function evaluateConcepts({
  concepts,
  brief,
  brand,
  research,
  eligibleClipCount,
  history = null,
  now = new Date(),
}) {
  const signals = research?.signals ?? {};
  const footageAvailable =
    Number.isInteger(eligibleClipCount) ? clamp01(eligibleClipCount / 3) : 0.5;
  const footageStatus =
    Number.isInteger(eligibleClipCount)
      ? `${eligibleClipCount} eligible clip(s) in the current catalogue`
      : "catalogue probe unavailable; neutral baseline";

  return concepts.map((concept, index) => {
    const brandFit = brandFitFor({ concept, brief, brand });
    const brandSafety = brandSafetyFor({ concept, brief, brand });
    const historyPenalty = historyPenaltyForConcept({ concept, brief, history, now });
    const hookLength = String(concept.hook?.text ?? "").length;
    const readabilityPenalty = Math.max(0, hookLength - 56) * 0.8;
    const opportunity = scoreOpportunity({
      searchDemand: signals.searchDemand,
      brandFit: brandFit.value,
      freshness: signals.freshness,
      competition: signals.competition,
      footageAvailability: footageAvailable,
      brandSafety: brandSafety.value,
    });

    return {
      ...concept,
      index,
      generationMode: "deterministic-template",
      aiUsed: false,
      hookKey: creativeKey(concept.hook?.text),
      angle: deriveAngle({ concept, brief }),
      recommendedFormat: {
        platform: concept.platform,
        aspect: concept.aspect,
        durationSeconds: concept.durationSeconds,
        structure: concept.structure,
        structureLabel: concept.structureLabel,
        rationale: `${PLATFORM_FORMATS[concept.platform]?.sweetSpot ?? concept.durationSeconds}s sweet spot for ${concept.platform} with a ${concept.structureLabel} structure`,
      },
      evaluation: {
        score: Math.max(0, Math.round((opportunity.score - historyPenalty.penalty - readabilityPenalty) * 10) / 10),
        baseScore: opportunity.score,
        readability: {
          hookLength,
          penalty: Math.round(readabilityPenalty * 10) / 10,
          reason: readabilityPenalty > 0
            ? `Hook is ${hookLength} characters; ${Math.round(readabilityPenalty * 10) / 10} penalty above the 56-character safe-caption limit.`
            : `Hook is ${hookLength} characters, within the 56-character safe-caption limit.`,
        },
        grade: opportunity.grade,
        history: historyPenalty,
        opportunity,
        brandFit,
        brandSafety,
        footageAvailability: {
          value: Math.round(footageAvailable * 100) / 100,
          status: footageStatus,
          basis: "min(1, eligible clips / 3); the renderer cannot build a campaign below 3 clips",
        },
        signalStatus: signals.status ?? "unavailable-neutral",
        researchStatus: research?.status ?? "unavailable",
      },
      publishingApproved: false,
    };
  });
}

/**
 * Selects the highest-scoring concept. Ties keep the earliest candidate so a
 * repeated run on the same inputs produces the same campaign.
 */
export function selectConcept(evaluated) {
  if (!Array.isArray(evaluated) || evaluated.length === 0) {
    throw new Error("selectConcept needs at least one evaluated concept.");
  }

  const ranked = [...evaluated].sort(
    (a, b) => b.evaluation.score - a.evaluation.score || a.index - b.index,
  );

  const selected = ranked[0];
  const selectedScore = selected.evaluation.score;
  const alternatives = ranked.slice(1).map((concept) => {
    const score = concept.evaluation.score;
    return {
      id: concept.id,
      score,
      baseScore: concept.evaluation.baseScore ?? concept.evaluation.score,
      grade: concept.evaluation.grade,
      structure: concept.structure,
      structureLabel: concept.structureLabel,
      hook: concept.hook,
      history: concept.evaluation.history ?? null,
      rejectionReason:
        score === selectedScore
          ? "equal score after history adjustment; the earlier candidate is retained so repeated runs select the same concept"
          : `lower adjusted score (${score} vs ${selectedScore})`,
    };
  });

  const evaluation = selected.evaluation;
  const reasons = [
    `Highest adjusted opportunity score (${evaluation.score}/100; base ${evaluation.baseScore ?? evaluation.score}/100, ${evaluation.grade}) across ${evaluated.length} candidates.`,
    evaluation.history?.penalty
      ? `Campaign-history penalty ${evaluation.history.penalty}: ${evaluation.history.reasons.join("; ")}.`
      : "No recent hook/structure/topic repetition penalty was applied.",
    `Hook readability: ${evaluation.readability.reason}`,
    `Brand fit ${evaluation.brandFit.value}: matched ${evaluation.brandFit.basis.matchedTags.join(", ") || "no best-fit tags"} for the ${selected.brand} brief.`,
    `Brand safety ${evaluation.brandSafety.value}: ${evaluation.brandSafety.basis}.`,
    `Footage availability ${evaluation.footageAvailability.value}: ${evaluation.footageAvailability.status}.`,
    `Research signal status: ${evaluation.signalStatus} (${evaluation.researchStatus}).`,
  ];

  return {
    selected,
    alternatives,
    reasons,
    ranking: ranked.map((concept, position) => ({
      position: position + 1,
      id: concept.id,
      score: concept.evaluation.score,
      baseScore: concept.evaluation.baseScore ?? concept.evaluation.score,
      grade: concept.evaluation.grade,
    })),
  };
}

/** Generates and evaluates candidates in one call. */
export function planConcepts({
  brief,
  brand,
  research,
  eligibleClipCount,
  count = 3,
  date,
  history = null,
  now = new Date(),
}) {
  const platform = brief.platforms[0];
  // Every earlier campaign on the same topic advances the candidate window,
  // so the next post gets a different hook and structure mix even when the
  // history has no exact duplicate to penalise.
  const historyCampaigns = Array.isArray(history?.campaigns) ? history.campaigns : [];
  const topicKey = normalizeCreativeText(brief.productOrTopic);
  const variation = historyCampaigns.filter(
    (entry) => normalizeCreativeText(entry?.topic) === topicKey,
  ).length;
  const concepts = buildConcepts({
    brand,
    topic: brief.productOrTopic,
    platform,
    count,
    date,
    variation,
  });

  const evaluated = evaluateConcepts({
    concepts,
    brief,
    brand,
    research,
    eligibleClipCount,
    history,
    now,
  });

  // A recent exact hook is a hard avoid when any candidate avoids it. This is
  // stronger than a score penalty: repeating a shipped sentence must not win
  // merely because every template is crowded.
  const freshHooks = evaluated.filter((concept) => !concept.evaluation.history?.hookReused);
  const selectable = freshHooks.length > 0 ? freshHooks : evaluated;
  const repeatedHookRejections = evaluated
    .filter((concept) => !selectable.includes(concept))
    .map((concept) => ({
      id: concept.id,
      hook: concept.hook.text,
      reason: concept.evaluation.history?.reasons?.join("; ") ?? "recent exact hook",
    }));

  const unique = [];
  const duplicates = [];
  for (const concept of selectable) {
    const duplicate = unique.find(
      (existing) =>
        existing.hookKey === concept.hookKey ||
        (existing.structure === concept.structure && existing.angle?.text === concept.angle?.text),
    );
    if (duplicate) {
      duplicates.push({
        id: concept.id,
        duplicateOf: duplicate.id,
        hookKey: concept.hookKey,
        reason: "duplicate hook/structure-angle candidate removed before selection",
      });
      continue;
    }
    unique.push(concept);
  }

  if (unique.length === 0) {
    throw new Error("All generated concepts were duplicates; refusing to select a superficial repeat.");
  }

  const selection = selectConcept(unique);

  return {
    generationMode: "deterministic-template",
    aiUsed: false,
    note:
      "Concepts are generated from documented templates and scored with deterministic heuristics. " +
      "No generative model was called; hooks, angles and reasons are auditable, not model output.",
    platform,
    candidates: unique,
    rejectedDuplicates: duplicates,
    rejectedRepeatedHooks: repeatedHookRejections,
    selection,
  };
}
