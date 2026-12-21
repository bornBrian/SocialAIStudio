/**
 * YouTube Data API v3 resumable upload client.
 *
 * The upload session is created with uploadType=resumable. Chunks are sent to
 * the returned Location URL. A 308 response carries the next byte offset, so a
 * dropped connection resumes instead of restarting or duplicating the video.
 */
import { PlatformApiError, request, safeMessage } from "./http.mjs";

const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";
const DATA = "https://www.googleapis.com/youtube/v3";

function googleError(payload, status, headers, platform = "youtube") {
  const error = payload?.error;
  const reason = error?.errors?.[0]?.reason ?? error?.status ?? null;
  const retryable = status === 429 || status >= 500 || status === 408;
  return new PlatformApiError(safeMessage(error?.message ?? "YouTube API error"), {
    platform,
    status,
    code: String(reason ?? `http_${status}`),
    retryable,
    retryAfterMs: Number(headers?.get?.("retry-after") ?? 0) * 1000 || null,
  });
}

function assertOk(result) {
  if (result.response?.ok === false) throw googleError(result.payload, result.status, result.headers);
  return result.payload;
}

function parseRange(headers) {
  const raw = headers?.get?.("range");
  const match = /bytes=0-(\d+)/i.exec(raw ?? "");
  return match ? Number(match[1]) : null;
}

export function createYouTubeClient({ accessToken, fetchImpl = globalThis.fetch } = {}) {
  if (!accessToken) throw new Error("createYouTubeClient requires an access token.");

  return {
    async getChannel() {
      const result = await request(`${DATA}/channels?part=snippet,contentDetails&mine=true`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        fetchImpl,
        platform: "youtube",
      });
      const data = assertOk(result);
      const channel = data.items?.[0];
      if (!channel) {
        throw new PlatformApiError("This Google account has no YouTube channel.", { platform: "youtube", code: "no_channel" });
      }
      return { accountId: channel.id, displayName: channel.snippet?.title ?? null };
    },

    async startResumableUpload({ bytes, mimeType = "video/mp4", title, description = "", tags = [], privacyStatus = "private", categoryId = "22", madeForKids = false, publishAt = null }) {
      const metadata = {
        snippet: {
          title: String(title ?? "").slice(0, 100),
          description: String(description ?? "").slice(0, 5000),
          tags: Array.isArray(tags) ? tags.map(String).slice(0, 15) : [],
          categoryId: String(categoryId),
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: Boolean(madeForKids),
          ...(publishAt ? { publishAt } : {}),
        },
      };

      const result = await request(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(bytes),
          "X-Upload-Content-Type": mimeType,
        },
        body: JSON.stringify(metadata),
        fetchImpl,
        platform: "youtube",
      });
      assertOk(result);
      const location = result.headers.get("location");
      if (!location) {
        throw new PlatformApiError("YouTube did not return a resumable upload location.", { platform: "youtube", code: "missing_upload_location" });
      }
      return { uploadUrl: location, bytes, mimeType, metadata };
    },

    /** Asks the session how many bytes it already holds. */
    async getResumeOffset(uploadUrl, totalBytes) {
      const result = await request(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Range": `bytes */${totalBytes}`,
          "Content-Length": "0",
        },
        body: null,
        fetchImpl,
        platform: "youtube",
      }).catch((error) => {
        if (error?.status === 308) return { status: 308, headers: error.headers ?? { get: () => null } };
        throw error;
      });
      if (result.status === 308) {
        const lastByte = parseRange(result.headers);
        return lastByte === null ? null : lastByte + 1;
      }
      return null;
    },

    /**
     * Sends one chunk. A 308 means accepted but incomplete and returns the
     * next offset. The final chunk returns the created video resource.
     */
    async sendChunk(uploadUrl, chunk, { start, total, mimeType = "video/mp4" }) {
      const end = start + chunk.length - 1;
      let result;
      try {
        result = await request(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": mimeType,
            "Content-Length": String(chunk.length),
            "Content-Range": `bytes ${start}-${end}/${total}`,
          },
          body: chunk,
          fetchImpl,
          platform: "youtube",
          timeoutMs: 180_000,
        });
      } catch (error) {
        // request() treats 308 as an error because it is not 2xx. Map it back.
        if (error?.status === 308) {
          const lastByte = parseRange(error.headers);
          return { complete: false, nextOffset: lastByte === null ? end + 1 : lastByte + 1, status: 308 };
        }
        throw error;
      }

      const data = assertOk(result);
      return { complete: true, video: data, nextOffset: total, status: result.status };
    },

    /**
     * Uploads a buffer with resume. `onProgress` receives byte offsets only;
     * no token or upload URL is exposed to a caller.
     */
    async uploadVideo(buffer, {
      title,
      description = "",
      tags = [],
      privacyStatus = "private",
      categoryId = "22",
      madeForKids = false,
      publishAt = null,
      chunkSize = 8 * 1024 * 1024,
      onProgress = null,
      signal = null,
    } = {}) {
      const size = buffer.length;
      if (!Number.isFinite(size) || size <= 0) {
        throw new PlatformApiError("The video buffer is empty.", { platform: "youtube", code: "invalid_media" });
      }

      const session = await this.startResumableUpload({
        bytes: size,
        title,
        description,
        tags,
        privacyStatus,
        categoryId,
        madeForKids,
        publishAt,
      });

      let offset = 0;
      let attempts = 0;
      while (offset < size) {
        if (signal?.aborted) throw new PlatformApiError("Upload was cancelled.", { platform: "youtube", code: "cancelled" });
        const end = Math.min(offset + chunkSize, size);
        const chunk = buffer.subarray(offset, end);

        try {
          const result = await this.sendChunk(session.uploadUrl, chunk, { start: offset, total: size, mimeType: session.mimeType });
          if (result.complete) {
            onProgress?.({ bytesSent: size, totalBytes: size });
            if (!result.video?.id) {
              throw new PlatformApiError("YouTube accepted the upload without a video id.", { platform: "youtube", code: "missing_video_id" });
            }
            return { videoId: result.video.id, confirmed: true, status: result.video.status ?? null, bytes: size };
          }
          offset = result.nextOffset ?? end;
          attempts = 0;
          onProgress?.({ bytesSent: offset, totalBytes: size });
        } catch (error) {
          attempts += 1;
          if (attempts > 3 || error.retryable === false) throw error;
          const resumed = await this.getResumeOffset(session.uploadUrl, size).catch(() => null);
          offset = Number.isFinite(resumed) ? resumed : offset;
        }
      }

      throw new PlatformApiError("YouTube did not confirm the final chunk before the upload ended.", {
        platform: "youtube",
        code: "upload_incomplete",
        retryable: true,
      });
    },

    async getVideo(videoId) {
      if (!videoId) return null;
      const result = await request(`${DATA}/videos?part=snippet,status,statistics&id=${encodeURIComponent(videoId)}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        fetchImpl,
        platform: "youtube",
      });
      const data = assertOk(result);
      const video = data.items?.[0];
      if (!video) return null;
      return {
        id: video.id,
        title: video.snippet?.title ?? null,
        status: video.status?.uploadStatus ?? null,
        privacyStatus: video.status?.privacyStatus ?? null,
        publishedAt: video.snippet?.publishedAt ?? null,
        statistics: video.statistics ?? {},
      };
    },
  };
}
