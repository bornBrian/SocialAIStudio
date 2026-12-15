/**
 * Campaign research stage.
 *
 * Reuses the content engine's keyless trend adapters. This module adds no new
 * data source and never invents a signal: when a source is unavailable, the
 * result is labelled unavailable and downstream scoring falls back to a
 * neutral, clearly-marked baseline.
 *
 * What is collected is public headline metadata only. Volume and recency are
 * deterministic heuristics, not platform analytics or search-volume data.
 */

import { readFile } from "node:fs/promises";

import {
  TREND_SOURCES,
  collectTrends,
} from "../../content-engine/src/trend-sources.mjs";

export const DEFAULT_SOURCES = Object.freeze(["googlenews", "hackernews"]);
export const DEFAULT_RESEARCH_SOURCES = DEFAULT_SOURCES;

const DAY_MS = 86_400_000;
const NEUTRAL = 0.5;
const STALE_AFTER_DAYS = 30;

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function ageDays(publishedAt, now) {
  if (!publishedAt) return null;
  const time = new Date(publishedAt).valueOf();
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.round(((now.valueOf() - time) / DAY_MS) * 10) / 10);
}

function normaliseItem(item, now) {
  return {
    title: item.title,
    url: item.url ?? null,
    source: item.source,
    sourceLabel: TREND_SOURCES[item.source]?.label ?? item.source,
    publishedAt: item.publishedAt ?? null,
    ageDays: ageDays(item.publishedAt, now),
    heat: item.heat ?? null,
  };
}

function signalBasis(sources, itemCount) {
  return {
    mode: "deterministic-heuristics",
    inputs: [
      `headline count from ${sources.filter((source) => source.status === "ok").length} public source(s)`,
      "newest headline publication date",
    ],
    formulas: {
      searchDemand: "min(1, itemCount / 40)",
      freshness:
        "1 when newest item is <= 2 days old, 0 when >= 30 days old, linear between",
      competition: "min(1, itemCount / 100) - a headline-volume proxy, not SEO difficulty",
    },
    caveat:
      "These are transparent heuristics over public headlines. They are not platform analytics, " +
      "search volume, or predicted performance, and must not be reported as such.",
  };
}

/**
 * @param {object} options
 * @param {object} options.brief        validated brief
 * @param {Function} [options.fetchImpl]
 * @param {boolean} [options.offline]   skip network, mark research unavailable
 * @param {string}  [options.researchFile] reuse a previously saved research.json
 * @param {string[]} [options.sources]
 * @param {Date}    [options.now]
 */
