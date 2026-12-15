# Social AI Studio — zero-cost remote deployment

This folder contains the deployment for one always-on Linux host. It was written
for Phase 8.0 and checked against the free-tier rules that were public on
14 December 2026. No provider account was created, no server was rented and no
cloud cost was started.

## 1. Hosting decision (facts checked 14 December 2026)

| Option | Free limits | Always on | Persistent disk | FFmpeg possible | Verdict |
| --- | --- | --- | --- | --- | --- |
| Oracle Cloud Always Free (Ampere A1) | 2 OCPU + 12 GB RAM total, 200 GB block storage, 10 TB egress, card for verification, home region fixed, idle instances may be reclaimed | Yes | Yes | Yes | **Only viable option** |
| Render free web service | 512 MB RAM, 0.1 CPU, 750 instance hours/month, 5 GB bandwidth, sleeps after 15 idle minutes, ephemeral filesystem, no free disk | No | No | No | Not viable for the worker |
| Fly.io free plan | $5 usage credit/month, card required, machines stopped after 5 minutes of runtime while on the no-card credit | No | 5 GB volume | Too small | Not viable |
| Railway free plan | $1 usage/month, services sleep after 5–10 minutes | No | Kept | No | Not viable |
| Vercel, Netlify, Cloudflare Pages/Workers, Deno Deploy | Serverless request limits, no disk, no long-running FFmpeg | No | No | No | Not viable |
| Google Cloud e2-micro always free | 1 GB RAM, 30 GB disk, us-west1 only | Yes | 30 GB | Very tight | Falls short of the render budget |
| GitHub Codespaces | 60 core-hours/month, stopped when idle | No | No | Yes (while running) | Not a server |

