#!/usr/bin/env node
/**
 * Drift Into Nature — clean 9:16 Shorts pipeline (3-day cycle).
 *
 * One Short every 3 days, built in clear stages:
 *   day 0  research : pick the next place, find NEW vertical 4K Pexels clips
 *   day 1  plan     : choose 3 shots, hook, labels, grade and unused music
 *   day 2  render   : render 1080x2160 30fps, clean grade, text overlays,
 *                     cover image, upload as YouTube Short (#shorts)
 *
 * Style follows the clean reference Shorts: 10-16 seconds, 3 slow scenic
 * shots, strong clean colour (teal / turquoise balanced with warm light),
 * clean white text, soft cinematic music, no talking, no clutter.
 *
 * Only licensed media is used: Pexels vertical clips + Mixkit / Incompetech
 * music from the shared catalogue (never repeated in any film or Short).
 *
 * Safety gate: nothing uploads unless --publish is passed AND NATURE_LIVE=true.
 *
 * Usage:
 *   node deploy/nature-shorts.mjs --auto --publish
 *   node deploy/nature-shorts.mjs --stage all --publish
 *   node deploy/nature-shorts.mjs --stage research
 *   node deploy/nature-shorts.mjs --stage plan
 *   node deploy/nature-shorts.mjs --stage render --publish
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_FILE = path.join(ROOT, "data", "nature", "registry.json");
const STATE_FILE = path.join(ROOT, "data", "nature", "shorts-state.json");
const DAILY_STATE_FILE = path.join(ROOT, "data", "nature", "daily-shorts-state.json");
const CATALOG_FILE = path.join(ROOT, "services", "orchestrator", "data", "music-catalog.json");
const CONFIG_DIR = path.join(ROOT, "config", "premium");
const OUT_ROOT = path.join(ROOT, "exports", "nature-4k");
const CLIP_DIR = path.join(ROOT, "assets", "footage", "nature-shorts");
const WORK_ROOT = path.join(ROOT, "tmp", "shorts");
const ART_DIR = path.join(WORK_ROOT, "art");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const PEXELS_WEB_KEY = "H2jk9uKnhRmL6WPwh89zBezWvr";
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const SPEED = 0.82;
const TRANSITION = 0.6;
const MAX_SHOT = 5.2;
const MIN_SHOT = 3.6;
const MAX_CLIP_MB = 450;
const MAX_TARGET = 16;
const MIN_TARGET = 9;
const DAY_MS = 86_400_000;
const CYCLE_DAYS = 3;
const OFF_TOPIC = /people|person|woman|man\b|girl|boy|family|child|kid|tourist|city|street|traffic|car\b|truck|bus\b|train|indoor|room|office|computer|laptop|phone|food|coffee|kitchen|bedroom|mall|shop|building|skyscraper|hand|selfie|market/i;

// One place per Short. The next place is the one used the fewest times.
// Each place lists real, named locations. A shot gets a text label ONLY when
// its clip matches a real place name (like the reference Shorts). No generic
// "LAKE · SWITZERLAND" labels.
const PLACES = [
  {
    key: "switzerland", name: "Switzerland",
    queries: ["lauterbrunnen waterfall", "oeschinensee", "matterhorn zermatt", "lake brienz turquoise", "grindelwald switzerland"],
    places: [[/lauterbrunnen|staubbach/i, "Lauterbrunnen"], [/oeschinensee/i, "Oeschinensee"], [/matterhorn|zermatt/i, "Matterhorn"], [/brienz/i, "Lake Brienz"], [/lucern|vierwaldst/i, "Lake Lucerne"], [/grindelwald/i, "Grindelwald"], [/interlaken/i, "Interlaken"], [/blausee/i, "Blausee"], [/thun/i, "Lake Thun"], [/eiger|jungfrau/i, "Jungfrau"], [/m[uü]rren/i, "Mürren"], [/appenzell/i, "Appenzell"], [/engadin|st\.? moritz/i, "Engadin"], [/verzasca|ticino/i, "Verzasca"], [/gen(?:e|f|\u00e8)ve|montreux/i, "Lake Geneva"]],
  },
  {
    key: "italy", name: "Italy",
    queries: ["lake como bellagio", "lago di braies dolomites", "amalfi coast positano", "cinque terre manarola", "sardinia beach"],
    places: [[/braies/i, "Lago di Braies"], [/como|bellagio/i, "Lake Como"], [/dolomit|tre cime/i, "Dolomites"], [/amalfi|positano/i, "Amalfi Coast"], [/capri/i, "Capri"], [/cinque terre|manarola/i, "Cinque Terre"], [/garda/i, "Lake Garda"], [/sardinia|goloritz/i, "Sardinia"], [/val d.orcia|tuscany/i, "Val d'Orcia"], [/venice|venezia/i, "Venice"]],
  },
  {
    key: "norway", name: "Norway",
    queries: ["lofoten reine", "geirangerfjord", "naeroyfjord", "flam norway", "senja norway"],
    places: [[/lofoten|reine|henningsv/i, "Lofoten"], [/geiranger/i, "Geirangerfjord"], [/n[a\u00e6]r[a\u00f8o]y|aurland|fl[a\u00e5]m/i, "Aurlandsfjord"], [/preikestolen|pulpit/i, "Preikestolen"], [/trolltunga/i, "Trolltunga"], [/senja/i, "Senja"], [/atlantic road/i, "Atlantic Road"], [/troms/i, "Troms\u00f8"], [/jotunheim/i, "Jotunheimen"]],
  },
  {
    key: "iceland", name: "Iceland",
    queries: ["seljalandsfoss", "skogafoss", "jokulsarlon glacier lagoon", "vik iceland", "kirkjufell"],
    places: [[/seljalandsfoss/i, "Seljalandsfoss"], [/sk[o\u00f3]gafoss/i, "Sk\u00f3gafoss"], [/j[u\u00f6o]kuls[a\u00e1]rl[o\u00f3]n|diamond beach/i, "J\u00f6kuls\u00e1rl\u00f3n"], [/v[i\u00ed]k|reynisfjara/i, "V\u00edk"], [/m[y\u00fd]vatn/i, "M\u00fdvatn"], [/landmannalaugar/i, "Landmannalaugar"], [/kirkjufell/i, "Kirkjufell"], [/gullfoss/i, "Gullfoss"], [/\u00feingvellir|thingvellir/i, "\u00deingvellir"], [/reykjanes/i, "Reykjanes"]],
  },
  {
    key: "new-zealand", name: "New Zealand",
    queries: ["milford sound", "lake wakatipu queenstown", "mount cook new zealand", "lake tekapo", "wanaka"],
    places: [[/milford|fiordland/i, "Milford Sound"], [/queenstown|wakatipu/i, "Lake Wakatipu"], [/mount cook|aoraki/i, "Aoraki"], [/w[a\u0101]naka/i, "Wanaka"], [/tekapo/i, "Lake Tekapo"], [/tongariro/i, "Tongariro"], [/abel tasman/i, "Abel Tasman"], [/franz josef/i, "Franz Josef"], [/rotorua/i, "Rotorua"]],
  },
  {
    key: "canada", name: "Canada",
    queries: ["moraine lake", "lake louise", "banff national park", "emerald lake yoho", "niagara falls"],
    places: [[/moraine/i, "Moraine Lake"], [/louise/i, "Lake Louise"], [/banff/i, "Banff"], [/jasper/i, "Jasper"], [/rockies/i, "Canadian Rockies"], [/niagara/i, "Niagara Falls"], [/emerald lake|yoho/i, "Emerald Lake"], [/peyto/i, "Peyto Lake"], [/vancouver island|tofino/i, "Vancouver Island"], [/whistler/i, "Whistler"]],
  },
  {
    key: "austria", name: "Austria",
    queries: ["hallstatt", "gosausee", "zell am see", "krimml waterfalls", "tyrol austria"],
    places: [[/hallstatt/i, "Hallstatt"], [/gosau/i, "Gosausee"], [/zell am see/i, "Zell am See"], [/krimml/i, "Krimml Falls"], [/dachstein/i, "Dachstein"], [/grossglockner/i, "Grossglockner"], [/altaussee/i, "Altaussee"], [/innsbruck|tyrol/i, "Tyrol"], [/salzburg/i, "Salzburg"]],
  },
  {
    key: "patagonia", name: "Patagonia",
    queries: ["torres del paine", "fitz roy patagonia", "bariloche lake", "perito moreno glacier", "el chalten"],
    places: [[/torres del paine/i, "Torres del Paine"], [/fitz roy|chalten/i, "Fitz Roy"], [/bariloche|nahuel huapi/i, "Bariloche"], [/perito moreno|glaciares/i, "Perito Moreno"], [/ushuaia/i, "Ushuaia"]],
  },
  {
    key: "japan", name: "Japan",
    queries: ["mount fuji kawaguchiko", "hakone lake ashi", "shirakawa japan", "kamikochi", "nachi falls"],
    places: [[/fuji|kawaguchiko/i, "Mount Fuji"], [/hakone|ashi/i, "Lake Ashi"], [/shirakawa/i, "Shirakawa"], [/kamikochi/i, "Kamikochi"], [/nachi/i, "Nachi Falls"], [/kyoto/i, "Kyoto"], [/yakushima/i, "Yakushima"], [/nikko/i, "Nikk\u00f3"], [/okinawa/i, "Okinawa"]],
  },
  {
    key: "scotland", name: "Scotland",
    queries: ["isle of skye quiraing", "fairy pools skye", "glencoe scotland", "loch ness", "eilean donan"],
    places: [[/quiraing|fairy pools/i, "Isle of Skye"], [/skye/i, "Isle of Skye"], [/glencoe/i, "Glencoe"], [/loch ness/i, "Loch Ness"], [/loch lomond/i, "Loch Lomond"], [/eilean donan/i, "Eilean Donan"], [/ben nevis/i, "Ben Nevis"], [/highlands/i, "Highlands"]],
  },
  {
    key: "greece", name: "Greece",
    queries: ["santorini oia", "navagio zakynthos", "elafonissi beach", "milos greece", "mykonos"],
    places: [[/santorini|oia/i, "Santorini"], [/navagio|zakynthos/i, "Navagio Beach"], [/elafonissi/i, "Elafonissi"], [/balos/i, "Balos"], [/milos/i, "Milos"], [/mykonos/i, "Mykonos"], [/corfu/i, "Corfu"], [/naxos/i, "Naxos"]],
  },
  {
    key: "costa-rica", name: "Costa Rica",
    queries: ["la fortuna arenal", "manuel antonio beach", "rio celeste", "monteverde", "tortuguero"],
    places: [[/arenal|fortuna/i, "Arenal"], [/manuel antonio/i, "Manuel Antonio"], [/r[i\u00edo]o celeste/i, "R\u00edo Celeste"], [/monteverde/i, "Monteverde"], [/tortuguero/i, "Tortuguero"], [/tamarindo/i, "Tamarindo"], [/corcovado/i, "Corcovado"]],
  },
];

const FEATURES = [
  [/waterfall|falls\b|cascade/i, "Waterfall"],
  [/lake|loch|lough|lagoon/i, "Lake"],
  [/fjord/i, "Fjord"],
  [/ocean|sea\b|beach|coast|shore|bay\b/i, "Coast"],
  [/glacier|iceberg|snow/i, "Glacier"],
  [/volcano|lava|crater/i, "Volcano"],
  [/forest|rainforest|jungle|woods/i, "Forest"],
  [/valley|meadow|field/i, "Valley"],
  [/mountain|alps|peak|summit|cliff/i, "Mountains"],
  [/river|stream|creek/i, "River"],
  [/island/i, "Island"],
  [/village|town|houses/i, "Village"],
];
const WATER_RE = /lake|waterfall|falls\b|ocean|sea\b|beach|coast|shore|fjord|river|island|lagoon|cove/i;
const MOUNTAIN_RE = /mountain|alps|peak|summit|cliff|glacier|volcano|snow/i;
const GREEN_RE = /forest|valley|meadow|jungle|rainforest|field|village/i;

function parseArgs(argv) {
  const options = {
    auto: false,
    stage: null,
    publish: false,
    force: false,
    slug: null,
    place: null,
    work: WORK_ROOT,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--auto") options.auto = true;
    else if (key === "--stage") options.stage = String(argv[++i] ?? "").toLowerCase();
    else if (key === "--publish") options.publish = true;
    else if (key === "--force") options.force = true;
    else if (key === "--slug") options.slug = String(argv[++i] ?? "").trim();
    else if (key === "--place") options.place = String(argv[++i] ?? "").trim().toLowerCase();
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
    const child = spawn(command, args, { cwd, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (c) => (stdout += c.toString()));
    child.stderr?.on("data", (c) => (stderr += c.toString()));
    child.on("error", (error) => resolve({ code: 1, stdout, stderr: String(error.message) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (!quiet) {
      child.stdout?.on("data", () => {});
    }
  });
}

async function probe(file) {
  const r = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,duration", "-show_entries", "format=duration", "-of", "json", file], { quiet: true });
  try {
    const stream = JSON.parse(r.stdout).streams?.[0] ?? {};
    const format = JSON.parse(r.stdout).format ?? {};
    return {
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0,
      duration: Number(format.duration) || Number(stream.duration) || 0,
    };
  } catch {
    return null;
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadRegistry() {
  const registry = await readJson(REGISTRY_FILE, null);
  if (!registry) throw new Error("Missing data/nature/registry.json");
  registry.usedClips ??= [];
  registry.usedMusic ??= [];
  registry.usedSfx ??= [];
  registry.films ??= [];
  registry.shorts ??= [];
  return registry;
}

async function loadState(file = STATE_FILE) {
  const state = await readJson(file, null);
  return state ?? { schemaVersion: 1, cycleStart: null, stage: "idle", history: [], updatedAt: null };
}

async function saveState(state, file = STATE_FILE) {
  state.updatedAt = new Date().toISOString();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function fetchJson(url, headers) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: AbortSignal.timeout(25_000) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function pexelsPortraitSearch(query, page) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const json = await fetchJson(
      `https://www.pexels.com/en-us/api/v3/search/videos?query=${encodeURIComponent(query)}&orientation=portrait&size=medium&per_page=24&page=${page}`,
      { "Secret-Key": PEXELS_WEB_KEY },
    );
    if (Array.isArray(json?.data)) return json.data;
    await sleep(400);
  }
  const key = String(process.env.PEXELS_API_KEY ?? "").trim();
  if (!key) return [];
  const json = await fetchJson(
    `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&size=medium&per_page=24&page=${page}`,
    { Authorization: key },
  );
  return (Array.isArray(json?.videos) ? json.videos : []).map((v) => {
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

/** Best real vertical 4K file: 2160x3840 first, then any portrait file with height >= 2160. */
function verticalFile(attributes) {
  const files = attributes?.video?.video_files ?? attributes?.video_files ?? attributes?.video?.files ?? [];
  const good = files.filter((f) => (f.file_type || "video/mp4").includes("mp4") && f.link && Number(f.height) > Number(f.width) && Number(f.width) >= 1080 && Number(f.height) >= 2160);
  good.sort((a, b) => {
    const a4k = Number(a.width) >= 2160 && Number(a.height) >= 3840 ? 0 : 1;
    const b4k = Number(b.width) >= 2160 && Number(b.height) >= 3840 ? 0 : 1;
    return a4k - b4k || Number(b.height) - Number(a.height) || Number(a.width) - Number(b.width);
  });
  return good[0] ?? null;
}

