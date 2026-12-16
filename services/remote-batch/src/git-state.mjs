/**
 * Durable batch state on a dedicated Git branch, with a lease lock.
 *
 * Why Git: it is free, it needs no card, it keeps history, and a push is a
 * real compare-and-swap. Two runners cannot both win a push to the same
 * branch, so the lock and the state update share one atomic mechanism.
 *
 * Guarantees:
 *  - Every write is a read-modify-write loop. A rejected push retries against
 *    the new head instead of overwriting it.
 *  - A document that cannot be parsed is copied to `quarantine/` and the run
 *    stops. It is never replaced with an empty document, so queued work is
 *    never silently discarded.
 *  - The lease has a fencing sequence. An older owner cannot release a newer
 *    owner's lease.
 *
 * The clone directory is separate from the source worktree and is gitignored.
 */

import { mkdir, readFile, rename, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";

const LOCK_FILE = "locks/runner.json";

export function createGitState({
  directory,
  branch = "studio-state",
  remote = "origin",
  git,
  now = () => new Date(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = 4,
} = {}) {
  if (!directory) throw new Error("createGitState requires a directory.");
  if (typeof git !== "function") throw new Error("createGitState requires a git runner.");

  let ready = false;
  // The remote branch head seen by the last fetch. The push uses it as an
  // explicit lease, because a command-line fetch does not update the
  // remote-tracking ref that a bare --force-with-lease would compare against.
  let remoteHead = null;
  const stats = { syncs: 0, commits: 0, retries: 0, quarantined: 0 };

  async function run(args, options = {}) {
    return git(args, { cwd: directory, ...options });
  }

  async function exists(file) {
    try {
      const text = await readFile(file, "utf8");
      return { ok: true, text };
    } catch (error) {
      if (error.code === "ENOENT") return { ok: false };
      throw error;
    }
  }

  async function ensure() {
    if (ready) return { ok: true };
    await mkdir(path.dirname(directory), { recursive: true });

    const inside = await run(["rev-parse", "--git-dir"]);
    if (inside.code !== 0) {
      const cloned = await run(["clone", "--quiet", "--branch", branch, remote, directory], { cwd: path.dirname(directory) });
      if (cloned.code !== 0) {
        // The state branch does not exist yet (first run) or the clone failed.
        // The directory must exist before git can run in it.
        await mkdir(directory, { recursive: true });
        const initialised = await run(["init", "--quiet"]);
        if (initialised.code !== 0) return { error: "state_clone_failed", detail: initialised.stderr };
        await run(["remote", "add", "origin", remote]);
        await run(["checkout", "--quiet", "--orphan", branch]);
        await writeFile(path.join(directory, "README.md"), "# Studio batch state\n", "utf8");
        await run(["add", "-A"]);
        const committed = await run(["commit", "--quiet", "-m", "chore(state): initialise batch state branch"]);
        if (committed.code !== 0) return { error: "state_branch_create_failed", detail: committed.stderr };
        const pushed = await run(["push", "--quiet", "-u", remote, `HEAD:refs/heads/${branch}`]);
        if (pushed.code !== 0) return { error: "state_branch_create_failed", detail: pushed.stderr };
      }
    }

    const current = await run(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (current.code === 0 && current.stdout.trim() !== branch) {
      const switched = await run(["checkout", "--quiet", "-B", branch, `${remote}/${branch}`]);
      if (switched.code !== 0) return { error: "state_branch_switch_failed", detail: switched.stderr };
    }

    ready = true;
    return { ok: true };
  }

  async function sync() {
    const ensured = await ensure();
    if (ensured.error) return ensured;

    const fetched = await run(["fetch", "--quiet", remote, branch]);
    if (fetched.code === 0) {
      const head = await run(["rev-parse", "FETCH_HEAD"]);
      if (head.code === 0 && head.stdout.trim()) remoteHead = head.stdout.trim();
      const reset = await run(["reset", "--quiet", "--hard", "FETCH_HEAD"]);
      if (reset.code !== 0) return { error: "state_reset_failed", detail: reset.stderr };
    } else {
      remoteHead = null;
    }
    stats.syncs += 1;
    return { ok: true };
  }

  async function quarantine(file) {
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    const target = path.join(directory, "quarantine", `${path.basename(file, ".json")}-${stamp}.json`);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(directory, file), target).catch(() => {});
    stats.quarantined += 1;
    return target;
  }

  async function readDocument(file, fallback = null) {
    const synced = await sync();
    if (synced.error) return synced;

    const loaded = await exists(path.join(directory, file));
    if (!loaded.ok) return { value: fallback, fresh: true };
    try {
      return { value: JSON.parse(loaded.text) };
    } catch {
      const saved = await quarantine(file);
      return { error: "state_corrupt", file, quarantinedTo: path.relative(directory, saved), detail: "The document was not overwritten." };
    }
  }

  async function writeDocument(file, value, { message } = {}) {
    const target = path.join(directory, file);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporary, target);

    const added = await run(["add", "--", file]);
    if (added.code !== 0) return { error: "state_add_failed", detail: added.stderr };

    const committed = await run(["commit", "--quiet", "-m", message ?? `chore(state): update ${file}`]);
    if (committed.code !== 0) {
      const dirty = await run(["status", "--porcelain"]);
      if (!dirty.stdout?.trim()) return { ok: true, unchanged: true };
      return { error: "state_commit_failed", detail: committed.stderr };
    }

    const lease = remoteHead ? `--force-with-lease=refs/heads/${branch}:${remoteHead}` : null;
    const pushed = await run(
      ["push", "--quiet", ...(lease ? [lease] : []), remote, `HEAD:refs/heads/${branch}`],
    );
    if (pushed.code !== 0) return { error: "state_push_rejected", detail: pushed.stderr };

    stats.commits += 1;
    const sha = await run(["rev-parse", "HEAD"]);
    return { ok: true, sha: sha.code === 0 ? sha.stdout.trim() : null };
  }

  return {
    get stats() {
      return { ...stats };
    },

    branch,
    directory,

    ensure,
    sync,
    readDocument,

    /**
     * Conditional update. The mutator receives the current value and returns
     * `{ next, result }`. When `next` is null the document is left untouched,
     * which is how the lease denies a second owner without a write.
     */
    async updateDocument(file, mutator, { message, fallback = null } = {}) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const synced = await sync();
        if (synced.error) return synced;

        const loaded = await exists(path.join(directory, file));
        let current = fallback;
        if (loaded.ok) {
          try {
            current = JSON.parse(loaded.text);
          } catch {
            const saved = await quarantine(file);
            return { error: "state_corrupt", quarantinedTo: path.relative(directory, saved) };
          }
        }

        const outcome = await mutator(current);
        if (!outcome || typeof outcome !== "object") return { error: "mutator_invalid" };
        if (outcome.next == null) return { ok: true, unchanged: true, result: outcome.result };

        const written = await writeDocument(file, outcome.next, { message });
        if (written.ok) return { ...written, result: outcome.result };

        if (written.error !== "state_push_rejected" && written.error !== "state_commit_failed") return written;
        stats.retries += 1;
        if (attempt < maxAttempts) await sleep(250 * attempt);
      }
      return { error: "state_contention", detail: "The state branch changed in every attempt." };
    },

    /** Durable single-owner lease. Returns the fencing sequence. */
    async acquireLease({ owner, ttlMs, runId = null }) {
      if (!owner) return { error: "lease_owner_required" };
      const nowMs = now().getTime();

      const outcome = await this.updateDocument(
        LOCK_FILE,
        (current) => {
          const lease = current?.lease ?? null;
          const active = lease ? new Date(lease.expiresAt).getTime() > nowMs : false;

          if (active && lease.owner !== owner) {
            return {
              next: null,
              result: {
                acquired: false,
                holder: lease.owner,
                expiresAt: lease.expiresAt,
                reason: "lease_held",
              },
            };
          }

          const nextLease = {
            owner,
            runId,
            sequence: (lease?.sequence ?? 0) + 1,
            acquiredAt: now().toISOString(),
            expiresAt: new Date(nowMs + ttlMs).toISOString(),
            previousExpiresAt: lease?.expiresAt ?? null,
          };

          return {
            next: { schemaVersion: 1, lease: nextLease },
            result: { acquired: true, lease: nextLease },
          };
        },
        { message: `chore(lock): lease acquired by ${owner}` },
      );

      if (outcome.error) return outcome;
      return { ...outcome.result, sha: outcome.sha ?? null, contention: outcome.unchanged === true };
    },

    /** Release requires owner and sequence, so a stale owner cannot free a new lease. */
    async releaseLease({ owner, sequence }) {
      const outcome = await this.updateDocument(
        LOCK_FILE,
        (current) => {
          const lease = current?.lease ?? null;
          if (!lease || lease.owner !== owner || lease.sequence !== sequence) {
            return { next: null, result: { released: false, reason: "not_owner" } };
          }
          return {
            next: { schemaVersion: 1, lease: { ...lease, releasedAt: now().toISOString(), released: true } },
            result: { released: true },
          };
        },
        { message: `chore(lock): lease released by ${owner}` },
      );
      if (outcome.error) return outcome;
      return outcome.result;
    },

    async readLease() {
      const read = await readDocument(LOCK_FILE, { schemaVersion: 1, lease: null });
      if (read.error) return read;
      return read.value?.lease ?? null;
    },
  };
}
