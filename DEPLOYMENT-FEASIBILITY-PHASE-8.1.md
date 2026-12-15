# Deployment Feasibility — Social AI Studio (Phase 8.1 codebase)

Date: 14 December 2026
Scope: read-only assessment. No DNS change, no service signup, no billing, no secrets exposed, no accounts connected, no posts published, no commit or push.

---

## 1. Verdict

**B — Conditional yes.**

Autonomous operation with the PC switched off **is** possible at $0 with no card, but **not** as an always-on server. It is possible as a **scheduled batch pipeline**:

> GitHub Actions (the compute) → Cloudflare KV + Worker (public media host) → GitHub state branch (job state) → TikTok / Instagram / YouTube APIs.

What this does **not** give you:

- An always-on dashboard you can open from any device at any time.
- A job that starts the moment it is scheduled (Actions cron is best-effort, often 5–30 minutes late).
- More than about **150 campaigns a month** on the free compute allowance.

What it **does** give you:

- Campaigns produced and published daily while you travel, with the PC off.
- Real recurring free quotas, no card, no trial, no auto-charge path.
- Safe stop: when a quota is reached the run exits before publishing and the job stays queued.

There is no provider that gives a genuinely always-on virtual machine with disk, FFmpeg and Python for $0 **without** a card. Every candidate (Oracle Always Free, Google e2-micro, AWS Free Tier) requires a card for identity at signup. That single policy point is what separates B from A.

---

## 2. What the code actually requires

Checked in the repository, not assumed:

| Requirement | Evidence | Consequence |
|---|---|---|
| Node.js process that spawns children | `apps/dashboard/server/jobs.mjs` spawns `services/orchestrator/src/campaign.mjs` with `process.execPath` | Rules out Cloudflare Workers (no child processes) |
| FFmpeg binary | `services/orchestrator/src/render.mjs`, `process-control.mjs` | Needs a real machine image with FFmpeg |
| Python 3 + OpenCV + numpy | `services/content-engine/src/motion-analysis.py` imports `cv2`, `numpy` | Needs `pip install opencv-python-headless numpy` on first run |
| Local JSON state on disk | `apps/dashboard/data/` — 48 MB, `jobs.json` 656 KB, `campaign-store.mjs` | Stateful; an ephemeral runner must fetch and re-persist state |
| Single-owner lock | `apps/dashboard/server/instance-lock.mjs` | Prevents two runners colliding; must become a state-store lock |
| Exported media on disk | `exports/` — 727 MB, MP4 files about 11 MB each | Media must leave the machine, or it is lost |
| Public HTTPS video URL for Instagram | `services/publisher/src/instagram.mjs` rejects non-HTTPS with `public_url_required` | Instagram is the only platform that needs a public host |
| TikTok and YouTube | `tiktok.mjs` uses `FILE_UPLOAD`; `youtube.mjs` uses resumable upload | These two need no public host at all |
| No internal scheduler | no `setInterval`/cron in `apps/dashboard/server` | Scheduling must be external — which suits a batch runner |

`exports/` is 727 MB and `apps/dashboard/data/` is 48 MB. Neither fits in Git. This decides the storage design.

---

## 3. Recommended architecture

```
            ┌──────────────────────────────────────────────┐
  cron ───► │ GitHub Actions (ubuntu-latest), every 6 h    │
            │  ffmpeg + python3 preinstalled               │
            │  1. restore state from `studio-state` branch │
            │  2. take job lock, pick due jobs             │
            │  3. run campaign.mjs (acquire → render)      │
            │  4. publish: YouTube upload, TikTok upload   │
            │  5. upload MP4 to KV, publish Instagram      │
            │  6. write state back, release lock           │
            └───────┬───────────────┬──────────────────────┘
                    │               │
        ┌───────────▼──────┐   ┌────▼─────────────────────┐
        │ Cloudflare KV    │   │ `studio-state` branch     │
        │ + Worker         │   │ jobs.json, campaign JSON, │
        │ media.<domain>   │   │ encrypted token vault     │
        │ signed, expiring │   │ (no media, no MP4)        │
        └───────────┬──────┘   └───────────────────────────┘
                    │
        Instagram fetches https://media.<domain>/m/<token>.mp4
```

