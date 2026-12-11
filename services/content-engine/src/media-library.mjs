/**
 * Persistent media library.
 *
 * GitHub runners are ephemeral: anything downloaded during a run disappears
 * with the runner. This module keeps a content-addressed copy of every usable
 * clip under `assets/library/` and can restore it into `assets/footage/` before
 * acquisition, so the same Pexels ID is never downloaded twice.
 *
 * Indexing is a merge, not a rebuild: entries for categories that are not part
 * of the current run survive, with their provenance, storedAt and use count.
 * Only entries whose library file is genuinely missing or invalid are pruned.
 *
 * Storage is local by design (no R2, no cloud account, no billing). See
 * `docs/MEDIA-STORAGE.md` for the runner strategy and verified free-tier limits.
 *
 * CLI:
 *   node src/media-library.mjs index
 *   node src/media-library.mjs restore --category skincare
 *   node src/media-library.mjs stats
 *   node src/media-library.mjs prune --keep 60
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const serviceDirectory = path.resolve(scriptDirectory, "..");

export const PROJECT_ROOT = path.resolve(serviceDirectory, "../..");
export const FOOTAGE_DIR = path.join(PROJECT_ROOT, "assets", "footage");
export const LIBRARY_DIR = path.join(PROJECT_ROOT, "assets", "library");
export const INDEX_FILE = path.join(LIBRARY_DIR, "index.json");
export const METADATA_FILE = path.join(FOOTAGE_DIR, "asset-metadata.json");

export const LIBRARY_SCHEMA_VERSION = 1;

export function safeName(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 120);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`Could not read ${file}: ${error.message}`);
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", "utf8");
  await rename(temporary, file);
}

async function hashFile(filePath) {
  const buffer = await readFile(filePath);
  return createHash("sha256").update(buffer).digest("hex");
}

async function walkVideos(directory) {
  const results = [];
  let entries = [];

  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return results;
    throw error;
  }

  for (const entry of entries) {
    const full = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      results.push(...(await walkVideos(full)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".mp4")) {
      results.push(full);
    }
  }

  return results;
}

/** Stable identity for an asset: Pexels id when known, content hash otherwise. */
export function assetKey(entry, contentHash) {
  if (entry?.pexelsVideoId) return `pexels:${entry.pexelsVideoId}`;
  return `sha256:${contentHash.slice(0, 32)}`;
}

export function createEmptyIndex() {
  return {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    entries: {},
  };
}

/**
 * Structural validation for the persisted index. A newer schema is treated as
 * invalid so an older checkout never rewrites a newer index into an older
 * shape; the files themselves are left untouched.
 */
export function validateLibraryIndex(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { valid: false, reason: "index is not an object" };
  }

  if (!Number.isInteger(value.schemaVersion) || value.schemaVersion < 1) {
    return { valid: false, reason: "missing or invalid schemaVersion" };
  }

  if (value.schemaVersion > LIBRARY_SCHEMA_VERSION) {
    return {
      valid: false,
      unsupported: true,
      reason: `schemaVersion ${value.schemaVersion} is newer than supported ${LIBRARY_SCHEMA_VERSION}`,
    };
  }

  if (!value.entries || typeof value.entries !== "object" || Array.isArray(value.entries)) {
    return { valid: false, reason: "entries is not an object" };
  }

  for (const [key, entry] of Object.entries(value.entries)) {
    if (!entry || typeof entry !== "object") {
      return { valid: false, reason: `entry ${key} is not an object` };
    }

    if (typeof entry.relativePath !== "string" || entry.relativePath === "") {
      return { valid: false, reason: `entry ${key} has no relativePath` };
    }

    if (typeof entry.filename !== "string" || typeof entry.category !== "string") {
      return { valid: false, reason: `entry ${key} is missing filename/category` };
    }

    if (typeof entry.contentHash !== "string" || entry.contentHash.length < 16) {
      return { valid: false, reason: `entry ${key} has no content hash` };
    }
  }

  return { valid: true };
}

