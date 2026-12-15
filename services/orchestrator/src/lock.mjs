/**
 * Process-level campaign lock.
 *
 * Two campaigns must not mutate the shared content-engine selection, renderer
 * manifest, face-zone report or renderer output directory at the same time.
 * The lock is acquired with an exclusive `open(..., "wx")`, which is atomic on
 * NTFS and POSIX filesystems.
 *
 * Ownership is established by identity, not by age:
 *
 * - every lock records the owning PID, the OS process start time, the host,
 *   the acquisition time and a random ownership token;
 * - a heartbeat refreshes the lock file's mtime every 10 s while the owner is
 *   running;
 * - a lock is reclaimed only when its PID is dead, or when the live PID's
 *   actual process start time no longer matches the recorded start time (PID
 *   reuse);
 * - a live PID with a matching identity is never reclaimed, no matter how old
 *   the lock or how stale its heartbeat is. A paused, overloaded or very long
 *   campaign keeps ownership. The new campaign fails with an actionable error.
 * - a legacy/foreign lock whose identity cannot be verified is also never
 *   reclaimed while its PID is alive;
 * - an empty, incomplete or unparseable lock is given a short grace period for
 *   a writer that is still creating it. After that grace period it is NOT
 *   reclaimed automatically: the owner cannot be verified, so the run fails
 *   with a manual-recovery error and the file is left in place. Deleting it is
 *   an operator decision after confirming no campaign process is alive.
 *
 * Accurate process start time is read from the OS: PowerShell on Windows,
 * `ps -o lstart=` on POSIX with a `/proc` fallback on Linux. For the current
 * process the start time is derived once from `process.uptime()`.
 */

import path from "node:path";
import { hostname as osHostname } from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, open, readFile, stat, unlink, utimes } from "node:fs/promises";

import {
  LOCK_EMPTY_GRACE_MS,
  LOCK_HEARTBEAT_INTERVAL_MS,
  LOCK_IDENTITY_TOLERANCE_MS,
} from "./config.mjs";
import { isProcessAlive } from "./process-control.mjs";

export class CampaignLockError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CampaignLockError";
    this.details = details;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Captured once so repeated identity checks of this process cannot drift.
const OWN_PROCESS_START_MS = Date.now() - process.uptime() * 1000;

export function currentProcessStartTimeMs() {
  return OWN_PROCESS_START_MS;
}

function parseDateMs(value) {
  const ms = Date.parse(String(value ?? "").trim());
  return Number.isFinite(ms) ? ms : null;
}

function windowsProcessStartTimeMs(pid) {
  const script =
    `$p = Get-Process -Id ${pid} -ErrorAction Stop; ` +
    "$p.StartTime.ToUniversalTime().ToString('o')";

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 5_000 },
  );

  if (result.error || result.status !== 0) return null;

  return parseDateMs(result.stdout);
}

function posixProcessStartTimeMs(pid) {
  const result = spawnSync(
    "ps",
    ["-o", "lstart=", "-p", String(pid)],
    { encoding: "utf8", windowsHide: true, timeout: 5_000 },
  );

  if (!result.error && result.status === 0) {
    const parsed = parseDateMs(result.stdout);
    if (parsed !== null) return parsed;
  }

  // Minimal Linux containers may not ship `ps`; derive from /proc.
  if (process.platform === "linux") {
    try {
      const statText = readFileSync(`/proc/${pid}/stat`, "utf8");
      const afterComm = statText.slice(statText.lastIndexOf(")") + 1).trim();
      const fields = afterComm.split(/\s+/);
      // Field 3 is `state`, so field 22 (`starttime`) is index 19 here.
      const startTicks = Number(fields[19]);
      const procStat = readFileSync("/proc/stat", "utf8");
      const btime = Number(/^btime\s+(\d+)/m.exec(procStat)?.[1]);
      const ticks = 100; // Linux USER_HZ is 100 on every mainstream build.

      if (Number.isFinite(startTicks) && Number.isFinite(btime)) {
        return btime * 1000 + (startTicks / ticks) * 1000;
      }
    } catch {
      // Fall through to "unknown".
    }
  }

  return null;
}

