# Football Plays - illustrated football stories (new channel)

This page is the working plan for `@footbaplays` (2.76K subscribers, no public
videos today). It copies the **format lessons** of Tifo Football by The Athletic
and adds a zero-cost research, writing and learning loop. It is a new niche on
the shared studio engine (`docs/FINANCE-STUDIO.md`).

Read this before you run or change the football pipeline.

## 1. What makes Tifo work (short teardown)

Sources: Tifo channel page, Storybench interview (2020), Scouta interview with
Alex Stewart (2020), Trari story tracker (Oct 2026), SPMA channel profile (Nov 2026).

- **Format:** 8-15 minute illustrated explainers on tactics, football history,
  money and geopolitics. Plain language, serious magazine tone.
- **Speed of the news peg:** after Manchester City were found guilty of 114 of
  115 charges (29 Sep 2026), Tifo's illustrated explainer passed 390,000 views
  in under a day. The pace was far above the channel's other uploads.
- **Team behind it:** a small group of writers (about seven, including
  journalists) and one lead illustrator. Scripts are pitched and written by
  people who know the format and the tone.
- **Catalog:** flagship series such as "Football Explained", "The Qatar World
  Cup Explained" and "Brief History Of" (162 videos). One story, one film.
- **Voice:** a calm, knowing British narrator. Short sentences. Dry humour.
  No shouting, no hype.
- **Visuals:** original illustration does the work. Portraits, pitch diagrams,
  maps, timelines and score cards - not random match footage.
- **Packaging:** titles ask a real question ("Why was it so important...?",
  "What exactly did Manchester City do wrong?"). Thumbnails are clean and one
  face or one object.

## 2. What we copy and what we do not

| Copy (style and structure) | Do not copy (rights) |
| --- | --- |
| One story per film, 8-14 minutes | Tifo scripts or narration text |
| Explanatory-gap cold open and re-hooks | Tifo illustrations, animation or templates |
| Calm British narrator tone | Tifo's narrator voice (never clone a real voice) |
| Original drawn plates, boards, maps, timelines | Match footage or broadcaster clips |
| News-peg + evergreen middle | Tifo music or sound design |

Voice: local Kokoro-82M blend (60% `bm_george`, 25% `bm_lewis`, 15% `bm_daniel`,
`en-gb`, speed 1.18) in `config/channels/footbaplays.json`. It gives a warm
British documentary read. The tone is matched by writing rules, not by voice
cloning. The speed was raised from 1.02 to 1.18 so the pace is closer to the
news-explainer style. Edge TTS is available as an optional engine
(`--engine edge`), but it returned HTTP 403 in this network.

## 1b. What we learned from one Tifo film

We downloaded the auto-transcript of "The problem with Real Madrid & Vinicius
Junior" (`scfC01I9wAI`, 383 s, ~391K views in one day) for study only. The
video file itself was blocked (HTTP 403), so we did not watch the cuts. The
transcript shows:

- Opening: a proverb hook ("you only throw stones at trees that bear fruit"),
  then the claim in the same breath.
- Dense hard numbers early: 103 assists, goals, 12 months on the contract.
- A tactic section with a named shape (4-4-2 out of possession) and pass
  networks, then history, then the latest reports, then a direct ask to the
  viewer.
- One story, about 6.5 minutes, quick read, almost no dead air.

We do not reuse any Tifo words, footage, audio or visuals. The study gives us
the structure and the pace targets only.

## 3. Web mining (no Pexels)

`deploy/football-web-mine.mjs` builds one research pack per topic. No API key,
no paid service.

```
node deploy/football-web-mine.mjs --topic "Vinícius Júnior"
node deploy/football-web-mine.mjs --topic "Paris Saint-Germain" --limit 6
```

It collects:

1. **Facts** - English Wikipedia plain-text summary and sections (CC BY-SA).
2. **News peg** - Google News RSS headlines with dates and sources.
3. **Pictures** - Wikimedia Commons search with a strict licence filter:
   CC0, public domain, CC BY and CC BY-SA only. "No derivatives" and
   "non-commercial" images are rejected. Width must be at least 1000 px.
   Each image is downloaded to `images/` with a credit line, author, licence
   and source page. Random Google Images results are never used: they are not
   licensed for a monetised channel.

