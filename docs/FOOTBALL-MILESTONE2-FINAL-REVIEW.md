# FootbaPlays Milestone 2 — Final Editorial Acceptance Review

Date: 2026-12-24
Scope: review only. No commit, push, publish, render or story regeneration was done.
No Milestone 3–10 work was started.

## 1. Decision

**Milestone 2 is NOT ready for acceptance or the next stage.**

The discovery engine, claim provenance, fail-closed LLM design and automated tests are good
foundations. However:

- The Vinícius story is driven by a transfer-speculation premise supported only by Google News
  headlines. No full-text source from 2026 exists in its research package.
- The Cosmos story ignores the best full-text source in its own package (The Guardian,
  23 Dec 2026) because the prompt-selection code drops it. The story then relies on five
  headlines for the present-day event and adds unsupported causal sentences.
- `research.json` stores near-complete copies (94–100% of words) of every fetched article
  and Wikipedia page. This breaks the storage/copyright requirement.
- The real GitHub Actions runner test of GitHub Models has not run. The two sample scripts were
  generated with `api.githubcopilot.com / gpt-4.1` (local `gh` token), not with GitHub Models.

## 2. Scripts reviewed

Full files were read from start to end.

| Story | Script | Narrative JSON | Words | Model used |
| --- | --- | --- | --- | --- |
| A: Vinícius Júnior | `data/football/editorial/stories/vinicius-junior-player/script.txt` | `.../narrative.json` | 1,094 | `gpt-4.1` via `openai_compatible`, host `api.githubcopilot.com`, token source `gh_cli` |
| B: New York Cosmos | `data/football/editorial/stories/new-york-cosmos-collapse/script.txt` | `.../narrative.json` | 1,143 | `gpt-4.1` via `openai_compatible`, host `api.githubcopilot.com`, token source `gh_cli` |

Both JSON files pass schema and provenance validation (`verdict: pass`). That does not make
either script publication-ready.

## 3. Editorial assessment — Story A: Vinícius Júnior

Title: "Vinícius Júnior: Uncertainty at the Bernabéu"
Central question: "Why is Vinícius Júnior's Real Madrid future in doubt, and what does his
career reveal about modern football?"

### Strengths

- Strong hook: the 2022 Champions League final goal is concrete, verified by UEFA
  (`confirmed_fact`) and works well as spoken narration.
- The career background (Flamengo, 2017 transfer, 2022 final, 2024 awards) is clear and
  properly labelled as Wikipedia background.
- Some caveats are honest: "reports ... suggested", "speculation", "less substantiated".
- The prose reads naturally aloud. The problem is what it asserts, not basic fluency.

### Weaknesses (specific)

1. **The premise has no full-text support.** All 8 full-text sources are historical
   (2017–2023) or Wikipedia. All 39 sources from December 2026 are headline-only leads
   (S09–S47). The central question and the first three context paragraphs depend entirely on
   these headlines.
2. **Unsupported statements inside `fact` paragraphs:**
   - Paragraph index 4: "The uncertainty is amplified by the club's silence on his long-term
     role." No cited claim (C209, C210) says the club is silent. No claim in the register says
     this at all.
   - Paragraph index 3: "new signings and shifting tactics have contributed to a sense of
     instability." C191, C192 and C190 say nothing about new signings or tactics.
   - Paragraph index 10: "multiple news outlets reported that Arsenal were considering a move
     ... if three conditions were met." Only C185 (Football365 headline) mentions the three
     conditions. C209 is a transfer-roundup headline and C210 is about Antonio Nusa. "Multiple
     outlets" overstates this specific claim. "Manchester United's interest ... less
     substantiated" is not supported by the cited C209/C210 text.
   - Paragraph index 14: "Mourinho's rotation policy ... made even established stars
     vulnerable." C191/C192 only say he was benched and gave a transfer update.
   - Paragraph index 16: "the club's shifting priorities mean that even such players are not
     immune to speculation." This is inference in a `fact` paragraph.
