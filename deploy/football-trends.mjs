#!/usr/bin/env node
/**
 * Football Plays trend radar: which story is hot right now?
 *
 * Zero cost, no API key. Reads two live signals:
 *   1. Google News RSS for 20 football queries (last 48 hours). Headlines are
 *      grouped into entity clusters (two clubs/players/managers or one big
 *      name) and scored by volume, source spread, recency and tension words
 *      (sack, crisis, ban, transfer, record, bench, feud ...).
 *   2. Tifo's newest uploads (YouTube flat list). Fast outliers (high views,
 *      short film) show which themes the niche clicks today.
 *
 * Output: data/football/trends/trends-YYYY-MM-DD.json plus a short table.
 *
 * Usage:
 *   node deploy/football-trends.mjs
 *   node deploy/football-trends.mjs --no-youtube
 *   node deploy/football-trends.mjs --json   # print only the JSON
 */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const QUERIES = [
  "football", "premier league", "champions league", "real madrid", "manchester united",
  "arsenal", "liverpool", "barcelona", "chelsea", "manchester city", "psg",
  "bayern munich", "vinicius junior", "kylian mbappe", "mohamed salah", "erling haaland",
  "cristiano ronaldo", "lionel messi", "jose mourinho", "football transfer",
];

// canonical name -> aliases (lower case, word-ish match)
const ENTITIES = {
  "Real Madrid": ["real madrid", "madrid", "los blancos"],
  "Barcelona": ["barcelona", "barca", "barça", "blaugrana"],
  "Manchester United": ["manchester united", "man utd", "man united", "united", "mufc"],
  "Manchester City": ["manchester city", "man city", "mcfc", "city"],
  "Liverpool": ["liverpool", "lfc", "reds"],
  "Arsenal": ["arsenal", "gunners", "afc"],
  "Chelsea": ["chelsea", "cfc", "blues"],
  "Tottenham": ["tottenham", "spurs", "tottenham hotspur"],
  "Newcastle": ["newcastle", "newcastle united"],
  "Aston Villa": ["aston villa", "villa"],
  "PSG": ["psg", "paris saint-germain", "paris st-germain", "paris"],
  "Bayern Munich": ["bayern", "bayern munich"],
  "Juventus": ["juventus", "juve"],
  "Inter Milan": ["inter milan", "inter"],
  "AC Milan": ["ac milan", "milan"],
  "Premier League": ["premier league", "epl"],
  "Champions League": ["champions league", "ucl"],
  "World Cup": ["world cup"],
  "FIFA": ["fifa"],
  "Vinícius Júnior": ["vinicius", "vinícius", "vini jr"],
  "Kylian Mbappé": ["mbappe", "mbappé"],
  "Mohamed Salah": ["salah"],
  "Erling Haaland": ["haaland"],
  "Cristiano Ronaldo": ["ronaldo", "cr7"],
  "Lionel Messi": ["messi"],
  "José Mourinho": ["mourinho"],
  "Pep Guardiola": ["guardiola"],
  "Mikel Arteta": ["arteta"],
  "Bukayo Saka": ["saka"],
  "Cole Palmer": ["palmer"],
  "Jude Bellingham": ["bellingham"],
  "Lamine Yamal": ["yamal"],
  "Harry Kane": ["harry kane", "kane"],
  "Yan Diomandé": ["diomande", "diomandé"],
  "Ballon d'Or": ["ballon d'or", "ballon dor"],
  "Africa Cup of Nations": ["afcon", "africa cup of nations"],
  "Transfer": ["transfer", "signing", "sign"],
};

const GENERIC = new Set(["Transfer", "Premier League", "Champions League", "World Cup", "FIFA", "Ballon d'Or", "Africa Cup of Nations"]);

const TENSION = [
  "sack", "sacked", "crisis", "row", "feud", "ban", "banned", "suspended", "injury", "injured",
  "exit", "quit", "resign", "reject", "rejected", "bid", "deal", "record", "charge", "charged",
  "guilty", "apology", "apologise", "fight", "blast", "blasted", "hit", "slams", "warn", "warning",
  "bench", "benched", "drop", "dropped", "leave", "leaves", "leaving", "future", "unhappy", "anger",
  "angry", "reveals", "leaked", "returns", "return", "debut", "hat-trick", "hat trick", "wonderkid",
  "world record", "banned", "racist", "racism", "probe", "investigation", "arrest", "court",
];

