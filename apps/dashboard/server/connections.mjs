/**
 * Account connections, signed media previews and the closed analytics bridge.
 *
 * This service owns the shared OAuth service and media delivery store. It does
 * not publish or schedule content and it never returns a token.
 */
import path from "node:path";

import { LIVE_POLICY, PLATFORM_IDS } from "../../../services/publisher/src/platforms.mjs";
import { createOAuthService } from "../../../services/publisher/src/oauth.mjs";
import { createMediaDelivery } from "../../../services/publisher/src/media-delivery.mjs";
import {
  OFFICIAL_ANALYTICS_METRICS,
  retrieveAnalytics,
} from "../../../services/publisher/src/analytics-official.mjs";
import { workflowFor } from "../../../services/publisher/src/execution.mjs";

export function createConnectionsService({
  dataDir,
  vault,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
} = {}) {
  if (!dataDir) throw new Error("createConnectionsService requires a dataDir.");
  if (!vault) throw new Error("createConnectionsService requires the shared token vault.");

  const oauth = createOAuthService({
    directory: path.join(dataDir, "oauth"),
    vault,
    env,
    fetchImpl,
    now,
  });
  const media = createMediaDelivery({
    directory: path.join(dataDir, "media-delivery"),
    publicBaseUrl: env.MEDIA_PUBLIC_BASE_URL ?? null,
    now,
  });

  return {
    oauth,
    media,

    async statuses() {
      const connections = await oauth.statuses();
      const stats = await media.stats();
      return {
        connections,
        policy: { ...LIVE_POLICY },
        mediaHosting: {
          ...stats,
          publicHostConfigured: Boolean(env.MEDIA_PUBLIC_BASE_URL),
          warning: env.MEDIA_PUBLIC_BASE_URL
            ? "A public base URL is configured. The host must serve the signed /oauth-media route. This project does not provision it."
            : "No public media host is configured. Instagram Reels cannot fetch the rendered file. TikTok and YouTube upload the file directly.",
        },
        workflows: PLATFORM_IDS.map((platform) => workflowFor(platform, { hasPublicMediaUrl: Boolean(env.MEDIA_PUBLIC_BASE_URL) })),
        officialAnalytics: {
          enabled: LIVE_POLICY.officialAnalyticsEnabled,
          metrics: OFFICIAL_ANALYTICS_METRICS,
          note: "Retrieval code is implemented and closed. Manual CSV/JSON import remains the active path.",
        },
        note: "Connection state comes from the encrypted local vault. A green state means the token and account were verified, not that publishing is enabled.",
      };
    },

    async status(platform) {
      return oauth.status(platform);
    },

    async start(platform) {
      return oauth.start(platform);
    },

    async callback(platform, query) {
      return oauth.handleCallback(platform, query);
    },

    async disconnect(platform) {
      return oauth.disconnect(platform);
    },

    async linkMedia({ file, campaignId, mimeType, label, ttlSeconds }) {
      return media.create({ file, campaignId, mimeType, label, requestedTtlSeconds: ttlSeconds });
    },

    async resolveMedia(token) {
      return media.resolve(token);
    },

    async cleanupMedia() {
      return media.cleanup();
    },

    async officialAnalytics(platform, input) {
      if (!PLATFORM_IDS.includes(platform)) return { error: `Unknown platform "${platform}".`, status: 400 };
      if (!LIVE_POLICY.officialAnalyticsEnabled) {
        return {
          status: 409,
          blocked: true,
          error: "Official analytics retrieval is disabled by policy in this phase. Use the measured CSV/JSON import.",
          liveAnalyticsEnabled: false,
        };
      }
      const token = await oauth.getAccessToken(platform);
      if (token.error) return token;
      return retrieveAnalytics({
        platform,
        accessToken: token.accessToken,
        campaignId: input?.campaignId,
        brandId: input?.brandId ?? null,
        publicationId: input?.platformPostId ?? input?.publicationId,
        ...(input?.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      });
    },
  };
}
