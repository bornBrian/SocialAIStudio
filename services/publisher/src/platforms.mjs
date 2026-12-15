/**
 * Platform adapter definitions.
 *
 * These are contracts, not live integrations. Every endpoint, scope and
 * credential name is documented so the external approval work is visible and
 * testable. Phase 7.7 makes no network call.
 *
 * The limits are deliberately conservative publishing rules taken from the
 * public platform documentation. They are guardrails for the package we would
 * upload, not a platform certification.
 */

export const LIVE_POLICY = Object.freeze({
  livePublishingEnabled: false,
  schedulingEnabled: false,
  automaticPublish: false,
  officialAnalyticsEnabled: false,
  oauthConnectionsEnabled: true,
  note:
    "Phase 7.8 adds real OAuth and upload workflows, but every publication and official analytics pull stays closed by code. A person must connect an account before any authorized call can run.",
});

/** Environment variable names only. Values are never read by the dashboard. */
export const CREDENTIAL_ENV = Object.freeze({
  tiktok: {
    clientId: "TIKTOK_CLIENT_KEY",
    clientSecret: "TIKTOK_CLIENT_SECRET",
    redirectUri: "TIKTOK_REDIRECT_URI",
  },
  instagram: {
    clientId: "META_APP_ID",
    clientSecret: "META_APP_SECRET",
    redirectUri: "META_REDIRECT_URI",
  },
  youtube: {
    clientId: "YOUTUBE_CLIENT_ID",
    clientSecret: "YOUTUBE_CLIENT_SECRET",
    redirectUri: "YOUTUBE_REDIRECT_URI",
  },
});

export const PLATFORM_ADAPTERS = Object.freeze({
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    api: {
      documentation: "https://developers.tiktok.com/doc/content-posting-api-get-started",
      baseUrl: "https://open.tiktokapis.com",
      authorizationUrl: "https://www.tiktok.com/v2/auth/authorize/",
      tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
      publishEndpoint: "/v2/post/publish/video/init/",
      inboxEndpoint: "/v2/post/publish/inbox/video/init/",
      creatorInfoEndpoint: "/v2/post/publish/creator_info/query/",
      statusEndpoint: "/v2/post/publish/status/fetch/",
      userInfoEndpoint: "/v2/user/info/",
      revokeUrl: "https://open.tiktokapis.com/v2/oauth/revoke/",
    },
    auth: {
      flow: "oauth2-authorization-code",
      scopes: ["user.info.basic", "video.publish", "video.upload"],
      redirectPath: "/oauth/tiktok/callback",
      pkce: false,
      tokenAuth: "form",
      revocation: "tiktok-revoke-endpoint",
    },
    limits: {
      captionCharacters: 2200,
      hashtags: 20,
      titleCharacters: 0,
      minDurationSeconds: 3,
      maxDurationSeconds: 600,
      aspect: "9:16",
      width: 1080,
      height: 1920,
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      maxBytes: 4_000_000_000,
    },
    metadata: {
      requiresTitle: false,
      requiresCover: false,
      captionSource: "platform-copy.caption",
    },
    externalDependencies: [
      "TikTok developer app with Content Posting API access",
      "App audit approval for direct post (unaudited apps are restricted to private posts)",
      "Verified TikTok account and OAuth consent for the target account",
      "TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET and a registered redirect URI",
    ],
  },

  instagram: {
    id: "instagram",
    label: "Instagram Reels",
    api: {
      documentation: "https://developers.facebook.com/docs/instagram-platform/content-publishing",
      baseUrl: "https://graph.facebook.com",
      version: "v27.0",
      authorizationUrl: "https://www.facebook.com/v27.0/dialog/oauth",
      tokenUrl: "https://graph.facebook.com/v27.0/oauth/access_token",
      accountsEndpoint: "/v27.0/me/accounts",
      publishEndpoint: "/v27.0/{ig-user-id}/media",
      statusEndpoint: "/v27.0/{ig-container-id}",
      publishStatusEndpoint: "/v27.0/{ig-user-id}/media_publish",
      permissionsEndpoint: "/v27.0/me/permissions",
    },
    auth: {
      flow: "oauth2-authorization-code",
      scopes: [
        "instagram_basic",
        "instagram_content_publish",
        "pages_show_list",
        "pages_read_engagement",
        "business_management",
      ],
      redirectPath: "/oauth/instagram/callback",
      pkce: false,
      tokenAuth: "form",
      longLivedExchange: true,
      revocation: "meta-permissions-delete",
    },
    limits: {
      captionCharacters: 2200,
      hashtags: 30,
      titleCharacters: 0,
      minDurationSeconds: 3,
      maxDurationSeconds: 900,
      aspect: "9:16",
      width: 1080,
      height: 1920,
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      maxBytes: 1_000_000_000,
    },
    metadata: {
      requiresTitle: false,
      requiresCover: true,
      captionSource: "platform-copy.caption",
    },
    externalDependencies: [
      "Instagram professional account linked to a Facebook Page",
      "Meta app with Instagram content publishing permission",
      "App review / advanced access for instagram_content_publish",
      "META_APP_ID, META_APP_SECRET and a registered redirect URI",
      "A publicly reachable video URL for container creation (not a local path)",
    ],
  },

  youtube: {
    id: "youtube",
    label: "YouTube Shorts",
    api: {
      documentation: "https://developers.google.com/youtube/v3/docs/videos/insert",
      baseUrl: "https://www.googleapis.com",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      publishEndpoint: "/upload/youtube/v3/videos",
      statusEndpoint: "/youtube/v3/videos",
      channelEndpoint: "/youtube/v3/channels",
    },
    auth: {
      flow: "oauth2-authorization-code",
      scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
      redirectPath: "/oauth/youtube/callback",
      pkce: true,
      tokenAuth: "form",
      revocation: "google-revoke-endpoint",
    },
    limits: {
      captionCharacters: 5000,
      hashtags: 15,
      titleCharacters: 100,
      minDurationSeconds: 3,
      maxDurationSeconds: 180,
      aspect: "9:16",
      width: 1080,
      height: 1920,
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      maxBytes: 256_000_000_000,
    },
    metadata: {
      requiresTitle: true,
      requiresCover: false,
      captionSource: "platform-copy.caption",
    },
    externalDependencies: [
      "Google Cloud project with YouTube Data API v3 enabled",
      "OAuth consent screen and a verified app for the upload scope",
      "YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and a registered redirect URI",
      "Quota allocation for video uploads (the default daily quota is limited)",
      "#Shorts in the title or a vertical video of 3 minutes or less for Shorts placement",
    ],
  },
});

export const PLATFORM_IDS = Object.freeze(Object.keys(PLATFORM_ADAPTERS));

export function adapterFor(platform) {
  return PLATFORM_ADAPTERS[platform] ?? null;
}

/**
 * Readiness uses presence only. A missing variable is reported by name; a
 * present variable is never printed or returned.
 */
export function adapterReadiness(platform, env = process.env) {
  const adapter = adapterFor(platform);
  if (!adapter) return { platform, known: false, configured: false, missing: [], dependencies: [] };

  const credentials = CREDENTIAL_ENV[platform] ?? {};
  const missing = Object.entries(credentials)
    .filter(([, name]) => !String(env?.[name] ?? "").trim())
    .map(([, name]) => name);

  return {
    platform,
    known: true,
    configured: missing.length === 0,
    missing,
    dependencies: [...adapter.externalDependencies],
    policy: { ...LIVE_POLICY },
  };
}

export function readinessReport(env = process.env) {
  return PLATFORM_IDS.map((platform) => adapterReadiness(platform, env));
}
