# Phase 4 architecture

Goal: turn the working preview pipeline into a repeatable, multi-brand content
production engine without rewriting the parts that already work.

## Module map

```
config/brands/<brand>.json           brand identity, typography, copy, audio, policy
config/brands/brand.schema.json      JSON Schema for brand profiles

apps/renderer/src/
  render-video.mjs                   production renderer (FFmpeg) — still the source of truth
  lib/platform-specs.mjs             aspect presets + per-platform safe zones
  lib/caption-layout.mjs             wrapping, block placement, face avoidance
  lib/audio-plan.mjs                 music / SFX / voiceover / ducking / loudness graph
  lib/brand.mjs                      brand loading, defaults, validation
  lib/*.test.mjs                     unit tests

services/content-engine/src/
  media-pipeline.mjs                 orchestrator (stages 0–9)
  acquire-media.mjs                  Pexels search + resilient download
  media-library.mjs                  persistent, deduplicated local library
  face-zones.py                      face boxes for caption avoidance
  creative.mjs                       opportunity scoring, concepts, A/B variants
  trend-sources.mjs                  keyless trend adapters with retry
  publishing-gate.mjs                eight independent publishing gates
```

## Pipeline

| Stage | What it does | Failure behaviour |
| --- | --- | --- |
| 0 | Restore clips from the persistent library | Optional; cold cache continues |
| 1 | Search Pexels + download | Per-query isolation, per-download retry, hard 60 MB cap |
| 2 | Catalogue | Fatal (no catalogue → no selection) |
| 3 | Technical quality inspection | Per-asset marks, not fatal |
| 4 | Re-catalogue with quality | Fatal only if catalogue broken |
| 5 | Motion analysis (OpenCV) | Per-clip results |
| 6 | Motion-aware selection (max 3) | Explicit minimum of 3 clips before render |
| 7 | Sync selected media to renderer | Fatal |
| 8 | FFmpeg render | Fatal on FFmpeg error |
| 9 | Index new clips into the library | Optional |

Failure policy: a single bad search, download or clip must degrade the run, not
abort it. The render still requires three technically sound, motion-analysed,
vertical clips because a two-clip reel is not the product.

## Brand profiles

A brand profile contains:

- `id`, `name`, `outputStem`, `defaultPlatform`, `defaultAspect`
- `typography` (size, line height, max lines, colours, shadow, border, scrim,
  block margin, `verticalAnchor`, optional `safeAreaOverride`)
- `scenes[]` (duration, eyebrow, headline)
- `endCard` (title, tagline, label, CTA, background, optional duration)
- `audio` (music/SFX/voiceover + ducking/loudness)
- `copy` (hashtags, disclaimer) and `voice` (tone, avoid-list)
- `publishing` (which reviews are required; `approved` stays false)

Adding a brand is a data change: copy the JSON, change copy/typography/logo
override, render with `--brand <id>`. The logo can be supplied per brand with
`SOCIAL_AI_STUDIO_BRAND_LOGO`. ClearSkin AI is the first profile, not a special
case in code.

## Creative flow

```
trend adapters ──► topics ──► scoreOpportunity ──► selected topic
                                                   │
brand profile ─────────────────────────────────────┼──► buildConcepts (n structures)
                                                   │        │
                                                   │        ├──► abVariants
                                                   │        ▼
                                                   │   script + footage query hints
                                                   └──► render (FFmpeg)
```

- `scoreOpportunity` combines search demand, brand fit, freshness, competition
  (inverted), footage availability and brand safety. It returns a grade and a
  `blockingSignals` flag when safety or footage availability is too low.
- `buildConcepts` rotates distinct structures (hook→proof→CTA,
  problem→agitate→solve, three-beat demo, myth→truth, routine overview) and
  generates hooks as a plan, not as finished copy.
- `abVariants` changes hook + structure while holding topic/platform constant.
- `trend-sources.mjs` uses only keyless public endpoints (Google News RSS,
  Hacker News Algolia, Reddit search JSON), retries transient failures and never
  aborts collection for one bad source. It collects signals only; it does not
  download media.

### Formats

| Platform | Aspect | Duration band |
| --- | --- | --- |
| TikTok | 9:16 | 12–34 s (sweet spot 18) |
| Reels | 9:16 | 10–30 s (sweet spot 15) |
| Shorts | 9:16 | 15–45 s (sweet spot 24) |
| Square / landscape | 1:1, 16:9 | renderer supports, platform format table intentionally omits |

The renderer supports `9:16`, `4:5`, `1:1`, `16:9`; the current ClearSkin script
is 15 s at 9:16.

## Caption layout

`lib/caption-layout.mjs` is pure and unit tested:

1. Resolve the platform safe rectangle (insets already exclude UI overlays).
2. Wrap the headline to the safe width, shrinking the font (to 72% minimum)
   until it fits both width and height; drop the eyebrow rather than overflow.
3. Choose a vertical band: preferred lower third, safe top, or above/below each
   detected face. Faces are weighted much more heavily than distance.
4. Emit per-line pixel coordinates + warnings for provenance.

Face boxes come from `face-zones.py` (OpenCV Haar cascade, largest frontal face,
2 samples/s, normalised). This is a placement hint only — no identities, no
recognition, no upload. When the report is missing, captions fall back to the
safe zone and the render still succeeds.

## Rendering CLI

```
node src/render-video.mjs \
  --brand clearskin-ai \
  --platform tiktok|reels|shorts|generic \
  --aspect 9:16|4:5|1:1|16:9 \
  --audio|--no-audio  --face-zones <file>|--no-face-zones  --dry-run
```

Defaults preserve the verified preview: ClearSkin brand, TikTok safe zone,
1080×1920, 30 fps, 15 s, silent, `publishingApproved: false`.

## Deliberately not built yet

- Scheduling, publishing, analytics and platform OAuth.
- Asset auto-selection by semantic relevance (selection is technical + motion
  scored, not subject-aware).
- Music discovery/download; audio is operator supplied.
- Caption burn-in for voiceover (sidecar SRT only).
- A concept-to-footage matcher: concepts emit query hints, not a retrieval step.
