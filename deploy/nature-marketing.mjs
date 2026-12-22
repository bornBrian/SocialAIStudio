#!/usr/bin/env node
/**
 * Drift Into Nature — daily 4K marketing brain (zero cost, runs in the cloud).
 *
 * Every day, before the film is made, this tool:
 *   1. Reads the channel's own videos (views, likes, comments, best title).
 *   2. Scans current top 4K nature videos on YouTube for the words that win
 *      views right now (trend keywords).
 *   3. Compares today with the saved history and learns what is rising.
 *   4. Writes data/nature/marketing/plan.json. The film pipeline reads this
 *      file the same morning and puts the best honest keywords into the next
 *      film's tags and description. The live workflow reads the new film
 *      title from the registry.
 *   5. Saves the learning history (data/nature/marketing/learnings.json) and a
 *      short daily report.
 *
 * Only the YouTube Data API is used (OAuth token from NATURE_YOUTUBE_*).
 * Nothing is uploaded, deleted or changed on YouTube by this tool.
 *
 * Usage:
 *   node deploy/nature-marketing.mjs
 *   node deploy/nature-marketing.mjs --queries "4k nature film,nature sounds 4k"
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { refreshYouTubeAccessToken } from "../services/publisher/src/live.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MKT_DIR = path.join(ROOT, "data", "nature", "marketing");
const LEARNINGS_FILE = path.join(MKT_DIR, "learnings.json");
const PLAN_FILE = path.join(MKT_DIR, "plan.json");
const REPORT_DIR = path.join(MKT_DIR, "reports");
const EXPORT_DIR = path.join(ROOT, "exports", "marketing");
const API = "https://www.googleapis.com/youtube/v3";

const DEFAULT_QUERIES = [
  "4k nature film",
  "nature relaxation films 4k",
  "rain sounds for sleeping",
  "night rain sounds",
  "4k nature video ultra hd",
  "forest rain sounds",
];
// Real search demand: YouTube/Google autocomplete per country (no key needed).
// The order of the suggestions shows what people search most right now.
const AUTOCOMPLETE_SEEDS = [
  "4k nature", "nature relaxation", "rain sounds", "rain sounds for sleeping", "night rain",
  "sleep sounds", "forest rain", "ocean waves 4k", "waterfall 4k", "4k screensaver", "nature asmr", "cozy rain",
];
const AUTOCOMPLETE_REGIONS = ["US", "GB", "CA", "AU", "IN", "KE", "DE", "ZA"];
const AUTOCOMPLETE_SKIP = /\b(anime|space|fire|car|baby|babies|kids|toddler|song|songs|shark|slime|mouth|tapping|cooking|halloween|cyberpunk|fish|orange|bubbles|mac|pc|wallpaper|human nature)\b/i;
// Hooks that win views in the niche. Only honest hooks are put into our titles.
// "rain" words need real rain in the film; those are added by the film script.
const HOOK_RULES = [
  { label: "Deep Sleep", re: /deep sleep|fall asleep|asleep fast|sleep fast|insomnia|sleep in \d+ min/i, usable: true },
  { label: "Stress Relief", re: /stress|anxiety|cortisol|calm mind|healing/i, usable: true },
  { label: "Study & Focus", re: /study|focus|concentration|deep work/i, usable: true },
  { label: "No Talking", re: /no talking|no talk/i, usable: true },
  { label: "Soft Rain", re: /soft rain|rain sounds|heavy rain|rain\b/i, usable: false, scene: "rain" },
  { label: "Thunderstorm", re: /thunder|storm/i, usable: false, scene: "rain" },
  { label: "Cozy Cabin", re: /cozy|cabin|fireplace|campfire/i, usable: false, scene: "cozy" },
  { label: "Ocean Waves", re: /ocean|waves/i, usable: false, scene: "ocean" },
  { label: "No Ads", re: /no ads|no mid ads|no midroll/i, usable: false },
];
const SCENE_PHRASE_RE = /(rain|thunder|ocean|wave|waterfall|forest|winter|snow|christmas|fireplace|cabin|campfire)/i;
const STOPWORDS = new Set(
  (
    "a an and are as at be been but by for from has have in into is it its of on or that the their this to was were with your you our we " +
    "video videos watch hd uhd ultra film films movie movies full length long 2024 2025 2026 new best top hq hour hours minute minutes min " +
    "channel official youtube subscribe like share"
  ).split(/\s+/),
);
// Words that are always honest for any calm, no-talk 4K nature film.
// Scene words (winter, fireplace, ocean...) are NOT here: a tag like "winter 4k"
// is only honest if the film really shows winter. The film script adds scene
// words from the real clips.
const HONEST = new Set([
  "relaxing", "relax", "sleep", "calm", "ambient", "ambience", "soothing", "peaceful", "tranquil",
  "stress", "relief", "meditation", "study", "focus", "screensaver", "oled", "tv", "asmr", "music", "piano",
]);
const WORD_LABELS = { oled: "4K OLED screens", tv: "4K TVs", music: "calm music", sleep: "sleep", study: "study", focus: "focus", stress: "stress relief", relief: "stress relief", relaxing: "relaxing", calm: "calm", tv: "4K TVs" };
const KEYWORD_MAX_AGE_DAYS = 4;
// Keep only videos in our niche: calm 4K nature, relaxation and 4K TV/OLED demo videos.
const NICHE_HINT = /(nature|relax|sleep|meditat|forest|waterfall|ocean|mountain|lake|river|rain|snow|winter|sunset|sunrise|beach|waves?|island|jungle|wildlife|scenery|landscape|ambien|calm|peaceful|piano|natural|oled|4k tv|tv test)/i;
const OFF_NICHE = /\b(movie|movies|trailer|teaser|song|lyrics|episode|fight|shorts|status|remix|comedy|serial|drama|tamil|hindi|telugu|malayalam|kannada|bhojpuri|punjabi|news|highlights?|documentary|travel|fight)\b/i;

function isNicheVideo(title) {
  const text = String(title ?? "");
  return NICHE_HINT.test(text) && !OFF_NICHE.test(text);
}

function parseArgs(argv) {
  const options = { queries: DEFAULT_QUERIES };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--queries") {
      const list = String(argv[++i] ?? "").split(",").map((q) => q.trim()).filter(Boolean);
      if (list.length) options.queries = list.slice(0, 6);
    }
  }
  return options;
}

async function loadEnvFile(file) {
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

function readCreds() {
  const env = process.env;
  const pick = (name) => String(env[`NATURE_YOUTUBE_${name}`] ?? env[`YOUTUBE_${name}`] ?? "").trim();
  const creds = { clientId: pick("CLIENT_ID"), clientSecret: pick("CLIENT_SECRET"), refreshToken: pick("REFRESH_TOKEN") };
  if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    throw new Error("Missing NATURE_YOUTUBE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN.");
  }
  return creds;
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function apiGet(token, endpoint, params) {
  const url = `${API}/${endpoint}?${new URLSearchParams(params).toString()}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  if (!response.ok) {
    const reason = payload?.error?.errors?.[0]?.reason ?? "";
    throw new Error(`${endpoint} HTTP ${response.status} ${reason} ${payload?.error?.message ?? ""}`.trim());
  }
  return payload;
}

function words(title) {
  return String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function round(value, digits = 2) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Compare today's top words with the previous snapshot and list what is rising. */
