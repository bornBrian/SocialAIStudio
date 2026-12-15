/**
 * Autonomous media acquisition (Phase 5.3).
 *
 * This is the same Pexels integration used by `npm run media:acquire`, with the
 * safety properties a campaign run needs:
 *
 * - each file is downloaded into `assets/footage/.incoming/<name>.<uuid>.part`;
 *   the catalogue and motion analysis only accept supported `.mp4` files, so an
 *   interrupted transfer can never become an eligible asset;
 * - a transfer is validated (non-empty, declared length, byte cap) and hashed
 *   in the temporary location, then renamed into the category directory in one
 *   atomic same-filesystem operation;
 * - provenance metadata is written atomically after every accepted asset; if
 *   that write fails the promoted file is removed, so an asset is never left
 *   without a provenance record;
 * - only candidates with a verifiable creator, Pexels page URL and a portrait
 *   file within the duration/byte limits are downloaded;
 * - the run is bounded by download count, search-request count, per-file bytes,
 *   total bytes and a single retry per transfer. There are no acquisition loops.
 *
 * No secret is printed: the API key is only sent in the request header.
 */

import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

import { isMissingCreator } from "./select-media.mjs";

const API_URL = "https://api.pexels.com/v1/videos/search";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const serviceDirectory = path.resolve(scriptDirectory, "..");
const projectRoot = path.resolve(serviceDirectory, "../..");

export const FOOTAGE_DIR = path.join(projectRoot, "assets", "footage");
export const METADATA_FILE = path.join(FOOTAGE_DIR, "asset-metadata.json");
export const DATA_DIRECTORY = path.join(serviceDirectory, "data");
export const ACQUISITION_REPORT_FILE = path.join(DATA_DIRECTORY, "acquisition-report.json");
export const ACQUISITION_PHASE_FILE = path.join(DATA_DIRECTORY, "acquisition-phase.json");
export const INCOMING_DIRECTORY_NAME = ".incoming";

export const CATEGORIES = new Set([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
]);

/**
 * Documented Pexels API limits are generous (200 requests/hour, 20,000/month);
 * these limits are local safety rails, not an interpretation of the quota.
 */
export const ACQUISITION_LIMITS = Object.freeze({
  maxDownloadsPerRun: 2,
  maxDownloadsAbsolute: 10,
  // A phase-wide accepted-clip cap is cumulative across runs in one phase.
  maxAcceptedPerPhase: 10,
  maxFileBytes: 60 * 1024 * 1024,
  maxTotalBytesPerRun: 180 * 1024 * 1024,
  maxSearchRequests: 5,
  minDurationSeconds: 5,
  maxDurationSeconds: 45,
  retryAttempts: 2,
});

const MIN_DURATION = ACQUISITION_LIMITS.minDurationSeconds;
const MAX_DURATION = ACQUISITION_LIMITS.maxDurationSeconds;

function fail(message, code = null) {
  const error = new Error(message);
  if (code) error.code = code;
  return error;
}

