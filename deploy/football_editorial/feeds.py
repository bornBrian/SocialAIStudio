"""Free source connectors: RSS/Atom feeds, Google News RSS, YouTube RSS metadata, article extraction, Wikipedia."""

import base64
import json
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import timedelta
from html.parser import HTMLParser

# Browser-like headers are used only for public article pages and Google's own
# public News link-resolution flow. No login, paywall or CAPTCHA bypass is used.
_PUBLIC_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept-Language": "en-GB,en;q=0.9",
}
_GOOGLE_CONSENT_COOKIE = "CONSENT=PENDING+987; SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiA_LyaBg"
GOOGLE_BATCH_URL = "https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je"

from .common import (
    USER_AGENT,
    fetch_text,
    normalise_text,
    parse_date,
    date_only,
    publisher_from_url,
    strip_html,
    slugify,
)

WEEKDAYS = {
    "monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3,
    "friday": 4, "saturday": 5, "sunday": 6,
}


def _public_google_url(payload):
    if not isinstance(payload, str):
        return None
    try:
        parsed = json.loads(payload)
    except Exception:
        match = re.search(r'https?://[^"\\]+', payload)
        parsed = None
        target = match.group(0) if match else None
    else:
        target = None
        if isinstance(parsed, list) and len(parsed) >= 2 and parsed[0] == "garturlres":
            target = parsed[1] if isinstance(parsed[1], str) else None
        elif isinstance(parsed, list):
            for item in parsed:
                if isinstance(item, str) and item.startswith(("http://", "https://")):
                    target = item
                    break
    if not target or not str(target).startswith(("http://", "https://")):
        return None
    host = urllib.parse.urlparse(str(target)).netloc.lower()
    if not host or "google." in host or host.endswith("news.google.com"):
        return None
    return str(target)


def resolve_google_news_url(url, timeout=12):
    """Resolve a public Google News RSS link to the original publisher URL.

    Uses the same public article-page signature/timestamp and batchexecute call
    that the Google News web page uses. Never invents a target, never bypasses a
    paywall, login or CAPTCHA. Returns `publisher_url` (or None), `url_resolution`
    and `resolution_method`.
    """
    if not url or "news.google.com" not in url:
        return {"publisher_url": url or None, "url_resolution": "direct",
                "resolution_method": "not_google_news"}
    headers = dict(_PUBLIC_BROWSER_HEADERS)
    headers["Cookie"] = _GOOGLE_CONSENT_COOKIE
    final_html = None
    # 1. Some links still redirect directly to the publisher.
    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final = resp.geturl()
            final_html = resp.read().decode("utf-8", "ignore")
        parsed = urllib.parse.urlparse(final)
        host = parsed.netloc.lower()
        if host and "news.google." not in host and "google.com" not in host:
            return {"publisher_url": final, "url_resolution": "resolved_from_google_news",
                    "resolution_method": "http_redirect"}
    except Exception:
        final_html = None
    # 2. Current Google News article page: read signature/timestamp/id and post
    #    the public batchexecute request that the page's own client sends.
    if final_html:
        sg = re.search(r'data-n-a-sg="([^"]+)"', final_html)
        ts = re.search(r'data-n-a-ts="([^"]+)"', final_html)
        aid = re.search(r'data-n-a-id="([^"]+)"', final_html)
        token = url.split("/articles/", 1)[1].split("?", 1)[0] if "/articles/" in url else ""
        article_id = aid.group(1) if aid else token
        if sg and ts and article_id:
            shell = [
                ["X", "X", ["X", "X"], None, None, 1, 1, "US:en", None, 1,
                 None, None, None, None, None, 0, 1],
                "X", "X", 1, [1, 1, 1], 1, 1, None, 0, 0, None, 0,
            ]
            inner = json.dumps(["garturlreq", shell, article_id, int(ts.group(1)), sg.group(1)])
            outer = [[["Fbv4je", inner, None, "generic"]]]
            body = urllib.parse.urlencode({"f.req": json.dumps(outer)}).encode("utf-8")
            post_headers = dict(headers)
            post_headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8"
            try:
                req = urllib.request.Request(GOOGLE_BATCH_URL, data=body, headers=post_headers)
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    response_text = resp.read().decode("utf-8", "ignore")
                if response_text.lstrip().startswith(")]}'"):
                    response_text = response_text.split("\n", 1)[-1]
                for line in response_text.splitlines():
                    line = line.strip()
                    if not line.startswith("["):
                        continue
                    try:
                        frame = json.loads(line)
                    except Exception:
                        continue
                    for row in frame if isinstance(frame, list) else []:
                        if isinstance(row, list) and len(row) >= 3 and row[0] == "wrb.fr" and row[1] == "Fbv4je":
                            target = _public_google_url(row[2])
                            if target:
                                return {"publisher_url": target,
                                        "url_resolution": "resolved_from_google_news",
                                        "resolution_method": "google_batchexecute"}
            except Exception:
                pass
    # 3. Legacy Google News links can embed the target URL in base64.
    try:
        token = url.split("/articles/", 1)[1].split("?", 1)[0]
        pad = token + "=" * ((4 - len(token) % 4) % 4)
        raw = base64.urlsafe_b64decode(pad)
        m = re.search(rb"https?://[^\x00-\x20\x7f]+?[\w/#=&%.-]", raw)
        if m:
            target = m.group(0).decode("utf-8", "ignore")
            host = urllib.parse.urlparse(target).netloc.lower()
            if host and "google." not in host:
                return {"publisher_url": target, "url_resolution": "resolved_from_google_news",
                        "resolution_method": "legacy_base64"}
    except Exception:
        pass
    return {"publisher_url": None, "url_resolution": "unresolved_headline_aggregator",
            "resolution_method": "unresolved"}


