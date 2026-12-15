import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import {
  buildTrendIntelligence,
  loadTrendHistory,
  recordTrendSnapshot,
} from "./trend-intelligence.mjs";
import {
  creativeKey,
  loadCampaignHistory,
  recentMusicUse,
  recordCampaignHistory,
} from "./campaign-history.mjs";
import { planConcepts } from "./concepts.mjs";
import {
  compositionSignature,
  visualSimilarity,
} from "./creative-media.mjs";
import {
  loadMusicCatalogue,
  selectMusicTrack,
} from "./music-library.mjs";
import {
  createCampaignStatus,
  transitionCampaignStatus,
  campaignStatusSummary,
} from "./campaign-state.mjs";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const NOW = new Date("2026-12-13T12:00:00Z");

const brief = {
  campaignId: "phase71-test",
  brand: "clearskin-ai",
  productOrTopic: "skin barrier repair",
  objective: "education",
  audience: "skincare beginners",
  platforms: ["tiktok", "instagram"],
  durationDays: 14,
  category: "skincare",
  researchQueries: ["skin barrier"],
};

const brand = {
  id: "clearskin-ai",
  name: "ClearSkin AI",
  voice: { tone: ["calm", "clinical"], avoid: ["miracle cures"] },
  copy: { hashtags: ["#skincare"] },
  endCard: { cta: "Search: ClearSkin AI" },
};

const liveResearch = {
  status: "live",
  statusLabel: "live public sources",
  signals: { status: "live-derived", searchDemand: 0.7, freshness: 0.8, competition: 0.4 },
};

function researchWith(items, overrides = {}) {
  return {
    schemaVersion: 1,
    status: "live",
    statusLabel: "live public sources",
    reused: false,
    query: "skin barrier",
    sources: [{ id: "googlenews", label: "Google News RSS", status: "ok", itemCount: items.length }],
    collectedAt: NOW.toISOString(),
    itemCount: items.length,
    newestPublishedAt: items[0]?.publishedAt ?? null,
    newestAgeDays: 1,
    items,
    signals: liveResearch.signals,
    caveats: [],
    aiUsed: false,
    generationMode: "deterministic-heuristics",
    ...overrides,
  };
}

function item(title, daysAgo = 1, source = "googlenews") {
  return {
    title,
    url: `https://example.com/${encodeURIComponent(title)}`,
    source,
    sourceLabel: "Google News RSS",
    publishedAt: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(),
    ageDays: daysAgo,
    heat: null,
  };
}

test("trend evidence separates verified, stale and editorial suggestions without platform metrics", () => {
  const research = researchWith([
    item("Skin barrier repair: what dermatologists say", 1),
    item("Why your skin barrier repair routine is failing", 2),
    item("Retinol and a damaged skin barrier", 21),
  ]);

  const intelligence = buildTrendIntelligence({
    research,
    category: "skincare",
    topic: "skin barrier repair",
    platform: "tiktok",
    now: NOW,
  });

  assert.equal(intelligence.verifiedTrends.length >= 1, true);
  assert.equal(intelligence.verifiedTrends[0].key, "barrier-repair");
  assert.equal(intelligence.verifiedTrends[0].evidence.length, 2);
  assert.equal(intelligence.staleSignals.length >= 1, true);
  assert.equal(intelligence.editorialSuggestions.length, 3);
  assert.equal(intelligence.editorialSuggestions.every((entry) => entry.confidence === "editorial"), true);
  assert.equal(intelligence.editorialSuggestions.every((entry) => entry.evidenceCount === 0), true);
  assert.equal(intelligence.platformObservations[0].platform, "tiktok");
  assert.equal(intelligence.platformObservations[0].status, "unavailable");
  assert.equal(intelligence.platformObservations[0].observations.length, 0);
  assert.match(intelligence.confidencePolicy, /No platform metrics/);
});