/**
 * Reads the index with safe recovery. Invalid JSON/structure yields an empty
 * index and a reason; library files are never deleted during recovery.
 *
 * A newer unsupported schema is not treated as recoverable corruption: it is
 * reported with `unsupported: true` so writers can leave the file untouched.
 */
export async function readIndexSafe({ indexFile = INDEX_FILE } = {}) {
  let raw;

  try {
    raw = await readJson(indexFile, null);
  } catch (error) {
    return {
      index: createEmptyIndex(),
      recovered: true,
      unsupported: false,
      reason: error.message,
    };
  }

  if (raw === null) {
    return {
      index: createEmptyIndex(),
      recovered: false,
      unsupported: false,
      reason: "no index yet",
    };
  }

  const validation = validateLibraryIndex(raw);

  if (validation.unsupported) {
    return {
      index: createEmptyIndex(),
      recovered: false,
      unsupported: true,
      reason: validation.reason,
    };
  }

  if (!validation.valid) {
    return {
      index: createEmptyIndex(),
      recovered: true,
      unsupported: false,
      reason: validation.reason,
    };
  }

  return { index: raw, recovered: false, unsupported: false, reason: null };
}

/**
 * Adds one footage file to the library without duplicating bytes.
 * Returns { added, skipped, key } for reporting.
 */
export async function ingestFile({
  file,
  metadata,
  index,
  libraryDir = LIBRARY_DIR,
  projectRoot = PROJECT_ROOT,
}) {
  const info = await stat(file);
  const contentHash = await hashFile(file);
  const key = assetKey(metadata, contentHash);
  const existing = index.entries[key];

  if (existing && existing.bytes === info.size && existing.contentHash === contentHash) {
    existing.lastSeenAt = new Date().toISOString();
    return { added: false, skipped: true, key };
  }

  const category = safeName(metadata?.category || "unclassified");
  const filename = safeName(path.basename(file));
  const destination = path.join(libraryDir, category, filename);

  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(file, destination);

  index.entries[key] = {
    key,
    filename,
    category,
    relativePath: path.relative(projectRoot, destination).replace(/\\/g, "/"),
    bytes: info.size,
    contentHash,
    // First-seen dates and use counts are provenance, not bookkeeping to reset.
    storedAt: existing?.storedAt ?? new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    uses: (existing?.uses ?? 0) + 1,
    metadata: metadata ?? existing?.metadata ?? null,
  };

  return { added: true, skipped: false, key };
}

/**
 * Restores every library clip for a category into assets/footage/<category>/.
 * Hashes are verified before a file is trusted or copied. Metadata is merged
 * even when the footage file was already present.
 */
export async function restoreCategory(
  category,
  {
    index,
    footageDir = FOOTAGE_DIR,
    libraryDir = LIBRARY_DIR,
    metadataFile = METADATA_FILE,
    projectRoot = PROJECT_ROOT,
  } = {},
) {
  const library = index ?? (await readIndexSafe()).index;
  const safeCategory = safeName(category);
  const destinationDirectory = path.join(footageDir, safeCategory);
  const restored = [];
  const invalid = [];
  const available = [];

  await mkdir(destinationDirectory, { recursive: true });

  for (const entry of Object.values(library.entries)) {
    if (entry.category !== safeCategory) continue;

    const source = path.resolve(projectRoot, entry.relativePath);

    if (!source.startsWith(`${libraryDir}${path.sep}`)) {
      invalid.push({ filename: entry.filename, reason: "path outside the library" });
      continue;
    }

    if (!(await exists(source))) {
      invalid.push({ filename: entry.filename, reason: "library file missing" });
      continue;
    }

    const actualHash = await hashFile(source);

    if (actualHash !== entry.contentHash) {
      invalid.push({ filename: entry.filename, reason: "content hash mismatch" });
      continue;
    }

    const destination = path.join(destinationDirectory, entry.filename);

    if (await exists(destination)) {
      available.push(entry);
      continue;
    }

    await copyFile(source, destination);
    restored.push(entry.filename);
    available.push(entry);
  }

  if (available.length > 0) {
    const metadata = await readJson(metadataFile, {
      schemaVersion: 1,
      assets: [],
    });

    const known = new Set(
      metadata.assets.map((asset) => String(asset.pexelsVideoId ?? asset.filename)),
    );
    let merged = 0;

    for (const entry of available) {
      if (!entry.metadata) continue;

      const id = String(entry.metadata.pexelsVideoId ?? entry.metadata.filename);

      if (known.has(id)) continue;

      metadata.assets.push(entry.metadata);
      known.add(id);
      merged += 1;
    }

    if (merged > 0) await writeJsonAtomic(metadataFile, metadata);
  }

  return { restored, invalid, category: safeCategory };
}

