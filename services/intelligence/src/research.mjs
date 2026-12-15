/**
 * Brand research and opportunity detection (Phase 7.9).
 *
 * Reuses the existing keyless public research adapters and trend intelligence.
 * It collects public headline metadata only. It never creates platform
 * metrics, audience demand, search volume or predicted performance.
 *
 * Output classes follow the existing trend-intelligence contract:
 * - verified: repeated recent public-headline evidence;
 * - emerging: few recent public headlines;
 * - editorial: a planning idea with no trend evidence;
 * - stale / unsupported / irrelevant: rejected with a named reason.
 */

import { gatherResearch } from "../../orchestrator/src/research.mjs";
import {
  buildTrendIntelligence,
  DEFAULT_HISTORY as TREND_HISTORY_FILE,
} from "../../orchestrator/src/trend-intelligence.mjs";
import { collectTrends } from "../../content-engine/src/trend-sources.mjs";

const DAY_MS = 86_400_000;

const CATEGORY_QUERIES = Object.freeze({
  skincare: ["skin barrier", "skincare routine", "sensitive skin"],
  technology: ["ai tools", "privacy", "software"],
  lifestyle: ["morning routine", "sleep habits", "stress"],
  reactions: ["comment reaction", "expectation check"],
  "product-demos": ["product demo", "honest review"],
  memes: ["relatable routine", "expectation reality"],
});

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "your", "you",
  "are", "was", "were", "has", "have", "how", "why", "what", "when", "where",
  "best", "new", "here", "these", "those", "its", "their", "about", "after",
  "before", "over", "under", "more", "most", "than", "can", "will", "just",
  "skin", "care", "skincare", "beauty", "product", "products", "routine",
]);

