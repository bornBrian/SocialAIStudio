import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runAcquisitionWorkflow } from "./media.mjs";

const validReport = {
  schemaVersion: 1,
  generatedAt: "2026-12-12T10:00:00.000Z",
  category: "skincare",
  queries: ["skin barrier repair"],
  downloaded: 1,
  duplicates: 0,
  skipped: 0,
  rejected: { unknownCreator: 0, duplicateIds: 0, invalidCandidate: 0 },
  stoppedReason: "max-downloads",
  accepted: [
    {
      pexelsVideoId: 123,
      filename: "Pexels-123.mp4",
      category: "skincare",
      creator: "A Creator",
      source: "Pexels",
      sourceUrl: "https://www.pexels.com/video/example-123/",
      licenseSource: "Pexels License",
      licenseStatus: "pexels-license-family-declared",
      sha256: "a".repeat(64),
      fileBytes: 1024,
      approvedForPublishing: false,
    },
  ],
};

async function fixture() {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "acquisition-data-"));
  const engineDirectory = await mkdtemp(path.join(tmpdir(), "acquisition-engine-"));
  return { dataDirectory, engineDirectory };
}

function fakeRunner({ report = validReport, onStage = () => {} } = {}) {
  const calls = [];

  const runStage = async (stage) => {
    calls.push(stage);

    if (/acquisition/i.test(stage.label)) {
      // The real child writes this file; the fixture writes it directly.
      await writeFile(
        path.join(stage.__dataDirectory, "acquisition-report.json"),
        JSON.stringify(report, null, 2),
      );
    }

    onStage(stage);
    return {
      label: stage.label,
      exitCode: 0,
      durationMs: 1,
      timeoutMs: stage.timeoutMs,
      timedOut: false,
      output: "",
    };
  };

  return { calls, runStage };
}

test("autonomous acquisition runs every existing refresh stage in order", async () => {
  const { dataDirectory, engineDirectory } = await fixture();

  const stages = [
    "Media acquisition (Pexels, provenance-enforced)",
    "Media catalogue",
    "Technical quality inspection",
    "Quality-updated media catalogue",
    "Motion analysis (OpenCV)",
    "Real-frame dHash signatures",
  ];
  const { calls, runStage } = fakeRunner();

  const wrapped = async (stage) => {
    stage.__dataDirectory = dataDirectory;
    return runStage(stage);
  };

  const result = await runAcquisitionWorkflow({
    category: "skincare",
    queries: ["skin barrier repair", "over exfoliation"],
    engineDirectory,
    dataDirectory,
    logger: () => {},
    runStage: wrapped,
    pythonCommand: "python",
    maxDownloads: 2,
  });

  assert.deepEqual(calls.map((call) => call.label), stages);
  assert.deepEqual(result.stages.map((stage) => stage.label), stages);
  assert.equal(result.report.downloaded, 1);
  assert.equal(result.report.accepted[0].creator, "A Creator");

  const acquisition = calls[0];
  assert.ok(acquisition.args.includes("src/acquire-media.mjs"));
  assert.deepEqual(
    acquisition.args.filter((_, index) => acquisition.args[index - 1] === "--query"),
    ["skin barrier repair", "over exfoliation"],
  );
  assert.ok(acquisition.args.includes("--max-downloads"));
  assert.ok(acquisition.args.includes("2"));
});

test("a failed quality stage aborts the workflow before selection", async () => {
  const { dataDirectory, engineDirectory } = await fixture();
  const { runStage } = fakeRunner();

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: ["skin barrier repair"],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        pythonCommand: "python",
        runStage: async (stage) => {
          stage.__dataDirectory = dataDirectory;
          if (/quality inspection/i.test(stage.label)) {
            throw new Error("quality inspection failed with exit code 1");
          }
          return runStage(stage);
        },
      }),
    /quality inspection failed/,
  );
});

test("a report without complete provenance is rejected", async () => {
  const { dataDirectory, engineDirectory } = await fixture();
  const incomplete = {
    ...validReport,
    accepted: [{ ...validReport.accepted[0], sha256: "" }],
  };
  const { runStage } = fakeRunner({ report: incomplete });

  const wrapped = async (stage) => {
    stage.__dataDirectory = dataDirectory;
    return runStage(stage);
  };

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: ["skin barrier repair"],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        runStage: wrapped,
        pythonCommand: "python",
      }),
    /without complete provenance/,
  );
});

test("a missing acquisition report fails closed", async () => {
  const { dataDirectory, engineDirectory } = await fixture();

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: ["skin barrier repair"],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        pythonCommand: "python",
        runStage: async (stage) => ({
          label: stage.label,
          exitCode: 0,
          timedOut: false,
        }),
      }),
    /without a readable data\/acquisition-report\.json/,
  );
});

test("acquisition requires one to five queries and never loops", async () => {
  const { dataDirectory, engineDirectory } = await fixture();
  const runStage = async () => {
    throw new Error("must not run");
  };

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: [],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        runStage,
        pythonCommand: "python",
      }),
    /at least one research query/,
  );

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: ["1", "2", "3", "4", "5", "6"],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        runStage,
        pythonCommand: "python",
      }),
    /at most 5 queries/,
  );
});

test("a missing Python runtime fails acquisition instead of skipping motion analysis", async () => {
  const { dataDirectory, engineDirectory } = await fixture();
  const { runStage } = fakeRunner();
  const wrapped = async (stage) => {
    stage.__dataDirectory = dataDirectory;
    return runStage(stage);
  };

  await assert.rejects(
    () =>
      runAcquisitionWorkflow({
        category: "skincare",
        queries: ["skin barrier repair"],
        engineDirectory,
        dataDirectory,
        logger: () => {},
        runStage: wrapped,
        pythonCommand: "",
      }),
    /Python 3 is required/,
  );
});
