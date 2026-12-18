/**
 * Topic angle bank for short-form posts.
 *
 * Each entry is one complete, topic-specific script: an opening hook, one
 * explanatory beat, a practical close, and three matching visual directions.
 * The autopilot picks the least recently used angle for the chosen topic and
 * format, so two posts about the same topic do not share lines.
 *
 * These are editorial cosmetic-routine lines written for this brand. They are
 * deterministic content, not model output. They add no statistic, study,
 * diagnosis, treatment promise or testimonial. Keep claims at the level of
 * everyday routine guidance (cleanse gently, moisturise, wear sunscreen).
 *
 * Format keys must exist in the creative planner. A topic without a matching
 * angle simply falls back to the existing blueprint/copy path.
 */

export const TOPIC_ANGLES_SCHEMA = 1;

function angle(id, topicId, format, hook, body, payoff, visuals) {
  return Object.freeze({
    id,
    topicId,
    format,
    hook,
    body,
    payoff,
    visuals: Object.freeze(
      visuals.map((entry) => {
        const [visualIntent, ...searchTerms] = String(entry)
          .split("|")
          .map((part) => part.trim())
          .filter(Boolean);
        return Object.freeze({
          visualIntent,
          searchTerms: Object.freeze(searchTerms),
        });
      }),
    ),
  });
}

