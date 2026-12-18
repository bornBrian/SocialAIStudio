/**
 * Creative intelligence primitives.
 *
 * Deterministic, offline pieces of the concept layer: opportunity scoring and
 * concept generation. Trend collection lives in `trend-sources.mjs`. Keeping
 * generation pure means the same inputs always produce reviewable concepts
 * (important for provenance and A/B comparisons).
 *
 * A concept is a plan, never an automatic publish command. Concepts that reach
 * a renderer still pass through license / release / trademark / human gates.
 */

export const PLATFORM_FORMATS = Object.freeze({
  tiktok: { aspect: "9:16", minSeconds: 12, maxSeconds: 34, sweetSpot: 18 },
  reels: { aspect: "9:16", minSeconds: 10, maxSeconds: 30, sweetSpot: 15 },
  shorts: { aspect: "9:16", minSeconds: 15, maxSeconds: 45, sweetSpot: 24 },
});

export const STRUCTURES = Object.freeze({
  "hook-proof-cta": {
    label: "Hook → proof → CTA",
    beats: [0.22, 0.56, 0.22],
    bestFor: ["product", "app"],
  },
  "problem-agitate-solve": {
    label: "Problem → agitate → solve",
    beats: [0.24, 0.3, 0.46],
    bestFor: ["problem-aware", "education"],
  },
  "three-beat-demo": {
    label: "Three-beat demo",
    beats: [0.33, 0.33, 0.34],
    bestFor: ["demo", "routine"],
  },
  "myth-truth": {
    label: "Myth → truth",
    beats: [0.4, 0.6],
    bestFor: ["education", "authority"],
  },
  "routine-overview": {
    label: "Routine overview",
    beats: [0.25, 0.5, 0.25],
    bestFor: ["lifestyle", "routine"],
  },
});

export const HOOK_TEMPLATES = Object.freeze({
  curiosity: (topic) => `The part of ${topic} nobody explains.`,
  specificity: (topic) => `The step most people skip with ${topic}.`,
  contrast: (topic) => `Before you add more, check ${topic}.`,
  question: (topic) => `Is your routine working for ${topic}?`,
  demonstration: (topic) => `A measured look at ${topic}.`,
  consequence: (topic) => `Where ${topic} can go wrong.`,
  simpler: (topic) => `A simpler way to handle ${topic}.`,
  basics: (topic) => `${topic.charAt(0).toUpperCase()}${topic.slice(1)}, without the extra steps.`,
  check: (topic) => `Three quick checks for ${topic}.`,
  start: (topic) => `Start here if ${topic} feels confusing.`,
  tooMuch: (topic) => `Doing too much for ${topic}?`,
  gentle: (topic) => `The gentle way to handle ${topic}.`,
});

const HOOK_ORDER = [
  "curiosity", "specificity", "contrast", "question", "demonstration", "consequence",
  "simpler", "basics", "check", "start", "tooMuch", "gentle",
];
const STRUCTURE_ORDER = Object.keys(STRUCTURES);

function clamp01(value, fallback = 0.5) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

/**
 * Scores a content opportunity 0-100.
 *
 * Every input is 0..1 so different signals can be combined transparently.
 * `footageAvailability` is included because an idea we cannot source with real
 * footage should not outrank one we can actually produce.
 */
export function scoreOpportunity({
  searchDemand,
  brandFit,
  freshness,
  competition,
  footageAvailability,
  brandSafety = 1,
  weights = {},
}) {
  const w = {
    searchDemand: 0.24,
    brandFit: 0.26,
    freshness: 0.16,
    competition: 0.14,
    footageAvailability: 0.12,
    brandSafety: 0.08,
    ...weights,
  };

  const components = {
    searchDemand: clamp01(searchDemand),
    brandFit: clamp01(brandFit),
    freshness: clamp01(freshness),
    // Lower competition is better, so invert it.
    competition: 1 - clamp01(competition),
    footageAvailability: clamp01(footageAvailability),
    brandSafety: clamp01(brandSafety),
  };

  const totalWeight = Object.values(w).reduce((total, value) => total + value, 0);
  const score = Object.entries(components).reduce(
    (total, [key, value]) => total + value * (w[key] ?? 0),
    0,
  ) / totalWeight;

  const rounded = Math.round(score * 1000) / 10;

  let grade = "skip";
  if (rounded >= 75) grade = "strong";
  else if (rounded >= 60) grade = "promising";
  else if (rounded >= 45) grade = "weak";

  const rationale = Object.entries(components)
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => `${key}=${value.toFixed(2)}`);

  return {
    score: rounded,
    grade,
    components,
    weights: w,
    rationale,
    blockingSignals:
      components.brandSafety < 0.5 || components.footageAvailability < 0.3
        ? "insufficient-safe-source"
        : null,
  };
}

