/**
 * Public media publication for the remote batch runner.
 *
 * Correction under review: Instagram fetches the video itself, and its
 * processing can be delayed or retried. A 15-minute link is therefore too
 * short. This module uses:
 *
 *   - a 3 600 s signed URL lifetime for Instagram,
 *   - at least 6 hours of KV retention, so a retry can still fetch the object,
 *   - a deterministic object key per campaign and content hash, so a retry
 *     reuses the same URL instead of uploading a second copy.
 *
 * The token format is the one the Worker already verifies:
 *   <id>.<expiresAtMs>.<base64url HMAC-SHA256 of "<id>.<expiresAtMs>">
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

export const INSTAGRAM_URL_TTL_SECONDS = 3600;
export const DEFAULT_URL_TTL_SECONDS = 900;
export const MIN_RETENTION_SECONDS = 6 * 60 * 60;
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

export function ttlForPlatform(platform) {
  return platform === "instagram" ? INSTAGRAM_URL_TTL_SECONDS : DEFAULT_URL_TTL_SECONDS;
}

/**
 * Prepare the media input a platform adapter needs. This does not upload or
 * publish anything. TikTok and YouTube take the local file; Instagram takes a
 * signed public HTTPS URL with a 3 600 s lifetime and 6 h KV retention.
 */
export async function prepareMediaInput({ platform, render, campaignId, mediaPublisher = null } = {}) {
  const file = render?.path ?? render?.file ?? null;
  const info = file ? await stat(file).catch(() => null) : null;
  if (!info?.isFile() || info.size <= 0) {
    return { error: "The rendered media file is missing or empty.", code: "missing_media" };
  }

  if (platform === "instagram") {
    if (!mediaPublisher) {
      return { error: "Instagram needs the media publisher for a public HTTPS URL.", code: "media_publisher_unavailable" };
    }
    const published = await mediaPublisher.publish({
      file,
      campaignId: campaignId ?? "unknown",
      platform: "instagram",
      contentType: "video/mp4",
    });
    if (published.error) return { error: published.error, code: published.code ?? "media_publish_failed" };
    return {
      platform,
      kind: "url",
      url: published.url,
      id: published.id,
      bytes: published.bytes,
      sha256: published.sha256,
      contentType: published.contentType,
      lifetimeSeconds: published.lifetimeSeconds,
      kvRetentionSeconds: published.kvRetentionSeconds,
      urlExpiresAt: published.urlExpiresAt,
      transport: "PULL_FROM_URL",
    };
  }

  if (platform === "tiktok" || platform === "youtube") {
    return {
      platform,
      kind: "file",
      path: file,
      bytes: info.size,
      contentType: "video/mp4",
      transport: platform === "tiktok" ? "FILE_UPLOAD" : "RESUMABLE_UPLOAD",
    };
  }

  return { error: `No media input is defined for platform "${platform}".`, code: "unsupported_platform" };
}

export function signToken(id, expiresAtMs, key) {
  return createHmac("sha256", key).update(`${id}.${expiresAtMs}`).digest("base64url");
}

export function buildToken(id, expiresAtMs, key) {
  return `${id}.${expiresAtMs}.${signToken(id, expiresAtMs, key)}`;
}

/** The same checks the Worker applies, usable before a deploy. */
export function verifyMediaToken(token, key, at = new Date()) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) return { error: "malformed", status: 400 };

  const [id, expiryRaw, signature] = parts;
  const expiresAt = Number(expiryRaw);
  if (!id || !Number.isFinite(expiresAt)) return { error: "malformed", status: 400 };

  const expected = signToken(id, expiresAt, key);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { error: "signature", status: 403 };
  }
  if (expiresAt <= at.getTime()) return { error: "expired", status: 410, expiresAt };
  return { id, expiresAt };
}

function safeId(value) {
  return String(value ?? "unknown")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "unknown";
}

export function createMediaPublisher({
  kv,
  signingKey,
  workerBaseUrl,
  now = () => new Date(),
  ttlSeconds = INSTAGRAM_URL_TTL_SECONDS,
  retentionSeconds = MIN_RETENTION_SECONDS,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!kv) throw new Error("createMediaPublisher requires a kv client.");
  if (!Buffer.isBuffer(signingKey) || signingKey.length !== 32) {
    throw new Error("createMediaPublisher requires a 32-byte signing key.");
  }
  if (!workerBaseUrl) throw new Error("createMediaPublisher requires workerBaseUrl.");
  if (retentionSeconds < MIN_RETENTION_SECONDS) {
    throw new Error(`retentionSeconds must be at least ${MIN_RETENTION_SECONDS} (six hours).`);
  }
  if (ttlSeconds > retentionSeconds) {
    throw new Error("The signed URL must not outlive the stored object.");
  }

  const base = String(workerBaseUrl).replace(/\/+$/, "");

  return {
    ttlSeconds,
    retentionSeconds,

    async publish({ file, campaignId, contentType = "video/mp4", platform = "instagram" } = {}) {
      const info = await stat(file).catch(() => null);
      if (!info?.isFile() || info.size <= 0) {
        return { error: "The media file is missing or empty.", code: "missing_file" };
      }
      if (info.size > MAX_MEDIA_BYTES) {
        return {
          error: `The file is ${info.size} bytes. KV allows 25 MiB (${MAX_MEDIA_BYTES} bytes) per value.`,
          code: "value_too_large",
        };
      }

      const room = await kv.hasRoom(info.size);
      if (room.error) return room;
      if (room.allowed === false) {
        return {
          error: "The 1 GiB KV budget has no room for this file.",
          code: "budget_exceeded",
          before: room.before,
          after: room.after,
        };
      }

      const buffer = await readFile(file);
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      // Deterministic: a retry of the same campaign and content reuses this key.
      const id = `media-${safeId(campaignId)}-${sha256.slice(0, 12)}`;

      const lifetime = platform === "instagram" ? INSTAGRAM_URL_TTL_SECONDS : ttlSeconds;
      const expiresAt = now().getTime() + lifetime * 1000;
      const token = buildToken(id, expiresAt, signingKey);

      const stored = await kv.putBuffer(`media:${id}`, buffer, {
        expirationTtl: retentionSeconds,
        contentType,
        metadata: {
          bytes: buffer.byteLength,
          sha256,
          contentType,
          campaignId: String(campaignId ?? "unknown"),
          expiresAt: new Date(expiresAt).toISOString(),
        },
      });
      if (stored.error) return stored;

      return {
        id,
        url: `${base}/m/${token}`,
        token,
        bytes: buffer.byteLength,
        sha256,
        contentType,
        platform,
        urlExpiresAt: new Date(expiresAt).toISOString(),
        kvRetentionSeconds: retentionSeconds,
        lifetimeSeconds: lifetime,
        reused: false,
      };
    },

    /** Local check with no network: signature and expiry only. */
    verify(token, at = now()) {
      return verifyMediaToken(token, signingKey, at instanceof Date ? at : new Date(at));
    },

    /** Remote check against the deployed Worker. Use only after a deploy. */
    async fetchCheck(url, at = now()) {
      const response = await fetchImpl(url, { method: "HEAD" });
      return {
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get("Content-Type"),
        contentLength: response.headers.get("Content-Length"),
        checkedAt: (at instanceof Date ? at : new Date(at)).toISOString(),
      };
    },
  };
}
