"""Claim extraction, classification, independent corroboration and contradiction checks."""

import re
from collections import defaultdict

from . import feeds
from .common import (
    EDITORIAL_DIR,
    LANG_ALLEGATION,
    LANG_OPINION,
    LANG_RUMOUR,
    extract_numbers,
    jaccard,
    normalise_text,
    now_iso,
    overlap_coefficient,
    read_json,
    split_sentences,
    stem_tokens,
    tokenize,
    work_file,
    write_json,
    write_text,
)
from .discovery import extract_event_dates

STATUS_LABELS = {
    "confirmed_fact": "Confirmed fact (primary or official source)",
    "corroborated_reporting": "Independently corroborated reporting",
    "single_source_reporting": "Single-source reporting",
    "allegation": "Allegation",
    "opinion_analysis": "Opinion or analysis",
    "unverified": "Unverified information",
    "background": "Background (encyclopedia; not verification)",
}

VERIFIED_STATUSES = ("confirmed_fact", "corroborated_reporting")
USABLE_STATUSES = (
    "confirmed_fact", "corroborated_reporting", "single_source_reporting",
    "background", "allegation", "opinion_analysis",
)

GENERIC_CLAIM_TOKENS = {
    "club", "clubs", "football", "soccer", "player", "players", "team", "teams", "season", "match",
    "matches", "game", "games", "league", "leagues", "year", "time", "new", "first", "last", "one",
    "two", "three", "also", "said", "says", "would", "could", "professional", "men", "women",
    "united", "usl", "mls", "fifa", "uefa", "york",
}


def _clean_sentence(sentence):
    s = " ".join(sentence.split())
    s = re.sub(r"\[\d+\]", "", s)
    s = re.sub(r"\s+([.,;:!?])", r"\1", s)
    s = s.replace("\u2019", "'").replace("\u2018", "'")
    return s.strip()


def _is_factual_sentence(sentence):
    words = sentence.split()
    if len(words) < 8 or len(words) > 52:
        return False
    if sentence.endswith("?"):
        return False
    if not re.search(r"[A-Za-z]{3,}", sentence):
        return False
    if sentence.count("|") >= 2:
        return False
    low = normalise_text(sentence)
    if any(x in low for x in (
        "subscribe", "newsletter", "cookie", "sign up", "click here", "read more", "follow us",
        "all rights reserved", "bring expert analysis", "support the guardian", "reuse this content",
        "most viewed", "share this", "comments", "advertisement", "paid content", "download the app",
        "available for purchase", "terms of service", "privacy policy", "contact us",
        # Website navigation, table blurbs and calls to action are not reporting.
        "take a look", "check out", "check the", "check overall", "click ", "keep yourself",
        "stay up to date", "up to date", "find out", "want to see", "here's how", "here are",
        "let's take", "we take a look", "follow all the action", "following the action",
        "latest statistics", "official website", "for more information", "view the full",
    )):
        return False
    return True


def _claim_has_substance(sentence):
    toks = tokenize(sentence)
    distinctive = [t for t in toks if t not in GENERIC_CLAIM_TOKENS and len(t) >= 3]
    return len(distinctive) >= 3


def _has_marker(text, markers):
    low = " " + normalise_text(text) + " "
    for m in markers:
        m = normalise_text(m).strip()
        if not m:
            continue
        if " " in m:
            if " " + m + " " in low:
                return True
        elif re.search(r"\b" + re.escape(m) + r"\b", low):
            return True
    return False


def _detect_language(text):
    if _has_marker(text, LANG_ALLEGATION):
        return "allegation"
    if _has_marker(text, LANG_OPINION):
        return "opinion_analysis"
    return None


def _is_rumour_headline(text):
    return _has_marker(text, LANG_RUMOUR)


EVENT_YEAR_RE = re.compile(
    r"\b(?:founded|established|formed|joined|left|died|born|won|signed|appointed|folded|collapsed|"
    r"ceased|launched|returned|began|started|ended|acquired|bought|sold|moved|debuted|promoted|"
    r"relegated|retired|resigned|sacked)\b[^.]{0,40}?\b(?:in|on|since|from|until)\s+((?:19|20)\d{2})\b",
    flags=re.I,
)