Sources: Oracle [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
[Render free plan](https://render.com/docs/free), [Fly.io free plan](https://docs.fly.io/about/free-plan),
[free-tier comparison, December 2026](https://flaviocopes.com/hosting-free-tiers/).

**Exact blocker.** Oracle Always Free needs a credit or debit card for identity
verification. The Phase 8.0 policy forbids entering payment details, so this
deployment was **not activated**. The card is not charged for Always Free
resources, but a card on file is a policy risk, not a technical one. Capacity
shortages and the seven-day idle-reclaim rule are additional risks. No
zero-card provider offers an always-on process with a persistent disk.

**What was done instead:** the application was hardened and prepared for this
host. All security, persistence, recovery and queue controls were implemented
locally and tested on this machine. Nothing was deployed.

## 2. Architecture on one free VM

```
Internet
  │  :443 / :80
  ▼
Caddy  ── automatic Let's Encrypt certificate, HSTS, request log
  │  127.0.0.1:4317 only
  ▼
Node 24: dashboard + API + campaign worker (one supervised process)
  │  one production job at a time, durable jobs.json
  ▼
/var/lib/social-ai-studio
  ├── data/            jobs, briefs, reviews, analytics, intelligence workspaces
  │   └── backups/     operational backups (14 kept by the timer)
  └── exports/campaigns/<campaignId>/   campaign packages and rendered video
```

* **Web tier** — Caddy. Free certificate, HTTPS redirect, HSTS, bounded logs.
* **Application tier** — one Node process. It serves the dashboard, the API,
  the OAuth callbacks and the worker loop. The queue runs exactly one child
  process at a time; that is the existing local behaviour.
* **Worker separation** — the worker is a separate operating-system process
  (the orchestrator child), but it is supervised by the dashboard. Running the
  dashboard and the worker as two persistent services would need a shared queue
  broker. That is **not implemented** because the current queue is single-owner
  by design (one lock, one writer). Splitting it would be a new component, not a
  deployment change.
* **Data tier** — local block storage outside the code directory, so deploys and
  rollbacks never touch state.
* **Media tier** — campaign files under `/var/lib/.../exports`, streamed by the
  application after authentication. No public bucket, no CDN, no R2.
* **OAuth tier** — `/oauth/<platform>/callback` on the same HTTPS host. The
  existing redirect-URI validator already requires HTTPS and the exact path.
* **Monitoring** — systemd restart policy, `/api/health` for an external
  monitor, `healthcheck.sh` for cron or a second host, and the Operations view.

## 3. Install

1. Create an Oracle Always Free Ampere A1 instance: Ubuntu 24.04, 2 OCPU,
   12 GB RAM, 50 GB boot volume. Open ingress only for 22, 80 and 443.
2. Point a DNS A/AAAA record at the public IP.
3. Install Node.js 24, FFmpeg and Caddy:
   ```bash
   sudo apt update
   sudo apt install -y ffmpeg python3-opencv caddy
   # install Node.js 24 from the NodeSource repository
   ```
4. Copy this repository to the server and run:
   ```bash
   sudo bash deploy/free-vm/install.sh
   ```
5. Create the password hash and put it in the environment file:
   ```bash
   node /opt/social-ai-studio/apps/dashboard/scripts/hash-password.mjs
   sudoedit /etc/social-ai-studio/social-ai-studio.env
   ```
6. Install the reverse proxy:
   ```bash
   sudo cp /opt/social-ai-studio/deploy/free-vm/Caddyfile /etc/caddy/Caddyfile
   sudoedit /etc/caddy/Caddyfile      # replace studio.example.com
   sudo systemctl reload caddy
   ```
7. Start the services:
   ```bash
   sudo systemctl enable --now social-ai-studio.service
   sudo systemctl enable --now social-ai-studio-backup.timer
   sudo systemctl status social-ai-studio.service
   ```

Do not expose port 4317 in the firewall. The process refuses a non-loopback
bind unless `DASHBOARD_AUTH_HASH` is set.

## 4. Data, backup, restore, rollback

* The job store is written atomically (`jobs.json.tmp` then rename). A corrupt
  file is preserved as `jobs.corrupt-<time>.json` and is never read as success.
* The instance lock stops two processes from writing the same store.
* `social-ai-studio-backup.timer` creates a backup every day at 03:15 and keeps
  14. Backups contain jobs, reviews, analytics, publications, briefs,
  intelligence JSON and every campaign package document. Rendered media is
  indexed by path and size but not copied by default. The credential vault and
  `.env` are never included.
* Manual commands:
  ```bash
  node apps/dashboard/scripts/backup.mjs create --label "before upgrade"
  node apps/dashboard/scripts/backup.mjs create --label "with media" --media
  node apps/dashboard/scripts/backup.mjs validate <name>
  node apps/dashboard/scripts/backup.mjs restore <name> --confirm <name>
  node apps/dashboard/scripts/backup.mjs prune --keep 10
  ```
* `--media` copies the rendered video, audio and images within a size limit
  (`--max-media-mb`, default 2048). Without it, keep a separate media copy:
  ```bash
  rsync -a /var/lib/social-ai-studio/exports/ /backup/exports/
  ```
* A restore keeps any live state file that is newer than the backup and reports
  it in `skippedNewer`. Only an explicit `--force` replaces it.
* **Rollback:** keep the previous code directory, stop the service, copy the old
  code back, leave `/var/lib/social-ai-studio` untouched, start the service,
  then run the existing startup reconciliation. If state must also be rolled
  back, restore the named backup and pass its exact name as confirmation. The
  restore tool creates a pre-restore safety backup first.
* **Migration from a laptop:** stop the local dashboard, copy
  `apps/dashboard/data` and `exports/campaigns` to the VM, set ownership to
  `socialai`, start the service, and open the Operations view. The queue will
  mark any job that was active during the copy as `interrupted`, never
  successful.

## 5. Recovery test (documented)

1. Queue one campaign and wait until the dashboard reports `running`.
2. `sudo systemctl restart social-ai-studio`.
3. Open Operations. The job must be `interrupted` with a recovery record, a
   child PID and a package/staging flag. It must not be `succeeded`.
4. Terminate the recorded child if it is still alive, acknowledge the record,
   then retry. A successful package is never overwritten.
5. Restore the latest backup and confirm the job list matches the backup.
   The pre-restore safety backup appears in the backup list.

The local reliability tests `1`–`16` cover the same state machine. Test `8` of
`apps/dashboard/test/cloud.test.mjs` covers pause/resume across a restart.

## 6. Honest limits of this deployment

* Oracle may reclaim an instance that stays below 20% CPU, network and memory
  for seven days. A quiet studio can be reclaimed. Use it or accept the risk.
* A1 capacity is often unavailable in popular home regions. Retrying later is
  the only free workaround.
* One render at a time. 12 GB RAM and 2 OCPU are enough for the current 9:16
  renders, but two simultaneous renders are not supported.
* Caddy needs ports 80 and 443 and a real domain. An IP-only address can use a
  self-signed certificate, but browsers will warn and OAuth providers reject it.
* No uptime guarantee. An external monitor of `/api/health` is the only way to
  notice a stopped service; `healthcheck.sh` gives exit codes for that.
* Publishing and scheduling remain disabled in every deployment mode.
