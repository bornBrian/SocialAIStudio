# Phase 8.1 integration verification and release preparation

Date: 2026-12-15
Scope: review, verification and release preparation only.
No stage, no commit, no push, no Cloudflare resource, no DNS change, no OAuth app change, no publication.

Working tree at review time: `HEAD dac461dc1f99a9741c8a0a5029ce8c0da8f68972`, branch `main`.
`git diff --cached --name-only`: 0 files staged.

## 0. Summary

| Item | Result |
| --- | --- |
| 1. Modified tracked files reviewed | 20 modified + 4 deleted (24 files). All explained in section 1. |
| 2. 213-file allowlist reviewed | Clean. No `.env` values, keys, media, exports or user data. Now 216 files because of 3 new files from this review. Section 2. |
| 3. Instagram media lifetime | Implemented and tested. 3600 s URL, 6 h KV retention, 14 tests pass. Section 3. |
| 4. All test suites | 415 Phase 8.1 tests pass, 98 remote-batch tests pass. 0 failures. Section 4. |
| 5. Headless-runner integration test | 31/31 checks pass with a real render. Section 5. |
| 6. GitHub Actions review | 4 issues found; none blocks release. Section 6. |
| 7. Worker / KV review | 2 defects found and fixed during item 5 (not in the Worker: in the Git state store). Section 7. |
| 8. GitHub Actions allowance | Actions is enabled. The billing API refuses this token. Verified usage is 18.3 minutes of run time. Section 8. |
| 9. Source audit | 311 entries: 216 include, 4 review, 91 exclude. Section 9. |

Two real defects were found in `services/remote-batch/src/git-state.mjs` while running the integration test with real Git. Both are fixed and covered by a new real-Git test. See section 7.1.

Nothing was deployed. Nothing was published. Nothing is staged or committed.

## 1. Modified and deleted tracked files

`git diff --stat`: 24 files, 2369 insertions, 1433 deletions. 20 are modified, 4 are deleted (the brief said 25 modified; the real count is 20 + 4).

| File | Change | Risk / note |
| --- | --- | --- |
| `.gitignore` | Adds renderer generated audio, dashboard data, orchestrator runtime history, and `.studio-state/`. | Safe. Needed for the runner. |
| `README.md` | Updates project status and adds sections for acquisition, creative campaign, control centre. | Documentation only. Refers to files that exist. |
| `apps/renderer/src/Composition.tsx` | Replaces the placeholder with a 15 s ClearSkin composition that plays three selected clips and seven text scenes. | Remotion experiment only; FFmpeg is the production renderer. Depends on `generated-media.ts` (untracked, in the allowlist) and the tracked brand icon. |
| `apps/renderer/src/Root.tsx` | Registers the additional `MotionTestComposition`. | Low. Imports `MotionTest.tsx`, which is untracked but in the allowlist. |
| `apps/renderer/src/lib/audio-plan.mjs` | Trims a chosen music section from its start for the programme duration (+4 lines). | Low. Covered by a new test. |
| `apps/renderer/src/lib/audio-plan.test.mjs` | One new test for the music section trim. | Test only. |
| `apps/renderer/src/lib/brand.mjs` | Adds `loadBrandFile(file, label)`; `loadBrand` uses it. Same validation for a brand profile outside `config/brands`. | Safe. Needed for campaign-specific brand copies. |
| `apps/renderer/src/lib/caption-layout.mjs` | Adds `wrapRichText`: word-level emphasis, per-word weight, size and colour, no-overlap placement, long-word splitting, per-word segments with delays. | Medium. Highest-logic change of the 20. Covered by new tests; the integrated render in section 5 passed. |
| `apps/renderer/src/lib/caption-layout.test.mjs` | One new test for inline white/yellow emphasis without overlap. | Test only. |
| `apps/renderer/src/render-video.mjs` | Adds `--brand-file` and `--media-manifest`; moves `drawText` to `lib/draw-text.mjs`; adds music rights check (`audio-rights.mjs`), end-card attribution (`attribution.mjs`), per-scene typography, word segments with fade expressions, source-start trimming, scene transitions. | Medium. Imports three new lib modules that are untracked and in the allowlist. The integrated render in section 5 passed. |
| `assets/footage/asset-metadata.json` | Adds 338 lines of provenance records (licence, creator, SHA-256, release status) for acquired footage. The footage files themselves stay ignored. | Low. Data only. The commit metadata will describe files that are not in the repository by design. |
| `config/brands/brand.schema.json` | Adds `defaultCategory` with six enum values. | Safe. |
| `config/brands/clearskin-ai.json` | Sets `"defaultCategory": "skincare"`. | Safe. |
| `services/content-engine/.env.example` | Documents the new acquisition limit variables. Empty values only. | Safe. |
| `services/content-engine/package.json` | Adds `media:frames` script. | Cosmetic defect: the `media:quality` line now has wrong indentation. The script target `src/frame-similarity.mjs` exists. Fix before or after the commit; it does not break anything. |
| `services/content-engine/src/acquire-media.mjs` | Atomic download to `.incoming/*.part`, SHA-256, size and completeness checks, rollback on a metadata write failure, duplicate skip by Pexels id and content hash, creator rejection, per-run and per-phase caps, API key never printed. | Medium. Largest diff (998 lines). Works with the existing selector. Covered by new tests. |
| `services/content-engine/src/acquire-media.test.mjs` | 16 new tests for the above. | Test only. |
| `services/content-engine/src/creative.mjs` | Rewrites five hook templates, adds a `consequence` template. | Low. Copy change plus one new hook type. |
| `services/content-engine/src/select-media.mjs` | Exports `getMotionData` and `isMissingCreator` for test and reuse. No logic change. | Safe. |
| `services/content-engine/src/select-media.test.mjs` | One new test for the new selector rules. | Test only. |
| `PHASE-4-PRODUCTION-CONTENT-ENGINE.md` | Deleted. | **Unrelated to this release. Exclude from the commit.** |
| `PHASE-4-RELEASE-AUDIT.md` | Deleted. | **Unrelated. Exclude.** |
| `PHASE-4.1-RELEASE-CORRECTIONS.md` | Deleted. | **Unrelated. Exclude.** |
| `PHASE-4.2-NEWER-SCHEMA-FIX.md` | Deleted. | **Unrelated. Exclude.** |