### Layer by layer

**Trigger — GitHub Actions `schedule`.**
Free for private repositories at 2,000 Linux minutes per month, no card. FFmpeg 6/7 and Python 3.12 are already on `ubuntu-latest`. One extra step installs `opencv-python-headless numpy`. Prove-out already exists: run `48879455962` produced a verified 1080×1920 MP4 in 10 m 40 s.

**Compute — the existing campaign pipeline, unchanged.**
The run only needs a new thin entry point (a "headless runner") that calls the existing modules. No change to `services/orchestrator/` or `services/publisher/` logic. This is new code, so it needs your approval before it is written.

**State — a dedicated private Git branch `studio-state`.**
`jobs.json` (656 KB) plus per-campaign JSON fits comfortably. Media never goes here. Advantages over a database: no new service, no new quota, and the automatic commit also keeps the scheduled workflow enabled (GitHub disables schedules after 60 days without repository activity). Limit: the branch grows, so old campaign JSON must be pruned or archived monthly.

Alternative if Git-based state feels wrong: Cloudflare D1 (5 GB, 5 M reads/day, 100 k writes/day, no card). It needs a schema mapping for the file-based store, so it is more work.

**Public media — Cloudflare Worker + KV.**
This is the answer to item 4. Workers KV free tier: 1 GB storage, 100 k reads/day, 25 MiB per value. A rendered MP4 is about 11 MB, so it fits. A Worker streams the value and validates the **existing** HMAC token from `services/publisher/src/media-delivery.mjs`. Streaming a stored blob uses almost no CPU, so the 10 ms CPU limit is not a problem. The URL becomes `https://media.<domain>/m/<token>.mp4`, which satisfies Instagram's HTTPS rule.

Ruled out: Cloudflare R2 — activation requires a payment method. Cloudflare Pages — 20,000-file cap per deployment and whole-site redeploy makes rolling media storage awkward, though it is a valid fallback for a small fixed catalogue.

**Dashboard UI — not always-on.**
The Node dashboard needs a session, an API and a live process. There is no free always-on host without a card. Realistic use: run it locally when you want to review, or expose it through a Cloudflare Tunnel for a short session. The autonomous pipeline does not need it. **Accept this limitation or the architecture does not hold.**

**OAuth — connect once, reconnect rarely.**
Callbacks stay `https://studio.britechapps.com/oauth/{tiktok,instagram,youtube}/callback`. Connect accounts during a session when the dashboard is reachable. After that, publishing uses refresh tokens held in the encrypted vault. Caveat: the vault is excluded from backups by design (`apps/dashboard/server/backup.mjs`), and refresh tokens rotate. The vault must therefore be persisted encrypted in the state branch or KV, and `credentials.key` must live in Actions secrets. That is a real security decision, not a detail — encrypted secrets would then exist in private Git history.

---

## 4. Free quota limits that shape the design

| Resource | Free limit | Effect on this design |
|---|---|---|
| GitHub Actions (private) | 2,000 min/month, 6 h/job, 500 MB artifacts | About 150–200 campaigns/month at 10–13 min each. **Cap publishes at 5 per day**, not 8. |
| Actions cron | Best-effort, often 5–30 min late | Not for second-precision scheduling. Fine for daily posting. |
| Actions idle policy | Schedules pause after 60 days of no repo activity | The state-branch commit each run keeps it alive. |
| Workers | 100 k req/day, 10 ms CPU, 128 MB | Fine for streaming media. Cannot run the pipeline. |
| Workers KV | 1 GB, 100 k reads/day, 25 MiB/value | About 90 videos live. Prune after publish. |
| Pexels API | 200 req/hour, 20 k/month | Already sufficient for the observed acquisition volume. |
| Repository | 100 MB per file, soft 1 GB repo | Media must never be committed. JSON state only. |