function featuresFor(title) {
  const out = [];
  for (const [pattern, word] of FEATURES) if (pattern.test(String(title ?? ""))) out.push(word);
  return out;
}

function featureFor(title) {
  return featuresFor(title)[0] ?? "Nature";
}

/** Place label; use the next matching feature when a label word is already used. */
function labelFor(shot, placeName, usedFeatures = null) {
  const options = featuresFor(shot.title);
  let feature = options[0] ?? "Nature";
  if (usedFeatures) {
    const fresh = options.find((word) => !usedFeatures.has(word.toLowerCase()));
    if (fresh) feature = fresh;
    usedFeatures.add(feature.toLowerCase());
  }
  return `${feature.toUpperCase()} · ${placeName.toUpperCase()}`;
}

/** Real named place for a clip, from its title and page address. Null when unknown. */
function realPlaceFor(clip, spec = null) {
  if (!spec) return null;
  const text = `${clip.title ?? ""} ${clip.query ?? ""} ${clip.sourcePage ?? ""}`;
  for (const [re, name] of spec.places ?? []) if (re.test(text)) return name;
  return null;
}

function clipScore(clip, spec = null) {
  const text = `${clip.title} ${clip.query}`;
  let score = 0;
  if (WATER_RE.test(text)) score += 4;
  if (MOUNTAIN_RE.test(text)) score += 3;
  if (GREEN_RE.test(text)) score += 2;
  if (realPlaceFor(clip, spec)) score += 4;
  // Close, immersive views with foreground interest (like the reference Shorts).
  if (/close[- ]?up|closeup|low angle|detail|foreground|path|trail|bench|village|turquoise|emerald|crystal|clear water|reflect|reflection|stream|waterfall|meadow|flowers|leaves|canopy|underwater|shore|pebble|pool/i.test(text)) score += 3;
  // Far, high and wide shots look empty on a phone screen: push them down.
  if (/aerial|drone|from (?:a )?distance|distant|far away|high angle|bird'?s[- ]?eye|overhead|top view|above|wide shot|panoram/i.test(text)) score -= 4;
  if (/sunset|sunrise|golden|colorful|colourful|vibrant|blue sky/i.test(text)) score += 2;
  if (/overcast|cloudy|grey|gray|rain|fog|mist|storm/i.test(text)) score -= 1;
  if (clip.duration >= 5 && clip.duration <= 30) score += 1;
  return score;
}

function choosePlace(registry, state, forcedKey = null) {
  if (forcedKey) return PLACES.find((p) => p.key === forcedKey) ?? null;
  const counts = new Map();
  for (const s of registry.shorts ?? []) {
    if (s.placeKey) counts.set(s.placeKey, (counts.get(s.placeKey) ?? 0) + 1);
  }
  const start = (state.history?.length ?? 0) % PLACES.length;
  const ordered = PLACES.map((p, i) => ({ p, i })).sort((a, b) => (counts.get(a.p.key) ?? 0) - (counts.get(b.p.key) ?? 0) || ((a.i - start + PLACES.length) % PLACES.length) - ((b.i - start + PLACES.length) % PLACES.length));
  return ordered[0]?.p ?? PLACES[0];
}

async function localKnownIds() {
  const ids = new Set();
  try {
    for (const name of await readdir(CLIP_DIR)) {
      const m = name.match(/Pexels-(\d+)/);
      if (m) ids.add(m[1]);
    }
  } catch {
    // Folder not created yet.
  }
  return ids;
}

/** RESEARCH: pick the place and find fresh vertical 4K clips. */
async function researchStage(state, registry, options) {
  const used = new Set([...registry.usedClips.map((c) => String(c.id)), ...(await localKnownIds())]);
  const place = choosePlace(registry, state, options.place);
  if (!place) throw new Error(`Unknown place: ${options.place}`);
  console.log(`Research: ${place.name}`);
  const found = [];
  for (const query of place.queries) {
    let queryFresh = 0;
    for (let page = 1; page <= 2; page += 1) {
      const items = await pexelsPortraitSearch(query, page);
      if (!items.length) break;
      let fresh = 0;
      for (const item of items) {
        const a = item.attributes ?? item;
        const id = String(a.id ?? item.id ?? "");
        if (!id || used.has(id) || found.some((c) => c.id === id)) continue;
        const file = verticalFile(a);
        if (!file) continue;
        const duration = Number(a.duration) || 0;
        if (duration < 4.5 || duration > 90) continue;
        const title = String(a.title || a.description || `${query} clip ${id}`).replace(/\s+/g, " ").trim().slice(0, 110);
        if (OFF_TOPIC.test(title)) continue;
        const user = a.user ?? {};
        found.push({
          id,
          query,
          title,
          duration: Math.round(duration * 10) / 10,
          downloadUrl: file.link,
          width: Number(file.width),
          height: Number(file.height),
          sourcePage: `https://www.pexels.com/video/${a.slug ?? "video"}-${id}/`,
          author: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Pexels creator",
        });
        used.add(id);
        fresh += 1;
        queryFresh += 1;
      }
      console.log(`  "${query}" page ${page}: ${items.length} results, ${fresh} new vertical 4K clips`);
      await sleep(300);
      if (fresh === 0 || queryFresh >= 10) break;
    }
    if (found.length >= 32) break;
  }
  if (found.length < 2) throw new Error(`No fresh vertical 4K clips found for ${place.name}. Try again later.`);
  // Keep the most scenic clips: named places, close views, vivid water and peaks first.
  found.sort((a, b) => clipScore(b, place) - clipScore(a, place));
  const clips = found.slice(0, 12);
  state.research = {
    placeKey: place.key,
    place: place.name,
    queries: place.queries,
    clips,
    researchedAt: new Date().toISOString(),
  };
  state.stage = "research-done";
  state.cycleStart ??= new Date().toISOString();
  await saveState(state);
  console.log(`  kept ${clips.length} candidates: ${clips.slice(0, 4).map((c) => `${c.title.slice(0, 34)} (${Math.round(c.duration)}s)`).join(" | ")}`);
}

function shortMusicScore(track) {
  const genre = String(track.genre ?? "");
  const moods = (track.moods ?? []).join(" ");
  const title = String(track.title ?? "");
  let score = 0;
  // Soft, calm score like the reference Shorts: ambient, chillout, film score, atmospheres.
  if (/ambient|chillout|film score|atmospheres|new age|classical|lounge|orchestral|acoustic|piano|electronica/i.test(genre)) score += 3;
  if (/atmospheric|calm|relaxed|ambient|peaceful|serene|dreamy|gentle|soft/i.test(moods)) score += 2;
  if (/uplifting|inspiring|hopeful|adventure|travel|cinematic/i.test(`${moods} ${genre}`)) score += 1;
  // No pop, dance, rock or upbeat stock tracks under quiet scenery.
  if (/\bpop\b|edm|dance|hip hop|hip-hop|\brock\b|country|funk|disco|r&b|children|corporate|deep house/i.test(genre)) score -= 4;
  if (/happy|motivat|confident|uplifting|energetic|sport|positive/i.test(moods)) score -= 2;
  if (/sad|melanchol|dark|tense|horror|battle|christmas|waltz/i.test(`${moods} ${title}`)) score -= 2;
  if ((Number(track.durationSeconds) || 0) >= 40) score += 1;
  return score;
}

function pickMusic(registry, catalogue) {
  const used = new Set(registry.usedMusic.map((m) => m.trackId));
  const tracks = (catalogue.tracks ?? []).filter((t) => t.trackId && t.downloadUrl && !used.has(t.trackId));
  return tracks.sort((a, b) => shortMusicScore(b) - shortMusicScore(a) || (Number(a.durationSeconds) || 9999) - (Number(b.durationSeconds) || 9999));
}

function nextSlug(registry, requested, prefix = "nature-shorts-vol") {
  if (requested) return requested;
  let max = 0;
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)$`);
  for (const s of registry.shorts ?? []) {
    const m = String(s.slug ?? "").match(pattern);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

/** Build a complete Short plan from fresh clips (shared by super and daily). */
function buildPlanFromClips({ registry, catalogue, place, placeKey, clips, kind, slug, maxShots = 3, maxShot = MAX_SHOT }) {
  const spec = PLACES.find((p) => p.key === placeKey) ?? null;
  // Named real places and close, vivid shots first; far drone views go to the back.
  const ordered = [...clips].sort((a, b) => (realPlaceFor(b, spec) ? 1 : 0) - (realPlaceFor(a, spec) ? 1 : 0) || clipScore(b, spec) - clipScore(a, spec));
  const used = new Set();
  const picks = [];
  const takenPlaces = new Set();
  for (const test of [(t) => WATER_RE.test(t), (t) => MOUNTAIN_RE.test(t), (t) => GREEN_RE.test(t), () => true]) {
    const matches = ordered.filter((x) => !used.has(x.id) && test(`${x.title} ${x.query}`));
    // Prefer a new real place name for each shot, so labels are not repeated.
    const c = matches.find((x) => { const n = realPlaceFor(x, spec); return n && !takenPlaces.has(n); }) ?? matches[0];
    if (c) {
      picks.push(c);
      used.add(c.id);
      const n = realPlaceFor(c, spec);
      if (n) takenPlaces.add(n);
    }
    if (picks.length >= maxShots) break;
  }
  const shots = [];
  const motions = ["pan_right", "drift_up", "pan_left", "drift_down"];
  for (const clip of picks) {
    const at = 0.2;
    const out = Math.min(maxShot, (clip.duration - at - 0.4) / SPEED);
    if (out < MIN_SHOT) continue;
    const realPlace = realPlaceFor(clip, spec);
    const feature = featureFor(clip.title).toLowerCase();
    shots.push({
      id: clip.id,
      title: clip.title,
      query: clip.query,
      at,
      duration: Math.round(out * 10) / 10,
      speed: SPEED,
      motion: motions[shots.length % motions.length],
      placeName: realPlace,
      label: realPlace ? realPlace.toUpperCase() : null,
      feature,
      downloadUrl: clip.downloadUrl,
      sourcePage: clip.sourcePage,
      author: clip.author,
      width: clip.width,
      height: clip.height,
    });
  }
  if (shots.length < 2) throw new Error(`Only ${shots.length} usable shot(s) for ${place}.`);
  // Text rule: real place names on every shot, or no text at all (reference style).
  const useText = shots.every((s) => Boolean(s.label));
  if (!useText) for (const s of shots) { s.label = null; s.placeName = null; }
  const totalSeconds = Math.round((shots.reduce((sum, s) => sum + s.duration, 0) - TRANSITION * (shots.length - 1)) * 10) / 10;
  const musicCandidates = pickMusic(registry, catalogue);
  if (!musicCandidates.length) throw new Error("No unused music track left in the catalogue.");
  const track = musicCandidates[0];
  const featureWords = [];
  for (const s of shots) {
    const word = s.feature ?? featureFor(s.title).toLowerCase();
    if (!featureWords.includes(word)) featureWords.push(word);
  }
  const featureLine = featureWords.length > 1 ? `${featureWords.slice(0, -1).join(", ")} and ${featureWords[featureWords.length - 1]}` : featureWords[0];
  const titleHook = `Places in ${place} that look unreal`;
  const hook = useText ? titleHook : null;
  const uploadTitle = (useText
    ? `${titleHook} | 4K #shorts`
    : `${place} in 4K | ${featureLine.replace(/\b\w/g, (c) => c.toUpperCase())} — Scenic Shorts`).slice(0, 100);
  const description = [
    useText
      ? `${titleHook}: ${shots.map((s) => s.placeName).join(", ")}. A ${Math.max(8, Math.round(totalSeconds))}-second look at real places in ${place}.`
      : `A ${Math.max(8, Math.round(totalSeconds))}-second look at ${featureLine} in ${place}.`,
    `Real 4K UHD vertical film, clean colour grade and soft music. #shorts #${placeKey.replace(/-/g, "")}`,
  ].join("\n");
  const tags = [
    "shorts", "4k shorts", "nature shorts", "travel shorts", "scenic shorts", "vertical video",
    `${place.toLowerCase()} 4k`, `${place.toLowerCase()} shorts`, `${place.toLowerCase()} nature`, `${place.toLowerCase()} travel`,
    `${place.toLowerCase()} 4k video`, "places that look unreal", "nature 4k", "4k video ultra hd", "4k uhd",
    "4k vertical", "9:16", "clean nature", "relaxing shorts", "wildlife shorts", "short nature film",
    "4k oled test", "4k tv screen test", "nature relaxation", "calm nature", "cinematic nature", "drift into nature",
    ...featureWords.map((w) => `${w} 4k`),
    ...featureWords.map((w) => `${w} ${place.toLowerCase()}`),
  ].filter((v, i, a) => a.indexOf(v) === i).slice(0, 40);
  const hashtags = ["#shorts", "#4k", "#nature", `#${placeKey.replace(/-/g, "")}`, "#travel", "#relaxing"];
  const music = {
    trackId: track.trackId,
    title: track.title,
    artist: track.artist,
    localPath: track.localPath,
    downloadUrl: track.downloadUrl,
    sha256: track.sha256 ?? null,
    durationSeconds: track.durationSeconds ?? null,
    license: track.license?.name ?? track.license ?? "Mixkit Stock Music Free License",
    attributionText: track.attributionText ?? null,
  };
  return {
    slug,
    kind,
    place,
    placeKey,
    hook,
    uploadTitle,
    description,
    tags,
    hashtags,
    categoryId: "15",
    shots,
    useText,
    totalSeconds,
    music,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    transition: TRANSITION,
    grade: { contrast: 1.10, saturation: 1.28, brightness: 0.005, gamma: 0.99, tint: "teal" },
    plannedAt: new Date().toISOString(),
    date: new Date().toISOString().slice(0, 10),
  };
}

