#!/usr/bin/env node
/**
 * Drift Into Nature — cloud auto-film pipeline (zero cost).
 *
 * One command makes the next 4K film from scratch on a cloud runner, with no
 * PC involved:
 *   1. Reads data/nature/registry.json (every clip, music track and ambience
 *      file already used in an earlier film).
 *   2. Finds NEW real 4K (3840x2160) Mixkit nature clips that are not in the
 *      registry, downloads them, and checks each file with ffprobe.
 *   3. Picks an unused music track and unused ambience files, and downloads
 *      them with hash checks.
 *   4. Builds the brief and renders the film with deploy/premium-film.mjs.
 *   5. With --publish (and NATURE_LIVE=true) uploads it with
 *      deploy/publish-premium.mjs and writes the used scenes to the registry.
 *
 * Safety gate: nothing uploads unless --publish is passed AND NATURE_LIVE is
 * "true". --plan only prints what would be used (no downloads, no files).
 *
 * Usage:
 *   node deploy/nature-cloud-film.mjs --plan
 *   NATURE_LIVE=true node deploy/nature-cloud-film.mjs --auto --publish
 *   node deploy/nature-cloud-film.mjs --auto --clips 12 --slug nature-4k-vol-3
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_FILE = path.join(ROOT, "data", "nature", "registry.json");
const MARKETING_PLAN_FILE = path.join(ROOT, "data", "nature", "marketing", "plan.json");
const MARKETING_MAX_AGE_DAYS = 5;
const LIB_DIR = path.join(ROOT, "assets", "footage", "nature-4k");
const LIB_SOURCES = path.join(LIB_DIR, "sources.json");
const SFX_DIR = path.join(ROOT, "assets", "sfx", "nature");
const SFX_SOURCES = path.join(SFX_DIR, "sources.json");
const CATALOG_FILE = path.join(ROOT, "services", "orchestrator", "data", "music-catalog.json");
const CONFIG_DIR = path.join(ROOT, "config", "premium");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const CATEGORIES = ["nature", "waterfall", "mountain", "forest", "lake", "ocean", "river", "sunset", "night", "snow"];
// Mixkit files some indoor or city clips under "nature". Skip those for a pure nature channel.
const OFF_TOPIC = /window|curtain|room|office|computer|laptop|phone|desk|street|traffic|city|cities|building|skyscraper|people|person|woman|man\b|girl|boy|family|car\b|truck|train|food|coffee|kitchen|bedroom|indoor|mall|shop/i;
const CALM_MUSIC = ["mixkit-593", "mixkit-584", "mixkit-594", "mixkit-607", "mixkit-606", "mixkit-183", "mixkit-185", "mixkit-188", "mixkit-571"];
const SPEED = 0.52;
const MAX_SHOT = 50;
const MIN_SHOT = 7;
const MAX_CLIP_MB = 220;
const SFX_TOPICS = ["river", "forest", "ocean", "waterfall", "rain"];
const TITLE_WORDS = [
  [/waterfalls?|falls/i, "Waterfalls"], [/rainforest|jungle/i, "Rainforest"], [/forest|woods|trees?/i, "Forests"],
  [/mountains?|peaks?|alps?/i, "Mountains"], [/lakes?/i, "Lakes"], [/ocean|sea|waves?|coast|beach/i, "Ocean"],
  [/rivers?|streams?|creek/i, "Rivers"], [/sunset|sunrise|dawn|dusk/i, "Sunsets"], [/snow|winter|ice|frozen/i, "Snow"],
  [/clouds?|sky/i, "Clouds"], [/stars?|milky|galaxy|night/i, "Starry Skies"], [/sunflowers?|fields?/i, "Fields"],
  [/valley|meadow|hills?/i, "Valleys"], [/desert|dunes?/i, "Deserts"], [/glacier/i, "Glaciers"], [/aurora/i, "Aurora"],
  [/island/i, "Islands"], [/cave/i, "Caves"], [/cliff|canyon|rock/i, "Cliffs"],
];

function parseArgs(argv) {
  const options = { plan: false, auto: false, publish: false, clips: 12, slug: null, work: path.join("tmp", "premium") };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--plan") options.plan = true;
    else if (key === "--auto") options.auto = true;
    else if (key === "--publish") options.publish = true;
    else if (key === "--clips") options.clips = Math.max(5, Math.min(20, Number(argv[++i]) || 12));
    else if (key === "--slug") options.slug = String(argv[++i] ?? "").trim();
    else if (key === "--work") options.work = String(argv[++i]);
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

function run(command, args, { cwd = ROOT, env = process.env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: "inherit" });
    child.on("error", (error) => resolve({ code: 1, error: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1 }));
  });
}

async function probe(pathOrUrl, extra = []) {
  return new Promise((resolve) => {
    const args = ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-show_entries", "format=duration", "-of", "json", ...extra, pathOrUrl];
    const child = spawn("ffprobe", args, { cwd: ROOT, windowsHide: true });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c.toString()));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      try {
        const data = JSON.parse(stdout);
        const s = data.streams?.[0] ?? {};
        resolve({ width: Number(s.width) || 0, height: Number(s.height) || 0, duration: Number(data.format?.duration) || 0 });
      } catch {
        resolve(null);
      }
    });
  });
}

async function fetchText(url, method = "GET", timeoutMs = 25_000) {
  const response = await fetch(url, { method, headers: { "User-Agent": UA }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  const text = method === "HEAD" ? "" : await response.text();
  return { ok: response.ok, status: response.status, text, headers: response.headers };
}

async function downloadFile(url, file, timeoutMs = 900_000) {
  const response = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return bytes;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function loadRegistry() {
  const registry = await readJson(REGISTRY_FILE, null);
  if (!registry) throw new Error("Missing data/nature/registry.json");
  registry.usedClips ??= [];
  registry.usedMusic ??= [];
  registry.usedSfx ??= [];
  registry.films ??= [];
  return registry;
}

function usedClipIds(registry) {
  return new Set(registry.usedClips.map((c) => String(c.id ?? "")).filter(Boolean));
}

function slugToTitle(slug) {
  return String(slug ?? "").split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

async function localKnownIds() {
  const known = new Set();
  const lib = await readJson(LIB_SOURCES, { clips: [] });
  for (const clip of lib.clips ?? []) {
    if (clip.mixkitId) known.add(String(clip.mixkitId));
    const match = path.basename(String(clip.file ?? "")).match(/^Mixkit-(\d+)-/);
    if (match) known.add(match[1]);
  }
  return known;
}

/** Scan Mixkit category pages for NEW real 4K clips (HEAD checks the 2160 file). */
async function discoverClips({ skipIds, need, log = console.log }) {
  const found = [];
  const seen = new Set(skipIds);
  const candidates = [];
  for (const cat of CATEGORIES) {
    for (let page = 1; page <= 3; page += 1) {
      const url = `https://mixkit.co/free-stock-video/${cat}/` + (page > 1 ? `?page=${page}` : "");
      let html = "";
      try {
        html = (await fetchText(url)).text;
      } catch {
        break;
      }
      const links = [...new Set([...html.matchAll(/\/free-stock-video\/([a-z0-9-]+)-(\d+)\//g)].map((m) => `${m[1]}|${m[2]}`))];
      let fresh = 0;
      for (const link of links) {
        const [slug, id] = link.split("|");
        if (seen.has(id) || OFF_TOPIC.test(slug.replace(/-/g, " "))) continue;
        seen.add(id);
        candidates.push({ id, slug, cat, page: `https://mixkit.co/free-stock-video/${slug}-${id}/` });
        fresh += 1;
      }
      if (!fresh) break;
    }
  }
  log(`Discovery: ${candidates.length} unseen Mixkit candidates across ${CATEGORIES.length} categories.`);
  // Check 6 at a time. Stop early once enough real 4K files are confirmed.
  let next = 0;
  let stop = false;
  async function worker() {
    while (!stop && next < candidates.length) {
      const item = candidates[next++];
      if (found.length >= need) {
        stop = true;
        break;
      }
      const videoUrl = `https://assets.mixkit.co/videos/${item.id}/${item.id}-2160.mp4`;
      try {
        const head = await fetchText(videoUrl, "HEAD", 15_000);
        const bytes = Number(head.headers.get("content-length") ?? 0);
        if (head.ok && bytes > 5 * 1024 * 1024 && bytes <= MAX_CLIP_MB * 1024 * 1024) {
          found.push({ ...item, videoUrl, bytes, title: slugToTitle(item.slug) });
          log(`  4K ${item.id} ${(bytes / 1048576).toFixed(0)}MB ${item.slug} [${item.cat}]`);
        }
      } catch {
        // Skip unreachable candidates.
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  return found.slice(0, need);
}

function pickMusic(registry, catalogue) {
  const used = new Set(registry.usedMusic.map((m) => m.trackId));
  const tracks = (catalogue.tracks ?? []).filter((t) => t.trackId && t.downloadUrl && !used.has(t.trackId));
  const ordered = [];
  for (const id of CALM_MUSIC) {
    const t = tracks.find((x) => x.trackId === id);
    if (t) ordered.push(t);
  }
  const rest = tracks
    .filter((t) => !ordered.includes(t))
    .sort((a, b) => (Number(b.durationSeconds) || 0) - (Number(a.durationSeconds) || 0));
  return [...ordered, ...rest];
}

function pickAmbience(registry) {
  const used = new Set(registry.usedSfx.map((s) => s.id));
  return { used, topics: SFX_TOPICS };
}

async function downloadMusic(track) {
  const dest = path.resolve(ROOT, track.localPath);
  if ((await exists(dest)) && track.sha256) {
    const hash = createHash("sha256").update(await readFile(dest)).digest("hex");
    if (hash === track.sha256) return { file: dest, cached: true };
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await downloadFile(track.downloadUrl, dest, 120_000);
      const hash = createHash("sha256").update(await readFile(dest)).digest("hex");
      if (track.sha256 && hash !== track.sha256) throw new Error("SHA-256 mismatch");
      return { file: dest, cached: false };
    } catch (error) {
      await unlink(dest).catch(() => {});
      if (attempt === 3) throw error;
      await sleep(1500 * attempt);
    }
  }
  throw new Error("Music download failed");
}

/** Fetch fresh Mixkit ambience previews (Sound Effects Free License). */
async function fetchAmbience(registry, wanted, log = console.log) {
  const used = pickAmbience(registry).used;
  const picked = [];
  const sfxSources = await readJson(SFX_SOURCES, { schemaVersion: 1, clips: [] });
  sfxSources.clips ??= [];
  for (const topic of SFX_TOPICS) {
    if (picked.length >= wanted) break;
    let html = "";
    try {
      html = (await fetchText(`https://mixkit.co/free-sound-effects/${encodeURIComponent(topic)}/`)).text;
    } catch {
      continue;
    }
    const blocks = html.split(/data-audio-player-item-id-value="/).slice(1);
    for (const block of blocks) {
      if (picked.length >= wanted) break;
      const id = block.match(/^(\d+)/)?.[1];
      const preview = block.match(/data-audio-player-preview-url-value="([^"]+)"/)?.[1];
      if (!id || !preview) continue;
      const sfxId = `mixkit-sfx-${id}`;
      if (used.has(sfxId)) continue;
      used.add(sfxId);
      const file = path.join(SFX_DIR, `Mixkit-SFX-${id}.mp3`);
      try {
        await mkdir(SFX_DIR, { recursive: true });
        const bytes = await downloadFile(preview, file, 90_000);
        if (bytes.length < 20_000) throw new Error("too small");
        const record = {
          id: sfxId,
          title: topic,
          topic,
          file: path.relative(ROOT, file).replaceAll("\\", "/"),
          bytes: bytes.length,
          sourcePage: `https://mixkit.co/free-sound-effects/${topic}/`,
          license: "Mixkit Sound Effects Free License",
          licenseUrl: "https://mixkit.co/license/#sfxFree",
          downloadedAt: new Date().toISOString(),
        };
        sfxSources.clips.push(record);
        picked.push(record);
        log(`  ambience ${sfxId} (${topic}) ${(bytes.length / 1024).toFixed(0)} KB`);
      } catch {
        await unlink(file).catch(() => {});
      }
    }
  }
  if (picked.length) await writeFile(SFX_SOURCES, `${JSON.stringify(sfxSources, null, 2)}\n`, "utf8");
  return picked;
}

function nextSlug(registry, requested) {
  if (requested) return requested;
  let max = 0;
  for (const film of registry.films) {
    const match = String(film.slug ?? "").match(/nature-4k-vol-(\d+)$/);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `nature-4k-vol-${max + 1}`;
}

function sceneKeywords(shots) {
  const out = [];
  for (const shot of shots) {
    for (const [pattern, word] of TITLE_WORDS) {
      if (pattern.test(shot.title) && !out.includes(word)) out.push(word);
      if (out.length >= 3) return out;
    }
  }
  return out;
}

function freshMarketingPlan(plan) {
  if (!plan || typeof plan !== "object") return null;
  const stamp = Date.parse(plan.generatedAt ?? plan.date ?? "");
  if (!Number.isFinite(stamp)) return null;
  if (Date.now() - stamp > MARKETING_MAX_AGE_DAYS * 86400_000) return null;
  return plan;
}

function cleanSceneTitle(title) {
  return String(title ?? "")
    .replace(/\b(4k|8k|uhd|ultra hd|ultra|hd|stock|footage|video|clip|free|no copyright|copyright|vertical|aerial|drone|slow motion|timelapse|time lapse)\b/gi, " ")
    .replace(/[^a-zA-Z0-9' -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trimWords(text, maxLen) {
  if (text.length <= maxLen) return text;
  const words = text.split(" ").filter(Boolean);
  while (words.length && words.join(" ").length > maxLen) words.pop();
  while (words.length && /^[&,\-]+$/.test(words[words.length - 1])) words.pop();
  return words.join(" ");
}

/** Specific scene phrase from the real clips of today's film. */
function scenePhrase(shots) {
  const cap = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const picked = [];
  for (const shot of shots) {
    const t = cleanSceneTitle(shot.title);
    if (t.length < 4 || t.length > 30) continue;
    const low = t.toLowerCase();
    if (picked.some((p) => p.toLowerCase().includes(low) || low.includes(p.toLowerCase()))) continue;
    picked.push(t);
    if (picked.length >= 2) break;
  }
  if (picked.length === 2) return `${cap(picked[0])} & ${cap(picked[1])}`;
  if (picked.length === 1) {
    const kw = sceneKeywords(shots);
    return kw.length ? `${cap(picked[0])} & ${kw[0]}` : cap(picked[0]);
  }
  return sceneKeywords(shots).slice(0, 2).join(" & ") || "Calm Nature";
}

/** Title = honest hook + today's real scenes + a real searched phrase. */
function buildTitle({ scenes, plan }) {
  const tp = plan?.titlePlan ?? {};
  const hook = String(tp.hook ?? "Deep Sleep");
  const searched = String(tp.searchPhrase ?? "nature relaxation films");
  const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  for (const phrase of [titleCase(searched), "Nature Relaxation Film"]) {
    const suffix = ` | ${phrase} (No Talking)`;
    const room = 100 - hook.length - 3 - " in 4K".length - suffix.length;
    if (room >= 10) {
      const cut = trimWords(scenes, room);
      if (cut) return `${hook} • ${cut} in 4K${suffix}`.slice(0, 100);
      return `${hook} in 4K${suffix}`.slice(0, 100);
    }
  }
  return `${hook} • ${trimWords(scenes, 40)} in 4K`.slice(0, 100);
}

function buildPackaging({ slug, shots, filmNumber, plan = null }) {
  const keywords = sceneKeywords(shots);
  const scenes = scenePhrase(shots);
  const uploadTitle = buildTitle({ scenes, plan });
  const hook = String(plan?.titlePlan?.hook ?? "Deep Sleep");
  const secondHook = String(plan?.titlePlan?.secondHook ?? "");
  const titles = [...new Set(shots.map((s) => s.title))];
  const sceneList = titles.map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join(", ");
  const trendTags = Array.isArray(plan?.tagsToAdd) ? plan.tagsToAdd.map(String).filter(Boolean).slice(0, 4) : [];
  const trendHashtags = Array.isArray(plan?.hashtagsToAdd) ? plan.hashtagsToAdd.map(String).filter((h) => /^#[a-z0-9]+$/i.test(h)).slice(0, 2) : [];
  const descLine = typeof plan?.descriptionLine === "string" && plan.descriptionLine.trim() ? plan.descriptionLine.trim() : "";
  const description = [
    `${hook}${secondHook ? ` and ${secondHook.toLowerCase()}` : ""}: calm 4K nature scenes with a soft ambient score. No talking, no distractions.`,
    `Calm 4K nature film for 4K TVs, OLED screens and quiet evenings. This volume shows ${sceneList}. Slow, smooth camera motion with vivid colour.`,
    "Presented in real 4K UHD (3840x2160), 30 fps, SDR. Use it to relax, to work in the background, or to check colour and contrast on a new 4K screen.",
    ...(descLine ? [descLine] : []),
    "Every scene is licensed stock footage edited, colour graded and scored for Drift Into Nature. Footage is stock, not filmed on location. Credits and licences are below.",
    "If you enjoy this film, subscribe for new 4K nature films.",
  ].join("\n\n");
  const picks = [1, Math.min(3, shots.length), Math.min(5, shots.length)].filter((v, i, a) => a.indexOf(v) === i);
  const tags = [
    "4k nature film", "4k uhd", "4k video", "nature film", "relaxing nature 4k", "nature relaxation",
    "calm nature film", "4k oled test", "4k tv screen test", "drift into nature",
    ...keywords.map((k) => `${k.toLowerCase()} 4k`),
    `${hook.toLowerCase()} nature`, `${hook.toLowerCase()} 4k`,
    ...trendTags,
  ];
  const hashtags = ["#4k", "#naturefilm", "#relaxing", "#ultrahd", "#oled", ...trendHashtags];
  const thumbWord = (keywords[0] ?? "Nature").toUpperCase();
  const thumbSub = [hook, secondHook, "No Talking"].filter(Boolean).join(" • ");
  return {
    slug,
    chapter: filmNumber,
    channel: { slug: "into-nature", handle: "@Into_Nature12", name: "Drift Into Nature" },
    channelName: "DRIFT INTO NATURE",
    headline: "DRIFT INTO NATURE",
    tagline: "NATURE 4K — ULTRA HD RELAXING FILM",
    uploadTitle,
    headline2: "4K ULTRA HD",
    description,
    tags: tags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 15),
    hashtags: hashtags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 6),
    marketing: plan ? { planDate: plan.date ?? null, trendKeywords: plan.trendKeywords ?? [], titlePlan: plan.titlePlan ?? null } : null,
    categoryId: "15",
    transition: { type: "fade", seconds: 1 },
    openingTitle: { line1: "DRIFT INTO NATURE", line2: "NATURE IN 4K ULTRA HD", seconds: 5 },
    slowmo: { mode: "blend" },
    thumbnail: { headline: thumbWord, subline: thumbSub, tag: "4K", mood: "dark", picks },
    output: { width: 3840, height: 2160, fps: 30, videoBitrate: "18M" },
    preferClips: [],
  };
}

async function main(argv) {
  const options = parseArgs(argv);
  const env = process.env;
  const registry = await loadRegistry();
  const catalogue = await readJson(CATALOG_FILE, { tracks: [] });
  const skipIds = new Set([...usedClipIds(registry), ...(await localKnownIds())]);
  const musicCandidates = pickMusic(registry, catalogue);
  if (!musicCandidates.length) throw new Error("No unused music track left in the catalogue. Add new Mixkit tracks to music-catalog.json.");

  if (options.plan) {
    const clips = await discoverClips({ skipIds, need: options.clips });
    const music = musicCandidates[0];
    console.log(JSON.stringify({
      mode: "plan",
      nextSlug: nextSlug(registry, options.slug),
      filmsDone: registry.films.length,
      newClips: clips.map((c) => ({ id: c.id, title: c.title, bytes: c.bytes, cat: c.cat })),
      music: { trackId: music.trackId, title: music.title, artist: music.artist, seconds: Math.round(music.durationSeconds ?? 0) },
      unusedMusicLeft: musicCandidates.length,
      sfxUsed: registry.usedSfx.length,
      download: "Plan only. Nothing was downloaded, rendered or uploaded.",
    }, null, 2));
    return;
  }

  if (!options.auto) {
    console.log("Pass --plan (safe preview) or --auto [--publish].");
    return;
  }

  // 1. Fresh 4K clips.
  await mkdir(LIB_DIR, { recursive: true });
  const libSources = await readJson(LIB_SOURCES, { schemaVersion: 1, clips: [] });
  libSources.clips ??= [];
  const discovered = await discoverClips({ skipIds, need: Math.min(20, options.clips + 6) });
  if (discovered.length < 8) throw new Error(`Only ${discovered.length} new 4K clips found. Need at least 8.`);
  const downloaded = [];
  for (const clip of discovered) {
    if (downloaded.length >= options.clips) break;
    const file = path.join(LIB_DIR, `Mixkit-${clip.id}-4k.mp4`);
    try {
      if (!(await exists(file))) {
        console.log(`  downloading ${clip.id} (${(clip.bytes / 1048576).toFixed(0)} MB) ...`);
        await downloadFile(clip.videoUrl, file);
      }
      const info = await probe(file);
      if (!info || info.width < 3840 || info.height < 2160) throw new Error(`not 4K (${info?.width}x${info?.height})`);
      const record = {
        file: path.relative(ROOT, file).replaceAll("\\", "/"),
        mixkitId: String(clip.id),
        title: clip.title,
        description: "",
        topic: clip.cat,
        sourcePage: clip.page,
        author: "Mixkit",
        license: "Mixkit Stock Video Free License",
        licenseUrl: "https://mixkit.co/license/#videoFree",
        width: info.width,
        height: info.height,
        durationSeconds: Math.round(info.duration * 10) / 10,
        bytes: (await stat(file)).size,
        downloadedAt: new Date().toISOString(),
      };
      libSources.clips = libSources.clips.filter((c) => String(c.mixkitId) !== String(clip.id));
      libSources.clips.push(record);
      downloaded.push({ ...record, absPath: file });
      console.log(`  kept Mixkit-${clip.id} ${info.width}x${info.height} ${info.duration.toFixed(1)}s - ${clip.title}`);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`  skip ${clip.id}: ${String(error.message).slice(0, 90)}`);
    }
  }
  await writeFile(LIB_SOURCES, `${JSON.stringify(libSources, null, 2)}\n`, "utf8");
  if (downloaded.length < 8) throw new Error(`Only ${downloaded.length} new 4K clips downloaded. Stop for this run.`);

  // 2. Shot list.
  const shots = [];
  const motion = ["pan_right", "pan_left"];
  for (const clip of downloaded) {
    const at = 0.5;
    const out = Math.min(MAX_SHOT, (clip.durationSeconds - at - 0.35) / SPEED);
    if (out < MIN_SHOT) {
      console.log(`  skip short clip ${clip.mixkitId} (${clip.durationSeconds.toFixed(1)}s)`);
      continue;
    }
    shots.push({
      clip: path.basename(clip.file),
      title: clip.title,
      at,
      duration: Math.round(out * 10) / 10,
      speed: SPEED,
      motion: motion[shots.length % motion.length],
    });
  }
  const transition = 1;
  const totalSeconds = Math.round((shots.reduce((sum, s) => sum + s.duration, 0) - transition * (shots.length - 1)) * 10) / 10;
  const slug = nextSlug(registry, options.slug);
  const plan = freshMarketingPlan(await readJson(MARKETING_PLAN_FILE, null));
  const packaging = buildPackaging({ slug, shots, filmNumber: registry.films.length + 1, plan });
  if (plan) console.log(`Marketing plan ${plan.date} applied: ${(plan.tagsToAdd ?? []).join(", ") || "no extra tags"}`);

  // 3. Music + ambience.
  let music = null;
  for (const candidate of musicCandidates) {
    try {
      await downloadMusic(candidate);
      music = candidate;
      break;
    } catch (error) {
      console.log(`  music ${candidate.trackId} failed: ${String(error.message).slice(0, 90)}`);
    }
  }
  if (!music) throw new Error("Could not download any unused music track.");
  const ambience = await fetchAmbience(registry, 2);
  if (!ambience.length) console.log("  warning: no new ambience fetched; the film uses music only.");

  const brief = {
    schemaVersion: 1,
    ...packaging,
    music: { trackIds: [music.trackId], volume: 0.6 },
    ambience: { clips: ambience.map((a) => path.basename(a.file)), volume: 0.1 },
    sfx: { swell: "assets/sfx/finance/whoosh.wav", volume: 0.015 },
    grade: { useLut: false, lut: "assets/lut/nature-punch.cube", contrast: 1.09, saturation: 1.26, gamma: 0.98 },
    sourceDir: "assets/footage/nature-4k",
    shots,
  };
  await mkdir(CONFIG_DIR, { recursive: true });
  const briefFile = path.join(CONFIG_DIR, `${slug}.json`);
  await writeFile(briefFile, `${JSON.stringify(brief, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ slug, title: brief.uploadTitle, shots: shots.length, totalSeconds, minutes: Math.round((totalSeconds / 60) * 10) / 10, music: `${music.title} (${music.trackId})`, ambience: ambience.map((a) => a.id), brief: path.relative(ROOT, briefFile).replaceAll("\\", "/") }, null, 2));

  // 4. Render.
  console.log("Rendering 4K film ...");
  const rendered = await run(process.execPath, ["deploy/premium-film.mjs", "--brief", briefFile, "--work", options.work]);
  if (rendered.code !== 0) throw new Error("Render failed.");
  const outDir = path.join(ROOT, "exports", "nature-4k", slug);
  const provenance = await readJson(path.join(outDir, "provenance.json"), null);
  if (!provenance?.output?.exists) throw new Error("Render finished without a final MP4.");

  const used = {
    clips: shots.map((s) => ({
      kind: "mixkit",
      id: (provenance.shots.find((p) => path.basename(p.file) === s.clip)?.file.match(/Mixkit-(\d+)-4k/) ?? [])[1] ?? s.clip,
      usedIn: slug,
    })),
    music: { trackId: music.trackId, title: music.title, usedIn: slug },
    sfx: ambience.map((a) => ({ id: a.id, usedIn: slug })),
  };

  // 5. Publish (gated).
  const liveGate = env.NATURE_LIVE === "true";
  let report = null;
  let published = false;
  if (options.publish && liveGate) {
    const thumbs = provenance.thumbnails ?? [];
    const thumbArg = thumbs[0]?.file ? ["--thumb", path.join(ROOT, thumbs[0].file)] : [];
    const publishedRun = await run(process.execPath, ["deploy/publish-premium.mjs", "--slug", slug, ...thumbArg, "--live"], { env: { ...env, NATURE_LIVE: "true" } });
    if (publishedRun.code !== 0) throw new Error("Upload failed. The registry was not changed, so these scenes can be retried.");
    report = await readJson(path.join(outDir, "publish-report.json"), null);
    published = true;
  } else {
    console.log(`Publishing skipped (--publish ${options.publish ? "given" : "missing"}, NATURE_LIVE=${liveGate}).`);
  }

  if (published) {
    // Only a finished upload claims the scenes, so a failed run never burns new clips.
    for (const clip of used.clips) {
      if (!registry.usedClips.some((c) => String(c.id) === String(clip.id))) registry.usedClips.push(clip);
    }
    registry.usedMusic.push(used.music);
    for (const sfx of used.sfx) registry.usedSfx.push(sfx);
    registry.films.push({
      slug,
      title: brief.uploadTitle,
      videoId: report?.videoId ?? null,
      url: report?.url ?? null,
      publishedAt: report?.publishedAt ?? new Date().toISOString(),
      durationSeconds: provenance.durationSeconds,
      music: music.trackId,
    });
    registry.updatedAt = new Date().toISOString();
    await writeFile(REGISTRY_FILE, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  }
  await mkdir(path.join(ROOT, "exports", "cloud-film"), { recursive: true });
  await writeFile(path.join(ROOT, "exports", "cloud-film", `${slug}.report.json`), `${JSON.stringify({ slug, published, report, used, music: music.trackId, shots: shots.length, totalSeconds, provenance: provenance.output }, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ done: true, slug, published, url: report?.url ?? null, registryUpdated: published }, null, 2));
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
