#!/usr/bin/env node
/**
 * FootbaPlays sound design and mix.
 *
 * Takes the per-scene narration WAVs produced by deploy/football-voice.py and
 * the timeline written by deploy/football-revideo.mjs, and builds the full
 * stereo 48 kHz mix the way an illustrated football film sounds:
 *
 *   - narration, gently cleaned (high-pass, light compression), no dead air
 *   - a continuous low music bed, looped and crossfaded between tracks
 *   - music ducked under the voice with a sidechain compressor
 *   - short whoosh / pop / riser cues on scene changes and card reveals
 *   - two-pass EBU loudness normalisation to the channel target
 *
 * Everything is free: Mixkit catalogue music (already in the repo) and the
 * locally generated SFX in assets/sfx/finance. No paid service, no download.
 *
 * Usage:
 *   node deploy/football-audio-mix.mjs --timeline <timeline.json> --story <story.json> \
 *        --out <final-audio.wav> [--report audio-report.json] [--duration 123.4]
 *
 * timeline.json: { totalSeconds, timeline: [ { scene_id, sceneStartSeconds,
 *   sceneEndSeconds, voiceStartSeconds, voiceFile, sfx, musicMood } ] }
 * story.json:    { music: { trackId, volume } | { segments: [ { fromSceneId, trackId, volume } ] } }
 */
import { spawnSync } from "node:child_process";
import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_FILE = path.join(ROOT, "services/orchestrator/data/music-catalog.json");
const CHANNEL_FILE = path.join(ROOT, "config/channels/footbaplays.json");

const SFX_FILES = {
  whoosh: path.join(ROOT, "assets/sfx/finance/whoosh.wav"),
  pop: path.join(ROOT, "assets/sfx/finance/pop.wav"),
  click: path.join(ROOT, "assets/sfx/finance/click.wav"),
  riser: path.join(ROOT, "assets/sfx/finance/riser.wav"),
};

const DEFAULTS = {
  // Mix levels are in linear gain. A bed around 0.11-0.15 sits roughly 22-26 dB
  // under a normalised voice, which is the Tifo balance.
  musicVolume: 0.12,
  sfxVolume: 0.55,
  duckThreshold: 0.02,
  duckRatio: 8,
  duckAttack: 15,
  duckRelease: 320,
  loudnessIntegrated: -15,
  loudnessTruePeak: -1.5,
  loudnessRange: 11,
};

function parseArgs(argv) {
  const options = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--timeline") options.timeline = argv[++i];
    else if (key === "--story") options.story = argv[++i];
    else if (key === "--out") options.out = argv[++i];
    else if (key === "--report") options.report = argv[++i];
    else if (key === "--duration") options.duration = Number(argv[++i]);
  }
  return options;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

async function exists(file) {
  try { await stat(file); return true; } catch { return false; }
}

function resolveFromRoot(file) {
  return path.isAbsolute(file) ? file : path.join(ROOT, file);
}

function parseLoudnormJson(stderr) {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try { return JSON.parse(stderr.slice(start, end + 1)); } catch { return null; }
}

function buildMusicSegments(story, timeline, totalSeconds, catalogue) {
  const find = (trackId) => {
    const track = (catalogue.tracks ?? []).find((t) => t.trackId === trackId);
    if (!track) throw new Error(`Music track not found in catalogue: ${trackId}`);
    const file = resolveFromRoot(track.localPath || "");
    return { track, file };
  };
  const configured = story.music ?? {};
  const wanted = Array.isArray(configured.segments) && configured.segments.length
    ? configured.segments
    : [{ fromSceneId: 1, trackId: configured.trackId ?? "mixkit-614", volume: configured.volume ?? DEFAULTS.musicVolume }];

  const sceneStart = (sceneId) => {
    const entry = timeline.find((item) => Number(item.scene_id) === Number(sceneId));
    return entry ? Number(entry.sceneStartSeconds) : 0;
  };

  const sorted = wanted
    .map((seg) => ({
      trackId: seg.trackId ?? configured.trackId ?? "mixkit-614",
      startSeconds: Math.max(0, sceneStart(seg.fromSceneId ?? 1)),
      volume: Number(seg.volume ?? configured.volume ?? DEFAULTS.musicVolume),
    }))
    .sort((a, b) => a.startSeconds - b.startSeconds);

  return sorted.map((seg, index) => {
    const { track, file } = find(seg.trackId);
    const endSeconds = index + 1 < sorted.length ? sorted[index + 1].startSeconds : totalSeconds;
    return {
      ...seg,
      endSeconds,
      lengthSeconds: Math.max(1, endSeconds - seg.startSeconds),
      track,
      file,
    };
  });
}

