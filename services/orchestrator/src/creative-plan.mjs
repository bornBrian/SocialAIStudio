/**
 * Creative decision engine (Phase 6.0).
 *
 * Builds a structured, inspectable blueprint between concept selection and
 * media/rendering. It is deterministic: the same brief, concept, research and
 * footage availability produce the same plan.
 *
 * Formats are selected by objective, platform, audience and available footage.
 * They are not a rotating template list: unsupported formats (product demo
 * without first-party footage, trend-responsive without reliable trend data)
 * stay in the alternatives with an explicit rejection reason.
 */

const FORMATS = Object.freeze([
  {
    id: "educational-problem-solution",
    label: "Educational problem → solution",
    objectives: ["education", "consideration"],
    platformAffinity: { tiktok: 1, reels: 1, shorts: 0.9 },
    footageNeed: "stable-explanation",
    pacing: "measured",
    voice: "on-screen",
    bestFor: "teaching one precise idea with a clear before/after logic",
  },
  {
    id: "myth-vs-fact",
    label: "Myth versus fact",
    objectives: ["education", "awareness"],
    platformAffinity: { tiktok: 1, reels: 0.95, shorts: 0.9 },
    footageNeed: "expressive-face",
    pacing: "snappy",
    voice: "on-screen",
    bestFor: "replacing a common misconception with a measured correction",
  },
  {
    id: "short-form-tips",
    label: "Short-form tips / list",
    objectives: ["retention", "consideration"],
    platformAffinity: { tiktok: 1, reels: 1, shorts: 1 },
    footageNeed: "varied-shots",
    pacing: "quick",
    voice: "on-screen",
    bestFor: "three fast, saveable actions with visible variety",
  },
  {
    id: "cinematic-story",
    label: "Cinematic story",
    objectives: ["awareness", "consideration"],
    platformAffinity: { tiktok: 0.9, reels: 1, shorts: 0.85 },
    footageNeed: "high-motion",
    pacing: "slow-build",
    voice: "on-screen",
    bestFor: "mood-led brand storytelling with one clear emotional turn",
  },
  {
    id: "relatable-meme",
    label: "Relatable / meme-style",
    objectives: ["awareness", "retention"],
    platformAffinity: { tiktok: 1, reels: 0.9, shorts: 0.7 },
    footageNeed: "expressive-face",
    pacing: "snappy",
    voice: "on-screen",
    bestFor: "recognition humour around a familiar routine mistake",
  },
  {
    id: "product-demonstration",
    label: "Product demonstration",
    objectives: ["conversion", "consideration"],
    platformAffinity: { tiktok: 1, reels: 1, shorts: 0.9 },
    footageNeed: "first-party-demo",
    pacing: "clear",
    voice: "on-screen",
    bestFor: "showing authentic app screens and real functionality",
  },
  {
    id: "trend-responsive",
    label: "Trend-responsive",
    objectives: ["awareness", "retention"],
    platformAffinity: { tiktok: 1, reels: 0.8, shorts: 0.7 },
    footageNeed: "varied-shots",
    pacing: "snappy",
    voice: "on-screen",
    bestFor: "riding a verified, platform-specific trend",
  },
]);

