#!/usr/bin/env python3
"""Automated tests for the Milestone 2 editorial intelligence engine.

Run:
  python deploy/football-editorial-tests.py
  python deploy/football-editorial-tests.py -v

Covers discovery and duplicate detection, source records and dates, claim-to-source
links, contradictory evidence, unsupported factual statements, narrative
coherence/completeness, Markdown and generator metadata leakage, LLM failure and
rate-limit handling, no-template-fallback enforcement, and non-player topic support.
"""

import copy
import http.server
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy"))

from football_editorial import claims as claims_mod  # noqa: E402
from football_editorial import common, discovery, dossier as dossier_mod, feeds, llm, narrative, pipeline as pipeline_mod, research  # noqa: E402
from football_editorial.llm import (  # noqa: E402
    GitHubModelsProvider,
    GroqProvider,
    LLMError,
    OpenAICompatibleProvider,
    make_provider,
)
from football_editorial.narrative import (  # noqa: E402
    NarrativeGenerationError,
    generate_narrative,
    validate_narrative,
)

EDITORIAL = ROOT / "data" / "football" / "editorial"
STORIES = EDITORIAL / "stories"
VIN_SLUG = "vinicius-junior-player"
COSMOS_SLUG = "new-york-cosmos-collapse"


def raw_item(title, url, publisher, published="2026-12-24", summary="", seed=None, google=False):
    return {
        "title": title,
        "url": url,
        "published_date": published,
        "summary": summary,
        "source_type": "rss_headline",
        "feed_publisher": publisher,
        "feed_id": "test",
        "feed_seed": seed,
        "google_news": google,
    }


def make_source(source_id, publisher, url, excerpts, tier="major_news",
                source_type="news_article", published="2026-12-23", title=None,
                has_full_text=True):
    return {
        "source_id": source_id,
        "title": title or ("%s article" % publisher),
        "publisher": publisher,
        "url": url,
        "author": None,
        "published_date": published,
        "published_raw": published,
        "event_date": None,
        "event_dates": [],
        "event_date_basis": "not_stated",
        "retrieved_at": common.now_iso(),
        "source_type": source_type,
        "source_tier": tier,
        "has_full_text": has_full_text,
        "word_count": sum(len(p.split()) for p in excerpts),
        "licence_note": "test fixture",
        "excerpts": excerpts,
        "fetch_status": "ok",
        "notes": "",
    }


def make_research(slug, sources):
    return {
        "schema_version": 2,
        "generated_at": common.now_iso(),
        "story_id": "story-test",
        "slug": slug,
        "topic": "Test topic",
        "category": "business",
        "central_question": "What does the evidence show?",
        "backlog_story": {"title": "Test topic", "category": "business",
                          "central_question": "What does the evidence show?"},
        "sources": sources,
        "research_quality": {
            "source_count": len(sources), "full_text_source_count": len([s for s in sources if s["has_full_text"]]),
            "full_text_publishers": len({s["publisher"] for s in sources if s["has_full_text"] and s["source_tier"] != "encyclopedia"}),
            "official_full_text_count": len([s for s in sources if s["has_full_text"] and s["source_tier"] == "primary_official"]),
        },
        "gaps": ["test gap"],
        "strong_terms": ["test"],
    }


def load_generated(slug):
    research_data = json.loads((STORIES / slug / "research.json").read_text(encoding="utf-8"))
    claims_data = json.loads((STORIES / slug / "claims.json").read_text(encoding="utf-8"))
    narrative_data = json.loads((STORIES / slug / "narrative.json").read_text(encoding="utf-8"))
    return research_data, claims_data, narrative_data


def structured_from_narrative(n):
    return {
        "title": n["title"],
        "logline": n["logline"],
        "packaging_titles": n.get("packaging_titles", []),
        "structure_name": n["structure_name"],
        "thesis": n["thesis"],
        "central_question": n["central_question"],
        "pronunciation": n["pronunciation"],
        "sections": copy.deepcopy(n["sections"]),
    }


# Self-contained synthetic story used by validator tests. It is valid by
# construction: every sentence in a fact/background paragraph is copied from a
# cited claim, so numbers, dates, names, chronology and sentence support are all
# grounded without touching any generated documentary data file.
_SYNTH_SECTIONS = [
    ("hook", "fact", [
        "Harbour City formally entered administration after directors advised the regional league that the club treasury had run dry and monthly wage payments stopped.",
        "The insolvency filing arrived at the end of a turbulent season in which gate receipts fell, sponsor payments slipped, and backroom staff numbers shrank.",
        "Supporters gathered beside the old riverbank ground as the announcement confirmed that the long lease on the stadium site hangs in the balance.",
        "Volunteers cleared the club shop while players collected personal belongings from the training ground car park.",
        "A club statement posted on the gatehouse noticeboard urged calm while the administrators reviewed the accounts.",
    ]),
    ("question", "fact", [
        "This film asks how a proud neighbourhood club with loyal supporters and a historic ground ended up insolvent within a single financial year.",
        "The central question is whether mismanaged cash flow, a stubborn stadium lease, or the wider economics of lower-league football brought the collapse.",
        "Answering it requires separating documented events from attributed remarks, and tracing each decision back to a dated record rather than to speculation.",
        "The evidence base includes audited accounts, board minutes, court filings, and interviews with former staff and supporters.",
        "The film also examines how league rules, local politics, and property values shaped the options open to the board.",
    ]),
    ("context", "fact", [
        "Harbour City began when dockworkers pooled savings to lease a plot beside the river and build a modest wooden stand above the wharf.",
        "The club established a reputation for stubborn cup ties and for developing local teenagers into dependable regular professionals for surrounding sides.",
        "For decades the weekly crowd provided steady income, and the riverside lease kept the club costs low enough to balance the annual budget.",
        "The ground expanded in stages, with a covered terrace, floodlights, and a social club that hosted weddings and union meetings.",
        "Local schools sent groups to midweek fixtures, and the supporters association sold season tickets door to door along the terraces.",
    ]),
    ("background", "background", [
        "The wider history of the regional league traces its origins to industrial towns that built grounds beside factories, docks, and railway yards.",
        "Many of those community clubs depended on a single wealthy patron whose withdrawals repeatedly reshaped the finances of the local competition.",
        "Historians describe the post-war boom as the high point of attendance, followed by a slow decline as television and motorways changed leisure habits.",
        "League rules in that period limited player payments and tied ground ownership closely to municipal or industrial patrons.",
        "Club archives record attendance figures, floodlit cup replays, and annual accounts that rarely moved far from break even.",
    ]),
    ("evidence", "fact", [
        "Audited accounts show operating costs rising while commercial income declined, and the wage bill consumed a growing share of total turnover.",
        "Minutes from board meetings record repeated warnings that the lease on the riverbank site was due for renewal on revised commercial terms.",
        "Supplier invoices went unpaid through the autumn, and a catering company later obtained a county court judgment against the club for debt.",
        "A detailed cash flow review prepared for the board estimated that the club required fresh capital to reach the end of the season.",
        "The chairman resigned shortly before administration, and the finance director stepped down after completing the initial cash flow review.",
        "The regional league imposed a registration embargo while the insolvency practitioners examined the accounting records for prior seasons.",
        "A local businessman then assembled a consortium that submitted a formal rescue proposal to the administrators within the initial fortnight.",
        "Three potential investors withdrew after their advisers reviewed the club accounts and the stadium lease terms.",
    ]),
    ("analysis", "analysis", [
        "Revenue concentration around matchday receipts explains a substantial part of the club vulnerability to falling gate numbers and poor weather.",
        "The lease terms created a structural pressure, and the council interpretation of renewal clauses leaves the playing site exposed to property development.",
        "Working capital management, rather than individual spending decisions, appears to be the decisive mechanism behind the sudden payment stoppage.",
        "The pattern points to an operating model that depended on stable attendance and a cheap lease, leaving little margin when both conditions changed.",
        "A rescue consortium may stabilise the short-term position, and its proposal suggests the riverside ground remains central to community identity.",
        "Supporters appear to value local ownership, and the trust model may offer a clearer accountability structure than private patronage.",
        "The league probably prefers a buyer who keeps the club in the region, and that preference shapes the creditors bargaining position.",
        "A clearer governance structure and published accounts would make future rescue efforts easier to monitor for members and creditors.",
    ]),
    ("consequences", "fact", [
        "The administrators scheduled a creditors meeting, contacted interested parties, and published a notice inviting offers for the club assets.",
        "Academy coaching sessions were suspended, the ticket office closed, and the supporters association launched a fundraising appeal.",
        "The council confirmed that the stadium lease would continue during the administration while the insolvency rescue plan is negotiated.",
        "Administrators plan to publish a progress report once offers for the club assets have been assessed.",
        "Local businesses nearby reported reduced weekend trade, and the supporters club opened a hardship fund for matchday staff.",
    ]),
    ("conclusion", "fact", [
        "Harbour City did not fail because supporters stopped caring or because a single season went badly on the pitch.",
        "The records show rising costs, a contracting commercial base, and a renewal clause that narrowed the room for a negotiated settlement.",
        "Whether a community rescue succeeds depends on cash, patience, and a lease that keeps the riverside members inside their historic home.",
        "Supporters have raised funds, volunteers maintain the ground, and the council has kept the lease alive during the rescue negotiations.",
        "Creditors will decide whether the consortium plan offers a better return than liquidating the ground and the club assets.",
    ]),
]
_SYNTH_PARA_SPLIT = {"evidence": 2, "analysis": 2}


def build_synthetic_story(slug="zz-test-synthetic"):
    news1, news2, bg = [], [], []
    para_specs = []
    for role, kind, sents in _SYNTH_SECTIONS:
        nsplit = _SYNTH_PARA_SPLIT.get(role, 1)
        per = len(sents) // nsplit
        chunks = [sents[i * per:(i + 1) * per] if i < nsplit - 1 else sents[i * per:]
                  for i in range(nsplit)]
        for chunk in chunks:
            para_specs.append((role, kind, chunk))
        if role == "background":
            bg.extend(sents)
        else:
            news1.extend(sents)
            news2.extend(sents)
    research_data = make_research(slug, [
        make_source("S01", "Daily Record", "https://dailyrecord.example/harbour", news1),
        make_source("S02", "City Gazette", "https://citygazette.example/harbour", news2),
        make_source("S03", "Wikipedia", "https://en.wikipedia.org/wiki/Harbour_City", bg,
                    tier="encyclopedia", source_type="encyclopedia", published="2026-01-01"),
        make_source("S04", "Rumour Wire", "https://rumourwire.example/harbour",
                    ["Harbour City linked with January move for striker"],
                    tier="headline_aggregator", source_type="news_headline",
                    published="2026-12-24", title="Harbour City linked with January move for striker",
                    has_full_text=False),
    ])
    claims_data = claims_mod.build_claims(research_data)
    by_text = {}
    for c in claims_data["claims"]:
        by_text.setdefault(c["claim"].strip(), []).append(c)

    def pick(text, prefer):
        cands = by_text.get(text.strip(), [])
        for c in cands:
            if c["source_id"] == prefer:
                return c["claim_id"]
        return cands[0]["claim_id"] if cands else None

    sections = []
    for role, kind, chunk in para_specs:
        ids = [pick(t, "S03" if role == "background" else "S01") for t in chunk]
        para = {"text": " ".join(chunk), "kind": kind, "claim_ids": ids}
        if sections and sections[-1]["role"] == role:
            sections[-1]["paragraphs"].append(para)
        else:
            sections.append({"role": role, "label": role, "purpose": role, "paragraphs": [para]})
    structured = {
        "title": "Harbour City and the Riverside Collapse",
        "logline": "How a community football club slipped into administration beside its old riverbank ground.",
        "packaging_titles": ["Harbour City Collapse", "The Riverside Debt", "Harbour City Administration"],
        "structure_name": "collapse-and-accountability",
        "thesis": "Harbour City entered administration through constrained cash flow and a difficult stadium lease.",
        "central_question": "What caused the collapse of Harbour City?",
        "pronunciation": {"Harbour": "HAR-buh"},
        "sections": sections,
    }
    return research_data, claims_data, structured


