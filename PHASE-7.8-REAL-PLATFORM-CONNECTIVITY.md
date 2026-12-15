# Social AI Studio — Phase 7.8

## Real Platform Connectivity & Media Delivery

**Baseline:** Phase 7.7  
**Status:** implementation complete for offline, testable platform connectivity. No live platform call was made, no account was connected, nothing was uploaded, scheduled or published.  
**Phase 7.9:** not started.  
**Git:** nothing staged, committed, pushed, reset or rebased.

---

## 1. Preflight findings

Phase 7.7 already had the right safety boundary: a closed live policy, a local
publication queue, platform validation, an AES-256-GCM token vault and manual
analytics import. The following gaps remained against the documented contracts:

| Gap found | Result in Phase 7.8 |
| --- | --- |
| No OAuth state, callback or code exchange existed. | Added a real authorization-code service with single-use state, exact redirect validation, PKCE where supported, refresh and revocation. |
| TikTok had only endpoint names, not a client. | Added creator info, Direct Post, chunked `FILE_UPLOAD`, status polling and bounded retries. |
| Instagram used the older v21.0 contract and had no client. | Moved to Graph API v27.0 and added account lookup, Reels container, `FINISHED` polling, `media_publish` and permalink read. |
| YouTube had no resumable session implementation. | Added a resumable upload session, byte-range resume and video/channel reads. |
| No media-delivery layer existed. | Added signed, expiring local previews with SHA-256 integrity and cleanup. |
| No official analytics retrieval existed. | Added real mapping code for all three platforms; retrieval stays closed. |
| No duplicate-upload protection existed. | Added a persistent upload ledger that refuses an in-flight or confirmed duplicate. |
| The dashboard had no connection state. | Added account cards, start/disconnect actions, signed preview links and honest host limitations. |

The existing local validation, publication records and token encryption were
kept, not replaced. All campaign history and previous work were preserved.

Official references used for the contracts:

- TikTok Content Posting API: <https://developers.tiktok.com/docs/en/content-posting-api-get-started>
- TikTok creator info and post status: <https://developers.tiktok.com/docs/en/content-posting-api-reference-query-creator-info>
- Instagram content publishing: <https://developers.facebook.com/docs/instagram-platform/content-publishing>
- Instagram media container: <https://developers.facebook.com/docs/instagram-api/reference/ig-container>
- YouTube `videos.insert` and resumable upload: <https://developers.google.com/youtube/v3/docs/videos/insert>

---

## 2. Implemented OAuth flows

All three providers use the authorization-code flow. No implicit flow and no
client-side token exists.

