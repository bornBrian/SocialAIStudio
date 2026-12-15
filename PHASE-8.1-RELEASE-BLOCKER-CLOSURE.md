# Social AI Studio — Phase 8.1 Release Blocker Closure

Date: 15 December 2026
Scope: close the remaining technical blockers before release preparation.
Policy: review-only. No staging, commits, pushes, branch creation, Cloudflare resources, DNS changes, Worker deployment, OAuth app changes, billing changes, or real publication calls were made.

## 1. GitHub baseline (read-only)

Command run: `git fetch origin`, then compared `HEAD`, local `main` and `origin/main`.

| Ref | SHA |
| --- | --- |
| `HEAD` (`main`) | `dac461cd1f99a9741c8a0a5029ce8c0da8f68972` |
| local `main` | `dac461cd1f99a9741c8a0a5029ce8c0da8f68972` |
| `origin/main` | `dac461cd1f99a9741c8a0a5029ce8c0da8f68972` |

Result: all three refs match. `origin/main` still points to `dac461cd1f99a9741c8a0a5029ce8c0da8f68972`. No divergence was found. No branch switch, reset, rebase, merge, stage, commit or push was done.

## 2. Completed changes

### 2.1 Quota protection

Files changed:
- `services/remote-batch/src/quota.mjs`
- `services/remote-batch/src/runner.mjs`
- `services/remote-batch/src/main.mjs`
- `.github/workflows/studio-batch.yml`

Changes:
- Removed the false assumption that Actions usage is `0` when `STUDIO_ACTIONS_MINUTES_USED` is absent.
- `evaluateQuota` now treats missing, empty or invalid `actions.usedMinutes` as unknown and fails closed. An explicit numeric `0` is still accepted as a measured value.
- `canAffordRun` also fails closed when usage is unknown.
- `createQuotaProbe` no longer suggests it can supply usage. It now reports `usageAvailable: false` and explains that the repository token reads run metadata only.
- `main.mjs` passes `undefined` when `STUDIO_ACTIONS_MINUTES_USED` is absent, instead of `0`.
- The runner pauses autonomous production when usage is unknown. The pause preserves the queue and reports that manual dry-runs are permitted while autonomous scheduling is not yet safe.
- A manual dry-run is allowed while usage is unknown. It starts no campaign and sends nothing, and its report carries `quotaUnknown: true` with a clear note.
- Removed the `schedule` trigger from `.github/workflows/studio-batch.yml`. The workflow now runs only by manual `workflow_dispatch`; dry-run remains the default.

Can trustworthy monthly usage be obtained with the existing permissions?
- No. The workflow token has `actions: read` and is repository-scoped.
- The repository Actions API lists workflow runs; it does not return account-wide billable minutes.
- Monthly allowance applies across private repositories on the account. Other repositories and other workflows cannot be measured reliably from this repository-scoped token.
- Billing data needs the account billing endpoint and a token with wider scope (the earlier check returned 404 with the current token). Broadening token permissions is forbidden by this task.
- Other workflows on this repository exist (the repository had two workflows on GitHub), but the token cannot convert their runs into trusted billable minutes. GitHub rounds job time to whole minutes and applies runner multipliers.
- Multiplier context: GitHub Free private repositories include 2,000 minutes per month; `ubuntu-latest` is billed at 1x. Standard runners on public repositories are free. None of this can be measured account-wide with the current token, so scheduling stays disabled.

Decision: fail closed. Scheduled execution is disabled in the workflow and in the runner.

### 2.2 Batch-path token refresh

File added:
- `services/remote-batch/src/token-provider.mjs`

Files changed:
- `services/remote-batch/src/main.mjs`
- `services/remote-batch/src/config.mjs`

Changes:
- Wired the tested refresh implementation from `services/publisher/src/oauth.mjs` into the batch publication path through `createBatchOAuth` and `createTokenProvider`.
- Adapts the remote KV vault to the publisher OAuth service. On refresh, it uses `vault.replaceAfterRefresh` when an entry exists, so an existing refresh token is kept when the provider returns no replacement.
- A valid, unexpired token makes no network call.
- An expired, refreshable token is refreshed and re-sealed in the vault.
- Revoked credentials (`invalid_grant`, `invalid_token`, 401 or similar) are reported as `needsReconnect: true`.
- Unrecoverable credentials (`needs_reauth`, decrypt failure, corrupt entry) are reported as `needsReconnect: true`.
- A missing connection is reported as `not_connected`.
- Credential summaries never contain access tokens, refresh tokens or secrets.
- `buildRunner` builds the OAuth refresh service with the Worker callback URL when a redirect URI is not set in the environment.
- `publishThroughGate` runs the token readiness check before the closed publication gate. No publication adapter is bound and no publication request is sent.