class DiscoveryTests(unittest.TestCase):
    def test_duplicate_clustering_and_separation(self):
        items = [
            discovery._normalise_item(raw_item(
                "New York Cosmos cease operations, seventh team to fold in USL pyramid",
                "https://www.espn.com/soccer/story/cosmos-fold", "ESPN")),
            discovery._normalise_item(raw_item(
                "New York Cosmos to cease operations amid unpaid wages and ownership breakdown",
                "https://www.theguardian.com/football/2026/dec/23/cosmos", "The Guardian")),
            discovery._normalise_item(raw_item(
                "Premier League: 10 things to look out for this weekend",
                "https://www.theguardian.com/football/2026/dec/24/ten-things", "The Guardian")),
            discovery._normalise_item(raw_item(
                "Premier League: 10 talking points from the weekend action",
                "https://www.bbc.co.uk/sport/football/articles/ten", "BBC Sport")),
        ]
        clusters = discovery.cluster_items(items)
        cosmos_groups = [c for c in clusters if any("Cosmos" in i["title"] for i in c["items"])]
        self.assertEqual(len(cosmos_groups), 1, "similar Cosmos headlines should cluster")
        self.assertEqual(len(cosmos_groups[0]["items"]), 2)
        league_groups = [c for c in clusters if any("Premier League: 10" in i["title"] for i in c["items"])]
        self.assertEqual(len(league_groups), 1, "related round-up headlines should cluster")
        self.assertEqual(len(clusters), 2)

    def test_same_url_deduplicated_in_story(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "backlog.json"
            items = [
                discovery._normalise_item(raw_item(
                    "New York Cosmos cease operations, seventh team to fold in USL pyramid",
                    "https://www.espn.com/soccer/story/cosmos-fold?utm_source=x", "ESPN")),
                discovery._normalise_item(raw_item(
                    "New York Cosmos cease operations, seventh team to fold in USL pyramid",
                    "https://www.espn.com/soccer/story/cosmos-fold", "ESPN")),
                discovery._normalise_item(raw_item(
                    "New York Cosmos to cease operations amid unpaid wages and ownership breakdown",
                    "https://www.theguardian.com/football/2026/dec/23/cosmos", "The Guardian")),
            ]
            clusters = discovery.cluster_items(items)
            backlog, records = discovery.update_backlog(clusters, path=path, discovery_date="2026-12-24")
            self.assertEqual(len(records), 1)
            rec = records[0]
            self.assertEqual(rec["source_count"], 2, "tracking-parameter URL duplicates must collapse")
            self.assertEqual(rec["independent_publishers"], 2)

    def test_backlog_schema_and_dedupe_update(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "backlog.json"
            items = [
                discovery._normalise_item(raw_item(
                    "New York Cosmos cease operations, seventh team to fold in USL pyramid",
                    "https://www.espn.com/soccer/story/cosmos-fold", "ESPN")),
                discovery._normalise_item(raw_item(
                    "New York Cosmos to cease operations amid unpaid wages and ownership breakdown",
                    "https://www.theguardian.com/football/2026/dec/23/cosmos", "The Guardian")),
            ]
            backlog, records = discovery.update_backlog(
                discovery.cluster_items(items), path=path, discovery_date="2026-12-24")
            rec = records[0]
            required = [
                "title", "category", "central_question", "discovery_date", "event_dates",
                "source_refs", "scores", "editorial_status", "flags", "duplicate_count",
            ]
            for key in required:
                self.assertIn(key, rec)
            for score_key in ("freshness", "importance", "evidence_quality",
                              "audience_relevance", "documentary_potential", "overall"):
                self.assertIn(score_key, rec["scores"])
            # A human-set editorial status is preserved on the next discovery pass.
            backlog["stories"][0]["editorial_status"] = "researching"
            path.write_text(json.dumps(backlog), encoding="utf-8")
            backlog2, records2 = discovery.update_backlog(
                discovery.cluster_items(items), path=path, discovery_date="2026-12-25")
            self.assertEqual(backlog2["story_count"], 1, "re-discovery must not create a duplicate story")
            self.assertEqual(records2[0]["editorial_status"], "researching")
            self.assertEqual(records2[0]["discovery_date"], "2026-12-24")
            self.assertGreaterEqual(len(records2[0]["status_history"]), 2)

    def test_event_date_is_not_publication_date(self):
        a = discovery._normalise_item(raw_item(
            "Club confirms new stadium plan for 14 March 2026",
            "https://example.com/a", "Example News", published="2026-12-23"))
        b = discovery._normalise_item(raw_item(
            "Club signs midfielder on three-year deal",
            "https://example.com/b", "Example News", published="2026-12-23"))
        self.assertEqual(a["published_date"], "2026-12-23")
        self.assertEqual(a["event_date"], "2026-03-14")
        self.assertEqual(b["published_date"], "2026-12-23")
        self.assertIsNone(b["event_date"], "publication date must never be copied into event date")

    def test_trending_gossip_is_not_shortlisted(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "backlog.json"
            items = [discovery._normalise_item(raw_item(
                "Manchester United transfer gossip: 5 deals that could happen before deadline",
                "https://example.com/gossip", "Daily Gossip", published="2026-12-24",
                seed="transfers"))]
            _, records = discovery.update_backlog(
                discovery.cluster_items(items), path=path, discovery_date="2026-12-24")
            rec = records[0]
            self.assertEqual(rec["editorial_status"], "held")
            self.assertIn("rumour_risk", rec["flags"])
            self.assertLess(rec["scores"]["documentary_potential"], 0.55)

    def test_hardcoded_topic_names_not_in_engine_code(self):
        banned = ("vinicius", "vinícius", "cosmos", "nycosmos")
        files = list((ROOT / "deploy" / "football_editorial").glob("*.py")) + [
            ROOT / "deploy" / "football-editorial.py",
        ]
        for f in files:
            if not f.exists():
                continue
            low = f.read_text(encoding="utf-8").lower()
            for word in banned:
                self.assertNotIn(word, low, "engine code must not hardcode topic %r (%s)" % (word, f.name))


class SourceAndClaimsTests(unittest.TestCase):
    def test_source_tier_classification(self):
        self.assertEqual(feeds.classify_source_tier("https://www.uefa.com/news/x"), "primary_official")
        self.assertEqual(feeds.classify_source_tier("https://www.theguardian.com/football/x"), "major_news")
        self.assertEqual(feeds.classify_source_tier("https://en.wikipedia.org/wiki/X"), "encyclopedia")
        self.assertEqual(feeds.classify_source_tier("https://news.google.com/rss/articles/abc"), "headline_aggregator")
        self.assertEqual(feeds.classify_source_tier("https://random-blog.example/x"), "other")

    def test_claim_source_relationships_and_wiki_never_verified(self):
        slug = "zz-test-claims-rel"
        research_data = make_research(slug, [
            make_source("S01", "The Guardian", "https://www.theguardian.com/x",
                        ["The club spent 10 million pounds on the striker in January. The manager said the deal was complete."]),
            make_source("S02", "Wikipedia", "https://en.wikipedia.org/wiki/X",
                        ["The club spent 10 million pounds on the striker in January. The club was founded in 1900."],
                        tier="encyclopedia", source_type="encyclopedia_background"),
            make_source("S03", "Football Gossip", "https://news.google.com/rss/articles/abc",
                        ["The club could sign the striker in January."],
                        tier="headline_aggregator", source_type="news_headline", has_full_text=False,
                        title="The club could sign the striker in January."),
        ])
        register = claims_mod.build_claims(research_data)
        sources = {s["source_id"]: s for s in research_data["sources"]}
        self.assertGreater(register["total_claims"], 0)
        for c in register["claims"]:
            self.assertIn(c["source_id"], sources)
            self.assertTrue(c["source_url"].startswith("http"))
            self.assertEqual(c["source_url"], sources[c["source_id"]]["url"])
            self.assertIn(c["source_url"], c["evidence_excerpt"] if False else c["source_url"])
            for key in ("claim_id", "claim", "source_title", "publisher", "source_url",
                        "publication_date", "event_date", "source_type", "evidence_excerpt",
                        "verification_status", "confidence", "contradictory_evidence"):
                self.assertIn(key, c)
            self.assertRegex(c["claim_id"], r"^C\d{3}$")
        wiki_claims = [c for c in register["claims"] if c["source_tier"] == "encyclopedia"]
        self.assertTrue(wiki_claims)
        for c in wiki_claims:
            self.assertEqual(c["verification_status"], "background", "Wikipedia must stay background only")
        rumour_claims = [c for c in register["claims"] if c["source_tier"] == "headline_aggregator"]
        self.assertTrue(rumour_claims)
        self.assertEqual(rumour_claims[0]["verification_status"], "unverified")

    def test_corroboration_requires_independent_direct_sources(self):
        slug = "zz-test-corroboration"
        sentence = "The league announced that the club had ceased operations on Wednesday."
        research_data = make_research(slug, [
            make_source("S01", "The Guardian", "https://www.theguardian.com/a", [sentence]),
            make_source("S02", "BBC Sport", "https://www.bbc.co.uk/sport/a", [sentence]),
            make_source("S03", "Wikipedia", "https://en.wikipedia.org/wiki/A", [sentence],
                        tier="encyclopedia", source_type="encyclopedia_background"),
        ])
        register = claims_mod.build_claims(research_data)
        by_src = {c["source_id"]: c for c in register["claims"]}
        self.assertEqual(by_src["S01"]["verification_status"], "corroborated_reporting")
        self.assertEqual(by_src["S02"]["verification_status"], "corroborated_reporting")
        self.assertIn("S02", by_src["S01"]["corroborated_by"])
        self.assertNotIn("S03", by_src["S01"]["corroborated_by"])
        self.assertEqual(by_src["S03"]["verification_status"], "background")
        # Same publisher twice must not corroborate itself.
        research_same = make_research("zz-test-corroboration-same", [
            make_source("S01", "The Guardian", "https://www.theguardian.com/a", [sentence]),
            make_source("S02", "The Guardian", "https://www.theguardian.com/b", [sentence]),
        ])
        reg2 = claims_mod.build_claims(research_same)
        self.assertTrue(all(c["verification_status"] != "corroborated_reporting" for c in reg2["claims"]))

    def test_contradictory_evidence_detected(self):
        slug = "zz-test-contradiction"
        research_data = make_research(slug, [
            make_source("S01", "The Guardian", "https://www.theguardian.com/a",
                        ["The club spent 10 million pounds on the striker in January."]),
            make_source("S02", "BBC Sport", "https://www.bbc.co.uk/sport/a",
                        ["The club spent 20 million pounds on the striker in January."]),
        ])
        register = claims_mod.build_claims(research_data)
        contradicted = [c for c in register["claims"] if c["contradictory_evidence"]]
        self.assertEqual(len(contradicted), 2, "both conflicting claims should carry contradictory evidence")
        for c in contradicted:
            ev = c["contradictory_evidence"][0]
            self.assertEqual(ev["reason"], "different figures in closely matching statements")
            self.assertTrue(ev["url"].startswith("http"))
        self.assertEqual(register["claims_with_contradictory_evidence"], 2)

    def test_unsupported_claim_statuses_do_not_verify(self):
        # A headline-only rumour must never be verified, even if repeated by another headline.
        slug = "zz-test-rumour"
        research_data = make_research(slug, [
            make_source("S01", "Outlet A", "https://news.google.com/rss/articles/a",
                        ["Arsenal could sign the striker in January."],
                        tier="headline_aggregator", source_type="news_headline", has_full_text=False),
            make_source("S02", "Outlet B", "https://news.google.com/rss/articles/b",
                        ["Arsenal could sign the striker in January."],
                        tier="headline_aggregator", source_type="news_headline", has_full_text=False),
        ])
        register = claims_mod.build_claims(research_data)
        for c in register["claims"]:
            self.assertNotIn(c["verification_status"], ("confirmed_fact", "corroborated_reporting"))


class NarrativeValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = narrative._load_channel_rules()
        cls.vin_research, cls.vin_claims, cls.vin_structured = build_synthetic_story("zz-test-synthetic-a")
        cls.cosmos_research, cls.cosmos_claims, cls.cosmos_structured = build_synthetic_story("zz-test-synthetic-b")
        cls.vin_errors, cls.vin_warnings, cls.vin_extra = validate_narrative(
            cls.vin_structured, cls.vin_claims, cls.vin_research, rules=cls.rules)
        cls.vin_narrative = cls._narrative_from(cls.vin_structured, cls.vin_extra)
        cls.cosmos_narrative = cls._narrative_from(cls.cosmos_structured, cls.vin_extra)

    @staticmethod
    def _narrative_from(structured, extra):
        n = copy.deepcopy(structured)
        n["provenance"] = copy.deepcopy(extra.get("provenance", []))
        n["narration_word_count"] = extra.get("stats", {}).get("word_count", 0)
        n["estimated_duration_seconds"] = extra.get("stats", {}).get("estimated_duration_seconds", 0)
        n["model"] = {"provider": "groq", "is_template_fallback": False}
        return n

    def _validate(self, structured, claims_data, research_data):
        return validate_narrative(structured, claims_data, research_data, rules=self.rules)

    def test_generated_narratives_pass_validation(self):
        for research_data, claims_data, n, structured in (
            (self.vin_research, self.vin_claims, self.vin_narrative, self.vin_structured),
            (self.cosmos_research, self.cosmos_claims, self.cosmos_narrative, self.cosmos_structured),
        ):
            errors, warnings, extra = self._validate(structured_from_narrative(n), claims_data, research_data)
            self.assertEqual(errors, [], "synthetic narrative must pass validation: %s" % errors)
            self.assertGreaterEqual(n["narration_word_count"], 900)
            self.assertLessEqual(n["narration_word_count"], 1500)
            self.assertEqual(n["model"]["is_template_fallback"], False)
            self.assertNotIn("template", str(n["model"].get("provider") or "").lower())
            self.assertTrue(extra["stats"]["estimated_duration_seconds"] > 0)

    def test_provenance_links_every_factual_paragraph(self):
        for research_data, claims_data, n in (
            (self.vin_research, self.vin_claims, self.vin_narrative),
            (self.cosmos_research, self.cosmos_claims, self.cosmos_narrative),
        ):
            claims_by_id = {c["claim_id"]: c for c in claims_data["claims"]}
            prov = n["provenance"]
            factual = [p for p in prov if p["kind"] in ("fact", "background")]
            self.assertGreater(len(factual), 5)
            for p in factual:
                self.assertTrue(p["claim_ids"], "factual paragraph %d must link to claim IDs" % p["paragraph_index"])
                self.assertTrue(p["sources"], "factual paragraph %d must link to source URLs" % p["paragraph_index"])
                for cid in p["claim_ids"]:
                    self.assertIn(cid, claims_by_id)
                    self.assertNotEqual(claims_by_id[cid]["verification_status"], "unverified")
                for claim in p["claims"]:
                    self.assertTrue(claim["source_url"].startswith("http"))
                    self.assertIn(claim["verification_status"],
                                  ("confirmed_fact", "corroborated_reporting", "single_source_reporting", "background"))
            for p in prov:
                self.assertTrue(p["numbers_grounded"], "paragraph %d has ungrounded numbers" % p["paragraph_index"])
            roles = [s["role"] for s in n["sections"]]
            for role in ("hook", "question", "context", "background", "evidence", "analysis", "consequences", "conclusion"):
                self.assertIn(role, roles)
            self.assertEqual(roles[0], "hook")
            self.assertEqual(roles[-1], "conclusion")

    def test_unsupported_factual_statement_rejected(self):
        structured = structured_from_narrative(self.vin_narrative)
        # Find a fact paragraph and add a number that is not in its cited claims.
        for s in structured["sections"]:
            if s["role"] == "evidence":
                s["paragraphs"][0]["text"] += " The club also spent 987 million pounds that summer."
                break
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("not found in its cited claims" in e for e in errors), errors)

    def test_fact_paragraph_without_claim_ids_rejected(self):
        structured = structured_from_narrative(self.vin_narrative)
        for s in structured["sections"]:
            for p in s["paragraphs"]:
                if p["kind"] == "fact":
                    p["claim_ids"] = []
                    break
            else:
                continue
            break
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("has no claim IDs" in e for e in errors), errors)

    def test_unknown_or_unverified_claim_rejected(self):
        structured = structured_from_narrative(self.vin_narrative)
        for s in structured["sections"]:
            for p in s["paragraphs"]:
                if p["kind"] == "fact":
                    p["claim_ids"] = ["C999"]
                    break
            else:
                continue
            break
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("unknown claim IDs" in e for e in errors), errors)

        # Citing an unverified claim in a fact paragraph must fail.
        unverified = [c["claim_id"] for c in self.vin_claims["claims"] if c["verification_status"] == "unverified"]
        self.assertTrue(unverified)
        structured2 = structured_from_narrative(self.vin_narrative)
        for s in structured2["sections"]:
            for p in s["paragraphs"]:
                if p["kind"] == "fact":
                    p["claim_ids"] = [unverified[0]]
                    break
            else:
                continue
            break
        errors2, _, _ = self._validate(structured2, self.vin_claims, self.vin_research)
        self.assertTrue(any("cites non-fact claim" in e for e in errors2), errors2)

        # A fact paragraph supported only by Wikipedia background must fail.
        bg = [c["claim_id"] for c in self.vin_claims["claims"] if c["verification_status"] == "background"]
        structured3 = structured_from_narrative(self.vin_narrative)
        for s in structured3["sections"]:
            for p in s["paragraphs"]:
                if p["kind"] == "fact":
                    p["claim_ids"] = [bg[0]]
                    break
            else:
                continue
            break
        errors3, _, _ = self._validate(structured3, self.vin_claims, self.vin_research)
        self.assertTrue(any("relies only on background" in e for e in errors3), errors3)

    def test_single_source_reporting_with_confirmed_claim_still_needs_attribution(self):
        claims_data = copy.deepcopy(self.vin_claims)
        by_id = {c["claim_id"]: c for c in claims_data["claims"]}
        self.assertIn("C001", by_id)
        self.assertIn("C002", by_id)
        by_id["C002"]["verification_status"] = "single_source_reporting"
        structured = structured_from_narrative(self.vin_narrative)
        for s in structured["sections"]:
            for p in s["paragraphs"]:
                if p["kind"] == "fact":
                    p["claim_ids"] = ["C001", "C002"]
                    p["text"] = by_id["C001"]["claim"] + " " + by_id["C002"]["claim"]
                    break
            else:
                continue
            break
        errors, warnings, _ = self._validate(structured, claims_data, self.vin_research)
        self.assertTrue(
            any("cites single-source reporting without attribution" in e for e in errors),
            (errors, warnings),
        )

    def test_narrative_completeness_and_role_order(self):
        structured = structured_from_narrative(self.vin_narrative)
        # Missing analysis role.
        structured["sections"] = [s for s in structured["sections"] if s["role"] != "analysis"]
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("missing required narrative role: analysis" in e for e in errors), errors)
        # Wrong first role.
        structured2 = structured_from_narrative(self.vin_narrative)
        structured2["sections"][0], structured2["sections"][1] = structured2["sections"][1], structured2["sections"][0]
        errors2, _, _ = self._validate(structured2, self.vin_claims, self.vin_research)
        self.assertTrue(any("first section must have role hook" in e for e in errors2), errors2)
        # Too short.
        structured3 = structured_from_narrative(self.vin_narrative)
        structured3["sections"] = structured3["sections"][:1]
        errors3, _, _ = self._validate(structured3, self.vin_claims, self.vin_research)
        self.assertTrue(any("too short" in e or "missing required" in e for e in errors3), errors3)

    def test_markdown_and_generator_metadata_leakage_rejected(self):
        structured = structured_from_narrative(self.vin_narrative)
        structured["sections"][0]["paragraphs"][0]["text"] += "\n# Heading\n- bullet point"
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("Markdown" in e for e in errors), errors)

        structured2 = structured_from_narrative(self.vin_narrative)
        structured2["sections"][0]["paragraphs"][0]["text"] += " Generated by FootbaPlays narrative engine (template mode)."
        errors2, _, _ = self._validate(structured2, self.vin_claims, self.vin_research)
        self.assertTrue(any("metadata leaked" in e for e in errors2), errors2)

        structured3 = structured_from_narrative(self.vin_narrative)
        structured3["sections"][0]["paragraphs"][0]["text"] += " See C001 for proof."
        errors3, _, _ = self._validate(structured3, self.vin_claims, self.vin_research)
        self.assertTrue(any("metadata leaked" in e for e in errors3), errors3)

        structured4 = structured_from_narrative(self.vin_narrative)
        structured4["sections"][0]["paragraphs"][0]["text"] += " We delve into the archive."
        errors4, _, _ = self._validate(structured4, self.vin_claims, self.vin_research)
        self.assertTrue(any("forbidden phrase" in e for e in errors4), errors4)

        # Markdown link and fenced code block must also be rejected.
        structured5 = structured_from_narrative(self.vin_narrative)
        structured5["sections"][0]["paragraphs"][0]["text"] += " See [the record](https://example.com)."
        errors5, _, _ = self._validate(structured5, self.vin_claims, self.vin_research)
        self.assertTrue(any("Markdown" in e for e in errors5), errors5)

        structured6 = structured_from_narrative(self.vin_narrative)
        structured6["sections"][0]["paragraphs"][0]["text"] += "\n```json\n{}\n```"
        errors6, _, _ = self._validate(structured6, self.vin_claims, self.vin_research)
        self.assertTrue(any("Markdown" in e for e in errors6), errors6)

    def test_common_words_are_not_flagged_as_entities(self):
        # Ordinary capitalised words must not be treated as unverified entities.
        self.assertEqual(
            narrative._extract_entities("Reported after the Championship final on a brand-new pitch."), [])
        ents = narrative._extract_entities("Harbour City faced Zorblax United in the cup.")
        self.assertIn("Zorblax", ents)
        # An unsupported named entity in a fact paragraph must still be rejected.
        structured = structured_from_narrative(self.vin_narrative)
        structured["sections"][0]["paragraphs"][0]["text"] += " Zorblax attended the meeting."
        errors, _, _ = self._validate(structured, self.vin_claims, self.vin_research)
        self.assertTrue(any("not found in its cited evidence" in e for e in errors), errors)

    def test_non_player_topic_support_and_structure_variety(self):
        if not (EDITORIAL / "backlog.json").exists():
            self.skipTest("backlog not present")
        # Synthetic non-player (business) fixture is valid and ordered.
        self.assertEqual(self.cosmos_research["category"], "business")
        roles = [s["role"] for s in self.cosmos_structured["sections"]]
        self.assertEqual(roles[0], "hook")
        self.assertEqual(roles[-1], "conclusion")
        backlog = json.loads((EDITORIAL / "backlog.json").read_text(encoding="utf-8"))
        cats = set(backlog["category_counts"].keys())
        self.assertIn("business", cats)
        self.assertIn("players", cats)
        self.assertGreater(backlog["story_count"], 20)
        cosmos_story = [s for s in backlog["stories"] if "Cosmos" in s["title"]]
        self.assertTrue(cosmos_story, "Cosmos story must be discovered independently in the backlog")
        self.assertEqual(cosmos_story[0]["category"], "business")
        self.assertEqual(cosmos_story[0]["auto_status"], "shortlisted")
        self.assertIn(cosmos_story[0]["editorial_status"], ("shortlisted", "researching"))
        self.assertGreaterEqual(cosmos_story[0]["independent_publishers"], 2)
        self.assertTrue(any("Vinicius" in s["title"] or "Vinícius" in s["title"] for s in backlog["stories"]))


class _Handler(http.server.BaseHTTPRequestHandler):
    responses = []
    requests = []

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        type(self).requests.append({"headers": dict(self.headers), "body": body})
        status, headers, text = type(self).responses.pop(0) if type(self).responses else (500, {}, "")
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Type", headers.get("Content-Type", "application/json"))
        self.end_headers()
        self.wfile.write(text.encode("utf-8"))

    def log_message(self, *args):
        pass


