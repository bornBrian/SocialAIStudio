#!/usr/bin/env node
/**
 * Historical freshness migration (Phase 7.0).
 *
 * Builds a higher-confidence history without inventing campaign IDs, formats,
 * outcomes or asset metadata:
 *
 * - successful campaign manifests are imported at their exact generatedAt;
 * - repeated campaign IDs keep only the latest successful run in active history;
 *   older runs stay in `supersededRuns` as evidence;
 * - selection-history entries become a separate `selectionOnly` evidence set,
 *   marked low confidence and `renderOutcome: "unknown"`;
 * - the five original usage entries are preserved byte-for-byte;
 * - signatures are reconstructed with the documented Phase 6.1 formula only
 *   when creator, dimensions and duration are known.
 *
 * The migration is idempotent by campaign id + timestamp and by
 * selection timestamp. The CLI backs up the current usage file before writing.
 */

import path from "node:path";
import { copyFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const DEFAULT_USAGE = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "creative-usage.json");
const DEFAULT_SELECTION_HISTORY = path.join(PROJECT_ROOT, "services", "content-engine", "data", "selection-history.json");
const DEFAULT_CATALOG = path.join(PROJECT_ROOT, "services", "content-engine", "data", "media-catalog.json");
const DEFAULT_MANIFEST_ROOT = path.join(PROJECT_ROOT, "exports");
const DEFAULT_REPORT = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "freshness-migration-report.json");
const DEFAULT_BACKUP_DIR = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "backups");

export const MIGRATION_SCHEMA_VERSION = 1;

export function derivedShotSignature(asset) {
  const creator = typeof asset?.creator === "string" && asset.creator.trim()
    ? asset.creator.toLowerCase()
    : null;
  const width = Number(asset?.width);
  const height = Number(asset?.height);
  const duration = Number(asset?.durationSeconds);

  if (!creator || !Number.isFinite(width) || !Number.isFinite(height) ||
      !Number.isFinite(duration) || duration <= 0) {
    return null;
  }

  return `${creator}:${width}x${height}:${Math.round(duration / 5)}`;
}

function evidenceAsset(asset, catalogueByFilename) {
  const filename = typeof asset?.filename === "string" ? asset.filename : null;
  if (!filename) return null;
  const catalogued = catalogueByFilename.get(filename) ?? null;
  const creator = asset.creator ?? catalogued?.creator ?? null;
  const sourceUrl = asset.sourceUrl ?? catalogued?.sourceUrl ?? null;
  const width = asset.width ?? catalogued?.width ?? null;
  const height = asset.height ?? catalogued?.height ?? null;
  const durationSeconds = asset.durationSeconds ?? catalogued?.durationSeconds ?? null;
  const signature = asset.shotSignature ?? derivedShotSignature({
    creator, width, height, durationSeconds,
  });
  const wasReconstructed = asset.reconstructedSignature === true ||
    (!asset.shotSignature && Boolean(signature));

  return {
    filename,
    creator,
    shotSignature: signature,
    sourceUrl,
    reconstructedSignature: wasReconstructed,
    signatureBasis: asset.reconstructedSignature === true
      ? asset.signatureBasis ?? "reconstructed from creator + dimensions + rounded duration/5"
      : asset.shotSignature
        ? "recorded in source"
        : wasReconstructed
          ? "reconstructed from creator + dimensions + rounded duration/5"
          : "unavailable: incomplete metadata",
  };
}

function manifestAt(manifest) {
  const at = manifest?.generatedAt;
  return typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null;
}

function isSuccessful(manifest) {
  const render = manifest?.render;
  const hasRender = Boolean(render && (render.videoFile || render.videoName));
  const assets = manifest?.media?.selection?.assets;
  return hasRender && Array.isArray(assets) && assets.length > 0;
}

function manifestEvidence({ file, manifest, root }) {
  const at = manifestAt(manifest);
  if (!at || !isSuccessful(manifest)) return null;
  const assets = manifest.media.selection.assets
    .map((asset) => evidenceAsset(asset, new Map()))
    .filter(Boolean);

  if (assets.length === 0) return null;

  return {
    campaignId: manifest.campaignId ?? null,
    format: manifest.creative?.format?.id ?? null,
    at,
    assets,
    sourceManifest: path.relative(root, file).split(path.sep).join("/"),
    evidence: "successful-manifest",
  };
}