| Requirement | TikTok | Instagram (Meta) | YouTube (Google) |
| --- | --- | --- | --- |
| Authorization URL | `https://www.tiktok.com/v2/auth/authorize/` | `https://www.facebook.com/v27.0/dialog/oauth` | `https://accounts.google.com/o/oauth2/v2/auth` |
| Token exchange | `https://open.tiktokapis.com/v2/oauth/token/` | `https://graph.facebook.com/v27.0/oauth/access_token` | `https://oauth2.googleapis.com/token` |
| State / CSRF | 256-bit random, single-use, 10-minute expiry | same | same |
| PKCE | Not used by this documented web flow | Not used by this Meta flow | S256 challenge and verifier |
| Redirect URI | Exact HTTPS value from `TIKTOK_REDIRECT_URI` | Exact HTTPS value from `META_REDIRECT_URI` | Exact HTTPS value from `YOUTUBE_REDIRECT_URI` |
| Expiry handling | `expires_in`, refresh token | short-lived token exchanged for long-lived token | `expires_in`, refresh token |
| Refresh | `grant_type=refresh_token` | `fb_exchange_token` | `grant_type=refresh_token` |
| Account verification | `/v2/user/info/` | `/me/accounts` → linked professional account | `/youtube/v3/channels?mine=true` |
| Revocation | `/v2/oauth/revoke/` | `DELETE /me/permissions` | `https://oauth2.googleapis.com/revoke` |
| Scopes requested | `user.info.basic`, `video.publish`, `video.upload` | `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `business_management` | `youtube.upload`, `youtube.readonly` |

Security behaviour:

- The state is removed from disk before the token request. A replay returns
  `invalid_state`.
- A state for another platform is rejected.
- A state older than ten minutes is rejected without a network call.
- The callback compares the stored redirect URI with the current configured
  URI. A change returns `redirect_mismatch`.
- Redirect URIs must be absolute HTTPS URLs. HTTP is accepted only on loopback.
- The callback path must equal the documented `/oauth/<platform>/callback`.
- Tokens are encrypted by the existing vault before storage. The vault key file
  is owner-only and the OAuth directory is owner-only.
- Status responses expose a token fingerprint and account id, never a token.
- The audit file records the platform, event type, account id and safe error
  code. It never records a code, verifier, client secret or token.
- A connection is `connected` only after the account endpoint returns a real
  account id and the token is stored.
- Connection states are reported honestly: `disconnected`, `pending`,
  `connected`, `expired`, `failed`.
- Disconnect always deletes the local token. A failed remote revocation is
  reported as a warning, not hidden.

No OAuth start is possible without all three credential names for that
platform. The dashboard returns the exact missing names.

---

## 3. TikTok Content Posting API

Implemented in `services/publisher/src/tiktok.mjs`.

- Creator info query: `POST /v2/post/publish/creator_info/query/`.
- Direct Post initialization: `POST /v2/post/publish/video/init/`.
- Upload transfer: `FILE_UPLOAD` with a chunk plan that covers the file once.
- Upload chunks: `PUT` to the returned `upload_url` with `Content-Range`.
- Status polling: `POST /v2/post/publish/status/fetch/`.
- Terminal success requires `PUBLISH_COMPLETE`; a post id is recorded only
  from that platform response.
- `FAILED` is terminal and is reported with its platform reason.
- Rate-limit and server errors are retryable; token and permission errors are
  not.
- Chunks retry up to three times with bounded backoff.
- `SELF_ONLY` is the default privacy level until the creator info response is
  shown to a person. An unaudited app is restricted to private posts.
- No app audit is bypassed.

The upload path was tested with a mocked HTTP transport only. No real TikTok
request was made.

---

## 4. Instagram Reels

Implemented in `services/publisher/src/instagram.mjs`.

- Resolves the Instagram professional account through `/me/accounts` and the
  linked Facebook Page.
- Creates a Reels container at `POST /v27.0/{ig-user-id}/media` with
  `media_type=REELS`, `video_url`, `caption` and `share_to_feed`.
- Polls `GET /{container-id}?fields=status_code,status`.
- Publishes only after `FINISHED`, with
  `POST /{ig-user-id}/media_publish?creation_id=...`.
- Reads the new media id and permalink. A request without a media id is a
  failure, not a success.
- Reports `ERROR` and `EXPIRED` containers explicitly.
- Refuses a non-HTTPS or local `video_url` before any network call.

**External dependency:** the Graph API fetches the video from a public URL. A
local file cannot be used. This project does not provision a public host, so
Instagram remains blocked until a real host is supplied and accepted by Meta.

---

## 5. YouTube Shorts

Implemented in `services/publisher/src/youtube.mjs`.

- Channel read: `GET /youtube/v3/channels?part=snippet&mine=true`.
- Resumable session: `POST /upload/youtube/v3/videos?uploadType=resumable`.
- Sends `X-Upload-Content-Length` and `X-Upload-Content-Type`.
- Uploads chunks with `Content-Range` to the returned `Location`.
- Handles a `308` response and resumes at the reported byte offset.
- Final success requires a returned video id from a `200`/`201` response.
- Sends title, description, tags, category, privacy status and the
  made-for-kids declaration.
- Reads upload status with `videos?part=status,statistics`.
- Classifies a quota failure as non-retryable.
- Does not claim that a vertical video automatically gets every Shorts feature.
  The workflow note says Shorts treatment is not guaranteed by upload alone.

The upload path was tested with a mocked HTTP transport only. No real Google
request was made.

---

## 6. Shared media delivery

Implemented in `services/publisher/src/media-delivery.mjs` and exposed by the
dashboard.

- A rendered MP4 is copied into a private delivery directory.
- SHA-256 and byte size are computed before and after the copy. A mismatch
  deletes the copy and fails.
- A token is an HMAC-signed `id.expiry.signature` value. Signature comparison
  is constant-time.
- Tokens expire. The UI requests 15 minutes; the maximum is 60 minutes.
- The dashboard serves only through the signed route, with byte-range support,
  `Cache-Control: private, no-store` and the SHA-256 response header.
- A tampered, expired or missing delivery is refused.
- Cleanup removes expired deliveries and copies beyond the retention window.
- Local preview is the working mode.
- An optional `MEDIA_PUBLIC_BASE_URL` exists. It is empty by default and this
  project does not provision or verify a public host. The UI says so.

This is a local signed-preview interface, not a public CDN. No Cloudflare R2
bucket was used, no storage service was created and no billing was activated.

---

## 7. Publication safety

Implemented in `services/publisher/src/execution.mjs`.

- `LIVE_POLICY.livePublishingEnabled` remains `false`.
- `LIVE_POLICY.schedulingEnabled` remains `false`.
- `executePublication` returns HTTP 409 before it touches an adapter.
- It also requires named human approval, a passed validation, explicit
  operator confirmation and a bound adapter. Missing any one is a blocker.
- Instagram adds a public-media-URL blocker.
- The persistent upload ledger refuses a second in-flight upload and a second
  upload for a confirmed post.
- A record becomes `published` only with a confirmed platform post id.
- No schedule date field exists.
- No private/test platform mode was used as a substitute for a real post. The
  TikTok client defaults to `SELF_ONLY`, but no post was created.
- The dashboard "Attempt publish" path still returns 409 with reasons.
- Both existing publication plans remain `blocked`, `publishedAt: null`.

No post was uploaded, scheduled or made public. No platform was told that a
post exists.

---

## 8. Official analytics connectivity

Implemented in `services/publisher/src/analytics-official.mjs`.

| Platform | Endpoint | Metrics mapped |
| --- | --- | --- |
| TikTok | `POST /v2/video/list/` | views, likes, comments, shares |
| Instagram | `GET /{media-id}/insights` | views, reach, likes, comments, shares, saves |
| YouTube | `GET /videos?part=statistics` | views, likes, comments |

Only values returned by the platform are stored. A missing metric is omitted,
not written as zero. A post the platform does not return yields an explicit
"not returned" reason.

`LIVE_POLICY.officialAnalyticsEnabled` is `false`. The dashboard route
`POST /api/connections/:platform/analytics` returns 409 before any token use.
Manual CSV/JSON import, validation, de-duplication, batches and brand/campaign
attribution remain active.

No analytics value was fabricated and no platform analytics API was queried.

---

## 9. Security and regression evidence

New test files:

- `services/publisher/src/http.test.mjs`
- `services/publisher/src/tiktok.test.mjs`
- `services/publisher/src/instagram.test.mjs`
- `services/publisher/src/youtube.test.mjs`
- `services/publisher/src/oauth.test.mjs`
- `services/publisher/src/media-delivery.test.mjs`
- `services/publisher/src/execution.test.mjs`
- `services/publisher/src/analytics-official.test.mjs`

Coverage of the required failure cases:

| Case | Evidence |
| --- | --- |
| Invalid OAuth state | unit test, dashboard redirect test, no token request |
| Replayed state | second callback returns `invalid_state` |
| Wrong-platform state | state platform check |
| Expired state | clock advance test, no token request |
| Invalid redirect URI | pure validation tests, changed-URI callback test |
| Missing scopes | token without `video.upload` is refused before storage |
| Expired token refresh | expiring token refreshes, new fingerprint, encrypted store |
| Rejected/revoked token | 401 classification is non-retryable; disconnect removes the local token |
| Token encryption and redaction | vault file and status payload checked for plaintext tokens |
| Interrupted upload | YouTube 308 Range resume test; chunk retry test |
| Duplicate upload | ledger blocks in-flight and confirmed duplicate, survives reload |
| Platform errors | 401, 403 quota, 429 with `Retry-After`, 5xx retry |
| Invalid media | Instagram local URL refusal; existing aspect/codec/duration tests |
| Missing account permission | Meta account lookup failure and missing-scope tests |
| Restart and recovery | OAuth state survives a service restart; upload ledger reload test |
| No accidental publication | execution gate test, dashboard 409 test, `publishedAt: null` |

### Test results

| Suite | Result |
| --- | --- |
| Orchestrator | 131 / 131 passed |
| Renderer | 44 / 44 passed |
| Content engine | 66 / 66 passed |
| Publisher | 78 / 78 passed |
| Dashboard | 47 / 47 passed |
| **Total** | **366 / 366 passed** |

Dashboard UI check: headless Edge loaded `http://127.0.0.1:4317/#publishing`
at 1440 px with the new account cards and signed-preview action. Desktop
screenshot: `tmp/phase78-ui/publishing.png`. The account cards show
`disconnected`, the missing credential names, no token and "Not verified".
The host limitation and closed analytics state are visible. The page rendered
fully. Browser console errors were not instrumented in this check, and this was
not a full interaction test.