def relative_event_dates(text, published_date):
    """Resolve explicit relative weekday references (e.g. 'on Wednesday').

    Resolution happens only when the text names a weekday and the publication
    date is known. It picks the most recent matching weekday on or before the
    publication date (within 6 days). Publication date alone is never used to
    invent an event date.
    """
    found = []
    if not text:
        return found
    pub = parse_date(published_date) if published_date else None
    if not pub:
        return found
    seen = set()
    for m in re.finditer(r"\bon\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b", text, flags=re.I):
        weekday = WEEKDAYS[m.group(1).lower()]
        delta = (pub.weekday() - weekday) % 7
        event = (pub - timedelta(days=delta)).strftime("%Y-%m-%d")
        key = (m.group(1).title(), event)
        if key in seen:
            continue
        seen.add(key)
        found.append({
            "date": event,
            "precision": "day",
            "basis": "relative_weekday_resolved_from_publication_date",
            "relative_text": m.group(0),
            "resolved_from_publication_date": pub.strftime("%Y-%m-%d"),
            "days_before_publication": delta,
        })
    return found

DIRECT_FEEDS = [
    {"id": "guardian_football", "publisher": "The Guardian", "tier": "major_news",
     "url": "https://www.theguardian.com/football/rss", "seed": "players"},
    {"id": "guardian_sport", "publisher": "The Guardian", "tier": "major_news",
     "url": "https://www.theguardian.com/sport/rss", "seed": "wider_game"},
    {"id": "bbc_football", "publisher": "BBC Sport", "tier": "major_news",
     "url": "https://feeds.bbci.co.uk/sport/football/rss.xml", "seed": "clubs"},
    {"id": "sky_football", "publisher": "Sky Sports", "tier": "major_news",
     "url": "https://www.skysports.com/rss/12040", "seed": "competitions"},
    {"id": "espn_soccer", "publisher": "ESPN", "tier": "major_news",
     "url": "https://www.espn.com/espn/rss/soccer/news", "seed": "players"},
]

