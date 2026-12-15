import test from "node:test";
import assert from "node:assert/strict";

import { createInstagramClient } from "./instagram.mjs";
import { PlatformApiError } from "./http.mjs";
import { jsonResponse, recordingFetch } from "./test-support.mjs";

test("Instagram resolves the professional account through its Facebook Page", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/me/accounts"),
      respond: () =>
        jsonResponse({
          data: [
            { id: "page-1", name: "Page", instagram_business_account: { id: "ig-9", username: "studio" } },
          ],
        }),
    },
  ]);

  const client = createInstagramClient({ accessToken: "ig-secret-token", fetchImpl });
  const account = await client.getProfessionalAccount();
  assert.equal(account.accountId, "ig-9");
  assert.equal(account.username, "studio");
  assert.match(fetchImpl.calls[0].url, /fields=id%2Cname%2Cinstagram_business_account/);
});

test("a missing professional account is an explicit failure", async () => {
  const fetchImpl = recordingFetch([
    { match: (call) => call.url.includes("/me/accounts"), respond: () => jsonResponse({ data: [] }) },
  ]);
  const client = createInstagramClient({ accessToken: "ig-secret-token", fetchImpl });
  await assert.rejects(
    () => client.getProfessionalAccount(),
    (error) => error instanceof PlatformApiError && error.code === "no_professional_account",
  );
});

test("a Reel waits for FINISHED, publishes the container and keeps the confirmed media id", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => /\/ig-9\/media(\?|$)/.test(call.url) && call.method === "POST",
      respond: () => jsonResponse({ id: "container-1" }),
    },
    {
      match: (call) => call.url.includes("/container-1") && call.method === "GET",
      respond: () => jsonResponse({ id: "container-1", status_code: "IN_PROGRESS", status: "processing" }),
    },
    {
      match: (call) => call.url.includes("/media_publish") && call.method === "POST",
      respond: () => jsonResponse({ id: "media-1" }),
    },
    {
      match: (call) => call.url.includes("/media-1") && call.method === "GET",
      respond: () => jsonResponse({ id: "media-1", permalink: "https://instagram.test/p/1", media_type: "VIDEO" }),
    },
  ]);

  // Replace the first match order so the second call becomes FINISHED.
  let statusCalls = 0;
  fetchImpl.mockRoutes = true;
  const wrapped = async (url, options = {}) => {
    if (String(url).includes("/container-1") && (options.method ?? "GET") === "GET") {
      statusCalls += 1;
      return jsonResponse({
        id: "container-1",
        status_code: statusCalls === 1 ? "IN_PROGRESS" : "FINISHED",
        status: statusCalls === 1 ? "processing" : "ready",
      });
    }
    return fetchImpl(url, options);
  };

  const client = createInstagramClient({ accessToken: "ig-secret-token", fetchImpl: wrapped, sleep: async () => {} });
  const result = await client.publishReel({
    igUserId: "ig-9",
    videoUrl: "https://media.example.test/reel.mp4",
    caption: "A caption",
  });
  assert.equal(result.mediaId, "media-1");
  assert.equal(result.confirmed, true);
  assert.equal(result.containerId, "container-1");
  assert.equal(result.permalink, "https://instagram.test/p/1");
  assert.ok(statusCalls >= 2);

  const container = fetchImpl.calls.find((call) => call.url.includes("/ig-9/media"));
  assert.match(container.body, /media_type=REELS/);
});

test("Instagram refuses a local or insecure media URL before a network call", async () => {
  const fetchImpl = recordingFetch([]);
  const client = createInstagramClient({ accessToken: "ig-secret-token", fetchImpl });
  await assert.rejects(
    () => client.createReelContainer({ igUserId: "ig-9", videoUrl: "http://127.0.0.1/reel.mp4", caption: "x" }),
    (error) => error.code === "public_url_required",
  );
  assert.equal(fetchImpl.calls.length, 0);
});

test("an ERROR container is reported and never published", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url.includes("/container-2"),
      respond: () => jsonResponse({ id: "container-2", status_code: "ERROR", status: "media decode failed" }),
    },
  ]);
  const client = createInstagramClient({ accessToken: "ig-secret-token", fetchImpl });
  await assert.rejects(() => client.waitForContainer("container-2", { attempts: 1, intervalMs: 0 }), /ended in ERROR/);
});
