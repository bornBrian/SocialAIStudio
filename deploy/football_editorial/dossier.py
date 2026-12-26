"""Curated research dossier and chronology builder.

The dossier is a persisted, human-readable evidence package. It never stores
verbatim claim sentences or full article text: claims are represented by
keywords, status, dates and provenance, and each source carries at most one
short excerpt (the research package's quote, <= 12 words). The 25-word
per-source quote budget is shared with the script and tracked here.
"""

import re
from collections import Counter, defaultdict

from .common import QUOTE_WORD_LIMIT, now_iso, stem_tokens, tokenize

STATUS_ORDER = [
    "confirmed_fact",
    "corroborated_reporting",
    "single_source_reporting",
    "allegation",
    "opinion_analysis",
    "background",
    "unverified",
]

STATUS_LABELS = {
    "confirmed_fact": "Confirmed fact (primary or official source)",
    "corroborated_reporting": "Independently corroborated reporting",
    "single_source_reporting": "Single-source reporting",
    "allegation": "Allegation",
    "opinion_analysis": "Opinion or analysis",
    "unverified": "Unverified information",
    "background": "Background (encyclopedia; not verification)",
}


def _public_claim(c):
    return {
        "claim_id": c.get("claim_id"),
        "source_id": c.get("source_id"),
        "publisher": c.get("publisher"),
        "source_url": c.get("source_url"),
        "discovery_url": c.get("discovery_url"),
        "canonical_url": c.get("canonical_url"),
        "syndication_group": c.get("syndication_group"),
        "is_syndicated_copy": bool(c.get("is_syndicated_copy")),
        "source_title": c.get("source_title"),
        "publication_date": c.get("publication_date"),
        "event_date": c.get("event_date"),
        "event_date_basis": c.get("event_date_basis"),
        "evidence_basis": c.get("evidence_basis"),
        "source_tier": c.get("source_tier"),
        "verification_status": c.get("verification_status"),
        "confidence": c.get("confidence"),
        "claim_keywords": c.get("claim_keywords") or [],
        "numbers": c.get("numbers") or [],
        "corroborated_by": c.get("corroborated_by") or [],
        "independent_corroboration_count": c.get("independent_corroboration_count", 0),
        "contradictory_evidence": c.get("contradictory_evidence") or [],
        "notes": c.get("notes") or "",
        "is_headline": bool(c.get("is_headline")),
    }


def _story_terms(research):
    text = " ".join([
        research.get("topic") or "",
        research.get("central_question") or "",
        " ".join(research.get("strong_terms") or []),
    ])
    return stem_tokens(tokenize(text))


def _source_relevance(source, story_stems):
    text = " ".join([source.get("title") or "", source.get("publisher") or ""])
    stems = stem_tokens(tokenize(text))
    if not stems or not story_stems:
        return 0
    return len(stems & story_stems)


def _scope_note(source, relevance):
    tier = source.get("source_tier")
    if tier == "video_reference" or source.get("source_type") == "youtube_video":
        return "YouTube public metadata reference only; not independent proof; no transcript fetched; do not reuse video, audio or script."
    if tier == "encyclopedia":
        return "Encyclopedia background only; never counts as verification."
    if tier == "headline_aggregator" or not source.get("has_full_text"):
        return "Headline-only lead; cannot support factual paragraphs."
    if tier == "primary_official":
        return "Official/league source; check whether it is a primary statement or a feature article."
    if relevance == 0:
        return "Low title overlap with story terms; treat as peripheral context."
    return "Full-text reporting."


def _chronology(research, claims):
    entries = []
    seen = set()

    def add(entry):
        key = (entry.get("date"), entry.get("date_type"), entry.get("source_id"),
               entry.get("claim_id"), entry.get("basis"))
        if key in seen:
            return
        seen.add(key)
        entries.append(entry)

    for source in research.get("sources", []):
        sid = source.get("source_id")
        base = {
            "source_id": sid,
            "publisher": source.get("publisher"),
            "title": source.get("title"),
            "url": source.get("url"),
        }
        if source.get("event_date"):
            add(dict(base, date=source["event_date"], date_type="event_date",
                     precision="day", basis=source.get("event_date_basis"),
                     note="event date recorded in research package"))
        for ed in source.get("event_dates") or []:
            if not isinstance(ed, dict) or not ed.get("date"):
                continue
            add(dict(base, date=ed["date"], date_type="event_date",
                     precision=ed.get("precision"), basis=ed.get("basis"),
                     relative_text=ed.get("relative_text"),
                     note="explicit or resolved date in source text"))
        if source.get("published_date"):
            add(dict(base, date=source["published_date"], date_type="publication_date",
                     precision="day", basis="source_metadata",
                     note="publication date (not necessarily the event date)"))

    for claim in claims:
        if not claim.get("event_date"):
            continue
        add({
            "date": claim["event_date"],
            "date_type": "event_date",
            "precision": "day",
            "basis": claim.get("event_date_basis"),
            "source_id": claim.get("source_id"),
            "publisher": claim.get("publisher"),
            "claim_id": claim.get("claim_id"),
            "claim_keywords": claim.get("claim_keywords") or [],
            "note": "event date attached to claim",
        })

    entries.sort(key=lambda e: (
        str(e.get("date") or ""),
        0 if e.get("date_type") == "event_date" else 1,
        str(e.get("source_id") or ""),
        str(e.get("claim_id") or ""),
    ))
    return entries


def _contradictions(claims):
    out = []
    seen = set()
    for c in claims:
        for ev in c.get("contradictory_evidence") or []:
            pair = tuple(sorted([c.get("claim_id"), ev.get("claim_id")]))
            if pair in seen:
                continue
            seen.add(pair)
            out.append({
                "claim_id": c.get("claim_id"),
                "source_id": c.get("source_id"),
                "publisher": c.get("publisher"),
                "publication_date": c.get("publication_date"),
                "claim_keywords": c.get("claim_keywords") or [],
                "reason": ev.get("reason"),
                "other_claim_id": ev.get("claim_id"),
                "other_source_id": ev.get("source_id"),
                "other_publisher": ev.get("publisher"),
                "other_url": ev.get("url"),
                "other_claim_keywords": ev.get("claim_keywords") or [],
            })
    out.sort(key=lambda x: (str(x.get("claim_id")), str(x.get("other_claim_id"))))
    return out


ENTITY_STOP = {
    "The", "A", "An", "This", "That", "These", "Those", "It", "Its", "In", "On", "At", "For",
    "And", "But", "Or", "As", "By", "From", "With", "After", "Before", "When", "While", "Why",
    "How", "What", "Who", "Where", "New", "York", "United", "States", "City", "League", "Club",
    "Football", "Soccer", "January", "February", "March", "April", "May", "June", "July", "August",
    "September", "October", "November", "December", "Monday", "Tuesday", "Wednesday", "Thursday",
    "Friday", "Saturday", "Sunday", "According", "Reportedly", "However", "Meanwhile", "Although",
}


def _entity_phrase_allowed(words):
    if not words or len(words) > 4:
        return False
    if len(words) == 1:
        return words[0] not in ENTITY_STOP and words[0].lower() not in ("the", "a", "an", "of")
    if all(w.lower() in ("the", "a", "an", "of", "and", "de", "da") for w in words):
        return False
    return True

