# Audio library (operator supplied)

The renderer never downloads music. Audio files are supplied by the operator so
that licensing is a deliberate, auditable decision rather than an automatic
one.

## Layout

```
apps/renderer/audio/
  music/        background beds (mp3, wav, m4a, ogg)
  sfx/          short transitions / UI / whoosh sounds
  voiceover/    recorded narration for a specific script
```

Binary audio is **not** committed (see `.gitignore`). Keep it in the persistent
media library described in `docs/MEDIA-STORAGE.md`.

## Wiring audio into a render

Point the brand profile at files, relative to this directory:

```json
"audio": {
  "enabled": true,
  "targetLoudnessLufs": -14,
  "ducking": { "threshold": 0.03, "ratio": 6, "attackMs": 20, "releaseMs": 260 },
  "music": [
    { "file": "music/clearskin-bed-01.mp3", "volume": 0.28, "fadeIn": 0.8, "fadeOut": 1.5, "loop": true }
  ],
  "sfx": [
    { "file": "sfx/transition-soft.wav", "time": 3.5, "volume": 0.45 }
  ],
  "voiceover": {
    "file": "voiceover/clearskin-hook-01.wav",
    "start": 0.25,
    "volume": 1,
    "duckMusic": true,
    "cues": [
      { "start": 0.4, "end": 3.0, "text": "Your routine is missing something." }
    ]
  }
}
```

Then either enable it in the brand profile (`"enabled": true`) or pass
`--audio` to a single render.

## What the graph does

- Music: trimmed to the reel length, volume, fade in/out, optionally looped.
- Voiceover: delayed start, side-chain **ducks** the music bed automatically.
- SFX: delayed to the cue time with a short fade out.
- Final bus: `loudnorm I=-14 TP=-1.5 LRA=11` then a limiter, which matches
  common social-platform loudness targets.

## Silence is a valid result

If no files resolve, the plan reports `enabled: false` and the renderer writes a
silent video. Missing files are reported as warnings, never as fatal errors, so
a missing bed cannot block a preview.

## Where to get audio legally

See `docs/AUDIO-SOURCES.md`. Short version: use CC0/CC-BY sources (Openverse,
Pixabay) or your own recordings, and record the licence per track. Do not rip
music from social platforms.
