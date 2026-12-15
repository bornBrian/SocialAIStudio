/**
 * Dashboard authentication for remote operation (Phase 8.0).
 *
 * The local workflow stays open on loopback when no credentials are configured.
 * A non-loopback bind or a configured password hash turns authentication on.
 * Sessions are server-side, stored by hash, and survive a service restart.
 * CSRF uses a double-submit cookie plus a request header on every mutation.
 *
 * No secret is ever returned by an HTTP route, written to logs or included in
 * diagnostics.
 */
import path from "node:path";
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";

import { writeJsonAtomic } from "./fs-utils.mjs";

const scrypt = promisify(scryptCallback);

export const AUTH_COOKIE = "studio_session";
export const CSRF_COOKIE = "studio_csrf";
export const CSRF_HEADER = "x-csrf-token";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_FAILED_LOGINS = 8;
export const LOGIN_WINDOW_MS = 10 * 60 * 1000;

const SCRYPT_KEYLEN = 64;
const SESSION_FILE = "auth-sessions.json";
const THROTTLE_FILE = "auth-throttle.json";
const MAX_THROTTLE_ENTRIES = 500;

export function isLoopbackHost(host) {
  const value = String(host ?? "").toLowerCase();
  return value === "127.0.0.1" || value === "::1" || value === "localhost";
}

/**
 * Creates a scrypt hash in the documented `scrypt$<salt>$<hash>` format.
 * The operator generates it with `node scripts/hash-password.mjs`.
 */
export async function hashPassword(password, { salt = randomBytes(16) } = {}) {
  if (typeof password !== "string" || password.length < 12) {
    throw new Error("A dashboard password must contain at least 12 characters.");
  }
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password, encoded) {
  if (typeof password !== "string" || typeof encoded !== "string") return false;
  const parts = encoded.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[1], "hex");
    expected = Buffer.from(parts[2], "hex");
  } catch {
    return false;
  }
  if (salt.length < 8 || expected.length < 32) return false;
  const derived = await scrypt(password, salt, expected.length);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

