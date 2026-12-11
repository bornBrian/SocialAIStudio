# Audio sources: research and integration proposal

Status: research complete, **no automatic audio downloading implemented**.
The renderer supports audio, but files are supplied deliberately by an operator
so licensing is an explicit decision. Findings verified December 2026.

## Requirements

- Genuinely free and usable in **commercial** social video.
- No paid API, subscription, credit card or hidden billing.
- No scraping from platforms (TikTok/Instagram/YouTube) and no assumption that
  platform "trending" music is licensed for reuse.
- Per-track licence + attribution must be recorded.
- Silent output is a valid result.

## Evaluated sources

| Source | API | Key | Commercial use | Verdict |
| --- | --- | --- | --- | --- |
| **Openverse** | REST, no key required | none | Per-track CC / public domain | **Approved** for discovery of CC0 / CC BY tracks |
| **Pixabay** | REST | free API key | Licence allows commercial use (content may still carry trademark/privacy rights) | **Approved** (key optional) |
| **Freesound** | REST API v2 | free token | API is free for non-commercial use; commercial use needs an API licence | **Manual only** — do not automate for commercial output |
| **Jamendo** | REST v3 | free `client_id` | API free **only for non-commercial** use | **Rejected** for commercial output |
| **Free Music Archive** | API shut down | — | Per-track CC, no hotlinking | Manual, host files yourself |
| **ccMixter** | Query API | none | Per-track CC | **Rejected** — downloads 403 outside the site |
| **Epidemic Sound** | Partner API | free key | Free plan is prototyping only (25 music downloads); launch needs a deal | **Rejected** — not scalable/paid |
| **Free To Use** | REST, no key | none | Free usage conditions; commercial requires paid licence | **Rejected** — paid for commercial |
| **Internet Archive** | Search + metadata | none | Per-item `licenseurl`, mixed | Manual, case by case |
| **Self-recorded / commissioned** | — | — | Fully controlled | **Preferred** |

Rate limits worth knowing: Freesound is 60 req/min and 2,000/day (30/min and
500/day for original downloads). Openverse and Pixabay are generous but still
need caching and a shared User-Agent.

## Decision

Two-tier audio strategy:

1. **Preferred — owned audio.** Recorded voiceover, commissioned or self-made
   music, purchased library with an explicit commercial licence. Files live in
   `apps/renderer/audio/` (gitignored, stored in the persistent media library).
2. **Allowed — CC0 / CC BY.** Operator picks a track from Openverse or Pixabay
   and records its licence in the audio manifest before rendering.

Automated retrieval is intentionally deferred until a licence ledger with
per-track evidence exists (Phase 5). When it is added:

- Only `CC0`, `PDM` and `CC BY` are acceptable; `CC BY-NC*` and `CC BY-ND` are
  filtered out (no commercial use / no derivatives).
- Every downloaded track stores: title, creator, source URL, licence id, licence
  URL, attribution text, download date and SHA-256.
- Attribution is rendered in the end card or caption when the licence requires
  it.
- A missing licence field blocks the track, not just the publishing step.

## Implemented audio pipeline

`apps/renderer/src/lib/audio-plan.mjs` builds a deterministic FFmpeg graph:

| Feature | Implementation |
| --- | --- |
| Music bed | `atrim`, `volume`, `afade` in/out, optional `-stream_loop -1` |
| Multiple beds | `amix` with `normalize=0` so relative levels survive |
| Voiceover | delayed start (`adelay`), `volume` |
| Ducking | `sidechaincompress` driven by the voiceover (voice is `asplit` so it is both detector and mix input) |
| SFX | `adelay` to the cue time + short fade out |
| Loudness | `loudnorm I=-14 TP=-1.5 LRA=11`, then `alimiter` |
| Subtitles | `.srt` sidecar from voiceover cues (burn-in deferred until caption safe-zone review) |
| Silence | no resolvable files → `-an`, with warnings, never an error |

Verified locally with synthetic tones: 48 kHz stereo AAC, 15.000 s, measured
−13.6 LUFS integrated, sidecar SRT emitted.

## What is still missing

- No automatic music discovery/download (§ above).
- No beat-matched cutting: scene cuts are script-driven, not audio-driven.
- No per-platform loudness presets beyond the single −14 LUFS target.
- Ducking is voiceover-driven only; there is no music-vs-SFX ducking.
- Burn-in captions are intentionally not enabled.