Output: `data/football/research/<topic>/research.json`, `research.md`,
`images/`. First test: "Vinícius Júnior" gave 285 words of summary, 21
sections, 14 news headlines and 6 credit-ready images.

Limits:
- Wikipedia text is CC BY-SA - rewrite it in our own words and credit it.
- Google News headlines are leads. Verify facts in the pack before you write.
- Some topics will have few licensed images. Then use drawn plates or pick
  another story. Do not fall back to unlicensed pictures.

## 4. The viewer psychology dataset

`data/football/viewer-psychology.json` is the "brain" the scriptwriter reads.
It is a versioned dataset, not a prompt footnote. It holds:

- **14 principles** with evidence strength and source links: explanatory gap
  (the "why" gap, strongest), open loops and the Zeigarnik effect, stakes and
  emotion, re-hooks at chapter changes, pattern interrupts with purpose,
  confirm the click, identity and rivalry, news peg, post-match window,
  calm narrator brand, make the complicated simple, illustration carries the
  story, payoff contract, one story per film.
- **5 hook types**, **4 story arcs** (The Turn, Rise-Fall-Return, The Machine,
  Football and a Nation), **6 retention devices**, **5 title patterns**,
  **5 thumbnail rules**, publish timing.
- **Learning state:** per-principle weights, lessons list and lesson schema.
  The shared analytics feedback loop (`deploy/finance-feedback.mjs`) writes a
  lesson when retention drops or CTR misses, and raises or lowers weights.
  The scriptwriter must apply every open lesson.

## 5. Files added for this channel

| File | Role |
| --- | --- |
| `config/channels/footbaplays.json` | Channel profile: promise, audience, tone, pillars, Kokoro voice, script rules, banned phrases, visual types, palette, music, policy, analytics. |
| `config/niches/football.json` | Channels to mine (Tifo first) and outlier rules. |
| `config/prompts/football/master-v1.md` | Master prompt: packaging, story shape, line rules, visuals, strict JSON storyboard. |
| `data/football/viewer-psychology.json` | The psychology dataset and learning state. |
| `deploy/football-web-mine.mjs` | Web miner: Wikipedia facts, Google News RSS, licensed Commons images. |
| `data/football/research/vinicius-junior/` | First test research pack (facts, 14 headlines, 6 images with credits). |
| `deploy/football-voice.py` | Per-scene narration with Kokoro (default) or Edge TTS. |
| `deploy/football-studio.mjs` | Storyboard validator + full studio: voice, timeline, Remotion render, SRT, music mix, thumbnails, report. |
| `deploy/football-script.mjs` | Prompt builder (master prompt + channel + psychology + research + lessons), optional Ollama writer with repair loop. |
| `apps/renderer/src/FootballStory.tsx` | Remotion composition `FootballStory`: 8 visual types, 1920x1080, 30 fps. |
| `data/football/stories/vinicius-bench/storyboard.json` | Pilot storyboard: "Vinicius has a contract to 2032. Why is he on the bench?" (12 scenes, 158 words). |
| `exports/football/vinicius-bench/` | Pilot film (70 s, 1080p, 16.8 MB), SRT, 3 thumbnails, report (not in Git). |

The 8 visual types drawn in code: `kinetic_typography`, `illustration_plate`
(drawn motifs: contract, bench, ball, trophy, stadium), `portrait_card` (duotone
photo, Ken Burns, credit line), `tactic_board` (pitch, markers, moving arrows),
`map_animation` (route arcs), `timeline`, `scoreboard_card`, `split_comparison`.
Music: licensed Mixkit track with sidechain ducking under the voice, -14 LUFS.
Thumbnails: built from a clean source photo, not from a film frame that
already has text.

## 6. The daily loop (target)

