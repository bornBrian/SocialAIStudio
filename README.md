# Social AI Studio

A cloud-first autonomous social media production and management platform.

> Status: local content pipeline and preview renderer are working. Autonomous trend discovery, audio, publishing, cloud scheduling, and analytics are **not implemented yet**.

## Architecture

- `services/content-engine` — media acquisition, cataloguing, quality inspection, motion analysis, selection, and renderer sync.
- `apps/renderer` — video production. **FFmpeg is the production renderer.** Remotion is retained only as an experiment.
- `apps/dashboard`, `services/orchestrator`, `services/publisher` — reserved; currently empty.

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
# Parse all content-engine modules
for f in services/content-engine/src/*.mjs; do node --check "$f"; done

# Validate the Python motion analysis
python -m py_compile services/content-engine/src/motion-analysis.py

# Rebuild the catalogue from existing footage (no Pexels quota used)
cd services/content-engine && npm run media:catalogue
```

## Cloud rendering (manual only)

The workflow `.github/workflows/render-video.yml` runs the real FFmpeg production pipeline on `ubuntu-latest`. It is manually triggered and never scheduled.

Required repository secret:

- `PEXELS_API_KEY`

Workflow inputs:

- `category` — one of the supported categories (default `skincare`)
- `queries` — comma-separated Pexels search queries
- `download_limit` — maximum new clips to download, 3–10 (default `6`)

The workflow installs Node.js 24, Python 3.12 with OpenCV, FFmpeg/ffprobe, and DejaVu fonts; writes the Pexels key to a temporary ignored `.env`; runs acquisition, cataloguing, quality inspection, motion analysis, selection, sync, and the FFmpeg renderer; verifies 1080x1920/30fps/15s/silent output; uploads the MP4 and provenance reports; and removes `.env` even on failure. No footage, videos, or credentials are committed.

A fresh checkout requires `apps/renderer/public/branding/clearskin-icon.png` to be tracked. The workflow fails early with an explicit error if it is missing.

Expected Actions usage is roughly 8–15 minutes per manual run. The existing zero-dollar budget and paid-usage block must remain unchanged.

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
