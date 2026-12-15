# Campaign orchestrator

Turns one campaign brief into a complete, reviewable content package:

```
brief -> research -> concept selection -> script + copy
      -> creative plan -> footage casting -> audio design
      -> render -> creative quality gate -> manifest
```

It is a sequencing layer. Each stage calls an existing module; nothing here
re-implements trend collection, concept scoring, media selection, rendering or
the publishing gate.

## Usage

```bash
cd services/orchestrator

# Full local run (live research, existing catalogue, silent render)
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json

# Reproduce research without network access
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json \
  --research-file <previous-package>/research.json --overwrite

# Autonomous acquisition, then selection, sync and render
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json --acquire --max-downloads 2

# Plan only, no media stages or render
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json --skip-media --skip-render

# Creative mode: format/story/typography/audio blueprint + diversity casting
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json --creative --offline
```

Packages are written to `exports/campaigns/<campaignId>/` (gitignored):
`campaign-manifest.json`, `brief.json`, `research.json`, `concepts.json`,
`script.json`, `platform-copy.json`, `media-selection.json`, `approval.json`,
`brand/campaign-brand.json`, `render/` (MP4 + provenance sidecar),
`logs/`, and `summary.md`. A creative run additionally writes
`creative-plan.json`, `creative-media.json`,
`audio/creative-audio-provenance.json` and `creative-quality.json`.

## Autonomous media acquisition (Phase 5.3)

`--acquire` runs the existing content engine before selection, while the
campaign lock is held:

```
Pexels search -> atomic download + provenance -> catalogue
  -> technical quality inspection -> catalogue refresh -> motion analysis
  -> existing selection/sync/face zones -> render
```

Reused modules: `acquire-media.mjs`, `media-catalogue.mjs`,
`quality-inspector.mjs`, `motion-analysis.py`, `select-media.mjs` and
`sync-selected-media.mjs`. The orchestrator does not duplicate any scoring,
quality, motion or provenance rule.

Downloads are written to `assets/footage/.incoming/<name>.<uuid>.part`, checked
for completion and byte limits, hashed, and only then renamed into the category
directory. Provenance is written atomically after every accepted clip; if that
write fails the promoted file is removed. Interrupted `.part` files are never
visible to the catalogue or motion analysis and are cleaned at the next run.

Limits (`services/content-engine/src/acquire-media.mjs`):

| Limit | Default | Override |
| --- | --- | --- |
| New clips per run | 2 | `PEXELS_MAX_DOWNLOADS_PER_RUN`, `--max-downloads` |
| Search requests per run | 5 | brief has at most 3 queries |
| Per-file bytes | 60 MB | constant |
| Total bytes per run | 180 MB | `PEXELS_MAX_TOTAL_BYTES_PER_RUN` |
| Clip duration | 5-45 s | constant |
| Transfer retries | 1 retry | constant |

Candidates without a verifiable creator, Pexels page URL, portrait file or a
duration inside the range are rejected before download. Duplicate Pexels IDs
and content-identical files are skipped. Auth and rate-limit responses stop the
run immediately. `PEXELS_API_KEY` is read from the environment/`.env` and is
never printed or written into a report.

If fewer clips survive quality, motion and provenance checks than the renderer
needs, the campaign fails before rendering. Nothing is fabricated and unrelated
footage is never substituted. Acquisition requires Python 3 with OpenCV and a
Pexels key; a missing dependency fails clearly instead of skipping a stage.

## Creative planning and sound design (Phase 6.1)

`--creative` inserts a deterministic creative stage between script and render:

- **Format choice** scores educational/problem-solution, myth-vs-fact, tips,
  cinematic and relatable/meme formats against the objective, platform,
  audience and eligible footage. A brief can request a format explicitly with
  `creativeDirection.format`; unsupported requests fail honestly. Product demo
  stays excluded without authentic first-party footage.
- **Casting** reuses the content engine's provenance/quality/motion eligibility,
  then casts the hook for motion, the development beat for stability and the
  payoff for lift. Creators are unique across consecutive scenes; a sequence
  without enough distinct creators fails instead of reusing a face. Format
  footage policies exclude semantically wrong clips (for example clinical laser
  footage from cinematic/tips/meme), and the exclusions are recorded.
- **Freshness** persists clip, creator, shot-signature and source usage in
  `data/creative-usage.json` (override with `--usage-file`). A configurable
  cooldown (`--freshness-cooldown-days`, default 14) penalises recent use and
  the immediately previous campaign. Unseen footage is preferred; unavoidable
  reuse is labelled and reported rather than hidden or fixed by bypassing
  provenance, quality, licence or motion checks.
- **Typography** assigns per-scene anchors, sizes, weights, safe placement and
  inline word emphasis. Emphasis words can be white/yellow, bold/regular and
  larger/smaller within the same headline, with measured wrapping, safe-zone
  enforcement and per-word entrance delays. The renderer reads a
  campaign-specific media manifest so the cast order is exact.
