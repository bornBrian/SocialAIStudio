import assert from "node:assert/strict";
import test from "node:test";

import { createKvClient, KV_VALUE_LIMIT_BYTES, KV_BUDGET_BYTES } from "./kv-client.mjs";

function createFetch({ handler }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { fetchImpl, calls };
}

function ok(body = { success: true, result: null }) {
  return new Response(JSON.stringify(body), { status: 200 });
}

const base = {
  accountId: "acct-123",
  namespaceId: "ns-456",
  apiToken: "super-secret-token-value",
  sleep: async () => {},
};

test("a value above 25 MiB is refused before any request", async () => {
  const { fetchImpl, calls } = createFetch({ handler: async () => ok() });
  const kv = createKvClient({ ...base, fetchImpl });

  const result = await kv.putBuffer("media:big", Buffer.alloc(KV_VALUE_LIMIT_BYTES + 1));
  assert.equal(result.code, "value_too_large");
  assert.equal(calls.length, 0);
});

test("a value at the limit is accepted", async () => {
  const { fetchImpl, calls } = createFetch({ handler: async () => ok() });
  const kv = createKvClient({ ...base, fetchImpl });

  const result = await kv.putBuffer("media:edge", Buffer.alloc(KV_VALUE_LIMIT_BYTES));
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
});

test("the token is sent in the Authorization header and never in the URL", async () => {
  const { fetchImpl, calls } = createFetch({ handler: async () => ok() });
  const kv = createKvClient({ ...base, fetchImpl });

  await kv.putJson("vault:entry:tiktok", { hello: "world" });

  assert.equal(calls[0].init.headers.Authorization, "Bearer super-secret-token-value");
  assert.ok(!calls[0].url.includes("super-secret-token-value"));
});

test("an error response does not leak the token or the ciphertext", async () => {
  const { fetchImpl } = createFetch({
    handler: async () =>
      new Response(
        JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error: bearer super-secret-token-value" }] }),
        { status: 403 },
      ),
  });
  const kv = createKvClient({ ...base, fetchImpl });

  const result = await kv.getText("vault:entry:tiktok");
  const serialised = JSON.stringify(result);
  assert.ok(!serialised.includes("super-secret-token-value"), "the token must be redacted from the error");
  assert.match(result.error.message, /\[redacted\]/);
});

test("a 500 is retried and then reported as retryable", async () => {
  let attempts = 0;
  const { fetchImpl } = createFetch({
    handler: async () => {
      attempts += 1;
      return new Response("upstream", { status: 503 });
    },
  });
  const kv = createKvClient({ ...base, fetchImpl, attempts: 3 });

  const result = await kv.getText("vault:entry:youtube");
  assert.equal(attempts, 3);
  assert.equal(result.error.retryable, true);
});

test("a missing key is reported as absent, not as an error", async () => {
  const { fetchImpl } = createFetch({ handler: async () => new Response("not found", { status: 404 }) });
  const kv = createKvClient({ ...base, fetchImpl });

  assert.deepEqual(await kv.getText("missing"), { value: null });
  assert.deepEqual(await kv.delete("missing"), { ok: true, missing: true });
});

test("the storage budget sums the metadata byte size across pages", async () => {
  let page = 0;
  const { fetchImpl } = createFetch({
    handler: async (url) => {
      page += 1;
      if (page === 1) {
        return ok({
          success: true,
          result: [{ name: "media:a", metadata: { bytes: 12_000_000 } }, { name: "media:b", metadata: { bytes: 8_000_000 } }],
          result_info: { cursor: "next-page", count: 2 },
        });
      }
      return ok({ success: true, result: [{ name: "media:c", metadata: { bytes: 5_000_000 } }], result_info: { cursor: null } });
    },
  });
  const kv = createKvClient({ ...base, fetchImpl });

  const budget = await kv.measureBudget();
  assert.equal(budget.objects, 3);
  assert.equal(budget.bytes, 25_000_000);
  assert.equal(budget.limitBytes, KV_BUDGET_BYTES);
});

test("a write is refused when the budget has no room", async () => {
  const { fetchImpl } = createFetch({
    handler: async () =>
      ok({ success: true, result: [{ name: "media:a", metadata: { bytes: KV_BUDGET_BYTES - 1000 } }], result_info: { cursor: null } }),
  });
  const kv = createKvClient({ ...base, fetchImpl });

  const room = await kv.hasRoom(12_000_000);
  assert.equal(room.allowed, false);
  assert.equal(room.after, KV_BUDGET_BYTES - 1000 + 12_000_000);
});

test("the write counter only counts successful writes", async () => {
  let fail = false;
  const { fetchImpl } = createFetch({
    handler: async () => (fail ? new Response(JSON.stringify({ success: false, errors: [{ message: "nope" }] }), { status: 400 }) : ok()),
  });
  const kv = createKvClient({ ...base, fetchImpl });

  await kv.putJson("a", { x: 1 });
  fail = true;
  await kv.putJson("b", { x: 2 });

  assert.equal(kv.writes, 1);
});
