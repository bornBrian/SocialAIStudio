# Setup Guide: Put Social AI Studio Online for $0

This guide walks you from zero to daily automatic posting on YouTube Shorts,
TikTok, Instagram Reels and Facebook Reels, all for $0.
Follow the steps in order. Do not skip the first test in Step 9.

Total time: about 60-90 minutes, mostly waiting for platform sign-ups.
After that, the system runs itself every day on GitHub Actions.

## What you get at the end

- Every day at 09:00 and 19:00 UTC, GitHub Actions renders one vertical video
  per slot and posts it to your connected accounts.
- Captions include your Google Play link and end screen ("AVAILABLE ON GOOGLE PLAY").
- A daily study step reads YouTube views, likes and comments, scores topics,
  and picks better topics and formats next time.
- A report and the MP4 files are saved as a GitHub Actions artifact every run.
- No server, no credit card, no paid service.

## Checklist: what you need before starting

- [ ] A GitHub account that owns the repository (`bornBrian/SocialAIStudio`).
- [ ] A YouTube channel (Google account) for your brand.
- [ ] A TikTok account.
- [ ] A Facebook Page for ClearSkin AI.
- [ ] An Instagram **professional** (Business or Creator) account linked to that Facebook Page.
- [ ] The real Google Play Store link for ClearSkin AI.
- [ ] A computer with a browser. You do not need to install anything for the setup.
- [ ] The setup can be done in **private** repo mode, but the **public** repo mode is better. See Step 1.

## Where everything lives (quick map)

| What | File or place |
| --- | --- |
| Daily schedule and secrets wiring | `.github/workflows/daily-autopilot.yml` |
| Posting settings (topics, hours, platforms, switches) | `config/autopilot.json` |
| Platform secrets and variables | GitHub repo -> **Settings -> Secrets and variables -> Actions** |
| State (post history and topic scores) | `studio-state` branch, file `autopilot/state.json` |
| Run output (report, videos) | GitHub **Actions -> run -> Artifacts** |
| Local commands | `node deploy/autopilot.mjs --plan`, `--study`, `--run` |

## Step 1: Make the repository public (recommended)

Go to your GitHub repo -> **Settings -> General -> Danger Zone -> Change
repository visibility -> Make public**.

Why public is better, and still $0:

1. Public repositories have **no Actions minute limit**. Private repositories on
   the free plan have 2,000 minutes per month.
2. Instagram needs a **public HTTPS video URL**. The autopilot uploads each
   video to a temporary GitHub Release asset. That only works when the repo is
   public.

If you keep the repo private, the system still posts to YouTube, TikTok and
Facebook. Instagram will fail until you make the repo public or host videos
yourself and set the variable `MEDIA_PUBLIC_BASE_URL` (see Step 8).

The repository contains no keys or tokens. All secrets live in GitHub Secrets.

## Step 2: Add all secrets and variables in one place

Go to your repo -> **Settings -> Secrets and variables -> Actions**.

You will add **secrets** (hidden values, created under the **Secrets** tab)
and **variables** (plain text, created under the **Variables** tab).

### Secrets to add (Secrets tab -> New repository secret)

| Secret name | Value comes from | Needed for |
| --- | --- | --- |
| `PEXELS_API_KEY` | Step 3 | New stock footage clips |
| `YOUTUBE_CLIENT_ID` | Step 4 | YouTube |
| `YOUTUBE_CLIENT_SECRET` | Step 4 | YouTube |
| `YOUTUBE_REFRESH_TOKEN` | Step 4 | YouTube |
| `TIKTOK_CLIENT_KEY` | Step 5 | TikTok |
| `TIKTOK_CLIENT_SECRET` | Step 5 | TikTok |
| `TIKTOK_REFRESH_TOKEN` | Step 5 | TikTok |
| `AUTOPILOT_SECRETS_TOKEN` | Step 5 | Saves the rotated TikTok refresh token |
| `META_ACCESS_TOKEN` | Step 6 | Instagram |
| `FACEBOOK_PAGE_ID` | Step 6 | Facebook |
| `FACEBOOK_PAGE_ACCESS_TOKEN` | Step 6 | Facebook |

