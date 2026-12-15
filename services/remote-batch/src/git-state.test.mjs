import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createGitState } from "./git-state.mjs";

/**
 * A fake git that models a remote branch as a file map. A push copies the
 * local files to the remote. `rejectNextPush` simulates another runner winning
 * the race. No network, no real repository.
 */
function createFakeGit(initialRemote = {}) {
  const remote = { ...initialRemote };
  const state = { rejectNextPush: false, pushes: 0, commits: 0, conflicts: 0 };

  async function git(args, { cwd } = {}) {
    const [command, ...rest] = args;

    if (command === "rev-parse" && rest[0] === "--git-dir") return { code: 0, stdout: ".git", stderr: "" };
    if (command === "rev-parse" && rest[0] === "--abbrev-ref") return { code: 0, stdout: "studio-state\n", stderr: "" };
    if (command === "rev-parse" && rest[0] === "HEAD") {
      state.commits += 1;
      return { code: 0, stdout: `sha-${state.commits}\n`, stderr: "" };
    }
    if (command === "clone" || command === "init" || command === "remote" || command === "checkout" || command === "add") {
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "commit") {
      state.commits += 1;
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "status") return { code: 0, stdout: "", stderr: "" };

    if (command === "fetch") {
      // The remote version wins, as a fetch would update FETCH_HEAD.
      return { code: 0, stdout: "", stderr: "" };
    }

    if (command === "reset") {
      for (const [file, content] of Object.entries(remote)) {
        const target = path.join(cwd, file);
        await (await import("node:fs/promises")).mkdir(path.dirname(target), { recursive: true });
        await (await import("node:fs/promises")).writeFile(target, content, "utf8");
      }
      return { code: 0, stdout: "", stderr: "" };
    }

    if (command === "push") {
      state.pushes += 1;
      if (state.rejectNextPush) {
        state.rejectNextPush = false;
        state.conflicts += 1;
        return { code: 1, stdout: "", stderr: "rejected: non-fast-forward" };
      }
      // Copy every tracked file into the fake remote.
      const { readdir } = await import("node:fs/promises");
      const walk = async (directory) => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (entry.name === ".git") continue;
          const full = path.join(directory, entry.name);
          if (entry.isDirectory()) await walk(full);
          else remote[path.relative(cwd, full).split(path.sep).join("/")] = await readFile(full, "utf8");
        }
      };
      await walk(cwd);
      return { code: 0, stdout: "", stderr: "" };
    }

    return { code: 1, stdout: "", stderr: `unhandled git command: ${args.join(" ")}` };
  }

  return { git, remote, state };
}

async function withDirectory(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-state-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a document round-trips through the state branch", async () => {
  const fake = createFakeGit();
  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git, now: () => new Date("2026-12-14T10:00:00.000Z") });

    await state.updateDocument("studio-state.json", () => ({
      next: { schemaVersion: 1, queue: { campaigns: [{ campaignId: "camp-1" }] } },
      result: { changed: true },
    }));

    const read = await state.readDocument("studio-state.json", null);
    assert.equal(read.value.queue.campaigns[0].campaignId, "camp-1");
    assert.ok(fake.remote["studio-state.json"]);
  });
});

test("a conditional update can decline to write", async () => {
  const fake = createFakeGit();
  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git });

    const result = await state.updateDocument("studio-state.json", () => ({ next: null, result: { changed: false } }));
    assert.equal(result.unchanged, true);
    assert.equal(fake.state.pushes, 0);
  });
});

test("a corrupt document is quarantined and never overwritten", async () => {
  const fake = createFakeGit({ "studio-state.json": "{ this is not json" });
  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git });

    const read = await state.readDocument("studio-state.json", null);
    assert.equal(read.error, "state_corrupt");
    assert.match(read.quarantinedTo, /quarantine/);

    const pushed = await state.updateDocument("studio-state.json", () => ({ next: { ok: true }, result: {} }));
    assert.equal(pushed.error, "state_corrupt");
    assert.equal(fake.remote["studio-state.json"], "{ this is not json", "the original bytes must stay intact");
  });
});