Unverified: refresh was tested with mocked provider responses only. No real account connection or provider refresh was run.

### 2.3 Media-publishing integration

Files changed:
- `services/remote-batch/src/media-publish.mjs`
- `services/remote-batch/src/main.mjs`
- `services/remote-batch/src/config.mjs`

Changes:
- Added `prepareMediaInput`:
  - TikTok receives a local file input (`kind: "file"`, `transport: "FILE_UPLOAD"`).
  - YouTube receives a local file input (`kind: "file"`, `transport: "RESUMABLE_UPLOAD"`).
  - Instagram receives a signed public HTTPS URL (`kind: "url"`, `transport: "PULL_FROM_URL"`).
- Instagram keeps the 3,600-second signed URL and six-hour (21,600-second) KV retention.
- `MEDIA_SIGNING_KEY` is now decoded and checked as a 32-byte key in `readConfig`.
- `buildRunner` creates `createMediaPublisher` with the KV client, signing key and Worker URL when both are configured.
- `publishThroughGate` prepares the media input and passes the Instagram URL as `publicMediaUrl` to the existing gate.
- The gate still refuses every platform. `LIVE_POLICY.livePublishingEnabled` remains `false`, the gate adapter remains `null`, and confirmation remains `false`.
- No real publication request was sent.

Unverified: media URL serving by a deployed Worker, KV writes against real Cloudflare KV, and Instagram fetching the URL were not tested. The integration test called the gate without a media publisher, so Instagram reported media preparation as unavailable there; the URL handoff is covered by unit tests with a fake KV.

## 3. Tests and exact results

### Remote-batch suite

Command: `cd services/remote-batch && node --test src/*.test.mjs`

Result: 111 passed, 0 failed, exit 0.

New tests (13):
- Quota unavailable behaviour: 3 tests in `quota.test.mjs` and 2 tests in `runner.test.mjs`.
- Token refresh: 5 tests in `token-provider.test.mjs`.
- Media URL handoff and closed gate preparation: 3 tests in `publish-preparation.test.mjs`.

### Phase 8.1 suites

| Suite | Tests | Passed | Failed | Exit |
| --- | ---: | ---: | ---: | ---: |
| `apps/renderer` | 44 | 44 | 0 | 0 |
| `services/content-engine` | 66 | 66 | 0 | 0 |
| `services/orchestrator` | 131 | 131 | 0 | 0 |
| `services/publisher` | 78 | 78 | 0 | 0 |
| `services/intelligence` | 30 | 30 | 0 | 0 |
| `apps/dashboard` | 66 | 66 | 0 | 0 |
| **Total** | **415** | **415** | **0** | |

### Real-Git integration test

Command: `node deploy/integration-check.mjs`

Result: 31/31 checks passed, exit 0.

Evidence:
- Report: `exports/.integration/2026-12-15T07-56-58-224Z/integration-report.json`
- Real campaign brief: `clearskin-73-control-centre-demo`
- Real rendered MP4: 10,354,340 bytes, 1080x1920, 20.03 seconds
- Gate refused TikTok, Instagram and YouTube; no publication marked published
- Second run repeated nothing; published record was skipped
- State branch held 15 commits and JSON/README only
- Approval record stayed an open gate: `publishingEnabled=false`, 7 open gates

## 4. Remaining blockers

1. Trustworthy account-wide Actions monthly usage is still not measurable with the current repository-scoped token. Scheduling remains disabled in the workflow and the runner pauses autonomous production when usage is unknown.
2. No live evidence exists for:
   - Cloudflare Worker deployment or `/healthz`
   - real KV namespaces and media writes
   - real OAuth account connections
   - real token refresh against TikTok, Meta or Google
   - real media URL fetch by Instagram
   - real Actions quota consumption
3. Live publishing remains blocked by code and policy. The gate is still closed and no adapter is bound.
4. The integration run did not include a media publisher, so Instagram media preparation was only unit-tested, not exercised through the integration path.

## 5. Exact next approval required

Approval is requested for two decisions only:

1. Approve staging and committing these changes on a new branch (`deploy/phase-8.1-remote-batch`, commit message to be confirmed) without pushing. No stage, commit, push, deployment or DNS change has been done.
2. Approve the release posture: keep scheduling disabled and permit manual dry-runs only, until a safe, reliable Actions usage source is separately approved.

Separate explicit approval is required before any Cloudflare resource, Worker deployment, OAuth app change, real account connection, DNS change or live publication. No such approval is requested in this step.

Working tree status: all changes remain unstaged. No commits or pushes were made.
