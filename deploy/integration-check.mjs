/**
 * Local headless-runner integration check.
 *
 * This is not a unit test. It runs the real pipeline:
 *   1. a real campaign brief from a previous campaign,
 *   2. the real `services/orchestrator/src/campaign.mjs` process,
 *   3. a real FFmpeg render that must produce a verified MP4,
 *   4. the real publication gate, which must refuse,
 *   5. a second runner invocation against the same Git state branch,
 *   6. duplicate-publication prevention using the real ledger decision.
 *
 * Isolation: a temporary bare Git repository is created under
 * `exports/.integration/<run>`. No network, no Cloudflare, no platform call,
 * no DNS, no commit to the project repository.
 *
 * Usage: node deploy/integration-check.mjs
 */

import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { createGitState } from "../services/remote-batch/src/git-state.mjs";
import { createRunner } from "../services/remote-batch/src/runner.mjs";
import { createCampaignProcess, publishThroughGate } from "../services/remote-batch/src/main.mjs";
import { publicationId } from "../services/remote-batch/src/idempotency.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const WORK = path.join(ROOT, "exports", ".integration", STAMP);
const STATE_CLONE = path.join(WORK, "state-clone");
const BARE = path.join(WORK, "state.git");
const OUT_ROOT = path.join(WORK, "campaigns");
const BRIEF_SOURCE = path.join(ROOT, "exports", "campaigns", "clearskin-73-control-centre-demo", "brief.json");

