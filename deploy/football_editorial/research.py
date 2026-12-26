"""Research package builder: tiered source inventory, dates, excerpts, gaps."""

import copy
import re
import time
import urllib.parse

from . import feeds
from .common import (
    EDITORIAL_DIR,
    QUOTE_WORD_LIMIT,
    STOPWORDS,
    category_from_text,
    cleanup_work_cache,
    date_only,
    domain_of,
    fetch_text,
    looks_like_rumour_or_live,
    normalise_text,
    now_iso,
    overlap_coefficient,
    parse_date,
    publisher_from_url,
    sha1_short,
    slugify,
    strip_html,
    tokenize,
    work_file,
    write_json,
    write_text,
)
from .discovery import extract_event_dates

# Re-import a safe publisher set without relying on discovery internals.
MAJOR_PUBLISHERS = {
    "The Guardian", "BBC Sport", "Sky Sports", "ESPN", "The New York Times",
    "Associated Press", "Reuters", "The Athletic", "The Independent",
    "The Telegraph", "The Times", "CBS Sports",
}
OFFICIAL_DOMAINS = tuple(dict.fromkeys(tuple(feeds.OFFICIAL_DOMAINS) + (
    "charltonafc.com", "cafc.co.uk", "chelseafc.com", "arsenal.com", "manutd.com",
    "liverpoolfc.com", "tottenhamhotspur.com", "mancity.com", "mcfc.co.uk",
    "nationalfootballmuseum.com", "bl.uk", "britishnewspaperarchive.co.uk",
    "cbf.com.br", "conmebol.com",
)))
HISTORICAL_REFERENCE_DOMAINS = tuple(feeds.HISTORICAL_REFERENCE_DOMAINS)
NEWS_DOMAINS = (
    "bbc.co.uk", "bbc.com", "theguardian.com", "skysports.com", "espn.com",
    "nytimes.com", "apnews.com", "reuters.com", "theathletic.com", "independent.co.uk",
    "telegraph.co.uk", "thetimes.com", "cbssports.com", "marca.com", "as.com",
    "thenorthernecho.co.uk", "chroniclelive.co.uk",
)


def _domain_matches(domain, domains):
    return any(domain == d or domain.endswith("." + d) for d in domains)


def _story_lookup(story_id=None, slug=None, backlog_path=None):
    from .discovery import load_backlog
    backlog = load_backlog(backlog_path)
    stories = backlog.get("stories", [])
    if story_id:
        for s in stories:
            if s["story_id"] == story_id:
                return s
        return None
    if slug:
        for s in stories:
            if s.get("slug") == slug or s["story_id"] == slug:
                return s
        # Try a token overlap match.
        slug_tokens = tokenize(slug.replace("-", " "))
        best, best_sim = None, 0.0
        for s in stories:
            sim = overlap_coefficient(slug_tokens, tokenize(s.get("title", "")))
            if sim > best_sim:
                best, best_sim = s, sim
        return best if best_sim >= 0.5 else None
    return None


def _query_terms(story, extra_terms=None):
    text = " ".join(
        [story.get("title", ""), story.get("central_question", ""), " ".join(story.get("publishers", []))]
        if story else []
    )
    terms = []
    for t in tokenize(text):
        if t not in terms:
            terms.append(t)
    if extra_terms:
        for t in tokenize(extra_terms):
            if t not in terms:
                terms.append(t)
    return terms


def _make_source(source_id, **kw):
    base = {
        "source_id": source_id,
        "title": "",
        "publisher": "",
        "url": "",
        "discovery_url": None,
        "canonical_url": None,
        "publisher_url": None,
        "url_resolution": "direct",
        "url_resolution_method": None,
        "syndication_group": None,
        "syndication_of": None,
        "is_syndicated_copy": False,
        "historical_source": False,
        "author": None,
        "published_date": None,
        "published_raw": None,
        "event_date": None,
        "event_dates": [],
        "event_date_basis": "not_stated",
        "event_date_type": "unknown",
        "retrieved_at": now_iso(),
        "source_type": "other",
        "source_tier": "other",
        "has_full_text": False,
        "word_count": 0,
        "licence_note": "not established",
        "quote": "",
        "quote_basis": None,
        "quote_word_count": 0,
        "excerpts": [],
        "fetch_status": "ok",
        "notes": "",
    }
    base.update(kw)
    return base


def _event_dates_for(text):
    return extract_event_dates(text)


def _apply_event_dates(src, text):
    """Set explicit and relative event dates without inventing from publication date."""
    explicit = extract_event_dates(text)
    relative = feeds.relative_event_dates(text, src.get("published_date"))
    all_dates = list(explicit)
    for r in relative:
        if not any(d["date"] == r["date"] for d in all_dates):
            all_dates.append(r)
    src["event_dates"] = all_dates
    explicit_days = [d for d in explicit if d["precision"] == "day"]
    explicit_year = [d for d in explicit if d["precision"] == "year"]
    weekday_mentioned = bool(re.search(
        r"\bon\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b", text or "", flags=re.I
    ))
    if explicit_days:
        src["event_date"] = explicit_days[0]["date"]
        src["event_date_basis"] = explicit_days[0]["basis"]
        src["event_date_type"] = "explicit_day"
    elif relative:
        src["event_date"] = relative[0]["date"]
        src["event_date_basis"] = relative[0]["basis"]
        src["event_date_type"] = "relative_resolved_from_publication_weekday"
    elif explicit_year:
        src["event_date"] = None
        src["event_date_basis"] = explicit_year[0]["basis"]
        src["event_date_type"] = "explicit_year"
    elif weekday_mentioned:
        src["event_date"] = None
        src["event_date_basis"] = "relative_unresolved"
        src["event_date_type"] = "relative_unresolved"
    else:
        src["event_date"] = None
        src["event_date_basis"] = "not_stated"
        src["event_date_type"] = "unknown"
    return src


