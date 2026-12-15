/**
 * Local operational backup and restore.
 *
 * A backup contains the dashboard state that cannot be regenerated: job
 * records, local reviews, analytics, publication records, saved briefs,
 * intelligence workspaces and the documents inside each campaign package.
 * Rendered video and audio are indexed by path and size. They are copied only
 * when the operator asks for media with `includeMedia`.
 *
 * A backup is assembled in a temporary directory and renamed into place after
 * every file and checksum exists. Restore validates the whole backup, creates
 * a pre-restore safety backup, and then:
 *
 *  - replaces a state file only when the backup file is not older than the
 *    live file, unless `force` is set;
 *  - adds only files that are missing; it never overwrites a brief, an
 *    intelligence workspace or a campaign package.
 *
 * The credential vault, `.env` files and other projects are never included.
 */
import path from "node:path";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";

import { writeJsonAtomic } from "./fs-utils.mjs";

const BACKUP_SCHEMA = 1;
const BACKUP_DIRECTORY = "backups";
const NAME_PATTERN = /^\d{8}T\d{9}Z-[a-f0-9]{6}$/;
const RESTORABLE_JSON = new Set(["jobs.json", "reviews.json", "analytics.json", "publications.json"]);
const BACKUP_JSON_FILES = ["jobs.json", "reviews.json", "analytics.json", "publications.json"];
const MAX_STATE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_PACKAGE_DOCUMENT_BYTES = 5 * 1024 * 1024;
const INTELLIGENCE_DIRECTORY = "intelligence";
const PACKAGE_PREFIX = "campaigns";
const DEFAULT_MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024;

const MEDIA_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".wav", ".mp3", ".m4a", ".aac", ".png", ".jpg", ".jpeg", ".webp"]);
const PACKAGE_MARKERS = new Set(["campaign-manifest.json", "brief.json", "campaign-status.json"]);

function backupsRoot(dataDir) {
  return path.join(dataDir, BACKUP_DIRECTORY);
}

function assertBackupName(name) {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    const error = new Error("Invalid backup name.");
    error.status = 400;
    throw error;
  }
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function isMedia(name) {
  return MEDIA_EXTENSIONS.has(path.extname(String(name)).toLowerCase());
}

async function walkFiles(directory, prefix = "") {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(absolute, relative)));
    } else if (entry.isFile()) {
      files.push({ relative, absolute });
    }
  }
  return files;
}

