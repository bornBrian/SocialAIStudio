/**
 * Operator backup tool for the local installation and the free VM deployment.
 *
 *   node apps/dashboard/scripts/backup.mjs create --label "before deploy" [--media]
 *   node apps/dashboard/scripts/backup.mjs list
 *   node apps/dashboard/scripts/backup.mjs validate <name>
 *   node apps/dashboard/scripts/backup.mjs restore <name> --confirm <name> [--force]
 *   node apps/dashboard/scripts/backup.mjs prune --keep 10
 *
 * The tool uses the same modules as the dashboard. It includes campaign
 * documents and indexes rendered media; `--media` copies the media too. It
 * never touches the credential vault or `.env`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rm } from "node:fs/promises";

import { createBackup, listBackups, restoreBackup, validateBackup } from "../server/backup.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const command = args[0] ?? "create";

function option(name, fallback = null) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return args[index + 1] ?? fallback;
}

const dataDir = path.resolve(option("data", path.join(projectRoot, "apps", "dashboard", "data")));
const outRoot = path.resolve(
  option("out", process.env.DASHBOARD_OUT_ROOT || path.join(projectRoot, "exports", "campaigns")),
);
const maxMediaMb = Number(option("max-media-mb", "2048"));

try {
  if (command === "create") {
    const backup = await createBackup({
      dataDir,
      outRoot,
      label: option("label", "manual"),
      includeMedia: args.includes("--media"),
      ...(Number.isFinite(maxMediaMb) && maxMediaMb > 0 ? { maxMediaBytes: maxMediaMb * 1024 * 1024 } : {}),
    });
    console.log(`Backup created: ${backup.name}`);
    console.log(`Files: ${backup.files.length} (${backup.counts.packages} packages, media included: ${backup.media.included})`);
    console.log(`Indexed media: ${backup.counts.mediaFiles} files, ${backup.counts.mediaBytes} bytes`);
    console.log(`Directory: ${backup.directory}`);
  } else if (command === "list") {
    const backups = await listBackups({ dataDir });
    if (backups.length === 0) console.log("No backups exist.");
    for (const backup of backups) {
      console.log(
        `${backup.name}  ${backup.createdAt ?? "unknown time"}  ${backup.valid ? "valid" : "INVALID"}  ${backup.files} files  ${backup.mediaIncluded ? "media included" : "media indexed"}  ${backup.label}`,
      );
    }
  } else if (command === "validate") {
    if (!args[1]) throw new Error("Usage: validate <name>");
    const result = await validateBackup({ dataDir, name: args[1] });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.valid ? 0 : 1;
  } else if (command === "restore") {
    if (!args[1]) throw new Error("Usage: restore <name> --confirm <name> [--force]");
    const result = await restoreBackup({
      dataDir,
      outRoot,
      name: args[1],
      confirm: option("confirm"),
      force: args.includes("--force"),
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "prune") {
    const keep = Number(option("keep", "10"));
    if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep must be a positive integer.");
    const backups = await listBackups({ dataDir });
    const remove = backups.slice(keep);
    for (const backup of remove) {
      await rm(path.join(dataDir, "backups", backup.name), { recursive: true, force: true });
      console.log(`Removed ${backup.name}`);
    }
    console.log(`Kept ${Math.min(keep, backups.length)} backup(s).`);
  } else {
    throw new Error(`Unknown command "${command}". Use create, list, validate, restore or prune.`);
  }
} catch (error) {
  console.error(`Backup tool error: ${error.message}`);
  process.exitCode = 1;
}
