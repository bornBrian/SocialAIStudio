# SOCIAL AI STUDIO — DEPLOYMENT EXECUTION READINESS

**Date:** 14 December 2026
**Repository:** `D:\SocialAIStudio` — `github.com/bornBrian/SocialAIStudio` (private, confirmed: unauthenticated API and web returns `404`)
**Target hostname:** `studio.britechapps.com`
**Phase status:** Phase 8.1 accepted. No product-development phase was started. No application code was changed.
**Scope:** architecture, evidence and next commands only. No DNS record was created. Nothing was staged, committed, pushed, reset or rebased. No content was published.

---

## 1. Verdict

**Conclusion: C — the required always-on production worker and automatic public media delivery cannot be achieved under the no-card, zero-additional-billing restrictions.**

The narrow B-shaped path exists, but it is not remote production:

| Claim | Result | Evidence |
| --- | --- | --- |
| Full product runs on remote compute at zero cost | **No** | Section 5 |
| Dashboard is reachable at `studio.britechapps.com` | **Yes, conditionally** | Cloudflare Tunnel to this Windows PC; the PC must stay on. This is remote access, not remote hosting. |
| Some automation runs remotely | **Yes** | The existing GitHub Actions render workflow completed in 10 m 40 s and produced a verified 1080×1920 MP4 (`.cloud-preview/PREVIEW-REPORT.md`) |
| Always-on campaign queue runs remotely | **No** | Queue spawns a long-lived child, owns a lock and writes JSON state to disk; Workers cannot start processes and have no persistent disk |
| Instagram can fetch a generated video | **No, today** | App generates `/oauth-media/<token>` but no route serves it; `/api/media/preview/<token>` requires a login session |
| Zero-cost public object storage | **No** | R2 needs a payment method; the brief also forbids touching the other project's R2 |
| Zero-cost static public video host | **Yes, limited** | Cloudflare Pages free plan, 25 MiB per file, public and non-expiring until the deployment is deleted |

So: **A is not possible.** The dashboard does not run on any no-card remote runtime without a rewrite. **C applies to the production worker and to automatic Instagram delivery.** The B-shaped version — tunnel plus GitHub Actions renders — is viable but keeps the PC as the server and does not remove the daily operating dependency.

One fact makes every GitHub-based plan impossible today:

> `apps/dashboard/`, `services/orchestrator/`, `services/publisher/`, `services/intelligence/` and `deploy/` are **untracked**. `git ls-files` returns **0** files for each. The private repository does not contain the dashboard, the queue, the publishing adapters or the deployment files. A workflow can only render with the older content-engine code.

The production source is the working tree at `HEAD dac461dc1f99a9741c8a0a5029ce8c0da8f68972` plus uncommitted and untracked files. A commit and push are required before any remote build. The brief forbids them in this phase, so deployment stops at Step 0 until you approve.

---

## 2. Exact production source

| Item | Value |
| --- | --- |
| Branch | `main` |
| HEAD | `dac461dc1f99a9741c8a0a5029ce8c0da8f68972` — `fix: harden media provenance and Linux caption rendering` |
| Working tree | Dirty. 25 modified tracked files, 5 deleted Phase 4 report files, many untracked directories |
| Runtime | Node `v24.21.0`, FFmpeg `8.0.1`, Python `3.14.4`, `ffprobe`, OpenCV/NumPy for motion analysis |
| Dashboard dependencies | None. Built-in Node modules only (`node:http`, `node:fs`, `node:crypto`, `node:child_process`) |
| Data | `apps/dashboard/data` 48 MB (47 MB of backups); `jobs.json` 656 KB; exports/campaigns 292 MB; all exports 727 MB; 51 campaign directories; 48 registered campaigns; 2 brands |
| Largest render | 11,520,833 bytes (~11 MiB), 1080×1920, ~15 s |
| Repo size limit relevance | GitHub artifact storage is 500 MB on Free; one backup set is larger than that |

