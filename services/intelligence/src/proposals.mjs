/**
 * Campaign proposals and the creative decision layer (Phase 7.9).
 *
 * The proposal is an explicit plan with evidence and rejected alternatives.
 * The existing Phase 7.6 creative engine still produces the final creative
 * plan; this layer chooses a requested format and records why. Nothing here
 * claims a model was used: every rule is marked deterministic or heuristic.
 */

import { createHash } from "node:crypto";

const DAY_MS = 86_400_000;
const NOVELTY_DAYS = 60;

const FORMATS = Object.freeze([
  {
    id: "educational-problem-solution",
    label: "Educational problem → solution",
    objectives: ["education", "consideration"],
    affinity: { tiktok: 1, reels: 1, shorts: 0.9 },
    footageNeed: "stable explanation footage",
    structure: "problem → cause → measured solution",
    hookFamily: "Before adding more, check what {topic} actually needs.",
  },
  {
    id: "myth-vs-fact",
    label: "Myth versus fact",
    objectives: ["education", "awareness"],
    affinity: { tiktok: 1, reels: 0.95, shorts: 0.9 },
    footageNeed: "expressive face or clear demo footage",
    structure: "claim → correction → evidence limit",
    hookFamily: "{topic} is not the real problem.",
  },
  {
    id: "short-form-tips",
    label: "Short-form tips",
    objectives: ["retention", "consideration"],
    affinity: { tiktok: 1, reels: 1, shorts: 1 },
    footageNeed: "varied, readable shots",
    structure: "three fast steps → saveable close",
    hookFamily: "Three things about {topic} worth saving.",
  },
  {
    id: "cinematic-story",
    label: "Cinematic story",
    objectives: ["awareness", "consideration"],
    affinity: { tiktok: 0.9, reels: 1, shorts: 0.85 },
    footageNeed: "high-motion cinematic footage",
    structure: "quiet open → turn → emotional close",
    hookFamily: "The part of {topic} nobody repeats.",
  },
  {
    id: "relatable-meme",
    label: "Relatable / meme-style",
    objectives: ["awareness", "retention"],
    affinity: { tiktok: 1, reels: 0.9, shorts: 0.7 },
    footageNeed: "expressive face and everyday action",
    structure: "setup → recognition → useful turn",
    hookFamily: "A smaller way to handle {topic}.",
  },
  {
    id: "product-demonstration",
    label: "Product demonstration",
    objectives: ["conversion", "consideration"],
    affinity: { tiktok: 1, reels: 1, shorts: 0.9 },
    footageNeed: "first-party product footage",
    structure: "single feature → proof → limit",
    hookFamily: "A plain look at what {topic} does.",
  },
  {
    id: "trend-responsive",
    label: "Trend-responsive",
    objectives: ["awareness", "retention"],
    affinity: { tiktok: 1, reels: 0.8, shorts: 0.7 },
    footageNeed: "varied shots that match the trend",
    structure: "trend hook → brand turn → payoff",
    hookFamily: "Everyone is saying this about {topic}.",
  },
]);

const OBJECTIVE_FORMAT = Object.freeze({
  awareness: "myth-vs-fact",
  consideration: "educational-problem-solution",
  conversion: "product-demonstration",
  education: "educational-problem-solution",
  retention: "short-form-tips",
});

const SECONDARY_FORMAT = Object.freeze({
  awareness: "cinematic-story",
  consideration: "short-form-tips",
  conversion: "educational-problem-solution",
  education: "myth-vs-fact",
  retention: "relatable-meme",
});

function normalizeText(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function topicKey(value) {
  return normalizeText(value).slice(0, 120) || null;
}

function hookFamilyKey(value, topic) {
  let text = normalizeText(value);
  const normalizedTopic = normalizeText(topic);
  if (!text) return null;
  if (normalizedTopic) text = text.split(normalizedTopic).join("{topic}");
  return text.replace(/\b\d+\b/g, "{n}").slice(0, 180) || null;
}

function ageDays(at, now) {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, (now.getTime() - time) / DAY_MS);
}

function recentProposals(proposals, now, days = NOVELTY_DAYS) {
  return (proposals ?? []).filter((proposal) => {
    const age = ageDays(proposal.createdAt, now);
    return age !== null && age <= days;
  });
}

function recentCampaigns(campaigns, now, days = NOVELTY_DAYS) {
  return (campaigns ?? []).filter((campaign) => {
    const age = ageDays(campaign.createdAt, now);
    return age !== null && age <= days;
  });
}