const checks = [];
function check(name, passed, detail) {
  checks.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function git(args, { cwd } = {}) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? 1 : 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

function identityGit(args, options = {}) {
  return git(["-c", "user.name=Studio Batch", "-c", "user.email=batch@example.invalid", ...args], options);
}

function probe(file) {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve({ error: String(error.message) });
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          resolve({ error: `ffprobe output was not JSON: ${parseError.message}` });
        }
      },
    );
  });
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  await mkdir(WORK, { recursive: true });

  // 1. Isolated state remote: a local bare repository, no network.
  const bare = await git(["init", "--bare", "--quiet", BARE]);
  check("isolated bare state repository created", bare.code === 0, BARE.replace(ROOT, "."));

  const state = createGitState({
    directory: STATE_CLONE,
    branch: "studio-state",
    remote: BARE,
    git: identityGit,
    sleep: async () => {},
  });

  const brief = JSON.parse(await readFile(BRIEF_SOURCE, "utf8"));
  check("real campaign brief loaded", brief.brand === "clearskin-ai" && Boolean(brief.campaignId), brief.campaignId);

  const campaignId = brief.campaignId;
  const publicationIds = ["tiktok", "instagram", "youtube"].map((platform) =>
    publicationId({ brandId: brief.brand, platform, campaignId }),
  );

  // 2. Seed the queue in the state branch.
  const seeded = await state.updateDocument(
    "studio-state.json",
    (current) => ({
      next: {
        ...(current ?? {}),
        schemaVersion: 1,
        queue: {
          campaigns: [
            {
              campaignId,
              brandId: brief.brand,
              status: "queued",
              dueAt: new Date(Date.now() - 60_000).toISOString(),
              attempts: 0,
              platforms: ["tiktok", "instagram", "youtube"],
              brief,
              options: { creative: true, offline: true },
            },
          ],
          publications: [],
        },
        counters: {},
        ledger: {},
        paused: null,
      },
      result: { changed: true },
    }),
    { message: "test: seed queue" },
  );
  check("queue seeded into the state branch", seeded.ok === true, seeded.sha ?? seeded.error);

  // 3. Track every publish attempt so "no duplicate" is measured, not assumed.
  const publishCalls = [];
  const publish = async (input) => {
    publishCalls.push(input.publication.platform);
    return publishThroughGate(input);
  };

  const runner = createRunner({
    state,
    leaseOwner: `integration-${STAMP}`,
    leaseTtlMs: 3_600_000,
    quotaInput: async () => ({
      actions: { usedMinutes: 0, includedMinutes: 2000 },
      kv: { usedBytes: 0, limitBytes: 1024 ** 3, writesUsed: 0, writesLimit: 1000 },
    }),
    runCampaign: createCampaignProcess({ outRoot: OUT_ROOT, timeoutMs: 20 * 60 * 1000 }),
    publish,
    now: () => new Date(),
    dryRun: false,
    platforms: ["tiktok", "instagram", "youtube"],
    logger: () => {},
    limits: { perPlatformPerDay: 5, totalPerDay: 10 },
  });

  // 4. First real run: orchestrator + FFmpeg.
  console.log("\nRunning the real campaign pipeline. This takes a few minutes.\n");
  const first = await runner.runOnce();

  check("first run completed", first.status === "ok", first.status);
  check("campaign rendered", first.campaigns?.[0]?.status === "rendered", JSON.stringify(first.campaigns?.[0] ?? {}));

  const packageDir = path.join(OUT_ROOT, campaignId);
  const manifest = await readJson(path.join(packageDir, "campaign-manifest.json"));
  const quality = await readJson(path.join(packageDir, "creative-quality.json"));
  const audioProvenance = await readJson(path.join(packageDir, "audio", "creative-audio-provenance.json"));
  const approval = await readJson(path.join(packageDir, "approval.json"));

  check("package manifest written", Boolean(manifest), manifest ? `schema v${manifest.schemaVersion ?? "?"}` : "missing");
  check("creative quality report written", Boolean(quality), quality?.status ?? quality?.verdict ?? "present");
  check("audio provenance written", Boolean(audioProvenance), audioProvenance ? "present" : "missing");
  check(
    "the approval record is an open gate, not an approval",
    approval !== null && approval.publishingApproved === false && approval.publishable === false && approval.publishingEnabled === false,
    `${approval?.openGates?.length ?? 0} open gate(s), publishingEnabled=${approval?.publishingEnabled}`,
  );

  // 5. Find and verify the MP4.
  let renderDir = null;
  try {
    renderDir = path.join(packageDir, "render");
    const files = await readdir(renderDir);
    const videos = files.filter((name) => name.endsWith(".mp4"));
    check("a rendered MP4 exists", videos.length > 0, videos[0] ?? "none");
    if (videos.length) {
      const videoPath = path.join(renderDir, videos[0]);
      const info = await stat(videoPath);
      check("the MP4 has bytes", info.size > 100_000, `${info.size} bytes`);

      const metadata = await probe(videoPath);
      const stream = metadata.streams?.find((entry) => entry.codec_type === "video");
      check("ffprobe reads the MP4", Boolean(stream), metadata.error ?? "ok");
      if (stream) {
        check("resolution is 1080x1920", stream.width === 1080 && stream.height === 1920, `${stream.width}x${stream.height}`);
        check("duration is a valid short format (15-25 s)", Number(metadata.format?.duration) >= 15 && Number(metadata.format?.duration) <= 25, `${metadata.format?.duration}s`);
      }

      // 6. Provenance and attribution inside the package.
      const manifestText = JSON.stringify(manifest ?? {});
      check(
        "manifest records footage provenance and licence",
        /licenseSource|licenseFamily/.test(manifestText) && /creator/.test(manifestText),
        "licence and creator fields present",
      );
      check("manifest records a content hash", /sha256/.test(manifestText), "sha256 field present");
    }
  } catch (error) {
    check("render directory is readable", false, String(error.message));
  }

  // 7. The gate must have refused on every platform.
  check("every platform was attempted once", publishCalls.length === 3, publishCalls.join(", "));
  const blocked = (first.publishing ?? []).every((entry) => entry.action === "blocked_or_failed");
  check("the publication gate stayed closed for all platforms", blocked, JSON.stringify(first.publishing ?? []));

  const stateAfterFirst = await state.readDocument("studio-state.json", null);
  const ledgerAfterFirst = stateAfterFirst.value?.ledger ?? {};
  check(
    "publication attempts recorded in the ledger",
    publicationIds.every((id) => ledgerAfterFirst[id]),
    Object.keys(ledgerAfterFirst).length + " records",
  );
  check(
    "no publication is marked published",
    Object.values(ledgerAfterFirst).every((record) => record.state !== "published"),
    "all attempts are non-published",
  );

  // 8. Second run: state must survive and no work must be repeated.
  const second = await runner.runOnce();
  const stateAfterSecond = await state.readDocument("studio-state.json", null);
  const campaignsAfter = stateAfterSecond.value?.queue?.campaigns ?? [];

  check("second run completed", second.status === "ok", second.status);
  check("the queue record survived", campaignsAfter.length === 1, `${campaignsAfter.length} record(s)`);
  check("the rendered campaign was not run again", campaignsAfter[0]?.status === "rendered", campaignsAfter[0]?.status);
  check("the ledger survived the second run", Object.keys(stateAfterSecond.value?.ledger ?? {}).length === publicationIds.length, "same count");
  check("the second run sent no new publication", second.publishing.length === 0, `${second.publishing.length} attempt(s)`);

  // 9. Duplicate prevention, simulated run: same runner code, in-memory state,
  //    and a campaign step that finishes at once so no second render is needed.
  const memoryState = {
    document: {
      schemaVersion: 1,
      queue: {
        campaigns: [
          {
            campaignId,
            brandId: brief.brand,
            status: "queued",
            dueAt: new Date(Date.now() - 60_000).toISOString(),
            attempts: 0,
            platforms: ["tiktok", "instagram", "youtube"],
          },
        ],
        publications: [],
      },
      counters: {},
      ledger: {
        [publicationIds[0]]: {
          state: "published",
          platform: "tiktok",
          platformPostId: "integration-simulated-post",
          attempts: 1,
          updatedAt: new Date().toISOString(),
        },
      },
      paused: null,
    },
    async acquireLease() { return { acquired: true, lease: { sequence: 1 } }; },
    async releaseLease() { return { released: true }; },
    async readDocument() { return { value: structuredClone(this.document) }; },
    async updateDocument(file, mutator) {
      const outcome = mutator(structuredClone(this.document));
      if (outcome?.next) this.document = outcome.next;
      return { ok: true, result: outcome?.result ?? { changed: false } };
    },
  };

  const simulatedPublish = [];
  const simulation = createRunner({
    state: memoryState,
    leaseOwner: "integration-simulated",
    quotaInput: async () => ({ actions: { usedMinutes: 0, includedMinutes: 2000 } }),
    runCampaign: async () => ({ status: "succeeded", render: null }),
    publish: async ({ publication }) => {
      simulatedPublish.push(publication.platform);
      return publishThroughGate({ publication });
    },
    dryRun: false,
    limits: { perPlatformPerDay: 5, totalPerDay: 10 },
    logger: () => {},
  });

  const fourth = await simulation.runOnce();
  const fourthActions = fourth.publishing ?? [];

  check(
    "a published record is skipped, not re-sent",
    fourthActions[0]?.action === "skip_published",
    fourthActions[0]?.action ?? "no action",
  );
  check(
    "the already-published platform was not called again",
    !simulatedPublish.includes("tiktok"),
    simulatedPublish.length ? simulatedPublish.join(", ") : "no calls",
  );
  check(
    "the other platforms were attempted and refused by the gate",
    simulatedPublish.length === 2 && fourthActions.slice(1).every((entry) => entry.action === "blocked_or_failed"),
    `platforms attempted: ${simulatedPublish.join(", ") || "none"}`,
  );
  check(
    "a second identical simulated run sends nothing",
    (await simulation.runOnce()).publishing.length === 0 && simulatedPublish.length === 2,
    "no further calls",
  );

  // 10. The state branch holds the work, not the working tree.
  const remoteCheck = await git(["-C", BARE, "log", "--oneline", "studio-state"]);
  check("the state branch has commits", remoteCheck.code === 0 && remoteCheck.stdout.trim().length > 0, remoteCheck.stdout.split("\n").length + " commit(s)");
  const tracked = await git(["-C", BARE, "ls-tree", "-r", "--name-only", "studio-state"]);
  check("state branch holds JSON only", tracked.code === 0 && !/\.mp4$/i.test(tracked.stdout), tracked.stdout.trim().split("\n").join(", "));

  const failed = checks.filter((entry) => !entry.passed);
  const report = {
    status: failed.length ? "failed" : "passed",
    workDirectory: WORK.replace(ROOT, "."),
    campaignId,
    brief: { brand: brief.brand, objective: brief.objective, platforms: brief.platforms },
    checks,
    runs: {
      first: { status: first.status, campaigns: first.campaigns, publishing: first.publishing },
      second: { status: second.status, publishing: second.publishing },
      simulatedDuplicateGuard: { status: fourth.status, publishing: fourth.publishing },
    },
    generatedAt: new Date().toISOString(),
  };

  await writeFile(path.join(WORK, "integration-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`\n${failed.length ? "FAILED" : "PASSED"}: ${checks.length - failed.length}/${checks.length} checks`);
  console.log(`Report: ${path.join(WORK, "integration-report.json").replace(ROOT, ".")}`);

  if (failed.length) {
    console.log("\nFailures:");
    for (const entry of failed) console.log(`- ${entry.name}: ${entry.detail}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("integration check crashed:", error?.message ?? error);
  process.exitCode = 1;
});
