# SOCIAL AI STUDIO — PHASE 4 INDEPENDENT RELEASE AUDIT

Audit date: 2026-12-11
Baseline: `a1dbad4ef3b3310bd3315f88c8c0bd81f1c92d1c`
Audited tree: working tree (Phase 4 uncommitted)
Method: source inspection, full diff vs baseline, unit tests, syntax checks,
12 real FFmpeg renders with temporary fixtures, measured text widths against the
font actually used locally, controlled media-library experiment.

**Verdict: NOT ready to dispatch as-is.** The render path preserves the Phase 1–3
contract (1080×1920 / 30 fps / 15.000 s / silent / `clearskin-modern-*`), and no
defect found would crash the default CI job. But four issues block acceptance:
a measured caption overflow into the reserved UI area, a proven media-library
index wipe, face avoidance never running in production, and Phase 4 being
entirely uncommitted (a dispatch would run the old code).

No source changes were made by this audit. Temporary fixtures were deleted and
the media-library index was restored to its original 13 entries.

---

## 1. Critical defects

### C1 — Caption wrapping has no width safety margin; lines measurably exceed the safe zone

`apps/renderer/src/lib/caption-layout.mjs:179` wraps at exactly
`spec.safe.w` (853 px for 9:16) using a character-width heuristic
(`measureText`), not the real font. The heuristic under-estimates real widths by
up to ~3.4%.

Measured on this machine with the renderer's actual font (Segoe UI Bold, 62 px),
for the lines the wrapper chose:

| Line (scene) | Heuristic | Real (PIL/FreeType) | Start x | Right edge | Safe right |
| --- | --- | --- | --- | --- | --- |
| `YOUR SKINCARE ROUTINE IS` (1) | 847 | **846** | 54 | 900 | 907 |
| `MISSING SOMETHING?` (1) | 673 | 677 | 54 | 731 | 907 |
| `KNOW YOUR SKIN. NOT JUST` (2) | 844 | **873** | 54 | **927** | 907 |
| `YOUR ROUTINE.` (2) | 466 | 474 | 54 | 528 | 907 |
| `SCAN. UNDERSTAND. TRACK` (3) | 849 | **857** | 54 | **911** | 907 |

Two of three scenes exceed the safe rectangle by 4–20 px; the wrapped line is
accepted because the estimator reports 844–849 ≤ 853. CI uses DejaVu Sans Bold,
whose metrics differ from Segoe UI and were not measurable here, so the
real cloud overflow is unquantified and plausibly larger. This directly violates
Phase 4A "keep important text away from platform interface areas", because the
right boundary is the TikTok/Reels action-rail boundary.

Impact: visual regression / text under platform icons, not a job failure.
Why critical: it is the specific requirement 4A was introduced to satisfy, and
the existing test cannot catch it (the test asserts against the same estimator).

### C2 — Re-indexing destroys every library entry outside the current footprint

`services/content-engine/src/media-library.mjs:215` — `indexLibrary()` starts
from `createEmptyIndex()` and rebuilds only from the `footageDir` passed in.
Proven with a controlled run:

```
after ingest:            { skincare: 13, technology: 1 }
after reindex from a temp folder with 1 file: { unclassified: 1 }
technology entry still indexed: false
```

On CI the pipeline restores **one category** (stage 0) and then re-indexes
(stage 9). Every run therefore deletes index entries (creator, source URL,
licence, review status) for all other categories, while their files remain in
the cached library directory as orphans. Those categories can never be restored
again because restore is index-driven. Current repo content is skincare-only, so
this preview is unaffected, but it breaks the Phase 4C "persistent library"
promise for every additional brand/category the architecture claims to support.

### C3 — Face avoidance is never executed by the production pipeline

`face-zones.py` exists and the renderer reads
`services/content-engine/data/face-zones.json`, but:

