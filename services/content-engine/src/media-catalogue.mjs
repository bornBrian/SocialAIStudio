
import { readdir, stat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../../..");

const footageDirectory = path.join(projectRoot, "assets", "footage");
const metadataFile = path.join(footageDirectory, "asset-metadata.json");
const outputDirectory = path.join(scriptDirectory, "..", "data");
const outputFile = path.join(outputDirectory, "media-catalog.json");
const qualityReportFile = path.join(outputDirectory, "quality-report.json");

const supportedExtensions = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);

const categories = new Set([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
  "unclassified",
]);

async function findVideos(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const videos = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      videos.push(...await findVideos(fullPath));
    } else if (
      entry.isFile() &&
      supportedExtensions.has(path.extname(entry.name).toLowerCase())
    ) {
      videos.push(fullPath);
    }
  }

  return videos;
}

async function loadJsonArray(file, property) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));

    if (!Array.isArray(parsed[property])) {
      throw new Error(`Expected an array named "${property}".`);
    }

    return parsed[property];
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }

    throw new Error(`Could not load ${path.basename(file)}: ${error.message}`);
  }
}

async function loadMetadata() {
  const entries = await loadJsonArray(metadataFile, "assets");
  if (entries.length === 0) {
    console.log("No asset metadata found. Unknown source details will be used.");
  }
  return entries;
}

async function loadQualityResults() {
  try {
    const parsed = JSON.parse(await readFile(qualityReportFile, "utf8"));

    if (!Array.isArray(parsed.results)) {
      throw new Error("Quality report must contain a results array.");
    }

    return parsed.results;
  } catch (error) {
    if (error.code === "ENOENT") {
      console.log("No quality report found. Quality status will remain pending.");
      return [];
    }

    throw new Error(`Could not load quality report: ${error.message}`);
  }
}

function findByFilename(filename, entries) {
  return entries.find(
    (item) => item.filename?.toLowerCase() === filename.toLowerCase(),
  );
}

function getAssetMetadata(filePath, metadataEntries) {
  const filename = path.basename(filePath);
  const entry = findByFilename(filename, metadataEntries);

  if (!entry) {
    return {
      pexelsVideoId: null,
      source: "unknown",
      creator: "unknown",
      creatorUrl: null,
      sourceUrl: null,
      licenseFamily: "unknown",
      licenseSource: null,
      licenseSourceUrl: null,
      licenseStatus: "unknown",
      rightsReview: "not-reviewed",
      commercialUse: "not-confirmed",
      modelReleaseStatus: "not-verified",
      propertyReleaseStatus: "not-verified",
      trademarkReviewStatus: "not-verified",
      attributionRequired: "unknown",
      attributionText: null,
      apiAttributionRequired: false,
    };
  }

  const source = entry.source ?? "unknown";

  return {
    pexelsVideoId: entry.pexelsVideoId ?? null,
    source,
    creator: entry.creator ?? "unknown",
    creatorUrl: entry.creatorUrl ?? null,
    sourceUrl: entry.sourceUrl ?? null,
    licenseFamily: entry.licenseFamily ?? "unknown",
    licenseSource: entry.licenseSource ?? null,
    licenseSourceUrl: entry.licenseSourceUrl ?? null,
    licenseStatus: entry.licenseStatus ?? "unknown",
    rightsReview: entry.rightsReview ?? "not-reviewed",
    commercialUse: entry.commercialUse ?? "not-confirmed",
    modelReleaseStatus: entry.modelReleaseStatus ?? "not-verified",
    propertyReleaseStatus: entry.propertyReleaseStatus ?? "not-verified",
    trademarkReviewStatus: entry.trademarkReviewStatus ?? "not-verified",
    attributionRequired: entry.attributionRequired ?? "unknown",
    attributionText: entry.attributionText ?? null,
    apiAttributionRequired:
      entry.apiAttributionRequired ?? source.toLowerCase() === "pexels",
  };
}

function getCategory(filePath, metadataEntries) {
  const filename = path.basename(filePath);
  const entry = findByFilename(filename, metadataEntries);

  if (entry?.category && categories.has(entry.category)) {
    return entry.category;
  }

  const relativePath = path.relative(footageDirectory, filePath);
  const firstFolder = relativePath.split(path.sep)[0];

  return categories.has(firstFolder) ? firstFolder : "unclassified";
}