CLUB_HINTS = (
    " fc", " f.c.", " football club", " united", " city", " real madrid", " barcelona",
    " arsenal", " chelsea", " liverpool", " tottenham", " bayern", " juventus", " psg", " inter",
    " milan",
)
ORG_HINTS = (
    "fifa", "uefa", "usl", "premier league", "mls", "league", "federation", "association", "union",
    "court", "commission", "government", "ministry", "company", "group", "authority", "council",
    "board", "conference", "championship", "organization", "organisation",
)


def _named_entities(research, claims):
    """Extract named-phrase candidates from source titles and claim text.

    This is mechanical extraction, not proof or entity resolution. Every entry
    carries the source IDs where it appears and must be checked by an editor.
    """
    stats = {}

    def add(phrase, source_id):
        phrase = " ".join(str(phrase or "").split()).strip(" .,;:-\u2013\u2014")
        if len(phrase) < 3:
            return
        words = phrase.split()
        if len(words) > 1 and words[0] in ("The", "A", "An"):
            phrase = " ".join(words[1:])
            words = phrase.split()
        if not _entity_phrase_allowed(words):
            return
        key = phrase.casefold()
        item = stats.setdefault(key, {"name": phrase, "mentions": 0, "source_ids": set()})
        item["mentions"] += 1
        if source_id:
            item["source_ids"].add(source_id)

    phrase_re = re.compile(
        r"\b(?:[A-Z][A-Za-z0-9'\u2019.-]+)(?:\s+(?:[A-Z][A-Za-z0-9'\u2019.-]+|FC|SC|of|de|da|the)){0,3}\b"
    )
    for source in research.get("sources") or []:
        for m in phrase_re.finditer(source.get("title") or ""):
            add(m.group(0), source.get("source_id"))
    for claim in claims or []:
        text = claim.get("claim") or ""
        for m in phrase_re.finditer(text):
            add(m.group(0), claim.get("source_id"))

    groups = {"people": [], "clubs": [], "organizations": [], "other_named_entities": []}
    for item in stats.values():
        if item["mentions"] < 1:
            continue
        low = " " + item["name"].casefold() + " "
        entry = {
            "name": item["name"],
            "mentions": item["mentions"],
            "source_ids": sorted(item["source_ids"]),
        }
        if any(h in low for h in ORG_HINTS):
            groups["organizations"].append(entry)
        elif any(h in low for h in CLUB_HINTS):
            groups["clubs"].append(entry)
        elif len(item["name"].split()) >= 2:
            groups["people"].append(entry)
        else:
            groups["other_named_entities"].append(entry)
    for key in groups:
        groups[key].sort(key=lambda x: (-x["mentions"], x["name"]))
        groups[key] = groups[key][:20]
    groups["extraction_note"] = (
        "Mechanical capitalized-phrase extraction from source titles and claim text. "
        "It is a reading aid only, not verified identity or role information."
    )
    return groups


def _unresolved_questions(research, claims, contradictions):
    questions = []
    rq = research.get("research_quality") or {}
    if not rq.get("has_primary_source"):
        questions.append("Which primary official document or record can confirm the key factual claims?")
    singles = [c.get("claim_id") for c in claims if c.get("verification_status") == "single_source_reporting"]
    unverified = [c.get("claim_id") for c in claims if c.get("verification_status") == "unverified"]
    if singles:
        questions.append("Which independent sources can verify the %d single-source claim(s) (for example %s)?" % (
            len(singles), ", ".join(singles[:5])))
    if unverified:
        questions.append("Can the %d unverified claim(s) be confirmed or should they be omitted (for example %s)?" % (
            len(unverified), ", ".join(unverified[:5])))
    for conflict in contradictions[:8]:
        questions.append("How should the conflicting accounts in %s (%s) and %s (%s) be resolved: %s?" % (
            conflict.get("claim_id"), conflict.get("publisher"),
            conflict.get("other_claim_id"), conflict.get("other_publisher"),
            conflict.get("reason")))
    headline_count = (rq.get("headline_source_count") or 0)
    if headline_count:
        questions.append("Can the %d headline-only lead(s) be traced to full-text articles or official records?" % headline_count)
    if not questions:
        questions.append("Which additional primary records would close the remaining evidence gaps?")
    return questions


def _suggested_structure(claims_by_status, chronology, contradictions, unresolved_questions, sources):
    verified = (list(claims_by_status.get("confirmed_fact") or []) +
                list(claims_by_status.get("corroborated_reporting") or []))
    contested = []
    for status in ("single_source_reporting", "allegation", "opinion_analysis", "unverified"):
        contested.extend(claims_by_status.get(status) or [])
    background = list(claims_by_status.get("background") or [])
    official = [s.get("source_id") for s in sources if s.get("source_tier") == "primary_official"]
    video = [s.get("source_id") for s in sources if s.get("source_tier") == "video_reference"]
    return [
        {
            "order": 1,
            "working_title": "Opening: the central question",
            "purpose": "Introduce the story question and why it matters, using only sourced facts.",
            "claim_ids": [c.get("claim_id") for c in verified[:8]],
            "source_ids": official[:6],
        },
        {
            "order": 2,
            "working_title": "Chronology and turning points",
            "purpose": "Follow dated events in order. Keep publication dates separate from event dates.",
            "evidence": {"chronology_entries": len(chronology)},
        },
        {
            "order": 3,
            "working_title": "What the evidence confirms",
            "purpose": "Present confirmed and independently corroborated claims with claim IDs.",
            "claim_ids": [c.get("claim_id") for c in verified],
        },
        {
            "order": 4,
            "working_title": "Contested, single-source and unresolved accounts",
            "purpose": "Attribute reporting, label allegations and show disagreements without resolving them by guesswork.",
            "claim_ids": [c.get("claim_id") for c in contested[:40]],
            "conflict_pairs": [
                [c.get("claim_id"), c.get("other_claim_id")] for c in contradictions[:12]
            ],
        },
        {
            "order": 5,
            "working_title": "Background and wider context",
            "purpose": "Use encyclopedia and historical context only as background; it never verifies a fact.",
            "claim_ids": [c.get("claim_id") for c in background[:20]],
        },
        {
            "order": 6,
            "working_title": "Evidence gaps and open questions",
            "purpose": "State what the record does not answer and what reporting is still needed.",
            "questions": unresolved_questions,
        },
        {
            "order": 7,
            "working_title": "Closing: accountability and what comes next",
            "purpose": "End on the central question and the documented consequences. Do not add unsupported predictions.",
            "reference_video_ids": video,
        },
    ]