/** Excludes opportunities whose topic was already proposed or produced. */
export function filterNovelOpportunities({ opportunities, proposals = [], campaigns = [], now = new Date() }) {
  const usedTopics = new Set();

  for (const proposal of recentProposals(proposals, now)) {
    const key = topicKey(proposal.topic);
    if (key) usedTopics.add(key);
  }
  for (const campaign of recentCampaigns(campaigns, now)) {
    const key = topicKey(campaign.topic);
    if (key) usedTopics.add(key);
  }

  const available = [];
  const skipped = [];

  for (const opportunity of opportunities ?? []) {
    const key = topicKey(opportunity.topic);
    if (key && usedTopics.has(key)) {
      skipped.push({
        topic: opportunity.topic,
        reason: "This topic was already proposed or produced in the last 60 days.",
      });
      continue;
    }
    if (key) usedTopics.add(key);
    available.push(opportunity);
  }

  return { available, skipped };
}

function objectiveFor({ brand, opportunity, learning }) {
  const tones = (brand.voice?.tone ?? []).map((tone) => tone.toLowerCase());
  const platform = brand.defaultPlatform ?? "tiktok";
  const description = normalizeText(brand.description);
  const reasons = [];

  if (learning?.dataState === "sufficient-data" && learning.recommendations?.length) {
    const formatRecommendation = learning.recommendations.find((item) => item.type === "test-format");
    const matching = formatRecommendation
      ? FORMATS.find((format) => formatRecommendation.statement.includes(format.id))
      : null;
    if (matching) {
      reasons.push(`Measured performance suggests testing ${matching.label}; its primary objective is used.`);
      return {
        objective: matching.objectives[0],
        why: reasons.join(" "),
        decisionKind: "learning-driven",
        basis: formatRecommendation.basis,
      };
    }
  }

  if (tones.some((tone) => ["quiet", "warm", "slow"].includes(tone))) {
    reasons.push(`The brand voice is ${tones.join(", ")}, so a retention objective fits a calm, repeatable practice.`);
    return {
      objective: "retention",
      why: reasons.join(" "),
      decisionKind: "heuristic",
      basis: "brand voice tone",
    };
  }

  if (/\bapp\b|\bplatform\b|\btool\b/.test(description)) {
    reasons.push("The brand description names a digital product, so consideration or conversion is preferred.");
    return {
      objective: opportunity.kind === "verified" ? "consideration" : "education",
      why: reasons.join(" "),
      decisionKind: "heuristic",
      basis: "brand description product signal and opportunity type",
    };
  }

  if (platform === "reels") {
    reasons.push("Reels is the default platform; a retention objective fits the save-oriented format.");
    return {
      objective: "retention",
      why: reasons.join(" "),
      decisionKind: "heuristic",
      basis: "default platform",
    };
  }

  return {
    objective: opportunity.kind === "verified" ? "awareness" : "education",
    why: `Opportunity type is ${opportunity.kind}; the default objective follows that evidence level.`,
    decisionKind: "deterministic",
    basis: "opportunity kind",
  };
}

function formatScores({ brand, opportunity, objective, learning, recentFormatIds }) {
  const platform = brand.defaultPlatform ?? "tiktok";
  const overallEngagement = (() => {
    const values = (learning?.byFormat ?? [])
      .filter((group) => group.evidenceLevel === "sufficient" && group.metrics?.engagementRate?.mean != null)
      .map((group) => group.metrics.engagementRate.mean);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  })();

  return FORMATS.map((format) => {
    const components = {};
    const rejections = [];

    components.objective = format.objectives.includes(objective) ? 30 : 0;
    components.platform = Math.round((format.affinity[platform] ?? 0.5) * 20);
    components.footage = format.id === "product-demonstration" && !/\bapp\b|\bproduct\b|\bdemo\b/.test(normalizeText(brand.description))
      ? -20
      : 0;
    if (format.id === "product-demonstration" && components.footage < 0) {
      rejections.push("No first-party product footage is declared for this brand.");
    }
    if (format.id === "trend-responsive" && opportunity.kind === "editorial") {
      rejections.push("No trend evidence is attached; a trend-responsive format would be unsupported.");
    }

    components.history = 0;
    if (recentFormatIds.includes(format.id)) {
      components.history = recentFormatIds[0] === format.id ? -18 : -8;
    }

    components.learning = 0;
    if (overallEngagement !== null) {
      const group = (learning?.byFormat ?? []).find((entry) => entry.format === format.id);
      const mean = group?.metrics?.engagementRate?.mean;
      if (mean != null) {
        if (mean < overallEngagement * 0.8) components.learning = -15;
        else if (mean > overallEngagement * 1.2) components.learning = 10;
      }
    }

    const score = Object.values(components).reduce((sum, value) => sum + value, 0);

    return {
      ...format,
      score,
      components,
      rejections,
      eligible: rejections.length === 0,
    };
  }).sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.score - a.score || FORMATS.findIndex((entry) => entry.id === a.id) - FORMATS.findIndex((entry) => entry.id === b.id);
  });
}

