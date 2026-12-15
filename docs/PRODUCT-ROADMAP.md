# Social AI Studio — Product Roadmap and Creative Specification

> **Status:** planning document. Everything in this document is a requirement
> for upcoming creative-engine phases (Phase 5.3 and Phase 6), **not a claim of
> current capability**. Phase 5 currently produces deterministic template copy,
> a single silent 9:16 render and a fail-closed review package. None of the
> premium visual, sound, trend-audio, first-party-demo or creative-variety
> capabilities below are implemented or tested yet.

This document is the permanent product reference for the creative engine. It
sets the quality bar and the legal/cost limits that future phases must satisfy.

---

## 1. Premium TikTok and Instagram visual identity

Generated videos must look professionally edited and platform-native, not like
assembled templates.

Required capabilities:

- Large, bold, expressive typography.
- Strong white/yellow text combinations where suitable.
- Multiple complementary font styles and weights.
- Dynamic text placement, emphasis and animation.
- Carefully timed text entrances and exits.
- Clean hierarchy, readable captions and safe margins.
- Cinematic, modern and visually interesting composition.
- Appropriate visual effects, transitions and motion.
- No cheap generic templates or repetitive layouts.

Typography must support the story. It must not overwhelm or obscure the
footage, and captions must remain readable inside each platform's safe area.

## 2. Professional sound design

Sound is part of the creative direction, not an afterthought. The system should
select, place and synchronize:

- background music;
- impact sounds;
- whooshes and transitions;
- UI interaction sounds;
- ambient sound;
- subtle emphasis effects;
- voiceovers where appropriate;
- silence or reduced music where a scene benefits from it.

Music, sound effects, dialogue and visual events must be synchronized on the
editing timeline. Audio levels must be deliberate and checked; clipping,
mismatched loudness and unsynchronized cues are defects, not preferences.

## 3. Current platform sounds and trends

The engine must research current TikTok and Instagram audio trends and identify
suitable sounds for each content concept.

It must distinguish between:

- commercially usable music;
- platform-specific licensed audio;
- public-domain or otherwise appropriately licensed audio;
- sounds that cannot legally or technically be reused outside their original
  platform.

Rules:

- Never download and redistribute copyrighted trending sounds without
  permission.
- Investigate official platform music libraries, their usage restrictions and
  what is technically possible through official integrations.
- Match audio to the content's mood, audience, pacing and platform; popularity
  alone is not a selection criterion.
- Record the licence basis and source for every audio asset used.
- If a sound is platform-restricted, either use it only through an authorised
  platform integration or do not use it in a cross-platform render.

## 4. First-party product demonstration footage

The owner has a real ClearSkin AI demonstration video showing:

- a face being scanned;
- skin analysis results;
- a skincare routine being planned.

The creative engine must accept this as a first-party brand asset.

It must:

- understand the content of the demonstration;
- identify useful sections;
- select suitable moments for different campaign stories;
- integrate the real product demonstration naturally;
- preserve genuine app screens and functionality;
- avoid distorting, inventing or misrepresenting app capabilities;
- use the footage selectively rather than inserting it into every video.

The demonstration is a storytelling asset, not an advertisement pasted onto
unrelated footage. First-party footage and third-party stock must be clearly
distinguished in provenance and in the review package.

## 5. Creative variety and intelligence

The engine must support a broad creative vocabulary:

- educational storytelling;
- product demonstrations;
- cinematic short-form videos;
- relatable situations;
- memes and humour;
- reaction formats;
- truthful before-and-after storytelling;
- trend-responsive content;
- problem/solution narratives;
- strong hooks and curiosity-driven openings.

The format must be chosen from the campaign objective, audience and platform.
The engine must avoid repeating the same hook, sequence, typography layout,
music choice or editing structure across every output. Variety is measured
across a campaign and across successive campaigns, not only within one video.

## 6. Quality standard

A generated video must be evaluated for:

- story coherence;
- hook strength;
- visual variety;
- natural footage motion;
- pacing;
- typography quality;
- audio synchronization;
- sound quality;
- brand integration;
- platform suitability;
- repetition;
- technical rendering quality.

A technically successful MP4 is not automatically a good social-media video.
Quality review must produce inspectable findings and must fail closed where a
defect would embarrass the brand. Technical checks alone cannot mark creative
quality as passed.

## 7. Cost and implementation constraints

The product remains subject to the owner's **$0 requirement**.

- Research open-source tools, commercially usable assets and genuinely free
  options before implementation.
- Verify licences, quotas and restrictions; do not assume an asset is free
  because it is discoverable.
- Do not introduce paid subscriptions, hidden billing or unapproved cloud costs.
- Do not use the owner's personal voice and do not require the owner to record
  footage.
- Do not claim a capability is complete until it has been implemented and
  tested end to end.
- Keep generated media and provenance auditable; every asset must carry its
  licence source, creator and platform restrictions where known.

---

## 8. Phase 5.3 / Phase 6 delivery expectations

Future phases should be structured so that each of these is separately
reviewable and testable:

1. **Creative direction layer** — format selection, hook generation, beat
   structure, typography/motion plan, variety constraints.
2. **Audio direction layer** — music/sfx/voiceover plan, timeline cues,
   licensed-source registry, platform-restriction metadata.
3. **First-party asset layer** — demo-footage ingestion, section detection,
   story-fit selection and truthful app-screen preservation.
4. **Quality evaluation layer** — creative scoring plus technical checks, with
   explicit failures and human-review artifacts.
5. **Cost/licence guardrails** — zero-cost enforcement, licence verification,
   quota accounting and no silent paid activation.

Each layer must document what is real, what is deterministic, what is licensed
and what remains unimplemented. Marketing or status text must not describe a
planned capability as delivered.

---

## 9. Non-negotiable boundaries

- No paid APIs or hidden billing.
- No fabricated trends, analytics, product behaviour or app capabilities.
- No unlicensed redistribution of platform-restricted or copyrighted audio.
- No distortion of genuine product screens or results.
- No publishing or scheduling without explicit human approval.
- No claim of creative quality based only on a successful render.
- Preserve provenance for every first-party and third-party asset.
