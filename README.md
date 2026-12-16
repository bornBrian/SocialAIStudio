# Social AI Studio

A cloud-first autonomous social media production and management platform.

> Status: the local content pipeline, campaign orchestrator, creative planning/casting, synthesized sound design, preview renderer and a local production control centre are working. OAuth connection and upload clients for TikTok, Instagram and YouTube are implemented and tested against mocked APIs. Live publishing, scheduling, official analytics retrieval and a public media host remain **closed or external**. Remaining requirements are recorded in [`docs/PRODUCT-ROADMAP.md`](docs/PRODUCT-ROADMAP.md).

## Architecture

- `services/content-engine` — media acquisition, cataloguing, quality inspection, motion analysis, selection, and renderer sync.
- `apps/renderer` — video production. **FFmpeg is the production renderer.** Remotion is retained only as an experiment.
- `services/orchestrator` — transactional campaign pipeline: research, concepts, creative plan, cast, render, quality gate and package manifest.
- `apps/dashboard` — local production control centre: campaign queue, briefs, brand configuration, previews, quality/provenance review, fail-closed approval records and the Phase 7.9 intelligence workspace.
- `services/intelligence` — autonomous campaign intelligence: evidence-based proposals, creative decisions, performance learning and a guarded production runner. No paid service and no publishing.
- `services/publisher` — real OAuth, TikTok Content Posting, Instagram Reels, YouTube resumable upload, signed local media previews, publication safety and analytics retrieval. Live publishing is disabled by code.

## Prerequisites

