import test from "node:test";
import assert from "node:assert/strict";

import { createYouTubeClient } from "./youtube.mjs";
import { PlatformApiError } from "./http.mjs";
import { jsonResponse, recordingFetch } from "./test-support.mjs";

test("YouTube resolves the authorised channel", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/youtube/v3/channels"),
      respond: () => jsonResponse({ items: [{ id: "channel-1", snippet: { title: "Studio" } }] }),
    },
  ]);
  const client = createYouTubeClient({ accessToken: "google-secret", fetchImpl });
  assert.deepEqual(await client.getChannel(), { accountId: "channel-1", displayName: "Studio" });
});

test("resumable upload sends chunks and records the returned video id", async () => {
  let puts = 0;
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("uploadType=resumable"),
      respond: () =>
        new Response(null, {
          status: 200,
          headers: { location: "https://upload.youtube.test/session-1" },
        }),
    },
    {
      match: (call) => call.url === "https://upload.youtube.test/session-1",
      respond: () => {
        puts += 1;
        if (puts === 1) return new Response(null, { status: 308, headers: { range: "bytes=0-3" } });
        return jsonResponse({ id: "video-1", status: { uploadStatus: "uploaded" } }, { status: 201 });
      },
    },
  ]);

  const client = createYouTubeClient({ accessToken: "google-secret", fetchImpl });
  const result = await client.uploadVideo(Buffer.alloc(8), {
    title: "A Short",
    description: "Description",
    tags: ["#Shorts"],
    privacyStatus: "private",
    chunkSize: 4,
  });

  assert.equal(result.videoId, "video-1");
  assert.equal(result.confirmed, true);
  assert.equal(
    fetchImpl.calls.filter((call) => call.url === "https://upload.youtube.test/session-1").length,
    2,
  );

  const init = fetchImpl.calls.find((call) => call.url.includes("uploadType=resumable"));
  assert.equal(init.headers["X-Upload-Content-Length"], "8");
  assert.equal(init.headers["X-Upload-Content-Type"], "video/mp4");
  const metadata = JSON.parse(init.body);
  assert.equal(metadata.status.privacyStatus, "private");
  assert.equal(metadata.snippet.title, "A Short");

  const final = fetchImpl.calls.filter((call) => call.url === "https://upload.youtube.test/session-1")[1];
  assert.equal(final.headers["Content-Range"], "bytes 4-7/8");
});

test("a quota error is not retried and stays explicit", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("uploadType=resumable"),
      respond: () =>
        jsonResponse(
          { error: { message: "Quota exceeded", errors: [{ reason: "quotaExceeded" }] } },
          { status: 403 },
        ),
    },
  ]);
  const client = createYouTubeClient({ accessToken: "google-secret", fetchImpl });
  await assert.rejects(
    () => client.startResumableUpload({ bytes: 10, title: "x" }),
    (error) => error instanceof PlatformApiError && error.code === "quotaExceeded" && error.retryable === false,
  );
});

test("video status reads use the Data API and never invent statistics", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/youtube/v3/videos"),
      respond: () => jsonResponse({ items: [{ id: "video-1", status: { uploadStatus: "processed", privacyStatus: "private" }, statistics: { viewCount: "10" } }] }),
    },
  ]);
  const client = createYouTubeClient({ accessToken: "google-secret", fetchImpl });
  const video = await client.getVideo("video-1");
  assert.equal(video.id, "video-1");
  assert.equal(video.statistics.viewCount, "10");
  assert.equal("likeCount" in video.statistics, false);
});
