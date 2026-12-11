
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const dataDirectory = path.join(scriptDirectory, "..", "data");

const catalogueFile = path.join(dataDirectory, "media-catalog.json");
const historyFile = path.join(dataDirectory, "selection-history.json");
const motionFile = path.join(dataDirectory, "motion-report.json");
const outputFile = path.join(dataDirectory, "selected-media.json");

const allowedCategories = new Set([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
]);

const MAX_SELECTIONS = 3;
const MIN_DURATION = 5;
const MAX_DURATION = 45;
const MIN_TRACKING_CONFIDENCE = 0.45;
const MIN_TRACKED_TRANSITIONS = 10;

// Preview selection is an explicit allowlist. Publishing approval is separate.
const PREVIEW_LICENSE_STATUSES = new Set([
  "pexels-license-family-declared",
]);

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function getMotionData(asset, motionReport) {
  const result = motionReport[asset.filename];

  if (!result) return null;

  const translation = result.translationPixels;
  const rotation = result.rotationDegrees;
  const confidence = result.medianTrackingConfidence;

  if (
    result.trackedTransitions < MIN_TRACKED_TRANSITIONS ||
    confidence === null ||
    confidence < MIN_TRACKING_CONFIDENCE ||
    !Number.isFinite(translation?.p95) ||
    !Number.isFinite(rotation?.p95)
  ) {
    return null;
  }

  // A higher score means more stable estimated global movement.
  const penalty =
    translation.p95 * 0.18 +
    rotation.p95 * 1.5;

  const stabilityScore = Math.max(0, Math.min(30, 30 - penalty));
  if (stabilityScore < 8) return null;

  return {
    trackedTransitions: result.trackedTransitions,
    medianTrackingConfidence: confidence,
    translationMedian: translation.median,
    translationP95: translation.p95,
    rotationMedian: rotation.median,
    rotationP95: rotation.p95,
    stabilityScore: Math.round(stabilityScore * 100) / 100,
  };
}

function scoreAsset(asset, recentFiles, motion) {
  let score = 0;

  if (asset.height >= 1920) score += 20;
  if (asset.height >= 3840) score += 10;
  if (asset.width >= 1080) score += 10;

  if (asset.durationSeconds >= 8 && asset.durationSeconds <= 30) {
    score += 20;
  } else if (asset.durationSeconds >= 5 && asset.durationSeconds <= 40) {
    score += 10;
  }

  if (!recentFiles.has(asset.filename)) score += 15;
  if (asset.audioCodec) score += 5;
  if (asset.creator && asset.creator !== "unknown") score += 5;
  if (asset.sourceUrl) score += 5;

  // Motion stability contributes up to 30 additional points.
  score += motion.stabilityScore;

  return Math.round(score * 100) / 100;
}

function isEligible(asset, category, motion) {
  return (
    asset.category === category &&
    asset.verticalSuitable === true &&
    asset.technicalQualityStatus === "technical-check-passed" &&
    asset.approvedForPublishing === false &&
    asset.durationSeconds >= MIN_DURATION &&
    asset.durationSeconds <= MAX_DURATION &&
    asset.sourceUrl &&
    typeof asset.licenseStatus === "string" &&
    PREVIEW_LICENSE_STATUSES.has(asset.licenseStatus) &&
    motion !== null
  );
}

