# SOCIAL AI STUDIO — PHASE 8.0

## Cloud Deployment & Continuous Operation

**Baseline:** Phase 7.9
**Date:** 14 December 2026
**Branch:** `main`
**Status:** Security, persistence, queue control and deployment files are **implemented and tested locally**. No cloud provider was activated. Remote operation is **blocked by the zero-cost policy**, because the only viable free host requires a payment card.

Publishing and scheduling stay disabled. No public post, upload, schedule or platform API call was made.

---

## 1. Short answer

The application can run remotely at zero cost in one place only: an Oracle Cloud Always Free Arm server. That service needs a credit or debit card for identity verification. The Phase 8.0 policy forbids entering payment details, so I did not create an account and did not deploy.

Every other free host I checked either sleeps, has no persistent disk, has too little memory, forbids long running jobs, or needs a card. None can host a real video render worker and keep campaign data.

I did the work that does not need the card:

- authentication, sessions, CSRF checks, sign-in rate limits and HTTPS support;
- a startup guard that refuses an open non-local port;
- a persisted queue pause and resume control;
- a daily production limit;
- backup of intelligence state, and protection of the credential vault;
- a free-VM deployment kit with systemd units, Caddy HTTPS and backup timer;
- a real end-to-end run, a forced crash, a restart and a successful retry.

---

## 2. Feasibility audit of the existing application

| Area | Finding |
| --- | --- |
| Dashboard and API entry | `apps/dashboard/server/server.mjs` starts `createDashboard()` in `app.mjs`. `api.mjs` has 60+ routes under `/api/*` plus `/oauth/<platform>/callback`. |
| Worker | The queue in `jobs.mjs` spawns one real `services/orchestrator/src/campaign.mjs` child at a time. It is supervised by the dashboard process. |
| Recovery | A durable state machine in `jobs.json`, instance lock, child PID identity checks and startup reconciliation already existed. A worker crash becomes `interrupted`, never `succeeded`. |
| Persistent state | `apps/dashboard/data/jobs.json`, `reviews.json`, `analytics.json`, `publications.json`, `briefs/`, `intelligence/brands/`, `credentials/` (encrypted tokens) and `exports/campaigns/<id>/` packages. |
| Rendered media | 653 MB in `exports`, 352 MB in `assets` on this machine. A real 18-second campaign produced a 10,129,793-byte MP4. |
| FFmpeg and Python | FFmpeg, FFprobe and Python with OpenCV are required. All three were present and reported by diagnostics. |
| OAuth callbacks | The publisher validates an exact HTTPS redirect path, with HTTP allowed only on loopback. Callbacks arrive on the same host, so the TLS host name must be stable. |
| Environment | Existing variables: `DASHBOARD_HOST`, `DASHBOARD_PORT`, `PEXELS_API_KEY`, `MEDIA_PUBLIC_BASE_URL`, font overrides. Phase 8.0 adds auth, TLS, data path and limit variables. |
| Resource need | One 9:16 render at a time. 2 OCPU and 12 GB is enough. Two at once is not supported. |
| Hard constraint | The queue is single-owner: one process and one lock per data directory. The worker cannot be split into a second service without a new queue broker. |

---

## 3. Free hosting research (checked 14 December 2026)

| Provider | Free limit | Always on | Disk | Real verdict |
| --- | --- | --- | --- | --- |
| **Oracle Cloud Always Free** (Ampere A1) | 2 OCPU + 12 GB total, 200 GB block storage, 10 TB egress/month | Yes | Yes, 200 GB | **Only viable option.** Needs a card. Capacity is often full. Idle instances may be reclaimed after 7 days below 20% use. Home region is fixed. |
| Render free web service | 512 MB, 0.1 CPU, 750 hours/month, 5 GB bandwidth | No, sleeps after 15 idle minutes | No, ephemeral | Not viable. |
| Fly.io free plan | $5 usage credit, 3 Machines, 5 GB volumes | No, Machines stop after 5 minutes without a card | 5 GB | Not viable. |
| Railway free plan | $1 usage/month | No, sleeps after 5–10 minutes | Kept | Not viable. |
| Google Cloud e2-micro always free | 1 GB RAM, 30 GB disk, us-west1 | Yes | 30 GB | Too tight for FFmpeg. |
| Vercel, Netlify, Cloudflare Pages/Workers, Deno Deploy | Request and CPU limits, no disk | No | No | Cannot run FFmpeg or the queue. |
| GitHub Codespaces | 60 core-hours/month | No, stops when idle | No | Not a server. |

Sources:

