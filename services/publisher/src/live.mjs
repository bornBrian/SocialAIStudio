/**
 * Live publishing for the daily autopilot.
 *
 * This module is separate from the fail-closed publication gate in
 * `execution.mjs`. It is only called by `deploy/autopilot.mjs` after the owner
 * turns on two explicit switches: `config/autopilot.json` `liveEnabled: true`
 * and the environment variable `AUTOPILOT_LIVE=true`.
 *
 * Credentials are refresh tokens (YouTube, TikTok) or long-lived tokens
 * (Meta) supplied as environment variables. Access tokens are obtained in
 * memory for one run and are never logged, returned or written to disk.
 */
import { readFile as fsReadFile, stat } from "node:fs/promises";

import { PlatformApiError, request, safeMessage } from "./http.mjs";
import { createYouTubeClient } from "./youtube.mjs";
import { createTikTokClient } from "./tiktok.mjs";
import { createInstagramClient } from "./instagram.mjs";

export const LIVE_ENV = Object.freeze({
  youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"],
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REFRESH_TOKEN"],
  instagram: ["META_ACCESS_TOKEN"],
  facebook: ["FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_ACCESS_TOKEN"],
});

export const LIVE_PLATFORMS = Object.freeze(Object.keys(LIVE_ENV));

function present(env, name) {
  return String(env?.[name] ?? "").trim().length > 0;
}

/** Presence-only readiness. Never returns a credential value. */
export function liveReadiness(env = process.env) {
  const report = {};
  for (const platform of LIVE_PLATFORMS) {
    const missing = LIVE_ENV[platform].filter((name) => !present(env, name));
    report[platform] = { ready: missing.length === 0, missing };
  }
  return report;
}

function formBody(entries) {
  return new URLSearchParams(entries).toString();
}

/** Exchange a YouTube refresh token for a short-lived access token. */
export async function refreshYouTubeAccessToken({ clientId, clientSecret, refreshToken, fetchImpl = globalThis.fetch } = {}) {
  if (!clientId || !clientSecret || !refreshToken) {
    throw new PlatformApiError("YouTube refresh credentials are incomplete.", { platform: "youtube", code: "not_configured" });
  }
  const result = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
    fetchImpl,
    platform: "youtube",
  });
  const token = result.payload?.access_token;
  if (!token) {
    throw new PlatformApiError("Google did not return an access token.", { platform: "youtube", code: "missing_access_token" });
  }
  return { accessToken: token, expiresIn: Number(result.payload?.expires_in ?? 0) || null };
}

/** Exchange a TikTok refresh token for an access token. */
export async function refreshTikTokAccessToken({ clientKey, clientSecret, refreshToken, fetchImpl = globalThis.fetch } = {}) {
  if (!clientKey || !clientSecret || !refreshToken) {
    throw new PlatformApiError("TikTok refresh credentials are incomplete.", { platform: "tiktok", code: "not_configured" });
  }
  const result = await request("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
    fetchImpl,
    platform: "tiktok",
  });
  const token = result.payload?.access_token;
  if (!token) {
    throw new PlatformApiError("TikTok did not return an access token.", { platform: "tiktok", code: "missing_access_token" });
  }
  // TikTok rotates refresh tokens: the returned value replaces the one sent.
  const nextRefreshToken =
    typeof result.payload?.refresh_token === "string" && result.payload.refresh_token.length > 0
      ? result.payload.refresh_token
      : null;
  return {
    accessToken: token,
    expiresIn: Number(result.payload?.expires_in ?? 0) || null,
    refreshToken: nextRefreshToken,
    refreshExpiresIn: Number(result.payload?.refresh_expires_in ?? 0) || null,
  };
}

function youTubeTitle({ title, caption }) {
  const base = String(title || caption?.split(/\r?\n/).find((line) => line.trim()) || "ClearSkin AI").trim();
  const shorts = /\b#shorts\b/i.test(base) ? base : `${base} #Shorts`;
  return shorts.slice(0, 100);
}

