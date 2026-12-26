# FootbaPlays editorial intelligence engine — Milestone 2

Date: 24 December 2026
Branch: `deploy/phase-8.1-remote-batch`
Scope: Milestone 2 only. No renderer changes, no video render, no publishing, no other channels.

This document is the architecture, schema and evidence record for Milestone 2.
Every number below was measured from the files in this repository or from a command run in this
session. No unavailable test is described as passed.

---

## 1. What was built

```
deploy/football_editorial/
  common.py      paths, dates, hashing, HTTP retry/backoff, text/number helpers, category scoring
  feeds.py       RSS/Atom feeds, Google News RSS, article HTML extraction, Wikipedia API, source tiers
  discovery.py   independent discovery, clustering/duplicate detection, scoring, backlog persistence
  research.py    tiered source inventory, full-text capture, Wikipedia background, research gaps
  claims.py      claim extraction, classification, independent corroboration, contradictions, register
  llm.py         real LLM provider (GitHub Models first), retries/rate limits, fail-closed errors
  narrative.py   prompt, strict schema + provenance + numeric grounding validation, quality report
  pipeline.py    CLI orchestration
deploy/football-editorial.py     main CLI (discover / research / claims / narrative / run / smoke)
deploy/football-research.py      rebuilt research entry point (wrapper to the package)
deploy/football-claims.py        rebuilt claims entry point (wrapper to the package)
deploy/football-narrative.py     rebuilt narrative entry point (wrapper to the package)
deploy/football-editorial-tests.py  automated tests for Milestone 2
.github/workflows/footbaplays-editorial.yml  tests, GitHub Models runner smoke, one-story regeneration
```

There is no template provider in this package. `make_provider("template")` raises `LLMError`.
The old `FallbackProvider` code path is gone from the narrative entry point.

---

## 2. Data schemas

All editorial data lives under `data/football/editorial/`.

```
data/football/editorial/
  backlog.json                 persistent editorial backlog (475 stories after the discovery pass)
  llm-smoke-*.json             local smoke-test results (GitHub Models fail-closed and local real model pass)
  stories/<slug>/
    research.json              full research package including source excerpts
    sources.json               source inventory without full excerpts
    research.md                human-readable research package
    claims.json                traceable claims register and corroboration results
    claims.md                  human-readable claims report
    narrative.json             structured script with per-paragraph provenance
    script.txt                 clean spoken narration only
    report.md                  editorial quality report with provenance map
```

### 2.1 Backlog story record (`backlog.json` → `stories[]`)

Fields: `story_id`, `slug`, `title`, `category`, `central_question`, `discovery_date`, `last_seen`,
`published_date`, `event_date`, `event_dates`, `event_date_status`, `source_refs`, `source_count`,
`independent_publishers`, `publishers`, `scores` (`freshness`, `importance`, `evidence_quality`,
`audience_relevance`, `documentary_potential`, `overall`), `score_reasons`, `flags`,
`duplicate_count`, `merged_duplicate_urls`, `editorial_status`, `auto_status`, `status_history`.

Categories: `players`, `clubs`, `managers`, `tactics`, `business`, `transfers`, `competitions`,
`history`, `supporter_culture`, `womens_football`, `wider_game`.

Editorial status values: `new`, `shortlisted`, `researching`, `held`, `rejected`, `published`.
Human-set statuses (`researching`, `rejected`, `published`) are preserved on later discovery runs.

Events vs publication dates:

- `published_date` comes from the feed/article date.
- `event_date` / `event_dates` come only from explicit dates written in the headline, summary,
  article lead or claim text. If no event date is stated, `event_date` is `null` and
  `event_date_status` says it was not stated. The publication date is never copied into `event_date`.
- Each `event_dates` entry stores `date`, `precision`, `basis`, `source_url`, `publisher` and
  `published_date`.