/** Campaign packages are the directories that carry a package marker file. */
async function packageDirectories(outRoot) {
  if (!outRoot) return [];
  let entries;
  try {
    entries = await readdir(outRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    const directory = path.join(outRoot, entry.name);
    let names = [];
    try {
      names = await readdir(directory);
    } catch {
      continue;
    }
    if (names.some((name) => PACKAGE_MARKERS.has(name))) found.push({ name: entry.name, directory });
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found;
}

function generatedName(now = new Date()) {
  return `${now.toISOString().replace(/[-:.]/g, "")}-${createHash("sha1")
    .update(`${now.getTime()}-${process.pid}-${Math.random()}`)
    .digest("hex")
    .slice(0, 6)}`;
}

async function copyStateFile({ source, target, relative, files }) {
  const info = await stat(source).catch(() => null);
  if (!info?.isFile() || info.size > MAX_STATE_FILE_BYTES) return false;
  await copyFile(source, target);
  files.push({
    path: relative,
    bytes: info.size,
    mtimeMs: info.mtimeMs,
    sha256: sha256(await readFile(target)),
  });
  return true;
}

export async function createBackup({
  dataDir,
  outRoot = null,
  label = "manual",
  includeMedia = false,
  now = new Date(),
  maxMediaBytes = DEFAULT_MAX_MEDIA_BYTES,
} = {}) {
  await mkdir(dataDir, { recursive: true });
  const root = backupsRoot(dataDir);
  await mkdir(root, { recursive: true });

  let name = generatedName(now);
  while (await stat(path.join(root, name)).catch(() => null)) {
    name = generatedName(new Date(now.getTime() + 1));
  }

  const temporary = path.join(root, `.${name}.tmp`);
  const final = path.join(root, name);
  await mkdir(temporary, { recursive: true });

  try {
    const files = [];
    const media = { included: includeMedia, files: [], totalBytes: 0 };

    for (const filename of BACKUP_JSON_FILES) {
      await copyStateFile({
        source: path.join(dataDir, filename),
        target: path.join(temporary, filename),
        relative: filename,
        files,
      });
    }

    for (const folder of ["briefs", INTELLIGENCE_DIRECTORY]) {
      const folderRoot = path.join(dataDir, folder);
      for (const file of await walkFiles(folderRoot)) {
        // Intelligence workspaces are JSON only. Media stays out of the backup.
        if (folder === INTELLIGENCE_DIRECTORY && !file.relative.endsWith(".json")) continue;
        const target = path.join(temporary, folder, ...file.relative.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await copyStateFile({
          source: file.absolute,
          target,
          relative: `${folder}/${file.relative}`,
          files,
        });
      }
    }

    // Campaign package documents (JSON, Markdown, logs) are small and essential
    // for provenance. Rendered media is indexed and copied only on request.
    for (const pkg of await packageDirectories(outRoot)) {
      for (const file of await walkFiles(pkg.directory)) {
        const relative = `${PACKAGE_PREFIX}/${pkg.name}/${file.relative}`;
        const info = await stat(file.absolute).catch(() => null);
        if (!info?.isFile()) continue;

        if (isMedia(file.relative)) {
          media.files.push({ path: relative, bytes: info.size, modifiedAt: info.mtimeMs });
          media.totalBytes += info.size;
          if (media.totalBytes > maxMediaBytes) {
            throw new Error(
              `Campaign media is larger than the ${Math.round(maxMediaBytes / (1024 * 1024))} MB backup limit. ` +
                "Raise --max-media-mb or keep media out of the backup.",
            );
          }
          if (!includeMedia) continue;
          const target = path.join(temporary, ...relative.split("/"));
          await mkdir(path.dirname(target), { recursive: true });
          await copyFile(file.absolute, target);
          files.push({ path: relative, bytes: info.size, mtimeMs: info.mtimeMs, sha256: sha256(await readFile(target)) });
          continue;
        }

        if (info.size > MAX_PACKAGE_DOCUMENT_BYTES) continue;
        const target = path.join(temporary, ...relative.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(file.absolute, target);
        files.push({ path: relative, bytes: info.size, mtimeMs: info.mtimeMs, sha256: sha256(await readFile(target)) });
      }
    }

    if (!files.some((file) => file.path === "jobs.json")) {
      throw new Error("No jobs.json exists to back up.");
    }

    const manifest = {
      schemaVersion: BACKUP_SCHEMA,
      name,
      label: String(label ?? "manual").slice(0, 80),
      createdAt: now.toISOString(),
      files,
      media: {
        included: media.included,
        files: media.files,
        totalBytes: media.totalBytes,
      },
      excluded: [
        "credential vault and OAuth tokens",
        "secrets and .env",
        "other projects",
        ...(includeMedia
          ? ["media files above the configured backup limit"]
          : ["rendered media and audio (indexed only; use includeMedia to copy)"]),
      ],
      note: includeMedia
        ? "Operational state, campaign documents and rendered media. The credential vault is excluded."
        : "Operational state and campaign documents. Rendered media is indexed by path and size but not copied.",
    };
    await writeJsonAtomic(path.join(temporary, "backup-manifest.json"), manifest);
    await rename(temporary, final);
    return {
      ...manifest,
      directory: final,
      counts: {
        files: files.length,
        packages: new Set(files.filter((file) => file.path.startsWith(`${PACKAGE_PREFIX}/`)).map((file) => file.path.split("/")[1])).size,
        mediaFiles: media.files.length,
        mediaBytes: media.totalBytes,
      },
    };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function listBackups({ dataDir }) {
  const root = backupsRoot(dataDir);
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const backups = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !NAME_PATTERN.test(entry.name)) continue;
    let manifest = null;
    try {
      manifest = JSON.parse(await readFile(path.join(root, entry.name, "backup-manifest.json"), "utf8"));
    } catch {
      manifest = null;
    }
    backups.push({
      name: entry.name,
      createdAt: manifest?.createdAt ?? null,
      label: manifest?.label ?? "unreadable backup",
      files: Array.isArray(manifest?.files) ? manifest.files.length : 0,
      bytes: Array.isArray(manifest?.files)
        ? manifest.files.reduce((sum, file) => sum + (Number(file.bytes) || 0), 0)
        : 0,
      mediaIncluded: manifest?.media?.included === true,
      mediaFiles: Array.isArray(manifest?.media?.files) ? manifest.media.files.length : 0,
      valid: Boolean(manifest?.schemaVersion === BACKUP_SCHEMA && Array.isArray(manifest?.files)),
    });
  }

  backups.sort((a, b) => String(b.name).localeCompare(String(a.name)));
  return backups;
}

export async function validateBackup({ dataDir, name }) {
  assertBackupName(name);
  const root = path.join(backupsRoot(dataDir), name);
  const errors = [];
  let manifest;

  try {
    manifest = JSON.parse(await readFile(path.join(root, "backup-manifest.json"), "utf8"));
  } catch {
    return { valid: false, name, errors: ["Backup manifest is missing or not valid JSON."], files: [] };
  }

  if (manifest.schemaVersion !== BACKUP_SCHEMA) errors.push("Unsupported backup schema version.");
  if (!Array.isArray(manifest.files)) errors.push("Backup manifest has no file list.");
  if (!Array.isArray(manifest.files) || !manifest.files.some((file) => file.path === "jobs.json")) {
    errors.push("Backup does not contain jobs.json.");
  }

  const seen = new Set();
  for (const file of manifest.files ?? []) {
    if (!file || typeof file.path !== "string") {
      errors.push("Backup contains an invalid file entry.");
      continue;
    }
    if (seen.has(file.path)) errors.push(`Duplicate file entry: ${file.path}`);
    seen.add(file.path);
    if (file.path.startsWith("/") || file.path.split("/").includes("..") || file.path.includes("\\")) {
      errors.push(`Unsafe path in backup: ${file.path}`);
      continue;
    }
    const target = path.resolve(root, ...file.path.split("/"));
    if (!target.startsWith(`${path.resolve(root)}${path.sep}`)) {
      errors.push(`Path escapes backup directory: ${file.path}`);
      continue;
    }
    let info;
    try {
      info = await lstat(target);
    } catch {
      errors.push(`Missing backup file: ${file.path}`);
      continue;
    }
    if (!info.isFile()) {
      errors.push(`Not a regular file: ${file.path}`);
      continue;
    }
    if (Number(file.bytes) !== info.size) errors.push(`Size mismatch: ${file.path}`);
    const digest = sha256(await readFile(target));
    if (file.sha256 !== digest) errors.push(`Checksum mismatch: ${file.path}`);
  }

  for (const file of manifest.files ?? []) {
    if (file.path === "jobs.json" && !errors.some((error) => error.includes("jobs.json"))) {
      try {
        const parsed = JSON.parse(await readFile(path.join(root, "jobs.json"), "utf8"));
        if (!Array.isArray(parsed?.jobs)) errors.push("Backup jobs.json does not contain a jobs array.");
      } catch {
        errors.push("Backup jobs.json is not valid JSON.");
      }
    }
    if (file.path === "reviews.json") {
      try {
        const parsed = JSON.parse(await readFile(path.join(root, "reviews.json"), "utf8"));
        if (!parsed?.reviews || typeof parsed.reviews !== "object") {
          errors.push("Backup reviews.json has no reviews object.");
        }
      } catch {
        errors.push("Backup reviews.json is not valid JSON.");
      }
    }
  }

  // A media-inclusive backup must carry every indexed media file. A
  // documents-only backup lists media but is not expected to copy it.
  const mediaIncluded = manifest.media?.included === true;
  if (mediaIncluded) {
    for (const entry of manifest.media?.files ?? []) {
      if (!seen.has(entry.path)) errors.push(`Indexed media file is missing from the backup: ${entry.path}`);
    }
  }

  return {
    valid: errors.length === 0,
    name,
    errors,
    createdAt: manifest.createdAt ?? null,
    label: manifest.label ?? null,
    files: (manifest.files ?? []).map((file) => file.path),
    mediaIncluded,
    mediaFiles: Array.isArray(manifest.media?.files) ? manifest.media.files.length : 0,
    mediaBytes: Number(manifest.media?.totalBytes) || 0,
  };
}

async function backupFileMeta(root, name) {
  try {
    const manifest = JSON.parse(await readFile(path.join(root, name, "backup-manifest.json"), "utf8"));
    return manifest;
  } catch {
    return null;
  }
}

/**
 * Restore requires an explicit operator confirmation and a pre-restore safety
 * backup. A state file is replaced only when the backup copy is not older than
 * the live copy; newer analytics or publication records are preserved unless
 * the operator passes `force`. Missing briefs, intelligence workspaces and
 * campaign package files are added. Existing ones are never overwritten.
 */
export async function restoreBackup({ dataDir, outRoot = null, name, confirm, force = false, now = new Date() }) {
  assertBackupName(name);
  if (confirm !== name) {
    const error = new Error("Restore confirmation must exactly match the backup name.");
    error.status = 400;
    throw error;
  }

  const validation = await validateBackup({ dataDir, name });
  if (!validation.valid) {
    const error = new Error(`Backup failed validation: ${validation.errors.join(" ")}`);
    error.status = 409;
    error.validation = validation;
    throw error;
  }

  const preRestore = await createBackup({ dataDir, outRoot, label: `pre-restore of ${name}`, now });
  const root = path.join(backupsRoot(dataDir), name);
  const manifest = await backupFileMeta(root, name);
  const entries = new Map((manifest?.files ?? []).map((file) => [file.path, file]));
  const restored = [];
  const skippedExisting = [];
  const skippedNewer = [];
  const restoredMedia = [];

  for (const filename of RESTORABLE_JSON) {
    const source = path.join(root, filename);
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) continue;

    const record = entries.get(filename);
    const backupMtime = Number(record?.mtimeMs) || (info.mtimeMs ?? 0);
    const current = await stat(path.join(dataDir, filename)).catch(() => null);

    // Never silently replace state that was written after the backup. One
    // second of tolerance absorbs file-system timestamp rounding.
    if (!force && current?.isFile() && current.mtimeMs > backupMtime + 1000) {
      skippedNewer.push(filename);
      continue;
    }

    const parsed = JSON.parse(await readFile(source, "utf8"));
    await writeJsonAtomic(path.join(dataDir, filename), parsed);
    restored.push(filename);
  }

  for (const folder of ["briefs", INTELLIGENCE_DIRECTORY]) {
    const folderRoot = path.join(dataDir, folder);
    for (const relative of validation.files.filter((file) => file.startsWith(`${folder}/`))) {
      const suffix = relative.slice(folder.length + 1);
      const target = path.resolve(folderRoot, ...suffix.split("/"));
      if (!target.startsWith(`${path.resolve(folderRoot)}${path.sep}`)) continue;
      if (await stat(target).catch(() => null)) {
        skippedExisting.push(relative);
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(root, ...relative.split("/")), target);
      restored.push(relative);
    }
  }

  let restoredPackages = 0;
  if (outRoot) {
    const outBase = path.resolve(outRoot);
    const packageFiles = validation.files.filter((file) => file.startsWith(`${PACKAGE_PREFIX}/`));
    for (const relative of packageFiles) {
      const target = path.resolve(outBase, ...relative.split("/").slice(1));
      if (!target.startsWith(`${outBase}${path.sep}`)) continue;
      if (await stat(target).catch(() => null)) {
        skippedExisting.push(relative);
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(root, ...relative.split("/")), target);
      restored.push(relative);
      restoredPackages += 1;
      if (isMedia(relative)) restoredMedia.push(relative);
    }
  }

  return {
    name,
    restored,
    skippedExisting,
    skippedNewer,
    skippedBriefs: skippedExisting,
    restoredPackages,
    restoredMedia,
    mediaIncluded: validation.mediaIncluded,
    forced: force === true,
    preRestoreBackup: preRestore.name,
    validation,
    note: skippedNewer.length
      ? `Newer live state was preserved for: ${skippedNewer.join(", ")}. Pass force to replace it.`
      : "All restorable state was applied. Existing files were left untouched.",
  };
}

/**
 * Used by tests to fingerprint a JSON file before and after restore.
 */
export async function fileDigest(file) {
  try {
    return sha256(await readFile(file));
  } catch {
    return null;
  }
}
