/**
 * Scene-aware sound design (Phase 7.0).
 *
 * A verified real track can now be the primary bed. The synthetic bed remains
 * as a clearly labelled fallback when no eligible track exists. Short cues are
 * still generated locally and are optional supporting accents; they are not
 * presented as music. The renderer's audio graph owns mixing, ducking and
 * loudness limiting.
 */

import path from "node:path";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const AUDIO_SCHEMA_VERSION = 2;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const BED_VARIANTS = Object.freeze({
  warm: {
    frequencies: [174.61, 261.63],
    tremolo: { f: 0.14, d: 0.35 },
    lowpass: 4200,
    volume: 0.14,
    description: "Warm F3/C4 two-tone bed with a slow tremolo.",
  },
  curious: {
    frequencies: [196, 293.66, 392],
    tremolo: { f: 0.22, d: 0.32 },
    lowpass: 3800,
    volume: 0.12,
    description: "Curious G3/D4/G4 bed with a gentle questioning pulse.",
  },
  bright: {
    frequencies: [261.63, 392, 523.25],
    tremolo: { f: 0.3, d: 0.26 },
    lowpass: 5200,
    volume: 0.105,
    description: "Bright C4/G4/C5 bed for a saveable tips list.",
  },
  cinematic: {
    frequencies: [146.83, 220],
    tremolo: { f: 0.1, d: 0.18 },
    lowpass: 1300,
    volume: 0.135,
    description: "Low D3/A3 bed, high-passed and heavily low-passed for a restrained cinematic mood.",
  },
  playful: {
    frequencies: [196, 293.66, 392],
    tremolo: { f: 0.45, d: 0.4 },
    lowpass: 4600,
    volume: 0.1,
    description: "Playful G major bed with a bouncy tremolo.",
  },
});

function bedArgs({ duration, variant }) {
  const profile = BED_VARIANTS[variant] ?? BED_VARIANTS.warm;
  const inputs = profile.frequencies.flatMap((frequency) => [
    "-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=${duration}`,
  ]);
  const labels = profile.frequencies.map((_, index) => `[${index}:a]`).join("");

  return [
    ...inputs,
    "-filter_complex",
    `${labels}amix=inputs=${profile.frequencies.length}:duration=longest:normalize=0,` +
      `highpass=f=85,tremolo=f=${profile.tremolo.f}:d=${profile.tremolo.d},` +
      `lowpass=f=${profile.lowpass},volume=${profile.volume},` +
      `afade=t=in:d=1,afade=t=out:st=${Math.max(0, duration - 2)}:d=2[out]`,
    "-map", "[out]",
  ];
}

const CUES = Object.freeze({
  impact: {
    file: "creative-impact.wav",
    description: "Short low sine impact, faded to avoid a click.",
    args: () => [
      "-f", "lavfi", "-i", "sine=frequency=72:duration=0.55",
      "-af", "volume=0.65,lowpass=f=900,afade=t=out:st=0.05:d=0.5",
    ],
  },
  whoosh: {
    file: "creative-whoosh.wav",
    description: "Band-limited pink-noise transition sweep.",
    args: () => [
      "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=0.5",
      "-af", "highpass=f=450,lowpass=f=6500,volume=0.4,afade=t=in:d=0.08,afade=t=out:st=0.16:d=0.34",
    ],
  },
  ui: {
    file: "creative-ui.wav",
    description: "Two-tone UI confirmation with a soft decay.",
    args: () => [
      "-f", "lavfi", "-i", "sine=frequency=880:duration=0.16",
      "-f", "lavfi", "-i", "sine=frequency=1320:duration=0.16",
      "-filter_complex", "[0:a][1:a]amix=inputs=2:duration=longest,volume=0.42,afade=t=out:st=0.05:d=0.1[out]",
      "-map", "[out]",
    ],
  },
  pluck: {
    file: "creative-pluck.wav",
    description: "Soft plucked sine for a myth reveal or punchline.",
    args: () => [
      "-f", "lavfi", "-i", "sine=frequency=523.25:duration=0.3",
      "-af", "volume=0.42,afade=t=out:st=0.03:d=0.26",
    ],
  },
  chime: {
    file: "creative-chime.wav",
    description: "Warm two-tone chime for a calm takeaway.",
    args: () => [
      "-f", "lavfi", "-i", "sine=frequency=659.25:duration=0.42",
      "-f", "lavfi", "-i", "sine=frequency=987.77:duration=0.42",
      "-filter_complex", "[0:a][1:a]amix=inputs=2:duration=longest,volume=0.3,afade=t=out:st=0.08:d=0.34[out]",
      "-map", "[out]",
    ],
  },
  tick: {
    file: "creative-tick.wav",
    description: "Very short soft tick for list beats.",
    args: () => [
      "-f", "lavfi", "-i", "anoisesrc=color=white:duration=0.08",
      "-af", "highpass=f=1800,lowpass=f=5200,volume=0.18,afade=t=out:st=0.01:d=0.07",
    ],
  },
  pop: {
    file: "creative-pop.wav",
    description: "Comic low pop for a meme setup.",
    args: () => [
      "-f", "lavfi", "-i", "sine=frequency=165:duration=0.16",
      "-af", "volume=0.5,afade=t=out:st=0.02:d=0.14",
    ],
  },
  riser: {
    file: "creative-riser.wav",
    description: "Low-volume filtered noise riser for the cinematic end-card approach.",
    args: () => [
      "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=1.1",
      "-af", "highpass=f=300,lowpass=f=2400,volume=0.14,afade=t=in:d=0.6,afade=t=out:st=0.7:d=0.4",
    ],
  },
});