test("unavailable trend sources produce an explicit fallback, never invented signals", () => {
  const research = researchWith([], {
    status: "unavailable",
    statusLabel: "unavailable",
    sources: [{ id: "googlenews", label: "Google News RSS", status: "failed", itemCount: 0, error: "network" }],
  });

  const intelligence = buildTrendIntelligence({
    research,
    category: "skincare",
    topic: "skin barrier repair",
    platform: "instagram",
    now: NOW,
  });

  assert.equal(intelligence.verifiedTrends.length, 0);
  assert.equal(intelligence.emergingSignals.length, 0);
  assert.equal(intelligence.editorialSuggestions.length, 3);
  assert.equal(intelligence.sourceAccess[0].status, "failed");
  assert.equal(intelligence.platformObservations[0].status, "unavailable");
  assert.match(intelligence.platformObservations[0].reason, /Graph API|not configured/);
});

test("declining opportunities require previous snapshot evidence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "trend-history-"));
  const file = path.join(directory, "trend.json");
  const first = buildTrendIntelligence({
    research: researchWith([
      item("Skin barrier repair trend one", 1),
      item("Skin barrier repair trend two", 2),
      item("Skin barrier repair trend three", 3),
    ]),
    category: "skincare",
    topic: "skin barrier repair",
    platform: "tiktok",
    now: NOW,
  });
  await recordTrendSnapshot({ file, intelligence: first, now: NOW });

  const second = buildTrendIntelligence({
    research: researchWith([item("Skin barrier repair is still being discussed", 1)]),
    category: "skincare",
    topic: "skin barrier repair",
    platform: "tiktok",
    now: new Date(NOW.getTime() + 86_400_000),
    history: await loadTrendHistory(file),
  });

  assert.equal(second.historyUsed, true);
  assert.equal(second.decliningOpportunities.length, 1);
  assert.equal(second.decliningOpportunities[0].key, "barrier-repair");
  assert.match(second.decliningOpportunities[0].direction, /declining/);
  assert.equal(second.decliningOpportunities[0].previous.previousCount, 3);
});

test("history penalises a repeated hook and selects a differentiated candidate", () => {
  const base = planConcepts({
    brief,
    brand,
    research: liveResearch,
    eligibleClipCount: 4,
    count: 3,
    date: "2026-12-13",
    now: NOW,
  });
  const history = {
    schemaVersion: 1,
    campaigns: [
      {
        campaignId: "previous-campaign",
        at: "2026-12-12T12:00:00Z",
        hookKey: null,
        conceptHookKey: creativeKey(base.selection.selected.hook.text),
        structure: base.selection.selected.structureLabel,
        topicKey: creativeKey(brief.productOrTopic),
      },
    ],
  };

  const rerun = planConcepts({
    brief,
    brand,
    research: liveResearch,
    eligibleClipCount: 4,
    count: 3,
    date: "2026-12-13",
    now: NOW,
    history,
  });

  assert.notEqual(rerun.selection.selected.hook.text, base.selection.selected.hook.text);
  assert.equal(rerun.selection.selected.evaluation.history.hookReused, false);
  assert.ok(rerun.rejectedRepeatedHooks.length >= 1);
  assert.equal(new Set(rerun.candidates.map((concept) => creativeKey(concept.hook.text))).size, rerun.candidates.length);
  assert.equal(new Set(rerun.candidates.map((concept) => concept.structure)).size, rerun.candidates.length);
  assert.ok(rerun.selection.reasons.some((reason) => /history|repetition/i.test(reason)));
});