Duplicate detection: items are grouped by canonical URL (tracking parameters removed) and strict
title similarity. Each item is compared with the cluster's representative headline only, so loosely
related headlines cannot chain into one giant cluster. Re-running discovery matches existing stories
by shared URL or title similarity, keeps their `story_id`, `discovery_date` and human status, and
merges new source refs.

Scoring: freshness (newest publication age), importance (publisher strength, coverage count,
significance terms), evidence quality (independent publishers, direct article links, official
sources), audience relevance (category and notable entities), documentary potential (depth terms,
multi-source coverage, penalties for gossip/live/quiz/obituary/rumour formats). Rumour or
trend-only stories are auto-set to `held`, not `shortlisted`.

Discovery sources (no user topic required): Guardian football and sport RSS, BBC Sport football RSS,
Sky Sports football RSS, ESPN soccer RSS, and general Google News RSS queries
(`football transfer news`, `Premier League`, `Champions League`, `La Liga`, `football finance`,
`women's football`, `football tactics`, `football stadium`, `football ownership`, `USL soccer`).
No person or club from the two test topics appears in the engine code.

### 2.2 Source record (`research.json` → `sources[]`, `sources.json` → `source_inventory[]`)

Fields: `source_id` (`S01`…), `title`, `publisher`, `url`, `author`, `published_date`,
`published_raw`, `event_date`, `event_dates`, `event_date_basis`, `retrieved_at`, `source_type`,
`source_tier`, `has_full_text`, `word_count`, `licence_note`, `excerpts`, `fetch_status`, `notes`.

Source types: `primary_official`, `news_article`, `rss_headline`, `news_headline`,
`encyclopedia_background`.

Source tiers: `primary_official` (club/league/federation/government official domain),
`major_news` (BBC, Guardian, Sky, ESPN, NYT, AP, Reuters, etc.), `other`, `encyclopedia`
(Wikipedia), `headline_aggregator` (Google News RSS).

Research package also stores `query_terms`, `strong_terms`, `wikipedia_pages`, `research_quality`
(source counts, full-text counts, publishers, date range, flags) and `gaps` (honest missing pieces).

### 2.3 Claim record (`claims.json` → `claims[]`)

Fields: `claim_id` (`C001`…), `claim`, `source_id`, `source_title`, `publisher`, `source_url`,
`publication_date`, `event_date`, `event_date_basis`, `source_type`, `source_tier`,
`evidence_excerpt`, `verification_status`, `confidence`, `corroborated_by`,
`independent_corroboration_count`, `contradictory_evidence`, `notes`.

Verification statuses:

| Status | Rule |
| --- | --- |
| `confirmed_fact` | Full-text claim from a primary/official source and not a forward-looking plan. |
| `corroborated_reporting` | Direct match with a non-headline claim from at least two independent publishers. |
| `single_source_reporting` | One publisher reports it (headline-only items are flagged in `notes`). |
| `allegation` | Allegation/charge/investigation/denial language (word-boundary detection). |
| `opinion_analysis` | Opinion/analysis language. |
| `unverified` | Rumour/speculative headline, forward-looking official plan, or unconfirmed lead. |
| `background` | Wikipedia only. Never counted as verification and never used for corroboration. |

Corroboration is direct pairwise only (no transitive chaining), excludes Wikipedia and excludes
same-publisher matches. Numbers must be compatible; different figures in close statements are
recorded as contradictory evidence. Contradiction detection also checks opposite polarity in close
statements. Claims with contradictory evidence get a confidence reduction and a note.

No figures, quotes, statistics or dates are generated by the claims engine; claims are verbatim
sentences from fetched sources (or source headlines) with excerpts.

### 2.4 Narrative schema (`narrative.json`)

Top-level: `schema_version`, `generated_at`, `slug`, `topic`, `category`, `story_id`, `model`,
`title`, `logline`, `packaging_titles`, `structure_name`, `thesis`, `central_question`,
`pronunciation`, `sections`, `narration_text`, `narration_word_count`,
`estimated_duration_seconds`, `estimated_duration_minutes`, `speaking_rate_wpm`, `provenance`,
`sources_used`, `quality`, `research_gaps`, `claims_register`.

