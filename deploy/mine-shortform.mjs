#!/usr/bin/env node
/**
 * Short-form market miner for the skincare / ClearSkin niche (zero cost).
 *
 * Uses the local yt-dlp tool to read public YouTube data only. It never logs
 * in. It searches public Shorts for skincare queries, then reads details for
 * the strongest results and top comments for the best few.
 *
 * Output:
 *   data/shortform-mining/latest.json
 *   data/shortform-mining/latest.md      (readable brief)
 *
 * Usage:
 *   node deploy/mine-shortform.mjs
 *   node deploy/mine-shortform.mjs --per-query 12 --details 30 --comments 6
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "data", "shortform-mining");
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";

export const QUERIES = [
  "skincare mistakes",
  "skincare routine",
  "skin barrier repair",
  "sunscreen mistakes",
  "retinol for beginners",
  "clear skin tips",
  "skincare tips",
  "glass skin routine",
];

// YouTube search URL with `sp=CAMSAhAB` sorts results by public view count.
function searchUrl(query) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=CAMSAhAB`;
}

function run(command, args, { timeoutMs = 180_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, windowsHide: true, env: process.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr?.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(error.message) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function parseArgs(argv) {
  const options = { perQuery: 10, details: 32, comments: 4 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--per-query") options.perQuery = Math.max(5, Math.min(30, Number(argv[++i]) || 12));
    else if (argv[i] === "--details") options.details = Math.max(5, Math.min(60, Number(argv[++i]) || 30));
    else if (argv[i] === "--comments") options.comments = Math.max(0, Math.min(20, Number(argv[++i]) || 6));
  }
  return options;
}

async function searchShorts(query, limit) {
  const result = await run(YTDLP, [
    "--no-warnings",
    "--flat-playlist",
    "--dump-single-json",
    "--playlist-end",
    String(limit),
    searchUrl(query),
  ]);
  if (result.code !== 0) return { items: [], error: result.stderr.trim().slice(0, 300) };
  try {
    const parsed = JSON.parse(result.stdout);
    return {
      items: (parsed.entries ?? []).map((entry) => ({
        videoId: entry.id,
        title: entry.title ?? "",
        views: Number(entry.view_count ?? 0),
        durationSeconds: Number(entry.duration ?? 0),
        channel: entry.channel ?? entry.uploader ?? null,
        query,
      })),
      error: null,
    };
  } catch (error) {
    return { items: [], error: `parse failed: ${error.message}` };
  }
}

async function videoDetails(videoIds, { comments = false } = {}) {
  const args = [
    "--no-warnings",
    "--skip-download",
    "--dump-json",
    "--ignore-errors",
    "--socket-timeout",
    "20",
    "--retries",
    "1",
  ];
  if (comments) {
    args.push("--write-comments", "--extractor-args", "youtube:max_comments=20,all,0");
  }
  args.push(...videoIds.map((id) => `https://www.youtube.com/watch?v=${id}`));
  const result = await run(YTDLP, args, { timeoutMs: 300_000 });
  const lines = result.stdout.split(/\r?\n/).filter((line) => line.trim().startsWith("{"));
  const details = [];
  for (const line of lines) {
    try {
      details.push(JSON.parse(line));
    } catch {
      // Ignore a partial line.
    }
  }
  return details;
}

function keywordCounts(titles) {
  const stop = new Set([
    "the", "and", "for", "with", "your", "you", "this", "that", "how", "what", "why",
    "are", "not", "but", "all", "can", "get", "from", "have", "has", "was", "will",
    "shorts", "short", "video", "day", "days", "more", "most", "when", "they", "them",
    "into", "out", "about", "than", "then", "just", "one", "two", "use", "using",
  ]);
  const counts = new Map();
  for (const title of titles) {
    const clean = String(title)
      .replace(/#\w+/g, " ")
      .toLowerCase()
      .replace(/&amp;|&#39;|&quot;/g, " ")
      .replace(/[^a-z0-9\s]/g, " ");
    for (const word of clean.split(/\s+/)) {
      if (word.length < 3 || stop.has(word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 25)
    .map(([word, count]) => ({ word, count }));
}

function hookPattern(title) {
  const text = String(title).replace(/#\w+/g, "").trim();
  const lower = text.toLowerCase();
  if (/\b\d+\b/.test(lower) && /\b(things|ways|tips|mistakes|steps|rules|signs)\b/.test(lower)) return "numbered-list";
  if (/^(how|why|what|when|should|is|are|do|does|can)\b/.test(lower)) return "question";
  if (/\b(stop|never|don't|do not|avoid|wrong|mistake)\b/.test(lower)) return "warning-or-mistake";
  if (/\b(i|my|me|pov|when you|me when)\b/.test(lower)) return "relatable-first-person";
  if (/\b(secret|truth|nobody|actually|really)\b/.test(lower)) return "curiosity-gap";
  if (/\b(doctor|derm|dermatologist|expert)\b/.test(lower)) return "authority";
  return "statement";
}

function buildReport({ queries, shorts, details, commentsByVideo, errors }) {
  const detailById = new Map(details.map((entry) => [entry.id, entry]));
  const ranked = [...shorts]
    .map((entry) => {
      const detail = detailById.get(entry.videoId);
      return {
        ...entry,
        title: detail?.title ?? entry.title,
        channel: detail?.channel ?? detail?.uploader ?? entry.channel,
        views: Number(detail?.view_count ?? entry.views ?? 0),
        likes: detail?.like_count === null || detail?.like_count === undefined ? null : Number(detail.like_count),
        comments: detail?.comment_count === null || detail?.comment_count === undefined ? null : Number(detail.comment_count),
        durationSeconds: Number(detail?.duration ?? entry.durationSeconds ?? 0),
        uploadDate: detail?.upload_date ?? null,
        descriptionHook: String(detail?.description ?? "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#") && !/https?:\/\//.test(line))
          .slice(0, 2)
          .join(" | ")
          .slice(0, 300),
        tags: Array.isArray(detail?.tags) ? detail.tags.slice(0, 12) : [],
        hookPattern: hookPattern(detail?.title ?? entry.title),
        topComments: commentsByVideo.get(entry.videoId) ?? [],
      };
    })
    .filter((entry) => entry.views > 0)
    .sort((a, b) => b.views - a.views);

  const shortsOnly = ranked.filter((entry) => entry.durationSeconds > 0 && entry.durationSeconds <= 90);
  const patternCounts = new Map();
  const channelCounts = new Map();
  for (const entry of shortsOnly) {
    patternCounts.set(entry.hookPattern, (patternCounts.get(entry.hookPattern) ?? 0) + 1);
    if (entry.channel) channelCounts.set(entry.channel, (channelCounts.get(entry.channel) ?? 0) + 1);
  }
  const durations = shortsOnly.map((entry) => entry.durationSeconds).sort((a, b) => a - b);
  const medianDuration = durations.length ? durations[Math.floor(durations.length / 2)] : null;

  return {
    schemaVersion: 1,
    minedAt: new Date().toISOString(),
    queries,
    errors,
    counts: {
      collected: shorts.length,
      detailed: details.length,
      shortlisted: shortsOnly.length,
      medianDurationSeconds: medianDuration,
    },
    hookPatterns: [...patternCounts.entries()].sort((a, b) => b[1] - a[1]).map(([pattern, count]) => ({ pattern, count })),
    channels: [...channelCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([channel, count]) => ({ channel, count })),
    titleKeywords: keywordCounts(shortsOnly.map((entry) => entry.title)),
    topShorts: shortsOnly.slice(0, 40),
    commentSamples: [...commentsByVideo.entries()].map(([videoId, comments]) => ({
      videoId,
      title: shortsOnly.find((entry) => entry.videoId === videoId)?.title ?? null,
      comments: comments.slice(0, 10),
    })),
  };
}

function markdown(report) {
  const lines = [];
  lines.push("# Short-form skincare market: mined report");
  lines.push("");
  lines.push(`Mined: ${report.minedAt}`);
  lines.push(`Collected ${report.counts.collected} public results, read ${report.counts.detailed} in detail, shortlisted ${report.counts.shortlisted} Shorts (<=90 s).`);
  lines.push("");
  lines.push("## Hook patterns in the strongest Shorts");
  lines.push("");
  lines.push("| Pattern | Count |");
  lines.push("|---|---|");
  for (const entry of report.hookPatterns) lines.push(`| ${entry.pattern} | ${entry.count} |`);
  lines.push("");
  lines.push("## Most frequent title words");
  lines.push("");
  lines.push(report.titleKeywords.map((entry) => `${entry.word} (${entry.count})`).join(", "));
  lines.push("");
  lines.push("## Channels seen most");
  lines.push("");
  for (const entry of report.channels) lines.push(`- ${entry.channel}: ${entry.count}`);
  lines.push("");
  lines.push("## Top Shorts by public views");
  lines.push("");
  lines.push("| Views | Length | Pattern | Title | Channel |");
  lines.push("|---|---|---|---|---|");
  for (const entry of report.topShorts.slice(0, 25)) {
    const title = String(entry.title).replace(/\|/g, "/").slice(0, 90);
    lines.push(`| ${entry.views} | ${Math.round(entry.durationSeconds)} s | ${entry.hookPattern} | ${title} | ${entry.channel ?? ""} |`);
  }
  lines.push("");
  lines.push("## Viewer comments (questions and requests)");
  lines.push("");
  for (const sample of report.commentSamples) {
    lines.push(`### ${sample.title ?? sample.videoId}`);
    for (const comment of sample.comments) lines.push(`- ${comment.replace(/\s+/g, " ").slice(0, 220)}`);
    lines.push("");
  }
  lines.push("## Notes");
  lines.push("");
  lines.push("- Views and lengths are public YouTube fields read by yt-dlp. No platform analytics are inferred.");
  lines.push("- Search results are not a full census. Use them as pattern evidence, not as a guarantee.");
  return lines.join("\n");
}

async function extractComments(videoId) {
  const details = await videoDetails([videoId], { comments: true });
  const info = details[0];
  if (!info) return [];
  const comments = [];
  for (const entry of [info, ...(info.comments ?? [])]) {
    const text = entry?.text ?? entry?.comment ?? null;
    if (text) comments.push(String(text));
  }
  return comments.slice(0, 12);
}

async function main(argv) {
  const options = parseArgs(argv.slice(2));
  await mkdir(OUT_DIR, { recursive: true });

  const errors = [];
  const byId = new Map();
  for (const query of QUERIES) {
    const result = await searchShorts(query, options.perQuery);
    if (result.error) errors.push({ query, error: result.error });
    for (const item of result.items) {
      if (!byId.has(item.videoId)) byId.set(item.videoId, item);
    }
    console.log(`query "${query}": ${result.items.length} result(s)${result.error ? ` (${result.error})` : ""}`);
  }

  const shorts = [...byId.values()];
  const candidates = shorts
    .sort((a, b) => b.views - a.views)
    .slice(0, options.details);

  let details = [];
  for (let index = 0; index < candidates.length; index += 8) {
    const batch = candidates.slice(index, index + 8).map((entry) => entry.videoId);
    const read = await videoDetails(batch);
    if (read.length === 0) errors.push({ batch: index, error: "detail read returned nothing" });
    details.push(...read);
    console.log(`details: ${details.length}/${candidates.length}`);
  }

  const commentsByVideo = new Map();
  const topForComments = [...details]
    .sort((a, b) => Number(b.view_count ?? 0) - Number(a.view_count ?? 0))
    .filter((entry) => Number(entry.duration ?? 0) <= 90)
    .slice(0, options.comments);
  for (const entry of topForComments) {
    try {
      const comments = await extractComments(entry.id);
      if (comments.length) commentsByVideo.set(entry.id, comments);
    } catch {
      // Comments are optional evidence.
    }
    console.log(`comments: ${entry.id} -> ${commentsByVideo.get(entry.id)?.length ?? 0}`);
  }

  const report = buildReport({ queries: QUERIES, shorts, details, commentsByVideo, errors });
  await writeFile(path.join(OUT_DIR, "latest.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(path.join(OUT_DIR, "latest.md"), `${markdown(report)}\n`, "utf8");
  console.log(`\nSaved data/shortform-mining/latest.md (${report.topShorts.length} Shorts, ${report.commentSamples.length} comment threads)`);
}

main(process.argv).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
