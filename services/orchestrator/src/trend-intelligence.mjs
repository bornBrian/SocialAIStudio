/**
 * Trend intelligence (Phase 7.1).
 *
 * Turns permitted public headline evidence into explicit opportunity records:
 * - verified: repeated recent public-headline evidence, never a platform metric;
 * - emerging: one or a few recent signals;
 * - editorial: a planning suggestion with no trend evidence attached.
 *
 * Platform-specific trend APIs are not scraped. Where no permitted access exists,
 * the platform observation is marked unavailable rather than filled with fake
 * popularity, views, velocity or search volume.
 */

import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DEFAULT_HISTORY = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "trend-history.json");
const DAY_MS = 86_400_000;
const MAX_SNAPSHOTS = 90;

export const PLATFORM_TREND_ACCESS = Object.freeze({
  tiktok: {
    status: "unavailable",
    label: "TikTok platform trends",
    reason: "No public trend API is used; Creative Center is not scraped and no approved API access is configured.",
    requires: "approved TikTok API/account access",
  },
  instagram: {
    status: "unavailable",
    label: "Instagram platform trends",
    reason: "No public trend API is used; authenticated Graph API access and permissions are not configured.",
    requires: "approved Meta API access with trend-capable permissions",
  },
  youtube: {
    status: "unavailable",
    label: "YouTube platform trends",
    reason: "YouTube Data API requires a key and quota; no credential is configured and no key was read.",
    requires: "YouTube Data API key/quota",
  },
});

const PLATFORM_ALIASES = Object.freeze({
  tiktok: "tiktok",
  instagram: "instagram",
  reels: "instagram",
  facebook: "facebook",
  youtube: "youtube",
  shorts: "youtube",
});

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "your", "you",
  "are", "was", "were", "has", "have", "how", "why", "what", "when", "where",
  "best", "new", "here", "these", "those", "its", "their", "about", "after",
  "before", "over", "under", "more", "most", "than", "can", "will", "just",
  "skin", "care", "skincare", "beauty", "product", "products", "routine",
]);

const CATEGORY_SEEDS = Object.freeze({
  skincare: [
    "skin barrier", "barrier repair", "dry skin", "sensitive skin", "retinol",
    "niacinamide", "exfoliation", "sunscreen", "moisturiser", "acne",
    "hydration", "winter skin",
  ],
  technology: ["ai", "automation", "privacy", "smartphone", "software", "gadget", "cybersecurity"],
  lifestyle: ["sleep", "morning routine", "stress", "habit", "wellness", "minimalism"],
  reactions: ["reaction", "viral", "comment", "duet", "stitch"],
  "product-demos": ["demo", "review", "unboxing", "test", "comparison"],
  memes: ["meme", "funny", "relatable", "pov", "expectation"],
});

const EDITORIAL_SUGGESTIONS = Object.freeze({
  skincare: [
    "Barrier repair without adding more actives",
    "What a damaged barrier feels like day by day",
    "Ingredient pacing for beginners",
  ],
  technology: ["A plain-language explainer of a new capability", "A privacy trade-off checklist", "A setup walkthrough"],
  lifestyle: ["A repeatable morning reset", "A low-effort habit stack", "A stress-aware routine"],
  reactions: ["A respectful reaction to a common claim", "A side-by-side expectation check", "A comment-inspired correction"],
  "product-demos": ["A single-feature proof clip", "A before/after with a clear method", "A limitations-first demo"],
  memes: ["A self-aware routine fail", "A POV setup with a useful fix", "A punchline followed by one practical tip"],
});

function slug(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function ageDays(publishedAt, now) {
  if (!publishedAt) return null;
  const time = Date.parse(publishedAt);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.round(((now.getTime() - time) / DAY_MS) * 10) / 10);
}

function seedsFor(category, topic) {
  const base = CATEGORY_SEEDS[category] ?? [];
  const topicTokens = String(topic ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 3 && !STOPWORDS.has(token))
    .slice(0, 4);
  const topicPhrase = topicTokens.join(" ");
  return [...new Set([...(topicPhrase ? [topicPhrase] : []), ...base])];
}

