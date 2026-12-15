# Social AI Studio — Phase 7.9

## Autonomous Campaign Intelligence & Performance Learning

**Baseline:** Phase 7.8  
**Status:** implementation complete and exercised locally with two brands.  
**Publishing:** disabled. **Scheduling:** disabled. **Public posts:** none.  
**Phase 8.0:** not started.  
**Git:** nothing staged, committed, pushed, reset or rebased.

---

## 1. What was built

Phase 7.9 adds a local intelligence layer between the brand profile and the
existing production engine:

```text
brand -> research -> opportunity detection -> proposal
      -> objective + creative decisions -> existing creative engine
      -> real production queue -> package inspection
      -> accept / reject / recovery -> measured learning -> next experiment
```

New service: `services/intelligence/`.

| Module | Responsibility |
| --- | --- |
| `controls.mjs` | Automation flags, campaign/resource limits, retries, pause and gate decisions |
| `workspace.mjs` | Per-brand isolated local storage with atomic writes |
| `research.mjs` | Keyless public research, evidence classification, opportunity quality gates |
| `proposals.mjs` | Objective and format selection, hook rotation, alternatives, decision records |
| `learning.mjs` | Measured performance grouping, sample policy, correlations, experiments |
| `runner.mjs` | Research/proposal cycles, real production runs, quality decisions and recovery |

Dashboard wiring:

- `apps/dashboard/server/intelligence.mjs`
- `/api/intelligence/*` routes in `apps/dashboard/server/api.mjs`
- Intelligence view in `apps/dashboard/public/app.js` and `index.html`

The existing orchestrator, creative engine, media casting, renderer, publisher,
analytics model and review queue were reused. No duplicate production path was
created.

---

## 2. Autonomous campaign planning

Implemented cycle: **Research → Opportunity → Brand strategy → Objective →
Creative brief → Production plan**.

Research reuses the existing keyless public adapters (`googlenews` in this
run). It collects headline metadata only. It never creates platform metrics,
search volume, audience demand or predicted performance.

Evidence classes:

- **verified** — at least two recent (≤14 days) public headlines on the topic;
- **emerging** — at least one recent public headline;
- **editorial** — a planning idea with no evidence attached;
- **stale** — no headline inside the recent window;
- **unsupported** — market-size or revenue reports are not editorial evidence;
- **irrelevant** — no brand or category keyword match.

Each opportunity stores the evidence title, URL, source, publication date and
age. Relevance is a transparent keyword score, not a performance prediction.

### Live research evidence

| Brand | Research status | Opportunities | Rejected evidence |
| --- | --- | --- | --- |
| ClearSkin AI | `live` | 1 emerging (`barrier`, 1 headline) + 3 editorial | 8 stale/irrelevant |
| Ritual Works | `live` | 1 emerging (`barrier`, 1 headline) + 3 editorial | 8 stale/irrelevant |

The one recent headline was retained as an **emerging** signal. No topic was
promoted to `verified` without enough recent evidence. The first live pass also
exposed generic market-report headlines; those are now rejected as
`unsupported` instead of becoming proposals.

No metric was fabricated. Every opportunity record contains
`metricsAvailable: false` and an explicit note.

---

## 3. Campaign proposals and creative decisions

Each brand received three proposals. Topics, hooks and structures already used
in that brand's last 60 days are held back. The two brands produced different
strategies because objective rules use brand voice, product signal and default
platform.

| Item | ClearSkin AI | Ritual Works |
| --- | --- | --- |
| Evidence topic | `barrier` (emerging) | `barrier` (emerging) |
| Objective | `education` (product/app heuristic) | `retention` (quiet/warm voice heuristic) |
| Format | `educational-problem-solution` | `short-form-tips` |
| Platform | `tiktok` | `reels` |
| Hook direction | “Before adding more, check what barrier actually needs.” | “Three things about barrier worth saving.” |
| Structure | problem → cause → measured solution | three fast steps → saveable close |
| Evidence attached | 1 headline | 1 headline |
| Proposed duration | 7 days | 7 days |

The second and third proposals per brand used different topics, formats and hook
families. A repeated topic is not proposed again.

