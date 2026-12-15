import test from "node:test";
import assert from "node:assert/strict";

import { brandResearchQueries, deriveOpportunities, runBrandResearch } from "./research.mjs";

const brand = {
  id: "brand-a",
  name: "Brand A",
  description: "Skincare app for sensitive skin",
  defaultCategory: "skincare",
  defaultPlatform: "tiktok",
  voice: { tone: ["clinical", "calm"] },
};

function rss(items) {
  return `<rss><channel>${items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>https://news.example/${encodeURIComponent(item.title)}</link><pubDate>${item.date.toUTCString()}</pubDate></item>`,
    )
    .join("")}</channel></rss>`;
}

function fakeFetch(items) {
  const body = rss(items);
  return async () => ({ ok: true, status: 200, text: async () => body });
}

const now = new Date("2026-12-14T12:00:00Z");

test("queries are brand-derived and never invented metrics", () => {
  const queries = brandResearchQueries(brand);
  assert.ok(queries.length > 0);
  assert.ok(queries.every((query) => typeof query === "string" && query.length > 0));
});

test("live research classifies repeated recent headlines as verified evidence", async () => {
  const result = await runBrandResearch({
    brand,
    brandId: "brand-a",
    now,
    fetchImpl: fakeFetch([
      { title: "Skin barrier repair for sensitive skin", date: new Date("2026-12-14T08:00:00Z") },
      { title: "Why a damaged skin barrier feels tight on sensitive skin", date: new Date("2026-12-13T08:00:00Z") },
      { title: "Sensitive skin barrier care in winter", date: new Date("2026-12-12T08:00:00Z") },
    ]),
  });

  assert.notEqual(result.status, "unavailable");
  const verified = result.opportunities.find((entry) => entry.kind === "verified");
  assert.ok(verified, "expected a verified opportunity");
  assert.equal(verified.metricsAvailable, false);
  assert.ok(verified.evidenceCount >= 2);
  assert.ok(verified.evidence.every((entry) => entry.url));
  assert.equal(verified.confidence, "verified");
  assert.ok(result.opportunities.some((entry) => entry.kind === "editorial"));
});

test("offline research makes no evidence claim and returns editorial ideas only", async () => {
  let called = 0;
  const result = await runBrandResearch({
    brand,
    brandId: "brand-a",
    offline: true,
    now,
    fetchImpl: async () => {
      called += 1;
      throw new Error("network must not be used");
    },
  });

  assert.equal(called, 0);
  assert.equal(result.status, "unavailable");
  assert.ok(result.opportunities.length > 0);
  assert.ok(result.opportunities.every((entry) => entry.kind === "editorial"));
  assert.ok(result.opportunities.every((entry) => entry.evidence.length === 0));
  assert.ok(result.caveats.some((caveat) => /unavailable/i.test(caveat)));
});

test("stale and irrelevant evidence is separated with a reason", () => {
  const opportunities = deriveOpportunities({
    brandId: "brand-a",
    brand,
    intelligence: {
      verifiedTrends: [],
      emergingSignals: [
        {
          topic: "unrelated ceramic firing",
          confidence: "emerging",
          evidenceCount: 1,
          evidence: [{ title: "Ceramic kiln firing schedule", url: "https://example.com", source: "google" }],
          sources: ["google"],
        },
      ],
      editorialSuggestions: [{ topic: "A routine reset", caveat: "No evidence." }],
      staleSignals: [{ topic: "old skin news", newestAgeDays: 48 }],
    },
  });

  assert.ok(opportunities.items.some((entry) => entry.kind === "editorial"));
  assert.ok(opportunities.rejected.some((entry) => entry.kind === "stale"));
  assert.ok(opportunities.rejected.some((entry) => entry.kind === "irrelevant"));
});