function parseArgs(argv) {
  const options = { youtube: true, json: false };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--no-youtube") options.youtube = false;
    else if (argv[i] === "--json") options.json = true;
  }
  return options;
}

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

async function fetchText(url, timeoutMs = 20_000, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0 FootballPlaysResearch/1.0", Accept: "application/rss+xml, application/xml, text/xml" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchNews(query) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const xml = await fetchText(url);
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  const pick = (item, tag) => {
    const found = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(item);
    return found ? decodeEntities(found[1]) : null;
  };
  return items.slice(0, 25).map((item) => {
    const source = /<source[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/i.exec(item);
    const title = pick(item, "title");
    return {
      title: title ? title.replace(/\s+-\s+[^-]+$/, "") : null,
      rawTitle: title,
      link: pick(item, "link"),
      published: pick(item, "pubDate") ? new Date(pick(item, "pubDate")).toISOString() : null,
      source: source ? decodeEntities(source[2]) : null,
    };
  }).filter((item) => item.title && item.published);
}

function matchEntities(title) {
  const lower = ` ${title.toLowerCase()} `;
  const found = [];
  for (const [canonical, aliases] of Object.entries(ENTITIES)) {
    for (const alias of aliases) {
      const re = new RegExp(`(^|[^a-z])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i");
      if (re.test(lower)) {
        found.push(canonical);
        break;
      }
    }
  }
  return found;
}

function makeClusters(items, now) {
  const clusters = new Map();
  const touch = (key) => {
    if (!clusters.has(key)) {
      clusters.set(key, { key, entities: key.split(" + "), items: [], sources: new Set(), mentions24: 0, mentions48: 0, tension: new Set(), score: 0 });
    }
    return clusters.get(key);
  };
  for (const item of items) {
    const ageH = (now - new Date(item.published).getTime()) / 3600000;
    if (ageH > 48 || ageH < -6) continue;
    const ents = matchEntities(item.title);
    const keys = [];
    for (let i = 0; i < ents.length; i += 1) {
      for (let j = i + 1; j < ents.length; j += 1) keys.push([ents[i], ents[j]].sort().join(" + "));
    }
    for (const ent of ents) keys.push(ent);
    const tensionHits = TENSION.filter((word) => new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i").test(item.title.toLowerCase()));
    for (const key of new Set(keys)) {
      const cluster = touch(key);
      cluster.items.push({ ...item, ageHours: Math.round(ageH * 10) / 10, tensionHits });
      cluster.sources.add(item.source ?? "?");
      cluster.mentions48 += 1;
      if (ageH <= 24) cluster.mentions24 += 1;
      for (const hit of tensionHits) cluster.tension.add(hit);
    }
  }
  for (const cluster of clusters.values()) {
    const recency = cluster.items.reduce((sum, item) => sum + (item.ageHours <= 12 ? 1 : item.ageHours <= 24 ? 0.75 : 0.35), 0);
    const pairBoost = cluster.entities.length > 1 ? 1.25 : 0.85; // two-entity stories usually have a built-in conflict
    cluster.score = Math.round((cluster.mentions24 * 3 + cluster.mentions48 * 0.6 + cluster.sources.size * 2 + cluster.tension.size * 1.6 + recency * 0.9) * pairBoost * 10) / 10;
    cluster.items.sort((a, b) => a.ageHours - b.ageHours);
    cluster.sources = [...cluster.sources];
    cluster.tension = [...cluster.tension];
    delete cluster.key;
  }
  return [...clusters.values()].sort((a, b) => b.score - a.score);
}

function titleIdeas(entities, sampleHeadline) {
  const [a, b] = entities;
  const ideas = [];
  if (b) {
    ideas.push(`${a} and ${b}: the story behind today's headlines`);
    ideas.push(`Why ${a} and ${b} are front-page news`);
    ideas.push(`The problem with ${a} and ${b}`);
  } else if (a) {
    ideas.push(`What is really going on at ${a}?`);
    ideas.push(`The ${a} story nobody is telling you straight`);
  }
  ideas.push(`The real story: ${sampleHeadline}`);
  return ideas.slice(0, 4);
}

function tifoHot() {
  try {
    const res = spawnSync("python", ["-m", "yt_dlp", "--flat-playlist", "--playlist-end", "12", "--print", "%(id)s\t%(title)s\t%(duration)s\t%(view_count)s", "https://www.youtube.com/@Tifo/videos"], { encoding: "utf8", timeout: 60_000 });
    if (res.status !== 0) return { error: (res.stderr || "").slice(-200) };
    const videos = (res.stdout || "").trim().split(/\r?\n/).map((line) => {
      const [id, title, duration, views] = line.split("\t");
      return { id, title, durationSeconds: Number(duration) || 0, views: Number(views) || 0 };
    }).filter((v) => v.id);
    const docs = videos.filter((v) => v.durationSeconds > 60 && v.durationSeconds <= 900).sort((a, b) => b.views - a.views);
    return { topFilms: docs.slice(0, 5), note: "Views are totals since upload (flat list has no upload date)." };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const now = Date.now();
  const allItems = [];
  const seen = new Set();
  for (const query of QUERIES) {
    try {
      const items = await fetchNews(query);
      for (const item of items) {
        if (!item.link || seen.has(item.link)) continue;
        seen.add(item.link);
        allItems.push({ ...item, query });
      }
    } catch (error) {
      console.error(`query "${query}" failed: ${error.message}`);
    }
  }
  const ranked = makeClusters(allItems, now);
  const candidates = ranked
    .filter((cluster) => cluster.entities.some((entity) => !GENERIC.has(entity)))
    .slice(0, 8)
    .map((cluster) => ({ entities: cluster.entities, score: cluster.score, mentions24h: cluster.mentions24, leadHeadline: cluster.items[0]?.title ?? null, titleIdeas: titleIdeas(cluster.entities, cluster.items[0]?.title ?? "") }));
  const topSpecific = ranked.find((cluster) => cluster.entities.length > 1 && cluster.entities.every((entity) => !GENERIC.has(entity))) ?? ranked.find((cluster) => cluster.entities.some((entity) => !GENERIC.has(entity)));
  const clusters = ranked.slice(0, 15).map((cluster) => ({
    entities: cluster.entities,
    score: cluster.score,
    mentions24h: cluster.mentions24,
    mentions48h: cluster.mentions48,
    sourceCount: cluster.sources.length,
    sources: cluster.sources.slice(0, 8),
    tensionWords: cluster.tension,
    titleIdeas: titleIdeas(cluster.entities, cluster.items[0]?.title ?? ""),
    headlines: cluster.items.slice(0, 6).map((item) => ({ title: item.title, source: item.source, published: item.published, hoursAgo: item.ageHours, query: item.query, link: item.link })),
  }));
  const date = new Date(now).toISOString().slice(0, 10);
  const output = {
    generatedAt: new Date(now).toISOString(),
    windowHours: 48,
    queries: QUERIES.length,
    totalHeadlines: allItems.length,
    clusters,
    tifoHot: options.youtube ? tifoHot() : null,
    candidates,
    recommendedTopic: topSpecific?.entities ?? null,
    recommendedStory: topSpecific ? { entities: topSpecific.entities, titleIdeas: titleIdeas(topSpecific.entities, topSpecific.items[0]?.title ?? ""), leadHeadline: topSpecific.items[0]?.title ?? null, why: `Two-name story with conflict: ${topSpecific.mentions24} headlines in 24h from ${topSpecific.sources.length} sources, tension words: ${topSpecific.tension.join(", ") || "none"}.` } : null,
  };
  const outDir = path.join(ROOT, "data", "football", "trends");
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `trends-${date}.json`);
  await writeFile(outFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }
  console.log(`Trend radar ${date}: ${allItems.length} headlines from ${QUERIES.length} queries -> ${outFile}`);
  clusters.forEach((cluster, index) => {
    console.log(`${String(index + 1).padStart(2)}. ${cluster.entities.join(" + ")}  [score ${cluster.score}, ${cluster.mentions24h} in 24h, ${cluster.sourceCount} sources] tension: ${cluster.tensionWords.slice(0, 5).join(", ") || "-"}`);
    cluster.headlines.slice(0, 2).forEach((h) => console.log(`      ${h.hoursAgo}h ago | ${h.source} | ${h.title}`));
  });
  if (output.recommendedStory) console.log(`\nRecommended: ${output.recommendedStory.why}\nTitle ideas:\n${output.recommendedStory.titleIdeas.map((t) => `  - ${t}`).join("\n")}`);
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
