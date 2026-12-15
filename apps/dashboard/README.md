# Social AI Studio — Production Control Centre

A local, zero-dependency web application over the existing campaign orchestrator. It does not reimplement production: a submitted brief is validated with `services/orchestrator/src/brief.mjs` and executed by the real `services/orchestrator/src/campaign.mjs` process.

## Run

```bash
node apps/dashboard/server/server.mjs
# http://127.0.0.1:4317
```

`DASHBOARD_PORT` and `DASHBOARD_HOST` override the defaults. The server binds to loopback unless authentication is configured.

## Remote access and authentication (Phase 8.0)

Local mode stays open on loopback when no password hash is set. A non-loopback bind without `DASHBOARD_AUTH_HASH` is refused at startup. With a hash set, every `/api/*` route except `/api/health`, `/api/auth/session` and `/api/auth/login` requires a signed-in session.

```bash
node apps/dashboard/scripts/hash-password.mjs
DASHBOARD_AUTH_HASH='scrypt$...' node apps/dashboard/server/server.mjs
```

- Sessions use an `HttpOnly`, `SameSite=Lax` cookie, expire after 12 hours and are stored by SHA-256 hash in `data/auth-sessions.json`, so a restart does not sign the operator out.
- Every mutating request needs the `x-csrf-token` header that matches the `studio_csrf` cookie.
- Eight failed sign-ins from one address block further attempts for the rate-limit window.
- `DASHBOARD_TLS_CERT_FILE` and `DASHBOARD_TLS_KEY_FILE` enable HTTPS in Node. With a reverse proxy, set `DASHBOARD_TRUST_PROXY=1` so the secure cookie flag and HSTS are applied.
- `DASHBOARD_DATA_DIR` and `DASHBOARD_OUT_ROOT` move state and campaign packages outside the code directory.

The deployment design and free-tier findings are in `deploy/free-vm/README.md`.

## Design

- **No runtime dependencies.** Node 24's `http` server, filesystem and `child_process` only.
- **Synchronous, one-at-a-time queue.** The pipeline shares media state and the orchestrator lock, so the dashboard serialises jobs.
- **Observed progress.** Stage percentages come from the CLI's `[n/7]` log lines — there is no timer or fabricated progress. Logs are capped and persisted.
- **Read-only package index.** `exports/*/<campaign>/` packages are discovered by their manifest/brief; existing packages are never overwritten from the UI.
- **Fail-closed review.** Reviews live in `apps/dashboard/data/reviews.json`. They never edit `approval.json`, set `publishingEnabled`, verify rights or schedule a post.
- **No secrets.** The dashboard does not read `.env`; acquisition is delegated to the existing content engine that already owns that configuration.

## Intelligence workspace

**Intelligence** (nav 09) shows per-brand research opportunities, campaign proposals, creative decisions, production runs, performance learning, recommended experiments and automation failures. It uses `services/intelligence` and the same job queue as the production views. Each brand has a separate workspace directory. Automation controls cover research, proposals, production, campaign and resource limits, retries and pause/resume. Human review cannot be disabled and every response keeps publishing and scheduling closed.

## Visual design

The interface is an editorial production desk: warm paper, ink, one brick-red accent, hairline rules and a serif display face. It deliberately avoids a card grid, neon gradients, emoji and icon libraries. Campaign packages and rendered cuts are the visual anchors.

Typography is self-hosted and requires no network call: **Newsreader** (display), **Archivo** (interface text) and **IBM Plex Mono** (labels and evidence). All three are used under the SIL Open Font License 1.1; the licence texts are in `public/fonts/`. Motion is limited to page entry, panel and tab transitions, progress changes and hover/focus feedback, and is disabled under `prefers-reduced-motion`.

## Reliability

The queue persists a durable state machine: `queued → starting → running → succeeded | failed | cancelling → cancelled | interrupted`. A worker claim records the dashboard instance, pid and child pid. State writes are flushed and atomically renamed; a failed write is surfaced in diagnostics instead of being ignored.

On startup the queue reconciles every active record with the real child process. A running or starting job becomes `interrupted`; it is never marked succeeded and is not rerun automatically. A queued job resumes only when its saved brief exists and no campaign package is present. A corrupt `jobs.json` is preserved as `jobs.corrupt-<timestamp>.json`, not silently replaced.