# General discovery queries. None names a specific person or club.
# Public YouTube channel RSS feeds. These need no API key and return recent upload
# metadata only (no transcript, captions or video/audio download). Channel IDs
# are the canonical IDs returned by the public channel pages and RSS feeds.
YOUTUBE_CHANNELS = [
    {"id": "tifo_football", "publisher": "Tifo Football by The Athletic", "channel_id": "UCGYYNGmyhZ_kwBF_lqqXdAQ", "url": "https://www.youtube.com/@TifoFootball", "seed": "tactics"},
    {"id": "fifa", "publisher": "FIFA", "channel_id": "UCpcTrCXblq78GZrTUTLWeBw", "url": "https://www.youtube.com/@FIFA", "seed": "competitions"},
    {"id": "uefa", "publisher": "UEFA", "channel_id": "UCyGa1YEx9ST66rYrJTGIKOw", "url": "https://www.youtube.com/@UEFA", "seed": "competitions"},
    {"id": "premier_league", "publisher": "Premier League", "channel_id": "UCG5qGWdu8nIRZqJ_GgDwQ-w", "url": "https://www.youtube.com/@premierleague", "seed": "competitions"},
    {"id": "arsenal", "publisher": "Arsenal", "channel_id": "UCpryVRk_VDudG8SHXgWcG0w", "url": "https://www.youtube.com/@Arsenal", "seed": "clubs"},
    {"id": "manchester_united", "publisher": "Manchester United", "channel_id": "UC6yW44UGJJBvYTlfC7CRg2Q", "url": "https://www.youtube.com/@ManUtd", "seed": "clubs"},
    {"id": "chelsea", "publisher": "Chelsea Football Club", "channel_id": "UCU2PacFf99vhb3hNiYDmxww", "url": "https://www.youtube.com/@ChelseaFC", "seed": "clubs"},
    {"id": "liverpool", "publisher": "Liverpool FC", "channel_id": "UC9LQwHZoucFT94I2h6JOcjw", "url": "https://www.youtube.com/@LiverpoolFC", "seed": "clubs"},
    {"id": "real_madrid", "publisher": "Real Madrid", "channel_id": "UCWV3obpZVGgJ3j9FVhEjF2Q", "url": "https://www.youtube.com/@realmadrid", "seed": "clubs"},
    {"id": "fc_barcelona", "publisher": "FC Barcelona", "channel_id": "UC14UlmYlSNiQCBe9Eookf_A", "url": "https://www.youtube.com/@FCBarcelona", "seed": "clubs"},
]

GOOGLE_NEWS_QUERIES = [
    {"query": "football transfer news", "seed": "transfers"},
    {"query": "Premier League", "seed": "competitions"},
    {"query": "Champions League", "seed": "competitions"},
    {"query": "La Liga", "seed": "competitions"},
    {"query": "football finance", "seed": "business"},
    {"query": "women's football", "seed": "womens_football"},
    {"query": "football tactics", "seed": "tactics"},
    {"query": "football stadium", "seed": "supporter_culture"},
    {"query": "football ownership", "seed": "business"},
    {"query": "football history archive", "seed": "history"},
    {"query": "football rivalry derby", "seed": "rivalries"},
    {"query": "USL soccer", "seed": "clubs"},
]

OFFICIAL_DOMAINS = (
    "realmadrid.com", "uefa.com", "fifa.com", "premierleague.com", "thefa.com",
    "laliga.com", "bundesliga.com", "legaseriea.it", "ligue1.com", "mlssoccer.com",
    "uslchampionship.com", "uslsoccer.com", "gov.uk", "efl.com", "football-league.co.uk",
    "charltonafc.com", "cafc.co.uk", "chelseafc.com", "arsenal.com", "manutd.com",
    "liverpoolfc.com", "tottenhamhotspur.com", "mancity.com", "mcfc.co.uk",
    "nationalfootballmuseum.com", "bl.uk", "britishnewspaperarchive.co.uk",
)
# Public historical/fan reference sites. They are leads only, not automatic proof.
HISTORICAL_REFERENCE_DOMAINS = (
    "bexley.gov.uk", "theyflysohigh.co.uk", "11v11.com", "englandfootballonline.com",
    "hattersheritage.co.uk", "londonremembers.com", "southshieldsfc.co.uk",
    "vintagefootballers.com", "spartacus-educational.com", "soccerbase.com",
    "barryhugmansfootballers.com", "worldfootball.net",
)


def is_historical_domain(url):
    domain = urllib.parse.urlparse(url or "").netloc.lower().replace("www.", "")
    return any(domain == d or domain.endswith("." + d)
               for d in tuple(OFFICIAL_DOMAINS) + tuple(HISTORICAL_REFERENCE_DOMAINS))
