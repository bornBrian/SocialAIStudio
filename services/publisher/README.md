# Social AI Studio — Platform publisher

Real platform clients for TikTok, Instagram Reels and YouTube Shorts. Live
publishing, scheduling and official analytics retrieval remain disabled by
code. OAuth connections and uploads can be tested against the official APIs
only after a person supplies credentials and approves the account.

## Modules

| File | Purpose |
| --- | --- |
| `src/platforms.mjs` | Adapter contracts: documented endpoints, OAuth scopes, credential variable names, media limits and external approvals. |
| `src/oauth.mjs` | Authorization-code flow with single-use state, exact redirect matching, PKCE for Google, encrypted token persistence, refresh, account verification and revocation. |
| `src/tiktok.mjs` | Content Posting API: creator info, Direct Post, chunked file upload, status polling and bounded retries. |
| `src/instagram.mjs` | Graph API: professional-account lookup, Reels container, FINISHED polling, `media_publish` and permalink read. |
| `src/youtube.mjs` | Data API v3 resumable upload, byte-range resume, metadata, video status. |
| `src/http.mjs` | One HTTP boundary: timeouts, classified errors, `Retry-After`, redaction. |
| `src/media-delivery.mjs` | Private signed local previews with SHA-256 integrity, expiry and cleanup. Optional public host, never provisioned here. |
| `src/execution.mjs` | Closed publication gate, workflow descriptions and a persistent duplicate-upload ledger. |
| `src/analytics-official.mjs` | Official metric retrieval and mapping, refused by policy until a later phase. |
| `src/validation.mjs` | Pure platform checks on a real probed file, caption and named human approval. |
| `src/tokens.mjs` | AES-256-GCM token vault with an owner-only key file and fingerprint-only status. |
| `src/publications.mjs` | Local publication queue. A validated record is `ready`, never `published`. |
| `src/analytics.mjs` | Manual measured-metric import, de-duplication and brand/campaign attribution. |

## Safety

- `LIVE_POLICY.livePublishingEnabled` and `schedulingEnabled` are `false` in code.
- `officialAnalyticsEnabled` is `false`; manual CSV/JSON import is the active path.
- `executePublication` refuses before it touches an adapter.
- A published state requires a confirmed platform post id. A request that returns no id is not success.
- Tokens and client secrets are never logged, returned by an HTTP route or stored in plaintext.
- The local media host serves signed previews only. Instagram needs a public HTTPS host, which this project does not provide.
- App approval, scopes and account permissions are external platform work, not code.

## Test

```bash
cd services/publisher && npm test
```