async function main() {
  const category = process.argv[2]?.toLowerCase();

  if (!allowedCategories.has(category)) {
    throw new Error(
      `Provide a supported category: ${[...allowedCategories].join(", ")}`,
    );
  }

  const catalogue = await readJson(catalogueFile, null);

  if (!catalogue || !Array.isArray(catalogue.assets)) {
    throw new Error(
      "Media catalogue is missing or invalid. Run media:catalogue first.",
    );
  }

  const motionReport = await readJson(motionFile, null);

  if (!motionReport || typeof motionReport !== "object") {
    throw new Error(
      "Motion report is missing. Run motion-analysis.py first.",
    );
  }

  const history = await readJson(historyFile, { selections: [] });

  const recentFiles = new Set(
    history.selections
      .slice(-20)
      .flatMap((selection) => selection.files ?? []),
  );

  const categoryAssets = catalogue.assets.filter(
    (asset) => asset.category === category,
  );

  const eligible = categoryAssets
    .map((asset) => ({
      asset,
      motion: getMotionData(asset, motionReport),
    }))
    .filter(({ asset, motion }) => isEligible(asset, category, motion))
    .map(({ asset, motion }) => ({
      ...asset,
      motionStability: motion,
      selectionScore: scoreAsset(asset, recentFiles, motion),
    }))
    .sort((a, b) => b.selectionScore - a.selectionScore);

  const selected = eligible.slice(0, MAX_SELECTIONS);

  const result = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    category,
    selectionCount: selected.length,
    eligibleCount: eligible.length,
    selectionPolicy: {
      maxSelections: MAX_SELECTIONS,
      minimumDurationSeconds: MIN_DURATION,
      maximumDurationSeconds: MAX_DURATION,
      requiresTechnicalPass: true,
      requiresMotionAnalysis: true,
      minimumTrackingConfidence: MIN_TRACKING_CONFIDENCE,
      minimumTrackedTransitions: MIN_TRACKED_TRANSITIONS,
      requiresVisualApproval: false,
      allowedPreviewLicenseStatuses: [...PREVIEW_LICENSE_STATUSES],
      publishingApproved: false,
    },
    assets: selected.map((asset) => ({
      filename: asset.filename,
      relativePath: asset.relativePath,
      category: asset.category,
      width: asset.width,
      height: asset.height,
      durationSeconds: asset.durationSeconds,
      audioCodec: asset.audioCodec,
      selectionScore: asset.selectionScore,
      motionStability: asset.motionStability,
      source: asset.source,
      creator: asset.creator,
      creatorUrl: asset.creatorUrl,
      sourceUrl: asset.sourceUrl,
      licenseFamily: asset.licenseFamily,
      licenseSource: asset.licenseSource,
      licenseSourceUrl: asset.licenseSourceUrl,
      licenseStatus: asset.licenseStatus,
      rightsReview: asset.rightsReview,
      commercialUse: asset.commercialUse,
      modelReleaseStatus: asset.modelReleaseStatus,
      propertyReleaseStatus: asset.propertyReleaseStatus,
      trademarkReviewStatus: asset.trademarkReviewStatus,
      attributionRequired: asset.attributionRequired,
      attributionText: asset.attributionText,
      apiAttributionRequired: asset.apiAttributionRequired,
      approvedForPublishing: false,
    })),
  };

  await mkdir(dataDirectory, { recursive: true });

  await writeFile(
    outputFile,
    JSON.stringify(result, null, 2) + "\n",
    "utf8",
  );

  history.selections.push({
    generatedAt: result.generatedAt,
    category,
    files: selected.map((asset) => asset.filename),
  });

  history.selections = history.selections.slice(-100);

  await writeFile(
    historyFile,
    JSON.stringify(history, null, 2) + "\n",
    "utf8",
  );

  console.log("\nSOCIAL AI STUDIO - MOTION-AWARE MEDIA SELECTION");
  console.log("----------------------------------------------");
  console.log(`Category assets: ${categoryAssets.length}`);
  console.log(`Eligible with reliable motion data: ${eligible.length}`);
  console.log(`Selected assets: ${selected.length}`);

  for (const asset of selected) {
    console.log(
      `  ${asset.filename} | score ${asset.selectionScore} | ` +
      `stability ${asset.motionStability.stabilityScore}/30 | ` +
      `translation P95 ${asset.motionStability.translationP95}px | ` +
      `rotation P95 ${asset.motionStability.rotationP95}°`,
    );
  }

  console.log(`\nSelection saved: ${outputFile}`);
  console.log("Publishing approval: NOT GRANTED");
}

main().catch((error) => {
  console.error(`Media selection failed: ${error.message}`);
  process.exitCode = 1;
});