function risingKeywords(previousScores, currentScores) {
  const rising = [];
  for (const item of currentScores) {
    const before = Number(previousScores?.[item.word] ?? 0);
    const delta = item.score - before;
    if (delta > 0.15) rising.push({ word: item.word, delta: round(delta), today: item.score, before: round(before) });
  }
  return rising.sort((a, b) => b.delta - a.delta).slice(0, 6);
}

async function channelSnapshot(token) {
  const channel = await apiGet(token, "channels", {
    part: "id,snippet,statistics,contentDetails",
    mine: "true",
  });
  const item = channel?.items?.[0] ?? null;
  if (!item) return null;
  const uploads = item.contentDetails?.relatedPlaylists?.uploads;
  let videos = [];
  if (uploads) {
    const list = await apiGet(token, "playlistItems", { part: "snippet,contentDetails", playlistId: uploads, maxResults: "10" });
    const ids = (list?.items ?? []).map((x) => x.contentDetails?.videoId).filter(Boolean);
    if (ids.length) {
      const details = await apiGet(token, "videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") });
      videos = (details?.items ?? []).map((v) => {
        const views = Number(v.statistics?.viewCount ?? 0);
        const likes = Number(v.statistics?.likeCount ?? 0);
        const comments = Number(v.statistics?.commentCount ?? 0);
        return {
          id: v.id,
          title: v.snippet?.title ?? "",
          publishedAt: v.snippet?.publishedAt ?? "",
          views,
          likes,
          comments,
          engagementRate: views > 0 ? round((likes + comments) / views, 4) : 0,
        };
      });
    }
  }
  const longForm = videos.filter((v) => !/#shorts?\b/i.test(v.title));
  const sorted = [...longForm].sort((a, b) => b.views - a.views);
  return {
    channelId: item.id,
    title: item.snippet?.title ?? "",
    subscribers: Number(item.statistics?.subscriberCount ?? 0),
    totalViews: Number(item.statistics?.viewCount ?? 0),
    videoCount: Number(item.statistics?.videoCount ?? 0),
    videos,
    topVideo: sorted[0] ?? null,
    weakestVideo: sorted.length > 1 ? sorted[sorted.length - 1] : null,
  };
}

