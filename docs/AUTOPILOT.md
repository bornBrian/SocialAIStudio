# Daily Social Autopilot (zero cost)

The autopilot turns Social AI Studio into a daily posting machine on GitHub
Actions. Every due slot renders one vertical video and posts it to YouTube
Shorts, TikTok, Instagram Reels and Facebook Reels with your own free developer
credentials. A daily study step pulls YouTube stats and learns which topics
perform best.

Status: the planning, learning, live-publisher and runner code is implemented
and tested against mocked APIs. One real render was run locally end to end.
**No live platform post has been made yet** because no account credentials are
in this repository. The guide below lists the free accounts and tokens you must
create once.

## 1. What runs every day

| Step | What it does | Cost |
| --- | --- | --- |
| Schedule | `.github/workflows/daily-autopilot.yml` runs at 09:00, 15:00 and 21:00 UTC (GitHub cron) | Free GitHub Actions minutes |
| Plan | Reads `config/autopilot.json`: posts per day, slot hours, topics, formats, platforms | 0 |
| Study | Pulls views/likes/comments for published YouTube videos, updates topic scores | 0 |
| Build | Picks the best topic and least-used format, validates a campaign brief | 0 |
| Render | Runs the real `services/orchestrator/src/campaign.mjs --creative` pipeline with FFmpeg | 0 (free Pexels key needed for new clips) |
| Publish | Calls the official YouTube, TikTok, Instagram and Facebook APIs through `services/publisher/src/live.mjs` | 0 |
| Record | Saves state on the `studio-state` branch and uploads a report artifact | 0 |

Learning rule: score = views + 5 x likes + 20 x comments. Topics used in the
last five posts are skipped while an unused topic exists, so the feed rotates.
The learned score decides which eligible topic and format come next.
Only YouTube stats are pulled today. TikTok, Instagram and Facebook stats are
not fetched yet.

## 2. Live publishing needs two switches

Live posting happens only when **both** are true:

1. `config/autopilot.json` has `"liveEnabled": true` and `"approver": "<your name>"`.
2. The environment has `AUTOPILOT_LIVE=true`.
   - Scheduled runs read the repository variable `AUTOPILOT_LIVE`.
   - Manual runs use the `live` checkbox.

Without both, the run renders and records each post as `awaitingLive`. No
platform call is made.

## 3. Free setup steps

Push this repository to GitHub first. The schedule runs from the default branch.

### 3.1 Footage: Pexels (free)

1. Get a free API key at https://www.pexels.com/api/.
2. Add repository secret `PEXELS_API_KEY`.
   Without it, the runner skips acquisition and uses already cached clips only.

### 3.2 YouTube Shorts (free API quota)

1. Create a Google Cloud project (free) and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen (External) and add your own Google
   account as a test user. Set publishing status to **In production** so the
   refresh token does not expire after 7 days.
3. Create an OAuth client (Web application).
4. Get a refresh token for scopes
   `https://www.googleapis.com/auth/youtube.upload` and
   `https://www.googleapis.com/auth/youtube.readonly`
   (for example with the OAuth 2.0 Playground using your own client id/secret).
5. Add repository secrets: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`,
   `YOUTUBE_REFRESH_TOKEN`.

Limits: the free daily quota is 10,000 units. One upload costs about 1,600
units, so keep YouTube uploads to about 6 per day.

### 3.3 TikTok

1. Create an app at https://developers.tiktok.com/ and add **Content Posting
   API** (Direct Post) plus **Login Kit**.
2. Register an HTTPS redirect URI (for example the Cloudflare Worker callback
   in `services/remote-batch/worker`) and complete the OAuth flow once for your
   account.
3. Add repository secrets: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`,
   `TIKTOK_REFRESH_TOKEN`, and `AUTOPILOT_SECRETS_TOKEN`.

TikTok rotates the refresh token on each refresh and the old token stops
working. `live.mjs` hands the new token to `deploy/autopilot.mjs`, which writes
it to `AUTOPILOT_TIKTOK_REFRESH_TOKEN_FILE` (a private temp file). The workflow
step "Persist rotated TikTok refresh token" then runs `gh secret set` with the
fine-grained PAT in `AUTOPILOT_SECRETS_TOKEN` (permission Secrets: read/write).
Without that PAT the step fails and the next run cannot refresh.

Limit: an unaudited app can only post **private** videos. That is why
`privacy.tiktokPrivacyLevel` defaults to `SELF_ONLY`. Public direct posts need
TikTok's app audit; after approval set it to `PUBLIC_TO_EVERYONE`.

