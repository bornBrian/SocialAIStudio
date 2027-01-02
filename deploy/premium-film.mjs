#!/usr/bin/env node
/**
 * Premium 4K UHD nature film renderer (zero cost, NVENC/AMF + FFmpeg).
 *
 * Built for the "4K Earth" / "Swiss View 4K" style films: true 3840x2160
 * upload, vivid unified LUT, continuous slow camera motion, cross-dissolve
 * transitions, an elegant opening title, layered music + real ambience +
 * transition swells, -15 LUFS loudness, sidecar provenance and 3 thumbnails.
 * Every source clip is a local licensed 4K UHD file (Pexels). No YouTube
 * footage is downloaded or reused.
 *
 * Usage:
 *   node deploy/premium-film.mjs --brief config/premium/<file>.json
 *   node deploy/premium-film.mjs --brief <file> --skip-shots --max-shots 3
 *   node deploy/premium-film.mjs --brief <file> --no-final --skip-thumbs
 *
 * Brief shape (see config/premium/nature-4k-vol-1.json):
 *   slug, uploadTitle, headline, tagline, description, tags, hashtags,
 *   shots [{ clip, at, duration, motion }], transition { type, seconds },
 *   openingTitle { line1, line2, seconds }, music { trackIds, volume },
 *   ambience { clips, volume }, sfx { swell, volume }, grade { lut, contrast, saturation },
 *   thumbnail { headline, subline, picks }, output { width, height, fps, videoBitrate }
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, unlink, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ffPath } from "../apps/renderer/src/lib/draw-text.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args, { cwd = ROOT, timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, windowsHide: true, env: process.env });
    let stdout = "";
    let stderr = "";
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Ignore.
        }
      }, timeoutMs);
    }
    child.stdout?.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr?.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(error.message) });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function probeVideo(file) {
  const result = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,duration", "-show_entries", "format=duration", "-of", "json", file]);
  try {
    const stream = JSON.parse(result.stdout).streams?.[0] ?? {};
    const format = JSON.parse(result.stdout).format ?? {};
    return {
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0,
      duration: Number(format.duration) || Number(stream.duration) || 0,
    };
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const options = {
    brief: null,
    out: path.join(ROOT, "exports", "nature-4k"),
    work: path.join(ROOT, "tmp", "premium"),
    skipShots: false,
    noFinal: false,
    noAudio: false,
    skipThumbs: false,
    maxShots: null,
  };
  for (let index = 2; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--brief") options.brief = path.resolve(argv[++index]);
    else if (key === "--out") options.out = path.resolve(argv[++index]);
    else if (key === "--work") options.work = path.resolve(argv[++index]);
    else if (key === "--skip-shots") options.skipShots = true;
    else if (key === "--no-final") options.noFinal = true;
    else if (key === "--no-audio") options.noAudio = true;
    else if (key === "--skip-thumbs") options.skipThumbs = true;
    else if (key === "--max-shots") options.maxShots = Number(argv[++index]) || null;
  }
  return options;
}

function pickEncoder() {
  return process.env.PREMIUM_ENCODER || "h264_nvenc";
}

/** First existing font file: env override, Windows font, then Linux font. */
function fontFile(envName, candidates) {
  const fromEnv = String(process.env[envName] ?? "").trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return candidates.find((file) => existsSync(file)) ?? candidates[candidates.length - 1];
}

function encoderArgs(bitrate, fps) {
  const encoder = pickEncoder();
  if (encoder === "libx264") {
    // Cloud runners have no GPU: preset and CRF can be tuned with env vars.
    const preset = process.env.PREMIUM_X264_PRESET || "medium";
    const crf = process.env.PREMIUM_X264_CRF || "18";
    return ["-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p", "-r", String(fps)];
  }
  if (encoder === "h264_amf") {
    return ["-c:v", "h264_amf", "-b:v", bitrate, "-maxrate", bitrate, "-bufsize", "240M", "-pix_fmt", "nv12", "-r", String(fps)];
  }
  return ["-c:v", "h264_nvenc", "-preset", "p5", "-b:v", bitrate, "-maxrate", bitrate, "-bufsize", "240M", "-g", String(fps * 2), "-pix_fmt", "yuv420p", "-profile:v", "high", "-r", String(fps)];
}

