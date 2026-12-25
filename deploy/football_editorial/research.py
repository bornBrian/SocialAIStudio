"""Research package builder: tiered source inventory, dates, excerpts, gaps."""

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
OFFICIAL_DOMAINS = (
    "realmadrid.com", "uefa.com", "fifa.com", "premierleague.com", "thefa.com",
    "laliga.com", "bundesliga.com", "legaseriea.it", "ligue1.com", "mlssoccer.com",
    "uslchampionship.com", "uslsoccer.com", "gov.uk", "efl.com",
    "cbf.com.br", "conmebol.com",
)
NEWS_DOMAINS = (
    "bbc.co.uk", "bbc.com", "theguardian.com", "skysports.com", "espn.com",
    "nytimes.com", "apnews.com", "reuters.com", "theathletic.com", "independent.co.uk",
    "telegraph.co.uk", "thetimes.com", "cbssports.com", "marca.com", "as.com",
)


def _domain_matches(domain, domains):
    return any(domain == d or domain.endswith("." + d) for d in domains)


def _story_lookup(story_id=None, slug=None):
    from .discovery import load_backlog
    backlog = load_backlog()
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
        "publisher_url": None,
        "url_resolution": "unresolved_headline_aggregator",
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
    canon = feeds.canonical_url(source.get("url", ""))
    if not canon:
        return None
    if canon in seen_urls:
        # Upgrade a headline-only record when full article text is fetched later.
        if source.get("has_full_text"):
            for idx, existing in enumerate(sources):
                if feeds.canonical_url(existing.get("url", "")) == canon:
                    if not existing.get("has_full_text"):
                        sources[idx] = source
                        return source
                    return None
        return None
    seen_urls.add(canon)
    sources.append(source)
    return source


def _is_relevant(title, summary, terms, strong_terms):
    tokens = set(tokenize(title + " " + (summary or "")))
    if not tokens:
        return 0.0
    overlap = len(tokens & set(terms))
    strong_hits = len(tokens & set(strong_terms))
    score = overlap + 2.0 * strong_hits
    return score


