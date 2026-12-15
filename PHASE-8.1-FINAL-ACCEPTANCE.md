# SOCIAL AI STUDIO — PHASE 8.1

## Final Production Acceptance & Controlled Operations

**Baseline:** Phase 8.0
**Date:** 14 December 2026
**Branch:** `main`
**Status:** The application runs locally with authentication, a durable queue, real production runs for both brands, a safe backup/restore path and a verified browser workflow. Nothing is deployed remotely, no account is connected and nothing was published or scheduled.

### Label key used in this report

| Label | Meaning |
| --- | --- |
| **Implemented locally** | Code exists and was exercised on this machine. |
| **Tested only with mocks** | Exercised against a fake HTTP server or a fixture, not the real provider. |
| **Deployed and verified** | Running on a remote host and checked there. |
| **Not implemented** | No code exists. |
| **Blocked by free-tier limits** | A genuine free service cannot meet the need. |

---

## 1. Short answer

Phase 8.1 closed the five Phase 8.0 gaps, produced a real campaign for each brand, and verified the authenticated dashboard in a real browser at four screen widths. Two real defects were found and fixed during the acceptance work:

1. A proposal could pin a creative format that needs live trend evidence. In an offline run the production engine then failed the whole campaign with `CreativeFormatError`. The proposal now states a preference and the engine chooses an eligible format.
2. The top navigation scrolled with a hidden scrollbar below 860 px. At 768 px and 390 px the first and last items were clipped and looked unreachable. It now wraps.

Cloud operation is still **not deployed**. The only zero-cost always-on host (Oracle Cloud Always Free) needs a payment card, and the zero-cost policy forbids payment details. No account, trial or billing was created.

---

## 2. Phase 8.0 gaps closed

| Gap from Phase 8.0 | Change | Evidence | Status |
| --- | --- | --- | --- |
| Sign-in rate limit was in memory and a restart cleared it | Failed sign-in windows are written to `data/auth-throttle.json` (bounded to 500 entries, expired entries dropped on load). The block survives a restart. | `test/phase81.test.mjs` test 1: eight failures, restart, next attempt is `429` with `Retry-After`; the file contains no password text. | **Implemented locally** |
| Backups left out campaign packages and rendered media | A backup now carries every campaign package document (manifest, brief, script, quality, platform copy, logs). Rendering media is indexed by path, size and time. `includeMedia` / `--media` copies video, audio and images within a size limit. | Baseline backup `20261214T165136546Z-9b97d0`: 414 files, 18 packages, 192 media files indexed, media not copied. Test 2 also creates a media-inclusive backup and validates the copied bytes. | **Implemented locally** |
| A restore could overwrite newer analytics or publication records | Each manifest entry records the source `mtimeMs`. Restore keeps any live state file newer than the backup and reports it in `skippedNewer`. Only `force` / `--force` replaces it. | Test 3: newer `analytics.json` and `publications.json` survive a restore. Real acceptance restore returned `skippedNewer: ["jobs.json"]`. | **Implemented locally** |
| Authenticated dashboard was never checked in a browser | Headless Edge over CDP with a real login form, real cookies and a controllable server clock. | 12 screenshots in `tmp/phase81-ui/`: sign-in (desktop and mobile), overview, paused queue, error state, overview and queue at 1024, 768 and 390, expired session. The wrong-password error was checked by text. No console errors; the only failed request is the deliberate `404` for a missing campaign. | **Implemented locally** |
| Deployment configuration was not validated before startup | New `server/config.mjs` validates port, host, auth mode, scrypt hash format, TLS file pair and readability, data/output separation, daily limit and proxy flag, then proves both directories are writable. `server.mjs` exits `1` with one message on any failure. | Test 4: bad port, out-of-range port, remote bind without hash, plain-text hash, half TLS pair, unreadable certificate, unwritable data path, and a real `node server.mjs` run that exits `1` before printing the banner. | **Implemented locally** |

No migration ran and no state file was deleted or rewritten by the gap work. The pre-existing `Phase 8.0` backup and campaign history are intact.

---

## 3. Final capability inventory