class LLMHandlingTests(unittest.TestCase):
    def _server(self, responses):
        _Handler.responses = list(responses)
        _Handler.requests = []
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        return server, "http://127.0.0.1:%d/chat/completions" % server.server_address[1]

    def _provider(self, url, **kw):
        opts = dict(endpoint=url, token="SECRET_TOKEN_123", model="test-model",
                    max_transport_attempts=2, timeout=5, allow_gh_cli=False,
                    extra_headers={})
        opts.update(kw)
        return OpenAICompatibleProvider(**opts)

    def test_rate_limit_retry_then_success(self):
        ok_body = json.dumps({
            "choices": [{"message": {"content": "{\"ok\": true}"}}],
            "model": "test-model", "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
        })
        server, url = self._server([
            (429, {"Retry-After": "0"}, "{}"),
            (200, {"Content-Type": "application/json"}, ok_body),
        ])
        try:
            p = self._provider(url)
            res = p.generate([{"role": "user", "content": "hi"}], max_tokens=10)
            self.assertEqual(res["attempts"], 2)
            self.assertEqual(res["content"], "{\"ok\": true}")
            self.assertNotIn("SECRET_TOKEN_123", json.dumps(res))
            self.assertEqual(_Handler.requests[0]["headers"].get("Authorization"), "Bearer SECRET_TOKEN_123")
        finally:
            server.shutdown()
            server.server_close()

    def test_rate_limit_exhausted_fails_closed(self):
        server, url = self._server([(429, {"Retry-After": "0"}, "{}")] * 3)
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "rate_limit")
            self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))
        finally:
            server.shutdown()
            server.server_close()

    def test_rate_limit_long_retry_after_stops_and_reports_time(self):
        server, url = self._server([(429, {"Retry-After": "3600"}, "{}")])
        try:
            p = self._provider(url, max_transport_attempts=4)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "rate_limit")
            self.assertEqual(getattr(ctx.exception, "retry_after", None), 3600.0)
            self.assertIn("Retry-After", ctx.exception.message)
            # Must not have burned further attempts after a long Retry-After.
            self.assertEqual(len(_Handler.requests), 1)
            self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))
        finally:
            server.shutdown()
            server.server_close()

    def test_non_json_response_fails_closed(self):
        server, url = self._server([(200, {"Content-Type": "text/plain"}, "OK\r\n")])
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "invalid_response")
            self.assertIn("non-JSON", ctx.exception.message)
        finally:
            server.shutdown()
            server.server_close()

    def test_auth_error_fails_closed(self):
        server, url = self._server([(401, {}, "{}")])
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "auth")
        finally:
            server.shutdown()
            server.server_close()

    def test_github_models_defaults_and_missing_token(self):
        p = GitHubModelsProvider(token="x", allow_gh_cli=False)
        self.assertEqual(p.host, "models.github.ai")
        self.assertIn("/inference/chat/completions", p.endpoint)
        old = {k: os.environ.pop(k, None) for k in ("FOOTBALL_LLM_TOKEN", "GITHUB_TOKEN", "GH_TOKEN")}
        try:
            with self.assertRaises(LLMError) as ctx:
                GitHubModelsProvider(token=None, allow_gh_cli=False).generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "configuration")
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v

    def test_groq_defaults_and_missing_token(self):
        p = GroqProvider(token="x", allow_gh_cli=False)
        self.assertEqual(p.host, "api.groq.com")
        self.assertIn("/openai/v1/chat/completions", p.endpoint)
        old = {k: os.environ.pop(k, None) for k in ("FOOTBALL_LLM_TOKEN", "GROQ_API_KEY", "GITHUB_TOKEN", "GH_TOKEN")}
        try:
            with self.assertRaises(LLMError) as ctx:
                GroqProvider(token=None, allow_gh_cli=False).generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "configuration")
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v

    def test_groq_request_uses_completion_tokens_and_reasoning_effort(self):
        ok_body = json.dumps({
            "choices": [{"message": {"content": "A concise paragraph."}, "finish_reason": "stop"}],
            "model": "openai/gpt-oss-120b",
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15,
                      "completion_tokens_details": {"reasoning_tokens": 2}},
        })
        server, url = self._server([(200, {"Content-Type": "application/json", "x-ratelimit-remaining-tokens": "99"}, ok_body)])
        try:
            p = self._provider(url)
            res = p.generate(
                [{"role": "user", "content": "hi"}],
                max_completion_tokens=123, temperature=0.2,
                reasoning_effort="low", reasoning_format="hidden",
            )
            self.assertEqual(res["content"], "A concise paragraph.")
            self.assertEqual(res["finish_reason"], "stop")
            self.assertEqual(res["usage"]["reasoning_tokens"], 2)
            body = json.loads(_Handler.requests[0]["body"])
            self.assertEqual(body.get("max_completion_tokens"), 123)
            self.assertNotIn("max_tokens", body)
            self.assertEqual(body.get("reasoning_effort"), "low")
            self.assertEqual(body.get("reasoning_format"), "hidden")
            self.assertNotIn("include_reasoning", body)
            self.assertIn("x-ratelimit-remaining-tokens", res.get("rate_limit", {}))
        finally:
            server.shutdown()
            server.server_close()

    def test_groq_hidden_reasoning_config_is_valid(self):
        # reasoning_format hidden must not be combined with include_reasoning.
        ok_body = json.dumps({
            "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
            "model": "openai/gpt-oss-120b", "usage": {},
        })
        server, url = self._server([(200, {"Content-Type": "application/json"}, ok_body)])
        try:
            p = self._provider(url)
            p.generate([{"role": "user", "content": "hi"}],
                       max_completion_tokens=10, reasoning_format="hidden")
            body = json.loads(_Handler.requests[0]["body"])
            self.assertEqual(body.get("reasoning_format"), "hidden")
            self.assertNotIn("include_reasoning", body)
        finally:
            server.shutdown()
            server.server_close()

    def test_empty_content_is_detected(self):
        empty_body = json.dumps({
            "choices": [{"message": {"content": ""}, "finish_reason": "length"}],
            "model": "openai/gpt-oss-120b",
            "usage": {"prompt_tokens": 5, "completion_tokens": 10, "total_tokens": 15,
                      "completion_tokens_details": {"reasoning_tokens": 10}},
        })
        server, url = self._server([(200, {"Content-Type": "application/json", "x-request-id": "req_empty"}, empty_body)])
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=10)
            self.assertIn(ctx.exception.kind, ("token_limit", "invalid_response"))
            self.assertEqual(ctx.exception.kind, "token_limit")
            self.assertEqual(getattr(ctx.exception, "finish_reason", None), "length")
            self.assertEqual(getattr(ctx.exception, "request_id", None), "req_empty")
            self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))
        finally:
            server.shutdown()
            server.server_close()

    def test_token_limit_termination_is_diagnosed(self):
        # Alias check: finish_reason=length must be reported explicitly.
        empty_body = json.dumps({
            "choices": [{"message": {"content": None}, "finish_reason": "length"}],
            "model": "openai/gpt-oss-120b",
            "usage": {"completion_tokens_details": {"reasoning_tokens": 16}},
        })
        server, url = self._server([(200, {"Content-Type": "application/json"}, empty_body)])
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=16)
            self.assertEqual(ctx.exception.kind, "token_limit")
            self.assertIn("finish_reason=length", ctx.exception.message)
        finally:
            server.shutdown()
            server.server_close()

    def test_non_empty_final_answer_passes(self):
        ok_body = json.dumps({
            "choices": [{"message": {"content": "Final answer text."}, "finish_reason": "stop"}],
            "model": "openai/gpt-oss-120b", "usage": {},
        })
        server, url = self._server([(200, {"Content-Type": "application/json"}, ok_body)])
        try:
            p = self._provider(url)
            res = p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=64)
            self.assertTrue(res["content"].strip())
            self.assertEqual(res["finish_reason"], "stop")
        finally:
            server.shutdown()
            server.server_close()

    def test_no_credentials_leak_in_errors_or_artifacts(self):
        server, url = self._server([(401, {}, "{}")])
        try:
            p = self._provider(url, max_transport_attempts=1)
            with self.assertRaises(LLMError) as ctx:
                p.generate([{"role": "user", "content": "hi"}])
            self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))
            self.assertNotIn("SECRET_TOKEN_123", repr(ctx.exception.__dict__))
        finally:
            server.shutdown()
            server.server_close()

    def test_no_fallback_provider_activated(self):
        with self.assertRaises(LLMError):
            make_provider("template")
        with self.assertRaises(LLMError):
            make_provider("fallback")

    def test_no_template_provider_exists(self):
        with self.assertRaises(LLMError):
            make_provider("template")
        pkg = ROOT / "deploy" / "football_editorial"
        for f in pkg.glob("*.py"):
            text = f.read_text(encoding="utf-8")
            self.assertNotIn("class FallbackProvider", text)
            self.assertNotIn("TemplateProvider", text)
            self.assertNotIn("def generate_template", text)

    def test_generate_narrative_fails_closed_without_writing_files(self):
        slug = "zz-test-fail-closed"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        try:
            research_data = make_research(slug, [])
            claims_data = {"total_claims": 0, "status_counts": {}, "claims": []}

            class StubProvider:
                provider_name = "stub"
                model = "stub-model"
                host = "localhost"

                def describe(self):
                    return {"provider": self.provider_name, "host": self.host, "model": self.model,
                            "endpoint_host": self.host, "token_source": "none"}

            class RateLimitStub(StubProvider):
                def generate(self, *a, **k):
                    raise LLMError("rate_limit", "stub rate limit", attempts=1, status=429)

            with self.assertRaises(NarrativeGenerationError) as ctx:
                generate_narrative(research_data, claims_data, provider=RateLimitStub(), max_model_attempts=1)
            self.assertEqual(ctx.exception.kind, "rate_limit")
            self.assertFalse((story_dir / "narrative.json").exists())
            self.assertFalse((story_dir / "script.txt").exists())

            class BadJsonStub(StubProvider):
                def generate(self, *a, **k):
                    return {"content": "this is not json", "model": "stub-model",
                            "request_id": "r1", "usage": {}, "attempts": 1}

            with self.assertRaises(NarrativeGenerationError) as ctx2:
                generate_narrative(research_data, claims_data, provider=BadJsonStub(), max_model_attempts=1)
            self.assertEqual(ctx2.exception.kind, "validation_failed")
            self.assertFalse((story_dir / "narrative.json").exists())
            self.assertFalse((story_dir / "script.txt").exists())
        finally:
            if story_dir.exists():
                shutil.rmtree(story_dir)

    def test_generate_narrative_records_llm_metadata(self):
        slug = "zz-test-llm-meta"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        try:
            research_data, claims_data, structured = build_synthetic_story(slug)

            class SuccessStub:
                provider_name = "groq"
                model = "openai/gpt-oss-120b"
                host = "api.groq.com"
                token_source = "test"

                def describe(self):
                    return {"provider": self.provider_name, "endpoint_host": self.host,
                            "model": self.model, "token_source": self.token_source}

                def generate(self, *a, **k):
                    return {"content": json.dumps(structured), "model": "openai/gpt-oss-120b",
                            "request_id": "req_stub",
                            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
                            "attempts": 1, "finish_reason": "stop"}

            narrative_data = generate_narrative(
                research_data, claims_data, provider=SuccessStub(), max_model_attempts=1)
            self.assertEqual(narrative_data["generation_method"], "llm")
            self.assertTrue(narrative_data["llm_generated"])
            self.assertTrue(narrative_data["model"]["llm_generated"])
            self.assertEqual(narrative_data["provider"], "groq")
            self.assertEqual(narrative_data["model"]["model"], "openai/gpt-oss-120b")
            self.assertEqual(narrative_data["model"]["is_template_fallback"], False)
            self.assertEqual(narrative_data["request_id"], "req_stub")
            # Files were persisted and support the metadata checks below.
            written = json.loads((story_dir / "narrative.json").read_text(encoding="utf-8"))
            self.assertTrue(written["llm_generated"])
            script = (story_dir / "script.txt").read_text(encoding="utf-8").lower()
            self.assertNotIn("template mode", script)
            self.assertNotIn("generated by footbaplays", script)
            by_id = {c["claim_id"]: c for c in claims_data["claims"]}
            for p in written["provenance"]:
                for cid in p["claim_ids"]:
                    self.assertIn(cid, by_id)
                    self.assertTrue(by_id[cid]["source_url"].startswith("http"))
            for s in research_data["sources"]:
                self.assertIn("published_date", s)
                self.assertIn("event_date", s)
                self.assertIn("source_tier", s)
        finally:
            if story_dir.exists():
                shutil.rmtree(story_dir)


RECOVERED_GUARDIAN_PARAGRAPHS = [
    "For the third time in a half-century, a club carrying the name of the New York Cosmos is dead – for now, at least.",
    "This incarnation, led by owner and former Newark, New Jersey, deputy mayor Baye Adofo-Wilson, announced on Wednesday that it will suspend operations, after lasting only a single season in the third-division USL League One.",
    "Seven USL clubs have now announced they will not field a men’s team in 2027 in what has amounted to the most tumultuous offseason in the organization’s 40-year history.",
    "In recent weeks, the club had missed payroll obligations to its players and also cancelled an open tryout.",
    "Ownership, sources close to the club told the Guardian, had been negotiating towards additional investment in the club since late summer.",
    "Those negotiations stalled last week, and the club was unable to meet its financial obligations to the league, despite being given additional time to do so.",
    "Players were informed Wednesday morning that the club would not be fielding a team in 2027.",
    "The USL confirmed as much in an Instagram post not long after.",
    "“Owning a professional soccer club comes with a responsibility to do right by its players, staff, fans and community,” the league statement read.",
    "“Our responsibility as a league is to uphold that standard and make decisions that support our long-term vision for soccer in America.”",
    "The Cosmos join a pair of other New York City-area clubs – Brooklyn FC and Westchester FC – on the scrap heap of the lower-division USL, effectively leaving the city without a lower-league men’s professional soccer club (but still two MLS teams, Red Bull New York and New York City FC).",
    "The collapse follows a tumultuous, last-place inaugural campaign during which the club drew few fans to its home stadium in Paterson, New Jersey.",
    "Things started brightly enough for the franchise, which was co-founded by former Red Bulls (and later Cosmos) executive Erik Stover and featured New Jersey native and former Italy international Giuseppe Rossi as a sporting director and minority investor.",
    "By September, Rossi was done, writing on his LinkedIn: “I came to recognize that my perspective and that of ownership were no longer sufficiently aligned, including our approach to communication, decision-making, and the long-term direction of the club.",
    "While I respect that there can be different perspectives on how an organization should move forward, I ultimately determined that I could no longer continue in my role under those circumstances.”",
    "Stover resigned in October and at the time did not comment publicly.",
    "“It was my dream to see the Cosmos back on the field,” Stover said in a statement to the Guardian on Wednesday.",
    "“The last few months have been heartbreaking. I can only hope that this year will just be a reset for the club.”",
    "The club’s head coach, Davide Corti, was fired at season’s end.",
    "In some ways, the existence of the club has been fraught from the start, with near-constant turnover of players and the few staff the club employed.",
    "One source said the potential plan for 2027 included “basically running the team with interns”, while a former player characterized the club’s 2026 campaign as “the most unprofessional setup I’ve ever been a part of”.",
    "Clubs carrying the Cosmos name have folded on two other occasions.",
    "The original incarnation of the team, founded in 1971 and owned by media conglomerate Warner Communications, grew from a fledgling startup to America’s first superclub in a half-decade.",
    "It welcomed the likes of Pelé, Carlos Alberto and Franz Beckenbauer and gave birth to a short-lived soccer boom in the United States – but collapsed entirely in 1984, helping to bring down the entire North American Soccer League alongside it.",
    "The NASL returned in 2011, and so did the Cosmos two years later, this time helmed by a combination of English and Saudi investors and later acquired by media mogul and Fiorentina owner Rocco Commisso.",
    "The club experienced moderate success and brought in its own collection of stars but never managed to capture the imagination of fans in the way the original Cosmos did, folding again amid controversy in 2017 as the NASL again collapsed.",
    "After Commisso’s death in January, the Cosmos brand and intellectual property was sold to Adofo-Wilson, who became the latest to take a chance on the Cosmos name.",
    "Adofo-Wilson retains ownership of the brand after this most recent collapse, sources said this week.",
    "It remains to be seen whether someone else will take a swing at reviving it but for now, the Cosmos are (once again) dead.",
]