async function trendScan(token, queries) {
  const publishedAfter = new Date(Date.now() - 30 * 86400_000).toISOString();
  const seen = new Set();
  const rows = [];
  const errors = [];
  for (const query of queries) {
    try {
      const res = await apiGet(token, "search", {
        part: "snippet",
        q: query,
        type: "video",
        order: "viewCount",
        videoDuration: "long",
        publishedAfter,
        relevanceLanguage: "en",
        maxResults: "15",
      });
      for (const entry of res?.items ?? []) {
        const id = entry.id?.videoId;
        if (!id || seen.has(id)) continue;
        const title = entry.snippet?.title ?? "";
        if (!isNicheVideo(title)) continue;
        seen.add(id);
        rows.push({
          id,
          title,
          channelTitle: entry.snippet?.channelTitle ?? "",
          publishedAt: entry.snippet?.publishedAt ?? "",
          query,
        });
      }
    } catch (error) {
      errors.push(`${query}: ${String(error.message).slice(0, 120)}`);
    }
  }
  // One videos.list call gives real view counts for all found videos.
  const views = new Map();
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const details = await apiGet(token, "videos", { part: "id,statistics", id: ids.slice(i, i + 50).join(",") });
      for (const v of details?.items ?? []) views.set(v.id, Number(v.statistics?.viewCount ?? 0));
    } catch (error) {
      errors.push(`videos.list: ${String(error.message).slice(0, 120)}`);
    }
  }
  for (const row of rows) row.views = views.get(row.id) ?? 0;
  rows.sort((a, b) => b.views - a.views);
  return { rows, errors };
}

function keywordScores(videos) {
  const scores = new Map();
  const appearances = new Map();
  for (const video of videos) {
    const weight = Math.log10((video.views ?? 0) + 10);
    for (const word of new Set(words(video.title))) {
      scores.set(word, (scores.get(word) ?? 0) + weight);
      appearances.set(word, (appearances.get(word) ?? 0) + 1);
    }
  }
  return [...scores.entries()]
    .map(([word, score]) => ({ word, score: round(score), appearances: appearances.get(word) ?? 0 }))
    .sort((a, b) => b.score - a.score);
}

function pickSafeKeywords(currentScores) {
  const picked = [];
  for (const item of currentScores) {
    if (!HONEST.has(item.word)) continue;
    // Skip words that are already fixed in every title of the channel.
    if (["nature", "4k", "relaxing", "film"].includes(item.word)) continue;
    picked.push(item.word);
    if (picked.length >= 6) break;
  }
  return picked;
}

function buildDescriptionLine(keywords) {
  const chosen = keywords.slice(0, 3).map((w) => WORD_LABELS[w] ?? w);
  if (!chosen.length) return "";
  const list = chosen.length === 1 ? chosen[0] : `${chosen.slice(0, -1).join(", ")} and ${chosen[chosen.length - 1]}`;
  return `Popular right now: ${list}. This film has real 4K nature scenes, soft music and no talking.`;
}