const ANGLES = [
  // skin barrier basics
  angle(
    "skin-barrier-tight",
    "skin-barrier",
    "myth-vs-fact",
    "Tight skin after washing is not clean skin.",
    "It can mean your cleanser took too much away.",
    "Use lukewarm water and a simple moisturiser.",
    [
      "close-up face in a mirror checking skin|mirror|close up|face",
      "hands rinsing face at the sink|water|washing|face",
      "cream applied gently to the cheek|cream|applying|face",
    ],
  ),
  angle(
    "skin-barrier-sting",
    "skin-barrier",
    "cinematic-story",
    "That stinging is a stop sign, not progress.",
    "Pause the actives and let the barrier settle.",
    "One cleanser. One moisturiser. Nothing new.",
    [
      "close face in soft daylight, no product|close up|face|skin",
      "bathroom shelf with too many products|products|bathroom|shelf",
      "calm face with a single moisturiser|moisturizer|cream|face",
    ],
  ),
  angle(
    "skin-barrier-layers",
    "skin-barrier",
    "relatable-meme",
    "Me: adds three actives before bed.",
    "My barrier: can we please just moisturise?",
    "Drop to the basics. Add one step back slowly.",
    [
      "hopeful hands applying product to face|applying|product|face",
      "close face with an uncomfortable reaction|reaction|close up|face",
      "simple cream and a calm face|moisturizer|cream|face",
    ],
  ),
  angle(
    "skin-barrier-week",
    "skin-barrier",
    "myth-vs-fact",
    "A damaged barrier does not fix in one night.",
    "Give a simple routine at least a week to settle.",
    "Change one thing, then wait before the next.",
    [
      "mirror close-up of a tired face|mirror|close up|face",
      "hands smoothing moisturiser on skin|cream|applying|skin",
      "face relaxed after a simple routine|face|moisturizer|calm",
    ],
  ),

  // gentle cleansing
  angle(
    "cleansing-hot-water",
    "gentle-cleansing",
    "myth-vs-fact",
    "Hot water does not make a cleanser work better.",
    "It can leave skin feeling tight and dry.",
    "Turn the temperature down and use your hands.",
    [
      "water running over hands at a sink|water|washing|hands",
      "close-up face being rinsed|water|face|washing",
      "gentle hands drying a face|face|calm|close up",
    ],
  ),
  angle(
    "cleansing-double",
    "gentle-cleansing",
    "cinematic-story",
    "You probably do not need a double cleanse.",
    "One gentle wash at night is often enough.",
    "If skin feels stripped, remove a step.",
    [
      "soft morning light on a bathroom sink|bathroom|water|face",
      "woman cleansing her face in a mirror|cleansing|mirror|face",
      "simple cleanser bottle on a shelf|cleanser|products|bathroom",
    ],
  ),
  angle(
    "cleansing-scrub",
    "gentle-cleansing",
    "relatable-meme",
    "Me: scrubs until my face feels spotless.",
    "My skin: that was the barrier, actually.",
    "Skip the scrub. Use a soft cleanser instead.",
    [
      "hands scrubbing face over a sink|scrubbing|washing|face",
      "close face with a dry, tight look|close up|face|skin",
      "creamy cleanser and calm hands|cleansing|cream|face",
    ],
  ),
  angle(
    "cleansing-night",
    "gentle-cleansing",
    "myth-vs-fact",
    "More washing does not mean cleaner skin.",
    "Cleansing twice a day is plenty for most people.",
    "Keep mornings simple and cleanse gently at night.",
    [
      "bathroom sink in the morning|bathroom|water|washing",
      "hands pouring cleanser into a palm|cleansing|product|hands",
      "calm face after an evening wash|face|cleansing|mirror",
    ],
  ),

  // daily sunscreen
  angle(
    "sunscreen-amount",
    "daily-sunscreen",
    "myth-vs-fact",
    "A quick swipe of sunscreen is not enough.",
    "An even, full layer covers more than a dab.",
    "Cover your face, neck, and ears every morning.",
    [
      "woman applying sunscreen to her face|sunscreen|face|applying",
      "hands smoothing cream over cheeks|cream|applying|face",
      "sunlit face outdoors|sun|face|outdoors",
    ],
  ),
  angle(
    "sunscreen-reapply",
    "daily-sunscreen",
    "myth-vs-fact",
    "Sunscreen does not last all day on your skin.",
    "Reapply it if you stay in the sun.",
    "Keep it near you so you remember.",
    [
      "sunscreen bottle in a bag|sunscreen|product|hands",
      "woman applying cream outdoors|applying|sunscreen|sun",
      "bright sunny sky and face|sun|face|outdoors",
    ],
  ),
  angle(
    "sunscreen-cloudy",
    "daily-sunscreen",
    "cinematic-story",
    "Clouds do not block the light that tans skin.",
    "Daily sunscreen still matters on grey days.",
    "Make it the last step of your morning routine.",
    [
      "soft cloudy sky over a face|face|sun|close up",
      "woman at a window applying cream|applying|face|cream",
      "calm morning routine at a sink|bathroom|face|mirror",
    ],
  ),
  angle(
    "sunscreen-makeup",
    "daily-sunscreen",
    "relatable-meme",
    "SPF in your foundation: nice bonus.",
    "It is not a full sunscreen layer.",
    "Use a separate sunscreen first, then makeup.",
    [
      "makeup products on a table|product|face|bathroom",
      "close-up face applying lotion|applying|face|cream",
      "sunlit face with a calm smile|face|sun|outdoors",
    ],
  ),

  // skin hydration
  angle(
    "hydration-damp",
    "hydration",
    "myth-vs-fact",
    "Moisturiser works better on damp skin.",
    "Apply it right after cleansing, while skin is still wet.",
    "Then layer your sunscreen over the top.",
    [
      "face with water droplets after washing|water|face|washing",
      "cream smoothed over damp cheeks|cream|applying|face",
      "sunscreen bottle beside a mirror|sunscreen|mirror|product",
    ],
  ),
  angle(
    "hydration-drink",
    "hydration",
    "myth-vs-fact",
    "Drinking water alone will not fix dry skin.",
    "Moisturiser helps your skin hold water in.",
    "Cleanse gently, then seal in moisture.",
    [
      "glass of water beside a sink|water|bathroom|face",
      "hands pressing moisturiser into skin|moisturizer|applying|face",
      "soft face after a simple routine|face|calm|close up",
    ],
  ),
  angle(
    "hydration-plump",
    "hydration",
    "cinematic-story",
    "Skin can feel tight even when it looks fine.",
    "That tightness is a sign to add moisture.",
    "Keep the routine simple and consistent.",
    [
      "quiet close-up of a face in soft light|close up|face|skin",
      "hands touching a dry cheek|face|skin|applying",
      "moisturiser jar and calm face|moisturizer|cream|face",
    ],
  ),
  angle(
    "hydration-mist",
    "hydration",
    "relatable-meme",
    "Me: sprays face mist all day.",
    "My skin: still needs a moisturiser.",
    "Mist, then moisturise to lock it in.",
    [
      "woman spraying face mist|face|water|skincare",
      "close face with a dry expression|close up|face|reaction",
      "cream applied to damp skin|cream|applying|face",
    ],
  ),

  // common skincare myths
  angle(
    "myths-tingle",
    "skincare-myths",
    "myth-vs-fact",
    "Tingling does not mean a product is working.",
    "It often means your skin is irritated.",
    "If it stings, stop adding and moisturise.",
    [
      "close-up face with a wary reaction|reaction|face|close up",
      "hands holding too many product bottles|products|hands|skincare",
      "calm face with a simple moisturiser|moisturizer|face|cream",
    ],
  ),
  angle(
    "myths-more",
    "skincare-myths",
    "cinematic-story",
    "More steps do not make a better routine.",
    "The same simple steps, used well, do more.",
    "Pick three steps you can actually repeat.",
    [
      "crowded bathroom shelf of skincare|products|shelf|bathroom",
      "hands choosing one bottle|product|skincare|hands",
      "simple cleanser, cream, and calm face|face|moisturizer|calm",
    ],
  ),
  angle(
    "myths-natural",
    "skincare-myths",
    "relatable-meme",
    "Me: sees natural on the label and relaxes.",
    "My skin: reminds me to patch test first.",
    "Test anything new on a small area first.",
    [
      "woman reading a product label|product|skincare|hands",
      "close face with a skeptical look|reaction|face|close up",
      "simple cream beside a mirror|mirror|cream|face",
    ],
  ),
  angle(
    "myths-new",
    "skincare-myths",
    "myth-vs-fact",
    "A new product does not need to be used daily.",
    "Start slowly and watch how your skin responds.",
    "If it feels wrong, pause it and keep the basics.",
    [
      "new serum bottle on a clean shelf|product|skincare|shelf",
      "hands applying a small amount of cream|cream|applying|face",
      "face checking the mirror|mirror|face|close up",
    ],
  ),

  // routine consistency
  angle(
    "consistency-simple",
    "routine-consistency",
    "myth-vs-fact",
    "A routine you skip does not help your skin.",
    "Keep it short enough to finish every night.",
    "Simple steps, done often, beat a long plan.",
    [
      "bathroom sink at night|bathroom|face|mirror",
      "hands cleansing quickly and gently|cleansing|face|water",
      "calm face after a short routine|face|calm|moisturizer",
    ],
  ),
  angle(
    "consistency-one",
    "routine-consistency",
    "cinematic-story",
    "The best routine is the one you can repeat.",
    "Fewer products make the habit easier to keep.",
    "Start with a simple evening routine tonight.",
    [
      "quiet evening light on a face|face|close up|mirror",
      "simple bottle and towel on a shelf|products|bathroom|shelf",
      "hands with a moisturiser, calm face|moisturizer|face|cream",
    ],
  ),
  angle(
    "consistency-night",
    "routine-consistency",
    "relatable-meme",
    "Me: ten-step routine every night.",
    "Also me: asleep before step three.",
    "Cut it to three steps you can finish.",
    [
      "many bottles lined up in a bathroom|products|bathroom|shelf",
      "woman yawning while holding a serum|face|reaction|skincare",
      "two simple products and a mirror|mirror|face|moisturizer",
    ],
  ),
  angle(
    "consistency-change",
    "routine-consistency",
    "myth-vs-fact",
    "Changing products every week hides the result.",
    "Stay with one routine long enough to notice.",
    "Track changes in the same light each week.",
    [
      "mirror selfie with a calm face|mirror|face|close up",
      "hands putting a product back on the shelf|products|shelf|bathroom",
      "woman checking her face in daylight|face|mirror|skin",
    ],
  ),

  // tracking visible skin changes
  angle(
    "track-light",
    "track-changes",
    "myth-vs-fact",
    "Your skin can look different in different light.",
    "Take your progress photo in the same spot.",
    "Same light, same angle, once a week.",
    [
      "woman taking a mirror photo|mirror|face|close up",
      "face by a window in daylight|face|skin|close up",
      "phone camera pointed at a mirror|mirror|face|close up",
    ],
  ),
  angle(
    "track-photo",
    "track-changes",
    "cinematic-story",
    "The mirror forgets what your skin looked like.",
    "A simple weekly photo shows the slow changes.",
    "Keep the routine steady between photos.",
    [
      "close-up of skin in natural light|skin|close up|face",
      "hands holding a phone for a face photo|face|mirror|close up",
      "calm face in the evening|face|calm|skin",
    ],
  ),
  angle(
    "track-slow",
    "track-changes",
    "myth-vs-fact",
    "Visible skin changes usually take weeks.",
    "One photo a week shows progress better than daily.",
    "Judge the routine after a month, not a day.",
    [
      "face checking a mirror with patience|mirror|face|close up",
      "woman comparing a photo on her phone|face|skin|close up",
      "simple skincare on a shelf|products|skincare|shelf",
    ],
  ),
  angle(
    "track-app",
    "track-changes",
    "relatable-meme",
    "Me: checks the mirror every hour.",
    "My weekly photo: the real truth.",
    "Track it weekly and change one step at a time.",
    [
      "woman looking closely in a mirror|mirror|face|close up",
      "phone showing a face check|face|skin|zoom",
      "calm face with a simple cream|face|moisturizer|calm",
    ],
  ),

  // simple ingredient basics
  angle(
    "ingredients-label",
    "ingredient-basics",
    "myth-vs-fact",
    "You do not need to know every ingredient name.",
    "Start by reading what each product is for.",
    "One cleanser, one moisturiser, one sunscreen.",
    [
      "woman reading the back of a bottle|product|skincare|hands",
      "three simple bottles on a shelf|products|shelf|skincare",
      "calm face with a moisturiser|face|moisturizer|cream",
    ],
  ),
  angle(
    "ingredients-active",
    "ingredient-basics",
    "cinematic-story",
    "Two strong actives are not better than one.",
    "Adding both can make irritation more likely.",
    "Introduce one, wait, then decide.",
    [
      "two serum bottles side by side|products|skincare|shelf",
      "hands applying serum to a cheek|serum|applying|face",
      "simple cleanser and calm face|face|cleansing|calm",
    ],
  ),
  angle(
    "ingredients-new",
    "ingredient-basics",
    "myth-vs-fact",
    "Expensive does not mean better for your skin.",
    "A simple formula that suits you does the job.",
    "Check the label, not the price.",
    [
      "simple cream bottle on a table|product|cream|shelf",
      "woman checking a product label|product|skincare|hands",
      "face with a calm, simple routine|face|moisturizer|calm",
    ],
  ),
  angle(
    "ingredients-mix",
    "ingredient-basics",
    "relatable-meme",
    "Me: layers five serums at once.",
    "My skin: please pick one.",
    "Use one active at a time and keep notes.",
    [
      "many serum droppers in a bathroom|serum|products|bathroom",
      "close face with a confused look|reaction|face|close up",
      "single serum and calm hands|serum|dropper|face",
    ],
  ),

  // a simple three step routine
  angle(
    "three-cleanse",
    "three-step-routine",
    "myth-vs-fact",
    "A three step routine is enough for most days.",
    "Cleanse gently, moisturise, then sunscreen.",
    "At night, swap sunscreen for a gentle moisturiser.",
    [
      "hands cleansing at a sink|cleansing|water|face",
      "cream smoothed onto a cheek|cream|applying|face",
      "sunscreen beside a mirror|sunscreen|mirror|product",
    ],
  ),
  angle(
    "three-morning",
    "three-step-routine",
    "cinematic-story",
    "Morning skincare does not need to be long.",
    "Rinse, moisturise, and wear sunscreen.",
    "Three simple steps you can keep doing.",
    [
      "bright morning bathroom mirror|bathroom|mirror|face",
      "hands applying moisturiser in daylight|cream|applying|face",
      "woman walking outside in sunlight|sun|face|outdoors",
    ],
  ),
  angle(
    "three-night",
    "three-step-routine",
    "myth-vs-fact",
    "Evening routine: cleanse and moisturise.",
    "Add one active only when your skin is ready.",
    "Repeat it until it feels boring.",
    [
      "evening bathroom sink in soft light|bathroom|face|mirror",
      "simple cleanser and cream|cleansing|moisturizer|product",
      "calm face after a simple routine|face|calm|moisturizer",
    ],
  ),
  angle(
    "three-meme",
    "three-step-routine",
    "relatable-meme",
    "Me: buys seven products for three steps.",
    "My routine: cleanse, moisturise, sunscreen.",
    "Keep the three steps. Skip the extra shelf.",
    [
      "crowded shelf of skincare products|products|shelf|bathroom",
      "woman looking at her reflection|mirror|face|reaction",
      "clean sink with three simple products|bathroom|products|face",
    ],
  ),

  // retinol for beginners
  angle(
    "retinol-start",
    "retinol-beginners",
    "myth-vs-fact",
    "Retinol works best when you start slowly.",
    "Use a small amount, once or twice a week.",
    "Moisturise after to keep skin comfortable.",
    [
      "serum bottle held near a face|serum|skincare|hands",
      "small drop of cream on a palm|cream|applying|hands",
      "face with a calm moisturiser finish|face|moisturizer|calm",
    ],
  ),
  angle(
    "retinol-night",
    "retinol-beginners",
    "cinematic-story",
    "Retinol belongs in your evening routine.",
    "Start with one night, then let skin rest.",
    "Wear sunscreen every morning while using it.",
    [
      "evening mirror in soft light|mirror|face|skin",
      "hands placing a serum bottle on a shelf|serum|products|shelf",
      "sunlit face applying sunscreen|sunscreen|face|sun",
    ],
  ),
  angle(
    "retinol-tingle",
    "retinol-beginners",
    "myth-vs-fact",
    "Retinol should not make your face burn.",
    "A little warmth can happen, but stinging is a stop sign.",
    "Stop and moisturise if it keeps stinging.",
    [
      "close-up face with a careful look|close up|face|reaction",
      "hands applying a tiny amount of cream|cream|applying|face",
      "calm face with a simple moisturiser|moisturizer|face|calm",
    ],
  ),
  angle(
    "retinol-meme",
    "retinol-beginners",
    "relatable-meme",
    "Me: uses retinol every night straight away.",
    "My skin: was not consulted.",
    "Start slower. Two nights a week is plenty.",
    [
      "woman holding a serum bottle confidently|serum|product|face",
      "close face with a wide-eyed reaction|reaction|close up|face",
      "simple moisturiser and calm face|moisturizer|cream|face",
    ],
  ),

  // common sunscreen mistakes
  angle(
    "spf-missed",
    "spf-mistakes",
    "myth-vs-fact",
    "Most people miss spots when applying sunscreen.",
    "Check your hairline, ears, neck, and eyelids.",
    "Cover those spots before you leave home.",
    [
      "woman applying sunscreen near her hairline|sunscreen|face|applying",
      "close-up of face and ears in sunlight|sun|face|close up",
      "hands smoothing cream on the neck|cream|applying|skin",
    ],
  ),
  angle(
    "spf-reapply",
    "spf-mistakes",
    "myth-vs-fact",
    "Sunscreen does not stay strong all day.",
    "Reapply it when you are outside for long.",
    "Set a reminder so you do not forget.",
    [
      "sunscreen bottle in a handbag|sunscreen|product|hands",
      "woman outdoors applying sunscreen|applying|sunscreen|sun",
      "phone reminder beside a sunscreen bottle|sunscreen|product|hands",
    ],
  ),
  angle(
    "spf-lips",
    "spf-mistakes",
    "cinematic-story",
    "The sun reaches more than your cheeks.",
    "Do not forget your neck and the backs of your hands.",
    "Make sunscreen the last step every morning.",
    [
      "sunlight on a face and neck|sun|face|skin",
      "hands held out in warm light|skin|hands|sun",
      "calm morning routine with sunscreen|sunscreen|face|mirror",
    ],
  ),
  angle(
    "spf-meme",
    "spf-mistakes",
    "relatable-meme",
    "Me: wears sunscreen only on sunny days.",
    "Clouds: allow us to introduce ourselves.",
    "Wear it daily and reapply when outside.",
    [
      "bright sun and a smiling face|sun|face|outdoors",
      "grey cloudy sky above a woman|face|outdoors|sun",
      "sunscreen bottle on a table|sunscreen|product|hands",
    ],
  ),

  // what niacinamide does for skin
  angle(
    "niacinamide-simple",
    "niacinamide-basics",
    "myth-vs-fact",
    "Niacinamide is not a magic fix.",
    "It is a support ingredient, best in a simple routine.",
    "Try one product, then wait before adding more.",
    [
      "serum bottle on a shelf|serum|products|shelf",
      "dropper with serum near a cheek|serum|dropper|face",
      "calm face with a moisturiser|face|moisturizer|calm",
    ],
  ),
  angle(
    "niacinamide-strong",
    "niacinamide-basics",
    "myth-vs-fact",
    "A higher percentage is not always better.",
    "A gentle formula may suit your skin better.",
    "Start low and watch how your skin feels.",
    [
      "two serum bottles on a table|serum|products|shelf",
      "hands holding a small serum bottle|serum|hands|skincare",
      "calm face after applying serum|face|serum|calm",
    ],
  ),
  angle(
    "niacinamide-meme",
    "niacinamide-basics",
    "relatable-meme",
    "Me: buys every niacinamide serum online.",
    "My skin: one bottle was enough.",
    "One serum. One routine. Give it time.",
    [
      "woman holding several serum bottles|serum|product|hands",
      "close face with a sheepish look|reaction|face|close up",
      "single serum bottle beside a mirror|serum|mirror|face",
    ],
  ),
  angle(
    "niacinamide-mix",
    "niacinamide-basics",
    "cinematic-story",
    "New ingredients work best one at a time.",
    "Let your skin adjust before adding another.",
    "Keep the cleanser and moisturiser steady.",
    [
      "single serum bottle in soft light|serum|skincare|product",
      "hands applying serum gently|serum|applying|face",
      "calm face and simple cleanser|face|cleansing|calm",
    ],
  ),

  // a simple routine for dark spots
  angle(
    "spots-sun",
    "dark-spots-routine",
    "myth-vs-fact",
    "Daily sunscreen helps dark spots fade.",
    "Sun exposure keeps them from fading as fast.",
    "Cleanse, moisturise, and wear sunscreen daily.",
    [
      "woman applying sunscreen in sunlight|sunscreen|face|applying",
      "sunlit face with a calm look|face|sun|outdoors",
      "moisturiser beside a mirror|moisturizer|mirror|product",
    ],
  ),
  angle(
    "spots-slow",
    "dark-spots-routine",
    "cinematic-story",
    "Dark spots do not fade overnight.",
    "Consistency matters more than adding more products.",
    "Keep the routine steady and take weekly photos.",
    [
      "close-up face in daylight|face|skin|close up",
      "hands smoothing moisturiser on a cheek|cream|applying|face",
      "woman taking a progress photo|face|mirror|skin",
    ],
  ),
  angle(
    "spots-serums",
    "dark-spots-routine",
    "myth-vs-fact",
    "More serums do not make dark spots vanish.",
    "A simple routine used daily does more.",
    "Change one product at a time and be patient.",
    [
      "three serum bottles on a shelf|serum|products|shelf",
      "single serum and calm face|serum|face|calm",
      "simple cleanser and moisturiser|cleanser|moisturizer|product",
    ],
  ),
  angle(
    "spots-meme",
    "dark-spots-routine",
    "relatable-meme",
    "Me: buys a new dark spot serum every week.",
    "My dark spots: we are still here.",
    "Stick to one routine and stay consistent.",
    [
      "woman holding a new serum bottle|serum|product|face",
      "close face with a flat expression|reaction|face|close up",
      "simple mirror and moisturiser|mirror|moisturizer|face",
    ],
  ),

  // skin cycling for a clear routine
  angle(
    "cycling-what",
    "skin-cycling",
    "myth-vs-fact",
    "Skin cycling is just a simple schedule.",
    "Active nights mixed with recovery nights.",
    "Keep recovery nights boring: cleanse and moisturise.",
    [
      "simple cleanser and moisturiser on a shelf|products|bathroom|shelf",
      "woman cleansing her face at night|cleansing|face|bathroom",
      "calm face with a moisturiser|moisturizer|face|calm",
    ],
  ),
  angle(
    "cycling-start",
    "skin-cycling",
    "cinematic-story",
    "Your skin needs quiet nights too.",
    "Alternate active nights with simple recovery nights.",
    "Watch how skin feels before adding more.",
    [
      "evening mirror with soft light|mirror|face|skin",
      "serum bottle set aside on a shelf|serum|products|shelf",
      "calm face and simple cream|face|moisturizer|calm",
    ],
  ),
  angle(
    "cycling-order",
    "skin-cycling",
    "myth-vs-fact",
    "Skin cycling fails if every night is an active night.",
    "Give skin a night off between strong treatments.",
    "Start with two recovery nights a week.",
    [
      "bathroom shelf with active products|products|skincare|shelf",
      "hands putting one product back|product|hands|skincare",
      "woman resting with a simple cream|face|moisturizer|calm",
    ],
  ),
  angle(
    "cycling-meme",
    "skin-cycling",
    "relatable-meme",
    "Me: skin cycling means active every night.",
    "My barrier: that is just not the plan.",
    "Schedule the rest nights and keep them simple.",
    [
      "woman holding an active serum confidently|serum|product|face",
      "close face with an uncomfortable look|reaction|face|close up",
      "simple cleanser and calm face|cleansing|face|calm",
    ],
  ),

  // a realistic glass skin routine
  angle(
    "glass-real",
    "glass-skin-routine",
    "myth-vs-fact",
    "Glass skin is a look, not a quick fix.",
    "It comes from gentle care and consistent hydration.",
    "Cleanse, moisturise, and protect every day.",
    [
      "close-up of dewy skin in soft light|skin|face|close up",
      "hands applying moisturiser to a cheek|cream|applying|face",
      "woman applying sunscreen at a mirror|sunscreen|face|mirror",
    ],
  ),
  angle(
    "glass-layers",
    "glass-skin-routine",
    "myth-vs-fact",
    "You do not need ten layers for glass skin.",
    "Damp skin plus moisturiser can look smooth.",
    "Add sunscreen in the morning and keep it simple.",
    [
      "many serum bottles on a shelf|products|serum|shelf",
      "hands smoothing cream on damp skin|cream|applying|face",
      "calm face with sunscreen|sunscreen|face|calm",
    ],
  ),
  angle(
    "glass-meme",
    "glass-skin-routine",
    "relatable-meme",
    "Me: eight serums for glass skin.",
    "My skin: just give me some moisturiser.",
    "Keep the routine simple and repeat it daily.",
    [
      "woman surrounded by serum bottles|products|serum|face",
      "close face with a tired expression|reaction|face|close up",
      "simple moisturiser and calm face|moisturizer|face|calm",
    ],
  ),
  angle(
    "glass-time",
    "glass-skin-routine",
    "cinematic-story",
    "Real glass skin starts with a calm routine.",
    "Hydrate, protect, and stop chasing every step.",
    "Take a weekly photo and follow your own progress.",
    [
      "soft daylight on a calm face|face|close up|skin",
      "hands layering cream gently|cream|applying|face",
      "woman taking a mirror photo|mirror|face|skin",
    ],
  ),

  // skincare after exercise
  angle(
    "exercise-sweat",
    "after-exercise",
    "myth-vs-fact",
    "Sweat left on skin can feel irritating.",
    "Cleanse gently soon after your workout.",
    "Use lukewarm water and a soft cleanser.",
    [
      "woman wiping her face after a workout|face|water|skincare",
      "hands rinsing face at a sink|washing|water|face",
      "calm face with a gentle cleanser|cleansing|face|calm",
    ],
  ),
  angle(
    "exercise-less",
    "after-exercise",
    "cinematic-story",
    "Your skin after a workout needs less, not more.",
    "Skip the scrub and reach for a gentle cleanser.",
    "Cleanse, moisturise, then sunscreen.",
    [
      "bathroom sink after exercise|bathroom|water|face",
      "hands with a soft cleanser|cleansing|product|hands",
      "woman applying moisturiser calmly|moisturizer|face|applying",
    ],
  ),
  angle(
    "exercise-towel",
    "after-exercise",
    "relatable-meme",
    "Me: wipes my face with the gym towel.",
    "My skin: please use a clean one.",
    "Keep a gentle cleanser and moisturiser handy.",
    [
      "woman holding a towel near her face|face|reaction|close up",
      "clean towel and bottle on a bench|products|bathroom|skincare",
      "calm face after washing|face|water|calm",
    ],
  ),
  angle(
    "exercise-enough",
    "after-exercise",
    "myth-vs-fact",
    "One gentle cleanse after exercise is enough.",
    "Do not scrub to make up for sweat.",
    "Cleanse, moisturise, and move on.",
    [
      "woman cleansing her face gently|cleansing|face|water",
      "hands applying moisturiser|cream|applying|face",
      "simple bottle and calm face|face|moisturizer|calm",
    ],
  ),

  // winter skin dryness
  angle(
    "winter-air",
    "winter-skin",
    "myth-vs-fact",
    "Cold air and indoor heating can dry your skin.",
    "Use a thicker moisturiser when skin feels tight.",
    "Keep cleansing gentle and lukewarm.",
    [
      "woman by a window in cool light|face|close up|skin",
      "hands applying a rich cream|cream|applying|face",
      "calm face with a moisturiser|moisturizer|face|calm",
    ],
  ),
  angle(
    "winter-damp",
    "winter-skin",
    "cinematic-story",
    "Winter air pulls moisture from your skin.",
    "Layer moisturiser while skin is still damp.",
    "Add protection before you go outside.",
    [
      "close-up face in winter daylight|face|skin|close up",
      "hands smoothing cream on damp skin|cream|applying|face",
      "woman outdoors in a warm coat|face|outdoors|sun",
    ],
  ),
  angle(
    "winter-heat",
    "winter-skin",
    "relatable-meme",
    "Me: turns the heating up to max.",
    "My skin: feels like sandpaper.",
    "Moisturise damp skin after every cleanse.",
    [
      "woman sitting near a heater|face|reaction|close up",
      "close face with a dry look|face|skin|close up",
      "hands applying moisturiser to a cheek|moisturizer|applying|face",
    ],
  ),
  angle(
    "winter-sun",
    "winter-skin",
    "myth-vs-fact",
    "You still need sunscreen in winter.",
    "Cold weather does not block strong sun.",
    "Wear sunscreen on bright days all year.",
    [
      "bright winter sun on a face|sun|face|outdoors",
      "woman applying sunscreen before going out|sunscreen|applying|face",
      "sunlit street in winter|sun|outdoors|face",
    ],
  ),

  // moisturiser for oily skin
  angle(
    "oily-still",
    "oily-skin-moisturiser",
    "myth-vs-fact",
    "Oily skin still needs moisturiser.",
    "Skipping it can leave skin feeling tight.",
    "Pick a light, simple gel or lotion.",
    [
      "close face with a shine in daylight|face|skin|close up",
      "hands applying a light cream|cream|applying|face",
      "simple moisturiser bottle on a shelf|moisturizer|products|shelf",
    ],
  ),
  angle(
    "oily-light",
    "oily-skin-moisturiser",
    "cinematic-story",
    "Shiny skin is not a reason to skip care.",
    "A light moisturiser keeps skin comfortable.",
    "Cleanse gently and moisturise every day.",
    [
      "mirror reflection of a calm face|mirror|face|skin",
      "light lotion poured into a hand|cream|applying|hands",
      "calm face after a simple routine|face|moisturizer|calm",
    ],
  ),
  angle(
    "oily-lunch",
    "oily-skin-moisturiser",
    "relatable-meme",
    "Me: skips moisturiser because skin feels oily.",
    "My skin: tight by lunchtime.",
    "Use a light moisturiser and keep it simple.",
    [
      "woman touching her shiny forehead|face|reaction|close up",
      "close face with a flat look|face|close up|reaction",
      "light cream and calm hands|cream|moisturizer|face",
    ],
  ),
  angle(
    "oily-morning",
    "oily-skin-moisturiser",
    "myth-vs-fact",
    "You do not need a heavy cream in the morning.",
    "A light formula can sit well under sunscreen.",
    "Test one product for a week before changing.",
    [
      "bathroom shelf with a light lotion|products|bathroom|shelf",
      "hands applying lotion under sunscreen|sunscreen|applying|face",
      "bright mirror and calm face|mirror|face|calm",
    ],
  ),
];