export async function gatherResearch({
  brief,
  fetchImpl = globalThis.fetch,
  offline = false,
  researchFile = null,
  sources = DEFAULT_SOURCES,
  itemLimit = 10,
  now = new Date(),
} = {}) {
  if (!brief?.researchQueries?.length) {
    throw new Error("gatherResearch needs a validated brief with researchQueries.");
  }

  const query = brief.researchQueries.join(" OR ");

  if (researchFile) {
    const saved = JSON.parse(await readFile(researchFile, "utf8"));
    return relabelReusedResearch(saved, now);
  }

  if (offline) {
    return unavailableResearch({
      brief,
      query,
      reason: "offline mode requested; no live source was contacted",
      sources,
      now,
    });
  }

  const collected = await collectTrends({ query, sources, fetchImpl });
  const rawItems = Array.isArray(collected.items) ? collected.items : [];
  const errors = Array.isArray(collected.errors) ? collected.errors : [];

  const sourceReports = sources.map((id) => {
    const sourceError = errors.find((error) => error.source === id);
    const itemCount = rawItems.filter((item) => item.source === id).length;

    return {
      id,
      label: TREND_SOURCES[id]?.label ?? id,
      status: sourceError ? "failed" : "ok",
      itemCount,
      error: sourceError ? sourceError.message : null,
    };
  });

  if (rawItems.length === 0) {
    return unavailableResearch({
      brief,
      query,
      reason:
        errors.length === sources.length
          ? `all sources failed (${errors.map((error) => `${error.source}: ${error.message}`).join("; ")})`
          : "sources responded but returned no items",
      sources,
      now,
      sourceReports,
    });
  }

  const items = rawItems
    .map((item) => normaliseItem(item, now))
    .sort((a, b) => {
      const aTime = a.publishedAt ? new Date(a.publishedAt).valueOf() : 0;
      const bTime = b.publishedAt ? new Date(b.publishedAt).valueOf() : 0;
      return bTime - aTime || a.title.localeCompare(b.title);
    });

  const newest = items.find((item) => item.publishedAt) ?? null;
  const newestAge = newest ? ageDays(newest.publishedAt, now) : null;
  const failed = sourceReports.filter((source) => source.status === "failed");
  const stale = newestAge === null ? true : newestAge > STALE_AFTER_DAYS;

  const status = failed.length > 0 ? "partial" : stale ? "stale" : "live";

  const caveats = [
    "Public headlines are context, not proof of demand or safety.",
    "No trend, keyword, audience or performance metric is fabricated.",
  ];

  if (failed.length > 0) {
    caveats.push(
      `Unavailable source(s): ${failed.map((source) => `${source.label} (${source.error})`).join(", ")}.`,
    );
  }

  if (newestAge !== null && newestAge > STALE_AFTER_DAYS) {
    caveats.push(`Newest headline is ${newestAge} days old; treat this research as stale.`);
  }

  const topicTokens = brief.productOrTopic
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 3);

  const topicMentions = items.filter((item) => {
    const title = item.title.toLowerCase();
    return topicTokens.some((token) => title.includes(token));
  }).length;

  const searchDemand = clamp01(items.length / 40);
  const competition = clamp01(items.length / 100);
  const freshness =
    newestAge === null
      ? NEUTRAL
      : clamp01(newestAge <= 2 ? 1 : newestAge >= STALE_AFTER_DAYS ? 0 : 1 - (newestAge - 2) / (STALE_AFTER_DAYS - 2));

  return {
    schemaVersion: 1,
    status,
    statusLabel: {
      live: "live public sources",
      partial: "partial live sources",
      stale: "live fetch, stale results",
      unavailable: "unavailable",
    }[status],
    reused: false,
    query,
    sources: sourceReports,
    collectedAt: now.toISOString(),
    itemCount: items.length,
    topicMentionCount: topicMentions,
    newestPublishedAt: newest?.publishedAt ?? null,
    newestAgeDays: newestAge,
    items: items.slice(0, itemLimit),
    signals: {
      status: "live-derived",
      searchDemand,
      freshness,
      competition,
      basis: signalBasis(sourceReports, items.length),
    },
    caveats,
    aiUsed: false,
    generationMode: "deterministic-heuristics",
  };
}

function unavailableResearch({
  brief,
  query,
  reason,
  sources,
  now,
  sourceReports = null,
}) {
  return {
    schemaVersion: 1,
    status: "unavailable",
    statusLabel: "unavailable",
    reused: false,
    query,
    sources:
      sourceReports ??
      sources.map((id) => ({
        id,
        label: TREND_SOURCES[id]?.label ?? id,
        status: "skipped",
        itemCount: 0,
        error: reason,
      })),
    collectedAt: now.toISOString(),
    itemCount: 0,
    topicMentionCount: 0,
    newestPublishedAt: null,
    newestAgeDays: null,
    items: [],
    signals: {
      status: "unavailable-neutral",
      searchDemand: NEUTRAL,
      freshness: NEUTRAL,
      competition: NEUTRAL,
      basis: {
        mode: "neutral-fallback",
        reason,
        formula: "every signal defaults to 0.5 and is labelled unavailable",
      },
    },
    caveats: [
      `Research unavailable: ${reason}.`,
      "Concept scoring uses a neutral baseline; no trend data is implied or invented.",
      brief ? `Query used: ${query}` : "",
    ].filter(Boolean),
    aiUsed: false,
    generationMode: "deterministic-heuristics",
  };
}

/**
 * Re-labels a saved research document for a new run. Reused research keeps its
 * original collection timestamp and is re-checked for staleness against now.
 */
export function relabelReusedResearch(saved, now = new Date()) {
  const newestAge = saved.newestPublishedAt
    ? ageDays(saved.newestPublishedAt, now)
    : null;
  const stale =
    saved.status === "unavailable" ? false : newestAge === null || newestAge > STALE_AFTER_DAYS;

  return {
    ...saved,
    reused: true,
    reusedAt: now.toISOString(),
    newestAgeDays: newestAge,
    status: saved.status === "unavailable" ? "unavailable" : stale ? "stale" : saved.status,
    signals: saved.signals?.status === "live-derived" && stale
      ? {
          ...saved.signals,
          freshness: 0,
          basis: {
            ...saved.signals.basis,
            freshnessOverride: "saved research is stale; freshness forced to 0",
          },
        }
      : saved.signals,
    caveats: [
      ...(saved.caveats ?? []),
      `Research was reused from a saved file collected at ${saved.collectedAt}.`,
      ...(stale ? [`Reused research is stale (newest item ${newestAge ?? "unknown"} days old).`] : []),
    ],
  };
}
