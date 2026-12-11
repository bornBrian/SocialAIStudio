import test from "node:test";
import assert from "node:assert/strict";

import {
  collectTrends,
  fetchWithRetry,
  normalizeTopics,
  parseGoogleNewsRss,
  parseHackerNews,
  parseRedditListing,
} from "./trend-sources.mjs";

const rss = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Skin barrier <b>focus</b>]]></title><link>https://news.example/a</link><pubDate>Thu, 11 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Second story</title><link>https://news.example/b</link></item>
</channel></rss>`;

test("Google News RSS items are decoded", () => {
  const items = parseGoogleNewsRss(rss);

  assert.equal(items.length, 2);
  assert.equal(items[0].title, "Skin barrier focus");
  assert.equal(items[0].url, "https://news.example/a");
  assert.equal(items[0].publishedAt, "2026-12-11T10:00:00.000Z");
});

test("a malformed date does not discard the feed", () => {
  const items = parseGoogleNewsRss(
    '<rss><channel><item><title>Broken date</title><pubDate>not-a-date</pubDate></item><item><title>Second</title></item></channel></rss>',
  );

  assert.equal(items.length, 2);
  assert.equal(items[0].title, "Broken date");
  assert.equal(items[0].publishedAt, null);
  assert.equal(items[1].publishedAt, null);
});

test("Hacker News payload is normalized", () => {
  const items = parseHackerNews({
    hits: [
      { title: "Show HN: skin tool", url: "https://example.com", objectID: "1", created_at: "2026-12-11T00:00:00Z", points: 42 },
      { objectID: "2" },
    ],
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].heat, 42);
});

test("Reddit listing is normalized and skips malformed posts", () => {
  const items = parseRedditListing({
    data: {
      children: [
        { data: { title: "Routine help", permalink: "/r/x/1", created_utc: 1765400000, score: 12 } },
        { data: {} },
      ],
    },
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].url, "https://www.reddit.com/r/x/1");
  assert.ok(items[0].created_utc === undefined);
});

test("retry succeeds after a transient failure", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new Error("network down");
    return {
      ok: true,
      status: 200,
      text: async () => "ok",
    };
  };

  const response = await fetchWithRetry("https://example.com", {
    fetchImpl,
    retries: 1,
    backoffMs: 1,
  });

  assert.equal(calls, 2);
  assert.equal(response.status, 200);
});

test("permanent 4xx failures are not retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 404, text: async () => "" };
  };

  await assert.rejects(
    fetchWithRetry("https://example.com", { fetchImpl, retries: 3, backoffMs: 1 }),
    /HTTP 404/,
  );
  assert.equal(calls, 1);
});

test("a failing source does not abort trend collection", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("hn.algolia")) throw new Error("offline");

    return {
      ok: true,
      status: 200,
      text: async () =>
        rss.replace("</channel>", '<item><title>Google only</title></item></channel>'),
    };
  };

  const result = await collectTrends({
    query: "skin barrier",
    sources: ["googlenews", "hackernews"],
    fetchImpl,
    retries: 0,
  });

  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].source, "hackernews");
  assert.ok(result.items.length >= 1);
});

test("topics normalize heat between sources", () => {
  const topics = normalizeTopics([
    { title: "a", heat: 10 },
    { title: "b", heat: 5 },
  ]);

  assert.equal(topics[0].heat, 1);
  assert.equal(topics[1].heat, 0.5);
  assert.deepEqual(normalizeTopics([]), []);
});