One dashboard instance owns a data directory through `dashboard-instance.lock`. A second server against the same data is refused. The queue refuses duplicate live jobs for one campaign and blocks retry while an orphan may still be alive or a package exists. The server stops accepting jobs on shutdown, terminates the child with a bounded grace period, persists final state and keeps partial output.

### Operator recovery procedure

1. Open **Operations**. Read the service status, active worker, queued count and recovery records.
2. For an interrupted job, inspect the package when one exists. If the child pid is still alive, use **Terminate orphan** only after verifying it is the recorded process from this project.
3. When the process is gone, **Acknowledge review** records what you inspected. **Retry safely** re-runs the saved brief only when no package exists. A completed package is never overwritten.
4. If state is corrupt or a restore is needed, create or validate a local backup first. Restore is blocked while any job is queued or active. Type the exact backup name to confirm.
5. Restore validates every checksum and creates a pre-restore safety backup. It replaces a state file only when the backup copy is not older than the live one. Missing briefs, intelligence workspaces and campaign package files are added; existing ones are never overwritten.

Backups are local directories under `data/backups/<timestamp>-<id>/`. They contain `jobs.json`, `reviews.json`, `analytics.json`, `publications.json`, saved briefs, intelligence workspace JSON and the documents of every campaign package (`exports/campaigns/<id>/` — manifest, brief, script, quality, copy, logs). Rendered video, audio and images are indexed by path and size. They are copied only when `includeMedia` (or `--media`) is set, within a size limit. The credential vault, `.env` files and secrets are never included.

Restore never replaces newer state without `force`: a live `analytics.json` or `publications.json` written after the backup is kept and reported in `skippedNewer`. Package and brief files are only added when missing.

The queue can also be paused without terminating a running campaign. `POST /api/queue/pause` stops new jobs from starting and persists the paused state across a restart; `POST /api/queue/resume` continues the queue.

## API

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Engine/policy status and measured recovery state (public) |
| GET | `/api/auth/session` | Session and CSRF state (public) |
| POST | `/api/auth/login` | Password sign-in with a double-submit CSRF check |
| POST | `/api/auth/logout` | End the current session |
| GET | `/api/queue` | Queue pause state and limits |
| POST | `/api/queue/pause` | Stop new jobs from starting |
| POST | `/api/queue/resume` | Resume the queue |
| GET | `/api/diagnostics` | Service, worker, queue, dependencies, disk, recovery and last failure |
| GET | `/api/intelligence` | Controls, brand workspaces, runs and closed-publishing policy |
| GET/PUT | `/api/intelligence/controls` | Read or change automation limits and pause state |
| GET | `/api/intelligence/brands/:id` | One brand's research, proposals, runs, decisions and experiments |
| POST | `/api/intelligence/brands/:id/research` | Run keyless public research (live or offline) |
| POST | `/api/intelligence/brands/:id/proposals` | Generate novel proposals from stored evidence |
| GET | `/api/intelligence/brands/:id/learning` | Measured performance learning for one brand |
| POST | `/api/intelligence/runs` | Start automated production for a proposal |
| POST | `/api/intelligence/runs/sync` | Read real job/package state and record decisions |
| POST | `/api/intelligence/runs/:id/retry` | Retry a failed run within saved limits |
| POST | `/api/intelligence/runs/:id/decision` | Record an internal review decision |
| POST | `/api/intelligence/recommendations/:id/accept` | Accept a recommended experiment |
| POST | `/api/intelligence/experiments/:id/outcome` | Attach a measured outcome, never an invented one |
| GET/POST | `/api/backups` | List or create a local operational backup |
| POST | `/api/backups/:name/validate` | Verify manifest and checksums |
| POST | `/api/backups/:name/restore` | Validated, confirmed restore with safety backup |
| GET | `/api/overview` | Counts and quality distribution from packages |
| GET | `/api/campaigns` | Package list (`q`, `status`, `platform` filters) |
| POST | `/api/campaigns` | Validate brief and enqueue the real campaign process |
| GET | `/api/campaigns/:id` | Brief, status, quality, copy, provenance, artifacts |
| GET/HEAD | `/api/campaigns/:id/file?path=` | Read-only artifact stream, byte ranges |
| GET/POST | `/api/campaigns/:id/review` | Local review record (publishing stays disabled) |
| GET/POST | `/api/brands` | List independent brand profiles, or create one from a safe template |
| GET | `/api/brands/:id` | Brand profile |
| PUT | `/api/brands/:id` | Presentation/copy fields only |
| GET/POST | `/api/publishing` | Publication plans and adapter readiness, or prepare a plan |
| GET | `/api/publishing/readiness` | Adapter credential names, token fingerprints and limits |
| POST | `/api/publishing/preview` | Preview platform copy and validation without saving |
| POST | `/api/publishing/:id/approve` | Named publication approval, then validation |
| POST | `/api/publishing/:id/validate` | Re-probe the real file and validate platform rules |
| POST | `/api/publishing/:id/publish` | Always refused in this phase, with reasons |
| POST | `/api/publishing/:id/retry` | Reset a failed or blocked local plan to draft |
| GET/POST | `/api/analytics` | Brand-scoped measured summary, or import CSV/JSON rows |
| GET | `/api/analytics/template` | Download the manual import CSV header |
| GET | `/api/connections` | Account connection state, policy, media-host limit and official analytics status |
| POST | `/api/connections/:platform/start` | Build a provider authorization URL when its credentials exist |
| POST | `/api/connections/:platform/disconnect` | Revoke when possible and delete the local token |
| POST | `/api/connections/:platform/analytics` | Always refused in Phase 7.8; manual import stays active |
| POST | `/api/publishing/:id/media-link` | Create a short-lived signed local preview and SHA-256 |
| GET/HEAD | `/api/media/preview/:token` | Serve a signed preview with byte ranges |
| GET | `/oauth/:platform/callback` | OAuth callback; state is checked and consumed before any token exchange |
| GET | `/api/jobs`, `/api/jobs/:id` | Persisted queue state and logs |
| POST | `/api/jobs/:id/cancel` | Terminate the job's process tree |
| POST | `/api/jobs/:id/retry` | Re-run the saved brief when safe |
| POST | `/api/jobs/:id/recovery` | `terminate_process` or `acknowledge` |
| POST | `/api/jobs/:id/dismiss` | Remove a finished, acknowledged job record |