No real connection was tested because no platform credentials, app approval or
public media host exist in this project.

---

## 10. Which connections were genuinely tested

**None against a live platform.**

- All OAuth exchanges, account checks, uploads, status polls and analytics
  reads were executed against an injected mock transport.
- The dashboard was run locally and its connection panel was opened. Every
  platform reports `disconnected` and its missing credential names.
- No access token exists. `apps/dashboard/data/credentials/credentials.json`
  was not created by this phase.
- Pexels requests and downloads: 0.

This is the honest result. A mocked response is not a connected account.

---

## 11. Platforms that still require external approval

| Platform | External requirement |
| --- | --- |
| TikTok | Developer app with Content Posting API access; app audit for Direct Post; verified account; registered redirect URI. Unaudited apps are restricted to private posts. |
| Instagram | Professional account linked to a Facebook Page; Meta app; Advanced Access / app review for `instagram_content_publish`; registered redirect URI; public HTTPS media host. |
| YouTube | Google Cloud project with YouTube Data API v3; OAuth consent screen and verification for the upload scope; registered redirect URI; upload quota; a channel. |

No credential value is present in this repository. `.env` was not read or
printed.

---

## 12. Media-hosting limitation

- Local signed previews work and were exercised through the dashboard.
- Instagram cannot fetch a local preview. It needs a publicly reachable HTTPS
  URL. No free host was provisioned because none was verified to meet Meta's
  requirements without a deployment or billing decision.