- **Audio** is synthesized locally with FFmpeg: five bed variations (warm,
  curious, bright, cinematic, playful) and eight cue types, chosen per format
  and scene. `audio/creative-audio-provenance.json` records recipes and rights;
  every package includes the stems and `final-mix.wav` under `audio/` for human
  listening review. No platform/trending/downloaded audio is used; voiceover
  remains optional and is not enabled without a local TTS benchmark.
- **Quality gates** report six dimensions: technical, creative coherence,
  visual, originality/freshness, audio and platform. Hard failures (unsafe
  captions, clipping, missing attribution) block package promotion. Human
  listening approval is explicitly `pending`; waveform/spectrogram and EBU R128
  checks are evidence, not a substitute for listening.

The creative assets are generated into `apps/renderer/audio/generated/`
(gitignored); the recipe and licence provenance are copied into every package.

## Pexels attribution

Attribution is generated from the selected clips, not from global metadata, so
it always describes the footage actually rendered:

- the end card shows a compact `Footage by <photographers>` line and
  `Provided by Pexels · www.pexels.com`;
- every platform caption gets clickable Pexels, creator and asset-page links;
- `summary.md` and the render provenance sidecar carry the full credit records;
- render verification fails if the sidecar's credited files do not match the
  selected Pexels clips.

Missing creator or URL values are recorded as missing and omitted, never
invented. A URL shown in the MP4 is not clickable; the clickable links live in
the publishing caption and summary.

## Transactional replacement

A run is written to a unique staging directory on the same filesystem as the
final package:

```
exports/campaigns/.<campaignId>.staging-<timestamp>-<pid>-<random>/
```

The staged package is verified before promotion: the manifest re-reads, every
file declared in `packageFiles` exists and is non-empty (including the MP4 and
provenance sidecar), the render passes the checks below, and
`publishingApproved` is `false`.

Promotion is a Windows-safe backup dance on the same volume:

1. final package → `.<campaignId>.backup-<timestamp>-<pid>-<random>`
2. staging → final package
3. delete the backup

If step 2 fails, the backup is renamed back. If any earlier stage fails, only
the staging directory is removed. A failed replacement therefore leaves the
previous package byte-identical. A non-overwrite run never touches an existing
package.

### Recovering orphaned staging/backup directories

The next run for the same campaign ID cleans these automatically while it holds
the campaign lock:

- staging/backup directories older than 24 hours are considered abandoned;
- a stale staging directory is deleted;
- a stale backup is restored if the final package is missing, otherwise it is
  deleted.

For manual recovery outside a run:

- If `exports/campaigns/<campaignId>/campaign-manifest.json` exists, the final
  package is intact; delete any `.<campaignId>.staging-*` and
  `.<campaignId>.backup-*` siblings.
- If the final package is missing but a
  `.<campaignId>.backup-*` directory exists, rename that backup to
  `<campaignId>`.
- Never delete a `.<campaignId>.staging-*` directory while a campaign is still
  running; check the lock file first.

## Timeouts

Every spawned stage has a configurable timeout. On expiry the child receives a
graceful termination request, then a forced kill after a 5 s grace period. The
stage rejects with `StageTimeoutError`, the staging directory is removed, and
no package is promoted. Defaults:

| Stage | Default | Environment override |
| --- | --- | --- |
| Media acquisition | 300 s | `CAMPAIGN_MEDIA_ACQUISITION_TIMEOUT_MS` |
| Media catalogue | 180 s | `CAMPAIGN_MEDIA_CATALOGUE_TIMEOUT_MS` |
| Technical quality inspection | 900 s | `CAMPAIGN_MEDIA_QUALITY_TIMEOUT_MS` |
| Motion analysis | 900 s | `CAMPAIGN_MOTION_ANALYSIS_TIMEOUT_MS` |
| Media selection | 180 s | `CAMPAIGN_MEDIA_SELECTION_TIMEOUT_MS` |
| Renderer media sync | 180 s | `CAMPAIGN_MEDIA_SYNC_TIMEOUT_MS` |
| Face-zone analysis | 120 s | `CAMPAIGN_FACE_ZONE_TIMEOUT_MS` |
| Production render | 900 s | `CAMPAIGN_RENDER_TIMEOUT_MS` |
| ffprobe | 60 s | `CAMPAIGN_FFPROBE_TIMEOUT_MS` |

Timeout values and per-stage outcomes are recorded in
`campaign-manifest.json` under `execution`.

## Render verification

Before promotion the staged render must have a non-empty MP4, a readable
provenance sidecar, a decodable stream, the platform's expected resolution and
30 fps, a duration within 0.25 s of `script.totalDurationSeconds`, and
`publishingApproved: false`. Missing ffprobe fails closed; only an explicit
`--allow-unverified-render` (attended preview) bypasses that single check.

## Campaign lock

Campaigns serialise on `services/orchestrator/.campaign.lock` because the
content-engine selection, renderer manifest, face-zone report and renderer
output directory are shared. The lock records PID, OS process start time,
host, acquisition time and a random ownership token, and refreshes the lock
file's mtime as a heartbeat every 10 s.

Recovery is identity-based, never age-based:

- a lock is reclaimed only when its PID is dead, or when the live PID's actual
  process start time no longer matches the recorded start time (PID reuse);
- a live process with matching identity keeps the lock no matter how old the
  lock is or how stale its heartbeat is; a paused or long-running campaign is
  never silently displaced;
- a legacy/foreign lock whose identity cannot be verified is not reclaimed
  while its PID is alive;
- release is token-owned and runs in `finally` plus `SIGINT`/`SIGTERM`.

`--lock-file` overrides the location. Manual removal is justified only after
verifying the recorded PID is gone; the original process is never killed.

### Manual recovery: empty, incomplete or unparseable lock

A writer gets 5 seconds to finish creating the lock file. After that an empty,
partial, wrong-shape or invalid-JSON lock is **not** reclaimed automatically,
because its owner cannot be identified or proven dead. The campaign fails with
`Manual recovery required` and leaves the file untouched.

Recovery procedure:

1. Check no campaign is running: look for `node src/campaign.mjs` processes and
   inspect the process table for the PID you expect.
2. Read the lock file. If it is complete JSON, use its `pid`, `hostname` and
   `processStartTime` to confirm the owner is gone.
3. If the file is empty/corrupt and no campaign process exists, delete
   `services/orchestrator/.campaign.lock`.
4. Rerun the campaign. Do not delete the lock while any campaign may be
   writing it.

## Selection and scene checks

- `--skip-media` requires the selection category to match the brief, a valid
  structure, a timestamp and a non-stale age (7 days). Overrides are explicit:
  `--allow-foreign-selection`, `--allow-stale-selection`.
- Every campaign records `selectionHash` and `selectionGeneratedAt`.
- Every scene must fit inside its selected clip; a longer scene fails with the
  scene, asset and both durations. Footage is never sped up or looped.
- Empty selections produce an explicit `selection` approval blocker.
- Brand IDs are slug-validated before they are used in a file path.
- JSON and summary artifacts are written atomically, and the manifest uses
  package-relative render paths.

## Brief

```json
{
  "brand": "clearskin-ai",
  "productOrTopic": "skin barrier repair",
  "objective": "education",
  "audience": "18-34 skincare beginners who over-exfoliate",
  "platforms": ["tiktok", "reels", "shorts"],
  "durationDays": 14,
  "category": "skincare",
  "researchQueries": ["skin barrier repair"],
  "callToAction": "Search: ClearSkin AI"
}
```

`objective` is one of `awareness`, `consideration`, `conversion`, `education`,
`retention`. `category` must be one of the content engine's media categories;
ClearSkin AI defaults to `skincare`.

## What is real and what is deterministic

- Research queries keyless public feeds (Google News RSS, Hacker News) through
  the existing adapters. Failures are labelled unavailable, never filled in.
- Search demand, freshness and competition are documented heuristics over
  headline count and recency. They are not analytics and are labelled as such.
- Concepts, hooks, scripts and captions come from deterministic templates.
  No AI model is called and `aiUsed` is `false` everywhere.
- Media selection, rendering and approval use the existing verified modules.

## Safety

- No publishing, scheduling or GitHub Actions dispatch in this phase.
- Acquisition reads `PEXELS_API_KEY` only from the environment; the key is
  never printed, logged or written into a package.
- Approval is computed by the fail-closed publishing gate and is always
  blocked; `publishingApproved` is `false` in the manifest and brand profile.
- The renderer is invoked with a generated campaign brand profile via
  `--brand-file`; `config/brands` is never modified.
- A campaign that times out, fails verification or loses the lock cannot
  produce or replace a package.

## Known limitations (Phase 6.1)

- The engine and renderer still use their shared paths; the lock serialises
  campaigns but does not give each campaign its own selection/sync/render
  namespace.
- Acquisition requires `PEXELS_API_KEY` and network access; it is not exercised
  by the test suite (tests use deterministic fixtures and a fake fetch).
- A failed render does not remove clips already acquired into the shared
  `assets/footage` catalogue; only the campaign package is transactional.
- Multiple research queries are still combined into one `OR` query for research;
  acquisition searches each brief query separately.
- Creative mode is opt-in (`--creative`) to keep existing campaign behavior and
  fixtures stable.
- Trend-responsive format remains unavailable until a live, reliable trend
  adapter exists; the blueprint labels the evergreen fallback.
- Product demonstration remains pending authentic first-party ClearSkin footage.
- Voiceover is disabled pending a local Piper/Kokoro benchmark.
- The local skincare catalogue has only about ten eligible clips from five
  creators, so five three-scene campaigns cannot stay fully unseen. The 14-day
  cooldown reports `mixed` or `unavoidable` reuse honestly; more licensed
  footage is required for five genuinely fresh sequences.
- The library lacks expressive reaction shots, so the relatable/meme format can
  use routine footage but cannot fully sell a reaction beat. More reaction and
  home-routine footage is required.
- Cinematic footage is limited to close-ups, masks and mirror shots; the format
  is coherent but not a produced narrative film.
- Audio variation is deterministic synthesis, not licensed music or voiceover.
  Human listening approval remains pending for every package.