/** PLAN: choose 3 shots, hook, labels, grade, music and write the plan. */
async function planStage(state, registry, catalogue, options) {
  if (!state.research?.clips?.length) {
    state.stage = "idle";
    await saveState(state);
    throw new Error("No research clips in state. Run the research stage first.");
  }
  const place = state.research.place;
  const placeKey = state.research.placeKey;
  // A daily Short published after research may already have used some clips.
  const usedIds = new Set(registry.usedClips.map((c) => String(c.id)));
  const freshClips = state.research.clips.filter((c) => !usedIds.has(String(c.id)));
  let plan;
  try {
    plan = buildPlanFromClips({
      registry,
      catalogue,
      place,
      placeKey,
      clips: freshClips,
      kind: "super",
      slug: nextSlug(registry, options.slug, "nature-shorts-vol"),
      maxShots: 3,
      maxShot: MAX_SHOT,
    });
  } catch (error) {
    state.stage = "idle";
    state.research = null;
    await saveState(state);
    throw error;
  }
  state.plan = plan;
  state.stage = "planned";
  await saveState(state);
  console.log(`Plan: ${plan.slug} | ${place} | ${plan.shots.length} shots | ${plan.totalSeconds}s | music "${plan.music.title}" by ${plan.music.artist}`);
  console.log(`  hook: ${plan.hook}`);
  console.log(`  labels: ${plan.shots.map((s) => s.label).join(" | ")}`);
}

