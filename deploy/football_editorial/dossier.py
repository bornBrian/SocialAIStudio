"""Curated research dossier and chronology builder.

The dossier is a persisted, human-readable evidence package. It never stores
verbatim claim sentences or full article text: claims are represented by
keywords, status, dates and provenance, and each source carries at most one
short excerpt (the research package's quote, <= 12 words). The 25-word
per-source quote budget is shared with the script and tracked here.
"""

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
            "author": s.get("author"),
            "published_date": s.get("published_date"),
            "event_date": s.get("event_date"),
            "event_date_basis": s.get("event_date_basis"),
            "source_type": s.get("source_type"),
            "source_tier": s.get("source_tier"),
            "has_full_text": bool(s.get("has_full_text")),
            "word_count": s.get("word_count"),
            "licence_note": s.get("licence_note"),
            "quote": quote,
            "quote_word_count": quote_words,
            "quote_basis": s.get("quote_basis"),
            "claim_count": len(src_claims),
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

    dossier = {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": research.get("slug"),
        "topic": research.get("topic"),
        "category": research.get("category"),
        "central_question": research.get("central_question"),
        "storage_policy": {
            "full_text_persisted": False,
            "verbatim_claim_text_persisted": False,
            "claim_keywords_only": True,
            "max_quote_words_per_source_across_package": QUOTE_WORD_LIMIT,
            "note": "Short source excerpts reuse the research quote field; claim sentences stay in the temporary work cache.",
        },
        "research_quality": research.get("research_quality", {}),
        "gaps": research.get("gaps", []),
        "sources": sources,
        "total_claims": len(claims),
        "status_counts": dict(Counter(c.get("verification_status") for c in claims)),
        "claims_by_status": claims_by_status,
        "chronology": _chronology(research, claims),
        "contradictions": _contradictions(claims),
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
    for key in ("source_count", "full_text_source_count", "full_text_publishers",
                "official_full_text_count", "headline_source_count", "independent_publishers",
                "unresolved_headline_urls"):
        if key in rq:
            lines.append("- %s: %s" % (key.replace("_", " "), rq[key]))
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

    lines += ["", "## Editorial notes", ""]
    lines += ["- %s" % n for n in dossier.get("editorial_notes", [])]
    lines.append("")
    return "\n".join(lines)


def write_dossier(story_dir, dossier):
    from .common import write_json, write_text
    write_json(story_dir / "dossier.json", dossier)
    write_text(story_dir / "dossier.md", render_dossier_md(dossier))