3. **Background paragraph not supported by its cited claims:** index 9 says he "faced
   competition for starting places and periods of adaptation" and "won over both fans and
   coaches". C126 and C166 do not mention this.
4. **Analysis paragraphs are repetitive filler.** Paragraphs 17–24 are mostly claim-free and
   restate one idea: "modern football's volatility" (17), "precarious nature" (18), "open
   question" (19), "constant pressure" (20), hypothetical exit (21), "case study" (22),
   "football world will watch" (23), "fragility of status / shifting tides" (24).
   These are interchangeable lines that could fit any player.
5. **Weak fact / reporting / analysis separation.** Headline speculation is placed in `fact`
   paragraphs and only lightly marked with words such as "reports". Paragraph 17 even cites
   C191/C204 for "financial pressures", which neither claim mentions.
6. **Time anchors are vague.** "In December" has no year. "Now in doubt" is never tied to a
   dated verified event.

### Resolution of the Vinícius weakness (review item 2)

- **Additional reliable full-text reporting:** none exists in the package for the current
  transfer claims.
- **Decision:** reframe the story around established career developments (Flamengo to Real
  Madrid, 2022 final winner, 2022–2024 honours, big-game record), or pause the story until
  full-text reporting from reliable publishers verifies the December events.
- **Required central question change:** replace the "future in doubt" question. Do not use
  single-source transfer headlines as the premise. If December reports stay, they must be
  `attributed` or clearly framed as unverified speculation and must not drive the hook,
  question, or conclusion.
- Speculation must not be promoted to fact. The current script mostly avoids saying a
  transfer will happen, but it still builds the whole documentary on that speculation.

## 4. Editorial assessment — Story B: New York Cosmos

Title: "New York Cosmos: The Rise, Fall, and Business Lessons of a Football Icon"
Central question: "Why did the New York Cosmos cease operations for a third time? And what does
the club's rise and repeated collapse reveal about the business of American football in the
United States?"

### Strengths

- Clear hook and a sensible central question.
- The historical arc (1970s glory, Pelé, NASL collapse, indoor league failure, brand revival,
  2013 return, 2026 closure) gives the story a real shape.
- Many historical details are properly sourced to Wikipedia background, BBC, ESPN, mlssoccer
  and nycosmos.com.
- The Pelé "transfer coup of the century" line is properly hedged as a description.

### Critical finding: the best source was excluded from the prompt

The package contains **The Guardian, 23 December 2026, 845 words, full text** (S09,
`https://www.theguardian.com/football/2026/dec/23/new-york-cosmos-usl-cease-operations`).
Its claims C163–C186 include:

- third closure in half a century (C163);
- last-place inaugural season, few fans in Paterson (C172);
- lasted one season, then announced suspension (C164);
- missed payroll and cancelled open tryout (C166);
- ownership negotiating extra investment since late summer (C167);
- Giuseppe Rossi left by September (C174), Erik Stover resigned in October (C176),
  coach Davide Corti fired (C178);
- seven USL clubs will not field a men's team in 2027 (C165);
- Commisso died in January 2026 (C186, C332).

None of C163–C186 were sent to the LLM. `select_claims_for_prompt()` sorts non-headline
claims by status first and then by **oldest publication date**, and fills the
`single_source_reporting` quota with older BBC/ESPN/Guardian claims. The 2026 Guardian full
text is dropped. The narrative instead cites five Google News headlines for the closure.

### Weaknesses (specific)

1. **The present-day event is headline-only.** Hook, question, closure paragraph (index 15)
   and conclusion rely on Backheeled, ESPN, NYT, Guardian and Yahoo headlines. The Guardian
   article body that could answer "why" is not used.