/**
 * Reads a live PID's actual process start time. Returns null when it cannot be
 * determined; callers must treat null as "identity unverified", never as
 * proof of staleness.
 */
export function getProcessStartTimeMs(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (pid === process.pid) return OWN_PROCESS_START_MS;
  if (!isProcessAlive(pid)) return null;

  return process.platform === "win32"
    ? windowsProcessStartTimeMs(pid)
    : posixProcessStartTimeMs(pid);
}

async function inspectLock(lockPath, { now, emptyGraceMs = LOCK_EMPTY_GRACE_MS }) {
  let raw;
  let info;

  try {
    [raw, info] = await Promise.all([readFile(lockPath, "utf8"), stat(lockPath)]);
  } catch (error) {
    if (error.code === "ENOENT") return { stale: true, reason: "lock disappeared during acquisition" };
    throw error;
  }

  let record = null;

  try {
    record = JSON.parse(raw);
  } catch {
    record = null;
  }

  const ageMs = now.getTime() - info.mtimeMs;

  if (!record || !Number.isInteger(record.pid)) {
    if (ageMs < emptyGraceMs) {
      return { stale: false, wait: 100, reason: "lock is being written" };
    }

    // The owner cannot be identified and may still be writing (a slow disk, a
    // paused process, a delayed writer) or the file may be corrupt. Without an
    // identity there is no safe proof of death, so never reclaim by age.
    return {
      stale: false,
      manualRecovery: true,
      identity: "unverifiable",
      reason:
        "lock file is empty, incomplete or unparseable and its owner cannot be " +
        "identified or proven dead",
    };
  }

  if (record.hostname && record.hostname !== osHostname()) {
    return {
      stale: false,
      record,
      heartbeatAgeMs: ageMs,
      reason: `lock is owned by another host (${record.hostname}); identity cannot be verified`,
    };
  }

  const alive = record.pid === process.pid ? true : isProcessAlive(record.pid);
  const heartbeatAgeMs = ageMs;

  if (!alive) {
    return {
      stale: true,
      record,
      heartbeatAgeMs,
      reason: `owning process ${record.pid} is not running`,
    };
  }

  const recordedStartMs = parseDateMs(record.processStartTime);

  if (recordedStartMs === null) {
    return {
      stale: false,
      record,
      heartbeatAgeMs,
      identity: "unrecorded",
      reason:
        `pid ${record.pid} is alive but the lock records no process start time, ` +
        "so ownership cannot be verified; refusing to reclaim it",
    };
  }

  const actualStartMs = getProcessStartTimeMs(record.pid);

  if (actualStartMs === null) {
    return {
      stale: false,
      record,
      heartbeatAgeMs,
      identity: "unverified",
      reason:
        `pid ${record.pid} is alive but its process start time could not be read, ` +
        "so ownership cannot be verified; refusing to reclaim it",
    };
  }

  const driftMs = Math.abs(actualStartMs - recordedStartMs);

  if (driftMs > LOCK_IDENTITY_TOLERANCE_MS) {
    return {
      stale: true,
      record,
      heartbeatAgeMs,
      reason:
        `pid ${record.pid} now belongs to a different process (actual start ` +
        `${new Date(actualStartMs).toISOString()}, recorded ` +
        `${new Date(recordedStartMs).toISOString()}; PID reuse detected)`,
    };
  }

  return {
    stale: false,
    record,
    heartbeatAgeMs,
    identity: "verified",
    reason:
      `pid ${record.pid} is alive with a matching process start time ` +
      `(heartbeat ${Math.round(heartbeatAgeMs / 1000)} s old)`,
  };
}

function startHeartbeat({ lockPath, token, intervalMs, logger }) {
  const timer = setInterval(async () => {
    try {
      const record = JSON.parse(await readFile(lockPath, "utf8"));

      if (record.token !== token) {
        logger(
          `Campaign lock heartbeat stopped: ${lockPath} is no longer owned by this process.`,
        );
        clearInterval(timer);
        return;
      }

      const now = new Date();
      await utimes(lockPath, now, now);
    } catch (error) {
      clearInterval(timer);
      if (error.code !== "ENOENT") {
        logger(`Campaign lock heartbeat failed: ${error.message}`);
      }
    }
  }, intervalMs);

  // The heartbeat must never keep the process alive on its own.
  timer.unref?.();
  return timer;
}