Each section: `role`, `label`, `purpose`, `paragraphs`.
Each paragraph: `text`, `kind` (`fact`, `background`, `analysis`, `transition`, `attributed`),
`claim_ids`.

Required roles: `hook`, `question`, `context`, `background`, `evidence`, `analysis`,
`consequences`, `conclusion`; optional `conflict`. First section must be `hook`, last must be
`conclusion`; middle order and `structure_name` are chosen for the subject. `conflict` is optional
and used when the evidence contains a real dispute.

Validation rules (generation stops on any error):

- No Markdown headings, bullets, numbering, links or code fences in spoken text.
- No generator/source metadata: claim IDs (`C001`), source IDs, URLs, "generated by", "template
  mode", "narrative engine", "evidence excerpt", "claims register", etc.
- Forbidden phrases from `config/channels/footbaplays.json`.
- Word count 900–1500; role completeness and hook/conclusion order; no repeated 5-word phrase > 4.
- Every factual paragraph links to claim IDs and source URLs; `fact` paragraphs may not cite
  `unverified`, `allegation` or `opinion_analysis`; `background` paragraphs may not cite those
  either; a `fact` paragraph cannot rely only on Wikipedia background.
- Every number/year/date in every paragraph must appear in that paragraph's cited claims.
- Provenance stores paragraph index, role, kind, claim IDs, full claim snapshots (status, publisher,
  URL, dates, corroboration, contradictions), source URLs and `numbers_grounded`.

LLM metadata: `provider`, `endpoint_host`, `model`, `model_returned`, `request_id`, `token_source`
(name only, never the token), `usage`, transport attempts, validation attempts,
`is_template_fallback: false`, `generated_by: "LLM"`.

---

## 3. LLM provider behaviour

- Default provider: `github_models`, endpoint `https://models.github.ai/inference/chat/completions`,
  model `openai/gpt-4o-mini`, token from `GITHUB_TOKEN` / `GH_TOKEN` / `FOOTBALL_LLM_TOKEN`
  (or the local `gh` CLI when allowed). The workflow gives the job `models: read`.
- `openai_compatible` provider exists for operator-configured local verification endpoints.
- 429 handling: honours `Retry-After` (capped), retries up to the transport limit, then raises
  `LLMError(kind="rate_limit")`.
- 401/403 → `auth` error. 5xx → retry then `server_error`. Network failure → retry then `network`.
- Non-JSON body (for example a proxy/plain-text page) is never treated as a model answer:
  `invalid_response`, fail closed.
- Invalid narrative JSON or failed validation returns precise parser/validator feedback, including
  candidate claim IDs containing a missing number and the status of wrongly cited claims, and
  sends the previous JSON back for minimal-edit repair. After the maximum attempts the run stops.
- On failure, `narrative.json` and `script.txt` are removed/not written and the CLI exits 2. No
  template or placeholder script is produced.

---

## 4. Evidence: independent discovery

Command: `python deploy/football-editorial.py discover --show 20`

Result: `backlog.json` has **475 stories** across **11 categories**
(`business` 115, `clubs` 82, `competitions` 67, `players` 47, `transfers` 44, `womens_football` 43,
`tactics` 39, `managers` 13, `supporter_culture` 13, `history` 11, `wider_game` 1).
Status counts: **37 shortlisted, 159 held, 279 new**. Held stories include gossip, live blogs,
round-ups, quizzes, obituaries and rumour-led transfer items; they were not treated as strong
documentaries.

Both test subjects appeared in the backlog without any topic input to the discovery engine:

- Top story: `New York Cosmos cease operations, seventh team to fold in USL pyramid`
  (`story-67c431be6a31`), category `business`, auto status `shortlisted`, 5 source refs,
  4 independent publishers, later set to `researching` by the research step.
