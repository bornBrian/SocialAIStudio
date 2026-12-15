/**
 * Media stage.
 *
 * Reuses the content engine exactly as `media:pipeline` does: the same
 * provenance-aware selector, the same renderer sync, the same face-zone hint.
 * Nothing here re-implements selection or scoring.
 *
 * The probe is read-only. It answers "how many clips can this campaign
 * actually render with" before any concept is chosen.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

import { DEFAULT_STAGE_TIMEOUTS, TERMINATION_GRACE_MS } from "./config.mjs";
import { runChildProcess } from "./process-control.mjs";

import {
  getMotionData,
  isEligible,
  missingProvenance,
} from "../../content-engine/src/select-media.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../../..");
export const ENGINE_DIRECTORY = path.join(projectRoot, "services", "content-engine");
export const DATA_DIRECTORY = path.join(ENGINE_DIRECTORY, "data");
export const RENDERER_DIRECTORY = path.join(projectRoot, "apps", "renderer");
export const RENDERER_MANIFEST = path.join(RENDERER_DIRECTORY, "src", "generated-media.json");
export const SELECTION_FILE = path.join(DATA_DIRECTORY, "selected-media.json");
export const ACQUISITION_REPORT = path.join(DATA_DIRECTORY, "acquisition-report.json");
export const MAX_ACQUISITION_QUERIES = 5;

const MINIMUM_RENDER_CLIPS = 3;

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`Could not read ${file}: ${error.message}`);
  }
}

/**
 * Read-only availability probe using the selector's own eligibility rules.
 * @returns {Promise<object>}
 */
export async function probeMediaAvailability({ category, dataDirectory = DATA_DIRECTORY }) {
  const catalogue = await readJson(path.join(dataDirectory, "media-catalog.json"));
  const motionReport = await readJson(path.join(dataDirectory, "motion-report.json"));

  if (!catalogue || !Array.isArray(catalogue.assets)) {
    return {
      available: false,
      category,
      reason: "media-catalog.json is missing; run the media pipeline before a campaign",
      eligibleCount: null,
      assets: [],
    };
  }

  const categoryAssets = catalogue.assets.filter((asset) => asset.category === category);
  const exclusions = categoryAssets
    .map((asset) => ({ filename: asset.filename, reasons: missingProvenance(asset) }))
    .filter((entry) => entry.reasons.length > 0);

  if (!motionReport || typeof motionReport !== "object") {
    return {
      available: false,
      category,
      reason: "motion-report.json is missing; run the media pipeline before a campaign",
      categoryAssets: categoryAssets.length,
      provenanceExclusions: exclusions,
      eligibleCount: null,
      assets: categoryAssets,
    };
  }

  const eligible = categoryAssets.filter((asset) =>
    isEligible(asset, category, getMotionData(asset, motionReport)),
  );

  return {
    available: eligible.length > 0,
    category,
    categoryAssets: categoryAssets.length,
    assets: categoryAssets,
    eligibleCount: eligible.length,
    renderable: eligible.length >= MINIMUM_RENDER_CLIPS,
    provenanceExclusions: exclusions,
    catalogueGeneratedAt: catalogue.generatedAt ?? null,
    motionReportGeneratedAt: motionReport.generatedAt ?? null,
    basis:
      "counted with the content engine's exported isEligible/missingProvenance rules " +
      "(provenance, technical pass, vertical frame, licence allowlist and reliable motion)",
  };
}

function resolvePythonCommand() {
  const candidates = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];

  for (const command of candidates) {
    const result = spawnSync(command, ["--version"], { stdio: "ignore", windowsHide: true });
    if (!result.error && result.status === 0) return command;
  }

  return null;
}

/**
 * Autonomous acquisition workflow (Phase 5.3).
 *
 * Runs the existing content-engine stages in the same order as
 * `media:pipeline` up to and including motion analysis:
 *
 *   acquire -> catalogue -> quality inspection -> refreshed catalogue
 *           -> motion analysis
 *
 * Selection, sync and face zones stay in `runMediaStages`, so a campaign never
 * downloads twice and every downstream rule (provenance, quality, motion,
 * category relevance) is the existing one.
 *
 * `runStage` is injectable so the sequencing and failure behaviour can be
 * tested without Pexels, ffmpeg or Python.
 */
