import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * Writes a complete file beside its destination, flushes it, then renames it
 * over the destination. A reader therefore sees either the old complete file
 * or the new complete file, never a partial write. On Windows, rename can
 * briefly fail if an indexer or antivirus holds the old file; retry a few
 * times before surfacing the failure.
 */
export async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const body = `${JSON.stringify(value, null, 2)}\n`;

  try {
    await writeFile(temporary, body, { encoding: "utf8", flush: true });
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(temporary, file);
        return;
      } catch (error) {
        lastError = error;
        if (!["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    throw lastError;
  } finally {
    // A failed rename leaves the temporary file behind; remove it quietly.
    await unlink(temporary).catch(() => {});
  }
}

export async function readText(file, fallback = null) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return fallback;
  }
}

export async function safeStat(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

/**
 * Resolves a package-relative artifact path and refuses anything that escapes
 * the package directory. Symlinks are not followed for directory traversal.
 */
export function resolveInside(directory, relativePath) {
  const requested = String(relativePath ?? "").replace(/\\/g, "/");
  if (!requested || requested.startsWith("/") || requested.includes("\0")) return null;

  const absolute = path.resolve(directory, requested);
  const base = path.resolve(directory);
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;

  if (absolute !== base && !absolute.startsWith(prefix)) return null;
  return absolute;
}

export function isoNow(now = new Date()) {
  return now.toISOString();
}