function mergeAssetEvidence(asset, catalogued) {
  if (!catalogued) return asset;
  return evidenceAsset({ ...asset, ...catalogued, filename: asset.filename }, new Map());
}

export function buildHistoricalMigration({
  usage = {},
  manifests = [],
  selectionHistory = {},
  catalogue = {},
  now = new Date(),
  projectRoot = PROJECT_ROOT,
} = {}) {
  const originalEntries = Array.isArray(usage.migration?.originalEntries)
    ? structuredClone(usage.migration.originalEntries)
    : structuredClone(Array.isArray(usage.entries) ? usage.entries : []);
  const originalKeys = new Set(originalEntries.map((entry) => `${entry.campaignId}|${entry.at}`));
  const originalCampaignIds = new Set(originalEntries.map((entry) => entry.campaignId));

  const catalogueByFilename = new Map(
    (catalogue.assets ?? []).map((asset) => [asset.filename, asset]),
  );

  const successful = [];
  const seenManifests = new Set();

  for (const item of manifests) {
    const file = typeof item === "string" ? item : item.file;
    const manifest = typeof item === "string" ? null : item.manifest;
    if (!file || !manifest) continue;

    const key = `${manifest.campaignId}|${manifestAt(manifest)}`;
    if (seenManifests.has(key)) continue;
    seenManifests.add(key);

    const evidence = manifestEvidence({ file, manifest, root: projectRoot });
    if (!evidence) continue;
    evidence.assets = evidence.assets.map((asset) => mergeAssetEvidence(asset, catalogueByFilename.get(asset.filename)));
    successful.push(evidence);
  }

  successful.sort((left, right) => Date.parse(left.at) - Date.parse(right.at) ||
    left.sourceManifest.localeCompare(right.sourceManifest));

  const latestByCampaign = new Map();
  const supersededRuns = [];

  for (const run of successful) {
    if (!run.campaignId) continue;
    const previous = latestByCampaign.get(run.campaignId);

    if (!previous) {
      latestByCampaign.set(run.campaignId, run);
      continue;
    }

    const older = Date.parse(run.at) < Date.parse(previous.at) ? run : previous;
    const newer = older === run ? previous : run;
    latestByCampaign.set(run.campaignId, newer);
    supersededRuns.push({
      ...older,
      supersededByCampaignId: newer.campaignId,
      supersededByAt: newer.at,
      reason: "repeated campaign id; latest successful run retained in active history",
    });
  }

  const activeEntries = structuredClone(
    Array.isArray(usage.entries) && usage.entries.length > 0
      ? usage.entries
      : originalEntries,
  );
  const activeKeys = new Set(activeEntries.map((entry) => `${entry.campaignId}|${entry.at}`));
  const imported = [];

  for (const run of latestByCampaign.values()) {
    if (!run.campaignId) continue;

    if (originalCampaignIds.has(run.campaignId)) continue;
    const key = `${run.campaignId}|${run.at}`;
    if (originalKeys.has(key) || activeKeys.has(key)) continue;

    const entry = {
      schemaVersion: 1,
      campaignId: run.campaignId,
      format: run.format,
      at: run.at,
      assets: run.assets.map((asset) => ({
        filename: asset.filename,
        creator: asset.creator,
        shotSignature: asset.shotSignature,
        sourceUrl: asset.sourceUrl,
      })),
      evidence: "successful-manifest",
      confidence: "high",
      sourceManifest: run.sourceManifest,
      signatureNote: run.assets.some((asset) => asset.reconstructedSignature)
        ? "One or more signatures were reconstructed deterministically from manifest metadata; they are not historical measurements."
        : null,
    };

    activeEntries.push(entry);
    activeKeys.add(key);
    imported.push(entry);
  }

  activeEntries.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));

  const selectionOnly = structuredClone(
    Array.isArray(usage.migration?.selectionOnly) ? usage.migration.selectionOnly : [],
  );
  const seenSelection = new Set(selectionOnly.map((entry) => entry.generatedAt));

  for (const selection of selectionHistory.selections ?? []) {
    const generatedAt = selection.generatedAt;
    if (typeof generatedAt !== "string" || !Number.isFinite(Date.parse(generatedAt))) continue;
    if (seenSelection.has(generatedAt)) continue;
    seenSelection.add(generatedAt);

    const assets = (selection.files ?? [])
      .map((filename) => {
        const catalogued = catalogueByFilename.get(filename);
        return catalogued
          ? evidenceAsset({ filename, ...catalogued }, catalogueByFilename)
          : {
              filename,
              creator: null,
              shotSignature: null,
              sourceUrl: null,
              reconstructedSignature: false,
              signatureBasis: "unavailable: clip is absent from media catalogue",
            };
      })
      .filter(Boolean);

    const reconstructed = assets.filter((asset) => asset.reconstructedSignature);

    selectionOnly.push({
      evidence: "selection-only",
      confidence: "low",
      renderOutcome: "unknown",
      campaignId: null,
      format: null,
      generatedAt,
      category: selection.category ?? null,
      assets: assets.map((asset) => ({
        filename: asset.filename,
        creator: asset.creator,
        shotSignature: asset.shotSignature,
        sourceUrl: asset.sourceUrl,
      })),
      note:
        "This selection run has no successful campaign manifest. It is evidence of casting interest only, not proof of a render or publication.",
      signatureNote: reconstructed.length > 0
        ? `${reconstructed.length} signature(s) reconstructed deterministically from the media catalogue; not historical measurements.`
        : null,
    });
  }

  selectionOnly.sort((left, right) => Date.parse(left.generatedAt) - Date.parse(right.generatedAt));

  const migratedAt = usage.migration?.migratedAt ?? now.toISOString();
  const beforeCount = Array.isArray(usage.entries) ? usage.entries.length : 0;

  const result = {
    schemaVersion: 1,
    entries: activeEntries,
    migration: {
      schemaVersion: MIGRATION_SCHEMA_VERSION,
      migratedAt,
      method:
        "Successful campaign manifests imported at their exact generatedAt; repeated campaign IDs deduplicated to the latest successful run; selection-only history kept separate; original entries preserved.",
      originalEntries,
      supersededRuns,
      selectionOnly,
      counts: {
        before: beforeCount,
        original: originalEntries.length,
        imported: imported.length,
        activeAfter: activeEntries.length,
        supersededRuns: supersededRuns.length,
        selectionOnly: selectionOnly.length,
        duplicateCampaignIds: supersededRuns.length,
      },
      signatureLogic:
        "creator.toLowerCase() + ':' + width + 'x' + height + ':' + Math.round(durationSeconds / 5). Applied only when all inputs exist; recorded as reconstructed, never as a historical measurement.",
      cooldownNote:
        "The existing 14-day cooldown remains configurable; this migration does not shorten it.",
      confidencePolicy:
        "Successful manifests and the preserved Phase 6.1 entries are high confidence. Selection-only records are low confidence and cannot by themselves make a clip look fresh.",
    },
    idempotency: {
      checkedAt: now.toISOString(),
      key: "campaignId + exact timestamp; selection-only records by generatedAt",
    },
  };

  return result;
}