Items to keep out of the commit: the four deleted phase reports. The audit lists them as "review required". The staged commit should restore them (`git restore --` on those four paths) or leave the deletion for a separate change.

## 2. Allowlist review

Audit result after the corrections: 311 working tree entries.
216 include, 4 review (the deleted reports above), 91 exclude.

Checks made:

- Only three `.env.example` files are included, all with empty values. No `.env` file is included.
- No key, token, credential, certificate, database, media file, render output, export directory, `node_modules` or dashboard data is included.
- The `tokens.mjs` and `tokens.test.mjs` matches are token-handling source code, not secret values.
- `apps/dashboard/data/` is excluded (runtime data). `services/content-engine/data/` and `services/orchestrator/data/` runtime files are excluded.
- `exports/`, `.cloud-preview/`, `.studio-state/` and all media directories are excluded.

All required production files are present: `apps/renderer`, `apps/dashboard`, `services/content-engine`, `services/orchestrator`, `services/publisher`, `services/intelligence`, `services/remote-batch`, `deploy`, `config`, `docs`, `.github/workflows`, and the phase reports.

New files added to the allowlist by this review: `services/remote-batch/src/media-publish.mjs`, `services/remote-batch/src/media-publish.test.mjs`, `deploy/integration-check.mjs`, and this report. 213 + 3 = 216 at the moment of the audit; the report itself makes 217 at the next audit run.

The exact lists are in Appendix A and Appendix B.

## 3. Instagram media lifetime correction

New file: `services/remote-batch/src/media-publish.mjs`.
New tests: `services/remote-batch/src/media-publish.test.mjs`, 14 tests, all pass.

Behaviour:

- Signed URL lifetime: 3600 s for Instagram (`ttlForPlatform("instagram") === 3600`). 900 s remains the default for other platforms.
- KV retention: 21600 s (6 hours) minimum. The constructor refuses a shorter retention. The KV write sets `expirationTtl: 21600`.
- The token format is the one the Worker already verifies: `<id>.<expiresAtMs>.<base64url HMAC>`. A shared `verifyMediaToken` in the module matches the Worker checks (malformed 400, bad signature 403, expired 410).
- Object key is deterministic from the campaign id and the content hash, so a retry rewrites the same key and does not store a second copy. A retry also gets a fresh expiry.
- Refuses a missing file and a file above the 25 MiB KV value limit before any write. Refuses when the 1 GiB KV budget has no room.

Tests prove:

- the URL is valid at +30 minutes and at +59 minutes;
- the URL is rejected at +60 minutes with 410, while the object is still stored for retries during the next 5 hours;
- a changed signature is rejected;
- a retry reuses the same object (1 object, 2 writes to the same key);
- two different videos for one campaign get different keys;
- a 25 MiB + 1 byte file is refused with no write;
- the stored SHA-256 matches the file, so the Worker integrity check passes.

Gap: the runner does not call `createMediaPublisher` yet. The publishing path still stops at the closed gate, so there is nothing to attach the URL to. The wiring point is `publishThroughGate` in `services/remote-batch/src/main.mjs`, after the gate opens. This is listed in section 10.

## 4. Test totals

