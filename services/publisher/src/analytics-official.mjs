/**
 * Official analytics retrieval, prepared but closed.
 *
 * The functions map only values the platform actually returns. A missing
 * metric is omitted, never turned into zero. The dashboard refuses to call
 * them while LIVE_POLICY.officialAnalyticsEnabled is false; manual CSV/JSON
 * import remains the only active analytics path.
 */
import { LIVE_POLICY } from "./platforms.mjs";
import { PlatformApiError, request } from "./http.mjs";
import { tiktokError } from "./tiktok.mjs";

const GRAPH = "https://graph.facebook.com/v27.0";
const DATA = "https://www.googleapis.com/youtube/v3";

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function measuredAt(now) {
  return new Date(now).toISOString();
}

function mapTikTokVideo(video, { campaignId, brandId, now }) {
  const metrics = {};
  const pairs = {
    views: video.view_count,
    likes: video.like_count,
    comments: video.comment_count,
    shares: video.share_count,
  };
  for (const [key, value] of Object.entries(pairs)) {
    const parsed = number(value);
    if (parsed !== null) metrics[key] = parsed;
  }
  if (Object.keys(metrics).length === 0) return null;
  return {
    platform: "tiktok",
    campaignId,
    brandId: brandId ?? null,
    publicationId: String(video.id ?? ""),
    measuredAt: measuredAt(now),
    analyticsSource: "tiktok-display-api",
    metrics,
  };
}

function mapInstagramInsights(mediaId, payload, { campaignId, brandId, now }) {
  const metrics = {};
  const aliases = {
    views: ["views", "plays"],
    reach: ["reach"],
    likes: ["likes"],
    comments: ["comments"],
    shares: ["shares"],
    saves: ["saved", "saves"],
  };
  const values = new Map((payload?.data ?? []).map((entry) => [entry.name, entry.values?.[0]?.value ?? entry.total_value?.value]));

  for (const [key, names] of Object.entries(aliases)) {
    const found = names.find((name) => values.has(name));
    const parsed = found ? number(values.get(found)) : null;
    if (parsed !== null) metrics[key] = parsed;
  }

  if (Object.keys(metrics).length === 0) return null;
  return {
    platform: "instagram",
    campaignId,
    brandId: brandId ?? null,
    publicationId: String(mediaId),
    measuredAt: measuredAt(now),
    analyticsSource: "instagram-graph-insights",
    metrics,
  };
}

function mapYouTubeStatistics(videoId, statistics, { campaignId, brandId, now }) {
  const metrics = {};
  const pairs = { views: statistics?.viewCount, likes: statistics?.likeCount, comments: statistics?.commentCount };
  for (const [key, value] of Object.entries(pairs)) {
    const parsed = number(value);
    if (parsed !== null) metrics[key] = parsed;
  }
  if (Object.keys(metrics).length === 0) return null;
  return {
    platform: "youtube",
    campaignId,
    brandId: brandId ?? null,
    publicationId: String(videoId),
    measuredAt: measuredAt(now),
    analyticsSource: "youtube-data-api",
    metrics,
  };
}

/** Retrieves official values. Callers must already hold a valid permission. */
export async function fetchOfficialAnalytics({
  platform,
  accessToken,
  campaignId,
  brandId = null,
  publicationId,
  fetchImpl = globalThis.fetch,
  now = new Date(),
} = {}) {
  if (!platform || !accessToken) throw new PlatformApiError("A platform and access token are required.", { platform });
  if (!campaignId) throw new PlatformApiError("A campaign id is required for attribution.", { platform });
  if (!publicationId) throw new PlatformApiError("A platform publication id is required.", { platform });

  if (platform === "tiktok") {
    const result = await request("https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,like_count,comment_count,share_count,view_count,create_time", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ max_count: 20 }),
      fetchImpl,
      platform,
    });
    const error = tiktokError(result.payload, "tiktok");
    if (error) throw error;
    const videos = result.payload?.data?.videos ?? [];
    const match = videos.find((video) => String(video.id) === String(publicationId));
    if (!match) return { record: null, reason: "The platform has not returned this video yet." };
    return { record: mapTikTokVideo(match, { campaignId, brandId, now }) };
  }

  if (platform === "instagram") {
    const url = `${GRAPH}/${encodeURIComponent(publicationId)}/insights?metric=views,reach,likes,comments,shares,saved`;
    const result = await request(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetchImpl,
      platform,
    });
    return { record: mapInstagramInsights(publicationId, result.payload, { campaignId, brandId, now }) };
  }

  if (platform === "youtube") {
    const result = await request(`${DATA}/videos?part=statistics&id=${encodeURIComponent(publicationId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetchImpl,
      platform,
    });
    const video = result.payload?.items?.[0];
    if (!video) return { record: null, reason: "The platform has not returned this video yet." };
    return { record: mapYouTubeStatistics(publicationId, video.statistics, { campaignId, brandId, now }) };
  }

  throw new PlatformApiError(`Official analytics are not implemented for ${platform}.`, { platform, code: "unsupported" });
}

/** The dashboard entry point. It refuses before any network access today. */
export async function retrieveAnalytics(input) {
  if (!LIVE_POLICY.officialAnalyticsEnabled) {
    return {
      status: 409,
      blocked: true,
      error: "Official analytics retrieval is disabled by policy in this phase. Use the measured CSV/JSON import.",
      liveAnalyticsEnabled: false,
    };
  }
  const result = await fetchOfficialAnalytics(input);
  return { status: 200, liveAnalyticsEnabled: true, ...result };
}

export const OFFICIAL_ANALYTICS_METRICS = Object.freeze({
  tiktok: ["views", "likes", "comments", "shares"],
  instagram: ["views", "reach", "likes", "comments", "shares", "saves"],
  youtube: ["views", "likes", "comments"],
});