async function autocomplete(query, gl) {
  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&gl=${encodeURIComponent(gl)}&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = JSON.parse(await res.text());
    return Array.isArray(data?.[1]) ? data[1].map(String) : [];
  } catch {
    return [];
  }
}

/** Harvest real autocomplete search phrases in many countries and rank them. */
async function searchDemand(seeds, regions) {
  const found = new Map();
  for (const seed of seeds) {
    await Promise.all(
      regions.map(async (gl) => {
        const list = await autocomplete(seed, gl);
        list.slice(0, 10).forEach((raw, index) => {
          const phrase = String(raw).toLowerCase().replace(/\s+/g, " ").trim();
          if (phrase.length < 4 || phrase.length > 48) return;
          if (!NICHE_HINT.test(phrase) || OFF_NICHE.test(phrase) || AUTOCOMPLETE_SKIP.test(phrase)) return;
          const cur = found.get(phrase) ?? { phrase, regions: new Set(), bestRank: 99, score: 0 };
          cur.regions.add(gl);
          cur.bestRank = Math.min(cur.bestRank, index + 1);
          cur.score += 1 / (index + 1);
          found.set(phrase, cur);
        });
      }),
    );
  }
  return [...found.values()]
    .map((c) => ({ phrase: c.phrase, regions: c.regions.size, bestRank: c.bestRank, score: round(c.score) }))
    .sort((a, b) => b.regions - a.regions || b.score - a.score)
    .slice(0, 30);
}

/** Score the hook words that top-viewed rival titles use. */
function hookScores(rows) {
  return HOOK_RULES.map((rule) => {
    let score = 0;
    let count = 0;
    for (const row of rows) {
      if (!rule.re.test(row.title ?? "")) continue;
      score += Math.log10((row.views ?? 0) + 10);
      count += 1;
    }
    return { label: rule.label, usable: Boolean(rule.usable), score: round(score), videos: count };
  })
    .filter((h) => h.videos > 0)
    .sort((a, b) => b.score - a.score);
}

/** Build the title plan used by the film script for today's new film. */
function buildTitlePlan(phrases, hooks, rows) {
  const safeHooks = hooks.filter((h) => h.usable).map((h) => h.label);
  const hook = safeHooks[0] ?? "Deep Sleep";
  const secondHook = safeHooks.find((h) => h !== hook) ?? "";
  // A searched phrase we can put in a calm, no-talk nature film title as-is.
  // Skip short seed-only phrases ("4k nature") and scene phrases ("rain sounds"):
  // the title already says "in 4K" and must stay honest about today's real scenes.
  const honestRank = (p) => {
    let rank = 0;
    if (/relax|film|calm/i.test(p.phrase)) rank += 3;
    if (/asmr|sleep/i.test(p.phrase)) rank += 2;
    if (/4k/i.test(p.phrase)) rank += 1;
    if (p.phrase.length >= 14 && p.phrase.length <= 32) rank += 2;
    return rank + p.regions;
  };
  const honest = phrases
    .filter((p) => /nature|relax|sleep|calm|ambient/i.test(p.phrase) && !SCENE_PHRASE_RE.test(p.phrase) && p.phrase.length >= 10 && p.phrase.length <= 34)
    .sort((a, b) => honestRank(b) - honestRank(a) || b.score - a.score);
  return {
    formula: "{Hook} • {Scenes} in 4K | {Searched phrase} (No Talking)",
    hook,
    secondHook,
    hooks: safeHooks.slice(0, 6),
    searchPhrase: honest[0]?.phrase ?? "nature relaxation films",
    searchPhrases: phrases.slice(0, 20).map((p) => p.phrase),
    scenePhraseIdeas: phrases.filter((p) => SCENE_PHRASE_RE.test(p.phrase)).slice(0, 10).map((p) => p.phrase),
    winningTitles: rows.slice(0, 8).map((r) => `${r.title} — ${r.views} views (${r.channelTitle})`),
  };
}

