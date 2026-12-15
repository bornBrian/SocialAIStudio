import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runCampaign, commitStaging } from "./campaign.mjs";
import { writeJsonAtomic } from "./fs-utils.mjs";
import { StageTimeoutError } from "./process-control.mjs";
import {
  brief,
  fakeDeps,
  lifecycleDirectories,
  snapshotTree,
  treeDigest,
} from "./test-support.mjs";

const NOW = new Date("2026-12-12T10:00:00Z");

async function buildPrevious(outRoot) {
  await runCampaign({
    brief,
    outRoot,
    lockPath: path.join(outRoot, ".test.lock"),
    deps: fakeDeps(),
    now: NOW,
    logger: () => {},
  });
}

async function assertPreserved(outRoot, snapshot) {
  const packageDirectory = path.join(outRoot, brief.campaignId);
  const after = await snapshotTree(packageDirectory);

  assert.equal(
    treeDigest(after),
    treeDigest(snapshot),
    "previous package must remain byte-identical after a failed replacement",
  );

  const manifest = JSON.parse(
    await readFile(path.join(packageDirectory, "campaign-manifest.json"), "utf8"),
  );

  await access(path.join(packageDirectory, manifest.render.videoFile));
  await access(path.join(packageDirectory, manifest.render.provenanceFile));

  assert.deepEqual(
    await lifecycleDirectories(outRoot, brief.campaignId),
    [],
    "no staging or backup directory may be left behind",
  );
}

test("every injected replacement failure preserves the previous package", async (t) => {
  const failures = [
    {
      name: "research",
      deps: {
        gatherResearch: async () => {
          throw new Error("research source unavailable");
        },
      },
      pattern: /research source unavailable/,
    },
    {
      name: "media acquisition",
      deps: {
        runAcquisitionWorkflow: async () => {
          throw new Error("acquisition failed before any download was promoted");
        },
      },
      options: { acquire: true },
      pattern: /acquisition failed/,
    },
    {
      name: "media selection",
      deps: {
        runMediaStages: async () => {
          throw new Error("selection stage failed");
        },
      },
      pattern: /selection stage failed/,
    },
    {
      name: "rendering",
      deps: {
        runRenderStage: async () => {
          throw new Error("renderer exited 1");
        },
      },
      pattern: /renderer exited 1/,
    },
    {
      name: "ffprobe verification",
      deps: {
        verifyRender: async () => {
          throw new Error("ffprobe stage failed");
        },
      },
      pattern: /ffprobe stage failed/,
    },
    {
      name: "manifest writing",
      deps: {
        writeJson: async (file, value) => {
          if (String(file).endsWith("campaign-manifest.json")) {
            throw new Error("manifest write failed");
          }
          await writeJsonAtomic(file, value);
        },
      },
      pattern: /manifest write failed/,
    },
    {
      name: "package verification",
      deps: {
        verifyPackage: async () => {
          throw new Error("package verification failed");
        },
      },
      pattern: /package verification failed/,
    },
  ];

  for (const failure of failures) {
    await t.test(failure.name, async () => {
      const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-txn-"));
      await buildPrevious(outRoot);

      const packageDirectory = path.join(outRoot, brief.campaignId);
      const snapshot = await snapshotTree(packageDirectory);

      await assert.rejects(
        () =>
          runCampaign({
            brief,
            outRoot,
            lockPath: path.join(outRoot, ".test.lock"),
            deps: fakeDeps(failure.deps),
            now: new Date(NOW.getTime() + 3_600_000),
            logger: () => {},
            options: { overwrite: true, ...(failure.options ?? {}) },
          }),
        failure.pattern,
      );

      await assertPreserved(outRoot, snapshot);
    });
  }
});

test("a timed-out media stage cannot produce or replace a package", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-txn-"));
  await buildPrevious(outRoot);

  const packageDirectory = path.join(outRoot, brief.campaignId);
  const snapshot = await snapshotTree(packageDirectory);

  await assert.rejects(
    () =>
      runCampaign({
        brief,
        outRoot,
        lockPath: path.join(outRoot, ".test.lock"),
        deps: fakeDeps({
          runMediaStages: async () => {
            throw new StageTimeoutError({
              label: "Media selection (existing selector)",
              command: "node src/select-media.mjs skincare",
              timeoutMs: 100,
              graceMs: 50,
            });
          },
        }),
        now: NOW,
        logger: () => {},
        options: { overwrite: true },
      }),
    (error) => {
      assert.equal(error.name, "StageTimeoutError");
      assert.equal(error.timedOut, true);
      return true;
    },
  );

  await assertPreserved(outRoot, snapshot);
});