async function publishYouTube({ env, buffer, caption, title, privacyStatus, fetchImpl }) {
  const refreshed = await refreshYouTubeAccessToken({
    clientId: env.YOUTUBE_CLIENT_ID,
    clientSecret: env.YOUTUBE_CLIENT_SECRET,
    refreshToken: env.YOUTUBE_REFRESH_TOKEN,
    fetchImpl,
  });
  const client = createYouTubeClient({ accessToken: refreshed.accessToken, fetchImpl });
  const result = await client.uploadVideo(buffer, {
    title: youTubeTitle({ title, caption }),
    description: caption,
    tags: [],
    privacyStatus: privacyStatus || "public",
    categoryId: "22",
  });
  if (!result.confirmed || !result.videoId) {
    throw new PlatformApiError("YouTube did not confirm a video id.", { platform: "youtube", code: "missing_video_id" });
  }
  return { platformPostId: result.videoId, url: `https://www.youtube.com/shorts/${result.videoId}` };
}

async function publishTikTok({ env, buffer, caption, privacyLevel, fetchImpl, refreshToken, onRefreshToken }) {
  const currentRefreshToken = refreshToken ?? env.TIKTOK_REFRESH_TOKEN;
  const refreshed = await refreshTikTokAccessToken({
    clientKey: env.TIKTOK_CLIENT_KEY,
    clientSecret: env.TIKTOK_CLIENT_SECRET,
    refreshToken: currentRefreshToken,
    fetchImpl,
  });
  if (refreshed.refreshToken && refreshed.refreshToken !== currentRefreshToken) {
    // Hand the rotated token to the caller before any upload, so a failed post
    // cannot lose the only valid refresh token.
    if (typeof onRefreshToken === "function") await onRefreshToken(refreshed.refreshToken);
  }
  const client = createTikTokClient({ accessToken: refreshed.accessToken, fetchImpl });
  const uploaded = await client.uploadFile(buffer, {
    caption,
    privacyLevel: privacyLevel || "SELF_ONLY",
  });
  const status = await client.waitForPublication(uploaded.publishId, { attempts: 24, intervalMs: 5_000 });
  if (!status.confirmedPublished) {
    throw new PlatformApiError(
      status.failed ? `TikTok ended the upload as FAILED (${status.failReason ?? "no reason"}).` : "TikTok has not confirmed the post yet.",
      { platform: "tiktok", code: "not_confirmed", retryable: !status.failed },
    );
  }
  if (!status.publicalyAvailablePostId) {
    throw new PlatformApiError("TikTok confirmed the upload without a public post id.", { platform: "tiktok", code: "missing_post_id" });
  }
  return {
    platformPostId: String(status.publicalyAvailablePostId),
    url: `https://www.tiktok.com/video/${status.publicalyAvailablePostId}`,
  };
}

async function publishInstagram({ env, caption, publicMediaUrl, fetchImpl }) {
  if (!/^https:\/\//i.test(String(publicMediaUrl ?? ""))) {
    throw new PlatformApiError("Instagram needs a public HTTPS video URL.", { platform: "instagram", code: "public_url_required" });
  }
  const client = createInstagramClient({ accessToken: String(env.META_ACCESS_TOKEN).trim(), fetchImpl });
  const account = await client.getProfessionalAccount();
  const result = await client.publishReel({ igUserId: account.accountId, videoUrl: publicMediaUrl, caption });
  if (!result.confirmed || !result.mediaId) {
    throw new PlatformApiError("Instagram did not confirm a media id.", { platform: "instagram", code: "missing_media_id" });
  }
  return { platformPostId: result.mediaId, url: result.permalink ?? null };
}

async function facebookJson(url, { method = "POST", form = null, fetchImpl, timeoutMs = 60_000 }) {
  try {
    const result = await request(url, {
      method,
      headers: form ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
      body: form ? formBody(form) : null,
      fetchImpl,
      platform: "facebook",
      timeoutMs,
    });
    const payload = result.payload;
    if (payload?.error) {
      throw new PlatformApiError(safeMessage(payload.error.message ?? "Facebook API error"), {
        platform: "facebook",
        code: String(payload.error.code ?? "facebook_error"),
      });
    }
    return payload ?? {};
  } catch (error) {
    if (error instanceof PlatformApiError && error.platform === "facebook") throw error;
    throw error;
  }
}

