/**
 * Filesystem helpers with Windows-safe behaviour.
 *
 * The transactional campaign commit renames directories on the same volume.
 * Windows can transiently reject those renames while a virus scanner, shell or
 * renderer handle is still open, so renames are retried on the known
 * transient error codes.
 */

import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const RETRYABLE_RENAME_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when `file` exists (any type). */
export async function pathExists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** Size in bytes, or null when the path does not exist. */
export async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return null;
  }
}

/**
 * Renames a file or directory, retrying transient Windows failures.
 * Never falls back to copy+delete: a true cross-device rename must fail loudly
 * because staging is required to live on the same filesystem as the package.
 */
export async function renameWithRetry(from, to, { attempts = 12, delayMs = 75 } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_RENAME_CODES.has(error.code)) throw error;
      await delay(delayMs * (attempt + 1));
    }
  }

  throw new Error(
    `Could not rename ${from} -> ${to} after ${attempts} attempts: ${lastError?.message}`,
  );
}

/**
 * Writes a file atomically: a unique temporary sibling is written and then
 * renamed over the target. A crash leaves the previous file intact instead of
 * a truncated artifact.
 */
export async function writeFileAtomic(file, content, { encoding = "utf8" } = {}) {
  await mkdir(path.dirname(file), { recursive: true });

  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`,
  );

  try {
    await writeFile(temporary, content, { encoding });
    await renameWithRetry(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeJsonAtomic(file, value) {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Removes a directory tree, ignoring a missing path. */
export async function removeTree(directory) {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
