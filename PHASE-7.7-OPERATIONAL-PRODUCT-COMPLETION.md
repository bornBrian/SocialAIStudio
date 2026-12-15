# Social AI Studio — Phase 7.7: Operational Product Completion

Date: 14 December 2026  
Baseline: Phase 7.6 creative production intelligence.  
Scope: existing dashboard, orchestrator, campaign packages, a second brand, platform adapters, analytics imports, regression evidence and this report.  
Status: implementation complete. Live publishing, scheduling and platform API calls remain disabled. Human review remains outstanding.

## 1. Preflight findings

I inspected the repository, roadmap, dashboard server and UI, orchestrator, campaign packages and Git state before changing anything.

The working system already had a real, tested production path: brief → research → concept → script → cast → render → quality gate → review. The blocks to operating the product were not in rendering. They were in the surrounding workflow:

- Only one usable brand (`clearskin-ai`) had a profile. A second brand would fail brief validation because no default media category existed.
- Campaign summaries did not expose a brand id, so the index could not show or isolate brands.
- The dashboard had no publishing screen, no publication record, no platform validation and no credential readiness view.
- The dashboard had no analytics model and no manual import path, so performance attribution could not be demonstrated.
- Review records were keyed by campaign only and were not connected to a publication decision.
- There was no `services/publisher/` implementation, although the roadmap and content engine already treated publishing as a separate, fail-closed decision.
- The previous phase reports (7.3–7.6) were the only Phase 7 records in the working tree.

I did not repeat the 7.6 creative audit and did not rebuild the renderer, orchestrator, quality scorer or review UI.

## 2. Campaign operating workflow

The dashboard now presents one workflow:

Brief → research → concept → production → quality review → human approval → publishing queue → manual analytics.

What the user can do:

- Switch between independent brands in the brand configuration, campaign index and creation form.
- Create a brand from a safe template. A new brand gets its own id, voice, end-card copy, hashtags and default category. It copies no other brand's history or assets.
- Create and track campaigns for each brand. The campaign index filters by brand, state, platform and search text.
- See progress, failures and recovery state in the existing production queue.
- Preview the rendered cut, captions, music and supporting assets in the existing campaign dossier.
- Record approve, request changes or reject in the existing review tab.
- See which campaigns are ready for a publication plan and which platform rules block them.
- Recover failed or interrupted jobs with the existing retry and recovery controls, without losing package history.
- Prepare one publication plan per campaign and platform, then stop at the closed live gate.

The brand id now comes from the campaign brief and is shown in every campaign row and publication record.

## 3. Multi-brand readiness and isolation

Two independent profiles now exist:

| Brand | Id | Default platform | Media category | Voice | End card |
| --- | --- | --- | --- | --- | --- |
| ClearSkin AI | `clearskin-ai` | tiktok | skincare | calm, clinical, reassuring | ClearSkin AI |
| Ritual Works | `ritual-works` | reels | skincare | quiet, practical, warm | Ritual Works |

The second brand is not a copy of ClearSkin. It has a different name, output stem, typography size and colour, voice, prohibited claims, hashtags, end-card copy and default platform.

Isolation rules now enforced and tested:

- Campaign summaries carry `brandId`; the API filters by it.
- Publication plans require a brand id and are filtered by it.
- Analytics imports and summaries are filtered by brand.
- Brand creation is refused for a duplicate id or an invalid slug.
- Brand creation never copies publishing flags; a new profile starts with `publishing.approved: false` and human approval required.
- Campaign packages remain keyed by campaign id, so a brand can never overwrite another brand's package.

A new brand still needs eligible footage for its configured media category. The current catalogue contains only skincare clips, so both demo brands use the skincare category. That is a catalogue limit, not a brand-confusion bug.

## 4. Publishing integration architecture

`services/publisher/` is a new, dependency-free package with independently tested modules.

### Adapters

