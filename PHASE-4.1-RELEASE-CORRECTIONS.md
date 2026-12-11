# SOCIAL AI STUDIO — PHASE 4.1 RELEASE-BLOCKER CORRECTIONS

Baseline: `a1dbad4ef3b3310bd3315f88c8c0bd81f1c92d1c`
Audit addressed: `PHASE-4-RELEASE-AUDIT.md`
Date: 2026-12-11
Status: **all P0/P1/P2 findings corrected and verified locally.**
Nothing staged, committed, pushed or dispatched.

---

## 1. Defects corrected

### P0-1 — Caption width overflow, plus a latent word-truncation bug

**Root cause:** wrapping filled 100% of the safe width with a heuristic that
under-measures real glyph widths by up to 3.4%, and `wrapText` silently
truncated at `maxLines`.

**Changes**
- Added `typography.widthSafetyFactor` (default **0.90**, clamped to 0.5–1.0).
- `availableWidth()` now drives both fitting and wrapping; the eyebrow is
  dropped rather than overflowing.
- **New:** `wrapText` no longer drops words. Line-count limits are enforced by
  font fitting; if the copy genuinely needs an extra line, it keeps every word
  and emits a warning instead of truncating.
- Provenance records `availableWidth` through the layout result.
- Added regression tests for the exact audited overflow case, the 4% font-metric
  error allowance, custom/clamped factors, and no-word-loss.

**Verification (real render, Segoe UI Bold 62 px, same font the local run uses)**

| Line | Real width | Right edge | Safe right |
| --- | --- | --- | --- |
| YOUR SKINCARE ROUTINE | 774 | 828 | 907 |
| IS MISSING SOMETHING? | 749 | 803 | 907 |
| KNOW YOUR SKIN. NOT | 712 | 766 | 907 |
| JUST YOUR ROUTINE. | 635 | 689 | 907 |
| SCAN. UNDERSTAND. | 641 | 695 | 907 |
| TRACK VISIBLE CHANGES. | 763 | 817 | 907 |

Maximum right edge **828 / 907 = 79 px margin (9.3%)**, versus a measured 20 px
overflow before. All text is retained (scene 1 still ends with `SOMETHING?`).

### P0-2 — Media library index wipe

`indexLibrary` merged with the existing index instead of `createEmptyIndex()`
and now:

- preserves entries for categories outside the current footprint, including
  `storedAt` and `uses`;
- prunes only entries whose library file is missing, outside `assets/library`,
  or structurally invalid;
- validates the index shape and supports safe recovery: malformed JSON is
  rebuilt without deleting files, while a newer unsupported schema is reported
  separately and left completely untouched (no write, no prune);
- verifies SHA-256 before restore copies a file, skipping mismatches;
- merges metadata even when the footage file was already present;
- keeps repeated indexing idempotent.

**Verification**
- New two-category regression test: index both, then re-index skincare only →
  technology entry survives with the same `storedAt`; third pass is a no-op.
- Missing-file prune test: only the deleted technology entry is removed.
- Hash-mismatch test: tampered library copy is refused (`hash mismatch`).
- Real library: 13 → 13 entries; **0** changes to `storedAt`/`uses`.

### P0-3 — Face-zone integration

- `face-zones.py` now accepts `--selected` (analyses only
  `data/selected-media.json` clips, with path containment checks) and
  `--output`.
- Pipeline stage **7b. FACE ZONE ANALYSIS** runs after renderer sync and before
  render, failure-tolerant (`runOptionalCommand`), writing the exact path the
  renderer reads.
- Renderer limits face avoidance to **9:16**, where source and output frames
  share the coordinate system; other aspects record
  `faceAvoidance: {supported:false,status:"disabled for aspect …"}` instead of
  silently mis-mapping boxes.
- Renderer now uses the shared `normaliseFaceRects` helper.
- Provenance records face-avoidance status and how many clips had faces.

**Verification:** offline end-to-end pipeline
(`node src/media-pipeline.mjs skincare --from-selection`):
stage 7b ran on 3 selected clips, renderer logged `Face avoidance: enabled`,
render completed, stage 9 indexed 13 clips with 0 pruned. Report keys exactly
match the selected filenames; boxes are normalised and inside 0–1.

### P0-4 — Publishing safety failed open

- Evaluation without an asset now produces blockers for
  `licenseVerified`, `modelRelease`, `propertyRelease`, `trademarkReview`.
- Asset evidence is mandatory: `approvedForPublishing === true`,
  `rightsReview === "approved"`, release statuses in
  `verified | not-required`, trademark in `approved | not-required`, plus a
  stable asset identity.