Quota exhaustion behaviour: read current usage at the start of the run. If any quota is at or above 90 %, do not start the campaign; mark the job `paused_quota` and record it for notification. No free service can charge you without a card, so there is no path to an unexpected bill — the risk is only a missed post.

Notification without a paid channel: the run writes a `needs_attention` file to the state branch and, optionally, opens or comments on a GitHub issue in the same private repo. You get an email from GitHub. No extra service, no card.

---

## 5. Can it continue with the PC switched off?

| Task | PC off? | Note |
|---|---|---|
| Scheduled campaign acquisition and render | Yes | Runs on the Actions runner |
| YouTube and TikTok publish | Yes | Direct upload, no public URL |
| Instagram publish | Yes | Needs the KV + Worker media host |
| Daily post cap, retry, backoff | Yes | Enforced in state |
| Backup of JSON state | Yes | Git history is the backup |
| Backup of media | Partly | Only media kept in KV survives; exports on the PC do not |
| Open the dashboard, review, approve | **No** | Needs the PC or a tunnel session |
| Connect a new social account | **No** | Needs a live callback |
| Immediate ad-hoc render | **No** | Waits for the next schedule, or a manual dispatch from your phone (GitHub mobile app works) |

Retry detail: a failed platform upload retries on the next run, up to 3 attempts, then the job goes to `failed`. A render failure retries once in the same run, because runner time is the scarce resource.

---

## 6. Exact setup requirements (not executed)

1. Commit and push the untracked production source — `apps/dashboard/`, `services/orchestrator/`, `services/publisher/`, `services/intelligence/`, `deploy/`. **This is currently forbidden and Step 0 blocks everything.** Actions cannot run code that is not in the repository.
2. Create branch `studio-state` with `apps/dashboard/data/jobs.json` and campaign JSON only.
3. Add secrets: `DASHBOARD_AUTH_HASH`, `PEXELS_API_KEY`, `CREDENTIALS_KEY`, `MEDIA_SIGNING_KEY`, `TIKTOK_CLIENT_ID/SECRET`, `INSTAGRAM_CLIENT_ID/SECRET`, `YOUTUBE_CLIENT_ID/SECRET`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `KV_NAMESPACE_ID`.
4. New GitHub Actions workflow with `schedule` + `workflow_dispatch` that runs the headless runner.
5. New Worker script (new file, existing logic untouched) that validates the HMAC token and streams from KV.
6. DNS: one record **specified, not created** — `CNAME media → <worker-subdomain>.workers.dev`, proxied, TTL Auto. The dashboard CNAME `studio` stays as it is.
7. Authorise the redirect URIs above in each platform console.
8. Set `LIVE_POLICY` publishing to enabled only after a dry run passes. It stays closed until then.

---

## 7. Honest gaps

- The Actions batch model is **unverified** for a full campaign. The evidence is one render workflow that passed, not a publish run.
- The KV + Worker media route does not exist yet. The `/oauth-media/<token>` URL is generated but nothing serves it.
- Actions cron delay, and the 60-day schedule pause, are documented GitHub behaviour, not measured here.
- No card was added, no service registered, no tunnel opened, no DNS record created, no account connected, no post published, and nothing committed or pushed.
- The single change that would upgrade this verdict from B to A is adding a card for identity verification at a provider with a free VM tier. That contradicts your policy, so it stays out.

---

## 8. Decision needed

Approve or reject three points, in this order:

1. **Remote access vs. remote hosting** — accept that the interactive dashboard is not always-on.
2. **Commit and push** the untracked production source and the `studio-state` branch.
3. **New code** — the headless runner, the Worker, and the encrypted vault persistence in a private branch.

Without 1–3, nothing can run while the PC is off, at any price.