- Node.js 24+
- Python 3 with OpenCV (`pip install opencv-python-headless`)
- FFmpeg and ffprobe on `PATH`
- A free Pexels API key (https://www.pexels.com/api/)

Renderer fonts are detected automatically (Segoe UI on Windows, DejaVu/Liberation on Linux, Arial on macOS). Override with `SOCIAL_AI_STUDIO_FONT_BOLD` and `SOCIAL_AI_STUDIO_FONT_REGULAR` if needed. The brand logo defaults to `apps/renderer/public/branding/clearskin-icon.png`.

## Setup

```bash
cd services/content-engine
cp .env.example .env
# Edit .env and set PEXELS_API_KEY. Never commit .env.
```

## Run the full media pipeline (Windows)

```bash
cd /d D:\SocialAIStudio\services\content-engine
npm run media:pipeline -- skincare "natural skincare routine" "face massage"
```

The pipeline runs, in order:

1. Pexels acquisition (new clips, quota-limited)
2. Media catalogue
3. Technical quality inspection
4. Quality-updated catalogue
5. OpenCV motion analysis
6. Motion-aware selection
7. Renderer media sync
8. FFmpeg render

It stops after selection if fewer than three clips are available, before syncing or rendering.

Acquisition is atomic and provenance-first: a transfer lands in
`assets/footage/.incoming/*.part`, is validated and hashed, then renamed into
its category directory; metadata is written atomically afterwards, and a failed
metadata write removes the promoted file. Limits are 2 downloads / 180 MB total /
60 MB per file / 5 requests / 5-45 s per clip by default. See
`services/orchestrator/README.md` for the campaign `--acquire` workflow.

## Creative campaign (Phase 6.1)

```bash
cd services/orchestrator
node src/campaign.mjs --brief examples/clearskin-ai-campaign.json \
  --out ../../exports/campaigns-creative --creative --offline
```

`--creative` adds a deterministic blueprint before rendering: format chosen by
objective/platform/footage (or forced with
`brief.creativeDirection.format`), deliberate hook casting with unique creators,
per-scene typography (anchor, size, weight, inline white/yellow words and
per-word fades), scene-aware synthesized music/SFX, and measurable quality
gates. Freshness uses a persisted 14-day creative cooldown
(`services/orchestrator/data/creative-usage.json`, configurable with
`--usage-file` and `--freshness-cooldown-days`). All sound is generated locally
with FFmpeg; no downloaded or trending audio is used. Every package carries its
audio stems and `final-mix.wav` for human listening review.
Artifacts: `creative-plan.json`, `creative-media.json`,
`audio/creative-audio-provenance.json`, `creative-quality.json` (technical,
creative coherence, visual, originality/freshness, audio and platform).
Publishing stays disabled, and human listening approval remains pending.

## Daily autopilot (zero cost)

`.github/workflows/daily-autopilot.yml` runs on a free GitHub Actions schedule.
It renders the due slots from `config/autopilot.json`, posts them to YouTube
Shorts, TikTok, Instagram Reels and Facebook Reels through
`services/publisher/src/live.mjs`, and studies YouTube stats to pick better
topics next time. Live posting needs both `liveEnabled: true` with a named
`approver` in the config and the repository variable `AUTOPILOT_LIVE=true`.
Without both, the run renders only. Setup steps, free API credentials and
monetization limits are in [`docs/AUTOPILOT.md`](docs/AUTOPILOT.md).
Step-by-step setup (accounts, secrets, switches, first test) is in
[`docs/SETUP_GUIDE.md`](docs/SETUP_GUIDE.md).

## Production control centre

```bash
node apps/dashboard/server/server.mjs
# open http://127.0.0.1:4317
```

A zero-dependency dashboard over the same packages the orchestrator writes. It can:

- create a campaign from a real brief and enqueue the actual `campaign.mjs` process;
- report observed stage output and persist queue records in `apps/dashboard/data/jobs.json`;
- stream the rendered MP4 with byte-range support, plus audio, captions and every package artifact;
- show the seven-dimension quality report, footage/music provenance and open publishing gates;
- edit presentation/copy fields in `config/brands` (publishing flags are not writable);
- record a local human review without modifying `approval.json` or opening a publishing gate;
- retry failed runs, cancel running process trees and dismiss finished job records.

It listens on loopback only by default. Publishing and scheduling remain disabled and no platform API is called.

For remote operation, set `DASHBOARD_AUTH_HASH` (generate it with `node apps/dashboard/scripts/hash-password.mjs`) and put HTTPS in front of the process. A non-loopback bind without a password hash is refused. TLS can also terminate in Node with `DASHBOARD_TLS_CERT_FILE` and `DASHBOARD_TLS_KEY_FILE`.

- `DASHBOARD_AUTH=required` forces authentication on loopback too.
- `DASHBOARD_DATA_DIR` and `DASHBOARD_OUT_ROOT` move mutable state outside the code directory.
- `DASHBOARD_MAX_JOBS_PER_DAY` caps production jobs in a rolling 24 hours.
- `DASHBOARD_TRUST_PROXY=1` trusts `X-Forwarded-Proto` from a reverse proxy.

The zero-cost deployment design, provider limits and recovery procedure are in `deploy/free-vm/README.md`. No cloud provider was activated; see `PHASE-8.0-CLOUD-DEPLOYMENT.md` and the Phase 8.1 production-acceptance report in `PHASE-8.1-FINAL-ACCEPTANCE.md`.

```bash
cd apps/dashboard && npm test
```

## Generate a preview from the current selection

```bash
cd /d D:\SocialAIStudio
node apps/renderer/src/render-video.mjs
```

or, from `apps/renderer`:

```bash
npm run render:production
```

Output: `apps/renderer/out/clearskin-modern-<timestamp>.mp4` — 15 seconds, 1080x1920, 30 FPS, H.264, silent. Publishing is disabled by default.

## Tests and checks

```bash
cd services/orchestrator && npm test
cd services/content-engine && npm test
cd apps/renderer && npm test
```


```bash
# Parse all content-engine modules
for f in services/content-engine/src/*.mjs; do node --check "$f"; done

# Validate the Python motion analysis
python -m py_compile services/content-engine/src/motion-analysis.py

# Rebuild the catalogue from existing footage (no Pexels quota used)
cd services/content-engine && npm run media:catalogue
```

## Cloud rendering (manual only)

The workflow `.github/workflows/render-video.yml` runs one multi-brand campaign from brief through FFmpeg render to a review package on `ubuntu-latest`. It is manually triggered and never scheduled. Dry run is the default: it validates the selected brand, brief and toolchain only.

Required repository secret (only when `dry_run=false` and `acquire=true`):

- `PEXELS_API_KEY`

Workflow inputs:

- `brand` — supported brand profile id (`clearskin-ai`, `ritual-works`)
- `campaign_id`, `product_topic`, `objective`, `audience`, `platforms`, `category`, `creative_format`, `queries`, `call_to_action`, `duration_days`
- `download_limit` — maximum new Pexels clips to download, 3–10 (default `6`)
- `acquire` — allow Pexels acquisition on a full run
- `dry_run` — default `true`; validates inputs only, starts no campaign and renders nothing

The workflow installs Node.js 24, Python 3.12 with pinned OpenCV/NumPy, FFmpeg/ffprobe, and DejaVu fonts; runs `npm ci` in `apps/renderer` from the tracked lockfile; builds and validates a brand-specific campaign brief; and on a full run executes the orchestrator campaign pipeline. It uploads the campaign-specific MP4, provenance, manifest and approval record. Publishing is disabled by code, the approval gate stays closed, and no account connection or post is made. No footage, videos or credentials are committed.

A brand can set an optional `logo` path in `config/brands/<brand>.json` under `apps/renderer/public/`. Brands without a logo render a text-only end card instead of borrowing the ClearSkin logo. The helper reads the brand profile and fails early if a declared logo is missing.

Expected Actions usage is roughly 8–15 minutes per full manual run. The existing zero-dollar budget and paid-usage block must remain unchanged.

## Remotion (experimental only)

Remotion is **not** the production renderer and previously produced slow-motion/abrupt motion. The source is kept for experiments:

```bash
cd apps/renderer
npm run studio:experimental
npm run render:experimental
```

## Development principles

- Zero-budget operation using verified free services.
- No unexpected billing.
- Secrets stay local; `.env` is ignored.
- Human approval before publishing.
- No medical claims for ClearSkin AI.
- Keep large media, generated videos, and debug artifacts out of Git.

## Licensing

Pexels footage is recorded as `pexels-license-family-declared` with `rightsReview: not-reviewed`. This means the Pexels license family applies but individual model/property/trademark rights have **not** been independently reviewed. Preview selection uses an explicit allowlist containing only `pexels-license-family-declared`; missing, null, empty, unknown, or unexpected statuses are rejected. Every asset remains `approvedForPublishing: false`.

Pexels API attribution reaches the deliverables: the campaign end card credits the photographers and names Pexels, publishing captions carry clickable Pexels/creator/asset links, and the summary plus render provenance sidecar record the same credits. The sidecar is verified against the clips actually used before a package is promoted.