/**
 * Acquires the campaign lock or throws CampaignLockError.
 *
 * @returns {Promise<{lockPath:string, token:string, record:object, release:Function}>}
 */
export async function acquireCampaignLock({
  lockPath,
  now = new Date(),
  logger = () => {},
  attempts = 10,
  heartbeatIntervalMs = LOCK_HEARTBEAT_INTERVAL_MS,
  emptyGraceMs = LOCK_EMPTY_GRACE_MS,
} = {}) {
  if (!lockPath) throw new Error("acquireCampaignLock requires a lockPath.");

  await mkdir(path.dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const token = randomUUID();
    const record = {
      schemaVersion: 2,
      pid: process.pid,
      token,
      hostname: osHostname(),
      startedAt: now.toISOString(),
      processStartTime: new Date(OWN_PROCESS_START_MS).toISOString(),
      heartbeat: "mtime",
    };

    let handle;

    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }

    if (handle) {
      try {
        await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
      } finally {
        await handle.close();
      }

      const heartbeatTimer = startHeartbeat({
        lockPath,
        token,
        intervalMs: heartbeatIntervalMs,
        logger,
      });

      logger(
        `Campaign lock acquired: ${lockPath} (pid ${record.pid}, ` +
          `started ${record.processStartTime}).`,
      );

      return {
        lockPath,
        token,
        record,
        heartbeatIntervalMs,
        release: async () => {
          clearInterval(heartbeatTimer);
          return releaseCampaignLock({ lockPath, token, logger });
        },
      };
    }

    const existing = await inspectLock(lockPath, { now, emptyGraceMs });

    if (existing.manualRecovery) {
      throw new CampaignLockError(
        `The campaign lock at ${lockPath} cannot be verified: ${existing.reason}. ` +
          "It will not be reclaimed automatically. " +
          "Manual recovery required: confirm that no campaign process is running " +
          "(check for node/orchestrator processes and the recorded lock file), then " +
          "delete the lock file and retry. Do not delete it while a campaign may still be writing.",
        {
          manualRecovery: true,
          lockPath,
          identity: "unverifiable",
        },
      );
    }

    if (existing.stale) {
      logger(`Recovering stale campaign lock at ${lockPath}: ${existing.reason}`);
      try {
        await unlink(lockPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      continue;
    }

    if (existing.wait) {
      await delay(existing.wait);
      continue;
    }

    throw new CampaignLockError(
      `Another campaign owns the lock at ${lockPath} ` +
        `(pid ${existing.record?.pid ?? "unknown"}, ` +
        `started ${existing.record?.startedAt ?? "unknown"}; ` +
        `${existing.reason}). ` +
        "The owner is alive and the lock will not be reclaimed by age. " +
        "Wait for it to finish. Only remove the lock file if you have verified that process is gone.",
      {
        record: existing.record,
        lockPath,
        heartbeatAgeMs: existing.heartbeatAgeMs ?? null,
        identity: existing.identity ?? null,
      },
    );
  }

  throw new CampaignLockError(
    `Could not acquire the campaign lock at ${lockPath} after ${attempts} attempts.`,
    { lockPath },
  );
}

/**
 * Releases the lock only when this process still owns it. A foreign lock is
 * left untouched.
 */
export async function releaseCampaignLock({ lockPath, token, logger = () => {} } = {}) {
  try {
    const record = JSON.parse(await readFile(lockPath, "utf8"));

    if (record.token !== token) {
      logger(
        `Campaign lock not released: ${lockPath} is owned by pid ${record.pid ?? "unknown"}.`,
      );
      return false;
    }

    await unlink(lockPath);
    logger(`Campaign lock released: ${lockPath}`);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    // Never delete a lock we could not parse; another process may own it.
    logger(`Campaign lock release skipped: ${error.message}`);
    return false;
  }
}
