/**
 * Access-controlled media delivery.
 *
 * The default mode is a short-lived, signed local preview URL. A file is
 * copied into a private delivery directory, hashed and served only through a
 * token that expires. If MEDIA_PUBLIC_BASE_URL is configured, the same signed
 * token can be mounted behind that host for platforms that fetch a public URL.
 * No hosted storage is provisioned by this module.
 */
import path from "node:path";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";

import { readJsonFile, writeJsonAtomic } from "./store-utils.mjs";

const FILE = "deliveries.json";
const KEY = "media-signing.key";
const DEFAULT_TTL_SECONDS = 900;
const MAX_TTL_SECONDS = 3600;

function hashFile(file) {
  return readFile(file).then((buffer) => createHash("sha256").update(buffer).digest("hex"));
}

function digestName(name) {
  return createHash("sha256").update(String(name)).digest("hex").slice(0, 16);
}

export function createMediaDelivery({
  directory,
  publicBaseUrl = process.env.MEDIA_PUBLIC_BASE_URL ?? null,
  now = () => new Date(),
  ttlSeconds = DEFAULT_TTL_SECONDS,
  retentionHours = 24,
} = {}) {
  if (!directory) throw new Error("createMediaDelivery requires a directory.");

  const objectsDir = path.join(directory, "objects");
  const metadataFile = path.join(directory, FILE);
  const keyFile = path.join(directory, KEY);
  let key = null;
  let cache = null;

  async function loadKey() {
    if (key) return key;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      key = await readFile(keyFile);
      if (key.length !== 32) throw new Error("The media signing key is not 32 bytes.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      key = randomBytes(32);
      await writeFile(keyFile, key, { mode: 0o600 });
    }
    await chmod(keyFile, 0o600).catch(() => {});
    return key;
  }

  async function load() {
    if (cache) return cache;
    const parsed = await readJsonFile(metadataFile, null);
    cache = { schemaVersion: 1, deliveries: Array.isArray(parsed?.deliveries) ? parsed.deliveries : [] };
    return cache;
  }

  async function save() {
    await writeJsonAtomic(metadataFile, cache);
    await chmod(metadataFile, 0o600).catch(() => {});
  }

  function sign(id, expiresAt) {
    return createHmac("sha256", key).update(`${id}.${expiresAt}`).digest("base64url");
  }

  function tokenFor(id, expiresAt) {
    return `${id}.${expiresAt}.${sign(id, expiresAt)}`;
  }

  function safeEqual(left, right) {
    const a = Buffer.from(String(left));
    const b = Buffer.from(String(right));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async function verify(token) {
    await loadKey();
    const parts = String(token ?? "").split(".");
    if (parts.length !== 3) return { error: "The media token is malformed.", status: 400 };
    const [id, expiryRaw, signature] = parts;
    const expiresAt = Number(expiryRaw);
    if (!Number.isFinite(expiresAt)) return { error: "The media token is malformed.", status: 400 };
    if (!safeEqual(signature, sign(id, expiresAt))) return { error: "The media token signature is invalid.", status: 403 };
    if (expiresAt <= now().getTime()) return { error: "The media token expired.", status: 410, code: "expired" };

    await load();
    const record = cache.deliveries.find((entry) => entry.id === id);
    if (!record) return { error: "The media delivery was not found.", status: 404 };
    if (record.expiresAt !== new Date(expiresAt).toISOString()) {
      return { error: "The media token does not match the delivery record.", status: 403 };
    }

    const file = path.join(objectsDir, record.fileName);
    if (!file.startsWith(`${objectsDir}${path.sep}`)) return { error: "The delivery path is invalid.", status: 400 };

    let info;
    try {
      info = await stat(file);
    } catch {
      return { error: "The delivered file is no longer present.", status: 410, code: "missing" };
    }
    if (info.size !== record.bytes) return { error: "The delivered file size changed.", status: 409, code: "integrity" };
    if (record.expiresAt && new Date(record.expiresAt).getTime() <= now().getTime()) {
      return { error: "The media delivery expired.", status: 410, code: "expired" };
    }

    return { delivery: record, file, contentType: record.contentType, bytes: record.bytes, sha256: record.sha256 };
  }

  const publicOrigin = publicBaseUrl ? String(publicBaseUrl).replace(/\/+$/, "") : null;

  return {
    async create({ file, campaignId, mimeType = "video/mp4", requestedTtlSeconds = null, ttlSeconds: explicitTtl = null, label = null }) {
      const info = await stat(file).catch(() => null);
      if (!info?.isFile() || info.size <= 0) return { error: "The media source is missing or empty.", status: 404 };

      const ttl = Math.max(
        30,
        Math.min(MAX_TTL_SECONDS, Number(explicitTtl ?? requestedTtlSeconds) || ttlSeconds || DEFAULT_TTL_SECONDS),
      );
      const sha256 = await hashFile(file);
      if (!sha256) return { error: "The media source could not be hashed.", status: 500 };

      await loadKey();
      await mkdir(objectsDir, { recursive: true, mode: 0o700 });

      const id = `media-${now().getTime().toString(36)}-${randomBytes(6).toString("hex")}`;
      const extension = path.extname(file).toLowerCase() || ".mp4";
      const fileName = `${id}-${digestName(file)}${extension}`;
      const destination = path.join(objectsDir, fileName);
      await copyFile(file, destination);
      await chmod(destination, 0o600).catch(() => {});

      const copied = await stat(destination);
      const copiedHash = await hashFile(destination);
      if (copied.size !== info.size || copiedHash !== sha256) {
        await unlink(destination).catch(() => {});
        return { error: "The delivery copy failed its integrity check.", status: 500, code: "integrity" };
      }

      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + ttl * 1000).toISOString();
      const record = {
        id,
        campaignId: String(campaignId ?? "unknown").slice(0, 160),
        label: label ? String(label).slice(0, 120) : null,
        fileName,
        originalName: path.basename(file),
        contentType: mimeType,
        bytes: copied.size,
        sha256,
        createdAt: createdAt.toISOString(),
        expiresAt,
        access: "signed-token",
        public: Boolean(publicOrigin),
        sourcePath: path.resolve(file),
      };

      await load();
      cache.deliveries.unshift(record);
      await save();

      const token = tokenFor(id, new Date(expiresAt).getTime());
      const localUrl = `/api/media/preview/${encodeURIComponent(token)}`;
      const publicUrl = publicOrigin ? `${publicOrigin}/oauth-media/${encodeURIComponent(token)}` : null;

      return {
        delivery: {
          id,
          campaignId: record.campaignId,
          bytes: record.bytes,
          sha256: record.sha256,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          contentType: record.contentType,
          public: record.public,
        },
        token,
        localUrl,
        publicUrl,
        hosting: publicUrl
          ? {
              mode: "configured-public-host",
              publicUrl,
              warning: "The configured host must serve /oauth-media with the same signed token and must be reachable by the platform.",
            }
          : {
              mode: "local-preview",
              publicUrl: null,
              limitation:
                "No public media host is configured. Instagram and TikTok PULL_FROM_URL cannot use this local URL. YouTube and TikTok FILE_UPLOAD can transfer the file directly.",
            },
      };
    },

    async resolve(token) {
      return verify(token);
    },

    async list() {
      await load();
      return cache.deliveries
        .map(({ sourcePath, ...record }) => record)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    async cleanup() {
      await load();
      const cutoff = now().getTime() - Math.max(1, Number(retentionHours)) * 3_600_000;
      const kept = [];
      const removed = [];

      for (const record of cache.deliveries) {
        const expired = new Date(record.expiresAt).getTime() <= now().getTime();
        const beyondRetention = new Date(record.createdAt).getTime() < cutoff;
        if (expired || beyondRetention) {
          await unlink(path.join(objectsDir, record.fileName)).catch(() => {});
          removed.push(record.id);
        } else {
          kept.push(record);
        }
      }

      cache.deliveries = kept;
      await save();
      return { removed: removed.length, removedIds: removed, kept: kept.length, retentionHours };
    },

    async stats() {
      await load();
      return {
        deliveries: cache.deliveries.length,
        publicHostConfigured: Boolean(publicOrigin),
        retentionHours,
        note: "Local preview tokens expire after one hour at most. Public hosting is not provisioned.",
      };
    },
  };
}
