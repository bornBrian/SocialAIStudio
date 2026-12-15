/**
 * Child-process execution with enforceable timeouts.
 *
 * Both the content-engine stages and the renderer are spawned here. On
 * timeout the child receives a graceful termination request, then a forced
 * kill after the documented grace period, and the stage rejects with a
 * StageTimeoutError carrying structured metadata.
 *
 * Windows note: Node maps `child.kill()` to process termination. The graceful
 * signal therefore uses `taskkill` on the child's process tree, and the forced
 * pass uses `/F`. The grace period still bounds how long we wait before the
 * forced pass, and any grandchild is terminated with the tree.
 */

import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

export class StageTimeoutError extends Error {
  constructor({ label, command, timeoutMs, graceMs, output = "" }) {
    super(
      `${label} timed out after ${timeoutMs} ms (${graceMs} ms termination grace). ` +
        "The stage was terminated and the campaign aborted.",
    );
    this.name = "StageTimeoutError";
    this.timedOut = true;
    this.stage = {
      label,
      command,
      exitCode: null,
      durationMs: timeoutMs,
      timeoutMs,
      graceMs,
      timedOut: true,
      termination: "SIGTERM->SIGKILL",
      outputTail: output.split("\n").slice(-12).join("\n"),
    };
  }
}

/** Liveness check that does not signal the target. */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but we may not signal it.
    return error.code === "EPERM";
  }
}

function terminate(child, forced) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === "win32") {
    const args = ["/pid", String(child.pid), "/T", ...(forced ? ["/F"] : [])];
    spawnSync("taskkill", args, { stdio: "ignore", windowsHide: true });
    return;
  }

  try {
    child.kill(forced ? "SIGKILL" : "SIGTERM");
  } catch {
    // The process may have exited between the liveness check and the signal.
  }
}

/**
 * Runs one child process to completion.
 *
 * @param {object} input
 * @param {string} input.label          human-readable stage label
 * @param {string} input.command
 * @param {string[]} [input.args]
 * @param {string} [input.cwd]
 * @param {object} [input.env]
 * @param {number} [input.timeoutMs]    disabled only when null/undefined
 * @param {number} [input.graceMs]
 * @param {Function} [input.logger]
 * @param {boolean} [input.forwardOutput]
 */
export function runChildProcess({
  label,
  command,
  args = [],
  cwd,
  env,
  timeoutMs,
  graceMs = 5_000,
  logger = console.log,
  forwardOutput = true,
}) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const stageCommand = `${path.basename(command)} ${args.join(" ")}`.trim();

    logger(`\n--- ${label} ---`);

    let child;

    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }

    let output = "";
    let timedOut = false;
    let settled = false;
    let timeoutTimer = null;
    let graceTimer = null;

    const clearTimers = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      timeoutTimer = null;
      graceTimer = null;
    };

    const forward = (chunk) => {
      const text = chunk.toString();
      output += text;
      if (forwardOutput) process.stdout.write(text);
    };

    child.stdout?.on("data", forward);
    child.stderr?.on("data", forward);

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimers();
      fn(value);
    };

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        logger(
          `TIMEOUT: ${label} exceeded ${timeoutMs} ms; requesting graceful termination ` +
            `(${graceMs} ms grace).`,
        );
        terminate(child, false);
        graceTimer = setTimeout(() => {
          if (settled) return;
          logger(`FORCED TERMINATION: ${label} still running; sending forced kill.`);
          terminate(child, true);
        }, graceMs);
      }, timeoutMs);
    }

    child.once("error", (error) => {
      settle(
        reject,
        Object.assign(error, {
          stage: {
            label,
            command: stageCommand,
            exitCode: null,
            durationMs: Date.now() - startedAt,
            timeoutMs: timeoutMs ?? null,
            timedOut,
          },
        }),
      );
    });

    child.once("close", (code, signal) => {
      const durationMs = Date.now() - startedAt;
      const stage = {
        label,
        command: stageCommand,
        exitCode: code,
        signal: signal ?? null,
        durationMs,
        timeoutMs: timeoutMs ?? null,
        timedOut,
      };

      if (timedOut) {
        settle(reject, new StageTimeoutError({ label, command: stageCommand, timeoutMs, graceMs, output }));
        return;
      }

      if (code === 0) {
        logger(`${label} completed (${durationMs} ms).`);
        settle(resolve, { ...stage, output });
        return;
      }

      const tail = output.split("\n").slice(-12).join("\n");
      settle(
        reject,
        Object.assign(new Error(`${label} failed with exit code ${code}\n${tail}`), { stage }),
      );
    });
  });
}