Run with `npm test` in each package and `node --test src/*.test.mjs` for `services/remote-batch`. All exit codes 0.

| Suite | Tests | Pass | Fail |
| --- | --- | --- | --- |
| `apps/renderer` | 44 | 44 | 0 |
| `services/content-engine` | 66 | 66 | 0 |
| `services/orchestrator` | 131 | 131 | 0 |
| `services/publisher` | 78 | 78 | 0 |
| `services/intelligence` | 30 | 30 | 0 |
| `apps/dashboard` | 66 | 66 | 0 |
| **Phase 8.1 subtotal** | **415** | **415** | **0** |
| `services/remote-batch` | 98 | 98 | 0 |
| **Total** | **513** | **513** | **0** |

The remote-batch total is 83 from the foundation, plus 14 media lifetime tests, plus 1 real-Git state test added in this review.

## 5. Local headless-runner integration test

Script: `deploy/integration-check.mjs`. It is repeatable: `node deploy/integration-check.mjs`.
Last run: 31/31 checks passed. Report: `exports/.integration/2026-12-15T04-27-06-433Z/integration-report.json`.

Setup: a temporary bare Git repository under `exports/.integration/<run>/` holds the `studio-state` branch. A real campaign brief (`exports/campaigns/clearskin-73-control-centre-demo/brief.json`) is seeded into the queue. The runner starts the real `services/orchestrator/src/campaign.mjs`, which runs the real FFmpeg render.

Evidence:

| Check | Result |
| --- | --- |
| First run status | `ok` |
| Campaign status | `rendered` |
| MP4 | `clearskin-campaign-modern-2026-12-15T04-27-09-485Z.mp4`, 6,347,597 bytes |
| ffprobe | 1080x1920, 18.0 s, readable |
| Package manifest | schema v1, with licence, creator and SHA-256 fields |
| Creative quality report | present |
| Audio provenance | present |
| Approval record | 7 open gates, `publishingEnabled: false`, `publishingApproved: false`, `publishable: false` |
| Publishing gate | refused on tiktok, instagram, youtube with "Live publishing is disabled by policy" and "Named human approval is missing" |
| Ledger | 3 records, none in state `published` |
| Second run | `ok`; campaign not run again; ledger unchanged; 0 publication attempts |
| Duplicate guard, simulated run | a record marked `published` is skipped (`skip_published`); tiktok is not called; the other two platforms are attempted once and refused; a further identical run sends nothing |
| State branch | 15 commits; contains only `README.md`, `locks/runner.json`, `studio-state.json` |

Note on the first render: an earlier run produced with the same brief was 20.0 s and 11.4 MB. The latest was 18.0 s and 6.3 MB. Duration depends on the creative plan chosen from the footage. Both are within the allowed short format.

Note on the duplicate guard: this check uses in-memory state and an instant campaign step so it does not render a second time. The publish function is the real gate. No platform API was called.

## 6. GitHub Actions review

File: `.github/workflows/studio-batch.yml`.

| Point | Finding |
| --- | --- |
| Schedule on default branch | `cron: "17 */6 * * *"`. Scheduled workflows run from the default branch, which is `main`. Correct. The workflow is not on GitHub yet because nothing is committed. |
| Manual trigger | `workflow_dispatch` with `dry_run` default `true`. The env expression sets `STUDIO_BATCH_DRY_RUN=1` for a schedule or an empty input. Correct fail-closed default. |
| Concurrency | `group: studio-batch`, `cancel-in-progress: false`. A running batch is never cancelled. GitHub keeps at most one pending run per group: if two runs queue, the older pending one is replaced. No queued campaign is lost, because the queue lives in the state branch, not in the workflow. |
| Second guard | The lease in the state branch is fenced. Covered by unit tests and by the integration run. |
| State branch persistence | Pushed with `contents: write` to `studio-state`. No token is committed. |
| Token in the remote URL | `STUDIO_STATE_REMOTE` contains `${{ secrets.GITHUB_TOKEN }}`. GitHub masks the value in logs. The value can appear in a process argument list for a moment. Acceptable; a credential helper would be cleaner. |
| Free-quota calculation and stop | `includedMinutes` is fixed at 2000. `usedMinutes` comes from `STUDIO_ACTIONS_MINUTES_USED`, which this workflow does not set, so it is 0. The quota guard therefore cannot stop on real Actions usage. The 6-hour schedule x 1 run limit x 12-minute estimate is about 1,440 minutes per month at worst, below 2,000, but the stop line is not measured. See section 10. |
| Secrets in logs or artifacts | `--check` prints presence only. The artifact is `batch-report.json` only, kept 3 days. The runner report contains ids, platforms and reasons. No secret is written by the code paths tested. |
| Test step | Runs only the remote-batch tests. The workflow does not run the six Phase 8.1 suites. That is acceptable for a batch job; the release check runs them. |
| Permissions | `contents: write` and `actions: read`. Read of Actions is not used by the current steps. |

