import test from "node:test";
import assert from "node:assert/strict";

import {
  applyStudy,
  campaignIdFor,
  dueSlots,
  formatsForObjective,
  parseAutopilotConfig,
  pickFormat,
  pickTopic,
  plannedSlots,
  recentTopicIds,
  scoreMetrics,
} from "./autopilot.mjs";

function baseConfig(overrides = {}) {
  return {
    brand: "clearskin-ai",
    audience: "18-34 skincare beginners",
    postsPerDay: 2,
    slotHours: [9, 15, 21],
    platforms: ["youtube", "tiktok"],
    topics: [
      { id: "barrier", topic: "skin barrier", queries: ["skin barrier"] },
      { id: "sunscreen", topic: "daily sunscreen", queries: ["sunscreen"] },
    ],
    ...overrides,
  };
}

test("parseAutopilotConfig normalises a valid config", () => {
  const parsed = parseAutopilotConfig(baseConfig({ liveEnabled: true, approver: "Owner" }));
  assert.equal(parsed.postsPerDay, 2);
  assert.deepEqual(parsed.slotHours, [9, 15, 21]);
  assert.equal(parsed.liveEnabled, true);
  assert.equal(parsed.formats.length > 0, true);
  assert.equal(parsed.privacy.tiktokPrivacyLevel, "SELF_ONLY");
});

test("parseAutopilotConfig rejects unsafe values", () => {
  assert.throws(
    () => parseAutopilotConfig(baseConfig({ postsPerDay: 9 })),
    /postsPerDay must be an integer between 1 and 6/,
  );
  assert.throws(() => parseAutopilotConfig(baseConfig({ platforms: ["myspace"] })), /unsupported platform/);
  assert.throws(() => parseAutopilotConfig(baseConfig({ slotHours: [9] })), /at least postsPerDay/);
  assert.throws(() => parseAutopilotConfig(baseConfig({ topics: [] })), /at least one topic/);
});

test("plannedSlots uses postsPerDay and keeps enough hours", () => {
  const config = parseAutopilotConfig(baseConfig());
  assert.deepEqual(
    plannedSlots(config, "2026-12-16").map((slot) => slot.slot),
    ["09:00", "15:00"],
  );
});

test("dueSlots only returns pending slots inside the grace window", () => {
  const config = parseAutopilotConfig(baseConfig());
  const now = new Date("2026-12-16T09:10:00.000Z");
  const first = dueSlots({ config, state: null, now });
  assert.equal(first.created, true);
  assert.deepEqual(first.due.map((slot) => slot.slot), ["09:00"]);

  // The 09:00 run finishes; 15:00 is not due yet.
  first.state.days["2026-12-16"].slots[0].status = "done";
  const later = dueSlots({ config, state: first.state, now: new Date("2026-12-16T14:00:00.000Z") });
  assert.deepEqual(later.due, []);

  // The 15:00 slot is due at 15:30.
  const due = dueSlots({ config, state: first.state, now: new Date("2026-12-16T15:30:00.000Z") });
  assert.deepEqual(due.due.map((slot) => slot.slot), ["15:00"]);

  // Too late for the grace window: 22:30 is 7.5 hours after 15:00.
  const late = dueSlots({ config, state: first.state, now: new Date("2026-12-16T22:30:00.000Z") });
  assert.deepEqual(late.due, []);
});

test("pickTopic prefers learned score and skips recent topics", () => {
  const topics = baseConfig().topics;
  assert.equal(pickTopic({ topics, scores: { barrier: 100, sunscreen: 200 } }).id, "sunscreen");
  assert.equal(pickTopic({ topics, scores: { barrier: 100, sunscreen: 200 }, recentTopicIds: ["sunscreen"] }).id, "barrier");
  assert.equal(
    pickTopic({ topics, scores: { barrier: 100, sunscreen: 200 }, recentTopicIds: ["sunscreen", "barrier"] }).id,
    "sunscreen",
    "when every topic is recent the best learned score wins",
  );
  assert.equal(pickTopic({ topics, scores: {} }).id, "barrier");
});

test("formatsForObjective keeps only formats the planner accepts", () => {
  assert.deepEqual(formatsForObjective("education", ["educational-problem-solution", "trend-responsive", "relatable-meme"]), [
    "educational-problem-solution",
  ]);
  assert.deepEqual(formatsForObjective("awareness", ["myth-vs-fact", "cinematic-story", "trend-responsive", "product-demonstration"]), [
    "myth-vs-fact",
    "cinematic-story",
  ]);
  assert.equal(formatsForObjective("awareness", []).includes("trend-responsive"), false);
  assert.equal(formatsForObjective("awareness", []).includes("product-demonstration"), false);
});

test("pickFormat chooses the least used recent format", () => {
  const formats = ["myth-vs-fact", "short-form-tips"];
  assert.equal(pickFormat({ formats, formatHistory: ["myth-vs-fact", "myth-vs-fact", "short-form-tips"] }), "short-form-tips");
  assert.equal(pickFormat({ formats, formatHistory: [] }), "myth-vs-fact");
});

test("campaignIdFor is a valid lowercase slug of at most 60 characters", () => {
  const id = campaignIdFor({ brand: "clearskin-ai", date: "2026-12-16", slot: "09:00" });
  assert.equal(id, "clearskin-ai-auto-20261216-0900");
  assert.ok(id.length <= 60);
  assert.match(id, /^[a-z0-9][a-z0-9-]*$/);
});

test("applyStudy updates measured posts and blends topic scores", () => {
  const state = {
    posts: [
      { platform: "youtube", platformPostId: "yt-1", topicId: "barrier" },
      { platform: "youtube", platformPostId: "yt-2", topicId: "sunscreen" },
    ],
    topicScores: { barrier: 10 },
  };
  const result = applyStudy({
    state,
    studiedAt: "2026-12-17T00:00:00.000Z",
    stats: [
      { platform: "youtube", platformPostId: "yt-1", metrics: { views: 1000, likes: 20, comments: 2 } },
      { platform: "youtube", platformPostId: "yt-2", metrics: { views: 100, likes: 1, comments: 0 } },
      { platform: "youtube", platformPostId: "missing", metrics: { views: 9999 } },
    ],
  });
  assert.equal(result.matched, 2);
  assert.equal(result.state.posts[0].score, 1140);
  assert.equal(result.state.topicScores.barrier, 575);
  assert.equal(result.state.topicScores.sunscreen, 105);
  assert.equal(result.state.lastStudiedAt, "2026-12-17T00:00:00.000Z");
  assert.equal(state.posts[0].metrics, undefined, "input state is not mutated");
});

test("scoreMetrics and recentTopicIds are stable", () => {
  assert.equal(scoreMetrics({ views: 10, likes: 2, comments: 1 }), 40);
  const ids = recentTopicIds({
    posts: [
      { topicId: "a" },
      { topicId: "b", platformPostId: "x" },
      { topicId: "c" },
    ],
  });
  assert.deepEqual(ids, ["c", "b", "a"]);
});
