"""Independent football story discovery and persistent editorial backlog."""

import re
from collections import Counter

from . import feeds
from .common import (
    BACKLOG_PATH,
    CATEGORIES,
    category_from_text,
    clean_title,
    date_only,
    days_between,
    domain_of,
    fetch_text,  # noqa: F401 (re-exported for callers)
    jaccard,
    looks_like_rumour_or_live,
    normalise_text,
    now_iso,
    overlap_coefficient,
    parse_date,
    publisher_from_url,
    read_json,
    sha1_short,
    slugify,
    strip_html,
    today_iso,
    tokenize,
    write_json,
)

MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
}

MAJOR_PUBLISHERS = {"The Guardian", "BBC Sport", "Sky Sports", "ESPN", "The New York Times",
                    "Associated Press", "Reuters", "The Athletic", "The Independent",
                    "The Telegraph", "The Times", "CBS Sports"}

ENTITIES = (
    "real madrid", "barcelona", "arsenal", "liverpool", "manchester united", "manchester city",
    "chelsea", "tottenham", "bayern", "psg", "juventus", "newcastle", "aston villa",
    "premier league", "champions league", "la liga", "world cup", "uefa", "fifa", "mls", "wsl",
)

DEPTH_KEYWORDS = (
    "finance", "financial", "money", "bubble", "ownership", "owner", "takeover", "revenue",
    "losses", "debt", "wages", "unpaid", "sustainability", "psr", "stadium", "strategy", "data",
    "tactics", "formation", "press", "history", "historic", "investigation", "ruling", "court",
    "crisis", "collapse", "cease operations", "fold", "administration", "record", "premium",
    "spending", "transfer window", "women", "community", "renewable", "legacy", "dynasty",
    "policy", "regulation", "governance", "reform", "analysis", "explained",
)

TREND_ONLY_MARKERS = (
    "gossip", "rumour", "rumor", "live", "predicted xi", "quiz", "ratings", "how to watch",
    "odds", "betting", "talking points", "mailbag", "podcast", "vote", "poll", "sweaters",
)


def extract_event_dates(text):
    """Find explicit dates in the text. Never uses the publication date."""
    found = []
    if not text:
        return found
    seen = set()
    for m in re.finditer(r"\b(20\d{2})-(\d{2})-(\d{2})\b", text):
        iso = "%s-%s-%s" % (m.group(1), m.group(2), m.group(3))
        if iso not in seen:
            seen.add(iso)
            found.append({"date": iso, "precision": "day", "basis": "explicit_in_text"})
    for m in re.finditer(
        r"\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b",
        text, flags=re.I,
    ):
        iso = "%s-%02d-%02d" % (m.group(3), MONTHS[m.group(2).lower()], int(m.group(1)))
        if iso not in seen:
            seen.add(iso)
            found.append({"date": iso, "precision": "day", "basis": "explicit_in_text"})
    for m in re.finditer(
        r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(20\d{2})\b",
        text, flags=re.I,
    ):
        iso = "%s-%02d-%02d" % (m.group(3), MONTHS[m.group(1).lower()], int(m.group(2)))
        if iso not in seen:
            seen.add(iso)
            found.append({"date": iso, "precision": "day", "basis": "explicit_in_text"})
    for m in re.finditer(r"\b((?:19|20)\d{2})\b", text):
        year = m.group(1)
        if any(d["date"].startswith(year) for d in found):
            continue
        if year not in seen:
            seen.add(year)
            found.append({"date": year, "precision": "year", "basis": "explicit_year_in_text"})
    return found


def _item_category(item):
    text = item["title"] + " " + item.get("summary", "")
    seed = item.get("feed_seed")
    return category_from_text(text, seed)


def _normalise_item(item):
    url = item.get("url", "")
    publisher = (item.get("feed_publisher") or "").strip() or publisher_from_url(url)
    title = clean_title(item.get("title", ""), publisher)
    published = item.get("published_date") or date_only(item.get("published_raw"))
    summary = strip_html(item.get("summary", ""))
    event_dates = extract_event_dates(title + ". " + summary)
    return {
        "title": title,
        "url": url,
        "canonical_url": feeds.canonical_url(url),
        "publisher": publisher,
        "published_date": published,
        "summary": summary,
        "description": item.get("description") or summary,
        "source_type": item.get("source_type", "rss_headline"),
        "tier": feeds.classify_source_tier(url),
        "category": _item_category(item),
        "event_dates": event_dates,
        "event_date": event_dates[0]["date"] if event_dates and event_dates[0]["precision"] == "day" else None,
        "google_news": bool(item.get("google_news")),
        "channel_id": item.get("channel_id"),
        "channel_title": item.get("channel_title"),
        "video_id": item.get("video_id"),
        "feed_id": item.get("feed_id"),
        "title_tokens": tokenize(title),
    }


