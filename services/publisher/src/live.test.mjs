import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createLivePublisher, liveReadiness } from "./live.mjs";

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => (body === null ? "" : JSON.stringify(body)),
  };
}

async function tempVideo() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "live-test-"));
  const file = path.join(dir, "video.mp4");
  await writeFile(file, Buffer.alloc(1024, 1));
  return file;
}

test("liveReadiness reports missing names only", () => {
  const report = liveReadiness({ YOUTUBE_CLIENT_ID: "id", YOUTUBE_CLIENT_SECRET: "secret", YOUTUBE_REFRESH_TOKEN: "refresh" });
  assert.deepEqual(report.youtube, { ready: true, missing: [] });
  assert.deepEqual(report.tiktok.missing, ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REFRESH_TOKEN"]);
  assert.equal(report.instagram.ready, false);
});

test("publishes a YouTube Short with a refreshed token", async () => {
  const videoPath = await tempVideo();
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? "GET" });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return jsonResponse({ access_token: "yt-access", expires_in: 3600 });
    }
    if (String(url).startsWith("https://www.googleapis.com/upload/youtube/v3/videos") && options.method === "POST") {
      return jsonResponse(null, { status: 200, headers: { location: "https://upload.example/session" } });
    }
    if (String(url) === "https://upload.example/session") {
      return jsonResponse({ id: "yt-123", status: { uploadStatus: "uploaded" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const publisher = createLivePublisher({
    env: { YOUTUBE_CLIENT_ID: "id", YOUTUBE_CLIENT_SECRET: "secret", YOUTUBE_REFRESH_TOKEN: "refresh" },
    fetchImpl,
  });
  const result = await publisher.publish({
    platform: "youtube",
    videoPath,
    caption: "Know your skin.\n\nSearch: ClearSkin AI",
    title: "Know your skin",
    privacyStatus: "public",
  });

  assert.equal(result.published, true);
  assert.equal(result.platformPostId, "yt-123");
  assert.equal(result.url, "https://www.youtube.com/shorts/yt-123");
  const upload = calls.find((call) => call.url.includes("upload/youtube/v3/videos"));
  assert.ok(upload);
});

test("publishes a TikTok post only after PUBLISH_COMPLETE", async () => {
  const videoPath = await tempVideo();
  let uploadUrl = null;
  const sentRefreshTokens = [];
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target === "https://open.tiktokapis.com/v2/oauth/token/") {
      sentRefreshTokens.push(new URLSearchParams(String(options.body ?? "")).get("refresh_token"));
      return jsonResponse({ access_token: "tt-access", expires_in: 3600, refresh_token: `refresh-${sentRefreshTokens.length + 1}`, refresh_expires_in: 1000 });
    }
    if (target.endsWith("/v2/post/publish/video/init/")) {
      uploadUrl = "https://upload.tiktok.example/chunk";
      return jsonResponse({ data: { upload_url: uploadUrl, publish_id: "pub-1" } });
    }
    if (target === uploadUrl) return jsonResponse({});
    if (target.endsWith("/v2/post/publish/status/fetch/")) {
      return jsonResponse({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: "tt-post-9" } });
    }
    throw new Error(`unexpected fetch ${url} ${options.method}`);
  };

  const rotated = [];
  const publisher = createLivePublisher({
    env: { TIKTOK_CLIENT_KEY: "key", TIKTOK_CLIENT_SECRET: "secret", TIKTOK_REFRESH_TOKEN: "refresh" },
    fetchImpl,
    onTikTokRefreshToken: async (token) => rotated.push(token),
  });
  const result = await publisher.publish({
    platform: "tiktok",
    videoPath,
    caption: "Know your skin.",
    privacyLevel: "PUBLIC_TO_EVERYONE",
  });

  assert.equal(result.published, true);
  assert.equal(result.platformPostId, "tt-post-9");
  assert.deepEqual(rotated, ["refresh-2"]);
  assert.equal("refreshToken" in result, false);

  // A second post in the same run uses the rotated token, not the original.
  const second = await publisher.publish({ platform: "tiktok", videoPath, caption: "Know your skin." });
  assert.equal(second.published, true);
  assert.deepEqual(sentRefreshTokens, ["refresh", "refresh-2"]);
  assert.deepEqual(rotated, ["refresh-2", "refresh-3"]);
});

test("publishes a Facebook Reel with resumable binary upload", async () => {
  const videoPath = await tempVideo();
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/video_reels") && String(options.body ?? "").includes("upload_phase=start")) {
      return jsonResponse({ video_id: "fb-777", upload_url: "https://rupload.facebook.com/video-upload/v27.0/fb-777" });
    }
    if (target === "https://rupload.facebook.com/video-upload/v27.0/fb-777") {
      return jsonResponse({ success: true });
    }
    if (target.includes("/video_reels") && String(options.body ?? "").includes("upload_phase=finish")) {
      return jsonResponse({ success: true });
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const publisher = createLivePublisher({
    env: { FACEBOOK_PAGE_ID: "page-1", FACEBOOK_PAGE_ACCESS_TOKEN: "page-token" },
    fetchImpl,
  });
  const result = await publisher.publish({ platform: "facebook", videoPath, caption: "Know your skin." });

  assert.equal(result.published, true);
  assert.equal(result.platformPostId, "fb-777");
  assert.equal(result.url, "https://www.facebook.com/reel/fb-777");
});

test("publishes an Instagram Reel from a public HTTPS URL", async () => {
  const videoPath = await tempVideo();
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/me/accounts")) {
      return jsonResponse({ data: [{ id: "page-1", name: "Page", instagram_business_account: { id: "ig-1", username: "clearskin" } }] });
    }
    if (target.includes("/ig-1/media_publish")) return jsonResponse({ id: "ig-media-1" });
    if (target.includes("/ig-1/media") && options.method === "POST") return jsonResponse({ id: "container-1" });
    if (target.includes("/container-1")) return jsonResponse({ status_code: "FINISHED" });
    if (target.includes("/ig-media-1")) return jsonResponse({ id: "ig-media-1", permalink: "https://www.instagram.com/reel/abc/" });
    throw new Error(`unexpected fetch ${url}`);
  };

  const publisher = createLivePublisher({ env: { META_ACCESS_TOKEN: "meta-token" }, fetchImpl });
  const blocked = await publisher.publish({ platform: "instagram", videoPath, caption: "Know your skin." });
  assert.equal(blocked.published, false);
  assert.match(blocked.reasons[0], /public HTTPS video URL/);

  const result = await publisher.publish({
    platform: "instagram",
    videoPath,
    caption: "Know your skin.",
    publicMediaUrl: "https://media.example/video.mp4",
  });
  assert.equal(result.published, true);
  assert.equal(result.platformPostId, "ig-media-1");
  assert.equal(result.url, "https://www.instagram.com/reel/abc/");
});

test("a missing credential returns a refusal instead of throwing", async () => {
  const videoPath = await tempVideo();
  const publisher = createLivePublisher({ env: {}, fetchImpl: async () => jsonResponse({}, { status: 500 }) });
  const result = await publisher.publish({ platform: "youtube", videoPath, caption: "Hello" });
  assert.equal(result.published, false);
  assert.match(result.reasons[0], /incomplete/);
});
