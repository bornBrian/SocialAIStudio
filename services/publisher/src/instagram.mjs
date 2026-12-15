/**
 * Instagram Reels client for the official Graph API.
 *
 * A Reel is two steps: create a media container that points at a publicly
 * reachable video URL, wait for status_code FINISHED, then publish the
 * container. No local file can be sent to this endpoint without a public
 * host. The client never claims success without a returned media id.
 */
import { PlatformApiError, request, safeMessage, withRetry } from "./http.mjs";

const GRAPH = "https://graph.facebook.com";
const VERSION = "v27.0";

function metaError(payload, platform = "instagram") {
  const error = payload?.error;
  if (!error) return null;
  return new PlatformApiError(safeMessage(error.message ?? "Meta Graph API error"), {
    platform,
    status: Number(error.code) === 190 ? 401 : null,
    code: String(error.code ?? error.type ?? "meta_error"),
    retryable: [1, 2, 4].includes(Number(error.code)),
    details: { type: error.type ?? null, subcode: error.error_subcode ?? null },
  });
}

function assertOk(payload) {
  const error = metaError(payload);
  if (error) throw error;
  if (!payload || typeof payload !== "object") {
    throw new PlatformApiError("Meta returned an empty response.", { platform: "instagram", code: "empty_response" });
  }
  return payload;
}

export function createInstagramClient({ accessToken, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), igUserId = null } = {}) {
  if (!accessToken) throw new Error("createInstagramClient requires an access token.");

  async function graph(path, { method = "GET", params = null, body = null } = {}) {
    const query = new URLSearchParams();
    if (params) for (const [key, value] of Object.entries(params)) query.set(key, String(value));
    const url = `${GRAPH}/${VERSION}${path}${query.size ? `?${query}` : ""}`;
    const result = await request(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: body ? new URLSearchParams(body).toString() : null,
      fetchImpl,
      platform: "instagram",
    });
    return assertOk(result.payload);
  }

  return {
    async getProfessionalAccount() {
      const accounts = await graph("/me/accounts", {
        params: { fields: "id,name,instagram_business_account{id,username}" },
      });
      const page = (accounts.data ?? []).find((entry) => entry.instagram_business_account?.id);
      if (!page) {
        throw new PlatformApiError(
          "No Instagram professional account is linked to a Facebook Page for this token.",
          { platform: "instagram", code: "no_professional_account" },
        );
      }
      return {
        accountId: page.instagram_business_account.id,
        username: page.instagram_business_account.username ?? null,
        pageId: page.id,
        pageName: page.name ?? null,
      };
    },

    async getAccount() {
      if (igUserId) {
        const data = await graph(`/${encodeURIComponent(igUserId)}`, { params: { fields: "id,username,account_type" } });
        return { accountId: data.id, username: data.username ?? null, accountType: data.account_type ?? null };
      }
      return this.getProfessionalAccount();
    },

    async getPublishingLimit(userId) {
      return graph(`/${encodeURIComponent(userId)}/content_publishing_limit`, {
        params: { fields: "quota_usage,config" },
      });
    },

    async createReelContainer({ igUserId: userId, videoUrl, caption, coverUrl = null, shareToFeed = true }) {
      if (!/^https:\/\//i.test(String(videoUrl ?? ""))) {
        throw new PlatformApiError("Instagram requires a public HTTPS video URL.", {
          platform: "instagram",
          code: "public_url_required",
        });
      }
      const body = {
        media_type: "REELS",
        video_url: videoUrl,
        caption: String(caption ?? "").slice(0, 2200),
        share_to_feed: String(Boolean(shareToFeed)),
      };
      if (coverUrl) body.cover_url = coverUrl;
      const data = await graph(`/${encodeURIComponent(userId)}/media`, { method: "POST", body });
      if (!data.id) throw new PlatformApiError("Meta did not return a container id.", { platform: "instagram", code: "missing_container_id" });
      return { containerId: data.id };
    },

    async getContainerStatus(containerId) {
      const data = await graph(`/${encodeURIComponent(containerId)}`, { params: { fields: "status_code,status" } });
      const status = data.status_code ?? "UNKNOWN";
      return {
        containerId,
        status,
        detail: data.status ?? null,
        ready: status === "FINISHED",
        published: status === "PUBLISHED",
        failed: status === "ERROR" || status === "EXPIRED",
        terminal: ["FINISHED", "PUBLISHED", "ERROR", "EXPIRED"].includes(status),
      };
    },

    async waitForContainer(containerId, { attempts = 30, intervalMs = 10_000, signal = null } = {}) {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (signal?.aborted) throw new PlatformApiError("Container polling was cancelled.", { platform: "instagram", code: "cancelled" });
        const status = await this.getContainerStatus(containerId);
        if (status.failed) {
          throw new PlatformApiError(`Instagram container ended in ${status.status}.`, {
            platform: "instagram",
            code: status.status.toLowerCase(),
            details: { detail: safeMessage(status.detail ?? "") },
          });
        }
        if (status.ready || status.published) return status;
        if (attempt < attempts) await sleep(intervalMs);
      }
      throw new PlatformApiError("Instagram did not finish processing the container before the timeout.", {
        platform: "instagram",
        code: "container_timeout",
        retryable: true,
      });
    },

    async publishContainer({ igUserId: userId, containerId }) {
      const data = await graph(`/${encodeURIComponent(userId)}/media_publish`, {
        method: "POST",
        body: { creation_id: containerId },
      });
      if (!data.id) throw new PlatformApiError("Meta did not confirm a published media id.", { platform: "instagram", code: "missing_media_id" });
      return { mediaId: data.id, confirmed: true };
    },

    async getMedia(mediaId) {
      return graph(`/${encodeURIComponent(mediaId)}`, {
        params: { fields: "id,media_type,permalink,timestamp,username" },
      });
    },

    async publishReel({ igUserId: userId, videoUrl, caption, coverUrl = null }) {
      const container = await this.createReelContainer({ igUserId: userId, videoUrl, caption, coverUrl });
      await this.waitForContainer(container.containerId);
      const published = await this.publishContainer({ igUserId: userId, containerId: container.containerId });
      let media = null;
      try {
        media = await withRetry(() => this.getMedia(published.mediaId), { attempts: 2, sleep });
      } catch {
        // The media id is the official confirmation; the permalink may lag.
      }
      return { ...published, containerId: container.containerId, permalink: media?.permalink ?? null, media };
    },
  };
}