- `media-pipeline.mjs` has no stage invoking it (grep confirms only the
  `faces:zones` package script and the renderer's reader);
- the report file is gitignored, so a fresh runner never has it;
- therefore CI always renders with `facesDetected: 0` and safe-zone placement
  only.

Requirement 4A "prevent captions from covering faces" is therefore implemented
as a manual/offline capability, not a production behaviour. The Phase 4 report
does not disclose this and reads as if it were active. Locally the fallback
happened to place captions below the subjects, but nothing enforces that.

### C4 — Phase 4 is uncommitted, so no cloud preview can exercise it

`git status` shows every new Phase 4 module, brand profile, schema and doc as
untracked (`apps/renderer/src/lib/`, `config/`, `services/content-engine/src/
creative.mjs`, `media-library.mjs`, `publishing-gate.mjs`, `trend-sources.mjs`,
`face-zones.py`, tests, docs). Only 9 files are modified. Baseline remains
`a1dbad4`. A dispatch now runs the old renderer/pipeline, not Phase 4. Any
preview must be preceded by an explicitly scoped stage + commit + push.

---

## 2. Non-critical defects

| # | Defect | Evidence / impact |
| --- | --- | --- |
| N1 | **"Seven gates" vs eight gates.** Report and docs say seven; `GATE_IDS` contains eight (technicalQuality, licenseVerified, modelRelease, propertyRelease, trademarkReview, brandPolicy, platformIntegration, humanApproval). | `publishing-gate.mjs:13`; report lines 214, 257; `docs/PHASE-4-ARCHITECTURE.md:27`; `docs/RIGHTS-AND-RELEASE.md:6`. Code checks all eight, so this is a documentation error only — the report understates its own safety coverage. |
| N2 | **Publishing gate fails open when asset evidence is absent.** With all eight gates asserted `true`, no `asset`, a brand-approved object and a platform approval, `publishable` is `true`. Asset-field checks only run `if (asset)`. | Verified: `NO ASSET EVIDENCE publishable: true`. Gates are caller assertions, so this is arguably intended, but it conflicts with "unknown rights information fails closed" and with the report's claim. |
| N3 | **Approval is not bound to the asset.** `approval.assetKey` is ignored; an approval naming `pexels:111` authorises any asset. | Verified: `APPROVAL FOR DIFFERENT ASSET publishable: true`. Report says "approved this specific asset". |
| N4 | **Face coordinates are in source-clip space, not output space.** Face boxes are normalised to the source frame; the renderer maps them with `face.y * frame.height` after `scale`+`crop`. Correct only when source and target aspect match (all current clips are 1080×1920 → 9:16). | For 1:1, a face at `y=0.2807` maps to 303 px but actually appears at 119 px (center crop offset 420 px); for 16:9 it can be off-screen. Non-default aspects only; CI renders 9:16. |
| N5 | **Concept hooks are duplicated for the real brand.** `hookFor` treats `brand.voice.tone` entries as hook types; ClearSkin uses `calm/clinical/reassuring`, which are not templates, so every concept falls back to `curiosity` while keeping the misleading type label. | Verified: three concepts all `Nobody talks about this part of skin barrier.` with types calm/clinical/reassuring. This undermines the "multiple creative concepts / A-B" promise. |
| N6 | **Concept IDs collide across topics.** ID = `brand-platform-date-index`, no topic. | Verified: `skin barrier` and `acne` both produce `clearskin-ai-tiktok-2026-12-11-1`. |
| N7 | **Malformed RSS date discards an entire source.** `new Date(date).toISOString()` throws `RangeError` inside `parseGoogleNewsRss`, so `collectTrends` records one error and loses all items from that feed. | Verified with `<pubDate>not-a-date</pubDate>`. |
| N8 | **Pexels 429 no longer stops the run.** Per-query isolation catches the rate-limit error and proceeds to the next query, spending more requests after the quota is exhausted. | `acquire-media.mjs` query loop; contradicts "without wasting API quota". |
| N9 | **Dead layout configuration.** `reservedRects` is computed and never used by `caption-layout` (safe rect already excludes rails); `normaliseFaceRects` is used only by tests. | grep: only definitions + tests. Misleading, not harmful. |
| N10 | **Tests are not in CI.** `npm test` scripts exist, but the workflow has no test step, so these 41 tests never gate a run. | Workflow has 14 steps, none run tests. |
| N11 | **Cache churn and weak integrity.** Cache key is unique per run (`media-library-<run_id>`), so every run uploads a fresh ~130 MB archive instead of reusing one; ~76 runs fill the 10 GB budget and trigger LRU eviction. Restore does not verify the file hash before copying, and `actions/cache` extraction can overwrite an existing library on a self-hosted runner (safe on hosted runners, where the checkout has no `assets/library`). | Workflow lines 119–125; `restoreCategory` copies without hash check. |
| N12 | **Index has no schema validation/migration.** `readJson` accepts any JSON; a structurally wrong index causes `Object.values(undefined)` and the stage is silently skipped. | `restoreCategory`, `stats`. |
| N13 | **Metadata merge is skipped when nothing was restored.** If the clips are already on disk but metadata lacks entries, restore returns `restored: 0` and does not merge. | `restoreCategory`: merge is inside `if (restored.length > 0)`. |
| N14 | **Brand schema contradicts the brand gate.** `publishing.approved` is `const: false`, but `evaluatePublishing` requires it to be `true` to satisfy `brandPolicy`; a brand profile can never enable it. Safe by design, but the schema and gate are inconsistent. | `brand.schema.json`, `publishing-gate.mjs:112`. |
| N15 | **Multi-brand claims exceed pipeline capability.** The pipeline hardcodes `minimumRenderClips = 3` and selection `MAX_SELECTIONS = 3`; a brand with 4–5 scenes cannot render even though the renderer accepts N scenes. | `media-pipeline.mjs`, `select-media.mjs`. |
| N16 | **Inputs are unvalidated in places.** Typography sizes/bottom margin and `safeAreaOverride` accept nonsensical values (negative/overlapping) and `endCard.title` is not required, producing a `TypeError` from `writeFile(undefined)` rather than a clear validation error. `--brand`/`--face-zones` accept absolute/`..` paths (read-only JSON, low risk). | `brand.mjs`, `render-video.mjs`. |
| N17 | **Acquisition retry retries non-transient failures** (e.g. 60 MB limit) once before skipping. Harmless but wastes a request. | `downloadVideo` attempt loop. |

---

## 3. Test results

All commands were run from the repository root unless a `cd` is shown.
Environment: Windows, Node v24.21.0, FFmpeg 8.0.1, OpenCV 4.10.0, Python 3.12,
PIL 12.3.0. No Pexels request was made; no workflow was dispatched.

### 3.1 Unit tests

```
cd apps/renderer && node --test src/lib/*.test.mjs
→ tests 21, pass 21, fail 0

cd services/content-engine && node --test src/*.test.mjs
→ tests 20, pass 20, fail 0
```

### 3.2 Syntax / config checks

```
node --check  (all 4 renderer lib modules, 3 test files, render-video.mjs,
               13 engine modules incl. new ones)
→ all OK

python -m py_compile services/content-engine/src/face-zones.py
→ OK

python (PyYAML) parse .github/workflows/render-video.yml
→ YAML OK; jobs ['render']; 14 steps
```

### 3.3 Renderer matrix (real renders, temporary fixtures)

| Case | Command (after `cd apps/renderer`) | Result |
| --- | --- | --- |
| Default silent | `node src/render-video.mjs` | exit 0, 1080×1920, 30/1, **15.000 s**, **0 audio**, no warnings |
| Reels | `--platform reels` | exit 0, 1080×1920, safe y=211, capY=1159 |
| Shorts | `--platform shorts` | exit 0, 1080×1920, safe y=154, capY=1217 |
| Square | `--aspect 1:1` | exit 0, 1080×1080, 15.000 s, silent |
| Landscape | `--aspect 16:9` | exit 0, 1920×1080, 15.000 s, silent |
| Portrait 4:5 | `--aspect 4:5` | exit 0, 1080×1350, 15.000 s, silent |
| Missing face report | `--face-zones does-not-exist.json` | exit 0, silent, faces 0, no failure |
| Audio enabled | `--brand audit-audio` (music + SFX + VO) | exit 0; h264 + **AAC 48 kHz stereo**; 15.000 s; mean −16.1 dB, max −4.0 dB; SRT `00:00:00,300 --> 00:00:03,000` |
| Missing audio file | `--brand audit-missing-audio` | exit 0, **0 audio streams**, warning `Missing music track 1`, silent fallback works |
| `--audio` with no configured audio | `--audio` | exit 0, silent |
| Nonexistent brand | `--brand does-not-exist` | exit 1, clear error with expected path |
| Invalid brand config | `--brand audit-invalid` (empty headline) | exit 1, clear validation error |

Additional checks:

- Default output filename remains `clearskin-modern-<timestamp>.mp4`
  (`brand.outputStem`), so the workflow's `ls -t` glob and artifact glob still
  match.
- FFmpeg audio graph with music + voiceover + two SFX runs with no duplicate
  label errors; the earlier `[voice]` double-consumption bug is fixed with
  `asplit` and verified by the successful audio render.
- Audio plan tests also cover music-only and SFX-only graphs.
- Visual inspection: 1:1 and 16:9 frames at 5.2 s and portrait frames at
  1.8/5.2/9.4 s. Text stays on-frame and inside the safe area in 1:1/16:9;
  portrait line 2 reaches the right edge of the safe area (see C1).

### 3.4 Media library controlled test

```
cp assets/library/index.json /tmp/index-backup.json
ingest dummy clip as category technology  → { skincare: 13, technology: 1 }
indexLibrary(temp footage dir)            → { unclassified: 1 }
technology entry still indexed: false
restore index                             → 13 entries
```

Proves C2. Local library files and index were restored; no residue in
`git status`.

### 3.5 Backwards-compatibility checks

- CI assertions re-checked against the default render: width 1080, height 1920,
  fps 30/1, duration 15.000, audio streams 0 → all pass.
- `render-video.mjs` defaults: brand `clearskin-ai`, TikTok, 9:16, silent.
- `SOCIAL_AI_STUDIO_AUDIO` is not set by the workflow; brand audio is disabled;
  therefore the zero-audio assertion remains valid.
- Existing pipeline stages 1–8 unchanged in behaviour; only stages 0 and 9 were
  added, both optional (`runOptionalStage`).

### 3.6 Not tested / not verifiable here

- GitHub Actions execution of the new cache step (prohibited).
- DejaVu Sans Bold caption widths (font not present locally) — C1 risk is
  therefore unquantified for CI.
- Linux FFmpeg filter availability (local build supports `sidechaincompress`,
  `loudnorm`, `alimiter`; Ubuntu's packaged build is expected to as well).
- Full real-time playback and platform-app overlays.

---

## 4. Files requiring correction

| Priority | File | Change |
| --- | --- | --- |
| P0 | `apps/renderer/src/lib/caption-layout.mjs` | Add a width safety factor (e.g. 0.90–0.92) and/or real font metrics; never pack to 100% of `safe.w`. Add a regression test using measured widths. |
| P0 | `services/content-engine/src/media-library.mjs` | `indexLibrary` must load and merge the existing index (preserve entries/files for other categories) instead of `createEmptyIndex()`. Add a two-category test. |
| P0 | `services/content-engine/src/media-pipeline.mjs` (+ optionally workflow) | Add an optional face-zone stage, or explicitly render `--no-face-zones` and delete the face-avoidance claim. |
| P0 | release process | Stage the Phase 4 paths explicitly, commit and push before any dispatch. |
| P1 | `PHASE-4-PRODUCTION-CONTENT-ENGINE.md`, `docs/PHASE-4-ARCHITECTURE.md`, `docs/RIGHTS-AND-RELEASE.md` | seven → eight gates; state that face zones are not yet in the pipeline. |
| P1 | `services/content-engine/src/publishing-gate.mjs` | Require explicit asset evidence fields; compare `approval.assetKey` with the asset under evaluation. |
| P1 | `services/content-engine/src/creative.mjs` | Map brand tone → hook type explicitly (or fall back without mislabelling); include topic in concept IDs. |
| P2 | `services/content-engine/src/trend-sources.mjs` | Ignore unparsable dates instead of throwing. |
| P2 | `services/content-engine/src/acquire-media.mjs` | Abort remaining queries on HTTP 429. |
| P2 | `.github/workflows/render-video.yml` | Add a test step; consider a stable cache key (`hashFiles('assets/library/index.json')`) or cache restore-keys strategy to reduce churn. |
| P3 | `apps/renderer/src/lib/platform-specs.mjs`, `caption-layout.mjs` | Remove or wire `reservedRects`; remove `normaliseFaceRects` or use it in the renderer; map face boxes through the actual crop for non-9:16 aspects. |
| P3 | `apps/renderer/src/lib/brand.mjs` | Validate numeric typography/safe-override ranges and require `endCard.title`. |

---

## 5. Readiness for one controlled cloud preview

**Not ready as the tree stands.** Reasons, in order:

1. Phase 4 is not committed — a dispatch would run `a1dbad4`, not this code.
2. C1 means the preview could ship visibly overflowing captions; CI uses
   DejaVu, and the safety margin is currently zero or negative.
3. C2 damages the library index on every run; harmless for the current
   skate-only pool, but it is a data-integrity bug that should not be baked into
   the first cached run.
4. C3 means the advertised face avoidance would not be exercised, so the run
   would not validate that feature.

Nothing found would break the job mechanically: the default render satisfies all
existing CI assertions, audio stays disabled, the cache step is syntactically
valid, and stages 0/9 are failure-tolerant. So with the P0 corrections above,
one preview run is appropriate. Without them, the run is executable but would
test a partially incorrect 4A/4C implementation.

---

## 6. Smallest safe correction plan

Ordered, minimal diffs, no architectural change. Estimated ~30–45 minutes plus
one dispatch.

1. **Caption width margin** (`caption-layout.mjs`)
   - Wrap to `Math.floor(spec.safe.w * 0.9)` (configurable via
     `typography.widthSafetyFactor`, default 0.9).
   - Add a regression test asserting every emitted line leaves ≥8% headroom;
     keep the existing safe-area test.
   - Re-render default/TikTok locally and confirm line 2 ends before the rail.
2. **Index merge** (`media-library.mjs`)
   - Read the existing index; keep entries whose file still exists; upsert
     scanned entries; preserve `uses`/`storedAt`.
   - Add a test with two categories proving reindex does not drop the other.
3. **Face-zone stage** (`media-pipeline.mjs`)
   - Add optional stage between motion analysis and selection:
     `python src/face-zones.py`, failure-tolerant.
   - If runtime is a concern for the first preview, instead pass
     `--no-face-zones` explicitly and correct the report/docs; do not leave the
     current silent no-op.
4. **Docs count fix** — seven → eight in the three documents.
5. **Release**
   - Stage only the Phase 4 paths (explicit list, no `git add -A`), including
     `config/`, `docs/`, `apps/renderer/src/lib/`, `apps/renderer/audio/README.md`,
     `services/content-engine/src/{media-library,creative,trend-sources,publishing-gate,face-zones}.py|mjs`,
     their tests, `services/content-engine/config/approvals.example.json`, this
     audit, and the modified workflow/packages/pipeline/acquire/renderer/.gitignore.
   - Commit, push, then dispatch exactly one `workflow_dispatch` with defaults.
6. **After the run**: verify 1080×1920 / 15 s / 0 audio, inspect caption edges
   on a frame, confirm stage 0/9 logs and that the cache saved, then decide on
   the P1/P2 items.

Deferred safely: N1–N17 (documentation, publishing evidence binding, creative
hook variety, trend robustness) because none is on the default render path and
publishing remains disabled.

---

## Appendix A — Change inventory vs `a1dbad4`

Modified (9): `.github/workflows/render-video.yml`, `.gitignore`,
`apps/renderer/package.json`, `apps/renderer/src/render-video.mjs`,
`services/content-engine/package.json`,
`services/content-engine/src/acquire-media.mjs`,
`services/content-engine/src/media-pipeline.mjs`, plus pre-existing unrelated
`apps/renderer/src/Composition.tsx`, `apps/renderer/src/Root.tsx`.

Added (Phase 4): 4 renderer lib modules + 3 tests, brand profile + schema,
`face-zones.py`, `media-library.mjs`, `creative.mjs` + test,
`trend-sources.mjs` + test, `publishing-gate.mjs` + test, approvals example,
4 docs, `apps/renderer/audio/README.md`, Phase 4 report.

Boundary checks: no new npm/pip dependency, no new secret/token, no billing or
paid service, no R2 access, no `.env` change, no Actions dispatch, no staging,
commit or push, no unrelated files modified.

## Appendix B — Requirement checklist

| Requirement | Status |
| --- | --- |
| 4A safe zones (TikTok/Reels/Shorts) | Implemented; **width margin fails (C1)** |
| 4A no face coverage | Implemented but **not wired (C3)**; non-9:16 mapping wrong (N4) |
| 4A configurable typography/position/wrapping | Implemented; numeric validation missing (N16) |
| 4A natural playback | Preserved (`trim` + `setpts` only) |
| 4A FFmpeg production / Remotion experimental | Preserved |
| 4B music/SFX/VO/ducking/fades/sync/silent fallback | Implemented and render-verified; subtitles as SRT sidecar |
| 4B free audio research | Documented with per-source licence limits |
| 4C persistence / dedupe / retries / provenance | Implemented; **index merge bug (C2)**; no cloud bucket |
| 4D trends/scoring/concepts/A-B/brands | Implemented; hook duplication (N5), ID collision (N6) |
| 4E rights separation, closed by default | Implemented; evidence binding gaps (N2, N3) |
| Preserve Phase 1–3 pipeline | Render contract and CI assertions preserved |
| Do not stage/commit/push/trigger | Respected by implementation and this audit |