function getQualityMetadata(filePath, qualityEntries) {
  const filename = path.basename(filePath);
  const result = findByFilename(filename, qualityEntries);

  if (!result) {
    return {
      technicalQualityStatus: "pending",
      qualityInspection: null,
    };
  }

  return {
    technicalQualityStatus: result.qualityStatus ?? "unknown",
    qualityInspection: {
      analysedAt: result.analysedAt ?? null,
      analysisResolution: result.analysisResolution ?? null,
      blurMean: result.blurMean ?? null,
      blackIntervals: result.blackIntervals ?? [],
      frozenIntervals: result.frozenIntervals ?? [],
      flags: result.flags ?? [],
      error: result.error ?? null,
    },
  };
}

async function inspectVideo(filePath, metadataEntries, qualityEntries) {
  const fileInfo = await stat(filePath);

  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      filePath,
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );

  const metadata = JSON.parse(stdout);

  const video = metadata.streams.find(
    (stream) => stream.codec_type === "video",
  );

  const audio = metadata.streams.find(
    (stream) => stream.codec_type === "audio",
  );

  if (!video) {
    throw new Error("No video stream found.");
  }

  const sourceMetadata = getAssetMetadata(filePath, metadataEntries);
  const qualityMetadata = getQualityMetadata(filePath, qualityEntries);

  return {
    filename: path.basename(filePath),
    relativePath: path.relative(projectRoot, filePath).replaceAll("\\", "/"),
    category: getCategory(filePath, metadataEntries),
    fileSizeBytes: fileInfo.size,
    width: video.width,
    height: video.height,
    orientation:
      video.width > video.height
        ? "landscape"
        : video.width < video.height
          ? "portrait"
          : "square",
    durationSeconds: Number(metadata.format.duration),
    frameRate: video.avg_frame_rate || video.r_frame_rate,
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name || null,
    verticalSuitable:
      video.height > video.width &&
      video.height >= 1280 &&
      video.width >= 720,

    ...sourceMetadata,
    ...qualityMetadata,

    visualReview: "pending",
    approvedForPublishing: false,
  };
}

async function main() {
  console.log("\nSOCIAL AI STUDIO - MEDIA CATALOGUE");
  console.log("---------------------------------");

  const metadataEntries = await loadMetadata();
  const qualityEntries = await loadQualityResults();
  const videoFiles = await findVideos(footageDirectory);

  const assets = [];
  const errors = [];

  console.log(`Metadata records loaded: ${metadataEntries.length}`);
  console.log(`Quality results loaded: ${qualityEntries.length}`);
  console.log(`Video files found: ${videoFiles.length}`);

  for (const filePath of videoFiles) {
    console.log(`Inspecting: ${path.basename(filePath)}`);

    try {
      assets.push(
        await inspectVideo(filePath, metadataEntries, qualityEntries),
      );
    } catch (error) {
      errors.push({
        filename: path.basename(filePath),
        error: error.message,
      });

      console.error(`  Failed: ${error.message}`);
    }
  }

  await mkdir(outputDirectory, { recursive: true });

  const catalogue = {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    totalAssets: assets.length,
    qualitySummary: {
      passed: assets.filter(
        (asset) => asset.technicalQualityStatus === "technical-check-passed",
      ).length,
      flagged: assets.filter(
        (asset) => asset.technicalQualityStatus === "needs-attention",
      ).length,
      pending: assets.filter(
        (asset) => asset.technicalQualityStatus === "pending",
      ).length,
    },
    assets,
    inspectionErrors: errors,
  };

  await writeFile(
    outputFile,
    JSON.stringify(catalogue, null, 2) + "\n",
    "utf8",
  );

  console.log("\n---------------------------------");
  console.log(`Videos catalogued: ${assets.length}`);
  console.log(`Technical checks passed: ${catalogue.qualitySummary.passed}`);
  console.log(`Flagged: ${catalogue.qualitySummary.flagged}`);
  console.log(`Pending: ${catalogue.qualitySummary.pending}`);
  console.log(`Inspection errors: ${errors.length}`);
  console.log(`Catalogue saved: ${outputFile}`);
  console.log("\nOriginal media files were not modified.");
}

main().catch((error) => {
  console.error(`Catalogue generation failed: ${error.message}`);
  process.exitCode = 1;
});