**What must be committed before deploy (when approved):** the dashboard, orchestrator, publisher, intelligence services, `deploy/`, brand config `ritual-works.json`, renderer additions, and the Phase 7.7–8.1 documents. Excluded by `.gitignore` and must stay excluded: `data/`, `exports/`, `assets/library/`, `.env*`, `credentials.key`, `*.pem`, `*.key`, `tmp/`.

---

## 3. Current runtime shape

One Node process owns everything:

| Component | Current implementation | Coupling |
| --- | --- | --- |
| Frontend | Static HTML/CSS/JS in `apps/dashboard/public` | Same-origin `/api` calls; no build step |
| API | `node:http` server, port 4317, loopback by default | Sessions, CSRF, scrypt login, JSON files |
| Persistent data | JSON files under `DASHBOARD_DATA_DIR`; campaign packages under `DASHBOARD_OUT_ROOT` | `fs` atomic writes, file locks, directory scans |
| Campaign worker | `jobs.mjs` spawns `services/orchestrator/src/campaign.mjs` as a child process | One child at a time; instance lock; PID identity checks |
| Render | FFmpeg child process; Python/OpenCV motion analysis | Native binaries, CPU, disk |
| Media delivery | HMAC-signed token, object copied to `data/media-delivery/objects` | Local disk; no public route |
| Auth | scrypt hash in `DASHBOARD_AUTH_HASH`; sessions in `data/auth-sessions.json`; throttle in `data/auth-throttle.json` | CPU cost on login; file persistence |
| Backup | `server/backup.mjs`, campaign documents + media index, opt-in media, newer-safe restore | Local directory |

This is a **single-owner application**. `services/orchestrator/src/lock.mjs` serialises campaigns, and the queue assumes one process per data directory. Splitting it into web and worker needs a queue broker and shared state; that does not exist.

---

## 4. Changes required to separate the five layers

No change is made now. Estimates are for the approved build.

| Layer | What separation needs | Size | Zero-cost blocker |
| --- | --- | --- | --- |
| Frontend | Point API calls at an absolute `API_BASE_URL`; add CORS and cross-site cookie settings if API is on another host | Small | None, but it only helps if the API exists elsewhere |
| API | Replace `node:http` handler with a Workers `fetch` handler; replace scrypt login with a Workers-compatible check under 10 ms CPU; replace disk sessions with KV/D1 | **Large rewrite** | 10 ms CPU per request; scrypt login likely exceeds it; no durable local disk |
| Persistent data | Map 10 JSON stores to D1 tables (jobs, campaigns, briefs, reviews, publications, analytics, intelligence controls, tokens, sessions, throttle); keep atomicity | **Large rewrite + migration** | D1 Free: 500 MB per database, 5 GB per account |
| Campaign worker | Run FFmpeg + Python + Git working tree; merge results back to the store; keep a single-owner lock | **Not portable to Workers** | No `child_process`, no native binaries, no persistent disk, 128 MB memory |
| Media delivery | Add an unauthenticated signed route; store bytes on a public host; expire or delete after publish | Medium | No free object store without a card; Pages has 25 MiB file cap and no per-object expiry |

The only layer that moves cleanly today is the static frontend. It is not the product without the API and the worker.

---

## 5. Cloudflare Pages, Workers and D1 against this application

Free-plan limits read from Cloudflare documentation on 14 December 2026:

| Product | Free limits | Fit |
| --- | --- | --- |
| Workers | 100,000 requests/day; **10 ms CPU per request**; 128 MB memory; 50 subrequests; `node:fs` is a virtual, per-request file system; `child_process` is a stub | **No.** Cannot start FFmpeg, cannot keep a queue, cannot persist JSON, cannot pay scrypt login cost reliably |
| Pages | 500 builds/month; 20,000 files; **25 MiB per file**; 20-minute build timeout; unlimited static requests | Static shell only. A 10–11 MiB video fits; 100+ campaign videos would exceed 20,000 files over time |
| D1 | **500 MB per database**; 5 GB per account; 5 M rows read/day; 100 K rows written/day; 10 databases | Possible store for text state, but needs a full data-layer rewrite. Current campaign exports are 292 MB and grow |
| R2 | 10 GB free, but **activation requires a payment method** | Excluded by the brief, and the other project's R2 must not be touched |
| Tunnel | Free on all plans; CNAME to `<UUID>.cfargotunnel.com`; no inbound port | **The only zero-cost way to serve the real app at the hostname** |