function slug(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function brandResearchQueries(brand) {
  const explicit = brand?.intelligence?.researchQueries;
  if (Array.isArray(explicit) && explicit.length > 0) {
    return explicit.map((query) => String(query).trim()).filter(Boolean).slice(0, 3);
  }

  const category = brand?.defaultCategory ?? "lifestyle";
  // Category queries are more useful than generic words from a brand slogan.
  // An explicit brand override is the only other accepted source.
  return [...(CATEGORY_QUERIES[category] ?? [])].slice(0, 3);
}

function tokenSet(value) {
  return new Set(
    String(value ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 3 && !STOPWORDS.has(token)),
  );
}

function relevanceFor({ brand, topic, evidence = [] }) {
  const categorySeeds = (CATEGORY_QUERIES[brand?.defaultCategory] ?? []).join(" ");
  const brandTokens = tokenSet(
    `${brand?.name ?? ""} ${brand?.description ?? ""} ${brand?.defaultCategory ?? ""} ` +
      `${(brand?.voice?.tone ?? []).join(" ")} ${categorySeeds}`,
  );
  const text = `${topic} ${evidence.map((item) => item.title).join(" ")}`.toLowerCase();
  let matches = 0;

  for (const token of brandTokens) {
    if (text.includes(token)) matches += 1;
  }

  const score = brandTokens.size === 0 ? 0 : Math.min(1, matches / Math.min(4, brandTokens.size));
  return {
    score: Math.round(score * 100) / 100,
    basis:
      brandTokens.size === 0
        ? "no brand tokens available"
        : `${matches} brand keyword match(es) in ${brandTokens.size} token(s)`,
  };
}

function evidenceFrom(entry) {
  return (entry.evidence ?? []).map((item) => ({
    title: item.title ?? null,
    url: item.url ?? null,
    source: item.source ?? null,
    publishedAt: item.publishedAt ?? null,
    ageDays: item.ageDays ?? null,
  }));
}

const GENERIC_TOPIC_TOKENS = new Set([
  "analysis", "market", "report", "growth", "share", "industry", "revenue",
  "forecast", "size", "trends", "business", "insights", "outlook",
]);

function isCommercialReport(topic, evidence) {
  const text = `${topic} ${evidence.map((item) => item.title).join(" ")}`.toLowerCase();
  return (
    GENERIC_TOPIC_TOKENS.has(String(topic).toLowerCase().trim()) ||
    /market (size|share|growth|report|forecast)|revenue analysis|industry report/.test(text)
  );
}

function recentEvidence(entry, maxAgeDays = 14) {
  return (entry.evidence ?? []).filter(
    (item) => item.ageDays == null || Number(item.ageDays) <= maxAgeDays,
  );
}

function angleFor(entry) {
  if (entry.confidence === "verified") {
    return `A measured explainer that answers the repeated public question around ${entry.topic}.`;
  }
  if (entry.confidence === "emerging") {
    return `A first-look question that tests ${entry.topic} without claiming it is a proven trend.`;
  }
  return `An editorial planning idea: ${entry.topic}.`;
}

function opportunityFor({ brandId, entry, kind, brand }) {
  const evidence = evidenceFrom(entry);
  const relevance = relevanceFor({ brand, topic: entry.topic, evidence });

  return {
    id: `opp-${slug(kind)}-${slug(entry.topic) || "untitled"}`,
    brandId,
    kind,
    topic: entry.topic,
    angle: angleFor(entry),
    confidence: entry.confidence ?? kind,
    evidenceCount: evidence.length,
    evidence,
    sources: entry.sources ?? [...new Set(evidence.map((item) => item.source).filter(Boolean))],
    newestAgeDays: entry.newestAgeDays ?? null,
    relevance: relevance.score,
    relevanceBasis: relevance.basis,
    metricsAvailable: false,
    metricsNote: "No platform metric, search volume or audience-demand value is available or inferred.",
    why:
      kind === "verified"
        ? "The same topic appears in at least two recent public headlines."
        : kind === "emerging"
          ? "One or a few recent public headlines mention this topic."
          : "This is an editorial planning idea. No trend evidence is attached.",
    caveat: entry.caveat ?? null,
  };
}

export function deriveOpportunities({ brandId, brand, intelligence }) {
  const items = [];
  const rejected = [];

  for (const entry of intelligence.verifiedTrends ?? []) {
    const evidence = recentEvidence(entry);
    if (evidence.length < 2) {
      rejected.push({
        topic: entry.topic,
        kind: "stale",
        reason: `Only ${evidence.length} recent headline(s) remain inside the 14-day window; a verified topic needs at least two.`,
      });
      continue;
    }
    if (isCommercialReport(entry.topic, evidence)) {
      rejected.push({
        topic: entry.topic,
        kind: "unsupported",
        reason: "The headlines are market-size or revenue reports, not editorial evidence for a campaign topic.",
      });
      continue;
    }
    items.push(opportunityFor({ brandId, entry: { ...entry, evidence }, kind: "verified", brand }));
  }
  for (const entry of intelligence.emergingSignals ?? []) {
    const evidence = recentEvidence(entry);
    if (evidence.length < 1) {
      rejected.push({
        topic: entry.topic,
        kind: "stale",
        reason: "No headline remains inside the 14-day window.",
      });
      continue;
    }
    if (isCommercialReport(entry.topic, evidence)) {
      rejected.push({
        topic: entry.topic,
        kind: "unsupported",
        reason: "The headline is a market or revenue report, not editorial evidence.",
      });
      continue;
    }
    items.push(opportunityFor({ brandId, entry: { ...entry, evidence }, kind: "emerging", brand }));
  }
  for (const suggestion of intelligence.editorialSuggestions ?? []) {
    items.push(
      opportunityFor({
        brandId,
        entry: {
          topic: suggestion.topic,
          confidence: "editorial",
          evidence: [],
          sources: [],
          caveat: suggestion.caveat,
        },
        kind: "editorial",
        brand,
      }),
    );
  }
  for (const entry of intelligence.staleSignals ?? []) {
    rejected.push({
      topic: entry.topic,
      kind: "stale",
      reason: `Newest evidence is ${entry.newestAgeDays ?? "unknown"} day(s) old; treat as stale context.`,
    });
  }

  const seen = new Set();

  return {
    items: items
      .filter((entry) => {
        if (seen.has(entry.id)) return false;
        seen.add(entry.id);
        if (entry.kind !== "editorial" && entry.relevance < 0.1) {
          rejected.push({
            topic: entry.topic,
            kind: "irrelevant",
            reason: `Low brand relevance (${entry.relevance}); no category keyword matched the headline evidence.`,
          });
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const rank = { verified: 0, emerging: 1, editorial: 2 };
        return rank[a.kind] - rank[b.kind] || b.relevance - a.relevance || a.topic.localeCompare(b.topic);
      }),
    rejected: [
      ...rejected,
      ...(intelligence.rejectedEvidence ?? []),
    ],
  };
}

export function snapshotFrom({ brandId, intelligence, now = new Date() }) {
  const topics = [
    ...(intelligence.verifiedTrends ?? []),
    ...(intelligence.emergingSignals ?? []),
    ...(intelligence.staleSignals ?? []),
  ].map((entry) => ({
    key: entry.key,
    topic: entry.topic,
    count: entry.evidenceCount,
    confidence: entry.confidence,
    newestAgeDays: entry.newestAgeDays,
  }));

  return {
    at: now.toISOString(),
    brandId,
    category: intelligence.category,
    platform: intelligence.platform,
    researchStatus: intelligence.research?.status ?? "unavailable",
    topics,
  };
}

/**
 * Runs one brand research pass. A live source failure is reported; it never
 * becomes invented data. Offline mode makes no network call.
 */
export async function runBrandResearch({
  brand,
  brandId,
  offline = false,
  fetchImpl = globalThis.fetch,
  sources = ["googlenews"],
  now = new Date(),
  priorResearch = null,
} = {}) {
  if (!brand?.id) throw new Error("runBrandResearch needs a loaded brand profile.");

  const queries = brandResearchQueries(brand);
  const brief = {
    researchQueries: queries,
    productOrTopic: queries[0] ?? brand.name,
    category: brand.defaultCategory ?? "lifestyle",
  };

  const research = await gatherResearch({
    brief,
    offline,
    sources,
    fetchImpl,
    now,
  });

  const history = priorResearch?.trendSnapshot
    ? { snapshots: [priorResearch.trendSnapshot] }
    : { snapshots: [] };

  const intelligence = buildTrendIntelligence({
    research,
    category: brand.defaultCategory ?? "lifestyle",
    topic: queries[0] ?? brand.name,
    platform: brand.defaultPlatform ?? "tiktok",
    now,
    history,
  });

  const { items, rejected } = deriveOpportunities({ brandId, brand, intelligence });

  // Public headlines without a URL are retained only as context and are not
  // shown as supported evidence.
  for (const item of items) {
    if (item.kind !== "editorial" && item.evidence.some((entry) => !entry.url)) {
      item.evidenceNote = "At least one headline has no source URL; it is context, not a citation.";
    }
  }

  return {
    brandId,
    generatedAt: now.toISOString(),
    queries,
    offline: Boolean(offline),
    status: research.status,
    statusLabel: research.statusLabel,
    research,
    intelligence: {
      verified: intelligence.verifiedTrends?.length ?? 0,
      emerging: intelligence.emergingSignals?.length ?? 0,
      editorial: intelligence.editorialSuggestions?.length ?? 0,
      stale: intelligence.staleSignals?.length ?? 0,
      platformObservations: intelligence.platformObservations ?? [],
      policy: intelligence.confidencePolicy,
    },
    opportunities: items,
    rejected,
    trendSnapshot: snapshotFrom({ brandId, intelligence, now }),
    metricsAvailable: false,
    caveats: [
      ...(research.caveats ?? []),
      "Opportunity ranking uses headline evidence and brand keyword relevance. It is not predicted performance.",
    ],
  };
}

export { DAY_MS, TREND_HISTORY_FILE, buildTrendIntelligence, collectTrends };