| Adapter | API contract | Scopes | Main external dependency |
| --- | --- | --- | --- |
| TikTok | Content Posting API, direct post init and status | `video.publish`, `video.upload` | Developer app with Content Posting API access and app audit |
| Instagram Reels | Instagram content publishing via the Graph API | `instagram_basic`, `instagram_content_publish`, `pages_show_list` | Professional account, Meta app and advanced access review |
| YouTube Shorts | YouTube Data API v3 `videos.insert` | `youtube.upload` | Google Cloud project, OAuth verification and upload quota |

Each adapter records its documented endpoints, authorization URL, scopes, caption and title limits, duration, frame, codec and byte limits, and its approval dependencies.

### Validation

A publication plan is validated against:

- platform, campaign and brand identity;
- real ffprobe facts: container, video codec, audio codec, frame, duration and bytes;
- platform caption and title limits;
- hashtag count;
- footage attribution presence;
- named human approval.

The stored plan is re-probed on validation, so a stale media snapshot cannot pass. A wrong container, wrong frame, bad duration, over-length caption or missing approval is a hard blocker.

### OAuth and token handling

- Credential **names** are documented and reported. Values are never read by the dashboard.
- A local token vault encrypts access and refresh tokens with AES-256-GCM.
- The key file is created with owner-only permissions and is separate from the token file.
- Status calls return a fingerprint, scope, account id and expiry, never the token.
- The token file contains neither the access token nor the refresh token in plain text.
- The vault is a local single-operator store, not a hosted secret manager. That limitation is documented below.

### Publication records and approval

Publication records use these local states: `draft`, `blocked`, `ready`, `queued`, `failed`. `published` is reserved for a real platform confirmation and is unreachable in this phase.

- Preparing a plan makes no network call.
- Approval requires a reviewer name and an explicit confirmation flag.
- Approval triggers validation of the real file.
- `requestPublish` always returns `409` and a reason list. It records the blocked attempt and never writes a fake success, timestamp or platform id.
- Retry returns a failed or blocked plan to `draft`. It does not upload.

## 5. Analytics and learning foundation

The platform-neutral model stores only measured values supplied by a person or a future official API:

views, reach, likes, comments, shares, saves, watch time, average watch time and retention percentage, plus platform, publication date, brand, campaign, publication id and creative variant.

- CSV and JSON imports are supported.
- Each row needs a platform, campaign, ISO date and at least one metric.
- Invalid values, unknown platforms and over-100 retention are rejected with field-level reasons.
- Duplicate rows are counted and skipped.
- Each import creates a batch with importer, label, accepted, duplicate and rejected counts.
- Totals keep unavailable metrics unavailable. Nothing is estimated, back-filled or given a virality score.
- Attribution uses the campaign package and the creative variant recorded at production.

A documented CSV template is served at `/api/analytics/template`.

## 6. Reliability, security and usability

Tested behaviour, including new Phase 7.7 tests:

- Restart reconciliation, queued-job resume, interrupted active jobs, corrupt state preservation and completed-package immutability (existing reliability suite).
- Concurrent job protection, duplicate refusal and safe retry (existing suite).
- Child-process cancellation and shutdown persistence (existing suite).
- Failed rendering and retry: a real Phase 7.7 campaign failed on a format/objective mismatch, released its lock, removed its staging directory and left no package. The corrected brief then completed normally.
- Missing media facts: validation fails instead of guessing.
- Invalid platform credentials: readiness lists missing variable names and never a value.
- OAuth callback security: no callback route is enabled while no adapter is configured; the redirect path is declared per adapter, and no live flow exists.
- Token storage and redaction: encrypted at rest, fingerprint only in status.
- Multi-brand isolation: campaign, publication and analytics tests filter by brand.
- Dashboard responsiveness and browser errors: headless Edge loaded the publishing, analytics and brand views with zero console errors at 1440 px. Existing responsive rules were kept; the new views use the same single-column breakpoints.