async function walkManifests(directory) {
  const results = [];

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return results;
    throw error;
  }

  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) results.push(...(await walkManifests(full)));
    else if (entry.isFile() && entry.name === "campaign-manifest.json") results.push(full);
  }

  return results;
}

export async function loadHistoricalInputs({
  manifestRoot = DEFAULT_MANIFEST_ROOT,
  selectionHistoryFile = DEFAULT_SELECTION_HISTORY,
  catalogueFile = DEFAULT_CATALOG,
  usageFile = DEFAULT_USAGE,
} = {}) {
  const manifestFiles = await walkManifests(manifestRoot);
  const manifests = [];

  for (const file of manifestFiles) {
    try {
      manifests.push({ file, manifest: JSON.parse(await readFile(file, "utf8")) });
    } catch (error) {
      throw new Error(`Could not read campaign manifest ${file}: ${error.message}`);
    }
  }

  const readJson = async (file, label) => {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return label === "usage" ? { schemaVersion: 1, entries: [] } : {};
      throw new Error(`Could not read ${label} ${file}: ${error.message}`);
    }
  };

  return {
    usage: await readJson(usageFile, "usage"),
    manifests,
    selectionHistory: await readJson(selectionHistoryFile, "selection history"),
    catalogue: await readJson(catalogueFile, "media catalogue"),
    usageFile,
  };
}

