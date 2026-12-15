import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createBackup, listBackups, restoreBackup, validateBackup } from "../server/backup.mjs";
import { acquireInstanceLock } from "../server/instance-lock.mjs";
import { createJobQueue, createSpawnRunner } from "../server/jobs.mjs";
import { isProcessAlive } from "../../../services/orchestrator/src/process-control.mjs";

const cleanups = [];

function fixtureName(label) {
  return `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function createHarness({ runner, processAlive, processStartTime } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-reliability-"));
  const dataDir = path.join(root, "apps", "dashboard", "data");
  const outRoot = path.join(root, "exports", "campaigns");
  await mkdir(dataDir, { recursive: true });
  await mkdir(outRoot, { recursive: true });
  const packages = new Set();

  async function writePackage(campaignId) {
    const directory = path.join(outRoot, campaignId);
    await mkdir(path.join(directory, "render"), { recursive: true });
    await writeFile(path.join(directory, "render", "video.mp4"), "verified-video-bytes", "utf8");
    await writeJson(path.join(directory, "campaign-manifest.json"), {
      campaignId,
      render: { videoFile: "render/video.mp4", verified: true, properties: { durationSeconds: 12 } },
    });
    await writeJson(path.join(directory, "creative-quality.json"), { overall: 91 });
    await writeJson(path.join(directory, "campaign-status.json"), { current: "approval_required" });
    packages.add(campaignId);
    return directory;
  }

  async function campaignExists(campaignId) {
    if (packages.has(campaignId)) return true;
    try {
      return (await stat(path.join(outRoot, campaignId))).isDirectory();
    } catch {
      return false;
    }
  }

  async function campaignInspect(campaignId) {
    if (!(await campaignExists(campaignId))) return null;
    const directory = path.join(outRoot, campaignId);
    const manifest = JSON.parse(await readFile(path.join(directory, "campaign-manifest.json"), "utf8"));
    const quality = JSON.parse(await readFile(path.join(directory, "creative-quality.json"), "utf8"));
    return {
      summary: { absoluteDirectory: directory, status: "approval_required", qualityOverall: quality.overall },
      manifest,
      quality,
    };
  }

  const queue = createJobQueue({
    projectRoot: root,
    dataDir,
    outRoot,
    runner: runner ?? (() => {
      throw new Error("No runner supplied.");
    }),
    campaignExists,
    campaignInspect,
    processAlive,
    processStartTime,
    instanceId: `test-${fixtureName("worker")}`,
  });
  await queue.init();

  async function writeBrief(campaignId, extra = {}) {
    const briefPath = path.join(dataDir, "briefs", `${fixtureName(campaignId)}.json`);
    await writeJson(briefPath, {
      campaignId,
      productOrTopic: "reliability fixture",
      brand: "acme",
      objective: "education",
      audience: "test",
      platforms: ["tiktok"],
      category: "skincare",
      ...extra,
    });
    return briefPath;
  }

  async function persistJobs(jobs) {
    await writeJson(path.join(dataDir, "jobs.json"), { schemaVersion: 2, jobs });
  }

  const harness = {
    root,
    dataDir,
    outRoot,
    queue,
    packages,
    writePackage,
    campaignExists,
    writeBrief,
    persistJobs,
    async close() {
      await queue.shutdown({ timeoutMs: 200 }).catch(() => {});
      await rm(root, { recursive: true, force: true });
    },
  };
  cleanups.push(harness.close);
  return harness;
}

function persistedJob({ id = "job-fixture", campaignId, briefPath, status, claim = null, progress = 0 }) {
  return {
    schemaVersion: 2,
    id,
    campaignId,
    briefPath,
    briefFile: path.basename(briefPath),
    options: { creative: true, offline: true, acquire: false, maxDownloads: null, concepts: 3 },
    status,
    createdAt: "2026-12-13T10:00:00.000Z",
    queuedAt: "2026-12-13T10:00:00.000Z",
    startingAt: status === "starting" ? "2026-12-13T10:00:01.000Z" : null,
    startedAt: ["running", "cancelling"].includes(status) ? "2026-12-13T10:00:02.000Z" : null,
    finishedAt: null,
    updatedAt: "2026-12-13T10:00:02.000Z",
    progress,
    stageIndex: 3,
    stageTotal: 7,
    stageLabel: "Creative plan",
    logs: [{ at: "2026-12-13T10:00:02.000Z", line: "[3/7] Creative plan", stream: "stdout" }],
    statusHistory: [{ from: null, to: status, at: "2026-12-13T10:00:00.000Z", reason: "fixture" }],
    error: null,
    lastError: null,
    exitCode: null,
    signal: null,
    cancelRequested: false,
    cancelRequestedBy: null,
    cancelRequestedAt: null,
    claim,
    recovery: null,
    summary: null,
  };
}

async function waitForJob(queue, id, predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await queue.get(id);
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${id}: ${JSON.stringify(last)}`);
}