Key correction to a common assumption: Workers now support `node:http` and a virtual `node:fs`, but files do not survive a request, and `child_process` does not work. The dashboard's file-backed state and campaign child process are the two hard blockers, not the HTTP server alone.

Sources: <https://developers.cloudflare.com/workers/platform/limits/>, <https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs>, <https://developers.cloudflare.com/d1/platform/limits/>, <https://developers.cloudflare.com/pages/platform/limits/>, <https://developers.cloudflare.com/tunnel/routing>.

**Verdict:** Pages and Workers cannot host this application as it is. Porting it is a new product build, not a deployment task, and the CPU and process limits still break the worker.

---

## 6. GitHub Actions as the production worker

| Limit (GitHub Free, private repo) | Value |
| --- | --- |
| Included compute | $12/month ≈ 2,000 Linux 2-core minutes |
| Artifact storage | 500 MB |
| Cache storage | 10 GB per repository, evicted after 7 days without access |
| Max job time | 6 hours |
| Max workflow run | 35 days |
| Concurrent jobs | 20 |
| Payment method | Not required. When the allowance is used, jobs stop; no bill |

Evidence that remote rendering works: run `48879455962` completed in **10 m 40 s**, ran 62 tests, produced a 1080×1920 MP4, verified provenance, and uploaded the MP4 and reports as artifacts with 3-day retention (`.cloud-preview/PREVIEW-REPORT.md`). At ~11 minutes per run, the monthly allowance covers roughly 180 renders — enough for batch work.

Why it cannot replace the production worker:

1. **No inbound endpoint.** The dashboard cannot call a workflow without a token and the GitHub API; the runner cannot call the dashboard on the PC.
2. **No persistent state.** Every run starts clean. Job state lives in `jobs.json`, which is not in Git and is stale on the runner.
3. **Storage is too small.** 500 MB of artifacts against 727 MB of exports. Cache is not a database and is evicted.
4. **No queue semantics.** Scheduled runs start on GitHub's clock, not on a user action. There is no pause, cancel, retry or recovery across runs.
5. **The code is not in GitHub.** See Section 1.
6. **Output is private.** Artifact downloads need authentication, so Instagram cannot fetch them.

**Verdict:** GitHub Actions is a good remote render farm. It is not an always-on application server.

---

## 7. Media delivery to Instagram

The code enforces the platform rule: `instagram.mjs` rejects any video URL that is not `https://` (`code: "public_url_required"`). TikTok uses `FILE_UPLOAD` and YouTube uses resumable upload, so those two do not need a public URL.

Two measured defects block Instagram even with a public hostname:

| Finding | Evidence |
| --- | --- |
| The app builds `https://<MEDIA_PUBLIC_BASE_URL>/oauth-media/<token>` but **no route serves `/oauth-media`** | Only `services/publisher/src/media-delivery.mjs` (generation) and its test mention the path; `api.mjs` routes only `/api/media/preview/<token>` |
| The preview route is behind authentication | `/api/*` without a session returns `401`; `isPublicPath()` does not include media |

Instagram's servers send no cookie, so the fetch fails with `401`/redirect. Fixing this is a small, contained change: add a public handler for `/oauth-media/:token` that verifies the HMAC, checks expiry, streams the file and logs the fetch. It must be unauthenticated by design and rate-limited. It must also delete the object after the publish window.

Zero-cost public hosting options:

| Option | Card | Fits Instagram | Problems |
| --- | --- | --- | --- |
| Cloudflare Pages static media project | No | Yes, public HTTPS | 25 MiB per file (videos are ~11 MiB); one deployment per video; public forever until deleted; 20,000-file cap; no signed expiry |
| Cloudflare Tunnel + new public route | No | Yes | PC must be on; route does not exist yet; signed link valid up to 1 hour |
| Cloudflare R2 | **Yes** | Yes | Excluded by card rule; do not touch the other project's R2 |
| GitHub artifacts | No | No | Private download needs a token |
| GitHub Release asset | No | Only if the repo becomes public | Source exposure; release creation requires a push |

The current default signed-token life is 900 s, maximum 3,600 s. Instagram may fetch after container creation; keep 3,600 s and delete after publication. A public URL is visible to anyone who has it for that hour.

**Verdict:** Instagram publishing cannot be verified in this architecture until the `/oauth-media` route is added **and** a public host exists. TikTok and YouTube are not blocked by media delivery.

---

## 8. Can all three publishing adapters run securely?

| Adapter | Upload path | Runs on tunnel + PC | Remaining blocker |
| --- | --- | --- | --- |
| TikTok | Direct `FILE_UPLOAD` to `open.tiktokapis.com` | Yes | App audit for Direct Post; unaudited apps can post only privately |
| Instagram | Meta Graph `video_url` fetch | **No** | Missing public media route + no public host |
| YouTube | Resumable upload | Yes | Google OAuth verification or test-user mode; project quota |

Security properties that already exist and must be preserved:

- OAuth state: random, single-use, ten-minute expiry (`oauth.mjs`).
- Tokens: AES-256-GCM in `data/credentials.key`, file mode `0600`, excluded from backups by `backup.mjs`.
- Session cookies: `HttpOnly`, `SameSite=Lax`, `Secure` when TLS or a trusted proxy is detected.
- CSRF required on `POST`, `PUT`, `PATCH`, `DELETE`.
- Sign-in throttle persisted in `data/auth-throttle.json`.
- No secret value is returned by an API route or logged.
- Publishing and scheduling gates stay closed in code (`LIVE_POLICY`).

Caveat: the OAuth callback path `/oauth/<platform>/callback` sits behind the session guard. The browser that started the flow carries the `SameSite=Lax` cookie on the provider's top-level redirect, so it works in the same browser. A callback opened in another browser or device returns `401`. Do not start OAuth from a private window and finish in a normal one.

---

## 9. Secrets: exact names and storage

Never retrieve or print values. Never write values to Git, chat, screenshots or logs.

