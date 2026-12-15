/**
 * Minimal HTTP boundary for platform APIs.
 *
 * Every request goes through one function so timeouts, error classification,
 * rate-limit handling and redaction are consistent. Tokens are passed in
 * headers or form bodies by callers; this module never logs a request.
 */

export class PlatformApiError extends Error {
  constructor(message, { platform = null, status = null, code = null, retryable = false, retryAfterMs = null, details = null, headers = null } = {}) {
    super(message);
    this.name = "PlatformApiError";
    this.platform = platform;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
    this.details = details;
    this.headers = headers;
  }
}

const SECRET_KEY = /token|secret|authorization|cookie|password|code_verifier/i;

/** Removes credential-like values from arbitrary payloads before reporting. */
export function redact(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((entry) => redact(entry, depth + 1));
  if (typeof value !== "object") {
    if (typeof value === "string" && /^(bearer\s+)?[a-z0-9._~+/-]{24,}$/i.test(value)) return "[redacted]";
    return value;
  }
  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    output[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(entry, depth + 1);
  }
  return output;
}

/** Strips bearer tokens and long opaques from a provider error message. */
export function safeMessage(value, max = 300) {
  const text = String(value ?? "")
    .replace(/bearer\s+[a-z0-9._~+/-]+/gi, "Bearer [redacted]")
    .replace(/\b[a-z0-9_-]{32,}\b/gi, "[redacted]")
    .trim();
  return text.slice(0, max);
}

export function classifyStatus(status, { retryAfterMs = null } = {}) {
  if (status === 401) return { code: "unauthorized", retryable: false, message: "The access token was rejected or has expired." };
  if (status === 403) return { code: "forbidden", retryable: false, message: "The account lacks the required permission or app approval." };
  if (status === 404) return { code: "not_found", retryable: false, message: "The platform resource was not found." };
  if (status === 409) return { code: "conflict", retryable: false, message: "The platform reported a conflicting state." };
  if (status === 429) return { code: "rate_limited", retryable: true, message: "The platform rate limit was reached." };
  if (status >= 500) return { code: "platform_unavailable", retryable: true, message: "The platform returned a server error." };
  return { code: "request_failed", retryable: false, message: `The platform rejected the request (HTTP ${status}).` };
}

export function retryAfterFrom(headers) {
  const raw = headers?.get?.("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : Math.max(0, Math.min(date.getTime() - Date.now(), 60_000));
}

async function parseBody(response) {
  const text = await response.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}

/**
 * Sends one JSON or text request and returns the response plus parsed body.
 * A non-2xx response throws a classified error; no token is copied into it.
 */
export async function request(url, {
  method = "GET",
  headers = {},
  body = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 25_000,
  platform = null,
  signal = null,
} = {}) {
  if (typeof fetchImpl !== "function") throw new PlatformApiError("No fetch implementation is available.", { platform });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

  let response;
  try {
    response = await fetchImpl(url, { method, headers, body, signal: combined, redirect: "manual" });
  } catch (error) {
    clearTimeout(timer);
    const aborted = error?.name === "AbortError";
    throw new PlatformApiError(aborted ? "The platform request timed out." : "The platform could not be reached.", {
      platform,
      code: aborted ? "timeout" : "network_error",
      retryable: true,
    });
  }
  clearTimeout(timer);

  const payload = method === "HEAD" ? null : await parseBody(response);
  const retryAfterMs = retryAfterFrom(response.headers);

  if (!response.ok) {
    const providerMessage =
      payload?.error?.message ??
      payload?.error_description ??
      payload?.message ??
      payload?.raw;
    const classification = classifyStatus(response.status, { retryAfterMs });
    const providerCode =
      payload?.error?.errors?.[0]?.reason ??
      payload?.error?.code ??
      payload?.error?.type ??
      payload?.code ??
      null;
    throw new PlatformApiError(
      safeMessage(providerMessage ? `${classification.message} ${providerMessage}` : classification.message),
      {
        platform,
        status: response.status,
        code: String(providerCode ?? classification.code),
        retryable: classification.retryable,
        retryAfterMs,
        details: redact(payload),
        headers: response.headers,
      },
    );
  }

  return { response, payload, headers: response.headers, status: response.status };
}

/** Retries only idempotent failures. Upload chunks use their own resume logic. */
export async function withRetry(run, { attempts = 3, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run(attempt);
    } catch (error) {
      lastError = error;
      if (!error?.retryable || attempt === attempts) throw error;
      await sleep(error.retryAfterMs ?? Math.min(500 * 2 ** (attempt - 1), 8_000));
    }
  }
  throw lastError;
}