## 7. Worker, KV and OAuth review

### 7.1 Defects found and fixed during this review

Both are in `services/remote-batch/src/git-state.mjs`. Both would have hit the first real scheduled run.

1. **First run could not create the state branch.** When the clone failed because the branch did not exist yet, `git init` ran in a directory that did not exist, so the whole run stopped with `state_clone_failed`. Fixed by creating the directory before init.
2. **Every push would be rejected.** The push used a bare `--force-with-lease`, which compares against a remote-tracking ref. A command-line `git fetch` does not update that ref, so the lease was always stale and every run ended in `state_contention`. Fixed by using the `FETCH_HEAD` commit from the last fetch as an explicit lease.

New test: `the state branch is created when the clone directory does not exist yet`. It uses real Git against a local bare repository. The previous fake-Git tests could not see either defect.

### 7.2 Unit-tested behaviour (no remote verification yet)

| Area | Behaviour | Evidence |
| --- | --- | --- |
| Media token | Format, HMAC, malformed 400, bad signature 403, expired 410 | Worker tests and media-publish tests |
| Media serving | Range requests, 25 MiB limit, SHA-256 integrity check (409), 404 on missing object, caching headers | Worker unit tests (20) |
| KV limits | 25 MiB value limit, 1 GiB budget, write and read budgets, error sanitising | `kv-client` tests |
| OAuth start | Random state, single-use state with 10-minute TTL, platform check, redirect check | Worker tests |
| OAuth callback | State is read and then deleted; wrong platform, expired state, wrong redirect URI are refused; tokens are sealed with AES-256-GCM and never returned in a response | Worker tests |
| Token refresh | Vault supports `replaceAfterRefresh`; the publisher has a refresh implementation tested against mocks | Unit tests only |
| Media delivery | Publisher defaults: 900 s, maximum 3600 s. New: Instagram uses 3600 s with 6 h KV retention | New media-publish tests |

### 7.3 Not verified because nothing is deployed

- The Worker has not been deployed. No KV namespace exists. No `OAUTH_VAULT_KEY` is set in Cloudflare or GitHub.
- No real OAuth code exchange, callback, refresh or revocation has run.
- No real media URL has been fetched by Instagram or by anyone else.
- The 100,000 requests per day and 1,000 KV writes per day limits are modelled in the code, not measured on the account.
- The Worker needs `OAUTH_VAULT_KEY` to seal a token at the callback. This is the documented exception from the foundation report.

### 7.4 Known gap in the batch path

The runner does not refresh access tokens. YouTube access tokens expire after about one hour and Meta tokens need periodic refresh. The vault and the publisher support it, but the batch path does not call it. This must be wired before any real post.

## 8. GitHub Actions allowance

What was verified with the authenticated `gh` CLI (account `bornBrian`, repository private, default branch `main`):

- Actions is enabled: `allowed_actions: all`.
- Two workflows exist on GitHub: `blank.yml` and `render-video.yml`. `studio-batch.yml` is not there yet.
- 8 workflow runs in December 2026, all `workflow_dispatch`, all successful. Total run time: 1,100 s, about 18.3 minutes.
- The billing endpoint `/users/bornBrian/settings/billing/actions` returns 404 and asks for the `user` scope. The token in use does not have that scope. The `plan` field of `/user` is also empty.
- The runs timing endpoint returns `run_duration_ms` but no `billable_ms` for this token.

So the exact remaining included minutes cannot be read with the current token. I did not enable billing, did not change the token scope, and did not start a run. By GitHub's published Free plan terms, a private repository gets 2,000 included minutes per month. The user can confirm the number at github.com/settings/billing. Implication for item 6: the quota guard should read real usage or a stored counter before the schedule is trusted to stop itself.

## 9. Regenerated source audit

Command: `node deploy/audit-source.mjs` (no `--stage`). Output copied to `exports/.integration/audit.txt`.

Counts: 311 entries — 216 include, 4 review, 91 exclude.

- Review (4): the deleted `PHASE-4-*` reports. Keep out of this commit.
- Exclude (91): 80 local preview evidence files under `.cloud-preview/`, 11 runtime data files in `services/*/data/`. No media, keys, `.env`, exports or user data.

Proposed commit contents: all 216 include entries (the 20 modified files, the 4 deleted files excluded, and the untracked production source, tests, workflows, deploy scripts and reports).

Proposed branch: `deploy/phase-8.1-remote-batch` (new branch from `main`; no existing branch is reset, rebased or overwritten).

Proposed commit message:

```
release: Phase 8.1 production source and zero-cost remote batch foundation

Add the production pipeline (content engine, renderer, orchestrator,
dashboard, publisher, intelligence, deploy scripts), the reviewed Phase
8.1 changes, and the zero-cost remote batch foundation: GitHub Actions
workflow, Cloudflare Worker and KV media delivery, encrypted OAuth vault,
Git-branch state store, quota and daily limits, publication idempotency,
and the Instagram 3600 s media link correction.

Publishing remains disabled by code. No deployment and no OAuth
connection is included.
```

Before creating that commit: `git restore` the four deleted `PHASE-4-*` reports, and fix the indentation of `services/content-engine/package.json`.

## 10. Remaining blockers and exact next actions

Not done, by instruction: no stage, no commit, no push, no branch, no DNS, no Cloudflare resource, no OAuth app, no publication.

Next actions, in order, each needs your approval:

1. Approve the branch name, commit message and the exclusion of the four deleted `PHASE-4-*` reports.
2. Restore the four deleted reports and fix the `package.json` indentation.
3. Run `node deploy/audit-source.mjs --stage`, review `git diff --cached --stat`, then commit and push the new branch.
4. Wire the Actions quota guard to real usage (a stored monthly counter or the billing endpoint with the right scope) so the stop line is measured, not assumed.
5. Create the KV namespaces, generate the two 32-byte base64 keys, add the Actions secrets.
6. Deploy the Worker to `workers.dev` only, check `/healthz`, then run `gh workflow run studio-batch.yml -f dry_run=true`.
7. Connect one platform through the Worker OAuth route with the vault key present.
8. Wire token refresh into the batch path, and call `createMediaPublisher` in `publishThroughGate` before the gate opens.
9. Open the publishing gate with explicit human approval for one controlled post.

---

## Appendix A — Exact include list (216 entries)

Legend: `(M)` modified tracked file, `(??)` untracked new file. Line endings normalize to CRLF on Windows; content is unchanged by that.

## Appendix B — Exact exclusion list (91 entries)

Evidence of zero-cost remote foundation remains as reported in `REMOTE-BATCH-FOUNDATION.md`.

