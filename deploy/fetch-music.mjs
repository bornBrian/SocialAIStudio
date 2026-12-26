#!/usr/bin/env node
/**
 * Fetch verified music files listed in services/orchestrator/data/music-catalog.json.
 *
 * The mp3 files are kept out of Git. GitHub Actions runs this step before the
 * autopilot so the renderer can use the real tracks. Each file is downloaded
 * from its official Mixkit asset URL and checked against the SHA-256 recorded
 * in the catalogue. A file that is already present and correct is skipped.
 *
 * Exit code 0 when at least one track is verified. Missing or bad files are
 * reported as warnings; the autopilot selects another verified track.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_FILE = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "music-catalog.json");

async function sha256Of(file) {
  try {
    return createHash("sha256").update(await readFile(file)).digest("hex");
  } catch {
    return null;
  }
}

async function download(url, destination) {
  await mkdir(path.dirname(destination), { recursive: true });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; SocialAIStudio/1.0)" },
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) throw new Error("empty response");
      await writeFile(destination, bytes);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

const catalogue = JSON.parse(await readFile(CATALOG_FILE, "utf8"));
const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? new Set(String(args[onlyIndex + 1] ?? "").split(",").map((id) => id.trim()).filter(Boolean)) : null;
const tracks = (catalogue.tracks ?? []).filter((track) => !only || only.size === 0 || only.has(track.trackId));
let verified = 0;
let failed = 0;

for (const track of tracks) {
  const destination = path.resolve(PROJECT_ROOT, track.localPath);
  const existing = await sha256Of(destination);

  if (existing === track.sha256) {
    verified += 1;
    continue;
  }

  if (!track.downloadUrl) {
    failed += 1;
    console.log(`::warning::Music track ${track.trackId} has no download URL and no local file.`);
    continue;
  }

  try {
    await download(track.downloadUrl, destination);
    if ((await sha256Of(destination)) !== track.sha256) {
      throw new Error("SHA-256 mismatch after download");
    }
    verified += 1;
    console.log(`Fetched ${track.trackId} — ${track.title}`);
  } catch (error) {
    failed += 1;
    console.log(`::warning::Could not fetch music track ${track.trackId}: ${error.message}`);
  }
}

console.log(`Music library: ${verified} verified, ${failed} unavailable (${tracks.length} selected of ${catalogue.tracks?.length ?? 0} in catalogue).`);
if (verified === 0) {
  console.log("::error::No verified music files are available.");
  process.exitCode = 1;
}