| Capability | State | Notes |
| --- | --- | --- |
| Brand profiles | Working | Two brands: `clearskin-ai`, `ritual-works`. Publishing flags are not writable from the UI. |
| Campaign research | Working, live and offline | Keyless public headlines. Live status reported as `live` in this run; no metric is invented. |
| Opportunity scoring | Working | Evidence, confidence and rejection reasons are stored per brand. |
| Campaign proposals | Working with a novelty guard | 2 new proposals for Ritual Works. ClearSkin AI refused a duplicate: every current opportunity was proposed or produced in the last 60 days (`No novel opportunity remains`). |
| Creative decisions | Working | Each proposal and produced plan records why the topic, objective, format, hook, footage policy, music and platform were chosen. |
| Production queue | Working | One real `campaign.mjs` child at a time, durable `jobs.json`, pause/resume, cancel, retry, recovery records. |
| Render pipeline | Working | FFmpeg, 1080×1920, H.264 video with AAC 48 kHz stereo audio, burned-in captions, provenance sidecar. |
| Quality gate | Working | Seven dimensions, threshold 80 for internal review. |
| Human review | Working, two records | A run decision (`accepted` → `approved_for_review`) and a separate campaign review record. Neither opens publishing. |
| Authentication | Working | scrypt hash, server-side sessions stored by SHA-256, 12-hour expiry, CSRF, sign-in throttle. |
| HTTPS | Supported, local only | TLS listener and HSTS verified in Phase 8.0 tests; no certificate deployed. |
| Backup | Working | State, briefs, intelligence, campaign documents, media index; optional media copy. |
| Restore | Working, additive and newer-safe | Pre-restore safety backup, checksum validation, newer state preserved. |
| Diagnostics and health | Working | Dependency checks, disk state, queue state, recovery count. |
| Publishing | **Closed** | `LIVE_POLICY.livePublishingEnabled = false`, enforced in code. Two publication plans remain `blocked` with `publishedAt: null`. |
| Scheduling | **Closed** | `schedulingEnabled = false`. |
| Live platform analytics | **Closed** | Only manual measured imports; one import with all-zero values. |
| Remote deployment | **Not implemented** | Blocked by free-tier limits (Section 7). |

---

## 4. Verified local operating instructions

```bash
# 1. Tests (all six suites)
cd services/orchestrator && npm test
cd apps/renderer && npm test
cd services/content-engine && npm test
cd services/publisher && npm test
cd services/intelligence && npm test
cd apps/dashboard && npm test

# 2. Start the control centre (loopback, open)
node apps/dashboard/server/server.mjs
# http://127.0.0.1:4317

# 3. Start it with authentication (verified in this phase)
node apps/dashboard/scripts/hash-password.mjs      # writes the hash, prints nothing else
DASHBOARD_AUTH_HASH='scrypt$...' node apps/dashboard/server/server.mjs
# open /login, sign in, work, then use "Sign out (operator)"

# 4. Backups
node apps/dashboard/scripts/backup.mjs create --label "before upgrade"
node apps/dashboard/scripts/backup.mjs create --label "with media" --media
node apps/dashboard/scripts/backup.mjs list
node apps/dashboard/scripts/backup.mjs validate <name>
node apps/dashboard/scripts/backup.mjs restore <name> --confirm <name>

# 5. Health and diagnostics
curl http://127.0.0.1:4317/api/health
# authenticated: GET /api/diagnostics, GET /api/overview, GET /api/queue
```

Requirements on this machine: Node.js 24, FFmpeg and ffprobe, Python 3 with OpenCV, a Pexels key only when new footage must be downloaded.

Configuration errors stop the process with one line, for example:

```text
Dashboard could not start: DASHBOARD_PORT must be a whole number, not "eighty".
```

---

## 5. Full end-to-end acceptance

Both brands were exercised independently through the real dashboard API and the real production queue. Publishing stayed closed.

### 5.1 ClearSkin AI