MAJOR_NEWS_DOMAINS = (
    "bbc.co.uk", "bbc.com", "theguardian.com", "skysports.com", "espn.com",
    "nytimes.com", "apnews.com", "reuters.com", "theathletic.com", "independent.co.uk",
    "telegraph.co.uk", "thetimes.com", "cbssports.com", "marca.com", "as.com",
)


class _ArticleParser(HTMLParser):
    """Collect paragraph text and meta tags from an article page."""

    SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "footer", "header", "form"}

    def __init__(self):
        super().__init__()
        self.paragraphs = []
        self.meta = {}
        self.title = ""
        self._in_p = 0
        self._skip = 0
        self._cur = []
        self._in_title = False
        self._title_buf = []
        self.canonical = ""

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attrs_d = {k.lower(): (v or "") for k, v in attrs}
        if tag in self.SKIP_TAGS:
            self._skip += 1
        if tag == "link" and "canonical" in attrs_d.get("rel", "").lower().split():
            if attrs_d.get("href"):
                self.canonical = attrs_d["href"]
        if tag == "meta":
            name = (attrs_d.get("property") or attrs_d.get("name") or "").lower()
            if name and attrs_d.get("content"):
                self.meta[name] = attrs_d["content"]
        if tag == "title":
            self._in_title = True
        if tag == "p":
            self._in_p += 1

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.SKIP_TAGS and self._skip:
            self._skip -= 1
        if tag == "p" and self._in_p:
            self._in_p -= 1
            text = " ".join("".join(self._cur).split())
            self._cur = []
            if len(text) >= 60:
                self.paragraphs.append(text)
        if tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._skip:
            return
        if self._in_p:
            self._cur.append(data)
        if self._in_title:
            self._title_buf.append(data)


def parse_feed(xml_text, feed_meta):
    """Parse RSS 2.0 or Atom into normalised items."""
    root = ET.fromstring(xml_text)
    items = []
    ns = {"atom": "http://www.w3.org/2005/Atom", "dc": "http://purl.org/dc/elements/1.1/"}
    rss_items = root.findall(".//item")
    if rss_items:
        for it in rss_items:
            title = strip_html(it.findtext("title", ""))
            link = (it.findtext("link", "") or "").strip()
            pub = it.findtext("pubDate", "") or it.findtext("dc:date", "")
            if not pub:
                dc = it.find("{http://purl.org/dc/elements/1.1/}date")
                pub = dc.text if dc is not None else ""
            summary = strip_html(it.findtext("description", ""))
            author = (it.findtext("author", "") or "").strip()
            source = it.findtext("source", "") or ""
            if not title or not link:
                continue
            items.append({
                "title": title,
                "url": link,
                "published_date": date_only(pub),
                "published_raw": (pub or "").strip(),
                "summary": summary[:600],
                "author": author or None,
                "feed_publisher": source or feed_meta.get("publisher") or publisher_from_url(link),
                "feed_id": feed_meta.get("id"),
                "feed_seed": feed_meta.get("seed"),
                "source_type": "rss_headline",
            })
    else:
        entries = root.findall("atom:entry", ns)
        for e in entries:
            title = strip_html(e.findtext("atom:title", "", ns))
            link_el = e.find("atom:link", ns)
            link = link_el.get("href") if link_el is not None else ""
            pub = e.findtext("atom:published", "", ns) or e.findtext("atom:updated", "", ns)
            summary = strip_html(e.findtext("atom:summary", "", ns) or e.findtext("atom:content", "", ns))
            if not title or not link:
                continue
            items.append({
                "title": title, "url": link, "published_date": date_only(pub),
                "published_raw": pub, "summary": summary[:600], "author": None,
                "feed_publisher": feed_meta.get("publisher") or publisher_from_url(link),
                "feed_id": feed_meta.get("id"), "feed_seed": feed_meta.get("seed"),
                "source_type": "rss_headline",
            })
    return items


def fetch_direct_feed(feed_meta, timeout=25):
    xml_text, status, error = fetch_text(feed_meta["url"], timeout=timeout, retries=3)
    if xml_text is None:
        return [], {"feed": feed_meta["id"], "status": "error", "error": error}
    try:
        items = parse_feed(xml_text, feed_meta)
        return items, {"feed": feed_meta["id"], "status": "ok", "items": len(items)}
    except Exception as e:
        return [], {"feed": feed_meta["id"], "status": "error", "error": "parse: %s" % e}


