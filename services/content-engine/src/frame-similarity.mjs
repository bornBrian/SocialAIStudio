/**
 * Real-frame visual similarity (Phase 7.2).
 *
 * Complements the metadata composition proxy with an actual image comparison:
 * three representative frames per clip are decoded by ffmpeg at 9x8 grayscale
 * and reduced to a 64-bit difference hash (dHash). Two clips are compared by
 * the mean of each frame's best match in the other clip, so a shared shot or
 * the same source clip re-encoded is detectable without a model or a vision
 * service.
 *
 * What this is:
 * - a reproducible perceptual hash over real decoded pixels;
 * - sensitive to coarse luminance gradients and repeated compositions;
 * - cheap (ffmpeg only, no extra dependencies).
 *
 * What this is not:
 * - face recognition, object detection or semantic understanding;
 * - proof that two clips show the same person, product or location;
 * - a substitute for a human visual review before publishing.
 *
 * A dHash ignores colour and fine detail, so two unrelated clips with similar
 * light/dark structure can score moderately high. Thresholds are therefore
 * conservative and always reported with the measured values.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const serviceDirectory = path.resolve(scriptDirectory, "..");
export const DATA_DIRECTORY = path.join(serviceDirectory, "data");
export const SIGNATURE_FILE = path.join(DATA_DIRECTORY, "frame-signatures.json");
export const CATALOGUE_FILE = path.join(DATA_DIRECTORY, "media-catalog.json");

export const FRAME_WIDTH = 9; // 9 columns -> 8 horizontal comparisons per row
export const FRAME_HEIGHT = 8;
export const FRAME_COUNT = 3;
export const SAMPLE_POINTS = Object.freeze([0.2, 0.5, 0.8]);
// Mean of per-frame best-match dHash similarity.
export const NEAR_DUPLICATE_THRESHOLD = 0.9;
export const REPEATED_COMPOSITION_THRESHOLD = 0.82;
export const SIGNATURE_METHOD =
  "ffmpeg 9x8 grayscale dHash, 3 frames at 20/50/80% duration, mean of per-frame best match";
export const SIGNATURE_LIMITATION =
  "Perceptual luminance-gradient comparison only. Not face/object recognition and not semantic understanding.";

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

/** Computes a 64-bit dHash hex string from a 9x8 grayscale buffer. */
export function dhashFromGray(buffer, width = FRAME_WIDTH, height = FRAME_HEIGHT) {
  if (!buffer || buffer.length < width * height) {
    throw new Error(`dHash needs a ${width}x${height} grayscale frame.`);
  }

  let bits = "";

  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width - 1; column += 1) {
      const left = buffer[row * width + column];
      const right = buffer[row * width + column + 1];
      bits += left > right ? "1" : "0";
    }
  }

  let hex = "";
  for (let index = 0; index < bits.length; index += 4) {
    hex += parseInt(bits.slice(index, index + 4), 2).toString(16);
  }

  return hex;
}

export function hammingDistance(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) {
    throw new Error("Hamming distance needs two equal-length hash strings.");
  }

  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    let xor = parseInt(left[index], 16) ^ parseInt(right[index], 16);
    while (xor) {
      distance += xor & 1;
      xor >>= 1;
    }
  }

  return distance;
}

export function hashSimilarity(left, right) {
  const bits = left.length * 4;
  return Math.round(clamp01(1 - hammingDistance(left, right) / bits) * 1000) / 1000;
}

/**
 * Compares two clips using the mean of each frame's best match in the other
 * clip. `max` records the single closest frame pair, which is useful for
 * explaining a match.
 */