You do not need to add all of them at once. Add the ones for the platform you
want first. Missing secrets simply make that platform report "not ready".

### Variables to add later (Variables tab -> New repository variable)

| Variable name | Value | When |
| --- | --- | --- |
| `AUTOPILOT_LIVE` | `true` | Only after a successful test run. Step 8. |
| `MEDIA_PUBLIC_BASE_URL` | Base URL of your own media host | Optional. Only if the repo is private and you host videos elsewhere. |

Tip: add each secret name exactly as shown. Names are case-sensitive.

## Step 3: Pexels key (free footage)

1. Open https://www.pexels.com/api/ and sign up for a free account.
2. Open your account -> **API** page and copy the key.
3. In GitHub, create secret `PEXELS_API_KEY` with that value.

Without this key, the autopilot still renders, but it can only reuse clips
already saved in the media cache. With the key, it downloads fresh clips.

## Step 4: YouTube Shorts (free API)

You need a Google Cloud project with the YouTube Data API turned on, an OAuth
client, and one refresh token.

1. Go to https://console.cloud.google.com/ and create a new project, for example
   `ClearSkin Autopilot`. Select it.
2. In **APIs & Services -> Library**, search **YouTube Data API v3** and click
   **Enable**.
3. In **APIs & Services -> OAuth consent screen**:
   - User type: **External**.
   - Fill app name, your email, developer email.
   - Under **Test users**, add your own Google account (the one that owns the
     channel).
   - When the app is ready, click **Publish app** (set to **In production**).
     This matters: while in "Testing", Google refresh tokens expire after 7 days.
     "Unverified app" is fine for your own personal account; just click
     **Advanced -> Go to app** when the warning shows.
4. In **APIs & Services -> Credentials -> Create credentials -> OAuth client ID**:
   - Application type: **Web application**.
   - Name: `Autopilot`.
   - Under **Authorized redirect URIs**, add
     `https://developers.google.com/oauthplayground`.
   - Save and copy the **Client ID** and **Client secret**.
5. Open https://developers.google.com/oauthplayground/:
   - Click the gear icon (top right), check **Use your own OAuth credentials**,
     paste your Client ID and Client secret.
   - In the left list, expand **YouTube Data API v3**.
   - Check these two scopes:
     - `https://www.googleapis.com/auth/youtube.upload`
     - `https://www.googleapis.com/auth/youtube.readonly`
   - Click **Authorize APIs**, sign in with your YouTube channel account, and
     allow access.
   - Click **Exchange authorization code for tokens**.
   - Copy the **Refresh token**.
6. In GitHub Secrets, add:
   - `YOUTUBE_CLIENT_ID` = your Client ID
   - `YOUTUBE_CLIENT_SECRET` = your Client secret
   - `YOUTUBE_REFRESH_TOKEN` = the refresh token from the Playground

Limit: the free daily YouTube quota is 10,000 units. One upload uses about
1,600 units. Keep YouTube uploads to about 6 per day (default is 2 per day).

## Step 5: TikTok

1. Go to https://developers.tiktok.com/ and log in with your TikTok account.
2. Create an app. A new app is in **Draft** status. Draft apps can log in only
   in **Sandbox** mode, so switch the app toggle to **Sandbox** and create one.
3. In the sandbox, fill **App details** (icon, category, description, Terms of
   Service URL, Privacy Policy URL, Web/Desktop URL). The pages in
   `bornBrian/studio-pages` work as URLs.
4. Add the products **Login Kit** and **Content Posting API** (Direct Post).
   Set the Web redirect URI to an HTTPS page that shows the full URL, for
   example `https://httpbingo.org/get`.
5. In **Sandbox settings -> Target users**, add your own TikTok account.
   Then click **Apply changes**.
6. Copy the sandbox **Client key** and **Client secret** from the Credentials
   section.
