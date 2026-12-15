/**
 * Local OAuth token vault.
 *
 * Tokens are encrypted with AES-256-GCM using a key file that is created with
 * owner-only permissions. The key and the tokens never leave the local data
 * directory, are never logged and are never returned by a status call.
 *
 * This is a local single-operator store, not a hosted secret manager. The
 * documented deployment note in the Phase 7.7 report keeps that limitation
 * explicit.
 */
import path from "node:path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";

import { PLATFORM_IDS } from "./platforms.mjs";
import { writeJsonAtomic } from "./fs-utils.mjs";

const FILE = "credentials.json";
const ALGORITHM = "aes-256-gcm";

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

function tokenFingerprint(token) {
  return createHash("sha256").update(String(token)).digest("hex").slice(0, 8);
}

export function createTokenVault({ directory, now = () => new Date() } = {}) {
  if (!directory) throw new Error("createTokenVault requires a directory.");

  const file = path.join(directory, FILE);
  const keyFile = path.join(directory, "credentials.key");
  let key = null;
  let state = null;

  async function loadKey() {
    if (key) return key;

    await mkdir(directory, { recursive: true, mode: 0o700 });

    try {
      key = await readFile(keyFile);
      if (key.length !== 32) throw new Error("The token encryption key is not 32 bytes.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      key = randomBytes(32);
      await writeFile(keyFile, key, { mode: 0o600 });
    }

    await chmod(keyFile, 0o600).catch(() => {});
    return key;
  }

  async function load() {
    if (state) return state;
    const parsed = await readJsonFile(file, null);
    state = {
      schemaVersion: 1,
      accounts: parsed?.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
    };
    return state;
  }

  async function save() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeJsonAtomic(file, state);
    await chmod(file, 0o600).catch(() => {});
  }

  function decrypt(entry) {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(entry.iv, "base64"));
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(entry.ciphertext, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8"));
  }

  return {
    async put(platform, record = {}) {
      if (!PLATFORM_IDS.includes(platform)) {
        return { error: `Unknown platform "${platform}".` };
      }

      const accessToken = typeof record.accessToken === "string" ? record.accessToken.trim() : "";
      if (accessToken.length < 10) {
        return { error: "accessToken is missing or too short." };
      }

      await loadKey();
      await load();

      const payload = JSON.stringify({
        accessToken,
        refreshToken: typeof record.refreshToken === "string" ? record.refreshToken : null,
        scopes: Array.isArray(record.scopes) ? record.scopes.map(String) : [],
        accountId: record.accountId ? String(record.accountId).slice(0, 120) : null,
      });

      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);

      state.accounts[platform] = {
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        fingerprint: tokenFingerprint(accessToken),
        expiresAt: record.expiresAt ? String(record.expiresAt) : null,
        scopes: Array.isArray(record.scopes) ? record.scopes.map(String) : [],
        accountId: record.accountId ? String(record.accountId).slice(0, 120) : null,
        updatedAt: now().toISOString(),
      };

      await save();
      return { status: "stored", platform, fingerprint: state.accounts[platform].fingerprint };
    },

    async status(platform) {
      const loaded = await load();
      const entry = loaded.accounts[platform];
      if (!entry) {
        return { platform, configured: false, fingerprint: null, expiresAt: null, expired: null, updatedAt: null };
      }
      const expiresAt = entry.expiresAt;
      const expired = expiresAt ? new Date(expiresAt).getTime() <= now().getTime() : null;

      return {
        platform,
        configured: true,
        fingerprint: entry.fingerprint,
        accountId: entry.accountId,
        scopes: entry.scopes,
        expiresAt,
        expired,
        updatedAt: entry.updatedAt,
      };
    },

    async statuses() {
      return Promise.all(PLATFORM_IDS.map((platform) => this.status(platform)));
    },

    async remove(platform) {
      await load();
      const existed = Boolean(state.accounts[platform]);
      delete state.accounts[platform];
      await save();
      return { removed: existed, platform };
    },

    /** Internal use only. Never expose this through an HTTP route. */
    async reveal(platform) {
      await loadKey();
      const loaded = await load();
      const entry = loaded.accounts[platform];
      if (!entry) return null;
      try {
        const payload = decrypt(entry);
        return {
          ...payload,
          expiresAt: entry.expiresAt ?? null,
          scopes: Array.isArray(entry.scopes) ? entry.scopes : payload.scopes ?? [],
          accountId: entry.accountId ?? payload.accountId ?? null,
        };
      } catch {
        return { corrupt: true };
      }
    },
  };
}