def _visual_suggestions(sources, claims, chronology, contradictions):
    official = [s.get("source_id") for s in sources if s.get("source_tier") == "primary_official"]
    major = [s.get("source_id") for s in sources if s.get("source_tier") == "major_news"]
    verified = [c for c in claims if c.get("verification_status") in ("confirmed_fact", "corroborated_reporting")]
    numeric = [c.get("claim_id") for c in verified if c.get("numbers")]
    suggestions = [
        {
            "visual_type": "timeline",
            "purpose": "Show only the dated events in the chronology, with source IDs and event/publication date types.",
            "evidence_counts": {"chronology_entries": len(chronology)},
            "rule": "Use exact dates from chronology; never infer an event date from a publication date.",
        },
        {
            "visual_type": "illustration_plate",
            "purpose": "Build an original source-evidence plate with the short quote, publisher, date and source ID.",
            "source_ids": (official + major)[:8],
            "rule": "Use original graphics and properly licensed images only; never copy another creator's graphics or footage.",
        },
        {
            "visual_type": "portrait_card",
            "purpose": "Introduce a named person only when the name and role appear in cited evidence.",
            "rule": "Use a credit-ready licensed image or an original illustration; do not invent a portrait or quote.",
        },
    ]
    if contradictions:
        suggestions.append({
            "visual_type": "split_comparison",
            "purpose": "Compare conflicting accounts side by side with claim IDs, publishers and dates.",
            "claim_ids": sorted({c.get("claim_id") for c in contradictions[:8]} | {c.get("other_claim_id") for c in contradictions[:8]}),
            "rule": "Show the conflict; do not pick a winner without evidence.",
        })
    if numeric:
        suggestions.append({
            "visual_type": "scoreboard_card",
            "purpose": "Display a verified number with its exact claim ID, source and date.",
            "claim_ids": numeric[:12],
            "rule": "Use only numbers present in cited claim text; no decorative statistics.",
        })
    suggestions.append({
        "visual_type": "map_animation",
        "purpose": "Show a location or route only when a cited source explicitly names it.",
        "rule": "Do not infer routes, locations or travel from context; use an original map graphic.",
    })
    return suggestions


def _visual_research(sources, chronology, readiness):
    """Prepare visual research opportunities with explicit licensing caution.

    No image or footage is downloaded. Public viewability is not permission to
    reuse. Every candidate points to a source page whose rights must be checked.
    """
    def candidate(src, why):
        return {
            "source_id": src.get("source_id"),
            "publisher": src.get("publisher"),
            "title": src.get("title"),
            "url": src.get("url"),
            "why": why,
            "licence_note": src.get("licence_note") or "not established",
            "reuse_status": "not established; check permission before reuse",
            "downloaded": False,
        }

    substantive = [
        s for s in sources
        if s.get("has_full_text") and s.get("source_tier") in ("primary_official", "major_news", "other")
        and not s.get("is_syndicated_copy")
    ]
    historical = [s for s in sources if s.get("historical_source") or "history" in (s.get("title") or "").lower()
                  or "historical" in (s.get("source_type") or "").lower()]
    match_like = [s for s in substantive if re.search(
        r"match|report|game|final|cup|fog|christmas|stadium|ground|bridge|valley|goal|keeper|goalkeeper",
        (s.get("title") or "") + " " + (s.get("url") or ""), flags=re.I)]
    stadium_like = [s for s in substantive if re.search(
        r"stadium|ground|bridge|valley|park|arena|venue", (s.get("title") or "") + " " + (s.get("url") or ""), flags=re.I)]
    timeline_sources = sorted({e.get("source_id") for e in chronology if e.get("source_id")})
    coverage = "identified_for_ready_story" if readiness.get("status") == "READY" else "preliminary_research_only"
    return {
        "policy": (
            "Publicly viewable material is not automatically free to reuse. "
            "No image, photograph, footage or audio was downloaded. "
            "Every candidate needs a licence or written permission check before production."
        ),
        "preparation_status": coverage,
        "historical_photographs": {
            "status": "source_candidates_found" if historical else "not_verified",
            "candidates": [candidate(s, "historical article or historical reference page; image rights not checked") for s in historical[:8]],
            "action": "Check the publisher/archive page for a licensable historical photograph and record the licence.",
        },
        "relevant_match_imagery": {
            "status": "source_candidates_found" if match_like else "not_verified",
            "candidates": [candidate(s, "article mentions a match, ground, club or goalkeeper; image rights not checked") for s in match_like[:8]],
            "action": "Use only licensed match photography or commission an original illustration from cited facts.",
        },
        "stadium_imagery": {
            "status": "source_candidates_found" if stadium_like else "not_verified",
            "candidates": [candidate(s, "article/page mentions a stadium or ground; image rights not checked") for s in stadium_like[:6]],
            "action": "Check official club, stadium or archive image rights; otherwise make an original locator graphic.",
        },
        "maps": {
            "status": "original_graphic_opportunity",
            "candidates": [],
            "action": "Create an original map only from locations explicitly named in cited sources; do not infer routes.",
        },
        "tactical_illustrations": {
            "status": "original_graphic_opportunity",
            "candidates": [],
            "action": "Use original diagrams only for formations, playing shapes or events explicitly described in cited evidence.",
        },
        "historical_timelines": {
            "status": "available_from_chronology" if chronology else "not_available",
            "chronology_entries": len(chronology),
            "source_ids": timeline_sources[:20],
            "action": "Render only dated chronology entries with their date type and source IDs.",
        },
        "original_graphic_opportunities": {
            "status": "available",
            "action": "Create original source-evidence cards, quote cards, club badges only where permitted, maps and timelines from cited material.",
        },
    }