def _short_quote(text, max_words=12):
    """Pick an informative short phrase (never a full paragraph) for the package.

    Prefer an early clause that carries named subjects and content words, rather
    than the first short punctuation fragment (which is often filler such as
    "for now, at least."). Never exceeds max_words.
    """
    text = " ".join((text or "").split())
    if not text:
        return ""
    noise = set(STOPWORDS) | {
        "said", "says", "according", "told", "would", "could", "also", "just",
        "for", "now", "least", "at", "the", "a", "an", "and", "but", "or",
    }
    candidates = []
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    for si, sent in enumerate(sentences[:5]):
        sent = sent.strip().strip("\u201c\u201d\"'")
        if not sent:
            continue
        clauses = [
            c.strip(" ,;:\u2014\u2013-\u201c\u201d\"'")
            for c in re.split(r"(?<=[.;:!?])\s+|\s+[\u2013\u2014]\s+|\s+-\s+|,\s+", sent)
        ]
        chunks = []
        for ci, clause in enumerate(clauses):
            words = clause.split()
            if 3 <= len(words) <= max_words:
                chunks.append((ci, clause))
            elif len(words) > max_words:
                for start in range(0, min(len(words) - max_words + 1, 12)):
                    chunks.append((ci, " ".join(words[start:start + max_words])))
        if not chunks and len(sent.split()) <= max_words:
            chunks.append((0, sent))
        for ci, chunk in chunks:
            words = chunk.split()
            n = len(words)
            if n < 3:
                continue
            info = [
                w for w in words
                if re.sub(r"[^a-z0-9]", "", normalise_text(w)) not in noise
                and len(re.sub(r"[^a-z0-9]", "", normalise_text(w))) >= 4
            ]
            proper = [w for w in words[1:] if w[:1].isupper()]
            digits = sum(1 for w in words if re.search(r"\d", w))
            score = len(info) + 1.5 * len(proper) + 1.5 * digits
            if n < 5:
                score -= 2.0
            if chunk[:1].islower():
                score -= 0.3
            score -= 0.08 * ci + 0.5 * si
            candidates.append((score, si, -ci, chunk))
    if candidates:
        candidates.sort(key=lambda x: (-x[0], x[1], x[2]))
        return candidates[0][3].strip(" ,;:\u2014\u2013-")[:400]
    words = text.split()[:max_words]
    return " ".join(words).rstrip(".,;:")


def _licence_note_for(source):
    if source.get("source_tier") == "encyclopedia":
        return "CC BY-SA 4.0 (Wikipedia); attribution and revision retained."
    if source.get("source_tier") == "video_reference" or source.get("source_type") == "youtube_video":
        return "YouTube public metadata only; no reuse licence and no transcript established. Do not download or re-upload the video."
    if source.get("source_tier") == "headline_aggregator" or not source.get("has_full_text"):
        return "not established; headline-and-link lead only."
    return "not established."


def _sanitize_source(src):
    """Return a persisted source record without full article text."""
    out = {k: v for k, v in src.items() if k not in ("excerpts",)}
    out["licence_note"] = _licence_note_for(src)
    if src.get("has_full_text") and src.get("excerpts"):
        quote = _short_quote(src["excerpts"][0], max_words=min(12, QUOTE_WORD_LIMIT))
    elif src.get("source_tier") == "encyclopedia" and src.get("excerpts"):
        quote = _short_quote(src["excerpts"][0], max_words=min(12, QUOTE_WORD_LIMIT))
    else:
        quote = ""
    out["quote"] = quote
    out["quote_basis"] = "short_lead_excerpt" if quote else None
    out["quote_word_count"] = len(quote.split()) if quote else 0
    out.pop("excerpts", None)
    return out


def _add_source(sources, seen_urls, source):
    canon = feeds.canonical_url(source.get("canonical_url") or source.get("url", ""))
    if not canon:
        return None
    if canon in seen_urls:
        # Upgrade a headline-only record when full article text is fetched later.
        if source.get("has_full_text"):
            for idx, existing in enumerate(sources):
                existing_canon = feeds.canonical_url(existing.get("canonical_url") or existing.get("url", ""))
                if existing_canon == canon or feeds.canonical_url(existing.get("url", "")) == canon:
                    if not existing.get("has_full_text"):
                        sources[idx] = source
                        return source
                    return None
        return None
    seen_urls.add(canon)
    sources.append(source)
    return source


def _title_key(title):
    value = re.sub(r"\s+(?:-|\|)\s+[^-|]{2,45}$", "", str(title or "")).strip()
    return normalise_text(value)


def _apply_syndication_links(sources):
    """Group likely syndicated full-text copies so they cannot corroborate each other.

    This is a conservative duplicate detector: same normalised title and either
    the same first-paragraph opening or the same author/date. It records the
    relationship; it never treats a duplicate copy as an independent publisher.
    """
    eligible = [
        src for src in sources
        if src.get("has_full_text") and src.get("source_tier") not in ("encyclopedia", "video_reference")
        and src.get("source_type") != "youtube_video"
    ]
    parent = {id(src): id(src) for src in eligible}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(id(a)), find(id(b))
        if ra != rb:
            parent[rb] = ra

    def opening(src):
        return normalise_text(" ".join((src.get("excerpts") or [""])[:1]))[:180]

    by_title, by_opening = {}, {}
    for src in eligible:
        key = _title_key(src.get("title"))
        if len(key) >= 18:
            if key in by_title:
                union(by_title[key], src)
            else:
                by_title[key] = src
        text = opening(src)
        if len(text) >= 80:
            if text in by_opening:
                union(by_opening[text], src)
            else:
                by_opening[text] = src

    components = {}
    for src in eligible:
        components.setdefault(find(id(src)), []).append(src)
    for group in components.values():
        if len(group) < 2:
            continue
        def origin_rank(src):
            tier = {"primary_official": 0, "major_news": 1, "other": 2}.get(src.get("source_tier"), 3)
            return (tier, src.get("url_resolution") != "direct", -(src.get("word_count") or 0), src.get("url") or "")
        ordered = sorted(group, key=origin_rank)
        original = ordered[0]
        group_key = _title_key(original.get("title")) or opening(original)
        group_id = "SYN-" + sha1_short(group_key, 10).upper()
        for src in ordered:
            src["syndication_group"] = group_id
        for copy in ordered[1:]:
            # Only mark a copy when the opening text or date+author is close.
            first_a = opening(original)
            first_b = opening(copy)
            same_opening = len(first_a) >= 60 and first_a == first_b
            same_meta = (original.get("published_date") and original.get("published_date") == copy.get("published_date")
                         and original.get("author") and original.get("author") == copy.get("author"))
            if same_opening or same_meta:
                copy["is_syndicated_copy"] = True
                copy["syndication_of"] = original.get("url")
    return sources


def _resolve_google_for_source(url, budget_box, enabled=True):
    """Resolve one Google News link while respecting a per-run budget."""
    if not url or "news.google.com" not in url:
        return {"publisher_url": url or None, "url_resolution": "direct",
                "resolution_method": "not_google_news"}
    if not enabled:
        return {"publisher_url": None, "url_resolution": "unresolved_headline_aggregator",
                "resolution_method": "disabled"}
    if budget_box[0] <= 0:
        return {"publisher_url": None, "url_resolution": "unresolved_headline_aggregator",
                "resolution_method": "budget_exhausted"}
    budget_box[0] -= 1
    return feeds.resolve_google_news_url(url)


def _resolved_source_fields(base, resolution, original_url):
    """Apply a Google News resolution result without inventing a URL."""
    target = resolution.get("publisher_url")
    base["discovery_url"] = original_url
    base["url_resolution"] = resolution.get("url_resolution") or "unresolved_headline_aggregator"
    base["url_resolution_method"] = resolution.get("resolution_method")
    if target and base["url_resolution"] == "resolved_from_google_news":
        base["publisher_url"] = target
        base["url"] = target
        base["canonical_url"] = target
        if base.get("source_tier") == "headline_aggregator" or not base.get("source_tier"):
            base["source_tier"] = feeds.classify_source_tier(target)
        if not base.get("publisher") or base.get("publisher") in ("Google News", "google news"):
            base["publisher"] = publisher_from_url(target)
    return base