/**
 * Merges the current footage directory into the existing index.
 *
 * Entries for other categories are preserved. Entries whose library file is
 * missing or outside the library are pruned. Repeated runs are idempotent:
 * unchanged clips are skipped and keep storedAt/uses.
 */
export async function indexLibrary({
  footageDir = FOOTAGE_DIR,
  libraryDir = LIBRARY_DIR,
  indexFile = INDEX_FILE,
  metadataFile = METADATA_FILE,
  projectRoot = PROJECT_ROOT,
} = {}) {
  const {
    index: existing,
    recovered,
    unsupported,
    reason,
  } = await readIndexSafe({ indexFile });

  if (unsupported) {
    return {
      added: 0,
      skipped: 0,
      total: 0,
      index: null,
      pruned: [],
      recovered: false,
      unsupported: true,
      skippedWrite: true,
      recoveryReason: reason,
    };
  }

  const index = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    entries: { ...existing.entries },
  };
  const metadata = await readJson(metadataFile, { assets: [] });
  const byFilename = new Map(
    metadata.assets
      .filter((asset) => typeof asset.filename === "string")
      .map((asset) => [asset.filename, asset]),
  );

  const files = await walkVideos(footageDir);
  const seenKeys = new Set();
  let added = 0;
  let skipped = 0;

  for (const file of files) {
    const result = await ingestFile({
      file,
      metadata: byFilename.get(path.basename(file)) ?? null,
      index,
      libraryDir,
      projectRoot,
    });

    seenKeys.add(result.key);
    if (result.added) added += 1;
    else skipped += 1;
  }

  const pruned = [];

  for (const [key, entry] of Object.entries(index.entries)) {
    if (seenKeys.has(key)) continue;

    const file = path.resolve(projectRoot, entry.relativePath);
    const insideLibrary = file.startsWith(`${libraryDir}${path.sep}`);

    if (!insideLibrary || !(await exists(file))) {
      delete index.entries[key];
      pruned.push({ filename: entry.filename, reason: insideLibrary ? "file missing" : "path outside library" });
    }
  }

  await writeJsonAtomic(indexFile, index);

  return {
    added,
    skipped,
    total: files.length,
    index,
    pruned,
    recovered,
    unsupported: false,
    skippedWrite: false,
    recoveryReason: reason,
  };
}

export function libraryStats(index) {
  const entries = Object.values(index.entries ?? {});
  const bytes = entries.reduce((total, entry) => total + (entry.bytes ?? 0), 0);
  const byCategory = {};

  for (const entry of entries) {
    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
  }

  return { count: entries.length, bytes, byCategory };
}

