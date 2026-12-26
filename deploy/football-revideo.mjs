#!/usr/bin/env node
/**
 * Football Plays film pipeline with Revideo (collage style like Tifo).
 *
 * storyboard (data/football/stories/<slug>/revideo.json)
 *   -> Kokoro narration per scene (deploy/football-voice.py)
 *   -> photo treatments + overlays (deploy/football-assets.py)
 *   -> timeline -> apps/football-video/src/story.json
 *   -> Revideo render (apps/football-video, 1920x1080, 30 fps)
 *   -> licensed music mix with ducking + loudness (-14 LUFS) + mux
 *   -> SRT, thumbnails, report.json
 *
 * Music: Mixkit (free licence). Photos: Wikimedia Commons with credit.
 * No match footage, no Tifo assets.
 *
 * Usage:
 *   node deploy/football-revideo.mjs --slug vinicius-bench
 *   node deploy/football-revideo.mjs --slug vinicius-bench --skip-render   # voice, assets, timeline only
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_APP = path.join(ROOT, "apps", "football-video");
const FPS = 30;
const ALLOWED_LAYOUTS = new Set([
  "title_card", "photo_full", "photo_right", "headline_wall", "stat_burst", "tactic_board",
  "doc_stamp", "split_two", "end_card", "stats_card", "search_mockup", "jersey_back",
  "jersey_title", "calendar_flip", "phone_call", "form_card", "tifo_end",
]);
const DEFAULT_SFX = {
  title_card: "whoosh",
  photo_full: "whoosh",
  photo_right: "whoosh",
  stats_card: "pop",
  stat_burst: "pop",
  search_mockup: "pop",
  jersey_back: "pop",
  jersey_title: "whoosh",
  calendar_flip: "pop",
  phone_call: "pop",
  form_card: "pop",
  headline_wall: "whoosh",
  tactic_board: "whoosh",
  doc_stamp: "pop",
  split_two: "whoosh",
  tifo_end: "whoosh",
  end_card: "none",
};

function parseArgs(argv) {
  const options = { slug: null, storyboard: null, out: null, engine: "kokoro", workers: 1, skipRender: false, voiceOnly: false, pilotSeconds: 0, skipGate: false };
  for (let i = 2; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === "--slug") options.slug = argv[++i];
    else if (k === "--storyboard") options.storyboard = argv[++i];
    else if (k === "--out") options.out = argv[++i];
    else if (k === "--engine") options.engine = argv[++i];
    else if (k === "--workers") options.workers = Number(argv[++i]) || 1;
    else if (k === "--pilot") options.pilotSeconds = Number(argv[++i]) || 0;
    else if (k === "--skip-render") options.skipRender = true;
    else if (k === "--skip-gate") options.skipGate = true;
    else if (k === "--voice-only") options.voiceOnly = true;
  }
  return options;
}

async function exists(file) {
  try { await stat(file); return true; } catch { return false; }
}

function run(command, args, { cwd = ROOT, timeoutMs = 0, shell = false, env = {} } = {}) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", shell, timeout: timeoutMs || undefined, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const PHOTO_LAYOUTS = new Set(["photo_full", "photo_right", "stats_card", "split_two"]);

function validate(story) {
  const errors = [];
  const warnings = [];
  const scenes = Array.isArray(story.scenes) ? story.scenes : [];
  if (!story.title) errors.push("title is missing");
  if (scenes.length < 3) errors.push("need at least 3 scenes");
  const words = scenes.map((s) => String(s.narration ?? "").trim().split(/\s+/).filter(Boolean).length);
  let photoScenes = 0;
  let previousLayout = null;
  let runLength = 0;
  scenes.forEach((scene, index) => {
    const label = `scene ${scene.scene_id ?? index + 1}`;
    if (Number(scene.scene_id) !== index + 1) errors.push(`${label}: scene_id must run 1..N`);
    if (!String(scene.narration ?? "").trim()) errors.push(`${label}: narration is empty`);
    const v = scene.visual ?? {};
    if (!ALLOWED_LAYOUTS.has(v.layout)) errors.push(`${label}: unknown layout "${v.layout}"`);
    if (!v.palette) errors.push(`${label}: palette is missing`);
    if (words[index] > 40) warnings.push(`${label}: ${words[index]} words is long`);
    if (words[index] < 5) warnings.push(`${label}: only ${words[index]} words, scene will feel rushed`);
    if (PHOTO_LAYOUTS.has(v.layout)) {
      if (!(v.photo && v.photo.file)) errors.push(`${label}: layout ${v.layout} needs visual.photo.file`);
      if (v.layout === "split_two" && !(v.photo2 && v.photo2.file)) errors.push(`${label}: split_two needs visual.photo2.file`);
      if (v.photo && v.photo.file) photoScenes += 1;
    }
    if (v.layout === previousLayout) runLength += 1; else runLength = 1;
    if (runLength > 2) warnings.push(`${label}: three scenes in a row use ${v.layout}`);
    previousLayout = v.layout;
  });
  const photoShare = scenes.length ? photoScenes / scenes.length : 0;
  if (scenes.length >= 8 && photoShare < 0.2) warnings.push(`only ${photoScenes}/${scenes.length} scenes use a real photo`);
  if (!Array.isArray(story.sources) || story.sources.length < 3) errors.push("sources needs at least 3 links");
  if (!Array.isArray(story.imageCredits) || !story.imageCredits.length) warnings.push("imageCredits is empty");
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { scenes: scenes.length, words: words.reduce((a, b) => a + b, 0), photoScenes, photoShare: Math.round(photoShare * 100) / 100 },
  };
}

function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const r = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${r}`;
}

async function main() {
  const options = parseArgs(process.argv);
  if (!options.slug) {
    console.error("Usage: node deploy/football-revideo.mjs --slug <slug> [--skip-render] [--voice-only]");
    process.exitCode = 1;
    return;
  }
  const slug = options.slug;
  const storyFile = options.storyboard ? path.resolve(ROOT, options.storyboard) : path.join(ROOT, "data", "football", "stories", slug, "revideo.json");
  const story = JSON.parse(await readFile(storyFile, "utf8"));
  const check = validate(story);
  console.log(JSON.stringify({ validation: check.stats, ok: check.ok, errors: check.errors, warnings: check.warnings }));
  if (!check.ok) throw new Error(`Storyboard check failed: ${check.errors.join(" | ")}`);

  const outDir = options.out ? path.resolve(ROOT, options.out) : path.join(ROOT, "exports", "football", `${slug}-revideo`);
  const workDir = path.join(ROOT, "tmp", "football-revideo", slug);
  const assetOut = path.join(VIDEO_APP, "public", "assets", slug);
  await mkdir(outDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  // Optional pilot: keep only the opening scenes that fit inside the budget.
  let scenes = story.scenes;
  let pilotNote = null;
  if (options.pilotSeconds > 0) {
    const kept = [];
    let estimate = 0;
    for (const scene of scenes) {
      const words = String(scene.narration ?? "").trim().split(/\s+/).filter(Boolean).length;
      const sceneSeconds = Math.max(2.8, (words / 180) * 60 + 0.5);
      if (kept.length && estimate + sceneSeconds > options.pilotSeconds) break;
      kept.push(scene);
      estimate += sceneSeconds;
    }
    if (kept.length < scenes.length) {
      scenes = kept;
      pilotNote = `pilot: first ${kept.length} of ${story.scenes.length} scenes (~${Math.round(estimate)}s)`;
      console.log(pilotNote);
    }
  }

  // 1. Voice.
  const storyFileForVoice = pilotNote ? path.join(workDir, "pilot-storyboard.json") : storyFile;
  if (pilotNote) await writeFile(storyFileForVoice, `${JSON.stringify({ ...story, scenes }, null, 2)}\n`, "utf8");
  console.log(`Voice (${options.engine}) ...`);
  const voice = run("python", [path.join(ROOT, "deploy", "football-voice.py"), storyFileForVoice, workDir, "--engine", options.engine]);
  if (voice.code !== 0) throw new Error(`Voice failed: ${(voice.stderr || "").slice(-500)}`);
  const vo = JSON.parse(await readFile(path.join(workDir, "vo", "vo.json"), "utf8"));
  const voByScene = new Map(vo.scenes.map((s) => [Number(s.scene_id), s]));
  if (options.voiceOnly) {
    console.log(vo.scenes.map((s) => `${s.scene_id}:${s.durationSeconds}s`).join(" "));
    return;
  }

  // 2. Assets.
  console.log("Photo treatments + overlays ...");
  const assets = run("python", [path.join(ROOT, "deploy", "football-assets.py"), "--slug", slug, "--storyboard", storyFile, "--out", assetOut]);
  if (assets.code !== 0) throw new Error(`Assets failed: ${(assets.stderr || assets.stdout || "").slice(-600)}`);
  process.stdout.write(assets.stdout);
  const manifest = JSON.parse(await readFile(path.join(assetOut, "manifest.json"), "utf8"));

  const assetPath = (photo) => {
    if (!photo || !photo.file) return undefined;
    const treatment = Array.isArray(photo.treatments) ? photo.treatments[0] : (photo.treatment || "original");
    const key = `${path.basename(photo.file)}::${treatment}`;
    const found = manifest.photos[key];
    if (!found) throw new Error(`No processed asset for ${key}`);
    return `/assets/${slug}/${found.file}`;
  };

  // 3. Timeline + render story.
  const lead = 0.12;
  const tail = 0.34;
  const minScene = 2.8;
  let cursor = 0;
  const timeline = [];
  const renderScenes = [];
  let previousLayout = null;
  for (const scene of scenes) {
    const v = scene.visual ?? {};
    const voiceScene = voByScene.get(Number(scene.scene_id));
    if (!voiceScene) throw new Error(`No voice for scene ${scene.scene_id}`);
    const duration = Math.max(minScene, lead + voiceScene.durationSeconds + tail);
    const startFrame = Math.round(cursor * FPS);
    const durationInFrames = Math.round((cursor + duration) * FPS) - startFrame;
    const rs = {
      id: Number(scene.scene_id),
      start: Math.round(cursor * 1000) / 1000,
      duration: Math.round((durationInFrames / FPS) * 1000) / 1000,
      layout: v.layout,
      palette: v.palette,
      photoSrc: assetPath(v.photo),
      photo2Src: assetPath(v.photo2),
      voiceDuration: voiceScene.durationSeconds,
    };
    for (const key of ["kicker", "lines", "word", "caption", "badge", "values", "note", "headlines", "markers", "arrows", "boardLabel", "question", "cta", "tag", "photoCaption", "photo2Caption", "results", "caller", "timerEnd", "name", "number", "headline", "months", "photos", "photo3Src", "photo3"]) {
      if (v[key] !== undefined) rs[key] = v[key];
    }
    renderScenes.push(rs);
    const explicitSfx = typeof v.sfx === "string" ? v.sfx.toLowerCase() : null;
    const sfx = explicitSfx ?? (timeline.length === 0 ? "none" : (v.layout !== previousLayout || v.palette !== timeline[timeline.length - 1].palette ? DEFAULT_SFX[v.layout] ?? "whoosh" : "none"));
    previousLayout = v.layout;
    const cues = Array.isArray(voiceScene.sentences) ? voiceScene.sentences : [];
    timeline.push({
      scene_id: Number(scene.scene_id),
      chapter: scene.chapter ?? "",
      visual: v.layout,
      palette: v.palette ?? null,
      narration: scene.narration,
      words: voiceScene.words ?? String(scene.narration ?? "").split(/\s+/).filter(Boolean).length,
      wordsPerMinute: voiceScene.wordsPerMinute ?? null,
      startSeconds: Math.round(cursor * 1000) / 1000,
      sceneStartSeconds: Math.round(cursor * 1000) / 1000,
      sceneEndSeconds: Math.round((cursor + duration) * 1000) / 1000,
      voiceStartSeconds: Math.round((cursor + lead) * 1000) / 1000,
      voiceSeconds: voiceScene.durationSeconds,
      voiceFile: voiceScene.file,
      durationSeconds: Math.round(duration * 1000) / 1000,
      sfx,
      sfxOffsetSeconds: v.sfxOffsetSeconds ?? 0,
      sentences: cues.map((cue) => ({
        text: cue.text,
        startSeconds: Math.round((cursor + lead + Number(cue.startSeconds)) * 1000) / 1000,
        endSeconds: Math.round((cursor + lead + Number(cue.endSeconds)) * 1000) / 1000,
      })),
    });
    cursor += durationInFrames / FPS;
  }
  const totalSeconds = Math.round(cursor * 1000) / 1000;
  const totalFrames = Math.round(totalSeconds * FPS);
  await writeFile(path.join(VIDEO_APP, "src", "story.json"), `${JSON.stringify({ assetBase: `/assets/${slug}`, total: totalSeconds, scenes: renderScenes }, null, 2)}\n`, "utf8");
  await writeFile(path.join(workDir, "timeline.json"), `${JSON.stringify({ totalSeconds, timeline }, null, 2)}\n`, "utf8");
  console.log(`Timeline: ${scenes.length} scenes, ${totalSeconds}s, ${totalFrames} frames @ ${FPS} fps`);

  // 4. Subtitles, one cue per spoken sentence when timings are available.
  const cues = [];
  for (const item of timeline) {
    if (Array.isArray(item.sentences) && item.sentences.length) {
      for (const sentence of item.sentences) cues.push(sentence);
    } else {
      cues.push({ text: item.narration, startSeconds: item.voiceStartSeconds, endSeconds: Math.max(item.voiceStartSeconds + 0.5, item.sceneEndSeconds - 0.05) });
    }
  }
  const srt = cues.map((cue, i) => `${i + 1}\n${srtTime(cue.startSeconds)} --> ${srtTime(Math.max(cue.startSeconds + 0.4, cue.endSeconds))}\n${String(cue.text).replace(/\s+/g, " ").trim()}\n`).join("\n");
  const srtFile = path.join(outDir, `${slug}.srt`);
  await writeFile(srtFile, srt, "utf8");

  // 5. Render with Revideo.
  const silentFile = path.join(workDir, `${slug}-silent.mp4`);
  if (!options.skipRender) {
    console.log("Compiling + rendering with Revideo ...");
    const compile = run("npx", ["tsc"], { cwd: VIDEO_APP, shell: process.platform === "win32" });
    if (compile.code !== 0) throw new Error(`Revideo type check failed:\n${(compile.stdout || compile.stderr || "").slice(-1200)}`);
    const render = run("node", ["dist/render.js"], { cwd: VIDEO_APP, env: { OUT_NAME: `${slug}-silent`, OUT_DIR: workDir, WORKERS: String(options.workers) }, timeoutMs: 1_800_000 });
    if (render.code !== 0 || !(await exists(silentFile))) throw new Error(`Revideo render failed:\n${(render.stderr || render.stdout || "").slice(-1500)}`);
    console.log(`  rendered: ${path.relative(ROOT, silentFile)}`);
  } else if (!(await exists(silentFile))) {
    console.log("Skipping render (no silent file yet).");
    return;
  }

  // 6. Audio: voice + music bed + ducking + SFX + loudness (see football-audio-mix.mjs).
  const videoDuration = Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", silentFile]).stdout.trim()) || totalSeconds;
  const finalAudio = path.join(workDir, "final-audio.wav");
  const audioReport = path.join(workDir, "audio-report.json");
  console.log("Sound design + mix ...");
  const mix = run("node", [
    path.join(ROOT, "deploy", "football-audio-mix.mjs"),
    "--timeline", path.join(workDir, "timeline.json"),
    "--story", storyFile,
    "--out", finalAudio,
    "--report", audioReport,
    "--duration", videoDuration.toFixed(3),
  ]);
  if (mix.code !== 0) throw new Error(`Audio mix failed:\n${(mix.stderr || mix.stdout || "").slice(-1200)}`);
  process.stdout.write(mix.stdout);
  const audioInfo = JSON.parse(await readFile(audioReport, "utf8"));

  // 7. Mux.
  const finalFile = path.join(outDir, `${slug}-revideo-1080p.mp4`);
  const mux = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", silentFile, "-i", finalAudio, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-shortest", "-movflags", "+faststart", finalFile]);
  if (mux.code !== 0) throw new Error(`Mux failed: ${mux.stderr.slice(-600)}`);
  console.log(`  film: ${path.relative(ROOT, finalFile)}`);

  // 7b. Quality gate: fail loudly rather than shipping a slide show.
  let gate = null;
  if (!options.skipGate) {
    const gateFile = path.join(outDir, "quality-gate.json");
    const gateRun = run("node", [
      path.join(ROOT, "deploy", "football-quality-gate.mjs"),
      "--film", finalFile,
      "--story", storyFile,
      "--timeline", path.join(workDir, "timeline.json"),
      "--audio-report", audioReport,
      "--out", gateFile,
    ]);
    process.stdout.write(gateRun.stdout || "");
    if (gateRun.stderr) process.stderr.write(gateRun.stderr);
    gate = await readFile(gateFile, "utf8").then(JSON.parse).catch(() => null);
    if (gateRun.code !== 0) {
      console.error(`Quality gate: ${gate?.verdict ?? "fail"}`);
      if (!options.pilotSeconds) throw new Error("Quality gate failed. See quality-gate.json.");
    }
  }

  // 8. Thumbnails (clean source photos).
  const thumb = story.thumbnail ?? {};
  const thumbImages = Array.isArray(thumb.images) ? thumb.images : [];
  const thumbnails = [];
  for (let i = 0; i < thumbImages.length; i += 1) {
    const name = thumbImages[i];
    const treatment = Array.isArray(thumb.treatments) ? (thumb.treatments[i] || thumb.treatments[0]) : (thumb.treatment || "original");
    const asset = manifest.photos[`${path.basename(name)}::${treatment}`] ?? manifest.photos[`${path.basename(name)}::original`];
    if (!asset) continue;
    const letter = String.fromCharCode(97 + i);
    const base = path.join(outDir, `${slug}-thumb-${letter}`);
    const th = run("python", [
      path.join(ROOT, "deploy", "make-thumbnail.py"), "--video", path.join(assetOut, asset.file), "--at", "0",
      "--title", String(thumb.headline ?? ""), "--subtitle", String(thumb.subline ?? ""), "--tag", String(thumb.tag ?? "THE STORY"),
      "--channel", "FOOTBALL PLAYS", "--style", String(thumb.style ?? "center"), "--mood", String(thumb.mood ?? "dark"), "--out", base,
    ]);
    if (th.code === 0) thumbnails.push(`${slug}-thumb-${letter}.jpg`);
    else console.warn(`  thumb ${letter} failed: ${th.stderr.slice(-160)}`);
  }

  // 9. Report.
  const report = {
    schemaVersion: 3,
    kind: "football-film-revideo",
    slug,
    title: story.title,
    createdAt: new Date().toISOString(),
    renderer: "revideo-0.11",
    pilot: pilotNote,
    voice: {
      engine: vo.engine, name: vo.voice, speed: vo.speed ?? null, lang: vo.lang ?? null,
      wordsPerMinute: vo.wordsPerMinute ?? null,
    },
    audio: audioInfo,
    resolution: "1920x1080", fps: FPS, durationSeconds: videoDuration,
    file: path.relative(ROOT, finalFile).replaceAll("\\", "/"),
    bytes: (await stat(finalFile)).size,
    srt: path.relative(ROOT, srtFile).replaceAll("\\", "/"),
    thumbnails,
    qualityGate: gate,
    timeline,
    credits: { images: story.imageCredits ?? [], sources: story.sources ?? [] },
    warnings: check.warnings,
  };
  await writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`Done: ${path.relative(ROOT, outDir)} (${videoDuration.toFixed(1)}s, ${(report.bytes / 1048576).toFixed(1)} MB, thumbs: ${thumbnails.join(", ") || "none"})`);
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
