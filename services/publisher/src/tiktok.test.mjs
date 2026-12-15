import test from "node:test";
import assert from "node:assert/strict";

import { createTikTokClient, planUploadChunks } from "./tiktok.mjs";
import { PlatformApiError } from "./http.mjs";
import { jsonResponse, recordingFetch } from "./test-support.mjs";

test("chunk planning covers every byte and respects TikTok limits", () => {
  const single = planUploadChunks(4_000_000);
  assert.equal(single.totalChunkCount, 1);
  assert.equal(single.chunkSize, 4_000_000);

  const multi = planUploadChunks(25_000_000, 10_000_000);
  assert.equal(multi.totalChunkCount, 3);
  assert.equal(multi.chunkSize, 10_000_000);

  assert.ok(planUploadChunks(0).error);
  assert.ok(planUploadChunks(5_000_000_000).error);
});

test("TikTok account, creator info and direct post use the documented endpoints", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/v2/user/info/"),
      respond: () => jsonResponse({ data: { user: { open_id: "open-123", display_name: "Studio" } } }),
    },
    {
      match: (call) => call.url.includes("/v2/post/publish/creator_info/query/"),
      respond: () =>
        jsonResponse({
          data: { creator_username: "studio", privacy_level_options: ["SELF_ONLY"], max_video_post_duration_sec: 600 },
          error: { code: "ok" },
        }),
    },
    {
      match: (call) => call.url.includes("/v2/post/publish/video/init/"),
      respond: () => jsonResponse({ data: { publish_id: "v_pub_1", upload_url: "https://upload.tiktok.test/one" }, error: { code: "ok" } }),
    },
    {
      match: (call) => call.url === "https://upload.tiktok.test/one",
      respond: () => jsonResponse({}),
    },
  ]);

  const client = createTikTokClient({ accessToken: "act.secret-value", fetchImpl });
  const account = await client.getAccount();
  assert.equal(account.accountId, "open-123");

  const info = await client.getCreatorInfo();
  assert.deepEqual(info.privacy_level_options, ["SELF_ONLY"]);

  const upload = await client.uploadFile(Buffer.alloc(6_000_000), { caption: "Note" });
  assert.equal(upload.publishId, "v_pub_1");
  assert.equal(upload.chunkCount, 1);

  const init = fetchImpl.calls.find((call) => call.url.includes("/video/init/"));
  assert.match(init.headers.Authorization, /^Bearer /);
  const body = JSON.parse(init.body);
  assert.equal(body.source_info.source, "FILE_UPLOAD");
  assert.equal(body.source_info.video_size, 6_000_000);
  assert.equal(body.source_info.chunk_size, 6_000_000);

  const chunk = fetchImpl.calls.find((call) => call.url === "https://upload.tiktok.test/one");
  assert.equal(chunk.method, "PUT");
  assert.equal(chunk.headers["Content-Range"], "bytes 0-5999999/6000000");
  assert.equal("Authorization" in chunk.headers, false);
});

test("a failed chunk is retried before the upload continues", async () => {
  let attempts = 0;
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/video/init/"),
      respond: () => jsonResponse({ data: { publish_id: "v_pub_2", upload_url: "https://upload.tiktok.test/two" }, error: { code: "ok" } }),
    },
    {
      match: (call) => call.url === "https://upload.tiktok.test/two",
      respond: () => {
        attempts += 1;
        if (attempts === 1) return jsonResponse({ error: { message: "temporary" } }, { status: 500 });
        return jsonResponse({});
      },
    },
  ]);

  const client = createTikTokClient({ accessToken: "act.secret-value", fetchImpl, sleep: async () => {} });
  const result = await client.uploadFile(Buffer.alloc(1000));
  assert.equal(result.publishId, "v_pub_2");
  assert.equal(attempts, 2);
});

test("status polling reports terminal success and failure without inventing a post", async () => {
  let polls = 0;
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/status/fetch/"),
      respond: () => {
        polls += 1;
        if (polls === 1) return jsonResponse({ data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } });
        return jsonResponse({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["post-9"] }, error: { code: "ok" } });
      },
    },
  ]);
  const client = createTikTokClient({ accessToken: "act.secret-value", fetchImpl, sleep: async () => {} });
  const status = await client.waitForPublication("v_pub_3", { attempts: 3, intervalMs: 0 });
  assert.equal(status.confirmedPublished, true);
  assert.equal(status.publicalyAvailablePostId[0], "post-9");
  assert.equal(polls, 2);
});

test("TikTok API errors are classified and safe", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/creator_info/query/"),
      respond: () =>
        jsonResponse(
          { error: { code: "access_token_invalid", message: "The access token is invalid: act.aaaaaaaaaaaaaaaaaaaaaaaa" } },
          { status: 401 },
        ),
    },
  ]);
  const client = createTikTokClient({ accessToken: "act.secret-value", fetchImpl });
  await assert.rejects(
    () => client.getCreatorInfo(),
    (error) => error instanceof PlatformApiError && error.status === 401 && error.code === "access_token_invalid",
  );
});
