# Drift Into Nature — cloud films and live streams (zero cost)

The whole channel can run from the cloud, not from your PC:
GitHub Actions makes a new 4K film, uploads it, and streams the films live to
YouTube. A free always-on VM can run the same live tool 24/7 if you want.

## 1. New 4K film twice a week (cloud)

Workflow: `.github/workflows/nature-cloud.yml`
Script: `deploy/nature-cloud-film.mjs`

Each run:
1. Reads `data/nature/registry.json` (every clip, music track and ambience file
   used in any earlier film).
2. Picks the next country: the country with the fewest films so far (Norway,
   Switzerland, Iceland, New Zealand, Scotland, Austria, Italy, Canada, Japan).
3. Searches Pexels for that country (10 queries, 3 pages each) and keeps only
   real 3840x2160 landscape clips that were never used in an earlier film
   (Pexels ids in the registry). Clips come from all queries in turn, so one
   film mixes many places. If a country has too few fresh 4K clips for the
   target length, the run checks the next country.
4. Builds a shot list until the film reaches the target length (default 24
   min): each clip is one calm 0.45x slow shot of 8-60 s with a soft pan or
   drift. A clip is never used in a second film.
5. Picks an unused music track (Mixkit Free License) and unused ambience files.
6. Renders with `deploy/premium-film.mjs` at 24 fps: shots render in a small
   parallel pool, shots cross-dissolve in groups of 8, and groups join with a
   stream copy (short fade at each group edge). This keeps a 24+ minute 4K film
   inside one cloud job. Output is 3840x2160, -15 LUFS sound, 3 thumbnails.
7. Uploads with `deploy/publish-premium.mjs` (title, description, credits,
   thumbnail). Only after a good upload are the scenes and track written to the
   registry and committed back to `main`.
8. Moves the film into the Actions cache so the live workflow can stream it.

Schedule: every day at 04:00 UTC (07:00 EAT), hours before the 16:00 UTC live.
A 24+ minute film takes about 2-4 hours on the 4-core runner.

Required repository secrets (Settings > Secrets and variables > Actions):
`NATURE_YOUTUBE_CLIENT_ID`, `NATURE_YOUTUBE_CLIENT_SECRET`,
`NATURE_YOUTUBE_REFRESH_TOKEN`, `PEXELS_API_KEY` (optional: a free Pexels key;
without it the script uses the public Pexels web key).

Required repository variable to turn on scheduled uploads:
`NATURE_CLOUD_LIVE = true`.

Manual run: Actions > "Drift Into Nature - cloud 4K film" > Run workflow >
`publish = true` > `minutes = 24` (5-40).

## 2. Cloud live stream (GitHub Actions)

Workflow: `.github/workflows/nature-live.yml`
Script: `deploy/nature-live-stream.mjs`

- Plays the cached 4K film(s) in a loop with FFmpeg over RTMP to YouTube Live.
- Creates the broadcast, binds it to a reusable stream key, checks every 30 s
  that YouTube still shows the stream as live, stops cleanly at the end of the
  window, and completes the broadcast. The stream key is never printed.
- One 24 hour stream every day: one YouTube broadcast from 16:00 UTC to
  16:00 UTC (19:00 EAT to 19:00 EAT). A GitHub job stops at 6 hours, so five
  cloud blocks (cron 16:00, 21:00, 02:00, 07:00, 12:00 UTC) keep the same
  broadcast live. Each block streams up to 5.5 hours; when it ends before
  16:00 UTC the broadcast stays live (auto stop is off) and the next block
  reconnects to the same stream key and continues the same watch page. The
  gap at each handover is 1-2 minutes. The active broadcast and its window
  are stored in `data/nature/live-state.json`.
- A live stream longer than 12 hours may not be saved as a replay, and DVR
  rewind may be limited. The full film is still uploaded daily as a normal
  video, so no content is lost.

Required: repository variable `NATURE_LIVE_STREAM = true` (or manual run with
`go_live = true`) and the same `NATURE_YOUTUBE_*` secrets.

Check first: `node deploy/nature-live-stream.mjs --check`

### YouTube Live switch (must be done once by the channel owner)

The API says: "The user is not enabled for live streaming." Turn live on at
<https://www.youtube.com/features> (phone verification), then wait about
24 hours. Live broadcasts cannot start before that.

## 3. Free GitHub Actions minutes: the real limit

The repository is private. GitHub Free gives 2,000 Actions minutes per month
for a private repository (unlimited for a public repository).

| Job | Minutes |
| --- | --- |
| One cloud film (render + upload) | about 90-150 |
| Two films per week | about 800-1,300 / month |
| One 5.5 h live block | 330 |

So a private repository cannot run daily live streams. Options:
- **A. Keep films in GitHub, stream from a free VM.** Use `deploy/cloud/drift-live.sh`
  on an always-on free VM (for example Oracle Cloud Always Free ARM VM; it
  needs a card for identity check, free resources are not charged). It loops
  the films for 8 hours per broadcast, 24/7, and opens the next broadcast after
  each block. Install with `deploy/cloud/drift-live.service`.
- **B. Make the repository public.** Actions minutes become unlimited, so the
  GitHub live workflow can run every day. Never commit `.env*` files or media.

## 4. Title and thumbnail research (daily, in the cloud)

The marketing workflow learns the real market every day before the film:
- **Search demand:** it reads YouTube autocomplete in 8 countries (US, GB,
  CA, AU, IN, KE, DE, ZA) for 12 nature, rain and sleep seeds. Each phrase
  gets a score from the country count and the rank (rank 1 = most searched).
- **Winning hooks:** it scans recent top-viewed videos in the niche and
  scores the hook words their titles use (Deep Sleep, Stress Relief, Rain,
  No Ads...). Only honest hooks go into our titles.
- **Title plan:** `data/nature/marketing/plan.json` stores `titlePlan`
  (hook, searched phrase, formula) and the top rival titles.

The film script builds a unique country title from today's real clips, the
hook and one searched phrase. It rotates five title patterns and the honest
hooks day by day, for example:
`Norway 4K • Fjords, Mountains & Lofoten | Deep Sleep Nature Film (No Talking)`
`Deep Sleep Norway 4K — Fjords & Waterfalls | Nature Relaxation (No Talking)`.
The thumbnail uses a dim, dark look. The big word is the country (for example
`NORWAY`) or the top place word (for example `FJORDS`), with a short promise
line (`Fjords • Waterfalls • Deep Sleep`). It rotates three layouts (center,
left, minimal) and picks the most scenic shots.

## 5. Honest limits

- Real 4K only: the renderer refuses any clip under 3840x2160.
- Real music only: Mixkit Free License tracks from the catalogue; credits are
  in every description.
- The runner has no GPU. Cloud renders use x264 (`PREMIUM_X264_PRESET=veryfast`,
  CRF 27) at 24 fps, so the bitrate and file size differ a little from the PC
  NVENC films.
- Pexels clips come from search results for the country name. They are real
  stock 4K clips, but we do not film them and cannot prove the exact place.
  Country titles describe the theme of the film; descriptions say the footage
  is stock.
- Shots join in groups of 8 with a short fade to black between groups; inside a
  group they cross-dissolve.
- YouTube schedules and runner start times can be a minute or two late.
- The YouTube reused-content rule still applies: the films are edited, graded
  and scored stock compilations, not other creators' YouTube videos.