def collect_candidates(include_google=True, include_direct=True, include_youtube=True, google_queries=None, log=None):
    """Collect candidate football stories from independent free sources."""
    items = []
    reports = []

    if include_direct:
        for feed_meta in feeds.DIRECT_FEEDS:
            raw_items, report = feeds.fetch_direct_feed(feed_meta)
            reports.append(report)
            for it in raw_items:
                items.append(it)
            if log:
                log("feed %-18s %s" % (feed_meta["id"], report.get("status")))

    if include_youtube:
        yt_items, yt_reports, _yt_gaps = feeds.fetch_youtube_feeds(log=log)
        items.extend(yt_items)
        reports.extend(yt_reports)

    if include_google:
        queries = google_queries if google_queries is not None else feeds.GOOGLE_NEWS_QUERIES
        for q in queries:
            raw_items, report = feeds.fetch_google_news(q["query"], max_items=60)
            reports.append(report)
            for it in raw_items:
                it["feed_seed"] = q["seed"]
                items.append(it)
            if log:
                log("google news %-25s %s (%s)" % (q["query"][:25], report.get("status"), report.get("items", 0)))

    # Keep football items from general sports/business feeds. Every query/feed here is football-focused.
    normalised = [_normalise_item(it) for it in items]
    # Drop obvious non-football cricket/rugby items from the mixed Guardian sport/Sky feeds.
    football_words = ("football", "soccer", "premier league", "champions league", "club", "transfer",
                      "manager", "head coach", "striker", "midfielder", "defender", "goalkeeper",
                      "fc", "united", "city", "usl", "fifa", "uefa", "wsl", "goal")
    kept = []
    for it in normalised:
        low = normalise_text(it["title"] + " " + it["summary"])
        if it["feed_id"] in ("guardian_sport",):
            if not any(w in low for w in ("football", "soccer", "premier league", "champions league",
                                           "stadium", "club", "transfer", "women's")):
                continue
        if it["feed_id"] == "sky_football":
            if not any(w in low for w in football_words) or any(w in low for w in ("cricket", "darts", "snooker", "boxing", "rugby", "tennis")):
                continue
        kept.append(it)
    return kept, reports


def _similar_titles(a_tokens, b_tokens):
    """Strict title similarity test for duplicate story clusters."""
    if not a_tokens or not b_tokens:
        return False
    sa, sb = set(a_tokens), set(b_tokens)
    shared = sa & sb
    j = len(shared) / float(len(sa | sb))
    oc = len(shared) / float(min(len(sa), len(sb)))
    if j >= 0.5:
        return True
    # Three or more shared distinctive tokens with strong overlap of the shorter headline.
    if len(shared) >= 3 and oc >= 0.42:
        return True
    # Two shared rare subject tokens (e.g. a person or club name) and a very close phrase match.
    rare = {t for t in shared if len(t) >= 6}
    if len(rare) >= 2 and oc >= 0.6 and j >= 0.3:
        return True
    return False


def cluster_items(items):
    """Group duplicate news items about the same underlying story.

    Each item is compared with the cluster's representative headline only. This
    prevents a chain of loosely related headlines from collapsing into one group.
    """
    clusters = []
    ordered = sorted(items, key=lambda x: (x.get("published_date") or "", x["title"]), reverse=True)
    for item in ordered:
        target = None
        for c in clusters:
            if item["canonical_url"] in c["urls"]:
                target = c
                break
            if _similar_titles(item["title_tokens"], c["rep_tokens"]):
                target = c
                break
        if target is None:
            target = {"items": [], "urls": set(), "publishers": set(),
                      "rep_tokens": list(item["title_tokens"])}
            clusters.append(target)
        target["items"].append(item)
        target["urls"].add(item["canonical_url"])
        target["publishers"].add(item["publisher"])
        # Keep the shortest informative representative as the cluster anchor.
        if 30 <= len(item["title"]) < 30 + len(target["items"][0]["title"]):
            pass
    return clusters