function audienceFor(brand) {
  const tones = (brand.voice?.tone ?? []).slice(0, 3).join(", ");
  return `People interested in ${brand.defaultCategory ?? "this topic"} who value ${tones || "clear, practical"} content.`;
}

function musicDirectionFor(brand) {
  const tones = (brand.voice?.tone ?? []).map((tone) => tone.toLowerCase());

  if (tones.some((tone) => ["quiet", "warm", "slow"].includes(tone))) {
    return {
      direction: "Optional slow instrumental bed; low percussion and no urgency.",
      why: "The brand voice is quiet and warm, so the sound direction avoids pressure.",
      decisionKind: "heuristic",
    };
  }
  if (tones.some((tone) => ["clinical", "calm"].includes(tone))) {
    return {
      direction: "Neutral minimal bed at low level; voice and captions carry the message.",
      why: "A clinical voice does not need a strong musical claim.",
      decisionKind: "heuristic",
    };
  }
  return {
    direction: "Single simple bed with a clear, early rhythm.",
    why: "No stronger brand signal exists; the direction stays conservative.",
    decisionKind: "deterministic",
  };
}

function hookTopicFor(topic) {
  let text = String(topic ?? "")
    .replace(/^(what|how|why|the|a|an)\s+/i, "")
    .split(/\s+(?:without|for|feels|that|in)\s+/i)[0]
    .trim();
  const words = text.split(/\s+/).slice(0, 5);
  text = words.join(" ").replace(/[,:;.]+$/, "");
  return text ? text[0].toUpperCase() + text.slice(1) : String(topic ?? "this topic");
}

function pickHookFamily({ format, topic, recentFamilies }) {
  const hookTopic = hookTopicFor(topic);
  const candidates = [
    format.hookFamily,
    OBJECTIVE_FORMAT_LABEL_FALLBACK[format.id] ?? "A practical look at {topic}.",
    "The smallest useful change to {topic}.",
    "What changed when we measured {topic}.",
  ];

  for (const template of candidates) {
    const text = template.replace(/\{topic\}/g, hookTopic);
    const key = hookFamilyKey(text, hookTopic);
    if (key && !recentFamilies.has(key)) {
      return {
        text,
        template,
        key,
        why: "First hook family in the deterministic rotation that was not used in a recent proposal.",
      };
    }
  }

  return {
    text: candidates[0].replace(/\{topic\}/g, hookTopic),
    template: candidates[0],
    key: hookFamilyKey(candidates[0].replace(/\{topic\}/g, hookTopic), hookTopic),
    why: "All recent hook families were used; the oldest rotation entry is reused and marked.",
    repeatedFamily: true,
  };
}

const OBJECTIVE_FORMAT_LABEL_FALLBACK = Object.freeze({
  "educational-problem-solution": "A short explanation of what {topic} needs.",
  "myth-vs-fact": "One common belief about {topic}, tested.",
  "short-form-tips": "Three saveable steps for {topic}.",
  "cinematic-story": "A quiet story about {topic}.",
  "relatable-meme": "The familiar {topic} mistake, gently corrected.",
  "product-demonstration": "A single real look at {topic}.",
  "trend-responsive": "A measured response to {topic}.",
});

function decisionRecord({ id, question, decision, reasons, evidence = [], alternatives = [], decisionKind, source }) {
  return {
    id,
    question,
    decision,
    reasons: reasons.filter(Boolean),
    evidence,
    alternatives,
    decisionKind,
    source,
    generatedBy: decisionKind === "model-generated" ? "model" : "rules",
  };
}