test("the lease is exclusive", async () => {
  const fake = createFakeGit();
  await withDirectory(async (directory) => {
    const now = () => new Date("2026-12-14T10:00:00.000Z");
    const owner = createGitState({ directory, git: fake.git, now });
    const second = createGitState({ directory: `${directory}-2`, git: fake.git, now });
    fake.remote["locks/runner.json"] = JSON.stringify({
      schemaVersion: 1,
      lease: { owner: "owner-a", sequence: 1, expiresAt: "2026-12-14T11:00:00.000Z" },
    });

    const acquired = await owner.acquireLease({ owner: "owner-a", ttlMs: 3_600_000 });
    assert.equal(acquired.acquired, true);
    assert.equal(acquired.lease.sequence, 2);

    const denied = await second.acquireLease({ owner: "owner-b", ttlMs: 3_600_000 });
    assert.equal(denied.acquired, false);
    assert.equal(denied.holder, "owner-a");
    assert.equal(denied.reason, "lease_held");
  });
});

test("an expired lease can be taken over", async () => {
  const fake = createFakeGit({
    "locks/runner.json": JSON.stringify({
      schemaVersion: 1,
      lease: { owner: "crashed-run", sequence: 4, expiresAt: "2026-12-14T09:00:00.000Z" },
    }),
  });
  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git, now: () => new Date("2026-12-14T10:00:00.000Z") });
    const acquired = await state.acquireLease({ owner: "new-run", ttlMs: 3_600_000 });

    assert.equal(acquired.acquired, true);
    assert.equal(acquired.lease.sequence, 5);
    assert.equal(acquired.lease.previousExpiresAt, "2026-12-14T09:00:00.000Z");
  });
});

test("a stale owner cannot release a newer lease", async () => {
  const fake = createFakeGit({
    "locks/runner.json": JSON.stringify({
      schemaVersion: 1,
      lease: { owner: "new-run", sequence: 9, expiresAt: "2026-12-14T11:00:00.000Z" },
    }),
  });
  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git, now: () => new Date("2026-12-14T10:00:00.000Z") });

    const released = await state.releaseLease({ owner: "old-run", sequence: 8 });
    assert.equal(released.released, false);
    assert.equal(released.reason, "not_owner");
  });
});

test("a rejected push is retried against the new head", async () => {
  const fake = createFakeGit();
  fake.state.rejectNextPush = true;

  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: fake.git, sleep: async () => {} });

    const result = await state.updateDocument("studio-state.json", (current) => ({
      next: { schemaVersion: 1, runs: [...(current?.runs ?? []), "run-2"] },
      result: { changed: true },
    }));

    assert.equal(result.ok, true);
    assert.equal(result.unchanged, undefined);
    assert.equal(fake.state.conflicts, 1);
    assert.equal(state.stats.retries, 1);
    assert.match(fake.remote["studio-state.json"], /run-2/);
  });
});

test("the state branch is created when the clone directory does not exist yet", async () => {
  // Real git against a local bare remote. This is the first-run path on a
  // fresh runner: no studio-state branch, no .studio-state directory.
  const { execFile } = await import("node:child_process");
  const { mkdir } = await import("node:fs/promises");
  const run = (args, { cwd } = {}) =>
    new Promise((resolve) => {
      execFile(
        "git",
        ["-c", "user.name=Studio Batch", "-c", "user.email=batch@example.invalid", ...args],
        { cwd, windowsHide: true },
        (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }),
      );
    });

  await withDirectory(async (base) => {
    const bare = path.join(base, "state.git");
    const clone = path.join(base, "missing", "state-clone");
    assert.equal((await run(["init", "--bare", "--quiet", bare])).code, 0);

    const state = createGitState({ directory: clone, remote: bare, git: run, sleep: async () => {} });
    const saved = await state.updateDocument("studio-state.json", () => ({ next: { runs: 1 }, result: { changed: true } }));

    assert.equal(saved.ok, true, JSON.stringify(saved));
    const read = await state.readDocument("studio-state.json");
    assert.deepEqual(read.value, { runs: 1 });

    const tracked = await run(["-C", bare, "ls-tree", "-r", "--name-only", "studio-state"]);
    assert.match(tracked.stdout, /studio-state\.json/);
    await mkdir(base, { recursive: true });
  });
});

test("contention is reported when every attempt is rejected", async () => {
  const fake = createFakeGit();
  const rejectAll = async (args, options) => {
    if (args[0] === "push") return { code: 1, stdout: "", stderr: "rejected" };
    return fake.git(args, options);
  };

  await withDirectory(async (directory) => {
    const state = createGitState({ directory, git: rejectAll, sleep: async () => {}, maxAttempts: 2 });
    const result = await state.updateDocument("studio-state.json", () => ({ next: { a: 1 }, result: {} }));
    assert.equal(result.error, "state_contention");
  });
});
