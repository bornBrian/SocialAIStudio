# SOCIAL AI STUDIO — PHASE 4: PRODUCTION CONTENT ENGINE

Baseline: `a1dbad4` (Phase 1–3 preview pipeline, verified in cloud run 48839030736)
Date: 2026-12-11
Scope: 4A renderer corrections, 4B audio, 4C media reliability, 4D creative
intelligence, 4E rights/publishing safety. **Nothing staged, committed, pushed,
dispatched or deployed.**

---

## 1. Architecture and dependency review

### What was already working (and was kept)

The Phase 1–3 pipeline is sound and was not rewritten:

- Pexels search → download → catalogue → quality inspection → motion analysis
  (OpenCV/ORB) → motion-aware selection → renderer sync → **FFmpeg render**.
- Provenance is carried end to end, and every asset stays
  `approvedForPublishing: false`.
- CI verifies 1080×1920, 30 fps, ~15 s and zero audio streams before uploading.

Remotion remains experimental and untouched.

### New/modified modules

| File | Role |
| --- | --- |
| `apps/renderer/src/render-video.mjs` | Rewritten as a config-driven production renderer (safe zones, wrapping, face avoidance, aspects, optional audio, provenance sidecar). Output contract preserved. |
| `apps/renderer/src/lib/platform-specs.mjs` | Platform safe areas (insets exclude UI overlays) + aspect presets + safe-area overrides. |
| `apps/renderer/src/lib/caption-layout.mjs` | Pure wrapping, font fitting, block placement and face avoidance. |
| `apps/renderer/src/lib/brand.mjs` | Brand profile load/validate/defaults; multi-brand registry. |
| `apps/renderer/src/lib/audio-plan.mjs` | Pure FFmpeg audio graph (music/SFX/VO/ducking/fades/loudnorm), SRT builder. |
| `config/brands/clearskin-ai.json` | First brand profile (copy, typography, audio, policy). |
| `config/brands/brand.schema.json` | JSON Schema for brand profiles. |
| `services/content-engine/src/face-zones.py` | Face boxes for caption avoidance (OpenCV Haar, no identities). |
| `services/content-engine/src/media-library.mjs` | Persistent, deduplicated, metadata-preserving media store. |
| `services/content-engine/src/creative.mjs` | Opportunity scoring, concept generation, A/B variants. |
| `services/content-engine/src/trend-sources.mjs` | Keyless trend adapters with bounded retry. |
| `services/content-engine/src/publishing-gate.mjs` | Seven independent publishing gates, fail-closed. |
| `services/content-engine/src/media-pipeline.mjs` | Added optional library restore (stage 0) + index (stage 9). |
| `services/content-engine/src/acquire-media.mjs` | Per-query isolation + per-download retry. |
| `.github/workflows/render-video.yml` | Added `actions/cache@v4` for `assets/library` (not executed). |
| `.gitignore` | Ignores library, operator audio and generated face-zone reports. |

Architecture detail: [`docs/PHASE-4-ARCHITECTURE.md`](docs/PHASE-4-ARCHITECTURE.md).

### Dependencies

No new npm/pip dependencies. Node 24 `node:test` for tests, existing OpenCV for
face zones, existing FFmpeg filters (`sidechaincompress`, `loudnorm`, `alimiter`,
`afade`, `adelay`, `amix`) for audio.

---

## 2. Phase 4A — renderer corrections (implemented)

### Safe zones

Captions are laid out inside a per-platform safe rectangle. Values are fractions
of the frame, applied to 1080×1920 as pixels in brackets.

| Platform | Top | Bottom | Left | Right |
| --- | --- | --- | --- | --- |
| TikTok | 10% (192) | 78% (1498) | 5% (54) | 84% (907) |
| Instagram Reels | 11% (211) | 76% (1459) | 5% (54) | 84% (907) |
| YouTube Shorts | 8% (154) | 79% (1517) | 5% (54) | 86% (929) |
| Generic | 6% | 92% | 5% | 95% |

