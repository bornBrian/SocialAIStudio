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
`en-gb`, speed 1.02) in `config/channels/footbaplays.json`. It gives a warm
British documentary read. The tone is matched by writing rules, not by voice
cloning.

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

Reused engine pieces (already built for finance): `deploy/mine-outliers.mjs`,
`deploy/finance-script.mjs` (Ollama script + validator), `deploy/voice_kokoro.py`
(Kokoro), SFX generator, mixer and `deploy/finance-feedback.mjs` (analytics loop).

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
| Storyboard validator for football | Not done - `finance-script.mjs` hard-codes finance visual types and the "not financial advice" check. Needs channel-driven visual types, SFX and disclaimer. |
| Football renderer | Not done - needs drawn plates (`illustration_plate`, `portrait_card`), tactic boards, maps, timelines, score cards, Ken Burns on credited photos, chapter cards, subtitles. |
| YouTube upload for the channel | Not done - model it on `deploy/publish-nature.mjs`; needs the channel token in the env file. |
| Analytics loop | Code exists (`finance-feedback.mjs`); needs the token with `yt-analytics.readonly`. |
| Shorts cutter | Not done - cut 3 vertical moments per film with captions. |

Order to build: validator -> renderer -> first film -> upload -> feedback loop.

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

- This is a plan and a research engine, not a published channel. No football
  film is rendered or uploaded yet.
- Learning needs data. The feedback loop improves only after real uploads
  produce retention and CTR numbers.
- Tifo's results come from a small professional team and years of work. A
  workflow raises the floor; it does not promise 380K views.
- The 3.9M-view outlier was a breaking news explainer. Speed and accuracy on
  news days matter as much as the script.
- Monetisation: YPP needs 1,000 subscribers and 4,000 public watch hours in
  12 months. The channel has 2.76K subscribers today, so watch hours are the
  gate.