function proposalId({ brandId, topic, now, index }) {
  const digest = createHash("sha256")
    .update(`${brandId}|${topic}|${now.toISOString()}|${index}`)
    .digest("hex")
    .slice(0, 8);
  return `prop-${brandId}-${now.toISOString().slice(0, 10)}-${digest}`;
}

/**
 * Builds up to `max` proposals from novel opportunities.
 */
export function buildProposals({
  brand,
  brandId,
  opportunities = [],
  proposals = [],
  campaigns = [],
  learning = null,
  now = new Date(),
  max = 3,
} = {}) {
  const recent = recentProposals(proposals, now);
  const recentFormatIds = recent
    .map((proposal) => proposal.format?.id)
    .filter(Boolean);
  const recentFamilies = new Set(
    recent
      .map((proposal) => proposal.hookFamily ?? hookFamilyKey(proposal.hookDirection, proposal.topic))
      .filter(Boolean),
  );
  const novel = filterNovelOpportunities({ opportunities, proposals, campaigns, now });

  if (novel.available.length === 0) {
    return {
      proposals: [],
      skipped: novel.skipped,
      reason:
        "No novel opportunity remains. Repeating a recent topic, hook or structure is not allowed, so no proposal was created.",
    };
  }

  const created = [];

  for (const opportunity of novel.available.slice(0, max)) {
    const objective = objectiveFor({ brand, opportunity, learning });
    const scored = formatScores({ brand, opportunity, objective: objective.objective, learning, recentFormatIds });
    const eligible = scored.filter((entry) => entry.eligible);
    const selected = eligible[0] ?? scored[0];
    const alternatives = scored
      .filter((entry) => entry.id !== selected.id)
      .map((entry) => ({
        id: entry.id,
        label: entry.label,
        score: entry.score,
        rejectionReason:
          entry.rejections[0] ??
          `Lower score than ${selected.id} (${selected.score}): ${Object.entries(entry.components)
            .filter(([, value]) => value !== 0)
            .map(([key, value]) => `${key} ${value > 0 ? "+" : ""}${value}`)
            .join(", ") || "no component advantage"}.`,
      }));
    const hook = pickHookFamily({ format: selected, topic: opportunity.topic, recentFamilies });
    const music = musicDirectionFor(brand);
    const platform = brand.defaultPlatform ?? "tiktok";
    const audience = audienceFor(brand);
    const evidence = opportunity.evidence ?? [];
    const formatDecision = decisionRecord({
      id: "format",
      question: "Why this creative format?",
      decision: selected.label,
      reasons: [
        `It supports the ${objective.objective} objective.`,
        `Platform affinity for ${platform} scored ${selected.components.platform}.`,
        `Recent-format penalty: ${selected.components.history}.`,
        selected.rejections[0] ?? null,
      ],
      alternatives,
      decisionKind: "deterministic-scoring",
      source: "proposal-format-scorer",
    });
    const proposal = {
      schemaVersion: 1,
      id: proposalId({ brandId, topic: opportunity.topic, now, index: created.length }),
      brandId,
      createdAt: now.toISOString(),
      status: "proposed",
      topic: opportunity.topic,
      angle: opportunity.angle,
      opportunityId: opportunity.id,
      opportunityKind: opportunity.kind,
      evidenceLevel: opportunity.kind,
      evidence,
      evidenceCount: evidence.length,
      relevance: opportunity.relevance,
      researchNote:
        evidence.length > 0
          ? "Public headline evidence is attached. It supports relevance, not audience demand."
          : "No trend evidence is attached. This is an editorial planning proposal.",
      metricsAvailable: false,
      objective: objective.objective,
      objectiveWhy: objective.why,
      format: {
        id: selected.id,
        label: selected.label,
        score: selected.score,
        components: selected.components,
      },
      formatAlternatives: alternatives,
      structure: selected.structure,
      structureWhy: "The format blueprint supplies this narrative structure in the existing creative engine.",
      hookDirection: hook.text,
      hookFamily: hook.key,
      hookWhy: hook.why,
      sceneSequence: [
        { order: 1, purpose: "hook", intent: "state the tension without a claim the evidence does not support" },
        { order: 2, purpose: "turn", intent: "explain the mechanism or the practical step" },
        { order: 3, purpose: "payoff", intent: "land one repeatable action and the brand CTA" },
      ],
      footageRequirement: {
        need: selected.footageNeed,
        note: "The existing creative engine casts real clips by scene purpose and records the selected files.",
      },
      musicDirection: music.direction,
      musicWhy: music.why,
      captionDirection: {
        hashtags: brand.copy?.hashtags ?? [],
        disclaimer: brand.copy?.disclaimer ?? null,
        cta: brand.endCard?.cta ?? null,
      },
      cta: brand.endCard?.cta ?? null,
      platform,
      platforms: [platform],
      durationDays: 7,
      audience,
      researchQueries: [opportunity.topic, ...(brandResearchQueriesSafe(brand))].slice(0, 3),
      decisionKinds: {
        objective: objective.decisionKind,
        format: "deterministic-scoring",
        structure: "deterministic",
        hook: "heuristic",
        sceneSequence: "deterministic",
        footage: "deterministic",
        music: music.decisionKind,
        caption: "brand-config",
        platform: "brand-config",
      },
      decisions: [
        decisionRecord({
          id: "topic",
          question: "Why this topic?",
          decision: opportunity.topic,
          reasons: [opportunity.why, `Brand relevance ${opportunity.relevance}.`],
          evidence: evidence.slice(0, 5),
          alternatives: novel.skipped.map((entry) => ({ topic: entry.topic, rejectionReason: entry.reason })),
          decisionKind: opportunity.kind === "editorial" ? "heuristic" : "evidence-derived",
          source: "research-opportunity",
        }),
        decisionRecord({
          id: "objective",
          question: "Why this campaign objective?",
          decision: objective.objective,
          reasons: [objective.why],
          evidence: [objective.basis],
          alternatives: [],
          decisionKind: objective.decisionKind,
          source: "objective-rules",
        }),
        formatDecision,
        decisionRecord({
          id: "hook",
          question: "Why this hook direction?",
          decision: hook.text,
          reasons: [hook.why],
          alternatives: [],
          decisionKind: "heuristic",
          source: "hook-family-rotation",
        }),
        decisionRecord({
          id: "footage",
          question: "Why this footage requirement?",
          decision: selected.footageNeed,
          reasons: ["Footage is requested by scene purpose; the existing casting engine chooses actual clips and records uses."],
          alternatives: [],
          decisionKind: "deterministic",
          source: "format-blueprint",
        }),
        decisionRecord({
          id: "music",
          question: "Why this music direction?",
          decision: music.direction,
          reasons: [music.why],
          alternatives: [],
          decisionKind: music.decisionKind,
          source: "brand-voice-rules",
        }),
        decisionRecord({
          id: "platform",
          question: "Why this platform output?",
          decision: platform,
          reasons: [`The brand default platform is ${platform}.`],
          alternatives: [],
          decisionKind: "deterministic",
          source: "brand-config",
        }),
      ],
      caveats: [
        ...(evidence.length > 0
          ? ["Headline evidence does not prove demand, safety or performance."]
          : ["No trend evidence exists for this idea."]),
        "The final creative plan is produced by the existing deterministic engine.",
      ],
      publishingEnabled: false,
      schedulingEnabled: false,
      humanReviewRequired: true,
    };

    created.push(proposal);
    recentFormatIds.unshift(selected.id);
    if (hook.key) recentFamilies.add(hook.key);
  }

  return {
    proposals: created,
    skipped: [
      ...novel.skipped,
      ...(novel.available.length > max
        ? novel.available.slice(max).map((opportunity) => ({
            topic: opportunity.topic,
            reason: `Held back by the per-run proposal limit (${max}).`,
          }))
        : []),
    ],
    reason: created.length === 0 ? "No proposal could be built." : null,
  };
}