- Player story: `Arsenal transfer news: Real Madrid forward Vinicius Jr could be targeted again in
  January window` (`story-d740706324e3`), category `transfers`, auto status `held` (rumour risk).
  The Vinícius package reuses this discovered story's source refs and identity, with an editorial
  subject/question override for the player documentary test.

The test suite also checks that none of `vinicius`, `vinícius`, `cosmos`, `nycosmos` appears in
the engine code.

---

## 5. Evidence: Story A — Vinícius Júnior (player documentary)

Package: `data/football/editorial/stories/vinicius-junior-player/`

- Backlog story: `story-d740706324e3`; editorial subject: Vinícius Júnior.
- Central question: "Why is Vinícius Júnior's Real Madrid future in doubt, and what does his career
  reveal about modern football?"
- Research package: **47 sources**, **8 full-text sources**, **5 independent full-text publishers**,
  **3 official full-text sources** (UEFA primary match report and team-of-the-season page, LaLiga),
  plus Wikipedia background (CC BY-SA 4.0, background only) and 27 headline publishers via Google
  News. Full-text publishers include UEFA, Sky Sports, Marca, the BBC and Wikipedia background.
- Claims register: **217 claims** — `confirmed_fact` 35, `corroborated_reporting` 2,
  `single_source_reporting` 95, `background` 60, `unverified` 17, `opinion_analysis` 6,
  `allegation` 2; claims with independent corroboration 2; claims with contradictory/differing
  evidence 0 in this sample (contradiction logic is covered by automated tests).
- Script: title "Vinícius Júnior: Uncertainty at the Bernabéu"; structure `rise-and-scrutiny`;
  **1,094 words**, estimated **7.29 minutes** at 150 wpm; 10 sections, 25 paragraphs
  (11 fact, 5 background, 9 analysis); 27 claims cited from 15 sources; all numbers grounded.
  Full text: `script.txt`; provenance: `narrative.json` → `provenance`; report: `report.md`.
- Research gaps recorded by the engine: event date not stated explicitly in fetched sources;
  Google News links are headlines only; Wikipedia is background only.
