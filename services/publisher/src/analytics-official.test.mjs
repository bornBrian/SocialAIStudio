import test from "node:test";
import assert from "node:assert/strict";

import { fetchOfficialAnalytics, retrieveAnalytics } from "./analytics-official.mjs";
import { jsonResponse, recordingFetch } from "./test-support.mjs";

test("official analytics retrieval is closed by policy and makes no request", async () => {
  const fetchImpl = recordingFetch([]);
  const result = await retrieveAnalytics({ platform: "tiktok", accessToken: "token", campaignId: "c1", publicationId: "p1", fetchImpl });
  assert.equal(result.status, 409);
  assert.equal(result.blocked, true);
  assert.equal(fetchImpl.calls.length, 0);
});

test("TikTok values are mapped only when the platform returns them", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/v2/video/list/"),
      respond: () =>
        jsonResponse({
          data: { videos: [{ id: "p1", view_count: 120, like_count: 10, comment_count: 2, share_count: 1, create_time: 1 }] },
          error: { code: "ok" },
        }),
    },
  ]);
  const result = await fetchOfficialAnalytics({
    platform: "tiktok",
    accessToken: "token",
    campaignId: "campaign-1",
    publicationId: "p1",
    fetchImpl,
    now: new Date("2026-12-14T10:00:00.000Z"),
  });
  assert.equal(result.record.metrics.views, 120);
  assert.equal(result.record.metrics.likes, 10);
  assert.equal(result.record.measuredAt, "2026-12-14T10:00:00.000Z");
  assert.equal("reach" in result.record.metrics, false);
});

test("YouTube statistics keep only reported counts", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/youtube/v3/videos"),
      respond: () => jsonResponse({ items: [{ id: "v1", statistics: { viewCount: "50", likeCount: "3" } }] }),
    },
  ]);
  const result = await fetchOfficialAnalytics({
    platform: "youtube",
    accessToken: "token",
    campaignId: "campaign-1",
    publicationId: "v1",
    fetchImpl,
  });
  assert.deepEqual(result.record.metrics, { views: 50, likes: 3 });
});

test("Instagram insights map views, reach and saves without inventing zeros", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/insights"),
      respond: () =>
        jsonResponse({
          data: [
            { name: "views", values: [{ value: 400 }] },
            { name: "reach", values: [{ value: 250 }] },
            { name: "saved", values: [{ value: 20 }] },
          ],
        }),
    },
  ]);
  const result = await fetchOfficialAnalytics({
    platform: "instagram",
    accessToken: "token",
    campaignId: "campaign-1",
    publicationId: "media-1",
    fetchImpl,
  });
  assert.deepEqual(result.record.metrics, { views: 400, reach: 250, saves: 20 });
  assert.equal("likes" in result.record.metrics, false);
});

test("an unavailable post is reported as unavailable, not zero", async () => {
  const fetchImpl = recordingFetch([
    { match: (call) => call.url.includes("/v2/video/list/"), respond: () => jsonResponse({ data: { videos: [] }, error: { code: "ok" } }) },
  ]);
  const result = await fetchOfficialAnalytics({
    platform: "tiktok",
    accessToken: "token",
    campaignId: "campaign-1",
    publicationId: "missing",
    fetchImpl,
  });
  assert.equal(result.record, null);
  assert.match(result.reason, /not returned/);
});