function compareEntrySet(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function verifyIdempotency({ migrated, inputs, now = new Date(), projectRoot = PROJECT_ROOT }) {
  const second = buildHistoricalMigration({
    usage: migrated,
    manifests: inputs.manifests,
    selectionHistory: inputs.selectionHistory,
    catalogue: inputs.catalogue,
    now,
    projectRoot,
  });

  return {
    ok: compareEntrySet(migrated.entries, second.entries) &&
      compareEntrySet(migrated.migration.selectionOnly, second.migration.selectionOnly) &&
      compareEntrySet(migrated.migration.supersededRuns, second.migration.supersededRuns),
    note: "A second build over the migrated file must produce the same active entries, superseded runs and selection-only evidence.",
  };
}

function parseCli() {
  const { values } = parseArgs({
    options: {
      usage: { type: "string" },
      "manifest-root": { type: "string" },
      "selection-history": { type: "string" },
      catalogue: { type: "string" },
      report: { type: "string" },
      "backup-dir": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      now: { type: "string" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });

  return values;
}

function usage() {
  return [
    "Usage: node src/freshness-migrate.mjs [--dry-run] [--usage <path>]",
    "  [--manifest-root <dir>] [--selection-history <path>] [--catalogue <path>]",
    "  [--report <path>] [--backup-dir <dir>] [--now <ISO timestamp>]",
  ].join("\n");
}

async function main() {
  const cli = parseCli();
  if (cli.help) {
    console.log(usage());
    return;
  }

  const usageFile = cli.usage ? path.resolve(cli.usage) : DEFAULT_USAGE;
  const reportFile = cli.report ? path.resolve(cli.report) : DEFAULT_REPORT;
  const backupDir = cli["backup-dir"] ? path.resolve(cli["backup-dir"]) : DEFAULT_BACKUP_DIR;
  const now = cli.now ? new Date(cli.now) : new Date();

  if (Number.isNaN(now.getTime())) throw new Error(`Invalid --now timestamp: ${cli.now}`);

  const inputs = await loadHistoricalInputs({
    usageFile,
    manifestRoot: cli["manifest-root"] ? path.resolve(cli["manifest-root"]) : DEFAULT_MANIFEST_ROOT,
    selectionHistoryFile: cli["selection-history"]
      ? path.resolve(cli["selection-history"])
      : DEFAULT_SELECTION_HISTORY,
    catalogueFile: cli.catalogue ? path.resolve(cli.catalogue) : DEFAULT_CATALOG,
  });

  const migrated = buildHistoricalMigration({
    usage: inputs.usage,
    manifests: inputs.manifests,
    selectionHistory: inputs.selectionHistory,
    catalogue: inputs.catalogue,
    now,
  });
  const idempotency = verifyIdempotency({ migrated, inputs, now, projectRoot: PROJECT_ROOT });

  const report = {
    schemaVersion: 1,
    kind: "social-ai-studio/freshness-migration-report",
    generatedAt: now.toISOString(),
    mode: cli["dry-run"] ? "dry-run" : "apply",
    usageFile: path.relative(PROJECT_ROOT, usageFile).split(path.sep).join("/"),
    before: migrated.migration.counts.before,
    after: migrated.migration.counts.activeAfter,
    originalEntriesPreserved: migrated.migration.counts.original,
    importedEntries: migrated.migration.counts.imported,
    supersededRuns: migrated.migration.supersededRuns.map((run) => ({
      campaignId: run.campaignId,
      at: run.at,
      sourceManifest: run.sourceManifest,
      supersededByAt: run.supersededByAt,
    })),
    selectionOnly: migrated.migration.selectionOnly.map((run) => ({
      generatedAt: run.generatedAt,
      category: run.category,
      files: run.assets.map((asset) => asset.filename),
      confidence: run.confidence,
      renderOutcome: run.renderOutcome,
    })),
    signatureLogic: migrated.migration.signatureLogic,
    confidencePolicy: migrated.migration.confidencePolicy,
    idempotent: idempotency,
    backUp: null,
  };

  if (!cli["dry-run"]) {
    await mkdir(backupDir, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const backupFile = path.join(backupDir, `creative-usage.backup-${stamp}.json`);
    await copyFile(usageFile, backupFile);
    const original = await readFile(usageFile, "utf8");
    const copied = await readFile(backupFile, "utf8");
    if (original !== copied) throw new Error("Usage backup verification failed; refusing to write.");
    report.backUp = path.relative(PROJECT_ROOT, backupFile).split(path.sep).join("/");

    const temporary = `${usageFile}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temporary, `${JSON.stringify(migrated, null, 2)}\n`, "utf8");
    await rename(temporary, usageFile);

    const temporaryReport = `${reportFile}.tmp-${process.pid}-${Date.now()}`;
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(temporaryReport, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await rename(temporaryReport, reportFile);
  }

  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`Freshness migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}
