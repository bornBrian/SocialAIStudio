/**
 * Topic-aware deterministic script copy (Phase 7.2).
 *
 * The opening hook still comes from the history-checked concept. This module
 * replaces the fixed format body/payoff sentences with a bank of complete,
 * topic-aware variants, then selects a combination against campaign history:
 *
 * - hook, body, payoff and full-script keys are tracked separately;
 * - an exact full-script duplicate is rejected;
 * - an exact body or payoff duplicate is strongly penalised;
 * - reusing the same variant structure is penalised;
 * - high lexical overlap with a recent script is penalised;
 * - every beat records whether it is editorial guidance or a topic reference.
 *
 * This remains deterministic template composition. It is not generative AI and
 * does not create new medical evidence, statistics or testimonials. Claims are
 * limited to non-diagnostic cosmetic guidance and are labelled as editorial.
 */

import { creativeKey, normalizeCreativeText } from "./campaign-history.mjs";

const COMMON_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "is", "it", "your", "you", "this",
  "that", "for", "in", "on", "with", "not", "most", "what", "when", "why", "how",
  "can", "do", "just", "more", "less", "than", "then", "before", "after", "be",
]);

function contentTokens(text) {
  return new Set(
    normalizeCreativeText(text)
      .split(" ")
      .filter((token) => token.length > 2 && !COMMON_STOPWORDS.has(token)),
  );
}