function buildTips(channel, rising) {
  const tips = [];
  if (channel?.topVideo) {
    tips.push(`Best video so far: "${channel.topVideo.title}" (${channel.topVideo.views} views). Keep this title pattern.`);
  }
  if (channel?.weakestVideo) {
    tips.push(`Weakest recent video: "${channel.weakestVideo.title}" (${channel.weakestVideo.views} views). Avoid this title pattern.`);
  }
  if (channel?.videos?.length) {
    const withRate = channel.videos.filter((v) => v.views > 0 && !/#shorts?\b/i.test(v.title)).sort((a, b) => b.engagementRate - a.engagementRate);
    if (withRate[0]) tips.push(`Highest like and comment rate: "${withRate[0].title}" (${round(withRate[0].engagementRate * 100, 2)}%).`);
  }
  if (rising.length) {
    tips.push(`Rising search words: ${rising.map((r) => r.word).join(", ")}. Add them to tags and live titles today.`);
  }
  tips.push("Post the new film and start the live streams in the evening (East Africa Time) when viewers are awake.");
  return tips;
}

async function main(argv) {
  await loadEnvFile(path.join(ROOT, ".env.nature"));
  const options = parseArgs(argv);
  const day = new Date().toISOString().slice(0, 10);
  const learnings = await readJson(LEARNINGS_FILE, {
    schemaVersion: 1,
    runs: 0,
    updatedAt: null,
    keywordScores: {},
    history: [],
    notes: [],
  });
  learnings.history ??= [];
  learnings.keywordScores ??= {};

  const creds = readCreds();
  const { accessToken } = await refreshYouTubeAccessToken(creds);

  const [channel, scan, demand] = await Promise.all([
    channelSnapshot(accessToken).catch((error) => {
      console.log(`warning: channel snapshot failed: ${String(error.message).slice(0, 140)}`);
      return null;
    }),
    trendScan(accessToken, options.queries).catch((error) => {
      console.log(`warning: trend scan failed: ${String(error.message).slice(0, 140)}`);
      return { rows: [], errors: [String(error.message).slice(0, 140)] };
    }),
    searchDemand(AUTOCOMPLETE_SEEDS, AUTOCOMPLETE_REGIONS).catch((error) => {
      console.log(`warning: search demand failed: ${String(error.message).slice(0, 140)}`);
      return [];
    }),
  ]);
  if (!channel && !scan.rows.length) throw new Error("Both the channel snapshot and the trend scan failed. Nothing learned today.");

  const scores = keywordScores(scan.rows);
  const rising = risingKeywords(learnings.keywordScores, scores).filter((r) => HONEST.has(r.word));
  const trendKeywords = pickSafeKeywords(scores);

  // If the scan found no safe word today, keep yesterday's winning words.
  const previousPlan = await readJson(PLAN_FILE, null);
  let keywords = trendKeywords;
  let usedFallback = false;
  if (!keywords.length && previousPlan?.trendKeywords?.length) {
    keywords = previousPlan.trendKeywords;
    usedFallback = true;
  }

  const tagsToAdd = keywords
    .slice(0, 4)
    .map((w) => (w.includes(" ") ? w : `${w} 4k`))
    .filter((v, i, a) => a.indexOf(v) === i);
  const hashtagsToAdd = keywords
    .filter((w) => ["sleep", "relaxing", "calm", "study", "stress", "meditation"].includes(w))
    .slice(0, 2)
    .map((w) => `#${w.replace(/\s+/g, "")}`);
  if (hashtagsToAdd.includes("#calm") || hashtagsToAdd.includes("#relaxing")) {
    // #relaxing and #calm are already in the base hashtags of every film.
  }
  const descriptionLine = buildDescriptionLine(keywords);
  const hooks = hookScores(scan.rows);
  const titlePlan = buildTitlePlan(demand, hooks, scan.rows);
  const tips = buildTips(channel, rising);
  if (titlePlan.hook) tips.push(`Title hook today: "${titlePlan.hook}" with the searched phrase "${titlePlan.searchPhrase}".`);

  const plan = {
    schemaVersion: 1,
    date: day,
    generatedAt: new Date().toISOString(),
    queries: options.queries,
    trendKeywords: keywords,
    risingKeywords: rising.map((r) => r.word),
    tagsToAdd,
    hashtagsToAdd: hashtagsToAdd.filter((h) => !["#relaxing", "#calm", "#4k", "#naturefilm", "#ultrahd", "#oled"].includes(h)),
    descriptionLine,
    titlePlan,
    hooks,
    searchDemand: demand.slice(0, 20),
    tips,
    usedFallback,
  };
  await mkdir(MKT_DIR, { recursive: true });
  await writeFile(PLAN_FILE, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

  // Learning history: keep the latest 60 days.
  learnings.runs = Number(learnings.runs ?? 0) + 1;
  learnings.updatedAt = plan.generatedAt;
  learnings.keywordScores = Object.fromEntries(scores.slice(0, 60).map((s) => [s.word, s.score]));
  learnings.history.push({
    date: day,
    scannedVideos: scan.rows.length,
    topKeywords: scores.slice(0, 10).map((s) => s.word),
    rising: plan.risingKeywords,
    channel: channel
      ? {
          subscribers: channel.subscribers,
          totalViews: channel.totalViews,
          videoCount: channel.videoCount,
          topVideo: channel.topVideo ? { title: channel.topVideo.title, views: channel.topVideo.views } : null,
        }
      : null,
    errors: scan.errors.slice(0, 4),
  });
  learnings.history = learnings.history.slice(-60);
  learnings.notes = [...new Set([...(learnings.notes ?? []), ...tips])].slice(-25);
  await writeFile(LEARNINGS_FILE, `${JSON.stringify(learnings, null, 2)}\n`, "utf8");

  // Daily report for a quick human read.
  const topTitles = scan.rows.slice(0, 8);
  const report = [
    `# Drift Into Nature — daily 4K marketing report (${day})`,
    "",
    channel
      ? `Channel: ${channel.subscribers} subscribers, ${channel.totalViews} views, ${channel.videoCount} videos.`
      : "Channel snapshot: not available today.",
    channel?.topVideo ? `Best video: ${channel.topVideo.title} (${channel.topVideo.views} views).` : "",
    "",
    `Trend words today: ${keywords.join(", ") || "none"}${usedFallback ? " (kept from yesterday)" : ""}.`,
    `Rising words: ${plan.risingKeywords.join(", ") || "none yet"}.`,
    `Tags added to the next film: ${plan.tagsToAdd.join(", ") || "none"}.`,
    "",
    `## Today's title plan`,
    `- Hook: ${titlePlan.hook}${titlePlan.secondHook ? ` / ${titlePlan.secondHook}` : ""}`,
    `- Searched phrase: ${titlePlan.searchPhrase}`,
    `- Formula: ${titlePlan.formula}`,
    `- Winning hooks: ${hooks.map((h) => `${h.label}${h.usable ? "" : " (needs matching scene)"} (${h.videos})`).join(", ") || "none"}`,
    "",
    "## Real searches people type (YouTube autocomplete, 8 countries)",
    ...demand.slice(0, 15).map((p, i) => `${i + 1}. ${p.phrase} — in ${p.regions} countries, best rank ${p.bestRank}`),
    "",
    "## Top recent 4K nature videos on YouTube",
    ...topTitles.map((v, i) => `${i + 1}. ${v.title} — ${v.views} views (${v.channelTitle})`),
    "",
    "## What we will do with this",
    ...tips.map((t) => `- ${t}`),
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(path.join(REPORT_DIR, `${day}.md`), `${report}\n`, "utf8");
  await mkdir(EXPORT_DIR, { recursive: true });
  await writeFile(
    path.join(EXPORT_DIR, `marketing-${day}.json`),
    `${JSON.stringify({ plan, channel: channel ? { ...channel, videos: undefined } : null, top: topTitles, errors: scan.errors }, null, 2)}\n`,
    "utf8",
  );

  console.log(
    JSON.stringify(
      {
        mode: "marketing",
        date: day,
        scannedVideos: scan.rows.length,
        searchPhrases: demand.length,
        titlePlan: { hook: titlePlan.hook, searchPhrase: titlePlan.searchPhrase },
        trendKeywords: keywords,
        risingKeywords: plan.risingKeywords,
        tagsToAdd: plan.tagsToAdd,
        subscribers: channel?.subscribers ?? null,
        totalViews: channel?.totalViews ?? null,
        bestVideo: channel?.topVideo?.title ?? null,
        errors: scan.errors,
        plan: path.relative(ROOT, PLAN_FILE).replaceAll("\\", "/"),
      },
      null,
      2,
    ),
  );
}

main(process.argv).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
