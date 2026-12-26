"""Shared helpers for the FootbaPlays editorial engine (stdlib only)."""

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
EDITORIAL_DIR = PROJECT_ROOT / "data" / "football" / "editorial"
BACKLOG_PATH = EDITORIAL_DIR / "backlog.json"

# Full fetched article text is temporary working data. It is kept outside the
# repository and cleaned up automatically.
QUOTE_WORD_LIMIT = 25
WORK_DIR = Path(
    os.environ.get("FOOTBALL_EDITORIAL_WORK_DIR")
    or (Path(tempfile.gettempdir()) / "footbaplays-editorial-work")
)
WORK_TTL_HOURS = float(os.environ.get("FOOTBALL_EDITORIAL_WORK_TTL_HOURS", "72"))


def work_story_dir(slug):
    path = WORK_DIR / str(slug)
    path.mkdir(parents=True, exist_ok=True)
    return path


def work_file(slug, name):
    return work_story_dir(slug) / name


def cleanup_work_cache(max_age_hours=None):
    """Delete temporary work files older than the TTL. Returns number removed."""
    ttl = WORK_TTL_HOURS if max_age_hours is None else float(max_age_hours)
    if not WORK_DIR.exists():
        return 0
    cutoff = time.time() - ttl * 3600.0
    removed = 0
    for child in WORK_DIR.iterdir():
        try:
            if child.stat().st_mtime < cutoff:
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
                removed += 1
        except Exception:
            continue
    return removed

USER_AGENT = (
    "FootbaPlaysEditorial/2.0 (football documentary research; "
    "https://github.com/bornBrian/SocialAIStudio)"
)

