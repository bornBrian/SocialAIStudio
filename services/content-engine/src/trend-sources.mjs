/**
 * Trend discovery adapters.
 *
 * Only keyless, public endpoints are used. Each adapter returns a normalised
 * list of `{ title, url, source, publishedAt, heat }` and never throws on a
 * single failing source: a bad response is reported and the run continues.
 *
 * This module only *collects* signals. It does not download media and does not
 * imply that a trend is safe or legally reusable.
 */

const USER_AGENT =
  "SocialAIStudio/0.4 (+https://github.com/bornBrian/SocialAIStudio)";

export const TREND_SOURCES = Object.freeze({
  hackernews: {
    label: "Hacker News (Algolia)",
    kind: "search",
    buildUrl: (query) =>
      `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=20`,
  },
  googlenews: {
    label: "Google News RSS",
    kind: "rss",
    buildUrl: (query) =>
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
  },
  reddit: {
    label: "Reddit search",
    kind: "json",
    buildUrl: (query) =>
      `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=hot&limit=25&t=week`,
  },
});

function decodeEntities(text) {
  return String(text)
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, "")
    .trim();
}

export function parseGoogleNewsRss(xml) {
  const items = [];
  const blocks = String(xml).match(/<item>[\s\S]*?<\/item>/g) ?? [];

  for (const block of blocks) {
    const title = block.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    const link = block.match(/<link>([\s\S]*?)<\/link>/)?.[1];
    const date = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1];

    if (!title) continue;

    // A malformed date must not discard an otherwise valid feed.
    let publishedAt = null;

    if (date) {
      const parsed = new Date(date);
      if (!Number.isNaN(parsed.valueOf())) publishedAt = parsed.toISOString();
    }

    items.push({
      title: decodeEntities(title),
      url: link ? decodeEntities(link) : null,
      source: "googlenews",
      publishedAt,
      heat: null,
    });
  }

  return items;
}

export function parseHackerNews(payload) {
  const hits = payload?.hits;

  if (!Array.isArray(hits)) return [];

  return hits
    .filter((hit) => typeof hit.title === "string")
    .map((hit) => ({
      title: hit.title,
      url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
      source: "hackernews",
      publishedAt: hit.created_at ?? null,
      heat: Number(hit.points) || 0,
    }));
}

export function parseRedditListing(payload) {
  const children = payload?.data?.children;

  if (!Array.isArray(children)) return [];

  return children
    .map((child) => child?.data)
    .filter((post) => post && typeof post.title === "string")
    .map((post) => ({
      title: post.title,
      url: post.permalink ? `https://www.reddit.com${post.permalink}` : null,
      source: "reddit",
      publishedAt: post.created_utc
        ? new Date(post.created_utc * 1000).toISOString()
        : null,
      heat: Number(post.score) || 0,
    }));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch with bounded retries and exponential backoff. Retries only on network
 * errors and 5xx/429, so a permanently missing endpoint fails fast.
 */
export async function fetchWithRetry(
  url,
  {
    retries = 2,
    timeoutMs = 10000,
    backoffMs = 750,
    fetchImpl = globalThis.fetch,
    headers = {},
  } = {},
) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "*/*", ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status} from ${url}`);
      } else if (!response.ok) {
        throw Object.assign(new Error(`HTTP ${response.status} from ${url}`), {
          permanent: true,
        });
      } else {
        return response;
      }
    } catch (error) {
      if (error.permanent) throw error;
      lastError = error;
    }

    if (attempt < retries) {
      await sleep(backoffMs * 2 ** attempt);
    }
  }

  throw lastError;
}

/**
 * Collects trend signals from one or more sources.
 * Returns `{ items, errors }` — errors never abort the run.
 */
export async function collectTrends({
  query,
  sources = ["googlenews", "hackernews"],
  fetchImpl = globalThis.fetch,
  retries = 1,
} = {}) {
  if (!query) throw new Error("collectTrends needs a query.");

  const items = [];
  const errors = [];

  for (const id of sources) {
    const source = TREND_SOURCES[id];

    if (!source) {
      errors.push({ source: id, message: "Unknown trend source." });
      continue;
    }

    try {
      const response = await fetchWithRetry(source.buildUrl(query), {
        retries,
        fetchImpl,
      });

      const body = await response.text();

      if (source.kind === "rss") items.push(...parseGoogleNewsRss(body));
      else if (id === "hackernews") items.push(...parseHackerNews(JSON.parse(body)));
      else items.push(...parseRedditListing(JSON.parse(body)));
    } catch (error) {
      errors.push({ source: id, message: error.message });
    }
  }

  const seen = new Set();

  return {
    items: items.filter((item) => {
      const key = item.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    errors,
  };
}

/**
 * Converts raw trend items into candidate topics with a normalized 0..1 heat
 * value, so scores from different sources can be compared.
 */
export function normalizeTopics(items) {
  if (items.length === 0) return [];

  const heats = items.map((item) => Number(item.heat) || 0);
  const max = Math.max(...heats, 1);

  return items.map((item) => ({
    ...item,
    heat: (Number(item.heat) || 0) / max,
  }));
}