### 3.4 Facebook Reels and Instagram Reels (Meta)

1. Create a Meta app at https://developers.facebook.com/ (type: Business).
2. Connect a Facebook Page to an Instagram professional account.
3. Create a long-lived User token with `pages_show_list`,
   `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`,
   `instagram_content_publish` and `business_management` (Graph API Explorer).
4. Read the Page access token and Page id.
5. Add repository secrets: `META_ACCESS_TOKEN`, `FACEBOOK_PAGE_ID`,
   `FACEBOOK_PAGE_ACCESS_TOKEN`.

Limits: while the app is in development mode, posting works for accounts with a
role on the app. Public posting for other users needs Meta App Review. Meta
long-lived tokens last about 60 days; renew before they expire.

Instagram does not accept a local file. It needs a public HTTPS video URL.
The autopilot handles this for free: it uploads the MP4 to a GitHub Release
asset with the job token. That only works when the repository is **public**.
Alternative: host the file elsewhere and set repository variable
`MEDIA_PUBLIC_BASE_URL` to its base URL.

### 3.5 Turn on posting

1. Edit `config/autopilot.json`: set `approver` to your name and
   `liveEnabled` to `true`. Optionally set `playStoreUrl` to your real Google
   Play listing link; it is appended to every caption.
2. In GitHub: **Settings -> Secrets and variables -> Actions -> Variables**,
   add `AUTOPILOT_LIVE` = `true`.
3. Commit and push.

## 4. First test (safe)

1. Open **Actions -> Daily Social Autopilot -> Run workflow**.
2. Run with `mode=run` and `live=false`. Check the artifact contains an MP4 and
   the report says `rendered`.
3. Run again with `live=true` and, if needed, start with one platform in
   `config/autopilot.json` to confirm the account connection.
4. Watch the run log and the platform apps for the first posts.

If a requested format is rejected by the creative planner for the available
footage or objective, the runner retries once and lets the planner choose an
allowed format.

## 5. Tuning posts per day

Edit `config/autopilot.json`:

- `postsPerDay` (1-6) and `slotHours` (UTC hours, at least `postsPerDay`
  entries).
- `platforms`: which platforms each video goes to.
- `topics`: your topic bank; add as many as you like.
- `formats`: allowed formats. The runner filters them to formats that match
  `objective` and do not need external data or first-party footage.

Also update the cron in `.github/workflows/daily-autopilot.yml` to match your
slot hours. GitHub cron can be delayed by several minutes to an hour; a slot
is still due inside a 6-hour grace window.

Minutes budget: GitHub Free gives 2,000 private Action minutes per month. Two
renders per day uses about 25-30 minutes per day, well inside the limit. A
public repository has no Actions minute limit (and also allows Instagram
release media URLs).

## 6. Driving Play Store installs

- The ClearSkin AI end card already shows "AVAILABLE ON GOOGLE PLAY".
- Set `playStoreUrl` in `config/autopilot.json` to the real listing URL so every
  caption has a clickable install link.
- Keep `callToAction` short: "Search ClearSkin AI on Google Play".

## 7. Earning on YouTube and Facebook: honest limits

Code cannot grant monetization. Both platforms decide eligibility and both
review content quality.

- **YouTube Partner Program**: you need 1,000 subscribers and either 4,000
  public watch hours in 12 months or 10 million Shorts views in 90 days, plus
  policy compliance. YouTube also rejects "reused content". Videos built only
  from stock clips with text overlays may be rejected. Add original value: your
  real app demo footage, original commentary/voice, or original story.
- **Facebook Content Monetization**: invitation/eligibility based, with its own
  originality and policy rules. Reels bonuses are not guaranteed.
- **Pexels licence**: keep the credits that the pipeline adds. Do not imply the
  people in stock clips endorse the app.
- **ClearSkin AI brand rule**: no medical claims. Keep the voice calm and
  factual.

Realistic path: post daily for 60-90 days, study the topic scores, keep the
formats that get views, and use the owner's real app demonstration as
first-party footage to make the content original.

## 8. Commands for local checks

```bash
node deploy/autopilot.mjs --plan     # show today's slots, topics, readiness
node deploy/autopilot.mjs --study    # pull stats and update scores
node deploy/autopilot.mjs --run      # render and publish due slots
node --test services/publisher/src/live.test.mjs
node --test services/orchestrator/src/autopilot.test.mjs
```

Local runs use `exports/autopilot/state.json`. GitHub Actions runs use
`autopilot/state.json` on the `studio-state` branch.