CATEGORIES = [
    "players",
    "clubs",
    "managers",
    "tactics",
    "business",
    "transfers",
    "competitions",
    "history",
    "rivalries",
    "supporter_culture",
    "womens_football",
    "wider_game",
]


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def today_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def parse_date(value):
    """Parse RFC 822, ISO 8601 or common date strings into a UTC datetime."""
    if not value:
        return None
    value = str(value).strip()
    try:
        dt = parsedate_to_datetime(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        pass
    cleaned = value.replace("Z", "+00:00")
    if re.match(r"^\d{4}-\d{2}-\d{2}[T ]", cleaned):
        try:
            dt = datetime.fromisoformat(cleaned)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except Exception:
            pass
    for fmt in (
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d",
        "%d %B %Y",
        "%d %b %Y",
        "%B %d, %Y",
    ):
        try:
            dt = datetime.strptime(cleaned, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except Exception:
            continue
    return None


def date_only(value):
    dt = parse_date(value) if isinstance(value, str) else value
    if dt is None:
        return None
    return dt.strftime("%Y-%m-%d")


def days_between(older_iso, newer_iso=None):
    older = parse_date(older_iso)
    newer = parse_date(newer_iso) if newer_iso else datetime.now(timezone.utc)
    if not older or not newer:
        return None
    return max(0.0, (newer - older).total_seconds() / 86400.0)


def slugify(value):
    value = unicodedata.normalize("NFKD", str(value))
    value = value.encode("ascii", "ignore").decode("ascii")
    value = re.sub(r"[^a-zA-Z0-9]+", "-", value).strip("-").lower()
    return value[:80] or "story"


def sha1_short(value, length=12):
    return hashlib.sha1(str(value).encode("utf-8")).hexdigest()[:length]


def read_json(path, default=None):
    path = Path(path)
    if not path.exists():
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return path


def write_text(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def fetch_bytes(url, timeout=25, retries=3, headers=None, backoff=1.5):
    """GET a URL with retries and backoff. Returns (bytes, status, error)."""
    hdrs = {"User-Agent": USER_AGENT, "Accept-Language": "en-GB,en;q=0.9"}
    if headers:
        hdrs.update(headers)
    last_error = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read(), getattr(resp, "status", 200), None
        except urllib.error.HTTPError as e:
            last_error = "HTTP %s" % e.code
            if e.code == 429:
                retry_after = e.headers.get("Retry-After") if e.headers else None
                wait = float(retry_after) if retry_after and retry_after.isdigit() else backoff * (attempt + 1)
                time.sleep(min(wait, 8))
                continue
            if 500 <= e.code < 600:
                time.sleep(backoff * (attempt + 1))
                continue
            break
        except Exception as e:  # network error / timeout
            last_error = "%s" % e
            time.sleep(backoff * (attempt + 1))
    return None, None, last_error or "fetch failed"


def fetch_text(url, timeout=25, retries=3, headers=None):
    data, status, error = fetch_bytes(url, timeout=timeout, retries=retries, headers=headers)
    if data is None:
        return None, status, error
    return data.decode("utf-8", "ignore"), status, None


def strip_html(value):
    if not value:
        return ""
    value = re.sub(r"<script.*?</script>", " ", value, flags=re.S | re.I)
    value = re.sub(r"<style.*?</style>", " ", value, flags=re.S | re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    value = (
        value.replace("&amp;", "&")
        .replace("&nbsp;", " ")
        .replace("&#39;", "'")
        .replace("&quot;", '"')
        .replace("&pound;", "\u00a3")
        .replace("&euro;", "\u20ac")
    )
    return " ".join(value.split())


def normalise_text(value):
    value = unicodedata.normalize("NFKD", str(value or ""))
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return value.lower()


STOPWORDS = set(
    """a an and are as at be been being but by can could did do does for from had has have he her his how in into is it its
    may more most new not of on one or our out over said say says she should so some than that the their them then there
    these they this those to two up was we were what when where which who why will with would you your about after all
    also amid among against before between during first last just like make made many much no off only other own per
    says such through under very via while year years football club team fc""".split()
)

TOKEN_RE = re.compile(r"[a-z0-9\u00a3\u20ac$%]+")


def tokenize(value):
    toks = TOKEN_RE.findall(normalise_text(value))
    return [t for t in toks if len(t) > 1 and t not in STOPWORDS]


def stem(token):
    """Very small stemmer for matching inflected words in evidence checks."""
    t = str(token or "").lower()
    for suffix, repl in (("ations", ""), ("ation", ""), ("ments", ""), ("ment", ""),
                         ("ingly", ""), ("edly", ""), ("ing", ""), ("ies", "y"),
                         ("ied", "y"), ("ed", ""), ("es", ""), ("s", "")):
        if len(t) > len(suffix) + 3 and t.endswith(suffix):
            return t[: -len(suffix)] + repl
    return t


def stem_tokens(tokens):
    return {stem(t) for t in tokens if t}


def jaccard(a, b):
    sa, sb = set(a), set(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


def overlap_coefficient(a, b):
    sa, sb = set(a), set(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(min(len(sa), len(sb)))


NUMBER_RE = re.compile(
    r"(?<![\w.])(?:\u00a3|\u20ac|\$)?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|bn|m|k|%)|\b)?",
    re.I,
)


CARDINAL_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13,
    "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18,
    "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90, "hundred": 100,
    "thousand": 1000, "million": 1000000, "billion": 1000000000,
}
ORDINAL_WORDS = {
    "first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5, "sixth": 6,
    "seventh": 7, "eighth": 8, "ninth": 9, "tenth": 10, "eleventh": 11,
    "twelfth": 12, "thirteenth": 13, "fourteenth": 14, "fifteenth": 15,
    "sixteenth": 16, "seventeenth": 17, "eighteenth": 18, "nineteenth": 19,
    "twentieth": 20, "thirtieth": 30, "fortieth": 40, "fiftieth": 50,
    "sixtieth": 60, "seventieth": 70, "eightieth": 80, "ninetieth": 90,
    "hundredth": 100, "thousandth": 1000, "millionth": 1000000,
}
NUMBER_WORD_RE = re.compile(r"\b([a-z]+)(?:[\s-]([a-z]+))?\b", re.I)


def extract_numbers(value):
    """Return numeric values found in text, including written-out numbers.

    Digits and number words are normalised to the same values, so "14th" and
    "fourteenth" both produce 14.0, and "third" / "seventh" / "five" are
    treated as numbers during grounding and corroboration.
    """
    text = str(value or "")
    out = []
    for raw in NUMBER_RE.findall(text):
        m = re.search(r"\d[\d,]*(?:\.\d+)?", raw)
        if not m:
            continue
        num = m.group(0).replace(",", "")
        try:
            val = float(num)
        except Exception:
            continue
        low_raw = raw.lower()
        if "billion" in low_raw:
            val *= 1000000000.0
        elif "million" in low_raw:
            val *= 1000000.0
        elif "thousand" in low_raw:
            val *= 1000.0
        elif re.search(r"\b\d[\d,]*(?:\.\d+)?\s*k\b", low_raw):
            val *= 1000.0
        if val not in out:
            out.append(val)
    words = NUMBER_WORD_RE.findall(text)
    i = 0
    while i < len(words):
        w1, w2 = words[i][0].lower(), (words[i][1] or "").lower()
        val = None
        used = 1
        if w1 in CARDINAL_WORDS and w2 in CARDINAL_WORDS and 1 <= CARDINAL_WORDS[w2] <= 9 \
                and CARDINAL_WORDS[w1] >= 20 and CARDINAL_WORDS[w1] % 10 == 0:
            val = CARDINAL_WORDS[w1] + CARDINAL_WORDS[w2]
            used = 2
        elif w1 in ORDINAL_WORDS and w2 in ORDINAL_WORDS and 1 <= ORDINAL_WORDS[w2] <= 9 \
                and ORDINAL_WORDS[w1] >= 20 and ORDINAL_WORDS[w1] % 10 == 0:
            val = ORDINAL_WORDS[w1] + ORDINAL_WORDS[w2]
            used = 2
        elif w1 in CARDINAL_WORDS:
            # Magnitude words are multipliers, not standalone quantities; emitting
            # them on their own (e.g. the "million" in "10 million pounds") creates
            # false shared numbers that mask real contradictions.
            if w1 in ("million", "billion", "thousand", "hundred"):
                val = None
            else:
                val = CARDINAL_WORDS[w1]
        elif w1 in ORDINAL_WORDS:
            val = ORDINAL_WORDS[w1]
        if val is not None:
            mag = 1.0
            if i + used < len(words):
                nxt = words[i + used][0].lower()
                if nxt in ("million", "billion", "thousand", "hundred"):
                    mag = float(CARDINAL_WORDS.get(nxt, 1))
                    used += 1
            val = float(val) * mag
            if val not in out:
                out.append(val)
        i += used
    return out


def split_sentences(text):
    """Split prose into sentences without a heavy NLP dependency."""
    text = " ".join(str(text or "").split())
    if not text:
        return []
    # Protect common abbreviations, months, initials and dotted acronyms.
    protected = re.sub(
        r"\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|No|Co|Inc|Ltd|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|etc|Fig|Vol)\.",
        r"\1<DOT>", text,
    )
    protected = re.sub(r"\b([A-Z])\.([A-Z])\.", r"\1<DOT>\2<DOT>", protected)
    protected = re.sub(r"\b([A-Z])\.", r"\1<DOT>", protected)
    protected = re.sub(r"(\d)\.(\d)", r"\1<DOT>\2", protected)
    parts = re.split(
        r"(?:(?<=[.!?])\s+|(?<=[.!?]\))\s+)(?=[\"'\u201c\u2018A-Z0-9\u00a3\u20ac$(])",
        protected,
    )
    out = []
    for p in parts:
        p = p.replace("<DOT>", ".").strip()
        if p:
            out.append(p)
    return out


LANG_OPINION = (
    "should", "must", "i think", "we think", "believes", "arguably", "in my view", "opinion",
    "column", "verdict", "deserves", "deserve", "needs to", "ought", "likely", "unlikely",
    "perhaps", "maybe", "expects", "predicts", "would be", "could be", "might be", "should be",
)
LANG_ALLEGATION = (
    "alleged", "allegedly", "accused", "accuses", "charged", "investigation", "investigating",
    "probe", "lawsuit", "sued", "denied", "denies", "reportedly", "according to sources",
    "sources said", "unconfirmed", "rumour", "rumor",
)
LANG_RUMOUR = (
    "rumour", "rumor", "gossip", "could", "might", "may be", "weigh up", "weighing up",
    "linked", "eyeing", "eyed", "monitoring", "prepare bid", "prepare a bid", "considering",
    "talks over", "set for", "expected to", "interested in", "target", "ready to", "mulling",
    "stance", "alert", "loan exit", "free exit", "exit", "decision on", "plotting", "planning",
    "likely to", "set to", "approach",
)


CATEGORY_KEYWORDS = {
    "womens_football": [("women's football", 4), ("womens football", 4), ("wsl", 3), ("uwcl", 3),
                         ("women", 2), ("woman", 2), ("female football", 3)],
    "business": [("finance", 3), ("financial", 3), ("bubble", 3), ("wages", 3), ("unpaid", 3),
                 ("ownership", 3), ("takeover", 3), ("revenue", 3), ("losses", 3), ("debt", 3),
                 ("sustainability", 3), ("psr", 3), ("sponsorship", 2), ("commercial", 2),
                 ("valuation", 2), ("collapse", 2), ("cease operations", 4), ("administration", 3),
                 ("insolvency", 3), ("stadium", 2), ("tv rights", 3), ("broadcast deal", 3),
                 ("investment", 2), ("investor", 2), ("premium", 2), ("spending", 2),
                 ("transfer fee", 2), ("transfer market", 3), ("billion", 2), ("million", 1),
                 ("pound", 1), ("euro", 1), ("fold", 1), ("fees", 1), ("fee", 1), ("money", 2)],
    "tactics": [("tactics", 4), ("tactical", 3), ("formation", 3), ("pressing", 2), ("false nine", 3),
                ("4-4-2", 3), ("3-5-2", 3), ("set-piece", 2), ("set piece", 2), ("xg", 2),
                ("expected goals", 2), ("possession", 2), ("build-up", 2), ("high line", 2)],
    "transfers": [("transfer", 3), ("signing", 2), ("signs", 2), ("joins", 2), ("bid", 2),
                  ("loan", 2), ("window", 1), ("release clause", 3), ("contract", 1),
                  ("transfer news", 4), ("transfer centre", 4)],
    "managers": [("manager", 2), ("head coach", 3), ("coach", 1), ("appointed", 2), ("appoint", 2),
                 ("sacked", 2), ("dismissed", 2), ("caretaker", 2), ("interim", 1)],
    "competitions": [("premier league", 1), ("champions league", 1), ("europa league", 1),
                     ("world cup", 1), ("final", 1), ("semi-final", 1), ("title race", 2),
                     ("promotion", 1), ("relegation", 1), ("usl", 1), ("mls", 1),
                     ("la liga", 1), ("serie a", 1), ("bundesliga", 1)],
    "history": [("history", 2), ("historic", 2), ("anniversary", 3), ("great escape", 2),
                ("dynasty", 2), ("classic", 1), ("archive", 2), ("legacy", 2), ("years ago", 2)],
    "rivalries": [("rivalry", 4), ("rivalries", 4), ("derby", 3), ("derby day", 4),
                  ("arch-rivals", 3), ("arch rivals", 3), ("rivals", 2), ("feud", 2)],
    "supporter_culture": [("fans", 2), ("supporters", 2), ("protest", 2), ("ultras", 3),
                          ("atmosphere", 2), ("terrace", 2), ("community", 1), ("crowd", 1),
                          ("boycott", 2), ("chant", 2)],
    "players": [("player", 1), ("striker", 2), ("midfielder", 2), ("defender", 2),
                ("goalkeeper", 2), ("winger", 2), ("forward", 1), ("hat-trick", 2),
                ("injury", 1), ("career", 1), ("debut", 2), ("footballer", 2), ("scores", 1),
                ("scored", 1), ("goal", 1)],
    "clubs": [("club", 1), ("united", 1), ("city", 1), ("fc", 1), ("madrid", 1),
              ("barcelona", 1), ("liverpool", 1), ("arsenal", 1), ("chelsea", 1),
              ("spurs", 1), ("everton", 1), ("board", 1)],
}


def _keyword_hits(text, keyword):
    """Count word-boundary matches for a keyword or phrase."""
    if " " in keyword or "-" in keyword:
        return 1 if keyword in text else 0
    return len(re.findall(r"\b" + re.escape(keyword) + r"\b", text))


def category_from_text(text, seed=None):
    """Score category keyword hits with word boundaries. Ties use category priority."""
    t = normalise_text(text)
    priority = ["womens_football", "business", "tactics", "transfers", "managers", "history",
                "rivalries", "supporter_culture", "competitions", "players", "clubs"]
    scores = {}
    for cat in priority:
        score = 0
        for kw, weight in CATEGORY_KEYWORDS[cat]:
            hits = _keyword_hits(t, kw)
            if hits:
                score += weight * min(hits, 2)
        if score:
            scores[cat] = score
    if not scores:
        return seed if seed in CATEGORIES else "wider_game"
    best = max(priority, key=lambda c: (scores.get(c, 0), -priority.index(c)))
    # Prefer the feed seed on weak evidence.
    if seed in scores and scores[best] - scores.get(seed, 0) <= 1 and seed in ("business", "tactics"):
        return seed
    return best


def looks_like_rumour_or_live(title):
    t = normalise_text(title)
    markers = (
        "gossip", "rumour", "rumor", "live", "live blog", "as it happened", "predicted xi",
        "quiz", "ratings", "player ratings", "how to watch", "tv channel", "odds", "betting",
        "talking points", "mailbag", "podcast", "newsletter", "your club", "vote", "poll",
        "what we learned", "alternative awards", "sweaters", "best photos", "pictures",
        "engaged", "heiress", "dies", "dies aged", "death", "obituary", "wedding", "dating",
        "wags", "net worth", "house price", "tv presenter", "celebrity",
    )
    return any(m in t for m in markers)


def clean_title(title, publisher=None):
    title = strip_html(title or "").strip()
    if publisher and title.endswith(" - " + publisher):
        title = title[: -(len(publisher) + 3)].strip()
    return title


def publisher_from_url(url):
    try:
        host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    except Exception:
        return "unknown"
    mapping = {
        "bbc.co.uk": "BBC Sport", "bbc.com": "BBC Sport",
        "theguardian.com": "The Guardian",
        "skysports.com": "Sky Sports",
        "espn.com": "ESPN",
        "realmadrid.com": "Real Madrid CF",
        "uefa.com": "UEFA",
        "fifa.com": "FIFA",
        "premierleague.com": "Premier League",
        "thefa.com": "The FA",
        "nytimes.com": "The New York Times",
        "apnews.com": "Associated Press",
        "reuters.com": "Reuters",
        "theathletic.com": "The Athletic",
        "independent.co.uk": "The Independent",
        "telegraph.co.uk": "The Telegraph",
        "thetimes.com": "The Times",
        "goal.com": "Goal",
        "metro.co.uk": "Metro",
        "skysports.com": "Sky Sports",
        "cbssports.com": "CBS Sports",
        "marca.com": "Marca",
    }
    for domain, name in mapping.items():
        if host == domain or host.endswith("." + domain):
            return name
    return host or "unknown"


def domain_of(url):
    try:
        return urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    except Exception:
        return ""
