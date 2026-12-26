"""Claim extraction, classification, independent corroboration and contradiction checks."""

import hashlib
import json
import re
from collections import defaultdict
from urllib.parse import urlparse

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
    parse_date,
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

# Candidate core topics for the latest relevant Guardian full-text source.
# These are only candidate filters; a claim must also pass source-text verification.
ESSENTIAL_EVIDENCE_TOPICS = (
    ("operations", ("cease", "suspend", "suspens", "fold", "dead", "shut", "collapse", "scrap", "2027", "end")),
    ("payroll", ("payroll", "wage", "unpaid", "salary", "salaries", "pay", "paid")),
    ("tryout", ("tryout", "try-out", "trial")),
    ("ownership_investment", ("ownership", "owner", "invest", "negotiat", "stake", "sale", "sold",
                               "brand", "intellectual property", "takeover", "bid")),
    ("owner_identity", ("owner", "ownership", "deputy mayor")),
    ("coach_dismissal", ("head coach", "coach", "manager", "fire", "firing", "fired", "dismiss", "sack")),
    ("statement_resignation", ("statement", "resign", "spokesperson", "comment", "publicly",
                               "instagram", "linkedin", "sporting director", "executive")),
    ("season_context", ("inaugural", "campaign", "season", "usl", "league one", "debut", "fan", "home",
                        "field", "turnover", "staff", "intern", "plan")),
)
TOPIC_RANK = {name: idx for idx, (name, _terms) in enumerate(ESSENTIAL_EVIDENCE_TOPICS)}

EVIDENCE_CLASSIFICATIONS = (
    "directly_supported", "attributed_reporting", "historical_context", "allegation", "unsupported",
    "provenance_mismatch",
)


def _evidence_norm(text):
    value = normalise_text(text)
    value = value.replace("\u2019", "'").replace("\u2018", "'")
    value = value.replace("\u201c", '"').replace("\u201d", '"')
    value = value.replace("\u2013", "-").replace("\u2014", "-")
    return re.sub(r"\s+", " ", value).strip()


def _canonical_host(url):
    try:
        host = (urlparse(str(url or "")).netloc or "").lower().split("@")[-1]
        return host.split(":")[0]
    except Exception:
        return ""