def build_research(story=None, topic=None, story_id=None, slug=None, wiki_title=None,
                   log=None, max_full_articles=6, max_headlines=40, max_ref_links=8,
                   google=True, direct=True, fetch_refs=True, central_question=None,
                   output_slug=None):
    """Build and save a research package for one story.

    Full article text stays in the temporary work cache outside the repository.
    The persisted research.json keeps metadata and at most a short quote per source.
    Returns (working_research_dict, paths_dict).
    """
    cleanup_work_cache()
    if story is None and (story_id or slug):
        story = _story_lookup(story_id=story_id, slug=slug)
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
               "october", "november", "december", "forward", "targeted", "target", "again", "needs",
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
        _apply_event_dates(src, src["title"] + " " + (ref.get("summary") or ""))
        _add_source(sources, seen_urls, src)

    # 2. Fresh Google News search for the subject (adds independent headline coverage).
    if google:
        query = topic if topic else " ".join(strong_terms[:4])
        if log:
            log("google news research query: %s" % query)
        gn_items, gn_report = feeds.fetch_google_news(query, max_items=max_headlines)
        for it in gn_items:
            title_tokens = set(tokenize(it["title"]))
            strong_hits = len(title_tokens & set(strong_terms))
            total_hits = len(title_tokens & set(terms))
            if strong_hits < 1 or (strong_hits < 2 and total_hits < 2):
                continue
            src = _make_source(
                "",
                title=it["title"],
                publisher=it.get("feed_publisher") or publisher_from_url(it["url"]),
                url=it["url"],
                published_date=it.get("published_date"),
                published_raw=it.get("published_raw"),
                source_type="news_headline",
                source_tier="headline_aggregator",
                has_full_text=False,
                excerpts=[strip_html(it.get("summary", ""))] if it.get("summary") else [],
                licence_note="not established; headline-and-link lead only.",
                notes="google news search",
            )
            _apply_event_dates(src, src["title"])
            _add_source(sources, seen_urls, src)

    # 3. Direct RSS feeds: find matching articles and fetch full text.
    direct_candidates = []
    if direct:
        for feed_meta in feeds.DIRECT_FEEDS:
            raw_items, report = feeds.fetch_direct_feed(feed_meta)
            for it in raw_items:
                title_tokens = set(tokenize(it["title"]))
                strong_hits = len(title_tokens & set(strong_terms))
                total_hits = len(title_tokens & set(terms))
                if strong_hits >= 1 and (strong_hits >= 2 or total_hits >= 2):
                    direct_candidates.append((strong_hits * 2 + total_hits, it))
            if log:
                log("research feed %-16s %s (%d)" % (feed_meta["id"], report.get("status"), report.get("items", 0)))
    # Also reconsider direct links already in backlog refs.
    for ref in story.get("source_refs", []):
        url = ref.get("url", "")
        if "news.google.com" not in url:
            direct_candidates.append((3.0, {
                "title": ref.get("title", ""), "url": url,
                "published_date": ref.get("published_date"), "summary": ref.get("summary", ""),
                "feed_publisher": ref.get("publisher"),
            }))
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
                url=it["url"], published_date=it.get("published_date"),
                source_type="news_headline", source_tier=feeds.classify_source_tier(it["url"]),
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
            author=art.get("author"),
            published_date=published,
            published_raw=art.get("published_raw"),
            source_type="news_article",
            source_tier=feeds.classify_source_tier(it["url"]),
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
        titles, err = feeds.wikipedia_search(search_q, limit=4)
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

    # 5. Follow reputable external references from Wikipedia pages (primary/official and major news).
    ref_fetched = 0
    if fetch_refs and wiki_pages:
        candidate_links = []
        non_english = ("conmebol.com", "globoesporte.globo.com", "globo.com", "estadao.com.br",
                       "cbf.com.br", "beinsports.com", "marca.com/futbol", "as.com", "esporte")
        for wp in wiki_pages:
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
                elif _domain_matches(dom, NEWS_DOMAINS):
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
                continue
            used_ref_domains[dom] = used_ref_domains.get(dom, 0) + 1
            paras = art.get("paragraphs", [])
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

    # Resolve Google News redirect URLs where possible, then mark the rest explicitly.
    resolve_budget = 6
    for src in sources:
        if "news.google.com" in (src.get("url") or ""):
            if resolve_budget > 0:
                res = feeds.resolve_google_news_url(src["url"])
                resolve_budget -= 1
            else:
                res = {"publisher_url": None, "url_resolution": "unresolved_headline_aggregator"}
            src["publisher_url"] = res.get("publisher_url")
            src["url_resolution"] = res.get("url_resolution")
            if src["url_resolution"] != "resolved_from_google_news":
                src["notes"] = (src.get("notes", "") + "; Google News redirect URL unresolved; treat as aggregator headline lead").strip("; ")
        else:
            src["publisher_url"] = src.get("url")
            src["url_resolution"] = "direct"

    # Assign IDs after ordering by tier priority.
    tier_order = {"primary_official": 0, "major_news": 1, "other": 2, "encyclopedia": 3,
                  "headline_aggregator": 4}
    sources.sort(key=lambda s: (
        tier_order.get(s["source_tier"], 5),
        0 if s["has_full_text"] else 1,
        s.get("published_date") or "",
        s.get("publisher") or "",
    ), reverse=False)
    for idx, src in enumerate(sources, 1):
        src["source_id"] = "S%02d" % idx

    # Independent publishers with full text vs any source.
    full_text_sources = [s for s in sources if s["has_full_text"]]
    news_full_text = [s for s in full_text_sources if s["source_tier"] in ("major_news", "other")]
    official_sources = [s for s in full_text_sources if s["source_tier"] == "primary_official"]
    all_publishers = sorted({s["publisher"] for s in sources if s.get("publisher")})
    full_publishers = sorted({s["publisher"] for s in full_text_sources if s["source_tier"] != "encyclopedia"})
    headline_publishers = sorted({s["publisher"] for s in sources if s["source_tier"] == "headline_aggregator"})
    missing_dates = [s for s in sources if not s.get("published_date")]
    unresolved_urls = [s for s in sources if s.get("url_resolution") == "unresolved_headline_aggregator"]
    headline_sources = [s for s in sources if s.get("source_tier") == "headline_aggregator"]
    fulltext_dates = [s.get("published_date") for s in full_text_sources
                      if s.get("source_tier") != "encyclopedia" and s.get("published_date")]
    latest_fulltext = max(fulltext_dates) if fulltext_dates else None
    latest_any = max([s.get("published_date") for s in sources if s.get("published_date")] or [None]) if any(s.get("published_date") for s in sources) else None

    # Research gaps: describe what is actually missing for this package.
    gaps = []
    if len(full_publishers) < 2:
        gaps.append("Fewer than two independent full-text sources were fetched; most claims stay single-source reporting.")
    if not official_sources:
        gaps.append("No primary official document or record was fetched; there is no primary-source confirmation.")
    if len(all_publishers) < 3:
        gaps.append("Only %d publisher(s) found in total." % len(all_publishers))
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
        "full_text_source_count": len(full_text_sources),
        "news_full_text_count": len(news_full_text),
        "official_full_text_count": len(official_sources),
        "headline_source_count": len(headline_sources),
        "independent_publishers": len(all_publishers),
        "full_text_publishers": len(full_publishers),
        "headline_publishers": len(headline_publishers),
        "missing_publication_dates": len(missing_dates),
        "unresolved_headline_urls": len(unresolved_urls),
        "date_range": {
            "earliest_publication": min([s["published_date"] for s in sources if s.get("published_date")] or [None]) if any(s.get("published_date") for s in sources) else None,
            "latest_publication": latest_any,
            "latest_full_text_publication": latest_fulltext,
        },
        "has_primary_source": bool(official_sources),
        "has_independent_full_text": len(full_publishers) >= 2,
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
    }
    working = dict(common_meta)
    working["source_inventory"] = sanitized_sources
    working["sources"] = sources  # full paragraphs for claim extraction and prompt only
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
        backlog = load_backlog()
        for s in backlog.get("stories", []):
            if s["story_id"] == story["story_id"] and s.get("editorial_status") not in ("published", "rejected"):
                if s.get("editorial_status") != "researching":
                    s.setdefault("status_history", []).append({
                        "date": now_iso(), "status": "researching", "by": "research_engine"
                    })
                s["editorial_status"] = "researching"
        from .common import BACKLOG_PATH
        write_json(BACKLOG_PATH, backlog)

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