7. Get the refresh token. TikTok needs PKCE (`S256`), so make a verifier and a
   challenge first (any SHA-256 base64url tool works), then build the URL:
   ```
   https://www.tiktok.com/v2/auth/authorize/?client_key=CLIENT_KEY&scope=user.info.basic%2Cvideo.publish%2Cvideo.upload&response_type=code&redirect_uri=ENCODED_REDIRECT_URI&state=STATE&code_challenge=CHALLENGE&code_challenge_method=S256
   ```
   Open it, approve, and copy the `code` value from the redirect URL at once
   (it expires in about 10 minutes). Then exchange it:
   ```bash
   curl -X POST https://open.tiktokapis.com/v2/oauth/token/ \
     -H "Content-Type: application/x-www-form-urlencoded" \
     -d "client_key=CLIENT_KEY" \
     -d "client_secret=CLIENT_SECRET" \
     -d "code=PASTE_CODE" \
     -d "grant_type=authorization_code" \
     -d "redirect_uri=YOUR_REDIRECT_URI" \
     -d "code_verifier=VERIFIER"
   ```
   Copy the `refresh_token` value from the JSON answer.
8. In GitHub Secrets, add:
   - `TIKTOK_CLIENT_KEY` = Client key
   - `TIKTOK_CLIENT_SECRET` = Client secret
   - `TIKTOK_REFRESH_TOKEN` = refresh token
   - `AUTOPILOT_SECRETS_TOKEN` = a fine-grained GitHub token with
     **Secrets: read and write** on this repository (see the note below)

Limit: an app that has not passed TikTok review can only post **private**
videos. The config uses `"tiktokPrivacyLevel": "SELF_ONLY"`, which is private.
After TikTok approves your app audit, change it to `"PUBLIC_TO_EVERYONE"`.
Also, Sandbox mode does not allow public videos at all.

Note: TikTok rotates the refresh token on each refresh and the old token stops
working. After a live run, the workflow saves the new token into the
`TIKTOK_REFRESH_TOKEN` secret with `AUTOPILOT_SECRETS_TOKEN`. If that secret is
missing, the run fails with an error. Create the token at GitHub -> Settings ->
Developer settings -> Fine-grained tokens, with repository access to this repo
and permission **Secrets: read and write**. If the refresh token is ever
replaced by hand, repeat step 7.

## Step 6: Facebook Page and Instagram Reels (Meta)

You need a Meta app, a Page token, and one long-lived User token.

1. Go to https://developers.facebook.com/ and log in with the Facebook account
   that manages your Page.
2. Click **My Apps -> Create App**. Choose **Business** as the app type.
   Name it `ClearSkin Autopilot`.
3. Make sure your Facebook Page is linked to your Instagram professional
   account (in Instagram: **Settings -> Business tools -> Linked accounts**).
4. Open the Graph API Explorer: https://developers.facebook.com/tools/explorer/
   - Application: select your new app.
   - Click **Add a permission** and add all of these:
     - `pages_show_list`
     - `pages_read_engagement`
     - `pages_manage_posts`
     - `instagram_basic`
     - `instagram_content_publish`
     - `business_management`
   - Click **Generate Access Token** and approve with the account that has the
     Page role. Copy this User token.
5. Make the User token long-lived (about 60 days) from a terminal:
   ```bash
   curl -X GET "https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id=APP_ID&client_secret=APP_SECRET&fb_exchange_token=SHORT_TOKEN"
   ```
   Use the **App ID** and **App Secret** from your Meta app settings. Copy the
   returned `access_token` (this is `META_ACCESS_TOKEN`).
6. Read your Page id and Page token from the same terminal:
   ```bash
   curl -X GET "https://graph.facebook.com/v21.0/me/accounts?access_token=LONG_USER_TOKEN"
   ```
   In the answer, find your Page. Copy its `id` (this is `FACEBOOK_PAGE_ID`)
   and its `access_token` (this is `FACEBOOK_PAGE_ACCESS_TOKEN`).