/** Quick research for the daily Short: one place, first query, page 1 only. */
async function quickResearchClips(place, used) {
  const found = [];
  for (const query of place.queries.slice(0, 3)) {
    const items = await pexelsPortraitSearch(query, 1);
    if (!items.length) continue;
    const beforeQuery = found.length;
    for (const item of items) {
      const a = item.attributes ?? item;
      const id = String(a.id ?? item.id ?? "");
      if (!id || used.has(id) || found.some((c) => c.id === id)) continue;
      const file = verticalFile(a);
      if (!file) continue;
      const duration = Number(a.duration) || 0;
      if (duration < 4.5 || duration > 90) continue;
      const title = String(a.title || a.description || `${query} clip ${id}`).replace(/\s+/g, " ").trim().slice(0, 110);
      if (OFF_TOPIC.test(title)) continue;
      const user = a.user ?? {};
      found.push({
        id,
        query,
        title,
        duration: Math.round(duration * 10) / 10,
        downloadUrl: file.link,
        width: Number(file.width),
        height: Number(file.height),
        sourcePage: `https://www.pexels.com/video/${a.slug ?? "video"}-${id}/`,
        author: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Pexels creator",
      });
      used.add(id);
      if (found.length - beforeQuery >= 5) break;
    }
    await sleep(250);
  }
  found.sort((a, b) => clipScore(b, place) - clipScore(a, place));
  return found.slice(0, 6);
}