function slowMoFilter(speed, fps, mode) {
  // Smooth slow motion: probe-style frame blending (mi_mode=blend) instead of
  // plain frame doubling. Each output frame is a real mix of its neighbours,
  // so pans and water flow stay fluid at 0.5x. Mode "mci" uses motion
  // compensated interpolation (slower, can warp water). Mode "none" = old duplicate.
  const kind = mode ?? "blend";
  if (kind === "none") return `setpts=PTS/${speed},fps=${fps}`;
  if (kind === "mci") return `setpts=PTS/${speed},minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none`;
  return `setpts=PTS/${speed},minterpolate=fps=${fps}:mi_mode=blend:scd=none`;
}

function motionFilter(motion, width, height, fps, duration) {
  // Slow floating pan via a slightly larger scale + animated crop. This is
  // light enough for 4K on a small machine (zoompan at 4K needs far too much
  // memory/time). Natural footage motion carries the shot.
  const padW = Math.round((width * 1.08) / 2) * 2;
  const padH = Math.round((height * 1.08) / 2) * 2;
  const vertical = motion === "drift_up" || motion === "drift_down";
  const firstLow = motion === "pan_left" || motion === "slow_zoom_out" || motion === "drift_up";
  const start = firstLow ? 0.78 : 0.22;
  const end = firstLow ? 0.22 : 0.78;
  const move = `(${start}+(${end}-${start})*min(1,t/${Math.max(1, duration).toFixed(2)}))`;
  if (vertical) {
    return `scale=${padW}:${padH}:flags=bilinear,crop=${width}:${height}:x='(iw-ow)/2':y='(ih-oh)*${move}'`;
  }
  return `scale=${padW}:${padH}:flags=bilinear,crop=${width}:${height}:x='(iw-ow)*${move}':y='(ih-oh)/2'`;
}

async function pool(items, concurrency, worker) {
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, runner));
}

async function renderShot({ shot, index, clipInfo, brief, width, height, fps, segFile, lutPath, threads = 4 }) {
  const speed = Math.max(0.3, Math.min(1.0, Number(shot.speed ?? 1.0)));
  const sourceDuration = Math.max(2.5, Math.min(shot.duration * speed, clipInfo.duration - shot.at - 0.35));
  const outDuration = sourceDuration / speed;
  const useLut = brief.grade?.useLut === true && lutPath;
  const eqParts = [
    `contrast=${brief.grade.contrast ?? 1.06}`,
    `saturation=${brief.grade.saturation ?? 1.06}`,
    `gamma=${brief.grade.gamma ?? 1.0}`,
  ];
  if (brief.grade?.brightness !== undefined) eqParts.push(`brightness=${brief.grade.brightness}`);
  const headroom = brief.grade?.saturation || brief.grade?.brightness !== undefined ? `eq=${eqParts.join(":")}` : "null";
  // Night tint: cooler, darker shadows for rain and dusk films.
  // Vivid tint: clean teal shadows and warm highlights for day films (reference look).
  const tint = brief.grade?.tint === "night"
    ? "colorbalance=rs=-0.06:gs=-0.02:bs=0.08:rm=-0.04:bm=0.06:rh=-0.02:bh=0.03"
    : brief.grade?.tint === "vivid"
      ? "colorbalance=rs=-0.03:gs=-0.01:bs=0.05:rm=0.01:bm=-0.01:rh=0.02:bh=-0.03,unsharp=5:5:0.30"
      : null;
  const vf = [
    motionFilter(shot.motion ?? "slow_zoom_in", width, height, fps, sourceDuration),
    speed < 0.999 ? slowMoFilter(speed, fps, brief.slowmo?.mode) : null,
    useLut ? `lut3d=file='${ffPath(lutPath)}'` : null,
    tint,
    headroom,
    "format=yuv420p",
  ]
    .filter(Boolean)
    .join(",");
  const started = Date.now();
  const result = await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-ss", String(shot.at),
    "-t", sourceDuration.toFixed(2),
    "-i", clipInfo.absPath,
    "-an", "-vf", vf,
    "-r", String(fps),
    ...encoderArgs("30M", fps),
    "-threads", String(threads),
    "-video_track_timescale", "30000",
    segFile,
  ]);
  if (result.code !== 0) throw new Error(`Shot ${index + 1} (${shot.clip}) failed: ${result.stderr.slice(-400)}`);
  console.log(`  shot ${String(index + 1).padStart(2, "0")}/${brief.shots.length} ${outDuration.toFixed(1)}s x${speed} ${shot.motion ?? "slow_zoom_in"} ${((Date.now() - started) / 1000).toFixed(1)}s - ${path.basename(shot.clip)}`);
  return { ...shot, duration: outDuration, segment: segFile, clipInfo, speed };
}