function buildSfxCues(timeline) {
  const cues = [];
  for (let i = 0; i < timeline.length; i += 1) {
    const item = timeline[i];
    const effect = String(item.sfx ?? (i === 0 ? "none" : "whoosh")).toLowerCase();
    if (!effect || effect === "none") continue;
    const file = SFX_FILES[effect];
    if (!file) continue;
    cues.push({
      effect,
      file,
      atSeconds: Number(item.sceneStartSeconds) + Number(item.sfxOffsetSeconds ?? 0),
      volume: Number(item.sfxVolume ?? (effect === "whoosh" ? DEFAULTS.sfxVolume : DEFAULTS.sfxVolume * 0.8)),
    });
  }
  return cues;
}

async function main() {
  const options = parseArgs(process.argv);
  if (!options.timeline || !options.out) {
    console.error("Usage: node deploy/football-audio-mix.mjs --timeline timeline.json --story story.json --out final-audio.wav [--report audio-report.json]");
    process.exitCode = 1;
    return;
  }
  const workDir = path.dirname(path.resolve(options.timeline));
  const timelineFile = JSON.parse(await readFile(options.timeline, "utf8"));
  const timeline = timelineFile.timeline ?? [];
  const story = options.story ? JSON.parse(await readFile(options.story, "utf8")) : {};
  const channel = JSON.parse(await readFile(CHANNEL_FILE, "utf8"));
  const catalogue = JSON.parse(await readFile(CATALOG_FILE, "utf8"));
  const audioCfg = { ...DEFAULTS, ...(channel.audio?.mix ?? {}) };
  const totalSeconds = Number(options.duration ?? timelineFile.totalSeconds ?? 0);
  if (!(totalSeconds > 0)) throw new Error("timeline has no totalSeconds");

  const voiceClips = timeline.map((item) => ({ ...item, file: path.resolve(workDir, item.voiceFile) }));
  for (const clip of voiceClips) {
    if (!(await exists(clip.file))) throw new Error(`Voice clip missing: ${clip.file}`);
  }
  const musicSegments = buildMusicSegments(story, timeline, totalSeconds, catalogue);
  for (const seg of musicSegments) {
    if (!(await exists(seg.file))) throw new Error(`Music file missing: ${seg.file}`);
  }
  const sfxCues = buildSfxCues(timeline);
  for (const cue of sfxCues) {
    if (!(await exists(cue.file))) throw new Error(`SFX missing: ${cue.file}`);
  }

  const inputs = [];
  const filters = [];
  let inputCount = 0;

  // --- voice -------------------------------------------------------------
  voiceClips.forEach((clip, index) => {
    inputs.push("-i", clip.file);
    inputCount += 1;
    const delayMs = Math.max(0, Math.round(Number(clip.voiceStartSeconds) * 1000));
    filters.push(
      `[${index}:a]aresample=48000,aformat=channel_layouts=stereo,` +
      `adelay=${delayMs}:all=1,volume=1.0[v${index}]`
    );
  });
  const voiceLabels = voiceClips.map((_, i) => `[v${i}]`).join("");
  filters.push(
    `${voiceLabels}amix=inputs=${voiceClips.length}:duration=longest:normalize=0,` +
    `apad=whole_dur=${totalSeconds.toFixed(3)},atrim=duration=${totalSeconds.toFixed(3)},asetpts=PTS-STARTPTS,` +
    `highpass=f=85,acompressor=threshold=0.08:ratio=2.5:attack=8:release=180:makeup=1.4,` +
    `asplit=2[vo][vokey]`
  );

  // --- music -------------------------------------------------------------
  const musicStartIndex = inputCount;
  musicSegments.forEach((seg, index) => {
    inputs.push("-stream_loop", "-1", "-i", seg.file);
    inputCount += 1;
    const delayMs = Math.max(0, Math.round(seg.startSeconds * 1000));
    const fadeOutStart = Math.max(0, seg.lengthSeconds - 1.4);
    filters.push(
      `[${musicStartIndex + index}:a]aresample=48000,aformat=channel_layouts=stereo,` +
      `atrim=duration=${seg.lengthSeconds.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `volume=${Number(seg.volume).toFixed(3)},` +
      `afade=t=in:st=0:d=0.9,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=1.4,` +
      `adelay=${delayMs}:all=1[m${index}]`
    );
  });
  const musicLabels = musicSegments.map((_, i) => `[m${i}]`).join("");
  filters.push(
    `${musicLabels}amix=inputs=${musicSegments.length}:duration=longest:normalize=0,` +
    `apad=whole_dur=${totalSeconds.toFixed(3)},atrim=duration=${totalSeconds.toFixed(3)},asetpts=PTS-STARTPTS[music]`
  );
  filters.push(
    `[music][vokey]sidechaincompress=threshold=${audioCfg.duckThreshold}:ratio=${audioCfg.duckRatio}:` +
    `attack=${audioCfg.duckAttack}:release=${audioCfg.duckRelease}:makeup=1[ducked]`
  );

  // --- sfx ---------------------------------------------------------------
  let sfxBus = null;
  if (sfxCues.length) {
    const sfxStartIndex = inputCount;
    sfxCues.forEach((cue, index) => {
      inputs.push("-i", cue.file);
      inputCount += 1;
      const delayMs = Math.max(0, Math.round(cue.atSeconds * 1000));
      filters.push(
        `[${sfxStartIndex + index}:a]aresample=48000,aformat=channel_layouts=stereo,` +
        `volume=${Number(cue.volume).toFixed(3)},adelay=${delayMs}:all=1[s${index}]`
      );
    });
    const labels = sfxCues.map((_, i) => `[s${i}]`).join("");
    filters.push(
      `${labels}amix=inputs=${sfxCues.length}:duration=longest:normalize=0,` +
      `apad=whole_dur=${totalSeconds.toFixed(3)},atrim=duration=${totalSeconds.toFixed(3)}[sfxbus]`
    );
    sfxBus = "[sfxbus]";
  }

  const baseGraph = `${filters.join(";")};[vo][ducked]${sfxBus ?? ""}amix=inputs=${sfxBus ? 3 : 2}:duration=first:normalize=0`;
  const loudness = {
    I: Number(audioCfg.loudnessIntegrated),
    TP: Number(audioCfg.loudnessTruePeak),
    LRA: Number(audioCfg.loudnessRange),
  };

  // --- pass 1: measure the mix, then pass 2: linear loudness correction ---
  const pass1 = run("ffmpeg", [
    "-y", "-hide_banner", "-nostats", ...inputs,
    "-filter_complex", `${baseGraph},loudnorm=I=${loudness.I}:TP=${loudness.TP}:LRA=${loudness.LRA}:print_format=json[measured]`,
    "-map", "[measured]", "-f", "null", "-",
  ]);
  if (pass1.code !== 0) throw new Error(`Audio mix pass 1 failed:\n${pass1.stderr.slice(-1200)}`);
  const measured = parseLoudnormJson(pass1.stderr) ?? {};
  const secondPass =
    `loudnorm=I=${loudness.I}:TP=${loudness.TP}:LRA=${loudness.LRA}` +
    `:measured_I=${measured.input_i ?? -24}:measured_TP=${measured.input_tp ?? -2}` +
    `:measured_LRA=${measured.input_lra ?? 7}:measured_thresh=${measured.input_thresh ?? -34}` +
    `:offset=${measured.target_offset ?? 0}:linear=true:print_format=json`;

  const outFile = path.resolve(options.out);
  const pass2 = run("ffmpeg", [
    "-y", "-hide_banner", "-nostats", ...inputs,
    "-filter_complex", `${baseGraph},${secondPass}[out]`,
    "-map", "[out]", "-t", totalSeconds.toFixed(3),
    "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outFile,
  ]);
  if (pass2.code !== 0) throw new Error(`Audio mix pass 2 failed:\n${pass2.stderr.slice(-1200)}`);
  const finalMeasured = parseLoudnormJson(pass2.stderr) ?? {};

  // --- verify -------------------------------------------------------------
  const probe = run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-show_entries", "stream=channels,sample_rate,codec_name",
    "-of", "json", outFile,
  ]);
  const probeJson = JSON.parse(probe.stdout || "{}");
  const stream = (probeJson.streams ?? [])[0] ?? {};
  const silence = run("ffmpeg", [
    "-hide_banner", "-nostats", "-i", outFile,
    "-af", "silencedetect=noise=-45dB:d=0.7", "-f", "null", "-",
  ]);
  const gapStarts = [...silence.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const gapDurations = [...silence.stderr.matchAll(/silence_duration: ([\d.]+)/g)].map((m) => Number(m[1]));
  const maxSilence = gapDurations.length ? Math.max(...gapDurations) : 0;

  const report = {
    schemaVersion: 1,
    kind: "football-audio-mix",
    generatedAt: new Date().toISOString(),
    file: path.relative(ROOT, outFile).replaceAll("\\", "/"),
    durationSeconds: Number(probeJson.format?.duration ?? 0),
    sampleRate: Number(stream.sample_rate ?? 0),
    channels: Number(stream.channels ?? 0),
    codec: stream.codec_name ?? null,
    loudness: {
      targetIntegratedLufs: loudness.I,
      targetTruePeakDbtp: loudness.TP,
      measuredIntegratedLufs: Number(finalMeasured.output_i ?? measured.input_i ?? 0),
      measuredTruePeakDbtp: Number(finalMeasured.output_tp ?? measured.input_tp ?? 0),
      measuredLra: Number(finalMeasured.output_lra ?? measured.input_lra ?? 0),
    },
    music: musicSegments.map((seg) => ({
      trackId: seg.track.trackId,
      title: seg.track.title,
      artist: seg.track.artist,
      licence: seg.track.license?.name ?? null,
      fromSeconds: seg.startSeconds,
      toSeconds: seg.endSeconds,
      volume: seg.volume,
    })),
    sfx: sfxCues.map((cue) => ({ effect: cue.effect, atSeconds: cue.atSeconds, volume: cue.volume })),
    voice: {
      clips: voiceClips.length,
      wordsPerMinute: (() => {
        const words = voiceClips.reduce((total, item) => total + Number(item.words ?? 0), 0);
        const seconds = voiceClips.reduce((total, item) => total + Number(item.voiceSeconds ?? 0), 0);
        return seconds ? Math.round((words / seconds) * 60 * 10) / 10 : null;
      })(),
    },
    deadAir: {
      thresholdDb: -45,
      gapsOver0_7Seconds: gapStarts.length,
      longestGapSeconds: Number(maxSilence.toFixed(3)),
    },
  };
  const reportFile = options.report ? path.resolve(options.report) : outFile.replace(/\.wav$/i, "-audio-report.json");
  await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(
    `Audio ready: ${report.durationSeconds.toFixed(1)}s, ${report.sampleRate} Hz, ${report.channels} ch, ` +
    `${report.loudness.measuredIntegratedLufs} LUFS, ${report.loudness.measuredTruePeakDbtp} dBTP, ` +
    `music ${report.music.length} track(s), sfx ${report.sfx.length}, longest gap ${report.deadAir.longestGapSeconds}s`
  );
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
