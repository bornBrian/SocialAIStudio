# Short-form skincare playbook

What reaches people on short-form skincare feeds, mined from public YouTube data on 2026-12-18.
This report drives the daily ClearSkin autopilot. It is not a guarantee of views.

## 1. What was mined

Tool: `node deploy/mine-shortform.mjs` (local `yt-dlp`, no login, no API key).

- Queries: skincare mistakes, skincare routine, skin barrier repair, sunscreen mistakes, retinol for beginners, clear skin tips, skincare tips, glass skin routine.
- Search results were sorted by public view count (YouTube search filter `sp=CAMSAhAB`).
- Collected 67 public results, read 31 in full detail, shortlisted 11 Shorts of 90 s or less.
- Read the top comments on 3 high-view Shorts.
- Raw data: `data/shortform-mining/latest.json` and `latest.md`.

Limit: view-sorted search over-represents paid brand ads and old posts. It is pattern evidence, not platform analytics.

## 2. What the winners do

### 2.1 Short length, direct promise

The 11 shortlisted Shorts ran from 15 s to 82 s. The median was 32 s.
8 of the 11 were 43 s or less. The very top result was 15 s.

Examples (public view counts at mining time):

| Views | Length | Title |
|---|---|---|
| 116.5M | 15 s | Fixderma Dewrav: The Moisturiser for Very Dry Skin |
| 86.3M | 35 s | Mamaearth Rice Dewy Bright Face Wash / 20X Hydration For Glass Skin Glow |
| 36.6M | 20 s | Dot & Key Barrier Repair Moisturizer |
| 16.8M | 37 s | Skintific - Repair Your Skin Barrier |
| 5.2M | 82 s | Dermatologist's Guide: 5 Signs Your Skin Barrier is Damaged & How to Repair It |

Our current Shorts are 17-21 s. Keep new scripts in that band.

### 2.2 The title states the problem and the payoff

9 of 11 titles were plain benefit statements, not jokes or vague questions.
The winning words cluster around one clear concern:

- skin (12), barrier (8), repair (7), dry (3)
- glass, glow, hydration, moisturiser, dermatologist

People search and stop for a named problem: dry skin, damaged barrier, glass skin glow.
They do not stop for a slogan.

### 2.3 One concern per post

Every top post names one concern and one action. None of them packs three topics together.
The strongest hook pattern is "this is for [concern]" or "your [concern] needs [action]".

### 2.4 Authority is used, but we cannot copy it

Bioderma used "dermatologist" framing and a numbered list. ClearSkin does not make medical claims,
diagnoses, treatment promises or invented statistics. We borrow the clear structure, not the claim.

### 2.5 Comments show what viewers want

Viewer comments under these posts were mostly:

- product-use questions ("Can I apply it on my face, is it non-comedogenic?")
- emotional validation about visible skin problems ("very dry skin can be exhausting")
- requests for a simple fix, not a long lesson

So each post should answer one practical question in the first line, then give one action the viewer can do today.

## 3. What the autopilot now does with this

The four live Shorts before 2026-12-18 all used the same hook ("The part of {topic} nobody explains")
and the same script, with only the music changing. Root causes found:

1. GitHub Actions starts each run fresh. Campaign history, footage usage and trend history were never
   saved back, so every run picked the same first hook, blueprint variant and copy.
2. `study()` matched posts by a flat record shape, but the autopilot stores one entry per platform.
   Measured YouTube views were fetched and then dropped (0 matched), so no topic or format learning happened.
3. Only 2 formats were allowed for the `awareness` objective, so the format alternated forever.
4. The copy bank was small and topic-agnostic.

Changes now in place:

| Area | Change |
|---|---|
| Memory | Campaign history, footage usage and trend history live in the autopilot state and are passed to each campaign. Hooks, blueprints, footage and music now actually rotate. |
| Learning | `study()` matches the nested platform posts. Topic scores and format scores blend measured views, likes and comments. `pickFormat` breaks ties with the learned format score. |
| Fresh scripts | `services/orchestrator/src/topic-angles.mjs` holds 72 complete topic angles across 18 topics: hook, body, payoff and 3 visual directions each. Each post uses the least recently used angle for its topic and format. |
| Topics | Added after-exercise, winter-skin, and oily-skin-moisturiser topics, plus relatable-meme as a third allowed format. |
| Titles and captions | Platform copy uses the angle hook and payoff, so the title, caption and on-screen text match and change every post. |
| Hooks | Concept templates grew from 6 to 12, and a repeated topic advances the candidate window. |
| Market learning | `deploy/mine-shortform.mjs` refreshes this playbook from public data on demand. |

## 4. Rules for every new post

1. Name one real concern in the hook. Keep it under 56 characters.
2. Make the body one simple explanation. Make the payoff one action that can be done today.
3. Keep the video 15-25 s and the routine claim gentle, cosmetic and non-diagnostic.
4. Never reuse a script, hook or angle until the topic's bank is exhausted.
5. When measured views disagree with the plan, let `study()` scores decide the next topic and format.
6. Check the short-form report again after 30+ days or after a clear shift in results.