/** Removes the least recently used entries, keeping the library bounded. */
export async function pruneLibrary({
  keep,
  index,
  libraryDir = LIBRARY_DIR,
  indexFile = INDEX_FILE,
  projectRoot = PROJECT_ROOT,
} = {}) {
  const library = index ?? (await readIndexSafe({ indexFile })).index;
  const entries = Object.values(library.entries).sort(
    (a, b) => new Date(a.lastSeenAt) - new Date(b.lastSeenAt),
  );

  const removeCount = Math.max(0, entries.length - keep);
  const removed = [];

  for (const entry of entries.slice(0, removeCount)) {
    const file = path.resolve(projectRoot, entry.relativePath);

    if (file.startsWith(`${libraryDir}${path.sep}`)) {
      await unlink(file).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }

    delete library.entries[entry.key];
    removed.push(entry.filename);
  }

  await writeJsonAtomic(indexFile, library);

  return { removed, remaining: Object.keys(library.entries).length };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);

  if (command === "index") {
    const result = await indexLibrary();
    console.log("\nSOCIAL AI STUDIO - MEDIA LIBRARY INDEX");
    console.log("-------------------------------------");
    if (result.unsupported) {
      console.warn(
        `Index not updated: ${result.recoveryReason}. The existing index and library files were left untouched.`,
      );
      return;
    }
    const stats = libraryStats(result.index);
    if (result.recovered) {
      console.warn(`Index recovered from invalid state: ${result.recoveryReason}`);
    }
    console.log(`Scanned: ${result.total} footage file(s)`);
    console.log(`Added: ${result.added}`);
    console.log(`Already indexed: ${result.skipped}`);
    console.log(`Pruned invalid/missing: ${result.pruned.length}`);
    console.log(`Library: ${stats.count} clip(s), ${(stats.bytes / 1024 / 1024).toFixed(1)} MB`);
    console.log(`Index: ${INDEX_FILE}`);
    return;
  }

  if (command === "restore") {
    const categoryIndex = rest.indexOf("--category");
    const category = categoryIndex >= 0 ? rest[categoryIndex + 1] : null;

    if (!category) {
      throw new Error("Usage: node src/media-library.mjs restore --category skincare");
    }

    const { index, recovered, reason } = await readIndexSafe();

    if (recovered) {
      console.warn(`Index recovered from invalid state: ${reason}`);
    }

    const result = await restoreCategory(category, { index });
    console.log("\nSOCIAL AI STUDIO - MEDIA LIBRARY RESTORE");
    console.log("---------------------------------------");
    console.log(`Category: ${result.category}`);
    console.log(`Restored: ${result.restored.length}`);
    for (const filename of result.restored) console.log(`  ${filename}`);

    if (result.invalid.length > 0) {
      console.warn(`Skipped invalid entries: ${result.invalid.length}`);
      for (const entry of result.invalid) {
        console.warn(`  ${entry.filename}: ${entry.reason}`);
      }
    }
    return;
  }

  if (command === "stats") {
    const { index, recovered, reason } = await readIndexSafe();
    if (recovered) console.warn(`Index recovered from invalid state: ${reason}`);
    const stats = libraryStats(index);
    console.log(`Clips: ${stats.count}`);
    console.log(`Size: ${(stats.bytes / 1024 / 1024).toFixed(1)} MB`);
    for (const [category, count] of Object.entries(stats.byCategory)) {
      console.log(`  ${category}: ${count}`);
    }
    return;
  }

  if (command === "prune") {
    const keepIndex = rest.indexOf("--keep");
    const keep = Number(keepIndex >= 0 ? rest[keepIndex + 1] : 60);

    if (!Number.isInteger(keep) || keep < 1) {
      throw new Error("--keep must be a positive integer.");
    }

    const result = await pruneLibrary({ keep });
    console.log(`Removed: ${result.removed.length}`);
    console.log(`Remaining: ${result.remaining}`);
    return;
  }

  console.log(
    [
      "Usage: node src/media-library.mjs <command>",
      "",
      "  index                      Merge assets/footage into the persistent library",
      "  restore --category <name>  Copy library clips back for this run",
      "  stats                      Show stored clips and size",
      "  prune --keep <n>           Remove least recently used clips",
    ].join("\n"),
  );
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`\nMEDIA LIBRARY FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}