- Honest editorial limitation: the current "future in doubt" section rests on single-source
  headline leads about Arsenal/Mourinho/transfer speculation. The script writes these as reports
  and speculation ("reports suggested", "if certain conditions were met", "though these claims
  remain less substantiated"), and provenance lists them as `single_source_reporting` from
  `headline_aggregator` sources. No full article was available for those current transfer leads.

---

## 6. Evidence: Story B — New York Cosmos collapse (non-player, auto-discovered)

Package: `data/football/editorial/stories/new-york-cosmos-collapse/`

- Selected automatically: top-ranked story from a general discovery pass, category `business`.
- Central question: "Why did the New York Cosmos cease operations for a third time, and what does
  the club's rise and collapse reveal about the business of American football?"
- Research package: **17 sources**, **12 full-text sources**, **6 independent full-text publishers**,
  **4 official full-text sources** (MLS official archive, New York Cosmos official site pages),
  plus Guardian, ESPN full articles, NYT/Telegraph/Guardian archive references and three Wikipedia
  pages on the club's three eras (background only). Google News headlines from Backheeled, ESPN,
  The Guardian and The New York Times.
- Claims register: **354 claims** — `confirmed_fact` 54, `corroborated_reporting` 3,
  `single_source_reporting` 113, `background` 161, `unverified` 17, `opinion_analysis` 4,
  `allegation` 2; claims with independent corroboration 3; contradictory/differing evidence 0 in
  this sample. The corroborated claims are the shared USL statement (ESPN + Guardian) and the
  cross-publisher headline cluster on the closure.
- Script: title "New York Cosmos: The Rise, Fall, and Business Lessons of a Football Icon";
  structure `collapse-and-legacy` (different from the player film); **1,143 words**, estimated
  **7.62 minutes** at 150 wpm; 10 sections, 26 paragraphs (13 fact, 6 background, 7 analysis);
  45 claims cited from 10 sources; all numbers grounded. Full text: `script.txt`; provenance:
  `narrative.json`; report: `report.md`.
- Research gaps recorded: event date not stated explicitly in fetched sources; Google News links
  are headlines only; Wikipedia is background only.

Both packages are written through the same engine. No engine code names either topic.

---

## 7. Test results

New suite: `python deploy/football-editorial-tests.py` → **27 tests, 0 failures** (about 3.2 s,
no network LLM calls; a local loopback HTTP server is used for provider failure tests).

Coverage includes:

- Discovery and duplicate clustering/separation, URL dedupe, backlog schema, status preservation,
  event-date versus publication-date separation, trending gossip held not shortlisted,
  no hardcoded topic names in engine code.
- Source tiers; claim-to-source links; required claim fields; Wikipedia never verified; rumour
  headlines never verified; independent direct corroboration only (same publisher and Wikipedia do
  not corroborate); contradictory figure detection.
- Narrative validation rejects unknown claims, unverified claims in fact paragraphs,
  background-only "fact" paragraphs, missing claim IDs, unsupported numbers, missing roles, wrong
  hook/conclusion order, too-short scripts, Markdown leaks, generator metadata leaks (claim IDs,
  "Generated by … template mode"), forbidden phrases, and confirms generated packages pass and
  have complete provenance.
- Non-player topic support and different structure names; generated packages are real LLM output
  (`is_template_fallback: false`).
- LLM provider: 429 retry then success, 429 exhaustion, non-JSON body, 401 auth, missing token,
  no template provider, fail-closed narrative generation removes/writes no `narrative.json` or
  `script.txt`, token never appears in results/errors.

Existing regression suite: `python deploy/football-regression-tests.py` → **185 passed, 0 failed**
(old data files untouched).

---

## 8. GitHub Models test: local versus real Actions runner

Clearly distinguished:

| Test | Where | Result |
| --- | --- | --- |
| GitHub Models endpoint (`models.github.ai`, `openai/gpt-4o-mini`, `gh` token) | Local shell | **FAIL (expected fail-closed)**. The local network returned HTTP 200 with a plain-text body `OK\r\n`, not JSON. The provider rejected it as `invalid_response` and wrote no narrative. This local test does **not** prove the real GitHub Models API response because the environment intercepted the endpoint. Result file: `data/football/editorial/llm-smoke-github-models-local.json`. |
| Real LLM generation used for the two scripts | Local shell, operator-configured OpenAI-compatible endpoint `api.githubcopilot.com`, model `gpt-4.1`, existing `gh` login | **PASS**. Actual model responses (not mocked, not template) produced both validated scripts. Result file: `data/football/editorial/llm-smoke-local-real.json`. This is a local API test, not a GitHub Actions test, and it is not the `models.github.ai` endpoint. |
| GitHub Models inside a real GitHub Actions runner | GitHub Actions workflow `.github/workflows/footbaplays-editorial.yml` (`llm-smoke` job, `models: read`, `GITHUB_TOKEN`) | **NOT RUN**. Running it needs the workflow file on the remote repository, which requires a commit and push. The Milestone 2 boundary forbids commit/push without approval. |

To run the real Actions test after approval:

```
# after the allowlist is approved and committed/pushed to the working branch:
gh workflow run footbaplays-editorial.yml --ref deploy/phase-8.1-remote-batch
# optional one-story regeneration on GitHub Models:
gh workflow run footbaplays-editorial.yml --ref deploy/phase-8.1-remote-batch -f slug=new-york-cosmos-collapse -f max_attempts=4
# then inspect:
gh run view --log
# artifact: footbaplays-editorial-llm-smoke -> llm-smoke-github-models-runner.json
```

---

## 9. Remaining limitations (stated plainly)

1. **GitHub Models runner test is unverified** until the workflow is committed/pushed and
   dispatched with approval. The local sandbox intercepts `models.github.ai` and returns `OK`
   text, so the real GitHub Models API could not be tested locally. The local scripts were
   generated with a real GitHub-hosted Copilot model endpoint (`api.githubcopilot.com`,
   `gpt-4.1`), not with `models.github.ai`.
2. **Current Vinícius transfer claims are single-source headline leads.** Google News article
   links were not resolved to publisher pages (Google News rate-limited/redirected); the Vinícius
   research has 27 headline publishers but only historical full-text articles from Wikipedia
   references and UEFA/La Liga. The script attributes the speculation and flags it in provenance,
   but those leads are not independently corroborated.
3. **Event dates are often not stated** in fetched articles/headlines. They are recorded only when
   explicit; the packages report this gap.
4. **Corroboration and contradiction detection are text-similarity heuristics**, not human
   fact-checking. They are tested on synthetic cases; the two sample packages found zero
   contradictions.
5. **Full-text coverage is uneven.** Paywalled or JS-only sources (NYT, The Athletic, Telegraph,
   some Google News links) yield only headlines or partial text. Research gaps list this.
6. **Research packages are not publication-ready fact-checks** for legal or controversial
   subjects; the workflow keeps allegations/opinions/unverified items out of factual paragraphs
   and records them.
7. **Only Milestone 2** is built. The old storyboard generator, renderer, audio and publishing
   workflow remain unchanged and are still not fit for production; Milestones 3–10 are next.
8. No external human fact-check has been done. No video or audio was produced in this milestone.

---

## 10. Exact changed-file allowlist (uncommitted; no commit/push performed)

New / rebuilt files (all uncommitted):

```
.github/workflows/footbaplays-editorial.yml
deploy/football-editorial.py
deploy/football-editorial-tests.py
deploy/football_editorial/__init__.py
deploy/football_editorial/common.py
deploy/football_editorial/feeds.py
deploy/football_editorial/discovery.py
deploy/football_editorial/research.py
deploy/football_editorial/claims.py
deploy/football_editorial/llm.py
deploy/football_editorial/narrative.py
deploy/football_editorial/pipeline.py
deploy/football-research.py        (rebuilt wrapper; old template-era file replaced)
deploy/football-claims.py          (rebuilt wrapper; old Wikipedia-auto-verify file replaced)
deploy/football-narrative.py       (rebuilt wrapper; old Ollama/template file replaced)
data/football/editorial/backlog.json
data/football/editorial/llm-smoke-github-models-local.json
data/football/editorial/llm-smoke-local-real.json
data/football/editorial/stories/vinicius-junior-player/research.json
data/football/editorial/stories/vinicius-junior-player/research.md
data/football/editorial/stories/vinicius-junior-player/sources.json
data/football/editorial/stories/vinicius-junior-player/claims.json
data/football/editorial/stories/vinicius-junior-player/claims.md
data/football/editorial/stories/vinicius-junior-player/narrative.json
data/football/editorial/stories/vinicius-junior-player/script.txt
data/football/editorial/stories/vinicius-junior-player/report.md
data/football/editorial/stories/new-york-cosmos-collapse/research.json
data/football/editorial/stories/new-york-cosmos-collapse/research.md
data/football/editorial/stories/new-york-cosmos-collapse/sources.json
data/football/editorial/stories/new-york-cosmos-collapse/claims.json
data/football/editorial/stories/new-york-cosmos-collapse/claims.md
data/football/editorial/stories/new-york-cosmos-collapse/narrative.json
data/football/editorial/stories/new-york-cosmos-collapse/script.txt
data/football/editorial/stories/new-york-cosmos-collapse/report.md
docs/FOOTBALL-EDITORIAL-ENGINE.md
```

Unchanged: `apps/football-video/` (renderer), `config/channels/footbaplays.json`,
`.github/workflows/footbaplays-render.yml`, `services/`, other channels, old
`data/football/research/*` and `data/football/narrative/*` files, `deploy/football-storyboard.py`,
`deploy/football-validate.py`, `deploy/football-regression-tests.py`.

No commit, push, deploy, publish or full video render was done.