export function compareFrameHashes(leftHashes, rightHashes) {
  if (!Array.isArray(leftHashes) || !Array.isArray(rightHashes)) return null;
  if (leftHashes.length === 0 || rightHashes.length === 0) return null;

  const leftBest = leftHashes.map((hash) =>
    Math.max(...rightHashes.map((other) => hashSimilarity(hash, other))),
  );
  const rightBest = rightHashes.map((hash) =>
    Math.max(...leftHashes.map((other) => hashSimilarity(hash, other))),
  );
  const all = [...leftBest, ...rightBest];
  const mean = Math.round((all.reduce((sum, value) => sum + value, 0) / all.length) * 1000) / 1000;
  const max = Math.round(Math.max(...all) * 1000) / 1000;

  return {
    similarity: mean,
    max,
    nearDuplicate: mean >= NEAR_DUPLICATE_THRESHOLD,
    repeatedComposition: mean >= REPEATED_COMPOSITION_THRESHOLD,
    thresholds: {
      nearDuplicate: NEAR_DUPLICATE_THRESHOLD,
      repeatedComposition: REPEATED_COMPOSITION_THRESHOLD,
    },
  };
}

export function sampleFrameTimes(durationSeconds, count = FRAME_COUNT) {
  const duration = Number(durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0) return [];

  return SAMPLE_POINTS.slice(0, count).map((point) =>
    Math.round(Math.min(duration - 0.05, Math.max(0.05, duration * point)) * 1000) / 1000,
  );
}

/** Decodes one representative frame and returns its dHash. */
export function extractFrameHash(
  file,
  timeSeconds,
  { ffmpegPath = "ffmpeg", timeoutMs = 30_000 } = {},
) {
  const result = spawnSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-ss",
      String(timeSeconds),
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      `scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:flags=area,format=gray`,
      "-f",
      "rawvideo",
      "-",
    ],
    {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      encoding: null,
    },
  );

  if (result.error) {
    throw new Error(`ffmpeg could not decode ${path.basename(file)}: ${result.error.message}`);
  }

  if (result.status !== 0 || !result.stdout) {
    const stderr = result.stderr ? result.stderr.toString("utf8").trim() : "";
    throw new Error(
      `ffmpeg produced no frame for ${path.basename(file)} at ${timeSeconds}s${stderr ? `: ${stderr}` : ""}`,
    );
  }

  return dhashFromGray(result.stdout, FRAME_WIDTH, FRAME_HEIGHT);
}

export function buildFrameSignature(
  file,
  { durationSeconds, ffmpegPath = "ffmpeg", frameCount = FRAME_COUNT } = {},
) {
  const times = sampleFrameTimes(durationSeconds, frameCount);

  if (times.length === 0) {
    throw new Error(`${path.basename(file)} has no usable duration for frame sampling.`);
  }

  const hashes = times.map((time) => extractFrameHash(file, time, { ffmpegPath }));

  return {
    method: SIGNATURE_METHOD,
    limitation: SIGNATURE_LIMITATION,
    frameWidth: FRAME_WIDTH,
    frameHeight: FRAME_HEIGHT,
    sampleTimesSeconds: times,
    hashes,
  };
}

export async function loadFrameSignatures(file = SIGNATURE_FILE) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.clips || typeof parsed.clips !== "object") {
      throw new Error("frame-signatures.json is malformed.");
    }
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") {
      return {
        schemaVersion: 1,
        method: SIGNATURE_METHOD,
        limitation: SIGNATURE_LIMITATION,
        thresholds: {
          nearDuplicate: NEAR_DUPLICATE_THRESHOLD,
          repeatedComposition: REPEATED_COMPOSITION_THRESHOLD,
        },
        clips: {},
      };
    }
    throw new Error(`Could not read frame signatures: ${error.message}`);
  }
}

export function signatureForFilename(signatures, filename) {
  return signatures?.clips?.[filename] ?? null;
}

/**
 * Compares a candidate against already selected clips. Returns null when one
 * side has no real-frame signature, so callers can report the fallback instead
 * of pretending a comparison happened.
 */