async function xfadeGroup({ shots, transition, groupFile, width, height, fps, lutPath, title, total, fadeOut, fadeIn = null, intermediate = true, loop = false }) {
  const inputs = shots.flatMap((shot) => ["-i", shot.segment]);
  const parts = [];
  let prev = "[0:v]";
  let offset = 0;
  for (let index = 1; index < shots.length; index += 1) {
    offset += shots[index - 1].duration - transition;
    const label = `[x${index}]`;
    parts.push(`${prev}[${index}:v]xfade=transition=fade:duration=${transition}:offset=${offset.toFixed(3)}${label}`);
    prev = label;
  }
  const tail = [];
  if (title) {
    const titleFont = fontFile("PREMIUM_TITLE_FONT", [
      "C:/Windows/Fonts/georgia.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
    ]);
    const subFont = fontFile("PREMIUM_SUB_FONT", [
      "C:/Windows/Fonts/bahnschrift.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ]);
    const tEnd = (title.seconds ?? 5).toFixed(2);
    const alpha = `if(lt(t,${tEnd}),if(lt(t,0.9),t/0.9,if(lt(t,${(Number(tEnd) - 1.6).toFixed(2)}),1,(${tEnd}-t)/1.6)),0)`;
    tail.push(
      `drawtext=fontfile='${ffPath(titleFont)}':text='${title.line1}':fontsize=${Math.round(height * 0.062)}:fontcolor=white:alpha='${alpha}':x=(w-text_w)/2:y=h*0.40:shadowcolor=black@0.55:shadowx=0:shadowy=${Math.round(height * 0.004)}`,
    );
    if (title.line2) {
      tail.push(
        `drawtext=fontfile='${ffPath(subFont)}':text='${title.line2}':fontsize=${Math.round(height * 0.021)}:fontcolor=white@0.92:alpha='${alpha}':x=(w-text_w)/2:y=h*0.40+${Math.round(height * 0.062) + Math.round(height * 0.03)}:shadowcolor=black@0.55:shadowx=0:shadowy=3`,
      );
    }
  }
  if (fadeIn && !loop) tail.push(`fade=t=in:st=0:d=${Number(fadeIn).toFixed(2)}`);
  if (fadeOut && total && !loop) tail.push(`fade=t=out:st=${Math.max(0, total - Number(fadeOut)).toFixed(2)}:d=${Number(fadeOut).toFixed(2)}`);
  const outLabel = "[vout]";
  parts.push(`${prev}${tail.length ? `${tail.join(",")},` : ""}format=yuv420p${outLabel}`);
  const bitrate = intermediate ? "30M" : title?.bitrate ?? "20M";
  const result = await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    ...inputs,
    "-filter_complex", parts.join(";"),
    "-map", outLabel, "-an",
    "-r", String(fps),
    ...encoderArgs(bitrate, fps),
    "-video_track_timescale", "30000",
    groupFile,
  ]);
  if (result.code !== 0) throw new Error(`x-fade combine failed: ${result.stderr.slice(-500)}`);
}