test("campaign history is deduplicated and exposes recent music", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "campaign-history-"));
  const file = path.join(directory, "history.json");
  const entry = {
    campaignId: "same-campaign",
    at: NOW.toISOString(),
    topic: "skin barrier repair",
    hookText: "The step almost everyone skips.",
    scriptHeadlines: ["The step almost everyone skips.", "Why it matters."],
    assets: [{ filename: "clip-a.mp4", creator: "A Creator" }],
    musicTrackIds: ["mixkit-443"],
  };

  await recordCampaignHistory({ file, entry });
  await recordCampaignHistory({ file, entry: { ...entry, at: "2026-12-13T13:00:00Z" } });
  const history = await loadCampaignHistory(file);

  assert.equal(history.campaigns.length, 1);
  assert.equal(history.campaigns[0].hookKey, creativeKey(entry.hookText));
  assert.equal(history.campaigns[0].publishingEnabled, false);
  assert.equal(recentMusicUse(history, { now: NOW }).length, 1);
});

test("visual similarity is an explicit metadata proxy and flags repeated composition", () => {
  const left = {
    width: 1080,
    height: 1920,
    durationSeconds: 6,
    motionStability: { medianTrackingConfidence: 0.9 },
  };
  const right = {
    width: 1080,
    height: 1920,
    durationSeconds: 6.2,
    motionStability: { medianTrackingConfidence: 0.88 },
  };
  const different = {
    width: 1920,
    height: 1080,
    durationSeconds: 24,
    motionStability: { medianTrackingConfidence: 0.4 },
  };

  assert.equal(compositionSignature(left), "portrait:0.56:1");
  assert.ok(visualSimilarity(left, right) >= 0.9);
  assert.ok(visualSimilarity(left, different) < visualSimilarity(left, right));
});

test("recent music use penalises the same track and prefers an eligible alternative", async () => {
  const catalogue = await loadMusicCatalogue(
    path.join(PROJECT_ROOT, "services/orchestrator/data/music-catalog.json"),
  );
  const base = selectMusicTrack({
    catalogue,
    formatId: "educational-problem-solution",
    platform: "tiktok",
    durationSeconds: 21,
    now: NOW,
  });
  const repeatAware = selectMusicTrack({
    catalogue,
    formatId: "educational-problem-solution",
    platform: "tiktok",
    durationSeconds: 21,
    recentTrackIds: [{ trackId: base.track.trackId, at: "2026-12-12T12:00:00Z" }],
    now: NOW,
  });

  assert.equal(base.mode, "real");
  assert.equal(repeatAware.mode, "real");
  assert.notEqual(repeatAware.track.trackId, base.track.trackId);
  assert.ok(repeatAware.score < base.score);
});

test("unsupported music destinations fall back without exporting restricted audio", async () => {
  const catalogue = await loadMusicCatalogue(
    path.join(PROJECT_ROOT, "services/orchestrator/data/music-catalog.json"),
  );
  const selection = selectMusicTrack({
    catalogue,
    formatId: "educational-problem-solution",
    platform: "myspace",
    durationSeconds: 21,
    now: NOW,
  });

  assert.equal(selection.mode, "synthesized");
  assert.equal(selection.track, null);
  assert.match(selection.reasons.join(" "), /Unsupported destination/);
});

test("campaign status follows the required linear lifecycle and never enables publishing", () => {
  let status = createCampaignStatus({ campaignId: "state-test", now: NOW });
  assert.equal(status.current, "research");
  assert.equal(status.publishingEnabled, false);
  assert.equal(status.schedulingEnabled, false);

  for (const next of ["concepts", "planned", "production", "quality_review", "approval_required"]) {
    status = transitionCampaignStatus({ status, next, now: NOW });
    assert.equal(status.current, next);
    assert.equal(status.publishingEnabled, false);
    assert.equal(status.schedulingEnabled, false);
    assert.equal(status.approvalRequired, true);
  }

  assert.throws(
    () => transitionCampaignStatus({ status, next: "approval_required", now: NOW }),
    /terminal/,
  );
  assert.equal(campaignStatusSummary(status).blockedSteps.length, 2);
});

test("a skipped lifecycle state is rejected instead of being silently repaired", () => {
  const status = createCampaignStatus({ campaignId: "state-test", now: NOW });
  assert.throws(
    () => transitionCampaignStatus({ status, next: "production", now: NOW }),
    /Invalid campaign transition/,
  );
});