| Name | Purpose | Where it must live |
| --- | --- | --- |
| `DASHBOARD_AUTH_HASH` | Operator login (scrypt hash, not a password) | PC environment for the dashboard process; `/etc/social-ai-studio/social-ai-studio.env` on a Linux host. Mode `0600` |
| `DASHBOARD_AUTH_USER` | Login name | Same file. Not secret |
| `DASHBOARD_TRUST_PROXY=1` | Make cookies `Secure` behind the tunnel | Same file |
| `DASHBOARD_DATA_DIR`, `DASHBOARD_OUT_ROOT` | State and campaign output paths | Same file. Outside the code tree |
| `PEXELS_API_KEY` | Media acquisition | PC environment **and** GitHub Actions repository secret (already present by name) |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | TikTok OAuth | PC environment only. Never in Actions |
| `META_APP_ID`, `META_APP_SECRET` | Instagram OAuth | PC environment only |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | YouTube OAuth | PC environment only |
| `TIKTOK_REDIRECT_URI`, `META_REDIRECT_URI`, `YOUTUBE_REDIRECT_URI` | Exact callback URLs | PC environment. Not secret |
| `MEDIA_PUBLIC_BASE_URL` | Public origin for Instagram media | PC environment. Set only after the route exists |
| `CLOUDFLARE_TUNNEL_TOKEN` | Connect `cloudflared` to the named tunnel | Windows service configuration or `%USERPROFILE%\.cloudflared\`; never in the app environment |
| `CLOUDFLARE_API_TOKEN` (optional) | DNS or Pages automation | Local password manager or OS credential store. Scope: `Zone:DNS:Edit` and `Pages:Edit` only. Not needed for `cloudflared tunnel route dns` |
| `GITHUB_TOKEN` | Provided automatically inside Actions | No PAT needed for manual dispatch |
| `credentials.key` | Encrypts OAuth tokens | Generated on first run under `DASHBOARD_DATA_DIR`, mode `0600`, never copied off the machine unencrypted |
| `media-signing.key` | Signs media links | Same directory, generated automatically, mode `0600` |
| Dashboard session and throttle files | Login state | `DASHBOARD_DATA_DIR`, mode `0600` |

Do not put platform passwords anywhere. OAuth tokens are the only platform credentials.

Startup validation already fails closed: `config.mjs` rejects a bad port, host, scrypt hash, half a TLS pair, overlapping data/output directories, or an unwritable path, then exits `1` with one message.

---

## 10. Exact DNS record for `studio.britechapps.com`

**Do not create this record yet.** It is the only record that should be added. Do not change or delete any existing record.

| Field | Value |
| --- | --- |
| Type | `CNAME` |
| Name | `studio` |
| Target | `<TUNNEL-UUID>.cfargotunnel.com` |
| Proxy status | **Proxied** (orange cloud) |
| TTL | Auto |
| Zone | `britechapps.com` |

Rules:

1. First check for an existing `studio` record of any type. If one exists, stop and report it. Do not overwrite.
2. One CNAME only. Do not add an A/AAAA record.
3. `cloudflared tunnel route dns social-ai-studio studio.britechapps.com` creates exactly this record. Use it only after approval.
4. Rollback is deletion of this one record and stopping the tunnel. All other DNS stays untouched.

A Pages alternative would be `CNAME studio → <project>.pages.dev`, also proxied, but Pages cannot serve the current application.

---

## 11. Required OAuth callback URLs

Register these exact strings. A trailing slash, `http`, a different subdomain or a port will fail.

| Platform | Callback URL |
| --- | --- |
| TikTok | `https://studio.britechapps.com/oauth/tiktok/callback` |
| Meta / Instagram | `https://studio.britechapps.com/oauth/instagram/callback` |
| Google / YouTube | `https://studio.britechapps.com/oauth/youtube/callback` |

Also set in the provider consoles:

- TikTok: app domain `studio.britechapps.com`; Content Posting API product; Direct Post audit before public posting.
- Meta: app domain and site URL `https://studio.britechapps.com`; Instagram Graph API / content publishing permission; a linked Facebook Page and professional Instagram account; privacy policy URL.
- Google: authorised redirect URI above; YouTube Data API v3 enabled; OAuth consent screen with `youtube.upload`; test-user mode or verification.

Matching environment values:

```
TIKTOK_REDIRECT_URI=https://studio.britechapps.com/oauth/tiktok/callback
META_REDIRECT_URI=https://studio.britechapps.com/oauth/instagram/callback
YOUTUBE_REDIRECT_URI=https://studio.britechapps.com/oauth/youtube/callback
```

---

## 12. Deployment sequence with measurable checks

Each step has a pass condition. Stop at the first failure. No step publishes content.

### Step 0 — Approval and source freeze (blocked now)

Commit and push the production source, then tag it. **This is forbidden in this phase.** Without it, no GitHub path can build the dashboard.

Pass: `git ls-files apps/dashboard | wc -l` is greater than 0 on the remote commit.
Fail action: stay local; do not use Actions.

### Step 1 — Local preflight (no change)

```bash
cd /d/SocialAIStudio
node --version                       # expect v24.x
ffmpeg -version | head -1
python -c "import cv2, numpy; print(cv2.__version__, numpy.__version__)"
cd apps/dashboard && npm test && cd ../..
```

Pass: Node 24, FFmpeg present, OpenCV import works, dashboard tests pass (66 at Phase 8.1).