```
node deploy/football-web-mine.mjs --topic "<story of the day>"       # 1. facts, news, images
node deploy/mine-outliers.mjs --niche football                       # 2. what works in the niche
node deploy/finance-script.mjs --channel footbaplays --niche football --topic "<story>"  # 3. packaging + storyboard
node deploy/football-studio.mjs --slug <slug> --channel footbaplays  # 4. film + thumbs (to build)
# 5. upload, then after 48 hours:
node deploy/finance-feedback.mjs --channel footbaplays --video-id <id>
```

Steps 1-2 work today. Steps 3-4 need the items in section 7.

## 7. Build status and next steps

| Item | Status |
| --- | --- |
| Teardown, psychology dataset, channel/niche config, master prompt | Done (this change) |
| Web miner (facts, news, licensed images) | Done, tested on "Vinícius Júnior" |
| Outlier mining for football | Ready - run `mine-outliers.mjs --niche football` |
| Storyboard validator for football | Done - channel-driven checks in `football-studio.mjs` (visual types, banned phrases, title length, packaging options, sources, word count for full films; pilot mode skips the word minimum). |
| Football renderer v1 (Remotion) | Superseded by the Revideo collage renderer in section 10. |
| Pilot film v1 (Remotion, dark green boards) | Rejected on 22 Dec: too dark, weak story flow, not like Tifo. Kept only as a record in `exports/football/vinicius-bench/`. Replaced by the Revideo collage system (section 10). |
| Full-length film (7-9 min) | Not done - the pilot storyboard is 158 words. A full film needs `football-script.mjs` (Ollama) or a hand-written storyboard of 1250-2000 words with 30-45 scenes, with 2-3 different music tracks across chapters. |
| YouTube upload for the channel | Not done - model it on `deploy/publish-nature.mjs`; needs the channel token in the env file. |
| Analytics loop | Code exists (`finance-feedback.mjs`); needs the token with `yt-analytics.readonly`. |
| Shorts cutter | Not done - cut 3 vertical moments per film with captions. |

Order to build: validator -> renderer -> pilot film (done) -> full film ->
audio/SFX polish -> upload -> feedback loop.

## 8. First three films to test

1. **Vinícius: the bench, the Ballon d'Or and the £38m bet** - news peg (ESPN
   headlines from 20-21 Dec 2026) + evergreen career story. Research pack is
   already in `data/football/research/vinicius-junior/`.
2. **The PSG project: how one club tried to buy the Champions League** - "The
   Machine" arc, money and ego, works across Europe and Africa.
3. **The 115 charges: what Manchester City were found guilty of** - the Tifo
   proof point. Only when the legal record is fully checked; use "found
   guilty by the league" and "appeal expected", never "guilty" alone.

## 9. Honest limits

- No football film is uploaded yet. One 70 s pilot is rendered locally in
  `exports/football/vinicius-bench/`. It is a proof of style, not a full
  film, and it uses 3 credited Wikimedia photos plus drawn boards and type.
- The pilot was checked with still frames only. No one has listened to the
  Kokoro voice read or watched the motion end to end yet. Play the file and
  judge the sound, pace and motion before upload.
- Learning needs data. The feedback loop improves only after real uploads
  produce retention and CTR numbers.
- Tifo's results come from a small professional team and years of work. A
  workflow raises the floor; it does not promise 380K views.
- The 3.9M-view outlier was a breaking news explainer. Speed and accuracy on
  news days matter as much as the script.
- Monetisation: YPP needs 1,000 subscribers and 4,000 public watch hours in
  12 months. The channel has 2.76K subscribers today, so watch hours are the
  gate.


## 10. Course correction: Revideo collage system (22 December 2026)

The first pilot was rejected. It had dark green boards, random facts in loose
order and no real-photo presence. This section replaces it.

### What Tifo really looks like (from `docs/FOOTBALL-VISUAL-STUDY.md`)

- Flat, saturated colour backgrounds (pink, blue, yellow, red, teal, navy, cream).
- Real photos everywhere, turned graphic: duotone, noir, and an inked
  poster look ("drawn but real"). Big dot grids and paper textures.
- Collage shapes: rotated photo cards with ink shadows, stickers, price tags,
  stamps, giant faint numbers, headline cards.
