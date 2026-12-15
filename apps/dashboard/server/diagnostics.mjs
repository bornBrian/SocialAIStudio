/**
 * Measured operational diagnostics. Nothing here is a synthetic health score:
 * every value comes from the queue, the filesystem, the instance lock or a
 * dependency probe.
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stat, statfs } from "node:fs/promises";

import { inspectInstanceLock } from "./instance-lock.mjs";

const LOW_DISK_BYTES = 1024 * 1024 * 1024;
const DEPENDENCY_CACHE_MS = 30_000;

function probe(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 4_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return {
    available: result.status === 0,
    version: output.split(/\r?\n/)[0]?.slice(0, 120) || null,
    error: result.error?.message ?? (result.status === 0 ? null : `exit ${result.status ?? "unknown"}`),
  };
}

function probePython() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const command of candidates) {
    const result = probe(command, ["-c", "import cv2; print(cv2.__version__)"]);
    if (result.available) return { ...result, command };
  }
  return { available: false, version: null, command: null, error: "Python with OpenCV (cv2) was not found." };
}

function dependencies() {
  return [
    { name: "Node.js", ...probe(process.execPath, ["--version"]), required: true },
    { name: "FFmpeg", ...probe("ffmpeg", ["-version"]), required: true },
    { name: "FFprobe", ...probe("ffprobe", ["-version"]), required: true },
    { name: "Python / OpenCV", ...probePython(), required: false },
  ];
}

async function diskInfo(directory) {
  try {
    const info = await statfs(directory);
    const totalBytes = Number(info.blocks) * Number(info.bsize);
    const freeBytes = Number(info.bavail) * Number(info.bsize);
    return {
      path: directory,
      totalBytes,
      freeBytes,
      usedPercent: totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : null,
      low: freeBytes < LOW_DISK_BYTES,
    };
  } catch (error) {
    return { path: directory, totalBytes: null, freeBytes: null, usedPercent: null, low: null, error: error.message };
  }
}

export function createDiagnostics({
  dataDir,
  outRoot,
  queue,
  listBackups,
  startedAt = new Date(),
  instanceId,
}) {
  let dependencyCache = { at: 0, value: null };

  async function collect() {
    const jobs = await queue.list();
    const queueState = queue.getDiagnostics();
    const now = Date.now();

    if (!dependencyCache.value || now - dependencyCache.at > DEPENDENCY_CACHE_MS) {
      dependencyCache = { at: now, value: dependencies() };
    }

    const [dataDisk, exportDisk, backups, lock, jobsStat, reviewsStat] = await Promise.all([
      diskInfo(dataDir),
      diskInfo(outRoot),
      listBackups().catch((error) => ({ error: error.message, backups: [] })),
      inspectInstanceLock({ dataDir }).catch(() => null),
      stat(path.join(dataDir, "jobs.json")).catch(() => null),
      stat(path.join(dataDir, "reviews.json")).catch(() => null),
    ]);

    const counts = {};
    for (const job of jobs) counts[job.status] = (counts[job.status] ?? 0) + 1;
    const activeJob = jobs.find((job) => ["starting", "running", "cancelling"].includes(job.status)) ?? null;
    const queued = jobs.filter((job) => job.status === "queued");
    const recovery = jobs.filter((job) => job.recovery?.required);
    const lastFailure =
      jobs
        .filter((job) => job.error || job.lastError)
        .sort((a, b) => String(b.finishedAt ?? b.updatedAt ?? "").localeCompare(String(a.finishedAt ?? a.updatedAt ?? "")))[0] ??
      null;

    const missingDependencies = dependencyCache.value.filter((item) => item.required && !item.available);
    const lowDisk = [dataDisk, exportDisk].some((disk) => disk.low === true);
    const storageProblem = Boolean(queueState.lastSaveError || queueState.storageWarning);
    const needsRecovery = recovery.length > 0;
    const status = storageProblem
      ? "storage_error"
      : needsRecovery
        ? "recovery_required"
        : missingDependencies.length || lowDisk || queueState.shuttingDown
          ? "degraded"
          : "ok";

    return {
      observedAt: new Date().toISOString(),
      service: {
        name: "social-ai-studio-dashboard",
        status,
        ok: true,
        instanceId,
        pid: process.pid,
        startedAt: startedAt.toISOString(),
        uptimeSeconds: Math.max(0, Math.round((Date.now() - startedAt.getTime()) / 1000)),
        loopbackOnly: true,
        publishingEnabled: false,
        schedulingEnabled: false,
        platformCalls: false,
      },
      queue: {
        ...counts,
        total: jobs.length,
        active: activeJob
          ? {
              id: activeJob.id,
              campaignId: activeJob.campaignId,
              status: activeJob.status,
              progress: activeJob.progress,
              stageLabel: activeJob.stageLabel,
              childPid: activeJob.claim?.childPid ?? null,
              startedAt: activeJob.startedAt ?? activeJob.startingAt ?? null,
            }
          : null,
        queued: queued.length,
        recoveryRequired: recovery.length,
        interrupted: counts.interrupted ?? 0,
        shuttingDown: queueState.shuttingDown,
        lastSavedAt: queueState.lastSavedAt,
        lastSaveError: queueState.lastSaveError,
        storageWarning: queueState.storageWarning,
      },
      recovery: recovery.map((job) => ({
        id: job.id,
        campaignId: job.campaignId,
        status: job.status,
        reason: job.recovery?.reason ?? job.error ?? "Recovery required.",
        detectedAt: job.recovery?.detectedAt ?? job.updatedAt ?? null,
        previousStatus: job.recovery?.previousStatus ?? null,
        childPid: job.recovery?.childPid ?? null,
        childAlive: job.recovery?.childAlive ?? null,
        packagePresent: job.recovery?.packagePresent ?? null,
        stagingPresent: job.recovery?.stagingPresent ?? null,
      })),
      lastFailure: lastFailure
        ? {
            id: lastFailure.id,
            campaignId: lastFailure.campaignId,
            status: lastFailure.status,
            stageLabel: lastFailure.stageLabel ?? null,
            error: lastFailure.error ?? lastFailure.lastError?.message ?? "No failure text was recorded.",
            at: lastFailure.finishedAt ?? lastFailure.updatedAt ?? null,
          }
        : null,
      dependencies: dependencyCache.value,
      missingDependencies: missingDependencies.map((item) => item.name),
      disk: { data: dataDisk, exports: exportDisk, lowDisk },
      storage: {
        dataDirectory: dataDir,
        jobsBytes: jobsStat?.size ?? null,
        reviewsBytes: reviewsStat?.size ?? null,
        corruptStatePreserved: queueState.storageWarning,
      },
      backups: {
        count: Array.isArray(backups) ? backups.length : 0,
        latest: Array.isArray(backups) && backups.length ? backups[0] : null,
        error: backups?.error ?? null,
      },
      instanceLock: lock
        ? {
            present: lock.present,
            ownerAlive: lock.ownerAlive,
            ownerVerified: lock.ownerVerified,
            identityUnverified: lock.identityUnverified ?? false,
            pid: lock.record?.pid ?? null,
            instanceId: lock.record?.instanceId ?? null,
          }
        : null,
    };
  }

  return { collect };
}