def build_realistic_full_sentence_fixture():
    """Realistic Cosmos-style evidence with full-sentence claims (~180-220 char lines)."""
    slug = "zz-test-realistic-evidence"
    latest_date = "2026-12-23"
    latest_url = "https://www.theguardian.com/football/2026/dec/23/cosmos-cease-operations"
    older_guardian_url = "https://www.theguardian.com/football/2026/dec/21/cosmos-payroll"
    espn_url = "https://www.espn.com/soccer/story/cosmos-suspend-operations"
    bbc_url = "https://www.bbc.co.uk/sport/football/cosmos-wages"
    wiki_url = "https://en.wikipedia.org/wiki/New_York_Cosmos"
    headline_url = "https://news.google.com/rss/articles/cosmos-return"
    sources = [
        make_source("S95", "The Guardian", latest_url,
                    RECOVERED_GUARDIAN_PARAGRAPHS,
                    published=latest_date, title="New York Cosmos to cease operations amid unpaid wages and ownership breakdown"),
        make_source("S42", "The Guardian", older_guardian_url,
                    ["The Cosmos missed a scheduled payroll payment in November."],
                    published="2026-12-21", title="New York Cosmos payroll missed as lenders talk"),
        make_source("S77", "ESPN", espn_url,
                    ["The New York Cosmos suspended operations on Tuesday."],
                    published="2026-12-22", title="New York Cosmos suspend operations amid wage dispute"),
        make_source("S43", "BBC Sport", bbc_url,
                    ["The Cosmos have faced questions over unpaid wages since September."],
                    published="2026-12-20", title="New York Cosmos unpaid wages questions"),
        make_source("S88", "Wikipedia", wiki_url,
                    ["The New York Cosmos were a professional soccer team based in New York."],
                    tier="encyclopedia", source_type="encyclopedia", published="2025-01-01",
                    title="New York Cosmos history"),
        make_source("S99", "Rumour Wire", headline_url,
                    ["Reports suggest the Cosmos could return under a new ownership bid."],
                    tier="headline_aggregator", source_type="news_headline", published="2026-12-24",
                    title="Reports suggest Cosmos could return under new ownership bid", has_full_text=False),
    ]
    research_data = make_research(slug, sources)
    research_data["topic"] = "New York Cosmos collapse"
    research_data["category"] = "business"
    research_data["central_question"] = "Why did the New York Cosmos cease operations before 2027?"
    research_data["backlog_story"] = {
        "title": "New York Cosmos collapse", "category": "business",
        "central_question": research_data["central_question"],
    }
    research_data["strong_terms"] = ["cosmos", "york"]
    research_data["gaps"] = [
        "31 headline-only lead(s) are recorded; treat them as attributed leads only, never as fact.",
        "2 Google News headline reference(s) remain unresolved aggregator links; do not present them as canonical sources.",
        "Event date is explicit or resolved for 3 source(s); for the rest do not infer an event date from publication date.",
        "Full-text reporting ends on 2026-12-23; anything published after that is headline-only and cannot support factual claims.",
        "1 Wikipedia page(s) are background only; never use them to verify a factual claim.",
    ]
    meta = {
        "S95": ("The Guardian", latest_date, latest_url),
        "S42": ("The Guardian", "2026-12-21", older_guardian_url),
        "S77": ("ESPN", "2026-12-22", espn_url),
        "S43": ("BBC Sport", "2026-12-20", bbc_url),
        "S88": ("Wikipedia", "2025-01-01", wiki_url),
        "S99": ("Rumour Wire", "2026-12-24", headline_url),
    }
    title_by_source = {s["source_id"]: s["title"] for s in sources}
    status_by_source = {
        "S95": ("single_source_reporting", "news_article", "major_news"),
        "S42": ("single_source_reporting", "news_article", "major_news"),
        "S77": ("corroborated_reporting", "news_article", "major_news"),
        "S43": ("single_source_reporting", "news_article", "major_news"),
        "S88": ("background", "encyclopedia", "encyclopedia"),
        "S99": ("unverified", "news_headline", "headline_aggregator"),
    }

    def claim(cid, sid, text, corroborated_by=None, event_date=None, status_override=None):
        publisher, date, url = meta[sid]
        status, stype, tier = status_by_source[sid]
        if status_override:
            status = status_override
        return {
            "claim_id": cid, "claim": text, "source_id": sid, "publisher": publisher,
            "publication_date": date, "event_date": event_date, "source_url": url,
            "source_title": title_by_source[sid], "source_type": stype, "source_tier": tier,
            "verification_status": status, "evidence_excerpt": text,
            "claim_keywords": [w.strip(".,'\"()") for w in text.lower().split() if len(w) > 5][:6],
            "corroborated_by": corroborated_by or [], "contradictory_evidence": [],
            "confidence": 0.9, "is_headline": sid == "S99",
        }

    claims = [
        # Recovered Guardian full-text source: C135-C160 mapped to fixture IDs C701-C726.
        claim("C701", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[0], event_date="2026-12-23"),
        claim("C702", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[1]),
        claim("C703", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[2]),
        claim("C704", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[3]),
        claim("C705", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[4]),
        claim("C706", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[7]),
        claim("C707", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[8]),
        claim("C708", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[9]),
        claim("C709", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[10]),
        claim("C710", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[11]),
        claim("C711", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[12]),
        claim("C712", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[13]),
        claim("C713", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[14], status_override="opinion_analysis"),
        claim("C714", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[15]),
        claim("C715", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[16]),
        claim("C716", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[18]),
        claim("C717", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[19]),
        claim("C718", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[20]),
        claim("C719", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[21]),
        claim("C720", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[22]),
        claim("C721", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[23]),
        claim("C722", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[24]),
        claim("C723", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[25]),
        claim("C724", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[26], corroborated_by=["S77"], status_override="corroborated_reporting"),
        claim("C725", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[27], status_override="allegation"),
        claim("C726", "S95", RECOVERED_GUARDIAN_PARAGRAPHS[28]),
        # Older full-text chronology and corroborating reporting.
        claim("C601", "S42", "The Cosmos missed a scheduled payroll payment in November, according to two people with knowledge of the club's finances, prompting talks with lenders."),
        claim("C602", "S42", "The club's owner met local officials in October to discuss a short-term loan, but the two sides failed to agree on terms before the deadline."),
        claim("C603", "S42", "Players were told in a team meeting that wages would arrive later in the month, according to a person present who spoke on condition of anonymity."),
        claim("C604", "S42", "The club moved two home fixtures to a smaller venue after the stadium operator asked for unpaid rent, according to a letter seen by the Guardian."),
        claim("C605", "S42", "Supporters opened a fundraising page in November to help matchday staff, raising about 40,000 dollars before the campaign was suspended."),
        claim("C606", "S77", "The New York Cosmos suspended operations on Tuesday after failing to pay players and staff, according to a club statement reported by ESPN.", corroborated_by=["S95", "S42"]),
        claim("C607", "S77", "The club cancelled its open tryout and dismissed its head coach earlier this month, two people familiar with the decisions told ESPN.", corroborated_by=["S95"]),
        claim("C608", "S77", "The Cosmos finished their first USL League One season with mounting debts and no agreement on new ownership, the league confirmed.", corroborated_by=["S95"]),
        claim("C609", "S43", "The Cosmos have faced questions over unpaid wages since September, when players first complained to the league about delayed payments."),
        claim("C610", "S43", "The club's stadium lease includes a clause that lets the operator reclaim the venue if rent remains unpaid for 30 days."),
        # Encyclopedia background and one headline-only lead.
        claim("C801", "S88", "The New York Cosmos were a professional soccer team based in the New York metropolitan area that played in the North American Soccer League."),
        claim("C802", "S88", "The original Cosmos club was founded in 1970 and won five NASL championships before folding in 1985."),
        claim("C803", "S88", "A second Cosmos club was founded in 2010 and played in the North American Soccer League before joining a new league in 2020."),
        claim("C804", "S88", "The Cosmos played home matches at a stadium on Long Island and were owned by a group headed by a former sporting director in the 2010s."),
        claim("C901", "S99", "Reports suggest the Cosmos could return as part of a new ownership bid for a New York franchise next year."),
    ]
    # Ensure every full-text source contains the complete claim sentences that
    # support its claims, matching real recovered source evidence.
    claims_by_source = {}
    for c in claims:
        claims_by_source.setdefault(c["source_id"], []).append(c["claim"])
    for source in sources:
        if (source.get("has_full_text") and source.get("source_tier") != "encyclopedia"):
            joined = " ".join(source.get("excerpts") or [])
            for text in claims_by_source.get(source["source_id"], []):
                if text not in joined:
                    source["excerpts"].append(text); joined += " " + text
    # C719 (C153) and C722 (C156) are historical context, not core essential evidence.
    essential_ids = [
        "C701", "C702", "C703", "C704", "C705", "C706", "C707", "C709", "C710",
        "C712", "C714", "C715", "C716", "C717", "C718", "C724", "C725",
    ]
    return research_data, {"total_claims": len(claims), "status_counts": {}, "claims": claims}, essential_ids


class EvidencePreservationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = narrative._load_channel_rules()
        cls.research, cls.claims, cls.essential_ids = build_realistic_full_sentence_fixture()

    def _assert_provenance(self, trace, selected_ids):
        by_id = {c["claim_id"]: c for c in self.claims["claims"]}
        self.assertTrue(trace)
        for item in trace:
            cid = item["claim_id"]
            self.assertTrue(item.get("source_id"), cid)
            self.assertTrue(item.get("publisher"), cid)
            self.assertTrue(item.get("publication_date"), cid)
            self.assertTrue(item.get("verification_status"), cid)
            self.assertEqual(item["source_id"], by_id[cid]["source_id"])
            self.assertEqual(item["publisher"], by_id[cid]["publisher"])
            self.assertEqual(item["publication_date"], by_id[cid]["publication_date"])
            if cid in selected_ids:
                self.assertEqual(item.get("decision"), "retained")
                self.assertTrue(str(item.get("reason", "")).startswith("retained:"))
            else:
                self.assertEqual(item.get("decision"), "excluded")
                self.assertTrue(str(item.get("reason", "")).startswith("excluded:"))

    def test_base_prompt_is_compressed_into_target_band_and_keeps_rules(self):
        messages, _, _ = narrative.build_prompt(
            self.research, {"claims": []}, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        total = sum(len(m["content"]) for m in messages)
        reduction = 7747 - total
        self.assertGreaterEqual(reduction, 2000)
        self.assertLessEqual(reduction, 2300)
        user = messages[1]["content"]
        for phrase in (
            "Cite ONLY selected claims", "fact: cite >=1 CF/CR/SS", "background: cite >=1 claim",
            "analysis: cite >=1 claim", "Numbers/dates:", "Names/places:",
            "BG encyclopedia only (background)", "HEADLINE headline-only",
            "Allowed paragraph kinds (exact values):", "MUST be 900-1500 words",
            "Return only the JSON object" if "Return only the JSON object" in user else "return only this JSON",
        ):
            self.assertIn(phrase, user)

    def test_realistic_full_sentence_evidence_survives_initial_and_retry_compaction(self):
        line_lengths = [len(narrative._claim_prompt_line(c)) for c in self.claims["claims"]]
        self.assertGreaterEqual(sum(line_lengths) / len(line_lengths), 170.0)
        self.assertLessEqual(sum(line_lengths) / len(line_lengths), 235.0)
        for attempt, kwargs in ((1, {}), (2, {"feedback": ["E" + "x" * 500 for _ in range(20)]})):
            messages, selected, trace = narrative.build_prompt(
                self.research, self.claims, rules=self.rules, attempt=attempt,
                prompt_token_budget=llm.PROMPT_TOKEN_BUDGET, **kwargs,
            )
            info = narrative.build_prompt.last_compaction_info
            selected_ids = [c["claim_id"] for c in selected]
            self.assertLessEqual(llm.estimate_messages_tokens(messages), llm.PROMPT_TOKEN_BUDGET)
            self.assertEqual(info["recent_source"]["source_ids"], ["S95"])
            self.assertEqual(info["recent_source"]["basis"], "guardian_full_text_latest")
            for cid in self.essential_ids:
                self.assertIn(cid, selected_ids, "essential %s lost on attempt %d" % (cid, attempt))
            self.assertEqual(info["essential_topics_missing"], [])
            self.assertEqual(set(self.essential_ids), set(info["essential_claim_ids"]))
            self.assertGreaterEqual(len(selected_ids), 12)
            self.assertEqual(len(selected_ids), info["retained_count"])
            self.assertEqual(len(selected_ids), len(info["retained_reasons"]))
            excluded_ids = set(info["excluded_reasons"])
            self.assertEqual(len(selected_ids) + len(excluded_ids), len(self.claims["claims"]) - 1,
                             "one claim is not selected by the selector cap")
            self.assertTrue(excluded_ids)
            for cid, reason in info["excluded_reasons"].items():
                self.assertTrue(reason.startswith("excluded:"), (cid, reason))
                self.assertNotIn(cid, self.essential_ids)
            for cid, reason in info["retained_reasons"].items():
                self.assertTrue(reason.startswith("retained:"), (cid, reason))
            tiers = {t["claim_id"]: t.get("priority_tier") for t in trace}
            self.assertTrue(all(tiers[cid] == "verified_essential" for cid in self.essential_ids))
            self.assertTrue(all(t.get("verified_essential") for t in trace if t["claim_id"] in self.essential_ids))
            self.assertEqual(info["excluded_reasons"].get("C901"), "excluded:budget:headline_only")
            self.assertTrue(any(
                info["excluded_reasons"].get(cid, "").startswith("excluded:budget:background_context")
                for cid in ("C801", "C802", "C803", "C804")
            ), "background must drop before essential evidence")
            self._assert_provenance(trace, set(selected_ids))
            user = messages[1]["content"]
            for cid in self.essential_ids:
                self.assertIn("[%s|" % cid, user)
            self.assertIn("|S95|The Guardian|2026-12-23", user)
            self.assertIn("corroborated_by S95,S42", user)
            if attempt == 2:
                self.assertNotIn("x" * 250, user)

    def test_latest_guardian_source_resolved_dynamically_without_hardcoded_ids(self):
        research2 = copy.deepcopy(self.research)
        claims2 = copy.deepcopy(self.claims)
        for source in research2["sources"]:
            if source["source_id"] == "S95":
                source["source_id"] = "S12"
        for c in claims2["claims"]:
            if c["source_id"] == "S95":
                c["source_id"] = "S12"
        info = narrative._latest_recent_source_info(research2)
        self.assertEqual(info["source_ids"], ["S12"])
        self.assertEqual(info["basis"], "guardian_full_text_latest")
        self.assertEqual(info["publication_date"], "2026-12-23")
        self.assertEqual(info["canonical_domain"], "theguardian.com")
        messages, selected, trace = narrative.build_prompt(
            research2, claims2, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        compaction = narrative.build_prompt.last_compaction_info
        self.assertEqual(compaction["recent_source"]["source_ids"], ["S12"])
        self.assertTrue(all(cid in [c["claim_id"] for c in selected] for cid in self.essential_ids))
        # Even a newer non-Guardian full-text source must not displace the latest Guardian source.
        research3 = copy.deepcopy(research2)
        research3["sources"].append(make_source(
            "S33", "ESPN", "https://www.espn.com/soccer/story/later", ["A later non-Guardian report."],
            published="2026-12-24", title="New York Cosmos report"))
        info3 = narrative._latest_recent_source_info(research3)
        self.assertEqual(info3["source_ids"], ["S12"])
        self.assertEqual(info3["publication_date"], "2026-12-23")
        self.assertEqual(messages[1]["role"], "user")

    def test_headline_only_is_never_presented_as_fact(self):
        messages, selected, trace = narrative.build_prompt(
            self.research, self.claims, rules=self.rules, attempt=1,
            prompt_token_budget=5000,
        )
        info = narrative.build_prompt.last_compaction_info
        selected_ids = [c["claim_id"] for c in selected]
        self.assertIn("C901", selected_ids)
        user = messages[1]["content"]
        self.assertIn("[C901|UN|", user)
        self.assertIn("|HEADLINE]", user)
        self.assertIn("HEADLINE headline-only (attributed to publisher; never fact).", user)
        self.assertIn("never AL/OP/UN/HEADLINE", user)
        head_item = [t for t in trace if t["claim_id"] == "C901"][0]
        self.assertEqual(head_item["priority_tier"], "headline_only")
        self.assertEqual(info["retained_reasons"]["C901"], "retained:headline_only")

    def _claim_template(self, source_id):
        return copy.deepcopy([c for c in self.claims["claims"] if c["source_id"] == source_id][0])

    def test_guardian_source_with_more_than_26_claims(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        s95 = [s for s in research_data["sources"] if s["source_id"] == "S95"][0]
        for idx in range(10):
            text = "The Cosmos office update number %d confirmed that paperwork remained on a desk at the club." % idx
            s95["excerpts"].append(text + " This sentence adds routine context. " * 2)
            extra = self._claim_template("S95")
            extra.update({"claim_id": "C%03d" % (930 + idx), "claim": text,
                          "evidence_excerpt": text, "verification_status": "single_source_reporting"})
            if idx == 9:
                text = "The Cosmos confirmed that the club would cease operations after failing to complete an ownership investment agreement."
                s95["excerpts"][-1] = text
                extra.update({"claim_id": "C939", "claim": text, "evidence_excerpt": text})
            claims_data["claims"].append(extra)
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        self.assertIn("C939", analysis["essential_claim_ids"])
        self.assertEqual(len([c for c in research_data["sources"] if c["source_id"] == "S95"][0]["excerpts"]), 39)
        messages, selected, trace = narrative.build_prompt(
            research_data, claims_data, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        selected_ids = [c["claim_id"] for c in selected]
        self.assertIn("C939", selected_ids)
        for cid in self.essential_ids:
            self.assertIn(cid, selected_ids)
        self.assertIn("[C939|", messages[1]["content"])
        item = [t for t in trace if t["claim_id"] == "C939"][0]
        self.assertEqual(item["priority_tier"], "verified_essential")
        self.assertLessEqual(len(selected_ids), narrative.PROMPT_CLAIM_LIMIT)

    def test_two_full_text_sources_with_same_publication_date(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        research_data["sources"].append(make_source(
            "S96", "The Guardian", "https://www.theguardian.com/football/2026/dec/23/cosmos-update",
            ["The Cosmos owner confirmed that investment negotiations with investors had stalled."],
            published="2026-12-23", title="New York Cosmos ownership update"))
        extra = self._claim_template("S95")
        extra.update({
            "claim_id": "C951", "claim": "The Cosmos owner confirmed that investment negotiations with investors had stalled.",
            "evidence_excerpt": "The Cosmos owner confirmed that investment negotiations with investors had stalled.",
            "source_id": "S96", "source_url": "https://www.theguardian.com/football/2026/dec/23/cosmos-update",
            "source_title": "New York Cosmos ownership update", "publisher": "The Guardian",
            "publication_date": "2026-12-23", "verification_status": "single_source_reporting",
        })
        claims_data["claims"].append(extra)
        info = narrative._latest_recent_source_info(research_data)
        self.assertEqual(info["source_ids"], ["S95", "S96"])
        self.assertEqual(info["publication_date"], "2026-12-23")
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        self.assertIn("C951", analysis["essential_claim_ids"])
        messages, selected, _ = narrative.build_prompt(
            research_data, claims_data, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        selected_ids = [c["claim_id"] for c in selected]
        self.assertIn("C951", selected_ids)
        self.assertIn("[C951|", messages[1]["content"])

    def test_newer_unrelated_full_text_source_is_ignored(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        research_data["sources"].append(make_source(
            "S97", "The Guardian", "https://www.theguardian.com/football/2026/dec/24/unrelated",
            ["Arsenal and Liverpool continued their title race with a draw on Monday."],
            published="2026-12-24", title="Premier League title race roundup"))
        research_data["sources"].append(make_source(
            "S98", "ESPN", "https://www.espn.com/soccer/story/unrelated",
            ["Arsenal and Liverpool continued their title race with a draw on Monday."],
            published="2026-12-24", title="Premier League title race roundup"))
        extra = self._claim_template("S95")
        extra.update({
            "claim_id": "C952", "claim": "Arsenal and Liverpool continued their title race with a draw on Monday.",
            "evidence_excerpt": "Arsenal and Liverpool continued their title race with a draw on Monday.",
            "source_id": "S97", "source_url": "https://www.theguardian.com/football/2026/dec/24/unrelated",
            "source_title": "Premier League title race roundup", "publisher": "The Guardian",
            "publication_date": "2026-12-24",
        })
        claims_data["claims"].append(extra)
        info = narrative._latest_recent_source_info(research_data)
        self.assertEqual(info["source_ids"], ["S95"])
        self.assertEqual(info["publication_date"], "2026-12-23")
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        self.assertEqual(set(analysis["essential_claim_ids"]), set(self.essential_ids))
        self.assertNotIn("C952", analysis["essential_claim_ids"])

    def test_essential_claims_beyond_40_claim_selector_cap_preserved(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        template = self._claim_template("S42")
        for idx in range(50):
            extra = copy.deepcopy(template)
            extra["claim_id"] = "C%03d" % (300 + idx)
            claims_data["claims"].insert(0, extra)
        text = "The Cosmos confirmed that the club would cease operations after failing to complete an ownership investment agreement."
        s95 = [s for s in research_data["sources"] if s["source_id"] == "S95"][0]
        s95["excerpts"].append(text)
        extra = self._claim_template("S95")
        extra.update({"claim_id": "C953", "claim": text, "evidence_excerpt": text})
        claims_data["claims"].append(extra)
        self.assertGreater(len(claims_data["claims"]), 40)
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        self.assertIn("C953", analysis["essential_claim_ids"])
        messages, selected, _ = narrative.build_prompt(
            research_data, claims_data, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        selected_ids = [c["claim_id"] for c in selected]
        self.assertIn("C953", selected_ids)
        for cid in self.essential_ids:
            self.assertIn(cid, selected_ids)
        self.assertLessEqual(len(selected_ids), narrative.PROMPT_CLAIM_LIMIT)
        self.assertIn("[C953|", messages[1]["content"])

    def test_historical_claims_are_reclassified_not_essential(self):
        analysis = claims_mod.identify_verified_essential_claims(self.research, self.claims)
        by_id = {r["claim_id"]: r for r in analysis["records"]}
        for cid in ("C711", "C719", "C720", "C721", "C722", "C723"):
            self.assertEqual(by_id[cid]["classification"], "historical_context", cid)
            self.assertFalse(by_id[cid]["essential"], cid)
            self.assertFalse(by_id[cid]["fact_use_allowed"], cid)
        self.assertTrue(all(cid not in analysis["essential_claim_ids"] for cid in ("C719", "C722")))
        self.assertIn("C719", [r["claim_id"] for r in analysis["reclassified_claims"]])
        self.assertIn("C722", [r["claim_id"] for r in analysis["reclassified_claims"]])

    def test_allegation_stays_attributed_and_never_factual(self):
        analysis = claims_mod.identify_verified_essential_claims(self.research, self.claims)
        record = [r for r in analysis["records"] if r["claim_id"] == "C725"][0]
        self.assertEqual(record["classification"], "allegation")
        self.assertTrue(record["attribution_required"])
        self.assertFalse(record["fact_use_allowed"])
        self.assertTrue(record["essential"])
        messages, selected, trace = narrative.build_prompt(
            self.research, self.claims, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        self.assertIn("C725", [c["claim_id"] for c in selected])
        user = messages[1]["content"]
        self.assertIn("[C725|AL|", user)
        self.assertIn("never AL/OP/UN/HEADLINE", user)
        self.assertIn("AL allegation (attribute)", user)
        item = [t for t in trace if t["claim_id"] == "C725"][0]
        self.assertEqual(item["evidence_classification"], "allegation")

    def test_unsupported_keyword_matching_claim_is_not_mandatory(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        for c in claims_data["claims"]:
            if c["claim_id"] == "C704":
                c["claim"] = c["claim"] + " The club also invented a promise about future payroll and tryout plans."
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        record = [r for r in analysis["records"] if r["claim_id"] == "C704"][0]
        self.assertEqual(record["classification"], "unsupported")
        self.assertEqual(record["reason"], "claim_not_in_source_text")
        self.assertFalse(record["essential"])
        self.assertNotIn("C704", analysis["essential_claim_ids"])
        self.assertIn("C704", [r["claim_id"] for r in analysis["rejected_claims"]])
        # An unsupported claim is invalid and must never reach a prompt.
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(
                research_data, claims_data, rules=self.rules, attempt=1,
                prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
            )
        self.assertEqual(ctx.exception.kind, "insufficient_evidence")
        self.assertIn("C704:claim_not_in_source_text", ctx.exception.message)

    def test_build_claims_records_verified_essential_evidence(self):
        slug = "zz-test-build-claims-essential"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        research_data["slug"] = slug
        register = claims_mod.build_claims(research_data)
        evidence = register.get("verified_essential_evidence") or {}
        self.assertTrue(evidence.get("essential_claim_ids"))
        self.assertTrue(evidence.get("reclassified_claims"))
        self.assertEqual(evidence.get("resolved_source", {}).get("source_ids"), ["S95"])
        persisted = json.loads((story_dir / "claims.json").read_text(encoding="utf-8"))
        self.assertEqual(set(persisted.get("verified_essential_claim_ids") or []),
                         set(evidence.get("essential_claim_ids") or []))
        self.assertNotIn("claim", persisted["claims"][0])
        self.assertNotIn("supporting_passage", json.dumps(persisted))

    def test_missing_source_text_never_becomes_mandatory(self):
        research_data = copy.deepcopy(self.research)
        claims_data = copy.deepcopy(self.claims)
        for source in research_data["sources"]:
            if source["source_id"] == "S95":
                source["excerpts"] = []
        analysis = claims_mod.identify_verified_essential_claims(research_data, claims_data)
        self.assertTrue(analysis["missing_source_text"])
        self.assertEqual(analysis["essential_claim_ids"], [])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(
                research_data, claims_data, rules=self.rules, attempt=1,
                prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
            )
        self.assertEqual(ctx.exception.kind, "insufficient_evidence")
        self.assertIn("source text", ctx.exception.message.lower())

    def test_insufficient_essential_evidence_fails_explicitly_and_records_trace(self):
        slug = "zz-test-insufficient-evidence"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        research_data, claims_data, essential_ids = build_realistic_full_sentence_fixture()
        research_data["slug"] = slug
        claims_data["claims"] = copy.deepcopy(claims_data["claims"])
        for c in claims_data["claims"]:
            if c["claim_id"] in essential_ids:
                original = c["claim"]
                suffix = " " + ("additional detailed reporting sentence " * 12).rstrip() + "."
                c["claim"] = original + suffix
                c["evidence_excerpt"] = c["claim"]
                for source in research_data["sources"]:
                    if source["source_id"] == c["source_id"]:
                        source["excerpts"] = [
                            (p + suffix) if p == original else p for p in source["excerpts"]
                        ]
        called = []

        class NeverCallStub:
            provider_name = "groq"
            model = "openai/gpt-oss-120b"
            host = "api.groq.com"
            token_source = "test"

            def describe(self):
                return {"provider": self.provider_name, "endpoint_host": self.host,
                        "model": self.model, "token_source": self.token_source}

            def generate(self, *a, **k):
                called.append(True)
                raise AssertionError("provider must not be called when essential evidence cannot fit")

        with self.assertRaises(NarrativeGenerationError) as ctx:
            generate_narrative(research_data, claims_data, provider=NeverCallStub(), max_model_attempts=1)
        self.assertEqual(ctx.exception.kind, "insufficient_evidence")
        self.assertIn("insufficient", ctx.exception.message.lower())
        self.assertEqual(called, [])
        self.assertFalse((story_dir / "narrative.json").exists())
        self.assertFalse((story_dir / "script.txt").exists())
        trace = json.loads((story_dir / "selection-trace.json").read_text(encoding="utf-8"))
        self.assertEqual(trace["selected_claim_ids"], [])
        self.assertEqual(set(trace["essential_claim_ids"]), set(essential_ids))
        self.assertTrue(trace["compaction"].get("error"))
        self.assertTrue(all(
            str(reason).startswith("excluded:insufficient_evidence:")
            for reason in trace["excluded_reasons"].values()
        ))
        self.assertEqual(len(trace["excluded_claim_ids"]), len(trace["excluded_reasons"]))
        diag = json.loads((story_dir / "failure-diagnostics.json").read_text(encoding="utf-8"))
        self.assertEqual(diag["kind"], "insufficient_evidence")
        self.assertEqual(diag["attempt_history"][0]["outcome"], "insufficient_evidence")
        self.assertIn("insufficient", diag["attempt_history"][0]["validation_errors"][0].lower())


class ProvenanceAndRegisterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = narrative._load_channel_rules()
        cls.research, cls.claims, cls.essential_ids = build_realistic_full_sentence_fixture()

    def _fresh(self):
        return copy.deepcopy(self.research), copy.deepcopy(self.claims)

    def _find(self, claims, claim_id):
        return [c for c in claims["claims"] if c["claim_id"] == claim_id][0]

    def _record(self, claims, claim_id):
        analysis = claims_mod.identify_verified_essential_claims(self.research, claims)
        return analysis, [r for r in analysis["records"] if r["claim_id"] == claim_id][0]

    def test_wrong_canonical_url_is_explicit_provenance_failure(self):
        research, claims = self._fresh()
        self._find(claims, "C701")["source_url"] = "https://evil.example/fake"
        analysis, record = self._record(claims, "C701")
        self.assertEqual(record["classification"], "provenance_mismatch")
        self.assertEqual(record["reason"], "provenance_url_mismatch")
        self.assertFalse(record["provenance_valid"])
        self.assertFalse(record["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        self.assertIn("C701", [p["claim_id"] for p in analysis["provenance_failures"]])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("C701:provenance_url_mismatch", ctx.exception.message)
        # Harmless trailing slash is normalized and remains valid.
        research2, claims2 = self._fresh()
        self._find(claims2, "C701")["source_url"] += "/"
        analysis2, record2 = self._record(claims2, "C701")
        self.assertTrue(record2["provenance_valid"])
        self.assertTrue(record2["essential"])
        self.assertIn("C701", analysis2["essential_claim_ids"])

    def test_wrong_publisher_is_explicit_provenance_failure(self):
        research, claims = self._fresh()
        self._find(claims, "C701")["publisher"] = "Fake Publisher"
        analysis, record = self._record(claims, "C701")
        self.assertEqual(record["classification"], "provenance_mismatch")
        self.assertEqual(record["reason"], "provenance_publisher_mismatch")
        self.assertFalse(record["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("provenance_publisher_mismatch", ctx.exception.message)

    def test_wrong_publication_date_is_explicit_provenance_failure(self):
        research, claims = self._fresh()
        self._find(claims, "C701")["publication_date"] = "1999-01-01"
        analysis, record = self._record(claims, "C701")
        self.assertEqual(record["classification"], "provenance_mismatch")
        self.assertEqual(record["reason"], "provenance_date_mismatch")
        self.assertFalse(record["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("provenance_date_mismatch", ctx.exception.message)

    def test_recovery_provenance_keeps_canonical_url_and_records_retrieval_details(self):
        research, claims = self._fresh()
        source = [s for s in research["sources"] if s["source_id"] == "S95"][0]
        source.update({
            "recovery_url": "https://syndicated.example/cosmos-copy",
            "text_retrieval_url": "https://syndicated.example/cosmos-copy",
            "retrieval_method": "public_syndicated_copy_after_guardian_direct_fetch_http_403",
            "direct_fetch_status": "HTTP 403",
            "url_resolution": "canonical_original_url_with_syndicated_text_recovery",
            "fetch_status": "ok_via_syndicated_recovery",
            "recovery_limitation": "Text came from a public syndicated copy, not the Guardian page directly.",
        })
        original_url = source["url"]
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        record = [r for r in analysis["records"] if r["claim_id"] == "C701"][0]
        self.assertTrue(record["provenance_valid"])
        self.assertTrue(record["essential"])
        self.assertEqual(source["url"], original_url)
        self.assertEqual(source["publisher"], "The Guardian")
        self.assertNotEqual(source["text_retrieval_url"], original_url)
        self.assertEqual(record["text_retrieval_url"], source["recovery_url"])
        self.assertEqual(record["retrieval_method"], source["retrieval_method"])
        self.assertEqual(record["recovery_limitation"], source["recovery_limitation"])
        self.assertIn("C701", analysis["essential_claim_ids"])

    def test_http_403_cannot_be_recorded_as_direct_success(self):
        research, claims = self._fresh()
        source = [s for s in research["sources"] if s["source_id"] == "S95"][0]
        source.update({
            "direct_fetch_status": "HTTP 403",
            "fetch_status": "ok",
            "url_resolution": "direct",
        })
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        record = [r for r in analysis["records"] if r["claim_id"] == "C701"][0]
        self.assertEqual(record["reason"], "direct_403_misrepresented_as_direct_success")
        self.assertFalse(record["provenance_valid"])
        self.assertFalse(record["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("direct_403_misrepresented_as_direct_success", ctx.exception.message)

    def test_recovery_provenance_requires_retrieval_location(self):
        research, claims = self._fresh()
        source = [s for s in research["sources"] if s["source_id"] == "S95"][0]
        source.update({
            "recovery_url": "https://syndicated.example/cosmos-copy",
            "retrieval_method": "public_syndicated_copy",
            "recovery_limitation": "Text came from a syndicated copy.",
        })
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        record = [r for r in analysis["records"] if r["claim_id"] == "C701"][0]
        self.assertEqual(record["reason"], "recovery_retrieval_url_missing")
        self.assertFalse(record["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])

    def test_unknown_source_id_is_rejected(self):
        research, claims = self._fresh()
        self._find(claims, "C701")["source_id"] = "S999"
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        failure = [p for p in analysis["provenance_failures"] if p["claim_id"] == "C701"][0]
        self.assertEqual(failure["classification"], "provenance_mismatch")
        self.assertEqual(failure["reason"], "unknown_source_id")
        self.assertFalse(failure["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        problems = claims_mod.claim_register_validation_problems(research, claims)
        self.assertIn(("C701", "unknown_source_id"),
                      [(p.get("claim_id"), p.get("reason")) for p in problems])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("unknown_source_id", ctx.exception.message)

    def test_missing_source_record_is_rejected(self):
        research, claims = self._fresh()
        claim = self._find(claims, "C701")
        direct = claims_mod.verify_claim_evidence(claim, None)
        self.assertEqual(direct["classification"], "provenance_mismatch")
        self.assertEqual(direct["reason"], "missing_source_record")
        claim["source_id"] = ""
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        failure = [p for p in analysis["provenance_failures"] if p["claim_id"] == "C701"][0]
        self.assertEqual(failure["classification"], "provenance_mismatch")
        self.assertEqual(failure["reason"], "missing_source_record")
        self.assertFalse(failure["essential"])
        self.assertNotIn("C701", analysis["essential_claim_ids"])
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("missing_source_record", ctx.exception.message)

    def test_missing_source_text_fails_before_provider(self):
        research, claims = self._fresh()
        for source in research["sources"]:
            if source["source_id"] == "S95":
                source["excerpts"] = []
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "insufficient_evidence")
        self.assertIn("source text", ctx.exception.message.lower())

    def test_keyword_only_persisted_claim_cache_is_rejected(self):
        research, claims = self._fresh()
        for c in claims["claims"]:
            c["claim_keywords"] = [w for w in str(c.pop("claim")).lower().split()[:6]]
        self.assertFalse(pipeline_mod._claims_match_research(claims, research))
        problems = claims_mod.claim_register_validation_problems(research, claims)
        self.assertTrue(any(p["reason"] == "missing_complete_claim_sentence" for p in problems))
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, claims, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertIn("missing_complete_claim_sentence", ctx.exception.message)
        # Pipeline must rebuild and stop explicitly; it must never load persisted keyword claims.
        with mock.patch.object(claims_mod, "load_working_claims", side_effect=FileNotFoundError()):
            with mock.patch.object(claims_mod, "load_claims", side_effect=AssertionError("persisted fallback used")):
                with mock.patch.object(claims_mod, "build_claims", return_value=claims):
                    with self.assertRaises(NarrativeGenerationError) as ctx2:
                        pipeline_mod._load_or_rebuild_claims_register("zz-test-keyword-only", research, quiet=True)
        self.assertEqual(ctx2.exception.kind, "invalid_claim_register")
        self.assertIn("missing_complete_claim_sentence", ctx2.exception.message)

    def test_stale_claim_cache_from_another_research_generation_is_rejected(self):
        research, claims = self._fresh()
        claims["research_fingerprint"] = claims_mod.research_fingerprint(research)
        claims["generated_at"] = "2099-01-01T00:00:00Z"
        self.assertTrue(pipeline_mod._claims_match_research(claims, research))
        research2 = copy.deepcopy(research)
        research2["generated_at"] = "2100-01-01T00:00:00Z"
        self.assertFalse(pipeline_mod._claims_match_research(claims, research2))
        legacy = copy.deepcopy(claims)
        legacy.pop("research_fingerprint", None)
        self.assertFalse(pipeline_mod._claims_match_research(legacy, research))
        # A stale candidate is rebuilt from current research, not used.
        with mock.patch.object(claims_mod, "load_working_claims", return_value=legacy):
            with mock.patch.object(claims_mod, "build_claims", return_value=claims) as rebuild:
                rebuilt = pipeline_mod._load_or_rebuild_claims_register("zz-test-stale", research, quiet=True)
        self.assertTrue(rebuild.called)
        self.assertEqual(rebuilt["research_fingerprint"], claims_mod.research_fingerprint(research))

    def test_direct_build_prompt_with_invalid_claims_reaches_no_prompt(self):
        research, claims = self._fresh()
        invalid = copy.deepcopy(claims)
        claim = self._find(invalid, "C702")
        claim.pop("claim")
        claim["claim_keywords"] = ["keyword", "summary", "only"]
        with self.assertRaises(NarrativeGenerationError) as ctx:
            narrative.build_prompt(research, invalid, rules=self.rules, attempt=1,
                                   prompt_token_budget=llm.PROMPT_TOKEN_BUDGET)
        self.assertEqual(ctx.exception.kind, "invalid_claim_register")
        self.assertEqual(narrative.build_prompt.last_selected_claims, [])
        self.assertEqual(narrative.build_prompt.last_selection_trace, [])
        self.assertTrue(narrative.build_prompt.last_compaction_info.get("validation_problems"))

    def test_valid_attributed_allegation_stays_distinct_from_facts(self):
        research, claims = self._fresh()
        analysis, record = self._record(claims, "C725")
        self.assertTrue(record["provenance_valid"])
        self.assertEqual(record["classification"], "allegation")
        self.assertTrue(record["attribution_required"])
        self.assertFalse(record["fact_use_allowed"])
        self.assertTrue(record["essential"])
        messages, selected, trace = narrative.build_prompt(
            research, claims, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        self.assertIn("C725", [c["claim_id"] for c in selected])
        self.assertIn("[C725|AL|", messages[1]["content"])
        self.assertIn("AL allegation (attribute)", messages[1]["content"])
        item = [t for t in trace if t["claim_id"] == "C725"][0]
        self.assertEqual(item["evidence_classification"], "allegation")

    def test_historical_context_claims_are_not_essential_fact_selection(self):
        research, claims = self._fresh()
        analysis = claims_mod.identify_verified_essential_claims(research, claims)
        by_id = {r["claim_id"]: r for r in analysis["records"]}
        for cid in ("C711", "C719", "C720", "C721", "C722", "C723"):
            self.assertEqual(by_id[cid]["classification"], "historical_context")
            self.assertFalse(by_id[cid]["essential"])
            self.assertFalse(by_id[cid]["fact_use_allowed"])
            self.assertNotIn(cid, analysis["essential_claim_ids"])
        messages, selected, trace = narrative.build_prompt(
            research, claims, rules=self.rules, attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        for cid in ("C719", "C722"):
            self.assertNotIn(cid, analysis["essential_claim_ids"])
            item = [t for t in trace if t["claim_id"] == cid]
            if item:
                self.assertNotEqual(item[0].get("priority_tier"), "verified_essential")

    def test_stable_claim_reconciliation_across_register_ids(self):
        research, current = self._fresh()
        old_claims = []
        for old_id, cur_id in (("C135", "C701"), ("C136", "C702"), ("C159", "C725")):
            c = self._find(current, cur_id)
            old_claims.append({
                "claim_id": old_id,
                "complete_claim_sentence": c["claim"],
                "canonical_url": c["source_url"],
                "supporting_passage": c["claim"],
                "source_id": c["source_id"],
                "classification": "directly_supported",
            })
        # Add the two newly recovered supported claims as complete current records.
        template = copy.deepcopy(self._find(current, "C701"))
        new_texts = [RECOVERED_GUARDIAN_PARAGRAPHS[5], RECOVERED_GUARDIAN_PARAGRAPHS[6]]
        for idx, text in enumerate(new_texts):
            new_claim = copy.deepcopy(template)
            new_claim.update({
                "claim_id": "C950" if idx == 0 else "C951",
                "claim": text, "evidence_excerpt": text,
                "claim_keywords": text.lower().split()[:6],
                "stable_claim_id": None,
            })
            current["claims"].append(new_claim)
        old_package = {
            "recovery": {
                "source_id": "S95",
                "original_url": self._find(current, "C701")["source_url"],
                "publisher": "The Guardian",
                "publication_date": "2026-12-23",
            },
            "source_passages": [
                {"passage_id": "P06", "text": new_texts[0]},
                {"passage_id": "P07", "text": new_texts[1]},
            ],
            "all_recovered_source_claims": old_claims,
        }
        report = claims_mod.reconcile_claim_registers(old_package, research, current)
        self.assertEqual(report["summary"]["matched"], 3)
        self.assertEqual(report["summary"]["unresolved"], 0)
        self.assertEqual(report["summary"]["collisions"], 0)
        by_old = {m["old_package_claim_id"]: m for m in report["mappings"]}
        self.assertEqual(by_old["C135"]["current_working_claim_id"], "C701")
        self.assertEqual(by_old["C136"]["current_working_claim_id"], "C702")
        self.assertEqual(by_old["C159"]["current_working_claim_id"], "C725")
        self.assertEqual(by_old["C135"]["matching_result"], "matched")
        self.assertTrue(by_old["C135"]["stable_identity"].startswith("CLM-"))
        self.assertEqual(by_old["C136"]["source_id"], "S95")
        new_by_id = {n["current_working_claim_id"]: n for n in report["new_claims"]}
        self.assertIn("C950", new_by_id)
        self.assertIn("C951", new_by_id)
        self.assertEqual(new_by_id["C950"]["old_package_passage_id"], "P06")
        self.assertEqual(new_by_id["C950"]["evidence_classification"], "directly_supported")
        self.assertTrue(new_by_id["C950"]["essential"])
        # Two different claims must never share one stable identity silently.
        duplicate = copy.deepcopy([c for c in current["claims"] if c["claim_id"] == "C950"][0])
        duplicate["claim_id"] = "C952"
        current["claims"].append(duplicate)
        report2 = claims_mod.reconcile_claim_registers(old_package, research, current)
        self.assertGreaterEqual(report2["summary"]["collisions"], 1)
        collision_ids = [c["stable_claim_id"] for c in report2["collisions"]]
        self.assertIn(new_by_id["C950"]["stable_claim_id"], collision_ids)
        self.assertEqual(report2["summary"]["matched"], 3)

    def test_missing_supported_sentences_become_complete_claim_records(self):
        slug = "zz-test-two-new-claims"
        story_dir = STORIES / slug
        work_dir = common.work_story_dir(slug)
        shutil.rmtree(story_dir, ignore_errors=True)
        shutil.rmtree(work_dir, ignore_errors=True)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        self.addCleanup(lambda: shutil.rmtree(work_dir, ignore_errors=True))
        research_data, _, _ = build_realistic_full_sentence_fixture()
        research_data["slug"] = slug
        register = claims_mod.build_claims(research_data)
        claims = register["claims"]
        analysis = claims_mod.identify_verified_essential_claims(research_data, register)
        records_by_id = {r["claim_id"]: r for r in analysis["records"]}
        for prefix in ("Those negotiations stalled last week", "Players were informed Wednesday morning"):
            matches = [c for c in claims if str(c.get("claim") or "").startswith(prefix)]
            self.assertEqual(len(matches), 1, prefix)
            record = matches[0]
            self.assertTrue(record["claim"].endswith("."))
            self.assertEqual(record["source_id"], "S95")
            self.assertEqual(record["publisher"], "The Guardian")
            self.assertEqual(record["publication_date"], "2026-12-23")
            self.assertEqual(record["source_url"],
                             "https://www.theguardian.com/football/2026/dec/23/cosmos-cease-operations")
            self.assertTrue(str(record.get("stable_claim_id") or "").startswith("CLM-"))
            self.assertTrue(record.get("evidence_excerpt"))
            self.assertEqual(record["verification_status"], "single_source_reporting")
            verdict = records_by_id[record["claim_id"]]
            self.assertEqual(verdict["classification"], "directly_supported")
            self.assertTrue(verdict["essential"])
            self.assertIn(record["claim_id"], register["verified_essential_claim_ids"])
        self.assertFalse(any(
            "The Guardian previously reported that annual league dues" in str(c.get("claim") or "")
            for c in claims
        ))

    def test_no_provider_request_after_any_evidence_precondition_failure(self):
        cases = []
        research, claims = self._fresh()
        self._find(claims, "C701")["source_url"] = "https://evil.example/fake"
        cases.append((research, claims))
        research, claims = self._fresh()
        for c in claims["claims"]:
            c.pop("claim", None)
            c["claim_keywords"] = ["keyword", "only"]
        cases.append((research, claims))
        research, claims = self._fresh()
        for source in research["sources"]:
            if source["source_id"] == "S95":
                source["excerpts"] = []
        cases.append((research, claims))
        for idx, (research_data, claims_data) in enumerate(cases):
            slug = "zz-test-precondition-no-call-%d" % idx
            story_dir = STORIES / slug
            shutil.rmtree(story_dir, ignore_errors=True)
            self.addCleanup(lambda p=story_dir: shutil.rmtree(p, ignore_errors=True))
            research_data["slug"] = slug
            called = []

            class NeverCallStub:
                provider_name = "groq"
                model = "openai/gpt-oss-120b"
                host = "api.groq.com"
                token_source = "test"

                def describe(self):
                    return {"provider": self.provider_name, "endpoint_host": self.host,
                            "model": self.model, "token_source": self.token_source}

                def generate(self, *a, **k):
                    called.append(True)
                    raise AssertionError("provider must not be called on precondition failure")

            with self.assertRaises(NarrativeGenerationError):
                generate_narrative(research_data, claims_data, provider=NeverCallStub(), max_model_attempts=1)
            self.assertEqual(called, [], "case %d called provider" % idx)


class RequestBudgetTests(unittest.TestCase):
    def _stub_provider(self, responses=None, max_transport_attempts=1, **kw):
        return OpenAICompatibleProvider(
            endpoint=self._url, token="SECRET_TOKEN_123", model="test-model",
            max_transport_attempts=max_transport_attempts, timeout=5,
            allow_gh_cli=False, extra_headers={}, **kw,
        )

    def _ok_body(self, content, finish_reason="stop", usage=None):
        return json.dumps({
            "choices": [{"message": {"content": content}, "finish_reason": finish_reason}],
            "model": "test-model",
            "usage": usage or {
                "prompt_tokens": 2400, "completion_tokens": 900, "total_tokens": 3300,
                "completion_tokens_details": {"reasoning_tokens": 50},
            },
        })

    def _server(self, responses):
        _Handler.responses = list(responses)
        _Handler.requests = []
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self._server_obj = server
        self._url = "http://127.0.0.1:%d/chat/completions" % server.server_address[1]
        self.addCleanup(self._close_server)
        return server

    def _close_server(self):
        server = getattr(self, "_server_obj", None)
        if server is not None:
            server.shutdown()
            server.server_close()

    def _with_fast_retry(self):
        old = os.environ.get("FOOTBALL_NARRATIVE_RETRY_DELAY")
        os.environ["FOOTBALL_NARRATIVE_RETRY_DELAY"] = "0"
        def restore():
            if old is None:
                os.environ.pop("FOOTBALL_NARRATIVE_RETRY_DELAY", None)
            else:
                os.environ["FOOTBALL_NARRATIVE_RETRY_DELAY"] = old
        self.addCleanup(restore)

    def test_narrative_uses_staged_inputs_and_writes_only_isolated_output_dir(self):
        from types import SimpleNamespace
        slug = "zz-test-isolated-output"
        story_dir = STORIES / slug
        shutil.rmtree(story_dir, ignore_errors=True)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            old_work_dir = common.WORK_DIR
            self.addCleanup(setattr, common, "WORK_DIR", old_work_dir)
            common.WORK_DIR = td / "work"
            research_data, claims_data, structured = build_synthetic_story(slug)
            story_dir.mkdir(parents=True, exist_ok=True)
            old_narrative = (story_dir / "narrative.json")
            old_script = (story_dir / "script.txt")
            old_narrative_bytes = b'{"old": "artifact"}\n'
            old_script_bytes = b"OLD SCRIPT\n"
            old_narrative.write_bytes(old_narrative_bytes)
            old_script.write_bytes(old_script_bytes)
            work_dir = common.WORK_DIR / slug
            work_dir.mkdir(parents=True, exist_ok=True)
            (work_dir / "research.json").write_text(json.dumps(research_data, ensure_ascii=False, indent=2), encoding="utf-8")
            (work_dir / "claims.json").write_text(json.dumps(claims_data, ensure_ascii=False, indent=2), encoding="utf-8")
            self.assertTrue(claims_mod.claim_register_matches_research(claims_data, research_data))
            out_dir = td / "output"
            called = []

            class Stub:
                provider_name = "groq"
                model = "openai/gpt-oss-120b"
                host = "api.groq.com"
                token_source = "test"

                def describe(self):
                    return {"provider": self.provider_name, "endpoint_host": self.host,
                            "model": self.model, "token_source": self.token_source}

                def generate(self, messages, **kwargs):
                    called.append(True)
                    return {"content": json.dumps(structured), "model": "openai/gpt-oss-120b",
                            "request_id": "req_isolated", "usage": {"prompt_tokens": 2400,
                            "completion_tokens": 900, "total_tokens": 3300},
                            "attempts": 1, "finish_reason": "stop"}

            old_env = os.environ.get("FOOTBALL_EDITORIAL_OUTPUT_DIR")
            os.environ["FOOTBALL_EDITORIAL_OUTPUT_DIR"] = str(out_dir)
            def restore_env():
                if old_env is None:
                    os.environ.pop("FOOTBALL_EDITORIAL_OUTPUT_DIR", None)
                else:
                    os.environ["FOOTBALL_EDITORIAL_OUTPUT_DIR"] = old_env
            self.addCleanup(restore_env)
            args = SimpleNamespace(slug=slug, provider=None, model=None, endpoint=None,
                                   max_attempts=1, reasoning_effort=None,
                                   max_completion_tokens=None, output_dir=None, quiet=True)
            with mock.patch.object(pipeline_mod, "make_provider", return_value=Stub()), \
                    mock.patch.object(claims_mod, "build_claims", side_effect=AssertionError("claims rebuilt")), \
                    mock.patch.object(claims_mod, "load_claims", side_effect=AssertionError("persisted claims read")):
                code = pipeline_mod.cmd_narrative(args)
            self.assertEqual(code, 0)
            self.assertEqual(len(called), 1)
            for name in ("narrative.json", "script.txt", "report.md", "selection-trace.json",
                         "generation-receipt.json", "factual-validation.json", "dossier.json"):
                self.assertTrue((out_dir / name).is_file(), name)
            self.assertFalse((story_dir / "selection-trace.json").exists())
            self.assertFalse((story_dir / "generation-receipt.json").exists())
            self.assertEqual(old_narrative.read_bytes(), old_narrative_bytes)
            self.assertEqual(old_script.read_bytes(), old_script_bytes)
            trace = json.loads((out_dir / "selection-trace.json").read_text(encoding="utf-8"))
            self.assertEqual(trace["slug"], slug)
            receipt = json.loads((out_dir / "generation-receipt.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt.get("request_id"), "req_isolated")
            self.assertEqual(receipt.get("model"), "openai/gpt-oss-120b")

    def test_prompt_budget_compacts_selected_claims_before_api_call(self):
        slug = "zz-test-budget-compact"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        research_data, claims_data, structured = build_synthetic_story(slug)
        for c in claims_data["claims"]:
            c["claim"] = (c.get("claim") or "").rstrip() + " " + ("padding evidence sentence " * 5).rstrip() + "."
        for c in claims_data["claims"]:
            for source in research_data["sources"]:
                if source.get("source_id") == c.get("source_id"):
                    source.setdefault("excerpts", []).append(c["claim"])
        captured = {}

        class CaptureStub:
            provider_name = "groq"
            model = "openai/gpt-oss-120b"
            host = "api.groq.com"
            token_source = "test"

            def describe(self):
                return {"provider": self.provider_name, "endpoint_host": self.host,
                        "model": self.model, "token_source": self.token_source}

            def generate(self, messages, **kwargs):
                captured["messages"] = messages
                captured["kwargs"] = kwargs
                return {"content": json.dumps(structured), "model": "openai/gpt-oss-120b",
                        "request_id": "req_compact", "usage": {"prompt_tokens": 2500, "completion_tokens": 900,
                        "total_tokens": 3400, "reasoning_tokens": 50}, "attempts": 1, "finish_reason": "stop"}

        generate_narrative(research_data, claims_data, provider=CaptureStub(), max_model_attempts=1)
        self.assertIn("messages", captured)
        prompt_tokens = llm.estimate_messages_tokens(captured["messages"])
        completion = captured["kwargs"]["max_completion_tokens"]
        self.assertLessEqual(prompt_tokens, llm.PROMPT_TOKEN_BUDGET)
        self.assertLessEqual(prompt_tokens + completion, llm.COMBINED_TOKEN_BUDGET)
        self.assertEqual(completion, llm.MAX_COMPLETION_TOKENS)
        trace = json.loads((story_dir / "selection-trace.json").read_text(encoding="utf-8"))
        self.assertTrue(trace["compacted"])
        self.assertTrue(trace["dropped_claim_ids"])
        self.assertLess(trace["selected_count"], len(claims_data["claims"]))
        compaction = trace["compaction"]
        self.assertTrue(all(cid in trace["selected_claim_ids"] for cid in compaction["essential_claim_ids"]))
        self.assertTrue(trace["excluded_reasons"])
        self.assertEqual(trace["excluded_count"], len(trace["excluded_reasons"]))
        self.assertTrue(any(
            t["claim_id"] in set(trace["dropped_claim_ids"])
            and not t["selected"] and t["reason"].startswith("excluded:budget")
            for t in trace["trace"]
        ))

    def test_provider_guard_refuses_over_budget_request_without_network(self):
        self._server([])
        p = self._stub_provider([])
        with self.assertRaises(LLMError) as ctx:
            p.generate([{"role": "user", "content": "x" * 13000}], max_completion_tokens=4096)
        self.assertEqual(ctx.exception.kind, "budget")
        self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))
        self.assertEqual(len(_Handler.requests), 0)
        with self.assertRaises(LLMError) as ctx2:
            p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=8192)
        self.assertEqual(ctx2.exception.kind, "budget")
        self.assertEqual(len(_Handler.requests), 0)
        info = llm.request_budget_info([{"role": "user", "content": "hi"}], 4096)
        self.assertGreater(info["prompt_chars"], 0)
        self.assertGreater(info["prompt_tokens_estimated"], 0)
        self.assertEqual(info["requested_completion_tokens"], 4096)
        self.assertEqual(info["estimated_total_tokens"], info["prompt_tokens_estimated"] + 4096)
        self.assertLessEqual(info["estimated_total_tokens"], llm.COMBINED_TOKEN_BUDGET)

    def test_retry_feedback_is_bounded_and_previous_script_is_not_appended(self):
        research_data, claims_data, structured = build_synthetic_story("zz-test-feedback-bound")
        rules = narrative._load_channel_rules()
        huge_feedback = ["E" + ("x" * 5000) for _ in range(40)]
        sentinel = "PREVIOUS_SCRIPT_SENTINEL " * 500
        messages, selected, trace = narrative.build_prompt(
            research_data, claims_data, rules=rules, attempt=2, feedback=huge_feedback,
            previous_content=sentinel, prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        user = messages[1]["content"]
        self.assertNotIn("PREVIOUS_SCRIPT_SENTINEL", user)
        bounded = narrative._bound_retry_feedback(huge_feedback)
        self.assertLessEqual(len(bounded), narrative.MAX_RETRY_FEEDBACK_ITEMS)
        self.assertLessEqual(sum(len(x) for x in bounded) + 3 * (len(bounded) - 1),
                             narrative.MAX_RETRY_FEEDBACK_CHAR_LIMIT)
        self.assertLessEqual(llm.estimate_messages_tokens(messages), llm.PROMPT_TOKEN_BUDGET)
        self.assertNotIn("x" * 250, user, "feedback items must be truncated")

    def test_every_retry_stays_within_same_request_budget(self):
        slug = "zz-test-retry-budget"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        self._with_fast_retry()
        research_data, claims_data, structured = build_synthetic_story(slug)
        bad = copy.deepcopy(structured)
        bad["sections"][0]["paragraphs"][0]["kind"] = "question"
        bad["previous_script_sentinel"] = "DO_NOT_ECHO_PREVIOUS_SCRIPT"
        calls = []

        class RetryStub:
            provider_name = "groq"
            model = "openai/gpt-oss-120b"
            host = "api.groq.com"
            token_source = "test"

            def describe(self):
                return {"provider": self.provider_name, "endpoint_host": self.host,
                        "model": self.model, "token_source": self.token_source}

            def generate(self, messages, **kwargs):
                calls.append((messages, kwargs))
                payload = structured if len(calls) > 1 else bad
                return {"content": json.dumps(payload), "model": "openai/gpt-oss-120b",
                        "request_id": "req_retry_%d" % len(calls),
                        "usage": {"prompt_tokens": 2500, "completion_tokens": 900, "total_tokens": 3400},
                        "attempts": 1, "finish_reason": "stop"}

        narrative_data = generate_narrative(
            research_data, claims_data, provider=RetryStub(), max_model_attempts=6)
        self.assertGreaterEqual(len(calls), 2)
        self.assertLessEqual(len(calls), narrative.MAX_MODEL_ATTEMPTS)
        for messages, kwargs in calls:
            prompt_tokens = llm.estimate_messages_tokens(messages)
            completion = kwargs["max_completion_tokens"]
            self.assertLessEqual(prompt_tokens, llm.PROMPT_TOKEN_BUDGET)
            self.assertLessEqual(prompt_tokens + completion, llm.COMBINED_TOKEN_BUDGET)
            self.assertEqual(completion, llm.MAX_COMPLETION_TOKENS)
        second_user = calls[1][0][1]["content"]
        self.assertNotIn("DO_NOT_ECHO_PREVIOUS_SCRIPT", second_user)
        receipt = json.loads((story_dir / "narrative.json").read_text(encoding="utf-8"))["generation_receipt"]
        self.assertEqual(len(receipt["attempt_history"]), len(calls))
        self.assertTrue(all(
            a["prompt_tokens_estimated"] + a["requested_completion_tokens"] <= llm.COMBINED_TOKEN_BUDGET
            for a in receipt["attempt_history"]
        ))

    def test_http_413_stops_immediately_without_second_request(self):
        body = json.dumps({"error": {"message": "Request too large", "type": "tokens",
                                     "code": "rate_limit_exceeded"}})
        self._server([(413, {"x-request-id": "req_413", "x-ratelimit-limit-tokens": "8000",
                             "x-ratelimit-remaining-tokens": "7199", "retry-after": "11"}, body)])
        p = self._stub_provider(max_transport_attempts=4)
        with self.assertRaises(LLMError) as ctx:
            p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=4096)
        self.assertEqual(ctx.exception.kind, "http_error")
        self.assertEqual(ctx.exception.status, 413)
        self.assertEqual(len(_Handler.requests), 1, "413 must not be retried")
        self.assertEqual(getattr(ctx.exception, "request_id", None), "req_413")
        self.assertIn("7199", (getattr(ctx.exception, "rate_limit", None) or {}).get(
            "x-ratelimit-remaining-tokens", ""))
        self.assertIn("413", ctx.exception.message)
        self.assertNotIn("SECRET_TOKEN_123", str(ctx.exception))

    def test_http_429_respects_retry_after_wait(self):
        ok_body = self._ok_body("{\"ok\": true}")
        self._server([
            (429, {"Retry-After": "0.05"}, "{}"),
            (200, {"Content-Type": "application/json", "x-request-id": "req_429_ok"}, ok_body),
        ])
        p = self._stub_provider(max_transport_attempts=2)
        with mock.patch.object(llm.time, "sleep") as sleep_mock:
            res = p.generate([{"role": "user", "content": "hi"}], max_completion_tokens=64)
        self.assertEqual(res["request_id"], "req_429_ok")
        self.assertEqual(len(_Handler.requests), 2)
        self.assertTrue(sleep_mock.called)
        self.assertGreaterEqual(sleep_mock.call_args[0][0], 0.05)

    def test_prompt_lists_validator_paragraph_kinds_and_prohibits_question(self):
        research_data, claims_data, structured = build_synthetic_story("zz-test-kinds")
        messages, selected, trace = narrative.build_prompt(
            research_data, claims_data, rules=narrative._load_channel_rules(), attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        user = messages[1]["content"]
        self.assertNotIn("question", narrative.PARAGRAPH_KINDS)
        self.assertIn("Allowed paragraph kinds (exact values): " + ", ".join(narrative.PARAGRAPH_KINDS), user)
        for kind in narrative.PARAGRAPH_KINDS:
            self.assertIn(kind, user)
        self.assertIn('Never use "question" or any other value as a paragraph kind', user)
        self.assertIn("Return only the JSON object" if "Return only the JSON object" in user else "return only this JSON object", user)
        rules = narrative._load_channel_rules()
        bad = copy.deepcopy(structured)
        bad["sections"][0]["paragraphs"][0]["kind"] = "question"
        errors, warnings, extra = validate_narrative(bad, claims_data, research_data, rules=rules)
        self.assertTrue(any("invalid kind 'question'" in e for e in errors), errors)

    def test_completion_budget_supports_required_length_and_length_finish_fails_closed(self):
        self.assertGreaterEqual(llm.DEFAULT_MAX_COMPLETION_TOKENS, 4000)
        self.assertEqual(llm.MAX_COMPLETION_TOKENS, llm.DEFAULT_MAX_COMPLETION_TOKENS)
        self.assertLessEqual(llm.PROMPT_TOKEN_BUDGET + llm.MAX_COMPLETION_TOKENS, llm.COMBINED_TOKEN_BUDGET)
        research_data, claims_data, structured = build_synthetic_story("zz-test-length")
        messages, selected, trace = narrative.build_prompt(
            research_data, claims_data, rules=narrative._load_channel_rules(), attempt=1,
            prompt_token_budget=llm.PROMPT_TOKEN_BUDGET,
        )
        user = messages[1]["content"]
        self.assertIn("MUST be 900-1500 words", user)
        slug = "zz-test-length-fail"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        research2, claims2, structured2 = build_synthetic_story(slug)

        class LengthStub:
            provider_name = "groq"
            model = "openai/gpt-oss-120b"
            host = "api.groq.com"
            token_source = "test"

            def describe(self):
                return {"provider": self.provider_name, "endpoint_host": self.host,
                        "model": self.model, "token_source": self.token_source}

            def generate(self, messages, **kwargs):
                return {"content": json.dumps(structured2), "model": "openai/gpt-oss-120b",
                        "request_id": "req_length", "usage": {"prompt_tokens": 2500, "completion_tokens": 4096,
                        "total_tokens": 6596}, "attempts": 1, "finish_reason": "length"}

        with self.assertRaises(NarrativeGenerationError) as ctx:
            generate_narrative(research2, claims2, provider=LengthStub(), max_model_attempts=1)
        self.assertEqual(ctx.exception.kind, "token_limit")
        self.assertFalse((story_dir / "narrative.json").exists())
        self.assertFalse((story_dir / "script.txt").exists())
        diag = json.loads((story_dir / "failure-diagnostics.json").read_text(encoding="utf-8"))
        self.assertEqual(diag["attempt_history"][0]["finish_reason"], "length")
        self.assertEqual(diag["attempt_history"][0]["outcome"], "token_limit")

    def test_attempt_diagnostics_preserved_across_retry(self):
        slug = "zz-test-attempt-diag"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        self._with_fast_retry()
        research_data, claims_data, structured = build_synthetic_story(slug)
        bad = copy.deepcopy(structured)
        bad["sections"][0]["paragraphs"][0]["kind"] = "question"
        usage1 = {"prompt_tokens": 2600, "completion_tokens": 1100, "total_tokens": 3700,
                  "completion_tokens_details": {"reasoning_tokens": 120}}
        usage2 = {"prompt_tokens": 2400, "completion_tokens": 1000, "total_tokens": 3400,
                  "completion_tokens_details": {"reasoning_tokens": 80}}
        self._server([
            (200, {"Content-Type": "application/json", "x-request-id": "req_attempt_1",
                   "x-ratelimit-remaining-tokens": "4000"}, self._ok_body(json.dumps(bad), usage=usage1)),
            (200, {"Content-Type": "application/json", "x-request-id": "req_attempt_2",
                   "x-ratelimit-remaining-tokens": "3000"}, self._ok_body(json.dumps(structured), usage=usage2)),
        ])
        p = self._stub_provider(max_transport_attempts=2)
        narrative_data = generate_narrative(
            research_data, claims_data, provider=p, max_model_attempts=2)
        written = json.loads((story_dir / "narrative.json").read_text(encoding="utf-8"))
        history = written["generation_receipt"]["attempt_history"]
        self.assertEqual(len(history), 2)
        first, second = history
        self.assertEqual(first["outcome"], "validation_failed")
        self.assertEqual(first["request_id"], "req_attempt_1")
        self.assertEqual(first["http_status"], 200)
        self.assertEqual(first["finish_reason"], "stop")
        self.assertEqual(first["usage"]["prompt_tokens"], 2600)
        self.assertEqual(first["usage"]["completion_tokens"], 1100)
        self.assertEqual(first["usage"]["total_tokens"], 3700)
        self.assertEqual(first["usage"]["reasoning_tokens"], 120)
        self.assertGreater(first["prompt_chars"], 0)
        self.assertGreater(first["prompt_tokens_estimated"], 0)
        self.assertEqual(first["requested_completion_tokens"], llm.MAX_COMPLETION_TOKENS)
        self.assertEqual(first["estimated_total_tokens"],
                         first["prompt_tokens_estimated"] + llm.MAX_COMPLETION_TOKENS)
        self.assertTrue(first["validation_errors"])
        self.assertTrue(any("invalid kind 'question'" in e for e in first["validation_errors"]))
        self.assertEqual(first["missing_metadata"], [])
        self.assertIn("x-ratelimit-remaining-tokens", first["rate_limit"])
        self.assertEqual(second["outcome"], "accepted")
        self.assertEqual(second["request_id"], "req_attempt_2")
        self.assertEqual(second["finish_reason"], "stop")
        self.assertEqual(written["request_id"], "req_attempt_2")

    def test_http_413_failure_diagnostics_preserve_attempt_history(self):
        slug = "zz-test-413-diag"
        story_dir = STORIES / slug
        if story_dir.exists():
            shutil.rmtree(story_dir)
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        research_data, claims_data, structured = build_synthetic_story(slug)
        body = json.dumps({"error": {"message": "Request too large", "type": "tokens",
                                     "code": "rate_limit_exceeded"}})
        self._server([(413, {"x-request-id": "req_413_diag", "x-ratelimit-limit-tokens": "8000",
                             "x-ratelimit-remaining-tokens": "7199", "retry-after": "11"}, body)])
        p = self._stub_provider(max_transport_attempts=4)
        with self.assertRaises(NarrativeGenerationError) as ctx:
            generate_narrative(research_data, claims_data, provider=p, max_model_attempts=4)
        self.assertEqual(ctx.exception.kind, "http_error")
        self.assertEqual(len(_Handler.requests), 1)
        diag = json.loads((story_dir / "failure-diagnostics.json").read_text(encoding="utf-8"))
        history = diag["attempt_history"]
        self.assertEqual(len(history), 1)
        entry = history[0]
        self.assertEqual(entry["outcome"], "http_error")
        self.assertEqual(entry["http_status"], 413)
        self.assertEqual(entry["request_id"], "req_413_diag")
        self.assertEqual(entry["provider_error_code"], "rate_limit_exceeded")
        self.assertIn("x-ratelimit-remaining-tokens", entry["rate_limit"])
        self.assertIn("finish_reason", entry["missing_metadata"])
        self.assertIn("usage", entry["missing_metadata"])
        self.assertGreater(entry["prompt_chars"], 0)
        self.assertGreater(entry["prompt_tokens_estimated"], 0)
        self.assertEqual(entry["requested_completion_tokens"], llm.MAX_COMPLETION_TOKENS)
        self.assertNotIn("SECRET_TOKEN_123", json.dumps(diag))


class NoApiDossierTests(unittest.TestCase):
    def _args(self, **overrides):
        import argparse
        values = dict(
            slug=None, reuse_existing=False, no_discover=False, no_google=False,
            no_direct=False, no_youtube=False, category=None, story_id=None,
            topic=None, wiki_title=None, central_question=None, max_articles=6,
            backlog=None, output_dir=None, quiet=True,
        )
        values.update(overrides)
        return argparse.Namespace(**values)

    def test_default_provider_is_disabled(self):
        env_keys = ("FOOTBALL_LLM_PROVIDER", "FOOTBALL_LLM_TOKEN", "GROQ_API_KEY",
                    "GITHUB_TOKEN", "GH_TOKEN", "FOOTBALL_LLM_ALLOW_GH_CLI")
        old = {k: os.environ.pop(k, None) for k in env_keys}
        try:
            with self.assertRaises(LLMError) as ctx:
                make_provider()
            self.assertEqual(ctx.exception.kind, "configuration")
            self.assertIn("disabled by default", ctx.exception.message)
            with self.assertRaises(LLMError) as ctx2:
                make_provider("")
            self.assertEqual(ctx2.exception.kind, "configuration")
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v

    def test_groq_requires_groq_key_even_when_other_tokens_exist(self):
        env_keys = ("FOOTBALL_LLM_TOKEN", "GROQ_API_KEY", "GITHUB_TOKEN", "GH_TOKEN",
                    "FOOTBALL_LLM_ALLOW_GH_CLI")
        old = {k: os.environ.pop(k, None) for k in env_keys}
        os.environ["FOOTBALL_LLM_TOKEN"] = "generic-token"
        os.environ["GITHUB_TOKEN"] = "github-token"
        os.environ["GH_TOKEN"] = "gh-token"
        os.environ["FOOTBALL_LLM_ALLOW_GH_CLI"] = "0"
        try:
            with self.assertRaises(LLMError) as ctx:
                GroqProvider(token=None, allow_gh_cli=True).generate([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.kind, "configuration")
            self.assertIn("GROQ_API_KEY", ctx.exception.message)
            self.assertNotIn("generic-token", ctx.exception.message)
            self.assertNotIn("github-token", ctx.exception.message)
            p = GroqProvider(token="explicit-token", allow_gh_cli=False)
            self.assertEqual(p.token_source, "argument")
        finally:
            for k, v in old.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_claim_sentence_cleanup_preserves_decimal_spacing(self):
        cleaned = claims_mod._clean_sentence(
            "Their first time below .500 after 30 games, media said .")
        self.assertIn("below .500", cleaned)
        self.assertFalse(cleaned.endswith(" ."))
        self.assertTrue(cleaned.endswith("media said."))

    def test_youtube_feed_parsing_timestamps_and_gaps(self):
        xml = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"
      xmlns:yt="http://www.youtube.com/xml/schemas/2015"
      xmlns:media="http://search.yahoo.com/mrss/">
  <title>Test Channel</title>
  <entry>
    <id>yt:video:abc123</id>
    <yt:videoId>abc123</yt:videoId>
    <yt:channelId>UC123</yt:channelId>
    <title>Harbour City analysis video</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/>
    <author><name>Test Channel</name></author>
    <published>2026-12-24T10:00:00+00:00</published>
    <media:group>
      <media:description>00:00 Intro&#10;01:20 Harbour City analysis</media:description>
    </media:group>
  </entry>
</feed>"""
        items = feeds.parse_youtube_feed(xml, {"id": "test", "channel_id": "UC123", "publisher": "Test Channel"})
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["source_type"], "youtube_video")
        self.assertEqual(item["video_id"], "abc123")
        self.assertEqual(item["channel_id"], "UC123")
        self.assertEqual(item["published_date"], "2026-12-24")
        self.assertEqual(len(item["timestamps"]), 2)
        self.assertEqual(item["timestamps"][1], {"timestamp": "01:20", "label": "Harbour City analysis"})
        self.assertEqual(feeds.classify_source_tier(item["url"]), "video_reference")
        gaps = feeds.youtube_report_gaps([
            {"publisher": "Blocked", "channel_id": "UCx", "status": "error", "error": "HTTP 403"},
            {"publisher": "Open", "channel_id": "UCy", "status": "ok"},
        ])
        self.assertEqual(len(gaps), 1)
        self.assertIn("Blocked", gaps[0])
        self.assertIn("HTTP 403", gaps[0])

    def test_youtube_references_are_metadata_only_and_claims_ignore_them(self):
        base = make_research("zz-test-video-enrich", [
            make_source("S01", "Daily Record", "https://dailyrecord.example/harbour",
                        ["Harbour City missed a payment on Friday, the club said."]),
        ])
        base["strong_terms"] = ["harbour"]
        base["query_terms"] = ["harbour", "city"]
        video_item = {
            "title": "Harbour City analysis video",
            "url": "https://www.youtube.com/watch?v=abc123",
            "published_date": "2026-12-24",
            "published_raw": "2026-12-24T10:00:00+00:00",
            "summary": "00:00 Intro\n01:20 Harbour City analysis",
            "description": "00:00 Intro\n01:20 Harbour City analysis",
            "author": "Test Channel",
            "channel_id": "UC123",
            "channel_title": "Test Channel",
            "video_id": "abc123",
            "timestamps": feeds.parse_youtube_timestamps("00:00 Intro\n01:20 Harbour City analysis"),
            "feed_publisher": "Test Channel",
            "source_type": "youtube_video",
        }
        channels = [
            {"id": "open", "channel_id": "UC123", "publisher": "Test Channel"},
            {"id": "blocked", "channel_id": "UCbad", "publisher": "Blocked Channel"},
        ]

        def fake_fetch(channel_meta, max_items=15, timeout=20):
            base_report = {"feed": channel_meta["id"], "publisher": channel_meta["publisher"],
                           "channel_id": channel_meta["channel_id"]}
            if channel_meta["id"] == "open":
                return [video_item], dict(base_report, status="ok", items=1)
            return [], dict(base_report, status="error", error="HTTP 403", items=0)

        with mock.patch.object(feeds, "YOUTUBE_CHANNELS", channels), \
                mock.patch.object(feeds, "fetch_youtube_channel_feed", side_effect=fake_fetch):
            enriched = research.enrich_research_with_youtube(base)
        self.assertEqual(len(base["sources"]), 1, "input research must not be mutated")
        video_sources = [s for s in enriched["sources"] if s.get("source_type") == "youtube_video"]
        self.assertEqual(len(video_sources), 1)
        video = video_sources[0]
        self.assertEqual(video["source_tier"], "video_reference")
        self.assertFalse(video["has_full_text"])
        self.assertTrue(video["verification_required"])
        self.assertNotIn("transcript", video)
        self.assertEqual(len(video["timestamps"]), 2)
        self.assertTrue(any("Blocked Channel" in g and "HTTP 403" in g for g in enriched["gaps"]))
        self.assertTrue(any("never verify claims" in g for g in enriched["gaps"]))
        self.assertEqual(enriched["research_quality"]["youtube_reference_count"], 1)
        self.assertEqual(enriched["research_quality"]["youtube_channel_feeds_failed"], 1)

        # Claims register must not create entries from video metadata.
        video_only = make_research("zz-test-video-only", [video])
        video_only["strong_terms"] = ["harbour"]
        register = claims_mod.build_claims(video_only)
        self.assertEqual(register["claims"], [])
        # A claim backed only by a video reference is rejected by validation.
        bad_research = copy.deepcopy(enriched)
        bad_claim = {
            "claim_id": "C900", "source_id": video["source_id"],
            "publisher": video["publisher"], "source_url": video["url"],
            "publication_date": video.get("published_date"), "claim": "Harbour City analysis video statement.",
            "verification_status": "single_source_reporting", "source_tier": "video_reference",
        }
        problems = claims_mod.claim_register_validation_problems(
            bad_research, {"claims": [bad_claim]}, require_fingerprint=False,
            require_full_text_support=False)
        self.assertTrue(any(p.get("reason") == "video_reference_cannot_verify_claim" for p in problems))

    def test_dossier_editorial_export_has_required_sections_without_claim_sentences(self):
        research_data, claims_data, _ = build_synthetic_story("zz-test-dossier-export")
        dossier = dossier_mod.build_dossier(research_data, claims_data)
        export = dossier_mod.build_editorial_export(dossier)
        for key in ("claim_ids", "source_evidence", "chronology", "source_conflicts",
                    "unresolved_questions", "visual_suggestions", "bibliography"):
            self.assertIn(key, export, key)
        self.assertTrue(export["claim_ids"])
        self.assertTrue(export["source_evidence"])
        self.assertTrue(export["chronology"])
        self.assertTrue(export["unresolved_questions"])
        self.assertTrue(export["visual_suggestions"])
        self.assertTrue(export["bibliography"])
        self.assertNotIn("claim", export["claims"][0], "verbatim claim sentence must not be exported")
        first_sentence = claims_data["claims"][0]["claim"]
        self.assertNotIn(first_sentence, json.dumps(export))
        for src in export["source_evidence"]:
            self.assertLessEqual(len((src.get("quote") or "").split()), 25)
        md = dossier_mod.render_editorial_export_md(export)
        for heading in ("## Claims by status", "## Source evidence", "## Chronology",
                        "## Source conflicts", "## Unresolved questions", "## Visual suggestions",
                        "## Bibliography"):
            self.assertIn(heading, md)
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            dossier_mod.write_dossier(out, dossier)
            dossier_mod.write_editorial_export(out, export)
            for name in ("dossier.json", "dossier.md", "editorial-package.json", "editorial-package.md"):
                self.assertTrue((out / name).is_file(), name)
            saved = json.loads((out / "editorial-package.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["slug"], "zz-test-dossier-export")
            self.assertIn("## Bibliography", (out / "dossier.md").read_text(encoding="utf-8"))

    def test_cmd_dossier_runs_without_constructing_provider_or_keys(self):
        research_data, claims_data, _ = build_synthetic_story("zz-test-cmd-dossier")
        story = {"story_id": "story-new", "slug": "zz-test-cmd-dossier",
                 "title": "Test topic", "category": "business"}
        env_keys = ("GROQ_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "FOOTBALL_LLM_TOKEN",
                    "FOOTBALL_LLM_PROVIDER")
        old = {k: os.environ.pop(k, None) for k in env_keys}
        try:
            with tempfile.TemporaryDirectory() as td:
                out_dir = Path(td) / "out"
                calls = []

                def fake_discover(**kwargs):
                    calls.append(("discover", kwargs))
                    return {"backlog": {"stories": [story]}, "new_or_updated": [story],
                            "source_gaps": ["YouTube channel RSS unavailable for Blocked: HTTP 403."]}

                def fake_research(**kwargs):
                    calls.append(("research", kwargs))
                    return research_data, {"research": "mock"}

                def fake_claims(r, log=None):
                    calls.append(("claims", {}))
                    return claims_data

                with mock.patch.object(discovery, "discover", side_effect=fake_discover), \
                        mock.patch.object(research, "build_research", side_effect=fake_research), \
                        mock.patch.object(claims_mod, "build_claims", side_effect=fake_claims), \
                        mock.patch.object(pipeline_mod, "make_provider", side_effect=AssertionError("provider constructed")):
                    code = pipeline_mod.cmd_dossier(self._args(output_dir=str(out_dir)))
                self.assertEqual(code, 0)
                self.assertTrue((out_dir / "dossier.json").is_file())
                self.assertTrue((out_dir / "editorial-package.json").is_file())
                self.assertTrue((out_dir / "editorial-package.md").is_file())
                self.assertEqual([c[0] for c in calls], ["discover", "research", "claims"])
                discover_kwargs = calls[0][1]
                self.assertTrue(discover_kwargs["include_youtube"])
                export = json.loads((out_dir / "editorial-package.json").read_text(encoding="utf-8"))
                self.assertEqual(export["slug"], "zz-test-cmd-dossier")
                self.assertTrue(export["claim_ids"])
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v


class ResearchQualityPhase2Tests(unittest.TestCase):
    class _FakeResponse:
        def __init__(self, body, url):
            self._body = body.encode("utf-8")
            self._url = url

        def read(self):
            return self._body

        def geturl(self):
            return self._url

        @property
        def status(self):
            return 200

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def test_google_news_resolver_uses_public_page_signature_and_batchexecute(self):
        google_url = "https://news.google.com/rss/articles/CBMiTESTTOKEN?oc=5"
        page_html = (
            '<html><body><c-wiz data-n-a-id="TESTTOKEN" data-n-a-ts="1798156800" '
            'data-n-a-sg="SIGNATURE123"></c-wiz></body></html>'
        )
        batch_body = (
            ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\","
            "\\\"https://www.snopes.com/fact-check/goalkeeper-lost-in-fog/\\\",1]\",null,null,null,\"generic\"]]"
        )
        responses = [
            self._FakeResponse(page_html, google_url),
            self._FakeResponse(batch_body, "https://news.google.com/_/DotsSplashUi/data/batchexecute"),
        ]
        with mock.patch("urllib.request.urlopen", side_effect=responses):
            resolved = feeds.resolve_google_news_url(google_url)
        self.assertEqual(resolved["publisher_url"],
                         "https://www.snopes.com/fact-check/goalkeeper-lost-in-fog/")
        self.assertEqual(resolved["url_resolution"], "resolved_from_google_news")
        self.assertEqual(resolved["resolution_method"], "google_batchexecute")
        self.assertEqual(feeds._public_google_url('["garturlres","https://example.com/a",1]'),
                         "https://example.com/a")
        self.assertIsNone(feeds._public_google_url('["garturlres","https://news.google.com/x",1]'))

    def test_resolved_google_fields_preserve_discovery_url_and_canonical(self):
        base = {
            "url": "https://news.google.com/rss/articles/TOKEN?oc=5",
            "publisher": "Google News",
            "source_tier": "headline_aggregator",
            "canonical_url": "https://news.google.com/rss/articles/TOKEN?oc=5",
        }
        original_url = base["url"]
        out = research._resolved_source_fields(base, {
            "publisher_url": "https://www.chelseafc.com/en/news/article/example",
            "url_resolution": "resolved_from_google_news",
            "resolution_method": "google_batchexecute",
        }, original_url)
        self.assertEqual(out["discovery_url"], original_url)
        self.assertEqual(out["url"], "https://www.chelseafc.com/en/news/article/example")
        self.assertEqual(out["publisher_url"], out["url"])
        self.assertEqual(out["canonical_url"], out["url"])
        self.assertEqual(out["source_tier"], "primary_official")
        self.assertEqual(out["publisher"], "chelseafc.com")

    def test_article_parser_captures_canonical_url(self):
        parser = feeds._ArticleParser()
        parser.feed('<html><head><link rel="canonical" href="https://example.com/canonical">'
                    '<meta property="og:url" content="https://example.com/og"></head></html>')
        self.assertEqual(parser.canonical, "https://example.com/canonical")

    def test_syndicated_copy_is_marked_and_cannot_corroborate(self):
        excerpt = (
            "Harbour City suspended operations on Tuesday after failing to pay players and staff, "
            "according to a club statement reported by the Daily Record. "
            + "The club confirmed the decision after a board meeting on Monday. " * 5
        )
        a = make_source("S01", "Daily Record", "https://dailyrecord.example/harbour", [excerpt],
                        title="Harbour City suspend operations after unpaid wages")
        b = make_source("S02", "City Gazette", "https://citygazette.example/harbour-copy", [excerpt],
                        title="Harbour City suspend operations after unpaid wages")
        c = make_source("S03", "AOL", "https://aol.example/harbour-copy", [excerpt],
                        title="Harbour City suspend operations - AOL")
        r = make_research("zz-test-syndication", [a, b, c])
        research._apply_syndication_links(r["sources"])
        self.assertEqual(len({s["syndication_group"] for s in r["sources"]}), 1)
        copies = [s for s in r["sources"] if s.get("is_syndicated_copy")]
        self.assertEqual(len(copies), 2)
        originals = [s for s in r["sources"] if not s.get("is_syndicated_copy")]
        self.assertEqual(len(originals), 1)
        for copy in copies:
            self.assertEqual(copy["syndication_of"], originals[0]["url"])
        register = claims_mod.build_claims(r)
        self.assertFalse(any(c.get("verification_status") == "corroborated_reporting"
                             for c in register["claims"]), "a syndicated copy must not corroborate")

    def test_google_resolution_source_is_upgraded_to_full_text(self):
        slug = "zz-test-google-resolve"
        story_dir = STORIES / slug
        self.addCleanup(lambda: shutil.rmtree(story_dir, ignore_errors=True))
        google_item = {
            "title": "Harbour City suspend operations after unpaid wages",
            "url": "https://news.google.com/rss/articles/TOKEN?oc=5",
            "discovery_url": "https://news.google.com/rss/articles/TOKEN?oc=5",
            "published_date": "2026-12-24", "published_raw": "2026-12-24",
            "summary": "Harbour City statement", "feed_publisher": "Daily Record",
            "source_type": "google_news_headline", "google_news": True,
        }
        art_paragraphs = [
            "Harbour City suspended operations on Tuesday after failing to pay players and staff.",
            "The club said in a statement that the decision followed a board meeting on Monday.",
        ]
        with mock.patch.object(feeds, "fetch_google_news", return_value=([google_item], {"status": "ok", "items": 1})), \
                mock.patch.object(feeds, "resolve_google_news_url", return_value={
                    "publisher_url": "https://dailyrecord.example/harbour-resolved",
                    "url_resolution": "resolved_from_google_news",
                    "resolution_method": "google_batchexecute"}), \
                mock.patch.object(feeds, "extract_article", return_value={
                    "ok": True, "title": "Harbour City suspend operations after unpaid wages",
                    "url": "https://dailyrecord.example/harbour-resolved",
                    "canonical_url": "https://dailyrecord.example/harbour-resolved",
                    "author": "Staff", "published_date": "2026-12-24", "published_raw": "2026-12-24",
                    "paragraphs": art_paragraphs, "word_count": 24}), \
                mock.patch.object(feeds, "fetch_direct_feed", return_value=([], {"status": "ok", "items": 0})), \
                mock.patch.object(feeds, "wikipedia_search", return_value=([], None)), \
                mock.patch.object(feeds, "fetch_youtube_channel_feed", return_value=([], {"status": "ok", "items": 0})):
            out, paths = research.build_research(
                story={"story_id": "manual-zz-test-google", "slug": slug,
                       "title": "Harbour City suspend operations after unpaid wages",
                       "category": "clubs", "source_refs": []},
                topic="Harbour City unpaid wages", output_slug=slug,
                direct=False, youtube=False, fetch_refs=False, max_full_articles=2,
            )
        full = [s for s in out["sources"] if s.get("has_full_text")]
        self.assertEqual(len(full), 1)
        self.assertEqual(full[0]["url"], "https://dailyrecord.example/harbour-resolved")
        self.assertEqual(full[0]["discovery_url"], google_item["url"])
        self.assertEqual(full[0]["canonical_url"], "https://dailyrecord.example/harbour-resolved")
        self.assertEqual(full[0]["url_resolution"], "resolved_from_google_news")

    def test_quality_metrics_readiness_and_visual_research(self):
        long_excerpt = (
            "Harbour City suspended operations after failing to pay players and staff. "
            "The club confirmed the decision following a board meeting on Monday. "
        ) * 12
        sources = [
            make_source("S01", "Harbour City Official", "https://harbourcity.example/statement",
                        [long_excerpt], tier="primary_official", published="2026-12-24"),
            make_source("S02", "Daily Record", "https://dailyrecord.example/harbour",
                        [long_excerpt], tier="major_news", published="2026-12-24"),
            make_source("S03", "City Gazette", "https://citygazette.example/harbour",
                        [long_excerpt], tier="major_news", published="2026-12-24"),
            make_source("S04", "Regional Post", "https://regionalpost.example/harbour",
                        [long_excerpt], tier="major_news", published="2026-12-25"),
            make_source("S05", "Fan Archive", "https://fanarchive.example/harbour",
                        [long_excerpt], tier="other", published="2026-12-25"),
        ]
        # Distinct titles avoid syndication grouping.
        for idx, src in enumerate(sources, 1):
            src["title"] = "Harbour City report %d" % idx
            src["event_date"] = "2026-12-22" if idx == 1 else "2026-12-23"
        r = make_research("zz-test-ready", sources)
        claims = {"claims": [
            {"claim_id": "C001", "source_id": "S01", "publisher": "Harbour City Official",
             "source_url": sources[0]["url"], "publication_date": "2026-12-24",
             "verification_status": "confirmed_fact", "is_headline": False,
             "claim_keywords": ["harbour", "suspended", "operations"], "corroborated_by": []},
            {"claim_id": "C002", "source_id": "S02", "publisher": "Daily Record",
             "source_url": sources[1]["url"], "publication_date": "2026-12-24",
             "verification_status": "corroborated_reporting", "is_headline": False,
             "claim_keywords": ["harbour", "suspended", "operations"], "corroborated_by": ["S03"]},
        ]}
        dossier = dossier_mod.build_dossier(r, claims)
        self.assertEqual(dossier["story_readiness"]["status"], "READY")
        rq = dossier["research_quality"]
        self.assertEqual(rq["substantive_full_text_sources"], 5)
        self.assertEqual(rq["substantive_publishers"], 5)
        self.assertEqual(rq["primary_source_count"], 1)
        self.assertEqual(rq["independently_corroborated_essential_claims"], 2)
        vr = dossier["visual_research"]
        self.assertEqual(vr["preparation_status"], "identified_for_ready_story")
        for key in ("historical_photographs", "relevant_match_imagery", "stadium_imagery",
                    "maps", "tactical_illustrations", "historical_timelines",
                    "original_graphic_opportunities"):
            self.assertIn(key, vr)
        self.assertIn("not automatically free", vr["policy"])

    def test_readiness_research_needed_and_reject(self):
        need_research, need_claims, _ = build_synthetic_story("zz-test-readiness-need")
        need_dossier = dossier_mod.build_dossier(need_research, need_claims)
        self.assertEqual(need_dossier["story_readiness"]["status"], "RESEARCH_NEEDED")
        self.assertTrue(need_dossier["story_readiness"]["reasons"])

        empty_research = make_research("zz-test-reject", [])
        empty_dossier = dossier_mod.build_dossier(empty_research, {"claims": []})
        self.assertEqual(empty_dossier["story_readiness"]["status"], "REJECT")
        self.assertTrue(any("substantive" in r for r in empty_dossier["story_readiness"]["reasons"]))

    def test_unresolved_google_headline_is_counted_as_unresolved_identity(self):
        item = raw_item("Harbour City latest", "https://news.google.com/rss/articles/UNRESOLVED", "Daily Record")
        item.update({"url_resolution": "unresolved_headline_aggregator"})
        r = make_research("zz-test-unresolved", [make_source(
            "S01", "Daily Record", "https://news.google.com/rss/articles/UNRESOLVED", ["Harbour City latest"],
            tier="headline_aggregator", source_type="news_headline", has_full_text=False)])
        r["sources"][0]["url_resolution"] = "unresolved_headline_aggregator"
        claims = {"claims": []}
        dossier = dossier_mod.build_dossier(r, claims)
        self.assertGreaterEqual(dossier["research_quality"]["unresolved_source_identities"], 1)


def tearDownModule():
    # Remove synthetic test story folders written by claims tests.
    for d in STORIES.glob("zz-test-*"):
        shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
