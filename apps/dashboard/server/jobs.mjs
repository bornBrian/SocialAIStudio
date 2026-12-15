/**
 * Production queue with a durable job state machine.
 *
 * A job is a real `services/orchestrator/src/campaign.mjs` process. The queue
 * runs one job at a time, persists every lifecycle transition atomically and
 * treats a process that outlived the dashboard as `interrupted`, never as a
 * success. Recovery is explicit: the operator must inspect, acknowledge or
 * retry an interrupted job.
 */
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rename, stat } from "node:fs/promises";

import { isProcessAlive } from "../../../services/orchestrator/src/process-control.mjs";
import { getProcessStartTimeMs } from "../../../services/orchestrator/src/lock.mjs";
import { readJson, writeJsonAtomic } from "./fs-utils.mjs";

const MAX_LOG_LINES = 500;
const STAGE_PATTERN = /^\[(\d)\/(\d)\]\s+(.+)$/;
const ACTIVE = new Set(["starting", "running", "cancelling"]);
const NON_TERMINAL = new Set(["queued", "starting", "running", "cancelling"]);
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
const RETRYABLE = new Set(["failed", "cancelled", "interrupted"]);
const KNOWN_STATES = new Set([...NON_TERMINAL, ...TERMINAL]);

function currentStart(pid) {
  try {
    const value = getProcessStartTimeMs(pid);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function createSpawnRunner({ projectRoot, outRoot }) {
  const campaignScript = path.join(projectRoot, "services", "orchestrator", "src", "campaign.mjs");

  return function runCampaignProcess({ briefPath, options, onLog, onExit }) {
    const args = [campaignScript, "--brief", briefPath, "--out", outRoot];

    if (options.creative !== false) args.push("--creative");
    if (options.offline) args.push("--offline");
    if (options.acquire) {
      args.push("--acquire");
      if (options.maxDownloads) args.push("--max-downloads", String(options.maxDownloads));
    }
    if (options.concepts) args.push("--concepts", String(options.concepts));
    if (options.historyFile) args.push("--history-file", String(options.historyFile));
    if (options.trendHistoryFile) args.push("--trend-history-file", String(options.trendHistoryFile));
    if (options.usageFile) args.push("--usage-file", String(options.usageFile));
    if (options.avoidAssetsFile) args.push("--avoid-assets-file", String(options.avoidAssetsFile));

    const child = spawn(process.execPath, args, {
      cwd: projectRoot,
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let finished = false;
    let forcedTimer = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      if (forcedTimer) clearTimeout(forcedTimer);
      onExit(result);
    };

    const attach = (stream) => {
      let buffer = "";

      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) onLog(line, stream === child.stderr ? "stderr" : "stdout");
        }
      });
      stream.on("end", () => {
        if (buffer.trim()) onLog(buffer, stream === child.stderr ? "stderr" : "stdout");
        buffer = "";
      });
    };

    attach(child.stdout);
    attach(child.stderr);

    child.on("error", (error) => finish({ code: null, signal: null, error: error.message }));
    child.on("close", (code, signal) => finish({ code, signal, error: null }));

    function signalTree(force) {
      if (finished || !child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", ...(force ? ["/F"] : [])], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.on("error", () => {
          try {
            child.kill(force ? "SIGKILL" : "SIGTERM");
          } catch {
            // Already gone.
          }
        });
      } else {
        try {
          child.kill(force ? "SIGKILL" : "SIGTERM");
        } catch {
          // Already gone.
        }
      }
    }

    return {
      pid: child.pid ?? null,
      cancel({ force = false } = {}) {
        signalTree(force);
        if (!force && process.platform === "win32" && !forcedTimer) {
          forcedTimer = setTimeout(() => signalTree(true), 5_000);
          forcedTimer.unref?.();
        }
      },
    };
  };
}