- Oracle Always Free resources — <https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm>
- Oracle limits halved in June 2026, 2 OCPU / 12 GB — <https://fastero.com/blog/oracle-cloud-free-tier>
- Render free service sleeps and has no disk — <https://render.com/docs/free>
- Fly.io free plan stops Machines without a card — <https://docs.fly.io/about/free-plan>
- Free-tier comparison, December 2026 — <https://flaviocopes.com/hosting-free-tiers/>

**Exact blocker.** Oracle requires a card. The brief forbids payment details. There is no zero-card provider with an always-on process, a persistent disk and enough memory for FFmpeg. I did not activate a paid resource, a trial or billing.

---

## 4. Deployment architecture (designed, not activated)

```
Internet
  │ :443 / :80
  ▼
Caddy  ── free Let's Encrypt certificate, HSTS, bounded JSON log
  │ 127.0.0.1:4317 (never public)
  ▼
Node 24 process: dashboard + API + OAuth callbacks + worker
  │ one campaign at a time, durable queue, one instance lock
  ▼
/var/lib/social-ai-studio
  ├── data/            jobs, briefs, reviews, analytics, intelligence, backups
  └── exports/campaigns/<id>/   packages and MP4 files
```

| Part | Design | Status |
| --- | --- | --- |
| Web dashboard and API | Caddy HTTPS in front of the loopback Node server | Files written; not deployed |
| Background worker | Orchestrator child, supervised and recovered by the queue | Works locally |
| Separate worker service | Needs a shared queue broker; the current queue is single-owner | **Not implemented** |
| Persistent data | Block storage outside the code directory | Supported by `DASHBOARD_DATA_DIR`; tested |
| Media storage and delivery | Local files, streamed after authentication with byte ranges | Tested locally |
| OAuth callback | Same HTTPS host, exact path validation | Existing code; no live provider |
| Monitoring and recovery | systemd restart, `/api/health`, `healthcheck.sh`, Operations view | Files written; not deployed |

The deployment kit is in `deploy/free-vm/`:

- `README.md` — provider facts, install, migration, rollback and recovery test.
- `install.sh` — user, directories, code copy, units. It does not start the service.
- `social-ai-studio.service` — hardened unit, restart on failure, writable state only.
- `social-ai-studio-backup.service` and `.timer` — daily backup, keep 14.
- `Caddyfile` — automatic HTTPS, HSTS, loopback proxy.
- `social-ai-studio.env.example` — auth hash, TLS, paths and limits.
- `healthcheck.sh` — read-only probe with exit codes.

---

## 5. What changed

### New files

| File | Purpose |
| --- | --- |
| `apps/dashboard/server/auth.mjs` | scrypt password hash, server-side sessions stored by SHA-256 hash, CSRF tokens, sign-in rate limit, cookie helpers |
| `apps/dashboard/public/login.html` | Sign-in page |
| `apps/dashboard/public/login.js` | Sign-in request with CSRF header |
| `apps/dashboard/scripts/hash-password.mjs` | Hidden-input hash generator for `DASHBOARD_AUTH_HASH` |
| `apps/dashboard/scripts/backup.mjs` | Operator create, list, validate, restore and prune tool |
| `apps/dashboard/test/cloud.test.mjs` | 9 Phase 8.0 tests |
| `deploy/free-vm/*` | 8 deployment and operations files |
| `PHASE-8.0-CLOUD-DEPLOYMENT.md` | This report |

### Modified files

| File | Change |
| --- | --- |
| `apps/dashboard/server/app.mjs` | Auth gate, login/logout/session routes, CSRF check, HTTPS listener, HSTS, non-loopback guard, data path option |
| `apps/dashboard/server/server.mjs` | Environment config, auth requirement, TLS, data and export paths, daily limit, clear startup errors |
| `apps/dashboard/server/api.mjs` | `/api/queue`, `/api/queue/pause`, `/api/queue/resume` |
| `apps/dashboard/server/jobs.mjs` | Persisted pause state, resume, optional daily job limit, diagnostics |
| `apps/dashboard/server/backup.mjs` | Intelligence JSON, analytics and publications in backups; credential vault excluded; safer restore |
| `apps/dashboard/public/app.js` | CSRF header, 401 redirect, sign-out control, queue pause/resume UI |
| `apps/dashboard/public/index.html` | Sign-out button, control-surface label 8.0 |
| `apps/dashboard/public/styles.css` | Sign-in page styles |
| `README.md`, `apps/dashboard/README.md` | Remote operation and backup documentation |

No secret, `.env`, token or key was read or written by this work.

---

## 6. Security evidence