def parse_youtube_timestamps(description):
    """Extract timestamp-like chapter lines from a public video description.

    Only lines already present in the description are returned. No timestamp
    is inferred or invented.
    """
    out = []
    seen = set()
    for raw in str(description or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        m = re.match(r"^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-\u2013\u2014|:]?\s*(.+)$", line)
        if not m:
            continue
        stamp, label = m.group(1), " ".join(m.group(2).split())[:160]
        if not label or (stamp, label) in seen:
            continue
        seen.add((stamp, label))
        out.append({"timestamp": stamp, "label": label})
        if len(out) >= 20:
            break
    return out


def parse_youtube_feed(xml_text, channel_meta, max_items=15):
    """Parse a public YouTube channel Atom feed into metadata-only items."""
    root = ET.fromstring(xml_text)
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "yt": "http://www.youtube.com/xml/schemas/2015",
        "media": "http://search.yahoo.com/mrss/",
    }
    channel_title = strip_html(root.findtext("atom:title", "", ns) or "") or channel_meta.get("publisher") or channel_meta.get("channel_id")
    channel_id = channel_meta.get("channel_id") or root.findtext("yt:channelId", "", ns) or ""
    items = []
    for entry in root.findall("atom:entry", ns)[:max_items]:
        video_id = (entry.findtext("yt:videoId", "", ns) or "").strip()
        title = strip_html(entry.findtext("atom:title", "", ns) or "")
        link_el = entry.find("atom:link", ns)
        url = (link_el.get("href") if link_el is not None else "") or ""
        if not url and video_id:
            url = "https://www.youtube.com/watch?v=%s" % video_id
        if not title or not url:
            continue
        published = entry.findtext("atom:published", "", ns) or entry.findtext("atom:updated", "", ns) or ""
        desc_el = entry.find("media:group/media:description", ns)
        raw_description = (desc_el.text if desc_el is not None else "") or ""
        description = "\n".join(
            strip_html(line) for line in raw_description.splitlines() if strip_html(line)
        )
        author = strip_html(entry.findtext("atom:author/atom:name", "", ns) or "") or channel_title
        items.append({
            "title": title,
            "url": url,
            "published_date": date_only(published),
            "published_raw": published,
            "summary": description[:600],
            "description": description,
            "author": author,
            "feed_publisher": channel_title,
            "channel_id": channel_id,
            "channel_title": channel_title,
            "video_id": video_id,
            "timestamps": parse_youtube_timestamps(description),
            "feed_id": "youtube_" + (channel_meta.get("id") or slugify(channel_title)),
            "feed_seed": channel_meta.get("seed"),
            "source_type": "youtube_video",
        })
    return items


def fetch_youtube_channel_feed(channel_meta, max_items=15, timeout=20):
    """Fetch one public YouTube channel RSS feed. Never downloads video or captions."""
    url = "https://www.youtube.com/feeds/videos.xml?channel_id=%s" % channel_meta["channel_id"]
    xml_text, status, error = fetch_text(url, timeout=timeout, retries=2)
    base = {
        "feed": channel_meta.get("id"),
        "publisher": channel_meta.get("publisher"),
        "channel_id": channel_meta.get("channel_id"),
        "url": url,
        "source_type": "youtube_channel_rss",
    }
    if xml_text is None:
        return [], dict(base, status="error", error=error or "fetch failed", items=0)
    try:
        items = parse_youtube_feed(xml_text, channel_meta, max_items=max_items)
    except Exception as e:
        return [], dict(base, status="error", error="parse: %s" % e, items=0)
    if not items:
        return [], dict(base, status="empty", error="feed returned no video entries", items=0)
    return items, dict(base, status="ok", items=len(items))


def youtube_report_gaps(reports):
    """Turn inaccessible or empty YouTube channel reports into explicit gaps."""
    gaps = []
    for report in reports or []:
        if report.get("status") == "ok":
            continue
        name = report.get("publisher") or report.get("feed") or "unknown channel"
        reason = report.get("error") or report.get("status") or "unavailable"
        gaps.append("YouTube channel RSS unavailable for %s (%s): %s." % (name, report.get("channel_id") or "no channel id", reason))
    return gaps