export function createJobQueue({
  projectRoot,
  dataDir,
  outRoot,
  runner,
  now = () => new Date(),
  campaignExists = async () => false,
  campaignInspect = null,
  instanceId = randomUUID(),
  processAlive = isProcessAlive,
  processStartTime = getProcessStartTimeMs,
  maxJobsPerDay = 0,
}) {
  const file = path.join(dataDir, "jobs.json");
  const briefsDirectory = path.join(dataDir, "briefs");
  const run = runner ?? createSpawnRunner({ projectRoot, outRoot });
  const dailyLimit = Number.isInteger(maxJobsPerDay) && maxJobsPerDay > 0 ? maxJobsPerDay : 0;

  let jobs = [];
  let active = null;
  let loaded = false;
  let shuttingDown = false;
  let maintenance = false;
  let paused = false;
  let pausedAt = null;
  let pausedBy = null;
  let pumping = false;
  let writeChain = Promise.resolve();
  let saveTimer = null;
  let lastSavedAt = null;
  let lastSaveError = null;
  let storageWarning = null;
  let reconciledAt = null;
  let activeSettlement = null;
  let resolveSettlement = null;
  const handles = new Map();

  function iso() {
    return now().toISOString();
  }

  function transition(job, status, reason) {
    if (!KNOWN_STATES.has(status)) throw new Error(`Unknown job state: ${status}`);
    if (job.status !== status) {
      job.statusHistory = Array.isArray(job.statusHistory) ? job.statusHistory : [];
      job.statusHistory.push({ from: job.status, to: status, at: iso(), reason });
      if (job.statusHistory.length > 100) job.statusHistory = job.statusHistory.slice(-100);
      job.status = status;
    }
    job.updatedAt = iso();
  }

  function addLog(job, line, stream = "system") {
    job.logs = Array.isArray(job.logs) ? job.logs : [];
    job.logs.push({ at: iso(), line: String(line).slice(0, 2000), stream });
    if (job.logs.length > MAX_LOG_LINES) job.logs = job.logs.slice(-MAX_LOG_LINES);
  }

  function migration(job) {
    const copy = { ...job };
    copy.logs = Array.isArray(copy.logs) ? copy.logs.slice(-MAX_LOG_LINES) : [];
    copy.statusHistory = Array.isArray(copy.statusHistory) ? copy.statusHistory : [];
    copy.updatedAt = copy.updatedAt ?? copy.createdAt ?? iso();
    copy.claim = copy.claim && typeof copy.claim === "object" ? copy.claim : null;
    copy.recovery = copy.recovery && typeof copy.recovery === "object" ? copy.recovery : null;
    copy.lastError = copy.lastError && typeof copy.lastError === "object" ? copy.lastError : null;
    if (!KNOWN_STATES.has(copy.status)) {
      const previous = copy.status;
      copy.status = "interrupted";
      copy.finishedAt = copy.finishedAt ?? iso();
      copy.recovery = {
        required: true,
        reason: `The persisted job had an unknown state (${previous ?? "missing"}). It was not treated as successful.`,
        previousStatus: previous ?? null,
        detectedAt: iso(),
      };
      copy.error = copy.recovery.reason;
      copy.statusHistory.push({ from: previous ?? null, to: "interrupted", at: iso(), reason: "unknown persisted state" });
    }
    return copy;
  }

  async function readState() {
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { jobs: [], warning: null, control: null };
      throw error;
    }

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed?.jobs)) throw new Error("jobs.json has no jobs array.");
      return { jobs: parsed.jobs, warning: null, control: parsed.control ?? null };
    } catch (error) {
      const preservedAs = path.join(dataDir, `jobs.corrupt-${Date.now()}.json`);
      await rename(file, preservedAs).catch(() => {});
      return {
        jobs: [],
        warning: {
          type: "corrupt_jobs_file",
          message: `jobs.json could not be read (${error.message}). The original file was preserved; no success state was inferred.`,
          preservedAs,
          detectedAt: iso(),
        },
      };
    }
  }

  async function load() {
    if (loaded) return;
    const state = await readState();
    storageWarning = state.warning;
    jobs = state.jobs.map(migration);
    paused = state.control?.paused === true;
    pausedAt = typeof state.control?.pausedAt === "string" ? state.control.pausedAt : null;
    pausedBy = typeof state.control?.pausedBy === "string" ? state.control.pausedBy : null;
    loaded = true;
  }

  function snapshot() {
    return {
      schemaVersion: 2,
      instanceId,
      savedAt: iso(),
      control: { paused, pausedAt, pausedBy, maxJobsPerDay: dailyLimit },
      jobs: jobs.map((job) => ({ ...job })),
    };
  }

  async function save() {
    const payload = snapshot();
    const write = writeChain.then(() => writeJsonAtomic(file, payload));
    writeChain = write.catch(() => {});
    try {
      await write;
      lastSavedAt = iso();
      lastSaveError = null;
      return true;
    } catch (error) {
      lastSaveError = {
        message: error.message,
        code: error.code ?? null,
        at: iso(),
      };
      console.error(`[dashboard] Could not persist job state: ${error.message}`);
      return false;
    }
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void save();
    }, 250);
    saveTimer.unref?.();
  }

  async function stagingPresent(campaignId) {
    try {
      const entries = await readdir(outRoot, { withFileTypes: true });
      return entries.some(
        (entry) =>
          entry.isDirectory() &&
          (entry.name.startsWith(`.${campaignId}.staging-`) || entry.name.startsWith(`.${campaignId}.backup-`)),
      );
    } catch {
      return false;
    }
  }

  function briefCandidates(job) {
    return [
      job.briefPath,
      job.briefFile ? path.join(briefsDirectory, job.briefFile) : null,
      job.briefFile ? path.join(briefsDirectory, path.basename(job.briefFile)) : null,
    ].filter(Boolean);
  }

  async function readSavedBrief(job) {
    for (const candidate of briefCandidates(job)) {
      try {
        return { brief: JSON.parse(await readFile(candidate, "utf8")), path: candidate };
      } catch {
        // Try the portable briefFile location next.
      }
    }
    return null;
  }

  async function briefExists(job) {
    return Boolean(await readSavedBrief(job));
  }

  async function inspectPackage(campaignId) {
    if (typeof campaignInspect === "function") {
      const detail = await campaignInspect(campaignId).catch(() => null);
      const manifest = detail?.manifest;
      const videoFile = manifest?.render?.videoFile;
      if (!detail || !manifest || manifest.render?.verified !== true || !videoFile) {
        return { valid: false, reason: "The campaign package exists but its manifest or render verification is incomplete." };
      }
      const absolute = path.resolve(outRoot, campaignId, ...String(videoFile).split("/"));
      const base = path.resolve(outRoot, campaignId);
      if (!absolute.startsWith(`${base}${path.sep}`)) {
        return { valid: false, reason: "The manifest video path escapes the campaign package." };
      }
      const info = await stat(absolute).catch(() => null);
      if (!info?.isFile() || info.size <= 0) {
        return { valid: false, reason: "The verified video file is missing or empty." };
      }
      return {
        valid: true,
        summary: {
          campaignId,
          packageDirectory: detail.summary?.absoluteDirectory ?? path.join(outRoot, campaignId),
          qualityOverall: detail.quality?.overall ?? detail.summary?.qualityOverall ?? null,
          durationSeconds: manifest.render?.properties?.durationSeconds ?? null,
          videoFile,
          status: detail.summary?.status ?? "approval_required",
        },
      };
    }

    try {
      const packageDirectory = path.join(outRoot, campaignId);
      const manifest = JSON.parse(await readFile(path.join(packageDirectory, "campaign-manifest.json"), "utf8"));
      const videoFile = manifest?.render?.videoFile;
      if (manifest?.render?.verified !== true || !videoFile) {
        return { valid: false, reason: "The campaign manifest does not verify a rendered video." };
      }
      const absolute = path.resolve(packageDirectory, ...String(videoFile).split("/"));
      if (!absolute.startsWith(`${path.resolve(packageDirectory)}${path.sep}`)) {
        return { valid: false, reason: "The manifest video path escapes the campaign package." };
      }
      const info = await stat(absolute).catch(() => null);
      if (!info?.isFile() || info.size <= 0) {
        return { valid: false, reason: "The verified video file is missing or empty." };
      }
      const quality = await readJson(path.join(packageDirectory, "creative-quality.json"));
      const status = await readJson(path.join(packageDirectory, "campaign-status.json"));
      return {
        valid: true,
        summary: {
          campaignId,
          packageDirectory,
          qualityOverall: quality?.overall ?? null,
          durationSeconds: manifest?.render?.properties?.durationSeconds ?? null,
          videoFile,
          status: status?.current ?? "approval_required",
        },
      };
    } catch (error) {
      return { valid: false, reason: `The campaign package could not be validated: ${error.message}` };
    }
  }

  async function markInterrupted(job, details) {
    const previousStatus = job.status;
    transition(job, "interrupted", details.reason);
    job.finishedAt = iso();
    job.error = details.reason;
    job.progress = Math.max(0, Number(job.progress) || 0);
    job.stageLabel = details.stageLabel ?? `${job.stageLabel ?? "Production"} · interrupted`;
    job.recovery = {
      required: true,
      reason: details.reason,
      previousStatus,
      detectedAt: iso(),
      childPid: details.childPid ?? null,
      childAlive: details.childAlive ?? null,
      childProcessStartTime: details.childProcessStartTime ?? null,
      childIdentityVerified: details.childIdentityVerified ?? null,
      packagePresent: details.packagePresent ?? false,
      stagingPresent: details.stagingPresent ?? false,
      operatorAction: null,
    };
    job.lastError = { message: details.reason, stage: job.stageLabel, at: iso(), exitCode: job.exitCode ?? null };
    addLog(job, `Recovery required: ${details.reason}`, "system");
  }

  async function reconcile() {
    if (!loaded) return;
    const changed = { value: false };
    const touched = () => {
      changed.value = true;
    };

    for (const job of jobs) {
      if (job.status === "queued") {
        const packagePresent = await campaignExists(job.campaignId);
        const hasBrief = await briefExists(job);
        if (packagePresent) {
          await markInterrupted(job, {
            reason: `A campaign package for ${job.campaignId} already exists. The queued job was not started, because a new run could overwrite completed output. Inspect the package and retry only with a different campaign id.`,
            packagePresent: true,
            stagingPresent: await stagingPresent(job.campaignId),
          });
          touched();
        } else if (!hasBrief) {
          await markInterrupted(job, {
            reason: "The saved brief for this queued job is missing or invalid. The job was not started.",
          });
          touched();
        }
        continue;
      }

      if (!ACTIVE.has(job.status)) {
        if (job.status === "succeeded") {
          const packagePresent = await campaignExists(job.campaignId);
          const packageCheck = packagePresent ? await inspectPackage(job.campaignId) : null;
          if (!packagePresent || !packageCheck?.valid) {
            job.outputState = packagePresent ? "damaged" : "missing";
            await markInterrupted(job, {
              reason: packagePresent
                ? `The job record says succeeded, but its campaign package is damaged: ${packageCheck?.reason ?? "validation failed"}. The success record is not trusted until an operator inspects it.`
                : "The job record says succeeded, but its campaign package is missing from exports. The success record is not trusted until an operator inspects it.",
              packagePresent,
              stagingPresent: await stagingPresent(job.campaignId),
            });
            job.outputState = packagePresent ? "damaged" : "missing";
            touched();
          }
        }
        continue;
      }

      const childPid = Number(job.claim?.childPid) || null;
      const recordedStart = Number(job.claim?.childProcessStartTime);
      const childAlive = childPid ? processAlive(childPid) : false;
      let childIdentityVerified = null;
      if (childPid && childAlive && Number.isFinite(recordedStart)) {
        const actualStart = (() => {
          try {
            return processStartTime(childPid);
          } catch {
            return null;
          }
        })();
        childIdentityVerified = Number.isFinite(actualStart)
          ? Math.abs(actualStart - recordedStart) < 2_000
          : null;
      }
      const packagePresent = await campaignExists(job.campaignId);
      const staging = await stagingPresent(job.campaignId);
      const wasStarting = job.status === "starting";
      const reason = childAlive
        ? `The dashboard restarted while job ${job.id} was ${wasStarting ? "starting" : job.status}. Its child process (pid ${childPid}) is still alive and cannot be monitored safely by this process. Inspect or terminate the orphan before retrying.`
        : packagePresent
          ? `The dashboard restarted while job ${job.id} was ${job.status}, and a campaign package now exists. The package was not marked successful by the dashboard. Inspect it before retrying.`
          : `The dashboard or machine stopped while job ${job.id} was ${job.status}. Partial output may remain. The job was interrupted and was not rerun automatically.`;

      await markInterrupted(job, {
        reason,
        childPid,
        childAlive,
        childProcessStartTime: Number.isFinite(recordedStart) ? recordedStart : null,
        childIdentityVerified,
        packagePresent,
        stagingPresent: staging,
      });
      touched();
    }

    // A damaged state file or an older version could contain two live jobs for
    // one campaign. Keep the oldest queued job; require review for the others.
    const byCampaign = new Map();
    for (const job of [...jobs].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))) {
      if (!NON_TERMINAL.has(job.status)) continue;
      const existing = byCampaign.get(job.campaignId);
      if (!existing) {
        byCampaign.set(job.campaignId, job);
        continue;
      }
      await markInterrupted(job, {
        reason: `Another live job already exists for ${job.campaignId}. This duplicate was not started.`,
        packagePresent: await campaignExists(job.campaignId),
      });
      touched();
    }

    for (const job of jobs) {
      if (job.status === "succeeded") {
        job.progress = 100;
        job.stageIndex = job.stageTotal ?? 7;
        job.stageLabel = job.stageLabel ?? "Campaign package complete";
      }
    }

    reconciledAt = iso();
    if (changed.value) await save();
  }

  function settleActive() {
    if (resolveSettlement) {
      const resolve = resolveSettlement;
      resolveSettlement = null;
      activeSettlement = null;
      resolve();
    }
  }

  async function pump() {
    if (active || shuttingDown || maintenance || pumping || paused) return;
    const next = [...jobs].filter((job) => job.status === "queued").sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))[0];
    if (!next) return;

    pumping = true;
    active = next;
    activeSettlement = new Promise((resolve) => {
      resolveSettlement = resolve;
    });

    try {
      if (await campaignExists(next.campaignId)) {
        await markInterrupted(next, {
          reason: `A package for ${next.campaignId} appeared before this queued job started. It was not run.`,
          packagePresent: true,
        });
        active = null;
        await save();
        settleActive();
        return;
      }

      next.logs = [];
      next.progress = 2;
      next.stageIndex = 0;
      next.stageTotal = next.stageTotal ?? 7;
      next.stageLabel = "Starting production pipeline";
      next.startedAt = null;
      next.startingAt = iso();
      next.finishedAt = null;
      next.error = null;
      next.exitCode = null;
      next.signal = null;
      next.cancelRequested = false;
      next.cancelRequestedBy = null;
      next.cancelRequestedAt = null;
      next.claim = {
        instanceId,
        ownerPid: process.pid,
        ownerProcessStartTime: currentStart(process.pid),
        claimedAt: iso(),
        childPid: null,
        childProcessStartTime: null,
      };
      transition(next, "starting", "worker claimed the job");
      addLog(next, `Worker ${instanceId} claimed ${next.campaignId}.`);

      if (!(await save())) {
        next.error = "Could not persist the starting state. The job was not launched.";
        next.stageLabel = "Start blocked by storage error";
        active = null;
        settleActive();
        return;
      }

      if (next.cancelRequested) {
        if (next.cancelRequestedBy === "shutdown") {
          await markInterrupted(next, {
            reason: "The dashboard shut down before the campaign process started. The job was not run and requires review.",
            packagePresent: await campaignExists(next.campaignId),
          });
        } else {
          transition(next, "cancelled", "cancelled before child start");
          next.finishedAt = iso();
          next.error = "Cancelled before the campaign process started.";
        }
        active = null;
        await save();
        settleActive();
        return;
      }

      let settled = false;
      const onLog = (line, stream = "stdout") => {
        addLog(next, line, stream);
        const stage = line.match(STAGE_PATTERN);
        if (stage) {
          next.stageIndex = Number(stage[1]);
          next.stageTotal = Number(stage[2]);
          next.stageLabel = stage[3].trim();
          next.progress = Math.max(
            next.progress ?? 0,
            Math.min(95, Math.round((next.stageIndex / Math.max(1, next.stageTotal)) * 100)),
          );
        }
        if (/CAMPAIGN PACKAGE COMPLETE/i.test(line)) next.progress = 99;
        scheduleSave();
      };

      const onExit = async ({ code, signal, error }) => {
        if (settled) return;
        settled = true;
        const wasCancelled = next.cancelRequested === true;
        const cancelledBy = next.cancelRequestedBy;
        const childPidAtExit = Number(next.claim?.childPid) || null;
        next.finishedAt = iso();
        next.exitCode = code ?? null;
        next.signal = signal ?? null;
        next.claim = { ...(next.claim ?? {}), childPid: null, childProcessStartTime: null };

        if (next.status === "interrupted") {
          // Shutdown timed out and recorded an interrupted job. A late close
          // event must not turn it into a success or overwrite the evidence.
          if (active === next) active = null;
          handles.delete(next.id);
          await save();
          settleActive();
          return;
        }

        if (wasCancelled && cancelledBy === "shutdown") {
          const packageCheck = await inspectPackage(next.campaignId);
          if (code === 0 && !error && packageCheck.valid) {
            next.summary = packageCheck.summary;
            next.progress = 100;
            next.stageIndex = next.stageTotal ?? 7;
            next.stageLabel = "Campaign package complete";
            next.recovery = null;
            transition(next, "succeeded", "campaign process completed during shutdown");
            addLog(next, "Campaign package complete and verified.", "system");
          } else {
            await markInterrupted(next, {
              reason: "The dashboard shut down while this job was running. The child process was terminated; partial output was preserved for inspection.",
              childPid: childPidAtExit,
              childAlive: false,
              packagePresent: await campaignExists(next.campaignId),
              stagingPresent: await stagingPresent(next.campaignId),
            });
          }
        } else if (wasCancelled && cancelledBy === "operator") {
          next.progress = 0;
          next.stageLabel = "Cancelled";
          next.error = "Cancelled by the operator. The orchestrator removes its staging directory and releases the campaign lock.";
          next.recovery = null;
          transition(next, "cancelled", "operator cancellation");
          addLog(next, next.error, "system");
        } else if (code === 0 && !error) {
          const packageCheck = await inspectPackage(next.campaignId);
          if (packageCheck.valid) {
            next.summary = packageCheck.summary;
            next.progress = 100;
            next.stageIndex = next.stageTotal ?? 7;
            next.stageLabel = "Campaign package complete";
            next.error = null;
            next.recovery = null;
            transition(next, "succeeded", "verified campaign package");
            addLog(next, "Campaign package complete and verified.", "system");
          } else {
            next.progress = 0;
            next.stageLabel = "Output verification failed";
            next.error = `The campaign process exited with code 0, but the package was not accepted: ${packageCheck.reason}`;
            next.recovery = {
              required: true,
              reason: next.error,
              detectedAt: iso(),
              packagePresent: await campaignExists(next.campaignId),
              stagingPresent: await stagingPresent(next.campaignId),
              operatorAction: null,
            };
            next.lastError = { message: next.error, stage: next.stageLabel, at: iso(), exitCode: code ?? null };
            transition(next, "failed", "success exit did not produce a verified package");
            addLog(next, `Job failed verification: ${next.error}`, "system");
          }
        } else {
          next.progress = 0;
          next.stageLabel = "Campaign failed";
          const stderrLines = next.logs.filter((entry) => entry.stream === "stderr").map((entry) => entry.line);
          next.error =
            error ??
            stderrLines.at(-1) ??
            `Campaign process exited with code ${code ?? "unknown"}. Open the log for details.`;
          next.lastError = { message: next.error, stage: next.stageLabel, at: iso(), exitCode: code ?? null };
          const packagePresent = await campaignExists(next.campaignId);
          const staging = await stagingPresent(next.campaignId);
          next.recovery = packagePresent || staging
            ? {
                required: true,
                reason: packagePresent
                  ? "The job failed, but a campaign package exists. Inspect it before retrying."
                  : "The job failed and left partial output in staging. Inspect it before retrying.",
                detectedAt: iso(),
                packagePresent,
                stagingPresent: staging,
                operatorAction: null,
              }
            : null;
          transition(next, "failed", error ? "runner error" : `exit code ${code ?? "unknown"}`);
          addLog(next, `Job failed: ${next.error}`, "system");
        }

        handles.delete(next.id);
        active = null;
        await save();
        settleActive();
        void pump();
      };

      try {
        const handle = await run({
          job: next,
          briefPath: next.briefPath,
          options: next.options ?? {},
          onLog,
          onExit,
        });
        if (handle && typeof handle === "object") {
          handles.set(next.id, handle);
          next.claim.childPid = Number(handle.pid) || null;
          next.claim.childProcessStartTime = next.claim.childPid ? currentStart(next.claim.childPid) : null;
          if (next.cancelRequested) {
            try {
              handle.cancel?.({ force: false });
            } catch {
              // The close handler settles the job if the process exits.
            }
          }
        }

        if (!TERMINAL.has(next.status) && !next.cancelRequested) {
          next.startedAt = iso();
          transition(next, "running", "child process started");
          await save();
        }
      } catch (error) {
        await onExit({ code: null, signal: null, error: error.message });
      }
    } catch (error) {
      console.error("[dashboard] queue pump failed:", error);
      if (active === next) {
        next.error = `The queue could not start this job: ${error.message}`;
        next.lastError = { message: next.error, stage: next.stageLabel, at: iso(), exitCode: null };
        if (!TERMINAL.has(next.status)) transition(next, "failed", "queue start error");
        active = null;
        handles.delete(next.id);
        await save();
        settleActive();
      }
    } finally {
      pumping = false;
      if (!active && !shuttingDown) setTimeout(() => void pump(), 0).unref?.();
    }
  }

  function publicJob(job) {
    return { ...job, logs: job.logs ? job.logs.map((entry) => ({ ...entry })) : [] };
  }

  async function livePackageInfo(job) {
    const packagePresent = await campaignExists(job.campaignId);
    return { packagePresent, stagingPresent: await stagingPresent(job.campaignId) };
  }

  return {
    async init() {
      await load();
      await reconcile();
      if (!lastSavedAt) await save();
      void pump();
    },

    async list() {
      await load();
      return jobs.map(publicJob);
    },

    async get(id) {
      await load();
      const job = jobs.find((entry) => entry.id === id);
      return job ? publicJob(job) : null;
    },

    async enqueue({ brief, campaignId, options = {}, retryOf = null, attempt = 1 }) {
      await load();
      if (shuttingDown) return { status: 503, error: "The dashboard is shutting down and is not accepting new jobs." };
      if (maintenance) return { status: 503, error: "The dashboard is restoring state and is not accepting new jobs." };

      if (jobs.some((job) => job.campaignId === campaignId && NON_TERMINAL.has(job.status))) {
        return { status: 409, error: `A queued or running job already exists for ${campaignId}.` };
      }

      if (dailyLimit > 0) {
        const since = now().getTime() - 86_400_000;
        const recent = jobs.filter((job) => {
          const created = Date.parse(job.createdAt ?? "");
          return Number.isFinite(created) && created >= since;
        }).length;
        if (recent >= dailyLimit) {
          return {
            status: 429,
            error: `The daily production limit is reached (${recent}/${dailyLimit} jobs in 24 hours). Wait for the window to clear or raise DASHBOARD_MAX_JOBS_PER_DAY.`,
          };
        }
      }

      if (await campaignExists(campaignId)) {
        return {
          status: 409,
          error: `Campaign package ${campaignId} already exists. Choose a different campaign id or remove the existing package outside the dashboard.`,
        };
      }

      const id = `job-${now().getTime()}-${randomUUID().slice(0, 6)}`;
      const briefFile = `${id}-${campaignId}.json`;
      const briefPath = path.join(briefsDirectory, briefFile);
      try {
        await writeJsonAtomic(briefPath, brief);
      } catch (error) {
        return { status: 500, error: `The saved brief could not be written: ${error.message}` };
      }

      const job = {
        schemaVersion: 2,
        id,
        campaignId,
        briefPath,
        briefFile,
        retryOf: retryOf ?? null,
        attempt: Number(attempt) || 1,
        options: {
          creative: options.creative !== false,
          offline: Boolean(options.offline),
          acquire: Boolean(options.acquire),
          maxDownloads: options.maxDownloads ?? null,
          concepts: options.concepts ?? 3,
          historyFile: options.historyFile ?? null,
          trendHistoryFile: options.trendHistoryFile ?? null,
          usageFile: options.usageFile ?? null,
          avoidAssetsFile: options.avoidAssetsFile ?? null,
        },
        status: "queued",
        createdAt: iso(),
        queuedAt: iso(),
        startingAt: null,
        startedAt: null,
        finishedAt: null,
        updatedAt: iso(),
        progress: 0,
        stageIndex: 0,
        stageTotal: 7,
        stageLabel: "Queued",
        logs: [{ at: iso(), line: `Queued by dashboard instance ${instanceId}.`, stream: "system" }],
        statusHistory: [{ from: null, to: "queued", at: iso(), reason: "created" }],
        error: null,
        lastError: null,
        exitCode: null,
        signal: null,
        cancelRequested: false,
        cancelRequestedBy: null,
        cancelRequestedAt: null,
        claim: null,
        recovery: null,
        summary: null,
      };

      jobs.unshift(job);
      if (!(await save())) {
        jobs = jobs.filter((entry) => entry.id !== job.id);
        return { status: 500, error: "The job record could not be persisted. The job was not started." };
      }
      void pump();
      return { status: 202, job: publicJob(job) };
    },

    async cancel(id) {
      await load();
      const job = jobs.find((entry) => entry.id === id);
      if (!job) return { status: 404, error: "Job not found." };

      if (["succeeded", "failed", "cancelled", "interrupted"].includes(job.status)) {
        return { status: 409, error: `Job is already ${job.status}.` };
      }

      if (job.status === "queued") {
        job.cancelRequested = true;
        job.cancelRequestedBy = "operator";
        job.cancelRequestedAt = iso();
        job.finishedAt = iso();
        job.error = "Cancelled before it started.";
        job.stageLabel = "Cancelled";
        transition(job, "cancelled", "operator cancellation before start");
        await save();
        void pump();
        return { status: 200, job: publicJob(job) };
      }

      if (job.cancelRequested) return { status: 202, job: publicJob(job) };

      job.cancelRequested = true;
      job.cancelRequestedBy = "operator";
      job.cancelRequestedAt = iso();
      job.stageLabel = "Cancelling";
      transition(job, "cancelling", "operator requested cancellation");
      addLog(job, "Operator cancellation requested; terminating the child process tree.", "system");
      await save();

      try {
        handles.get(job.id)?.cancel?.({ force: false });
      } catch {
        // The close handler still settles the job if the process exits.
      }

      return { status: 202, job: publicJob(job) };
    },

    async retry(id) {
      await load();
      const original = jobs.find((entry) => entry.id === id);
      if (!original) return { status: 404, error: "Job not found." };
      if (!RETRYABLE.has(original.status)) {
        return { status: 409, error: `Only failed, cancelled or interrupted jobs can be retried (this job is ${original.status}).` };
      }
      if (original.recovery?.childAlive === true) {
        return { status: 409, error: "The recorded child process may still be alive. Terminate or verify it before retrying." };
      }
      if (jobs.some((job) => job.campaignId === original.campaignId && NON_TERMINAL.has(job.status))) {
        return { status: 409, error: `A queued or running job already exists for ${original.campaignId}.` };
      }
      if (await campaignExists(original.campaignId)) {
        return {
          status: 409,
          error: `Campaign package ${original.campaignId} now exists. Inspect it instead of retrying.`,
        };
      }

      const savedBrief = await readSavedBrief(original);
      if (!savedBrief) {
        return { status: 409, error: "The saved brief for this job is missing. Create a new campaign with the same brief." };
      }

      const result = await this.enqueue({
        brief: savedBrief.brief,
        campaignId: original.campaignId,
        options: original.options,
        retryOf: original.id,
        attempt: (Number(original.attempt) || 1) + 1,
      });

      if (result.job) {
        original.retryJobId = result.job.id;
        original.updatedAt = iso();
        await save();
      }
      return result;
    },

    async dismiss(id) {
      await load();
      const index = jobs.findIndex((entry) => entry.id === id);
      if (index === -1) return { status: 404, error: "Job not found." };
      const job = jobs[index];
      if (!TERMINAL.has(job.status)) return { status: 409, error: "Only finished jobs can be dismissed." };
      if (job.recovery?.required) {
        return { status: 409, error: "Acknowledge the recovery record before dismissing this job." };
      }
      jobs.splice(index, 1);
      await save();
      return { status: 200, dismissed: id };
    },

    async recoveryAction(id, { action, note = "" } = {}) {
      await load();
      const job = jobs.find((entry) => entry.id === id);
      if (!job) return { status: 404, error: "Job not found." };

      if (action === "terminate_process") {
        if (!job.recovery) return { status: 409, error: "This job has no recovery record." };
        const childPid = Number(job.recovery.childPid) || null;
        if (!childPid || !processAlive(childPid)) {
          job.recovery.childAlive = false;
          await save();
          return { status: 200, job: publicJob(job), message: "The recorded child process is not alive." };
        }
        if (Number.isFinite(Number(job.recovery.childProcessStartTime))) {
          const actual = (() => {
            try {
              return processStartTime(childPid);
            } catch {
              return null;
            }
          })();
          if (Number.isFinite(actual) && Math.abs(actual - Number(job.recovery.childProcessStartTime)) >= 2_000) {
            return {
              status: 409,
              error: "The recorded PID now belongs to a different process. It was not terminated.",
            };
          }
        }

        if (active?.id === id) {
          handles.get(id)?.cancel?.({ force: true });
        } else if (process.platform === "win32") {
          spawn("taskkill", ["/pid", String(childPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } else {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            // Already gone or not ours.
          }
        }
        job.recovery.lastTerminationRequestAt = iso();
        job.recovery.operatorAction = "terminate_process";
        addLog(job, `Operator requested termination of orphan pid ${childPid}.`, "system");
        await save();
        return { status: 200, job: publicJob(job), message: "Termination requested. Verify the process has exited." };
      }

      if (action === "acknowledge") {
        if (!job.recovery?.required) return { status: 409, error: "This job has no outstanding recovery record." };
        job.recovery.required = false;
        job.recovery.acknowledgedAt = iso();
        job.recovery.operatorNote = String(note ?? "").slice(0, 1000);
        job.recovery.operatorAction = "acknowledge";
        addLog(job, "Operator acknowledged the recovery record.", "system");
        await save();
        return { status: 200, job: publicJob(job) };
      }

      return { status: 400, error: "Recovery action must be terminate_process or acknowledge." };
    },

    async waitForIdle({ timeoutMs = 600_000, intervalMs = 100 } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await load();
        if (!active && !jobs.some((job) => job.status === "queued")) return true;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return false;
    },

    async shutdown({ timeoutMs = 12_000 } = {}) {
      shuttingDown = true;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await save();

      if (!active) {
        await save();
        return { status: "idle", savedAt: lastSavedAt };
      }

      const job = active;
      if (job.status !== "cancelling") {
        job.cancelRequested = true;
        job.cancelRequestedBy = "shutdown";
        job.cancelRequestedAt = iso();
        job.stageLabel = "Shutting down · terminating child";
        transition(job, "cancelling", "dashboard shutdown");
        addLog(job, "Dashboard shutdown requested; terminating the campaign process tree.", "system");
        await save();
      }

      try {
        handles.get(job.id)?.cancel?.({ force: false });
      } catch {
        // The settlement path still handles a vanished process.
      }

      const settlement = activeSettlement;
      if (settlement) {
        await Promise.race([
          settlement,
          new Promise((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      }

      if (active) {
        // The process did not confirm exit. Preserve its identity and partial
        // output; the next startup will reconcile it again.
        try {
          handles.get(job.id)?.cancel?.({ force: true });
        } catch {
          // Best effort.
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        const childPid = Number(job.claim?.childPid) || null;
        await markInterrupted(job, {
          reason: `The dashboard shuts down while job ${job.id} is still active. Its child process may still be alive; the job is interrupted and must be reviewed on restart.`,
          childPid,
          childAlive: childPid ? processAlive(childPid) : false,
          packagePresent: await campaignExists(job.campaignId),
          stagingPresent: await stagingPresent(job.campaignId),
        });
        handles.delete(job.id);
        active = null;
        await save();
        settleActive();
      }

      return { status: "stopped", savedAt: lastSavedAt, job: publicJob(job) };
    },

    isIdle() {
      return !active && !jobs.some((job) => job.status === "queued");
    },

    isShuttingDown() {
      return shuttingDown;
    },

    beginMaintenance() {
      if (!this.isIdle()) return false;
      maintenance = true;
      return true;
    },

    endMaintenance({ resume = false } = {}) {
      maintenance = false;
      if (resume) void pump();
    },

    async reloadFromDisk({ resume = false } = {}) {
      if (active) return { status: 409, error: "The queue has an active job. Restore is not allowed." };
      loaded = false;
      jobs = [];
      storageWarning = null;
      await load();
      await save();
      if (resume) void pump();
      return { status: 200, jobs: jobs.length };
    },

    getDiagnostics() {
      return {
        instanceId,
        shuttingDown,
        maintenance,
        paused,
        pausedAt,
        pausedBy,
        maxJobsPerDay: dailyLimit,
        activeJobId: active?.id ?? null,
        queued: jobs.filter((job) => job.status === "queued").length,
        lastSavedAt,
        lastSaveError,
        storageWarning,
        reconciledAt,
      };
    },

    async livePackageInfo(id) {
      await load();
      const job = jobs.find((entry) => entry.id === id);
      return job ? livePackageInfo(job) : null;
    },

    async pause({ by = "operator" } = {}) {
      await load();
      if (!paused) {
        paused = true;
        pausedAt = iso();
        pausedBy = String(by).slice(0, 80);
        await save();
      }
      return { status: 200, control: this.controlState() };
    },

    async resume({ by = "operator" } = {}) {
      await load();
      if (paused) {
        paused = false;
        pausedAt = null;
        pausedBy = String(by).slice(0, 80);
        await save();
      }
      void pump();
      return { status: 200, control: this.controlState() };
    },

    controlState() {
      return {
        paused,
        pausedAt,
        pausedBy,
        activeJobId: active?.id ?? null,
        queued: jobs.filter((job) => job.status === "queued").length,
        maxJobsPerDay: dailyLimit,
      };
    },
  };
}
