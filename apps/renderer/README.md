
# Social AI Studio — Video Renderer

The video rendering engine for Social AI Studio, built with Remotion, React, and TypeScript.

## Requirements

- Node.js 20.19+, 22.13+, or 24+
- npm

## Install dependencies

```bash
npm ci
```

## Start Remotion Studio

```bash
npm run dev
```

## Run checks

```bash
npm run lint
```

## Render a vertical video

```bash
npx remotion render MyComp out/video.mp4
```

## Project structure

- `src/Composition.tsx` — video composition and animation.
- `src/Root.tsx` — Remotion composition registration.
- `src/index.ts` — application entry point.
- `remotion.config.ts` — Remotion rendering configuration.

## Output

Rendered videos are saved in `out/`, which is excluded from Git.

## Important

Do not commit API keys, credentials, private customer data, or large media files.

Social AI Studio is designed to use temporary cloud rendering jobs rather than requiring this computer to remain switched on.