function permanentError(message) {
  return Object.assign(new Error(message), { permanent: true });
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Resolves acquisition limits from defaults, environment and explicit
 * overrides. Invalid values fall through; they never disable a limit.
 */
export function resolveAcquisitionLimits({ env = process.env, overrides = {} } = {}) {
  const limits = { ...ACQUISITION_LIMITS };

  const fromEnv = positiveNumber(env?.PEXELS_MAX_DOWNLOADS_PER_RUN);
  if (fromEnv !== null) limits.maxDownloadsPerRun = Math.floor(fromEnv);

  const fromTotalEnv = positiveNumber(env?.PEXELS_MAX_TOTAL_BYTES_PER_RUN);
  if (fromTotalEnv !== null) limits.maxTotalBytesPerRun = Math.floor(fromTotalEnv);

  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!(key in ACQUISITION_LIMITS)) continue;
    const explicit = positiveNumber(value);
    if (explicit !== null) limits[key] = Math.floor(explicit);
  }

  if (
    !Number.isInteger(limits.maxDownloadsPerRun) ||
    limits.maxDownloadsPerRun < 1 ||
    limits.maxDownloadsPerRun > limits.maxDownloadsAbsolute
  ) {
    throw fail(
      `PEXELS_MAX_DOWNLOADS_PER_RUN must be an integer between 1 and ${limits.maxDownloadsAbsolute}.`,
    );
  }

  if (
    !Number.isInteger(limits.maxAcceptedPerPhase) ||
    limits.maxAcceptedPerPhase < 1 ||
    limits.maxAcceptedPerPhase > ACQUISITION_LIMITS.maxAcceptedPerPhase
  ) {
    throw fail(
      `The phase acquisition cap must be an integer between 1 and ${ACQUISITION_LIMITS.maxAcceptedPerPhase}.`,
    );
  }

  if (limits.minDurationSeconds > limits.maxDurationSeconds) {
    throw fail("Acquisition duration limits are inverted.");
  }

  return limits;
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });

  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  );

  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", "utf8");
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function loadMetadata(metadataFile = METADATA_FILE) {
  try {
    const data = JSON.parse(await readFile(metadataFile, "utf8"));

    if (!data || typeof data !== "object" || !Array.isArray(data.assets)) {
      throw fail(
        `${path.basename(metadataFile)} does not contain an assets array; refusing to overwrite provenance.`,
      );
    }

    return data;
  } catch (error) {
    if (error.code === "ENOENT") {
      return { schemaVersion: 1, assets: [] };
    }

    if (error.code === "ENOENT" || error.message?.includes("refusing to overwrite")) {
      throw error;
    }

    throw fail(
      `${path.basename(metadataFile)} is unreadable (${error.message}); refusing to overwrite existing provenance.`,
    );
  }
}

async function persistMetadata(metadata, metadataFile, writeMetadata) {
  if (typeof writeMetadata === "function") {
    await writeMetadata(metadata);
    return;
  }

  if (metadataFile) {
    await writeJsonAtomic(metadataFile, metadata);
  }
}

/**
 * A clip is only considered locally known when its file actually exists, so a
 * fresh checkout can re-download metadata entries whose bytes are missing.
 */
export async function getExistingLocalIds(metadata, footageDir = FOOTAGE_DIR) {
  const ids = new Set();

  for (const asset of metadata.assets ?? []) {
    const id = Number(asset.pexelsVideoId);

    if (!Number.isFinite(id) || typeof asset.filename !== "string") continue;

    const category = CATEGORIES.has(asset.category) ? asset.category : "unclassified";

    if (await fileExists(path.join(footageDir, category, asset.filename))) {
      ids.add(id);
    }
  }

  return ids;
}

export function selectBestFile(video) {
  const files = (video.video_files || [])
    .filter(
      (file) =>
        file.file_type?.includes("mp4") &&
        file.width >= 720 &&
        file.height >= 1280 &&
        file.height > file.width &&
        file.link,
    );

  files.sort((a, b) => {
    const aDistance = Math.abs(a.height - 1920);
    const bDistance = Math.abs(b.height - 1920);

    return aDistance - bDistance || b.height - a.height;
  });

  return files[0] || null;
}

export function rankCandidate(candidate) {
  const { duration, bestFile } = candidate;

  const durationPenalty = duration >= 8 && duration <= 30 ? 0 : Math.abs(duration - 18);
  const resolutionPenalty = Math.abs(bestFile.height - 1920);

  return durationPenalty * 100 + resolutionPenalty;
}

/**
 * Rejects candidates that could not produce a selectable, attributable asset.
 * The returned reason codes are stable so reports can be aggregated.
 */
