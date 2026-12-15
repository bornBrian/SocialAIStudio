/**
 * Local publication queue.
 *
 * A publication record is a plan, not an upload. Even a fully approved and
 * validated record remains blocked in Phase 7.7 because live publishing is
 * disabled by policy. There is no code path here that performs an HTTP call.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";

import { adapterFor, LIVE_POLICY, PLATFORM_IDS } from "./platforms.mjs";
import { validatePlatformPackage } from "./validation.mjs";
import { readJsonFile, writeJsonAtomic } from "./store-utils.mjs";

export const PUBLICATION_STATES = Object.freeze([
  "draft",
  "blocked",
  "ready",
  "queued",
  "published",
  "failed",
]);

const MAX_RECORDS = 500;

function cleanText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function normaliseMedia(media) {
  if (!media || typeof media !== "object") return null;
  return {
    width: Number(media.width) || null,
    height: Number(media.height) || null,
    durationSeconds: Number(media.durationSeconds) || null,
    bytes: Number(media.bytes) || null,
    container: media.container ? String(media.container) : null,
    videoCodec: media.videoCodec ? String(media.videoCodec) : null,
    audioCodec: media.audioCodec ? String(media.audioCodec) : null,
  };
}

/**
 * Combines a stored record with the fail-closed policy. The only possible
 * outcomes are `ready` and `blocked`; `published` is never returned.
 */
export function evaluatePublication(record) {
  const reasons = [];

  if (!record?.approval?.reviewer || !record?.approval?.approvedAt) {
    reasons.push("Named human approval is missing.");
  }
  if (record?.validation?.status !== "ready") {
    reasons.push("Platform validation has not passed.");
  }
  if (!LIVE_POLICY.livePublishingEnabled) {
    reasons.push("Live publishing is disabled by policy in this phase.");
  }

  return {
    publishable: false,
    status: reasons.length ? "blocked" : "ready",
    reasons,
    livePublishingEnabled: LIVE_POLICY.livePublishingEnabled,
    schedulingEnabled: LIVE_POLICY.schedulingEnabled,
  };
}

