/**
 * Script, scene plan and platform copy.
 *
 * The renderer needs one caption block per scene, so the concept's beats are
 * mapped to scenes and durations. Scenes never outnumber available clips and a
 * clip is never repeated to pad the timeline: the plan uses the concept's own
 * beat count (2-3), matching the selector's maximum of 3 clips.
 *
 * All copy is deterministic template composition. It is labelled as such and
 * is not presented as original creative work or as model output.
 */

import { STRUCTURES } from "../../content-engine/src/creative.mjs";

export const MAX_HEADLINE_CHARACTERS = 56;
export const DEFAULT_END_CARD_SECONDS = 3;

const PLATFORM_CAPTION_LIMITS = Object.freeze({
  tiktok: 2200,
  reels: 2200,
  shorts: 5000,
});

const OBJECTIVE_VALUE_LINES = Object.freeze({
  awareness: "A calmer, more measured way to look at {topic}.",
  consideration: "Here is the step that actually changes the result.",
  conversion: "See how {topic} works before you commit to anything.",
  education: "A short, practical explanation you can check against your own routine.",
  retention: "A routine worth keeping, one step at a time.",
});

const OBJECTIVE_PAYOFFS = Object.freeze({
  awareness: "SEE {topic} DIFFERENTLY",
  consideration: "KNOW BEFORE YOU GUESS",
  conversion: "START IN UNDER A MINUTE",
  education: "THE BASICS, MEASURED",
  retention: "KEEP THE ROUTINE GOING",
});

// Platform copy must differ per platform, not just in length. Each style adds a
// native line and one platform tag; the concept hook, value line and CTA stay
// consistent so the campaign still reads as one idea.
const PLATFORM_STYLES = Object.freeze({
  tiktok: {
    prefix: null,
    suffix: "Save this before your next routine.",
    extraHashtags: ["#skincaretok"],
  },
  reels: {
    prefix: "Save this for later.",
    suffix: null,
    extraHashtags: ["#reels"],
  },
  shorts: {
    prefix: "Quick breakdown:",
    suffix: null,
    extraHashtags: ["#shorts"],
  },
});

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "is",
  "it",
  "your",
  "you",
  "this",
  "that",
  "for",
  "in",
  "on",
  "with",
  "not",
  "most",
  "what",
  "when",
  "why",
  "how",
  "can",
  "do",
]);

function contentTokens(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 2 && !STOPWORDS.has(token)),
  );
}

/**
 * Jaccard overlap of content words. This is a copy-paste guard, not a semantic
 * duplicate detector: it catches the same sentence reused across scenes.
 * Paraphrased repetition still needs human review, which is why copy is
 * labelled deterministic-template throughout.
 */