test("a successful overwrite replaces the package only after verification", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-txn-"));
  await buildPrevious(outRoot);

  const packageDirectory = path.join(outRoot, brief.campaignId);
  const before = await snapshotTree(packageDirectory);
  const beforeManifest = JSON.parse(
    await readFile(path.join(packageDirectory, "campaign-manifest.json"), "utf8"),
  );

  const result = await runCampaign({
    brief,
    outRoot,
    lockPath: path.join(outRoot, ".test.lock"),
    deps: fakeDeps(),
    now: new Date(NOW.getTime() + 3_600_000),
    logger: () => {},
    options: { overwrite: true },
  });

  const after = await snapshotTree(packageDirectory);

  assert.notEqual(treeDigest(after), treeDigest(before));
  assert.ok(after.some((file) => file.relative === "campaign-manifest.json"));
  assert.equal(after.some((file) => file.relative === "render/stale.mp4"), false);

  const afterManifest = JSON.parse(
    await readFile(path.join(packageDirectory, "campaign-manifest.json"), "utf8"),
  );

  assert.notEqual(afterManifest.generatedAt, beforeManifest.generatedAt);
  assert.equal(afterManifest.campaignId, brief.campaignId);
  assert.equal(afterManifest.approval.publishingApproved, false);
  assert.equal(result.manifest.render.verified, true);
  assert.match(result.manifest.render.videoFile, /^render\//);
  assert.match(result.manifest.render.provenanceFile, /^render\//);

  assert.deepEqual(await lifecycleDirectories(outRoot, brief.campaignId), []);
});

test("a failed overwrite removes only its staging directory", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-txn-"));
  await buildPrevious(outRoot);

  const unrelated = path.join(outRoot, "unrelated.txt");
  await writeFile(unrelated, "keep me");

  await assert.rejects(() =>
    runCampaign({
      brief,
      outRoot,
      lockPath: path.join(outRoot, ".test.lock"),
      deps: fakeDeps({
        runRenderStage: async () => {
          throw new Error("renderer exited 1");
        },
      }),
      now: NOW,
      logger: () => {},
      options: { overwrite: true },
    }),
  );

  assert.equal(await readFile(unrelated, "utf8"), "keep me");
  assert.deepEqual(await lifecycleDirectories(outRoot, brief.campaignId), []);
});

test("promotion failure restores the previous package from its backup", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-commit-"));
  const finalDirectory = path.join(outRoot, brief.campaignId);
  const stagingDirectory = path.join(outRoot, `.${brief.campaignId}.staging-missing`);
  const backupDirectory = path.join(outRoot, `.${brief.campaignId}.backup-test`);

  await buildPrevious(outRoot);
  const snapshot = await snapshotTree(finalDirectory);

  await assert.rejects(
    () =>
      commitStaging({
        stagingDirectory,
        finalDirectory,
        backupDirectory,
        logger: () => {},
      }),
    /ENOENT|no such file/i,
  );

  const restored = await snapshotTree(finalDirectory);
  assert.equal(treeDigest(restored), treeDigest(snapshot));
  assert.deepEqual(await lifecycleDirectories(outRoot, brief.campaignId), []);
});

test("the campaign lock is released after a failed replacement", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-txn-"));
  const lockPath = path.join(outRoot, ".test.lock");

  await assert.rejects(() =>
    runCampaign({
      brief,
      outRoot,
      lockPath,
      deps: fakeDeps({
        gatherResearch: async () => {
          throw new Error("research down");
        },
      }),
      now: NOW,
      logger: () => {},
    }),
  );

  await assert.rejects(() => access(lockPath));
  assert.equal(await lifecycleDirectories(outRoot, brief.campaignId).then((d) => d.length), 0);
});