function topicForItem(title, seeds) {
  const lower = String(title ?? "").toLowerCase();
  const matched = seeds.find((seed) => lower.includes(seed.toLowerCase()));
  if (matched) return { key: slug(matched), label: matched };

  const tokens = lower
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 3 && !STOPWORDS.has(token))
    .slice(0, 3);

  if (tokens.length === 0) return { key: "unclassified", label: "unclassified headline" };
  return { key: tokens.join("-"), label: tokens.join(" ") };
}

function sourceAccessFor(research) {
  const sources = Array.isArray(research?.sources) ? research.sources : [];
  return sources.map((source) => ({
    id: source.id,
    label: source.label,
    status: source.status,
    itemCount: source.itemCount ?? 0,
    error: source.error ?? null,
    access: source.status === "ok" ? "permitted-public-read" : "unavailable",
  }));
}

function comparePrevious(snapshot, topicKey, now) {
  if (!snapshot?.topics) return null;
  const previous = snapshot.topics.find((entry) => entry.key === topicKey);
  if (!previous) return null;
  const observedAge = ageDays(snapshot.at, now);
  return {
    previousCount: previous.count,
    observedAt: snapshot.at,
    observedAgeDays: observedAge,
    stillFresh: observedAge !== null && observedAge <= 14,
  };
}

/**
 * @param {object} input
 * @param {object} input.research       gatherResearch() output
 * @param {string} input.category
 * @param {string} input.topic
 * @param {string} input.platform
 * @param {Date} [input.now]
 * @param {object} [input.history]      loadTrendHistory() output
 */