The premium editorial design is preserved. The new screens use the same paper/ink palette, serif display face, hairline rules, mono evidence labels and restrained motion.

## 7. Zero-cost and deployment limits

- No paid API, subscription, trial, billing change or new cloud infrastructure was added.
- No platform API call, upload or scheduled post was made.
- No `.env`, API key, OAuth secret or access token value was read, printed or committed.
- The system remains a local, loopback-only tool. It does not promise free always-on cloud operation.
- A realistic free deployment is a local machine or a free-tier single-user host, with the local token vault and filesystem. Multi-user hosting would need a real secret manager and authenticated access, which is not built here.

## 8. Two independent campaigns — evidence

Both campaigns ran offline. Pexels API requests in this phase: **0**. Pexels downloads: **0**.

| | ClearSkin AI | Ritual Works |
| --- | --- | --- |
| Campaign | `clearskin-77-patch-test` | `ritual-77-three-step-evening` |
| Brand | `clearskin-ai` | `ritual-works` |
| Topic | A short patch test before a new product | A three-step evening routine you can repeat |
| Objective | education | retention |
| Format | educational problem → solution | short-form tips |
| Variant | `edu-mistake-rebuild` | `tips-morning-evening-save` |
| Structure | Mistake → correction → rebuilt routine | Morning → evening → saveable close |
| Duration | 17.633 s | 14.433 s |
| Video bytes | 8,702,381 | 5,690,423 |
| Quality | 68/100, needs-work | 68/100, needs-work |
| Raw score | 87, capped by freshness 25 | 88, capped by freshness 25 |
| Audio | Real Mixkit track (`mixkit-443`, Serene View, Arulo), section at 67.43 s | Synthesized fallback; best track scored 34, below the 40 threshold |
| Loudness | −13.4 LUFS, −1.1 dBFS peak | −16.6 LUFS, −2.7 dBFS peak |
| Package | `exports/campaigns/clearskin-77-patch-test/` | `exports/campaigns/ritual-77-three-step-evening/` |

Both packages are independent: different brand, different campaign, different format, different creative variant, different music outcome and different end card.

### Actual file verification

| Campaign | File | Streams | Frame | Duration | SHA-256 |
| --- | --- | --- | --- | ---: | --- |
| ClearSkin | `render/clearskin-campaign-modern-2026-12-14T08-20-26-878Z.mp4` | H.264 + AAC stereo | 1080×1920, 30 fps | 17.633 s | `e53debde94232f4b8156d9f94b1a59a42a85beb419553b96e95628cafaaf2038` |
| Ritual Works | `render/ritual-campaign-modern-2026-12-14T08-21-36-590Z.mp4` | H.264 + AAC stereo | 1080×1920, 30 fps | 14.433 s | `cf7a8c3cc9e6b9dc85819d899b273aa195c407131641df1cb73e1207244b17ac` |

Both were probed with ffprobe after production. Both manifests report `verified: true`. Both packages stop at `approval_required`, with publishing disabled.

Two visible limits remain:

- Both campaigns reused footage already in the cooldown window. The score cap reports this honestly.
- The Ritual Works music selector found no eligible track above its threshold and used the clearly labelled synthesized fallback. This is a music-catalogue weakness, not a hidden substitution.

Human viewing and listening are still outstanding.

## 9. Publication planning and safe failure — evidence

Live dashboard: `http://127.0.0.1:4317`.

| Plan | Campaign | Brand | Platform | Real media facts | Approved by | Validation | Publish attempt |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `pub-mxn0c2l5-f9abd1af` | `clearskin-77-patch-test` | clearskin-ai | TikTok | 1080×1920, 17.633 s, 8.7 MB, mp4/h264/aac | Ada Reviewer | ready | `409`, disabled by policy, `publishedAt: null` |
| `pub-mxn0c2nn-59b963d7` | `ritual-77-three-step-evening` | ritual-works | Instagram | 1080×1920, 14.433 s, 5.7 MB, mp4/h264/aac | Ada Reviewer | ready | `409`, disabled by policy, `publishedAt: null` |

