/**
 * Publication execution boundary.
 *
 * Adapters can talk to the real APIs. This boundary decides whether they may
 * run. In Phase 7.8 the answer is always no: live publishing is disabled,
 * scheduling is disabled and no public upload can start. The checks exist in
 * one place so a later phase can open the gate deliberately without weakening
 * approval, validation, duplicate protection or confirmation.
 */
import path from "node:path";

import { adapterFor, LIVE_POLICY } from "./platforms.mjs";
import { evaluatePublication } from "./publications.mjs";
import { readJsonFile, writeJsonAtomic } from "./store-utils.mjs";

const LEDGER = "upload-ledger.json";

export function workflowFor(platform, { hasPublicMediaUrl = false } = {}) {
  const adapter = adapterFor(platform);
  if (!adapter) return null;

  if (platform === "tiktok") {
    return {
      platform,
      steps: [
        "Query creator info and available privacy levels.",
        "Initialize a Direct Post with FILE_UPLOAD chunk plan.",
        "PUT each chunk to the returned upload URL.",
        "Poll /v2/post/publish/status/fetch/ until PUBLISH_COMPLETE or FAILED.",
        "Record the platform post id only after PUBLISH_COMPLETE.",
      ],
      transport: "FILE_UPLOAD",
      blockers: [],
      note: "Direct Post needs TikTok app audit approval. An unaudited app is restricted to private posts.",
    };
  }

  if (platform === "instagram") {
    return {
      platform,
      steps: [
        "Resolve the Instagram professional account linked to a Facebook Page.",
        "Create a REELS media container with a public HTTPS video URL.",
        "Poll the container until status_code is FINISHED.",
        "POST media_publish with creation_id.",
        "Record the returned media id and permalink.",
      ],
      transport: "PULL_FROM_URL",
      blockers: hasPublicMediaUrl ? [] : ["Instagram requires a publicly reachable HTTPS video URL. No public host is configured."],
      note: "The Graph API cannot fetch a local file. The external media host is a hard dependency.",
    };
  }

  return {
    platform,
    steps: [
      "Resolve the authorised YouTube channel.",
      "Create a resumable upload session with snippet and status metadata.",
      "PUT the file in chunks and resume from the 308 Range offset after a failure.",
      "Record the returned video id after a 200/201 response.",
      "Read video status with videos?part=status.",
    ],
    transport: "RESUMABLE_UPLOAD",
    blockers: [],
    note: "A vertical video of 3 minutes or less can be treated as a Short, but Shorts features are not guaranteed by upload alone.",
  };
}

/** Duplicate protection across restarts. */
export function createUploadLedger({ directory, now = () => new Date() } = {}) {
  if (!directory) throw new Error("createUploadLedger requires a directory.");
  const file = path.join(directory, LEDGER);
  let cache = null;

  async function load() {
    if (cache) return cache;
    const parsed = await readJsonFile(file, null);
    cache = { schemaVersion: 1, records: parsed?.records && typeof parsed.records === "object" ? parsed.records : {} };
    return cache;
  }

  async function save() {
    await writeJsonAtomic(file, cache);
  }

  return {
    async claim(publicationId) {
      if (!publicationId) return { error: "publicationId is required.", status: 400 };
      await load();
      const existing = cache.records[publicationId];
      if (existing?.state === "uploading" || existing?.state === "published") {
        return {
          error:
            existing.state === "published"
              ? "This publication already has a confirmed platform id. A second upload would duplicate it."
              : "An upload for this publication is already in progress.",
          status: 409,
          record: existing,
        };
      }
      cache.records[publicationId] = { state: "uploading", claimedAt: now().toISOString(), attempts: (existing?.attempts ?? 0) + 1 };
      await save();
      return { record: cache.records[publicationId] };
    },

    async fail(publicationId, reason) {
      await load();
      const existing = cache.records[publicationId];
      if (!existing) return { error: "The upload was not claimed.", status: 404 };
      cache.records[publicationId] = {
        ...existing,
        state: "failed",
        reason: String(reason ?? "").slice(0, 300),
        updatedAt: now().toISOString(),
      };
      await save();
      return { record: cache.records[publicationId] };
    },

    /** A platform id is required. Without one the record is not published. */
    async confirmPublished(publicationId, { platformPostId, confirmed = false } = {}) {
      await load();
      if (!confirmed || !platformPostId) {
        return { error: "A confirmed platform post id is required before a record becomes published.", status: 409 };
      }
      const existing = cache.records[publicationId];
      if (!existing) return { error: "The upload was not claimed.", status: 404 };
      cache.records[publicationId] = {
        ...existing,
        state: "published",
        platformPostId: String(platformPostId).slice(0, 200),
        publishedAt: now().toISOString(),
      };
      await save();
      return { record: cache.records[publicationId] };
    },

    async get(publicationId) {
      await load();
      return cache.records[publicationId] ?? null;
    },

    async reload() {
      cache = null;
      return load();
    },
  };
}

/**
 * Single execution entry point. It returns a refusal with reasons and never
 * calls an adapter in this phase. `adapter` is present only to make the
 * binding explicit and to prove that no transport is touched before the gate.
 */
export async function executePublication({ publication, adapter = null, ledger = null, publicMediaUrl = null, confirmed = false, now = () => new Date() } = {}) {
  if (!publication) return { status: 404, error: "Publication was not found." };

  const reasons = [];
  const evaluated = evaluatePublication(publication);
  reasons.push(...evaluated.reasons);

  if (!LIVE_POLICY.livePublishingEnabled) {
    reasons.push("Live publishing is disabled by code in Phase 7.8. No upload was started.");
  }
  if (confirmed !== true) reasons.push("Explicit operator confirmation is missing.");
  if (!adapter) reasons.push("No live adapter is bound to this publication.");
  if (publication.platform === "instagram" && !publicMediaUrl) {
    reasons.push("Instagram requires a public HTTPS media URL.");
  }
  if (ledger) {
    const existing = await ledger.get(publication.id);
    if (existing?.state === "published" || existing?.state === "uploading") {
      reasons.push("A duplicate upload is prevented by the delivery ledger.");
    }
  }

  return {
    status: 409,
    blocked: true,
    publishable: false,
    published: false,
    reasons: [...new Set(reasons)],
    livePublishingEnabled: false,
    schedulingEnabled: false,
    checkedAt: now().toISOString(),
    note: "No platform call was made. No post was scheduled or published.",
  };
}