7. In GitHub Secrets, add:
   - `META_ACCESS_TOKEN` = long-lived User token
   - `FACEBOOK_PAGE_ID` = your Page id
   - `FACEBOOK_PAGE_ACCESS_TOKEN` = the Page token from step 6

Limits: while the Meta app is in Development mode, posting works only for
people with a role on the app (that includes you). Posting for other people
needs Meta App Review, which is not needed to post to your own Page and
Instagram. Long-lived User tokens expire after about 60 days; when they do,
repeat steps 4-6 and update the two secrets. Page tokens created from a
long-lived User token normally do not expire.

Instagram needs a public HTTPS video URL. When the repo is public, the
autopilot creates a temporary GitHub Release asset and passes that URL to
Instagram. Nothing else is needed.

## Step 7: Edit `config/autopilot.json`

Open `config/autopilot.json` in GitHub (click the file -> pencil icon) or edit
it on your computer. Set these fields:

```json
{
  "approver": "YOUR NAME",
  "liveEnabled": true,
  "playStoreUrl": "https://play.google.com/store/apps/details?id=YOUR_PACKAGE_NAME",
  "postsPerDay": 2,
  "slotHours": [9, 19],
  "platforms": ["youtube", "tiktok", "instagram", "facebook"],
  "privacy": {
    "youtubePrivacyStatus": "public",
    "tiktokPrivacyLevel": "SELF_ONLY"
  }
}
```

- `approver`: your name (at least 2 characters). Required for live posting.
- `liveEnabled`: `true` turns on the config side of live posting. Keep it
  `false` for the first test runs.
- `playStoreUrl`: your real ClearSkin AI Google Play link. It is added to the
  end of every caption. Leave `null` to skip.
- `postsPerDay` (1-6) and `slotHours` (UTC hours): how many posts per day and
  when. If you change `slotHours`, also change the `cron` line in
  `.github/workflows/daily-autopilot.yml` to the same hours (UTC).
- `platforms`: remove any platform you do not want to post to yet. Good for the
  first live test: keep only `"youtube"`.
- `topics`: your topic list. Add or edit freely; each topic has `id`, `topic`
  and `queries` (footage search words).

Commit the change (directly on GitHub, or locally with git). Live posting
needs both this config switch and the variable in Step 8.

## Step 8: Turn on the live switch

1. In GitHub: **Settings -> Secrets and variables -> Actions -> Variables ->
   New repository variable**.
2. Name: `AUTOPILOT_LIVE`, value: `true`.

Only add this after you completed the safe test in Step 9 with `live=false`.
Scheduled runs now post for real at each due slot.

## Step 9: First test (safe, no public post)

1. Open your repo -> **Actions** tab.
2. Click **Daily Social Autopilot (zero cost)** in the left list.
3. Click **Run workflow**:
   - Branch: your default branch (usually `main`).
   - `mode`: `plan`.
   - `live`: unchecked.
   - Click **Run workflow**.
4. Open the run. `plan` should finish in under a minute and show today's
   slots, the chosen topic, and which platforms are ready.
5. Run again with:
   - `mode`: `run`
   - `live`: unchecked (this is the safe render-only test).
   Wait for it to finish. Open the run -> **Artifacts** ->
   `autopilot-report-...` -> download the zip. It must contain an `.mp4` file
   and a report showing `rendered`. Nothing was posted.
6. Only after that works: set `liveEnabled: true` and `approver` (Step 7),
   set variable `AUTOPILOT_LIVE=true` (Step 8), and run **Run workflow** with:
   - `mode`: `run`
   - `live`: checked
   Start with one platform in `platforms` (for example `["youtube"]`). Check
   your YouTube channel for the new Short. Then add the next platform, one at
   a time, and repeat.

Troubleshooting tip: if the log shows `awaitingLive`, one of the two switches
is off (config `liveEnabled`/`approver`, or `AUTOPILOT_LIVE`/`live`). If it
shows `not_configured`, a secret is missing or spelled differently.