async function main(argv) {
  const options = parseArgs(argv);
  if (!options.brief) throw new Error("Usage: node deploy/premium-film.mjs --brief <brief.json>");
  const brief = JSON.parse(await readFile(options.brief, "utf8"));
  const slug = brief.slug;
  const width = brief.output?.width ?? 3840;
  const height = brief.output?.height ?? 2160;
  const fps = brief.output?.fps ?? 30;
  const transition = Number(brief.transition?.seconds ?? 1.0);
  const outDir = path.join(options.out, slug);
  const workDir = path.join(options.work, slug);
  const segDir = path.join(workDir, "segments");
  const groupDir = path.join(workDir, "groups");
  for (const dir of [outDir, workDir, segDir, groupDir]) await mkdir(dir, { recursive: true });

  // Resolve source library.
  const sources = new Map();
  for (const dir of [brief.sourceDir ?? "assets/footage/nature-4k", "assets/footage/nature"]) {
    try {
      const data = JSON.parse(await readFile(path.join(ROOT, dir, "sources.json"), "utf8"));
      for (const clip of data.clips ?? []) {
        const absPath = path.isAbsolute(clip.file) ? clip.file : path.join(ROOT, clip.file);
        const base = path.basename(absPath);
        if (!sources.has(base)) sources.set(base, { ...clip, absPath });
      }
    } catch {
      // Skip missing library.
    }
  }
  let shots = brief.shots.slice(0, options.maxShots ?? brief.shots.length);
  const lutPath = brief.grade?.lut && (await exists(path.join(ROOT, brief.grade.lut))) ? path.join(ROOT, brief.grade.lut) : null;
  // Shots render in parallel pools so a long film fits in one cloud job.
  const shotConcurrency = Math.max(1, Math.min(6, Number(process.env.PREMIUM_SHOT_CONCURRENCY) || 3));
  const shotThreads = Math.max(1, Math.floor((Number(process.env.PREMIUM_CORES) || 4) / shotConcurrency));
  console.log(`Shot render pool: ${shotConcurrency} at once, ${shotThreads} thread(s) each`);
  const slots = new Array(shots.length).fill(null);
  await pool(shots, shotConcurrency, async (shot, index) => {
    const clip = sources.get(path.basename(shot.clip)) ?? ((await exists(path.resolve(ROOT, shot.clip))) ? { absPath: path.resolve(ROOT, shot.clip), title: path.basename(shot.clip), license: "local" } : null);
    if (!clip || !(await exists(clip.absPath))) {
      console.log(`  skip shot ${index + 1}: clip missing ${shot.clip}`);
      return;
    }
    const info = await probeVideo(clip.absPath);
    if (!info || info.width < width || info.height < height) {
      console.log(`  skip shot ${index + 1}: ${shot.clip} is ${info?.width}x${info?.height}, not ${width}x${height}`);
      return;
    }
    const clipInfo = { ...clip, ...info };
    const segFile = path.join(segDir, `shot-${String(index + 1).padStart(3, "0")}.mp4`);
    if (options.skipShots && (await exists(segFile))) {
      const segInfo = await probeVideo(segFile);
      if (segInfo?.duration > 0.5) {
        slots[index] = { ...shot, duration: Math.min(shot.duration, segInfo.duration), segment: segFile, clipInfo };
        return;
      }
    }
    slots[index] = await renderShot({ shot, index, clipInfo, brief, width, height, fps, segFile, lutPath, threads: shotThreads });
  });
  const rendered = slots.filter(Boolean);
  if (!rendered.length) throw new Error("No valid 4K shots were rendered. Check the clip library and brief.");
  // Free disk space early for long films: the source clips are not needed again.
  if (brief.cleanupSources === true) {
    for (const shot of rendered) await unlink(shot.clipInfo.absPath).catch(() => {});
  }
  const total = Math.round((rendered.reduce((sum, shot) => sum + shot.duration, 0) - transition * (rendered.length - 1)) * 1000) / 1000;
  console.log(`Shots: ${rendered.length}, total ${total.toFixed(1)}s (${(total / 60).toFixed(1)} min), ${width}x${height}@${fps}`);

  const silentVideo = path.join(workDir, "silent.mp4");
  let finalVideo = silentVideo;
  if (!options.noFinal) {
    // Step 1: combine shots in groups with cross-dissolves. Each group gets a short
    // fade at its edges. Groups combine with a stream copy (fast, no re-encode),
    // so a 25 minute film needs only one picture encode pass.
    const groupSize = Math.max(2, Number(brief.output?.groupSize) || 8);
    const groupShots = [];
    for (let i = 0; i < rendered.length; i += groupSize) groupShots.push(rendered.slice(i, i + groupSize));
    const title = brief.openingTitle ?? { line1: brief.headline ?? "DRIFT INTO NATURE", line2: brief.tagline ?? "", seconds: 5, bitrate: brief.output?.videoBitrate ?? "20M" };
    title.bitrate = brief.output?.videoBitrate ?? "20M";
    const loop = brief.loop === true;
    const titleFile = path.join(workDir, "video-final.mp4");
    if (groupShots.length === 1) {
      await xfadeGroup({ shots: groupShots[0], transition, groupFile: titleFile, width, height, fps, lutPath, title, total, fadeOut: 2.0, intermediate: false, loop });
    } else {
      const groupFiles = groupShots.map((_, g) => path.join(groupDir, `group-${String(g + 1).padStart(2, "0")}.mp4`));
      const groupConcurrency = Math.max(1, Math.min(4, Number(process.env.PREMIUM_GROUP_CONCURRENCY) || 2));
      let done = 0;
      await pool(groupShots, groupConcurrency, async (shotsInGroup, g) => {
        const duration = shotsInGroup.reduce((sum, s) => sum + s.duration, 0) - transition * (shotsInGroup.length - 1);
        await xfadeGroup({
          shots: shotsInGroup,
          transition,
          groupFile: groupFiles[g],
          width,
          height,
          fps,
          lutPath,
          title: g === 0 ? title : null,
          total: duration,
          fadeOut: g === groupShots.length - 1 ? 2.0 : 0.8,
          fadeIn: g === 0 ? 1.2 : 0.8,
          intermediate: true,
          loop,
        });
        done += 1;
        console.log(`  group ${g + 1}/${groupShots.length} combined (${duration.toFixed(1)}s, ${done}/${groupShots.length} done)`);
      });
      const listFile = path.join(workDir, "groups.txt");
      await writeFile(listFile, groupFiles.map((f) => `file '${f}'`).join("\n") + "\n", "utf8");
      const concat = await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", titleFile]);
      if (concat.code !== 0) throw new Error(`Group concat failed: ${concat.stderr.slice(-400)}`);
    }
    finalVideo = titleFile;
    console.log("  final picture combined");
    await rm(segDir, { recursive: true, force: true }).catch(() => {});
    await rm(groupDir, { recursive: true, force: true }).catch(() => {});
  }

  // Audio mix: music loop + ambience loops + transition swells.
  let finalAudio = null;
  if (!options.noAudio) {
    const catalogue = JSON.parse(await readFile(path.join(ROOT, "services/orchestrator/data/music-catalog.json"), "utf8"));
    const musicIds = brief.music?.trackIds ?? ["mixkit-571"];
    let track = null;
    for (const id of musicIds) {
      const found = (catalogue.tracks ?? []).find((t) => t.trackId === id);
      if (found && (await exists(path.join(ROOT, found.localPath)))) {
        track = found;
        break;
      }
    }
    if (!track) throw new Error("No music track found for the brief.");
    const musicFile = path.join(ROOT, track.localPath);
    const musicVol = Number(brief.music?.volume ?? 0.6);
    const ambienceFiles = (brief.ambience?.clips ?? []).map((name) => path.join(ROOT, "assets", "sfx", "nature", name)).filter(Boolean);
    const existingAmbience = [];
    for (const file of ambienceFiles) if (await exists(file)) existingAmbience.push(file);
    // Scene-matched ambience cues: each file is audible only under the scenes it matches,
    // so rain or water sound never plays over a dry, sunny scene.
    const cues = [];
    for (const cue of brief.ambience?.cues ?? []) {
      const file = path.join(ROOT, "assets", "sfx", "nature", String(cue.file ?? ""));
      if ((await exists(file)) && Array.isArray(cue.shots) && cue.shots.length) cues.push({ file, shots: cue.shots.map(Number).filter((n) => n >= 1) });
    }
    const ambienceVol = Number(brief.ambience?.volume ?? 0.14);
    const swellPath = path.join(ROOT, brief.sfx?.swell ?? "assets/sfx/finance/whoosh.wav");
    const swellVol = Number(brief.sfx?.volume ?? 0.02);
    const useSwell = (await exists(swellPath)) && rendered.length > 1 && swellVol > 0 && brief.loop !== true && cues.length === 0;
    const inputs = ["-stream_loop", "-1", "-i", musicFile];
    for (const file of existingAmbience) inputs.push("-stream_loop", "-1", "-i", file);
    for (const cue of cues) inputs.push("-stream_loop", "-1", "-i", cue.file);
    const filterParts = [];
    let labelIndex = existingAmbience.length + cues.length + 1;
    const mixLabels = [];
    const loopAudio = brief.loop === true;
    const musicFades = loopAudio ? "" : `,afade=t=in:st=0:d=2.5,afade=t=out:st=${Math.max(0, total - 3.5).toFixed(2)}:d=3.5`;
    filterParts.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${musicVol}${musicFades}[music]`);
    mixLabels.push("[music]");
    existingAmbience.forEach((file, index) => {
      const perVol = ambienceVol / Math.sqrt(existingAmbience.length);
      const ambFades = loopAudio ? "" : `,afade=t=in:st=0:d=2,afade=t=out:st=${Math.max(0, total - 3).toFixed(2)}:d=3`;
      filterParts.push(`[${index + 1}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${perVol.toFixed(4)}${ambFades}[amb${index}]`);
      mixLabels.push(`[amb${index}]`);
    });
    cues.forEach((cue, index) => {
      // Window for each matched shot (start time and end time in the final film).
      const starts = [];
      let cursor = 0;
      for (const item of rendered) {
        starts.push(cursor);
        cursor += item.duration - transition;
      }
      const windows = cue.shots
        .map((n) => ({ a: starts[n - 1], b: starts[n - 1] + rendered[n - 1].duration }))
        .filter((w) => Number.isFinite(w.a) && Number.isFinite(w.b) && w.b > w.a);
      if (!windows.length) return;
      const env = windows.map((w) => `max(0,min(1,min(t-${w.a.toFixed(2)},${w.b.toFixed(2)}-t)))`).join("+");
      const gain = `(${env})`;
      filterParts.push(`[${existingAmbience.length + 1 + index}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${total.toFixed(3)},asetpts=PTS-STARTPTS,volume='${ambienceVol.toFixed(4)}*${gain}':eval=frame[amb${index}]`);
      mixLabels.push(`[amb${index}]`);
    });
    if (useSwell) {
      let at = 0;
      for (let index = 1; index < rendered.length; index += 1) {
        at += rendered[index - 1].duration - transition;
        const ms = Math.max(0, Math.round((at - Math.min(transition, 0.9) * 0.5) * 1000));
        inputs.push("-i", swellPath);
        filterParts.push(`[${labelIndex}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${swellVol},adelay=${ms}:all=1[sw${index}]`);
        mixLabels.push(`[sw${index}]`);
        labelIndex += 1;
      }
    }
    filterParts.push(`${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:normalize=0,loudnorm=I=-15:TP=-1.5:LRA=11[aout]`);
    finalAudio = path.join(workDir, "audio-mix.wav");
    const mix = await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...inputs, "-filter_complex", filterParts.join(";"), "-map", "[aout]", "-t", total.toFixed(3), "-ar", "48000", "-c:a", "pcm_s16le", finalAudio]);
    if (mix.code !== 0) throw new Error(`Audio mix failed: ${mix.stderr.slice(-400)}`);
    console.log(`  audio mixed: music ${track.title}, ${existingAmbience.length} ambience layer(s), ${cues.length} scene cue(s), ${useSwell ? rendered.length - 1 : 0} swells`);
    brief._music = {
      trackId: track.trackId, title: track.title, artist: track.artist,
      source: track.source ?? null,
      license: track.license?.name ?? track.license ?? null,
      licenseUrl: track.license?.url ?? null,
      attributionText: track.attributionText ?? null,
      volume: musicVol,
    };
    brief._ambience = [...(brief.ambience?.clips ?? [])];
    if (cues.length) brief._ambienceCues = cues.map((c) => ({ file: path.basename(c.file), shots: c.shots }));
  }

  // Mux final file.
  const outFile = path.join(outDir, `${slug}-${height}p.mp4`);
  if (!options.noFinal) {
    if (finalAudio) {
      const mux = await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", finalVideo, "-i", finalAudio, "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", outFile]);
      if (mux.code !== 0) throw new Error(`Final mux failed: ${mux.stderr.slice(-400)}`);
    } else {
      await copyFile(finalVideo, outFile);
    }
  }

  // Provenance.
  const provenance = {
    schemaVersion: 1,
    kind: "premium-4k-film",
    slug,
    uploadTitle: brief.uploadTitle ?? brief.headline,
    createdAt: new Date().toISOString(),
    resolution: `${width}x${height}`,
    fps,
    durationSeconds: total,
    transitionSeconds: transition,
    lut: lutPath ? path.relative(ROOT, lutPath).replaceAll("\\", "/") : null,
    music: brief._music ?? null,
    ambience: { files: brief._ambience ?? [], cues: brief._ambienceCues ?? [], volume: brief.ambience?.volume ?? null },
    sfx: { swell: brief.sfx?.swell ?? "assets/sfx/finance/whoosh.wav", note: "original generated swell" },
    shots: rendered.map((shot, index) => ({
      index: index + 1,
      file: path.relative(ROOT, shot.clipInfo.absPath).replaceAll("\\", "/"),
      title: shot.clipInfo.title ?? null,
      author: shot.clipInfo.author ?? null,
      license: shot.clipInfo.license ?? null,
      sourcePage: shot.clipInfo.sourcePage ?? null,
      startSeconds: Math.round((rendered.slice(0, index).reduce((sum, s) => sum + s.duration - transition, 0)) * 100) / 100,
      durationSeconds: shot.duration,
      sourceAt: shot.at,
      motion: shot.motion ?? "slow_zoom_in",
    })),
    output: { file: path.relative(ROOT, outFile).replaceAll("\\", "/"), exists: await exists(outFile) },
  };
  if (await exists(outFile)) provenance.output.bytes = (await stat(outFile)).size;
  await writeFile(path.join(outDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  await copyFile(options.brief, path.join(outDir, `${slug}.brief.json`));

  // Thumbnails (3 variants).
  const thumbnails = [];
  if (!options.noFinal && !options.skipThumbs) {
    const thumb = brief.thumbnail ?? {};
    const picks = Array.isArray(thumb.picks) && thumb.picks.length ? thumb.picks : [1, 2, 3];
    for (let index = 0; index < picks.length; index += 1) {
      const pickIndex = Number(picks[index]) - 1;
      const shot = rendered[pickIndex];
      if (!shot) continue;
      const letter = String.fromCharCode(97 + index);
      const base = path.join(outDir, `${slug}-thumb-${letter}`);
      // Always take the frame from the finished film: source clips and
      // per-shot segments can be cleaned up before this step runs.
      const shotStart = rendered.slice(0, pickIndex).reduce((sum, s) => sum + s.duration - transition, 0);
      const thumbSource = outFile;
      const thumbAt = Math.max(0.5, shotStart + Math.min(4, shot.duration * 0.45));
      const thumbRun = await run("python", [
        path.join(ROOT, "deploy", "make-thumbnail.py"),
        "--video", thumbSource,
        "--at", String(thumbAt),
        "--window", String(Math.max(1.5, Math.min(7, shot.duration * 0.55))),
        "--title", String(thumb.headline ?? brief.headline ?? ""),
        "--subtitle", String(thumb.subline ?? ""),
        "--tag", String(thumb.tag ?? "4K ULTRA HD"),
        "--channel", String(thumb.channel ?? (thumb.style === "bold" ? "" : brief.channelName ?? "DRIFT INTO NATURE")),
        "--style", String(thumb.style ?? "center"),
        "--mood", String(thumb.mood ?? "vivid"),
        "--out", base,
      ]);
      if (thumbRun.code === 0) {
        thumbnails.push({ file: path.relative(ROOT, `${base}.jpg`).replaceAll("\\", "/"), shot: picks[index] });
      } else {
        console.log(`  thumbnail ${letter} failed: ${thumbRun.stderr.slice(-160)}`);
      }
    }
    provenance.thumbnails = thumbnails;
    await writeFile(path.join(outDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  }

  const summary = {
    slug,
    file: provenance.output.file,
    exists: await exists(outFile),
    durationSeconds: total,
    bytes: provenance.output.bytes ?? null,
    shots: rendered.length,
    resolution: `${width}x${height}`,
    thumbnails: thumbnails.map((t) => t.file),
    provenance: path.relative(ROOT, path.join(outDir, "provenance.json")).replaceAll("\\", "/"),
  };
  console.log(JSON.stringify(summary, null, 2));
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