def _is_relevant(title, summary, terms, strong_terms):
    tokens = set(tokenize(title + " " + (summary or "")))
    if not tokens:
        return 0.0
    overlap = len(tokens & set(terms))
    strong_hits = len(tokens & set(strong_terms))
    score = overlap + 2.0 * strong_hits
    return score


def _video_claims_to_verify(title, description):
    """Return exact public metadata clauses that need independent checking.

    These are not claims register entries and never verify anything. They only
    record which statements in the title/description need external evidence.
    """
    out = []
    seen = set()
    text = ((title or "") + ". " + (description or "")).strip()
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        sentence = " ".join(sentence.split()).strip()
        if len(sentence.split()) < 4:
            continue
        key = sentence.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(sentence[:300])
        if len(out) >= 5:
            break
    return out


def _youtube_source_from_item(it, score):
    title = it.get("title", "")
    description = it.get("description") or it.get("summary") or ""
    src = _make_source(
        "",
        title=title,
        publisher=it.get("channel_title") or it.get("feed_publisher") or "YouTube",
        url=it.get("url", ""),
        author=it.get("author") or it.get("channel_title"),
        published_date=it.get("published_date"),
        published_raw=it.get("published_raw"),
        source_type="youtube_video",
        source_tier="video_reference",
        has_full_text=False,
        word_count=len(description.split()),
        excerpts=[description] if description else [],
        licence_note="YouTube public metadata only; no reuse licence and no transcript established. Do not download or re-upload the video.",
        notes="YouTube channel RSS metadata; reference only; every assertion requires independent verification; no transcript fetched",
        description=description,
        channel_id=it.get("channel_id"),
        channel_title=it.get("channel_title") or it.get("feed_publisher"),
        video_id=it.get("video_id"),
        timestamps=it.get("timestamps") or [],
        relevance_score=round(score, 3),
        verification_required=True,
        claims_to_verify=_video_claims_to_verify(title, description),
    )
    _apply_event_dates(src, title + " " + description)
    return src


def _add_youtube_references(sources, seen_urls, terms, strong_terms, log=None, max_refs=12):
    """Fetch public YouTube RSS metadata and add only relevant video references."""
    items = []
    reports = []
    for channel_meta in feeds.YOUTUBE_CHANNELS:
        raw_items, report = feeds.fetch_youtube_channel_feed(channel_meta)
        reports.append(report)
        if log:
            log("youtube research %-16s %s (%s)" % (
                channel_meta.get("id"), report.get("status"), report.get("items", 0)))
        for it in raw_items:
            title = it.get("title", "")
            summary = it.get("summary", "") or it.get("description", "")
            tokens = set(tokenize(title + " " + summary))
            strong_hits = len(tokens & set(strong_terms))
            total_hits = len(tokens & set(terms))
            if strong_hits < 1 or (strong_hits < 2 and total_hits < 2):
                continue
            score = _is_relevant(title, summary, terms, strong_terms)
            items.append((score, it))
    items.sort(key=lambda x: (x[0], x[1].get("published_date") or "" ), reverse=True)
    added = []
    for score, it in items:
        if len(added) >= max_refs:
            break
        src = _youtube_source_from_item(it, score)
        if _add_source(sources, seen_urls, src):
            added.append(src)
    gaps = feeds.youtube_report_gaps(reports)
    accessible = [r for r in reports if r.get("status") == "ok"]
    if reports:
        if added:
            gaps.append("%d YouTube video metadata reference(s) recorded from %d accessible channel RSS feed(s); no transcripts or captions were fetched and these references never verify claims." % (
                len(added), len(accessible)))
        elif accessible:
            gaps.append("YouTube channel RSS metadata was checked across %d accessible channel feed(s), but no recent video matched this story." % len(accessible))
    return added, gaps, reports


def enrich_research_with_youtube(research, log=None, max_refs=12):
    """Return a copy of research with public YouTube metadata references appended.

    This function does not write any file and does not alter claims. It is used
    for an existing verified package whose claims were already checked before
    YouTube references are attached for dossier review.
    """
    out = copy.deepcopy(research or {})
    sources = list(out.get("sources") or [])
    seen_urls = {feeds.canonical_url(s.get("url", "")) for s in sources}
    terms = list(out.get("query_terms") or [])
    strong_terms = list(out.get("strong_terms") or [])
    added, gaps, reports = _add_youtube_references(
        sources, seen_urls, terms, strong_terms, log=log, max_refs=max_refs)
    numeric_ids = []
    for s in sources:
        sid = str(s.get("source_id") or "")
        if re.fullmatch(r"S\d+", sid):
            numeric_ids.append(int(sid[1:]))
    next_id = max(numeric_ids or [0]) + 1
    for offset, src in enumerate(added):
        src["source_id"] = "S%02d" % (next_id + offset)
    if added:
        # _add_youtube_references already appended the new records to sources.
        out["sources"] = sources
        if "source_inventory" in out:
            out["source_inventory"] = list(out.get("source_inventory") or []) + [
                _sanitize_source(s) for s in added
            ]
    quality = dict(out.get("research_quality") or {})
    quality["source_count"] = len(sources)
    quality["youtube_reference_count"] = sum(
        1 for s in sources if s.get("source_tier") == "video_reference" or s.get("source_type") == "youtube_video")
    quality["youtube_channel_feeds_ok"] = sum(1 for r in reports if r.get("status") == "ok")
    quality["youtube_channel_feeds_failed"] = sum(1 for r in reports if r.get("status") != "ok")
    out["research_quality"] = quality
    existing_gaps = list(out.get("gaps") or [])
    for gap in gaps:
        if gap not in existing_gaps:
            existing_gaps.append(gap)
    out["gaps"] = existing_gaps
    out["youtube_reports"] = reports
    return out


