# Social AI Studio — Cloud Execution Audit and Correction

Date: 15 December 2026
Branch: `deploy/phase-8.1-remote-batch`
Scope: audit the campaign-to-analytics execution path, correct the manual remote render path for multiple brands, install renderer dependencies from the lockfile, and keep publishing closed.
Policy: no commit, no push, no deployment, no DNS change, no account connection, no publication, no billing change, no R2, no paid compute. No secret value was read or printed.

## 1. Actual execution path

| Stage | Real code path | Runs in GitHub Actions? | Local or manual? |
| --- | --- | --- | --- |
| Campaign creation | `apps/dashboard` validates a brief and queues a local job (`jobs.mjs`, `api.mjs`); `services/orchestrator/src/campaign.mjs` validates the same brief. Remote batch reads queued briefs from `studio-state.json` on the `studio-state` branch. | **No.** No workflow creates, validates or enqueues a campaign brief. `render-video.yml` builds a brief from manual inputs for one run. | Yes. Dashboard or a manual state-branch queue edit creates campaigns. |
| Acquisition | `campaign.mjs --acquire` -> `services/orchestrator/src/media.mjs` `runAcquisitionWorkflow` -> content-engine `acquire-media.mjs`, catalogue, quality inspection, motion analysis. | **Yes, optional.** `render-video.yml` runs it on a full run when `acquire=true` and `PEXELS_API_KEY` is set. `studio-batch.yml` starts `campaign.mjs`; a queued brief with `options.acquire=true` triggers it when the batch is allowed to run production. | Yes, local campaign runs can acquire with `--acquire`. |
| Rendering | `campaign.mjs` -> `services/orchestrator/src/render.mjs` `runRenderStage` -> `apps/renderer/src/render-video.mjs` -> FFmpeg. The campaign brand profile is generated per campaign. | **Yes.** `render-video.yml` runs the real campaign render on `ubuntu-latest`. `studio-batch.yml` installs the renderer toolchain and the runner starts `campaign.mjs`, which starts the production renderer. The batch production path is still paused when Actions usage is unknown. | Yes, dashboard or direct `campaign.mjs`. |
| Review | Campaign package files: `campaign-manifest.json`, `summary.md`, `render/*.mp4`, `render/*.provenance.json`, `creative-quality.json`. | **Artifact upload only.** No automated review or notification step. | Yes. A human reviews the package or downloaded artifact. |
| Approval | `approval.json`, fail-closed: `publishingApproved=false`, `publishable=false`, `publishingEnabled=false`, open gates listed. | **No approval step exists.** No workflow grants approval. | Yes. Explicit human approval remains required. |
| Publishing | `services/publisher/src/execution.mjs` gate; `LIVE_POLICY.livePublishingEnabled=false`; no adapter bound. `studio-batch` production path calls `publishThroughGate`, which refuses every platform. `render-video.yml` has no publish step. | **No live publish.** The batch path may only reach the closed gate. | No live publish exists. |
| Analytics | `services/publisher/src/analytics.mjs` and `analytics-official.mjs`. | **No.** No workflow calls analytics. | Yes, local/manual and not part of this correction. |

Summary: GitHub Actions can now render a campaign-specific video for a supported brand and return the package for review, but campaign creation, human review, approval, publishing and analytics remain outside the automated cloud path. Publishing stays closed by code.

## 2. Changes made

Exact changed files in this correction:

| File | Change |
| --- | --- |
| `.github/workflows/render-video.yml` | Replaced the ClearSkin-only media pipeline with a manual, dry-run-by-default, multi-brand campaign pipeline. Inputs now include `brand` (`clearskin-ai`, `ritual-works`), `campaign_id`, `product_topic`, `objective`, `audience`, `platforms`, `category`, `creative_format`, `queries`, `call_to_action`, `duration_days`, `download_limit`, `acquire` and `dry_run`. Runs `npm ci` in `apps/renderer`, installs pinned FFmpeg/Python/OpenCV/NumPy/DejaVu dependencies, builds a validated brief, runs the orchestrator campaign pipeline on a full run, verifies the rendered package with `ffprobe`, and uploads the campaign-specific MP4, provenance, manifest, approval record and reports. |
| `.github/workflows/studio-batch.yml` | Added Python 3.12 setup, FFmpeg/DejaVu system packages, pinned OpenCV/NumPy, `npm ci` in `apps/renderer` from `package-lock.json`, a production-renderer preflight check, and upload of rendered campaign review artifacts. Manual trigger only; dry-run remains default. |
| `deploy/build-campaign-brief.mjs` | New helper. Loads the selected brand profile, validates the brief with the orchestrator's `validateBrief`, checks a declared brand logo exists, writes the brief JSON and emits safe workflow outputs. |
| `deploy/verify-cloud-campaign.mjs` | New helper. Verifies manifest, brief brand, fail-closed approval record, provenance, actual MP4 size and `ffprobe` frame rate/size/duration without hardcoding a ClearSkin filename. |
| `apps/renderer/src/render-video.mjs` | Removed the hardcoded ClearSkin logo fallback. A brand profile can now set an optional relative `logo` path under `apps/renderer/public/`; `SOCIAL_AI_STUDIO_BRAND_LOGO` still overrides it. A brand without a logo renders a text-only end card. Audio input indexing and end-card filter graph now handle an absent logo. |
| `config/brands/brand.schema.json` | Documented the optional `logo` field as string or null. |
| `config/brands/clearskin-ai.json` | Added `"logo": "branding/clearskin-icon.png"`. |
| `config/brands/ritual-works.json` | Added `"logo": null`. Ritual Works no longer gets the ClearSkin logo. |
| `README.md` | Updated the manual cloud rendering section to match the new multi-brand, dry-run-default workflow. |
| `PHASE-8.1-CLOUD-EXECUTION-AUDIT.md` | This report. |