export function buildTrendIntelligence({
  research,
  category = "skincare",
  topic = "",
  platform = "tiktok",
  now = new Date(),
  history = null,
}) {
  const requestedPlatform = platform;
  const destination = PLATFORM_ALIASES[String(platform ?? "").toLowerCase()] ?? platform;
  const items = (Array.isArray(research?.items) ? research.items : []).map((item) => ({
    title: item.title,
    url: item.url ?? null,
    source: item.source,
    sourceLabel: item.sourceLabel ?? item.source,
    publishedAt: item.publishedAt ?? null,
    ageDays: ageDays(item.publishedAt, now),
    heat: item.heat ?? null,
  }));
  const seeds = seedsFor(category, topic);
  const clusters = new Map();

  for (const item of items) {
    const topicRecord = topicForItem(item.title, seeds);
    const current = clusters.get(topicRecord.key) ?? {
      key: topicRecord.key,
      label: topicRecord.label,
      items: [],
    };
    current.items.push(item);
    clusters.set(topicRecord.key, current);
  }

  const previousSnapshot = Array.isArray(history?.snapshots) ? history.snapshots.at(-1) : null;

  const topics = [...clusters.values()].map((cluster) => {
    const sorted = [...cluster.items].sort(
      (a, b) => (a.ageDays ?? 999) - (b.ageDays ?? 999) || a.title.localeCompare(b.title),
    );
    const newestAgeDays = sorted.find((item) => item.ageDays !== null)?.ageDays ?? null;
    const sources = [...new Set(sorted.map((item) => item.source).filter(Boolean))];
    const previous = comparePrevious(previousSnapshot, cluster.key, now);
    const declining = Boolean(previous?.stillFresh && previous.previousCount > sorted.length);
    const repeated = sorted.length >= 2;
    const confidence = repeated && newestAgeDays !== null && newestAgeDays <= 7
      ? "verified"
      : newestAgeDays !== null && newestAgeDays <= 14
        ? "emerging"
        : "stale";

    return {
      key: cluster.key,
      topic: cluster.label,
      confidence,
      evidenceCount: sorted.length,
      distinctSources: sources.length,
      sources,
      newestAgeDays,
      repeated,
      direction: declining ? "declining" : previous ? "stable-or-growing" : "unknown",
      previous,
      evidence: sorted.slice(0, 8).map((item) => ({
        title: item.title,
        url: item.url,
        source: item.sourceLabel,
        publishedAt: item.publishedAt,
        ageDays: item.ageDays,
      })),
      caveat:
        confidence === "verified"
          ? "Verified here means repeated recent public-headline evidence, not platform popularity or predicted performance."
          : confidence === "emerging"
            ? "Single/few recent public headline(s); this is an emerging editorial signal, not a platform metric."
            : "Evidence is older than 14 days; retained only as stale context.",
    };
  }).sort((a, b) => {
    const rank = { verified: 0, emerging: 1, stale: 2 };
    return rank[a.confidence] - rank[b.confidence] ||
      b.evidenceCount - a.evidenceCount ||
      a.topic.localeCompare(b.topic);
  });

  const editorial = (EDITORIAL_SUGGESTIONS[category] ?? [
    `A practical explainer about ${topic || category}`,
    `A common misconception about ${topic || category}`,
    `A step-by-step ${topic || category} checklist`,
  ]).map((suggestion) => ({
    topic: suggestion,
    confidence: "editorial",
    evidenceCount: 0,
    evidence: [],
    source: "editorial-planning",
    caveat: "No trend evidence is attached. This is a planning suggestion, not a discovered trend.",
  }));

  const platformObservations = [
    {
      requestedPlatform,
      platform: destination,
      ...(PLATFORM_TREND_ACCESS[destination] ?? {
        status: "unavailable",
        label: `${destination} platform trends`,
        reason: "No permitted platform trend source is configured.",
        requires: "approved platform API access",
      }),
      observedAt: now.toISOString(),
      observations: [],
    },
  ];

  const verifiedTrends = topics.filter((entry) => entry.confidence === "verified");
  const emergingSignals = topics.filter((entry) => entry.confidence === "emerging");
  const staleSignals = topics.filter((entry) => entry.confidence === "stale");
  const repeatedTopics = topics.filter((entry) => entry.repeated);
  const decliningOpportunities = topics.filter((entry) => entry.direction === "declining");

  return {
    schemaVersion: 1,
    kind: "social-ai-studio/trend-intelligence",
    generatedAt: now.toISOString(),
    category,
    topic,
    platform: destination,
    requestedPlatform,
    research: {
      status: research?.status ?? "unavailable",
      statusLabel: research?.statusLabel ?? "unavailable",
      collectedAt: research?.collectedAt ?? null,
      itemCount: research?.itemCount ?? 0,
      query: research?.query ?? null,
      caveats: research?.caveats ?? [],
    },
    sourceAccess: sourceAccessFor(research),
    platformObservations,
    verifiedTrends,
    emergingSignals,
    staleSignals,
    editorialSuggestions: editorial,
    repeatedTopics,
    decliningOpportunities,
    confidencePolicy:
      "verified = repeated (>=2) recent (<=7d) public headline evidence; emerging = recent (<=14d) but not repeated; stale = older than 14d; editorial = no evidence. No platform metrics, engagement numbers, search volume or velocity are inferred.",
    historyUsed: Boolean(previousSnapshot),
    previousSnapshotAt: previousSnapshot?.at ?? null,
  };
}

export async function loadTrendHistory(file = DEFAULT_HISTORY) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return {
      schemaVersion: parsed.schemaVersion ?? 1,
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
    };
  } catch (error) {
    if (error.code === "ENOENT") return { schemaVersion: 1, snapshots: [] };
    throw new Error(`Could not read trend history: ${error.message}`);
  }
}

export async function recordTrendSnapshot({ file = DEFAULT_HISTORY, intelligence, now = new Date() }) {
  if (!intelligence) throw new Error("recordTrendSnapshot needs trend intelligence.");
  const history = await loadTrendHistory(file);
  const topics = [...intelligence.verifiedTrends, ...intelligence.emergingSignals, ...intelligence.staleSignals]
    .map((entry) => ({
      key: entry.key,
      topic: entry.topic,
      count: entry.evidenceCount,
      confidence: entry.confidence,
      newestAgeDays: entry.newestAgeDays,
    }));

  history.snapshots.push({
    at: now.toISOString(),
    category: intelligence.category,
    platform: intelligence.platform,
    researchStatus: intelligence.research.status,
    topics,
  });
  history.snapshots = history.snapshots.slice(-MAX_SNAPSHOTS);

  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(history, null, 2)}\n`, "utf8");
  await rename(temporary, file);

  return history;
}

export { DEFAULT_HISTORY };