The creative decision layer records eight decisions per proposal under the
questions: why this topic, objective, format, hook, structure/scene sequence,
footage, music and platform. Each record has reasons, evidence, alternatives
with rejection reasons and a decision kind:

- `deterministic` / `deterministic-scoring` — explicit rules;
- `heuristic` — a named brand or evidence rule;
- `evidence-derived` — public headline evidence;
- `model-generated` — not used in this phase.

No deterministic rule is presented as model reasoning. The produced creative
plan is also converted into a decision history that preserves the existing
engine's format alternatives, hook, beats, footage requirements and music
reasons.

---

## 4. Autonomous production evidence

The runner uses the existing dashboard job queue and the real
`services/orchestrator/src/campaign.mjs` process. It does not render, select
media or write packages itself.

Quality policy: verified render, status `approval_required`, positive duration
and creative quality ≥ **80**. Publishing is never part of the decision.

| Run | Brand | Attempts | Quality | Result |
| --- | --- | --- | --- | --- |
| `clearskin-ai-ai-20261214-01` | ClearSkin AI | 1 | 68 | **Rejected** — reused footage, `needs-work` |
| `clearskin-ai-ai-20261214-02` | ClearSkin AI | 1 | 91 | Review package ready |
| `clearskin-ai-ai-20261214-03` | ClearSkin AI | 1 | 91 | Review package ready |
| `ritual-works-ai-20261214-01` | Ritual Works | 1 | 93 | Review package ready; human decision **accepted** |
| `ritual-works-ai-20261214-02` | Ritual Works | 2 | 92 | Failed by operator cancellation → recovery → retry → accepted |

The rejection is genuine: the quality report showed
`footage freshness 25/100 — too much of the cast was recently used`. The
runner rejected it with the exact reason and kept the package and history.

Review packages record:

- the run, brand and campaign id;
- quality, verified render and duration evidence;
- accept/reject reasons;
- `humanReviewRequired: true`;
- `publishingEnabled: false` and `schedulingEnabled: false`.

The human decision endpoint only changes the internal review state. It does not
modify `approval.json`, a publication plan or a platform account.

### Pause, recovery and retry

1. Automation was paused through the API while a run was active.
2. The run was cancelled in the existing queue (tested operator cancellation).
3. Sync recorded `failed` with `recovery.required: true`, the exact job error,
   attempt count and preserved history.
4. Automation was resumed; the operator retry queued attempt 2.
5. Attempt 2 produced quality 92 and reached `review_ready`.

This is the real recovery path, not a simulated success. Unit tests additionally
cover exhausted retries, resource limits and a paused runner refusing work.

### Brand-scoped production history

A first automated ClearSkin run used the legacy global learning history. The
rejection exposed that cross-brand history could influence casting. The
orchestrator now accepts:

- `--history-file`
- `--trend-history-file`
- `--usage-file`
- `--avoid-assets-file`

The intelligence runner passes brand-specific paths and builds an avoid-list of
footage used by every other brand. The default CLI behaviour is unchanged.

Result for the new run `clearskin-ai-ai-20261214-03`:

```text
clearskin clips: FaceMassage-7614372, SkinCare, Pexels-4351016
ritual clips:    Pexels-4351114, Pexels-12322743, Pexels-7477917,
                 Pexels-8995578, Pexels-7191199, Pexels-7597224
overlap with ritual: none
```

**Residual fact:** the earlier `clearskin-ai-ai-20261214-02` package, created
before this guard, shares `Pexels-8995578.mp4` with a Ritual campaign. Previous
packages were preserved, not rewritten. New runs enforce the exclusion.

---

## 5. Performance learning

Learning uses only measured analytics imports. The project has one real
imported record (a workflow placeholder with zero values) and no published
posts, so there is no genuine audience performance.

| Brand | Records | Data state | Recommendation |
| --- | --- | --- | --- |
| ClearSkin AI | 1 | `zero-valued` | Collect at least two more measured results |
| Ritual Works | 0 | `no-data` | Collect a baseline of three measured results |

The following are explicitly absent:

- no simulated views, reach, engagement, watch time or retention;
- no format winner at zero or low data;
- no predicted accuracy;
- no causal claim from observational data.

The recommendation and experiment lifecycle works:

- a baseline experiment was accepted for Ritual Works;
- recording an outcome with no measured value returned HTTP 409:
  `No measured analytics value exists for this experiment. Import real analytics; outcome evidence is never invented.`
- the outcome remains pending measured data.

Unit tests use controlled fixtures only to prove the logic at sufficient sample
size. Those fixtures are not written into the production learning store.

---

## 6. Multi-brand intelligence

Two real brands were exercised: `clearskin-ai` and `ritual-works`.

Separate by construction and verified on disk:

| Area | ClearSkin AI | Ritual Works |
| --- | --- | --- |
| Research file | `brands/clearskin-ai/research.json` | `brands/ritual-works/research.json` |
| Proposals | ClearSkin topics/format/objective | Ritual topics/format/objective |
| Decisions | ClearSkin decision ids | Ritual decision ids |
| Performance records | 1 zero-valued import | 0 records |
| Production history | its own campaigns only | its own campaigns only |
| Footage avoid-list | built from Ritual assets | built from ClearSkin assets |
| Experiments | own | own baseline experiment |

No research file, proposal, decision, performance record or production history
is shared between brand directories. The only shared resource is the common
stock-footage library, which is a source pool, not a brand history.

---

## 7. Dashboard

New **Intelligence** workspace (nav 09) preserves the existing editorial
design. It shows:

- automation controls and pause/resume;
- research opportunities with evidence links and rejected evidence;
- campaign proposals with objective, format, alternatives and decision records;
- production runs, quality outcome and recovery state;
- performance summaries, data-state warnings and learning observations;
- recommended next experiments and accepted experiments;
- decision history with decision kinds;
- automation failures and recent audit events.

Browser verification used headless Edge at 1440 px. The rendered page contained
`Intelligence workspace`, `Autonomous operating controls`, `Research
opportunities`, `Campaign proposals`, `Performance learning` and `Recommended
next experiments`.

Screenshots:

- `tmp/phase79-ui/intelligence.png` (viewport)
- `tmp/phase79-ui/intelligence-tall.png` (full workspace)

The page rendered fully. This was a visual check, not a full click-through of
every action. All actions were exercised through the API.

---

## 8. Operator controls

Settings are stored in `apps/dashboard/data/intelligence/controls.json` and
enforced before each automated action:

| Control | Default | Behaviour |
| --- | --- | --- |
| Research automation | on | Denies research when off |
| Proposal generation | on | Denies proposals when off |
| Production automation | **off** | Denies production when off |
| Max campaigns per day | 2 | Per brand, rolling 24 hours |
| Max production retries | 1 | Extra attempts after the first |
| Max resource units | 3 | Production attempts across all brands per 24 hours |
| Pause | off | Denies all new automated actions; running work still reports its outcome |
| Human review required | **always true** | Cannot be disabled through the API |

Every denial returns named reasons. No automated path can publish, schedule or
open a publishing gate.

---

## 9. Tests and regression evidence

New test files:

- `services/intelligence/src/controls.test.mjs` (6)
- `services/intelligence/src/research.test.mjs` (4)
- `services/intelligence/src/proposals.test.mjs` (6)
- `services/intelligence/src/learning.test.mjs` (6)
- `services/intelligence/src/runner.test.mjs` (7)
- `apps/dashboard/test/intelligence.test.mjs` (6)

Final suites:

| Suite | Result |
| --- | --- |
| Orchestrator | 131 / 131 |
| Renderer | 44 / 44 |
| Content engine | 66 / 66 |
| Publisher | 78 / 78 |
| Dashboard (includes 6 intelligence API tests) | 53 / 53 |
| Intelligence service | 29 / 29 |
| **Total** | **401 / 401** |

The publisher OAuth restart test was made deterministic by passing the same
clock to the restarted service. It was a test-clock defect, not a production
change.

Coverage of required cases:

| Requirement | Evidence |
| --- | --- |
| Invalid/expired/replayed research evidence | stale and insufficient evidence rejection; offline mode makes no call |
| No fabricated trend metrics | `metricsAvailable: false`; headline evidence only |
| Avoid repeating topic/hook/structure | 60-day novelty filter and hook-family rotation tests |
| Different brand strategies | two brands differ in objective, format, platform and hook |
| Quality-based acceptance | Ritual Works run quality 93 → review ready |
| Quality-based rejection | ClearSkin AI run quality 68 → explicit rejection |
| Recovery from failed stage | cancelled job → recovery record → retry attempt 2 → quality 92 |
| Pause/resume | paused API denied a production start; resume allowed retry |
| Daily/resource/retry limits | controls tests and real gate responses |
| No fabricated analytics | zero-valued and no-data states; outcome request returned 409 |
| No publishing | all runs, review packages and publication plans keep publishing false |
| Brand isolation | separate files and histories; dashboard API tests |
| Regression | 401 tests pass |

---

## 10. Security and zero-cost

- No paid API, trial, subscription or billing change.
- No new cloud infrastructure and no Cloudflare R2 usage.
- Research uses keyless public sources only.
- The only production network use is the existing pipeline; acquisition was not
  enabled during the acceptance runs.
- No `.env`, API key, OAuth secret or token was read, printed or stored in this
  report.
- No credential was added.
- All intelligence data is local under the gitignored dashboard data directory.
- No external platform call is made by the intelligence layer.
- Pexels downloads for this phase: 0.

---

## 11. Boundaries and what was not done

- No live publication, schedule or upload.
- No publishing gate was opened.
- No platform account was connected.
- No analytics API was queried; only existing manual imports were used.
- No model was called. All decisions are deterministic, heuristic or
  evidence-derived.
- No meaningful campaign was created only to inflate test counts. The five
  acceptance runs correspond to real proposals, with one intentional duplicate
  recovery attempt and one new footage-isolation check.
- Previous campaign packages, publication plans, analytics records and review
  history were preserved.

---

## 12. Remaining blockers

1. Real performance learning needs real measured results. None exist because
   nothing was published.
2. One earlier campaign retains a shared stock clip; only new runs enforce
   cross-brand footage exclusion.
3. The quality threshold (80) is an internal readiness rule, not a proven
   predictor of audience performance.
4. Research quality depends on accessible public headlines. A source failure is
   reported and never filled with invented data.
5. Opening publishing remains a separate, deliberate phase with human approval,
   platform credentials and a controlled test post.

---

## 13. Files added or changed

New:

- `services/intelligence/package.json`
- `services/intelligence/README.md`
- `services/intelligence/src/controls.mjs`
- `services/intelligence/src/workspace.mjs`
- `services/intelligence/src/research.mjs`
- `services/intelligence/src/proposals.mjs`
- `services/intelligence/src/learning.mjs`
- `services/intelligence/src/runner.mjs`
- `services/intelligence/src/controls.test.mjs`
- `services/intelligence/src/research.test.mjs`
- `services/intelligence/src/proposals.test.mjs`
- `services/intelligence/src/learning.test.mjs`
- `services/intelligence/src/runner.test.mjs`
- `apps/dashboard/server/intelligence.mjs`
- `apps/dashboard/test/intelligence.test.mjs`

Updated:

- `services/orchestrator/src/campaign.mjs` (optional brand-scoped history, avoid-list)
- `apps/dashboard/server/jobs.mjs` (pass the optional paths to the real process)
- `apps/dashboard/server/app.mjs`
- `apps/dashboard/server/api.mjs`
- `apps/dashboard/public/app.js`
- `apps/dashboard/public/index.html`
- `apps/dashboard/README.md`
- `README.md`
- `services/publisher/src/oauth.test.mjs` (deterministic restart clock)

No existing campaign package, publication plan, analytics record, brand, review
or approval file was deleted or rewritten.

---

## 14. Exact Git status

Captured after this report was written:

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
?? PHASE-7.9-AUTONOMOUS-CAMPAIGN-INTELLIGENCE.md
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
?? services/intelligence/
?? services/orchestrator/
?? services/publisher/
```

---

**Phase 7.9 ends here. Phase 8.0 has not started.**
