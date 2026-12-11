
import {
  access,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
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
    fail("Pexels rejected the API key. Check your private .env file.");
  }

  if (response.status === 429) {
    fail("Pexels API rate limit reached. Stop and try again later.");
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

async function downloadVideo(candidate, category) {
  const { video, bestFile } = candidate;

  const filename = `Pexels-${video.id}.mp4`;
  const destinationDirectory = path.join(FOOTAGE_DIR, category);
  const destination = path.join(destinationDirectory, filename);

  if (await fileExists(destination)) {
    console.log(`Already exists: ${filename}`);
    return null;
  }

  await mkdir(destinationDirectory, { recursive: true });

  console.log(
    `Downloading ${filename} (${bestFile.width}x${bestFile.height})`,
  );

  const response = await fetch(bestFile.link, {
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok || !response.body) {
    fail(`Download failed for Pexels video ${video.id}.`);
  }

  const declaredSize = Number(response.headers.get("content-length") || 0);

  if (declaredSize > MAX_FILE_BYTES) {
    fail(`Video ${video.id} exceeds the 60 MB download limit.`);
  }

  let downloadedBytes = 0;

  const sizeLimiter = new Transform({
    transform(chunk, encoding, callback) {
      downloadedBytes += chunk.length;

      if (downloadedBytes > MAX_FILE_BYTES) {
        callback(new Error("Download exceeded the 60 MB limit."));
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
    `Downloaded: ${filename} (${(downloadedBytes / 1024 / 1024).toFixed(2)} MB)`,
  );

  return metadataEntry;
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
  const metadataById = new Map(
    metadata.assets
      .map((asset) => [Number(asset.pexelsVideoId), asset])
      .filter(([id]) => Number.isFinite(id)),
  );

  console.log(`Existing local clips: ${knownIds.size}`);

  const candidates = new Map();

  for (const query of queries) {
    const results = await searchPexels(query);

    for (const candidate of results) {
      const id = candidate.video.id;

      if (!knownIds.has(id) && !candidates.has(id)) {
        candidates.set(id, candidate);
      }
    }
  }

  const ranked = [...candidates.values()]
    .sort((a, b) => rankCandidate(a) - rankCandidate(b));

  console.log(`\nNew eligible candidates: ${ranked.length}`);

  let downloaded = 0;

  for (const candidate of ranked) {
    if (downloaded >= MAX_DOWNLOADS_PER_RUN) {
      break;
    }

    try {
      const entry = await downloadVideo(candidate, category);

      if (entry) {
        const existing = metadataById.get(Number(entry.pexelsVideoId));

        if (existing) {
          Object.assign(existing, entry);
        } else {
          metadata.assets.push(entry);
          metadataById.set(Number(entry.pexelsVideoId), entry);
        }

        knownIds.add(entry.pexelsVideoId);
        downloaded++;
      }
    } catch (error) {
      console.error(
        `Skipped video ${candidate.video.id}: ${error.message}`,
      );
    }
  }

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

main().catch((error) => {
  console.error(`\nAcquisition failed: ${error.message}`);
  process.exitCode = 1;
});