function brandResearchQueriesSafe(brand) {
  const category = brand.defaultCategory ?? "lifestyle";
  const seeds = {
    skincare: ["skin barrier", "skincare routine", "sensitive skin"],
    technology: ["ai tools", "privacy", "software"],
    lifestyle: ["morning routine", "sleep habits", "stress"],
    reactions: ["comment reaction", "expectation check"],
    "product-demos": ["product demo", "honest review"],
    memes: ["relatable routine", "expectation reality"],
  }[category] ?? [];
  return seeds;
}

/**
 * Formats that are only available when a run-time condition is met: reliable
 * live trend evidence for `trend-responsive`, authentic first-party footage for
 * `product-demonstration`. A proposal cannot know those conditions when it is
 * written, so it states a preference instead of a hard request. The campaign
 * engine then picks the best eligible format and explains the choice.
 */
const CONDITIONAL_FORMATS = new Set(["trend-responsive", "product-demonstration"]);

/** Turns a proposal into a brief. The campaign id is assigned at run start. */
export function briefFromProposal({ proposal, brand, campaignId }) {
  const conditional = CONDITIONAL_FORMATS.has(proposal.format?.id);
  return {
    brand: brand.id,
    campaignId,
    productOrTopic: proposal.topic,
    objective: proposal.objective,
    audience: proposal.audience,
    platforms: [proposal.platform],
    durationDays: proposal.durationDays ?? 7,
    category: brand.defaultCategory,
    researchQueries: proposal.researchQueries,
    callToAction: proposal.cta ?? brand.endCard?.cta,
    creativeDirection: conditional
      ? {
          note:
            `Proposal ${proposal.id} preferred ${proposal.format.id}, but that format needs evidence ` +
            "that only exists at production time. The engine selects the best eligible format instead.",
          preferredFormat: proposal.format.id,
        }
      : {
          format: proposal.format.id,
          note: `Requested by the intelligence proposal ${proposal.id}: ${proposal.format.id}.`,
        },
  };
}