export function copyOverlap(left, right) {
  const a = contentTokens(left);
  const b = contentTokens(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function topicText(topic) {
  return String(topic ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Each variant is a complete sentence or short sequence. `claims` documents
 * what the line asserts. None of the variants adds a statistic, study, test
 * result, before/after guarantee, testimonial or diagnosis.
 */
const VARIANTS = Object.freeze({
  "educational-problem-solution": {
    body: [
      {
        id: "edu-mechanism-less",
        claims: "editorial-cosmetic-guidance",
        text: (c) => /^(reading|using|choosing|applying|layering|mixing)\b/.test(c.topic)
          ? "The routine needs less while skin settles."
          : `${c.topic} needs less while skin settles.`,
      },
      {
        id: "edu-mechanism-order",
        claims: "topic-reference",
        text: () => "Most routines add more before removing.",
      },
      {
        id: "edu-mechanism-signal",
        claims: "non-diagnostic-guidance",
        text: () => "Stinging is a signal to pause, not a sign of progress.",
      },
      {
        id: "edu-mechanism-sequence",
        claims: "editorial-cosmetic-guidance",
        text: () => "Cleanse gently, moisturise, and let one change settle at a time.",
      },
    ],
    payoff: [
      {
        id: "edu-reset-pause",
        claims: "editorial-cosmetic-guidance",
        text: () => "Pause the actives. Moisturise. Give it a week.",
      },
      {
        id: "edu-reset-reintroduce",
        claims: "editorial-cosmetic-guidance",
        text: () => "Strip the routine back, then reintroduce one step at a time.",
      },
      {
        id: "edu-reset-professional",
        claims: "non-diagnostic-guidance",
        text: () => "If it keeps stinging, stop and ask a skincare professional.",
      },
      {
        id: "edu-reset-simple",
        claims: "editorial-cosmetic-guidance",
        text: () => "Keep the routine simple for a week.",
      },
    ],
  },
  "myth-vs-fact": {
    body: [
      {
        id: "myth-fact-irritation",
        claims: "general-cosmetic-guidance-not-diagnosis",
        text: () => "Tingling is irritation, not proof of progress.",
      },
      {
        id: "myth-fact-warning",
        claims: "general-cosmetic-guidance-not-diagnosis",
        text: () => "A strong tingle is a warning, not a result.",
      },
      {
        id: "myth-fact-cause",
        claims: "editorial-cosmetic-guidance",
        text: () => "Stacking too many steps hides the cause.",
      },
      {
        id: "myth-fact-sensation",
        claims: "general-cosmetic-guidance-not-diagnosis",
        text: () => "Sensation is not the same as visible improvement.",
      },
    ],
    payoff: [
      {
        id: "myth-takeaway-stop",
        claims: "editorial-cosmetic-guidance",
        text: () => "If it stings, stop adding. Protect the barrier.",
      },
      {
        id: "myth-takeaway-one-product",
        claims: "editorial-cosmetic-guidance",
        text: () => "Cut back to one product and let the skin settle.",
      },
      {
        id: "myth-takeaway-boring",
        claims: "editorial-cosmetic-guidance",
        text: () => "Stop chasing the tingle. Keep the routine boring.",
      },
      {
        id: "myth-takeaway-later",
        claims: "editorial-cosmetic-guidance",
        text: (c) => `Pause ${c.topic}, moisturise, reintroduce later.`,
      },
    ],
  },
  "cinematic-story": {
    body: [
      {
        id: "cine-rupture-hearing",
        claims: "editorial-narrative",
        text: () => "You just stopped hearing it.",
      },
      {
        id: "cine-rupture-signal",
        claims: "editorial-narrative",
        text: () => "The routine kept going; the signal did not.",
      },
      {
        id: "cine-rupture-steps",
        claims: "editorial-narrative",
        text: () => "More steps arrived before the last one settled.",
      },
      {
        id: "cine-rupture-explained",
        claims: "editorial-narrative",
        text: () => "The sting was easy to explain away.",
      },
    ],
    payoff: [
      { id: "cine-return-basics", claims: "editorial-cosmetic-guidance", text: () => "Start with the basics." },
      { id: "cine-return-knows", claims: "editorial-narrative", text: () => "Go back to what your skin already knows." },
      { id: "cine-return-fewer", claims: "editorial-cosmetic-guidance", text: () => "Fewer steps. More attention." },
      { id: "cine-return-breathe", claims: "editorial-narrative", text: () => "Let the routine breathe again." },
    ],
  },
  "short-form-tips": {
    body: [
      { id: "tips-body-damp", claims: "editorial-cosmetic-guidance", text: () => "Moisturise while your skin is still damp." },
      { id: "tips-body-one-new", claims: "editorial-cosmetic-guidance", text: () => "Add one new step, not three." },
      { id: "tips-body-lukewarm", claims: "editorial-cosmetic-guidance", text: () => "Rinse with lukewarm water, not hot." },
      { id: "tips-body-patch", claims: "editorial-cosmetic-guidance", text: () => "Test a small area before using it everywhere." },
    ],
    payoff: [
      { id: "tips-payoff-pause", claims: "editorial-cosmetic-guidance", text: () => "Pause new actives for one week." },
      { id: "tips-payoff-save", claims: "editorial-cosmetic-guidance", text: () => "Save the full routine. Change one step at a time." },
      { id: "tips-payoff-simple", claims: "editorial-cosmetic-guidance", text: () => "Keep the routine simple enough to repeat." },
      { id: "tips-payoff-check", claims: "non-diagnostic-guidance", text: () => "If it keeps stinging, stop and ask a professional." },
    ],
  },
  "relatable-meme": {
    body: [
      { id: "meme-punchline-barrier", claims: "editorial-humour", text: () => "My barrier: absolutely not." },
      { id: "meme-punchline-skin", claims: "editorial-humour", text: () => "My skin: I was fine before step four." },
      { id: "meme-punchline-topic", claims: "editorial-humour", text: () => "My skin: can we not do this today?" },
      { id: "meme-punchline-mirror", claims: "editorial-humour", text: () => "The mirror: same face, more sting." },
    ],
    payoff: [
      { id: "meme-fix-basics", claims: "editorial-cosmetic-guidance", text: () => "Go back to basics. Then add slowly." },
      { id: "meme-fix-one", claims: "editorial-cosmetic-guidance", text: () => "One product at a time. That is the whole joke." },
      { id: "meme-fix-week", claims: "editorial-cosmetic-guidance", text: () => "Give it a week before adding anything new." },
      { id: "meme-fix-stop", claims: "non-diagnostic-guidance", text: () => "If it stings, stop and check with a professional." },
    ],
  },
  "product-demonstration": {
    body: [
      { id: "demo-body-scan", claims: "product-capability-demo", text: () => "Scan the routine, then read the steps in order." },
      { id: "demo-body-compare", claims: "product-capability-demo", text: () => "Compare the routine before changing anything." },
      { id: "demo-body-save", claims: "product-capability-demo", text: () => "Save the plan so the next routine is easier to repeat." },
      { id: "demo-body-flag", claims: "product-capability-demo", text: () => "See which step to pause before adding another." },
    ],
    payoff: [
      { id: "demo-payoff-start", claims: "product-capability-demo", text: () => "Open ClearSkin AI and start with one step." },
      { id: "demo-payoff-plan", claims: "product-capability-demo", text: () => "Build the plan before you buy another product." },
      { id: "demo-payoff-repeat", claims: "product-capability-demo", text: () => "Repeat the plan until the routine feels boring." },
      { id: "demo-payoff-review", claims: "product-capability-demo", text: () => "Review the steps, then decide what stays." },
    ],
  },
  "trend-responsive": {
    body: [
      { id: "trend-body-context", claims: "editorial-context", text: () => "The trend is the conversation; the routine is the context." },
      { id: "trend-body-question", claims: "editorial-context", text: () => "Before you copy the trend, check what your skin already does." },
      { id: "trend-body-slow", claims: "editorial-cosmetic-guidance", text: () => "Try one change, then wait before the next." },
      { id: "trend-body-basics", claims: "editorial-cosmetic-guidance", text: () => "A trend is not a reason to skip the basics." },
    ],
    payoff: [
      { id: "trend-payoff-keep", claims: "editorial-cosmetic-guidance", text: () => "Keep the part that works. Drop the rest." },
      { id: "trend-payoff-basics", claims: "editorial-cosmetic-guidance", text: () => "Basics first. Trends second." },
      { id: "trend-payoff-check", claims: "editorial-cosmetic-guidance", text: () => "Check the routine before you chase the next one." },
      { id: "trend-payoff-pause", claims: "non-diagnostic-guidance", text: () => "If it stings, pause the trend and protect the barrier." },
    ],
  },
});

const FALLBACK = {
  body: [
    { id: "generic-body-topic", claims: "topic-reference", text: (c) => `A closer look at ${c.topic}, step by step.` },
    { id: "generic-body-basics", claims: "editorial-cosmetic-guidance", text: () => "Keep the routine simple and change one thing at a time." },
  ],
  payoff: [
    { id: "generic-payoff-start", claims: "editorial-cosmetic-guidance", text: () => "Start with what you can repeat." },
    { id: "generic-payoff-check", claims: "non-diagnostic-guidance", text: () => "If it keeps stinging, stop and ask a professional." },
  ],
};

export function variantsFor(formatId) {
  return VARIANTS[formatId] ?? FALLBACK;
}

function variantFactory(entry, context) {
  const text = String(entry.text(context)).replace(/\s+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function recentScriptEvidence(history, now, days = 45) {
  const cutoff = now.getTime() - days * 86_400_000;
  return (history?.campaigns ?? [])
    .filter((entry) => Number.isFinite(Date.parse(entry.at)) && Date.parse(entry.at) >= cutoff)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * Builds the candidate set and scores each body/payoff combination against
 * recent campaign history. Returns the best combination and every rejection
 * reason, so the choice is auditable.
 */
export function selectScriptCopy({
  brief,
  concept,
  formatId,
  sceneCount = 3,
  history = null,
  now = new Date(),
}) {
  const context = {
    topic: topicText(brief?.productOrTopic) || "your routine",
    audience: brief?.audience ?? "the audience",
    objective: brief?.objective ?? "awareness",
  };
  const recent = recentScriptEvidence(history, now).slice(0, 25);
  const variants = variantsFor(formatId);
  const bodyVariants = variants.body;
  const payoffVariants = variants.payoff;
  const hookText = concept?.hook?.text ?? "";
  const hookKey = creativeKey(hookText);
  const combinations = [];

  for (const body of bodyVariants) {
    for (const payoff of payoffVariants) {
      const bodyText = variantFactory(body, context);
      const payoffText = variantFactory(payoff, context);
      const bodyKey = creativeKey(bodyText);
      const payoffKey = creativeKey(payoffText);
      const fullScriptKey = creativeKey([hookText, bodyText, payoffText].join(" "));
      const structureKey = `${formatId}:${body.id}:${payoff.id}`;
      const exactFull = recent.find((entry) =>
        entry.scriptSignatures?.fullScriptKey === fullScriptKey ||
        (Array.isArray(entry.scriptHeadlines) &&
          creativeKey(entry.scriptHeadlines.join(" ")) === fullScriptKey),
      );
      const bodyMatch = recent.find((entry) =>
        entry.scriptSignatures?.bodyKey === bodyKey ||
        (Array.isArray(entry.scriptHeadlines) && creativeKey(entry.scriptHeadlines[1]) === bodyKey),
      );
      const payoffMatch = recent.find((entry) =>
        entry.scriptSignatures?.payoffKey === payoffKey ||
        (Array.isArray(entry.scriptHeadlines) &&
          creativeKey(entry.scriptHeadlines.at(-1)) === payoffKey),
      );
      const structureMatch = recent.find((entry) =>
        Array.isArray(entry.scriptSignatures?.structures)
          ? entry.scriptSignatures.structures.includes(structureKey)
          : entry.scriptStructureKey === structureKey,
      );
      const overlapMatch = recent
        .map((entry) => ({
          campaignId: entry.campaignId,
          overlap: Array.isArray(entry.scriptHeadlines)
            ? Math.max(...entry.scriptHeadlines.map((line) => copyOverlap(line, `${bodyText} ${payoffText}`)))
            : 0,
        }))
        .sort((a, b) => b.overlap - a.overlap)[0];

      const reasons = [];
      let penalty = 0;

      if (exactFull) {
        reasons.push(`exact full-script duplicate of ${exactFull.campaignId}`);
        penalty += 1_000;
      }
      if (bodyMatch) {
        reasons.push(`body repeated from ${bodyMatch.campaignId}`);
        penalty += 34;
      }
      if (payoffMatch) {
        reasons.push(`payoff repeated from ${payoffMatch.campaignId}`);
        penalty += 34;
      }
      if (structureMatch && !bodyMatch && !payoffMatch) {
        reasons.push(`copy structure repeated from ${structureMatch.campaignId}`);
        penalty += 16;
      }
      if (overlapMatch?.overlap >= 0.7) {
        reasons.push(`high lexical overlap (${Math.round(overlapMatch.overlap * 100)}%) with ${overlapMatch.campaignId}`);
        penalty += 20;
      }

      const hookOverlap = copyOverlap(hookText, bodyText);
      if (hookOverlap >= 0.7) {
        reasons.push("body restates the opening hook");
        penalty += 25;
      }
      if (bodyText.length > 56) {
        reasons.push(`body is ${bodyText.length} characters, above the 56-character soft limit`);
        penalty += 8;
      }
      if (payoffText.length > 56) {
        reasons.push(`payoff is ${payoffText.length} characters, above the 56-character soft limit`);
        penalty += 8;
      }
      const topicIncluded =
        bodyText.toLowerCase().includes(context.topic) ||
        payoffText.toLowerCase().includes(context.topic);
      if (topicIncluded) {
        reasons.push("copy includes the campaign topic explicitly");
        penalty -= 6;
      } else {
        reasons.push("copy does not name the campaign topic");
        penalty += 4;
      }

      combinations.push({
        body,
        payoff,
        bodyText,
        payoffText,
        bodyKey,
        payoffKey,
        fullScriptKey,
        structureKey,
        penalty,
        reasons,
        rejected: Boolean(exactFull),
      });
    }
  }

  const viable = combinations.filter((combo) => !combo.rejected);
  const pool = viable.length > 0 ? viable : [];
  if (pool.length === 0) {
    throw new Error(
      `Every ${formatId} script combination duplicates a recent campaign; refusing to repeat a full script.`,
    );
  }

  pool.sort((a, b) => a.penalty - b.penalty || a.body.id.localeCompare(b.body.id) || a.payoff.id.localeCompare(b.payoff.id));
  const selected = pool[0];
  const rejected = [...combinations.filter((combo) => combo.rejected), ...pool.slice(1)].map((combo) => ({
    body: combo.body.id,
    payoff: combo.payoff.id,
    penalty: combo.penalty,
    reasons: combo.reasons,
  }));

  return {
    generationMode: "deterministic-topic-template",
    aiUsed: false,
    note:
      "Body and payoff sentences come from a documented topic-aware variant bank and are selected against campaign history. " +
      "This is deterministic template composition, not generative AI. No statistic, study, testimonial or diagnosis is invented.",
    formatId,
    sceneCount,
    copy: {
      hook: hookText,
      body: selected.bodyText,
      payoff: selected.payoffText,
    },
    signatures: {
      hookKey,
      bodyKey: selected.bodyKey,
      payoffKey: selected.payoffKey,
      fullScriptKey: selected.fullScriptKey,
      structures: [selected.structureKey],
    },
    claims: {
      hook: "concept hook; brand-safe deterministic template",
      body: selected.body.claims,
      payoff: selected.payoff.claims,
      policy:
        "Cosmetic, non-diagnostic guidance only. No medical claim, statistic, study result, testimonial or treatment promise is generated.",
    },
    selection: {
      bodyVariant: selected.body.id,
      payoffVariant: selected.payoff.id,
      penalty: selected.penalty,
      reasons: [
        selected.penalty < 0
          ? "Selected a topic-aware combination with no recent script or structure conflict."
          : selected.penalty === 0
            ? "Selected the lowest-conflict combination against recent campaign history."
            : `Selected the least-conflicting combination; residual history penalty ${selected.penalty}.`,
        ...selected.reasons,
      ],
      rejectedCombinations: rejected.slice(0, 12),
      consideredCombinations: combinations.length,
      recentCampaignsCompared: recent.length,
    },
    evidence: {
      basis: "editorial-guidance",
      researchItemsConsidered: Array.isArray(brief?.researchQueries) ? brief.researchQueries.length : 0,
      note:
        "Research headlines are used only as topic context. No research claim, number or quotation is copied into the script.",
    },
  };
}

/**
 * Applies the selected copy to format blueprint scenes. Scene purposes and
 * labels remain format-specific; only the three headline slots change.
 */
export function applyScriptCopy({ plannedScenes, copyPlan }) {
  if (!Array.isArray(plannedScenes) || plannedScenes.length < 2) {
    return plannedScenes;
  }

  return plannedScenes.map((scene, index) => {
    const isLast = index === plannedScenes.length - 1;
    let headline = scene.headline;

    if (index === 0) headline = copyPlan.copy.hook;
    else if (isLast) headline = copyPlan.copy.payoff;
    else headline = copyPlan.copy.body;

    return { ...scene, headline };
  });
}