No changes were made to the publishing gate, publisher code, OAuth code, billing, Cloudflare resources, DNS, or unrelated projects.

## 3. Verification performed

| Check | Command | Result |
| --- | --- | --- |
| YAML parse | `python -c "import yaml; ..."` on both workflow files | Both parsed as valid YAML. |
| Renderer tests | `cd apps/renderer && npm test` | 44 passed, 0 failed, exit 0. |
| Orchestrator tests | `cd services/orchestrator && npm test` | 131 passed, 0 failed, exit 0. |
| Brief builder, ClearSkin | `deploy/build-campaign-brief.mjs` with `CAMPAIGN_BRAND=clearskin-ai` | Valid brief, category `skincare`, logo `branding/clearskin-icon.png`. |
| Brief builder, Ritual Works | `deploy/build-campaign-brief.mjs` with `CAMPAIGN_BRAND=ritual-works` | Valid brief, category `skincare`, logo `null`. |
| Renderer dry run, ClearSkin | `node src/render-video.mjs --brand clearskin-ai --dry-run` | Exit 0; FFmpeg graph includes the ClearSkin logo input. |
| Renderer dry run, Ritual Works | `node src/render-video.mjs --brand ritual-works --dry-run` | Exit 0; end card is text-only with no borrowed ClearSkin logo. |
| Package verifier | `node deploy/verify-cloud-campaign.mjs --root exports/campaigns --campaign-id ritual-works-ai-20261214-01 --brand ritual-works` | Verified existing real package: 6,137,756 bytes, 1080x1920, 30 fps, 14.43 s, 1 audio stream, approval gate closed with 7 open gates. |
| Syntax checks | `node --check` on changed scripts | Passed. |

Not rerun: the other four Phase 8.1 suites and `deploy/integration-check.mjs`. No code they cover was changed in this correction, and the user stated the prior 483-test result was complete.

Not demonstrated: no GitHub Actions workflow was triggered in this correction. No cloud render, cloud deployment or autonomous publish was observed.

## 4. Remaining blockers

1. **No cloud evidence yet.** The corrected workflows have passed local YAML, helper, renderer dry-run, renderer test and orchestrator test checks only. Actions execution is not demonstrated until the branch is pushed and the manual procedure below is run with approval.
2. **Fresh runner media.** `assets/footage` and content-engine `data/` are ignored by Git. A full `render-video.yml` run on a fresh runner needs `acquire=true` and the `PEXELS_API_KEY` secret, or a restored media library cache / existing selection. With `acquire=false` on a fresh runner, the campaign media stage will fail honestly rather than invent footage.
3. **Batch production remains paused when quota is unknown.** `studio-batch.yml` still has no `schedule` trigger. The runner pauses autonomous production because trustworthy account-wide Actions usage cannot be measured with the repository-scoped token. Manual dry-runs are permitted and start no campaign. A basic `studio-batch` run also needs the Cloudflare/vault secrets required by `main.mjs --check`.
4. **Campaign creation is still local or manual.** No workflow writes a new campaign into the `studio-state` branch. `render-video.yml` builds a one-off brief from manual inputs instead. A cloud-held queue needs a separate approved design.
5. **Review and approval are manual.** The package is uploaded for review; no workflow approves it. Publishing remains closed by code in all paths.
6. **Ritual Works has no logo asset.** It now renders a text-only end card instead of the ClearSkin logo. Add a logo file and set `logo` in `config/brands/ritual-works.json` if one is required.
7. **Remotion and React are installed from the lockfile but are not used by the production renderer.** The production renderer is FFmpeg. The experimental Remotion path was not exercised in the workflow.
8. **Unchanged Phase 8.1 blockers** remain: no live evidence for Worker deployment, real KV, OAuth connections, provider token refresh, Instagram media URL fetch, real Actions quota usage, or live publishing/analytics.