2. **Unsupported sentences in `fact` paragraphs:**
   - Index 7: "These moves were intended to signal ambition and global appeal, but did not
     translate into long-term stability." C001/C002/C004/C013 only report the Cantona and Cobi
     Jones hirings. Neither intent nor outcome is in the claims.
   - Index 13: "The club's home opener in Brooklyn was seen as a fresh start, but the
     underlying financial pressures remained unresolved." C104/C105/C107 only report the move
     to MCU Park, the 1 April opener and the Hofstra ground.
   - Index 15: "multiple outlets reported that the Cosmos **would** cease operations". They
     reported it had already ceased / was ceasing. Tense is wrong; "In December" has no year.
   - Index 16: "business realities proved insurmountable" (interpretation in a `fact`
     paragraph); "the 'real magic'" is a shortened, tense-changed version of the quote "The
     real magic will be the players we develop right here in North Jersey".
   - Index 17: "Ownership instability played a significant role ... the transition was not
     enough to overcome structural financial weaknesses." C080/C081/C352 do not establish
     structural weaknesses.
   - Index 22: "affects ... supporters who have invested emotionally in the club's legacy."
     Not in C351/C354.
3. **Conclusion states a cause the evidence does not prove.** "ceased operations for a third
   time because ambition, history, and community could not overcome the hard limits of
   business reality." The package's own full-text reporting points to missed payroll,
   ownership/investment breakdown, one last-place season, low attendance and staff exits.
   The thematic cause is the model's thesis, not reported fact.
4. **Chronology and closure count are muddled.**
   - Index 10 says the post-2009 Cosmos "played parts of five seasons in lower-tier leagues
     before suspending operations"; index 12 then says "The club relaunched in 2013, playing
     in the new NASL". These describe the same revived club in two separate places.
   - "winning three titles between 2011 and 2017" merges "relaunched in 2013" with
     "played ... between 2011 and 2017" (C088). The sentence is confusing and the dates
     conflict in the listener's ear.
   - "third time" is never explained as a count (1985, 2021 mothball/suspension, 2026), and the
     earlier "suspending operations" makes the count less clear.
5. **Material omissions created by the prompt bug:** Rossi's September exit, Stover's October
   resignation, the coach's dismissal, Commisso's death in January 2026, the missed payroll
   detail and the 2027 USL withdrawals. The script calls Commisso "Fiorentina owner" without
   noting his death.
