/**
 * Verify a rendered campaign package from a manual cloud run.
 *
 * Checks the package manifest, the fail-closed approval record, the provenance
 * sidecar and the actual MP4 with ffprobe. It never publishes and never
 * assumes a ClearSkin filename or brand.
 */

import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

function fail(message) {
  throw new Error(`VERIFY FAILED: ${message}`);
}

function parseRate(value) {
  const [numerator, denominator] = String(value ?? "").split("/").map(Number);
  if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0) {
    return numerator / denominator;
  }
  const plain = Number(value);
  return Number.isFinite(plain) ? plain : null;
}

function probe(file) {
  const output = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,width,height,r_frame_rate:format=duration",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(output);
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      "campaign-id": { type: "string" },
      brand: { type: "string" },
    },
    allowPositionals: false,
  });

  const root = path.resolve(values.root ?? "exports/cloud-campaign");
  const campaignId = String(values["campaign-id"] ?? "").trim();
  const expectedBrand = String(values.brand ?? "").trim();

  if (!campaignId) fail("--campaign-id is required.");
  if (!expectedBrand) fail("--brand is required.");

  const packageDir = path.join(root, campaignId);
  const manifest = JSON.parse(
    await readFile(path.join(packageDir, "campaign-manifest.json"), "utf8"),
  );
  const approval = JSON.parse(await readFile(path.join(packageDir, "approval.json"), "utf8"));
  const brief = JSON.parse(await readFile(path.join(packageDir, "brief.json"), "utf8"));

  if (manifest.campaignId !== campaignId) {
    fail(`manifest campaignId ${manifest.campaignId} does not match ${campaignId}`);
  }
  if (brief.brand !== expectedBrand) {
    fail(`brief brand ${brief.brand} does not match requested brand ${expectedBrand}`);
  }
  if (approval.publishingApproved !== false || approval.publishable !== false) {
    fail("approval record is not fail-closed");
  }
  if (approval.publishingEnabled !== false || approval.schedulingEnabled !== false) {
    fail("publishing or scheduling is enabled in the approval record");
  }
  if (!Array.isArray(approval.openGates) || approval.openGates.length === 0) {
    fail("approval record has no open gates");
  }
  if (!manifest.render || manifest.render.verified !== true) {
    fail("manifest render is missing or not verified");
  }
  if (!manifest.render.videoFile || !manifest.render.provenanceFile) {
    fail("manifest render paths are missing");
  }

  const videoPath = path.join(packageDir, manifest.render.videoFile);
  const provenancePath = path.join(packageDir, manifest.render.provenanceFile);
  const videoInfo = await stat(videoPath);
  if (!videoInfo.isFile() || videoInfo.size <= 100_000) {
    fail(`rendered MP4 is missing or too small: ${videoInfo.size} bytes`);
  }

  const provenance = JSON.parse(await readFile(provenancePath, "utf8"));
  if (provenance.publishingApproved !== false) {
    fail("provenance does not record publishingApproved: false");
  }
  if (provenance.brand !== campaignId) {
    fail(`provenance brand ${provenance.brand} does not match campaign ${campaignId}`);
  }
  if (!provenance.frame || !Number.isFinite(provenance.frame.width) || !Number.isFinite(provenance.frame.height)) {
    fail("provenance frame is missing");
  }

  const metadata = probe(videoPath);
  const videoStream = (metadata.streams ?? []).find((stream) => stream.codec_type === "video");
  if (!videoStream) fail("ffprobe found no video stream");

  const width = Number(videoStream.width);
  const height = Number(videoStream.height);
  const fps = parseRate(videoStream.r_frame_rate);
  const duration = Number(metadata.format?.duration);
  const audioStreams = (metadata.streams ?? []).filter((stream) => stream.codec_type === "audio").length;

  if (width !== provenance.frame.width || height !== provenance.frame.height) {
    fail(`frame ${width}x${height} does not match provenance ${provenance.frame.width}x${provenance.frame.height}`);
  }
  if (fps === null || Math.abs(fps - 30) > 0.01) {
    fail(`unexpected frame rate: ${videoStream.r_frame_rate}`);
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    fail(`unexpected duration: ${metadata.format?.duration}`);
  }
  if (
    Number.isFinite(Number(provenance.durationSeconds)) &&
    Math.abs(duration - Number(provenance.durationSeconds)) > 1
  ) {
    fail(`duration ${duration}s does not match provenance ${provenance.durationSeconds}s`);
  }

  console.log(
    JSON.stringify(
      {
        campaignId,
        brand: brief.brand,
        verified: true,
        videoFile: manifest.render.videoFile,
        bytes: videoInfo.size,
        frame: { width, height },
        fps,
        durationSeconds: duration,
        audioStreams,
        publishingApproved: false,
        publishingEnabled: false,
        openGates: approval.openGates.length,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