Right-hand action rails and bottom caption/CTA bars are additionally modelled as
UI overlay boundaries. `--platform tiktok|reels|shorts|generic` selects the spec;
brand profiles can set `verticalAnchor` (`lower-third`/`center`/`upper-third`)
and `safeAreaOverride`.

### Wrapping and typography

- Headlines are word-wrapped to the safe width; the font shrinks (minimum 72%)
  until width and height fit; an over-wide eyebrow is dropped with a warning
  instead of overflowing.
- Configurable per brand: size, line height, max lines, eyebrow size/gap, block
  bottom margin, colours, shadow, border, scrim opacity.
- Long single words are split, so text can never leave the safe area.

### Face avoidance

`face-zones.py` samples 2 fps, keeps the largest frontal face and writes
normalised boxes. The layout scores candidate bands (preferred lower third, safe
top, above/below each face) by face coverage and distance, then picks the best.
If no report exists, rendering falls back to safe-zone placement and still
succeeds.

### Natural playback preserved

Only `trim` + `setpts=PTS-STARTPTS` are applied to source video; there is no
speed change, no jitter filter, no artificial camera move. 30 fps CFR output.

### Multi-brand support

Brand identity is data, not code: `--brand <id>` loads
`config/brands/<id>.json`. ClearSkin AI is the first profile; a second brand
only needs a JSON file plus an optional logo via
`SOCIAL_AI_STUDIO_BRAND_LOGO`.

---

## 3. Audio-source research and proposed integration

Full research: [`docs/AUDIO-SOURCES.md`](docs/AUDIO-SOURCES.md).

### Verified findings (Dec 2026)

| Source | Commercial | API | Decision |
| --- | --- | --- | --- |
| Openverse | CC0/CC BY per track | REST, no key | **Approved** for CC discovery |
| Pixabay | licence allows commercial use (trademark/privacy still apply) | REST, free key | **Approved** |
| Freesound | API free non-commercial; commercial needs licence | token | Manual only |
| Jamendo | API free non-commercial only | `client_id` | Rejected |
| Free Music Archive | per-track CC, no hotlinking | API shut down | Manual |
| ccMixter | per-track CC | query API | Rejected (403 downloads) |
| Epidemic Sound | prototyping only, 25 downloads | key | Rejected (paid to launch) |
| Free To Use | commercial requires paid licence | keyless | Rejected |
| Self-recorded / commissioned | full control | — | **Preferred** |

### Implemented audio subsystem

`audio-plan.mjs` + renderer wiring support:

- Background music bed, multiple beds, looping, volume, fade in/out.
- Sound effects at cue times with short fade-out.
- Voiceover with delayed start.
- **Ducking** via `sidechaincompress` (voice split with `asplit` so it is both
  detector and mix input).
- Final `loudnorm I=-14 TP=-1.5 LRA=11` + `alimiter`.
- Optional SRT sidecar from voiceover cues.
- **Silent fallback**: no resolvable files → silent video plus warnings, never a
  failed render.

Verified end-to-end with synthetic tones (not licensed music): 48 kHz stereo
AAC, 15.000 s, integrated loudness **−13.6 LUFS**, true peak **−4.3 dBFS**, SRT
written. Good, `npm run render:production` still renders silent by default so
the existing CI assertion (0 audio streams) remains valid; audio is opt-in via
brand config or `--audio`.

### Deliberate gaps

No automatic music download (licensing ledger first), no beat-synced cutting, no
caption burn-in.

---

## 4. Media persistence recommendation (verified free tiers)

Full analysis: [`docs/MEDIA-STORAGE.md`](docs/MEDIA-STORAGE.md).

| Option | Free | Card | Caveat |
| --- | --- | --- | --- |
| GitHub Actions cache | 10 GB/repo | no | 7-day eviction, LRU above 10 GB |
| Actions artifacts | 500 MB (Free plan) | no | 3-day retention in this repo |
| Supabase Storage | 1 GB, 50 MB/file, 5 GB egress | no | pauses after 1 week inactivity |
| Backblaze B2 | 10 GB | no | best long-term free option |
| Cloudflare R2 | 10 GB-month | yes | **excluded by project rule** |