- .gitignore  (M)
- README.md  (M)
- apps/renderer/src/Composition.tsx  (M)
- apps/renderer/src/Root.tsx  (M)
- apps/renderer/src/lib/audio-plan.mjs  (M)
- apps/renderer/src/lib/audio-plan.test.mjs  (M)
- apps/renderer/src/lib/brand.mjs  (M)
- apps/renderer/src/lib/caption-layout.mjs  (M)
- apps/renderer/src/lib/caption-layout.test.mjs  (M)
- apps/renderer/src/render-video.mjs  (M)
- assets/footage/asset-metadata.json  (M)
- config/brands/brand.schema.json  (M)
- config/brands/clearskin-ai.json  (M)
- services/content-engine/.env.example  (M)
- services/content-engine/package.json  (M)
- services/content-engine/src/acquire-media.mjs  (M)
- services/content-engine/src/acquire-media.test.mjs  (M)
- services/content-engine/src/creative.mjs  (M)
- services/content-engine/src/select-media.mjs  (M)
- services/content-engine/src/select-media.test.mjs  (M)
- .github/workflows/studio-batch.yml  (??)
- DEPLOYMENT-EXECUTION-READINESS.md  (??)
- DEPLOYMENT-FEASIBILITY-PHASE-8.1.md  (??)
- PHASE-7.7-OPERATIONAL-PRODUCT-COMPLETION.md  (??)
- PHASE-7.8-REAL-PLATFORM-CONNECTIVITY.md  (??)
- PHASE-7.9-AUTONOMOUS-CAMPAIGN-INTELLIGENCE.md  (??)
- PHASE-8.0-CLOUD-DEPLOYMENT.md  (??)
- PHASE-8.1-FINAL-ACCEPTANCE.md  (??)
- REMOTE-BATCH-FOUNDATION.md  (??)
- apps/dashboard/README.md  (??)
- apps/dashboard/package.json  (??)
- apps/dashboard/public/app.js  (??)
- apps/dashboard/public/favicon.svg  (??)
- apps/dashboard/public/fonts/OFL-Archivo.txt  (??)
- apps/dashboard/public/fonts/OFL-IBMPlexMono.txt  (??)
- apps/dashboard/public/fonts/OFL-Newsreader.txt  (??)
- apps/dashboard/public/fonts/archivo-latin.woff2  (??)
- apps/dashboard/public/fonts/newsreader-italic-latin.woff2  (??)
- apps/dashboard/public/fonts/newsreader-latin.woff2  (??)
- apps/dashboard/public/fonts/plex-mono-400-latin.woff2  (??)
- apps/dashboard/public/fonts/plex-mono-500-latin.woff2  (??)
- apps/dashboard/public/index.html  (??)
- apps/dashboard/public/lib.mjs  (??)
- apps/dashboard/public/login.html  (??)
- apps/dashboard/public/login.js  (??)
- apps/dashboard/public/styles.css  (??)
- apps/dashboard/scripts/backup.mjs  (??)
- apps/dashboard/scripts/hash-password.mjs  (??)
- apps/dashboard/server/api.mjs  (??)
- apps/dashboard/server/app.mjs  (??)
- apps/dashboard/server/auth.mjs  (??)
- apps/dashboard/server/backup.mjs  (??)
- apps/dashboard/server/brands.mjs  (??)
- apps/dashboard/server/campaign-store.mjs  (??)
- apps/dashboard/server/config.mjs  (??)
- apps/dashboard/server/connections.mjs  (??)
- apps/dashboard/server/diagnostics.mjs  (??)
- apps/dashboard/server/fs-utils.mjs  (??)
- apps/dashboard/server/instance-lock.mjs  (??)
- apps/dashboard/server/intelligence.mjs  (??)
- apps/dashboard/server/jobs.mjs  (??)
- apps/dashboard/server/publishing.mjs  (??)
- apps/dashboard/server/reviews.mjs  (??)
- apps/dashboard/server/server.mjs  (??)
- apps/dashboard/test/api.test.mjs  (??)
- apps/dashboard/test/cloud.test.mjs  (??)
- apps/dashboard/test/intelligence.test.mjs  (??)
- apps/dashboard/test/lib.test.mjs  (??)
- apps/dashboard/test/phase81.test.mjs  (??)
- apps/dashboard/test/reliability.test.mjs  (??)
- apps/dashboard/test/workflow.test.mjs  (??)
- apps/renderer/src/MotionTest.tsx  (??)
- apps/renderer/src/generated-media.json  (??)
- apps/renderer/src/generated-media.ts  (??)
- apps/renderer/src/lib/attribution.mjs  (??)
- apps/renderer/src/lib/attribution.test.mjs  (??)
- apps/renderer/src/lib/audio-rights.mjs  (??)
- apps/renderer/src/lib/audio-rights.test.mjs  (??)
- apps/renderer/src/lib/draw-text.mjs  (??)
- apps/renderer/src/lib/draw-text.test.mjs  (??)
- config/brands/ritual-works.json  (??)
- deploy/audit-source.mjs  (??)
- deploy/free-vm/Caddyfile  (??)
- deploy/free-vm/README.md  (??)
- deploy/free-vm/healthcheck.sh  (??)
- deploy/free-vm/install.sh  (??)
- deploy/free-vm/social-ai-studio-backup.service  (??)
- deploy/free-vm/social-ai-studio-backup.timer  (??)
- deploy/free-vm/social-ai-studio.env.example  (??)
- deploy/free-vm/social-ai-studio.service  (??)
- deploy/integration-check.mjs  (??)
- docs/PRODUCT-ROADMAP.md  (??)
- services/content-engine/src/discover-assets.mjs  (??)
- services/content-engine/src/frame-similarity.mjs  (??)
- services/content-engine/src/frame-similarity.test.mjs  (??)
- services/content-engine/src/inspect-media.mjs  (??)
- services/content-engine/src/media-catalogue.backup.mjs  (??)
- services/intelligence/README.md  (??)
- services/intelligence/package.json  (??)
- services/intelligence/src/controls.mjs  (??)
- services/intelligence/src/controls.test.mjs  (??)
- services/intelligence/src/learning.mjs  (??)
- services/intelligence/src/learning.test.mjs  (??)
- services/intelligence/src/proposals.mjs  (??)
- services/intelligence/src/proposals.test.mjs  (??)
- services/intelligence/src/research.mjs  (??)
- services/intelligence/src/research.test.mjs  (??)
- services/intelligence/src/runner.mjs  (??)
- services/intelligence/src/runner.test.mjs  (??)
- services/intelligence/src/workspace.mjs  (??)
- services/orchestrator/README.md  (??)
- services/orchestrator/examples/clearskin-ai-campaign.json  (??)
- services/orchestrator/package.json  (??)
- services/orchestrator/src/acquisition-workflow.test.mjs  (??)
- services/orchestrator/src/audio-design.mjs  (??)
- services/orchestrator/src/brief.mjs  (??)
- services/orchestrator/src/brief.test.mjs  (??)
- services/orchestrator/src/campaign-history.mjs  (??)
- services/orchestrator/src/campaign-state.mjs  (??)
- services/orchestrator/src/campaign.mjs  (??)
- services/orchestrator/src/campaign.test.mjs  (??)
- services/orchestrator/src/concepts.mjs  (??)
- services/orchestrator/src/concepts.test.mjs  (??)
- services/orchestrator/src/config.mjs  (??)
- services/orchestrator/src/creative-media.mjs  (??)
- services/orchestrator/src/creative-plan.mjs  (??)
- services/orchestrator/src/creative-quality.mjs  (??)
- services/orchestrator/src/creative.test.mjs  (??)
- services/orchestrator/src/format-blueprints.mjs  (??)
- services/orchestrator/src/freshness-migration.mjs  (??)
- services/orchestrator/src/freshness-migration.test.mjs  (??)
- services/orchestrator/src/freshness.mjs  (??)
- services/orchestrator/src/fs-utils.mjs  (??)
- services/orchestrator/src/lock.mjs  (??)
- services/orchestrator/src/lock.test.mjs  (??)
- services/orchestrator/src/manifest.mjs  (??)
- services/orchestrator/src/manifest.test.mjs  (??)
- services/orchestrator/src/media.mjs  (??)
- services/orchestrator/src/music-import.mjs  (??)
- services/orchestrator/src/music-library.mjs  (??)
- services/orchestrator/src/music.test.mjs  (??)
- services/orchestrator/src/package-verify.mjs  (??)
- services/orchestrator/src/phase71.test.mjs  (??)
- services/orchestrator/src/phase72.test.mjs  (??)
- services/orchestrator/src/phase76.test.mjs  (??)
- services/orchestrator/src/process-control.mjs  (??)
- services/orchestrator/src/process-control.test.mjs  (??)
- services/orchestrator/src/render-verify.test.mjs  (??)
- services/orchestrator/src/render.mjs  (??)
- services/orchestrator/src/research.mjs  (??)
- services/orchestrator/src/research.test.mjs  (??)
- services/orchestrator/src/script-copy.mjs  (??)
- services/orchestrator/src/script.mjs  (??)
- services/orchestrator/src/script.test.mjs  (??)
- services/orchestrator/src/selection.mjs  (??)
- services/orchestrator/src/selection.test.mjs  (??)
- services/orchestrator/src/test-support.mjs  (??)
- services/orchestrator/src/transaction.test.mjs  (??)
- services/orchestrator/src/trend-intelligence.mjs  (??)
- services/publisher/.env.example  (??)
- services/publisher/README.md  (??)
- services/publisher/package.json  (??)
- services/publisher/src/analytics-official.mjs  (??)
- services/publisher/src/analytics-official.test.mjs  (??)
- services/publisher/src/analytics.mjs  (??)
- services/publisher/src/analytics.test.mjs  (??)
- services/publisher/src/execution.mjs  (??)
- services/publisher/src/execution.test.mjs  (??)
- services/publisher/src/fs-utils.mjs  (??)
- services/publisher/src/http.mjs  (??)
- services/publisher/src/http.test.mjs  (??)
- services/publisher/src/instagram.mjs  (??)
- services/publisher/src/instagram.test.mjs  (??)
- services/publisher/src/media-delivery.mjs  (??)
- services/publisher/src/media-delivery.test.mjs  (??)
- services/publisher/src/oauth.mjs  (??)
- services/publisher/src/oauth.test.mjs  (??)
- services/publisher/src/platforms.mjs  (??)
- services/publisher/src/platforms.test.mjs  (??)
- services/publisher/src/probe.mjs  (??)
- services/publisher/src/probe.test.mjs  (??)
- services/publisher/src/publications.mjs  (??)
- services/publisher/src/publications.test.mjs  (??)
- services/publisher/src/store-utils.mjs  (??)
- services/publisher/src/test-support.mjs  (??)
- services/publisher/src/tiktok.mjs  (??)
- services/publisher/src/tiktok.test.mjs  (??)
- services/publisher/src/tokens.mjs  (??)
- services/publisher/src/tokens.test.mjs  (??)
- services/publisher/src/validation.mjs  (??)
- services/publisher/src/validation.test.mjs  (??)
- services/publisher/src/youtube.mjs  (??)
- services/publisher/src/youtube.test.mjs  (??)
- services/remote-batch/.env.example  (??)
- services/remote-batch/package.json  (??)
- services/remote-batch/src/config.mjs  (??)
- services/remote-batch/src/git-state.mjs  (??)
- services/remote-batch/src/git-state.test.mjs  (??)
- services/remote-batch/src/idempotency.mjs  (??)
- services/remote-batch/src/idempotency.test.mjs  (??)
- services/remote-batch/src/kv-client.mjs  (??)
- services/remote-batch/src/kv-client.test.mjs  (??)
- services/remote-batch/src/limits.mjs  (??)
- services/remote-batch/src/limits.test.mjs  (??)
- services/remote-batch/src/main.mjs  (??)
- services/remote-batch/src/media-publish.mjs  (??)
- services/remote-batch/src/media-publish.test.mjs  (??)
- services/remote-batch/src/quota.mjs  (??)
- services/remote-batch/src/quota.test.mjs  (??)
- services/remote-batch/src/runner.mjs  (??)
- services/remote-batch/src/runner.test.mjs  (??)
- services/remote-batch/src/vault.mjs  (??)
- services/remote-batch/src/vault.test.mjs  (??)
- services/remote-batch/src/worker.test.mjs  (??)
- services/remote-batch/worker/worker.mjs  (??)
- services/remote-batch/worker/wrangler.toml  (??)

