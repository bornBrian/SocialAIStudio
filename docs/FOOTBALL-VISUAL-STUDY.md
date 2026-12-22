# Tifo visual study (for style only, December 2026)

What Tifo films really look like, from their own public material. We use this
to build our look. We never reuse their footage, illustrations, music or words.

## 1. What we could and could not download

- Auto-transcript of "The problem with Real Madrid & Vinicius Junior"
  (`scfC01I9wAI`, 383 s): downloaded OK.
- Full video files: blocked here (HTTP 403 from googlevideo, and YouTube asks
  GitHub runners to sign in). So we could not measure shot lengths from the
  video itself.
- Official public preview stills (maxres1-3, sd1-3, hq1-3, maxresdefault) for
  four films: downloaded OK with `deploy/tifo_still_study.py`.
- Newest uploads + view counts (`@Tifo` flat list): OK.

| Video | Length | Views (22 Dec) |
| --- | --- | --- |
| `scfC01I9wAI` The problem with Real Madrid & Vinicius Junior | 383 s | ~428K |
| `LfdVyDkj6kg` What happened to Schalke? | 454 s | ~391K |
| `sm8E0N8qWW8` Why does everyone hate Millwall? | 418 s | ~290K |
| `Pscrd0sHZ3Q` Manchester United are officially bottom at Christmas | 3500 s | ~277K |
| `TGFBaILwv7E` FIFA's secret plan to sell the World Cup | 347 s | ~144K |

## 2. Visual rules we can see in the stills

1. **Flat, saturated colour blocks.** Pink, red, blue, yellow, teal, navy.
   Not dark gradients. Each film has its own palette; scenes change colour.
2. **Real photos, treated into print.** Photos are cut out or framed, then
   turned into duotone (blue/pink/gold), high-contrast noir, or halftone with
   big dot grids. The face stays real; the finish is graphic.
3. **Collage.** Photos sit on top of shapes: a yellow sun circle, a giant year
   in the background, dot grids, torn paper, stickers, big price tags
   (e.g. a yellow triangle "40M" next to a cutout portrait).
4. **Huge condensed type, few words.** Anton / Druk-style heavy condensed
   caps. One to four words per line ("GREED", "1974", "PORN STAR?",
   "RECKLESS"). Names and roles in small caps below the face.
5. **Words placed over photo or as a slab.** A red slab on a photo with one
   word. Big faint year behind a portrait. A single word in a yellow circle.
6. **Boards and maps are flat and bold.** Thick lines, heavy markers, clear
   colours. They look like a magazine diagram, not a dark dashboard.
7. **Collage backgrounds are not empty.** Dots, paper texture, line art,
   photos bleeding off the edge. Something moves in every frame.
8. **Short scenes.** The transcript is fast: 383 s for the whole Real Madrid
   film, dense facts, no dead air.
9. **End screen.** Cream/coloured background, the crew as small illustrations,
   simple boxes. It feels human, not corporate.

## 3. Our first pilot was wrong

The first football pilot (Remotion, dark green cards) failed these rules:
dark empty backgrounds, thin lines, random fact order, no real-photo presence
beyond two cards, no story flow. It was replaced by the Revideo collage system
(see `apps/football-video` and `deploy/football-revideo.mjs`).

## 4. What we copied into our studio (original work only)

| Tifo rule | Our implementation |
| --- | --- |
| Flat bold palettes | `PALETTES` in `apps/football-video/src/scenes/film.tsx` (pink, blue, yellow, red, teal, cream, navy) |
| Real photos, treated | `deploy/football-assets.py`: duotone blue/gold/magenta/teal, noir, `ink` (poster + ink outlines = drawn but real) |
| Dot grids / paper texture | Generated overlays `dots-*.png`, `paper-pink.png`, `grain.png` |
| Collage shapes | Rotated photos with offset ink shadow, tags, stamp, big numbers behind text |
| Heavy condensed type | Anton (OFL) + Barlow Condensed (OFL), loaded from `/public/fonts` |
| Bold boards | Flat green pitch, thick lines, pill markers, animated arrows |
| Short fast scenes | Scene length = narration + 0.7 s, 19 scenes in 125 s for Act 1 |
| Human end screen | Cream paper end card with a direct question and comment prompt |

## 5. Files and commands

```
python deploy/tifo_still_study.py tmp/tifo-study-out   # stills + transcripts (study)
node deploy/football-trends.mjs                        # what is hot right now
node deploy/football-revideo.mjs --slug vinicius-bench # voice, assets, film, audio, thumbs
```

Study files stay in `tmp/` and are never published.