def _story_readiness(research, claims, quality):
    """Return an explicit documentary readiness decision and transparent checks."""
    sources = research.get("sources") or []
    substantive_rows = [
        s for s in sources
        if s.get("has_full_text") and s.get("source_tier") in ("primary_official", "major_news", "other")
        and not s.get("is_syndicated_copy")
        and int(s.get("word_count") or 0) >= 120
    ]
    substantive_ids = {s.get("source_id") for s in substantive_rows}
    substantive_publishers = sorted({s.get("publisher") for s in substantive_rows if s.get("publisher")})
    primary_rows = [s for s in substantive_rows if s.get("source_tier") == "primary_official"]
    confirmed = [c for c in claims if c.get("verification_status") == "confirmed_fact"]
    corroborated = [c for c in claims if c.get("verification_status") == "corroborated_reporting"]
    independent_corroborated = [
        c for c in (confirmed + corroborated)
        if not c.get("is_headline") and (
            c.get("verification_status") == "confirmed_fact" or c.get("corroborated_by")
        )
    ]
    single_source = [c for c in claims if c.get("verification_status") == "single_source_reporting"]
    headline_claims = [c for c in claims if c.get("is_headline")]
    chronology = _chronology(research, claims)
    dated_sources = sorted({e.get("source_id") for e in chronology if e.get("date") and e.get("source_id")})
    substantive_with_claims = sorted({c.get("source_id") for c in claims if c.get("source_id") in substantive_ids})
    unresolved = [
        s for s in sources
        if (s.get("url_resolution") == "unresolved_headline_aggregator" and "news.google.com" in (s.get("url") or ""))
        or not s.get("publisher")
    ]
    targets = {
        "substantive_full_text_sources": 5,
        "independent_substantive_publishers": 3,
        "primary_sources": 1,
        "independently_corroborated_essential_claims": 1,
        "chronology_entries": 2,
    }
    checks = {
        "substantive_full_text_sources": {
            "value": len(substantive_rows), "target": 5,
            "pass": len(substantive_rows) >= 5,
        },
        "independent_substantive_publishers": {
            "value": len(substantive_publishers), "target": 3,
            "pass": len(substantive_publishers) >= 3,
        },
        "primary_sources": {
            "value": len(primary_rows), "target": 1,
            "pass": len(primary_rows) >= 1,
        },
        "independently_corroborated_essential_claims": {
            "value": len(independent_corroborated), "target": 1,
            "pass": len(independent_corroborated) >= 1,
        },
        "chronology_entries": {
            "value": len(chronology), "target": 2,
            "pass": len(chronology) >= 2 and len(dated_sources) >= 2,
        },
        "substantive_sources_with_claims": {
            "value": len(substantive_with_claims), "target": 2,
            "pass": len(substantive_with_claims) >= 2,
        },
    }
    failed = [name for name, item in checks.items() if not item["pass"]]
    verified_claim_count = len(confirmed) + len(corroborated)
    if not substantive_rows and not primary_rows and verified_claim_count == 0 and len(single_source) == 0:
        status = "REJECT"
        summary = "Insufficient reliable material: no substantive full-text sources and no usable verified or single-source claims."
    elif not failed:
        status = "READY"
        summary = "All documentary research targets are met: substantive evidence, independent publishers, a primary source, corroboration and chronology."
    else:
        status = "RESEARCH_NEEDED"
        summary = "Promising material exists, but documentary research targets are not yet met: %s." % ", ".join(
            "%s (%s/%s)" % (name, checks[name]["value"], checks[name]["target"]) for name in failed
        )
    return {
        "status": status,
        "summary": summary,
        "reasons": [
            "%s: %s (target %s)" % (name, checks[name]["value"], checks[name]["target"])
            for name in failed
        ],
        "targets": targets,
        "checks": checks,
        "metrics": {
            "source_count": len(sources),
            "independent_source_count": quality.get("independent_source_count", quality.get("independent_publishers", 0)),
            "substantive_full_text_sources": len(substantive_rows),
            "independent_substantive_publishers": len(substantive_publishers),
            "primary_source_count": len(primary_rows),
            "independently_corroborated_essential_claims": len(independent_corroborated),
            "single_source_claim_count": len(single_source),
            "headline_only_lead_count": len([s for s in sources if s.get("source_tier") == "headline_aggregator" or not s.get("has_full_text") and s.get("source_tier") != "video_reference"]),
            "headline_claim_count": len(headline_claims),
            "unresolved_source_identities": len(unresolved),
            "syndicated_copy_count": len([s for s in sources if s.get("is_syndicated_copy")]),
            "chronology_entries": len(chronology),
            "chronology_dated_sources": len(dated_sources),
            "evidence_gap_count": len(research.get("gaps") or []),
            "substantive_sources_with_claims": len(substantive_with_claims),
        },
        "decision_note": "A generated dossier is not automatically READY. READY requires the listed evidence targets to pass.",
    }


