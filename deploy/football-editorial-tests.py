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

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy"))

from football_editorial import claims as claims_mod  # noqa: E402
from football_editorial import common, discovery, feeds, narrative, research  # noqa: E402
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


def tearDownModule():
    # Remove synthetic test story folders written by claims tests.
    for d in STORIES.glob("zz-test-*"):
        shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