Measured working set: 13 clips / **130.6 MB** (~10 MB per 1080×1920 clip), so the
10 GB cache holds roughly 1,000 clips.

### Implemented

- `media-library.mjs` with SHA-256 content addressing, Pexels-id identity,
  metadata preservation, atomic index writes, idempotent indexing, LRU pruning.
- `restore --category <name>` puts clips back before acquisition so they are not
  re-downloaded; `index` runs after production.
- Pipeline stages 0 and 9 are optional: a cold cache never fails a run.
- Workflow caches `assets/library` between runs (10 GB free).

Not implemented: cloud bucket sync, because R2 is excluded and B2/Supabase add
credentials without improving previews.

---

## 5. Creative intelligence architecture

Full design: [`docs/PHASE-4-ARCHITECTURE.md`](docs/PHASE-4-ARCHITECTURE.md).

```
trends → topics → opportunity score → concepts → A/B variants → script → render
```

- **Trend discovery** (`trend-sources.mjs`): keyless Google News RSS, Hacker News
  Algolia and Reddit JSON, with timeouts, bounded retries and per-source error
  isolation. Collects signals only; never downloads media.
- **Opportunity scoring** (`scoreOpportunity`): weighted search demand, brand
  fit, freshness, inverted competition, footage availability and brand safety,
  returning a 0–100 score, grade and `blockingSignals`.
- **Concepts** (`buildConcepts`): five distinct structures (hook→proof→CTA,
  problem→agitate→solve, three-beat demo, myth→truth, routine overview), real
  footage query hints per beat, platform duration/aspect, brand voice.
- **A/B variants** (`abVariants`): changes hook and structure while holding
  topic/platform fixed; ids are stable across runs for tracking.
- **Platform matrix**: TikTok 12–34 s, Reels 10–30 s, Shorts 15–45 s; renderer
  supports 9:16, 4:5, 1:1, 16:9.
- **Brand profiles** make accounts/companies reusable; nothing is hardcoded to
  ClearSkin.

Guardrail against generic AI content: concepts are plans with footage hints and
structure, not auto-generated finished copy; asset strategy is
`real-footage-first`; publishing stays false.

---

## 6. Rights and publishing safety

Full policy: [`docs/RIGHTS-AND-RELEASE.md`](docs/RIGHTS-AND-RELEASE.md).

`publishing-gate.mjs` evaluates eight independent gates and **fails closed**:

`technicalQuality`, `licenseVerified`, `modelRelease`, `propertyRelease`,
`trademarkReview`, `brandPolicy`, `platformIntegration`, `humanApproval`
(plus asset-record checks).

Key behaviours:

- A Pexels licence satisfies **only** the licence gate; `not-verified` release
  statuses still block.
- An approval is scoped to one platform and can expire; a TikTok approval does
  not permit Reels.
- Optimistic booleans are overridden by asset provenance (`rightsReview:
  "not-reviewed"` still blocks).
- `approvedForPublishing: false` is written into manifests and the renderer's
  `.provenance.json` sidecar.
- No platform SDK, token, scheduler or publish path exists.

---

## 7. Test results

All run locally on Windows, Node v24.21.0, FFmpeg 8.0.1, OpenCV 4.10.0.

```
apps/renderer:         node --test src/lib/*.test.mjs      21 passed, 0 failed
services/content-engine: node --test src/*.test.mjs        20 passed, 0 failed
```

Coverage highlights:

- Wrapping never exceeds the band, line-count ceiling holds, captions stay
  inside every platform safe area for five headline lengths including an
  over-long single word.
- Caption block moves off a detected face and still stays inside the safe band
  when the frame is crowded.
- Brand loading/validation, safe-area override, script duration.
- Audio plan: silence when empty, fades, side-chain ducking, SFX delay/clamping,
  warnings instead of failures, SRT formatting.
- Opportunity scoring and inversion of competition, concept determinism, A/B
  variant rules.
