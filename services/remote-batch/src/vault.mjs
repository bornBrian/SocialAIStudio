/**
 * Encrypted remote OAuth vault, persisted in Cloudflare KV.
 *
 * Design rules, enforced here:
 *  - AES-256-GCM with a per-entry random IV. Tampering fails the auth tag.
 *  - The key never leaves GitHub Actions secrets or Worker secrets. The vault
 *    value in KV is ciphertext only.
 *  - Tokens are never returned by a status call, never logged and never
 *    included in an error message.
 *  - A corrupt entry is quarantined and reported as `needs_reauth`. It is
 *    never deleted and never silently replaced, so an operator can see it.
 *  - Rotation re-seals every entry with the current key. The previous key is
 *    accepted for decryption during the change window only.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const ENTRY_PREFIX = "vault:entry:";
export const STATUS_PREFIX = "vault:status:";

const ALGORITHM = "aes-256-gcm";
const SCHEMA_VERSION = 2;

function fingerprint(token) {
  return createHash("sha256").update(String(token)).digest("hex").slice(0, 12);
}

function seal(key, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function open(key, entry) {
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(entry.iv, "base64"));
  decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(entry.ciphertext, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

function isoDate(value, fallback) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : fallback;
}

export function createVault({
  kv,
  key,
  previousKeys = [],
  now = () => new Date(),
  keyId = null,
} = {}) {
  if (!kv) throw new Error("createVault requires a kv client.");
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("createVault requires a 32-byte key.");

  const keys = [key, ...previousKeys.filter((candidate) => Buffer.isBuffer(candidate) && candidate.length === 32)];
  const currentKeyId = keyId ?? createHash("sha256").update(key).digest("hex").slice(0, 10);
  const writes = [];

  async function readEntry(platform) {
    const stored = await kv.getJson(`${ENTRY_PREFIX}${platform}`);
    if (stored.error) return stored;
    return { entry: stored.value ?? null };
  }

  async function writeStatus(platform, status) {
    await kv.putJson(`${STATUS_PREFIX}${platform}`, {
      platform,
      status: status.status,
      reason: status.reason ? String(status.reason).slice(0, 200) : null,
      keyId: currentKeyId,
      checkedAt: now().toISOString(),
      fingerprint: status.fingerprint ?? null,
    }, { expirationTtl: 60 * 60 * 24 * 30 });
  }

  function decryptWithKeys(entry) {
    for (const candidate of keys) {
      try {
        return { payload: open(candidate, entry), keyId: createHash("sha256").update(candidate).digest("hex").slice(0, 10) };
      } catch {
        // Try the next key, then report a single non-secret failure.
      }
    }
    return { error: "decrypt_failed" };
  }

  return {
    get keyId() {
      return currentKeyId;
    },

    get writesUsed() {
      return writes.length;
    },

    /** Store tokens for a platform. Replaces any previous entry atomically. */
    async put(platform, record = {}) {
      const accessToken = typeof record.accessToken === "string" ? record.accessToken.trim() : "";
      if (accessToken.length < 10) {
        return { error: "accessToken is missing or too short.", code: "invalid_token" };
      }

      const obtainedAt = isoDate(record.obtainedAt, now().toISOString());
      const expiresAt = record.expiresAt ? isoDate(record.expiresAt, null) : null;
      const payload = {
        accessToken,
        refreshToken: typeof record.refreshToken === "string" && record.refreshToken ? record.refreshToken : null,
        tokenType: record.tokenType ? String(record.tokenType).slice(0, 40) : "bearer",
        scopes: Array.isArray(record.scopes) ? record.scopes.map(String) : [],
        accountId: record.accountId ? String(record.accountId).slice(0, 120) : null,
        accountLabel: record.accountLabel ? String(record.accountLabel).slice(0, 120) : null,
        obtainedAt,
        expiresAt,
      };

      const sealed = seal(key, payload);
      const entry = {
        schemaVersion: SCHEMA_VERSION,
        platform,
        algorithm: ALGORITHM,
        keyId: currentKeyId,
        ...sealed,
        fingerprint: fingerprint(accessToken),
        refreshFingerprint: payload.refreshToken ? fingerprint(payload.refreshToken) : null,
        expiresAt,
        scopes: payload.scopes,
        accountId: payload.accountId,
        accountLabel: payload.accountLabel,
        obtainedAt,
        updatedAt: now().toISOString(),
        versions: 1,
      };

      const written = await kv.putJson(`${ENTRY_PREFIX}${platform}`, entry);
      if (written.error) return written;
      writes.push(platform);
      await writeStatus(platform, { status: "connected", fingerprint: entry.fingerprint });
      return {
        status: "stored",
        platform,
        fingerprint: entry.fingerprint,
        expiresAt,
        accountId: entry.accountId,
        keyId: currentKeyId,
      };
    },

    /**
     * Read tokens for an adapter. The caller must never log the result.
     * Returns `needs_reauth` instead of throwing when the entry is unusable.
     */
    async reveal(platform) {
      const read = await readEntry(platform);
      if (read.error) return { status: "error", reason: "kv_read_failed" };
      if (!read.entry) return { status: "missing", reason: "not_connected" };
      if (read.entry.schemaVersion !== SCHEMA_VERSION) {
        return { status: "needs_reauth", reason: "schema_version_changed" };
      }

      const opened = decryptWithKeys(read.entry);
      if (opened.error) {
        await writeStatus(platform, { status: "needs_reauth", reason: "decrypt_failed" });
        return { status: "needs_reauth", reason: "decrypt_failed", fingerprint: read.entry.fingerprint ?? null };
      }

      const payload = opened.payload;
      if (typeof payload?.accessToken !== "string" || payload.accessToken.length < 10) {
        await writeStatus(platform, { status: "needs_reauth", reason: "entry_incomplete" });
        return { status: "needs_reauth", reason: "entry_incomplete" };
      }

      const expiresAt = payload.expiresAt ? new Date(payload.expiresAt).getTime() : null;
      const expired = expiresAt != null && expiresAt <= now().getTime();

      return {
        status: "ok",
        platform,
        accessToken: payload.accessToken,
        refreshToken: payload.refreshToken ?? null,
        tokenType: payload.tokenType ?? "bearer",
        scopes: Array.isArray(payload.scopes) ? payload.scopes : [],
        accountId: payload.accountId ?? null,
        accountLabel: payload.accountLabel ?? null,
        obtainedAt: payload.obtainedAt ?? null,
        expiresAt: payload.expiresAt ?? null,
        expired,
        refreshable: Boolean(payload.refreshToken),
        fingerprint: read.entry.fingerprint ?? null,
        keyId: opened.keyId,
        rotated: opened.keyId !== currentKeyId,
      };
    },

    /** Replace an access token after a refresh, keeping the refresh token. */
    async replaceAfterRefresh(platform, record = {}) {
      const current = await readEntry(platform);
      if (current.error) return current;
      if (!current.entry) return { error: "No entry to refresh.", code: "not_connected" };

      const existing = decryptWithKeys(current.entry);
      if (existing.error) return { error: "The entry cannot be decrypted.", code: "decrypt_failed" };

      return this.put(platform, {
        ...existing.payload,
        accessToken: record.accessToken,
        refreshToken: record.refreshToken ?? existing.payload.refreshToken,
        expiresAt: record.expiresAt ? isoDate(record.expiresAt, existing.payload.expiresAt) : existing.payload.expiresAt,
        scopes: record.scopes ?? existing.payload.scopes,
        accountId: record.accountId ?? existing.payload.accountId,
      });
    },

    /** Status only. Contains no token, no ciphertext and no key material. */
    async status(platform) {
      const read = await readEntry(platform);
      if (read.error) return { platform, configured: false, status: "error", reason: "kv_read_failed" };
      if (!read.entry) return { platform, configured: false, status: "missing" };

      const entry = read.entry;
      const expiresAt = entry.expiresAt ? new Date(entry.expiresAt).getTime() : null;
      const decryptable = !decryptWithKeys(entry).error;

      return {
        platform,
        configured: true,
        status: decryptable ? "connected" : "needs_reauth",
        fingerprint: entry.fingerprint ?? null,
        accountId: entry.accountId ?? null,
        accountLabel: entry.accountLabel ?? null,
        scopes: entry.scopes ?? [],
        expiresAt: entry.expiresAt ?? null,
        expired: expiresAt != null ? expiresAt <= now().getTime() : null,
        keyId: entry.keyId ?? null,
        updatedAt: entry.updatedAt ?? null,
        versions: entry.versions ?? 1,
      };
    },

    async statuses(platforms) {
      return Promise.all(platforms.map((platform) => this.status(platform)));
    },

    async remove(platform) {
      const read = await readEntry(platform);
      if (read.error) return read;
      const existed = Boolean(read.entry);
      const removed = await kv.delete(`${ENTRY_PREFIX}${platform}`);
      if (removed.error) return removed;
      await writeStatus(platform, { status: "removed" });
      return { removed: existed, platform };
    },

    /**
     * Re-seal every entry with the current key. Run this after a key change.
     * Entries that cannot be decrypted are reported, never rewritten.
     */
    async rotate(platforms) {
      const results = [];
      for (const platform of platforms) {
        const opened = await this.reveal(platform);
        if (opened.status !== "ok") {
          results.push({ platform, status: opened.status, reason: opened.reason });
          continue;
        }
        const stored = await this.put(platform, {
          accessToken: opened.accessToken,
          refreshToken: opened.refreshToken,
          scopes: opened.scopes,
          accountId: opened.accountId,
          accountLabel: opened.accountLabel,
          expiresAt: opened.expiresAt,
          obtainedAt: opened.obtainedAt,
        });
        results.push({ platform, status: stored.error ? "error" : "rotated", keyId: currentKeyId });
      }
      return results;
    },
  };
}