- Huge condensed caps (Anton, OFL) with very few words per frame, plus
  Barlow Condensed (OFL) for captions, chips and labels.
- Bold flat boards and maps with thick lines and pill markers.
- Fast scenes tied to the narration; one story, one question, an order that
  builds (claim -> proof -> problem -> turn -> question).

### New files

| File | Role |
| --- | --- |
| `apps/football-video/` | Revideo 0.11 project (1920x1080, 30 fps). `src/scenes/film.tsx` has 9 layouts: `title_card`, `photo_full`, `photo_right`, `headline_wall`, `stat_burst`, `tactic_board`, `doc_stamp`, `split_two`, `end_card`. Fonts: Anton + Barlow Condensed (OFL). Background and overlays move. |
| `apps/football-video/scripts/patch-renderer.cjs` | Windows fix: drops Chromium's `--single-process` flag (it crashes headless Chrome on Windows). Runs after `npm install`. |
| `deploy/football-revideo.mjs` | Full pipeline: validate -> Kokoro voice -> photo treatments -> timeline -> `src/story.json` -> Revideo render -> music mix (-14 LUFS) -> mux -> SRT -> thumbnails -> report. |
| `deploy/football-assets.py` | Photo treatments (`original`, `noir`, `blue`, `gold`, `magenta`, `teal`, `ink`) and overlays (dot grids, paper, grain). |
| `deploy/football-trends.mjs` | Trend radar: 20 Google News RSS queries (48 h window), entity clusters scored by volume, source spread, recency and tension words; plus Tifo's newest uploads. Writes `data/football/trends/trends-YYYY-MM-DD.json`. |
| `deploy/tifo_still_study.py` | Downloads Tifo's public preview stills + transcript for study (no reuse). |
| `data/football/stories/vinicius-bench/revideo.json` | Act 1 storyboard, 19 scenes, 301 words, ordered story flow, each scene with a layout and data. |
| `docs/FOOTBALL-VISUAL-STUDY.md` | The visual teardown and the rule table. |

### Commands

```
node deploy/football-trends.mjs                          # what is hot today
node deploy/football-web-mine.mjs --topic "<topic>"      # facts, news, licensed images
node deploy/football-revideo.mjs --slug <slug>           # make the film
node deploy/football-revideo.mjs --slug <slug> --skip-render   # voice + assets + timeline only
node deploy/football-revideo.mjs --slug <slug> --voice-only
```

The first Revideo run needs `cd apps/football-video && npm install` once
(Revideo + Puppeteer Chrome, about 200 MB).

### Trend radar sample (22 Dec 2026, 457 headlines)

Top clusters: Transfer (noise), Real Madrid (33 in 24 h), Chelsea, Manchester
United (relegation fight, Amorim turmoil), Barcelona, Man City, Arsenal —
and the two-name cluster "Real Madrid + Vinícius Júnior" (7 in 24 h, 9
sources: benched again, Diomandé stat, PSG/Man Utd/Arsenal links). Tifo's hot
films that day: Real Madrid & Vinicius (428K), Schalke (391K), Millwall (290K),
Man Utd bottom at Christmas (277K). The radar picks the strongest two-name
conflict; the writer still checks that a research pack exists.

### Status (honest)

- **Done:** Revideo film Act 1, 19 scenes, 125.3 s, 1920x1080, 30 fps,
  Kokoro narration, Mixkit music, SRT, 3 thumbnails, report. File:
  `exports/football/vinicius-bench-revideo/vinicius-bench-revideo-1080p.mp4`
  (not in Git).
- **Checked:** still frames from every scene (layout, palette, text fit,
  photos). Fixed: missing backgrounds, invisible chip text, broken ink
  treatment, card text overlap, board arrows, split-caption overlap, end-card
  CTA. Not checked: the full motion in one sitting, and the sound by ear.
- **Not done:** the full 6-7 minute film (Act 2-4, about 1000 more words),
  photo cut-outs (we use framed photos, not removed backgrounds), per-chapter
  music, SFX, the footbaplays YouTube upload, and the analytics loop.
- **Not done:** "current topic" selection is manual after running the radar;
  the radar does not yet write the research pack automatically.