function runFfmpeg(args) {
  const result = spawnSync(
    "ffmpeg",
    ["-v", "error", "-y", ...args, "-ac", "2", "-ar", "48000"],
    { encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Audio synthesis failed: ${result.stderr?.trim() || `ffmpeg exited ${result.status}`}`);
  }
}

async function readExistingProvenance(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Synthesizes or reuses the selected bed variation and all short cues.
 * @returns {Promise<{directory:string, files:Record<string,string>, provenance:object}>}
 */
export async function ensureCreativeAudioAssets({
  directory,
  duration = 24,
  bedVariation = "warm",
  music = null,
  now = new Date(),
}) {
  await mkdir(directory, { recursive: true });

  const variant = BED_VARIANTS[bedVariation] ? bedVariation : "warm";
  const provenanceFile = path.join(directory, "creative-audio-provenance.json");
  const existing = await readExistingProvenance(provenanceFile);
  const files = {};
  const entries = [];
  const bedFile = `creative-bed-${variant}.wav`;
  const realTrack = music?.mode === "real" ? music.track : null;

  const ensure = async ({ kind, file, description, args, recipeKey }) => {
    const full = path.join(directory, file);
    files[kind] = full;

    const previous = existing?.assets?.find((asset) => asset.kind === kind);
    const recipeMatches =
      previous?.duration === duration && previous?.recipeKey === recipeKey;

    if (!recipeMatches || !(await fileExists(full))) {
      runFfmpeg([...args, full]);
    }

    entries.push({
      kind,
      file,
      description,
      duration,
      recipeKey,
      generator: "FFmpeg lavfi sine/anoisesrc",
      license: "Original synthesized asset, generated locally; no third-party recording.",
      reuseRights: "owned-original",
    });

    return full;
  };

  if (realTrack) {
    const extension = path.extname(realTrack.localPath) || ".mp3";
    const musicFile = `music-${realTrack.trackId}${extension}`;
    const full = path.join(directory, musicFile);
    await copyFile(path.resolve(PROJECT_ROOT, realTrack.localPath), full);
    files.music = full;
    entries.push({
      kind: "music",
      file: musicFile,
      description: `${realTrack.title} — ${realTrack.artist}`,
      duration: realTrack.durationSeconds,
      recipeKey: `real:${realTrack.trackId}:${realTrack.sha256.slice(0, 12)}`,
      generator: null,
      license: realTrack.license.name,
      licenseUrl: realTrack.license.url,
      source: realTrack.source,
      sourcePage: realTrack.sourcePage,
      trackId: realTrack.trackId,
      sha256: realTrack.sha256,
      reuseRights: realTrack.rightsStatus,
      attributionRequired: realTrack.license.attributionRequired,
      attributionText: realTrack.attributionText,
    });
  } else {
    await ensure({
      kind: "bed",
      file: bedFile,
      description: BED_VARIANTS[variant].description,
      recipeKey: `bed:${variant}:v2`,
      args: bedArgs({ duration, variant }),
    });
  }

  for (const [kind, cue] of Object.entries(CUES)) {
    await ensure({
      kind,
      file: cue.file,
      description: cue.description,
      recipeKey: `cue:${kind}:v2`,
      args: cue.args(),
    });
  }

  const provenance = {
    schemaVersion: AUDIO_SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    bedVariation: variant,
    mode: realTrack ? "real-music" : "synthesized-fallback",
    music: realTrack
      ? {
          trackId: realTrack.trackId,
          title: realTrack.title,
          artist: realTrack.artist,
          source: realTrack.source,
          sourcePage: realTrack.sourcePage,
          license: realTrack.license,
          attributionText: realTrack.attributionText,
          verificationDate: realTrack.verificationDate,
          rightsStatus: realTrack.rightsStatus,
          sha256: realTrack.sha256,
          selection: music,
          mix: music.mix ?? null,
        }
      : {
          mode: "synthesized",
          reason: music?.reasons?.join(" ") ?? "No real track was selected; using the labelled local fallback.",
          rightsStatus: "owned-original",
        },
    note: realTrack
      ? "The primary bed is a verified real recording from the catalogue. Sound effects are separate local synthesis. Human listening review remains pending."
      : "All sound assets are deterministic local FFmpeg synthesis. No platform music, trending audio or downloaded sample is used. Human listening review remains pending.",
    assets: entries,
    synchronization: "Cues are placed at format-specific scene/end-card events; no beat grid was available, so cue placement is not beat-aware.",
  };

  await writeFile(provenanceFile, JSON.stringify(provenance, null, 2) + "\n", "utf8");

  return { directory, files, provenance, provenanceFile, bedVariation: variant };
}

/** Converts the blueprint into the renderer's existing audio graph config. */
export function buildBrandAudio({ direction, files, music = null, durationSeconds = 0 }) {
  if (!direction || !files) {
    return { enabled: false, music: [], sfx: [], voiceover: null };
  }

  const realTrack = music?.mode === "real" ? music.track : null;

  const typeToFile = {
    impact: files.impact,
    whoosh: files.whoosh,
    ui: files.ui,
    pluck: files.pluck,
    chime: files.chime,
    tick: files.tick,
    pop: files.pop,
    riser: files.riser,
  };

  return {
    enabled: true,
    targetLoudnessLufs: -14,
    truePeakDb: -1.5,
    ducking: { threshold: 0.03, ratio: 6, attackMs: 20, releaseMs: 260, makeup: 1 },
    music: [
      {
        file: files.music ?? files.bed,
        // Real songs sit clearly above sound effects; the synth fallback stays quiet.
        volume: realTrack ? Math.max(direction.volume ?? 0.12, 0.22) : (direction.volume ?? 0.12),
        start: realTrack ? (music?.mix?.start ?? 0) : 0,
        fadeIn: realTrack ? 1.2 : 0.8,
        fadeOut: realTrack ? 2 : 1.5,
        loop: realTrack ? (music?.mix?.loop ?? realTrack.durationSeconds < durationSeconds) : true,
        ...(realTrack
          ? {
              rightsStatus: realTrack.rightsStatus,
              allowedDestinations: realTrack.license.allowedDestinations,
              trackId: realTrack.trackId,
              sha256: realTrack.sha256,
              synthetic: false,
            }
          : { rightsStatus: "owned-original", synthetic: true }),
      },
    ],
    sfx: direction.cues
      .filter((cue) => typeToFile[cue.type])
      .map((cue) => ({
        file: typeToFile[cue.type],
        time: cue.at,
        volume: (cue.volume ?? 0.4) * (realTrack ? 0.7 : 1),
        fadeOut: 0.2,
      })),
    voiceover: null,
  };
}

/** Copies generated stems into a package for human listening review. */
export async function copyAudioForReview({ files, destinationDirectory }) {
  await mkdir(destinationDirectory, { recursive: true });
  const copied = [];

  for (const [kind, file] of Object.entries(files)) {
    const destination = path.join(destinationDirectory, `${kind}-${path.basename(file)}`);
    await copyFile(file, destination);
    copied.push({ kind, file: path.basename(destination), packagePath: `audio/${path.basename(destination)}` });
  }

  return copied;
}

/** Extracts the final mixed programme audio as WAV for listening review. */
export async function extractAudioForReview({ videoPath, outputPath }) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const result = spawnSync(
    "ffmpeg",
    ["-v", "error", "-y", "-i", videoPath, "-map", "0:a:0", "-c:a", "pcm_s16le", outputPath],
    { encoding: "utf8", windowsHide: true, timeout: 120_000 },
  );

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not extract review audio: ${result.stderr?.trim() || `ffmpeg exited ${result.status}`}`);
  }

  return { file: outputPath, packagePath: `audio/${path.basename(outputPath)}` };
}
