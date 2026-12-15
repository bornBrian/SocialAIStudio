import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gatherResearch, relabelReusedResearch } from "./research.mjs";

const brief = {
  productOrTopic: "skin barrier repair",
  researchQueries: ["skin barrier repair"],
};

const DAY = 86_400_000;

function rss(items) {
  return `<?xml version="1.0"?><rss><channel>${items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>https://example.com/${item.id}</link><pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate></item>`,
    )
    .join("")}</channel></rss>`;
}

function fakeFetch({ ageDays = 1, fail = false, empty = false } = {}) {
  const now = Date.now();

  return async (url) => {
    if (fail) throw new Error("network down");

    if (empty) return new Response(rss([]), { status: 200 });

    if (String(url).includes("news.google.com")) {
      return new Response(
        rss([
          { id: 1, title: "How skin barrier repair actually works", publishedAt: now - ageDays * DAY },
          { id: 2, title: "Over-exfoliation and the skin barrier", publishedAt: now - (ageDays + 1) * DAY },
        ]),
        { status: 200 },
      );
    }

    return new Response(
      JSON.stringify({ hits: [{ title: "Barrier repair discussion", objectID: "1", points: 12 }] }),
      { status: 200 },
    );
  };
}

test("live research is labelled and produces transparent signals", async () => {
  const research = await gatherResearch({
    brief,
    fetchImpl: fakeFetch(),
    sources: ["googlenews", "hackernews"],
    now: new Date(),
  });

  assert.equal(research.status, "live");
  assert.equal(research.signals.status, "live-derived");
  assert.equal(research.items.length, 3);
  assert.ok(research.signals.searchDemand > 0 && research.signals.searchDemand <= 1);
  assert.match(research.signals.basis.caveat, /not platform analytics/i);
  assert.ok(research.sources.every((source) => source.status === "ok"));
});

test("a failed source yields unavailable research, never invented items", async () => {
  const research = await gatherResearch({
    brief,
    fetchImpl: fakeFetch({ fail: true }),
    sources: ["googlenews"],
    now: new Date(),
  });

  assert.equal(research.status, "unavailable");
  assert.deepEqual(research.items, []);
  assert.equal(research.signals.status, "unavailable-neutral");
  assert.equal(research.signals.searchDemand, 0.5);
  assert.match(research.caveats[0], /Research unavailable/);
});

test("partial source failure is labelled partial", async () => {
  const research = await gatherResearch({
    brief,
    fetchImpl: async (url) => {
      if (String(url).includes("news.google.com")) throw new Error("rss down");
      return fakeFetch()(url);
    },
    sources: ["googlenews", "hackernews"],
    now: new Date(),
  });

  assert.equal(research.status, "partial");
  assert.ok(research.items.length > 0);
  assert.match(research.caveats.join(" "), /Unavailable source/);
});

test("old results are labelled stale", async () => {
  const research = await gatherResearch({
    brief,
    fetchImpl: fakeFetch({ ageDays: 90 }),
    sources: ["googlenews"],
    now: new Date(),
  });

  assert.equal(research.status, "stale");
  assert.ok(research.newestAgeDays > 30);
  assert.equal(research.signals.freshness, 0);
});

test("offline mode is explicit and carries no data", async () => {
  const research = await gatherResearch({ brief, offline: true, now: new Date() });

  assert.equal(research.status, "unavailable");
  assert.equal(research.items.length, 0);
  assert.match(research.sources[0].error, /offline/);
});

test("saved research can be reused and is re-labelled for staleness", async () => {
  const first = await gatherResearch({
    brief,
    fetchImpl: fakeFetch(),
    sources: ["googlenews"],
    now: new Date(),
  });

  const directory = await mkdtemp(path.join(tmpdir(), "research-"));
  const file = path.join(directory, "research.json");
  await writeFile(file, JSON.stringify(first), "utf8");

  const reusedNow = await gatherResearch({ brief, researchFile: file, now: new Date() });
  assert.equal(reusedNow.reused, true);
  assert.equal(reusedNow.status, first.status);

  const later = relabelReusedResearch(first, new Date(Date.now() + 60 * DAY));
  assert.equal(later.status, "stale");
  assert.equal(later.signals.freshness, 0);
  assert.match(later.caveats.join(" "), /reused/i);
});