/**
 * DAILY: one quick clean Short each day (around 9 seconds, 2 shots).
 * This is skipped on a day when the bigger super Short publishes, so the
 * channel still posts one Short per day, and every 3rd day it is the super one.
 */
async function dailyShort(superState, registry, catalogue, options) {
  const today = new Date().toISOString().slice(0, 10);
  const state = await loadState(DAILY_STATE_FILE);
  if (state.plan && state.plan.date && state.plan.date !== today) {
    state.plan = null;
    state.research = null;
    state.stage = "idle";
    await saveState(state, DAILY_STATE_FILE);
  }
  if (state.stage === "rendered" && state.plan) {
    const result = await publishStage(state, registry, options, DAILY_STATE_FILE);
    if (result?.published) {
      state.lastDate = today;
      await saveState(state, DAILY_STATE_FILE);
    }
    return result?.published ?? false;
  }
  if (state.stage === "planned" && state.plan) {
    await renderStage(state, registry, options, DAILY_STATE_FILE);
    const result = await publishStage(state, registry, options, DAILY_STATE_FILE);
    if (result?.published) {
      state.lastDate = today;
      await saveState(state, DAILY_STATE_FILE);
    }
    return result?.published ?? false;
  }
  if (state.lastDate === today && !options.force) {
    console.log(`Daily Short already posted today (${today}).`);
    return false;
  }
  const place = choosePlace(registry, state, options.place);
  if (!place) throw new Error(`Unknown place: ${options.place}`);
  console.log(`Daily Short: ${place.name}`);
  const used = new Set([
    ...registry.usedClips.map((c) => String(c.id)),
    ...(superState.research?.clips?.map((c) => String(c.id)) ?? []),
    ...(await localKnownIds()),
  ]);
  const clips = await quickResearchClips(place, used);
  if (clips.length < 2) throw new Error(`No fresh vertical 4K clips found for the daily Short in ${place.name}.`);
  const plan = buildPlanFromClips({
    registry,
    catalogue,
    place: place.name,
    placeKey: place.key,
    clips,
    kind: "daily",
    slug: nextSlug(registry, null, "nature-shorts-daily"),
    maxShots: 2,
    maxShot: 4.8,
  });
  state.plan = plan;
  state.research = { placeKey: place.key, place: place.name, clips };
  state.stage = "planned";
  await saveState(state, DAILY_STATE_FILE);
  console.log(`Daily plan: ${plan.slug} | ${place.name} | ${plan.shots.length} shots | ${plan.totalSeconds}s | music "${plan.music.title}" by ${plan.music.artist}`);
  await renderStage(state, registry, options, DAILY_STATE_FILE);
  const result = await publishStage(state, registry, options, DAILY_STATE_FILE);
  if (result?.published) {
    state.lastDate = today;
    await saveState(state, DAILY_STATE_FILE);
  }
  return result?.published ?? false;
}

async function downloadFile(url, file) {
  const r = await run("curl", ["-sS", "-L", "--fail", "--max-time", "1800", "--max-filesize", String(MAX_CLIP_MB * 1024 * 1024), "-A", UA, "-o", file, url], { quiet: true });
  if (r.code !== 0) throw new Error(`download failed: ${String(r.stderr || "network").slice(0, 80)}`);
}

async function ensureMusicFile(track) {
  const dest = path.resolve(ROOT, track.localPath || `assets/music/shorts/${track.trackId}.mp3`);
  if ((await exists(dest)) && track.sha256) {
    const hash = createHash("sha256").update(await readFile(dest)).digest("hex");
    if (hash === track.sha256) return dest;
  }
  if ((await exists(dest)) && !track.sha256) return dest;
  await mkdir(path.dirname(dest), { recursive: true });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await downloadFile(track.downloadUrl, dest);
      if (track.sha256) {
        const hash = createHash("sha256").update(await readFile(dest)).digest("hex");
        if (hash !== track.sha256) throw new Error("SHA-256 mismatch");
      }
      return dest;
    } catch (error) {
      await unlink(dest).catch(() => {});
      if (attempt === 3) throw error;
      await sleep(1200 * attempt);
    }
  }
  throw new Error("Music download failed");
}

