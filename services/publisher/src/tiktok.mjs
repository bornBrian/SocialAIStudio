/**
 * TikTok Content Posting API client.
 *
 * Implemented from the official Direct Post and Upload references. The client
 * performs no call until a caller supplies an access token and invokes a
 * method. The dashboard publication gate never invokes it in Phase 7.8.
 */
import { PlatformApiError, request, safeMessage, withRetry } from "./http.mjs";

const BASE = "https://open.tiktokapis.com";
const MIN_CHUNK = 5 * 1024 * 1024;
const DEFAULT_CHUNK = 10 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;

export function tiktokError(payload, platform = "tiktok") {
  const error = payload?.error;
  if (!error || error.code === "ok" || error.code === 0) return null;
  const retryable = ["rate_limit_exceeded", "internal_error", "server_error"].includes(String(error.code));
  return new PlatformApiError(safeMessage(error.message ?? error.code ?? "TikTok API error"), {
    platform,
    code: String(error.code ?? "tiktok_error"),
    retryable,
  });
}

function assertOk(payload, platform = "tiktok") {
  const error = tiktokError(payload, platform);
  if (error) throw error;
  return payload?.data ?? payload ?? {};
}

/** A chunk plan must cover every byte once and respect TikTok's chunk range. */
export function planUploadChunks(totalBytes, chunkSize = DEFAULT_CHUNK) {
  const total = Math.floor(Number(totalBytes));
  if (!Number.isFinite(total) || total <= 0) return { error: "Video size must be a positive number of bytes." };
  if (total > 4_000_000_000) return { error: "Video is larger than TikTok's 4 GB limit." };

  let size = Math.floor(Number(chunkSize) || DEFAULT_CHUNK);
  if (total < MIN_CHUNK) size = total;
  size = Math.min(MAX_CHUNK, Math.max(MIN_CHUNK, size));
  if (size > total) size = total;

  const count = Math.ceil(total / size);
  if (count > 1000) return { error: "The upload would need more than 1000 chunks." };
  return { chunkSize: size, totalChunkCount: count, totalBytes: total };
}

export function createTikTokClient({ accessToken, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  if (!accessToken) throw new Error("createTikTokClient requires an access token.");

  const auth = { Authorization: `Bearer ${accessToken}` };
  const jsonHeaders = { ...auth, "Content-Type": "application/json; charset=UTF-8" };

  async function post(path, body) {
    const result = await request(`${BASE}${path}`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(body ?? {}),
      fetchImpl,
      platform: "tiktok",
    });
    return assertOk(result.payload);
  }

  return {
    async getAccount() {
      const result = await request(
        `${BASE}/v2/user/info/?fields=open_id,union_id,avatar_url,display_name`,
        { headers: auth, fetchImpl, platform: "tiktok" },
      );
      const data = assertOk(result.payload);
      return { accountId: data.user?.open_id ?? null, displayName: data.user?.display_name ?? null };
    },

    /** Returns privacy options and interaction settings the app must show. */
    async getCreatorInfo() {
      return post("/v2/post/publish/creator_info/query/", {});
    },

    async initDirectPost({ caption, privacyLevel = "SELF_ONLY", videoBytes, chunkSize, totalChunkCount, disableDuet = false, disableComment = false, disableStitch = false, coverTimestampMs = null }) {
      const postInfo = {
        title: String(caption ?? "").slice(0, 2200),
        privacy_level: privacyLevel,
        disable_duet: Boolean(disableDuet),
        disable_comment: Boolean(disableComment),
        disable_stitch: Boolean(disableStitch),
      };
      if (Number.isInteger(coverTimestampMs) && coverTimestampMs >= 0) postInfo.video_cover_timestamp_ms = coverTimestampMs;

      return post("/v2/post/publish/video/init/", {
        post_info: postInfo,
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoBytes,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount,
        },
      });
    },

    async initInboxUpload({ videoBytes, chunkSize, totalChunkCount }) {
      return post("/v2/post/publish/inbox/video/init/", {
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoBytes,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount,
        },
      });
    },

    async uploadChunk(uploadUrl, chunk, { start, end, total }) {
      const result = await request(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(chunk.length),
          "Content-Range": `bytes ${start}-${end}/${total}`,
        },
        body: chunk,
        fetchImpl,
        platform: "tiktok",
        timeoutMs: 120_000,
      });
      return result.status;
    },

    /** Uploads a complete buffer in order and resumes from a failed chunk. */
    async uploadFile(buffer, { caption = "", privacyLevel = "SELF_ONLY", onProgress = null } = {}) {
      const plan = planUploadChunks(buffer.length);
      if (plan.error) throw new PlatformApiError(plan.error, { platform: "tiktok", code: "invalid_chunk_plan" });

      const init = await this.initDirectPost({
        caption,
        privacyLevel,
        videoBytes: plan.totalBytes,
        chunkSize: plan.chunkSize,
        totalChunkCount: plan.totalChunkCount,
      });
      const uploadUrl = init.upload_url;
      const publishId = init.publish_id;
      if (!uploadUrl || !publishId) {
        throw new PlatformApiError("TikTok did not return an upload URL and publish id.", { platform: "tiktok", code: "missing_upload_ticket" });
      }

      let offset = 0;
      let chunkIndex = 0;
      while (offset < buffer.length) {
        const end = Math.min(offset + plan.chunkSize, buffer.length) - 1;
        await withRetry(
          async () => {
            await this.uploadChunk(uploadUrl, buffer.subarray(offset, end + 1), {
              start: offset,
              end,
              total: buffer.length,
            });
          },
          { attempts: 3, sleep },
        );
        offset = end + 1;
        chunkIndex += 1;
        onProgress?.({ chunkIndex, totalChunkCount: plan.totalChunkCount, bytesSent: offset, totalBytes: buffer.length });
      }

      return { publishId, chunkCount: chunkIndex };
    },

    async getPublishStatus(publishId) {
      const data = await post("/v2/post/publish/status/fetch/", { publish_id: publishId });
      const status = data.status ?? "UNKNOWN";
      return {
        publishId,
        status,
        uploadedBytes: Number(data.uploaded_bytes ?? 0),
        failReason: data.fail_reason ?? null,
        publicalyAvailablePostId: data.publicaly_available_post_id ?? data.publicly_available_post_id ?? null,
        confirmedPublished: status === "PUBLISH_COMPLETE",
        failed: status === "FAILED",
        terminal: status === "PUBLISH_COMPLETE" || status === "FAILED",
      };
    },

    async waitForPublication(publishId, { attempts = 30, intervalMs = 5_000, signal = null } = {}) {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (signal?.aborted) throw new PlatformApiError("Status polling was cancelled.", { platform: "tiktok", code: "cancelled" });
        const status = await this.getPublishStatus(publishId);
        if (status.terminal) return status;
        if (attempt < attempts) await sleep(intervalMs);
      }
      return this.getPublishStatus(publishId);
    },
  };
}