6. **Analysis is thin and generic.** Paragraphs 18–21 restate the facts and add statements
   that could apply to any lower-tier club ("nostalgia ... not enough", "limits of brand
   power", "precarious business"). They do not use the concrete 2026 evidence to explain the
   failure.
7. **Corroboration label is overstated.** "Seventh team to fold" appears only in the ESPN
   headline (C351); "third time" appears only in the NYT headline (C353) and the unused
   Guardian body. Both are labelled `corroborated_reporting` because matching compares word
   overlap, not the specific detail. Spelled-out numbers ("third", "seventh", "five", "three")
   are not checked by numeric grounding.

## 5. Exact unsupported or weakly supported claims

| Story | Location | Text | Problem |
| --- | --- | --- | --- |
| Vinícius | index 3, fact | "new signings and shifting tactics have contributed to a sense of instability" | Not in cited C191/C192/C190 |
| Vinícius | index 4, fact | "the club's silence on his long-term role" | No claim supports it |
| Vinícius | index 10, fact | "multiple outlets ... three conditions" / "Manchester United ... less substantiated" | Specifics rest on one headline or no cited claim |
| Vinícius | index 9, background | "competition for starting places and periods of adaptation ... won over fans and coaches" | Not in cited C126/C166 |
| Vinícius | index 14, fact | "rotation policy ... made even established stars vulnerable" | Generalisation not in C191/C192 |
| Vinícius | index 16, fact | "shifting priorities ... not immune to speculation" | Inference in fact paragraph |
| Vinícius | indices 17–24 | repeated volatility/precarity claims | Mostly claim-free filler |
| Cosmos | index 0, fact | "seventh team to fold" | Only ESPN headline states it; typed as corroborated |
| Cosmos | index 7, fact | "intended to signal ambition ... did not translate into long-term stability" | Not in C001/C002/C004/C013 |
| Cosmos | index 13, fact | "seen as a fresh start ... financial pressures remained unresolved" | Not in C104/C105/C107 |
| Cosmos | index 15, fact | "would cease operations"; "In December" | Wrong tense; no year |
| Cosmos | index 16, fact | "real magic" quote; "business realities proved insurmountable" | Quote altered; interpretation |
| Cosmos | index 17, fact | "significant role"; "structural financial weaknesses" | Not established by cited claims |
| Cosmos | index 22, fact | "supporters who have invested emotionally" | Not in cited C351/C354 |
| Cosmos | index 25, conclusion | "ceased ... because ambition, history, and community could not overcome ..." | Thematic cause, not established |

## 6. Source-quality assessment

### Vinícius package

- 47 sources: 8 full text (5 publishers: UEFA, La Liga, BBC, Sky, Marca), 39 headlines.
- All full text is historical (2017–2023) or Wikipedia.
- Current-event source list: 39 Google News headline leads from 27 publishers. Several are
  transfer-rumour aggregators or fan sites (Football365, talkSPORT, The Real Champs,
  Madrid Universal, Bulinews, dukagjini.com). No original document, club statement or
  full article.
- Numbers and history from UEFA, La Liga and Wikipedia are usable. The transfer premise is
  not adequately sourced.

### Cosmos package

- 17 sources: 12 full text, 6 publishers.
- Strong archive: The Guardian 2026 closure article, BBC 2025 relaunch article, Guardian 2005
  feature, ESPN 2016 move to Brooklyn, MLSsoccer 2011, three Wikipedia pages (1971–1985,
  2013–2020, 2026).
- Failures: Guardian 2026 full text was not sent to the model; headline URLs are Google News
  redirects, not publisher URLs; `published_date` is `null` for S05 BBC (raw 2025-07-11),
  S07 Guardian (raw 2005-06-10) and S06 ESPN (raw empty). ESPN's "3,775 last year" therefore
  has no usable date.
- Official full-text count includes two MLSsoccer.com news articles (2011) under
  `primary_official`; these are league news coverage, not primary records.

## 7. LLM provider and no-card review

### What is correct

- Primary provider: `github_models`, endpoint `https://models.github.ai/inference/chat/completions`,
  default model `openai/gpt-4o-mini` (GitHub Models, no card/key; uses GitHub token).
- `_resolve_token()` order: `FOOTBALL_LLM_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN`; workflow disables
  `gh` CLI with `FOOTBALL_LLM_ALLOW_GH_CLI: "0"` and passes `GITHUB_TOKEN: ${{ github.token }}`.
- Workflow permissions: `contents: read`, `models: read`. No secrets added.
- Fail-closed: no template provider exists. Missing token → `configuration`; 401/403 → `auth`;
  429 → `rate_limit` with Retry-After capped at 30 s; 5xx retried; non-JSON/empty → `invalid_response`.
- No token is logged. `narrative.json` records `token_source` and endpoint host only.
- `editorial-run` uses `--provider github_models`, then checks the script exists and that
  `is_template_fallback` is false and `quality.verdict == "pass"`.
- Existing tests cover 429, auth failure, non-JSON body, missing token and no template fallback.

### Problems and limits

- **Accepted stories did not use GitHub Models.** `narrative.json` for both stories records
  `provider: openai_compatible`, `endpoint_host: api.githubcopilot.com`, `model: gpt-4.1`,
  `token_source: gh_cli`. That endpoint must not be treated as the primary provider or as
  proof that GitHub Models works in Actions.
- **Local test of `models.github.ai` failed closed.** The local environment returned
  `HTTP 200`, `text/plain`, body `OK\r\n`; the provider recorded `invalid_response` after
  3 attempts (`llm-smoke-github-models-local.json`). This does not prove the real API is
  broken, and it does not prove it works.
- **Real Actions runner test is still pending.** It needs workflow commit/push and
  `workflow_dispatch` with approval. Until then, `models: read` with `github.token`,
  model availability (`openai/gpt-4o-mini`) and rate limits on a GitHub runner are unverified.
- Minor code issue: `_endpoint_url()` is applied after the first `_request_once()` call. A
  custom endpoint without `/chat/completions` fails on the first request. The default
  endpoint is already complete, so the workflow is not affected.
- Workflow actions (`checkout@v7`, `upload-artifact@v6`, `setup-python@v5`) are version tags,
  not commit SHA pins; availability can only be confirmed on the remote run.
- Local unit tests and the local Copilot end-to-end generation show the code paths work.
  They do not verify GitHub Models.

## 8. Storage and copyright review

### What is retained correctly

- `sources.json` has no excerpts. It keeps source ID, title, publisher, URL, author,
  published date/raw date, retrieval time, tier, fetch status, notes and licence note.
- `claims.json` keeps one evidence excerpt per claim (max 700 chars), source ID/URL/title,
  publisher, publication date, event date and verification status.
- `narrative.json` has a paragraph → claim → source provenance map.
- Wikipedia sources keep title, URL, revision timestamp, author label and a CC BY-SA 4.0 note.

### What fails the requirement

1. **`research.json` stores whole articles.** Every full-text source stores all paragraphs as
   `excerpts` (news `paras[:60]`, reference articles `paras[:50]`, Wikipedia `paras[:80]`).
   Measured coverage:
   - Vinícius: S01–S07 are 100% of article words; S08 Wikipedia is 93.7% (4,439 of 4,736 words).
   - Cosmos: S01–S09 are 100% of article words (including The Guardian 2026 closure article,
     845/845 words); S10–S12 Wikipedia are 96.5–98.0%.
   This is persistent storage of almost complete copied articles and Wikipedia pages. It
   violates "Full copied articles are not committed into the repository" and "keep temporary
   fetched content out of persistent repository files".
2. **Licence notes are invented boilerplate, not real permissions.** Every news article gets
   "Quoted briefly with attribution for research and fact-checking." The stored text is not
   brief. "Official public record, quoted with attribution." is applied to league/club news
   pages. The Wikipedia CC BY-SA 4.0 note is plausible, but storing nearly the whole extract
   still carries attribution and share-alike obligations.
3. **Some publication dates are missing** (Cosmos S05, S06, S07). Provenance is therefore
   incomplete for claims used in the script.
4. **Headline URLs are Google News redirect URLs**, not publisher article URLs. Publisher is
   inferred from the title suffix. Provenance is weaker than the report implies.
5. **`claims.json` contains 217/354 one-sentence claims and excerpts**, including 161
   Wikipedia background claims in the Cosmos package. This reconstructs large parts of the
   source corpus. It should be trimmed to the claims actually needed, with short quotes only.
6. **Research gaps text is generic boilerplate** and identical in both packages ("The event
   date is not stated explicitly..."), even when the Guardian article says "announced on
   Wednesday" and carries a 23 Dec 2026 publication date.

Required fix: store metadata plus one short quote (for example ≤25–30 words or one sentence)
per claim; cap source excerpts to a few sentences; do not store full article text in
`research.json`; use a temporary cache outside the repository; write licence/terms only when
known, otherwise say "not established"; fix date parsing and resolve publisher URLs.

## 9. Test results (run during this review)

- `python deploy/football-editorial-tests.py`: **27 passed, 0 failed**.
- `python deploy/football-regression-tests.py`: **185 passed, 0 failed**.
- Tests do not cover: excerpt size limits, prompt selection of recent full-text claims,
  spelled-out number grounding, headline-only claims as `fact` bases, or corroboration of
  specific details. These gaps allowed the defects above to pass.

## 10. Acceptance criteria check

| # | Criterion | Status |
| --- | --- | --- |
| 1 | Discovery works without a supplied topic | Pass — 475 auto-discovered stories; Cosmos found automatically |
| 2 | Both story types researched and narrated | Pass mechanically — player and non-player packages exist |
| 3 | Narratives are coherent and evidence-grounded | **Fail** — headline-driven Vinícius premise; unsupported Cosmos sentences; filler analysis |
| 4 | Unsupported speculation does not drive the documentary | **Fail** — Vinícius central question and context are speculation-driven |
| 5 | Provider failures never produce template narratives | Pass — no template provider; failure tests pass |
| 6 | Real remote LLM path verified | **Fail** — Actions run of GitHub Models not done; samples used Copilot endpoint |
| 7 | Persistent research records safe and appropriately sourced | **Fail** — near-full article copies; boilerplate licences; missing dates |

## 11. Changes required before acceptance

1. **Vinícius:** change the central question and framing to established career facts, or wait
   for full-text verification. Remove unsupported lines ("silence", "new signings and shifting
   tactics", "rotation policy..."). Make any December reporting `attributed` or remove it.
   Cut repeated claim-free analysis paragraphs.
2. **Cosmos:** fix claim selection so recent full-text claims enter the prompt. Rebuild the
   closure, context, evidence and analysis sections from The Guardian 2026 article and the
   full claim set. Correct the chronology and closure count. Remove unsupported sentences.
   Replace the generic conclusion with causes supported by reporting.
3. **Engine:** headline-only claims must not satisfy a `fact` paragraph; require at least one
   full-text claim or use `attributed`. Verify specific figures and spelled-out numbers in
   corroboration and numeric grounding. Fix `select_claims_for_prompt()` recency priority.
   Cap excerpts. Fix date parsing. Add tests for all of the above.
4. **Storage cleanup:** rewrite research files to metadata plus short quotes only; clean
   licence notes; resolve headline URLs or mark them unresolvable.
5. **Remote provider check:** commit/push only the approved allowlist, run the workflow with
   approval, verify `llm-smoke` and artifact, then regenerate both stories with
   `github_models` and review them again.

## 12. Changed files and diff stat

This review added only one document (uncommitted):

```
docs/FOOTBALL-MILESTONE2-FINAL-REVIEW.md
```

No code, workflow, data, renderer or other channel file was changed during the review.
Temporary audit scripts were deleted.

`git diff --stat` (tracked files; these 10 modifications are unrelated to this review and
were already present):

```
 .gitignore                               |   9 ++
 apps/dashboard/server/brands.mjs         |   1 +
 apps/renderer/src/Root.tsx               |   3 +-
 apps/renderer/src/lib/audio-plan.mjs     |   6 +-
 apps/renderer/src/lib/engagement-cta.mjs |  17 +++-
 apps/renderer/src/render-video.mjs       | 134 ++++++++++++++++++++++-----
 config/autopilot.json                    | 161 ++++++++++++++++++++++++++-----
 config/brands/brand.schema.json          |   1 +
 config/brands/clearskin-ai.json          |   5 +-
 docs/SHORTFORM-PLAYBOOK.md               |  29 ++++++
 10 files changed, 311 insertions(+), 55 deletions(-)
```

Exact Milestone 2 allowlist (all still untracked; unchanged from
`docs/FOOTBALL-EDITORIAL-ENGINE.md`, plus this review document):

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
deploy/football-research.py
deploy/football-claims.py
deploy/football-narrative.py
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
docs/FOOTBALL-REBUILD-AUDIT.md
docs/FOOTBALL-MILESTONE2-FINAL-REVIEW.md
```

Untracked allowlist files do not appear in `git diff --stat` until staged; nothing was
staged. Also present but not part of this allowlist: unrelated modified and untracked repo
files (renderer, other channels, old Football files). Do not commit them.

## 13. Limits of this review

- I did not use live web access to independently verify December 2026 events; the review
  judges the story packages against the evidence and provenance they contain.
- I did not run a video render, publish, commit, push, or execute the GitHub Actions workflow.
- I did not edit the scripts or research packages; all fixes are recommendations for the
  next step.