| Step | Result |
| --- | --- |
| Research | `200`, live public sources, 4 opportunities, 0 rejected |
| Proposals | `200`, no new proposal: all topics were proposed or produced in the last 60 days. Two proposals from Phase 7.9 were already `proposed`. |
| Production | `202`, job `job-1797267101744-0e3082`, run `run-1797267101750-*` |
| Outcome | `review_ready`, quality **91** (`strong`), 18.0 s, 6,158,144 bytes, 1080×1920, H.264, AAC 48 kHz stereo, verified render |
| Package | `clearskin-ai-ai-20261214-05`, format `educational-problem-solution`, 7 gates open, `approval_required` |
| Provenance | Render sidecar present, Pexels footage attribution present, audio provenance file present |
| Decision | `accepted` → `approved_for_review` (internal review only) |

### 5.2 Ritual Works

| Step | Result |
| --- | --- |
| Research | `200`, live public sources, 4 opportunities |
| Proposals | `201`, 2 new proposals with evidence and decision records |
| Production, attempt 1 | Failed twice with `CreativeFormatError` (the defect in Section 1). The run became `failed` with a recovery record, not `succeeded`. |
| Fix | Proposal formats that need run-time evidence are now a preference, not a hard pin. |
| Production, attempt 2 | `202`, job `job-1797267115176-95b16c`, outcome `review_ready` |
| Outcome | Quality **89** (`strong`), 14.433 s, 6,181,146 bytes, 1080×1920, AAC 48 kHz stereo, verified render |
| Package | `ritual-works-ai-20261214-03`, format `short-form-tips`, 7 gates open |
| Decision | `accepted` → `approved_for_review` |

### 5.3 Controls

| Check | Result |
| --- | --- |
| Pause | Queue paused through the API and the interface; no job started. |
| Cancel | A queued job was cancelled: `200`, final state `cancelled`. |
| Resume | `200`; the queue control reports `paused: false`. |
| Recovery record | The failed production run is kept as `failed` with a recovery record. `recoveryRequired` on the interrupted record is `0`; one `interrupted` job from the Phase 8.0 crash test remains acknowledged. |
| Backup | Baseline `20261214T165136546Z-9b97d0`, 414 files, 18 packages, 192 media files indexed. |
| Restore | `200`. `skippedNewer: ["jobs.json"]`. Pre-restore backup `20261214T165209603Z-1147dd` created. No campaign was lost. |
| Brand isolation | 48 campaigns total: 44 ClearSkin AI, 4 Ritual Works, 0 mismatched brand ids. Both new campaigns appear only under their own brand. |
| Campaign history | Both new packages are present after the restore. |

No audience metric was created or changed. The only analytics record is a measured all-zero import; no performance improvement is claimed.

---

## 6. Publishing readiness by platform

Inspected from code, the live dashboard services and the local credential vault. No secret value was read, printed or written. The environment contained none of the platform variable names.

| Level | TikTok | Instagram Reels | YouTube Shorts |
| --- | --- | --- | --- |
| Adapter implemented | **Yes** — creator info, Direct Post init, chunked upload, status poll (`services/publisher/src/tiktok.mjs`) | **Yes** — container create, status poll, `media_publish` (`instagram.mjs`) | **Yes** — resumable upload with 308 resume (`youtube.mjs`) |
| Mock-tested integration | **Yes** — 5 tests | **Yes** — 5 tests | **Yes** — 4 tests |
| OAuth configuration ready | **Code ready, not configured.** Needs `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI`. Readiness API reports `configured: false`. | **Code ready, not configured.** Needs `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`. | **Code ready, not configured.** Needs `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI`. |
| Account connection verified | **No.** No token in the vault. | **No.** | **No.** |
| Actual upload verified | **No.** | **No.** | **No.** |
| Actual publication verified | **No.** | **No.** | **No.** |
| Analytics retrieval verified | **No.** Code exists (`analytics-official.mjs`, 5 tests) but is closed by policy. | **No.** Same. | **No.** Same. |

Additional facts:

- TikTok: an unaudited app can only post privately. Direct Post needs app audit approval.
- Instagram: the Graph API fetches a public HTTPS URL. No public media host is configured, so Reels cannot be posted even with a token. The dashboard states this.
- YouTube: resumable upload is direct from the file. A Google Cloud project quota of 10,000 units/day applies; it is unverified for this project.
- Two publication plans exist and both are `blocked`, `publishable: false`, `publishedAt: null`.
- `GET /api/publishing/readiness` returns `livePublishingEnabled: false` and `ready: false` for all three platforms.

