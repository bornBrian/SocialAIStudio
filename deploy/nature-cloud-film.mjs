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
import { execFileSync, spawn } from "node:child_process";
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
const SPEED = 0.45;
const MAX_SHOT = 60;
const MIN_SHOT = 8;
const MAX_CLIP_MB = 450;
const MAX_CLIPS_PER_FILM = 80;
const COUNTRY_DIR = path.join(ROOT, "assets", "footage", "nature-country");
const COUNTRY_SOURCES = path.join(COUNTRY_DIR, "sources.json");
const PEXELS_WEB_KEY = "H2jk9uKnhRmL6WPwh89zBezWvr";

// Animals and birds: the leaders in this niche show clean, sharp wildlife focus.
const WILDLIFE_RE = /eagle|bird|bear|deer|fox|wolf|moose|elk|ibex|puffin|whale|seal|otter|lynx|reindeer|goat|marmot|kea|parrot|animal|wildlife|stag|swan|duck|fish/i;
// One country per film. The next country is the one with the fewest films so far.
// Bird, animal and landmark searches come first so each film shows real places
// (not only generic aerial stock) and has clear wildlife shots for thumbnails.
const COUNTRY_THEMES = [
  {
    key: "norway", name: "Norway",
    queries: ["norway wildlife", "norway eagle", "norway reindeer", "norway fjord", "lofoten norway", "geiranger", "trolltunga", "norway waterfall", "norway aerial", "norway mountain road", "norway coast", "senja norway", "reine lofoten"],
    labels: [[/fjord/i, "Fjords"], [/lofoten/i, "Lofoten"], [/waterfall|falls/i, "Waterfalls"], [/aurora|northern lights/i, "Northern Lights"], [/snow|winter|ice/i, "Snow"], [/coast|sea|ocean|beach|shore/i, "Coast"], [/mountain|peak|alps|cliff/i, "Mountains"], [/lake/i, "Lakes"], [/road|bridge|drive/i, "Scenic Roads"], [/forest|tree|wood/i, "Forests"], [/sunset|sunrise|sun light|golden/i, "Sunsets"], [/valley|meadow|green/i, "Valleys"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "switzerland", name: "Switzerland",
    queries: ["swiss wildlife", "swiss ibex", "swiss alpine birds", "switzerland alps", "swiss mountain lake", "lauterbrunnen", "zermatt matterhorn", "grindelwald", "interlaken", "swiss waterfall", "switzerland aerial", "swiss valley", "lake lucerne"],
    labels: [[/waterfall|falls/i, "Waterfalls"], [/matterhorn|peak|summit/i, "Alpine Peaks"], [/alps|mountain/i, "Alps"], [/lake/i, "Lakes"], [/village|chalet|cabin|church|town/i, "Alpine Villages"], [/valley|meadow/i, "Valleys"], [/train|rail|bridge/i, "Scenic Trains"], [/snow|winter|ice|glacier/i, "Snow"], [/forest|tree|wood/i, "Forests"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "iceland", name: "Iceland",
    queries: ["iceland puffin", "iceland seal", "iceland wildlife", "iceland waterfall", "iceland aerial", "iceland black sand beach", "iceland glacier", "iceland volcano", "iceland northern lights", "iceland coast", "iceland mountain", "iceland road"],
    labels: [[/waterfall|falls/i, "Waterfalls"], [/glacier|ice cave|iceberg/i, "Glaciers"], [/volcano|lava|crater/i, "Volcanoes"], [/aurora|northern lights/i, "Northern Lights"], [/black sand|beach|coast|shore/i, "Black Beaches"], [/mountain|peak|cliff/i, "Mountains"], [/river|canyon|fissure/i, "Canyons"], [/snow|winter/i, "Snow"], [/road|bridge/i, "Scenic Roads"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "new-zealand", name: "New Zealand",
    queries: ["new zealand wildlife", "new zealand kea bird", "new zealand seal", "new zealand landscape", "milford sound", "queenstown new zealand", "new zealand waterfall", "new zealand aerial", "mount cook", "new zealand coast", "fiordland", "wanaka"],
    labels: [[/fjord|fiord|milford|sound/i, "Fiords"], [/waterfall|falls/i, "Waterfalls"], [/mountain|peak|alps|mount cook/i, "Mountains"], [/lake/i, "Lakes"], [/beach|coast|shore/i, "Coast"], [/valley|meadow|hill/i, "Valleys"], [/forest|tree|wood/i, "Forests"], [/snow|winter/i, "Snow"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "scotland", name: "Scotland",
    queries: ["scotland red deer", "scotland eagle", "scotland wildlife", "scottish highlands", "isle of skye", "scotland waterfall", "scotland loch", "scotland aerial", "glenfinnan", "scotland coast", "scotland mountains"],
    labels: [[/highland|glen|moor/i, "Highlands"], [/waterfall|falls/i, "Waterfalls"], [/loch|lake/i, "Lochs"], [/castle|bridge|viaduct/i, "Castles"], [/mountain|peak|cliff|ben/i, "Mountains"], [/coast|sea|beach|shore/i, "Coast"], [/forest|tree|wood/i, "Forests"], [/mist|fog|cloud/i, "Mist"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "austria", name: "Austria",
    queries: ["austria alpine ibex", "austria deer", "austria wildlife", "austrian alps", "hallstatt", "austria mountain lake", "tyrol austria", "austria waterfall", "austria aerial", "austria valley", "salzburg alps"],
    labels: [[/waterfall|falls/i, "Waterfalls"], [/alps|mountain|peak/i, "Alps"], [/lake/i, "Lakes"], [/village|chalet|cabin|church|town/i, "Alpine Villages"], [/valley|meadow/i, "Valleys"], [/forest|tree|wood/i, "Forests"], [/snow|winter|glacier/i, "Snow"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "italy", name: "Italy",
    queries: ["italy wildlife", "dolomites wildlife", "italy birds", "dolomites italy", "lake como", "italian alps", "tuscany landscape", "amalfi coast", "italy waterfall", "dolomites aerial"],
    labels: [[/dolomite|peak|mountain|alps/i, "Dolomites"], [/lake|como/i, "Lakes"], [/coast|sea|beach|amalfi|shore/i, "Coast"], [/tuscany|hill|valley|field|cypress/i, "Tuscany"], [/waterfall|falls/i, "Waterfalls"], [/village|town|church/i, "Villages"], [/forest|tree|wood/i, "Forests"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "canada", name: "Canada",
    queries: ["canada wildlife", "canada bear", "canada eagle", "banff elk", "banff national park", "canadian rockies", "moraine lake", "lake louise", "canada waterfall", "canada aerial forest", "niagara falls", "canada lake"],
    labels: [[/waterfall|falls|niagara/i, "Waterfalls"], [/rockies|mountain|peak/i, "Rocky Mountains"], [/lake|moraine|louise/i, "Lakes"], [/forest|tree|wood/i, "Forests"], [/river|creek/i, "Rivers"], [/snow|winter|glacier/i, "Snow"], [/coast|sea|shore/i, "Coast"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
  {
    key: "japan", name: "Japan",
    queries: ["japan deer nara", "japan snow monkey", "japan wildlife", "mount fuji", "japan nature", "japan forest", "japan waterfall", "japan autumn", "japan alps", "okinawa beach", "japan lake"],
    labels: [[/fuji/i, "Mount Fuji"], [/autumn|maple|leaf|leaves/i, "Autumn Leaves"], [/waterfall|falls/i, "Waterfalls"], [/forest|bamboo|tree|wood/i, "Forests"], [/mountain|peak|alps/i, "Mountains"], [/lake/i, "Lakes"], [/beach|coast|sea|shore/i, "Coast"], [/village|temple|shrine|pagoda/i, "Villages"], [/snow|winter/i, "Snow"], [/sunset|sunrise|golden/i, "Sunsets"], [WILDLIFE_RE, "Wildlife"]],
  },
];
// Night rain film for the rain live (22:00-09:00 UTC = night in the US, Canada and the UK).
// Every clip must show rain or a wet night scene, so the rain sound always matches the picture.
const RAIN_THEME = {
  key: "rain", name: "Rain",
  queries: [
    "rain on window", "rain window night", "rainy night", "rain drops window", "rain on leaves",
    "rain forest", "rainfall night", "rain on lake", "rain river", "rain puddle", "rain tent",
    "thunderstorm night", "rain on roof", "rainy autumn forest", "rain dark forest", "rain mountain mist",
  ],
  block: /people|person|woman|man\b|girl|boy|family|car\b|truck|train|food|coffee|kitchen|office|mall|shop|text\b|logo/i,
  labels: [
    [/window|glass/i, "Rain on Window"],
    [/night|dark|dusk|moon|lamp/i, "Night Rain"],
    [/forest|tree|wood|leaf|leaves|autumn/i, "Rainy Forest"],
    [/lake|pond|river|stream|water|puddle/i, "Rain on Water"],
    [/drop|droplet|puddle|splash|roof/i, "Raindrops"],
    [/storm|thunder|cloud|lightning/i, "Thunderstorm"],
    [/mountain|mist|fog|hill/i, "Misty Hills"],
  ],
};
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
  const options = { plan: false, auto: false, publish: false, clips: 12, minutes: 24, minutesGiven: false, slug: null, theme: "country", work: path.join("tmp", "premium") };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--plan") options.plan = true;
    else if (key === "--auto") options.auto = true;
    else if (key === "--publish") options.publish = true;
    else if (key === "--theme") options.theme = String(argv[++i] ?? "country").toLowerCase();
    else if (key === "--clips") options.clips = Math.max(5, Math.min(20, Number(argv[++i]) || 12));
    else if (key === "--minutes") { options.minutesGiven = true; options.minutes = Math.max(5, Math.min(40, Number(argv[++i]) || 24)); }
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

function run(command, args, { cwd = ROOT, env = process.env, quiet = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: quiet ? "ignore" : "inherit" });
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

/** Calm score: soft ambient first, loud or tense tracks later. */
function calmScore(track) {
  const text = `${track.title ?? ""} ${track.genre ?? ""} ${(track.moods ?? []).join(" ")} ${track.description ?? ""} ${track.feel ?? ""}`.toLowerCase();
  let score = 0;
  if (/ambient|meditation|chillout|calm|atmospheric|relax|sleep|dream|soft|gentle|peace|slow/.test(text)) score += 2;
  if (/dramatic|tense|epic|action|upbeat|rock|energetic|battle|horror/.test(text)) score -= 2;
  return score;
}

function pickMusic(registry, catalogue) {
  const used = new Set(registry.usedMusic.map((m) => m.trackId));
  const tracks = (catalogue.tracks ?? []).filter((t) => t.trackId && t.downloadUrl && !used.has(t.trackId));
  if (!tracks.length) return [];
  const ordered = [];
  for (const id of CALM_MUSIC) {
    const t = tracks.find((x) => x.trackId === id);
    if (t) ordered.push(t);
  }
  const rest = tracks
    .filter((t) => !ordered.includes(t))
    .sort((a, b) => calmScore(b) - calmScore(a) || (Number(b.durationSeconds) || 0) - (Number(a.durationSeconds) || 0));
  return [...ordered, ...rest];
}

/**
 * Gentle ambience topic for ONE scene, from its own title only.
 * Word boundaries matter: "Moraine" must never match "rain".
 * Only smooth water sounds are used: light rain, slow river/lake water, soft sea.
 * Loud waterfall torrents and dry land scenes get no extra layer (music only).
 */
function ambienceTopicFor(title) {
  const t = String(title ?? "");
  if (/\brain(?:fall|y|ing|s)?\b|\bdrizzle\b|\bdownpour\b|\brainstorm\b/i.test(t)) return "rain";
  if (/waterfall|\bfalls\b|cascade|\briver\b|\bstream\b|\bcreek\b|\bbrook\b|\blake\b|\bpond\b|\blagoon\b/i.test(t)) return "river";
  if (/\bocean\b|\bsea\b|\bwaves?\b|\bsurf\b|\bbeach\b|\bcoast\b|\bshore\b/i.test(t)) return "ocean";
  return null;
}

/** Ambience plan for the whole film: one file per topic, used only under its own scenes. */
function ambiencePlanFor(shots) {
  const byTopic = new Map();
  shots.forEach((shot, index) => {
    const topic = ambienceTopicFor(shot.title);
    if (!topic) return;
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(index + 1);
  });
  return byTopic;
}

function pickAmbience(registry, topics = SFX_TOPICS) {
  const used = new Set(registry.usedSfx.map((s) => s.id));
  return { used, topics };
}

async function downloadMusic(track) {
  const dest = path.resolve(ROOT, track.localPath);
  if ((await exists(dest)) && track.sha256) {
    const hash = createHash("sha256").update(await readFile(dest)).digest("hex");
    if (hash === track.sha256) return { file: dest, cached: true };
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      // Slow free music hosts can need a few minutes for one track.
      await downloadFile(track.downloadUrl, dest, 300_000);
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

/** Fetch fresh Mixkit ambience previews (Sound Effects Free License) for the given topics only. */
async function fetchAmbience(registry, wanted, log = console.log, topics = SFX_TOPICS) {
  const used = pickAmbience(registry, topics).used;
  const picked = [];
  const sfxSources = await readJson(SFX_SOURCES, { schemaVersion: 1, clips: [] });
  sfxSources.clips ??= [];
  const perTopic = wanted;
  for (const topic of topics) {
    let topicCount = 0;
    let html = "";
    try {
      html = (await fetchText(`https://mixkit.co/free-sound-effects/${encodeURIComponent(topic)}/`)).text;
    } catch {
      continue;
    }
    // Mixkit prints the preview URL first, then the item id in the same tag.
    // Split on the preview URL so the saved file and the used id always match.
    const blocks = html.split(/data-audio-player-preview-url-value="/).slice(1);
    for (const block of blocks) {
      if (topicCount >= perTopic) break;
      const preview = block.match(/^([^"]+)/)?.[1];
      const id = block.match(/data-audio-player-item-id-value="(\d+)"/)?.[1];
      if (!id || !preview || !/^https:\/\/assets\.mixkit\.co\//.test(preview)) continue;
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
        topicCount += 1;
        log(`  ambience ${sfxId} (${topic}) ${(bytes.length / 1024).toFixed(0)} KB`);
      } catch {
        await unlink(file).catch(() => {});
      }
    }
  }
  if (picked.length) await writeFile(SFX_SOURCES, `${JSON.stringify(sfxSources, null, 2)}\n`, "utf8");
  return picked;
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

function nextSlug(registry, requested, countryKey = null) {
  if (requested) return requested;
  let max = 0;
  for (const film of registry.films) {
    const match = String(film.slug ?? "").match(/nature-4k-vol-(\d+)/);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `nature-4k-vol-${max + 1}${countryKey ? `-${countryKey}` : ""}`;
}

const pexelsNotes = { count: 0 };
function notePexels(message) {
  if (pexelsNotes.count < 4) console.log(`  Pexels note: ${String(message).slice(0, 180)}`);
  pexelsNotes.count += 1;
}

/** GET JSON with Node fetch, then curl as a fallback (some hosts reset Node fetch). */
async function pexelsFetchJson(url, headers) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(25_000) });
    if (res.ok) return await res.json();
    notePexels(`HTTP ${res.status} ${url.slice(0, 70)}`);
  } catch (error) {
    notePexels(`fetch ${String(error?.message ?? error).slice(0, 90)}`);
  }
  try {
    const args = ["-sS", "-m", "25", "-A", UA, "-H", "Accept: application/json"];
    for (const [name, value] of Object.entries(headers)) args.push("-H", `${name}: ${value}`);
    const text = execFileSync("curl", [...args, url], { encoding: "utf8", maxBuffer: 30e6, timeout: 30_000 });
    return JSON.parse(text);
  } catch (error) {
    notePexels(`curl ${String(error?.message ?? error).slice(0, 90)}`);
    return null;
  }
}

/** Pexels search: public web API first, then the official API with PEXELS_API_KEY. */
async function pexelsSearch(query, page) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const json = await pexelsFetchJson(`https://www.pexels.com/en-us/api/v3/search/videos?query=${encodeURIComponent(query)}&orientation=landscape&size=medium&per_page=24&page=${page}`, { "Secret-Key": PEXELS_WEB_KEY });
    if (Array.isArray(json?.data)) return json.data;
    await sleep(500);
  }
  const key = String(process.env.PEXELS_API_KEY ?? "").trim();
  if (key) {
    const json = await pexelsFetchJson(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=landscape&size=medium&per_page=24&page=${page}`, { Authorization: key });
    const videos = Array.isArray(json?.videos) ? json.videos : [];
    return videos.map((v) => {
      const tail = String(v.url ?? "").split("/").filter(Boolean).pop() ?? `video-${v.id}`;
      const slug = tail.replace(/-?\d+$/, "") || "video";
      return {
        id: v.id,
        attributes: {
          id: v.id,
          duration: v.duration,
          title: slug.replace(/-/g, " "),
          slug,
          user: { first_name: v.user?.name ?? "", last_name: "" },
          video: { video_files: v.video_files ?? [] },
        },
      };
    });
  }
  return [];
}

function pexelsUhdFile(attributes) {
  const files = attributes?.video?.video_files ?? attributes?.video_files ?? attributes?.video?.files ?? [];
  const uhd = files.filter((f) => (f.file_type || "video/mp4").includes("mp4") && f.link && Number(f.width) > Number(f.height) && Number(f.width) >= 3840 && Number(f.height) >= 2160);
  return uhd.sort((a, b) => Number(a.width) - Number(b.width) || Number(a.height) - Number(b.height))[0] ?? null;
}

/** Slow-shot seconds that one source clip gives us. */
function shotSecondsFor(duration) {
  const out = Math.min(MAX_SHOT, (Number(duration) - 0.4 - 0.35) / SPEED);
  return out >= MIN_SHOT ? Math.round(out * 10) / 10 : 0;
}

/** Find fresh real 4K Pexels clips for one country; mix queries so places vary. */
async function discoverCountryClips({ theme, skipIds, targetSeconds, log = console.log }) {
  const perQuery = [];
  for (const query of theme.queries) {
    const list = [];
    for (let page = 1; page <= 3; page += 1) {
      const items = await pexelsSearch(query, page);
      if (!items.length) break;
      let fresh = 0;
      for (const item of items) {
        const a = item.attributes ?? item;
        const id = String(a.id ?? item.id ?? "");
        if (!id || skipIds.has(id) || list.some((c) => c.id === id)) continue;
        const file = pexelsUhdFile(a);
        if (!file) continue;
        const duration = Number(a.duration) || 0;
        if (duration < MIN_SHOT * SPEED + 1) continue;
        if (duration > 180) continue;
        // Keep the search phrase in the title when Pexels gives none, so scene
        // labels (and the rain-only fence) use the real subject of the clip.
        const title = String(a.title || a.description || `${query} clip ${id}`).replace(/\s+/g, " ").trim().slice(0, 110);
        if ((theme.block ?? OFF_TOPIC).test(title)) continue;
        if (!shotSecondsFor(duration)) continue;
        const user = a.user ?? {};
        list.push({
          id, query, title, duration,
          downloadUrl: file.link, width: Number(file.width), height: Number(file.height),
          sourcePage: `https://www.pexels.com/video/${a.slug ?? "video"}-${id}/`,
          author: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Pexels creator",
        });
        fresh += 1;
      }
      if (!fresh) break;
      await sleep(350);
    }
    perQuery.push(list);
    log(`  ${theme.name}: "${query}" -> ${list.length} new 4K clips`);
  }
  // Round-robin across queries so the film mixes places, not one search result.
  const picked = [];
  const seen = new Set();
  let added = true;
  while (added && picked.length < MAX_CLIPS_PER_FILM) {
    added = false;
    for (const list of perQuery) {
      const next = list.find((c) => !seen.has(c.id));
      if (!next) continue;
      seen.add(next.id);
      picked.push(next);
      added = true;
      if (picked.length >= MAX_CLIPS_PER_FILM) break;
    }
  }
  // Cut the list once the plan covers the target minutes.
  let planned = 0;
  const chosen = [];
  for (const clip of picked) {
    chosen.push(clip);
    planned += shotSecondsFor(clip.duration);
    if (planned - (chosen.length - 1) >= targetSeconds + 45) break;
  }
  return { clips: chosen, potentialSeconds: Math.round((planned - Math.max(0, chosen.length - 1)) * 10) / 10 };
}

async function downloadClip(clip, file) {
  const result = await run("curl", ["-sS", "-L", "--fail", "--max-time", "1800", "--max-filesize", String(MAX_CLIP_MB * 1024 * 1024), "-A", UA, "-o", file, clip.downloadUrl], { quiet: true });
  if (result.code !== 0) throw new Error(`curl failed (${String(result.error ?? "network").slice(0, 60)})`);
}

/** Place and scene words that really occur in today's clip titles. */
function countryLabels(shots, theme) {
  const counts = [];
  for (const [pattern, label] of theme.labels) {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let hits = 0;
    for (const shot of shots) hits += (String(shot.title ?? "").match(re) ?? []).length;
    if (hits > 0 && !counts.some((c) => c.label === label)) counts.push({ label, hits });
  }
  counts.sort((a, b) => b.hits - a.hits);
  const labels = counts.map((c) => c.label);
  for (const fallback of ["Landscapes", "Scenery", "Nature"]) {
    if (labels.length >= 3) break;
    if (!labels.includes(fallback)) labels.push(fallback);
  }
  return labels;
}

function hookPair(plan, filmNumber) {
  const usable = (plan?.hooks ?? []).filter((h) => h.usable && h.label).map((h) => h.label);
  const hooks = usable.length ? usable : ["Deep Sleep", "Stress Relief", "Study & Focus"];
  return { hook: hooks[filmNumber % hooks.length], second: hooks[(filmNumber + 1) % hooks.length] };
}

function buildCountryTitle({ theme, labels, plan, filmNumber, existingTitles = [] }) {
  const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const { hook, second } = hookPair(plan, filmNumber);
  const [p1, p2, p3] = labels;
  const three = p3 ? `${p1}, ${p2} & ${p3}` : `${p1} & ${p2}`;
  const searched = titleCase(String(plan?.titlePlan?.searchPhrase ?? "nature relaxation films"));
  const c = theme.name;
  const candidates = [
    `${c} 4K • ${three} | ${hook} Nature Film (No Talking)`,
    `${hook} ${c} 4K — ${p1} & ${p2} | ${searched} (No Talking)`,
    `${c} in 4K | ${three} — ${hook} Scenery (No Talking)`,
    `${p1} & ${p2} in 4K • ${c} | ${hook} & ${second} (No Talking)`,
    `${c} 4K Nature Film — ${three} | ${hook} Scenery (No Talking)`,
  ];
  const taken = new Set(existingTitles.map((t) => String(t ?? "").slice(0, 100)));
  for (let i = 0; i < candidates.length * 2; i += 1) {
    const pick = candidates[(filmNumber + i) % candidates.length];
    if (pick.length > 100 || taken.has(pick)) continue;
    return pick;
  }
  return `${c} 4K | ${trimWords(three, 28)} (No Talking)`.slice(0, 100);
}

/** Country packaging: honest country title, country thumbnail, country description. */
function buildCountryPackaging({ slug, shots, theme, filmNumber, plan = null, totalSeconds = 0, existingTitles = [] }) {
  const labels = countryLabels(shots, theme);
  const [p1, p2, p3] = labels;
  const { hook, second } = hookPair(plan, filmNumber);
  const uploadTitle = buildCountryTitle({ theme, labels, plan, filmNumber, existingTitles });
  const titles = [...new Set(shots.map((s) => s.title))];
  const sceneList = titles.slice(0, 45).map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join(", ");
  const minutes = Math.max(1, Math.round(totalSeconds / 60));
  const trendTags = Array.isArray(plan?.tagsToAdd) ? plan.tagsToAdd.map(String).filter(Boolean).slice(0, 2) : [];
  const trendHashtags = Array.isArray(plan?.hashtagsToAdd) ? plan.hashtagsToAdd.map(String).filter((h) => /^#[a-z0-9]+$/i.test(h)).slice(0, 2) : [];
  const descLine = typeof plan?.descriptionLine === "string" && plan.descriptionLine.trim() ? plan.descriptionLine.trim() : "";
  const placeList = [p1, p2, p3].filter(Boolean).join(", ");
  // Structured sections and an honest tag list, like the leading channels in
  // this niche use. Only true claims: the film is real 4K UHD SDR, not 8K or HDR.
  const wildlifeSeen = shots.some((s) => WILDLIFE_RE.test(s.title));
  const bestFor = [
    "Relaxation and stress relief",
    "Deep focus, work and study",
    "Meditation and mindfulness",
    "Quiet evenings and background ambience",
    "4K TV, OLED and QLED screen tests",
  ];
  const highlights = [
    `Scenic 4K views of ${placeList}`,
    wildlifeSeen ? "Wildlife and birds in their natural home" : "Waterfalls, mountains, forests and coastline",
    "Slow, smooth camera motion with vivid colour",
    `${minutes} minutes of calm with no talking and no ads`,
  ];
  const viewingTips = [
    "Watch on a 4K TV, OLED, QLED or a high-resolution screen to see the full detail",
    "Select 2160p in the YouTube quality menu for true 4K UHD",
    "Use fullscreen and headphones for the ambient score",
  ];
  const description = [
    `${hook} in ${theme.name}: calm 4K scenes of ${placeList} with a soft ambient score. No talking, no distractions.`,
    `A ${minutes}-minute ${theme.name} nature film for 4K TVs, OLED screens and quiet evenings. This volume shows ${sceneList}. Slow, smooth camera motion and vivid colour.`,
    ...(descLine ? [descLine] : []),
    "What you will see:",
    ...highlights.map((h) => `• ${h}`),
    "",
    "Best for:",
    ...bestFor.map((h) => `• ${h}`),
    "",
    "Viewing tips:",
    ...viewingTips.map((h) => `• ${h}`),
    "",
    "Presented in real 4K UHD (3840x2160), 24 fps, SDR. Every scene is licensed stock footage edited, colour graded and scored for Drift Into Nature. Footage is stock, not filmed on location. Credits and licences are below.",
    "If you enjoy this film, subscribe for more 4K nature films: https://www.youtube.com/@Into_Nature12",
  ].join("\n");
  // Thumbnail picks: epic wide scenery first (lake, peak, waterfall, sunset, coast).
  // Close-up animals make weak thumbnails next to the reference channels, so they come last.
  const epic = /lake|loch|fjord|fiord|mountain|peak|alps|cliff|rockies|waterfall|falls\b|sunset|sunrise|aurora|glacier|volcano|coast|shore|valley|river|snow ?capped|panoram/i;
  const scenic = [];
  const wildlife = [];
  shots.forEach((s, i) => {
    const t = s.title ?? "";
    if (epic.test(t) && !/close[- ]?up|lying|resting|perched/i.test(t)) scenic.push(i + 1);
    else if (WILDLIFE_RE.test(t)) wildlife.push(i + 1);
  });
  const rawPicks = [scenic[0], scenic[Math.floor(scenic.length / 2)], scenic[scenic.length - 1], wildlife[0], 1, 3];
  const picks = [...new Set(rawPicks.filter((v) => Number.isInteger(v) && v >= 1 && v <= shots.length))].slice(0, 3);
  if (!picks.length) picks.push(1);
  const style = "bold";
  const headline = theme.name.toUpperCase();
  const subline = "";
  const country = theme.name.toLowerCase();
  const tags = [
    `${country} 4k`, `${country} 4k video`, `${country} 4k ultra hd`, `${country} nature`, `${country} nature film`,
    `${country} relaxation`, `${country} travel`, `${country} drone`,
    ...labels.map((l) => `${l.toLowerCase()} 4k`),
    "4k nature film", "4k video", "4k video ultra hd", "4k uhd",
    "4k oled test", "4k tv screen test", "oled screen test", "nature relaxation", "relaxing nature 4k",
    "nature sounds", "calm nature sounds", "nature ambience", "relaxing music", "ambient music",
    "sleep sounds", "deep sleep nature", "study background", "work background", "stress relief",
    "no talking", "cinematic nature", "scenic relaxation", "drift into nature",
    `${hook.toLowerCase()} nature`, `${hook.toLowerCase()} 4k`,
    ...trendTags,
  ];
  const hashtags = ["#4k", `#${theme.key.replace(/-/g, "")}`, "#naturefilm", "#relaxing", "#ultrahd", ...trendHashtags];
  return {
    slug,
    chapter: filmNumber,
    channel: { slug: "into-nature", handle: "@Into_Nature12", name: "Drift Into Nature" },
    channelName: "DRIFT INTO NATURE",
    headline: "DRIFT INTO NATURE",
    tagline: `${theme.name.toUpperCase()} 4K — ULTRA HD RELAXING FILM`,
    uploadTitle,
    headline2: "4K ULTRA HD",
    description,
    bestFor,
    highlights,
    viewingTips,
    tags: tags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 40),
    hashtags: hashtags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 6),
    marketing: plan ? { planDate: plan.date ?? null, trendKeywords: plan.trendKeywords ?? [], titlePlan: plan.titlePlan ?? null, hook, secondHook: second } : null,
    categoryId: "15",
    transition: { type: "fade", seconds: 1 },
    openingTitle: { line1: "DRIFT INTO NATURE", line2: `${theme.name.toUpperCase()} IN 4K ULTRA HD`, seconds: 5 },
    slowmo: { mode: "blend" },
    thumbnail: { headline, subline: "", tag: "4K", style: "bold", mood: "vivid", picks },
    output: { width: 3840, height: 2160, fps: 24, videoBitrate: "18M", groupSize: 8 },
    preferClips: [],
  };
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
  const bestFor = [
    "Relaxation and stress relief",
    "Deep focus, work and study",
    "Meditation and mindfulness",
    "Quiet evenings and background ambience",
    "4K TV, OLED and QLED screen tests",
  ];
  const highlights = [
    `Calm 4K views of ${keywords.length ? keywords.join(", ").toLowerCase() : "nature"}`,
    "Wildlife and birds in their natural home",
    "Slow, smooth camera motion with vivid colour",
    "Calm nature scenes with no talking and no ads",
  ];
  const viewingTips = [
    "Watch on a 4K TV, OLED, QLED or a high-resolution screen to see the full detail",
    "Select 2160p in the YouTube quality menu for true 4K UHD",
    "Use fullscreen and headphones for the ambient score",
  ];
  const description = [
    `${hook}${secondHook ? ` and ${secondHook.toLowerCase()}` : ""}: calm 4K nature scenes with a soft ambient score. No talking, no distractions.`,
    `Calm 4K nature film for 4K TVs, OLED screens and quiet evenings. This volume shows ${sceneList}. Slow, smooth camera motion with vivid colour.`,
    ...(descLine ? [descLine] : []),
    "What you will see:",
    ...highlights.map((h) => `• ${h}`),
    "",
    "Best for:",
    ...bestFor.map((h) => `• ${h}`),
    "",
    "Viewing tips:",
    ...viewingTips.map((h) => `• ${h}`),
    "",
    "Presented in real 4K UHD (3840x2160), 30 fps, SDR. Every scene is licensed stock footage edited, colour graded and scored for Drift Into Nature. Footage is stock, not filmed on location. Credits and licences are below.",
    "If you enjoy this film, subscribe for more 4K nature films: https://www.youtube.com/@Into_Nature12",
  ].join("\n");
  const picks = [1, Math.min(3, shots.length), Math.min(5, shots.length)].filter((v, i, a) => a.indexOf(v) === i);
  const tags = [
    "4k nature film", "4k uhd", "4k video", "4k video ultra hd", "nature film", "relaxing nature 4k", "nature relaxation",
    "calm nature film", "4k oled test", "4k tv screen test", "oled screen test", "drift into nature",
    "nature sounds", "calm nature sounds", "nature ambience", "relaxing music", "ambient music",
    "sleep sounds", "deep sleep nature", "study background", "work background", "stress relief",
    "no talking", "cinematic nature", "scenic relaxation", "wildlife 4k", "waterfall 4k",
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
    bestFor,
    highlights,
    viewingTips,
    tags: tags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 40),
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

/** Night rain packaging: truthful title, rain-only scene list, dark thumbnail. */
function buildRainPackaging({ slug, shots, filmNumber, totalSeconds = 0, existingTitles = [] }) {
  const titles = [...new Set(shots.map((s) => s.title))];
  const sceneList = titles.slice(0, 40).map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join(", ");
  const minutes = Math.max(1, Math.round(totalSeconds / 60));
  const candidates = [
    "Night Rain 4K | Rain on Windows, Forest & Lake — Sleep & Relax Sounds (No Talking)",
    "Rain Sounds at Night 4K • Rain on Window & Leaves for Deep Sleep (No Talking)",
    "Night Rain 4K — Rain Sounds for Sleep, Study & Relaxation | Drift Into Nature",
    "Rain at Night 4K | Cozy Window Rain & Forest Rain Sounds for Sleep (No Talking)",
  ];
  const taken = new Set(existingTitles.map((t) => String(t ?? "").slice(0, 100)));
  let uploadTitle = candidates[filmNumber % candidates.length];
  if (taken.has(uploadTitle)) uploadTitle = candidates.find((c) => !taken.has(c)) ?? uploadTitle;
  const bestFor = [
    "Deep sleep and insomnia relief",
    "Relaxation and stress reduction",
    "Study, reading and focused work",
    "Meditation and mindfulness",
    "Background ambience for a quiet night",
  ];
  const highlights = [
    "Rain on a window, rain in a dark forest, rain on a lake and raindrops on leaves",
    "Real rain sound matched to every rain scene",
    "Soft ambient score with no talking and no ads",
    "Deep night colour grade with a calm, dark look",
  ];
  const viewingTips = [
    "Watch on a 4K TV, OLED, QLED or a high-resolution screen to see the full detail",
    "Select 2160p in the YouTube quality menu for true 4K UHD",
    "Use headphones for the full rain sound, or play it on a speaker at low volume",
  ];
  const description = [
    "Rain sounds at night: rain on a window, rain in a dark forest, rain on a lake and raindrops on leaves. Real rain ambience with a soft ambient score, colour graded for a calm night look. No talking, no distractions.",
    `A ${minutes}-minute night rain film for sleep, study, reading and quiet evenings. This volume shows ${sceneList}.`,
    "What you will see:",
    ...highlights.map((h) => `• ${h}`),
    "",
    "Best for:",
    ...bestFor.map((h) => `• ${h}`),
    "",
    "Viewing tips:",
    ...viewingTips.map((h) => `• ${h}`),
    "",
    "Presented in real 4K UHD (3840x2160), 30 fps, SDR. Every rain scene is licensed stock footage, matched with real rain sound, edited for Drift Into Nature. Footage is stock, not filmed on location. Credits and licences are below.",
    "If rain helps you sleep or focus, subscribe for more calm 4K nature and rain films: https://www.youtube.com/@Into_Nature12",
  ].join("\n");
  const picks = [1, Math.min(2, shots.length), Math.min(3, shots.length)].filter((v, i, a) => a.indexOf(v) === i);
  const tags = [
    "rain sounds", "rain 4k", "night rain", "rain at night", "rain on window", "rain sounds for sleep",
    "sleep sounds", "heavy rain sounds", "relaxing rain", "gentle rain", "rainstorm sounds",
    "rain ambience", "rain asmr", "4k rain", "rain noise for sleep", "rain noise for studying",
    "rain sounds for meditation", "deep sleep rain", "calming rain sounds", "focus with rain",
    "rain sounds no thunder", "rain background noise", "forest rain", "rain on leaves", "cozy room rain",
    "nature sounds", "calm rain", "sleep aid", "insomnia relief", "white noise rain",
    "4k video", "4k video ultra hd", "4k uhd", "4k oled test", "4k tv screen test",
    "study background", "no talking", "drift into nature",
  ];
  const hashtags = ["#rain", "#rainsounds", "#sleepsounds", "#4k", "#relaxing", "#nightrain"];
  return {
    slug,
    chapter: filmNumber,
    channel: { slug: "into-nature", handle: "@Into_Nature12", name: "Drift Into Nature" },
    channelName: "DRIFT INTO NATURE",
    headline: "DRIFT INTO NATURE",
    tagline: "NIGHT RAIN 4K — SLEEP & RELAX SOUNDS",
    uploadTitle,
    headline2: "4K ULTRA HD",
    description,
    bestFor,
    highlights,
    viewingTips,
    tags: tags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 40),
    hashtags: hashtags.filter((v, i, a) => a.indexOf(v) === i).slice(0, 6),
    categoryId: "15",
    transition: { type: "fade", seconds: 1.2 },
    openingTitle: { line1: "DRIFT INTO NATURE", line2: "NIGHT RAIN IN 4K ULTRA HD", seconds: 5 },
    slowmo: { mode: "blend" },
    // Seamless loop: the rain live loops this film for hours, so no fade gaps.
    loop: true,
    thumbnail: { headline: "NIGHT RAIN", subline: "4K UHD • SLEEP SOUNDS", tag: "4K", style: "minimal", mood: "dark", picks },
    output: { width: 3840, height: 2160, fps: 30, videoBitrate: "18M", groupSize: 8 },
    preferClips: [],
  };
}

/**
 * Night rain film for the rain live. It is not uploaded as its own video: the
 * rain live plays it on loop and the public live replay (VOD) is the video.
 * The used rain clips, rain ambience and music are written to the registry so
 * no later film repeats them.
 */
async function runRainFilm({ options, registry, musicCandidates, skipIds }) {
  const minutes = options.minutesGiven ? options.minutes : 14;
  const targetSeconds = minutes * 60;
  const theme = RAIN_THEME;
  const RAIN_SPEED = 0.5;
  const RAIN_MAX_SHOT = 40;
  const RAIN_MIN_SHOT = 10;
  const rainFilms = registry.rainFilms ?? [];
  console.log(`Rain film: looking for ${minutes} minutes of fresh real 4K rain clips ...`);
  // Ask for a little extra: the rain shots run slower (0.5x) than the planner estimate.
  const found = await discoverCountryClips({ theme, skipIds, targetSeconds: Math.round(targetSeconds * 1.15) });
  console.log(`Rain: ${found.clips.length} new 4K clips cover ${(found.potentialSeconds / 60).toFixed(1)} min before any download.`);
  if (options.plan) {
    console.log(JSON.stringify({
      mode: "plan",
      theme: "rain",
      newClips: found.clips.map((c) => ({ id: c.id, title: c.title, seconds: c.duration })),
      potentialMinutes: Math.round((found.potentialSeconds / 60) * 10) / 10,
      music: { trackId: musicCandidates[0].trackId, title: musicCandidates[0].title, artist: musicCandidates[0].artist },
      unusedMusicLeft: musicCandidates.length,
      download: "Plan only. Nothing was downloaded, rendered or uploaded.",
    }, null, 2));
    return;
  }
  if (found.clips.length < 6) throw new Error("No fresh 4K rain clips found on Pexels. Try again later.");

  const dir = path.join(ROOT, "assets", "footage", "nature-rain");
  await mkdir(dir, { recursive: true });
  const sourcesFile = path.join(dir, "sources.json");
  const downloaded = [];
  let downloadCount = 0;
  await pool(found.clips, 4, async (clip) => {
    const file = path.join(dir, `Pexels-${clip.id}.mp4`);
    try {
      if (!(await exists(file))) await downloadClip(clip, file);
      const info = await probe(file);
      if (!info || info.width < 3840 || info.height < 2160) throw new Error(`not 4K (${info?.width}x${info?.height})`);
      const record = {
        file: path.relative(ROOT, file).replaceAll("\\", "/"),
        pexelsId: String(clip.id),
        title: clip.title,
        topic: clip.query,
        sourcePage: clip.sourcePage,
        author: clip.author,
        license: "Pexels License",
        licenseUrl: "https://www.pexels.com/license/",
        width: info.width,
        height: info.height,
        durationSeconds: Math.round(info.duration * 10) / 10,
        bytes: (await stat(file)).size,
        downloadedAt: new Date().toISOString(),
      };
      downloaded.push({ ...record, absPath: file });
      downloadCount += 1;
      console.log(`  [${downloadCount}] kept Pexels-${clip.id} ${info.width}x${info.height} ${info.duration.toFixed(1)}s ${(record.bytes / 1048576).toFixed(0)}MB - ${clip.title.slice(0, 55)}`);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`  skip Pexels-${clip.id}: ${String(error.message).slice(0, 90)}`);
    }
  });
  const order = new Map(found.clips.map((c, i) => [String(c.id), i]));
  downloaded.sort((a, b) => (order.get(String(a.pexelsId)) ?? 0) - (order.get(String(b.pexelsId)) ?? 0));
  if (downloaded.length < 6) throw new Error(`Only ${downloaded.length} new 4K rain clips downloaded. Stop for this run.`);
  await writeFile(sourcesFile, `${JSON.stringify({ schemaVersion: 1, clips: downloaded.map(({ absPath, ...r }) => r) }, null, 2)}\n`, "utf8");

  const shots = [];
  const motions = ["drift_down", "pan_right", "pan_left", "drift_up"];
  for (const clip of downloaded) {
    const at = 0.4;
    const out = Math.min(RAIN_MAX_SHOT, (clip.durationSeconds - at - 0.35) / RAIN_SPEED);
    if (out < RAIN_MIN_SHOT) continue;
    shots.push({
      clip: path.basename(clip.file),
      pexelsId: String(clip.pexelsId),
      title: clip.title,
      at,
      duration: Math.round(out * 10) / 10,
      speed: RAIN_SPEED,
      motion: motions[shots.length % motions.length],
    });
    const covered = shots.reduce((sum, s) => sum + s.duration, 0) - 1 * (shots.length - 1);
    if (covered >= targetSeconds) break;
  }
  if (shots.length < 4) throw new Error("Not enough usable rain shots for a rain film.");
  const transition = 1.2;
  const totalSeconds = Math.round((shots.reduce((sum, s) => sum + s.duration, 0) - transition * (shots.length - 1)) * 10) / 10;
  const slug = (() => {
    if (options.slug) return options.slug;
    let max = 0;
    for (const film of rainFilms) {
      const match = String(film.slug ?? "").match(/nature-rain-vol-(\d+)/);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `nature-rain-vol-${max + 1}`;
  })();
  const filmNumber = rainFilms.length + 1;
  const packaging = buildRainPackaging({ slug, shots, filmNumber, totalSeconds, existingTitles: rainFilms.map((f) => f.title) });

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
  // Rain sound only: the rain ambience matches every rain scene, never a wrong water sound.
  const ambience = await fetchAmbience(registry, 2, console.log, ["rain"]);
  if (!ambience.length) throw new Error("No new rain ambience found on Mixkit. Try again later.");

  const brief = {
    schemaVersion: 1,
    ...packaging,
    music: { trackIds: [music.trackId], volume: 0.4 },
    ambience: { clips: ambience.map((a) => path.basename(a.file)), volume: 0.55 },
    sfx: { swell: "assets/sfx/finance/whoosh.wav", volume: 0 },
    grade: { useLut: false, lut: "assets/lut/nature-punch.cube", contrast: 1.07, saturation: 1.14, gamma: 0.97, brightness: -0.02, tint: "night" },
    sourceDir: "assets/footage/nature-rain",
    cleanupSources: true,
    shots,
  };
  await mkdir(CONFIG_DIR, { recursive: true });
  const briefFile = path.join(CONFIG_DIR, `${slug}.json`);
  await writeFile(briefFile, `${JSON.stringify(brief, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ slug, title: brief.uploadTitle, shots: shots.length, totalSeconds, minutes: Math.round((totalSeconds / 60) * 10) / 10, music: `${music.title} (${music.trackId})`, ambience: ambience.map((a) => a.id), brief: path.relative(ROOT, briefFile).replaceAll("\\", "/") }, null, 2));

  console.log("Rendering 4K rain film ...");
  const rendered = await run(process.execPath, ["deploy/premium-film.mjs", "--brief", briefFile, "--work", options.work]);
  if (rendered.code !== 0) throw new Error("Render failed.");
  const outDir = path.join(ROOT, "exports", "nature-4k", slug);
  const provenance = await readJson(path.join(outDir, "provenance.json"), null);
  if (!provenance?.output?.exists) throw new Error("Render finished without a final MP4.");
  for (const clip of downloaded) await unlink(clip.absPath).catch(() => {});

  const used = {
    clips: shots.map((s) => ({ kind: "pexels", id: String(s.pexelsId), usedIn: slug })),
    music: { trackId: music.trackId, title: music.title, usedIn: slug },
    sfx: ambience.map((a) => ({ id: a.id, usedIn: slug })),
  };
  // A finished rain render claims its clips, rain ambience and music right away.
  for (const clip of used.clips) {
    if (!registry.usedClips.some((c) => String(c.id) === String(clip.id))) registry.usedClips.push(clip);
  }
  registry.usedMusic.push(used.music);
  for (const sfx of used.sfx) registry.usedSfx.push(sfx);
  registry.rainFilms ??= [];
  registry.rainFilms.push({
    slug,
    title: brief.uploadTitle,
    createdAt: new Date().toISOString(),
    durationSeconds: provenance.durationSeconds,
    music: music.trackId,
  });
  registry.updatedAt = new Date().toISOString();
  await writeFile(REGISTRY_FILE, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  await mkdir(path.join(ROOT, "exports", "cloud-film"), { recursive: true });
  await writeFile(path.join(ROOT, "exports", "cloud-film", `${slug}.report.json`), `${JSON.stringify({ slug, theme: "rain", published: false, used, music: music.trackId, shots: shots.length, totalSeconds, provenance: provenance.output }, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ done: true, slug, theme: "rain", registryUpdated: true, output: provenance.output }, null, 2));
}

async function main(argv) {
  const options = parseArgs(argv);
  const env = process.env;
  const registry = await loadRegistry();
  const catalogue = await readJson(CATALOG_FILE, { tracks: [] });
  const skipIds = new Set([...usedClipIds(registry), ...(await localKnownIds())]);
  const musicCandidates = pickMusic(registry, catalogue);
  if (!musicCandidates.length) throw new Error("No unused music track left in the catalogue. Add new Mixkit tracks to music-catalog.json.");

  if (options.theme === "rain") {
    await runRainFilm({ options, registry, musicCandidates, skipIds });
    return;
  }

  const filmNumber = registry.films.length + 1;
  const targetSeconds = options.minutes * 60;
  // Next country = the one with the fewest films so far. Try it; if it has too
  // few fresh 4K clips for a full film, check the next country.
  async function chooseCountry() {
    const countryUse = new Map();
    for (const film of registry.films) if (film.country) countryUse.set(film.country, (countryUse.get(film.country) ?? 0) + 1);
    const ranked = [...COUNTRY_THEMES].sort((a, b) => (countryUse.get(a.key) ?? 0) - (countryUse.get(b.key) ?? 0) || COUNTRY_THEMES.indexOf(a) - COUNTRY_THEMES.indexOf(b));
    let best = null;
    for (const theme of ranked) {
      console.log(`Checking ${theme.name} for ${Math.round(targetSeconds / 60)} minutes of fresh 4K clips ...`);
      const found = await discoverCountryClips({ theme, skipIds, targetSeconds });
      if (!best || found.potentialSeconds > best.found.potentialSeconds) best = { theme, found };
      if (found.potentialSeconds >= targetSeconds) return { theme, found };
      console.log(`  ${theme.name} covers only ${(found.potentialSeconds / 60).toFixed(1)} min of fresh 4K clips. Trying the next country.`);
    }
    return best;
  }

  if (options.plan) {
    const { theme, found } = (await chooseCountry()) ?? {};
    const music = musicCandidates[0];
    console.log(JSON.stringify({
      mode: "plan",
      nextSlug: nextSlug(registry, options.slug, theme?.key ?? null),
      filmsDone: registry.films.length,
      country: theme?.name ?? null,
      newClips: (found?.clips ?? []).map((c) => ({ id: c.id, title: c.title, seconds: c.duration })),
      potentialMinutes: Math.round(((found?.potentialSeconds ?? 0) / 60) * 10) / 10,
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

  // 1. Pick the next country and download fresh real 4K clips for it.
  const chosen = await chooseCountry();
  if (!chosen || chosen.found.clips.length < 6) throw new Error("No fresh 4K country clips found on Pexels. Try again later.");
  const { theme, found } = chosen;
  console.log(`Country: ${theme.name}. ${found.clips.length} new 4K clips cover ${(found.potentialSeconds / 60).toFixed(1)} min before any download.`);

  await mkdir(COUNTRY_DIR, { recursive: true });
  const sources = { schemaVersion: 1, clips: [] };
  const downloaded = [];
  let downloadCount = 0;
  await pool(found.clips, 4, async (clip) => {
    const file = path.join(COUNTRY_DIR, `Pexels-${clip.id}.mp4`);
    try {
      if (!(await exists(file))) await downloadClip(clip, file);
      const info = await probe(file);
      if (!info || info.width < 3840 || info.height < 2160) throw new Error(`not 4K (${info?.width}x${info?.height})`);
      const record = {
        file: path.relative(ROOT, file).replaceAll("\\", "/"),
        pexelsId: String(clip.id),
        title: clip.title,
        description: "",
        topic: clip.query,
        sourcePage: clip.sourcePage,
        author: clip.author,
        license: "Pexels License",
        licenseUrl: "https://www.pexels.com/license/",
        width: info.width,
        height: info.height,
        durationSeconds: Math.round(info.duration * 10) / 10,
        bytes: (await stat(file)).size,
        downloadedAt: new Date().toISOString(),
      };
      sources.clips.push(record);
      downloaded.push({ ...record, absPath: file });
      downloadCount += 1;
      console.log(`  [${downloadCount}] kept Pexels-${clip.id} ${info.width}x${info.height} ${info.duration.toFixed(1)}s ${(record.bytes / 1048576).toFixed(0)}MB - ${clip.title.slice(0, 55)}`);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`  skip Pexels-${clip.id}: ${String(error.message).slice(0, 90)}`);
    }
  });
  // Keep the query mix order, and only clips that downloaded.
  const order = new Map(found.clips.map((c, i) => [String(c.id), i]));
  downloaded.sort((a, b) => (order.get(String(a.pexelsId)) ?? 0) - (order.get(String(b.pexelsId)) ?? 0));
  if (downloaded.length < 6) throw new Error(`Only ${downloaded.length} new 4K clips downloaded. Stop for this run.`);
  await writeFile(COUNTRY_SOURCES, `${JSON.stringify(sources, null, 2)}\n`, "utf8");

  // 2. Shot list: each new clip is one calm slow shot. Add shots until the target length.
  const shots = [];
  const motions = ["pan_right", "pan_left", "drift_up", "drift_down"];
  for (const clip of downloaded) {
    const at = 0.4;
    const out = Math.min(MAX_SHOT, (clip.durationSeconds - at - 0.35) / SPEED);
    if (out < MIN_SHOT) continue;
    shots.push({
      clip: path.basename(clip.file),
      pexelsId: String(clip.pexelsId),
      title: clip.title,
      at,
      duration: Math.round(out * 10) / 10,
      speed: SPEED,
      motion: motions[shots.length % motions.length],
    });
    const covered = shots.reduce((sum, s) => sum + s.duration, 0) - 1 * (shots.length - 1);
    if (covered >= targetSeconds) break;
  }
  const transition = 1;
  const totalSeconds = Math.round((shots.reduce((sum, s) => sum + s.duration, 0) - transition * (shots.length - 1)) * 10) / 10;
  if (totalSeconds < 23 * 60) console.log(`  warning: only ${(totalSeconds / 60).toFixed(1)} min of fresh 4K ${theme.name} clips were available today.`);
  const slug = nextSlug(registry, options.slug, theme.key);
  const plan = freshMarketingPlan(await readJson(MARKETING_PLAN_FILE, null));
  const packaging = buildCountryPackaging({ slug, shots, theme, filmNumber, plan, totalSeconds, existingTitles: registry.films.map((f) => f.title) });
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
  // Ambience only for what is really on screen, scene by scene: gentle rain, slow
  // water and soft sea under matching scenes only. Dry scenes get music only.
  const ambiencePlan = ambiencePlanFor(shots);
  const ambienceTopics = [...ambiencePlan.keys()];
  const ambience = ambienceTopics.length ? await fetchAmbience(registry, 1, console.log, ambienceTopics) : [];
  const topicFile = new Map();
  for (const rec of ambience) {
    if (!topicFile.has(rec.topic)) topicFile.set(rec.topic, rec);
  }
  const cues = [];
  for (const [topic, shotIndexes] of ambiencePlan) {
    const rec = topicFile.get(topic);
    if (rec) cues.push({ file: path.basename(rec.file), topic, shots: shotIndexes });
  }
  if (!cues.length) console.log(ambienceTopics.length ? "  warning: no new ambience fetched; the film uses music only." : "  no rain/water scene; the film uses music only.");

  const brief = {
    schemaVersion: 1,
    ...packaging,
    music: { trackIds: [music.trackId], volume: 0.6 },
    ambience: { clips: cues.map((c) => c.file), cues, volume: 0.12 },
    sfx: { swell: "assets/sfx/finance/whoosh.wav", volume: 0.015 },
    grade: { useLut: false, lut: "assets/lut/nature-punch.cube", contrast: 1.12, saturation: 1.32, gamma: 0.985, brightness: 0.005, tint: "vivid" },
    sourceDir: "assets/footage/nature-country",
    cleanupSources: true,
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
  // Free disk space: the source clips are not needed after the render and thumbs.
  for (const clip of downloaded) await unlink(clip.absPath).catch(() => {});

  const used = {
    clips: shots.map((s) => ({
      kind: "pexels",
      id: String(s.pexelsId ?? ((provenance.shots.find((p) => path.basename(p.file) === s.clip)?.file.match(/Pexels-(\d+)/) ?? [])[1] ?? s.clip)),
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
      country: theme.key,
      countryName: theme.name,
    });
    registry.updatedAt = new Date().toISOString();
    await writeFile(REGISTRY_FILE, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  }
  await mkdir(path.join(ROOT, "exports", "cloud-film"), { recursive: true });
  await writeFile(path.join(ROOT, "exports", "cloud-film", `${slug}.report.json`), `${JSON.stringify({ slug, country: theme.name, published, report, used, music: music.trackId, shots: shots.length, totalSeconds, provenance: provenance.output }, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ done: true, slug, published, url: report?.url ?? null, registryUpdated: published }, null, 2));
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