export function compareSelectedToCandidate(signatures, candidateFilename, selectedFilenames) {
  const candidate = signatureForFilename(signatures, candidateFilename);
  if (!candidate) return null;

  const pairs = [];

  for (const filename of selectedFilenames) {
    const other = signatureForFilename(signatures, filename);
    if (!other) continue;
    const comparison = compareFrameHashes(candidate.hashes, other.hashes);
    if (comparison) pairs.push({ other: filename, ...comparison });
  }

  if (pairs.length === 0) return null;

  return {
    maxSimilarity: Math.max(...pairs.map((pair) => pair.similarity)),
    nearest: pairs.sort((a, b) => b.similarity - a.similarity)[0],
    pairs,
  };
}

export function visualSimilarityForSequence(signatures, filenames) {
  const pairs = [];
  const missing = [];

  for (let left = 0; left < filenames.length; left += 1) {
    for (let right = left + 1; right < filenames.length; right += 1) {
      const leftHash = signatureForFilename(signatures, filenames[left]);
      const rightHash = signatureForFilename(signatures, filenames[right]);
      if (!leftHash || !rightHash) {
        missing.push({ left: filenames[left], right: filenames[right] });
        continue;
      }
      const comparison = compareFrameHashes(leftHash.hashes, rightHash.hashes);
      if (comparison) {
        pairs.push({ left: filenames[left], right: filenames[right], ...comparison });
      }
    }
  }

  return {
    method: SIGNATURE_METHOD,
    limitation: SIGNATURE_LIMITATION,
    thresholds: {
      nearDuplicate: NEAR_DUPLICATE_THRESHOLD,
      repeatedComposition: REPEATED_COMPOSITION_THRESHOLD,
    },
    pairs,
    missing,
    maxSimilarity: pairs.length > 0 ? Math.max(...pairs.map((pair) => pair.similarity)) : null,
    nearDuplicates: pairs.filter((pair) => pair.nearDuplicate).length,
    repeatedCompositions: pairs.filter((pair) => pair.repeatedComposition).length,
  };
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}

export async function generateFrameSignatures({
  catalogueFile = CATALOGUE_FILE,
  outputFile = SIGNATURE_FILE,
  projectRoot = path.resolve(serviceDirectory, "../.."),
  ffmpegPath = "ffmpeg",
  logger = console.log,
} = {}) {
  const catalogue = JSON.parse(await readFile(catalogueFile, "utf8"));
  if (!Array.isArray(catalogue.assets)) {
    throw new Error("media-catalog.json has no assets array.");
  }

  const clips = {};
  const failures = [];

  for (const asset of catalogue.assets) {
    const file = path.resolve(projectRoot, asset.relativePath ?? "");
    try {
      const signature = buildFrameSignature(file, {
        durationSeconds: asset.durationSeconds,
        ffmpegPath,
      });
      clips[asset.filename] = {
        filename: asset.filename,
        category: asset.category,
        creator: asset.creator ?? null,
        durationSeconds: asset.durationSeconds,
        ...signature,
      };
      logger(`Hashed ${asset.filename} (${signature.hashes.length} frames)`);
    } catch (error) {
      failures.push({ filename: asset.filename, reason: error.message });
      logger(`Frame signature skipped for ${asset.filename}: ${error.message}`);
    }
  }

  const output = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    method: SIGNATURE_METHOD,
    limitation: SIGNATURE_LIMITATION,
    thresholds: {
      nearDuplicate: NEAR_DUPLICATE_THRESHOLD,
      repeatedComposition: REPEATED_COMPOSITION_THRESHOLD,
    },
    clipCount: Object.keys(clips).length,
    failures,
    clips,
  };

  await writeJsonAtomic(outputFile, output);
  return output;
}

async function main() {
  const output = await generateFrameSignatures();
  console.log(`\nFrame signatures: ${output.clipCount} clip(s), ${output.failures.length} failure(s)`);
  console.log(`Method: ${output.method}`);
  console.log(`Output: ${SIGNATURE_FILE}`);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`\nFRAME SIGNATURES FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}
