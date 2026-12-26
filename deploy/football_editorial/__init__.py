"""FootbaPlays editorial intelligence engine (Milestone 2).

Modules:
- common: paths, dates, hashing, HTTP with backoff, text helpers
- feeds: RSS/Atom, Google News RSS, Wikipedia API, article text extraction
- discovery: independent story discovery, scoring, dedupe, persistent backlog
- research: source inventory with tiers, dates and excerpts
- claims: claim register, classification, corroboration, contradictions
- llm: real LLM providers (GitHub Models first), fail-closed handling
- narrative: structured documentary script with provenance and validation
- pipeline: orchestration CLI
"""

__version__ = "2.0.0"