def _freshness(newest_date):
    days = days_between(newest_date) if newest_date else None
    if days is None:
        return 0.3, "no reliable publication date"
    if days <= 1:
        return 1.0, "published in the last day"
    if days <= 3:
        return 0.9, "published in the last 3 days"
    if days <= 7:
        return 0.72, "published in the last week"
    if days <= 30:
        return 0.55, "published in the last month"
    if days <= 180:
        return 0.35, "published in the last 6 months"
    return 0.18, "older than 6 months"


def _central_question(category, subject):
    subject = subject.strip().rstrip(".")
    templates = {
        "players": "What does the evidence show about %s, and why does it matter now?" % subject,
        "clubs": "What is happening at %s, and what does it reveal about how the club is run?" % subject,
        "managers": "What does %s show about how football clubs make coaching decisions?" % subject,
        "tactics": "How does %s work, and what does it reveal about the modern game?" % subject,
        "business": "What is driving %s, and who carries the financial risk?" % subject,
        "transfers": "What is really happening in %s, and what does it say about the transfer market?" % subject,
        "competitions": "What does %s reveal about the balance of power in the competition?" % subject,
        "history": "What does the history of %s still tell us about football today?" % subject,
        "rivalries": "What does the rivalry around %s reveal about clubs, place and identity?" % subject,
        "supporter_culture": "What does %s reveal about the relationship between clubs and their supporters?" % subject,
        "womens_football": "What does %s reveal about the growth and limits of women's football?" % subject,
        "wider_game": "What does %s reveal about the wider game, and what should we watch next?" % subject,
    }
    return templates.get(category, templates["wider_game"])