export function headlineOverlap(a, b) {
  const left = contentTokens(a);
  const right = contentTokens(b);

  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;

  return shared / (left.size + right.size - shared);
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** Uppercase topic phrase trimmed on a word boundary for on-screen use. */
export function topicPhrase(topic, max = 26) {
  const cleaned = String(topic).replace(/\s+/g, " ").trim().toUpperCase();

  if (cleaned.length <= max) return cleaned;

  const cut = cleaned.slice(0, max);
  const boundary = cut.lastIndexOf(" ");
  return (boundary > 8 ? cut.slice(0, boundary) : cut).trim();
}

function headlineFor({ concept, brief, purpose, beatIndex }) {
  const topic = topicPhrase(brief.productOrTopic);
  const structure = concept.structure;

  if (purpose === "hook") {
    return concept.hook.text.replace(/\s+/g, " ").trim();
  }

  if (purpose === "development") {
    // These deliberately explain rather than restate the hook: the hook raises
    // the tension, the development adds the detail.
    const templates = {
      "hook-proof-cta": `WHAT ${topic} LOOKS LIKE IN PRACTICE`,
      "problem-agitate-solve": `WHY ${topic} NEEDS A DIFFERENT APPROACH`,
      "three-beat-demo": "MEASURE THE CHANGE, NOT THE GUESS",
      "myth-truth": `WHAT ${topic} CAN AND CANNOT DO`,
      "routine-overview": `A ${topic} ROUTINE WORTH KEEPING`,
    };

    return templates[structure] ?? `A CLOSER LOOK AT ${topic}`;
  }

  return (OBJECTIVE_PAYOFFS[brief.objective] ?? "START WITH WHAT YOU CAN SEE").replace(
    "{topic}",
    topic,
  );
}

function eyebrowFor({ concept, brief, purpose, brand }) {
  if (purpose === "hook") {
    return `${brief.objective.toUpperCase()} · ${concept.platform.toUpperCase()}`;
  }

  if (purpose === "development") {
    return STRUCTURES[concept.structure]?.label?.toUpperCase() ?? "THE DETAIL";
  }

  return String(brand.name ?? brand.id).toUpperCase();
}

function voiceoverLineFor({ concept, brief, purpose, beatIndex }) {
  if (purpose === "hook") {
    return `${concept.hook.text} This is what that looks like for ${brief.audience}.`;
  }

  if (purpose === "development") {
    return `Here is the practical detail behind ${brief.productOrTopic}, shown in order.`;
  }

  return brief.callToAction;
}

/**
 * @param {object} input
 * @param {object} input.concept   selected concept
 * @param {object} input.brief
 * @param {object} input.brand
 * @param {number} [input.endCardSeconds]
 */
export function buildScenePlan({
  concept,
  brief,
  brand,
  endCardSeconds = DEFAULT_END_CARD_SECONDS,
}) {
  const beats = Array.isArray(concept.beats) && concept.beats.length > 0
    ? concept.beats
    : [{ order: 1, purpose: "hook", targetSeconds: concept.durationSeconds }];

  const sceneCount = Math.min(3, Math.max(2, beats.length));
  const videoDuration = concept.durationSeconds;
  const sceneTotal = Math.max(sceneCount * 2, videoDuration - endCardSeconds);
  const shareTotal = beats.slice(0, sceneCount).reduce((total, beat) => total + (1 / beats.length), 0) || 1;

  const scenes = [];
  let allocated = 0;

  for (let index = 0; index < sceneCount; index += 1) {
    const beat = beats[index] ?? beats[beats.length - 1];
    const purpose = beat.purpose ?? (index === 0 ? "hook" : "development");
    const isLast = index === sceneCount - 1;
    const share = 1 / beats.length;
    const duration = isLast
      ? round1(sceneTotal - allocated)
      : round1((share / shareTotal) * sceneTotal);

    allocated = round1(allocated + duration);

    scenes.push({
      order: index + 1,
      purpose,
      durationSeconds: duration,
      headline: headlineFor({ concept, brief, purpose, beatIndex: index }),
      eyebrow: eyebrowFor({ concept, brief, purpose, brand }),
      voiceoverLine: voiceoverLineFor({ concept, brief, purpose, beatIndex: index }),
      shotDirection: beat.footageQueryHint ?? null,
      footageQuery: beat.footageQueryHint ?? brief.researchQueries[index] ?? brief.productOrTopic,
      captionEnabled: true,
      generationMode: "deterministic-template",
    });
  }

  const copyWarnings = [];

  for (const scene of scenes) {
    if (scene.headline.length > MAX_HEADLINE_CHARACTERS) {
      copyWarnings.push(
        `scene ${scene.order} headline is ${scene.headline.length} characters ` +
          `(soft limit ${MAX_HEADLINE_CHARACTERS}); the renderer may wrap it or clip it`,
      );
    }
  }

  for (let left = 0; left < scenes.length; left += 1) {
    for (let right = left + 1; right < scenes.length; right += 1) {
      const overlap = headlineOverlap(scenes[left].headline, scenes[right].headline);

      if (overlap >= 0.7) {
        copyWarnings.push(
          `scenes ${scenes[left].order} and ${scenes[right].order} headlines overlap ` +
            `${Math.round(overlap * 100)}%; rework them before production`,
        );
      }
    }
  }

  const plannedSeconds = round1(
    scenes.reduce((total, scene) => total + scene.durationSeconds, 0) + endCardSeconds,
  );

  if (Math.abs(plannedSeconds - videoDuration) > 0.05) {
    copyWarnings.push(
      `planned ${plannedSeconds}s does not match the concept target ${videoDuration}s`,
    );
  }

  return {
    generationMode: "deterministic-template",
    aiUsed: false,
    note:
      "Script, headlines and voiceover lines are composed from documented templates. " +
      "No generative model was called and no voiceover audio is produced.",
    targetDurationSeconds: videoDuration,
    totalDurationSeconds: plannedSeconds,
    sceneSeconds: round1(plannedSeconds - endCardSeconds),
    endCard: {
      durationSeconds: endCardSeconds,
      title: brand.endCard?.title ?? brand.name,
      tagline: brand.endCard?.tagline ?? "",
      label: brand.endCard?.label ?? "",
      cta: brief.callToAction,
      background: brand.endCard?.background ?? "0x101010",
    },
    scenes,
    copyWarnings,
    footageUsage: {
      clipsRequired: scenes.length,
      repeatedClips: 0,
      note: "one clip per scene, in selection order; no clip is reused",
    },
  };
}

function slugTag(topic) {
  const slug = String(topic)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 20);

  return slug.length >= 3 ? `#${slug}` : null;
}