## 5. Commands to review the staged change

Only the files touched by this correction were added to the existing branch index. The rest of the branch content was not staged again.

```bash
git status --short
git diff --cached --stat
git diff --cached -- .github/workflows/render-video.yml .github/workflows/studio-batch.yml apps/renderer/src/render-video.mjs config/brands/brand.schema.json config/brands/clearskin-ai.json config/brands/ritual-works.json deploy/build-campaign-brief.mjs deploy/verify-cloud-campaign.mjs README.md PHASE-8.1-CLOUD-EXECUTION-AUDIT.md
```

Local checks if you want to repeat them:

```bash
set -o pipefail
(cd apps/renderer && npm test)
(cd services/orchestrator && npm test)
node --check apps/renderer/src/render-video.mjs
node --check deploy/build-campaign-brief.mjs
node --check deploy/verify-cloud-campaign.mjs
python -c "import yaml; [yaml.safe_load(open(f, encoding='utf-8')) for f in ['.github/workflows/render-video.yml', '.github/workflows/studio-batch.yml']]"
```

No commit or push was done. Do not commit or push without separate approval.

## 6. End-to-end GitHub Actions dry-run acceptance procedure

Run this only after separate approval to commit and push `deploy/phase-8.1-remote-batch`, and confirm the repository secrets are set. Never set a payment method or upgrade a plan.

### A. Dry-run validation for both supported brands (default, no campaign started)

```bash
gh workflow run render-video.yml --ref deploy/phase-8.1-remote-batch \
  -f brand=clearskin-ai -f dry_run=true
gh run watch

gh workflow run render-video.yml --ref deploy/phase-8.1-remote-batch \
  -f brand=ritual-works -f dry_run=true
gh run watch
```

Acceptance evidence:
- Both runs succeed.
- The log says `DRY RUN: brand, brief and toolchain validated.`
- The `cloud-campaign-inputs-*` artifact contains a valid `brief.json` with the selected brand and generated campaign id.
- No rendered MP4 artifact exists and no Pexels, platform or analytics call is made.

### B. Full preview run per brand (render only; publishing stays closed)

Requires the `PEXELS_API_KEY` repository secret. This uses only the free Pexels API and GitHub Actions minutes.

```bash
gh workflow run render-video.yml --ref deploy/phase-8.1-remote-batch \
  -f brand=clearskin-ai -f product_topic="skin barrier repair" \
  -f dry_run=false -f acquire=true -f download_limit=6
gh run watch

gh workflow run render-video.yml --ref deploy/phase-8.1-remote-batch \
  -f brand=ritual-works -f product_topic="daily skincare routine" \
  -f dry_run=false -f acquire=true -f download_limit=6
gh run watch
```

Acceptance evidence for each run:
- The job succeeds and says the campaign package is complete.
- The `cloud-campaign-preview-*` artifact contains an MP4, its `.provenance.json`, `campaign-manifest.json`, `approval.json`, `summary.md`, `creative-quality.json`, `creative-audio-provenance.json` and `verify-report.json`.
- `verify-report.json` shows `verified: true`, the expected brand, a frame at 1080x1920 (or the platform frame), 30 fps, and `publishingApproved: false`, `publishingEnabled: false`.
- `approval.json` shows `publishingApproved: false`, `publishable: false`, `publishingEnabled: false` and one or more open gates.
- The ClearSkin run uses its logo; the Ritual Works run has no ClearSkin logo.
- No platform API call is made. No account is connected. No post is published or scheduled.

### C. Batch runner dry-run (no campaign, no publish)

Requires the Cloudflare/vault secrets used by `main.mjs --check`.

```bash
gh workflow run studio-batch.yml --ref deploy/phase-8.1-remote-batch -f dry_run=true
gh run watch
```

Acceptance evidence:
- Configuration validation passes and prints presence only, never values.
- The production renderer preflight passes.
- The batch report shows no campaign started and no publication.
- If queued campaigns exist and Actions usage is unknown, the report shows `paused_quota` with `quotaUnknown: true` and keeps the queue.

### D. Stop line

Do not change DNS, deploy the Worker, connect any social account, open the publishing gate, add a card, enable billing, or run a live publication/analytics call until separate explicit approval. This correction does not claim cloud deployment or autonomous publishing is complete.