**Mock tests are not live integration evidence.** No real network call to a platform was made in this phase.

---

## 7. Cloud decision and remaining blockers

**Decision: keep the application local.** No provider was activated, no card was entered, no billing was enabled.

| Blocker | Detail |
| --- | --- |
| Payment card | Oracle Cloud Always Free (2 OCPU, 12 GB, 200 GB disk, always on) requires a card for identity verification. The zero-cost policy forbids payment details. |
| Free hosts that sleep or lose disk | Render, Fly.io and Railway stop or sleep and do not keep a usable disk. |
| Free hosts too small | Google Cloud e2-micro (1 GB) cannot run FFmpeg renders reliably. |
| Serverless hosts | Vercel, Netlify, Cloudflare, Deno Deploy cannot run a long job with local disk. |
| Worker split | The queue is single-owner. A separate worker service needs a new queue broker: **not implemented**. |
| Oracle capacity | A1 capacity is often unavailable, even with a card. |
| Oracle idle reclaim | An idle instance can be reclaimed after 7 days below 20 % use. |
| Instagram media host | Reels needs a public HTTPS host for the file. None is provisioned. |

What would enable remote operation later:

1. A zero-card host with an always-on process, 2 GB or more RAM, a persistent disk and no forced sleep — or a deliberate policy change to accept Oracle's card verification.
2. A shared queue broker if the worker must run in its own process or container.
3. A small public HTTPS media host for Instagram, plus provider app review.
4. Provider credentials in the deployment environment file, never in Git.

The deployment kit (`deploy/free-vm/`) is ready for that host: systemd units, Caddy HTTPS, a daily backup timer (now with the service environment file) and a health probe.

---

## 8. Security results

| Check | Result |
| --- | --- |
| Password storage | `scrypt$<salt>$<hash>`; a wrong password and a plain-text value are rejected. |
| Unauthenticated API | `401` with `Authentication required.` |
| Unauthenticated page | `302` to `/login`; `/app.js` also redirects. |
| Public routes | Health, session, login, login page, login script, styles, fonts, favicon only. |
| CSRF | Mutation without the header → `403`; with the matching header → `200`. Login itself is CSRF-checked. |
| Sign-in rate limit | 8 failures → `401`, then `429` with `Retry-After`. **The block now survives a restart.** |
| Session cookie | `HttpOnly`, `SameSite=Lax`, `Path=/`, 12 hours, `Secure` under HTTPS. |
| Session storage | SHA-256 `idHash` only; no raw identifier. |
| Session after restart | A saved cookie still returns `200`. |
| Session expiry | Real clock advanced 13 hours: API `401`, browser redirected to `/login`. |
| Sign-out | Button in the real UI → `/login`; the old cookie returns `401`. |
| HTTPS | TLS listener with HSTS verified in Phase 8.0; still no deployed certificate. |
| Startup guard | A non-loopback bind without a hash is refused before listening; bad configuration exits `1`. |
| Media access | Artifacts need a session; `206` byte ranges; traversal returns `404`. |
| Backup content | No credential vault, `.env`, token or secret. Media-inclusive backups still exclude credentials. |
| Secrets in UI | Readiness shows variable names only. The environment check listed zero platform variable names. |
| Browser console | No console errors during the authenticated run. One expected `404` for a deliberately missing campaign. |

Test session and throttle files created by the verification runs were removed from `apps/dashboard/data` after the checks.

---

## 9. Recovery results

| Check | Result |
| --- | --- |
| Real crash recovery (Phase 8.0, unchanged) | Server killed mid-render; job marked `interrupted`, never `succeeded`; retry produced a valid package. |
| Failed production run (this phase) | Two attempts failed with a real error, the run became `failed` with a recovery record and the package was not created. |
| Retry after failure | A new run for the same campaign id succeeded once the defect was fixed; campaign history was kept. |
| Cancellation | A queued job became `cancelled`, not `succeeded`. |
| Queue pause persistence | Pause state is in `jobs.json` and survives a restart. |
| Safe restore | Newer live state is preserved (`skippedNewer`), a pre-restore backup is always created, checksums are verified first. |
| Backup portability | The backup is a plain directory; media-inclusive backups copy the rendered files with checksums. |
| Corrupt state | A corrupt `jobs.json` is preserved and never read as success (existing test). |