- TikTok Direct Post uses `FILE_UPLOAD`, so it does not need a public URL.
- YouTube uses resumable upload, so it does not need a public URL.
- The optional `MEDIA_PUBLIC_BASE_URL` must point at a host that serves the
  signed `/oauth-media/<token>` route. This project does not deploy that host,
  and a configured URL is marked unverified in the API response.
- No paid storage, no trial and no Cloudflare R2 bucket was used.

---

## 13. Remaining blockers to a real controlled publication

1. Set real platform credentials and register the exact callback URLs.
2. Complete TikTok app audit and confirm the account's allowed privacy levels.
3. Complete Meta app review and connect a professional Instagram account.
4. Provide a public HTTPS media host for Instagram.
5. Complete Google OAuth verification and confirm upload quota.
6. Connect each account and verify the returned account id and scopes.
7. Add a deliberate, separately reviewed change that opens the live gate. It is
   closed in code today.
8. Run one controlled publication with a named human approval, duplicate
   protection and a platform-confirmed post id before any status is recorded.
9. Define an operational rollback and audit procedure for a real post.
10. Re-check each platform's current API version and terms immediately before
    that controlled publication.

---

## 14. Zero-cost confirmation

- No paid API, trial, subscription or new billing was activated.
- No new cloud infrastructure was created.
- No hidden usage charge was introduced.
- No `.env`, API key, OAuth secret or access token was read, printed, stored in
  a report or added to Git.
- Local operation still works without any credential.
- Manual analytics import still works.

---

## 15. Acceptance summary