def fetch_youtube_feeds(channels=None, max_items=15, log=None):
    """Fetch all configured public YouTube channel feeds and return items, reports, gaps."""
    items = []
    reports = []
    for channel_meta in (channels if channels is not None else YOUTUBE_CHANNELS):
        raw_items, report = fetch_youtube_channel_feed(channel_meta, max_items=max_items)
        reports.append(report)
        items.extend(raw_items)
        if log:
            log("youtube %-20s %s (%s)" % (channel_meta.get("id"), report.get("status"), report.get("items", 0)))
    return items, reports, youtube_report_gaps(reports)


def fetch_google_news(query, max_items=60, timeout=25):
    url = (
        "https://news.google.com/rss/search?q="
        + urllib.parse.quote_plus(query)
        + "&hl=en-GB&gl=GB&ceid=GB:en"
    )
    xml_text, status, error = fetch_text(url, timeout=timeout, retries=3)
    if xml_text is None:
        return [], {"query": query, "status": "error", "error": error}
    try:
        root = ET.fromstring(xml_text)
    except Exception as e:
        return [], {"query": query, "status": "error", "error": "parse: %s" % e}
    items = []
    for it in root.findall(".//item")[:max_items]:
        title = strip_html(it.findtext("title", ""))
        link = it.findtext("link", "")
        pub = it.findtext("pubDate", "")
        source = it.findtext("source", "")
        desc = strip_html(it.findtext("description", ""))
        if not title or not link:
            continue
        source_el = it.find("source")
        items.append({
            "title": title,
            "url": link,
            "discovery_url": link,
            "published_date": date_only(pub),
            "published_raw": pub,
            "summary": desc[:400],
            "author": None,
            "feed_publisher": source or publisher_from_url(link),
            "feed_publisher_url": (source_el.get("url") if source_el is not None else None),
            "feed_id": "google_news",
            "feed_seed": None,
            "source_type": "google_news_headline",
            "google_news": True,
        })
    return items, {"query": query, "status": "ok", "items": len(items)}


def extract_article(url, timeout=25):
    """Fetch a news article and return title, author, date, paragraphs."""
    html_text, status, error = fetch_text(url, timeout=timeout, retries=2)
    if html_text is None:
        return {"url": url, "ok": False, "error": error}
    parser = _ArticleParser()
    try:
        parser.feed(html_text)
    except Exception:
        pass
    title = strip_html(parser.meta.get("og:title") or parser.meta.get("twitter:title") or "")
    if not title:
        title = " ".join("".join(parser._title_buf).split())
    published = (
        parser.meta.get("article:published_time")
        or parser.meta.get("datepublished")
        or parser.meta.get("date")
        or parser.meta.get("pubdate")
        or parser.meta.get("og:article:published_time")
        or ""
    )
    if not published:
        m = re.search(r'"datePublished"\s*:\s*"([^"]+)"', html_text)
        if m:
            published = m.group(1)
    if not published:
        # Many publishers put the publication date in the URL path.
        month_map = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
                     "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12}
        m = re.search(r"/((?:19|20)\d{2})/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/(\d{1,2})(?:/|$)", url, flags=re.I)
        if m:
            published = "%s-%02d-%02d" % (m.group(1), month_map[m.group(2).lower()], int(m.group(3)))
        else:
            m = re.search(r"/((?:19|20)\d{2})/(\d{2})/(\d{2})(?:/|$)", url)
            if m:
                published = "%s-%s-%s" % (m.group(1), m.group(2), m.group(3))
    author = (
        parser.meta.get("author")
        or parser.meta.get("article:author")
        or parser.meta.get("parsely-author")
        or ""
    )
    if not author:
        m = re.search(r'"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"', html_text)
        if m:
            author = m.group(1)
    paragraphs = parser.paragraphs
    # Remove cookie/consent boilerplate paragraphs.
    clean = []
    seen = set()
    for p in paragraphs:
        low = p.lower()
        if any(k in low for k in ("cookies", "subscribe to", "sign up to", "newsletter", "your browser")):
            if len(p) < 200:
                continue
        if p not in seen:
            seen.add(p)
            clean.append(p)
    canonical_url = parser.canonical or parser.meta.get("og:url") or url
    return {
        "url": url,
        "canonical_url": canonical_url,
        "ok": bool(clean),
        "error": None if clean else "no article paragraphs found",
        "title": title,
        "author": strip_html(author) or None,
        "published_date": date_only(published),
        "published_raw": published,
        "paragraphs": clean,
        "word_count": sum(len(p.split()) for p in clean),
    }


