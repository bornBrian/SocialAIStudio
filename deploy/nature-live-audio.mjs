#!/usr/bin/env node
/**
 * Drift Into Nature — soothing live audio loop.
 *
 * What viewers want for sleep and focus streams (research, 2026): steady rain
 * and a slow stream. No loud waterfall roar, no thunder, no music, no sudden
 * sounds. This script builds one smooth, seamless rain + slow-water loop from
 * free-licence Mixkit previews (Sound Effects Free License) so every live
 * stream has calm sound only.
 *
 * Usage:
 *   node deploy/nature-live-audio.mjs --out tmp/live/soothe.wav
 */
import { spawn } from "node:child_process";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORK_DIR = path.join(ROOT, "tmp", "live");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const LENGTH = 120;

function parseArgs(argv) {
  const options = { out: path.join(WORK_DIR, "soothe.wav") };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--out") options.out = path.resolve(String(argv[++i] ?? options.out));
    else if (argv[i] === "--seconds") options.seconds = Math.max(30, Number(argv[++i]) || LENGTH);
  }
  return options;
}

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, windowsHide: true });
    let stderr = "";
    child.stderr?.on("data", (c) => (stderr += c.toString()));
    child.on("error", (error) => resolve({ code: 1, stderr: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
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

/** First free preview URL on a Mixkit sound-effects topic page. */
async function mixkitPreview(topic) {
  try {
    const response = await fetch(`https://mixkit.co/free-sound-effects/${encodeURIComponent(topic)}/`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return null;
    const html = await response.text();
    const blocks = html.split(/data-audio-player-preview-url-value="/).slice(1);
    for (const block of blocks) {
      const url = block.match(/^([^"]+)/)?.[1];
      const id = block.match(/data-audio-player-item-id-value="(\d+)"/)?.[1];
      if (url && id && /^https:\/\/assets\.mixkit\.co\//.test(url)) return { url, id };
    }
  } catch {
    // Network issue: the caller falls back to another topic.
  }
  return null;
}

async function download(url, file) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 20_000) throw new Error("file too small");
  await writeFile(file, bytes);
  return bytes.length;
}

async function main(argv) {
  const options = parseArgs(argv);
  const seconds = options.seconds ?? LENGTH;
  await mkdir(WORK_DIR, { recursive: true });
  await mkdir(path.dirname(options.out), { recursive: true });

  // Rain is the main layer; slow river water is the gentle second layer.
  const layers = [];
  for (const [topic, volume, lowpass, name] of [["rain", 0.6, 4800, "rain"], ["river", 0.4, 5000, "river"]]) {
    const pick = await mixkitPreview(topic);
    if (!pick) continue;
    const file = path.join(WORK_DIR, `live-${name}.mp3`);
    try {
      if (!(await exists(file)) || (await stat(file)).size < 20_000) await download(pick.url, file);
      layers.push({ file, volume, lowpass });
      console.log(`  live audio layer: ${topic} (mixkit ${pick.id})`);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`  skip ${topic}: ${String(error.message).slice(0, 80)}`);
    }
  }
  if (!layers.length) throw new Error("No live audio source could be downloaded.");

  // Smooth mix: low-pass softens hiss, the head/tail crossfade makes a seamless loop.
  const inputs = [];
  const parts = [];
  const labels = [];
  layers.forEach((layer, index) => {
    inputs.push("-stream_loop", "-1", "-i", layer.file);
    parts.push(`[${index}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${seconds + 5},asetpts=PTS-STARTPTS,volume=${layer.volume},lowpass=f=${layer.lowpass}[l${index}]`);
    labels.push(`[l${index}]`);
  });
  const mixIn = labels.length > 1
    ? `${labels.join("")}amix=inputs=${labels.length}:duration=first:normalize=0,loudnorm=I=-22:TP=-2:LRA=7[mix]`
    : `${labels[0]}loudnorm=I=-22:TP=-2:LRA=7[mix]`;
  parts.push(mixIn);
  parts.push(`[mix]asplit=2[m1][m2]`);
  parts.push(`[m1]atrim=0:5,asetpts=PTS-STARTPTS[head]`);
  parts.push(`[m2]atrim=5:${seconds + 5},asetpts=PTS-STARTPTS[body]`);
  parts.push(`[body][head]acrossfade=d=5:c1=tri:c2=tri[out]`);

  const result = await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    ...inputs,
    "-filter_complex", parts.join(";"),
    "-map", "[out]",
    "-t", String(seconds),
    "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
    options.out,
  ]);
  if (result.code !== 0) throw new Error(`Live audio mix failed: ${result.stderr.slice(-300)}`);
  const size = (await stat(options.out)).size;
  console.log(`Live soothe audio: ${path.relative(ROOT, options.out).replaceAll("\\", "/")} (${seconds}s, ${(size / 1048576).toFixed(1)} MB)`);
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