/**
 * Platform-specific copy. Limits are platform caption limits, not performance
 * predictions; character counts are recorded for review.
 */
export function buildPlatformCopy({ brief, concept, brand }) {
  const pinned = brief.creativeDirection?.script ?? null;
  const hookLine = pinned?.hook ?? concept.hook.text;
  const valueLine = pinned?.payoff
    ?? (OBJECTIVE_VALUE_LINES[brief.objective] ?? OBJECTIVE_VALUE_LINES.awareness)
      .replace("{topic}", brief.productOrTopic);

  const baseHashtags = Array.isArray(brand.copy?.hashtags) ? brand.copy.hashtags : [];
  const topicTag = slugTag(brief.productOrTopic);

  const platforms = {};

  for (const platform of brief.platforms) {
    const limit = PLATFORM_CAPTION_LIMITS[platform] ?? 2200;
    const style = PLATFORM_STYLES[platform] ?? { prefix: null, suffix: null, extraHashtags: [] };
    const hashtags = [
      ...new Set(
        [...baseHashtags, topicTag, ...style.extraHashtags]
          .filter((tag) => typeof tag === "string" && /^#\w{2,30}$/.test(tag))
          .map((tag) => tag.toLowerCase()),
      ),
    ].slice(0, 6);

    const parts = [
      style.prefix,
      hookLine,
      valueLine,
      style.suffix,
      brief.callToAction,
      hashtags.join(" "),
    ].filter(Boolean);

    let caption = parts.join("\n\n");
    const warnings = [];

    if (caption.length > limit) {
      caption = `${caption.slice(0, limit - 1).trimEnd()}…`;
      warnings.push(`caption exceeded the ${platform} limit of ${limit} characters and was trimmed`);
    }

    platforms[platform] = {
      platform,
      aspect: concept.aspect,
      hook: hookLine,
      body: valueLine,
      callToAction: brief.callToAction,
      hashtags,
      caption,
      characterCount: caption.length,
      captionLimit: limit,
      warnings,
      generationMode: "deterministic-template",
    };
  }

  return {
    generationMode: "deterministic-template",
    aiUsed: false,
    note:
      "Captions are composed from the selected concept, brand copy and the brief's CTA. " +
      "Hashtags are brand-configured suggestions plus one topic tag, not trend-derived.",
    platforms,
  };
}

export function buildScriptPackage({ concept, brief, brand }) {
  const script = buildScenePlan({ concept, brief, brand });

  return {
    script,
    platformCopy: buildPlatformCopy({ brief, concept, brand }),
  };
}