def _score_cluster(cluster, discovery_date):
    # Deduplicate items by canonical URL before scoring (same headline can arrive via several queries).
    dedup = {}
    for it in cluster["items"]:
        key = it["canonical_url"]
        if key not in dedup or (dedup[key]["google_news"] and not it["google_news"]):
            dedup[key] = it
    items = list(dedup.values())
    cluster["items"] = items
    title = " | ".join(i["title"] for i in items).lower()
    categories = Counter()
    for i in items:
        # Publisher weight in category vote.
        weight = 2.0 if i["publisher"] in MAJOR_PUBLISHERS else 1.0
        categories[i["category"]] += weight
    category = categories.most_common(1)[0][0]
    if category not in CATEGORIES:
        category = "wider_game"

    # Representative headline: prefer a major publisher, clear length, non-rumour.
    def rep_key(i):
        major = 1 if i["publisher"] in MAJOR_PUBLISHERS else 0
        clean = 1 if not looks_like_rumour_or_live(i["title"]) else 0
        not_video = 1 if i.get("tier") != "video_reference" else 0
        length_ok = 1 if 35 <= len(i["title"]) <= 110 else 0
        return (clean, major, not_video, length_ok, i.get("published_date") or "", -len(i["title"]))
    rep = sorted(items, key=rep_key, reverse=True)[0]

    # YouTube is a discovery/reference channel, not an independent evidence publisher.
    evidence_items = [i for i in items if i.get("tier") != "video_reference"]
    publishers = sorted({i["publisher"] for i in evidence_items if i.get("publisher")})
    independent = len(publishers)
    newest = max([i.get("published_date") for i in items if i.get("published_date")] or [None])
    freshness, freshness_reason = _freshness(newest)

    # Importance: publisher quality, multi-source coverage, significance words.
    major_count = sum(1 for i in evidence_items if i["publisher"] in MAJOR_PUBLISHERS)
    key_terms = (
        ("champions league", 0.1), ("world cup", 0.1), ("premier league", 0.08), ("record", 0.08),
        ("crisis", 0.08), ("investigation", 0.08), ("cease operations", 0.1), ("unpaid", 0.08),
        ("takeover", 0.08), ("ruling", 0.08), ("court", 0.06), ("bubble", 0.06),
        ("women", 0.06), ("stadium", 0.05), ("historic", 0.05),
    )
    importance = 0.25 + min(0.35, 0.1 * independent) + min(0.2, 0.05 * major_count)
    importance += sum(v for k, v in key_terms if k in title)
    importance = round(min(1.0, importance), 3)

    # Evidence quality: independent publishers and availability of direct (non-aggregator) articles.
    direct_sources = [i for i in evidence_items if not i["google_news"]]
    official_present = any(i["tier"] == "primary_official" for i in evidence_items)
    evidence = 0.15 + min(0.45, 0.16 * independent) + min(0.2, 0.08 * len(direct_sources))
    if official_present:
        evidence += 0.12
    if independent < 2:
        evidence = min(evidence, 0.42)
    evidence = round(min(1.0, evidence), 3)

    audience_base = {
        "players": 0.8, "clubs": 0.78, "managers": 0.55, "tactics": 0.68, "business": 0.72,
        "transfers": 0.76, "competitions": 0.68, "history": 0.6, "rivalries": 0.62,
        "supporter_culture": 0.62, "womens_football": 0.78, "wider_game": 0.55,
    }[category]
    big_entities = sum(1 for e in ENTITIES if e in title)
    audience = round(min(1.0, audience_base + min(0.2, 0.05 * big_entities)), 3)

    # Documentary potential: rewards depth and explainability, penalises gossip/live/blog content.
    rumour_risk = any(looks_like_rumour_or_live(i["title"]) for i in items) and major_count <= 1
    trend_only = any(m in title for m in TREND_ONLY_MARKERS)
    depth_hits = [k for k in DEPTH_KEYWORDS if k in title]
    potential = 0.42
    potential += min(0.3, 0.08 * len(depth_hits))
    if category in ("business", "tactics", "history", "rivalries", "supporter_culture", "womens_football"):
        potential += 0.08
    if independent >= 2:
        potential += 0.08
    if direct_sources:
        potential += 0.04
    if suggests_rumour_title(rep["title"]):
        potential -= 0.32
        rumour_risk = True
    if trend_only:
        potential -= 0.22
    potential = round(max(0.05, min(1.0, potential)), 3)

    overall = round(
        0.15 * freshness + 0.2 * importance + 0.2 * evidence + 0.15 * audience + 0.3 * potential, 3
    )

    # Event dates are separate from publication dates.
    event_dates = []
    seen_dates = set()
    for i in items:
        for ed in i["event_dates"]:
            key = (i["canonical_url"], ed["date"])
            if key in seen_dates:
                continue
            seen_dates.add(key)
            event_dates.append({
                "date": ed["date"], "precision": ed["precision"], "basis": ed["basis"],
                "source_url": i["url"], "publisher": i["publisher"],
                "published_date": i.get("published_date"),
            })
    day_events = sorted({e["date"] for e in event_dates if e["precision"] == "day"})

    flags = []
    if rumour_risk:
        flags.append("rumour_risk")
    if trend_only or (freshness >= 0.9 and potential < 0.5):
        flags.append("trending_not_strong_documentary")
    if independent < 2:
        flags.append("single_publisher")
    if not direct_sources:
        flags.append("headline_only")

    # Auto shortlist only when there is documentary depth and independent evidence.
    if rumour_risk or "trending_not_strong_documentary" in flags:
        auto_status = "held"
    elif potential >= 0.55 and evidence >= 0.45 and independent >= 2:
        auto_status = "shortlisted"
    else:
        auto_status = "new"

    subject = rep["title"]
    record = {
        "story_id": "story-" + sha1_short(normalise_text(cluster_key(rep["title"], publishers))),
        "slug": slugify(rep["title"])[:60],
        "title": subject,
        "category": category,
        "central_question": _central_question(category, subject),
        "discovery_date": discovery_date,
        "last_seen": discovery_date,
        "published_date": newest,
        "event_date": day_events[0] if day_events else None,
        "event_dates": event_dates,
        "event_date_status": "known_from_text" if day_events else "not_stated_in_discovery_sources",
        "source_refs": [
            {
                "title": i["title"],
                "publisher": i["publisher"],
                "url": i["url"],
                "published_date": i.get("published_date"),
                "event_dates": [e["date"] for e in i["event_dates"]],
                "source_type": i["source_type"],
                "tier": i["tier"],
                "video_id": i.get("video_id"),
                "channel_id": i.get("channel_id"),
                "channel_title": i.get("channel_title"),
                "summary": i.get("summary", "")[:300],
            }
            for i in sorted(items, key=lambda x: (x.get("published_date") or ""), reverse=True)
        ],
        "source_count": len(items),
        "independent_publishers": independent,
        "publishers": publishers,
        "scores": {
            "freshness": freshness,
            "importance": importance,
            "evidence_quality": evidence,
            "audience_relevance": audience,
            "documentary_potential": potential,
            "overall": overall,
        },
        "score_reasons": {
            "freshness": freshness_reason,
            "evidence_quality": "%d independent publisher(s), %d direct article link(s), %d major publisher(s)"
                                % (independent, len(direct_sources), major_count),
            "importance": "publisher strength, coverage count and significance terms",
            "audience_relevance": "category '%s' with %d notable entity term(s)" % (category, big_entities),
            "documentary_potential": "depth terms %s; %s" % (
                ", ".join(depth_hits[:6]) if depth_hits else "none",
                "penalised for rumour/live format" if (rumour_risk or trend_only) else "no rumour penalty",
            ),
        },
        "flags": flags,
        "duplicate_count": max(0, len(items) - 1),
        "merged_duplicate_urls": sorted({i["canonical_url"] for i in items}),
        "editorial_status": auto_status,
        "auto_status": auto_status,
        "status_history": [{"date": discovery_date, "status": auto_status, "by": "discovery_engine"}],
        "_representative_tokens": tokenize(rep["title"]),
    }
    return record


