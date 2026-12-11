# Rights, releases and publishing safety

Publishing is **closed by default**. Nothing in this repository publishes to a
platform, and no phase may open that gate without explicit human approval.

## The eight decisions are separate

Conflating them is the most common way an autonomous system creates legal risk.
`services/content-engine/src/publishing-gate.mjs` keeps them as independent
gates and fails closed:

| Gate | Question | Evidence |
| --- | --- | --- |
| `technicalQuality` | Does the file decode, frame, and meet platform specs? | `quality-report.json`, ffprobe |
| `licenseVerified` | Is the source licence valid for this use? | licence id, terms URL, snapshot date |
| `modelRelease` | Are depicted people cleared for commercial use? | release document id / "not-required" |
| `propertyRelease` | Is depicted property or a third-party brand cleared? | release document id / "not-required" |
| `trademarkReview` | Are logos, packaging and product names acceptable? | reviewer + notes |
| `brandPolicy` | Claims, tone, disclaimers, medical-claim review | brand policy record |
| `platformIntegration` | Are account permissions, API access and content policies verified? | platform audit record |
| `humanApproval` | Did a named person approve **this asset** for **this platform**? | approval record with scope + expiry |

## Pexels and similar stock licences

The Pexels licence permits free commercial use of the *file*, but it does not
grant model or property releases. Recognisable people, private property,
trademarks, logos and product packaging may still require permission for
commercial or advertising use. Therefore:

- `licenseStatus: "pexels-license-family-declared"` satisfies nothing beyond the
  licence gate.
- `rightsReview`, `modelReleaseStatus`, `propertyReleaseStatus` and
  `trademarkReviewStatus` default to `not-reviewed` / `not-verified`.
- The asset record keeps `approvedForPublishing: false` through acquisition,
  selection, sync and render.
- A boolean passed by a caller cannot override an asset record that says
  `not-reviewed`; `evaluatePublishing` adds a blocker in that case.

## Approval record

Approvals are per asset **and** per platform, and can expire:

```json
{
  "assetKey": "pexels:4351016",
  "platform": "tiktok",
  "approvedBy": "reviewer@brand.example",
  "approvedAt": "2026-12-12T09:00:00.000Z",
  "expiresAt": "2027-03-12T09:00:00.000Z",
  "scope": "tiktok",
  "evidence": {
    "license": "pexels-2026-12",
    "modelRelease": "release-2026-114",
    "propertyRelease": "not-required",
    "trademark": "review-2026-77"
  }
}
```

`evaluatePublishing({ gates, asset, brand, platform, approval })` returns
`{ publishable, openGates, blockers, summary }`. A scope mismatch (approval for
TikTok used for Reels) and an expired approval both block.

## Controller behaviour today

- Renderer prints `Publishing: disabled` and writes `publishingApproved: false`
  into the `.provenance.json` sidecar next to every MP4.
- Manifests (`selected-media.json`, `generated-media.json`) remain
  `approvedForPublishing: false`.
- No platform SDK, token or scheduling code exists.
- No trend or concept is ever treated as approval.

## Opening the gate later (Phase 6, requires approval)

1. Verify account permissions and platform content policies in writing.
2. Store approvals in a durable ledger (not in git history of media files).
3. Require a named reviewer, a scope, an expiry and evidence links.
4. Publish only through a separate service that calls `evaluatePublishing`
   server-side and refuses on any open gate.
5. Log every publish attempt with the gate result and approval id.

## Outstanding rights work

- The three clips used in the cloud preview have no release or trademark review.
- No approval ledger exists yet; `services/content-engine/config/approvals.example.json`
  is a schema example, not a record.
- Automated attribution insertion is not implemented (only metadata is kept).
