/**
 * Cloudflare KV client with the free-plan limits enforced in code.
 *
 * Limits (Free plan, no card):
 *  - 25 MiB per value      -> refused before the request
 *  - 1 GiB per account     -> budget check before the write
 *  - 1 000 writes per day  -> counted by the runner, not by this client
 *
 * Errors never contain the API token, the account id or a value.
 */

export const KV_VALUE_LIMIT_BYTES = 25 * 1024 * 1024;
export const KV_BUDGET_BYTES = 1024 * 1024 * 1024;
export const KV_DAILY_WRITE_LIMIT = 1000;

const API_BASE = "https://api.cloudflare.com/client/v4";

function byteLength(value) {
  if (value == null) return 0;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return Buffer.byteLength(String(value), "utf8");
}

function safeError(status, payload) {
  const code = payload?.errors?.[0]?.code ?? null;
  const message = payload?.errors?.[0]?.message ?? null;
  return {
    status,
    code,
    message: message ? String(message).slice(0, 200) : `Cloudflare KV request failed with status ${status}.`,
  };
}

export function createKvClient({
  accountId,
  namespaceId,
  apiToken,
  fetchImpl = globalThis.fetch,
  baseUrl = API_BASE,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 3,
} = {}) {
  if (!accountId || !namespaceId || !apiToken) {
    throw new Error("createKvClient requires accountId, namespaceId and apiToken.");
  }

  const root = `${baseUrl.replace(/\/+$/, "")}/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}`;
  let writes = 0;

  // Cloudflare can echo a request value in an error message. Remove it first.
  const sanitize = (value) =>
    String(value ?? "")
      .split(apiToken)
      .join("[redacted]")
      .split(accountId)
      .join("[account]");

  async function call(url, init = {}) {
    let last = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const response = await fetchImpl(url, {
        ...init,
        headers: { Authorization: `Bearer ${apiToken}`, ...(init.headers ?? {}) },
      });

      if (response.status === 429 || response.status >= 500) {
        last = { status: response.status };
        if (attempt < attempts) {
          await sleep(500 * attempt);
          continue;
        }
        return { error: { ...safeError(response.status, null), retryable: true } };
      }

      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.success === false) {
        const issue = safeError(response.status, payload);
        return { error: { ...issue, message: sanitize(issue.message) } };
      }
      return { payload, text };
    }
    return { error: { ...(last ?? { status: 0 }), retryable: true } };
  }

  function assertValueSize(value) {
    const bytes = byteLength(value);
    if (bytes > KV_VALUE_LIMIT_BYTES) {
      return {
        error: `Value is ${bytes} bytes. The Free plan allows 25 MiB (${KV_VALUE_LIMIT_BYTES} bytes) per key.`,
        code: "value_too_large",
      };
    }
    return null;
  }

  async function putValue(key, body, { expirationTtl = null, metadata = null, contentType = "application/json" } = {}) {
    const headers = { "Content-Type": contentType };
    if (expirationTtl) headers["Expiration-TTL"] = String(Math.max(60, Math.floor(expirationTtl)));
    const response = await call(`${root}/values/${encodeURIComponent(key)}`, { method: "PUT", body, headers });
    if (response.error) return response;
    if (metadata) {
      const meta = await call(`${root}/metadata/${encodeURIComponent(key)}`, {
        method: "PUT",
        body: JSON.stringify(metadata),
        headers: { "Content-Type": "application/json" },
      });
      if (meta.error) return meta;
    }
    writes += 1;
    return { ok: true };
  }

  return {
    get writes() {
      return writes;
    },

    async getText(key) {
      const response = await call(`${root}/values/${encodeURIComponent(key)}`, { method: "GET" });
      if (response.error) {
        if (response.error.status === 404) return { value: null };
        return { error: response.error };
      }
      return { value: response.text ?? "" };
    },

    async getJson(key) {
      const response = await this.getText(key);
      if (response.error) return response;
      if (response.value == null || response.value === "") return { value: null };
      try {
        return { value: JSON.parse(response.value) };
      } catch {
        return { error: { status: 0, code: "invalid_json", message: "The stored value is not valid JSON." } };
      }
    },

    async getBuffer(key) {
      const response = await this.getText(key);
      if (response.error) return response;
      if (response.value == null) return { value: null };
      return { value: Buffer.from(response.value, "utf8") };
    },

    async putJson(key, value, options = {}) {
      const body = JSON.stringify(value);
      const sized = assertValueSize(body);
      if (sized) return sized;
      return putValue(key, body, options);
    },

    async putBuffer(key, buffer, { contentType = "application/octet-stream", ...options } = {}) {
      const sized = assertValueSize(buffer);
      if (sized) return sized;
      return putValue(key, buffer, { ...options, contentType });
    },

    async delete(key) {
      const response = await call(`${root}/values/${encodeURIComponent(key)}`, { method: "DELETE" });
      if (response.error) {
        if (response.error.status === 404) return { ok: true, missing: true };
        return response;
      }
      writes += 1;
      return { ok: true };
    },

    async listKeys({ prefix = null, limit = 1000, cursor = null } = {}) {
      const params = new URLSearchParams({ limit: String(Math.min(1000, limit)) });
      if (prefix) params.set("prefix", prefix);
      if (cursor) params.set("cursor", cursor);
      const response = await call(`${root}/keys?${params.toString()}`, { method: "GET" });
      if (response.error) return response;
      return {
        keys: Array.isArray(response.payload?.result) ? response.payload.result : [],
        cursor: response.payload?.result_info?.cursor ?? null,
        count: Number(response.payload?.result_info?.count) || 0,
      };
    },

    /** Metadata carries the byte size, so the budget check needs no downloads. */
    async measureBudget({ prefix = "media:" } = {}) {
      let cursor = null;
      let bytes = 0;
      let objects = 0;
      for (let page = 0; page < 50; page += 1) {
        const listed = await this.listKeys({ prefix, cursor, limit: 1000 });
        if (listed.error) return listed;
        for (const entry of listed.keys) {
          objects += 1;
          bytes += Number(entry?.metadata?.bytes) || 0;
        }
        if (!listed.cursor || listed.cursor === cursor) break;
        cursor = listed.cursor;
      }
      return { objects, bytes, limitBytes: KV_BUDGET_BYTES, ratio: bytes / KV_BUDGET_BYTES };
    },

    async hasRoom(bytes) {
      const budget = await this.measureBudget();
      if (budget.error) return budget;
      const after = budget.bytes + bytes;
      return {
        allowed: after <= KV_BUDGET_BYTES,
        before: budget.bytes,
        after,
        limitBytes: KV_BUDGET_BYTES,
      };
    },
  };
}