def suggests_rumour_title(title):
    t = normalise_text(title)
    markers = (
        "could be targeted", "could target", "weigh up", "weighing up", "linked with", "linked to",
        "eyeing", "eyed", "monitoring", "prepare bid", "prepare a bid", "considering", "talks over",
        "set for", "expected to", "may ", "might ", "could ", "interested in", "target", "gossip",
        "rumour", "rumor", "transfer news", "transfer centre live", "live!", "live:",
        "predicted xi", "player ratings", "quiz", "odds", "betting", "how to watch",
    )
    return any(m in t for m in markers)


def cluster_key(title, publishers):
    # Stable-ish key: the first four distinctive tokens plus the lead publisher.
    toks = tokenize(title)[:5]
    return " ".join(toks) + "|" + (sorted(publishers)[0] if publishers else "")


def _match_existing(record, existing_stories):
    """Find an existing backlog story for this cluster (dedupe across runs)."""
    rec_title_tokens = tokenize(record["title"])
    rec_urls = set(record.get("merged_duplicate_urls", []))
    best = None
    best_score = 0.0
    for story in existing_stories:
        old_urls = {r.get("url") for r in story.get("source_refs", [])}
        if rec_urls & old_urls:
            return story
        old_tokens = tokenize(story.get("title", ""))
        sim = max(jaccard(rec_title_tokens, old_tokens), overlap_coefficient(rec_title_tokens, old_tokens))
        shared = set(rec_title_tokens) & set(old_tokens)
        entity_shared = shared & {"arsenal", "madrid", "barcelona", "liverpool", "chelsea", "united",
                                  "city", "everton", "brighton", "newcastle", "premier", "champions"}
        if (sim >= 0.4 or _similar_titles(rec_title_tokens, old_tokens)) and (
            len(shared) >= 3 or entity_shared or sim >= 0.6
        ):
            if sim > best_score:
                best_score = sim
                best = story
    return best


def load_backlog(path=None):
    path = path or BACKLOG_PATH
    data = read_json(path)
    if not data or not isinstance(data.get("stories"), list):
        return {
            "schema_version": 2,
            "updated_at": None,
            "created_at": now_iso(),
            "stories": [],
        }
    return data