- `approval.assetKey` is required and must match the evaluated asset
  (`pexels:<id>` fallback from `pexelsVideoId`).
- Scope, expiry and platform checks are preserved.

**Verification:** 12 gate tests, including all-gates-but-no-asset,
missing-field, wrong-asset approval, missing `assetKey`, Pexels ≠ release,
scope mismatch, expiry and provenance override.

### P1 corrections

| # | Finding | Correction | Verification |
| --- | --- | --- | --- |
| 5 | Seven vs eight gates | Report/docs now say **eight** (4 occurrences) | grep: no “seven” remains |
| 6 | Tone words mislabelled as hook types | Only real templates are used as `hook.type`; tone is kept as separate metadata, real hook types rotate | Test: ClearSkin tones produce 3 distinct hooks with valid types and `tone: "calm"` |
| 7 | Concept ID collisions | IDs now include a topic slug | Test: `skin-barrier` vs `acne` IDs differ |
| 8 | Malformed RSS date killed a feed | Invalid dates become `publishedAt: null` | Test: broken-date feed still returns both items |
| 9 | 429 spent more quota | 429/401 abort the run immediately; per-query isolation only covers transient errors | Code path + syntax; no Pexels request made |
| 10 | Tests not in CI | New “Run unit tests” step runs both suites before the pipeline | Workflow parses; 16 steps |

### P2 corrections

| # | Finding | Correction |
| --- | --- | --- |
| 11 | Unvalidated brand fields | `validateBrand` checks numeric typography ranges, line limits, `widthSafetyFactor`, safe-area bounds/order, and `endCard.title` |
| 12 | No index validation/recovery | `validateLibraryIndex` + `readIndexSafe`; `indexLibrary` refuses to write or prune when the on-disk schema is newer, leaving its bytes unchanged (regression-tested) |
| 13 | Metadata merge skipped | Metadata merges for clips already present |
| 14 | Cache churn | Split `actions/cache/restore` + `save`; save key is the indexed content hash |
| 15 | Unverified restored files | SHA-256 verified before copy/trust |
| 16 | Dead layout config | Removed `reservedRects` (safe insets already exclude overlays); `normaliseFaceRects` is now used |
| 17 | Retrying deterministic failures | `permanentError` for size caps/4xx; retry loop stops immediately |
| 18 | Schema/gate contradiction | `publishing.approved` is now a plain boolean constrained by the gate, defaulting false |

### Additional change required by verification

`media-pipeline.mjs` gained an explicit `--from-selection` mode so the 7b/8/9
stages can be exercised without network access. It asserts the existing
selection, skips stages 0–6, and then runs sync → face zones → render → index.
This was used for the required local end-to-end test and is also useful for
re-renders.

---

## 2. Changed files

Modified:
- `apps/renderer/src/lib/caption-layout.mjs`
- `apps/renderer/src/lib/caption-layout.test.mjs`
- `apps/renderer/src/lib/brand.mjs`
- `apps/renderer/src/lib/brand.test.mjs`
- `apps/renderer/src/lib/platform-specs.mjs`
- `apps/renderer/src/render-video.mjs`
- `config/brands/clearskin-ai.json`
- `config/brands/brand.schema.json`
- `services/content-engine/src/acquire-media.mjs`
- `services/content-engine/src/creative.mjs`
- `services/content-engine/src/creative.test.mjs`
- `services/content-engine/src/trend-sources.mjs`
- `services/content-engine/src/trend-sources.test.mjs`
- `services/content-engine/src/publishing-gate.mjs`
- `services/content-engine/src/publishing-gate.test.mjs`
- `services/content-engine/src/media-library.mjs`
- `services/content-engine/src/media-pipeline.mjs`
- `services/content-engine/src/face-zones.py`
- `.github/workflows/render-video.yml`
- `docs/MEDIA-STORAGE.md`
- `docs/PHASE-4-ARCHITECTURE.md`
- `docs/RIGHTS-AND-RELEASE.md`
- `PHASE-4-PRODUCTION-CONTENT-ENGINE.md`

Added:
- `services/content-engine/src/media-library.test.mjs`
- `services/content-engine/src/face-zones.test.mjs`
- `PHASE-4.1-RELEASE-CORRECTIONS.md`

Unchanged: `apps/renderer/src/Composition.tsx`, `apps/renderer/src/Root.tsx`
(pre-existing unrelated modifications), all footage, `.env`, secrets, library
clips.

---

## 3. Test commands and results

Environment: Windows, Node v24.21.0, FFmpeg 8.0.1, OpenCV 4.10.0, Python 3.12,
PIL 12.3.0.