def build_dossier(research, claims_register, selection_trace=None, selected_claim_ids=None):
    """Build a persisted dossier dict from research, claims and selection trace."""
    claims = claims_register.get("claims", [])
    story_stems = _story_terms(research)
    claims_by_source = defaultdict(list)
    for c in claims:
        claims_by_source[c.get("source_id")].append(c)

    sources = []
    for s in research.get("sources", []):
        sid = s.get("source_id")
        src_claims = claims_by_source.get(sid, [])
        status_counts = Counter(c.get("verification_status") for c in src_claims)
        relevance = _source_relevance(s, story_stems)
        quote = s.get("quote") or ""
        quote_words = int(s.get("quote_word_count") or len(quote.split()))
        sources.append({
            "source_id": sid,
            "title": s.get("title"),
            "publisher": s.get("publisher"),
            "url": s.get("url"),
            "discovery_url": s.get("discovery_url") or s.get("url"),
            "canonical_url": s.get("canonical_url") or s.get("url"),
            "publisher_url": s.get("publisher_url"),
            "url_resolution": s.get("url_resolution"),
            "url_resolution_method": s.get("url_resolution_method"),
            "syndication_group": s.get("syndication_group"),
            "syndication_of": s.get("syndication_of"),
            "is_syndicated_copy": bool(s.get("is_syndicated_copy")),
            "historical_source": bool(s.get("historical_source")),
            "author": s.get("author"),
            "published_date": s.get("published_date"),
            "event_date": s.get("event_date"),
            "event_date_basis": s.get("event_date_basis"),
            "event_dates": s.get("event_dates") or [],
            "source_type": s.get("source_type"),
            "source_tier": s.get("source_tier"),
            "has_full_text": bool(s.get("has_full_text")),
            "word_count": s.get("word_count"),
            "licence_note": s.get("licence_note"),
            "quote": quote,
            "quote_word_count": quote_words,
            "quote_basis": s.get("quote_basis"),
            "description": s.get("description"),
            "channel_id": s.get("channel_id"),
            "channel_title": s.get("channel_title"),
            "video_id": s.get("video_id"),
            "timestamps": s.get("timestamps") or [],
            "verification_required": bool(s.get("verification_required", False)),
            "claims_to_verify": s.get("claims_to_verify") or [],
            "retrieved_at": s.get("retrieved_at"),
            "claim_count": len(src_claims),
            "claim_ids": sorted(c.get("claim_id") for c in src_claims if c.get("claim_id")),
            "status_counts": dict(status_counts),
            "relevance_score": relevance,
            "scope_note": _scope_note(s, relevance),
        })

    claims_by_status = {}
    for status in STATUS_ORDER:
        items = [_public_claim(c) for c in claims if c.get("verification_status") == status]
        items.sort(key=lambda x: (str(x.get("source_id")), str(x.get("claim_id"))))
        claims_by_status[status] = items
    # Include any unexpected status so nothing is silently dropped.
    for status in sorted({c.get("verification_status") for c in claims} - set(STATUS_ORDER)):
        items = [_public_claim(c) for c in claims if c.get("verification_status") == status]
        claims_by_status[status] = items

    selected_ids = list(selected_claim_ids or [])
    selected_set = set(selected_ids)
    full_text_dates = [
        s.get("published_date") for s in research.get("sources", [])
        if s.get("has_full_text") and s.get("source_tier") != "encyclopedia" and s.get("published_date")
    ]
    latest_full_text_date = max(full_text_dates) if full_text_dates else None
    latest_full_text_sources = sorted({
        s.get("source_id") for s in research.get("sources", [])
        if s.get("has_full_text") and s.get("source_tier") != "encyclopedia"
        and s.get("published_date") == latest_full_text_date
    }) if latest_full_text_date else []
    latest_full_text_claim_ids = [
        c.get("claim_id") for c in claims if c.get("source_id") in latest_full_text_sources
    ]
    latest_full_text_selected = [cid for cid in latest_full_text_claim_ids if cid in selected_set]

    selection_summary = {
        "selected_count": len(selected_ids),
        "selected_claim_ids": selected_ids,
        "by_bucket": {},
        "by_source": {},
        "latest_full_text_date": latest_full_text_date,
        "latest_full_text_source_ids": latest_full_text_sources,
        "latest_full_text_claim_count": len(latest_full_text_claim_ids),
        "latest_full_text_selected_count": len(latest_full_text_selected),
        "latest_full_text_selected_claim_ids": latest_full_text_selected,
    }
    if selection_trace:
        bucket_counts = Counter()
        source_counts = Counter()
        for t in selection_trace:
            if t.get("selected"):
                bucket_counts[t.get("bucket")] += 1
                source_counts[t.get("source_id")] += 1
        selection_summary["by_bucket"] = dict(bucket_counts)
        selection_summary["by_source"] = dict(source_counts)

    quote_budget = {}
    for s in research.get("sources", []):
        sid = s.get("source_id")
        qw = int(s.get("quote_word_count") or 0)
        quote_budget[sid] = {
            "research_quote_words": qw,
            "script_quote_words": 0,
            "total_quote_words": qw,
            "limit": QUOTE_WORD_LIMIT,
            "remaining_for_script": max(0, QUOTE_WORD_LIMIT - qw),
        }

    chronology = _chronology(research, claims)
    contradictions = _contradictions(claims)
    unresolved_questions = _unresolved_questions(research, claims, contradictions)
    suggested_structure = _suggested_structure(
        claims_by_status, chronology, contradictions, unresolved_questions, sources)
    visual_suggestions = _visual_suggestions(sources, claims, chronology, contradictions)
    entities = _named_entities(research, claims)
    research_quality = dict(research.get("research_quality") or {})
    substantive_ids = {
        s.get("source_id") for s in sources
        if s.get("has_full_text") and s.get("source_tier") in ("primary_official", "major_news", "other")
        and not s.get("is_syndicated_copy") and int(s.get("word_count") or 0) >= 120
    }
    research_quality.setdefault("source_count", len(sources))
    research_quality.setdefault("independent_source_count",
                                      len({s.get("publisher") for s in sources if s.get("publisher") and s.get("source_tier") != "video_reference"}))
    research_quality["substantive_full_text_sources"] = len(substantive_ids)
    research_quality["substantive_publishers"] = len({
        s.get("publisher") for s in sources if s.get("source_id") in substantive_ids and s.get("publisher")
    })
    research_quality["independent_substantive_publishers"] = research_quality["substantive_publishers"]
    research_quality["primary_source_count"] = len([
        s for s in sources if s.get("source_id") in substantive_ids and s.get("source_tier") == "primary_official"
    ])
    research_quality["single_source_claim_count"] = sum(
        1 for c in claims if c.get("verification_status") == "single_source_reporting")
    research_quality["headline_only_lead_count"] = sum(
        1 for s in sources if s.get("source_tier") == "headline_aggregator" or (not s.get("has_full_text") and s.get("source_tier") != "video_reference"))
    research_quality["unresolved_source_identities"] = sum(
        1 for s in sources if (s.get("url_resolution") == "unresolved_headline_aggregator" and "news.google.com" in (s.get("url") or "")) or not s.get("publisher"))
    research_quality["syndicated_copy_count"] = sum(1 for s in sources if s.get("is_syndicated_copy"))
    research_quality["chronology_coverage"] = {
        "entries": len(chronology),
        "dated_sources": sorted({e.get("source_id") for e in chronology if e.get("date") and e.get("source_id")}),
        "earliest": min([e.get("date") for e in chronology if e.get("date")] or [None]) if chronology else None,
        "latest": max([e.get("date") for e in chronology if e.get("date")] or [None]) if chronology else None,
    }
    research_quality["evidence_gap_count"] = len(research.get("gaps") or [])
    readiness = _story_readiness(research, claims, research_quality)
    research_quality["independently_corroborated_essential_claims"] = readiness["metrics"]["independently_corroborated_essential_claims"]
    visual_research = _visual_research(sources, chronology, readiness)
    bibliography = [
        {
            "source_id": s.get("source_id"),
            "title": s.get("title"),
            "publisher": s.get("publisher"),
            "author": s.get("author"),
            "published_date": s.get("published_date"),
            "event_date": s.get("event_date"),
            "url": s.get("url"),
            "discovery_url": s.get("discovery_url"),
            "canonical_url": s.get("canonical_url"),
            "publisher_url": s.get("publisher_url"),
            "url_resolution": s.get("url_resolution"),
            "url_resolution_method": s.get("url_resolution_method"),
            "syndication_group": s.get("syndication_group"),
            "is_syndicated_copy": bool(s.get("is_syndicated_copy")),
            "source_type": s.get("source_type"),
            "source_tier": s.get("source_tier"),
            "licence_note": s.get("licence_note"),
            "retrieved_at": s.get("retrieved_at"),
            "quote": s.get("quote"),
            "quote_basis": s.get("quote_basis"),
            "quote_word_count": s.get("quote_word_count"),
            "scope_note": s.get("scope_note"),
        }
        for s in sources
    ]
    editorial_angle = research.get("central_question") or (
        "What does the evidence show about %s?" % (research.get("topic") or research.get("slug") or "this story"))
    dossier = {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": research.get("slug"),
        "topic": research.get("topic"),
        "story_title": research.get("topic"),
        "category": research.get("category"),
        "central_question": research.get("central_question"),
        "editorial_angle": editorial_angle,
        "storage_policy": {
            "full_text_persisted": False,
            "verbatim_claim_text_persisted": False,
            "claim_keywords_only": True,
            "max_quote_words_per_source_across_package": QUOTE_WORD_LIMIT,
            "youtube_transcript_persisted": False,
            "note": "Short source excerpts reuse the research quote field; claim sentences stay in the temporary work cache. No video transcript or caption text is fetched or stored.",
        },
        "research_quality": research_quality,
        "story_readiness": readiness,
        "visual_research": visual_research,
        "gaps": research.get("gaps", []),
        "evidence_gaps": research.get("gaps", []),
        "sources": sources,
        "total_claims": len(claims),
        "status_counts": dict(Counter(c.get("verification_status") for c in claims)),
        "claims_by_status": claims_by_status,
        "chronology": chronology,
        "contradictions": contradictions,
        "source_conflicts": contradictions,
        "unresolved_questions": unresolved_questions,
        "entities": entities,
        "suggested_structure": suggested_structure,
        "visual_suggestions": visual_suggestions,
        "bibliography": bibliography,
        "selection": selection_summary,
        "quote_budget": quote_budget,
        "editorial_notes": [
            "Confirmed facts come from primary/official sources; check whether the source is a primary statement or a feature article.",
            "Corroborated reporting requires independent publishers; same-publisher repeats and Wikipedia never corroborate.",
            "Single-source reporting must be attributed in the narration when it supports a factual paragraph.",
            "Background (encyclopedia) is historical context only and never counts as verification.",
            "Allegations, opinion and unverified items must be attributed or omitted; headlines cannot support factual paragraphs.",
            "Chronology lists explicit event dates separately from publication dates; publication dates are never treated as event dates.",
            "The dossier stores claim keywords and provenance only; full claim sentences remain in the temporary work cache.",
            "YouTube channel RSS metadata is a discovery/reference lead only. It never verifies a claim, and no transcript, caption or video is fetched.",
            "The editorial export is a self-contained research package for external writing. It does not claim that a script was generated by an LLM.",
        ],
    }
    return dossier


def _md_escape(value):
    return str(value or "").replace("|", "\\|").replace("\n", " ").strip()