Artifact paths are resolved inside the campaign package; traversal and symlink escapes are rejected. Static assets are served `no-store` so a restarted server never serves a stale UI.

## Data

- `data/jobs.json` — queue records, state history, claims and capped logs.
- `data/reviews.json` — local review records.
- `data/publications.json` — local publication plans and their validation history.
- `data/credentials.json` and `data/credentials.key` — encrypted OAuth tokens and the local AES key. Both are local runtime state and never committed.
- `data/oauth/` — single-use OAuth state records and a redacted connection audit log.
- `data/media-delivery/` — private preview copies, signed-token metadata and the local signing key.
- `data/analytics.json` — manual performance import batches and attributed records.
- `data/briefs/` — validated briefs saved for retry.
- `data/backups/` — checksummed operational backups (no videos or secrets).
- `data/dashboard-instance.lock` — single-owner runtime lock.
- `exports/campaigns/` — real campaign packages (gitignored).

The whole `data/` directory is local runtime state and gitignored.

## Phase 7.8 operating workflow

Brief → research → concept → production → quality review → human approval →
platform connection → publication queue → signed preview → manual analytics.
Brand, campaign, publication and analytics records are scoped by brand id. The
publishing queue probes the real MP4, validates platform rules, records named
human approval and then stops at the closed live gate.

The Connections view starts a real provider authorization when credential names
are set. A connection is green only after the provider returns an account that
the server verifies. There is no schedule date field and no way for the
dashboard to enable live publishing. Adapter readiness lists exact missing
credential names. Analytics accepts only supplied measurements; official
retrieval is implemented but closed, and no value is estimated or predicted.

## Tests

```bash
cd apps/dashboard && npm test
```

The suite uses temporary project fixtures and an injected runner that exercises the observable CLI contract. `reliability.test.mjs` covers normal completion, restart with queued and running jobs, a real child-process tree termination, crashes, duplicate prevention, retry, cancellation, corrupt state, missing and partial output, backup validation, a restore into an isolated directory, concurrent instance locking, completed-package immutability and shutdown. Frontend presentation/validation helpers are tested directly in Node.
