/**
 * One dashboard instance per data directory.
 *
 * The HTTP port already prevents two servers on the same port, but it does not
 * prevent two servers on different ports from sharing `jobs.json`. This
 * exclusive lock makes ownership explicit and keeps startup recovery and
 * queue writes single-owner. A lock is only reclaimed when the recorded
 * process is provably gone, or its PID has been reused by a different process.
 */
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";

import { currentProcessStartTimeMs, getProcessStartTimeMs } from "../../../services/orchestrator/src/lock.mjs";
import { isProcessAlive } from "../../../services/orchestrator/src/process-control.mjs";

const LOCK_FILE = "dashboard-instance.lock";
const MALFORMED_GRACE_MS = 2_000;

function lockPathFor(dataDir) {
  return path.join(dataDir, LOCK_FILE);
}

async function readRecord(lockPath) {
  try {
    return JSON.parse(await readFile(lockPath, "utf8"));
  } catch {
    return null;
  }
}

function sameProcess(record) {
  if (!record || !Number.isInteger(record.pid) || !isProcessAlive(record.pid)) return false;
  if (!Number.isFinite(record.processStartTimeMs)) return null;
  const actual = getProcessStartTimeMs(record.pid);
  if (!Number.isFinite(actual)) return null;
  return Math.abs(actual - record.processStartTimeMs) < 2_000;
}

export async function inspectInstanceLock({ dataDir }) {
  const lockPath = lockPathFor(dataDir);
  const record = await readRecord(lockPath);
  if (!record) return { present: false, lockPath, record: null, ownerAlive: false, ownerVerified: false };
  const ownerVerified = sameProcess(record);
  return {
    present: true,
    lockPath,
    record,
    ownerAlive: Number.isInteger(record.pid) ? isProcessAlive(record.pid) : false,
    ownerVerified: ownerVerified === true,
    identityUnverified: ownerVerified === null,
  };
}

export async function acquireInstanceLock({ dataDir, instanceId, now = new Date() }) {
  const lockPath = lockPathFor(dataDir);
  await mkdir(dataDir, { recursive: true });

  const record = {
    schemaVersion: 1,
    instanceId: instanceId ?? randomUUID(),
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now.toISOString(),
    processStartTimeMs: currentProcessStartTimeMs(),
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let handle;
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }

    if (handle) {
      try {
        await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }

      return {
        record,
        lockPath,
        async release() {
          const current = await readRecord(lockPath);
          if (current?.instanceId !== record.instanceId) return false;
          await unlink(lockPath).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          return true;
        },
      };
    }

    const existing = await readRecord(lockPath);
    const info = await stat(lockPath).catch(() => null);

    if (!existing || !Number.isInteger(existing.pid)) {
      const age = info ? Date.now() - info.mtimeMs : 0;
      if (age < MALFORMED_GRACE_MS) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      const preserved = `${lockPath}.unreadable-${Date.now()}`;
      await rename(lockPath, preserved);
      continue;
    }

    if (sameProcess(existing) === true) {
      const error = new Error(
        `Another dashboard instance (pid ${existing.pid}, started ${existing.startedAt}) owns ${lockPath}. ` +
          "Stop it before starting a second control centre against the same data directory.",
      );
      error.code = "DASHBOARD_INSTANCE_LOCKED";
      error.lock = existing;
      throw error;
    }

    if (sameProcess(existing) === null) {
      const error = new Error(
        `The dashboard lock at ${lockPath} references pid ${existing.pid}, but its process identity cannot be verified. ` +
          "Do not delete it while that process may still be writing. Confirm the process is gone, then remove the lock file manually.",
      );
      error.code = "DASHBOARD_INSTANCE_UNVERIFIED";
      error.lock = existing;
      throw error;
    }

    // The recorded process is gone (or its PID was reused). Preserve the old
    // record for diagnosis, then take ownership.
    await rename(lockPath, `${lockPath}.stale-${Date.now()}`).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  const error = new Error(`Could not acquire the dashboard instance lock at ${lockPath}.`);
  error.code = "DASHBOARD_INSTANCE_LOCKED";
  throw error;
}