One failed run record from the pre-fix defect remains in the Ritual Works workspace. It is visible on purpose and needs an operator acknowledgement or dismissal. It is not counted as success.

---

## 10. Final product audit

| Area | Finding | Action |
| --- | --- | --- |
| Broken workflow | A proposal could pin a trend-dependent format and fail a whole campaign. | **Fixed** in `services/intelligence/src/proposals.mjs`; one new test. |
| Broken layout | Top navigation was clipped at 768 px and 390 px with a hidden scrollbar. | **Fixed** in `styles.css`; all 9 items now visible at 1440, 1024, 768 and 390. |
| Misleading controls | "Pause queue" (production queue) and "Pause automation" (intelligence) are two different controls with similar names. | **Kept, relabelled by context.** The UI states what each one stops. Both leave a running job alone. |
| Duplicate review records | An intelligence run decision and a campaign review record are stored separately. | **Kept and documented.** Neither opens publishing; the campaign record cannot alter `approval.json`. |
| Missing error handling | A missing campaign renders "Could not load this view" with the exact id and a retry button. | Verified in the browser. |
| Unverified claims | The overview states that no platform analytics are queried and no progress is fabricated. The gate panel shows publishing and scheduling disabled. | Verified in text and screenshots. |
| Automation status | Paused/running state, limits, last stage and recovery records are visible in the interface. | Verified. |
| Brand isolation | Campaign lists filter by brand; the API returns 0 mismatched ids. | Verified. |
| Data-loss risk | Restore, cancel and retry paths are now newer-safe and additive. | Verified by tests and a real restore. |
| Dependencies | No new runtime dependency was added. The dashboard remains dependency-free. | Confirmed. |
| Resource use | One render at a time; 899 s of rendered video on disk; backups stay inside `data/backups`. | Confirmed. |

No new feature or roadmap phase was added.

---

## 11. Test results

Every suite was run on this machine after the changes.

| Suite | Passed | Failed |
| --- | --- | --- |
| `services/orchestrator` | 131 | 0 |
| `apps/renderer` | 44 | 0 |
| `services/content-engine` | 66 | 0 |
| `services/publisher` | 78 | 0 |
| `services/intelligence` | 30 | 0 |
| `apps/dashboard` | 66 | 0 |
| **Total** | **415** | **0** |

Phase 8.1 adds 5 tests: 4 in `apps/dashboard/test/phase81.test.mjs` (throttle persistence across restart, campaign-document and media backup, newer-safe restore, configuration validation and real startup failure) and 1 in `services/intelligence/src/proposals.test.mjs` (conditional format preference).

Logs: `tmp-phase81-orchestrator-tests.log`, `tmp-phase81-renderer-tests.log`, `tmp-phase81-content-tests.log`, `tmp-phase81-publisher-tests.log`, `tmp-phase81-intelligence-tests.log`, `tmp-phase81-dashboard-tests.log`.

Browser and acceptance evidence:

- `tmp-phase81-acceptance.log`, `tmp/phase81-acceptance/acceptance.json`
- `tmp-phase81-browser.log`, `tmp/phase81-ui/phase81-ui.json`, 12 PNG screenshots
- `tmp-phase81-platform-audit.log`, `tmp/phase81-audit/platform-audit.json`

---

## 12. Known limitations

1. Publishing, scheduling, live uploads and live platform analytics remain closed by code. No account is connected.
2. A campaign proposal is refused when every current opportunity was used in the last 60 days. ClearSkin AI hit this in this phase. The system prefers no duplicate over a repeat; a new topic must come from fresh research.
3. The queue runs one campaign at a time and is single-owner across processes.
4. The sign-in throttle is per data directory and bounded to 500 entries; it is not shared between hosts.
5. Backups are stored inside the data directory. An off-site copy is manual. Media is copied only with `--media`, inside a 2 GiB default limit.
6. Restore keeps newer state unless `force` is used, so a restore may intentionally skip a file. The response lists every skipped file.
7. A failed run record from the pre-fix defect remains and needs an operator acknowledgement.
8. No uptime monitor, no provider sleep detection and no remote deployment exist.
9. The system cannot measure real performance until a platform account is connected and content is published by a person.
10. The browser check used headless Edge. It is a real browser, but no screen reader or touch-device test was run.

