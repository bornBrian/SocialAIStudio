# Social AI Studio — Intelligence service

The Phase 7.9 autonomous campaign intelligence layer. It runs locally, uses no
paid API and cannot publish.

## What it does

- **Research** — keyless public headlines through the existing trend adapters.
  Repeated recent evidence is `verified`, a few recent headlines are
  `emerging`, ideas with no evidence are `editorial`. Stale, commercial-report
  and irrelevant evidence is rejected with a reason.
- **Proposals** — each brand gets a campaign proposal with an objective, format,
  narrative structure, hook direction, footage requirement, music direction,
  caption/CTA and platform. Alternatives and reasons are stored.
- **Creative decisions** — proposal decisions and produced creative plans are
  recorded as deterministic, heuristic, evidence-derived or model-generated.
  This phase uses no generative model.
- **Learning** — measured analytics imports are grouped by brand, format,
  platform and variant. Patterns require at least three records. Every pattern
  is labelled as a correlation. Zero-data and low-data states suppress format
  winners instead of inventing them.
- **Runner** — enqueues real orchestrator campaigns, inspects the package and
  accepts or rejects it against a quality threshold. Failures retry within the
  saved limits; exhausted retries create an explicit recovery record.
- **Brand isolation** — each brand has its own research, proposals, decisions,
  runs, learning, experiments, production history and footage avoid-list.

## Safety

`humanReviewRequired` is always true and the API rejects an attempt to disable
it. Publishing and scheduling stay disabled in every response and record. A
review decision is an internal record, not a publication.

## Storage

`apps/dashboard/data/intelligence/` (gitignored):

```text
controls.json
brands/<brandId>/research.json
brands/<brandId>/opportunities.json
brands/<brandId>/proposals.json
brands/<brandId>/decisions.json
brands/<brandId>/runs.json
brands/<brandId>/learning.json
brands/<brandId>/experiments.json
brands/<brandId>/audit.json
brands/<brandId>/production/campaign-history.json
brands/<brandId>/production/creative-usage.json
brands/<brandId>/production/avoid-assets.json
```

## Tests

```bash
cd services/intelligence && npm test
cd ../../apps/dashboard && npm test
```
