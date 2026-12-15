/**
 * Format-specific story, copy, pacing and audio blueprints (Phase 6.1).
 *
 * Phase 7.6 expands each format into several complete narrative variants.
 * A variant changes scene purpose, order, pacing, labels, visual intent,
 * transition intent and sound cues. This is a structure library, not synonym
 * swapping inside one fixed template.
 *
 * These are deterministic editorial templates, not model output. The footage
 * is still cast from the same provenance-checked catalogue, so formats never
 * bypass quality or licensing.
 */

function blueprint(entry) {
  return Object.freeze({
    transition: { type: "hard-cut", fadeSeconds: 0 },
    sourceStart: { hook: 0.45, development: 0.3, payoff: 0.2 },
    ...entry,
    scenes: Object.freeze(entry.scenes.map((scene) => Object.freeze(scene))),
  });
}

function scene({
  purpose,
  sceneLabel,
  durationSeconds,
  eyebrow,
  headline,
  emphasisWords,
  visualIntent,
  searchTerms,
}) {
  return {
    purpose,
    sceneLabel,
    durationSeconds,
    eyebrow,
    headline,
    emphasisWords,
    visualIntent,
    searchTerms,
    footageQuery: visualIntent,
  };
}

const VARIANTS = Object.freeze({
  "educational-problem-solution": Object.freeze([
    blueprint({
      variantId: "edu-barrier-reset",
      storyStructure: "Problem → mechanism → measured reset",
      transitionLogic: "measured cuts at explanation boundaries; one idea per scene",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["face", "skin", "mirror"] },
      animationSeconds: { entrance: 0.28, exit: 0.2 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "PROBLEM",
          durationSeconds: 5.7,
          eyebrow: "EDUCATION · TIKTOK",
          headline: "The skin barrier repair step almost everyone skips.",
          emphasisWords: ["barrier", "skips"],
          visualIntent: "close-up face in a mirror, visible concern before the routine",
          searchTerms: ["mirror", "close up", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "MECHANISM",
          durationSeconds: 5.7,
          eyebrow: "WHY IT MATTERS",
          headline: "Stripping the barrier makes every active sting more.",
          emphasisWords: ["stripping", "sting"],
          visualIntent: "hands applying product to skin, tight detail of the routine",
          searchTerms: ["applying", "cream", "skin"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "RESET",
          durationSeconds: 5.6,
          eyebrow: "CLEARSKIN AI",
          headline: "Pause the actives. Moisturise. Give it a week.",
          emphasisWords: ["pause", "week"],
          visualIntent: "calm mirrored face and a simple moisturiser finish",
          searchTerms: ["mirror", "moisturizer", "face"],
        }),
      ],
      audio: {
        bedVariation: "warm",
        musicMood: "warm minimal electronic bed, measured pulse",
        volume: 0.12,
        cueTypes: ["impact", "whoosh", "ui"],
        ctaCue: "ui",
      },
    }),
    blueprint({
      variantId: "edu-question-signal-action",
      storyStructure: "Question → signal → one action",
      transitionLogic: "question lands, evidence reads, action cuts cleanly to the end card",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["mirror", "water", "cream", "face"] },
      animationSeconds: { entrance: 0.34, exit: 0.22 },
      sourceStart: { hook: 0.3, development: 0.5, payoff: 0.25 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "QUESTION",
          durationSeconds: 4.4,
          eyebrow: "A REAL QUESTION",
          headline: "What is your routine actually asking your skin to do?",
          emphasisWords: ["asking", "skin"],
          visualIntent: "direct mirrored gaze, still face, unanswered question",
          searchTerms: ["mirror", "close up", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "SIGNAL",
          durationSeconds: 5.2,
          eyebrow: "READ THE SIGNAL",
          headline: "Hot water and scrubbing can leave the barrier raw.",
          emphasisWords: ["hot", "raw"],
          visualIntent: "water, washing and scrubbing at the sink",
          searchTerms: ["soap", "scrubbing", "water"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "ACTION",
          durationSeconds: 5.4,
          eyebrow: "ONE CHANGE",
          headline: "Lower the temperature and add moisturiser after.",
          emphasisWords: ["lower", "moisturiser"],
          visualIntent: "cream applied gently, calm hands and face",
          searchTerms: ["cream", "applying", "moisturizer"],
        }),
      ],
      audio: {
        bedVariation: "curious",
        musicMood: "curious minimal pulse with a patient resolution",
        volume: 0.12,
        cueTypes: ["pluck", "whoosh", "chime"],
        ctaCue: "chime",
      },
    }),
    blueprint({
      variantId: "edu-mistake-rebuild",
      storyStructure: "Mistake → correction → rebuilt routine",
      transitionLogic: "hard cut on the mistake, slower hold through the correction",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["shelf", "bathroom", "cream", "face"] },
      animationSeconds: { entrance: 0.24, exit: 0.18 },
      sourceStart: { hook: 0.6, development: 0.4, payoff: 0.2 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "MISTAKE",
          durationSeconds: 4.2,
          eyebrow: "THE COMMON MISTAKE",
          headline: "Adding another product is not the same as fixing the routine.",
          emphasisWords: ["another", "fixing"],
          visualIntent: "bathroom shelf and products, routine clutter",
          searchTerms: ["products", "bathroom", "skincare"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "CORRECTION",
          durationSeconds: 5.4,
          eyebrow: "THE CORRECTION",
          headline: "Remove one step before you judge the whole routine.",
          emphasisWords: ["remove", "judge"],
          visualIntent: "face and hands, a single product put aside",
          searchTerms: ["applying", "face", "product"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "REBUILD",
          durationSeconds: 5,
          eyebrow: "REBUILD",
          headline: "Keep the boring steps. They are doing the work.",
          emphasisWords: ["boring", "work"],
          visualIntent: "simple moisturiser finish, relaxed expression",
          searchTerms: ["moisturizer", "cream", "face"],
        }),
      ],
      audio: {
        bedVariation: "warm",
        musicMood: "warm measured bed with a clean correction beat",
        volume: 0.11,
        cueTypes: ["impact", "tick", "ui"],
        ctaCue: "ui",
      },
    }),
  ]),

  "myth-vs-fact": Object.freeze([
    blueprint({
      variantId: "myth-correction-protection",
      storyStructure: "Myth → correction → protective takeaway",
      transitionLogic: "hard cut on the myth/fact turn, then a calmer payoff",
      footagePolicy: { avoidKeywords: [], preferKeywords: ["face", "mirror", "skin"] },
      animationSeconds: { entrance: 0.24, exit: 0.18 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "MYTH",
          durationSeconds: 4.2,
          eyebrow: "MYTH · TIKTOK",
          headline: "If your routine tingles, it must be working.",
          emphasisWords: ["tingles", "working"],
          visualIntent: "reaction in a mirror, a belief about to be tested",
          searchTerms: ["mirror", "reaction", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "FACT",
          durationSeconds: 5.4,
          eyebrow: "THE FACT",
          headline: "Tingling is irritation, not proof of progress.",
          emphasisWords: ["irritation", "proof"],
          visualIntent: "close face and product detail, direct correction",
          searchTerms: ["close up", "face", "skincare"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "TAKEAWAY",
          durationSeconds: 4.6,
          eyebrow: "CLEARSKIN AI",
          headline: "If it stings, stop adding. Protect the barrier.",
          emphasisWords: ["stings", "protect"],
          visualIntent: "gentle moisturiser and a settled face",
          searchTerms: ["moisturizer", "applying", "face"],
        }),
      ],
      audio: {
        bedVariation: "curious",
        musicMood: "curious minimal pulse with a clear correction beat",
        volume: 0.11,
        cueTypes: ["pluck", "impact", "chime"],
        ctaCue: "chime",
      },
    }),
    blueprint({
      variantId: "myth-claim-check-rule",
      storyStructure: "Claim → check → usable rule",
      transitionLogic: "claim is held, check cuts hard, rule lands quietly",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["mask", "mirror", "cream"] },
      animationSeconds: { entrance: 0.2, exit: 0.16 },
      sourceStart: { hook: 0.4, development: 0.25, payoff: 0.3 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "CLAIM",
          durationSeconds: 3.8,
          eyebrow: "THE CLAIM",
          headline: "A face mask is not a fix for a damaged barrier.",
          emphasisWords: ["mask", "damaged"],
          visualIntent: "face mask application and a hopeful expression",
          searchTerms: ["mask", "facial", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "CHECK",
          durationSeconds: 5.2,
          eyebrow: "CHECK IT",
          headline: "A mask can soothe; it cannot replace a simple routine.",
          emphasisWords: ["soothe", "replace"],
          visualIntent: "mask removed and skin checked in a mirror",
          searchTerms: ["mask", "mirror", "skin"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "RULE",
          durationSeconds: 4.6,
          eyebrow: "THE RULE",
          headline: "Cleanse, moisturise, protect. Then consider the extra.",
          emphasisWords: ["cleanse", "extra"],
          visualIntent: "clean face and moisturiser, unhurried finish",
          searchTerms: ["moisturizer", "face", "applying"],
        }),
      ],
      audio: {
        bedVariation: "curious",
        musicMood: "restrained curiosity, one clear check mark",
        volume: 0.1,
        cueTypes: ["pluck", "impact", "ui"],
        ctaCue: "ui",
      },
    }),
    blueprint({
      variantId: "myth-expectation-reality-rule",
      storyStructure: "Expectation → reality → protective rule",
      transitionLogic: "quick expectation, longer reality hold, calm rule",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["reaction", "close-up", "mirror"] },
      animationSeconds: { entrance: 0.18, exit: 0.14 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "EXPECTATION",
          durationSeconds: 3.6,
          eyebrow: "WHAT WE EXPECT",
          headline: "Strong products should feel like they are doing something.",
          emphasisWords: ["strong", "something"],
          visualIntent: "confident product application, close reaction",
          searchTerms: ["applying", "product", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "REALITY",
          durationSeconds: 5.4,
          eyebrow: "WHAT ACTUALLY HAPPENS",
          headline: "The sensation is often irritation, not visible progress.",
          emphasisWords: ["sensation", "progress"],
          visualIntent: "close face, uncomfortable reaction, honest detail",
          searchTerms: ["close up", "face", "reaction"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "RULE",
          durationSeconds: 4.4,
          eyebrow: "KEEP THIS RULE",
          headline: "Comfort is the signal. Discomfort is the stop sign.",
          emphasisWords: ["comfort", "stop"],
          visualIntent: "calm face and simple cream, settled ending",
          searchTerms: ["face", "cream", "moisturizer"],
        }),
      ],
      audio: {
        bedVariation: "playful",
        musicMood: "light setup, dry reality check, warm close",
        volume: 0.1,
        cueTypes: ["pop", "impact", "chime"],
        ctaCue: "chime",
      },
    }),
  ]),

  "short-form-tips": Object.freeze([
    blueprint({
      variantId: "tips-three-actions",
      storyStructure: "Three fast, saveable actions",
      transitionLogic: "tick-led cuts between tips; no cinematic pauses",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["routine", "water", "face", "mirror"] },
      animationSeconds: { entrance: 0.2, exit: 0.16 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "TIP 1",
          durationSeconds: 3.8,
          eyebrow: "TIP 1 · REELS",
          headline: "Rinse with lukewarm water, not hot.",
          emphasisWords: ["lukewarm", "hot"],
          visualIntent: "water running, hands at the sink",
          searchTerms: ["water", "washing", "scrubbing"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "TIP 2",
          durationSeconds: 3.8,
          eyebrow: "TIP 2",
          headline: "Moisturise while your skin is still damp.",
          emphasisWords: ["damp"],
          visualIntent: "cream applied to freshly cleansed skin",
          searchTerms: ["cream", "applying", "moisturizer"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "TIP 3",
          durationSeconds: 3.8,
          eyebrow: "TIP 3 · CLEARSKIN",
          headline: "Pause new actives for one week.",
          emphasisWords: ["pause", "week"],
          visualIntent: "simple shelf, one product, deliberate pause",
          searchTerms: ["products", "skincare", "shelf"],
        }),
      ],
      audio: {
        bedVariation: "bright",
        musicMood: "bright light bed with a soft tick per tip",
        volume: 0.1,
        cueTypes: ["tick", "chime"],
        ctaCue: "chime",
      },
    }),
    blueprint({
      variantId: "tips-morning-evening-save",
      storyStructure: "Morning → evening → saveable close",
      transitionLogic: "two routine halves, then a short saveable close",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["bathroom", "water", "cream", "mirror"] },
      animationSeconds: { entrance: 0.18, exit: 0.14 },
      sourceStart: { hook: 0.2, development: 0.4, payoff: 0.2 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "MORNING",
          durationSeconds: 3.8,
          eyebrow: "MORNING · KEEP IT SHORT",
          headline: "Rinse, moisturise, sunscreen. Three steps is enough.",
          emphasisWords: ["three", "enough"],
          visualIntent: "bathroom sink, water and morning light",
          searchTerms: ["bathroom", "water", "washing"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "EVENING",
          durationSeconds: 3.8,
          eyebrow: "EVENING · REMOVE ONE THING",
          headline: "Cleanse gently and skip the extra active tonight.",
          emphasisWords: ["gently", "skip"],
          visualIntent: "evening cleanse and a single product",
          searchTerms: ["cleansing", "face", "product"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "SAVE",
          durationSeconds: 3.8,
          eyebrow: "SAVE THIS",
          headline: "Repeat the simple version until it feels boring.",
          emphasisWords: ["simple", "boring"],
          visualIntent: "mirror check and calm cream finish",
          searchTerms: ["mirror", "cream", "face"],
        }),
      ],
      audio: {
        bedVariation: "bright",
        musicMood: "bright morning pulse that settles for the save",
        volume: 0.1,
        cueTypes: ["tick", "whoosh", "ui"],
        ctaCue: "ui",
      },
    }),
    blueprint({
      variantId: "tips-check-routine-repeat",
      storyStructure: "Check → routine → repeatable close",
      transitionLogic: "checklist rhythm, then one repeatable routine line",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["mirror", "face", "cream"] },
      animationSeconds: { entrance: 0.22, exit: 0.16 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "CHECK",
          durationSeconds: 3.6,
          eyebrow: "CHECK YOUR ROUTINE",
          headline: "Does every step have a job you can explain?",
          emphasisWords: ["job", "explain"],
          visualIntent: "mirror inspection, evaluating the routine",
          searchTerms: ["mirror", "face", "checking"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "ROUTINE",
          durationSeconds: 4.2,
          eyebrow: "KEEP THE JOB",
          headline: "Cleanse, moisturise, protect. Remove the rest.",
          emphasisWords: ["protect", "remove"],
          visualIntent: "cleanser, cream and a small product set",
          searchTerms: ["cream", "cleanser", "products"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "REPEAT",
          durationSeconds: 3.6,
          eyebrow: "REPEAT IT",
          headline: "A routine you can repeat beats a perfect plan.",
          emphasisWords: ["repeat", "perfect"],
          visualIntent: "relaxed face, simple finish, repeatable habit",
          searchTerms: ["face", "moisturizer", "calm"],
        }),
      ],
      audio: {
        bedVariation: "warm",
        musicMood: "warm checklist bed with clean small transitions",
        volume: 0.1,
        cueTypes: ["tick", "pluck", "chime"],
        ctaCue: "chime",
      },
    }),
  ]),

  "cinematic-story": Object.freeze([
    blueprint({
      variantId: "cinema-observation-rupture-return",
      storyStructure: "Quiet observation → rupture → return to basics",
      transitionLogic: "long holds and low-impact cuts; no speed ramps",
      transition: { type: "dip-to-black", fadeSeconds: 0.18 },
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["close-up", "face", "mirror", "skin"] },
      animationSeconds: { entrance: 0.62, exit: 0.5 },
      sourceStart: { hook: 0.8, development: 0.9, payoff: 0.5 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "OBSERVE",
          durationSeconds: 6.6,
          eyebrow: "A QUIET RESET",
          headline: "Your skin has a rhythm.",
          emphasisWords: ["rhythm"],
          visualIntent: "slow close-up of skin and breath, no product",
          searchTerms: ["close up", "face", "skin"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "RUPTURE",
          durationSeconds: 6.8,
          eyebrow: "LISTEN",
          headline: "You just stopped hearing it.",
          emphasisWords: ["stopped"],
          visualIntent: "abrupt product use, busy hands, tighter framing",
          searchTerms: ["applying", "product", "routine"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "RETURN",
          durationSeconds: 5,
          eyebrow: "CLEARSKIN AI",
          headline: "Start with the basics.",
          emphasisWords: ["basics"],
          visualIntent: "mirror, calm face, single moisturiser",
          searchTerms: ["mirror", "moisturizer", "face"],
        }),
      ],
      audio: {
        bedVariation: "cinematic",
        musicMood: "low ambient drone with a sparse, restrained turn",
        volume: 0.14,
        cueTypes: ["impact", "riser"],
        ctaCue: "riser",
      },
    }),
    blueprint({
      variantId: "cinema-light-shadow-return",
      storyStructure: "Light → shadow → return to care",
      transitionLogic: "light changes motivate slow cuts; one dark hold at the turn",
      transition: { type: "dip-to-black", fadeSeconds: 0.24 },
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["close-up", "face", "mirror", "water"] },
      animationSeconds: { entrance: 0.7, exit: 0.55 },
      sourceStart: { hook: 1.2, development: 1.0, payoff: 0.6 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "LIGHT",
          durationSeconds: 5.4,
          eyebrow: "IN THE LIGHT",
          headline: "In good light, the routine looks simple.",
          emphasisWords: ["light", "simple"],
          visualIntent: "soft daylight on a face, quiet opening",
          searchTerms: ["face", "close up", "skin"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "SHADOW",
          durationSeconds: 6,
          eyebrow: "IN THE MIRROR",
          headline: "In the mirror, the extra steps show.",
          emphasisWords: ["mirror", "extra"],
          visualIntent: "mirror reflection, layered product, doubt",
          searchTerms: ["mirror", "reflection", "face"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "RETURN",
          durationSeconds: 5.2,
          eyebrow: "RETURN TO CARE",
          headline: "Fewer steps. More attention.",
          emphasisWords: ["fewer", "attention"],
          visualIntent: "water, cream and a calm final hold",
          searchTerms: ["water", "cream", "face"],
        }),
      ],
      audio: {
        bedVariation: "cinematic",
        musicMood: "light ambient opening with a low shadow and a soft return",
        volume: 0.14,
        cueTypes: ["riser", "impact"],
        ctaCue: "riser",
      },
    }),
    blueprint({
      variantId: "cinema-before-silence-after",
      storyStructure: "Before → silence → after",
      transitionLogic: "one held before, a true pause at the turn, a gentler after",
      transition: { type: "dip-to-black", fadeSeconds: 0.32 },
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["close-up", "face", "mirror", "cream"] },
      animationSeconds: { entrance: 0.75, exit: 0.6 },
      sourceStart: { hook: 0.9, development: 1.2, payoff: 0.7 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "BEFORE",
          durationSeconds: 5.6,
          eyebrow: "BEFORE",
          headline: "The routine got louder every week.",
          emphasisWords: ["louder", "week"],
          visualIntent: "busy product shelf and quick hands",
          searchTerms: ["products", "skincare", "applying"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "SILENCE",
          durationSeconds: 6.2,
          eyebrow: "THE PAUSE",
          headline: "Then nothing changed except the stinging.",
          emphasisWords: ["nothing", "stinging"],
          visualIntent: "still face, no product, uncomfortable quiet",
          searchTerms: ["close up", "face", "skin"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "AFTER",
          durationSeconds: 5.2,
          eyebrow: "AFTER",
          headline: "One cleanser. One moisturiser. Room to settle.",
          emphasisWords: ["one", "settle"],
          visualIntent: "two simple products, calm face, breathing room",
          searchTerms: ["moisturizer", "face", "cream"],
        }),
      ],
      audio: {
        bedVariation: "cinematic",
        musicMood: "quiet tension, a true silence, then a sparse warm return",
        volume: 0.13,
        cueTypes: ["impact", "riser"],
        ctaCue: "riser",
      },
    }),
  ]),

  "relatable-meme": Object.freeze([
    blueprint({
      variantId: "meme-setup-punchline-fix",
      storyStructure: "Setup → punchline → self-aware fix",
      transitionLogic: "fast comic cuts with a beat before the punchline",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["close-up", "face", "reaction", "mask"] },
      animationSeconds: { entrance: 0.16, exit: 0.12 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "SETUP",
          durationSeconds: 3.4,
          eyebrow: "POV · TIKTOK",
          headline: "Me: adds three new actives at once.",
          emphasisWords: ["three", "actives"],
          visualIntent: "confident product application, comic overcommitment",
          searchTerms: ["applying", "product", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "PUNCHLINE",
          durationSeconds: 3.4,
          eyebrow: "MY BARRIER",
          headline: "My barrier: absolutely not.",
          emphasisWords: ["absolutely"],
          visualIntent: "immediate reaction, close face, comic regret",
          searchTerms: ["reaction", "close up", "face"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "THE FIX",
          durationSeconds: 4.2,
          eyebrow: "THE FIX",
          headline: "Go back to basics. Then add slowly.",
          emphasisWords: ["basics", "slowly"],
          visualIntent: "simple cream, calm face, deadpan recovery",
          searchTerms: ["cream", "face", "moisturizer"],
        }),
      ],
      audio: {
        bedVariation: "playful",
        musicMood: "playful minimal pluck with comic accents",
        volume: 0.1,
        cueTypes: ["pop", "pluck", "ui"],
        ctaCue: "ui",
      },
    }),
    blueprint({
      variantId: "meme-expectation-reality-fix",
      storyStructure: "Expectation → reality → deadpan fix",
      transitionLogic: "fast setup, hard comic cut, one beat of silence before the fix",
      footagePolicy: { avoidKeywords: ["laser", "procedure"], preferKeywords: ["reaction", "face", "mirror", "mask"] },
      animationSeconds: { entrance: 0.14, exit: 0.1 },
      scenes: [
        scene({
          purpose: "hook",
          sceneLabel: "EXPECTATION",
          durationSeconds: 3.2,
          eyebrow: "EXPECTATION",
          headline: "New serum: this time it will be different.",
          emphasisWords: ["different"],
          visualIntent: "hopeful product reveal, close hands and face",
          searchTerms: ["product", "applying", "face"],
        }),
        scene({
          purpose: "development",
          sceneLabel: "REALITY",
          durationSeconds: 3.6,
          eyebrow: "REALITY",
          headline: "Skin: please read the instructions.",
          emphasisWords: ["instructions"],
          visualIntent: "mirror reaction, visible regret, tight framing",
          searchTerms: ["mirror", "reaction", "face"],
        }),
        scene({
          purpose: "payoff",
          sceneLabel: "FIX",
          durationSeconds: 4,
          eyebrow: "THE FIX",
          headline: "One product. One week. No plot twist.",
          emphasisWords: ["one", "week"],
          visualIntent: "single moisturiser, calm face, deadpan hold",
          searchTerms: ["moisturizer", "cream", "face"],
        }),
      ],
      audio: {
        bedVariation: "playful",
        musicMood: "comic setup, dry pause, small warm resolution",
        volume: 0.1,
        cueTypes: ["pop", "impact", "ui"],
        ctaCue: "ui",
      },
    }),
  ]),
});

