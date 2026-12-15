/**
 * Publishing-readiness service for the dashboard.
 *
 * This service prepares, validates and stores publication plans. It cannot
 * publish: the publisher package's live policy is closed and the store always
 * returns a refusal with reasons.
 */
import path from "node:path";

import {
  PLATFORM_ADAPTERS,
  PLATFORM_IDS,
  adapterReadiness,
  LIVE_POLICY,
} from "../../../services/publisher/src/platforms.mjs";
import { createPublicationStore, evaluatePublication } from "../../../services/publisher/src/publications.mjs";
import { createTokenVault } from "../../../services/publisher/src/tokens.mjs";
import { probeMedia } from "../../../services/publisher/src/probe.mjs";
import { validatePlatformPackage } from "../../../services/publisher/src/validation.mjs";

const CAMPAIGN_PLATFORM = Object.freeze({
  tiktok: "tiktok",
  reels: "instagram",
  shorts: "youtube",
});

export function createPublishingService({
  dataDir,
  campaignStore,
  reviewStore,
  now = () => new Date(),
  probe = probeMedia,
  env = process.env,
  vault = null,
} = {}) {
  if (!dataDir) throw new Error("createPublishingService requires a dataDir.");
  if (!campaignStore) throw new Error("createPublishingService requires a campaignStore.");

  const store = createPublicationStore({ directory: dataDir, now });
  const tokenVault = vault ?? createTokenVault({ directory: path.join(dataDir, "credentials"), now });

  async function readiness() {
    const tokens = await tokenVault.statuses();

    return {
      livePublishingEnabled: LIVE_POLICY.livePublishingEnabled,
      schedulingEnabled: LIVE_POLICY.schedulingEnabled,
      note: "Adapter readiness checks only that credential names and local tokens exist. No account permission is verified here.",
      platforms: PLATFORM_IDS.map((platform) => {
        const readinessState = adapterReadiness(platform, env);
        const token = tokens.find((entry) => entry.platform === platform);
        const adapter = PLATFORM_ADAPTERS[platform];

        return {
          ...readinessState,
          ready: readinessState.configured && token?.configured === true,
          token,
          label: adapter.label,
          documentation: adapter.api.documentation,
          scopes: adapter.auth.scopes,
          limits: adapter.limits,
        };
      }),
    };
  }

  async function withPolicy(record) {
    const evaluated = evaluatePublication(record);
    return {
      ...record,
      publishable: false,
      blockedReasons: evaluated.reasons,
      policy: {
        livePublishingEnabled: LIVE_POLICY.livePublishingEnabled,
        schedulingEnabled: LIVE_POLICY.schedulingEnabled,
      },
    };
  }

  async function freshMedia(record) {
    if (!record) return null;
    const detail = await campaignStore.get(record.campaignId);
    const videoFile = detail?.summary?.videoFile;
    if (!videoFile) return null;
    const probed = probe(path.join(detail.summary.absoluteDirectory, videoFile));
    if (!probed?.ok) return null;
    return {
      width: probed.width,
      height: probed.height,
      durationSeconds: probed.durationSeconds,
      bytes: probed.bytes,
      container: probed.container,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
    };
  }

  return {
    async readiness() {
      return readiness();
    },

    async list(filters = {}) {
      const records = await store.list(filters);
      return Promise.all(records.map(withPolicy));
    },

    async get(id) {
      const record = await store.get(id);
      return record ? withPolicy(record) : null;
    },

    async createFromCampaign({ campaignId, platform, title } = {}) {
      const campaignPlatform = String(platform ?? "").trim().toLowerCase();
      const publisherPlatform = CAMPAIGN_PLATFORM[campaignPlatform];

      if (!publisherPlatform) {
        return {
          status: 400,
          error: `Platform "${campaignPlatform}" is not supported. Choose tiktok, reels or shorts.`,
        };
      }

      const detail = await campaignStore.get(campaignId);
      if (!detail) return { status: 404, error: `Campaign "${campaignId}" was not found.` };
      if (!(detail.summary.platforms ?? []).includes(campaignPlatform)) {
        return {
          status: 400,
          error: `Campaign ${campaignId} was not produced for ${campaignPlatform}.`,
        };
      }

      const videoFile = detail.summary.videoFile;
      if (!videoFile) return { status: 409, error: "The campaign has no rendered video." };

      const videoPath = path.join(detail.summary.absoluteDirectory, videoFile);
      const media = probe(videoPath);

      if (!media?.ok) {
        return {
          status: 409,
          error: `The rendered file could not be probed: ${media?.reason ?? "unknown reason"}.`,
        };
      }

      const copy = detail.platformCopy?.platforms?.[campaignPlatform] ?? null;
      const hook = copy?.hook ?? detail.script?.scenes?.[0]?.headline ?? detail.summary.topic ?? campaignId;
      const caption = copy?.caption ?? [hook, detail.brief?.callToAction].filter(Boolean).join("\n\n");
      const hashtags = copy?.hashtags ?? detail.brief?.hashtags ?? [];
      const adapter = PLATFORM_ADAPTERS[publisherPlatform];
      const publicationTitle =
        String(title ?? "").trim() ||
        (adapter.limits.titleCharacters > 0 ? `${hook} #Shorts`.slice(0, adapter.limits.titleCharacters) : "");

      const result = await store.create({
        campaignId,
        brandId: detail.summary.brandId,
        platform: publisherPlatform,
        variantId: detail.summary.variantId,
        caption,
        title: publicationTitle,
        hashtags,
        media: {
          width: media.width,
          height: media.height,
          durationSeconds: media.durationSeconds,
          bytes: media.bytes,
          container: media.container,
          videoCodec: media.videoCodec,
          audioCodec: media.audioCodec,
        },
        footageProvider:
          detail.platformCopy?.attribution?.provider ??
          detail.manifest?.media?.attribution?.provider ??
          null,
      });

      if (result.error) return { status: result.status ?? 400, error: result.error, publication: result.publication };
      return { publication: await withPolicy(result.publication) };
    },

    async preview(campaignId, platform) {
      const campaignPlatform = String(platform ?? "").trim().toLowerCase();
      const publisherPlatform = CAMPAIGN_PLATFORM[campaignPlatform];
      if (!publisherPlatform) return { status: 400, error: "Unsupported campaign platform." };

      const detail = await campaignStore.get(campaignId);
      if (!detail) return { status: 404, error: `Campaign "${campaignId}" was not found.` };

      const copy = detail.platformCopy?.platforms?.[campaignPlatform] ?? null;
      const review = await reviewStore?.get?.(campaignId);
      const videoFile = detail.summary.videoFile;
      const media = videoFile ? probe(path.join(detail.summary.absoluteDirectory, videoFile)) : null;

      return {
        platform: publisherPlatform,
        campaignPlatform,
        caption: copy?.caption ?? null,
        title: publisherPlatform === "youtube" ? `${copy?.hook ?? detail.summary.topic ?? campaignId} #Shorts` : "",
        hashtags: copy?.hashtags ?? [],
        media: media?.ok
          ? {
              width: media.width,
              height: media.height,
              durationSeconds: media.durationSeconds,
              bytes: media.bytes,
              container: media.container,
              videoCodec: media.videoCodec,
              audioCodec: media.audioCodec,
            }
          : null,
        review,
        validation: media?.ok
          ? validatePlatformPackage({
              platform: publisherPlatform,
              campaignId,
              brandId: detail.summary.brandId,
              caption: copy?.caption ?? "",
              title: publisherPlatform === "youtube" ? `${copy?.hook ?? ""} #Shorts` : "",
              hashtags: copy?.hashtags ?? [],
              media,
              approval:
                review?.decision === "approved"
                  ? { decision: "approved", reviewer: review.reviewer, approvedAt: review.reviewedAt }
                  : null,
              footageProvider: detail.platformCopy?.attribution?.provider ?? null,
            })
          : null,
        note: "Preview only. Creating a publication plan is a separate explicit step.",
      };
    },

    async approve(id, body) {
      const result = await store.approve(id, body);
      if (result.error) return result;
      const media = await freshMedia(result.publication);
      const validated = await store.validate(id, media ? { media } : {});
      return { publication: await withPolicy(validated.publication), validation: validated.validation };
    },

    async validate(id) {
      const record = await store.get(id);
      if (!record) return { error: "Publication was not found.", status: 404 };
      const media = await freshMedia(record);
      const result = await store.validate(id, media ? { media } : {});
      if (result.error) return result;
      return { publication: await withPolicy(result.publication), validation: result.validation };
    },

    async requestPublish(id) {
      const result = await store.requestPublish(id);
      if (result.error) return result;
      return { ...result, publication: await withPolicy(result.publication) };
    },

    async retry(id) {
      const result = await store.retry(id);
      if (result.error) return result;
      return { publication: await withPolicy(result.publication) };
    },

    async fail(id, reason) {
      const result = await store.fail(id, reason);
      if (result.error) return result;
      return { publication: await withPolicy(result.publication) };
    },

    async remove(id) {
      return store.remove(id);
    },

    /** The real rendered file behind a publication, used for signed previews. */
    async mediaSource(id) {
      const record = await store.get(id);
      if (!record) return { error: "Publication was not found.", status: 404 };
      const detail = await campaignStore.get(record.campaignId);
      const videoFile = detail?.summary?.videoFile;
      if (!detail || !videoFile) return { error: "The campaign video is missing.", status: 404 };
      return {
        publicationId: record.id,
        campaignId: record.campaignId,
        file: path.join(detail.summary.absoluteDirectory, videoFile),
        mimeType: "video/mp4",
        label: `${record.brandId}-${record.campaignId}-${record.platform}`,
      };
    },

    async getVaultStatus(platform) {
      return tokenVault.status(platform);
    },

    async reload() {
      return store.reload();
    },
  };
}
