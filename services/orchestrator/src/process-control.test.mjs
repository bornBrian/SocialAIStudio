import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  isProcessAlive,
  runChildProcess,
  StageTimeoutError,
} from "./process-control.mjs";

const quiet = () => {};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(pid, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await delay(100);
  }

  return !isProcessAlive(pid);
}

test("a successful child resolves with stage metadata", async () => {
  const result = await runChildProcess({
    label: "echo stage",
    command: process.execPath,
    args: ["-e", "process.stdout.write('hello stage')"],
    timeoutMs: 10_000,
    logger: quiet,
    forwardOutput: false,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.timeoutMs, 10_000);
  assert.match(result.output, /hello stage/);
  assert.ok(result.durationMs >= 0);
});

test("a non-zero child rejects with its exit code and log tail", async () => {
  await assert.rejects(
    () =>
      runChildProcess({
        label: "failing stage",
        command: process.execPath,
        args: ["-e", "console.error('deliberate failure'); process.exit(3)"],
        timeoutMs: 10_000,
        logger: quiet,
        forwardOutput: false,
      }),
    (error) => {
      assert.match(error.message, /exit code 3/);
      assert.match(error.message, /deliberate failure/);
      assert.equal(error.stage.exitCode, 3);
      assert.equal(error.stage.timedOut, false);
      return true;
    },
  );
});

test("a hung child times out, terminates, and cannot report success", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "stage-timeout-"));
  const pidFile = path.join(directory, "pid.txt");

  const startedAt = Date.now();

  await assert.rejects(
    () =>
      runChildProcess({
        label: "hung stage",
        command: process.execPath,
        args: [
          "-e",
          [
            "const fs = require('node:fs');",
            "fs.writeFileSync(process.argv[1], String(process.pid));",
            "setInterval(() => {}, 1000);",
          ].join(" "),
          pidFile,
        ],
        timeoutMs: 600,
        graceMs: 150,
        logger: quiet,
        forwardOutput: false,
      }),
    (error) => {
      assert.ok(error instanceof StageTimeoutError);
      assert.equal(error.name, "StageTimeoutError");
      assert.equal(error.timedOut, true);
      assert.equal(error.stage.timedOut, true);
      assert.equal(error.stage.timeoutMs, 600);
      assert.equal(error.stage.label, "hung stage");
      assert.match(error.message, /timed out after 600 ms/);
      return true;
    },
  );

  assert.ok(Date.now() - startedAt < 10_000, "timeout must be enforced promptly");

  const pid = Number((await readFile(pidFile, "utf8")).trim());
  assert.ok(pid > 0);
  assert.ok(await waitForExit(pid), "the timed-out child must be terminated");
});

test("isProcessAlive reports this process and rejects a dead pid", () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(2_147_483_647), false);
  assert.equal(isProcessAlive(-1), false);
});