### Step 2 — Start the real app locally with auth and proxy trust

Generate the hash interactively; do not echo it:

```bash
cd /d/SocialAIStudio
DASHBOARD_AUTH_HASH="$(node apps/dashboard/scripts/hash-password.mjs)" \
DASHBOARD_AUTH_USER=operator \
DASHBOARD_TRUST_PROXY=1 \
DASHBOARD_DATA_DIR="/d/SocialAIStudio/apps/dashboard/data" \
DASHBOARD_OUT_ROOT="/d/SocialAIStudio/exports/campaigns" \
node apps/dashboard/server/server.mjs
```

Pass: startup prints the loopback URL; `curl -s http://127.0.0.1:4317/api/health` returns JSON with `ok: true`.
Fail: the process exits `1` with one `Dashboard could not start: ...` message.

### Step 3 — Create the tunnel (after approval; creates no DNS yet)

```bash
cloudflared tunnel login
cloudflared tunnel create social-ai-studio
cloudflared tunnel list
```

Pass: a tunnel UUID and a credentials file appear. Stop here and record the UUID.

### Step 4 — Add the ingress configuration

`%USERPROFILE%\.cloudflared\config.yml`:

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: C:\Users\<you>\.cloudflared\<TUNNEL-UUID>.json
ingress:
  - hostname: studio.britechapps.com
    service: http://127.0.0.1:4317
  - service: http_status:404
```

Run it in the foreground first:

```bash
cloudflared tunnel run social-ai-studio
```

Pass: log shows a registered connection and no `ERR` lines.

### Step 5 — Create the single DNS record

```bash
cloudflared tunnel route dns social-ai-studio studio.britechapps.com
```

Then confirm without changing anything:

```bash
nslookup studio.britechapps.com
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://studio.britechapps.com/
```

Pass: `302` to `/login`; certificate is valid; no `1033` error.

### Step 6 — Verify security at the edge

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://studio.britechapps.com/api/campaigns   # expect 401
curl -sS -o /dev/null -w '%{http_code}\n' https://studio.britechapps.com/api/health      # expect 200
curl -sSI https://studio.britechapps.com/login | grep -iE 'strict-transport|content-security|x-content-type'
```

Then in a real browser: wrong password shows the error and increments the throttle; correct password opens the overview; sign-out returns to `/login`; an expired session returns `401` and the sign-in card; queue pause/resume works; 1440/1024/768/390 widths show all 9 navigation items.

Pass: all of the above. Fail: stop, fix, repeat.

### Step 7 — Register OAuth apps and callbacks

Create the three apps with the URLs in Section 11, put credentials in the PC environment, restart the dashboard, and connect each account.

Pass for each: `GET /api/connections/<platform>` reports `configured: true`; the connect flow returns to the dashboard with `connectionStatus=connected`; `data/credentials.key` exists with mode `0600`.
Do not enable publishing.

### Step 8 — Instagram media route (requires a code change and your approval)

Add an unauthenticated `/oauth-media/:token` handler that verifies the HMAC, enforces expiry and streams the object. Set `MEDIA_PUBLIC_BASE_URL=https://studio.britechapps.com` and the token life to 3,600 s. Delete the object after the container is published or expires.

Pass: `curl -I "https://studio.britechapps.com/oauth-media/<token>"` returns `200` with `video/mp4` and `Content-Length` equal to the file; an expired or edited token returns `410` or `403`.
Without this step, Instagram upload verification is impossible.

### Step 9 — Auto-start and recovery

Install `cloudflared` as a Windows service with its token; run the dashboard as a Windows service or scheduled task at boot with the environment values above. Reboot the PC.

Pass: the site returns `302 /login` after reboot with no manual steps; `cloudflared tunnel info social-ai-studio` shows one healthy connector; queue recovery reports interrupted jobs, not succeeded ones.

### Step 10 — Backup before exposure

```bash
cd apps/dashboard
node scripts/backup.mjs create --label pre-tunnel
```

