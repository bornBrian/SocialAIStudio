import test from "node:test";
import assert from "node:assert/strict";

import { PlatformApiError, redact, request, withRetry } from "./http.mjs";
import { jsonResponse, recordingFetch } from "./test-support.mjs";

test("a 429 is retryable and honours Retry-After", async () => {
  const fetchImpl = recordingFetch([
    {
      match: (call) => call.url === "https://api.test/one",
      respond: () => jsonResponse({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after": "2" } }),
    },
  ]);
  await assert.rejects(
    () => request("https://api.test/one", { fetchImpl }),
    (error) => error instanceof PlatformApiError && error.retryable === true && error.retryAfterMs === 2000,
  );
});

test("withRetry retries a transient failure and stops at success", async () => {
  let calls = 0;
  const result = await withRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw new PlatformApiError("temporary", { retryable: true });
      return "ok";
    },
    { attempts: 3, sleep: async () => {} },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});

test("withRetry does not retry a non-retryable failure", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          calls += 1;
          throw new PlatformApiError("denied", { retryable: false });
        },
        { attempts: 3, sleep: async () => {} },
      ),
    /denied/,
  );
  assert.equal(calls, 1);
});

test("redaction removes tokens from nested error payloads", () => {
  const clean = redact({
    error: { message: "bad", access_token: "secret-token-value" },
    authorization: "Bearer abc",
    scopes: ["video.publish"],
  });
  assert.equal(clean.error.access_token, "[redacted]");
  assert.equal(clean.authorization, "[redacted]");
  assert.deepEqual(clean.scopes, ["video.publish"]);
});