| Item | Result |
| --- | --- |
| Real OAuth for TikTok, Instagram and YouTube | Implemented; mocked verification only |
| State, CSRF, exact redirect, secure exchange | Implemented and tested |
| Encrypted token persistence, expiry, refresh | Implemented and tested |
| Account identity and permission verification | Implemented and tested with mocks |
| Safe disconnect and revocation | Implemented and tested with mocks |
| TikTok Content Posting workflow | Implemented and tested with mocks |
| Instagram Reels workflow | Implemented and tested with mocks; public host missing |
| YouTube resumable workflow | Implemented and tested with mocks |
| Shared media delivery | Local signed previews working; public host not provisioned |
| Publication safety | Live gate closed; every attempt returns 409 |
| Official analytics retrieval | Implemented; closed by policy; manual import active |
| Security cases | Covered by 78 publisher tests and 47 dashboard tests |
| Live publication | None. Nothing was uploaded, scheduled or published. |

---

## 16. Exact Git status

Captured after the implementation and this report:

```text
 M .gitignore
 D PHASE-4-PRODUCTION-CONTENT-ENGINE.md
 D PHASE-4-RELEASE-AUDIT.md
 D PHASE-4.1-RELEASE-CORRECTIONS.md
 D PHASE-4.2-NEWER-SCHEMA-FIX.md
 M README.md
 M apps/renderer/src/Composition.tsx
 M apps/renderer/src/Root.tsx
 M apps/renderer/src/lib/audio-plan.mjs
 M apps/renderer/src/lib/audio-plan.test.mjs
 M apps/renderer/src/lib/brand.mjs
 M apps/renderer/src/lib/caption-layout.mjs
 M apps/renderer/src/lib/caption-layout.test.mjs
 M apps/renderer/src/render-video.mjs
 M assets/footage/asset-metadata.json
 M config/brands/brand.schema.json
 M config/brands/clearskin-ai.json
 M services/content-engine/.env.example
 M services/content-engine/package.json
 M services/content-engine/src/acquire-media.mjs
 M services/content-engine/src/acquire-media.test.mjs
 M services/content-engine/src/creative.mjs
 M services/content-engine/src/select-media.mjs
 M services/content-engine/src/select-media.test.mjs
?? .cloud-preview/
?? PHASE-7.7-OPERATIONAL-PRODUCT-COMPLETION.md
?? PHASE-7.8-REAL-PLATFORM-CONNECTIVITY.md
?? apps/dashboard/
?? apps/renderer/src/MotionTest.tsx
?? apps/renderer/src/generated-media.json
?? apps/renderer/src/generated-media.ts
?? apps/renderer/src/lib/attribution.mjs
?? apps/renderer/src/lib/attribution.test.mjs
?? apps/renderer/src/lib/audio-rights.mjs
?? apps/renderer/src/lib/audio-rights.test.mjs
?? apps/renderer/src/lib/draw-text.mjs
?? apps/renderer/src/lib/draw-text.test.mjs
?? config/brands/ritual-works.json
?? docs/PRODUCT-ROADMAP.md
?? services/content-engine/data/
?? services/content-engine/src/discover-assets.mjs
?? services/content-engine/src/frame-similarity.mjs
?? services/content-engine/src/frame-similarity.test.mjs
?? services/content-engine/src/inspect-media.mjs
?? services/content-engine/src/media-catalogue.backup.mjs
?? services/orchestrator/
?? services/publisher/
```

`git status --short` contains 47 lines after this report was written.

---

## 17. Files added or changed in this phase

New publisher modules:

- `src/http.mjs`
- `src/oauth.mjs`
- `src/tiktok.mjs`
- `src/instagram.mjs`
- `src/youtube.mjs`
- `src/media-delivery.mjs`
- `src/execution.mjs`
- `src/analytics-official.mjs`

New dashboard service:

- `server/connections.mjs`

Updated:

- `services/publisher/src/platforms.mjs`
- `services/publisher/src/tokens.mjs`
- `services/publisher/src/publications.mjs` (media source only)
- `apps/dashboard/server/app.mjs`
- `apps/dashboard/server/api.mjs`
- `apps/dashboard/server/publishing.mjs`
- `apps/dashboard/server/server.mjs`
- `apps/dashboard/public/app.js`
- `apps/dashboard/public/index.html`
- `README.md`
- `apps/dashboard/README.md`
- `services/publisher/README.md`
- `services/publisher/.env.example`

No existing campaign package, publication record, brand, review or analytics
batch was deleted or rewritten.

---

**Phase 7.8 ends here. Phase 7.9 has not started.**