Before validation, both plans were correctly blocked on the container check because ffprobe reports the MP4 family as `mov`. The probe now resolves an `.mp4` extension to the `mp4` upload container, and validation re-probes the file. This is recorded because it is the kind of failure the adapter exists to catch.

Adapter readiness reported all three platforms as `Credentials missing`, with the exact variable names. No value or token appeared.

## 10. Analytics import and attribution — evidence

A single CSV row was imported to exercise the UI and attribution path. It is deliberately a **placeholder zero row**, labelled “workflow demonstration (placeholder zeros)”.

| Field | Value |
| --- | --- |
| Platform | tiktok |
| Campaign | `clearskin-77-patch-test` |
| Brand | `clearskin-ai` |
| Variant | `edu-mistake-rebuild` |
| Measured at | 2026-12-14 |
| Metrics | views, likes, comments, shares, saves all 0 |
| Batch result | 1 accepted, 0 duplicate, 0 rejected |

This is not real performance data and must not be read as such. It proves the import, validation, attribution and aggregation path. The automated test suite also imports two non-zero records across two brands and verifies brand-scoped totals and variant attribution.

No platform analytics API was queried. Missing metrics (reach, watch time, retention) are shown as unavailable, not as zero.

## 11. Full regression results

| Suite | Result |
| --- | --- |
| Orchestrator | **131/131 passed** |
| Renderer | **44/44 passed** |
| Content engine | **66/66 passed** |
| Publisher (new) | **34/34 passed** |
| Dashboard | **42/42 passed** |
| Total | **317/317 passed** |

New coverage:

- Adapter contracts and closed live policy.
- Platform validation: aspect, codec, container, duration, caption, title, hashtags, approval, missing media and missing brand.
- Readiness reports missing variable names and never a value.
- Encrypted token storage, redaction, expiry and removal.
- Publication approval confirmation, validation, blocked publish, retry, duplicate refusal and brand filtering.
- Validation refresh from a fresh probe.
- Analytics CSV/JSON parsing, invalid rows, duplicates, totals, availability and campaign/variant attribution.
- Dashboard: brand-scoped campaign index, brand creation, publication plans, safe publish refusal, analytics import, readiness redaction and wrong-platform refusal.
- Existing reliability, security, review, rights, attribution, duplicate, render and package tests still pass.

## 12. Browser verification

Headless Microsoft Edge loaded the real dashboard with the real packages and publication records.

- Publishing queue: 2 plans, both ready before the attempt and blocked after it; policy badges present; all three adapters listed as credentials missing; no token value shown.
- Analytics: import form, attributed campaign row, variant id, import batch and honest limitation text present.
- Brand configuration: both brands present as tabs, with the independent “Add a brand” form.
- Campaign index: brand filter set to `ritual-works` returned exactly one package.
- Console errors: none.

Screenshots:

- `tmp/phase77-ui/publishing.png`
- `tmp/phase77-ui/analytics.png`
- `tmp/phase77-ui/brands.png`
- `tmp/phase77-ui/campaigns-brand-filter.png`

I viewed the desktop captures. I did not perform a person's full visual or audio review of either video.

## 13. External dependencies that prevent real publication

| Platform | Required external approval or access | Current state |
| --- | --- | --- |
| TikTok | Developer app with Content Posting API, app audit for direct post, verified account, OAuth consent | Not configured |
| Instagram | Professional account linked to a Page, Meta app, advanced access review, publicly reachable video URL | Not configured |
| YouTube | Google Cloud project with Data API v3, OAuth verification for upload, upload quota | Not configured |
| All | A deliberate policy change to enable live publishing | Disabled in code |

The dashboard shows the exact missing credential variable names. It does not invent a connected account.

## 14. Remaining blockers to a real production launch

