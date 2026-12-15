/**
 * Source allowlist audit.
 *
 * Reads `git status --porcelain=v1 -uall`, classifies every entry against an
 * explicit allowlist, and prints a review table. It never stages, commits or
 * pushes. `--stage` prepares the index only, so a human can review the diff
 * before any commit is made.
 *
 * Usage
 *   node deploy/audit-source.mjs            # report only
 *   node deploy/audit-source.mjs --stage    # prepare the index for review
 */

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGE = process.argv.includes("--stage");

const INCLUDE = [
  /^apps\/dashboard\//,
  /^apps\/renderer\/src\//,
  /^services\//,
  /^config\//,
  /^deploy\//,
  /^scripts\//,
  /^docs\//,
  /^\.github\/workflows\//,
  /^assets\/footage\/asset-metadata\.json$/,
  /^package(-lock)?\.json$/,
  /^README\.md$/,
  /^PHASE-[0-9.]+-[A-Za-z0-9.-]+\.md$/,
  /^DEPLOYMENT-[A-Za-z0-9.-]+\.md$/,
  /^REMOTE-BATCH-[A-Za-z0-9.-]+\.md$/,
  /^\.gitignore$/,
];

// Files that look like media or environment files but are tracked source.
const EXCEPTIONS = [
  /^assets\/footage\/asset-metadata\.json$/,
  /\.env\.example$/,
];

const EXCLUDE = [
  { pattern: /^exports\//, reason: "generated media, 727 MB" },
  { pattern: /^apps\/dashboard\/data\//, reason: "local runtime state and OAuth vault" },
  { pattern: /^apps\/dashboard\/scripts\/.*backups?\//, reason: "local backups" },
  { pattern: /^\.studio-state\//, reason: "runner state clone" },
  { pattern: /^\.cloud-preview\//, reason: "local preview evidence" },
  { pattern: /^node_modules\//, reason: "dependencies" },
  { pattern: /(^|\/)\.env(\.|$)/, reason: "environment or secret file" },
  { pattern: /\.(key|pem)$/i, reason: "key material" },
  { pattern: /^assets\//, reason: "media asset, not source" },
  { pattern: /^apps\/renderer\/(public|audio)\//, reason: "generated or licensed media" },
  { pattern: /(^|\/)(data|backups)\/.*\.json$/i, reason: "runtime data" },
  { pattern: /\.(mp4|mov|wav|mp3|png|jpg|jpeg|webp|zip)$/i, reason: "binary media" },
];

const REVIEW_DELETIONS = [
  { pattern: /^PHASE-4/, reason: "deleted phase report. Keep the deletion out of this change until you confirm it." },
];

function classify(entry) {
  const { status, file } = entry;

  if (status === "D" || status === " D") {
    const rule = REVIEW_DELETIONS.find((candidate) => candidate.pattern.test(file));
    return { decision: "review", reason: rule?.reason ?? "deletion. Excluded from this change until confirmed." };
  }

  if (EXCEPTIONS.some((pattern) => pattern.test(file))) {
    return { decision: "include", reason: "tracked source that matches a media or env pattern" };
  }
  for (const rule of EXCLUDE) {
    if (rule.pattern.test(file)) return { decision: "exclude", reason: rule.reason };
  }
  if (INCLUDE.some((pattern) => pattern.test(file))) return { decision: "include", reason: "production source" };
  return { decision: "review", reason: "not on the allowlist" };
}

function git(args) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? 1 : 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

const status = await git(["status", "--porcelain=v1", "-uall"]);
if (status.code !== 0) {
  console.error("git status failed:", status.stderr.trim());
  process.exit(1);
}

const entries = status.stdout
  .split("\n")
  .filter((line) => line.trim())
  .map((line) => {
    const status = line.slice(0, 2).trim();
    const file = line.slice(3).trim().replace(/^"|"$/g, "");
    return { status, file };
  })
  .map((entry) => ({ ...entry, ...classify(entry) }));

const groups = {
  include: entries.filter((entry) => entry.decision === "include"),
  review: entries.filter((entry) => entry.decision === "review"),
  exclude: entries.filter((entry) => entry.decision === "exclude"),
};

const lines = [];
lines.push("# Source allowlist audit");
lines.push("");
lines.push(`Working tree entries: ${entries.length}`);
lines.push(`Include: ${groups.include.length}   Review: ${groups.review.length}   Exclude: ${groups.exclude.length}`);
lines.push("");
lines.push("## Excluded (never staged)");
for (const entry of groups.exclude) lines.push(`- ${entry.file}  (${entry.status}) — ${entry.reason}`);
lines.push("");
lines.push("## Review required");
for (const entry of groups.review) lines.push(`- ${entry.file}  (${entry.status}) — ${entry.reason}`);
lines.push("");
lines.push("## Included");
for (const entry of groups.include) lines.push(`- ${entry.file}  (${entry.status})`);

console.log(lines.join("\n"));

if (STAGE) {
  const files = groups.include.map((entry) => entry.file);
  if (!files.length) {
    console.error("Nothing to stage.");
    process.exit(1);
  }
  const added = await git(["add", "--", ...files]);
  if (added.code !== 0) {
    console.error("git add failed:", added.stderr.trim());
    process.exit(1);
  }
  const staged = await git(["diff", "--cached", "--stat"]);
  console.log("\n## Index prepared (no commit made)\n");
  console.log(staged.stdout);
}
