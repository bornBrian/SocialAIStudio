/**
 * Render stage.
 *
 * Invokes the unchanged Phase 4.3 renderer with a generated campaign brand
 * profile. The profile is written inside the campaign package, never into
 * `config/brands`, so brand configuration stays human-owned.
 *
 * Phase 5.2 additions:
 * - a configurable render timeout with SIGTERM/SIGKILL escalation;
 * - the exact render path printed by the renderer (no shared-directory guess);
 * - fail-closed verification of the MP4 and provenance sidecar before the
 *   staged package can be promoted.
 */

import path from "node:path";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, stat } from "node:fs/promises";

import { applyBrandDefaults, validateBrand } from "../../../apps/renderer/src/lib/brand.mjs";
import { DEFAULT_STAGE_TIMEOUTS, TERMINATION_GRACE_MS } from "./config.mjs";
import { runChildProcess } from "./process-control.mjs";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export class RenderVerificationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "RenderVerificationError";
    this.details = details;
  }
}

export function buildCampaignBrandProfile({
  brand,
  brief,
  script,
  platformCopy,
  creativePlan = null,
  audioConfig = null,
}) {
  if (!SLUG.test(brief.campaignId)) {
    throw new Error(`campaignId "${brief.campaignId}" is not a valid brand-profile id slug.`);
  }

  const hashtags =
    platformCopy?.platforms?.[brief.platforms[0]]?.hashtags ??
    brand.copy?.hashtags ??
    [];

  const profile = {
    ...brand,
    id: brief.campaignId,
    name: brand.name,
    description: `${brand.description ?? brand.name} Campaign: ${brief.productOrTopic}`,
    outputStem: `${brand.outputStem ?? brand.id}-campaign`,
    defaultPlatform: brief.platforms[0],
    scenes: script.scenes.map((scene, index) => ({
      duration: scene.durationSeconds,
      eyebrow: scene.eyebrow,
      headline: scene.headline,
      sourceStartSeconds: scene.sourceStartSeconds ?? 0,
      visualIntent: scene.visualIntent ?? null,
      transition: creativePlan?.storyArc?.transition ?? null,
      ...(creativePlan?.typography?.scenes?.[index]
        ? { typography: creativePlan.typography.scenes[index] }
        : {}),
    })),
    copy: { ...brand.copy, hashtags },
    endCard: {
      ...brand.endCard,
      cta: brief.callToAction,
      duration: script.endCard.durationSeconds,
    },
    audio: audioConfig ?? { ...(brand.audio ?? {}), enabled: false },
    publishing: { ...(brand.publishing ?? {}), approved: false },
    campaign: {
      id: brief.campaignId,
      briefHash: brief.briefHash,
      generatedBy: "services/orchestrator",
      publishingApproved: false,
    },
  };

  return applyBrandDefaults(validateBrand(profile, "campaign brand profile"));
}

/** Extracts the last `Output:` path printed by the renderer. */
export function parseOutputPath(output) {
  const matches = [...String(output).matchAll(/^Output:\s*(.+)$/gm)];

  return matches.length > 0 ? matches[matches.length - 1][1].trim() : null;
}

function frameRateNumber(value) {
  if (value === null || value === undefined) return null;

  const [numerator, denominator] = String(value).split("/").map(Number);

  if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0) {
    return numerator / denominator;
  }

  const plain = Number(value);
  return Number.isFinite(plain) ? plain : null;
}

/**
 * Runs the production renderer. No arguments are added beyond the brand file
 * and platform, so the verified Phase 4.3 defaults (silent, 30 fps, 9:16,
 * safe-zone caption layout) apply unchanged.
 *
 * The returned output path is exactly the path the renderer printed. There is
 * no fallback to the newest file in a shared directory; a renderer that does
 * not report an output path fails the campaign.
 */
export async function runRenderStage({
  rendererDirectory,
  brandProfilePath,
  platform,
  outputStem,
  mediaManifestPath = null,
  logger = console.log,
  scriptPath = "src/render-video.mjs",
  timeoutMs = DEFAULT_STAGE_TIMEOUTS.renderMs,
  graceMs = TERMINATION_GRACE_MS,
} = {}) {
  const startedAt = Date.now();

  const args = [scriptPath, "--brand-file", brandProfilePath, "--platform", platform];

  if (mediaManifestPath) {
    args.push("--media-manifest", mediaManifestPath);
  }

  const result = await runChildProcess({
    label: `Production render (${platform})`,
    command: process.execPath,
    args,
    cwd: rendererDirectory,
    timeoutMs,
    graceMs,
    logger,
  });

  const parsed = parseOutputPath(result.output);

  if (!parsed) {
    throw new Error(
      "The renderer completed without printing an Output: path. " +
        "Refusing to guess which file belongs to this campaign.",
    );
  }

  const outputPath = path.isAbsolute(parsed)
    ? parsed
    : path.resolve(rendererDirectory, parsed);

  let info;

  try {
    info = await stat(outputPath);
  } catch {
    throw new Error(`The renderer reported success but its output is missing: ${outputPath}`);
  }

  if (!info.isFile() || info.size <= 0) {
    throw new Error(`The renderer produced an empty or invalid output: ${outputPath}`);
  }

  if (info.mtimeMs < startedAt - 5_000) {
    throw new Error(
      `The reported render predates this run (${new Date(info.mtimeMs).toISOString()}); ` +
        "refusing to adopt a previous file.",
    );
  }

  const provenancePath = outputPath.replace(/\.mp4$/, ".provenance.json");

  try {
    const sidecar = await stat(provenancePath);
    if (!sidecar.isFile() || sidecar.size <= 0) throw new Error("empty sidecar");
  } catch {
    throw new Error(
      `The renderer did not write a provenance sidecar next to the output: ${provenancePath}`,
    );
  }

  return {
    outputPath,
    provenancePath,
    durationMs: Date.now() - startedAt,
    log: result.output,
    timedOut: false,
    timeoutMs,
    stage: result,
  };
}