test.after(async () => {
  for (const cleanup of cleanups.reverse()) {
    await cleanup().catch(() => {});
  }
});

test("1. normal job completion persists real states and a verified summary", async (t) => {
  let harness;
  const runner = ({ onLog, onExit }) => {
    void (async () => {
      onLog("[1/7] Research", "stdout");
      onLog("[7/7] Manifest and approval", "stdout");
      await harness.writePackage("normal-campaign");
      onLog("CAMPAIGN PACKAGE COMPLETE", "stdout");
      onExit({ code: 0, signal: null, error: null });
    })();
    return { pid: null };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());

  const briefPath = await harness.writeBrief("normal-campaign");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const result = await harness.queue.enqueue({ brief, campaignId: "normal-campaign", options: { offline: true } });
  assert.equal(result.status, 202);
  const job = await waitForJob(harness.queue, result.job.id, (entry) => entry.status === "succeeded");

  assert.equal(job.progress, 100);
  assert.equal(job.summary.qualityOverall, 91);
  assert.deepEqual(
    job.statusHistory.map((entry) => entry.to),
    ["queued", "starting", "running", "succeeded"],
  );
  assert.ok(job.logs.some((entry) => entry.line.includes("[1/7]")));
  assert.equal(job.recovery, null);
});

test("2. restart restores a safe queued job and does not duplicate it", async (t) => {
  let harness;
  let runs = 0;
  const runner = ({ onExit }) => {
    runs += 1;
    void (async () => {
      await harness.writePackage("queued-restart");
      onExit({ code: 0, signal: null, error: null });
    })();
    return { pid: null };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("queued-restart");
  await harness.persistJobs([
    persistedJob({ id: "job-queued-restart", campaignId: "queued-restart", briefPath, status: "queued" }),
  ]);

  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner,
    campaignExists: harness.campaignExists,
    campaignInspect: async (id) => (harness.packages.has(id) ? { manifest: { render: { videoFile: "render/video.mp4", verified: true } } } : null),
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();
  const job = await waitForJob(restarted, "job-queued-restart", (entry) => entry.status === "succeeded");
  assert.equal(runs, 1);
  assert.equal(job.recovery, null);
  assert.equal(job.claim.childPid, null);
});

test("3. restart reconciles a running job against a live child as interrupted", async (t) => {
  let harness;
  let runs = 0;
  harness = await createHarness({
    runner: () => {
      runs += 1;
      return { pid: null };
    },
    processAlive: (pid) => pid === 424242,
    processStartTime: () => 1_000_000,
  });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("running-restart");
  await harness.persistJobs([
    persistedJob({
      id: "job-running-restart",
      campaignId: "running-restart",
      briefPath,
      status: "running",
      progress: 42,
      claim: { instanceId: "dead-dashboard", childPid: 424242, childProcessStartTime: 1_000_000 },
    }),
  ]);

  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner: () => {
      runs += 1;
      return { pid: null };
    },
    campaignExists: harness.campaignExists,
    campaignInspect: async () => null,
    processAlive: (pid) => pid === 424242,
    processStartTime: () => 1_000_000,
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();
  const job = await restarted.get("job-running-restart");

  assert.equal(job.status, "interrupted");
  assert.equal(job.progress, 42);
  assert.equal(job.recovery.required, true);
  assert.equal(job.recovery.childAlive, true);
  assert.equal(job.recovery.childPid, 424242);
  assert.match(job.error, /child process.*still alive/i);
  assert.equal(runs, 0, "an interrupted job must not rerun automatically");
});

test("4. a child crash becomes failed with the observed exit and error text", async (t) => {
  let harness;
  const runner = ({ onLog, onExit }) => {
    void (async () => {
      onLog("CAMPAIGN FAILED: simulated child crash", "stderr");
      onExit({ code: 7, signal: null, error: null });
    })();
    return { pid: null };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("crash-campaign");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const result = await harness.queue.enqueue({ brief, campaignId: "crash-campaign", options: { offline: true } });
  const job = await waitForJob(harness.queue, result.job.id, (entry) => entry.status === "failed");

  assert.equal(job.exitCode, 7);
  assert.match(job.error, /simulated child crash/);
  assert.equal(job.lastError.exitCode, 7);
});

test("5. Windows-compatible cancellation terminates a real child process tree", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-process-tree-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = path.join(root, "services", "orchestrator", "src", "campaign.mjs");
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(
    script,
    "console.log('[1/7] waiting for termination'); setInterval(() => {}, 1000);\n",
    "utf8",
  );
  const briefPath = path.join(root, "brief.json");
  await writeFile(briefPath, "{}", "utf8");
  const outRoot = path.join(root, "exports");
  await mkdir(outRoot, { recursive: true });

  const runner = createSpawnRunner({ projectRoot: root, outRoot });
  const exit = new Promise((resolve) => {
    const handle = runner({
      briefPath,
      options: { offline: true },
      onLog: () => {},
      onExit: (result) => resolve(result),
    });
    setTimeout(() => handle.cancel({ force: true }), 250);
  });
  const result = await Promise.race([
    exit,
    new Promise((_, reject) => setTimeout(() => reject(new Error("child did not terminate")), 8_000)),
  ]);
  assert.ok(result.code !== 0 || result.signal, "termination must be observable");
  if (process.platform === "win32") {
    assert.ok(["SIGTERM", "SIGKILL", null].includes(result.signal));
  }
});

test("6. duplicate execution is refused while a job is live", async (t) => {
  let harness;
  let runs = 0;
  const runner = ({ onExit }) => {
    runs += 1;
    return {
      pid: null,
      cancel() {
        onExit({ code: null, signal: "SIGTERM", error: null });
      },
    };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("duplicate-campaign");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const first = await harness.queue.enqueue({ brief, campaignId: "duplicate-campaign", options: { offline: true } });
  await waitForJob(harness.queue, first.job.id, (entry) => entry.status === "running");
  const second = await harness.queue.enqueue({ brief, campaignId: "duplicate-campaign", options: { offline: true } });

  assert.equal(second.status, 409);
  assert.equal(runs, 1);
  const retry = await harness.queue.retry(first.job.id);
  assert.equal(retry.status, 409);
  await harness.queue.cancel(first.job.id);
  await waitForJob(harness.queue, first.job.id, (entry) => entry.status === "cancelled");
});

test("7. retry after failure creates a new linked job and persists the link", async (t) => {
  let harness;
  let attempts = 0;
  const runner = ({ onExit }) => {
    attempts += 1;
    void (async () => {
      if (attempts === 1) {
        onExit({ code: 1, signal: null, error: null });
        return;
      }
      await harness.writePackage("retry-campaign");
      onExit({ code: 0, signal: null, error: null });
    })();
    return { pid: null };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("retry-campaign");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const first = await harness.queue.enqueue({ brief, campaignId: "retry-campaign", options: { offline: true } });
  await waitForJob(harness.queue, first.job.id, (entry) => entry.status === "failed");

  const retried = await harness.queue.retry(first.job.id);
  assert.equal(retried.status, 202);
  assert.equal(retried.job.retryOf, first.job.id);
  await waitForJob(harness.queue, retried.job.id, (entry) => entry.status === "succeeded");
  const original = await harness.queue.get(first.job.id);
  assert.equal(original.retryJobId, retried.job.id);
  const onDisk = JSON.parse(await readFile(path.join(harness.dataDir, "jobs.json"), "utf8"));
  assert.equal(onDisk.jobs.find((job) => job.id === retried.job.id).retryOf, first.job.id);
});

test("8. operator cancellation is explicit and ends in cancelled", async (t) => {
  let harness;
  const runner = ({ onExit }) => {
    return {
      pid: null,
      cancel() {
        onExit({ code: null, signal: "SIGTERM", error: null });
      },
    };
  };
  harness = await createHarness({ runner });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("cancel-reliability");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const created = await harness.queue.enqueue({ brief, campaignId: "cancel-reliability", options: { offline: true } });
  await waitForJob(harness.queue, created.job.id, (entry) => entry.status === "running");
  const request = await harness.queue.cancel(created.job.id);
  assert.equal(request.status, 202);
  assert.ok(["cancelling", "cancelled"].includes(request.job.status));
  const job = await waitForJob(harness.queue, created.job.id, (entry) => entry.status === "cancelled");
  assert.match(job.error, /Cancelled by the operator/);
  assert.ok(job.statusHistory.some((entry) => entry.to === "cancelling"));
});

test("9. corrupt persisted state is preserved and never read as success", async (t) => {
  const harness = await createHarness({ runner: () => ({ pid: null }) });
  t.after(() => harness.close());
  const jobsFile = path.join(harness.dataDir, "jobs.json");
  await writeFile(jobsFile, "{this is not json", "utf8");

  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner: () => ({ pid: null }),
    campaignExists: harness.campaignExists,
    campaignInspect: async () => null,
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();

  assert.deepEqual(await restarted.list(), []);
  const diagnostics = restarted.getDiagnostics();
  assert.equal(diagnostics.storageWarning.type, "corrupt_jobs_file");
  const files = await readdir(harness.dataDir);
  assert.ok(files.some((name) => name.startsWith("jobs.corrupt-")));
});

test("10. a succeeded record with missing output becomes interrupted for review", async (t) => {
  const harness = await createHarness({ runner: () => ({ pid: null }) });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("missing-output");
  await harness.persistJobs([
    persistedJob({ id: "job-missing", campaignId: "missing-output", briefPath, status: "succeeded", progress: 100 }),
  ]);
  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner: () => ({ pid: null }),
    campaignExists: harness.campaignExists,
    campaignInspect: async () => null,
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();
  const job = await restarted.get("job-missing");

  assert.equal(job.status, "interrupted");
  assert.equal(job.outputState, "missing");
  assert.equal(job.recovery.required, true);
  assert.match(job.recovery.reason, /package is missing/i);
});

test("11. partial output after interruption is retained and reported", async (t) => {
  let harness;
  harness = await createHarness({
    runner: () => ({ pid: null }),
    processAlive: () => false,
  });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("partial-output");
  const staging = path.join(harness.outRoot, ".partial-output.staging-fixture");
  await mkdir(staging, { recursive: true });
  await writeFile(path.join(staging, "partial.json"), "partial", "utf8");
  await harness.persistJobs([
    persistedJob({
      id: "job-partial",
      campaignId: "partial-output",
      briefPath,
      status: "running",
      claim: { instanceId: "dead", childPid: 989898 },
    }),
  ]);

  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner: () => ({ pid: null }),
    campaignExists: harness.campaignExists,
    campaignInspect: async () => null,
    processAlive: () => false,
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();
  const job = await restarted.get("job-partial");

  assert.equal(job.status, "interrupted");
  assert.equal(job.recovery.stagingPresent, true);
  assert.equal(await readFile(path.join(staging, "partial.json"), "utf8"), "partial");
});

test("12. backup creation and checksum validation detect tampering", async (t) => {
  const harness = await createHarness({ runner: () => ({ pid: null }) });
  t.after(() => harness.close());
  await writeJson(path.join(harness.dataDir, "jobs.json"), {
    schemaVersion: 2,
    jobs: [persistedJob({ campaignId: "backup", briefPath: path.join(harness.dataDir, "briefs", "b.json"), status: "failed" })],
  });
  await writeJson(path.join(harness.dataDir, "reviews.json"), { schemaVersion: 1, reviews: {} });
  await writeJson(path.join(harness.dataDir, "briefs", "b.json"), { campaignId: "backup" });

  const backup = await createBackup({ dataDir: harness.dataDir, label: "test" });
  const valid = await validateBackup({ dataDir: harness.dataDir, name: backup.name });
  assert.equal(valid.valid, true);
  assert.ok(valid.files.includes("jobs.json"));
  assert.ok(valid.files.includes("briefs/b.json"));
  const listed = await listBackups({ dataDir: harness.dataDir });
  assert.equal(listed.length, 1);

  await writeFile(path.join(harness.dataDir, "backups", backup.name, "jobs.json"), "{}", "utf8");
  const invalid = await validateBackup({ dataDir: harness.dataDir, name: backup.name });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some((error) => /Checksum mismatch|does not contain a jobs array|not valid JSON/.test(error)));
});

test("13. restore into an isolated directory creates a safety backup and leaves assets alone", async (t) => {
  const harness = await createHarness({ runner: () => ({ pid: null }) });
  t.after(() => harness.close());
  const jobsFile = path.join(harness.dataDir, "jobs.json");
  const reviewsFile = path.join(harness.dataDir, "reviews.json");
  const originalJobs = { schemaVersion: 2, jobs: [{ id: "restore-job", status: "failed", campaignId: "restore" }] };
  await writeJson(jobsFile, originalJobs);
  await writeJson(reviewsFile, { schemaVersion: 1, reviews: { restore: { decision: "approved" } } });
  const packageFile = path.join(harness.outRoot, "restore", "render", "video.mp4");
  await mkdir(path.dirname(packageFile), { recursive: true });
  await writeFile(packageFile, "campaign-asset", "utf8");
  const assetDigest = createHash("sha256").update(await readFile(packageFile)).digest("hex");

  const backup = await createBackup({ dataDir: harness.dataDir, label: "before-change" });
  await writeJson(jobsFile, { schemaVersion: 2, jobs: [{ id: "different-job", status: "succeeded", campaignId: "other" }] });
  const restored = await restoreBackup({
    dataDir: harness.dataDir,
    name: backup.name,
    confirm: backup.name,
  });

  assert.ok(restored.preRestoreBackup);
  assert.notEqual(restored.preRestoreBackup, backup.name);
  assert.deepEqual(JSON.parse(await readFile(jobsFile, "utf8")), originalJobs);
  assert.equal(
    createHash("sha256").update(await readFile(packageFile)).digest("hex"),
    assetDigest,
    "campaign assets must not be restored or overwritten",
  );
  const safety = await validateBackup({ dataDir: harness.dataDir, name: restored.preRestoreBackup });
  assert.equal(safety.valid, true);
});

test("14. concurrent server ownership is refused by the instance lock", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-instance-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const first = await acquireInstanceLock({ dataDir, instanceId: "first-instance" });
  t.after(() => first.release().catch(() => {}));

  await assert.rejects(
    () => acquireInstanceLock({ dataDir, instanceId: "second-instance" }),
    (error) => error.code === "DASHBOARD_INSTANCE_LOCKED",
  );
  assert.equal(await first.release(), true);
  const second = await acquireInstanceLock({ dataDir, instanceId: "second-instance" });
  assert.equal(second.record.instanceId, "second-instance");
  await second.release();
});

test("15. startup reconciliation does not modify a completed package", async (t) => {
  const harness = await createHarness({ runner: () => ({ pid: null }) });
  t.after(() => harness.close());
  const packageDirectory = await harness.writePackage("completed-package");
  const video = path.join(packageDirectory, "render", "video.mp4");
  const manifest = path.join(packageDirectory, "campaign-manifest.json");
  const before = await Promise.all([
    readFile(video, "utf8"),
    readFile(manifest, "utf8"),
    stat(video),
    stat(manifest),
  ]);
  const briefPath = await harness.writeBrief("completed-package");
  await harness.persistJobs([
    persistedJob({ id: "job-completed", campaignId: "completed-package", briefPath, status: "succeeded", progress: 100 }),
  ]);

  const restarted = createJobQueue({
    projectRoot: harness.root,
    dataDir: harness.dataDir,
    outRoot: harness.outRoot,
    runner: () => ({ pid: null }),
    campaignExists: harness.campaignExists,
    campaignInspect: async (id) => {
      if (!harness.packages.has(id)) return null;
      return {
        summary: { absoluteDirectory: packageDirectory },
        manifest: JSON.parse(await readFile(manifest, "utf8")),
        quality: { overall: 91 },
      };
    },
  });
  t.after(() => restarted.shutdown({ timeoutMs: 200 }).catch(() => {}));
  await restarted.init();
  const job = await restarted.get("job-completed");

  const afterState = await Promise.all([
    readFile(video, "utf8"),
    readFile(manifest, "utf8"),
    stat(video),
    stat(manifest),
  ]);
  assert.equal(job.status, "succeeded");
  assert.equal(job.recovery, null);
  assert.deepEqual(afterState.map((value) => (value?.mtimeMs ?? value)), before.map((value) => (value?.mtimeMs ?? value)));
});

test("16. shutdown does not falsely complete an active job", async (t) => {
  let harness;
  harness = await createHarness({
    runner: () => ({ pid: 777777 }),
    processAlive: (pid) => pid === 777777,
    processStartTime: () => null,
  });
  t.after(() => harness.close());
  const briefPath = await harness.writeBrief("shutdown-campaign");
  const brief = JSON.parse(await readFile(briefPath, "utf8"));
  const created = await harness.queue.enqueue({ brief, campaignId: "shutdown-campaign", options: { offline: true } });
  await waitForJob(harness.queue, created.job.id, (entry) => entry.status === "running");

  await harness.queue.shutdown({ timeoutMs: 100 });
  const job = await harness.queue.get(created.job.id);
  assert.equal(job.status, "interrupted");
  assert.equal(job.recovery.required, true);
  assert.match(job.recovery.reason, /shuts down|restart/i);
  assert.notEqual(job.status, "succeeded");
});
