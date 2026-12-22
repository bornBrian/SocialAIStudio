#!/usr/bin/env node
/**
 * Football Plays studio: storyboard -> voice -> Remotion film -> audio mix -> thumbnails.
 *
 * Zero-cost pipeline that turns one validated storyboard into a finished
 * 1080p 30 fps illustrated football film. Visuals are drawn in code by the
 * Remotion composition `FootballStory` (apps/renderer/src/FootballStory.tsx):
 * kinetic type, drawn plates, portrait cards, tactic boards, route maps,
 * timelines, score cards and split comparisons. No match footage is used.
 *
 * Inputs:
 *   data/football/stories/<slug>/storyboard.json   (script + visual data)
 *   data/football/research/<topic>/images/*        (credit-ready photos)
 *   services/orchestrator/data/music-catalog.json  (licensed Mixkit music)
 *
 * Outputs (exports/football/<slug>/):
 *   <slug>-1080p.mp4    finished film
 *   <slug>.srt          subtitles
 *   <slug>-thumb-a/b.jpg/png  thumbnail variants
 *   report.json         timings, credits, sources, files
 *
 * Usage:
 *   node deploy/football-studio.mjs --slug vinicius-bench
 *   node deploy/football-studio.mjs --slug vinicius-bench --skip-render   # voice + timeline only
 *   node deploy/football-studio.mjs --slug vinicius-bench --voice en-GB-OliverNeural --rate "+4%"
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RENDERER = path.join(ROOT, "apps", "renderer");
const FPS = 30;

function parseArgs(argv) {
  const options = {
    slug: null,
    storyboard: null,
    out: null,
    images: null,
    voice: null,
    engine: "kokoro",
    speed: null,
    rate: null,
    pitch: null,
    skipRender: false,
    validateOnly: false,
    thumbsOnly: false,
    crf: 20,
    concurrency: 4,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === "--slug") options.slug = argv[++i];
    else if (k === "--storyboard") options.storyboard = argv[++i];
    else if (k === "--out") options.out = argv[++i];
    else if (k === "--images") options.images = argv[++i];
    else if (k === "--voice") options.voice = argv[++i];
    else if (k === "--engine") options.engine = argv[++i];
    else if (k === "--speed") options.speed = argv[++i];
    else if (k === "--rate") options.rate = argv[++i];
    else if (k === "--pitch") options.pitch = argv[++i];
    else if (k === "--crf") options.crf = Number(argv[++i]) || 20;
    else if (k === "--concurrency") options.concurrency = Number(argv[++i]) || 4;
    else if (k === "--skip-render") options.skipRender = true;
    else if (k === "--validate-only") options.validateOnly = true;
    else if (k === "--thumbs-only") options.thumbsOnly = true;
    else if (k === "--help" || k === "-h") options.help = true;
  }
  return options;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function run(command, args, { cwd = ROOT, timeoutMs = 0, shell = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    shell,
    timeout: timeoutMs || undefined,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function phraseRegex(phrase) {
  const escaped = String(phrase).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  return new RegExp(`\\b${escaped}\\b`, "i");
}

/** Hard checks for a football storyboard. Returns { ok, errors, warnings, stats }. */
export function validateFootballStory(story, channel) {
  const errors = [];
  const warnings = [];
  const rules = channel.scriptRules ?? {};
  const allowed = new Set(channel.visuals?.allowedVisualTypes ?? []);
  const scenes = Array.isArray(story.scenes) ? story.scenes : [];
  const title = String(story.title ?? "");
  const titleMax = Number(rules.titleMaxChars ?? 70);
  if (!title) errors.push("title is missing.");
  if (title.length > titleMax) errors.push(`title is ${title.length} chars (max ${titleMax}).`);
  const options = Array.isArray(story.packagingOptions) ? story.packagingOptions : [];
  if (options.length < (rules.packagingOptions ?? 3)) errors.push(`packagingOptions needs at least ${rules.packagingOptions ?? 3} concepts.`);
  options.forEach((option, index) => {
    const t = String(option?.title ?? "");
    if (!t) errors.push(`packagingOptions[${index}] has no title.`);
    if (t.length > titleMax) errors.push(`packagingOptions[${index}] title is ${t.length} chars (max ${titleMax}).`);
    if (!option?.thumbnail?.headline) errors.push(`packagingOptions[${index}] has no thumbnail.headline.`);
  });
  if (!story.thumbnail?.headline) errors.push("thumbnail.headline is missing.");
  if (!Array.isArray(story.sources) || story.sources.length < 3) errors.push("sources needs at least 3 links.");
  if (!Array.isArray(story.factChecks) || !story.factChecks.length) warnings.push("no factChecks list.");
  if (!Array.isArray(story.tags) || story.tags.length < 5) warnings.push("fewer than 5 tags.");

  const narration = scenes.map((s) => String(s.narration ?? "")).join(" ");
  const words = narration.trim().split(/\s+/).filter(Boolean).length;
  const bannedText = `${title}\n${story.description ?? ""}\n${narration}`;
  for (const phrase of rules.forbiddenPhrases ?? []) {
    if (phraseRegex(phrase).test(bannedText)) errors.push(`Banned phrase "${phrase}" found.`);
  }
  const disclaimer = String(rules.requiredDisclaimer ?? "");
  if (disclaimer && !String(story.description ?? "").includes(disclaimer)) warnings.push("description misses the required disclaimer line (or a close copy).");

  if (scenes.length < 3) errors.push("storyboard needs at least 3 scenes.");
  let prevType = null;
  let prevChapter = null;
  const chapterChanges = [];
  scenes.forEach((scene, index) => {
    const label = `scene ${scene?.scene_id ?? index + 1}`;
    if (Number(scene?.scene_id) !== index + 1) errors.push(`${label}: scene_id must run 1..N in order.`);
    const text = String(scene?.narration ?? "").trim();
    if (!text) errors.push(`${label}: narration is empty.`);
    const wc = text.split(/\s+/).filter(Boolean).length;
    if (wc > 22) warnings.push(`${label}: ${wc} words is long for one scene.`);
    const vt = String(scene?.visual_type ?? "");
    if (!allowed.has(vt)) errors.push(`${label}: visual_type "${vt}" is not allowed.`);
    if (vt === prevType) warnings.push(`${label}: same visual_type as the scene before (${vt}).`);
    if (scene?.chapter && scene.chapter !== prevChapter) {
      chapterChanges.push({ scene: index + 1, chapter: scene.chapter });
      prevChapter = scene.chapter;
    }
    if (!scene?.visual_query_or_data || typeof scene.visual_query_or_data !== "object") errors.push(`${label}: visual_query_or_data is missing.`);
    prevType = vt;
  });
  if (scenes.length && !/\d/.test(String(scenes[0]?.narration ?? ""))) warnings.push("scene 1 should state a concrete number or date.");
  if (story.kind !== "pilot") {
    if (words < Number(rules.minWords ?? 1250)) errors.push(`narration has ${words} words (min ${rules.minWords ?? 1250}).`);
    if (words > Number(rules.maxWords ?? 2000)) errors.push(`narration has ${words} words (max ${rules.maxWords ?? 2000}).`);
  }
  return { ok: errors.length === 0, errors, warnings, stats: { scenes: scenes.length, words, chapters: chapterChanges.length } };
}