/** Copies the rendered MP4 and sidecar into the campaign package. */
export async function collectRenderArtifacts({
  outputPath,
  provenancePath,
  destinationDirectory,
}) {
  await mkdir(destinationDirectory, { recursive: true });

  const videoName = path.basename(outputPath);
  const video = path.join(destinationDirectory, videoName);
  await copyFile(outputPath, video);

  let provenance = null;

  if (provenancePath) {
    const name = path.basename(provenancePath);
    provenance = path.join(destinationDirectory, name);
    await copyFile(provenancePath, provenance);
  }

  return {
    video,
    videoName,
    provenance,
    provenanceName: provenance ? path.basename(provenance) : null,
  };
}

/**
 * ffprobe wrapper. Returns null when ffprobe is missing, fails, times out or
 * prints unparseable output. Callers must treat null as unverified.
 */
export function probeVideo(file, { timeoutMs = DEFAULT_STAGE_TIMEOUTS.ffprobeMs } = {}) {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,r_frame_rate,codec_name,pix_fmt,nb_frames",
      "-show_entries",
      "format=duration,size",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8", windowsHide: true, timeout: timeoutMs },
  );

  if (result.error || result.status !== 0) return null;

  try {
    const parsed = JSON.parse(result.stdout);
    const stream = parsed.streams?.[0] ?? {};
    const format = parsed.format ?? {};

    return {
      width: stream.width ?? null,
      height: stream.height ?? null,
      frameRate: stream.r_frame_rate ?? null,
      codec: stream.codec_name ?? null,
      pixelFormat: stream.pix_fmt ?? null,
      frames: stream.nb_frames ? Number(stream.nb_frames) : null,
      durationSeconds: format.duration ? Number(Number(format.duration).toFixed(3)) : null,
      bytes: format.size ? Number(format.size) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Fail-closed render verification.
 *
 * Required before promotion:
 * - a non-empty .mp4 and a readable provenance sidecar;
 * - a decodable video stream (ffprobe by default);
 * - expected width, height and frame rate;
 * - duration within `toleranceSeconds` of the script target;
 * - sidecar agreeing on platform/frame and publishingApproved: false;
 * - campaign brand publishing approval false.
 *
 * `allowUnverifiedRender` is an explicit, attended-preview escape hatch for a
 * machine without ffprobe. It does not relax the other checks.
 */
export async function verifyRender({
  videoPath,
  provenancePath,
  probe = probeVideo,
  expectedDurationSeconds,
  expectedWidth,
  expectedHeight,
  expectedFrameRate = 30,
  toleranceSeconds = 0.25,
  allowUnverifiedRender = false,
  campaignBrand = null,
  platform = null,
  expectedAttributionFilenames = null,
} = {}) {
  const failures = [];
  const checks = [];

  if (typeof videoPath !== "string" || !videoPath.toLowerCase().endsWith(".mp4")) {
    failures.push("render path is missing or is not an .mp4");
  }

  let videoInfo = null;

  try {
    videoInfo = await stat(videoPath);
  } catch {
    failures.push(`render file is missing: ${videoPath}`);
  }

  if (videoInfo) {
    if (!videoInfo.isFile()) failures.push("render path is not a file");
    if (videoInfo.size <= 0) failures.push("render file is empty");
    else checks.push(`non-empty MP4 (${videoInfo.size} bytes)`);
  }

  if (campaignBrand?.publishing?.approved === true) {
    failures.push("campaign brand profile has publishing.approved: true");
  } else {
    checks.push("campaign brand publishing.approved is false");
  }

  let sidecar = null;

  if (!provenancePath) {
    failures.push("provenance sidecar is missing");
  } else {
    try {
      sidecar = JSON.parse(await readFile(provenancePath, "utf8"));
      checks.push("provenance sidecar parses");
    } catch (error) {
      failures.push(`provenance sidecar is missing or invalid: ${error.message}`);
    }
  }

  if (sidecar) {
    if (sidecar.publishingApproved !== false) {
      failures.push("provenance sidecar does not record publishingApproved: false");
    } else {
      checks.push("provenance publishingApproved is false");
    }

    if (platform && sidecar.platform !== platform) {
      failures.push(
        `provenance platform "${sidecar.platform}" does not match "${platform}"`,
      );
    }

    if (
      Number.isFinite(expectedWidth) &&
      Number.isFinite(expectedHeight) &&
      sidecar.frame &&
      (sidecar.frame.width !== expectedWidth || sidecar.frame.height !== expectedHeight)
    ) {
      failures.push(
        `provenance frame ${sidecar.frame.width}x${sidecar.frame.height} does not match ` +
          `expected ${expectedWidth}x${expectedHeight}`,
      );
    }

    // Attribution must describe the clips actually used. When the selection has
    // Pexels assets, the renderer sidecar must carry them all and exactly them.
    if (Array.isArray(expectedAttributionFilenames) && expectedAttributionFilenames.length > 0) {
      const recorded = sidecar.attribution?.assetFilenames;

      if (!sidecar.attribution?.required) {
        failures.push("provenance sidecar records no required attribution");
      } else if (!Array.isArray(recorded)) {
        failures.push("provenance sidecar has no attribution asset list");
      } else {
        const expected = [...expectedAttributionFilenames].sort();
        const actual = [...recorded].sort();

        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          failures.push(
            `provenance attribution covers [${actual.join(", ")}] but the selection used ` +
              `[${expected.join(", ")}]`,
          );
        } else {
          checks.push(`attribution covers ${actual.length} selected clip(s)`);
        }
      }
    }
  }

  let properties = null;

  if (failures.length === 0) {
    properties = probe?.(videoPath) ?? null;
  }

  if (!properties) {
    if (allowUnverifiedRender) {
      checks.push("ffprobe unavailable; render accepted by explicit override");
    } else {
      failures.push(
        "ffprobe could not verify the render (fail closed). Install ffprobe, or pass " +
          "--allow-unverified-render only for an attended preview.",
      );
    }
  } else {
    if (!properties.codec) {
      failures.push("ffprobe found no decodable video stream");
    } else {
      checks.push(`decodable ${properties.codec}/${properties.pixelFormat ?? "unknown"}`);
    }

    if (properties.width !== expectedWidth || properties.height !== expectedHeight) {
      failures.push(
        `render is ${properties.width}x${properties.height}; expected ${expectedWidth}x${expectedHeight}`,
      );
    } else {
      checks.push(`resolution ${properties.width}x${properties.height}`);
    }

    const actualRate = frameRateNumber(properties.frameRate);
    const expectedRate = frameRateNumber(expectedFrameRate);

    if (actualRate === null || expectedRate === null || Math.abs(actualRate - expectedRate) > 0.01) {
      failures.push(
        `render frame rate ${properties.frameRate ?? "unknown"} does not match expected ${expectedFrameRate}`,
      );
    } else {
      checks.push(`frame rate ${properties.frameRate}`);
    }

    if (Number.isFinite(properties.bytes) && properties.bytes <= 0) {
      failures.push("ffprobe reports a zero-byte video");
    }

    if (!Number.isFinite(properties.durationSeconds)) {
      failures.push("render duration could not be read");
    } else if (!Number.isFinite(expectedDurationSeconds)) {
      failures.push("script target duration is unknown; cannot verify the render");
    } else if (Math.abs(properties.durationSeconds - expectedDurationSeconds) > toleranceSeconds) {
      failures.push(
        `render duration ${properties.durationSeconds}s differs from the script target ` +
          `${expectedDurationSeconds}s by more than ${toleranceSeconds}s`,
      );
    } else {
      checks.push(
        `duration ${properties.durationSeconds}s within ${toleranceSeconds}s of ${expectedDurationSeconds}s`,
      );
    }

    if (
      sidecar &&
      Number.isFinite(sidecar.durationSeconds) &&
      Number.isFinite(properties.durationSeconds) &&
      Math.abs(sidecar.durationSeconds - properties.durationSeconds) > 1
    ) {
      failures.push(
        `provenance duration ${sidecar.durationSeconds}s does not match video duration ` +
          `${properties.durationSeconds}s`,
      );
    }
  }

  if (failures.length > 0) {
    throw new RenderVerificationError(
      `Render verification failed: ${failures.join("; ")}`,
      { failures, checks, videoPath, provenancePath },
    );
  }

  return {
    verified: true,
    unverifiedProperties: !properties,
    properties,
    sidecar,
    checks,
    expected: {
      width: expectedWidth ?? null,
      height: expectedHeight ?? null,
      frameRate: expectedFrameRate ?? null,
      durationSeconds: expectedDurationSeconds ?? null,
      toleranceSeconds,
    },
  };
}

/** Convenience accessor used by the orchestrator for an existing file. */
export async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}