export function candidateRejectionReasons(candidate) {
  const reasons = [];
  const video = candidate?.video;
  const file = candidate?.bestFile;

  if (!video || !Number.isFinite(Number(video.id))) reasons.push("missing-pexels-id");
  if (!video?.url) reasons.push("missing-source-url");
  if (isMissingCreator(video?.user?.name)) reasons.push("unknown-creator");
  if (!file) reasons.push("no-suitable-portrait-file");
  if (Number(video?.duration) < MIN_DURATION || Number(video?.duration) > MAX_DURATION) {
    reasons.push("duration-out-of-range");
  }
  if (file && !(Number(file.height) > Number(file.width))) {
    reasons.push("not-portrait");
  }

  return reasons;
}

export async function searchPexels(
  query,
  { fetchImpl = globalThis.fetch, apiKey = process.env.PEXELS_API_KEY, logger = console.log } = {},
) {
  if (typeof fetchImpl !== "function") {
    throw fail("No fetch implementation is available for Pexels search.");
  }

  const params = new URLSearchParams({
    query,
    orientation: "portrait",
    size: "medium",
    per_page: "15",
    page: "1",
  });

  logger(`Searching: ${query}`);

  const response = await fetchImpl(`${API_URL}?${params}`, {
    headers: {
      Authorization: apiKey,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (response.status === 401) {
    throw fail(
      "Pexels rejected the API key. Check the private .env file; the key is never printed.",
      "AUTH",
    );
  }

  if (response.status === 429) {
    throw fail(
      "Pexels API rate limit reached. Stop and try again later; no further requests are made.",
      "RATE_LIMIT",
    );
  }

  if (!response.ok) {
    throw fail(`Pexels returned HTTP ${response.status}.`);
  }

  const data = await response.json();
  const remaining = response.headers.get("X-Ratelimit-Remaining");

  if (remaining !== null) logger(`Monthly API requests remaining: ${remaining}`);

  return (data.videos || [])
    .filter(
      (video) =>
        video.duration >= MIN_DURATION &&
        video.duration <= MAX_DURATION &&
        video.height > video.width,
    )
    .map((video) => ({
      video,
      bestFile: selectBestFile(video),
      duration: video.duration,
    }))
    .filter((item) => item.bestFile)
    .sort((a, b) => rankCandidate(a) - rankCandidate(b));
}

/**
 * Streams one candidate into a temporary `.part` file. Nothing is written to a
 * catalogue-visible path here, so an interrupted transfer is never eligible.
 */
async function transferVideo(
  video,
  bestFile,
  temporary,
  { maxBytes = ACQUISITION_LIMITS.maxFileBytes, fetchImpl = globalThis.fetch } = {},
) {
  const response = await fetchImpl(bestFile.link, {
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok || !response.body) {
    const retryable =
      response.status === 408 || response.status === 429 || response.status >= 500;

    throw retryable
      ? new Error(`Download failed for Pexels video ${video.id} (HTTP ${response.status}).`)
      : permanentError(
          `Download failed for Pexels video ${video.id} (HTTP ${response.status}).`,
        );
  }

  const declaredSize = Number(response.headers.get("content-length") || 0);

  if (declaredSize > maxBytes) {
    throw permanentError(
      `Video ${video.id} declares ${declaredSize} bytes, above the ${maxBytes} byte limit.`,
    );
  }

  let downloadedBytes = 0;
  const hash = createHash("sha256");

  const sizeLimiter = new Transform({
    transform(chunk, encoding, callback) {
      downloadedBytes += chunk.length;

      if (downloadedBytes > maxBytes) {
        callback(permanentError(`Download exceeded the ${maxBytes} byte limit.`));
        return;
      }

      callback(null, chunk);
    },
  });

  const hasher = new Transform({
    transform(chunk, encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body),
      sizeLimiter,
      hasher,
      createWriteStream(temporary, { flags: "wx" }),
    );
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }

  if (downloadedBytes === 0) {
    await unlink(temporary).catch(() => {});
    throw new Error(`Download for Pexels video ${video.id} produced an empty file.`);
  }

  if (declaredSize > 0 && downloadedBytes !== declaredSize) {
    await unlink(temporary).catch(() => {});
    throw new Error(
      `Download for Pexels video ${video.id} was incomplete ` +
        `(${downloadedBytes} of ${declaredSize} bytes).`,
    );
  }

  return { bytes: downloadedBytes, declaredBytes: declaredSize, sha256: hash.digest("hex") };
}

function buildMetadataEntry(video, category, transfer) {
  return {
    pexelsVideoId: video.id,
    filename: `Pexels-${video.id}.mp4`,
    category,
    source: "Pexels",
    creator: video.user?.name || "Unknown creator",
    sourceUrl: video.url,
    creatorUrl: video.user?.url || null,
    licenseFamily: "pexels",
    licenseSource: "Pexels License",
    licenseSourceUrl: "https://www.pexels.com/license/",
    licenseStatus: "pexels-license-family-declared",
    rightsReview: "not-reviewed",
    commercialUse: "subject-to-pexels-license-and-individual-rights-review",
    modelReleaseStatus: "not-verified",
    propertyReleaseStatus: "not-verified",
    trademarkReviewStatus: "not-verified",
    attributionRequired: false,
    attributionText: `Footage by ${video.user?.name || "Unknown creator"} on Pexels`,
    apiAttributionRequired: true,
    approvedForPublishing: false,
    sha256: transfer.sha256,
    fileBytes: transfer.bytes,
    bytes: transfer.bytes,
    downloadedAt: new Date().toISOString(),
  };
}

/**
 * Downloads one candidate into the category directory atomically.
 *
 * @returns {Promise<object|null>} metadata entry, or null for an existing /
 *   content-identical file that must not be added twice.
 */
export async function downloadVideo(
  candidate,
  category,
  {
    footageDir = FOOTAGE_DIR,
    maxBytes = ACQUISITION_LIMITS.maxFileBytes,
    fetchImpl = globalThis.fetch,
    knownHashes = new Set(),
    retryAttempts = ACQUISITION_LIMITS.retryAttempts,
    logger = console.log,
  } = {},
) {
  const { video, bestFile } = candidate;
  const rejectionReasons = candidateRejectionReasons(candidate);

  if (rejectionReasons.length > 0) {
    throw permanentError(
      `Pexels video ${video?.id ?? "unknown"} cannot be downloaded: ${rejectionReasons.join(", ")}.`,
    );
  }

  const filename = `Pexels-${video.id}.mp4`;
  const destinationDirectory = path.join(footageDir, category);
  const destination = path.join(destinationDirectory, filename);

  if (await fileExists(destination)) {
    logger(`Already exists: ${filename}`);
    return null;
  }

  const incomingDirectory = path.join(footageDir, INCOMING_DIRECTORY_NAME);
  await mkdir(destinationDirectory, { recursive: true });
  await mkdir(incomingDirectory, { recursive: true });

  const temporary = path.join(
    incomingDirectory,
    `${filename}.${randomUUID().slice(0, 12)}.part`,
  );

  logger(`Downloading ${filename} (${bestFile.width}x${bestFile.height})`);

  let transfer = null;
  let transferError = null;
  const attempts = Math.max(1, Math.min(Number(retryAttempts) || 1, 2));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      transfer = await transferVideo(video, bestFile, temporary, { maxBytes, fetchImpl });
      transferError = null;
      break;
    } catch (error) {
      transferError = error;

      if (attempt === attempts || error.permanent) break;

      logger(`Retrying ${filename} after: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  if (transferError) {
    await unlink(temporary).catch(() => {});
    throw transferError;
  }

  if (knownHashes.has(transfer.sha256)) {
    await unlink(temporary).catch(() => {});
    logger(`Duplicate content skipped: ${filename}`);
    return null;
  }

  try {
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => {});

    // A concurrent writer may have promoted the same ID first.
    if (await fileExists(destination)) return null;

    throw error;
  }

  const entry = buildMetadataEntry(video, category, transfer);

  logger(`Downloaded: ${filename} (${(transfer.bytes / 1024 / 1024).toFixed(2)} MB)`);

  return entry;
}

/**
 * Downloads candidates and records metadata only for completed, promoted
 * transfers. Each accepted asset is persisted atomically; a provenance write
 * failure removes the promoted file so no orphan can enter the catalogue.
 *
 * Exported so the accounting path can be tested without a live Pexels call.
 */
export async function downloadCandidates({
  candidates,
  category,
  metadata,
  maxDownloads = ACQUISITION_LIMITS.maxDownloadsPerRun,
  maxTotalBytes = ACQUISITION_LIMITS.maxTotalBytesPerRun,
  footageDir = FOOTAGE_DIR,
  maxBytes = ACQUISITION_LIMITS.maxFileBytes,
  fetchImpl = globalThis.fetch,
  knownHashes = new Set(),
  retryAttempts = ACQUISITION_LIMITS.retryAttempts,
  metadataFile = null,
  writeMetadata = null,
  logger = console.log,
} = {}) {
  const results = {
    downloaded: 0,
    skipped: 0,
    duplicates: 0,
    metadataWriteFailures: 0,
    totalBytes: 0,
    accepted: [],
    stoppedReason: null,
  };

  const hashes = new Set(knownHashes);

  for (const candidate of candidates) {
    if (results.downloaded >= maxDownloads) {
      results.stoppedReason = "max-downloads";
      break;
    }

    const remainingBudget = maxTotalBytes - results.totalBytes;

    if (remainingBudget <= 0) {
      results.stoppedReason = "total-bytes";
      break;
    }

    try {
      const entry = await downloadVideo(candidate, category, {
        footageDir,
        maxBytes: Math.min(maxBytes, remainingBudget),
        fetchImpl,
        knownHashes: hashes,
        retryAttempts,
        logger,
      });

      if (!entry) {
        results.duplicates += 1;
        continue;
      }

      const nextAssets = metadata.assets.map((asset) =>
        Number(asset.pexelsVideoId) === Number(entry.pexelsVideoId) ? entry : asset,
      );

      if (!nextAssets.some((asset) => Number(asset.pexelsVideoId) === Number(entry.pexelsVideoId))) {
        nextAssets.push(entry);
      }

      const nextMetadata = { ...metadata, assets: nextAssets };

      try {
        if (writeMetadata || metadataFile) {
          await persistMetadata(nextMetadata, metadataFile, writeMetadata);
        }
      } catch (error) {
        results.metadataWriteFailures += 1;
        const promoted = path.join(footageDir, category, entry.filename);
        await unlink(promoted).catch(() => {});
        logger(`Skipped ${entry.filename}: provenance metadata could not be written (${error.message}).`);
        continue;
      }

      metadata.assets = nextAssets;
      hashes.add(entry.sha256);
      results.downloaded += 1;
      results.totalBytes += entry.fileBytes ?? entry.bytes;
      results.accepted.push(entry);
    } catch (error) {
      results.skipped += 1;
      logger(`Skipped video ${candidate.video?.id ?? "unknown"}: ${error.message}`);
    }
  }

  return results;
}

/**
 * Removes abandoned `.part` files from a previous interrupted run. Files that
 * are still recent are left alone in case another acquisition writer owns
 * them (the campaign lock does not serialise manual `media:acquire` runs).
 */
export async function cleanupPartialDownloads(
  footageDir = FOOTAGE_DIR,
  { maxAgeMs = 3_600_000, now = Date.now() } = {},
) {
  const incomingDirectory = path.join(footageDir, INCOMING_DIRECTORY_NAME);
  let removed = 0;

  try {
    for (const entry of await readdir(incomingDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".part")) continue;

      const full = path.join(incomingDirectory, entry.name);

      try {
        const info = await stat(full);
        if (now - info.mtimeMs < maxAgeMs) continue;
        await unlink(full);
        removed += 1;
      } catch {
        // A concurrent writer may still own it; it is not catalogue-visible.
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  return removed;
}

/**
 * Reads the cumulative accepted-clip count for a named phase. A missing file
 * means the phase has not accepted anything yet; a malformed file is refused
 * rather than treated as zero, so a cap cannot be bypassed by corruption.
 */
export async function loadPhaseUsage(file = ACQUISITION_PHASE_FILE) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.phases)) {
      throw fail(`${path.basename(file)} is malformed; refusing to treat the phase cap as empty.`);
    }
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") return { schemaVersion: 1, phases: [] };
    throw error;
  }
}

export async function recordPhaseUsage({
  file = ACQUISITION_PHASE_FILE,
  phaseId,
  cap,
  accepted = [],
  now = new Date(),
}) {
  if (!phaseId) return null;
  const usage = await loadPhaseUsage(file);
  const existing = usage.phases.find((entry) => entry.phaseId === phaseId) ?? {
    phaseId,
    cap,
    accepted: [],
  };
  existing.cap = cap;
  existing.updatedAt = now.toISOString();
  existing.accepted = [...existing.accepted, ...accepted.map((entry) => ({
    pexelsVideoId: entry.pexelsVideoId,
    filename: entry.filename,
    creator: entry.creator,
    sourceUrl: entry.sourceUrl,
    sha256: entry.sha256,
    acceptedAt: now.toISOString(),
  }))];
  usage.phases = [...usage.phases.filter((entry) => entry.phaseId !== phaseId), existing];
  await writeJsonAtomic(file, usage);
  return existing;
}

/**
 * Complete acquisition workflow for one category.
 *
 * Searches are sequential and bounded. Failed searches are reported, auth and
 * rate-limit responses stop immediately, and no retry is made at the query
 * level (only one transfer retry per candidate).
 */
export async function acquireMedia({
  category,
  queries = [],
  footageDir = FOOTAGE_DIR,
  metadataFile = METADATA_FILE,
  dataDirectory = DATA_DIRECTORY,
  limits: limitOverrides = {},
  fetchImpl = globalThis.fetch,
  apiKey = process.env.PEXELS_API_KEY,
  logger = console.log,
  writeMetadata = null,
  phaseId = null,
  phaseCap = ACQUISITION_LIMITS.maxAcceptedPerPhase,
  phaseFile = ACQUISITION_PHASE_FILE,
  now = new Date(),
} = {}) {
  if (!CATEGORIES.has(category)) {
    throw fail(`Invalid category. Choose: ${[...CATEGORIES].join(", ")}`);
  }

  const queryList = [
    ...new Set(
      (Array.isArray(queries) ? queries : [queries])
        .map((query) => String(query ?? "").trim())
        .filter(Boolean),
    ),
  ];

  if (queryList.length === 0) {
    throw fail("At least one search query is required for acquisition.");
  }

  const limits = resolveAcquisitionLimits({
    overrides: { ...limitOverrides, maxAcceptedPerPhase: phaseCap },
  });

  let phaseBefore = 0;

  if (phaseId) {
    const usage = await loadPhaseUsage(phaseFile);
    const existing = usage.phases.find((entry) => entry.phaseId === phaseId);
    phaseBefore = existing?.accepted?.length ?? 0;

    if (phaseBefore >= limits.maxAcceptedPerPhase) {
      throw fail(
        `Phase ${phaseId} has already accepted ${phaseBefore} of its ${limits.maxAcceptedPerPhase}-clip cap. ` +
          "Start a new phase instead of exceeding the cap.",
      );
    }
  }

  const phaseRemaining = phaseId ? limits.maxAcceptedPerPhase - phaseBefore : null;

  if (queryList.length > limits.maxSearchRequests) {
    throw fail(
      `Acquisition accepts at most ${limits.maxSearchRequests} search queries per run ` +
        `(received ${queryList.length}); split the run instead of looping.`,
    );
  }

  if (!apiKey) {
    throw fail(
      "PEXELS_API_KEY is missing. Add it to the private .env file; the key is never printed.",
      "AUTH",
    );
  }

  if (typeof fetchImpl !== "function") {
    throw fail("No fetch implementation is available for acquisition.");
  }

  const metadata = await loadMetadata(metadataFile);
  const removedPartials = await cleanupPartialDownloads(footageDir);
  const knownIds = await getExistingLocalIds(metadata, footageDir);
  const knownHashes = new Set(
    (metadata.assets ?? [])
      .map((asset) => asset.sha256)
      .filter((hash) => typeof hash === "string" && hash.length >= 32),
  );

  const candidates = new Map();
  const rejected = {
    unknownCreator: 0,
    duplicateIds: 0,
    invalidCandidate: 0,
  };
  const failedQueries = [];
  let searchRequests = 0;

  for (const query of queryList) {
    try {
      const results = await searchPexels(query, { fetchImpl, apiKey, logger });
      searchRequests += 1;

      for (const candidate of results) {
        const id = Number(candidate.video.id);

        if (knownIds.has(id)) {
          rejected.duplicateIds += 1;
          continue;
        }

        const reasons = candidateRejectionReasons(candidate);

        if (reasons.includes("unknown-creator")) {
          rejected.unknownCreator += 1;
          continue;
        }

        if (reasons.length > 0) {
          rejected.invalidCandidate += 1;
          continue;
        }

        if (!candidates.has(id)) candidates.set(id, candidate);
      }
    } catch (error) {
      if (error.code === "RATE_LIMIT" || error.code === "AUTH") throw error;

      failedQueries.push({ query, message: error.message });
      logger(`Search skipped: ${query}: ${error.message}`);
    }
  }

  if (candidates.size === 0 && failedQueries.length === queryList.length) {
    throw fail("Every search query failed. No candidate could be evaluated.");
  }

  const ranked = [...candidates.values()].sort(
    (a, b) => rankCandidate(a) - rankCandidate(b),
  );

  const download = await downloadCandidates({
    candidates: ranked,
    category,
    metadata,
    maxDownloads: phaseRemaining === null
      ? limits.maxDownloadsPerRun
      : Math.min(limits.maxDownloadsPerRun, phaseRemaining),
    maxTotalBytes: limits.maxTotalBytesPerRun,
    footageDir,
    maxBytes: limits.maxFileBytes,
    fetchImpl,
    knownHashes,
    retryAttempts: limits.retryAttempts,
    metadataFile,
    writeMetadata,
    logger,
  });

  // Persist even when nothing was downloaded so a fresh checkout gets a valid
  // provenance file and "no new clips" is still an explicit, readable state.
  await persistMetadata(metadata, metadataFile, writeMetadata);

  const phaseUsage = phaseId
    ? await recordPhaseUsage({
        file: phaseFile,
        phaseId,
        cap: limits.maxAcceptedPerPhase,
        accepted: download.accepted,
        now,
      })
    : null;

  const report = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    category,
    queries: queryList,
    limitValues: limits,
    limits: {
      maxDownloadsPerRun: limits.maxDownloadsPerRun,
      maxSearchRequests: limits.maxSearchRequests,
      maxFileBytes: limits.maxFileBytes,
      maxTotalBytesPerRun: limits.maxTotalBytesPerRun,
      minDurationSeconds: limits.minDurationSeconds,
      maxDurationSeconds: limits.maxDurationSeconds,
      retryAttempts: limits.retryAttempts,
    },
    searchRequests,
    failedQueries,
    candidateCount: ranked.length,
    downloaded: download.downloaded,
    skipped: download.skipped,
    duplicates: download.duplicates + rejected.duplicateIds,
    rejected,
    provenanceValidated: download.accepted.length,
    totalBytes: download.totalBytes,
    stoppedReason: download.stoppedReason,
    phase: phaseId
      ? {
          phaseId,
          cap: limits.maxAcceptedPerPhase,
          acceptedBefore: phaseBefore,
          acceptedNow: download.downloaded,
          acceptedTotal: phaseUsage?.accepted?.length ?? phaseBefore + download.downloaded,
          remaining: Math.max(0, limits.maxAcceptedPerPhase - (phaseUsage?.accepted?.length ?? phaseBefore + download.downloaded)),
          stateFile: phaseFile,
        }
      : { phaseId: null, cap: null },
    removedPartialDownloads: removedPartials,
    accepted: download.accepted.map((entry) => ({
      pexelsVideoId: entry.pexelsVideoId,
      filename: entry.filename,
      category: entry.category,
      creator: entry.creator,
      source: entry.source,
      sourceUrl: entry.sourceUrl,
      licenseSource: entry.licenseSource,
      licenseStatus: entry.licenseStatus,
      sha256: entry.sha256,
      fileBytes: entry.fileBytes,
      approvedForPublishing: false,
    })),
    metadataFile,
  };

  if (dataDirectory) {
    await writeJsonAtomic(
      path.join(dataDirectory, "acquisition-report.json"),
      report,
    );
  }

  return report;
}

function usage() {
  return [
    "Usage: node src/acquire-media.mjs --category <category> --query <text> [--query <text>] [options]",
    "       node src/acquire-media.mjs <category> \"query one\" \"query two\"",
    "",
    "  --category <name>        skincare, technology, lifestyle, reactions, product-demos, memes",
    "  --query <text>           Search phrase (repeatable, maximum 5)",
    "  --max-downloads <n>      New clips for this run (1-10)",
    "  --max-total-bytes <n>    Total transfer budget for this run",
    "  --phase <name>           Track a cumulative accepted-clip cap for one phase",
    "  --phase-cap <n>          Accepted-clip cap for the phase (default 10, maximum 10)",
    "  --help                   Show this message",
    "",
    "Downloads are atomic and provenance is written before an asset is usable.",
  ].join("\n");
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      category: { type: "string" },
      query: { type: "string", multiple: true },
      "max-downloads": { type: "string" },
      "max-total-bytes": { type: "string" },
      phase: { type: "string" },
      "phase-cap": { type: "string" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    console.log(usage());
    return;
  }

  const category = values.category ?? positionals[0];
  const positionalQueries = values.category ? positionals : positionals.slice(1);
  const queries = [...(values.query ?? []), ...positionalQueries];

  if (!category || queries.length === 0) {
    console.error(usage());
    process.exitCode = 1;
    return;
  }

  const overrides = {};

  if (values["max-downloads"]) overrides.maxDownloadsPerRun = Number(values["max-downloads"]);
  if (values["max-total-bytes"]) overrides.maxTotalBytesPerRun = Number(values["max-total-bytes"]);
  if (Number.isFinite(overrides.maxDownloadsPerRun) === false) delete overrides.maxDownloadsPerRun;
  if (Number.isFinite(overrides.maxTotalBytesPerRun) === false) delete overrides.maxTotalBytesPerRun;

  console.log("\nSOCIAL AI STUDIO - AUTONOMOUS MEDIA ACQUISITION");
  console.log("------------------------------------------------");

  const phaseCap = values["phase-cap"] ? Number(values["phase-cap"]) : undefined;
  const report = await acquireMedia({
    category,
    queries,
    limits: overrides,
    phaseId: values.phase ?? null,
    ...(Number.isInteger(phaseCap) ? { phaseCap } : {}),
  });

  console.log(`\nNew videos downloaded: ${report.downloaded}`);
  if (report.phase?.phaseId) {
    console.log(
      `Phase ${report.phase.phaseId}: ${report.phase.acceptedTotal}/${report.phase.cap} accepted ` +
        `(${report.phase.remaining} remaining).`,
    );
  }
  console.log(`Duplicates skipped: ${report.duplicates}`);
  console.log(`Rejected (unknown creator): ${report.rejected.unknownCreator}`);
  console.log(`Skipped transfers: ${report.skipped}`);
  console.log(`Provenance records validated: ${report.provenanceValidated}`);
  console.log("Acquisition completed. Publishing approval remains disabled.");
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`\nAcquisition failed: ${error.message}`);
    process.exitCode = 1;
  });
}