def update_backlog(clusters, path=None, discovery_date=None, log=None):
    """Score clusters, dedupe against the existing backlog and persist."""
    path = path or BACKLOG_PATH
    discovery_date = discovery_date or today_iso()
    backlog = load_backlog(path)
    existing = backlog["stories"]
    by_id = {s["story_id"]: s for s in existing}
    new_records = []

    for cluster in clusters:
        rec = _score_cluster(cluster, discovery_date)
        rec.pop("_representative_tokens", None)
        match = _match_existing(rec, existing)
        if match is not None:
            # Preserve identity, first discovery date and manual editorial status.
            old_id = match["story_id"]
            rec["story_id"] = old_id
            rec["discovery_date"] = match.get("discovery_date", discovery_date)
            rec["slug"] = match.get("slug", rec["slug"])
            old_status = match.get("editorial_status")
            if old_status and old_status not in ("new", "held", "shortlisted"):
                # A human-set status (researching/rejected/published) is kept.
                rec["editorial_status"] = old_status
                rec["status_history"] = match.get("status_history", [])
            elif old_status and old_status != rec["editorial_status"]:
                rec["status_history"] = (match.get("status_history") or []) + [
                    {"date": discovery_date, "status": rec["editorial_status"], "by": "discovery_engine"}
                ]
            else:
                rec["status_history"] = match.get("status_history") or rec["status_history"]
            if old_status and old_status not in ("new", "held", "shortlisted"):
                hist = rec.get("status_history") or []
                if not hist or hist[-1].get("status") != old_status:
                    hist = hist + [{"date": discovery_date, "status": old_status, "by": "editorial_manual"}]
                    rec["status_history"] = hist
            # Merge source refs from previous run, keeping unique URLs.
            merged = {r["url"]: r for r in match.get("source_refs", [])}
            for r in rec["source_refs"]:
                merged[r["url"]] = r
            rec["source_refs"] = sorted(
                merged.values(), key=lambda r: (r.get("published_date") or ""), reverse=True
            )
            rec["source_count"] = len(rec["source_refs"])
            publishers = sorted({r.get("publisher") for r in rec["source_refs"] if r.get("publisher")})
            rec["publishers"] = publishers
            rec["independent_publishers"] = len(publishers)
            # Keep earliest discovery event dates and add new ones.
            old_events = {(e.get("source_url"), e.get("date")): e for e in match.get("event_dates", [])}
            for e in rec["event_dates"]:
                old_events[(e.get("source_url"), e.get("date"))] = e
            rec["event_dates"] = list(old_events.values())
            day_events = sorted({e["date"] for e in rec["event_dates"] if e.get("precision") == "day"})
            rec["event_date"] = day_events[0] if day_events else None
            by_id[old_id] = rec
            if log:
                log("updated story %s (%s)" % (rec["title"][:55], old_id))
        else:
            rec["status_history"] = [{"date": discovery_date, "status": rec["editorial_status"], "by": "discovery_engine"}]
            existing.append(rec)
            by_id[rec["story_id"]] = rec
            if log:
                log("new story %s (%s)" % (rec["title"][:55], rec["story_id"]))
        new_records.append(rec)

    # Deduplicate within backlog: merge any two stories with identical id or similar titles.
    stories = []
    for s in existing:
        dup = None
        for kept in stories:
            if kept["story_id"] == s["story_id"] or _similar_titles(tokenize(kept["title"]), tokenize(s["title"])):
                if kept["story_id"] != s["story_id"]:
                    dup = kept
                    break
        if dup is not None:
            urls = {r["url"] for r in dup.get("source_refs", [])}
            for r in s.get("source_refs", []):
                if r["url"] not in urls:
                    dup.setdefault("source_refs", []).append(r)
            dup["duplicate_count"] = len(dup.get("source_refs", [])) - 1
            dup["merged_story_ids"] = sorted(set(dup.get("merged_story_ids", []) + [s["story_id"]]))
            dup["editorial_status"] = dup.get("editorial_status") or s.get("editorial_status")
        else:
            stories.append(s)

    stories.sort(key=lambda s: s.get("scores", {}).get("overall", 0), reverse=True)
    category_counts = Counter(s.get("category") for s in stories)
    status_counts = Counter(s.get("editorial_status") for s in stories)
    backlog = {
        "schema_version": 2,
        "updated_at": now_iso(),
        "discovery_date": discovery_date,
        "story_count": len(stories),
        "category_counts": dict(category_counts),
        "status_counts": dict(status_counts),
        "stories": stories,
    }
    write_json(path, backlog)
    return backlog, new_records


def _report_gaps(reports):
    gaps = []
    for report in reports or []:
        if report.get("status") == "ok":
            continue
        name = report.get("publisher") or report.get("feed") or report.get("query") or "unknown source"
        reason = report.get("error") or report.get("status") or "unavailable"
        gaps.append("Source unavailable: %s: %s." % (name, reason))
    return gaps


def discover(include_google=True, include_direct=True, include_youtube=True, google_queries=None, path=None, log=None):
    """Run a full discovery pass and update the persistent backlog."""
    items, reports = collect_candidates(
        include_google=include_google, include_direct=include_direct, include_youtube=include_youtube,
        google_queries=google_queries, log=log,
    )
    clusters = cluster_items(items)
    backlog, new_records = update_backlog(clusters, path=path, log=log)
    source_gaps = _report_gaps(reports)
    if log:
        log("candidates=%d clusters=%d backlog=%d gaps=%d" % (
            len(items), len(clusters), len(backlog["stories"]), len(source_gaps)))
    return {
        "candidates": len(items),
        "clusters": len(clusters),
        "fetch_reports": reports,
        "source_gaps": source_gaps,
        "new_or_updated": [
            {"story_id": r["story_id"], "title": r["title"], "category": r["category"],
             "scores": r["scores"], "editorial_status": r["editorial_status"], "flags": r["flags"]}
            for r in new_records
        ],
        "backlog": backlog,
    }