export const TOPIC_ANGLES = Object.freeze(ANGLES);

const BY_TOPIC = new Map();
for (const entry of ANGLES) {
  const list = BY_TOPIC.get(entry.topicId) ?? [];
  list.push(entry);
  BY_TOPIC.set(entry.topicId, list);
}

/** All angles for a topic id. */
export function anglesForTopic(topicId) {
  return BY_TOPIC.get(String(topicId ?? "")) ?? [];
}

/** True when an id has a curated angle bank. */
export function hasAnglesForTopic(topicId) {
  return anglesForTopic(topicId).length > 0;
}

/**
 * Picks the least recently used angle for a topic. Unused angles come first;
 * among unused angles the requested format is preferred, then the rest.
 * Once every angle has run, the oldest one returns, so a topic cycles all of
 * its scripts and formats instead of repeating one.
 *
 * The chosen angle carries its own format. Callers should use `angle.format`
 * so the labels and typography match the lines.
 *
 * @param {object} input
 * @param {string} input.topicId
 * @param {string} [input.format]       preferred format for an unused angle
 * @param {string[]} [input.recentIds]  most recent first
 */
export function pickAngle({ topicId, format = null, recentIds = [] } = {}) {
  const all = anglesForTopic(topicId);
  if (all.length === 0) return null;

  const recent = recentIds.filter(Boolean);
  // recentIds is most-recent-first, so a low index means the angle ran just
  // now. Unused angles rank best. Among used angles, an older one beats a
  // newer one. Finer ties fall to the preferred format and then the id.
  const recency = (entry) => {
    const index = recent.indexOf(entry.id);
    return index === -1 ? -Infinity : -index;
  };
  const formatRank = (entry) => (format && entry.format === format ? 0 : 1);

  return [...all].sort(
    (a, b) =>
      recency(a) - recency(b) ||
      formatRank(a) - formatRank(b) ||
      a.format.localeCompare(b.format) ||
      a.id.localeCompare(b.id),
  )[0] ?? null;
}