| Check | Evidence |
| --- | --- |
| Password storage | `scrypt$<salt>$<hash>`; a wrong password is rejected; a stored plain value is rejected. |
| Unauthenticated API | `GET /api/jobs` → **401** `Authentication required.` |
| Unauthenticated page | `GET /` → **302** `/login`; `GET /app.js` → **302**. |
| Public routes | `/api/health`, `/api/auth/session`, `/api/auth/login`, `/login`, `/login.js`, `/styles.css`, fonts and favicon only. |
| CSRF | `POST /api/queue/pause` without the header → **403**; with the matching header → **200**. |
| Sign-in rate limit | 8 failed attempts return 401, then **429** with `Retry-After`. |
| Session cookie | `HttpOnly`, `SameSite=Lax`, `Path=/`, 12-hour expiry, `Secure` under HTTPS or a trusted HTTPS proxy. |
| Session storage | `auth-sessions.json` stores `idHash` (SHA-256), user, IP and times. A test asserted no raw identifier. |
| Session after restart | A saved cookie still returned **200** after a full dashboard restart. |
| HTTPS | A real self-signed TLS listener served `/api/health` with **200** and `Strict-Transport-Security: max-age=31536000`. |
| Open port guard | `start({ host: "0.0.0.0" })` without a hash is refused **before listening**. |
| Media path traversal | `?path=../../../../.env` and encoded variants → **404**. Artifacts require a session: **401** without one. |
| Media access | Byte-range request returned **206**, `video/mp4`, 2,048 bytes, `Content-Range: bytes 0-2047/10129793`. |
| Secrets in backups | 37-file backup contained no `credentials/` path and no credential text. |
| CSP and headers | Existing CSP, `nosniff`, no-referrer and same-origin policy remain; HSTS is added when TLS is on. |
| Login UI | Headless Edge screenshot viewed at `tmp/phase80-ui/login.png`. The page renders, the password field is focused and the sign-in button is visible. |

The authenticated dashboard screens were **not** viewed in a browser. The sign-out button and pause banner were added but not visually checked.

---

## 7. Continuous operation evidence

| Control | Evidence |
| --- | --- |
| Health check | `/api/health` returned `ok: true`, no active job, publishing and scheduling false, during the real run. |
| Queue persistence | Pause state saved as `control: { paused, pausedAt, pausedBy, maxJobsPerDay }`; it was still paused after a server restart. |
| Queue pause | A job enqueued while paused stayed `queued` and did not start. Resume started it. Test 8 also covers a restart while paused. |
| Daily limit | With `DASHBOARD_MAX_JOBS_PER_DAY=2`, a new job was refused: `429`, `The daily production limit is reached (8/2 jobs in 24 hours).` |
| Forced crash recovery | The server was killed while a render ran. On restart the job was `interrupted`, not successful: child PID 26360, child not alive, staging present, no package. |
| Operator recovery | Acknowledge returned **200**; retry created a new job; that job **succeeded** with quality 68 and a verified package. |
| Diagnostics | Service status `ok`, Node/FFmpeg/FFprobe/Python available, disk not low, two backups, publishing and scheduling false. |
| Failure logs | The queue keeps up to 500 log lines per job and a `lastError` record with stage and exit code. |
| Sleep and quota status | **Not implemented.** No provider is deployed, so there is no provider-sleep or quota signal to show. |

### Real campaign run

- Campaign: `phase80-cloud-check`, brand ClearSkin AI, offline creative mode, no media download.
- States: `queued → starting → running → succeeded`; 100%; 18.067 seconds of video.
- Package: quality 68, 32 artifacts, status `approval_required`, publishing false.
- The package is below the internal 80 acceptance threshold, so it is not marked ready. That is the existing quality policy, not a deployment fault.

---

## 8. Data, recovery and rollback

- Jobs are written atomically. A corrupt file is preserved and never read as success.
- Backups now include `jobs.json`, `reviews.json`, `analytics.json`, `publications.json`, briefs and intelligence JSON. Files above 5 MB and non-JSON intelligence files are skipped.
- Restore validates every checksum, creates a pre-restore safety backup, overwrites the four state files atomically and only adds missing briefs/intelligence files. It never replaces a newer workspace.
- Campaign packages are not in the backup. The README documents a separate `rsync` copy.
- Migration: stop the local server, copy `apps/dashboard/data` and `exports/campaigns`, fix ownership, start the service. Active jobs are reconciled as interrupted.
- Rollback: restore the previous code directory, keep `/var/lib/social-ai-studio` unchanged, start the service. Restore a named backup only if state must also be rolled back.
- Real backup created on this machine: `20261214T155501967Z-20be33`, 37 files, validation `valid: true`, no credentials. Restore itself was tested only in an isolated directory, not against the live data.