function structureFor(index, platform, availableStructures) {
  const ids = availableStructures?.length ? availableStructures : STRUCTURE_ORDER;
  // Rotate deterministically so a batch of concepts uses different structures.
  return ids[index % ids.length];
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "topic";
}

/**
 * Brand tone words are descriptive, not hook types. Only use a tone as a hook
 * type when a template actually exists; otherwise rotate real hook types and
 * keep the tone as separate metadata so nothing is mislabelled.
 */
function hookFor(index, topic, tone) {
  const toneLabel =
    Array.isArray(tone) && tone.length > 0 ? tone[index % tone.length] : null;
  const type =
    toneLabel && Object.hasOwn(HOOK_TEMPLATES, toneLabel)
      ? toneLabel
      : HOOK_ORDER[index % HOOK_ORDER.length];

  return {
    type,
    tone: toneLabel && toneLabel !== type ? toneLabel : null,
    text: HOOK_TEMPLATES[type](topic),
  };
}

/**
 * Builds multiple distinct concepts for a topic. Concept ids are stable for a
 * given brand/topic/date so A/B variants can be tracked across runs.
 */
export function buildConcepts({
  brand,
  topic,
  platform = "tiktok",
  count = 3,
  date = new Date().toISOString().slice(0, 10),
  structures,
  variation = 0,
}) {
  const format = PLATFORM_FORMATS[platform];

  if (!format) {
    throw new Error(`Unsupported platform "${platform}".`);
  }

  if (!topic || typeof topic !== "string") {
    throw new Error("buildConcepts needs a topic.");
  }

  const safeCount = Math.max(1, Math.min(6, count));
  const concepts = [];

  for (let index = 0; index < safeCount; index += 1) {
    // `variation` rotates the candidate window for a topic that has run
    // before, so a new campaign sees different hooks and structures instead
    // of the same first candidate every time.
    const slot = index + Math.max(0, Math.trunc(Number(variation) || 0));
    const structureId = structureFor(slot, platform, structures);
    const structure = STRUCTURES[structureId];
    const hook = hookFor(slot, topic, brand?.voice?.tone);
    const seconds = Math.min(format.maxSeconds, format.sweetSpot + index * 2);

    const beats = structure.beats.map((share, beatIndex) => ({
      order: beatIndex + 1,
      targetSeconds: Math.round(seconds * share * 10) / 10,
      purpose: ["hook", "development", "payoff"][beatIndex] ?? "beat",
      footageQueryHint:
        beatIndex === 0
          ? `${topic} close-up, human subject, natural light`
          : `${topic} process or product detail`,
    }));

    concepts.push({
      id: `${brand?.id ?? "brand"}-${platform}-${slugify(topic)}-${date}-${index + 1}`,
      brand: brand?.id ?? null,
      topic,
      platform,
      aspect: format.aspect,
      durationSeconds: seconds,
      structure: structureId,
      structureLabel: structure.label,
      hook,
      beats,
      cta: brand?.endCard?.cta ?? null,
      hashtags: brand?.copy?.hashtags ?? [],
      voice: brand?.voice ?? null,
      assetStrategy: "real-footage-first",
      requiresCaptions: true,
      publishingApproved: false,
    });
  }

  return concepts;
}

/**
 * Generates A/B variants of one concept by changing the hook and structure,
 * keeping the topic and platform fixed.
 */
export function abVariants(concept, count = 2) {
  const variants = [];

  for (let index = 0; index < count; index += 1) {
    const hookType = HOOK_ORDER[(HOOK_ORDER.indexOf(concept.hook.type) + index + 1) % HOOK_ORDER.length];
    const structureId = STRUCTURE_ORDER[
      (STRUCTURE_ORDER.indexOf(concept.structure) + index + 1) % STRUCTURE_ORDER.length
    ];

    variants.push({
      ...concept,
      id: `${concept.id}-v${String.fromCharCode(98 + index)}`,
      variantOf: concept.id,
      hook: { type: hookType, text: HOOK_TEMPLATES[hookType](concept.topic) },
      structure: structureId,
      structureLabel: STRUCTURES[structureId].label,
      publishingApproved: false,
    });
  }

  return variants;
}