## Step 10: Daily routine and learning

Each run does this:

1. **Plan** - checks the slots in `config/autopilot.json`.
2. **Study** - pulls YouTube stats for videos posted by the autopilot and
   updates topic scores: `score = views + 5 x likes + 20 x comments`.
3. **Build and render** - picks the best eligible topic and format, renders
   one vertical video with FFmpeg.
4. **Publish** - posts to the enabled platforms with your credentials.
5. **Record** - saves state to the `studio-state` branch and uploads the
   report and MP4s as an artifact.

Check the **Actions** tab a few times a week. Failed runs show a red X; open
the log to see the platform error message. Topic scores are in
`autopilot/state.json` on the `studio-state` branch.

## Troubleshooting

| Symptom in the log | Cause | Fix |
| --- | --- | --- |
| `awaitingLive` | Live switches are off | Set config `liveEnabled: true`, `approver`, and variable `AUTOPILOT_LIVE=true` (or check the `live` box on a manual run) |
| `not_configured` | A required secret is missing | Add the missing secret with the exact name from Step 2 |
| YouTube: `invalid_grant` | Refresh token expired (app was in Testing) | Publish the Google app to In production and repeat Step 4 for a new token |
| TikTok: only private posts | App not audited | Keep `SELF_ONLY`, or pass TikTok's app audit, then set `PUBLIC_TO_EVERYONE` |
| Instagram: "repository is private" | No public HTTPS URL for the video | Make the repo public, or set variable `MEDIA_PUBLIC_BASE_URL` to your own host |
| Meta: token expired (error 190) | User token older than about 60 days | Repeat Step 6 steps 4-6 and update the secrets |
| Meta: permission error | Missing permission | Re-create the token with all 6 permissions in Step 6 |
| Run skips with no due slot | Current UTC hour is not inside a slot window | Normal. Slots have a 6-hour grace window; wait for the next slot or run manual `mode=run` |
| Render error from planner | Requested format not allowed for the objective or footage | The runner retries once with a planner-chosen format; check the log if it still fails |
| No new clips in video | Pexels key missing or quota | Check `PEXELS_API_KEY` secret |
| `Unknown mode` | Wrong manual input | Choose `plan`, `study` or `run` |

## Costs and limits

- GitHub Actions: free. Public repo = no minute limit. Private repo = 2,000
  minutes per month on the free plan; 2 renders per day use about 25-30 minutes
  per day (about 800-900 per month).
- YouTube Data API: free quota 10,000 units per day, about 6 uploads per day max.
- TikTok, Instagram, Facebook APIs: free.
- Pexels API: free.
- No card is needed for any step above.

## Your responsibilities and honesty rules

- Keep the **no medical claims** rule for ClearSkin AI. The video pipeline
  already uses calm, factual copy. Check new topics and captions before you
  make live posting permanent.
- Keep Pexels credits (the pipeline adds them). Do not imply that people in
  stock clips endorse the app.
- Do not commit secrets to the repo. Only add them in GitHub Secrets.
- Monetization on YouTube and Facebook is decided by those platforms. See
  Section 7 of [`AUTOPILOT.md`](AUTOPILOT.md) for the real thresholds and the
  "reused content" risk. Add your own app demo footage and original voice or
  story to make the content original and eligible over time.
- Check the platforms' rules for AI-generated content labels if you add
  synthetic voice or avatars later.

## Optional: work on your computer

```bash
git clone https://github.com/bornBrian/SocialAIStudio.git
cd SocialAIStudio
node deploy/autopilot.mjs --plan     # show today's slots, topics, readiness
node deploy/autopilot.mjs --study    # pull stats and update scores
node deploy/autopilot.mjs --run      # render and publish due slots
```

Local runs keep state in `exports/autopilot/state.json`. GitHub runs keep state
on the `studio-state` branch. Local runs need the same environment variables
(see `.github/workflows/daily-autopilot.yml`) set in your shell or `.env`.