- Trend parsing/normalisation, retry on transient failure, no retry on 4xx,
  one failing source does not abort collection.
- Publishing gate: all eight gates, Pexels ≠ release, scope mismatch, expiry,
  provenance override.

### Render verification (real FFmpeg runs)

| Run | Result |
| --- | --- |
| Default (`--brand clearskin-ai`, TikTok, 9:16) | 1080×1920, 30/1, **15.000 s**, **0 audio streams**, no warnings |
| Square (`--platform reels --aspect 1:1`) | 1080×1080, 30/1, 15.000 s, 0 audio streams |
| Audio test (temp brand with tones) | 1080×1920 + AAC 48 kHz stereo, 15.000 s, −13.6 LUFS, peak −4.3 dBFS, SRT emitted |

Face zones: 13 clips analysed; e.g. `Pexels-4351016.mp4` 28 face samples,
`Pexels-6446140.mp4` 21.

Visual check: frames at 1.8 s, 5.2 s, 9.4 s and the end card were extracted and
inspected. Headlines now wrap to two shorter lines well inside the 84% right
limit (previously text reached ~89% and sat under the action rail), sit below the
subjects' faces, and the end card is unchanged. This was frame sampling, not
real-time playback.

Media library: indexed 13 clips / 130.6 MB; second index run skipped duplicates;
restore reported 0 because every clip was already local.

### Not verified

- GitHub Actions run of the new workflow (triggering is prohibited here): the
  cache step and the stage 0/9 integration are syntax-reviewed only.
- Real licensed music/voiceover (only synthetic tones were available).
- Linux font/caption metrics (local run used Segoe UI; CI uses DejaVu).
- Full 15 s playback on a real device / platform preview.

---

## 8. Remaining blockers and next phase

### Blockers

1. **Rights**: all three clips still `not-reviewed`; no model/property releases,
   no trademark review, no approval ledger. Publishing stays closed.
2. **Platform integration**: no verified TikTok/Reels/Shorts account
   permissions, content-policy review or publishing API.
3. **Audio assets**: subsystem exists but no licensed library is configured;
   output remains silent by default.
4. **Selection headroom**: still 3 clips from a small pool; one weak clip can
   drop a run below the render minimum.
5. **Face avoidance is heuristic**: Haar frontal faces only; profile faces and
   non-human subjects rely on the safe zone.
6. **CI cache is best-effort**: evictable after 7 days; not a backup.
7. **Cloud preview unverified after changes**: Phase 4 renderer has not run on
   the Ubuntu runner.

### Next phase (proposed Phase 5)

1. Trigger one cloud preview with the Phase 4 renderer and compare frames /
   duration / provenance (requires approval to dispatch).
2. Build the licensed audio manifest with 3–5 cleared tracks + attribution
   fields, then enable audio in the ClearSkin profile.
3. Add a concept → footage-query → acquire loop with a minimum 5-clip pool and
   graceful degradation (render 2 clips + end card rather than fail).
4. Implement the rights ledger + approval workflow UI/CLI on top of
   `publishing-gate.mjs`.
5. Profile-specific platform exports (multi-aspect render in one run) and a
   per-platform loudness presets table.

### Files changed in this phase

Modified: `.github/workflows/render-video.yml`, `.gitignore`,
`apps/renderer/package.json`, `apps/renderer/src/render-video.mjs`,
`services/content-engine/package.json`,
`services/content-engine/src/acquire-media.mjs`,
`services/content-engine/src/media-pipeline.mjs`.

Added: `apps/renderer/src/lib/` (4 modules + 3 test files),
`config/brands/` (2 files), `services/content-engine/src/` (`face-zones.py`,
`media-library.mjs`, `creative.mjs` + test, `trend-sources.mjs` + test,
`publishing-gate.mjs` + test), `services/content-engine/config/approvals.example.json`,
`docs/` (4 files), `apps/renderer/audio/README.md`, and this report.

Unrelated pre-existing modifications and untracked files were left untouched.
