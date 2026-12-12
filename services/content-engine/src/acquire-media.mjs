
import {
  access,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createWriteStream } from "node:fs";
import { Transform, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const API_URL = "https://api.pexels.com/v1/videos/search";
const API_KEY = process.env.PEXELS_API_KEY;

const PROJECT_ROOT = process.cwd().replace(
  /[\\/]services[\\/]content-engine$/i,
  "",
);

const FOOTAGE_DIR = path.join(PROJECT_ROOT, "assets", "footage");
const METADATA_FILE = path.join(FOOTAGE_DIR, "asset-metadata.json");

const DEFAULT_MAX_DOWNLOADS_PER_RUN = 2;
const MAX_DOWNLOADS_PER_RUN = Number(
  process.env.PEXELS_MAX_DOWNLOADS_PER_RUN || DEFAULT_MAX_DOWNLOADS_PER_RUN,
);
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MIN_DURATION = 5;
const MAX_DURATION = 45;

const CATEGORIES = new Set([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
]);

function fail(message) {
  throw new Error(message);
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function getExistingLocalIds(metadata) {
  const ids = new Set();

  for (const asset of metadata.assets) {
    const id = Number(asset.pexelsVideoId);

    if (!Number.isFinite(id) || typeof asset.filename !== "string") continue;

    const category = CATEGORIES.has(asset.category)
      ? asset.category
      : "unclassified";
    const localPath = path.join(FOOTAGE_DIR, category, asset.filename);

    // Metadata may be shared across machines. Only treat a clip as known
    // when its file exists locally; otherwise a fresh checkout cannot
    // re-download the same Pexels IDs.
    if (await fileExists(localPath)) {
      ids.add(id);
    }
  }

  return ids;
}

async function loadMetadata() {
  try {
    const data = JSON.parse(
      await readFile(METADATA_FILE, "utf8"),
    );

    if (!Array.isArray(data.assets)) {
      fail("Metadata file does not contain an assets array.");
    }

    return data;
  } catch (error) {
    if (error.code === "ENOENT") {
      return { schemaVersion: 1, assets: [] };
    }

    throw error;
  }
}

function selectBestFile(video) {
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

function rankCandidate(candidate) {
  const duration = candidate.duration;
  const file = candidate.bestFile;

  const durationPenalty =
    duration >= 8 && duration <= 30
      ? 0
      : Math.abs(duration - 18);

  const resolutionPenalty = Math.abs(file.height - 1920);

  return durationPenalty * 100 + resolutionPenalty;
}

async function searchPexels(query) {
  const params = new URLSearchParams({
    query,
    orientation: "portrait",
    size: "medium",
    per_page: "15",
    page: "1",
  });

  console.log(`Searching: ${query}`);

  const response = await fetch(`${API_URL}?${params}`, {
    headers: {
      Authorization: API_KEY,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30000),
  });

  if (response.status === 401) {
    throw Object.assign(
      new Error("Pexels rejected the API key. Check your private .env file."),
      { code: "AUTH" },
    );
  }

  if (response.status === 429) {
    // Stop immediately: continuing with other queries spends quota we do not
    // have and cannot produce a usable run.
    throw Object.assign(
      new Error("Pexels API rate limit reached. Stop and try again later."),
      { code: "RATE_LIMIT" },
    );
  }

  if (!response.ok) {
    fail(`Pexels returned HTTP ${response.status}.`);
  }

  const data = await response.json();

  const remaining = response.headers.get("X-Ratelimit-Remaining");
  if (remaining !== null) {
    console.log(`Monthly API requests remaining: ${remaining}`);
  }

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

function permanentError(message) {
  return Object.assign(new Error(message), { permanent: true });
}

async function transferVideo(video, bestFile, destination, { maxBytes = MAX_FILE_BYTES } = {}) {
  const response = await fetch(bestFile.link, {
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok || !response.body) {
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw retryable
      ? new Error(`Download failed for Pexels video ${video.id} (HTTP ${response.status}).`)
      : permanentError(`Download failed for Pexels video ${video.id} (HTTP ${response.status}).`);
  }

  const declaredSize = Number(response.headers.get("content-length") || 0);

  if (declaredSize > maxBytes) {
    throw permanentError(`Video ${video.id} exceeds the 60 MB download limit.`);
  }

  let downloadedBytes = 0;

  const sizeLimiter = new Transform({
    transform(chunk, encoding, callback) {
      downloadedBytes += chunk.length;

      if (downloadedBytes > maxBytes) {
        callback(permanentError("Download exceeded the 60 MB limit."));
        return;
      }

      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body),
      sizeLimiter,
      createWriteStream(destination, { flags: "wx" }),
    );
  } catch (error) {
    await unlink(destination).catch(() => {});
    throw error;
  }

  return { bytes: downloadedBytes, declaredBytes: declaredSize };
}

export async function downloadVideo(
  candidate,
  category,
  { footageDir = FOOTAGE_DIR, maxBytes = MAX_FILE_BYTES } = {},
) {
  const { video, bestFile } = candidate;

  const filename = `Pexels-${video.id}.mp4`;
  const destinationDirectory = path.join(footageDir, category);
  const destination = path.join(destinationDirectory, filename);

  if (await fileExists(destination)) {
    console.log(`Already exists: ${filename}`);
    return null;
  }

  await mkdir(destinationDirectory, { recursive: true });

  console.log(
    `Downloading ${filename} (${bestFile.width}x${bestFile.height})`,
  );

  // One retry for transient CDN failures; a hard failure still skips this
  // candidate instead of failing the run. No extra API search request is made.
  let transferError = null;
  let transfer = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      transfer = await transferVideo(video, bestFile, destination, { maxBytes });
      transferError = null;
      break;
    } catch (error) {
      transferError = error;

      // Do not retry a deterministic failure (size cap, 4xx).
      if (attempt === 2 || error.permanent) break;

      console.warn(`Retrying ${filename} after: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  if (transferError) throw transferError;

  const metadataEntry = {
    pexelsVideoId: video.id,
    filename,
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
    downloadedAt: new Date().toISOString(),
  };

  console.log(
    `Downloaded: ${filename} (${(transfer.bytes / 1024 / 1024).toFixed(2)} MB)`,
  );

  return metadataEntry;
}

/**
 * Downloads candidates and records metadata only for completed transfers.
 * Exported so the accounting path can be tested without a live Pexels call.
 */
export async function downloadCandidates({
  candidates,
  category,
  metadata,
  maxDownloads = MAX_DOWNLOADS_PER_RUN,
  footageDir = FOOTAGE_DIR,
  maxBytes = MAX_FILE_BYTES,
} = {}) {
  const metadataById = new Map(
    metadata.assets
      .map((asset) => [Number(asset.pexelsVideoId), asset])
      .filter(([id]) => Number.isFinite(id)),
  );
  let downloaded = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    if (downloaded >= maxDownloads) break;

    try {
      const entry = await downloadVideo(candidate, category, { footageDir, maxBytes });

      if (entry) {
        const existing = metadataById.get(Number(entry.pexelsVideoId));

        if (existing) {
          Object.assign(existing, entry);
        } else {
          metadata.assets.push(entry);
          metadataById.set(Number(entry.pexelsVideoId), entry);
        }

        downloaded++;
      }
    } catch (error) {
      skipped++;
      console.error(
        `Skipped video ${candidate.video.id}: ${error.message}`,
      );
    }
  }

  return { downloaded, skipped };
}

async function main() {
  if (!API_KEY) {
    fail("PEXELS_API_KEY is missing. Check your private .env file.");
  }

  const [category, ...queries] = process.argv.slice(2);

  if (!CATEGORIES.has(category)) {
    fail(
      `Invalid category. Choose: ${[...CATEGORIES].join(", ")}`,
    );
  }

  if (queries.length === 0) {
    fail(
      'Usage: npm run media:acquire -- skincare "natural skincare routine"',
    );
  }

  console.log("\nSOCIAL AI STUDIO - AUTOMATIC MEDIA ACQUISITION");
  console.log("----------------------------------------------");
  console.log(`Category: ${category}`);
  if (
    !Number.isInteger(MAX_DOWNLOADS_PER_RUN) ||
    MAX_DOWNLOADS_PER_RUN < 1 ||
    MAX_DOWNLOADS_PER_RUN > 10
  ) {
    fail("PEXELS_MAX_DOWNLOADS_PER_RUN must be an integer between 1 and 10.");
  }

  console.log(`Maximum downloads: ${MAX_DOWNLOADS_PER_RUN}`);
  console.log(`Maximum file size: 60 MB`);

  const metadata = await loadMetadata();

  const knownIds = await getExistingLocalIds(metadata);

  console.log(`Existing local clips: ${knownIds.size}`);

  const candidates = new Map();
  const failedQueries = [];

  // One bad query must not abort the whole run: other queries (and clips
  // restored from the persistent library) can still produce a preview.
  for (const query of queries) {
    try {
      const results = await searchPexels(query);

      for (const candidate of results) {
        const id = candidate.video.id;

        if (!knownIds.has(id) && !candidates.has(id)) {
          candidates.set(id, candidate);
        }
      }
    } catch (error) {
      if (error.code === "RATE_LIMIT" || error.code === "AUTH") {
        throw error;
      }

      failedQueries.push({ query, message: error.message });
      console.error(`Search skipped: ${query}: ${error.message}`);
    }
  }

  if (failedQueries.length > 0) {
    console.log(`Failed queries: ${failedQueries.length}/${queries.length}`);
  }

  if (candidates.size === 0 && failedQueries.length === queries.length) {
    fail("Every search query failed. No candidate could be evaluated.");
  }

  const ranked = [...candidates.values()]
    .sort((a, b) => rankCandidate(a) - rankCandidate(b));

  console.log(`\nNew eligible candidates: ${ranked.length}`);

  const { downloaded } = await downloadCandidates({
    candidates: ranked,
    category,
    metadata,
    maxDownloads: MAX_DOWNLOADS_PER_RUN,
    footageDir: FOOTAGE_DIR,
  });

  await writeFile(
    METADATA_FILE,
    JSON.stringify(metadata, null, 2) + "\n",
    "utf8",
  );

  console.log(`\nNew videos downloaded: ${downloaded}`);
  console.log(`Metadata records: ${metadata.assets.length}`);
  console.log("Acquisition completed.");
  console.log("New videos are not automatically approved for publishing.");
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`\nAcquisition failed: ${error.message}`);
    process.exitCode = 1;
  });
}