async function publishFacebook({ env, buffer, caption, fetchImpl }) {
  const pageId = String(env.FACEBOOK_PAGE_ID).trim();
  const token = String(env.FACEBOOK_PAGE_ACCESS_TOKEN).trim();
  const base = `https://graph.facebook.com/v27.0/${encodeURIComponent(pageId)}/video_reels`;

  const started = await facebookJson(base, {
    form: { upload_phase: "start" },
    fetchImpl,
  });
  const videoId = started.video_id;
  const uploadUrl = started.upload_url ?? `https://rupload.facebook.com/video-upload/v27.0/${videoId}`;
  if (!videoId) {
    throw new PlatformApiError("Facebook did not return a video id.", { platform: "facebook", code: "missing_video_id" });
  }

  let uploadResponse;
  try {
    uploadResponse = await fetchImpl(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${token}`,
        offset: "0",
        file_size: String(buffer.length),
        "Content-Type": "video/mp4",
      },
      body: buffer,
    });
  } catch {
    throw new PlatformApiError("The Facebook upload could not be reached.", { platform: "facebook", code: "network_error", retryable: true });
  }
  const uploadText = await uploadResponse.text().catch(() => "");
  let uploadPayload = null;
  try {
    uploadPayload = uploadText ? JSON.parse(uploadText) : null;
  } catch {
    uploadPayload = null;
  }
  if (!uploadResponse.ok || uploadPayload?.error || uploadPayload?.success === false) {
    throw new PlatformApiError(
      safeMessage(uploadPayload?.error?.message ?? `Facebook rejected the upload (HTTP ${uploadResponse.status}).`),
      { platform: "facebook", code: String(uploadPayload?.error?.code ?? "upload_failed") },
    );
  }

  const finished = await facebookJson(base, {
    form: { upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", description: caption },
    fetchImpl,
  });
  if (finished.success !== true) {
    throw new PlatformApiError("Facebook did not confirm the Reel publication.", { platform: "facebook", code: "not_confirmed" });
  }
  return { platformPostId: String(videoId), url: `https://www.facebook.com/reel/${videoId}` };
}

/**
 * Publish one rendered file to one platform.
 * Returns `{ published: true, platformPostId, url }` or
 * `{ published: false, reasons: [...] }`. It never throws for a platform error.
 */
export function createLivePublisher({
  env = process.env,
  fetchImpl = globalThis.fetch,
  readFileImpl = fsReadFile,
  statImpl = stat,
  onTikTokRefreshToken = null,
} = {}) {
  let tiktokRefreshToken = null;
  return {
    readiness: liveReadiness(env),

    async publish({ platform, videoPath, caption, title = null, privacyStatus = null, privacyLevel = null, publicMediaUrl = null } = {}) {
      if (!LIVE_PLATFORMS.includes(platform)) {
        return { platform, published: false, reasons: [`No live publisher exists for platform "${platform}".`] };
      }
      if (!String(caption ?? "").trim()) {
        return { platform, published: false, reasons: ["The caption is empty."] };
      }
      if (!videoPath) {
        return { platform, published: false, reasons: ["The rendered video file is missing."] };
      }
      const info = await statImpl(videoPath).catch(() => null);
      if (!info?.isFile() || info.size <= 0) {
        return { platform, published: false, reasons: ["The rendered video file is missing or empty."] };
      }

      try {
        if (platform === "youtube") {
          const buffer = await readFileImpl(videoPath);
          const result = await publishYouTube({ env, buffer, caption, title, privacyStatus, fetchImpl });
          return { platform, published: true, ...result };
        }
        if (platform === "tiktok") {
          const buffer = await readFileImpl(videoPath);
          const result = await publishTikTok({
            env,
            buffer,
            caption,
            privacyLevel,
            fetchImpl,
            refreshToken: tiktokRefreshToken,
            onRefreshToken: async (next) => {
              tiktokRefreshToken = next;
              if (typeof onTikTokRefreshToken === "function") await onTikTokRefreshToken(next);
            },
          });
          return { platform, published: true, ...result };
        }
        if (platform === "facebook") {
          const buffer = await readFileImpl(videoPath);
          const result = await publishFacebook({ env, buffer, caption, fetchImpl });
          return { platform, published: true, ...result };
        }
        if (platform === "instagram") {
          const result = await publishInstagram({ env, caption, publicMediaUrl, fetchImpl });
          return { platform, published: true, ...result };
        }
        return { platform, published: false, reasons: ["Unhandled platform."] };
      } catch (error) {
        return {
          platform,
          published: false,
          reasons: [safeMessage(error?.message ?? "The platform call failed.")],
          code: error?.code ?? null,
        };
      }
    },
  };
}