def _event_date_in_claim(text, published_date=None):
    dates = extract_event_dates(text)
    day = [d for d in dates if d["precision"] == "day"]
    if day:
        return day[0]["date"], "explicit_day_in_claim"
    rel = feeds.relative_event_dates(text, published_date)
    if rel:
        return rel[0]["date"], "relative_weekday_resolved_from_publication_date"
    if any(d["precision"] == "year" for d in dates):
        m = EVENT_YEAR_RE.search(text)
        if m:
            return m.group(1), "event_year_in_claim"
    return None, None


def _claim_keywords(text):
    out = []
    for t in tokenize(text):
        if t in GENERIC_CLAIM_TOKENS or len(t) < 3:
            continue
        if t not in out:
            out.append(t)
        if len(out) >= 10:
            break
    return out


def _date_words(text):
    return set(re.findall(
        r"\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|"
        r"April|May|June|July|August|September|October|November|December)\b",
        str(text or ""), flags=re.I,
    )) and {m.lower() for m in re.findall(
        r"\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|"
        r"April|May|June|July|August|September|October|November|December)\b",
        str(text or ""), flags=re.I,
    )}


def _source_sentences(source):
    """Yield (sentence, paragraph) candidates for a source."""
    excerpts = source.get("excerpts") or []
    if source.get("source_tier") == "encyclopedia":
        paras = [p for p in excerpts if len(p) >= 60]
        # Take the lead plus a spread of paragraphs across the whole page.
        if len(paras) > 30:
            first = paras[:8]
            rest = paras[8:]
            step = max(1, len(rest) // 22)
            picked = first + rest[::step][:22]
        else:
            picked = paras
        for p in picked:
            for s in split_sentences(p):
                yield _clean_sentence(s), p
        return
    for p in excerpts:
        for s in split_sentences(p):
            yield _clean_sentence(s), p


def _proper_stems(text):
    """Stemmed capitalised tokens that are not sentence-initial.

    Used as a specificity signal for corroboration: two independent reports of
    the same event tend to share named people, clubs, places or figures even
    when their surrounding wording differs.
    """
    out = set()
    for sentence in split_sentences(text) or [str(text or "")]:
        words = re.findall(r"[A-Za-z][A-Za-z'\u2019-]+", str(sentence or ""))
        for idx, word in enumerate(words):
            if idx == 0 and not word.isupper():
                continue
            if len(word) >= 2 and word[0].isupper() and not word.isupper():
                stemmed = stem_tokens([normalise_text(word)])
                out |= {s for s in stemmed if len(s) >= 3 and s not in GENERIC_CLAIM_TOKENS}
            elif len(word) >= 2 and word.isupper():
                stemmed = stem_tokens([normalise_text(word)])
                out |= {s for s in stemmed if len(s) >= 3 and s not in GENERIC_CLAIM_TOKENS}
    return out


OFFICIAL_ACT_RE = re.compile(
    r"\b(?:announc\w*|confirm\w*|declar\w*|statement\w*|releas\w*|publish\w*|fil(?:e|ed|es|ing)\b|"
    r"rul(?:e|ed|es|ing)\b|approv\w*|appoint\w*|sign(?:ed|s|ing)?\b|complet\w*|agree\w*|"
    r"acquir\w*|unveil\w*|launch\w*|open(?:ed|s|ing)?\b|clos(?:ed|es|ing)?\b|suspend\w*|"
    r"relegat\w*|promot\w*|fin(?:e|ed|es|ing)\b|ban(?:ned|s|ning)?\b|award\w*|rank(?:ed|s|ing)?\b|"
    r"record(?:ed|s|ing)?\b|regist\w*|list(?:ed|s|ing)?\b|report(?:ed|s|ing)?\b|show(?:ed|s|ing)?\b|"
    r"said|says|told)\b"
)
INSTITUTIONAL_RE = re.compile(
    r"\b(?:club|board|league|team|company|group|federation|organi[sz]ation|committee|council|"
    r"department|ministry|commission|union|association|authority|owner|ownership)\b"
)


def _looks_like_quoted_or_feature_speech(text):
    """True when a sentence is quoted speech, feature colour or first-person prose."""
    raw = str(text or "")
    if any(ch in raw for ch in ('"', '\u201c', '\u201d')):
        return True
    low = normalise_text(raw)
    if re.search(r"\b(?:i|we|our|us|my|me)\b", low):
        return True
    if re.search(r"\b(?:according to|reportedly|remembers|recalls|explains)\b", low):
        return True
    if re.search(r"\b(?:said|says|told)\b", low):
        # An institutional statement ("the club said...") is an official act;
        # a named individual's reported speech is single-source testimony.
        return not INSTITUTIONAL_RE.search(low)
    return False


def _provisional_status(source, text, is_headline):
    tier = source.get("source_tier")
    if tier == "encyclopedia":
        return "background"
    lang = _detect_language(text)
    if lang == "allegation":
        return "allegation"
    if lang == "opinion_analysis":
        return "opinion_analysis"
    if is_headline:
        if _is_rumour_headline(text):
            return "unverified"
        # A headline is a lead, not a fully verified report.
        return "single_source_reporting"
    if tier == "primary_official":
        low = normalise_text(text)
        if any(m in low for m in (" will ", " would ", " may ", " might ", " could ", " aims to ",
                                  " aim to ", " intend", " plans to ", " plan to ", " projected",
                                  " expected to ", " hope to ", " reportedly ", " rumour",
                                  " our mission ", " we will ", " we intend ")):
            return "unverified"
        # Official domains also publish features, interviews and quoted reactions.
        # Only unattributed factual records/announcements count as confirmed facts:
        # require an explicit official-act signal, not merely an official domain.
        if _looks_like_quoted_or_feature_speech(text):
            return "single_source_reporting"
        if not OFFICIAL_ACT_RE.search(low):
            return "single_source_reporting"
        # Feature prose uses narrative colour ("they seized it with both hands",
        # "made themselves heard") rather than a record or announcement.
        if re.match(r"^(?:but|and|so|yet|still|now)\b", low) or re.search(
                r"\b(?:seized|with both hands|made themselves|show their colors|show their colours|"
                r"unleash|first opportunity|first event)\b", low):
            return "single_source_reporting"
        return "confirmed_fact"
    return "single_source_reporting"


def _claim_match_score(a, b):
    """Return a score for two full-text claims from different publishers.

    Corroboration requires the same specific proposition: headline overlap is
    never enough, quantities (digits or written words) must match exactly, date
    words must be compatible, and the substantive wording must be nearly the
    same in both full-text reports.
    """
    if a["source_id"] == b["source_id"] or a["publisher"] == b["publisher"]:
        return 0.0
    if a.get("is_headline") or b.get("is_headline"):
        return 0.0
    if a.get("source_tier") == "encyclopedia" or b.get("source_tier") == "encyclopedia":
        return 0.0
    sa, sb = a["_tokens"], b["_tokens"]
    if len(sa) < 2 or len(sb) < 2:
        return 0.0
    na, nb = set(a["_numbers"]), set(b["_numbers"])
    # If both statements carry figures they must agree; a detail present in only
    # one report (e.g. a stadium capacity) does not block corroboration of the
    # shared proposition.
    if na and nb and na != nb:
        return 0.0
    da, db = _date_words(a["claim"]), _date_words(b["claim"])
    if da and db and not (da & db):
        return 0.0
    ea, eb = a.get("event_date"), b.get("event_date")
    if ea and eb and ea != eb:
        return 0.0
    shared = sa & sb
    substantive = {t for t in shared if len(t) >= 3 and t not in GENERIC_CLAIM_TOKENS}
    sub_a = {t for t in sa if len(t) >= 3 and t not in GENERIC_CLAIM_TOKENS}
    sub_b = {t for t in sb if len(t) >= 3 and t not in GENERIC_CLAIM_TOKENS}
    if len(substantive) < 3 or not sub_a or not sub_b:
        return 0.0
    containment = len(substantive) / float(min(len(sub_a), len(sub_b)))
    j = jaccard(sub_a, sub_b)
    if containment >= 0.78 and j >= 0.42:
        return round(0.75 + 0.25 * (0.6 * containment + 0.4 * j), 3)
    # Same-event rephrased reporting: require at least four substantive shared
    # terms (at least two shared proper-name stems) and solid bidirectional
    # overlap, so unrelated sentences about the same club do not match.
    proper_shared = set(a.get("_proper") or set()) & set(b.get("_proper") or set())
    if len(substantive) >= 4 and len(proper_shared) >= 2 and containment >= 0.38 and j >= 0.18:
        return round(0.70 + 0.20 * min(1.0, containment) + 0.10 * min(1.0, j), 3)
    return 0.0


def _contradiction_reason(a, b):
    """Detect potential contradictions between two claims from different publishers."""
    if a["source_id"] == b["source_id"] or a["publisher"] == b["publisher"]:
        return None
    sa, sb = a["_tokens"], b["_tokens"]
    shared = sa & sb
    substantive = {t for t in shared if t not in GENERIC_CLAIM_TOKENS
                   and t not in {"soccer", "team", "teams", "club", "clubs", "league", "city", "new", "york"}}
    if len(substantive) < 3:
        return None
    oc = overlap_coefficient(sa, sb)
    if oc < 0.68:
        return None
    na, nb = set(a["_numbers"]), set(b["_numbers"])
    la = normalise_text(a["claim"])
    lb = normalise_text(b["claim"])
    neg_a = any(x in la for x in (" not ", " no ", " denied", " denies", " never ", " without "))
    neg_b = any(x in lb for x in (" not ", " no ", " denied", " denies", " never ", " without "))
    if na and nb and not (na & nb) and not (a["is_headline"] and b["is_headline"]):
        # Only report when the statements are close enough to describe the same detail.
        if oc >= 0.78 and len(substantive) >= 4:
            return "different figures in closely matching statements"
    if neg_a != neg_b and oc >= 0.82 and len(substantive) >= 4:
        return "opposite polarity in closely matching statements"
    return None


def _merge_reasons(existing, reason):
    if reason not in existing:
        existing.append(reason)


def build_claims(research, log=None):
    """Build the claims register for a research package and save it."""
    slug = research.get("slug")
    sources = research.get("sources", [])
    claims = []
    per_source_count = defaultdict(int)

    for source in sources:
        tier = source.get("source_tier")
        is_headline = tier == "headline_aggregator" or not source.get("has_full_text", False)
        if is_headline:
            title = source.get("title", "")
            title = re.sub(r"\s+-\s+[^-]{2,40}$", "", title).strip()
            candidates = [(title, " ".join(source.get("excerpts") or [title]))]
            limit = 1
        else:
            candidates = list(_source_sentences(source))
            limit = 60 if tier == "encyclopedia" else 45
        count = 0
        for sentence, paragraph in candidates:
            if count >= limit:
                break
            if not _is_factual_sentence(sentence):
                continue
            if not is_headline and not _claim_has_substance(sentence):
                continue
            if is_headline and len(sentence.split()) < 3:
                continue
            status = _provisional_status(source, sentence, is_headline)
            event_date, event_basis = _event_date_in_claim(sentence, source.get("published_date"))
            claim = {
                "claim_id": "",
                "claim": sentence,
                "source_id": source["source_id"],
                "source_title": source.get("title", ""),
                "publisher": source.get("publisher", ""),
                "source_url": source.get("url", ""),
                "publisher_url": source.get("publisher_url"),
                "url_resolution": source.get("url_resolution"),
                "publication_date": source.get("published_date"),
                "event_date": event_date,
                "event_date_basis": event_basis,
                "source_type": source.get("source_type", "other"),
                "source_tier": tier,
                "evidence_basis": "encyclopedia" if tier == "encyclopedia" else (
                    "headline_only" if is_headline else "full_text"),
                "claim_keywords": _claim_keywords(sentence),
                "numbers": sorted(set(extract_numbers(sentence))),
                "evidence_excerpt": (paragraph or sentence)[:700],
                "verification_status": status,
                "confidence": "low" if is_headline or status in ("background", "unverified") else (
                    "high" if status == "confirmed_fact" else "medium"
                ),
                "corroborated_by": [],
                "independent_corroboration_count": 0,
                "contradictory_evidence": [],
                "notes": "headline only; full article not read" if is_headline and tier == "headline_aggregator" else "",
                "is_headline": is_headline,
                "_tokens": set(stem_tokens(tokenize(sentence))),
                "_proper": _proper_stems(sentence),
                "_numbers": set(extract_numbers(sentence)),
            }
            claims.append(claim)
            count += 1
            per_source_count[source["source_id"]] += 1

    # Assign stable claim IDs in source order.
    for idx, claim in enumerate(claims, 1):
        claim["claim_id"] = "C%03d" % idx

    if log:
        log("extracted %d candidate claims from %d sources" % (len(claims), len(sources)))

    # Corroboration: direct pairwise matches only (no transitive chaining).
    direct_matches = defaultdict(set)
    for i in range(len(claims)):
        ci = claims[i]
        if ci["source_tier"] == "encyclopedia":
            # Wikipedia is background only and must never count toward verification.
            continue
        for j in range(i + 1, len(claims)):
            cj = claims[j]
            if cj["source_tier"] == "encyclopedia" or cj["is_headline"]:
                continue
            if ci["is_headline"]:
                continue
            if ci["source_id"] == cj["source_id"]:
                continue
            if ci["publisher"] == cj["publisher"]:
                continue
            score = _claim_match_score(ci, cj)
            if score >= 0.75:
                direct_matches[i].add(j)
                direct_matches[j].add(i)

    for idx, c in enumerate(claims):
        if c["source_tier"] == "encyclopedia":
            c["verification_status"] = "background"
            c["confidence"] = "low"
            continue
        matched = [claims[j] for j in sorted(direct_matches[idx])]
        if not matched:
            continue
        other_sources = sorted({o["source_id"] for o in matched})
        other_publishers = sorted({o["publisher"] for o in matched})
        c["corroborated_by"] = other_sources
        c["independent_corroboration_count"] = len(other_publishers)
        has_primary_direct = any(
            o["source_tier"] == "primary_official" and not o["is_headline"] for o in matched
        )
        lang = _detect_language(c["claim"])
        if c["is_headline"] and _is_rumour_headline(c["claim"]):
            c["verification_status"] = "unverified"
            c["confidence"] = "low"
            continue
        if c["source_tier"] == "primary_official" and c["verification_status"] == "confirmed_fact":
            c["confidence"] = "high"
        elif lang is None:
            c["verification_status"] = "corroborated_reporting"
            c["confidence"] = "high" if len(set(other_publishers) | {c["publisher"]}) >= 3 else "medium"
        elif lang == "allegation":
            c["verification_status"] = "allegation"
            c["confidence"] = "medium"
        else:
            c["verification_status"] = "opinion_analysis"
        if c["is_headline"]:
            c["notes"] = (c.get("notes", "") + " corroborated by independent reporting").strip()

    # Headline-only claims: label confidence honestly and never upgrade rumours.
    for c in claims:
        if c["source_tier"] == "encyclopedia":
            c["verification_status"] = "background"
            c["confidence"] = "low"
        if c["is_headline"] and c["verification_status"] == "corroborated_reporting":
            c["confidence"] = "medium"

    # Contradiction detection.
    for i in range(len(claims)):
        a = claims[i]
        for j in range(i + 1, len(claims)):
            b = claims[j]
            if a["is_headline"] or b["is_headline"]:
                continue
            reason = _contradiction_reason(a, b)
            if not reason:
                continue
            a["contradictory_evidence"].append({
                "claim_id": b["claim_id"], "source_id": b["source_id"],
                "publisher": b["publisher"], "url": b["source_url"],
                "claim_keywords": b["claim_keywords"], "reason": reason, "_tokens": b["_tokens"], "_numbers": b["_numbers"],
            })
            b["contradictory_evidence"].append({
                "claim_id": a["claim_id"], "source_id": a["source_id"],
                "publisher": a["publisher"], "url": a["source_url"],
                "claim_keywords": a["claim_keywords"], "reason": reason, "_tokens": a["_tokens"], "_numbers": a["_numbers"],
            })
    # Also flag number discrepancies in matching pairs where corroboration failed due to different numbers.
    for i in range(len(claims)):
        a = claims[i]
        if a["contradictory_evidence"] or a["source_tier"] == "encyclopedia":
            continue
        for j in range(i + 1, len(claims)):
            b = claims[j]
            if b["source_tier"] == "encyclopedia" or a["publisher"] == b["publisher"]:
                continue
            sa, sb = a["_tokens"], b["_tokens"]
            shared = sa & sb
            if overlap_coefficient(sa, sb) < 0.78:
                continue
            substantive = {t for t in shared if t not in GENERIC_CLAIM_TOKENS
                           and t not in {"soccer", "team", "teams", "club", "clubs", "league", "city", "new", "york"}}
            if len(substantive) < 4:
                continue
            na, nb = set(a["_numbers"]), set(b["_numbers"])
            if not na or not nb or (na & nb):
                continue
            if a["is_headline"] and b["is_headline"]:
                continue
            reason = "different figures in closely matching statements"
            if any(x["claim_id"] == b["claim_id"] for x in a["contradictory_evidence"]):
                continue
            a["contradictory_evidence"].append({
                "claim_id": b["claim_id"], "source_id": b["source_id"],
                "publisher": b["publisher"], "url": b["source_url"],
                "claim_keywords": b["claim_keywords"], "reason": reason, "_tokens": b["_tokens"], "_numbers": b["_numbers"],
            })
            b["contradictory_evidence"].append({
                "claim_id": a["claim_id"], "source_id": a["source_id"],
                "publisher": a["publisher"], "url": a["source_url"],
                "claim_keywords": a["claim_keywords"], "reason": reason, "_tokens": a["_tokens"], "_numbers": a["_numbers"],
            })
            if len(a["contradictory_evidence"]) >= 3:
                break

    # Trim contradiction lists, store plain JSON (remove internal helper keys), lower confidence.
    for c in claims:
        cleaned = []
        for ev in c["contradictory_evidence"][:3]:
            cleaned.append({k: v for k, v in ev.items() if not k.startswith("_")})
        c["contradictory_evidence"] = cleaned
        if cleaned:
            if c["confidence"] == "high":
                c["confidence"] = "medium"
            elif c["confidence"] == "medium":
                c["confidence"] = "low"
            note = "Contradictory or differing evidence exists; see contradictory_evidence."
            c["notes"] = (c.get("notes", "") + " " + note).strip()
        c.pop("_tokens", None)
        c.pop("_numbers", None)
        c.pop("_proper", None)

    counts = defaultdict(int)
    for c in claims:
        counts[c["verification_status"]] += 1
    status_schema = {status: {"label": label, "count": counts.get(status, 0)}
                     for status, label in STATUS_LABELS.items()}
    corroborated_publishers = sorted({c["publisher"] for c in claims if c["corroborated_by"]})
    meta = {
        "generated_at": now_iso(),
        "slug": slug,
        "topic": research.get("topic"),
        "total_claims": len(claims),
        "status_counts": dict(counts),
        "verification_status_definitions": status_schema,
        "claims_with_independent_corroboration": sum(1 for c in claims if c["corroborated_by"] and c["source_tier"] != "encyclopedia"),
        "claims_with_contradictory_evidence": sum(1 for c in claims if c["contradictory_evidence"]),
        "corroborated_publishers": corroborated_publishers,
    }
    work_register = dict(meta, schema_version=3, claims=claims)
    # Persisted register: no copied source sentences; only metadata, status and keywords.
    persisted_claims = []
    for c in claims:
        pc = {k: v for k, v in c.items() if k not in ("claim", "evidence_excerpt")}
        pc["full_claim_text_location"] = "temporary work cache only (outside repository)"
        persisted_claims.append(pc)
    persisted_register = dict(meta, schema_version=3, claims=persisted_claims)
    persisted_register["storage_policy"] = {
        "verbatim_claim_text_persisted": False,
        "claim_keywords_only": True,
        "max_quote_words_per_source_across_package": 25,
    }
    story_dir = EDITORIAL_DIR / "stories" / slug
    write_json(work_file(slug, "claims.json"), work_register)
    write_json(story_dir / "claims.json", persisted_register)

    # Human-readable register report (metadata only; no copied claim sentences).
    md = [
        "# Claims register: %s" % research.get("topic", slug),
        "",
        "- Total claims: %d" % len(claims),
        "- Independent corroboration: %d claims" % persisted_register["claims_with_independent_corroboration"],
        "- Claims with contradictory or differing evidence: %d" % persisted_register["claims_with_contradictory_evidence"],
        "- Generated: %s" % persisted_register["generated_at"],
        "- Note: persisted claims carry keywords and metadata only. Full claim sentences stay in the temporary work cache and are not persisted.",
        "",
        "## Status summary",
        "",
    ]
    for status, label in STATUS_LABELS.items():
        md.append("- %s: %d" % (label, counts.get(status, 0)))
    md += ["", "## Corroborated and confirmed claims", ""]
    for c in persisted_claims:
        if c["verification_status"] in VERIFIED_STATUSES:
            md.append("- **%s** [%s] keywords: %s" % (c["claim_id"], c["verification_status"], ", ".join(c["claim_keywords"])))
            md.append("  - Sources: %s (%s), %s" % (c["publisher"], c["source_id"], c["source_url"]))
            if c["corroborated_by"]:
                md.append("  - Corroborated by: %s" % ", ".join(c["corroborated_by"]))
            if c["contradictory_evidence"]:
                md.append("  - Contradictory evidence: %s" % "; ".join(
                    "%s (%s)" % (e["publisher"], e["reason"]) for e in c["contradictory_evidence"]
                ))
    md += ["", "## Single-source reporting (selected)", ""]
    singles = [c for c in persisted_claims if c["verification_status"] == "single_source_reporting"]
    for c in singles[:25]:
        md.append("- **%s** [%s] keywords: %s — %s (%s)" % (
            c["claim_id"], c["verification_status"], ", ".join(c["claim_keywords"]), c["publisher"], c["source_id"]))
    if len(singles) > 25:
        md.append("- ... and %d more in claims.json" % (len(singles) - 25))
    md += ["", "## Allegations, opinion and unverified items", ""]
    for c in persisted_claims:
        if c["verification_status"] in ("allegation", "opinion_analysis", "unverified"):
            md.append("- **%s** [%s] keywords: %s — %s" % (
                c["claim_id"], c["verification_status"], ", ".join(c["claim_keywords"]), c["publisher"]))
    md += ["", "## Background claims (Wikipedia; never verification)", ""]
    bg = [c for c in persisted_claims if c["verification_status"] == "background"]
    md.append("- Count: %d (all carry status `background`)" % len(bg))
    write_text(story_dir / "claims.md", "\n".join(md) + "\n")

    if log:
        log("claims: %d total; %s" % (len(claims), ", ".join("%s=%d" % (k, v) for k, v in counts.items())))
    return work_register


def load_claims(slug):
    path = EDITORIAL_DIR / "stories" / slug / "claims.json"
    data = read_json(path)
    if not data:
        raise FileNotFoundError("claims register not found: %s" % path)
    return data


def load_working_claims(slug):
    data = read_json(work_file(slug, "claims.json"))
    if not data:
        raise FileNotFoundError(
            "working claims cache not found for '%s'. Run `research` then `claims` first." % slug
        )
    return data