export async function runAcquisitionWorkflow({
  category,
  queries = [],
  engineDirectory = ENGINE_DIRECTORY,
  dataDirectory = DATA_DIRECTORY,
  logger = console.log,
  timeouts = DEFAULT_STAGE_TIMEOUTS,
  graceMs = TERMINATION_GRACE_MS,
  maxDownloads = null,
  runStage = runProcess,
  pythonCommand = null,
} = {}) {
  const queryList = [
    ...new Set(
      (Array.isArray(queries) ? queries : [queries])
        .map((query) => String(query ?? "").trim())
        .filter(Boolean),
    ),
  ];

  if (queryList.length === 0) {
    throw new Error(
      "Autonomous acquisition requires at least one research query in the brief.",
    );
  }

  if (queryList.length > MAX_ACQUISITION_QUERIES) {
    throw new Error(
      `Autonomous acquisition accepts at most ${MAX_ACQUISITION_QUERIES} queries per campaign ` +
        `(received ${queryList.length}).`,
    );
  }

  const stages = [];
  const acquisitionArgs = [
    "--env-file-if-exists=.env",
    "src/acquire-media.mjs",
    "--category",
    category,
    ...queryList.flatMap((query) => ["--query", query]),
  ];

  if (Number.isInteger(maxDownloads) && maxDownloads > 0) {
    acquisitionArgs.push("--max-downloads", String(maxDownloads));
  }

  stages.push(
    await runStage({
      label: "Media acquisition (Pexels, provenance-enforced)",
      command: process.execPath,
      args: acquisitionArgs,
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaAcquisitionMs,
      graceMs,
    }),
  );

  stages.push(
    await runStage({
      label: "Media catalogue",
      command: process.execPath,
      args: ["src/media-catalogue.mjs"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaCatalogueMs,
      graceMs,
    }),
  );

  stages.push(
    await runStage({
      label: "Technical quality inspection",
      command: process.execPath,
      args: ["src/quality-inspector.mjs"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaQualityMs,
      graceMs,
    }),
  );

  stages.push(
    await runStage({
      label: "Quality-updated media catalogue",
      command: process.execPath,
      args: ["src/media-catalogue.mjs"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaCatalogueMs,
      graceMs,
    }),
  );

  const python = pythonCommand ?? resolvePythonCommand();

  if (!python) {
    throw new Error(
      "Python 3 is required for motion analysis during autonomous acquisition; " +
        "without it no clip can pass motion-aware selection.",
    );
  }

  stages.push(
    await runStage({
      label: "Motion analysis (OpenCV)",
      command: python,
      args: ["src/motion-analysis.py"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.motionAnalysisMs,
      graceMs,
    }),
  );

  stages.push(
    await runStage({
      label: "Real-frame dHash signatures",
      command: process.execPath,
      args: ["src/frame-similarity.mjs"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaQualityMs,
      graceMs,
    }),
  );

  const report = await readJson(path.join(dataDirectory, "acquisition-report.json"));

  if (!report || !Array.isArray(report.accepted)) {
    throw new Error(
      "Acquisition completed without a readable data/acquisition-report.json; " +
        "refusing to treat the media state as valid.",
    );
  }

  const invalid = report.accepted.filter(
    (asset) =>
      !asset?.filename ||
      !asset.sourceUrl ||
      !asset.creator ||
      !asset.licenseStatus ||
      !/^[a-f0-9]{64}$/.test(String(asset.sha256 ?? "")),
  );

  if (invalid.length > 0) {
    throw new Error(
      `Acquisition report contains ${invalid.length} asset(s) without complete provenance; ` +
        "refusing to continue.",
    );
  }

  return { stages, report };
}

function runProcess({ label, command, args, cwd, logger, timeoutMs, graceMs }) {
  return runChildProcess({
    label,
    command,
    args,
    cwd,
    logger,
    timeoutMs,
    graceMs,
  });
}

/**
 * Runs the existing selection, sync and (optional) face-zone stages.
 * Acquisition is deliberately not run: a campaign renders what the catalogue
 * already contains, so a run cannot silently download new footage.
 */
export async function runMediaStages({
  category,
  engineDirectory = ENGINE_DIRECTORY,
  dataDirectory = DATA_DIRECTORY,
  logger = console.log,
  includeFaceZones = true,
  timeouts = DEFAULT_STAGE_TIMEOUTS,
  graceMs = TERMINATION_GRACE_MS,
} = {}) {
  const stages = [];

  stages.push(
    await runProcess({
      label: "Media selection (existing selector)",
      command: process.execPath,
      args: ["src/select-media.mjs", category],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaSelectionMs,
      graceMs,
    }),
  );

  stages.push(
    await runProcess({
      label: "Renderer media sync",
      command: process.execPath,
      args: ["src/sync-selected-media.mjs"],
      cwd: engineDirectory,
      logger,
      timeoutMs: timeouts.mediaSyncMs,
      graceMs,
    }),
  );

  if (includeFaceZones) {
    const python = resolvePythonCommand();

    if (!python) {
      logger("Face-zone analysis skipped: Python 3 was not found (safe-zone placement will be used).");
      stages.push({ label: "Face-zone analysis", exitCode: null, skipped: true, reason: "python-missing" });
    } else {
      try {
        stages.push(
          await runProcess({
            label: "Face-zone analysis (optional hint)",
            command: python,
            args: ["src/face-zones.py", "--selected"],
            cwd: engineDirectory,
            logger,
            timeoutMs: timeouts.faceZonesMs,
            graceMs,
          }),
        );
      } catch (error) {
        // A timeout is a failed stage, not an optional hint we can ignore.
        if (error.timedOut) throw error;

        logger(`Face-zone analysis skipped: ${error.message.split("\n")[0]}`);
        stages.push({
          label: "Face-zone analysis",
          exitCode: error.stage?.exitCode ?? null,
          timedOut: Boolean(error.timedOut),
          timeoutMs: timeouts.faceZonesMs,
          skipped: true,
          reason: error.timedOut ? "stage-timeout" : "stage-failed",
        });
      }
    }
  }

  const selection = await readSelection(dataDirectory);
  assertRenderable(selection);

  return { stages, selection };
}

export async function readSelection(dataDirectory = DATA_DIRECTORY) {
  const selection = await readJson(path.join(dataDirectory, "selected-media.json"));

  if (!selection) {
    throw new Error(
      "No selected-media.json found. Run the media pipeline or allow the campaign to select media.",
    );
  }

  return selection;
}

export function assertRenderable(selection) {
  const count = Array.isArray(selection.assets) ? selection.assets.length : 0;

  if (count < MINIMUM_RENDER_CLIPS) {
    throw new Error(
      `Selection produced ${count} clip(s); the renderer needs at least ${MINIMUM_RENDER_CLIPS}. ` +
        "Run the media pipeline to acquire more footage, then rerun the campaign.",
    );
  }

  return count;
}

/** Compact, provenance-preserving view of the selected media for the package. */
export function summariseSelection(selection) {
  return {
    generatedAt: selection.generatedAt ?? null,
    category: selection.category ?? null,
    selectionCount: selection.selectionCount ?? selection.assets?.length ?? 0,
    eligibleCount: selection.eligibleCount ?? null,
    provenanceExclusions: selection.provenanceExclusions ?? [],
    selectionPolicy: selection.selectionPolicy ?? null,
    assets: (selection.assets ?? []).map((asset) => ({
      filename: asset.filename,
      relativePath: asset.relativePath,
      durationSeconds: asset.durationSeconds,
      width: asset.width,
      height: asset.height,
      selectionScore: asset.selectionScore,
      motionStability: asset.motionStability,
      source: asset.source,
      creator: asset.creator,
      creatorUrl: asset.creatorUrl,
      sourceUrl: asset.sourceUrl,
      licenseFamily: asset.licenseFamily,
      licenseSource: asset.licenseSource,
      licenseStatus: asset.licenseStatus,
      rightsReview: asset.rightsReview,
      commercialUse: asset.commercialUse,
      modelReleaseStatus: asset.modelReleaseStatus,
      propertyReleaseStatus: asset.propertyReleaseStatus,
      trademarkReviewStatus: asset.trademarkReviewStatus,
      attributionRequired: asset.attributionRequired,
      attributionText: asset.attributionText,
      approvedForPublishing: false,
    })),
  };
}