function motionFilter(motion, width, height, duration) {
  const padW = Math.round((width * 1.08) / 2) * 2;
  const padH = Math.round((height * 1.08) / 2) * 2;
  const vertical = motion === "drift_up" || motion === "drift_down";
  const firstLow = motion === "pan_left" || motion === "drift_up";
  const start = firstLow ? 0.75 : 0.25;
  const end = firstLow ? 0.25 : 0.75;
  const move = `(${start}+(${end}-${start})*min(1,t/${Math.max(1, duration).toFixed(2)}))`;
  if (vertical) return `scale=${padW}:${padH}:flags=lanczos,crop=${width}:${height}:x='(iw-ow)/2':y='(ih-oh)*${move}'`;
  return `scale=${padW}:${padH}:flags=lanczos,crop=${width}:${height}:x='(iw-ow)*${move}':y='(ih-oh)/2'`;
}

function gradeFilter(grade) {
  const eqParts = [
    `contrast=${grade?.contrast ?? 1.08}`,
    `saturation=${grade?.saturation ?? 1.26}`,
    `gamma=${grade?.gamma ?? 0.985}`,
    `brightness=${grade?.brightness ?? 0.015}`,
  ];
  // Clean blue-green reference look: rich turquoise and green, warm highlights.
  const tint = "colorbalance=rs=-0.04:bs=0.07:rm=0.01:bm=0.0:rh=0.025:bh=-0.04";
  return [`eq=${eqParts.join(":")}`, tint, "unsharp=5:5:0.45"];
}

async function renderShotSegment({ shot, index, file, segFile, width, height, fps, grade }) {
  const sourceDuration = Math.min(shot.duration * shot.speed, Math.max(2.0, shot.sourceDuration ?? shot.duration * shot.speed));
  const outDuration = sourceDuration / shot.speed;
  const vf = [
    motionFilter(shot.motion, width, height, sourceDuration),
    `setpts=PTS/${shot.speed}`,
    `minterpolate=fps=${fps}:mi_mode=blend:scd=none`,
    ...gradeFilter(grade),
    "format=yuv420p",
  ].join(",");
  const preset = process.env.SHORTS_X264_PRESET || "medium";
  const crf = process.env.SHORTS_X264_CRF || "16";
  const result = await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-ss", String(shot.at),
    "-t", sourceDuration.toFixed(2),
    "-i", file,
    "-an", "-vf", vf,
    "-r", String(fps),
    "-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p",
    "-threads", "4", "-video_track_timescale", "30000",
    segFile,
  ]);
  if (result.code !== 0) throw new Error(`Shot ${index + 1} render failed: ${result.stderr.slice(-300)}`);
  console.log(`  shot ${index + 1}/${shot.count} ${outDuration.toFixed(1)}s x${shot.speed} ${shot.motion} - ${path.basename(file)}`);
  return { ...shot, duration: Math.round(outDuration * 100) / 100, segment: segFile, file };
}