export const FORMAT_VARIANTS = VARIANTS;

export const FORMAT_BLUEPRINTS = Object.freeze(
  Object.fromEntries(
    Object.entries(VARIANTS).map(([formatId, variants]) => [formatId, variants[0]]),
  ),
);

export function blueprintVariantsFor(formatId) {
  return VARIANTS[formatId] ?? [];
}

/**
 * Picks the least recently used narrative variant for a format.
 *
 * History stores the human-readable `storyArc.structure`. A format with three
 * variants therefore cycles through three genuinely different scene orders
 * before any of them repeats.
 */
export function blueprintFor(formatId, { history = null, variantId = null } = {}) {
  const variants = blueprintVariantsFor(formatId);

  if (variants.length === 0) return null;

  if (variantId) {
    return variants.find((entry) => entry.variantId === variantId) ?? variants[0];
  }

  const campaigns = Array.isArray(history?.campaigns)
    ? history.campaigns
    : Array.isArray(history?.entries)
      ? history.entries
      : [];

  const lastUse = new Map();

  campaigns.forEach((entry, index) => {
    if (entry?.format === formatId && typeof entry.structure === "string") {
      lastUse.set(entry.structure, index);
    }
  });

  return [...variants].sort((left, right) => {
    const leftIndex = lastUse.has(left.storyStructure) ? lastUse.get(left.storyStructure) : -1;
    const rightIndex = lastUse.has(right.storyStructure) ? lastUse.get(right.storyStructure) : -1;
    return leftIndex - rightIndex;
  })[0];
}

export function sceneBlueprint(formatId, index) {
  const blueprint = blueprintFor(formatId);
  return blueprint?.scenes?.[index] ?? null;
}