---

## 13. Exact Git status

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
?? PHASE-7.8-REAL-PLATFORM-CONNECTIVITY.md
?? PHASE-7.9-AUTONOMOUS-CAMPAIGN-INTELLIGENCE.md
?? PHASE-8.0-CLOUD-DEPLOYMENT.md
?? PHASE-8.1-FINAL-ACCEPTANCE.md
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
?? deploy/
?? docs/PRODUCT-ROADMAP.md
?? services/content-engine/data/
?? services/content-engine/src/discover-assets.mjs
?? services/content-engine/src/frame-similarity.mjs
?? services/content-engine/src/frame-similarity.test.mjs
?? services/content-engine/src/inspect-media.mjs
?? services/content-engine/src/media-catalogue.backup.mjs
?? services/intelligence/
?? services/orchestrator/
?? services/publisher/

52 lines. This includes all uncommitted work from earlier phases. Phase 8.1 adds one untracked report file and changes inside the already-untracked `apps/dashboard/`, `services/intelligence/` and `deploy/` trees.
```

No file was staged, committed, pushed, reset, rebased or deleted with Git. The only files removed during this phase were the test session and throttle files that the verification runs created (`apps/dashboard/data/auth-sessions.json`, `apps/dashboard/data/auth-throttle.json`). No campaign, brief, review, analytics or publication record was deleted.

### Files changed by Phase 8.1

| File | Change |
| --- | --- |
| `apps/dashboard/server/auth.mjs` | Persisted, bounded sign-in throttle; loads expired entries out. |
| `apps/dashboard/server/backup.mjs` | Campaign documents, media index, optional media copy, newer-safe restore. |
| `apps/dashboard/server/config.mjs` | New deployment configuration validation and path writability check. |
| `apps/dashboard/server/server.mjs` | Uses the validator; exits `1` with one message on any configuration error. |
| `apps/dashboard/server/app.mjs` | Backup store passes output root, `includeMedia`, `maxMediaBytes`, `force`. |
| `apps/dashboard/server/api.mjs` | Backup create and restore accept the new options. |
| `apps/dashboard/scripts/backup.mjs` | `--media`, `--max-media-mb`, `--force`, `--out`; clearer list output. |
| `apps/dashboard/public/styles.css` | Navigation wraps below 860 px instead of hiding items. |
| `apps/dashboard/test/phase81.test.mjs` | New: 4 Phase 8.1 tests. |
| `services/intelligence/src/proposals.mjs` | Conditional creative formats become a preference, not a hard pin. |
| `services/intelligence/src/proposals.test.mjs` | New test for the conditional format rule. |
| `deploy/free-vm/social-ai-studio-backup.service` | Loads the service environment file. |
| `deploy/free-vm/README.md`, `apps/dashboard/README.md`, `README.md` | Backup, media and restore documentation. |
| `PHASE-8.1-FINAL-ACCEPTANCE.md` | This report. |

---

## 14. Boundaries kept

- Publishing, scheduling, uploads and public posts: **none**. Two plans stay `blocked` with `publishedAt: null`.
- No platform credential, token or secret was read, printed or written. The environment check returned zero platform variable names.
- No account, trial, billing, payment detail or paid service was activated.
- No Cloudflare R2 and no unrelated project.
- No staging, commit, push, reset, rebase or destructive clean-up.
- Existing campaign history, reviews, analytics and briefs were preserved. Two campaigns and their packages were added.
- The dashboard is stopped; no control-centre port is listening.
- The local workflow still starts with `node apps/dashboard/server/server.mjs`.

**Stop after Phase 8.1. No Phase 8.2 was started and no roadmap was extended.**