def _wiki_api(params, timeout=25):
    url = "https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode(params)
    text, status, error = fetch_text(url, timeout=timeout, retries=3)
    if text is None:
        return None, error
    try:
        return json.loads(text), None
    except Exception as e:
        return None, "json parse: %s" % e


def wikipedia_search(query, limit=3):
    data, error = _wiki_api({
        "action": "query", "format": "json", "list": "search",
        "srsearch": query, "srlimit": limit,
    })
    if not data:
        return [], error
    return [r["title"] for r in data.get("query", {}).get("search", [])], None


def wikipedia_page(title, timeout=25):
    """Return page extract, URL, revision date and licence for a Wikipedia title."""
    data, error = _wiki_api({
        "action": "query", "format": "json", "titles": title,
        "prop": "extracts|info|revisions", "inprop": "url", "explaintext": "1",
        "exsectionformat": "plain", "rvprop": "timestamp", "rvslots": "main",
        "redirects": "1",
    }, timeout=timeout)
    if not data:
        return None
    pages = data.get("query", {}).get("pages", {})
    for _, page in pages.items():
        if "missing" in page:
            return {"title": title, "missing": True, "error": error or "page missing"}
        revisions = page.get("revisions") or [{}]
        return {
            "title": page.get("title", title),
            "extract": page.get("extract", ""),
            "url": page.get("fullurl", ""),
            "revision_timestamp": revisions[0].get("timestamp"),
            "licence": "CC BY-SA 4.0",
            "missing": False,
        }
    return {"title": title, "missing": True, "error": "page missing"}


def wikipedia_extlinks(title, limit=100):
    data, error = _wiki_api({
        "action": "query", "format": "json", "titles": title,
        "prop": "extlinks", "ellimit": limit, "redirects": "1",
    })
    if not data:
        return [], error
    links = []
    for _, page in data.get("query", {}).get("pages", {}).items():
        for e in page.get("extlinks", []):
            url = e.get("*", "")
            if url:
                links.append(url.replace("https://web.archive.org/web/", "https://web.archive.org/") )
    # de-duplicate
    seen, out = set(), []
    for url in links:
        if url not in seen:
            seen.add(url)
            out.append(url)
    return out, None


def classify_source_tier(url):
    """Map a URL to a source tier.

    primary_official: club, league, federation, government or court record.
    major_news: established news publisher.
    encyclopedia: Wikipedia (background only; never auto-verifies).
    headline_aggregator: Google News RSS redirect.
    other: any other publisher.
    """
    url_l = (url or "").lower()
    if "news.google.com" in url_l:
        return "headline_aggregator"
    if "wikipedia.org" in url_l:
        return "encyclopedia"
    domain = urllib.parse.urlparse(url_l).netloc.replace("www.", "")
    if domain in ("youtube.com", "youtu.be") or domain.endswith(".youtube.com"):
        return "video_reference"
    if any(domain == d or domain.endswith("." + d) for d in OFFICIAL_DOMAINS):
        return "primary_official"
    if any(domain == d or domain.endswith("." + d) for d in MAJOR_NEWS_DOMAINS):
        return "major_news"
    return "other"


def canonical_url(url):
    """Normalise a URL for duplicate detection (drop tracking params)."""
    try:
        p = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qsl(p.query)
        kept = [(k, v) for k, v in query if not k.lower().startswith(("utm_", "at_", "fbclid", "gclid"))]
        return urllib.parse.urlunparse((p.scheme, p.netloc.lower().replace("www.", ""),
                                        p.path.rstrip("/"), "", urllib.parse.urlencode(kept), ""))
    except Exception:
        return url