async function findImage(basename, imagesDir) {
  if (imagesDir) {
    const candidate = path.join(imagesDir, basename);
    if (await exists(candidate)) return candidate;
  }
  const researchRoot = path.join(ROOT, "data", "football", "research");
  let topics = [];
  try {
    topics = await readdir(researchRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const topic of topics) {
    if (!topic.isDirectory()) continue;
    const candidate = path.join(researchRoot, topic.name, "images", basename);
    if (await exists(candidate)) return candidate;
  }
  return null;
}

async function buildThumbnails({ story, slug, outDir, imagesDir, finalFile, timeline }) {
  const thumb = story.thumbnail ?? {};
  const sources = [];
  const imageList = Array.isArray(thumb.images) ? thumb.images : [];
  for (const name of imageList) {
    const found = await findImage(path.basename(String(name)), imagesDir);
    if (found) sources.push({ input: found, at: 0, scene: null });
  }
  if (!sources.length && timeline && finalFile) {
    const picks = Array.isArray(thumb.picks) && thumb.picks.length ? thumb.picks : [timeline[0]?.scene_id ?? 1];
    for (const pick of picks) {
      const item = timeline.find((t) => t.scene_id === Number(pick));
      if (!item) continue;
      sources.push({ input: finalFile, at: Math.max(0.5, item.sceneStartSeconds + Math.min(4.5, item.durationSeconds * 0.62)), scene: item.scene_id });
    }
  }
  const thumbnails = [];
  for (let index = 0; index < sources.length; index += 1) {
    const src = sources[index];
    const letter = String.fromCharCode(97 + index);
    const base = path.join(outDir, `${slug}-thumb-${letter}`);
    const th = run("python", [
      path.join(ROOT, "deploy", "make-thumbnail.py"),
      "--video", src.input,
      "--at", String(src.at),
      "--title", String(thumb.headline ?? ""),
      "--subtitle", String(thumb.subline ?? ""),
      "--tag", String(thumb.tag ?? "THE STORY"),
      "--channel", "FOOTBALL PLAYS",
      "--style", String(thumb.style ?? "center"),
      "--mood", String(thumb.mood ?? "dark"),
      "--out", base,
    ]);
    if (th.code === 0) thumbnails.push({ file: `${slug}-thumb-${letter}.jpg`, scene: src.scene, base: path.basename(src.input) });
    else console.warn(`  thumbnail ${letter} failed: ${th.stderr.slice(-200)}`);
  }
  return thumbnails;
}

async function main() {
  const options = parseArgs(process.argv);
  if (!options.slug || options.help) {
    console.error("Usage: node deploy/football-studio.mjs --slug <slug> [--storyboard <file>] [--skip-render] [--validate-only]");
    process.exitCode = options.help ? 0 : 1;
    return;
  }
  const channel = JSON.parse(await readFile(path.join(ROOT, "config", "channels", "footbaplays.json"), "utf8"));
  const storyFile = options.storyboard ? path.resolve(ROOT, options.storyboard) : path.join(ROOT, "data", "football", "stories", options.slug, "storyboard.json");
  const story = JSON.parse(await readFile(storyFile, "utf8"));
  const validation = validateFootballStory(story, channel);
  console.log(JSON.stringify({ validation: validation.stats, ok: validation.ok, errors: validation.errors, warnings: validation.warnings }, null, 1));
  if (!validation.ok) throw new Error(`Storyboard check failed with ${validation.errors.length} error(s).`);
  if (options.validateOnly) return;

  const outDir = options.out ? path.resolve(ROOT, options.out) : path.join(ROOT, "exports", "football", options.slug);
  const workDir = path.join(ROOT, "tmp", "football", options.slug);
  await mkdir(outDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  const finalFile = path.join(outDir, `${options.slug}-1080p.mp4`);
  const imagesDirEarly = options.images ? path.resolve(ROOT, options.images) : null;
  if (options.thumbsOnly) {
    const thumbs = await buildThumbnails({ story, slug: options.slug, outDir, imagesDir: imagesDirEarly, finalFile: (await exists(finalFile)) ? finalFile : null, timeline: null });
    console.log(`Thumbnails: ${thumbs.map((t) => t.file).join(", ")}`);
    return;
  }

  // 1. Voice (Kokoro local by default; edge-tts is optional).
  const voiceArgs = [path.join(ROOT, "deploy", "football-voice.py"), storyFile, workDir, "--engine", options.engine];
  if (options.voice) voiceArgs.push("--voice", options.voice);
  if (options.speed) voiceArgs.push("--speed", String(options.speed));
  if (options.rate) voiceArgs.push("--rate", options.rate);
  if (options.pitch) voiceArgs.push("--pitch", options.pitch);
  console.log(`Narration engine: ${options.engine} ...`);
  const voiceRun = run("python", voiceArgs);
  if (voiceRun.code !== 0) throw new Error(`Voice step failed: ${voiceRun.stderr.slice(-600)}`);
  process.stdout.write(voiceRun.stdout);
  const vo = JSON.parse(await readFile(path.join(workDir, "vo", "vo.json"), "utf8"));
  const voByScene = new Map(vo.scenes.map((s) => [Number(s.scene_id), s]));

  // 2. Timeline (frames) + props for Remotion.
  const imagesDir = options.images ? path.resolve(ROOT, options.images) : null;
  const publicDir = path.join(RENDERER, "public", "football", options.slug);
  await mkdir(publicDir, { recursive: true });
  const lead = 0.25;
  const tail = 0.45;
  const minScene = 3.2;
  let cursor = 0;
  const timeline = [];
  const scenes = [];
  for (let i = 0; i < story.scenes.length; i += 1) {
    const scene = story.scenes[i];
    const v = voByScene.get(Number(scene.scene_id));
    if (!v) throw new Error(`No voice for scene ${scene.scene_id}.`);
    const duration = Math.max(minScene, lead + v.durationSeconds + tail);
    const startFrame = Math.round(cursor * FPS);
    const durationInFrames = Math.round((cursor + duration) * FPS) - startFrame;
    const data = JSON.parse(JSON.stringify(scene.visual_query_or_data ?? {}));
    if (typeof data.imageFile === "string" && data.imageFile) {
      const found = await findImage(path.basename(data.imageFile), imagesDir);
      if (!found) throw new Error(`Image not found for scene ${scene.scene_id}: ${data.imageFile}`);
      const targetName = path.basename(data.imageFile);
      await copyFile(found, path.join(publicDir, targetName));
      data.imageFile = `football/${options.slug}/${targetName}`;
    }
    timeline.push({
      scene_id: Number(scene.scene_id),
      chapter: scene.chapter ?? "",
      startSeconds: Math.round((cursor + lead) * 100) / 100,
      sceneStartSeconds: Math.round(cursor * 100) / 100,
      sceneEndSeconds: Math.round((cursor + duration) * 100) / 100,
      voiceSeconds: v.durationSeconds,
      voiceFile: v.file,
      durationSeconds: Math.round(duration * 100) / 100,
      startFrame,
      durationInFrames,
      visualType: scene.visual_type,
      narration: scene.narration,
    });
    scenes.push({ id: Number(scene.scene_id), chapter: scene.chapter ?? "", startFrame, durationInFrames, visualType: scene.visual_type, data });
    cursor += duration;
  }
  const totalSeconds = cursor;
  const totalFrames = Math.round(totalSeconds * FPS);
  const propsFile = path.join(workDir, "props.json");
  await writeFile(propsFile, `${JSON.stringify({ scenes, totalFrames, slug: options.slug, title: story.title }, null, 2)}\n`, "utf8");
  console.log(`Timeline: ${story.scenes.length} scenes, ${totalSeconds.toFixed(1)}s, ${totalFrames} frames @ ${FPS} fps`);

  // 3. Subtitles.
  const srtTime = (t) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
    const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
    const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
    const r = String(ms % 1000).padStart(3, "0");
    return `${h}:${m}:${s},${r}`;
  };
  const srt = timeline
    .map((item, index) => `${index + 1}\n${srtTime(item.sceneStartSeconds + 0.05)} --> ${srtTime(item.sceneEndSeconds - 0.05)}\n${item.narration.replace(/\s+/g, " ").trim()}\n`)
    .join("\n");
  const srtFile = path.join(outDir, `${options.slug}.srt`);
  await writeFile(srtFile, srt, "utf8");

  // 4. Render silent video with Remotion.
  const silentFile = path.join(workDir, `${options.slug}-silent.mp4`);
  if (!options.skipRender) {
    console.log("Rendering 1080p film with Remotion ...");
    const renderArgs = [
      "remotion",
      "render",
      "src/index.ts",
      "FootballStory",
      silentFile,
      `--props=${propsFile}`,
      "--codec=h264",
      `--crf=${options.crf}`,
      "--pixel-format=yuv420p",
      `--concurrency=${options.concurrency}`,
      "--log=warn",
    ];
    const render = run("npx", renderArgs, { cwd: RENDERER, shell: process.platform === "win32" });
    if (render.code !== 0) throw new Error(`Remotion render failed: ${(render.stderr || render.stdout).slice(-800)}`);
    if (!(await exists(silentFile))) throw new Error("Remotion did not write the video file.");
    console.log(`  rendered: ${path.relative(ROOT, silentFile)}`);
  } else if (!(await exists(silentFile))) {
    console.log("Skipping render (no silent file yet).");
    await writeFile(path.join(outDir, "report.json"), `${JSON.stringify({ slug: options.slug, title: story.title, voice: vo.voice, timeline, totalSeconds, skippedRender: true }, null, 2)}\n`);
    return;
  }

  // 5. Audio mix: voice + licensed music with ducking + loudness.
  const catalogue = JSON.parse(await readFile(path.join(ROOT, "services/orchestrator/data/music-catalog.json"), "utf8"));
  let track = null;
  const wanted = story.music?.trackId;
  if (wanted) track = (catalogue.tracks ?? []).find((t) => t.trackId === wanted);
  if (!track) track = (catalogue.tracks ?? []).find((t) => t.trackId === "mixkit-614");
  if (!track) throw new Error("No music track found in the catalogue.");
  const musicFile = path.join(ROOT, track.localPath ?? "");
  if (!track.localPath || !(await exists(musicFile))) throw new Error(`Music file is missing for ${track.trackId} (${musicFile}).`);
  const musicVolume = Number(story.music?.volume ?? channel.audio?.musicVolume ?? 0.16);
  const finalAudio = path.join(workDir, "final-audio.wav");
  const inputs = [];
  timeline.forEach((item) => inputs.push("-i", path.join(workDir, item.voiceFile)));
  const musicInput = timeline.length;
  inputs.push("-stream_loop", "-1", "-i", musicFile);
  const filters = [];
  timeline.forEach((item, index) => {
    const delayMs = Math.max(0, Math.round(item.startSeconds * 1000));
    filters.push(`[${index}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}:all=1,volume=1.0[v${index}]`);
  });
  const voiceMix = timeline.map((_, index) => `[v${index}]`).join("");
  filters.push(`${voiceMix}amix=inputs=${timeline.length}:duration=longest:normalize=0,apad=whole_dur=${totalSeconds.toFixed(3)},atrim=duration=${totalSeconds.toFixed(3)},asplit=2[vo][key]`);
  filters.push(`[${musicInput}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${totalSeconds.toFixed(3)},asetpts=PTS-STARTPTS,volume=${musicVolume},afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(0, totalSeconds - 2.2).toFixed(2)}:d=2.2[music]`);
  filters.push(`[music][key]sidechaincompress=threshold=0.03:ratio=5:attack=30:release=600:makeup=1[ducked]`);
  filters.push(`[vo][ducked]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
  const mix = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...inputs, "-filter_complex", filters.join(";"), "-map", "[aout]", "-t", totalSeconds.toFixed(3), "-ar", "48000", "-c:a", "pcm_s16le", finalAudio]);
  if (mix.code !== 0) throw new Error(`Audio mix failed: ${mix.stderr.slice(-600)}`);
  console.log(`  audio mixed: music ${track.title} by ${track.artist} (${track.trackId}), volume ${musicVolume}`);

  // 6. Mux.
  const mux = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", silentFile, "-i", finalAudio, "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", finalFile]);
  if (mux.code !== 0) throw new Error(`Mux failed: ${mux.stderr.slice(-600)}`);
  console.log(`  film: ${path.relative(ROOT, finalFile)}`);

  // 7. Thumbnails from the clean source photos (fallback: finished film frames).
  const thumbnails = await buildThumbnails({ story, slug: options.slug, outDir, imagesDir, finalFile, timeline });

  // 8. Report.
  const report = {
    schemaVersion: 1,
    kind: "football-film",
    slug: options.slug,
    title: story.title,
    createdAt: new Date().toISOString(),
    voice: { engine: vo.engine ?? options.engine, name: vo.voice, speed: vo.speed ?? null, rate: vo.rate ?? null, pitch: vo.pitch ?? null },
    music: { trackId: track.trackId, title: track.title, artist: track.artist, license: track.license?.name ?? null, volume: musicVolume },
    resolution: "1920x1080",
    fps: FPS,
    durationSeconds: Math.round(totalSeconds * 100) / 100,
    file: path.relative(ROOT, finalFile).replaceAll("\\", "/"),
    bytes: (await stat(finalFile)).size,
    srt: path.relative(ROOT, srtFile).replaceAll("\\", "/"),
    thumbnails,
    timeline,
    credits: { images: story.imageCredits ?? [], sources: story.sources ?? [] },
  };
  await writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`Done: ${path.relative(ROOT, outDir)} (${report.durationSeconds}s, ${(report.bytes / 1048576).toFixed(1)} MB, thumbs ${thumbnails.map((t) => t.file).join(", ") || "none"})`);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((error) => {
    console.error(String(error?.stack ?? error));
    process.exitCode = 1;
  });
}