def build_research(story=None, topic=None, story_id=None, slug=None, wiki_title=None,
                   log=None, max_full_articles=6, max_headlines=40, max_ref_links=8,
                   google=True, direct=True, youtube=True, fetch_refs=True, central_question=None,
                   output_slug=None, backlog_path=None, max_youtube_refs=12,
                   extra_source_urls=None, resolve_google=True):
    """Build and save a research package for one story.

    Full article text stays in the temporary work cache outside the repository.
    The persisted research.json keeps metadata and at most a short quote per source.
    Returns (working_research_dict, paths_dict).
    """
    cleanup_work_cache()
    if story is None and (story_id or slug):
        story = _story_lookup(story_id=story_id, slug=slug, backlog_path=backlog_path)
    if story is None:
        if not topic:
            raise ValueError("research needs a backlog story (story_id/slug) or an explicit topic")
        title = topic
        cat = category_from_text(topic)
        story = {
            "story_id": "manual-" + slugify(topic),
            "slug": slugify(topic),
            "title": title,
            "category": cat,
            "central_question": "What does the evidence show about %s, and why does it matter?" % topic,
            "source_refs": [],
            "publishers": [],
        }
    if not story.get("slug"):
        story["slug"] = slugify(story.get("title", topic or "story"))
    if central_question:
        # The editor can sharpen the question while keeping the same discovered story and sources.
        story = dict(story)
        story["central_question"] = central_question

    slug_value = output_slug or story["slug"]
    topic_title = topic or story.get("title", slug_value)
    terms = _query_terms(story, topic)
    # Strong terms: distinctive subject tokens, excluding generic football and place words.
    generic = {"football", "soccer", "premier", "league", "champions", "club", "news", "transfer",
               "window", "report", "reports", "latest", "could", "about", "into", "over", "after",
               "amid", "against", "from", "with", "season", "today", "york", "new", "united",
               "city", "real", "madrid", "arsenal", "chelsea", "liverpool", "barcelona", "spurs",
               "team", "teams", "year", "years", "first", "third", "time", "world", "business",
               "american", "america", "north", "reveal", "rise", "collapse", "story", "show", "why",
               "january", "february", "march", "april", "may", "june", "july", "august", "september",
               "october", "november", "december", "christmas", "boxing", "eve", "day", "forward",
               "targeted", "target", "again", "needs",
               "dies", "died", "aged", "death",
               "news", "live", "latest", "deal", "deals", "move", "moves", "claim", "claims"}
    strong_source = (topic + " " + story.get("title", "")) if topic else story.get("title", "")
    strong_terms = [t for t in tokenize(strong_source) if t not in generic][:10]
    if topic:
        # The explicit subject name is the strongest term.
        strong_terms = [t for t in tokenize(topic)] + [t for t in strong_terms if t not in tokenize(topic)]
        strong_terms = strong_terms[:10]
    if not strong_terms:
        strong_terms = [t for t in terms if t not in generic][:5] or terms[:5]

    sources = []
    seen_urls = set()
    fetch_gaps = []
    google_resolve_budget = [12]
    resolved_google_candidates = []

    # 1. Existing source refs from discovery (headlines and direct articles).
    for ref in story.get("source_refs", []):
        url = ref.get("url", "")
        is_google = "news.google.com" in url
        tier = ref.get("tier") or feeds.classify_source_tier(url)
        src = _make_source(
            "",
            title=ref.get("title", ""),
            publisher=ref.get("publisher") or publisher_from_url(url),
            url=url,
            discovery_url=url,
            canonical_url=url,
            publisher_url=url if not is_google else None,
            url_resolution="unresolved_headline_aggregator" if is_google else "direct",
            author=None,
            published_date=ref.get("published_date"),
            published_raw=ref.get("published_date"),
            source_type="news_headline" if is_google else "rss_headline",
            source_tier="headline_aggregator" if is_google else tier,
            has_full_text=False,
            word_count=0,
            excerpts=[ref.get("summary", "")] if ref.get("summary") else [],
            licence_note="not established; headline-and-link lead only.",
            notes="discovered headline",
        )
        if is_google:
            resolved = _resolve_google_for_source(url, google_resolve_budget, resolve_google)
            _resolved_source_fields(src, resolved, url)
            if src.get("url_resolution") == "resolved_from_google_news":
                src["notes"] = "discovered headline; resolved from Google News aggregator link"
                resolved_google_candidates.append({
                    "title": src.get("title"), "url": src["url"],
                    "discovered_url": url, "discovery_url": url,
                    "publisher_url": src.get("publisher_url"),
                    "url_resolution": src.get("url_resolution"),
                    "url_resolution_method": src.get("url_resolution_method"),
                    "published_date": src.get("published_date"),
                    "summary": ref.get("summary", ""),
                    "feed_publisher": src.get("publisher"),
                    "source_tier": src.get("source_tier"),
                    "source_type": "news_headline",
                })
            else:
                src["notes"] = (src.get("notes", "") + "; Google News redirect URL unresolved; treat as aggregator headline lead").strip("; ")
        _apply_event_dates(src, src["title"] + " " + (ref.get("summary") or ""))
        _add_source(sources, seen_urls, src)

    # 2. Fresh Google News search for the subject (adds independent headline coverage).
    if google:
        query = topic if topic else " ".join(strong_terms[:4])
        if log:
            log("google news research query: %s" % query)
        gn_items, gn_report = feeds.fetch_google_news(query, max_items=max_headlines)
        if gn_report.get("status") != "ok":
            fetch_gaps.append("Google News RSS unavailable for query '%s': %s." % (
                query, gn_report.get("error") or gn_report.get("status")))
        for it in gn_items:
            title_tokens = set(tokenize(it["title"]))
            strong_hits = len(title_tokens & set(strong_terms))
            total_hits = len(title_tokens & set(terms))
            if strong_hits < 1 or (strong_hits < 2 and total_hits < 2):
                continue
            original_url = it["url"]
            src = _make_source(
                "",
                title=it["title"],
                publisher=it.get("feed_publisher") or publisher_from_url(original_url),
                url=original_url,
                discovery_url=it.get("discovery_url") or original_url,
                canonical_url=original_url,
                publisher_url=None,
                url_resolution="unresolved_headline_aggregator",
                published_date=it.get("published_date"),
                published_raw=it.get("published_raw"),
                source_type="news_headline",
                source_tier="headline_aggregator",
                has_full_text=False,
                excerpts=[strip_html(it.get("summary", ""))] if it.get("summary") else [],
                licence_note="not established; headline-and-link lead only.",
                notes="google news search",
            )
            resolved = _resolve_google_for_source(original_url, google_resolve_budget, resolve_google)
            _resolved_source_fields(src, resolved, original_url)
            if src.get("url_resolution") == "resolved_from_google_news":
                src["notes"] = "google news search; resolved from Google News aggregator link"
                resolved_google_candidates.append({
                    "title": src.get("title"), "url": src["url"],
                    "discovered_url": original_url, "discovery_url": original_url,
                    "publisher_url": src.get("publisher_url"),
                    "url_resolution": src.get("url_resolution"),
                    "url_resolution_method": src.get("url_resolution_method"),
                    "published_date": src.get("published_date"),
                    "summary": it.get("summary", ""),
                    "feed_publisher": src.get("publisher"),
                    "source_tier": src.get("source_tier"),
                    "source_type": "news_headline",
                })
            else:
                src["notes"] = (src.get("notes", "") + "; Google News redirect URL unresolved; treat as aggregator headline lead").strip("; ")
            _apply_event_dates(src, src["title"])
            _add_source(sources, seen_urls, src)

    # 3. Direct RSS feeds: find matching articles and fetch full text.
    direct_candidates = []
    if direct:
        for feed_meta in feeds.DIRECT_FEEDS:
            raw_items, report = feeds.fetch_direct_feed(feed_meta)
            if report.get("status") != "ok":
                fetch_gaps.append("RSS feed unavailable for %s (%s): %s." % (
                    feed_meta.get("publisher") or feed_meta.get("id"), feed_meta.get("id"),
                    report.get("error") or report.get("status")))
            for it in raw_items:
                title_tokens = set(tokenize(it["title"]))
                strong_hits = len(title_tokens & set(strong_terms))
                total_hits = len(title_tokens & set(terms))
                if strong_hits >= 1 and (strong_hits >= 2 or total_hits >= 2):
                    direct_candidates.append((strong_hits * 2 + total_hits, it))
            if log:
                log("research feed %-16s %s (%d)" % (feed_meta["id"], report.get("status"), report.get("items", 0)))
    # Also reconsider direct links already in backlog refs when they match the story subject.
    for ref in story.get("source_refs", []):
        url = ref.get("url", "")
        if "news.google.com" in url:
            continue
        ref_text = (ref.get("title", "") or "") + " " + (ref.get("summary", "") or "")
        ref_tokens = set(tokenize(ref_text))
        strong_hits = len(ref_tokens & set(strong_terms))
        total_hits = len(ref_tokens & set(terms))
        if strong_hits < 1 or (strong_hits < 2 and total_hits < 2):
            continue
        direct_candidates.append((3.0, {
            "title": ref.get("title", ""), "url": url,
            "published_date": ref.get("published_date"), "summary": ref.get("summary", ""),
            "feed_publisher": ref.get("publisher"),
        }))
    # Resolved Google News leads are now direct publisher candidates, so the
    # engine can fetch accessible original articles rather than stopping at a
    # headline. They rank before generic feed matches.
    for idx, cand in enumerate(resolved_google_candidates):
        direct_candidates.append((4.5 - 0.01 * idx, cand))
    direct_candidates.sort(key=lambda x: (x[0], x[1].get("published_date") or ""), reverse=True)
    seen_direct = set()
    full_fetched = 0
    for score, it in direct_candidates:
        if full_fetched >= max_full_articles:
            break
        canon = feeds.canonical_url(it["url"])
        if canon in seen_direct or "news.google.com" in canon:
            continue
        seen_direct.add(canon)
        if log:
            log("fetch article: %s" % it["title"][:70])
        art = feeds.extract_article(it["url"])
        if not art.get("ok"):
            # Keep the headline as a source but mark the fetch failure.
            src = _make_source(
                "", title=it["title"], publisher=it.get("feed_publisher") or publisher_from_url(it["url"]),
                url=it["url"], discovery_url=it.get("discovery_url") or it.get("discovered_url") or it["url"],
                canonical_url=it.get("url"),
                publisher_url=it.get("publisher_url") or it.get("url"),
                url_resolution=it.get("url_resolution") or "direct",
                url_resolution_method=it.get("url_resolution_method"),
                published_date=it.get("published_date"),
                source_type="news_headline", source_tier=it.get("source_tier") or feeds.classify_source_tier(it["url"]),
                has_full_text=False, excerpts=[it.get("summary", "")] if it.get("summary") else [],
                fetch_status="article_fetch_failed", notes=str(art.get("error")),
                licence_note="not established; headline only.",
            )
            _apply_event_dates(src, src["title"])
            _add_source(sources, seen_urls, src)
            continue
        published = date_only(art.get("published_raw")) or art.get("published_date") or it.get("published_date")
        paras = art.get("paragraphs", [])
        text_for_dates = " ".join(paras[:6]) + " " + (art.get("title") or "")
        src = _make_source(
            "",
            title=art.get("title") or it["title"],
            publisher=it.get("feed_publisher") or publisher_from_url(it["url"]),
            url=it["url"],
            discovery_url=it.get("discovery_url") or it.get("discovered_url") or it["url"],
            canonical_url=art.get("canonical_url") or it.get("url"),
            publisher_url=it.get("publisher_url") or it.get("url"),
            url_resolution=it.get("url_resolution") or "direct",
            url_resolution_method=it.get("url_resolution_method"),
            author=art.get("author"),
            published_date=published,
            published_raw=art.get("published_raw"),
            source_type="news_article",
            source_tier=it.get("source_tier") or feeds.classify_source_tier(it["url"]),
            has_full_text=True,
            word_count=art.get("word_count", 0),
            excerpts=paras[:60],
            licence_note="not established.",
            notes="full article fetched; publication date is the article date, not the event date",
        )
        _apply_event_dates(src, text_for_dates)
        if _add_source(sources, seen_urls, src):
            full_fetched += 1
        time.sleep(0.3)

    # 3b. Public YouTube channel RSS metadata (reference only; never proof).
    youtube_added = []
    if youtube:
        youtube_added, youtube_gaps, youtube_reports = _add_youtube_references(
            sources, seen_urls, terms, strong_terms, log=log, max_refs=max_youtube_refs)
        fetch_gaps.extend(youtube_gaps)
    else:
        youtube_reports = []

    # 4. Wikipedia background pages (never verifies claims).
    wiki_pages = []
    if wiki_title:
        wp = feeds.wikipedia_page(wiki_title)
        if wp and not wp.get("missing"):
            wiki_pages.append(wp)
    else:
        # Use the subject phrase (topic override or capitalised entity words from the headline).
        if topic:
            search_q = topic
        else:
            caps = re.findall(r"\b([A-Z][\w'\u2019.-]+(?:\s+(?:[A-Z][\w'\u2019.-]+|\.|N\.Y\.)){0,4})", story.get("title", ""))
            caps = [c.strip() for c in caps if c.strip() and c.strip() not in ("The", "A", "An", "It", "This", "Why", "How", "What")]
            search_q = caps[0] if caps else " ".join(strong_terms[:3])
            if not search_q:
                search_q = topic_title[:60]
        # Do not send leading question words or possessives to encyclopedia search.
        search_q = re.sub(
            r"^(?:How|Why|What|Who|When|Where|Will|Can|Is|Are|Did|Does|Do|Should|Could|Would)\s+",
            "", search_q, flags=re.I,
        ).strip()
        search_q = re.sub(r"['\u2019]s$", "", search_q).strip()
        titles, err = feeds.wikipedia_search(search_q, limit=4)
        if err:
            fetch_gaps.append("Wikipedia search unavailable for '%s': %s." % (search_q[:80], err))
        if log:
            log("wikipedia search '%s' -> %s" % (search_q[:50], titles))
        for t in titles:
            if len(wiki_pages) >= 3:
                break
            wp = feeds.wikipedia_page(t)
            if wp and not wp.get("missing") and len(wp.get("extract", "")) >= 400:
                # Skip pure disambiguation pages.
                low = wp["extract"].lower()[:200]
                if "may refer to" in low or "can refer to" in low:
                    continue
                wiki_pages.append(wp)
    wiki_source_ids = []
    for wp in wiki_pages:
        extract = wp.get("extract", "")
        paras = [p.strip() for p in extract.split("\n") if len(p.strip()) >= 60]
        src = _make_source(
            "",
            title="Wikipedia: %s" % wp["title"],
            publisher="Wikipedia",
            url=wp.get("url", ""),
            author="Wikipedia contributors",
            published_date=(wp.get("revision_timestamp") or "")[:10] or None,
            published_raw=wp.get("revision_timestamp"),
            source_type="encyclopedia_background",
            source_tier="encyclopedia",
            has_full_text=True,
            word_count=len(extract.split()),
            excerpts=paras[:80],
            licence_note="CC BY-SA 4.0 (Wikipedia); attribution and revision retained.",
            notes="revision %s; background only; never automatically counts as verified" % wp.get("revision_timestamp"),
        )
        _apply_event_dates(src, " ".join(paras[:3]))
        src["event_date_type"] = "not_applicable_background"
        src["event_date_basis"] = "not_applicable_background"
        src["event_date"] = None
        added = _add_source(sources, seen_urls, src)
        if added:
            wiki_source_ids.append(added["source_id"] or "wiki")

    # 5. Follow reputable external references from the best-matching Wikipedia page
    # (primary/official and major news). Broad pages about a club or place can link
    # to unrelated players, so only the closest subject page supplies references.
    ref_fetched = 0
    reference_fetch_failures = 0
    if fetch_refs and wiki_pages:
        def wiki_page_score(page):
            ptoks = set(tokenize(page.get("title", "")))
            strong_hits = len(ptoks & set(strong_terms))
            total_hits = len(ptoks & set(terms))
            return ((strong_hits + 0.25 * total_hits) / max(1, len(ptoks)), strong_hits, total_hits)
        reference_pages = [max(wiki_pages, key=wiki_page_score)]
        candidate_links = []
        non_english = ("conmebol.com", "globoesporte.globo.com", "globo.com", "estadao.com.br",
                       "cbf.com.br", "beinsports.com", "marca.com/futbol", "as.com", "esporte")
        for wp in reference_pages:
            links, _ = feeds.wikipedia_extlinks(wp["title"], limit=100)
            for url in links:
                low_url = url.lower()
                if any(x in low_url for x in ("web.archive.org", "archive.org", "pdf", "youtube.com",
                                               "twitter.com", "facebook.com", "instagram.com",
                                               "transfermarkt", "wikidata", "wikimedia")):
                    continue
                if "/es/" in low_url or any(x in low_url for x in non_english):
                    continue
                dom = domain_of(url)
                if _domain_matches(dom, OFFICIAL_DOMAINS):
                    priority = 3
                elif _domain_matches(dom, NEWS_DOMAINS) or _domain_matches(dom, HISTORICAL_REFERENCE_DOMAINS):
                    priority = 2
                else:
                    priority = 1
                if priority >= 2:
                    candidate_links.append((priority, url, wp["title"]))
        candidate_links.sort(key=lambda x: (-x[0], x[1]))
        used_ref_domains = {}
        official_fetched = 0
        news_ref_fetched = 0
        for priority, url, wiki_name in candidate_links:
            if ref_fetched >= max_ref_links:
                break
            # Keep a balance between official records and independent news reporting.
            if priority == 3 and official_fetched >= max(1, max_ref_links // 2):
                continue
            if priority == 2 and news_ref_fetched >= max(2, max_ref_links // 2):
                continue
            canon = feeds.canonical_url(url)
            if canon in seen_urls:
                continue
            dom = domain_of(url)
            # Limit repeats per domain so the inventory stays independent.
            if used_ref_domains.get(dom, 0) >= 2:
                continue
            if log:
                log("fetch reference: %s" % url[:90])
            art = feeds.extract_article(url)
            if not art.get("ok") or len(art.get("paragraphs", [])) < 2:
                reference_fetch_failures += 1
                continue
            used_ref_domains[dom] = used_ref_domains.get(dom, 0) + 1
            paras = art.get("paragraphs", [])
            # A reference link from a broad Wikipedia page can be about a different
            # player or club. Require topical overlap with the story before it can
            # count as a substantive or primary source.
            ref_title = art.get("title") or url.split("/")[-1]
            if _is_relevant(ref_title, " ".join(paras[:2]), terms, strong_terms) <= 0:
                continue
            tier = feeds.classify_source_tier(url)
            pub = publisher_from_url(url)
            src = _make_source(
                "",
                title=art.get("title") or url.split("/")[-1],
                publisher=pub,
                url=url,
                author=art.get("author"),
                published_date=art.get("published_date"),
                published_raw=art.get("published_raw"),
                source_type="primary_official" if tier == "primary_official" else "news_article",
                source_tier=tier,
                has_full_text=True,
                word_count=art.get("word_count", 0),
                excerpts=paras[:50],
                licence_note="not established.",
                notes="linked from Wikipedia reference: %s" % wiki_name,
            )
            published_ref = date_only(art.get("published_raw")) or art.get("published_date")
            src["published_date"] = published_ref
            _apply_event_dates(src, " ".join(paras[:4]) + " " + src["title"])
            if _add_source(sources, seen_urls, src):
                ref_fetched += 1
                if priority == 3:
                    official_fetched += 1
                else:
                    news_ref_fetched += 1
            time.sleep(0.3)

    if reference_fetch_failures:
        fetch_gaps.append("%d reputable external reference(s) linked from Wikipedia could not be fetched or were inaccessible; they were not used as evidence." % reference_fetch_failures)

    # 5b. Editor-supplied or publicly investigated historical/official source URLs.
    #     These are ordinary fetched sources; no source is treated as proven merely
    #     because it was supplied.
    extra_fetched = 0
    for raw_url in (extra_source_urls or []):
        url = str(raw_url or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        canon = feeds.canonical_url(url)
        if canon in seen_urls:
            continue
        if log:
            log("fetch historical/official source: %s" % url[:90])
        art = feeds.extract_article(url)
        if not art.get("ok") or len(art.get("paragraphs", [])) < 2:
            fetch_gaps.append(
                "Historical or official source could not be retrieved: %s (%s); it was not used as evidence."
                % (url, art.get("error") or "insufficient article text"))
            continue
        paras = art.get("paragraphs", [])
        tier = feeds.classify_source_tier(url)
        hist = feeds.is_historical_domain(url)
        src = _make_source(
            "",
            title=art.get("title") or url.rstrip("/").split("/")[-1],
            publisher=publisher_from_url(url),
            url=url,
            discovery_url=url,
            canonical_url=art.get("canonical_url") or url,
            publisher_url=url,
            url_resolution="direct",
            author=art.get("author"),
            published_date=art.get("published_date"),
            published_raw=art.get("published_raw"),
            source_type=("official_historical_source" if tier == "primary_official" else
                         ("historical_reference" if hist else "news_article")),
            source_tier=tier,
            has_full_text=True,
            word_count=art.get("word_count", 0),
            excerpts=paras[:60],
            licence_note="not established.",
            notes="historical/official source URL supplied for research; page content verified from retrieval",
            historical_source=bool(hist),
        )
        _apply_event_dates(src, " ".join(paras[:4]) + " " + src["title"])
        if _add_source(sources, seen_urls, src):
            extra_fetched += 1
        time.sleep(0.3)
    if extra_fetched:
        fetch_gaps.append("%d historical/official source URL(s) were fetched and recorded as normal sources with provenance." % extra_fetched)

    # Resolve any remaining Google News links, then mark the rest explicitly.
    for src in sources:
        if "news.google.com" in (src.get("url") or ""):
            res = _resolve_google_for_source(src["url"], google_resolve_budget, resolve_google)
            _resolved_source_fields(src, res, src.get("discovery_url") or src.get("url"))
            if src["url_resolution"] != "resolved_from_google_news":
                src["notes"] = (src.get("notes", "") + "; Google News redirect URL unresolved; treat as aggregator headline lead").strip("; ")
        else:
            src.setdefault("discovery_url", src.get("url"))
            src["publisher_url"] = src.get("publisher_url") or src.get("url")
            src["url_resolution"] = src.get("url_resolution") or "direct"
            if not src.get("canonical_url"):
                src["canonical_url"] = src.get("url")

    # Record likely syndicated copies; they must never corroborate each other.
    _apply_syndication_links(sources)

    # Assign IDs after ordering by tier priority.
    tier_order = {"primary_official": 0, "major_news": 1, "other": 2, "video_reference": 3,
                  "encyclopedia": 4, "headline_aggregator": 5}
    sources.sort(key=lambda s: (
        tier_order.get(s["source_tier"], 5),
        0 if s["has_full_text"] else 1,
        s.get("published_date") or "",
        s.get("publisher") or "",
    ), reverse=False)
    for idx, src in enumerate(sources, 1):
        src["source_id"] = "S%02d" % idx

    # Independent publishers with full text vs any source. Substantive sources
    # exclude encyclopedia pages, video references, headlines, syndicated copies
    # and very short pages so the newsroom does not mistake record count for depth.
    full_text_sources = [s for s in sources if s["has_full_text"]]
    news_full_text = [s for s in full_text_sources if s["source_tier"] in ("major_news", "other")]
    official_sources = [s for s in full_text_sources if s["source_tier"] == "primary_official"]
    substantive_sources = [
        s for s in full_text_sources
        if s.get("source_tier") in ("primary_official", "major_news", "other")
        and not s.get("is_syndicated_copy")
        and str(s.get("fetch_status") or "ok").lower() not in ("error", "failed", "blocked", "unavailable")
        and int(s.get("word_count") or 0) >= 120
    ]
    substantive_official = [s for s in substantive_sources if s["source_tier"] == "primary_official"]
    all_publishers = sorted({
        s["publisher"] for s in sources
        if s.get("publisher") and s.get("source_tier") != "video_reference"
    })
    full_publishers = sorted({s["publisher"] for s in full_text_sources if s["source_tier"] != "encyclopedia"})
    substantive_publishers = sorted({s["publisher"] for s in substantive_sources if s.get("publisher")})
    syndicated_copies = [s for s in sources if s.get("is_syndicated_copy")]
    historical_sources = [s for s in sources if s.get("historical_source") or feeds.is_historical_domain(s.get("url", ""))]
    unresolved_identities = [
        s for s in sources
        if (s.get("url_resolution") == "unresolved_headline_aggregator" and "news.google.com" in (s.get("url") or ""))
        or not s.get("publisher")
    ]
    headline_publishers = sorted({s["publisher"] for s in sources if s["source_tier"] == "headline_aggregator"})
    missing_dates = [s for s in sources if not s.get("published_date")]
    unresolved_urls = [s for s in sources if s.get("url_resolution") == "unresolved_headline_aggregator"]
    headline_sources = [s for s in sources if s.get("source_tier") == "headline_aggregator"]
    fulltext_dates = [s.get("published_date") for s in full_text_sources
                      if s.get("source_tier") != "encyclopedia" and s.get("published_date")]
    latest_fulltext = max(fulltext_dates) if fulltext_dates else None
    latest_any_dates = [
        s.get("published_date") for s in sources
        if s.get("published_date") and s.get("source_tier") != "video_reference"
    ]
    latest_any = max(latest_any_dates) if latest_any_dates else None

    # Research gaps: describe what is actually missing for this package.
    gaps = list(fetch_gaps)
    if len(full_publishers) < 2:
        gaps.append("Fewer than two independent full-text sources were fetched; most claims stay single-source reporting.")
    if len(substantive_sources) < 5:
        gaps.append("Documentary research target not met: %d substantive full-text source(s) found (target at least 5, excluding headlines, Wikipedia, video references and syndicated copies)." % len(substantive_sources))
    if len(substantive_publishers) < 3:
        gaps.append("Documentary research target not met: %d independent substantive publisher(s) found (target at least 3)." % len(substantive_publishers))
    if not substantive_official:
        gaps.append("No substantive primary official document or record was fetched; there is no primary-source confirmation.")
    if len(all_publishers) < 3:
        gaps.append("Only %d publisher(s) found in total." % len(all_publishers))
    if syndicated_copies:
        gaps.append("%d source copy/copies are marked as likely syndication and cannot count as independent corroboration." % len(syndicated_copies))
    if missing_dates:
        gaps.append("Publication date is missing for: %s." % ", ".join(
            "%s (%s)" % (s["source_id"], s["publisher"] or "unknown") for s in missing_dates))
    if headline_sources:
        gaps.append("%d headline-only lead(s) are recorded; headlines can only support attributed reporting, not ordinary factual paragraphs."
                    % len(headline_sources))
    if unresolved_urls:
        gaps.append("%d Google News headline reference(s) remain unresolved aggregator links; canonical publisher URLs could not be confirmed."
                    % len(unresolved_urls))
    if not any(s.get("event_date") for s in sources if s.get("source_tier") != "encyclopedia"):
        gaps.append("No source states an explicit or resolvable relative event date; event dates are recorded as unknown.")
    else:
        with_event = len([s for s in sources if s.get("event_date") and s.get("source_tier") != "encyclopedia"])
        gaps.append("Event date is explicit or resolved for %d source(s); it is unknown for the rest and is never inferred from publication date alone." % with_event)
    if latest_fulltext and latest_any and latest_fulltext < latest_any:
        gaps.append("Full-text reporting ends on %s; material published after that date (%s) is headline-only and cannot support factual paragraphs."
                    % (latest_fulltext, latest_any))
    if wiki_pages:
        gaps.append("%d Wikipedia page(s) are background only and never count as verification; attribution and revision metadata are retained." % len(wiki_pages))

    quality = {
        "source_count": len(sources),
        "independent_source_count": len(all_publishers),
        "full_text_source_count": len(full_text_sources),
        "substantive_full_text_sources": len(substantive_sources),
        "substantive_publishers": len(substantive_publishers),
        "substantive_independent_publishers": len(substantive_publishers),
        "news_full_text_count": len(news_full_text),
        "official_full_text_count": len(official_sources),
        "primary_source_count": len(substantive_official),
        "headline_source_count": len(headline_sources),
        "headline_only_leads": len(headline_sources),
        "youtube_reference_count": sum(1 for s in sources if s.get("source_tier") == "video_reference"),
        "youtube_channel_feeds_ok": sum(1 for r in youtube_reports if r.get("status") == "ok"),
        "youtube_channel_feeds_failed": sum(1 for r in youtube_reports if r.get("status") != "ok"),
        "independent_publishers": len(all_publishers),
        "full_text_publishers": len(full_publishers),
        "substantive_publisher_names": substantive_publishers,
        "headline_publishers": len(headline_publishers),
        "missing_publication_dates": len(missing_dates),
        "unresolved_headline_urls": len(unresolved_urls),
        "unresolved_source_identities": len(unresolved_identities),
        "syndicated_copy_count": len(syndicated_copies),
        "historical_source_count": len(historical_sources),
        "date_range": {
            "earliest_publication": min([s["published_date"] for s in sources if s.get("published_date")] or [None]) if any(s.get("published_date") for s in sources) else None,
            "latest_publication": latest_any,
            "latest_full_text_publication": latest_fulltext,
        },
        "has_primary_source": bool(substantive_official),
        "has_independent_full_text": len(substantive_publishers) >= 2,
        "documentary_targets": {
            "substantive_sources": 5,
            "independent_substantive_publishers": 3,
            "primary_sources": 1,
        },
    }

    common_meta = {
        "schema_version": 3,
        "generated_at": now_iso(),
        "story_id": story.get("story_id"),
        "slug": slug_value,
        "topic": topic_title,
        "subject_override": topic if topic else None,
        "category": story.get("category"),
        "central_question": story.get("central_question"),
        "discovery_source": story.get("story_id", ""),
        "backlog_story": {
            "title": story.get("title"),
            "category": story.get("category"),
            "central_question": story.get("central_question"),
            "discovery_date": story.get("discovery_date"),
            "event_dates": story.get("event_dates", []),
            "editorial_status": story.get("editorial_status"),
            "scores": story.get("scores", {}),
        },
        "query_terms": terms[:20],
        "strong_terms": strong_terms,
        "wikipedia_pages": [
            {"title": wp["title"], "url": wp.get("url"), "revision_timestamp": wp.get("revision_timestamp"),
             "licence": wp.get("licence", "CC BY-SA 4.0")}
            for wp in wiki_pages
        ],
        "research_quality": quality,
        "gaps": gaps,
    }

    sanitized_sources = [_sanitize_source(s) for s in sources]
    persisted = dict(common_meta)
    persisted["source_inventory"] = [dict(s) for s in sanitized_sources]
    persisted["sources"] = sanitized_sources
    persisted["storage_policy"] = {
        "full_text_persisted": False,
        "max_quote_words_per_source": QUOTE_WORD_LIMIT,
        "temporary_full_text_location": "outside repository (system temp workspace, auto-cleaned)",
        "licence_rule": "unknown permissions are recorded as 'not established'",
        "youtube_policy": "public RSS metadata only; no video/audio download, no transcript scraping; every assertion requires independent verification",
    }
    persisted["youtube_reports"] = youtube_reports
    working = dict(common_meta)
    working["source_inventory"] = sanitized_sources
    working["sources"] = sources  # full paragraphs for claim extraction and prompt only
    working["youtube_reports"] = youtube_reports
    working["_working_cache"] = True

    story_dir = EDITORIAL_DIR / "stories" / slug_value
    research_path = story_dir / "research.json"
    sources_path = story_dir / "sources.json"
    write_json(work_file(slug_value, "research.json"), working)
    write_json(research_path, persisted)
    write_json(sources_path, {
        "schema_version": 3,
        "generated_at": persisted["generated_at"],
        "slug": slug_value,
        "topic": topic_title,
        "central_question": story.get("central_question"),
        "source_inventory": persisted["source_inventory"],
        "research_quality": quality,
        "gaps": gaps,
        "storage_policy": persisted["storage_policy"],
    })
    # Human-readable research note (metadata only, no article text).
    md = [
        "# Research package: %s" % topic_title,
        "",
        "- Slug: `%s`" % slug_value,
        "- Category: `%s`" % (story.get("category") or "unknown"),
        "- Central question: %s" % (story.get("central_question") or ""),
        "- Generated: %s" % persisted["generated_at"],
        "- Sources: %d total, %d full text, %d independent full-text publishers, %d official full-text sources"
        % (quality["source_count"], quality["full_text_source_count"],
           quality["full_text_publishers"], quality["official_full_text_count"]),
        "",
        "## Source inventory",
        "",
        "| ID | Tier | Publisher | Published | Event date | URL resolution | Type | Full text | Title |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for s in sanitized_sources:
        title = (s["title"] or "").replace("|", "/")[:95]
        md.append("| %s | %s | %s | %s | %s | %s | %s | %s | [%s](%s) |" % (
            s["source_id"], s["source_tier"], s["publisher"] or "unknown",
            s.get("published_date") or "missing", s.get("event_date") or s.get("event_date_type", "unknown"),
            s.get("url_resolution"), s["source_type"], "yes" if s["has_full_text"] else "no", title, s["url"],
        ))
    md += ["", "## Gaps", ""]
    for g in gaps:
        md.append("- %s" % g)
    md += ["", "## Stored evidence quotes (max %d words per source)" % QUOTE_WORD_LIMIT, ""]
    for s in sanitized_sources:
        if s.get("quote"):
            md.append("- %s (%s): \"%s\"" % (s["source_id"], s["publisher"], s["quote"]))
    write_text(story_dir / "research.md", "\n".join(md) + "\n")

    # Persist backlog status as researching, keeping old status in history.
    if story.get("story_id") and not str(story.get("story_id", "")).startswith("manual-"):
        from .discovery import load_backlog
        from .common import BACKLOG_PATH
        status_backlog_path = backlog_path or BACKLOG_PATH
        backlog = load_backlog(status_backlog_path)
        for s in backlog.get("stories", []):
            if s["story_id"] == story["story_id"] and s.get("editorial_status") not in ("published", "rejected"):
                if s.get("editorial_status") != "researching":
                    s.setdefault("status_history", []).append({
                        "date": now_iso(), "status": "researching", "by": "research_engine"
                    })
                s["editorial_status"] = "researching"
        write_json(status_backlog_path, backlog)

    return working, {"dir": str(story_dir), "research": str(research_path), "sources": str(sources_path),
                      "work": str(work_file(slug_value, "research.json"))}


def load_research(slug):
    from .common import read_json
    path = EDITORIAL_DIR / "stories" / slug / "research.json"
    data = read_json(path)
    if not data:
        raise FileNotFoundError("research package not found: %s" % path)
    return data


def load_working_research(slug):
    """Load the temporary full-text research cache. It lives outside the repository."""
    from .common import read_json
    data = read_json(work_file(slug, "research.json"))
    if not data:
        raise FileNotFoundError(
            "working research cache not found for '%s'. Run `python deploy/football-editorial.py research %s` first "
            "to refetch sources into the temporary cache." % (slug, slug)
        )
    return data