---

## 9. Tests

| Suite | Result |
| --- | --- |
| `services/orchestrator` | 131 passed |
| `apps/renderer` | 44 passed |
| `services/content-engine` | 66 passed |
| `services/publisher` | 78 passed |
| `apps/dashboard` | **62 passed** (53 existing + 9 new) |
| `services/intelligence` | 29 passed |
| **Total** | **410 / 410 passed** |

New tests in `apps/dashboard/test/cloud.test.mjs`:

1. scrypt hashing rejects a wrong password;
2. unauthenticated requests are rejected and health stays public;
3. login, CSRF enforcement and logout over real HTTP;
4. repeated failed sign-ins are rate limited;
5. a session survives a dashboard restart;
6. real HTTPS with HSTS and the sign-in page;
7. a non-loopback bind without auth is refused;
8. queue pause survives a restart and blocks starts;
9. backups include intelligence state and exclude credentials.

The full test commands and logs are in `tmp-phase80-*.log`.

---

## 10. Acceptance tests

| # | Requirement | Result |
| --- | --- | --- |
| 1 | Remote dashboard over HTTPS | **Not deployed.** Real HTTPS was verified on loopback with a self-signed certificate. |
| 2 | Authentication and rejection | **Verified:** 401, 302, 403, 429. |
| 3 | Persistent data after restart | **Verified:** sessions and pause state survived; jobs.json reloaded. |
| 4 | Worker restart and recovery | **Verified:** forced kill, interrupted state, retry succeeded. |
| 5 | Queue pause/resume | **Verified:** API, persistence and real job start after resume. |
| 6 | One complete real campaign run | **Verified locally:** `phase80-cloud-check`, quality 68, 32 artifacts. No cloud quota was used. |
| 7 | Video and artifact access | **Verified:** 206 range stream and 32 artifacts; traversal blocked. |
| 8 | Backup and restore | **Backup verified on real data; restore verified in isolation.** |
| 9 | No data leakage or exposed credentials | **Verified locally:** no secret read, no credential in backup, public health only. |
| 10 | No unexpected billing | **Verified:** no account, trial, billing or paid resource was started. |

---

## 11. Status by category

**Implemented locally**

- Authentication, sessions, CSRF, sign-in rate limit, secure cookies.
- HTTPS listener, HSTS, proxy trust, non-loopback startup guard.
- Persisted queue pause/resume and a daily production limit.
- Backup of intelligence/analytics/publications; credential exclusion.
- Deployment kit, systemd units, Caddy config, health probe, operator backup tool.

**Deployed and verified**

- Nothing. No server, domain, certificate or provider account exists.

**Tested only locally**

- Everything in the list above, including the real campaign run, crash recovery and HTTPS.

**Not implemented**

- A separate worker service with a shared queue broker.
- Provider sleep or quota detection.
- Automatic off-site backup upload.
- Remote browser verification of the authenticated dashboard.

**Blocked by free-tier limits**

- Always-on remote operation. Oracle requires a card; no other free host has disk, memory and an always-on process.
- Oracle A1 capacity in busy regions may not be available, even with a card.
- Oracle may reclaim an idle instance.

---

## 12. Remaining risks

- A stolen session cookie is valid for 12 hours. HTTPS is required in any deployment.
- The sign-in limiter is in memory, so a process restart clears it.
- The queue allows one render at a time; a second simultaneous render is not supported.
- Restoring older `analytics.json` or `publications.json` can replace newer rows. The exact backup name must be typed to confirm.
- Campaign packages are outside the backup. A separate copy is required.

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
```

51 lines. This includes earlier phases. Phase 8.0 adds `deploy/` and this report, and changes inside the already-untracked `apps/dashboard/`, plus `README.md`.

No file was staged, committed, pushed, reset, rebased or deleted by this phase.

---

## 14. Boundaries kept

- Publishing disabled. `publications.json` still has two plans with `status: "blocked"` and `publishedAt: null`.
- Scheduling disabled.
- No platform credential, token or secret was read, printed or written.
- No Cloudflare R2 and no unrelated project.
- Existing local workflow still starts with `node apps/dashboard/server/server.mjs`.
- Existing campaign history was preserved; the two new packages were added.
- Dashboard stopped; port 4318 is closed (only `TIME_WAIT` sockets remain).
- Nothing was staged, committed, pushed, reset, rebased or cleaned up with Git.

**Stop after Phase 8.0. Phase 8.1 was not started.**