1. **No live platform approval or credentials.** All three adapters need external app review and account access.
2. **No hosted media delivery.** Instagram container creation needs a public video URL; the product is local-only.
3. **Live publishing is disabled by design.** Enabling it would require a separate controlled phase with audit logs, rollback and real platform confirmation handling.
4. **Token storage is local.** A hosted deployment needs a real secret manager, authenticated operator access and key rotation.
5. **No official analytics API.** Only documented manual import exists; there is no scheduled sync or OAuth-based metrics pull.
6. **Footage catalogue and freshness.** All clips are cooling, so every campaign is capped on freshness. A larger pool or limited live acquisition is needed.
7. **Music catalogue.** Only three verified tracks exist. The Ritual Works campaign fell back to synthesized audio because no track passed the selection threshold.
8. **Human review.** No person has watched or listened to these two cuts, and no person has approved them for release.
9. **No scheduling.** Scheduling is disabled and no schedule data is stored.
10. **No load or multi-operator testing.** The product is a single-operator local tool. It has not been tested with concurrent human users.

## 15. Scope boundary

Phase 7.7 stops here. Phase 7.8 has not been started.

No content was published or scheduled. No platform API call was made. No billing, paid service, Cloudflare or R2 change was made. No secret value was read or exposed. Nothing was staged, committed, pushed, reset, rebased or cleaned up.

The four earlier Phase 7 reports (7.3 to 7.6) were deleted at the owner's request. This report replaces them as the Phase 7 record.

## 16. Exact Git working-tree status

Captured after the implementation, both campaigns, analytics import and this report:

```text
M .gitignore
 D PHASE-4-PRODUCTION-CONTENT-ENGINE.md
 D PHASE-4-RELEASE-AUDIT.md
 D PHASE-4.1-RELEASE-CORRECTIONS.md
 D PHASE-4.2-NEWER-SCHEMA-FIX.md
 M README.md
 M apps/renderer/src/Composition.tsx
 M apps/renderer/src/Root.tsx
 M apps/renderer/src/lib/audio-plan.mjs
 M apps/renderer/src/lib/audio-plan.test.mjs
 M apps/renderer/src/lib/brand.mjs
 M apps/renderer/src/lib/caption-layout.mjs
 M apps/renderer/src/lib/caption-layout.test.mjs
 M apps/renderer/src/render-video.mjs
 M assets/footage/asset-metadata.json
 M config/brands/brand.schema.json
 M config/brands/clearskin-ai.json
 M services/content-engine/.env.example
 M services/content-engine/package.json
 M services/content-engine/src/acquire-media.mjs
 M services/content-engine/src/acquire-media.test.mjs
 M services/content-engine/src/creative.mjs
 M services/content-engine/src/select-media.mjs
 M services/content-engine/src/select-media.test.mjs
?? .cloud-preview/
?? PHASE-7.7-OPERATIONAL-PRODUCT-COMPLETION.md
?? apps/dashboard/
?? apps/renderer/src/MotionTest.tsx
?? apps/renderer/src/generated-media.json
?? apps/renderer/src/generated-media.ts
?? apps/renderer/src/lib/attribution.mjs
?? apps/renderer/src/lib/attribution.test.mjs
?? apps/renderer/src/lib/audio-rights.mjs
?? apps/renderer/src/lib/audio-rights.test.mjs
?? apps/renderer/src/lib/draw-text.mjs
?? apps/renderer/src/lib/draw-text.test.mjs
?? config/brands/ritual-works.json
?? docs/PRODUCT-ROADMAP.md
?? services/content-engine/data/
?? services/content-engine/src/discover-assets.mjs
?? services/content-engine/src/frame-similarity.mjs
?? services/content-engine/src/frame-similarity.test.mjs
?? services/content-engine/src/inspect-media.mjs
?? services/content-engine/src/media-catalogue.backup.mjs
?? services/orchestrator/
?? services/publisher/
```