const TYPOGRAPHY_PROFILES = Object.freeze({
  "educational-problem-solution": [
    { id: "hook-editorial", verticalAnchor: "lower-third", headlineSize: 64, eyebrowSize: 24, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "explain-statement", verticalAnchor: "center", headlineSize: 62, eyebrowSize: 22, color: "white", eyebrowColor: "0xFFD400", fontWeight: "regular", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.24 },
    { id: "payoff-editorial", verticalAnchor: "lower-third", headlineSize: 64, eyebrowSize: 22, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "myth-vs-fact": [
    { id: "myth-label", verticalAnchor: "center", headlineSize: 66, eyebrowSize: 30, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.22 },
    { id: "fact-label", verticalAnchor: "center", headlineSize: 68, eyebrowSize: 26, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.22 },
    { id: "takeaway", verticalAnchor: "lower-third", headlineSize: 62, eyebrowSize: 22, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "regular", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "short-form-tips": [
    { id: "tip-one", verticalAnchor: "upper-third", headlineSize: 64, eyebrowSize: 26, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "tip-two", verticalAnchor: "center", headlineSize: 64, eyebrowSize: 24, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.24 },
    { id: "tip-three", verticalAnchor: "lower-third", headlineSize: 66, eyebrowSize: 24, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "cinematic-story": [
    { id: "cinema-open", verticalAnchor: "center", headlineSize: 54, eyebrowSize: 20, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "regular", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.26 },
    { id: "cinema-turn", verticalAnchor: "center", headlineSize: 48, eyebrowSize: 20, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "regular", emphasisColor: "0xFFD400", entrance: "fade", scrimOpacity: 0.26 },
    { id: "cinema-end", verticalAnchor: "lower-third", headlineSize: 56, eyebrowSize: 22, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "relatable-meme": [
    { id: "meme-setup", verticalAnchor: "upper-third", headlineSize: 68, eyebrowSize: 28, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "meme-turn", verticalAnchor: "center", headlineSize: 84, eyebrowSize: 28, color: "0xFFD400", eyebrowColor: "white", fontWeight: "bold", emphasisColor: "white", entrance: "fade", scrimOpacity: 0.24 },
    { id: "meme-land", verticalAnchor: "lower-third", headlineSize: 70, eyebrowSize: 24, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "product-demonstration": [
    { id: "demo-open", verticalAnchor: "lower-third", headlineSize: 64, eyebrowSize: 22, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "demo-screen", verticalAnchor: "upper-third", headlineSize: 58, eyebrowSize: 22, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "demo-result", verticalAnchor: "lower-third", headlineSize: 64, eyebrowSize: 22, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
  "trend-responsive": [
    { id: "trend-hook", verticalAnchor: "center", headlineSize: 76, eyebrowSize: 26, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "trend-beat", verticalAnchor: "lower-third", headlineSize: 66, eyebrowSize: 24, color: "white", eyebrowColor: "0xFFD400", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
    { id: "trend-close", verticalAnchor: "lower-third", headlineSize: 62, eyebrowSize: 22, color: "white", eyebrowColor: "0xE9DCC0", fontWeight: "bold", emphasisColor: "0xFFD400", entrance: "fade" },
  ],
});

import { blueprintFor } from "./format-blueprints.mjs";
import { applyScriptCopy, selectScriptCopy } from "./script-copy.mjs";
import { creativeKey } from "./campaign-history.mjs";

export class CreativeFormatError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CreativeFormatError";
    this.details = details;
  }
}

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "with",
  "your", "you", "is", "are", "it", "this", "that", "not", "just", "every",
]);

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function averageMotion(assets) {
  const values = (assets ?? [])
    .map((asset) => Number(asset?.motionStability?.translationMedian ?? asset?.motion?.translationMedian))
    .filter(Number.isFinite);

  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function hasFirstPartyDemo(assets) {
  return (assets ?? []).some(
    (asset) =>
      asset?.source === "first-party" ||
      asset?.category === "product-demos" ||
      asset?.firstParty === true,
  );
}

export function pickEmphasis(headline) {
  const words = String(headline ?? "")
    .replace(/[^\p{L}\p{N}\s'-]/gu, "")
    .split(/\s+/)
    .filter(Boolean);

  const content = words.filter((word) => !STOP_WORDS.has(word.toLowerCase()));

  if (content.length === 0) return null;

  const chosen = [...content].sort(
    (a, b) => b.length - a.length || words.indexOf(a) - words.indexOf(b),
  )[0];

  return chosen ? chosen.toUpperCase() : null;
}

function formatScore({ format, brief, concept, assets, research }) {
  const objectiveFit = format.objectives.includes(brief.objective) ? 1 : 0;
  const platformFit = format.platformAffinity[concept.platform] ?? 0.6;
  const motion = averageMotion(assets);
  const eligible = assets.length;

  let footageFit = 0.4;

  if (format.footageNeed === "high-motion") {
    footageFit = clamp01(0.25 + motion / 20);
  } else if (format.footageNeed === "stable-explanation") {
    footageFit = clamp01(0.45 + eligible / 10);
  } else if (format.footageNeed === "varied-shots") {
    const creators = new Set(assets.map((asset) => asset.creator).filter(Boolean));
    footageFit = clamp01(0.2 + creators.size / 5 + eligible / 20);
  } else if (format.footageNeed === "expressive-face") {
    footageFit = clamp01(0.35 + motion / 25 + eligible / 30);
  } else if (format.footageNeed === "first-party-demo") {
    footageFit = hasFirstPartyDemo(assets) ? 1 : 0;
  }

  const trendFit =
    format.id === "trend-responsive"
      ? research?.signals?.status === "live-derived" && Number(research?.signals?.freshness) >= 0.55
        ? 1
        : 0
      : 1;

  const score =
    objectiveFit * 0.4 +
    platformFit * 0.2 +
    footageFit * 0.25 +
    trendFit * 0.15;

  const rejectionReason =
    format.id === "product-demonstration" && !hasFirstPartyDemo(assets)
      ? "No authentic first-party ClearSkin demo footage is available; the format is not fabricated."
      : format.id === "trend-responsive" && trendFit === 0
        ? "Live trend data is unavailable or not reliable enough; using an evergreen format instead."
        : !format.objectives.includes(brief.objective)
          ? `Not aligned with the ${brief.objective} objective.`
          : null;

  return {
    id: format.id,
    label: format.label,
    score: Math.round(score * 1000) / 1000,
    objectiveFit,
    platformFit,
    footageFit: Math.round(footageFit * 1000) / 1000,
    trendFit,
    rejectionReason,
  };
}

export function pickEmphasisWords(headline) {
  const words = String(headline ?? "")
    .replace(/[^\p{L}\p{N}\s'-]/gu, "")
    .split(/\s+/)
    .filter(Boolean);

  const content = words.filter((word) => !STOP_WORDS.has(word.toLowerCase()));
  const ranked = [...content].sort(
    (a, b) => b.length - a.length || words.indexOf(a) - words.indexOf(b),
  );

  return ranked.slice(0, 2);
}

function typographyFor(formatId, scenes, blueprint) {
  const profiles = TYPOGRAPHY_PROFILES[formatId] ?? TYPOGRAPHY_PROFILES["educational-problem-solution"];
  const animation = blueprint?.animationSeconds ?? { entrance: 0.28, exit: 0.2 };

  return scenes.map((scene, index) => {
    const profile = profiles[index % profiles.length];
    const emphasisWords = Array.isArray(scene.emphasisWords) && scene.emphasisWords.length > 0
      ? scene.emphasisWords
      : pickEmphasisWords(scene.headline);

    return {
      scene: scene.order,
      purpose: scene.purpose,
      sceneLabel: scene.sceneLabel ?? scene.purpose.toUpperCase(),
      ...profile,
      emphasis: emphasisWords[0] ?? null,
      emphasisWords,
      emphasisWeight: "bold",
      emphasisSizeRatio: 1.06,
      animation: {
        entrance: profile.entrance,
        entranceSeconds: animation.entrance,
        exitSeconds: animation.exit,
      },
    };
  });
}

function audioFor({ format, scenes, endCardDuration, blueprint }) {
  const boundaries = [];
  let cursor = 0;

  for (const scene of scenes) {
    boundaries.push({ scene: scene.order, at: Math.round(cursor * 1000) / 1000 });
    cursor += scene.durationSeconds;
  }

  const direction = blueprint?.audio ?? {};
  const transition = boundaries[1]?.at ?? 0;
  const payoff = boundaries[2]?.at ?? transition;
  const endCardAt = Math.round(cursor * 1000) / 1000;
  let cues = [];

  if (format.id === "myth-vs-fact") {
    cues = [
      { type: "pluck", at: 0.12, reason: "introduce the myth without a comedy sting", volume: 0.32 },
      { type: "impact", at: transition, reason: "hard correction on the fact turn", volume: 0.5 },
      { type: "chime", at: endCardAt, reason: "calm protective takeaway", volume: 0.26 },
    ];
  } else if (format.id === "short-form-tips") {
    cues = [
      { type: "tick", at: 0.1, reason: "tip 1 enters", volume: 0.28 },
      { type: "tick", at: transition, reason: "tip 2 enters", volume: 0.28 },
      { type: "tick", at: payoff, reason: "tip 3 enters", volume: 0.28 },
      { type: "chime", at: endCardAt, reason: "saveable-list close", volume: 0.24 },
    ];
  } else if (format.id === "cinematic-story") {
    cues = [
      { type: "impact", at: 0.2, reason: "soft opening pulse", volume: 0.28 },
      { type: "impact", at: transition, reason: "low turn into the rupture", volume: 0.22 },
      { type: "riser", at: Math.max(0, endCardAt - 1.1), reason: "single restrained approach to the end card", volume: 0.18, boundaryIntent: "end-card-approach" },
    ];
  } else if (format.id === "relatable-meme") {
    cues = [
      { type: "pop", at: 0.1, reason: "comic setup hit", volume: 0.3 },
      { type: "pluck", at: transition, reason: "punchline punctuation", volume: 0.34 },
      { type: "ui", at: endCardAt, reason: "self-aware fix lands", volume: 0.2 },
    ];
  } else {
    cues = [
      { type: "impact", at: 0.12, reason: "punctuate the opening hook", volume: 0.5 },
      { type: "whoosh", at: transition, reason: "scene 2 transition", volume: 0.28 },
      { type: "whoosh", at: payoff, reason: "scene 3 transition", volume: 0.28 },
      { type: "ui", at: endCardAt, reason: "clear end-card CTA", volume: 0.22 },
    ];
  }

  return {
    musicMood: direction.musicMood ?? "warm minimal electronic bed",
    bedVariation: direction.bedVariation ?? "warm",
    pacing: format.pacing,
    volume: direction.volume ?? 0.12,
    musicCue: { at: 0, reason: "continuous bed under the whole reel" },
    cues,
    cueTypes: [...new Set(cues.map((cue) => cue.type))],
    sceneAware: scenes.map((scene, index) => ({
      scene: scene.order,
      label: scene.sceneLabel ?? scene.purpose,
      at: boundaries[index].at,
      sound: cues.find((cue) => Math.abs(cue.at - boundaries[index].at) < 0.35)?.type ?? "bed-only",
    })),
    silenceWindows: format.id === "cinematic-story"
      ? [{ from: Math.round((transition + 0.05) * 100) / 100, to: Math.round((transition + 0.8) * 100) / 100, reason: "let the story turn land" }]
      : [],
    endCardAt,
    endCardDuration,
    voiceover: {
      status: "not-used",
      reason: "No local TTS engine (Piper/Kokoro) is installed and benchmarked; on-screen narrative is used instead.",
    },
  };
}

/**
 * @param {object} input
 * @param {object} input.brief
 * @param {object} input.brand
 * @param {object} input.concept       selected concept
 * @param {object} input.research
 * @param {object[]} input.scenes      script scenes (purpose, duration, headline)
 * @param {object[]} input.assets      eligible catalogue assets
 * @param {number} [input.endCardDuration]
 */
export function applyCreativePlanToScript({ script, plan }) {
  const scenes = plan.scenePlan.map((scene) => ({
    order: scene.order,
    purpose: scene.purpose,
    sceneLabel: scene.sceneLabel,
    durationSeconds: scene.durationSeconds,
    headline: scene.headline,
    eyebrow: scene.eyebrow,
    emphasisWords: scene.emphasisWords,
    voiceoverLine: scene.headline,
    shotDirection: scene.visualIntent ?? scene.sceneLabel,
    footageQuery: scene.visualIntent ?? scene.sceneLabel,
    visualIntent: scene.visualIntent ?? null,
    searchTerms: scene.searchTerms ?? [],
    sourceStartSeconds: scene.sourceStartSeconds ?? 0,
    captionEnabled: true,
    generationMode: "deterministic-creative-blueprint",
  }));

  return {
    ...script,
    scenes,
    totalDurationSeconds: plan.pacing.totalDurationSeconds,
    footageUsage: {
      ...(script.footageUsage ?? {}),
      note: `Format blueprint: ${plan.format.label}; ${scenes.length} purpose-built scenes.`,
    },
  };
}

export function buildCreativePlan({
  brief,
  brand,
  concept,
  research,
  scenes,
  assets = [],
  endCardDuration = 3,
  history = null,
  now = new Date(),
}) {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    throw new Error("Creative plan needs at least one scene.");
  }

  const scored = FORMATS.map((format) =>
    formatScore({ format, brief, concept, assets, research }),
  ).sort((a, b) => b.score - a.score || FORMATS.findIndex((f) => f.id === a.id) - FORMATS.findIndex((f) => f.id === b.id));

  const requested = brief.creativeDirection?.format ?? null;
  const requestedEntry = requested ? scored.find((entry) => entry.id === requested) : null;

  if (requested && !requestedEntry) {
    throw new CreativeFormatError(`Unknown creative format "${requested}".`);
  }

  if (requestedEntry?.rejectionReason) {
    throw new CreativeFormatError(
      `Requested format "${requested}" is unavailable: ${requestedEntry.rejectionReason}`,
      { format: requested, reason: requestedEntry.rejectionReason },
    );
  }

  const eligible = scored.filter((entry) => !entry.rejectionReason);
  const selected = requestedEntry ?? eligible[0] ?? scored[0];
  const format = FORMATS.find((entry) => entry.id === selected.id);

  if (!format) throw new Error("No creative format could be selected.");

  const blueprint = blueprintFor(format.id, { history });
  const blueprintScenes = blueprint
    ? blueprint.scenes.map((scene, index) => ({
        order: index + 1,
        ...scene,
        sourceStartSeconds: blueprint.sourceStart?.[scene.purpose] ?? 0,
        // The format blueprint supplies the story shape, but the opening line
        // must come from the history-checked concept. Reusing a fixed format
        // hook would silently defeat campaign-history differentiation.
        ...(index === 0 && concept?.hook?.text
          ? { headline: concept.hook.text, emphasisWords: [] }
          : {}),
      }))
    : scenes;

  // Replace the fixed body/payoff sentences with a topic-aware variant chosen
  // against recent full scripts. The format still supplies scene purposes,
  // labels, pacing and audio; only the copy slots change.
  const scriptCopy = selectScriptCopy({
    brief: { ...brief, productOrTopic: brief.productOrTopic ?? brand?.name ?? "your routine" },
    concept: {
      ...concept,
      hook: { text: concept?.hook?.text ?? blueprintScenes[0]?.headline ?? "" },
    },
    formatId: format.id,
    sceneCount: blueprintScenes.length,
    history,
    now,
  });
  // A curated topic angle can pin the exact hook, body and payoff lines. The
  // format blueprint still controls labels, pacing, typography and audio; only
  // the copy and the matching visual directions come from the angle.
  const pinned = brief.creativeDirection?.script ?? null;
  const pinnedAngleId = brief.creativeDirection?.angleId ?? pinned?.angleId ?? null;
  const pinnedVisualFor = (index, total) => {
    const visuals = Array.isArray(pinned?.visuals) ? pinned.visuals : [];
    if (visuals.length === 0) return null;
    if (index === 0) return visuals[0];
    if (index === total - 1) return visuals[Math.min(visuals.length - 1, 2)] ?? visuals[visuals.length - 1];
    return visuals[1] ?? visuals[0];
  };
  // Pinned lines are plain editorial statements, so the blueprint's fixed
  // labels (for example "MYTH" or "WHAT WE EXPECT") would contradict them.
  // These neutral labels fit any pinned line and still differ by format.
  const pinnedLabels = {
    "myth-vs-fact": [
      { lane: "SKINCARE BASICS", eyebrow: "SKINCARE BASICS" },
      { lane: "THE REASON", eyebrow: "WHY IT MATTERS" },
      { lane: "DO THIS TODAY", eyebrow: "TRY THIS TODAY" },
    ],
    "cinematic-story": [
      { lane: "A SMALL CHANGE", eyebrow: "A SMALL CHANGE" },
      { lane: "THE REASON", eyebrow: "WHY IT MATTERS" },
      { lane: "DO THIS TODAY", eyebrow: "TRY THIS TODAY" },
    ],
    "relatable-meme": [
      { lane: "ME", eyebrow: "ME, EVERY TIME" },
      { lane: "MY SKIN", eyebrow: "MY SKIN:" },
      { lane: "THE FIX", eyebrow: "THE FIX" },
    ],
  }[format.id] ?? null;
  const pinnedLabelFor = (index, total) => {
    if (!pinnedLabels) return null;
    if (index === 0) return pinnedLabels[0];
    if (index === total - 1) return pinnedLabels[2] ?? pinnedLabels[pinnedLabels.length - 1];
    return pinnedLabels[1] ?? pinnedLabels[0];
  };

  const baseScenes = applyScriptCopy({ plannedScenes: blueprintScenes, copyPlan: scriptCopy })
    .map((scene) => ({ ...scene, emphasisWords: [] }));
  const plannedScenes = pinned
    ? baseScenes.map((scene, index) => {
        const isLast = index === baseScenes.length - 1;
        const headline = index === 0 ? pinned.hook : isLast ? pinned.payoff : pinned.body;
        const visual = pinnedVisualFor(index, baseScenes.length);
        const label = pinnedLabelFor(index, baseScenes.length);
        return {
          ...scene,
          headline,
          ...(label ? { sceneLabel: label.lane, eyebrow: label.eyebrow } : {}),
          ...(visual
            ? {
                visualIntent: visual.visualIntent,
                searchTerms: [...(visual.searchTerms ?? [])],
                footageQuery: visual.visualIntent,
              }
            : {}),
        };
      })
    : baseScenes;
  const effectiveScriptCopy = pinned
    ? {
        ...scriptCopy,
        generationMode: "curated-topic-angle",
        pinnedAngleId,
        copy: { hook: pinned.hook, body: pinned.body, payoff: pinned.payoff },
        signatures: {
          ...scriptCopy.signatures,
          hookKey: creativeKey(pinned.hook),
          bodyKey: creativeKey(pinned.body),
          payoffKey: creativeKey(pinned.payoff),
          fullScriptKey: creativeKey([pinned.hook, pinned.body, pinned.payoff].join(" ")),
        },
        selection: {
          ...scriptCopy.selection,
          note: `Curated topic angle ${pinnedAngleId ?? "(unnamed)"} pinned the hook, body and payoff; the format blueprint supplied labels, pacing and audio.`,
        },
      }
    : scriptCopy;
  const typographyScenes = typographyFor(format.id, plannedScenes, blueprint);
  const duration = plannedScenes.reduce((sum, scene) => sum + scene.durationSeconds, 0) + endCardDuration;

  const footageRequirements = plannedScenes.map((scene, index) => ({
    scene: scene.order,
    purpose: scene.purpose,
    durationSeconds: scene.durationSeconds,
    motion:
      scene.purpose === "hook" || scene.purpose === "payoff"
        ? "meaningful motion preferred"
        : "stable, readable motion preferred",
    diversity: index === 0 ? "unique creator and deliberate hook shot" : "different creator from previous scene where possible",
    visualIntent: scene.visualIntent ?? null,
    searchTerms: scene.searchTerms ?? [],
    sourceStartSeconds: scene.sourceStartSeconds ?? 0,
    minimumDurationSeconds: scene.durationSeconds,
  }));

  const hookProfile = typographyScenes[0];

  return {
    schemaVersion: 1,
    generationMode: "deterministic-creative-plan",
    aiUsed: false,
    note:
      "Formats, scene purposes, typography profiles and audio cues are selected by documented deterministic rules. " +
      "The opening headline comes from the selected concept so format templates cannot bypass campaign-history differentiation. " +
      "No generative model is called.",
    campaign: {
      id: brief.campaignId,
      objective: brief.objective,
      audience: brief.audience,
      platform: concept.platform,
      aspect: concept.aspect,
      category: brief.category,
    },
    format: {
      id: format.id,
      label: format.label,
      pacing: format.pacing,
      voice: format.voice,
      bestFor: format.bestFor,
      score: selected.score,
      requested: Boolean(requestedEntry),
      reasons: [
        requestedEntry
          ? `Requested by the campaign brief and supported by the current footage/objective.`
          : `${format.label} directly supports the ${brief.objective} objective.`,
        `${concept.platform} platform affinity ${selected.platformFit}.`,
        `Footage fit ${selected.footageFit} across ${assets.length} eligible clip(s).`,
        selected.trendFit === 1 ? "Evergreen strategy; no unverified trend claim is made." : "Trend data was insufficient.",
      ],
    },
    formatAlternatives: scored
      .filter((entry) => entry.id !== selected.id)
      .map((entry) => ({
        id: entry.id,
        label: entry.label,
        score: entry.score,
        rejectionReason: entry.rejectionReason ?? (requestedEntry
          ? `Not requested; the brief asked for ${selected.id}.`
          : `Lower deterministic score than ${selected.id} (${selected.score}).`),
      })),
    scenePlan: plannedScenes.map((scene) => ({
      order: scene.order,
      purpose: scene.purpose,
      sceneLabel: scene.sceneLabel,
      durationSeconds: scene.durationSeconds,
      eyebrow: scene.eyebrow,
      headline: scene.headline,
      emphasisWords: scene.emphasisWords,
      visualIntent: scene.visualIntent ?? null,
      searchTerms: scene.searchTerms ?? [],
      sourceStartSeconds: scene.sourceStartSeconds ?? 0,
    })),
    hook: {
      text: plannedScenes[0].headline,
      openingVisual: {
        direction: `Deliberate hook shot for ${plannedScenes[0].sceneLabel ?? "the hook"}: the most dynamic, readable clip for ${plannedScenes[0].visualIntent ?? "this opening"}; a creator not reused later.`,
        requirement: "meaningful natural motion, human/skin subject, first frame readable at mobile size",
        selectedClip: null,
      },
      typographyProfile: hookProfile.id,
      emphasis: hookProfile.emphasis,
    },
    storyArc: {
      variantId: blueprint?.variantId ?? null,
      structure: blueprint?.storyStructure ?? concept.structureLabel,
      beats: plannedScenes.map((scene, index) => ({
        scene: scene.order,
        purpose: scene.purpose,
        label: scene.sceneLabel ?? scene.purpose.toUpperCase(),
        intent:
          index === 0
            ? `${format.label}: stop the scroll with the ${scene.sceneLabel ?? "hook"} beat`
            : index === plannedScenes.length - 1
              ? "resolve the tension and land the ClearSkin CTA"
              : `advance the ${format.label.toLowerCase()} structure without repeating the hook`,
        durationSeconds: scene.durationSeconds,
        headline: scene.headline,
        eyebrow: scene.eyebrow,
      })),
      transitionLogic: blueprint?.transitionLogic ?? "motivated cuts at sentence boundaries; no artificial shake, zoom or speed ramp",
      transition: blueprint?.transition ?? { type: "hard-cut", fadeSeconds: 0 },
    },
    narrative: {
      mode: "on-screen",
      voiceover: null,
      lines: plannedScenes.map((scene) => ({
        scene: scene.order,
        label: scene.sceneLabel,
        headline: scene.headline,
      })),
    },
    scriptCopy: {
      ...effectiveScriptCopy,
      appliedHeadlines: plannedScenes.map((scene) => scene.headline),
      ...(pinned ? { pinnedAngleId } : {}),
    },
    footageRequirements,
    footagePolicy: blueprint?.footagePolicy ?? null,
    typography: {
      system: "inline-word-emphasis-v2",
      palette: { primary: "white", emphasis: "0xFFD400", supporting: "0xE9DCC0" },
      emphasisMode: "inline-mixed-color-words",
      scenes: typographyScenes,
      animation: "scene-local word-by-word fade in/out; no continuous random motion",
    },
    audio: audioFor({ format, scenes: plannedScenes, endCardDuration, blueprint }),
    brandIntegration: {
      name: brand.name,
      logo: "ClearSkin end card preserved",
      cta: brief.callToAction,
      claims: "No medical claims, no invented app capabilities, no before/after guarantee.",
    },
    pacing: {
      totalDurationSeconds: duration,
      endCardDurationSeconds: endCardDuration,
      sceneCount: plannedScenes.length,
      averageSceneSeconds:
        Math.round((duration - endCardDuration) / plannedScenes.length * 100) / 100,
    },
    reasons: [
      `Selected ${format.label} for a ${brief.objective} objective on ${concept.platform}.`,
      `Narrative variant ${blueprint?.variantId ?? "default"}: ${blueprint?.storyStructure ?? concept.structureLabel}.`,
      `Opening hook is scene 1 with the "${hookProfile.id}" typography profile and a deliberately cast hook clip.`,
      `Source trim starts at ${plannedScenes.map((scene) => `${scene.purpose} ${scene.sourceStartSeconds ?? 0}s`).join(", ")} to skip camera wind-up without speeding the clip.`,
      "Typography varies by scene in anchor, size, weight and inline white/yellow word emphasis.",
      "Audio cues are synthesized locally, vary by format, and align to scene boundaries and the end card.",
    ],
    pending: [
      ...(hasFirstPartyDemo(assets)
        ? []
        : ["First-party ClearSkin demo footage is not available; product demonstration is excluded."]),
      "Optional local voiceover is pending a Piper/Kokoro benchmark.",
    ],
  };
}

/** Read-only format rules for planning tools such as the daily autopilot. */
export const CREATIVE_FORMAT_RULES = FORMATS;