```
cd apps/renderer && node --test src/lib/*.test.mjs
→ tests 27, pass 27, fail 0

cd services/content-engine && node --test src/*.test.mjs
→ tests 35, pass 35, fail 0   (18.7 s; includes the face-zone integration test)
```

62 tests total (was 41), all passing. New coverage: measured caption overflow,
no-word-loss, width factor clamping, two-category library merge, prune/hash/
idempotency, index recovery, face-zone selection, gate evidence failures.

```
node --check  (render-video.mjs, 4 renderer modules + tests, 15 engine modules)
→ all OK
python -m py_compile services/content-engine/src/face-zones.py
→ OK
python -c "yaml.safe_load(...)" .github/workflows/render-video.yml
→ OK, 16 steps (adds tests, restore/save split)
```

### Render matrix (real FFmpeg runs)

| Case | Result |
| --- | --- |
| Default TikTok 9:16 | 1080×1920, 15.000 s, 0 audio, face avoidance enabled |
| Reels | 1080×1920, 15.000 s, silent, 1 face detected |
| Shorts | 1080×1920, 15.000 s, silent, 1 face detected |
| Square 1:1 | 1080×1080, 15.000 s, silent, face avoidance explicitly disabled |
| Audio (music + VO + SFX) | h264 + AAC 48 kHz stereo, 15.000 s, SRT `00:00:00,300 --> 00:00:03,000` |
| Missing audio file | exit 0, silent, 0 audio streams, warning for the missing track |
| Missing face report | exit 0, safe-zone fallback, provenance records the missing report |

### Pipeline integration

```
cd services/content-engine && node src/media-pipeline.mjs skincare --from-selection
→ 7. RENDERER MEDIA SYNC
→ 7b. FACE ZONE ANALYSIS (3 selected clips: 6/2/1 face samples)
→ 8. AUTOMATED VIDEO RENDER (Face avoidance: enabled)
→ 9. MEDIA LIBRARY INDEX (13 clips, 130.6 MB, 0 pruned)
→ MEDIA PIPELINE COMPLETED
```

No Pexels request was made; acquisition/selection stages were intentionally
skipped in this mode.

### Library idempotency (real index)

```
index → Scanned 13, Added 0, Already indexed 13, Pruned 0
before/after entries: 13 / 13
storedAt/uses changed: 0
```

---

## 4. Remaining limitations

1. **CI not executed.** The workflow, the restore/save cache split and the
   save-key hashing are syntax-validated only. GitHub Actions remains
   untriggered by instruction.
2. **DejaVu metrics not measured locally.** The 10% width allowance and the 4%
   measurement-error regression test give strong headroom, but the exact CI
   font rendering is unverified.
3. **Face detection is frontal-only** (Haar) and scene windows often contain no
   sampled face; profile faces and non-human subjects rely on the safe zone.
   Face avoidance is restricted to 9:16 by design.
4. **Multi-brand scale remains 3 clips** (`minimumRenderClips`, `MAX_SELECTIONS`);
   a 4–5 scene brand cannot render yet.
5. **Audio remains synthetic-verified only**; no licensed library is configured,
   and CI stays silent by design.
6. **Publishing evidence is now strict but unused** — no approval ledger,
   platform integration or publishing path exists.
7. **No live tests** for Pexels 429/retry or trend-source endpoints (network
   requests were prohibited); logic is unit-tested with mocks.
8. `services/content-engine/data/` and `assets/library/` remain local/ignored;
   the library is cache-backed, not durable storage.

---

## 5. Release readiness

**The code is ready for one controlled cloud preview.** All audit P0 blockers
are corrected and verified; no remaining finding affects the default render
path, which still produces 1080×1920 / 30 fps / 15.000 s / silent output named
`clearskin-modern-*`. The zero-audio CI assertion remains valid because the
ClearSkin profile keeps audio disabled.

Two operational conditions before dispatch:

1. **Stage the complete Phase 4 tree explicitly** (including `config/`, `docs/`,
   `apps/renderer/src/lib/`, `apps/renderer/audio/README.md`, all new engine
   modules/tests, `services/content-engine/config/approvals.example.json`,
   `services/content-engine/src/face-zones.py`, this report and the audit), then
   commit and push. A dispatch from the current tree would run `a1dbad4`.
2. Expect the first cached run to populate `assets/library` after render; the
   stage 7b face report is regenerated on every run from the selected clips.

Recommended post-preview checks: 1080×1920/15 s/0 audio, caption right edge
before the rail, stage 7b log line, stage 9 `Pruned 0`, and cache save success.