export function createPublicationStore({ directory, now = () => new Date() } = {}) {
  if (!directory) throw new Error("createPublicationStore requires a directory.");

  const file = path.join(directory, "publications.json");
  let cache = null;

  async function load() {
    if (cache) return cache;
    const parsed = await readJsonFile(file, null);
    cache = {
      schemaVersion: 1,
      records: Array.isArray(parsed?.records) ? parsed.records : [],
    };
    return cache;
  }

  async function save() {
    await writeJsonAtomic(file, cache);
  }

  function find(id) {
    return cache.records.find((record) => record.id === id) ?? null;
  }

  function stamp(record, type, details = {}) {
    record.history.push({ type, at: now().toISOString(), ...details });
    record.updatedAt = now().toISOString();
  }

  return {
    async list({ brandId, platform, campaignId } = {}) {
      const state = await load();
      return state.records
        .filter((record) => (!brandId || record.brandId === brandId))
        .filter((record) => (!platform || record.platform === platform))
        .filter((record) => (!campaignId || record.campaignId === campaignId))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },

    async get(id) {
      await load();
      return find(id);
    },

    async create(input = {}) {
      await load();

      const platform = cleanText(input.platform, 40);
      if (!PLATFORM_IDS.includes(platform)) {
        return { error: `Unknown platform "${platform}".`, status: 400 };
      }
      const campaignId = cleanText(input.campaignId, 120);
      if (!campaignId) return { error: "campaignId is required.", status: 400 };
      const brandId = cleanText(input.brandId, 80);
      if (!brandId) return { error: "brandId is required.", status: 400 };

      const duplicate = cache.records.find(
        (record) =>
          record.campaignId === campaignId &&
          record.platform === platform &&
          ["draft", "blocked", "ready", "queued"].includes(record.status),
      );
      if (duplicate) {
        return {
          error: `An active ${platform} publication already exists for this campaign.`,
          status: 409,
          publication: duplicate,
        };
      }

      const adapter = adapterFor(platform);
      const record = {
        id: `pub-${now().getTime().toString(36)}-${randomUUID().slice(0, 8)}`,
        campaignId,
        brandId,
        platform,
        platformLabel: adapter.label,
        variantId: input.variantId ? cleanText(input.variantId, 120) : null,
        caption: cleanText(input.caption, adapter.limits.captionCharacters + 200),
        title: cleanText(input.title, Math.max(adapter.limits.titleCharacters, 0) + 200),
        hashtags: Array.isArray(input.hashtags) ? input.hashtags.map((tag) => cleanText(tag, 60)).filter(Boolean) : [],
        media: normaliseMedia(input.media),
        footageProvider: input.footageProvider ? cleanText(input.footageProvider, 60) : null,
        status: "draft",
        approval: null,
        validation: null,
        attempts: 0,
        scheduledFor: null,
        publishedAt: null,
        createdAt: now().toISOString(),
        updatedAt: now().toISOString(),
        history: [
          {
            type: "created",
            at: now().toISOString(),
            note: "Publication plan recorded locally. No platform call was made.",
          },
        ],
        livePublishingEnabled: false,
        schedulingEnabled: false,
      };

      cache.records.unshift(record);
      if (cache.records.length > MAX_RECORDS) cache.records.length = MAX_RECORDS;
      await save();
      return { publication: record };
    },

    async approve(id, { reviewer, notes, confirmed } = {}) {
      await load();
      const record = find(id);
      if (!record) return { error: "Publication was not found.", status: 404 };
      if (confirmed !== true) {
        return { error: "Explicit confirmation is required before recording an approval.", status: 400 };
      }
      const name = cleanText(reviewer, 80);
      if (name.length < 2) return { error: "A reviewer name is required.", status: 400 };
      if (record.status === "published") {
        return { error: "A published record cannot be re-approved.", status: 409 };
      }

      record.approval = {
        reviewer: name,
        notes: cleanText(notes, 1000),
        approvedAt: now().toISOString(),
        scope: `publication:${record.campaignId}:${record.platform}`,
      };
      record.status = record.validation?.status === "ready" ? "ready" : record.validation ? "blocked" : "draft";
      stamp(record, "approved", { reviewer: name });
      await save();
      return { publication: record };
    },

    async validate(id, { media } = {}) {
      await load();
      const record = find(id);
      if (!record) return { error: "Publication was not found.", status: 404 };

      // Re-probing the real file is the source of truth. The stored snapshot is
      // only used when no fresh media facts are supplied.
      if (media && typeof media === "object") {
        record.media = normaliseMedia(media);
      }

      const validation = validatePlatformPackage({
        platform: record.platform,
        campaignId: record.campaignId,
        brandId: record.brandId,
        caption: record.caption,
        title: record.title,
        hashtags: record.hashtags,
        media: record.media,
        approval: record.approval
          ? { decision: "approved", reviewer: record.approval.reviewer, approvedAt: record.approval.approvedAt }
          : null,
        footageProvider: record.footageProvider,
      });

      record.validation = {
        ok: validation.ok,
        status: validation.status,
        checks: validation.checks,
        blockers: validation.blockers,
        warnings: validation.warnings,
        validatedAt: now().toISOString(),
      };
      record.status = validation.ok ? "ready" : "blocked";
      stamp(record, "validated", { status: record.status });
      await save();
      return { publication: record, validation };
    },

    /**
     * The publishing action. It always refuses while the live policy is closed.
     * It does not decrement a quota, contact an adapter or fake a response.
     */
    async requestPublish(id) {
      await load();
      const record = find(id);
      if (!record) return { error: "Publication was not found.", status: 404 };

      const evaluated = evaluatePublication(record);
      record.attempts += 1;
      record.status = evaluated.publishable ? "queued" : "blocked";
      stamp(record, "publish_blocked", { reasons: evaluated.reasons });
      await save();

      return {
        status: 409,
        publication: record,
        blocked: true,
        reasons: evaluated.reasons,
        livePublishingEnabled: false,
        schedulingEnabled: false,
        note: "No platform call was made and no publication was scheduled.",
      };
    },

    async fail(id, reason) {
      await load();
      const record = find(id);
      if (!record) return { error: "Publication was not found.", status: 404 };
      record.status = "failed";
      record.lastError = cleanText(reason, 500);
      stamp(record, "failed", { reason: record.lastError });
      await save();
      return { publication: record };
    },

    /** Retry returns a failed local record to draft. It cannot publish. */
    async retry(id) {
      await load();
      const record = find(id);
      if (!record) return { error: "Publication was not found.", status: 404 };
      if (record.status !== "failed" && record.status !== "blocked") {
        return { error: "Only a failed or blocked publication can be retried.", status: 409 };
      }
      record.status = "draft";
      record.lastError = null;
      record.validation = null;
      record.attempts += 1;
      stamp(record, "retry", { attempts: record.attempts });
      await save();
      return { publication: record };
    },

    async remove(id) {
      await load();
      const index = cache.records.findIndex((record) => record.id === id);
      if (index === -1) return { error: "Publication was not found.", status: 404 };
      if (cache.records[index].status === "published") {
        return { error: "A published record is kept as history.", status: 409 };
      }
      const [removed] = cache.records.splice(index, 1);
      await save();
      return { removed: removed.id };
    },

    async reload() {
      cache = null;
      return load();
    },
  };
}
