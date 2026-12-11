import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const serviceDirectory = path.resolve(scriptDirectory, "..");
const projectRoot = path.resolve(serviceDirectory, "../..");
const selectionFile = path.join(serviceDirectory, "data", "selected-media.json");
const minimumRenderClips = 3;

const [category, ...queries] = process.argv.slice(2);

const allowedCategories = new Set([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
]);

if (!allowedCategories.has(category) || queries.length === 0) {
  console.error(
    'Usage: npm run media:pipeline -- skincare "natural skincare routine" "face massage"',
  );
  process.exit(1);
}

function runCommand(name, command, args, cwd = serviceDirectory) {
  return new Promise((resolve, reject) => {
    console.log(`\n========== ${name} ==========\n`);

    const child = spawn(command, args, {
      cwd,
      stdio: "inherit",
      windowsHide: true,
      shell: process.platform === "win32" && command.endsWith(".cmd"),
    });

    child.once("error", reject);

    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`${name} failed with exit code ${code}`));
        return;
      }

      console.log(`\n${name} completed.`);
      resolve();
    });
  });
}

function runNodeStage(name, args) {
  return runCommand(name, process.execPath, args);
}

function resolvePythonCommand() {
  const candidates =
    process.platform === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"];

  for (const command of candidates) {
    const result = spawnSync(command, ["--version"], {
      stdio: "ignore",
      windowsHide: true,
    });

    if (!result.error && result.status === 0) {
      return command;
    }
  }

  throw new Error(
    "Python 3 was not found. Install Python 3 and OpenCV " +
      "(pip install opencv-python-headless). Tried: " +
      candidates.join(", "),
  );
}

async function assertRenderableSelection() {
  let selection;

  try {
    selection = JSON.parse(await readFile(selectionFile, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not read the selection result (${selectionFile}): ${error.message}`,
    );
  }

  const count = Array.isArray(selection.assets) ? selection.assets.length : 0;

  if (count < minimumRenderClips) {
    throw new Error(
      `Selection produced ${count} clip(s), but the renderer requires at least ` +
        `${minimumRenderClips}. Syncing and rendering were skipped.`,
    );
  }

  console.log(
    `Render guard: ${count} selected clip(s) available (minimum ${minimumRenderClips}).`,
  );

  return count;
}

async function main() {
  console.log("\nSOCIAL AI STUDIO - AUTOMATED MEDIA PIPELINE");
  console.log("-------------------------------------------");
  console.log(`Category: ${category}`);
  console.log(`Search queries: ${queries.length}`);

  await runNodeStage("1. MEDIA ACQUISITION", [
    "--env-file=.env",
    "src/acquire-media.mjs",
    category,
    ...queries,
  ]);

  await runNodeStage("2. INITIAL MEDIA CATALOGUE", [
    "src/media-catalogue.mjs",
  ]);

  await runNodeStage("3. AUTOMATED QUALITY INSPECTION", [
    "src/quality-inspector.mjs",
  ]);

  await runNodeStage("4. QUALITY-UPDATED MEDIA CATALOGUE", [
    "src/media-catalogue.mjs",
  ]);

  const pythonCommand = resolvePythonCommand();

  await runCommand("5. AUTOMATED MOTION ANALYSIS", pythonCommand, [
    "src/motion-analysis.py",
  ]);

  await runNodeStage("6. MOTION-AWARE MEDIA SELECTION", [
    "src/select-media.mjs",
    category,
  ]);

  await assertRenderableSelection();

  await runNodeStage("7. RENDERER MEDIA SYNC", [
    "src/sync-selected-media.mjs",
  ]);

  await runCommand(
    "8. AUTOMATED VIDEO RENDER",
    process.execPath,
    [
      path.join(
        projectRoot,
        "apps",
        "renderer",
        "src",
        "render-video.mjs",
      ),
    ],
  );

  console.log("\n===========================================");
  console.log("MEDIA PIPELINE COMPLETED");
  console.log("===========================================");
  console.log("Catalogue: data/media-catalog.json");
  console.log("Quality report: data/quality-report.json");
  console.log("Motion report: data/motion-report.json");
  console.log("Selected media: data/selected-media.json");
  console.log(
    "Renderer manifest: ../../apps/renderer/src/generated-media.json",
  );
  console.log("Publishing approval: NOT GRANTED");
}

main().catch((error) => {
  console.error(`\nPIPELINE STOPPED: ${error.message}`);
  process.exitCode = 1;
});