def _normalize_url(url):
    raw = str(url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
    except Exception:
        return raw.rstrip("/")
    if not parsed.scheme or not parsed.netloc:
        return raw.rstrip("/")
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port
    except Exception:
        port = None
    if port and not ((scheme == "http" and port == 80) or (scheme == "https" and port == 443)):
        host = "%s:%s" % (host, port)
    path = re.sub(r"/+", "/", parsed.path or "")
    if path != "/":
        path = path.rstrip("/")
    normalized = "%s://%s%s" % (scheme, host, path)
    if parsed.query:
        normalized += "?" + parsed.query
    return normalized


def _normalize_publisher(value):
    return " ".join(str(value or "").split()).casefold()


def _normalize_date(value):
    raw = str(value or "").strip()
    if not raw:
        return ""
    match = re.match(r"^(\d{4}-\d{2}-\d{2})", raw)
    if match:
        return match.group(1)
    try:
        parsed = parse_date(raw)
    except Exception:
        parsed = None
    if parsed is not None:
        return parsed.date().isoformat()
    return raw.casefold()


def research_fingerprint(research):
    """Deterministic identity of one research generation."""
    payload = {
        "slug": (research or {}).get("slug"),
        "generated_at": (research or {}).get("generated_at"),
        "sources": sorted([
            [
                s.get("source_id"), s.get("url"), s.get("publisher"),
                s.get("published_date"), s.get("source_tier"), bool(s.get("has_full_text")),
            ]
            for s in ((research or {}).get("sources") or [])
        ], key=lambda item: str(item[0])),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()


def validate_claim_provenance(claim, source):
    """Compare claim provenance with its resolved research source record.

    Returns (ok, reason). Never copies source metadata onto a claim.
    """
    if not isinstance(claim, dict):
        return False, "missing_source_record"
    source_id = str(claim.get("source_id") or "").strip()
    if not source_id:
        return False, "missing_source_record"
    if not isinstance(source, dict) or not source:
        return False, "missing_source_record"
    if source.get("_provenance_failure"):
        return False, str(source.get("_provenance_failure"))
    source_record_id = str(source.get("source_id") or "").strip()
    if source_record_id and source_record_id != source_id:
        return False, "unknown_source_id"
    if str(source.get("fetch_status") or "").lower() in ("error", "failed", "blocked", "unavailable"):
        return False, "source_status_invalid"
    direct_status = str(source.get("direct_fetch_status") or "").upper()
    if "403" in direct_status and (
            str(source.get("fetch_status") or "").lower() == "ok"
            or str(source.get("url_resolution") or "").lower() == "direct"):
        return False, "direct_403_misrepresented_as_direct_success"
    recovery_url = _normalize_url(source.get("recovery_url"))
    if recovery_url:
        retrieval_url = _normalize_url(source.get("text_retrieval_url"))
        if not retrieval_url or retrieval_url != recovery_url:
            return False, "recovery_retrieval_url_missing"
        if not str(source.get("retrieval_method") or "").strip():
            return False, "recovery_method_missing"
        if not str(source.get("recovery_limitation") or "").strip():
            return False, "recovery_limitation_missing"
        if retrieval_url == _normalize_url(source.get("url") or source.get("canonical_url")):
            return False, "recovery_url_matches_canonical_url"
    source_url = _normalize_url(source.get("url") or source.get("canonical_url"))
    claim_url = _normalize_url(claim.get("source_url") or claim.get("canonical_url"))
    if not source_url or not claim_url or source_url != claim_url:
        return False, "provenance_url_mismatch"
    source_publisher = _normalize_publisher(source.get("publisher"))
    claim_publisher = _normalize_publisher(claim.get("publisher"))
    if not source_publisher or not claim_publisher or source_publisher != claim_publisher:
        return False, "provenance_publisher_mismatch"
    source_date = _normalize_date(source.get("published_date"))
    claim_date = _normalize_date(claim.get("publication_date"))
    if not source_date or not claim_date or source_date != claim_date:
        return False, "provenance_date_mismatch"
    return True, None


def _passage_identity(text):
    return "PASS-" + hashlib.sha256(_evidence_norm(text).encode("utf-8")).hexdigest()[:16]


def stable_claim_identity(canonical_url, passage_text, claim_text):
    """Deterministic claim identity from source URL, passage and claim content."""
    payload = "|".join([
        _normalize_url(canonical_url),
        _passage_identity(passage_text),
        _evidence_norm(claim_text),
    ])
    return "CLM-" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _find_supporting_passage_text(source, claim_text):
    norm_claim = _evidence_norm(claim_text)
    if not norm_claim or not isinstance(source, dict):
        return ""
    for passage in source.get("excerpts") or []:
        for sentence in split_sentences(passage):
            cleaned = _clean_sentence(sentence)
            if norm_claim in _evidence_norm(cleaned):
                return cleaned
    return ""

def _source_strong_relevance(research, source):
    strong_terms = [normalise_text(t).strip() for t in (research.get("strong_terms") or []) if str(t).strip()]
    if not strong_terms:
        return True
    haystack = _evidence_norm(" ".join([
        str(source.get("title") or ""),
        " ".join(source.get("excerpts") or []),
    ]))
    hits = [t for t in dict.fromkeys(strong_terms) if t in haystack]
    needed = max(1, min(2, len(set(strong_terms))))
    return len(hits) >= needed


def resolve_latest_relevant_source(research):
    """Resolve the latest relevant Guardian full-text source from research metadata.

    Relevance uses research strong terms (subject terms), not claim keywords.
    An unrelated newer Guardian or non-Guardian article is excluded.
    """
    sources = research.get("sources") or []
    full_text = [
        s for s in sources
        if s.get("source_id") and s.get("has_full_text") and s.get("source_tier") != "encyclopedia"
    ]
    guardian = [s for s in full_text if _canonical_host(s.get("url")) in ("theguardian.com", "www.theguardian.com")]
    pool = guardian or full_text
    relevant = [s for s in pool if _source_strong_relevance(research, s)]
    if relevant:
        pool = relevant
    elif research.get("strong_terms"):
        pool = []
    basis = "guardian_full_text_latest" if guardian and pool else "latest_full_text_fallback"
    dates = [s.get("published_date") for s in pool if s.get("published_date")]
    if not dates:
        return {
            "source_ids": [], "basis": "none", "publication_date": None,
            "canonical_domain": "theguardian.com" if guardian else None,
            "source_text_available": False,
        }
    latest = max(dates)
    source_ids = sorted({s["source_id"] for s in pool if s.get("published_date") == latest})
    source_text_available = any(
        bool(s.get("excerpts")) for s in pool
        if s["source_id"] in source_ids
    )
    return {
        "source_ids": source_ids,
        "basis": basis,
        "publication_date": latest,
        "canonical_domain": "theguardian.com" if guardian else None,
        "source_text_available": source_text_available,
    }


def _claim_topics(text):
    haystack = _evidence_norm(text)
    matched = []
    for topic, terms in ESSENTIAL_EVIDENCE_TOPICS:
        for term in terms:
            if re.search(r"(?<![a-z0-9])" + re.escape(term) + r"[a-z]*(?![a-z0-9])", haystack):
                matched.append(topic)
                break
    return matched


def _historical_context(text, publication_date):
    low = _evidence_norm(text)
    if re.search(r"\b(?:on\s+two\s+other\s+occasions|two\s+other\s+occasions|have\s+folded|had\s+folded|"
                 r"folded\s+again|folded\s+on|original\s+incarnation|nasl\s+returned|co-founded|cofounded)\b", low):
        return True
    try:
        pub_year = int(str(publication_date or "")[:4])
    except Exception:
        pub_year = None
    years = [int(y) for y in re.findall(r"\b(19\d{2}|20\d{2})\b", text or "")]
    if pub_year and any(y <= pub_year - 2 for y in years):
        return True
    return False


def verify_claim_evidence(claim, source):
    """Verify one claim sentence against its source passage and classify it.

    A keyword match never verifies a claim. Provenance must match the resolved
    source record before any evidence check. The complete claim sentence must
    appear in a full-text source excerpt, and the source must have metadata.
    """
    claim_text = str(claim.get("claim") or "").strip()
    record = {
        "claim_id": claim.get("claim_id"),
        "stable_claim_id": claim.get("stable_claim_id"),
        "complete_claim_sentence": claim_text,
        "source_id": claim.get("source_id"),
        "canonical_url": claim.get("source_url"),
        "publisher": claim.get("publisher"),
        "publication_date": claim.get("publication_date"),
        "evidence_status": claim.get("verification_status"),
        "supporting_passage": None,
        "classification": "unsupported",
        "provenance_valid": False,
        "provenance_reason": None,
        "text_retrieval_url": source.get("text_retrieval_url") or source.get("url") if isinstance(source, dict) else None,
        "retrieval_method": source.get("retrieval_method") or "direct_http_fetch" if isinstance(source, dict) else None,
        "recovery_limitation": source.get("recovery_limitation") if isinstance(source, dict) else None,
        "supported": False,
        "essential": False,
        "essential_topics": [],
        "reason": "unsupported",
        "attribution_required": False,
        "fact_use_allowed": True,
    }
    record["essential_topics"] = _claim_topics(claim_text)
    provenance_ok, provenance_reason = validate_claim_provenance(claim, source)
    record["provenance_valid"] = provenance_ok
    record["provenance_reason"] = provenance_reason
    if not provenance_ok:
        record["classification"] = "provenance_mismatch"
        record["reason"] = provenance_reason or "provenance_mismatch"
        record["fact_use_allowed"] = False
        return record
    if not claim_text:
        record["reason"] = "missing_claim_text"
        record["fact_use_allowed"] = False
        return record
    if not source.get("has_full_text") or source.get("source_tier") == "encyclopedia":
        record["reason"] = "missing_source_text"
        record["fact_use_allowed"] = False
        return record
    passages = [str(p) for p in (source.get("excerpts") or []) if str(p).strip()]
    if not passages:
        record["reason"] = "missing_source_text"
        record["fact_use_allowed"] = False
        return record
    norm_claim = _evidence_norm(claim_text)
    supporting = None
    for passage in passages:
        if norm_claim and norm_claim in _evidence_norm(passage):
            supporting = passage
            break
    if supporting is None:
        record["reason"] = "claim_not_in_source_text"
        record["fact_use_allowed"] = False
        return record
    record["supporting_passage"] = supporting
    status = str(claim.get("verification_status") or "")
    low = _evidence_norm(claim_text)
    classification = "directly_supported"
    if _historical_context(claim_text, claim.get("publication_date")):
        classification = "historical_context"
    elif status == "allegation" or re.search(
        r"\b(?:alleged|allegedly|sources said|sources told|according to sources|reportedly|unconfirmed)\b", low
    ):
        classification = "allegation"
    elif re.search(
        r"\b(?:sources close to|sources familiar|sources briefed|one source said|a source said|"
        r"told the guardian|statement to the guardian|said in a statement|writing on (?:his|her|their) linkedin|"
        r"characterized|according to|reportedly)\b", low
    ):
        classification = "attributed_reporting"
    elif status == "opinion_analysis":
        classification = "unsupported"
        record["reason"] = "opinion_analysis"
        record["fact_use_allowed"] = False
        return record
    record["classification"] = classification
    record["supported"] = True
    record["reason"] = classification
    record["attribution_required"] = classification in ("attributed_reporting", "allegation")
    record["fact_use_allowed"] = classification not in ("allegation", "historical_context")
    record["essential_topics"] = _claim_topics(claim_text)
    topics = record["essential_topics"]
    source_ids = set(source.get("_resolved_source_ids") or [])
    speculative = bool(re.search(r"\b(?:it remains to be seen|whether someone else|unclear whether)\b", low))
    if topics and speculative:
        record["reason"] = "speculative_context"
        record["essential"] = False
        record["fact_use_allowed"] = False
    elif topics and classification in ("directly_supported", "attributed_reporting", "allegation"):
        if not source_ids or claim.get("source_id") in source_ids:
            record["essential"] = True
    return record


def identify_verified_essential_claims(research, claims_register):
    """Identify verified essential claims before any selector cap.

    Returns full records for the latest relevant source; only claims that pass
    source-text verification and are not historical context can be essential.
    """
    resolved = resolve_latest_relevant_source(research)
    sources_by_id = {s.get("source_id"): s for s in (research.get("sources") or [])}
    resolved_ids = set(resolved.get("source_ids") or [])
    claims = list((claims_register or {}).get("claims") or [])
    provenance_failures = []
    for claim in claims:
        source_id = str(claim.get("source_id") or "").strip()
        if not source_id:
            source = {"_provenance_failure": "missing_source_record"}
        elif source_id not in sources_by_id:
            source = {"_provenance_failure": "unknown_source_id"}
        else:
            source = sources_by_id[source_id]
        provenance_ok, provenance_reason = validate_claim_provenance(claim, source)
        if not provenance_ok:
            provenance_failures.append({
                "claim_id": claim.get("claim_id"),
                "source_id": claim.get("source_id"),
                "classification": "provenance_mismatch",
                "reason": provenance_reason,
                "essential": False,
                "fact_use_allowed": False,
            })
    recent_claims = [c for c in claims if c.get("source_id") in resolved_ids]
    records = []
    for claim in recent_claims:
        source = dict(sources_by_id.get(claim.get("source_id")) or {})
        source["_resolved_source_ids"] = sorted(resolved_ids)
        records.append(verify_claim_evidence(claim, source))
    verified_essential = [r for r in records if r.get("essential")]
    reclassified = [
        r for r in records
        if r.get("supported") and r.get("classification") == "historical_context" and r.get("essential_topics")
    ]
    rejected = [
        r for r in records
        if not r.get("supported") and r.get("essential_topics")
    ]
    missing_source_text = bool(
        (not resolved.get("source_text_available")) or
        any(r.get("reason") == "missing_source_text" for r in records)
    )
    return {
        "resolved_source": resolved,
        "records": records,
        "provenance_failures": provenance_failures,
        "verified_essential_claims": verified_essential,
        "essential_claim_ids": [r["claim_id"] for r in verified_essential],
        "reclassified_claims": reclassified,
        "rejected_claims": rejected,
        "missing_source_text": missing_source_text,
        "topic_candidate_count": sum(1 for r in records if r.get("essential_topics")),
    }

GENERIC_CLAIM_TOKENS = {
    "club", "clubs", "football", "soccer", "player", "players", "team", "teams", "season", "match",
    "matches", "game", "games", "league", "leagues", "year", "time", "new", "first", "last", "one",
    "two", "three", "also", "said", "says", "would", "could", "professional", "men", "women",
    "united", "usl", "mls", "fifa", "uefa", "york",
}


def _clean_sentence(sentence):
    s = " ".join(sentence.split())
    s = re.sub(r"\[\d+\]", "", s)
    s = re.sub(r"\s+([,;:!?])", r"\1", s)
    # Remove a space before a sentence-final period, but preserve decimals and
    # records such as "below .500" where the period is followed by a digit.
    s = re.sub(r"\s+\.(?=\s|$)", ".", s)
    s = s.replace("\u2019", "'").replace("\u2018", "'")
    return s.strip()


def _is_factual_sentence(sentence):
    words = sentence.split()
    if len(words) < 8 or len(words) > 52:
        return False
    if sentence.lstrip().startswith("("):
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
    # Copies from the same syndication group are one publication, not two.
    if a.get("syndication_group") and a.get("syndication_group") == b.get("syndication_group"):
        return 0.0
    if a.get("is_syndicated_copy") or b.get("is_syndicated_copy"):
        return 0.0
    if a.get("is_headline") or b.get("is_headline"):
        return 0.0
    if a.get("source_tier") in ("encyclopedia", "video_reference") or b.get("source_tier") in ("encyclopedia", "video_reference"):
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
    if a.get("syndication_group") and a.get("syndication_group") == b.get("syndication_group"):
        return None
    if a.get("is_syndicated_copy") or b.get("is_syndicated_copy"):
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
        # YouTube metadata is a discovery/reference lead only. It has no transcript
        # here and must never create or corroborate claims register entries.
        if tier == "video_reference" or source.get("source_type") == "youtube_video":
            continue
        # A claim without a source publication date cannot pass strict provenance.
        # Keep the source as a research lead, but do not manufacture dated claims.
        if not source.get("published_date"):
            continue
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
                "stable_claim_id": stable_claim_identity(source.get("url"), sentence, sentence),
                "claim": sentence,
                "source_id": source["source_id"],
                "source_title": source.get("title", ""),
                "publisher": source.get("publisher", ""),
                "source_url": source.get("url", ""),
                "discovery_url": source.get("discovery_url"),
                "canonical_url": source.get("canonical_url") or source.get("url", ""),
                "publisher_url": source.get("publisher_url"),
                "url_resolution": source.get("url_resolution"),
                "syndication_group": source.get("syndication_group"),
                "is_syndicated_copy": bool(source.get("is_syndicated_copy")),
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
        if ci["source_tier"] == "encyclopedia" or ci["source_tier"] == "video_reference":
            # Wikipedia is background only. Video metadata is a reference lead only.
            continue
        for j in range(i + 1, len(claims)):
            cj = claims[j]
            if cj["source_tier"] in ("encyclopedia", "video_reference") or cj["is_headline"]:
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
        "research_fingerprint": research_fingerprint(research),
        "total_claims": len(claims),
        "status_counts": dict(counts),
        "verification_status_definitions": status_schema,
        "claims_with_independent_corroboration": sum(1 for c in claims if c["corroborated_by"] and c["source_tier"] != "encyclopedia"),
        "claims_with_contradictory_evidence": sum(1 for c in claims if c["contradictory_evidence"]),
        "corroborated_publishers": corroborated_publishers,
    }
    evidence_analysis = identify_verified_essential_claims(research, {"claims": claims})
    meta["verified_essential_claim_ids"] = evidence_analysis["essential_claim_ids"]
    meta["verified_essential_source"] = evidence_analysis["resolved_source"]
    work_register = dict(meta, schema_version=3, claims=claims,
                         verified_essential_evidence=evidence_analysis)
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
    write_json(work_file(slug, "verified-essential-evidence.json"), evidence_analysis)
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


def _claim_has_complete_sentence(claim):
    if not isinstance(claim, dict):
        return False
    text = claim.get("claim")
    if not isinstance(text, str):
        return False
    stripped = text.strip()
    words = stripped.split()
    is_headline = bool(
        claim.get("is_headline")
        or claim.get("evidence_basis") == "headline_only"
        or claim.get("source_tier") == "headline_aggregator"
    )
    if is_headline:
        return len(words) >= 3
    if len(words) < 4:
        return False
    # A keyword list copied into the claim field is not a complete sentence.
    keywords = claim.get("claim_keywords") or []
    if keywords and normalise_text(stripped) == normalise_text(" ".join(str(k) for k in keywords)):
        return False
    return True


def claim_register_validation_problems(research, claims_register,
                                       require_full_text_support=True,
                                       require_fingerprint=False):
    """Return hard precondition failures for a narrative claim register.

    Every claim must carry a complete sentence, a valid source ID and matching
    provenance. Full-text claims must also appear in actual source text.
    Keyword-only persisted claims fail with missing_complete_claim_sentence.
    """
    problems = []
    if not isinstance(claims_register, dict):
        return [{"claim_id": None, "source_id": None, "reason": "missing_claim_register"}]
    if require_fingerprint:
        expected = research_fingerprint(research)
        if claims_register.get("research_fingerprint") != expected:
            problems.append({
                "claim_id": None, "source_id": None, "reason": "stale_claim_register",
                "expected_research_fingerprint": expected,
                "actual_research_fingerprint": claims_register.get("research_fingerprint"),
            })
    claims = claims_register.get("claims")
    if claims is None:
        return problems + [{"claim_id": None, "source_id": None, "reason": "missing_claim_register"}]
    if not isinstance(claims, list):
        return problems + [{"claim_id": None, "source_id": None, "reason": "invalid_claim_register"}]
    sources_by_id = {s.get("source_id"): s for s in (research.get("sources") or [])}
    seen_ids = set()
    for claim in claims:
        if not isinstance(claim, dict):
            problems.append({"claim_id": None, "source_id": None, "reason": "invalid_claim_record"})
            continue
        claim_id = claim.get("claim_id")
        base = {"claim_id": claim_id, "source_id": claim.get("source_id")}
        if claim_id in seen_ids:
            problems.append(dict(base, reason="duplicate_claim_id"))
        seen_ids.add(claim_id)
        if not _claim_has_complete_sentence(claim):
            problems.append(dict(base, reason="missing_complete_claim_sentence"))
        source_id = str(claim.get("source_id") or "").strip()
        if not source_id:
            problems.append(dict(base, reason="missing_source_record"))
            continue
        source = sources_by_id.get(source_id)
        if source is None:
            problems.append(dict(base, reason="unknown_source_id"))
            continue
        if source.get("source_tier") == "video_reference" or source.get("source_type") == "youtube_video":
            problems.append(dict(base, reason="video_reference_cannot_verify_claim"))
            continue
        provenance_ok, provenance_reason = validate_claim_provenance(claim, source)
        if not provenance_ok:
            problems.append(dict(base, reason=provenance_reason or "provenance_mismatch"))
            continue
        if not require_full_text_support:
            continue
        tier = source.get("source_tier")
        passages = [str(p) for p in (source.get("excerpts") or []) if str(p).strip()]
        if tier == "encyclopedia":
            if not passages:
                problems.append(dict(base, reason="missing_source_text"))
            continue
        if not source.get("has_full_text"):
            if tier != "headline_aggregator" and not claim.get("is_headline"):
                problems.append(dict(base, reason="missing_source_text"))
            continue
        if not passages:
            problems.append(dict(base, reason="missing_source_text"))
            continue
        norm_claim = _evidence_norm(claim.get("claim") or "")
        if norm_claim and not any(norm_claim in _evidence_norm(p) for p in passages):
            problems.append(dict(base, reason="claim_not_in_source_text"))
    return problems


def claim_register_matches_research(claims_register, research):
    """Return True only when a claim register belongs to this research package
    and passes complete-sentence, provenance and source-text preconditions."""
    if not isinstance(claims_register, dict) or not claims_register.get("claims"):
        return False
    if not claim_register_matches_generation(claims_register, research):
        return False
    return not claim_register_validation_problems(research, claims_register)


def claim_register_matches_generation(claims_register, research):
    """Return True when the register fingerprint matches this research generation."""
    if not isinstance(claims_register, dict) or not isinstance(research, dict):
        return False
    expected = research_fingerprint(research)
    if claims_register.get("research_fingerprint") != expected:
        return False
    r_gen = research.get("generated_at")
    c_gen = claims_register.get("generated_at")
    if r_gen and c_gen and str(c_gen) < str(r_gen):
        return False
    return True


def reconcile_claim_registers(old_package, research, claims_register):
    """Reconcile an old evidence package with the current working register.

    Matching uses stable identity (source URL, passage identity, claim content).
    Two different claims are never mapped to one identity silently.
    """
    old_package = old_package or {}
    sources_by_id = {s.get("source_id"): s for s in (research.get("sources") or [])}
    recovery = old_package.get("recovery") or {}
    old_claims = list(old_package.get("all_recovered_source_claims") or [])
    current_claims = list((claims_register or {}).get("claims") or [])
    old_passages = old_package.get("source_passages") or []
    passage_id_by_text = {}
    for passage in old_passages:
        passage_id_by_text.setdefault(_evidence_norm(passage.get("text")), passage.get("passage_id"))

    analysis = identify_verified_essential_claims(research, claims_register)
    records_by_id = {r.get("claim_id"): r for r in analysis.get("records") or []}

    def current_stable_id(claim):
        source = sources_by_id.get(claim.get("source_id")) or {}
        claim_text = claim.get("claim") or ""
        passage_text = _find_supporting_passage_text(source, claim_text) or claim_text
        return stable_claim_identity(
            claim.get("source_url") or source.get("url"), passage_text, claim_text,
        )

    current_by_stable = defaultdict(list)
    for claim in current_claims:
        current_by_stable[current_stable_id(claim)].append(claim)

    collisions = []
    for stable_id, claims in current_by_stable.items():
        if len(claims) > 1:
            collisions.append({
                "stable_claim_id": stable_id,
                "current_claim_ids": [c.get("claim_id") for c in claims],
                "reason": "multiple_current_claims_share_stable_identity",
            })

    mappings = []
    unresolved = []
    matched_stable_ids = set()
    for old_claim in old_claims:
        old_id = old_claim.get("claim_id")
        old_text = old_claim.get("complete_claim_sentence") or old_claim.get("claim") or ""
        old_url = old_claim.get("canonical_url") or old_claim.get("source_url") or recovery.get("original_url")
        old_passage_text = old_claim.get("supporting_passage") or old_text
        stable_id = stable_claim_identity(old_url, old_passage_text, old_text)
        matches = current_by_stable.get(stable_id) or []
        mapping = {
            "old_package_claim_id": old_id,
            "current_working_claim_id": None,
            "stable_identity": stable_id,
            "source_id": None,
            "matching_result": "unresolved",
            "classification": old_claim.get("classification"),
            "current_evidence_classification": None,
            "current_essential": False,
        }
        if not matches:
            mapping["matching_result"] = "unmatched_old_claim"
            unresolved.append(dict(mapping, reason="no_current_claim_with_stable_identity"))
            mappings.append(mapping)
            continue
        if len(matches) > 1:
            mapping["matching_result"] = "ambiguous_multiple_matches"
            mapping["candidate_current_claim_ids"] = [c.get("claim_id") for c in matches]
            unresolved.append(dict(mapping, reason="multiple_current_claims_share_stable_identity"))
            mappings.append(mapping)
            continue
        current = matches[0]
        record = records_by_id.get(current.get("claim_id"))
        mapping.update({
            "current_working_claim_id": current.get("claim_id"),
            "stable_identity": stable_id,
            "source_id": current.get("source_id"),
            "matching_result": "matched",
            "current_evidence_classification": (record or {}).get("classification"),
            "current_essential": bool((record or {}).get("essential")),
            "current_complete_claim_sentence": current.get("claim"),
        })
        mappings.append(mapping)
        matched_stable_ids.add(stable_id)

    old_stable_ids = {
        stable_claim_identity(
            c.get("canonical_url") or c.get("source_url") or recovery.get("original_url"),
            c.get("supporting_passage") or c.get("complete_claim_sentence") or "",
            c.get("complete_claim_sentence") or "",
        )
        for c in old_claims
    }
    package_url = _normalize_url(recovery.get("original_url"))
    new_claims = []
    for claim in current_claims:
        stable_id = current_stable_id(claim)
        if stable_id in old_stable_ids:
            continue
        if package_url and _normalize_url(claim.get("source_url")) != package_url:
            continue
        record = records_by_id.get(claim.get("claim_id"))
        if record is None:
            source = sources_by_id.get(claim.get("source_id")) or {}
            record = verify_claim_evidence(claim, source)
        normalized_text = _evidence_norm(claim.get("claim") or "")
        new_claims.append({
            "current_working_claim_id": claim.get("claim_id"),
            "stable_claim_id": stable_id,
            "source_id": claim.get("source_id"),
            "old_package_passage_id": passage_id_by_text.get(normalized_text),
            "old_package_claim_id": None,
            "claim": claim.get("claim"),
            "source_url": claim.get("source_url"),
            "publisher": claim.get("publisher"),
            "publication_date": claim.get("publication_date"),
            "evidence_excerpt": claim.get("evidence_excerpt"),
            "verification_status": claim.get("verification_status"),
            "evidence_classification": record.get("classification"),
            "essential": bool(record.get("essential")),
            "fact_use_allowed": bool(record.get("fact_use_allowed")),
            "attribution_required": bool(record.get("attribution_required")),
        })

    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "research_slug": (research or {}).get("slug"),
        "research_generated_at": (research or {}).get("generated_at"),
        "research_fingerprint": research_fingerprint(research),
        "source": {
            "source_id": recovery.get("source_id"),
            "canonical_url": recovery.get("original_url"),
            "publisher": recovery.get("publisher"),
            "publication_date": recovery.get("publication_date"),
        },
        "old_package_claim_count": len(old_claims),
        "current_register_claim_count": len(current_claims),
        "summary": {
            "matched": sum(1 for m in mappings if m["matching_result"] == "matched"),
            "unresolved": len(unresolved),
            "new_claims": len(new_claims),
            "collisions": len(collisions),
        },
        "mappings": mappings,
        "new_claims": new_claims,
        "unresolved": unresolved,
        "collisions": collisions,
    }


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