Pass: a backup directory with a valid manifest. The credential vault is excluded by design, so a restore on new hardware requires reconnecting all three OAuth accounts. Record that in the runbook.

### Rollback

```bash
cloudflared service uninstall
cloudflared tunnel route dns --overwrite-dns social-ai-studio <previous-target>   # only if you changed an existing record; normally not needed
```

Normal rollback is: stop the tunnel service, delete only the `studio` CNAME, keep the data directory. Stop the dashboard last.

---

## 13. Exact next commands

Do these only after you approve the architecture. They change nothing in the application.

```bash
# 1. Confirm the source gap (read-only)
cd /d/SocialAIStudio
git rev-parse HEAD
git status --short
git ls-files apps/dashboard services/orchestrator services/publisher services/intelligence deploy | wc -l

# 2. Confirm local runtime (read-only)
node --version
ffmpeg -version | head -1
python -c "import cv2, numpy; print('opencv', cv2.__version__)"

# 3. Confirm DNS state without changing it (read-only; needs an API token in the environment)
curl -sS "https://api.cloudflare.com/client/v4/zones/$CLOUDFLARE_ZONE_ID/dns_records?name=studio.britechapps.com" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"

# 4. After approval only: create tunnel, config, DNS, service
cloudflared tunnel login
cloudflared tunnel create social-ai-studio
cloudflared tunnel list
cloudflared tunnel route dns social-ai-studio studio.britechapps.com
cloudflared service install "$CLOUDFLARE_TUNNEL_TOKEN"

# 5. Verify
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://studio.britechapps.com/
curl -sS -o /dev/null -w '%{http_code}\n' https://studio.britechapps.com/api/campaigns
cloudflared tunnel info social-ai-studio
```

Note: `cloudflared tunnel login` opens a browser and stores a certificate. It does not create DNS. `tunnel route dns` creates the one CNAME in Section 10.

---

## 14. What is verified, and what is not

| Claim | Status |
| --- | --- |
| Working tree contents, sizes, tracked/untracked split | **Verified** by commands on 14 Dec 2026 |
| Node/FFmpeg/Python versions | **Verified locally** |
| Dashboard needs `child_process`, disk and scrypt | **Verified by code inspection** |
| `/oauth-media` route is missing | **Verified by search**; only generation and test references exist |
| Media preview requires a session | **Verified** in `app.mjs` auth guard |
| GitHub Actions can render and verify a video | **Verified** from prior run `48879455962` (success, 10 m 40 s) |
| Cloudflare free limits | **Read from vendor docs on 14 Dec 2026**, not tested on your account |
| Tunnel works on this PC and network | **Not tested.** No `cloudflared` was installed, no DNS record was created |
| OAuth apps accept these callbacks | **Not tested.** No apps were created |
| Studio hostname serves the app | **Not tested** |
| Instagram fetch works | **Not possible today**; route missing |
| All three accounts connect | **Not tested**; no credentials exist |
| Publishing works live | **Not tested and must stay closed** |

I did not create an account, add a payment method, install `cloudflared`, change DNS, change application code, or store any secret.

---

## 15. Decisions needed from you

1. **Accept the PC as the server?** If no, the answer is C with no further work possible under these rules.
2. **Approve the source commit and push** so the dashboard exists on GitHub. Without it, nothing remote can build it.
3. **Approve one small code change** for the public `/oauth-media/:token` route if Instagram is ever in scope.
4. **Accept that the PC must stay on.** Sleep, reboot, ISP loss or Windows Update takes `studio.britechapps.com` down and interrupts the queue. Recovery is automatic on restart, but a down PC cannot be recovered remotely.
5. **Accept tunnel security.** The site is public at the hostname. Login, CSRF, throttle and security headers exist, but there is no Cloudflare Access policy unless you add one (free for 50 users). Add Access if you want a second gate.
6. **Do not enable publishing.** All three adapters are unverified live. Publication plans stay `blocked`, and `publishedAt` stays `null`.