/** RENDER: clips + music -> 1080x2160 Short, overlays, cover, provenance, brief. */
async function renderStage(state, registry, options, stateFile = STATE_FILE) {
  const plan = state.plan;
  if (!plan) throw new Error("No plan in state. Run the plan stage first.");
  const slug = plan.slug;
  const outDir = path.join(OUT_ROOT, slug);
  const workDir = path.join(options.work, slug);
  const segDir = path.join(workDir, "segments");
  for (const dir of [outDir, workDir, segDir, ART_DIR, CLIP_DIR]) await mkdir(dir, { recursive: true });

  // Already rendered? Reuse (for a publish retry on the next day).
  const existingFile = path.join(outDir, `${slug}-2160p.mp4`);
  const existingProvenance = await readJson(path.join(outDir, "provenance.json"), null);
  if (state.stage === "rendered" && (await exists(existingFile)) && existingProvenance) {
    console.log(`Render already done for ${slug}. Trying publish only.`);
    return { plan, provenance: existingProvenance, renderedShots: [] };
  }

  // Download + validate the planned clips. If one fails, use the next research candidate.
  await mkdir(CLIP_DIR, { recursive: true });
  const candidates = [...plan.shots, ...(state.research?.clips ?? []).filter((c) => !plan.shots.some((s) => s.id === c.id))];
  const renderedShots = [];
  const usedIds = new Set();
  const usedFeatures = new Set();
  const plannedMax = Math.max(2, Math.min(3, plan.shots?.length ?? 3));
  for (const candidate of candidates) {
    if (renderedShots.length >= plannedMax) break;
    if (usedIds.has(candidate.id)) continue;
    const file = path.join(CLIP_DIR, `Pexels-${candidate.id}.mp4`);
    try {
      if (!(await exists(file))) await downloadFile(candidate.downloadUrl, file);
      const info = await probe(file);
      if (!info || info.width < WIDTH || info.height < HEIGHT || info.height < info.width) throw new Error(`not vertical Full HD+ (${info?.width}x${info?.height})`);
      const at = candidate.at ?? 0.2;
      const wantOut = Math.min(MAX_SHOT, Number(candidate.duration) || MAX_SHOT);
      const sourceDuration = Math.min(wantOut * SPEED, info.duration - at - 0.35);
      const out = Math.min(wantOut, sourceDuration / SPEED);
      if (out < MIN_SHOT) throw new Error(`too short (${info.duration.toFixed(1)}s)`);
      const count = plannedMax;
      const spec = PLACES.find((p) => p.key === plan.placeKey) ?? null;
      renderedShots.push({
        ...candidate,
        title: candidate.title ?? `Pexels clip ${candidate.id}`,
        label: "label" in candidate ? candidate.label : (plan.useText === false ? null : (realPlaceFor(candidate, spec) ? realPlaceFor(candidate, spec).toUpperCase() : null)),
        at,
        speed: SPEED,
        duration: Math.round(out * 10) / 10,
        sourceDuration: Math.round(out * SPEED * 100) / 100,
        motion: candidate.motion ?? "pan_right",
        clipFile: file,
        absPath: file,
        count,
        width: info.width,
        height: info.height,
        license: "Pexels License",
        sourcePage: candidate.sourcePage ?? null,
        author: candidate.author ?? "Pexels creator",
        pexelsId: candidate.id,
      });
      usedIds.add(candidate.id);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`  skip Pexels-${candidate.id}: ${String(error.message).slice(0, 90)}`);
    }
  }
  if (renderedShots.length < 2) throw new Error("Fewer than 2 valid vertical clips downloaded. Stop for this run.");

  const musicFile = await ensureMusicFile(plan.music);
  const total = Math.round((renderedShots.reduce((sum, s) => sum + s.duration, 0) - TRANSITION * (renderedShots.length - 1)) * 100) / 100;

  // Overlay cards: only real place labels + hook. When any shot has no real
  // place name, the Short has no text at all (clean reference style).
  const useText = Boolean(plan.hook) && renderedShots.every((s) => s.label);
  if (!useText) for (const s of renderedShots) s.label = null;
  const artRun = await run("python", [
    path.join(ROOT, "deploy", "make-shorts-art.py"),
    "--mode", "overlay",
    "--hook", useText ? plan.hook : "",
    "--labels", useText ? renderedShots.map((s) => s.label).join("|") : "",
    "--out-dir", ART_DIR,
  ]);
  if (artRun.code !== 0) throw new Error(`Overlay art failed: ${artRun.stderr.slice(-300)}`);

  // Render each shot.
  const segments = [];
  for (let i = 0; i < renderedShots.length; i += 1) {
    const shot = renderedShots[i];
    const segFile = path.join(segDir, `shot-${String(i + 1).padStart(2, "0")}.mp4`);
    try {
      segments.push(await renderShotSegment({ shot, index: i, file: shot.absPath, segFile, width: WIDTH, height: HEIGHT, fps: FPS, grade: plan.grade }));
    } catch (error) {
      console.log(`  shot ${i + 1} failed: ${String(error.message).slice(0, 120)}`);
    }
  }
  if (segments.length < 2) throw new Error("Fewer than 2 shots rendered. Stop for this run.");
  const finalTotal = Math.round((segments.reduce((sum, s) => sum + s.duration, 0) - TRANSITION * (segments.length - 1)) * 100) / 100;

  // Compose final: crossfades + hook/label overlays + clean music master.
  const starts = [];
  let cursor = 0;
  for (const seg of segments) {
    starts.push(cursor);
    cursor += seg.duration - TRANSITION;
  }
  const ends = segments.map((s, i) => starts[i] + s.duration);
  const hookEnd = Math.min(2.7, Math.max(1.8, finalTotal * 0.22));
  const overlays = [];
  if (useText) {
    const hookFile = path.join(ART_DIR, "hook.png");
    if (await exists(hookFile)) overlays.push({ file: hookFile, start: 0.15, end: hookEnd });
    for (let i = 0; i < segments.length; i += 1) {
      const labelFile = path.join(ART_DIR, `label-${i + 1}.png`);
      const start = i === 0 ? Math.max(hookEnd + 0.15, starts[0] + 0.45) : starts[i] + 0.35;
      const end = ends[i] - 0.3;
      if (end - start >= 0.8 && segments[i].label && (await exists(labelFile))) overlays.push({ file: labelFile, start, end });
    }
  }

  const inputs = [];
  for (const seg of segments) inputs.push("-i", seg.segment);
  const overlayStartIndex = segments.length;
  for (const ov of overlays) inputs.push("-loop", "1", "-framerate", String(FPS), "-t", finalTotal.toFixed(2), "-i", ov.file);
  const musicIndex = overlayStartIndex + overlays.length;
  inputs.push("-i", musicFile);

  const parts = [];
  let prev = "[0:v]";
  let offset = 0;
  for (let i = 1; i < segments.length; i += 1) {
    offset += segments[i - 1].duration - TRANSITION;
    const label = `[xf${i}]`;
    parts.push(`${prev}[${i}:v]xfade=transition=fade:duration=${TRANSITION}:offset=${offset.toFixed(3)}${label}`);
    prev = label;
  }
  for (let j = 0; j < overlays.length; j += 1) {
    const ov = overlays[j];
    const idx = overlayStartIndex + j;
    const out = `[ov${j}]`;
    parts.push(`[${idx}:v]format=rgba,fade=t=in:st=${ov.start.toFixed(2)}:d=0.35:alpha=1,fade=t=out:st=${Math.max(0, ov.end - 0.35).toFixed(2)}:d=0.35:alpha=1${out}`);
    const next = `[v${j}]`;
    parts.push(`${prev}${out}overlay=0:0:enable='between(t,${ov.start.toFixed(2)},${ov.end.toFixed(2)})'${next}`);
    prev = next;
  }
  parts.push(`${prev}fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, finalTotal - 0.35).toFixed(2)}:d=0.35,format=yuv420p[vout]`);
  parts.push(`[${musicIndex}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${finalTotal.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.4,afade=t=out:st=${Math.max(0, finalTotal - 1.2).toFixed(2)}:d=1.2,loudnorm=I=-14:TP=-1.0:LRA=9[aout]`);

  const outFile = path.join(outDir, `${slug}-2160p.mp4`);
  const preset = process.env.SHORTS_FINAL_PRESET || "medium";
  const crf = process.env.SHORTS_FINAL_CRF || "17";
  const compose = await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    ...inputs,
    "-filter_complex", parts.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p", "-r", String(FPS),
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart", "-shortest",
    outFile,
  ]);
  if (compose.code !== 0) throw new Error(`Final compose failed: ${compose.stderr.slice(-400)}`);

  // Clean cover image (9:16) for YouTube Shorts. Take the frame from the raw
  // graded hero shot (no burned-in hook or label text), so the cover text is
  // painted only once.
  const heroIndex = 0;
  const coverAt = Math.max(0.6, Math.min(2.4, segments[heroIndex].duration * 0.4));
  const coverBase = path.join(outDir, `${slug}-thumb-a`);
  // Clean, text-free cover frame, like the reference Shorts.
  const coverRun = await run("python", [
    path.join(ROOT, "deploy", "make-shorts-art.py"),
    "--mode", "cover",
    "--video", segments[heroIndex].segment,
    "--at", coverAt.toFixed(2),
    "--title", "",
    "--subtitle", "",
    "--tag", "",
    "--channel", "",
    "--out", coverBase,
  ]);
  if (coverRun.code !== 0) console.log(`Cover failed: ${coverRun.stderr.slice(-200)}`);
  const coverFile = `${coverBase}.jpg`;

  const provenance = {
    schemaVersion: 1,
    kind: "nature-short",
    slug,
    uploadTitle: plan.uploadTitle,
    createdAt: new Date().toISOString(),
    resolution: `${WIDTH}x${HEIGHT}`,
    fps: FPS,
    durationSeconds: Math.round((segments.reduce((sum, s) => sum + s.duration, 0) - TRANSITION * (segments.length - 1)) * 1000) / 1000,
    shots: segments.map((s, i) => ({
      file: path.relative(ROOT, s.file).replaceAll("\\", "/"),
      title: s.title,
      author: s.author,
      license: s.license,
      sourcePage: s.sourcePage,
      startSeconds: Math.round(starts[i] * 100) / 100,
      durationSeconds: s.duration,
      sourceAt: s.at,
      motion: s.motion,
    })),
    output: { file: path.relative(ROOT, outFile).replaceAll("\\", "/"), exists: await exists(outFile) },
    music: {
      trackId: plan.music.trackId,
      title: plan.music.title,
      artist: plan.music.artist,
      license: plan.music.license,
      attributionText: plan.music.attributionText,
    },
    thumbnails: (await exists(coverFile)) ? [{ file: path.relative(ROOT, coverFile).replaceAll("\\", "/"), shot: 1 }] : [],
  };
  if (await exists(outFile)) provenance.output.bytes = (await stat(outFile)).size;

  const brief = {
    schemaVersion: 1,
    format: "short",
    slug,
    channel: { slug: "into-nature", handle: "@Into_Nature12", name: "Drift Into Nature" },
    channelName: "DRIFT INTO NATURE",
    uploadTitle: plan.uploadTitle,
    description: plan.description,
    tags: plan.tags,
    hashtags: plan.hashtags,
    categoryId: plan.categoryId ?? "15",
    output: { width: WIDTH, height: HEIGHT, fps: FPS },
    music: plan.music,
    shots: segments.map((s) => ({ clip: s.id, title: s.title, duration: s.duration })),
  };

  await writeFile(path.join(outDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  await writeFile(path.join(outDir, `${slug}.brief.json`), `${JSON.stringify(brief, null, 2)}\n`, "utf8");
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(path.join(CONFIG_DIR, `${slug}.json`), `${JSON.stringify(brief, null, 2)}\n`, "utf8");

  // Free disk: source clips are no longer needed after render.
  for (const seg of segments) await unlink(seg.absPath).catch(() => {});

  state.plan = { ...plan, rendered: { totalSeconds: provenance.durationSeconds, cover: (await exists(coverFile)) ? path.relative(ROOT, coverFile).replaceAll("\\", "/") : null, outFile: provenance.output.file } };
  state.stage = "rendered";
  await saveState(state, stateFile);
  console.log(`Rendered ${slug}: ${provenance.durationSeconds.toFixed(1)}s ${WIDTH}x${HEIGHT}@${FPS}, ${segments.length} shots, cover ${(await exists(coverFile)) ? "yes" : "no"}`);
  console.log(`  video file: ${provenance.output.file}`);
  console.log(`  cover file: ${(await exists(coverFile)) ? path.relative(ROOT, coverFile).replaceAll("\\", "/") : "none"}`);
  return { plan: state.plan, provenance, renderedShots: segments };
}

async function publishStage(state, registry, options, stateFile = STATE_FILE) {
  const plan = state.plan;
  if (!plan) throw new Error("No plan to publish.");
  const slug = plan.slug;
  const outDir = path.join(OUT_ROOT, slug);
  const provenance = await readJson(path.join(outDir, "provenance.json"), null);
  if (!provenance) throw new Error(`Missing provenance for ${slug}. Render first.`);
  const liveGate = process.env.NATURE_LIVE === "true";
  if (!options.publish || !liveGate) {
    console.log(`Publishing skipped (--publish ${options.publish ? "given" : "missing"}, NATURE_LIVE=${liveGate}).`);
    return { published: false };
  }
  const cover = provenance.thumbnails?.[0]?.file ? path.join(ROOT, provenance.thumbnails[0].file) : null;
  const args = ["deploy/publish-premium.mjs", "--slug", slug, "--live"];
  if (cover && (await exists(cover))) args.push("--thumb", cover);
  const publishedRun = await run(process.execPath, args, { env: { ...process.env, NATURE_LIVE: "true" } });
  if (publishedRun.code !== 0) throw new Error(`Upload failed: ${publishedRun.stderr.slice(-300)}`);
  const report = await readJson(path.join(outDir, "publish-report.json"), null);
  if (!report?.videoId) throw new Error("Upload finished without a video id.");
  console.log(`Published: ${report.url}`);

  // Update the shared registry so no clip, music track or place is reused blindly.
  for (const shot of provenance.shots ?? []) {
    const id = String(shot.file.match(/Pexels-(\d+)/)?.[1] ?? "");
    if (id && !registry.usedClips.some((c) => String(c.id) === id)) registry.usedClips.push({ kind: "pexels", id, usedIn: slug });
  }
  registry.usedMusic.push({ trackId: plan.music.trackId, title: plan.music.title, usedIn: slug });
  const shortRecord = {
    slug,
    kind: plan.kind ?? "super",
    title: plan.uploadTitle,
    videoId: report.videoId,
    url: report.url,
    publishedAt: report.publishedAt ?? new Date().toISOString(),
    durationSeconds: provenance.durationSeconds,
    place: plan.place,
    placeKey: plan.placeKey,
    music: plan.music.trackId,
  };
  registry.shorts = (registry.shorts ?? []).filter((s) => s.slug !== slug);
  registry.shorts.push(shortRecord);
  registry.updatedAt = new Date().toISOString();
  await writeFile(REGISTRY_FILE, `${JSON.stringify(registry, null, 2)}\n`, "utf8");

  state.stage = "published";
  state.history ??= [];
  state.history.push(shortRecord);
  state.lastPublishedAt = shortRecord.publishedAt;
  state.plan = null;
  state.research = null;
  if (plan.kind === "daily") state.lastDate = new Date().toISOString().slice(0, 10);
  await saveState(state, stateFile);

  await mkdir(path.join(ROOT, "exports", "shorts"), { recursive: true });
  await writeFile(path.join(ROOT, "exports", "shorts", `${slug}.report.json`), `${JSON.stringify({ scheme: 1, slug, ...shortRecord, report }, null, 2)}\n`, "utf8");
  return { published: true, report };
}

function cycleDay(state, now = Date.now()) {
  if (!state.cycleStart) {
    state.cycleStart = new Date(now).toISOString();
    return 0;
  }
  return Math.floor((now - Date.parse(state.cycleStart)) / DAY_MS);
}

/** Auto: super cycle stages each day, plus one quick daily Short unless the super Short posts today. */
async function autoStage(state, registry, catalogue, options) {
  let day = cycleDay(state);
  let superPublished = false;
  if (state.stage === "published" && day >= CYCLE_DAYS) {
    console.log(`Super cycle finished (${CYCLE_DAYS} days). Start a new super Short cycle.`);
    state.cycleStart = new Date().toISOString();
    state.stage = "idle";
    state.research = null;
    state.plan = null;
    day = 0;
    await saveState(state);
  }
  if (state.stage === "rendered") {
    const result = await publishStage(state, registry, options);
    superPublished = result?.published === true;
  } else if (state.stage === "planned") {
    if (day < 2 && !options.force) {
      console.log(`Super Short planned. Render day is day 2 (now day ${day}).`);
    } else {
      await renderStage(state, registry, options);
      const result = await publishStage(state, registry, options);
      superPublished = result?.published === true;
    }
  } else if (state.stage === "research-done") {
    if (day < 1 && !options.force) {
      console.log(`Super Short research done. Plan day is day 1 (now day ${day}).`);
    } else {
      await planStage(state, registry, catalogue, options);
      if (day >= 2) {
        await renderStage(state, registry, options);
        const result = await publishStage(state, registry, options);
        superPublished = result?.published === true;
      }
    }
  } else if (state.stage !== "published") {
    await researchStage(state, registry, options);
    if (options.stage === "all") {
      await planStage(state, registry, catalogue, options);
      await renderStage(state, registry, options);
      const result = await publishStage(state, registry, options);
      superPublished = result?.published === true;
    }
  } else {
    console.log(`Super Short already posted for this cycle. Next cycle starts in ${Math.max(0, CYCLE_DAYS - day)} day(s).`);
  }

  // One Short every day: the quick daily Short fills the research and plan days.
  if (!superPublished) {
    await dailyShort(state, registry, catalogue, options);
  } else {
    console.log("Super Short posted today. No daily Short needed today.");
  }
}

async function main(argv) {
  const options = parseArgs(argv);
  const env = process.env;
  const registry = await loadRegistry();
  const catalogue = await readJson(CATALOG_FILE, { tracks: [] });
  const state = await loadState();
  console.log(`Shorts pipeline: stage=${options.stage ?? (options.auto ? "auto" : "none")} cycleStart=${state.cycleStart ?? "-"} stageState=${state.stage} liveGate=${env.NATURE_LIVE === "true"}`);

  if (options.stage === "research") {
    await researchStage(state, registry, options);
    return;
  }
  if (options.stage === "plan") {
    await planStage(state, registry, catalogue, options);
    return;
  }
  if (options.stage === "render") {
    await renderStage(state, registry, options);
    await publishStage(state, registry, options);
    return;
  }
  if (options.stage === "publish") {
    await publishStage(state, registry, options);
    return;
  }
  if (options.stage === "daily") {
    await dailyShort(state, registry, catalogue, options);
    return;
  }
  if (options.stage === "all" || options.auto) {
    await autoStage(state, registry, catalogue, options);
    return;
  }
  console.log("Usage: node deploy/nature-shorts.mjs --auto --publish | --stage research|plan|render|publish|daily|all");
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