/**
 * Explains a produced creative plan. It reads the existing engine's fields and
 * does not re-decide them.
 */
export function explainCreativePlan({ plan, brief, campaignId, now = new Date() }) {
  if (!plan) return [];
  const modelUsed = plan.aiUsed === true || plan.generationMode === "model-generated";
  const kind = modelUsed ? "model-generated" : "deterministic";
  const evidence = (plan.format?.reasons ?? []).map((reason) => ({ statement: reason }));
  const music = plan.music;
  const hook = plan.hook;
  const footage = plan.footageRequirements ?? [];

  return [
    {
      id: "topic",
      question: "Why this topic?",
      decision: brief?.productOrTopic ?? plan.campaign?.topic ?? null,
      reasons: ["The topic was selected by the research proposal and validated in the brief."],
      evidence: [],
      alternatives: [],
      decisionKind: "evidence-derived",
      source: "proposal",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "format",
      question: "Why this format?",
      decision: plan.format?.id ?? null,
      reasons: plan.format?.reasons ?? [],
      evidence,
      alternatives: (plan.formatAlternatives ?? []).map((entry) => ({
        id: entry.id,
        rejectionReason: entry.rejectionReason,
      })),
      decisionKind: kind,
      source: "existing-creative-engine",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "structure",
      question: "Why this scene sequence?",
      decision: plan.storyArc?.structure ?? null,
      reasons: [
        `Variant ${plan.storyArc?.variantId ?? "unknown"} with ${(plan.storyArc?.beats ?? []).length} beat(s).`,
      ],
      evidence: (plan.storyArc?.beats ?? []).map((beat) => ({ statement: `${beat.purpose}: ${beat.headline ?? beat.label}` })),
      alternatives: [],
      decisionKind: kind,
      source: "existing-creative-engine",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "hook",
      question: "Why this hook?",
      decision: hook?.text ?? null,
      reasons: [hook?.typographyProfile ? `Typography profile ${hook.typographyProfile}.` : "Hook comes from the selected concept."],
      evidence: [],
      alternatives: [],
      decisionKind: kind,
      source: "existing-creative-engine",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "footage",
      question: "Why this footage?",
      decision: footage.map((entry) => `${entry.purpose}:${entry.motion}`).join(" | ").slice(0, 500),
      reasons: ["Clips are cast by scene purpose from eligible, rights-recorded footage; actual files are in the manifest."],
      evidence: [],
      alternatives: [],
      decisionKind: kind,
      source: "existing-creative-engine",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "music",
      question: "Why this music?",
      decision: music?.mode ? `${music.mode} · ${music.track?.title ?? music.track?.trackId ?? "synthesized fallback"}` : "no music selection",
      reasons: music?.reasons ?? [],
      evidence: [],
      alternatives: [],
      decisionKind: kind,
      source: "existing-creative-engine",
      campaignId,
      at: now.toISOString(),
    },
    {
      id: "platform",
      question: "Why this platform output?",
      decision: plan.campaign?.platform ?? null,
      reasons: [`Aspect ${plan.campaign?.aspect ?? "unknown"} for the brand platform.`],
      evidence: [],
      alternatives: [],
      decisionKind: "deterministic",
      source: "brand-config",
      campaignId,
      at: now.toISOString(),
    },
  ];
}

export { FORMATS, OBJECTIVE_FORMAT, SECONDARY_FORMAT, NOVELTY_DAYS };