def render_dossier_md(dossier):
    lines = [
        "# Research dossier: %s" % (dossier.get("topic") or dossier.get("slug")),
        "",
        "- Generated: %s" % dossier.get("generated_at"),
        "- Slug: `%s`" % dossier.get("slug"),
        "- Category: %s" % dossier.get("category"),
        "- Central question: %s" % (dossier.get("central_question") or "-"),
        "- Sources: %d; claims: %d" % (len(dossier.get("sources", [])), dossier.get("total_claims", 0)),
        "- Status counts: %s" % ", ".join(
            "%s=%d" % (k, v) for k, v in sorted((dossier.get("status_counts") or {}).items())
        ),
        "- Storage: full article text and verbatim claim sentences are not persisted; each source carries one short excerpt (<= 12 words); total quote budget per source across the package is %d words." % QUOTE_WORD_LIMIT,
        "",
        "## Research quality",
        "",
    ]
    rq = dossier.get("research_quality") or {}
    for key in ("source_count", "independent_source_count", "full_text_source_count",
                "substantive_full_text_sources", "substantive_publishers",
                "primary_source_count", "independently_corroborated_essential_claims",
                "single_source_claim_count", "headline_only_leads", "headline_source_count",
                "unresolved_source_identities", "unresolved_headline_urls",
                "syndicated_copy_count", "evidence_gap_count"):
        if key in rq:
            lines.append("- %s: %s" % (key.replace("_", " "), rq[key]))
    if rq.get("chronology_coverage"):
        cc = rq["chronology_coverage"]
        lines.append("- chronology coverage: %s entries; %s dated source(s); earliest %s; latest %s" % (
            cc.get("entries"), len(cc.get("dated_sources") or []), cc.get("earliest"), cc.get("latest")))
    readiness = dossier.get("story_readiness") or {}
    if readiness:
        lines += ["", "## Story readiness", "", "- Decision: **%s**" % readiness.get("status"),
                  "- Summary: %s" % readiness.get("summary"),
                  "- Note: %s" % readiness.get("decision_note")]
        for name, item in (readiness.get("checks") or {}).items():
            lines.append("- %s: %s/%s (%s)" % (
                name.replace("_", " "), item.get("value"), item.get("target"),
                "pass" if item.get("pass") else "not met"))
    if rq.get("date_range"):
        dr = rq["date_range"]
        lines.append("- Date range: earliest publication %s; latest publication %s; latest full-text publication %s" % (
            dr.get("earliest_publication"), dr.get("latest_publication"), dr.get("latest_full_text_publication")))
    lines += ["", "## Research gaps", ""]
    gaps = dossier.get("gaps") or []
    lines += ["- %s" % g for g in gaps] if gaps else ["- None reported."]

    lines += [
        "",
        "## Source inventory (short excerpt + provenance)",
        "",
        "| ID | Publisher | Published | Event date | Tier | Full text | Claims | Short excerpt | Scope note |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for s in dossier.get("sources", []):
        lines.append("| %s | %s | %s | %s | %s | %s | %d | %s | %s |" % (
            _md_escape(s.get("source_id")),
            _md_escape(s.get("publisher")),
            _md_escape(s.get("published_date")),
            _md_escape(s.get("event_date") or "-"),
            _md_escape(s.get("source_tier")),
            "yes" if s.get("has_full_text") else "no",
            s.get("claim_count", 0),
            _md_escape(s.get("quote") or "-"),
            _md_escape(s.get("scope_note")),
        ))
    lines += ["", "Source URLs and licence notes are in `dossier.json`.", ""]

    lines += ["## Claims by classification", ""]
    for status in STATUS_ORDER:
        items = (dossier.get("claims_by_status") or {}).get(status) or []
        lines.append("### %s (%d)" % (STATUS_LABELS.get(status, status), len(items)))
        lines.append("")
        if not items:
            lines.append("- None.")
            lines.append("")
            continue
        for c in items:
            extra = []
            if c.get("corroborated_by"):
                extra.append("corroborated by %s" % ", ".join(c["corroborated_by"]))
            if c.get("contradictory_evidence"):
                extra.append("contradictory evidence: %s" % "; ".join(
                    "%s (%s)" % (e.get("publisher"), e.get("reason")) for e in c["contradictory_evidence"]
                ))
            if c.get("notes"):
                extra.append(c["notes"])
            lines.append("- **%s** — %s (%s), published %s, %s, basis %s — keywords: %s%s" % (
                c.get("claim_id"), c.get("publisher"), c.get("source_id"),
                c.get("publication_date") or "-", c.get("verification_status"),
                c.get("evidence_basis") or "-",
                ", ".join(c.get("claim_keywords") or []) or "-",
                (" — " + "; ".join(extra)) if extra else "",
            ))
        lines.append("")

    lines += ["## Chronology", "", "| Date | Type | Source | Publisher | Note |", "| --- | --- | --- | --- | --- |"]
    for e in dossier.get("chronology", []):
        note = e.get("note") or ""
        if e.get("claim_id"):
            note += "; claim %s keywords: %s" % (e.get("claim_id"), ", ".join(e.get("claim_keywords") or []))
        if e.get("basis"):
            note += "; basis: %s" % e.get("basis")
        lines.append("| %s | %s | %s | %s | %s |" % (
            _md_escape(e.get("date")), _md_escape(e.get("date_type")),
            _md_escape(e.get("source_id")), _md_escape(e.get("publisher")), _md_escape(note),
        ))

    lines += ["", "## Contradictions and differing evidence", ""]
    contradictions = dossier.get("contradictions") or []
    if not contradictions:
        lines.append("- None detected.")
    for c in contradictions:
        lines.append("- **%s** (%s, %s) vs **%s** (%s, %s): %s" % (
            c.get("claim_id"), c.get("publisher"), c.get("source_id"),
            c.get("other_claim_id"), c.get("other_publisher"), c.get("other_source_id"),
            c.get("reason"),
        ))

    sel = dossier.get("selection") or {}
    lines += [
        "",
        "## Selection trace summary",
        "",
        "- Selected claims: %d" % sel.get("selected_count", 0),
        "- By bucket: %s" % ", ".join("%s=%d" % (k, v) for k, v in sorted((sel.get("by_bucket") or {}).items())),
        "- By source: %s" % ", ".join("%s=%d" % (k, v) for k, v in sorted((sel.get("by_source") or {}).items())),
        "- Latest full-text publication: %s" % (sel.get("latest_full_text_date") or "-"),
        "- Latest full-text sources: %s" % (", ".join(sel.get("latest_full_text_source_ids") or []) or "-"),
        "- Latest full-text claims selected: %d of %d" % (
            sel.get("latest_full_text_selected_count", 0), sel.get("latest_full_text_claim_count", 0)),
        "",
        "## Quote budget (per source, across persisted package)",
        "",
        "| Source | Research excerpt words | Script quote words | Total | Limit | Remaining for script |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for sid, qb in sorted((dossier.get("quote_budget") or {}).items()):
        lines.append("| %s | %d | %d | %d | %d | %d |" % (
            sid, qb.get("research_quote_words", 0), qb.get("script_quote_words", 0),
            qb.get("total_quote_words", 0), qb.get("limit", QUOTE_WORD_LIMIT),
            qb.get("remaining_for_script", 0),
        ))

    lines += ["", "## Unresolved questions", ""]
    questions = dossier.get("unresolved_questions") or []
    lines += ["- %s" % q for q in questions] if questions else ["- None recorded."]

    entities = dossier.get("entities") or {}
    lines += ["", "## Named-entity reading aid", ""]
    if entities.get("extraction_note"):
        lines.append("- Note: %s" % entities["extraction_note"])
    for group in ("people", "clubs", "organizations", "other_named_entities"):
        items = entities.get(group) or []
        if items:
            lines.append("- %s: %s" % (group.replace("_", " ").title(), ", ".join(
                "%s [%s]" % (x.get("name"), ", ".join(x.get("source_ids") or []) or "-") for x in items[:12]
            )))

    lines += ["", "## Suggested documentary structure", ""]
    for item in dossier.get("suggested_structure") or []:
        lines.append("%d. **%s** — %s" % (
            item.get("order", 0), item.get("working_title"), item.get("purpose")))
        if item.get("claim_ids"):
            lines.append("   - Claim IDs: %s" % ", ".join(item["claim_ids"][:30]))
        if item.get("questions"):
            lines.append("   - Questions: %d listed in `editorial-package.json`" % len(item["questions"]))

    lines += ["", "## Suggested original visual treatments", ""]
    for item in dossier.get("visual_suggestions") or []:
        lines.append("- **%s** — %s Rule: %s" % (
            item.get("visual_type"), item.get("purpose"), item.get("rule")))

    vr = dossier.get("visual_research") or {}
    lines += ["", "## Visual research preparation", "", "- Policy: %s" % vr.get("policy", "")]
    lines.append("- Preparation status: %s" % vr.get("preparation_status"))
    for category in ("historical_photographs", "relevant_match_imagery", "stadium_imagery",
                     "maps", "tactical_illustrations", "historical_timelines",
                     "original_graphic_opportunities"):
        item = vr.get(category) or {}
        lines.append("- **%s** — status: %s; action: %s" % (
            category.replace("_", " "), item.get("status"), item.get("action")))
        for cand in item.get("candidates") or []:
            lines.append("  - %s | %s | %s | reuse: %s" % (
                cand.get("source_id"), cand.get("publisher"), cand.get("url"), cand.get("reuse_status")))

    lines += ["", "## Bibliography", ""]
    for b in dossier.get("bibliography") or []:
        lines.append("- **%s** — %s, *%s* (%s). %s — %s" % (
            b.get("source_id"), b.get("publisher") or "unknown", b.get("title") or "untitled",
            b.get("published_date") or "date missing", b.get("url") or "URL missing",
            b.get("licence_note") or "licence not established"))

    lines += ["", "## Editorial notes", ""]
    lines += ["- %s" % n for n in dossier.get("editorial_notes", [])]
    lines.append("")
    return "\n".join(lines)


def build_editorial_export(dossier):
    """Build a self-contained writing package from the research dossier.

    It keeps the existing storage policy: claim IDs, source references, short
    source excerpts and provenance metadata only. No full article text, claim
    sentences or video transcripts are added.
    """
    claims_by_status = dossier.get("claims_by_status") or {}
    all_claims = []
    for status in list(STATUS_ORDER) + sorted(set(claims_by_status) - set(STATUS_ORDER)):
        all_claims.extend(claims_by_status.get(status) or [])
    source_evidence = []
    for s in dossier.get("sources") or []:
        source_evidence.append({
            "source_id": s.get("source_id"),
            "title": s.get("title"),
            "publisher": s.get("publisher"),
            "url": s.get("url"),
            "discovery_url": s.get("discovery_url"),
            "canonical_url": s.get("canonical_url"),
            "publisher_url": s.get("publisher_url"),
            "url_resolution": s.get("url_resolution"),
            "syndication_group": s.get("syndication_group"),
            "syndication_of": s.get("syndication_of"),
            "is_syndicated_copy": s.get("is_syndicated_copy"),
            "historical_source": s.get("historical_source"),
            "published_date": s.get("published_date"),
            "source_tier": s.get("source_tier"),
            "source_type": s.get("source_type"),
            "has_full_text": s.get("has_full_text"),
            "quote": s.get("quote") or "",
            "quote_basis": s.get("quote_basis"),
            "quote_word_count": s.get("quote_word_count", 0),
            "licence_note": s.get("licence_note"),
            "scope_note": s.get("scope_note"),
            "claim_ids": s.get("claim_ids") or [],
            "description": s.get("description"),
            "channel_id": s.get("channel_id"),
            "channel_title": s.get("channel_title"),
            "video_id": s.get("video_id"),
            "timestamps": s.get("timestamps") or [],
            "claims_to_verify": s.get("claims_to_verify") or [],
            "verification_required": s.get("verification_required", False),
        })
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "artifact_type": "footbaplays_editorial_export",
        "slug": dossier.get("slug"),
        "story_title": dossier.get("story_title") or dossier.get("topic"),
        "editorial_angle": dossier.get("editorial_angle") or dossier.get("central_question"),
        "central_question": dossier.get("central_question"),
        "purpose": (
            "Self-contained research package for external editorial writing. "
            "It does not claim that a script was generated by an LLM or assembled automatically."
        ),
        "writing_rules": [
            "Use only claims and evidence in this package; do not invent facts, quotes, statistics, scenes or chronology.",
            "Cite claim IDs and source IDs for every factual statement.",
            "Attribute single-source reporting. Label allegations, opinion and unverified items.",
            "Treat Wikipedia as background only and YouTube metadata as a reference lead only; neither proves a claim.",
            "Do not copy another creator's script, narration, video, audio or graphics. Use original writing and visuals.",
            "Keep the 25-word per-source quote budget; do not reproduce full articles or long passages.",
        ],
        "claim_count": len(all_claims),
        "claim_ids": [c.get("claim_id") for c in all_claims if c.get("claim_id")],
        "status_counts": dossier.get("status_counts") or {},
        "claims_by_status": claims_by_status,
        "claims": all_claims,
        "source_evidence": source_evidence,
        "chronology": dossier.get("chronology") or [],
        "source_conflicts": dossier.get("contradictions") or [],
        "contradictions": dossier.get("contradictions") or [],
        "unresolved_questions": dossier.get("unresolved_questions") or [],
        "evidence_gaps": dossier.get("gaps") or [],
        "entities": dossier.get("entities") or {},
        "suggested_documentary_structure": dossier.get("suggested_structure") or [],
        "story_readiness": dossier.get("story_readiness") or {},
        "visual_suggestions": dossier.get("visual_suggestions") or [],
        "visual_research": dossier.get("visual_research") or {},
        "youtube_references": [s for s in source_evidence if s.get("source_type") == "youtube_video" or s.get("source_tier") == "video_reference"],
        "bibliography": dossier.get("bibliography") or [],
        "editorial_notes": dossier.get("editorial_notes") or [],
        "storage_policy": dossier.get("storage_policy") or {},
        "research_quality": dossier.get("research_quality") or {},
    }


def render_editorial_export_md(export):
    lines = [
        "# Editorial export: %s" % (export.get("story_title") or export.get("slug")),
        "",
        "- Generated: %s" % export.get("generated_at"),
        "- Slug: `%s`" % export.get("slug"),
        "- Editorial angle: %s" % (export.get("editorial_angle") or "-"),
        "- Claims: %d; sources: %d; chronology entries: %d" % (
            export.get("claim_count", 0), len(export.get("source_evidence") or []),
            len(export.get("chronology") or [])),
        "- Purpose: %s" % export.get("purpose"),
        "- Story readiness: **%s** — %s" % (
            (export.get("story_readiness") or {}).get("status"),
            (export.get("story_readiness") or {}).get("summary")),
        "",
        "## Writing rules",
        "",
    ]
    lines += ["- %s" % x for x in (export.get("writing_rules") or [])]

    lines += ["", "## Evidence gaps", ""]
    gaps = export.get("evidence_gaps") or []
    lines += ["- %s" % g for g in gaps] if gaps else ["- None reported."]

    lines += ["", "## Unresolved questions", ""]
    qs = export.get("unresolved_questions") or []
    lines += ["- %s" % q for q in qs] if qs else ["- None recorded."]

    lines += ["", "## Claims by status (IDs and provenance)", ""]
    for status in list(STATUS_ORDER) + sorted(set(export.get("claims_by_status") or {}) - set(STATUS_ORDER)):
        items = (export.get("claims_by_status") or {}).get(status) or []
        lines.append("### %s (%d)" % (STATUS_LABELS.get(status, status), len(items)))
        lines.append("")
        if not items:
            lines.append("- None.")
            lines.append("")
            continue
        for c in items:
            lines.append("- **%s** — %s (%s), published %s, %s — keywords: %s%s" % (
                c.get("claim_id"), c.get("publisher"), c.get("source_id"),
                c.get("publication_date") or "-", c.get("verification_status"),
                ", ".join(c.get("claim_keywords") or []) or "-",
                (" — " + c.get("source_url")) if c.get("source_url") else ""))
        lines.append("")

    lines += ["", "## Source evidence and short excerpts", ""]
    for s in export.get("source_evidence") or []:
        lines.append("- **%s** — %s, *%s* (%s). %s" % (
            s.get("source_id"), s.get("publisher") or "unknown", s.get("title") or "untitled",
            s.get("published_date") or "date missing", s.get("url") or "URL missing"))
        lines.append("  - Tier: %s; type: %s; full text: %s; claims: %s" % (
            s.get("source_tier"), s.get("source_type"), "yes" if s.get("has_full_text") else "no",
            ", ".join(s.get("claim_ids") or []) or "none"))
        if s.get("quote"):
            lines.append("  - Short excerpt: \"%s\" (%d words; %s)" % (
                s.get("quote"), s.get("quote_word_count", 0), s.get("quote_basis") or "basis unknown"))
        if s.get("description"):
            lines.append("  - Public video description: %s" % s.get("description"))
        if s.get("timestamps"):
            lines.append("  - Public description timestamps: %s" % "; ".join(
                "%s %s" % (t.get("timestamp"), t.get("label")) for t in s["timestamps"]))
        if s.get("verification_required"):
            lines.append("  - Reference only: every assertion requires independent verification.")
        if s.get("is_syndicated_copy"):
            lines.append("  - Syndication: likely copy; cannot corroborate independently.")
        if s.get("scope_note"):
            lines.append("  - Scope: %s" % s["scope_note"])

    lines += ["", "## Chronology", "", "| Date | Type | Source | Publisher | Note |", "| --- | --- | --- | --- | --- |"]
    for e in export.get("chronology") or []:
        note = e.get("note") or ""
        if e.get("claim_id"):
            note += "; claim %s keywords: %s" % (e.get("claim_id"), ", ".join(e.get("claim_keywords") or []))
        if e.get("basis"):
            note += "; basis: %s" % e.get("basis")
        lines.append("| %s | %s | %s | %s | %s |" % (
            _md_escape(e.get("date")), _md_escape(e.get("date_type")),
            _md_escape(e.get("source_id")), _md_escape(e.get("publisher")), _md_escape(note)))

    lines += ["", "## Source conflicts", ""]
    conflicts = export.get("source_conflicts") or []
    lines += ["- None detected."] if not conflicts else []
    for c in conflicts:
        lines.append("- **%s** (%s, %s) vs **%s** (%s, %s): %s" % (
            c.get("claim_id"), c.get("publisher"), c.get("source_id"),
            c.get("other_claim_id"), c.get("other_publisher"), c.get("other_source_id"),
            c.get("reason")))

    readiness = export.get("story_readiness") or {}
    lines += ["", "## Story readiness", "", "- Decision: **%s**" % readiness.get("status"),
              "- Summary: %s" % readiness.get("summary")]
    for name, item in (readiness.get("checks") or {}).items():
        lines.append("- %s: %s/%s (%s)" % (
            name.replace("_", " "), item.get("value"), item.get("target"),
            "pass" if item.get("pass") else "not met"))

    lines += ["", "## Suggested documentary structure", ""]
    for item in export.get("suggested_documentary_structure") or []:
        lines.append("%d. **%s** — %s" % (
            item.get("order", 0), item.get("working_title"), item.get("purpose")))
        if item.get("claim_ids"):
            lines.append("   - Claim IDs: %s" % ", ".join(item["claim_ids"]))
        if item.get("conflict_pairs"):
            lines.append("   - Conflict pairs: %s" % ", ".join(" / ".join(p) for p in item["conflict_pairs"]))
        if item.get("questions"):
            lines.append("   - Questions: %s" % "; ".join(item["questions"]))

    lines += ["", "## Visual suggestions", ""]
    for item in export.get("visual_suggestions") or []:
        lines.append("- **%s** — %s Rule: %s" % (
            item.get("visual_type"), item.get("purpose"), item.get("rule")))
        if item.get("claim_ids"):
            lines.append("  - Claim IDs: %s" % ", ".join(item["claim_ids"]))
        if item.get("source_ids"):
            lines.append("  - Source IDs: %s" % ", ".join(item["source_ids"]))

    vr = export.get("visual_research") or {}
    lines += ["", "## Visual research preparation", "", "- Policy: %s" % vr.get("policy", ""),
              "- Preparation status: %s" % vr.get("preparation_status")]
    for category in ("historical_photographs", "relevant_match_imagery", "stadium_imagery",
                     "maps", "tactical_illustrations", "historical_timelines",
                     "original_graphic_opportunities"):
        item = vr.get(category) or {}
        lines.append("- **%s** — status: %s; action: %s" % (
            category.replace("_", " "), item.get("status"), item.get("action")))
        for cand in item.get("candidates") or []:
            lines.append("  - %s | %s | %s | reuse: %s" % (
                cand.get("source_id"), cand.get("publisher"), cand.get("url"), cand.get("reuse_status")))

    lines += ["", "## Bibliography", ""]
    for b in export.get("bibliography") or []:
        lines.append("- **%s** — %s, *%s* (%s). %s — %s" % (
            b.get("source_id"), b.get("publisher") or "unknown", b.get("title") or "untitled",
            b.get("published_date") or "date missing", b.get("url") or "URL missing",
            b.get("licence_note") or "licence not established"))

    lines += ["", "## Editorial notes", ""]
    lines += ["- %s" % n for n in (export.get("editorial_notes") or [])]
    lines.append("")
    return "\n".join(lines)


def write_dossier(story_dir, dossier):
    from .common import write_json, write_text
    write_json(story_dir / "dossier.json", dossier)
    write_text(story_dir / "dossier.md", render_dossier_md(dossier))


def write_editorial_export(story_dir, export):
    from .common import write_json, write_text
    write_json(story_dir / "editorial-package.json", export)
    write_text(story_dir / "editorial-package.md", render_editorial_export_md(export))