## Appendix B — Exact exclusion list (91 entries)

- .cloud-preview/48839030736/social-ai-studio-preview-5-1/clearskin-modern-2026-12-11T17-42-57-531Z.mp4  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f01.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f02.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f03.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f04.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f05.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f06.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f07.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f08.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f09.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/frames/f10.png  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_10.9.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_11.1.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_3.4.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_3.6.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_6.9.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/cut_7.1.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f01.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f02.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f03.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f04.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f05.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f06.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f07.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f08.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f09.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-preview-5-1/small/f10.jpg  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/apps/renderer/src/generated-media.json  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/assets/footage/asset-metadata.json  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/services/content-engine/data/media-catalog.json  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/services/content-engine/data/motion-report.json  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/services/content-engine/data/quality-report.json  (??) — local preview evidence
- .cloud-preview/48839030736/social-ai-studio-provenance-5-1/services/content-engine/data/selected-media.json  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/cap1.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/cap3.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/contact.jpg  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-0.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-10.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-12.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-14.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-2.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-4.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-6.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/inspection/f-8.5.png  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-preview-7-1/clearskin-modern-2026-12-12T08-22-15-775Z.mp4  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/apps/renderer/src/generated-media.json  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/assets/footage/asset-metadata.json  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/services/content-engine/data/media-catalog.json  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/services/content-engine/data/motion-report.json  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/services/content-engine/data/quality-report.json  (??) — local preview evidence
- .cloud-preview/48951668802/social-ai-studio-provenance-7-1/services/content-engine/data/selected-media.json  (??) — local preview evidence
- .cloud-preview/PREVIEW-REPORT.md  (??) — local preview evidence
- .cloud-preview/inspection/contact.jpg  (??) — local preview evidence
- .cloud-preview/inspection/frame-01.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-02.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-03.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-04.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-05.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-06.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-07.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-08.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-09.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-10.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-11.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-12.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-13.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-14.png  (??) — local preview evidence
- .cloud-preview/inspection/frame-15.png  (??) — local preview evidence
- .cloud-preview/inspection/small-01.jpg  (??) — local preview evidence
- .cloud-preview/inspection/small-04.jpg  (??) — local preview evidence
- .cloud-preview/inspection/small-07.jpg  (??) — local preview evidence
- .cloud-preview/inspection/small-13.jpg  (??) — local preview evidence
- .cloud-preview/inspection/small-15.jpg  (??) — local preview evidence
- .cloud-preview/social-ai-studio-preview-6-1/clearskin-modern-2026-12-11T21-38-05-170Z.mp4  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/apps/renderer/src/generated-media.json  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/assets/footage/asset-metadata.json  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/services/content-engine/data/media-catalog.json  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/services/content-engine/data/motion-report.json  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/services/content-engine/data/quality-report.json  (??) — local preview evidence
- .cloud-preview/social-ai-studio-provenance-6-1/services/content-engine/data/selected-media.json  (??) — local preview evidence
- services/content-engine/data/acquisition-phase.json  (??) — runtime data
- services/content-engine/data/acquisition-report.json  (??) — runtime data
- services/content-engine/data/frame-signatures.json  (??) — runtime data
- services/content-engine/data/media-catalog.json  (??) — runtime data
- services/content-engine/data/motion-report.json  (??) — runtime data
- services/content-engine/data/quality-report.json  (??) — runtime data
- services/content-engine/data/selected-media.json  (??) — runtime data
- services/content-engine/data/selection-history.json  (??) — runtime data
- services/orchestrator/data/freshness-migration-report.json  (??) — runtime data
- services/orchestrator/data/music-catalog.json  (??) — runtime data
- services/orchestrator/data/music-sources.json  (??) — runtime data

## Appendix C — Review-required entries (4, deleted tracked files)

- PHASE-4-PRODUCTION-CONTENT-ENGINE.md  (D) — deleted phase report. Keep the deletion out of this change until you confirm it.
- PHASE-4-RELEASE-AUDIT.md  (D) — deleted phase report. Keep the deletion out of this change until you confirm it.
- PHASE-4.1-RELEASE-CORRECTIONS.md  (D) — deleted phase report. Keep the deletion out of this change until you confirm it.
- PHASE-4.2-NEWER-SCHEMA-FIX.md  (D) — deleted phase report. Keep the deletion out of this change until you confirm it.
