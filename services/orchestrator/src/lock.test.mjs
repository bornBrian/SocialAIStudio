import test from "node:test";
import assert from "node:assert/strict";
import { hostname } from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  acquireCampaignLock,
  CampaignLockError,
  currentProcessStartTimeMs,
  getProcessStartTimeMs,
  releaseCampaignLock,
} from "./lock.mjs";
import { isProcessAlive } from "./process-control.mjs";

async function lockPath() {
  const directory = await mkdtemp(path.join(tmpdir(), "campaign-lock-"));
  return path.join(directory, "campaign.lock");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function record({
  pid,
  token,
  startedAt,
  processStartTime = new Date(currentProcessStartTimeMs()).toISOString(),
  host = hostname(),
}) {
  return {
    schemaVersion: 2,
    pid,
    token,
    hostname: host,
    startedAt,
    processStartTime,
    heartbeat: "mtime",
  };
}

test("a second campaign cannot acquire a held lock", async () => {
  const file = await lockPath();
  const first = await acquireCampaignLock({ lockPath: file, logger: () => {} });

  assert.equal(first.record.pid, process.pid);
  assert.ok(Number.isFinite(Date.parse(first.record.startedAt)));
  assert.ok(Number.isFinite(Date.parse(first.record.processStartTime)));

  await assert.rejects(
    () => acquireCampaignLock({ lockPath: file, logger: () => {} }),
    (error) => {
      assert.ok(error instanceof CampaignLockError);
      assert.match(error.message, /Another campaign owns the lock/);
      assert.match(error.message, new RegExp(`pid ${process.pid}`));
      assert.match(error.message, /will not be reclaimed by age/);
      return true;
    },
  );

  assert.equal(await first.release(), true);

  const second = await acquireCampaignLock({ lockPath: file, logger: () => {} });
  assert.equal(second.record.pid, process.pid);
  assert.equal(await second.release(), true);
});

test("a legitimate long-running live owner never loses its lock", async () => {
  const file = await lockPath();
  const startedAt = new Date(Date.now() - 13 * 3_600_000);
  const ancient = record({
    pid: process.pid,
    token: "long-running-owner",
    startedAt: startedAt.toISOString(),
  });

  await writeFile(file, JSON.stringify(ancient));

  // Simulate a heartbeat that has not refreshed for two hours.
  const staleHeartbeat = new Date(Date.now() - 2 * 3_600_000);
  await utimes(file, staleHeartbeat, staleHeartbeat);

  await assert.rejects(
    () => acquireCampaignLock({ lockPath: file, logger: () => {} }),
    (error) => {
      assert.ok(error instanceof CampaignLockError);
      assert.match(error.message, /will not be reclaimed by age/);
      assert.match(error.message, /matching process start time/);
      return true;
    },
  );

  const stored = JSON.parse(await readFile(file, "utf8"));
  assert.equal(stored.token, "long-running-owner");
});

test("a lock owned by a dead process is recovered", async () => {
  const file = await lockPath();
  const dead = record({
    pid: 2_147_483_647,
    token: "dead-owner",
    startedAt: new Date().toISOString(),
  });

  await writeFile(file, JSON.stringify(dead));

  const messages = [];
  const lock = await acquireCampaignLock({
    lockPath: file,
    logger: (message) => messages.push(message),
  });

  assert.equal(lock.record.pid, process.pid);
  assert.ok(messages.some((message) => /Recovering stale campaign lock/.test(message)));
  assert.ok(messages.some((message) => /is not running/.test(message)));
  await lock.release();
});

test("PID reuse is detected from the recorded process start time", async () => {
  const file = await lockPath();
  const reused = record({
    pid: process.pid,
    token: "reused-pid-owner",
    startedAt: new Date().toISOString(),
    processStartTime: new Date("2000-01-01T00:00:00Z").toISOString(),
  });

  await writeFile(file, JSON.stringify(reused));

  const messages = [];
  const lock = await acquireCampaignLock({
    lockPath: file,
    logger: (message) => messages.push(message),
  });

  assert.notEqual(lock.record.token, "reused-pid-owner");
  assert.ok(messages.some((message) => /PID reuse detected/.test(message)));
  assert.ok(messages.some((message) => /different process/.test(message)));
  await lock.release();
});

test("a lock with an unverifiable start time is not reclaimed while alive", async () => {
  const file = await lockPath();
  const legacy = record({
    pid: process.pid,
    token: "legacy-owner",
    startedAt: new Date().toISOString(),
  });
  delete legacy.processStartTime;

  await writeFile(file, JSON.stringify(legacy));

  await assert.rejects(
    () => acquireCampaignLock({ lockPath: file, logger: () => {} }),
    /records no process start time/,
  );

  assert.equal(JSON.parse(await readFile(file, "utf8")).token, "legacy-owner");
});

test("a delayed lock writer is waited for and then honoured", async () => {
  const file = await lockPath();
  await writeFile(file, "");

  // The writer opens the lock first and only writes its record after the
  // acquisition attempt has already begun. Within the grace period the
  // acquisition must wait instead of treating the empty file as stale.
  const writer = new Promise((resolve) => {
    setTimeout(async () => {
      await writeFile(
        file,
        JSON.stringify(
          record({
            pid: process.pid,
            token: "delayed-writer",
            startedAt: new Date().toISOString(),
          }),
        ),
      );
      resolve();
    }, 100);
  });

  await assert.rejects(
    () =>
      acquireCampaignLock({
        lockPath: file,
        logger: () => {},
        emptyGraceMs: 5_000,
      }),
    (error) => {
      assert.ok(error instanceof CampaignLockError);
      assert.match(error.message, /Another campaign owns the lock/);
      return true;
    },
  );

  await writer;
  assert.equal(JSON.parse(await readFile(file, "utf8")).token, "delayed-writer");
});

test("an incomplete or unparseable lock is never reclaimed automatically", async (t) => {
  for (const [name, contents] of [
    ["empty", ""],
    ["truncated json", '{"schemaVersion": 2, "pid": '],
    ["wrong shape", JSON.stringify({ schemaVersion: 2, token: "no-pid" })],
  ]) {
    await t.test(name, async () => {
      const file = await lockPath();
      await writeFile(file, contents);

      // Older than the five second grace period. Age alone must not make an
      // unidentifiable lock reclaimable.
      const ancient = new Date(Date.now() - 60_000);
      await utimes(file, ancient, ancient);

      await assert.rejects(
        () => acquireCampaignLock({ lockPath: file, logger: () => {} }),
        (error) => {
          assert.ok(error instanceof CampaignLockError);
          assert.equal(error.details?.manualRecovery, true);
          assert.match(error.message, /Manual recovery required/);
          assert.match(error.message, /will not be reclaimed automatically/);
          return true;
        },
      );

      // The lock file is preserved for the operator to inspect.
      assert.equal(await readFile(file, "utf8"), contents);
    });
  }
});

test("a foreign live owner's identity is verified from the OS", async () => {
  const file = await lockPath();
  const child = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { stdio: "ignore", windowsHide: true },
  );

  try {
    let actualStartMs = null;

    for (let attempt = 0; attempt < 40 && actualStartMs === null; attempt += 1) {
      actualStartMs = getProcessStartTimeMs(child.pid);
      if (actualStartMs === null) await delay(50);
    }

    assert.notEqual(actualStartMs, null, "OS process start time must be readable");

    const live = record({
      pid: child.pid,
      token: "foreign-live-owner",
      startedAt: new Date().toISOString(),
      processStartTime: new Date(actualStartMs).toISOString(),
    });

    await writeFile(file, JSON.stringify(live));

    await assert.rejects(
      () => acquireCampaignLock({ lockPath: file, logger: () => {} }),
      /Another campaign owns the lock/,
    );

    assert.equal(JSON.parse(await readFile(file, "utf8")).token, "foreign-live-owner");

    // The PID is the same but the recorded start time is from another process,
    // which is exactly what PID reuse looks like.
    const reused = record({
      pid: child.pid,
      token: "reused-pid-owner",
      startedAt: new Date().toISOString(),
      processStartTime: new Date(actualStartMs - 60_000).toISOString(),
    });

    await writeFile(file, JSON.stringify(reused));

    const messages = [];
    const lock = await acquireCampaignLock({
      lockPath: file,
      logger: (message) => messages.push(message),
    });

    assert.ok(messages.some((message) => /PID reuse detected/.test(message)));
    await lock.release();

    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;

    for (let attempt = 0; attempt < 30 && isProcessAlive(child.pid); attempt += 1) {
      await delay(100);
    }

    const dead = record({
      pid: child.pid,
      token: "dead-child-owner",
      startedAt: new Date().toISOString(),
      processStartTime: new Date(actualStartMs).toISOString(),
    });

    await writeFile(file, JSON.stringify(dead));

    const recovered = await acquireCampaignLock({ lockPath: file, logger: () => {} });
    assert.equal(recovered.record.pid, process.pid);
    await recovered.release();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test("the owner heartbeat refreshes the lock mtime", async () => {
  const file = await lockPath();
  const lock = await acquireCampaignLock({
    lockPath: file,
    logger: () => {},
    heartbeatIntervalMs: 50,
  });

  const before = (await stat(file)).mtimeMs;
  await delay(300);
  const after = (await stat(file)).mtimeMs;

  assert.ok(after > before, "heartbeat must advance the lock file mtime");
  assert.equal(await lock.release(), true);
  await assert.rejects(() => stat(file), /ENOENT/);
});

test("release never deletes a lock owned by another token", async () => {
  const file = await lockPath();
  const lock = await acquireCampaignLock({
    lockPath: file,
    logger: () => {},
    heartbeatIntervalMs: 10_000,
  });

  await writeFile(
    file,
    JSON.stringify(
      record({
        pid: process.pid,
        token: "someone-else",
        startedAt: new Date().toISOString(),
      }),
    ),
  );

  assert.equal(await lock.release(), false);
  assert.equal(JSON.parse(await readFile(file, "utf8")).token, "someone-else");

  // Cleanup for the temp directory, not part of the assertion.
  await releaseCampaignLock({ lockPath: file, token: "someone-else", logger: () => {} });
});

test("the current process start time is stable", () => {
  const first = currentProcessStartTimeMs();
  const second = getProcessStartTimeMs(process.pid);
  const later = currentProcessStartTimeMs();

  assert.equal(first, later);
  assert.equal(second, first);
  assert.ok(Math.abs(Date.now() - first) >= 0);
});