export function serializeCookie(name, value, { maxAgeSeconds, secure, httpOnly, sameSite = "Lax", path: cookiePath = "/" } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${cookiePath}`, `SameSite=${sameSite}`];
  if (typeof maxAgeSeconds === "number") parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function hashSessionId(id) {
  return createHash("sha256").update(String(id)).digest("hex");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function clientIp(req, trustProxy) {
  const forwarded = trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
  return forwarded || req.socket?.remoteAddress || "unknown";
}

/**
 * @param {object} options
 * @param {string} [options.dataDir]            sessions file location
 * @param {string|null} options.passwordHash    scrypt hash; null means local-open
 * @param {boolean} [options.required]          force authentication even on loopback
 * @param {string} [options.username]
 * @param {boolean} [options.trustProxy]
 */
export async function createAuthService({
  dataDir,
  passwordHash = null,
  required = false,
  username = "operator",
  trustProxy = false,
  now = () => new Date(),
  sessionTtlMs = SESSION_TTL_MS,
  maxFailedLogins = MAX_FAILED_LOGINS,
  loginWindowMs = LOGIN_WINDOW_MS,
} = {}) {
  const enabled = required || Boolean(passwordHash);
  if (enabled && !passwordHash) {
    throw new Error(
      "Authentication is required for a remote bind, but no password hash is configured. Set DASHBOARD_AUTH_HASH.",
    );
  }

  const sessionFile = dataDir ? path.join(dataDir, SESSION_FILE) : null;
  const throttleFile = dataDir ? path.join(dataDir, THROTTLE_FILE) : null;
  const sessions = new Map(); // hash(sessionId) -> record
  const attempts = new Map(); // ip -> { count, firstAt, blockedUntil }
  let writeChain = Promise.resolve();
  let throttleChain = Promise.resolve();

  async function load() {
    const current = now().getTime();
    if (sessionFile) {
      let parsed;
      try {
        parsed = JSON.parse(await readFile(sessionFile, "utf8"));
      } catch {
        parsed = null;
      }
      for (const record of parsed?.sessions ?? []) {
        if (!record || typeof record.idHash !== "string") continue;
        if (!Number.isFinite(Date.parse(record.expiresAt))) continue;
        if (Date.parse(record.expiresAt) <= current) continue;
        sessions.set(record.idHash, record);
      }
    }

    if (throttleFile) {
      let parsed;
      try {
        parsed = JSON.parse(await readFile(throttleFile, "utf8"));
      } catch {
        parsed = null;
      }
      // The sign-in limiter is persisted so a restart cannot be used to reset
      // a brute-force block. Only a bounded number of live entries is kept.
      for (const entry of parsed?.attempts ?? []) {
        if (!entry || typeof entry.ip !== "string") continue;
        if (!Number.isFinite(entry.firstAt)) continue;
        if (current - entry.firstAt > loginWindowMs && (!entry.blockedUntil || current > entry.blockedUntil)) continue;
        if (attempts.size >= MAX_THROTTLE_ENTRIES) break;
        attempts.set(entry.ip, {
          count: Math.max(0, Math.floor(Number(entry.count) || 0)),
          firstAt: entry.firstAt,
          blockedUntil: Number.isFinite(entry.blockedUntil) ? entry.blockedUntil : null,
        });
      }
    }
  }

  async function persistThrottle() {
    if (!throttleFile) return;
    const snapshot = {
      schemaVersion: 1,
      savedAt: now().toISOString(),
      note: "Failed sign-in windows are persisted so a restart cannot reset a block. No password material is stored.",
      attempts: [...attempts.entries()].map(([ip, entry]) => ({ ip, ...entry })),
    };
    const write = throttleChain.then(() => writeJsonAtomic(throttleFile, snapshot));
    throttleChain = write.catch(() => {});
    await write;
  }

  async function persist() {
    if (!sessionFile) return;
    const snapshot = {
      schemaVersion: 1,
      savedAt: now().toISOString(),
      note: "Session identifiers are stored as SHA-256 hashes. Raw cookies are never written.",
      sessions: [...sessions.values()],
    };
    const write = writeChain.then(() => writeJsonAtomic(sessionFile, snapshot));
    writeChain = write.catch(() => {});
    await write;
  }

  function prune() {
    const current = now().getTime();
    let changed = false;
    for (const [key, record] of sessions) {
      if (Date.parse(record.expiresAt) <= current) {
        sessions.delete(key);
        changed = true;
      }
    }
    for (const [ip, entry] of attempts) {
      if (current - entry.firstAt > loginWindowMs && (!entry.blockedUntil || current > entry.blockedUntil)) {
        attempts.delete(ip);
      }
    }
    return changed;
  }

  function sessionFrom(req) {
    if (!enabled) return null;
    const cookies = parseCookies(req.headers.cookie);
    const id = cookies[AUTH_COOKIE];
    if (!id) return null;
    const key = hashSessionId(id);
    const record = sessions.get(key);
    if (!record) return null;
    if (Date.parse(record.expiresAt) <= now().getTime()) {
      sessions.delete(key);
      return null;
    }
    record.lastSeenAt = now().toISOString();
    return { ...record, sessionId: id };
  }

  function csrfCookie(req) {
    return parseCookies(req.headers.cookie)[CSRF_COOKIE] ?? null;
  }

  function csrfValid(req) {
    const cookie = csrfCookie(req);
    const header = req.headers[CSRF_HEADER];
    return Boolean(cookie && header && safeEqual(cookie, header));
  }

  function csrfToken(req) {
    const existing = csrfCookie(req);
    return existing && /^[a-f0-9]{64}$/.test(existing) ? existing : randomBytes(32).toString("hex");
  }

  function loginBlockedFor(ip) {
    const entry = attempts.get(ip);
    if (!entry) return null;
    const current = now().getTime();
    if (entry.blockedUntil && current < entry.blockedUntil) {
      return Math.ceil((entry.blockedUntil - current) / 1000);
    }
    return null;
  }

  function noteFailure(ip) {
    const current = now().getTime();
    const entry = attempts.get(ip) ?? { count: 0, firstAt: current, blockedUntil: null };
    if (current - entry.firstAt > loginWindowMs) {
      entry.count = 0;
      entry.firstAt = current;
      entry.blockedUntil = null;
    }
    entry.count += 1;
    if (entry.count >= maxFailedLogins) entry.blockedUntil = current + loginWindowMs;
    if (attempts.size >= MAX_THROTTLE_ENTRIES && !attempts.has(ip)) {
      const oldest = [...attempts.entries()].sort((a, b) => a[1].firstAt - b[1].firstAt)[0];
      if (oldest) attempts.delete(oldest[0]);
    }
    attempts.set(ip, entry);
    return entry;
  }

  async function login({ req, password }) {
    const ip = clientIp(req, trustProxy);
    const blocked = loginBlockedFor(ip);
    if (blocked) {
      return { ok: false, status: 429, error: `Too many failed sign-in attempts. Try again in ${blocked} seconds.`, retryAfter: blocked };
    }
    if (!csrfValid(req)) {
      return { ok: false, status: 403, error: "The sign-in request failed its CSRF check. Reload the page and try again." };
    }
    const valid = await verifyPassword(password, passwordHash);
    if (!valid) {
      noteFailure(ip);
      await persistThrottle();
      return { ok: false, status: 401, error: "The password is not correct." };
    }
    attempts.delete(ip);
    const id = randomBytes(32).toString("base64url");
    const createdAt = now();
    const record = {
      idHash: hashSessionId(id),
      username,
      ip,
      createdAt: createdAt.toISOString(),
      lastSeenAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + sessionTtlMs).toISOString(),
    };
    sessions.set(record.idHash, record);
    prune();
    await persist();
    await persistThrottle();
    return { ok: true, sessionId: id, csrfToken: randomBytes(32).toString("hex"), session: record };
  }

  async function logout(req) {
    const session = sessionFrom(req);
    if (!session) return { ok: true };
    sessions.delete(hashSessionId(session.sessionId));
    await persist();
    return { ok: true };
  }

  async function revokeAll() {
    sessions.clear();
    await persist();
  }

  return {
    enabled,
    mode: enabled ? "required" : "local-open",
    username,
    load,
    throttleEntries: () => attempts.size,
    persistThrottle,
    prune,
    sessionFrom,
    csrfToken,
    csrfValid,
    login,
    logout,
    revokeAll,
    cookieOptions({ secure = false } = {}) {
      return {
        session: { httpOnly: true, secure, sameSite: "Lax", path: "/" },
        csrf: { httpOnly: false, secure, sameSite: "Lax", path: "/" },
      };
    },
    sessionTtlMs,
    maxFailedLogins,
    loginWindowMs,
  };
}
