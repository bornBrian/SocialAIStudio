#!/usr/bin/env node
/**
 * Publish a premium 4K nature film from exports/nature-4k/<slug>/.
 *
 * Safety gates: nothing uploads unless BOTH --live is passed and
 * NATURE_LIVE=true. Default is a dry run that prints the exact package.
 * Uses the NATURE_YOUTUBE_* token from .env.nature. Tokens are never printed.
 *
 * Usage:
 *   node deploy/publish-premium.mjs --slug nature-4k-vol-1 --thumb exports/nature-4k/nature-4k-vol-1/nature-4k-vol-1-thumb-a.jpg
 *   NATURE_LIVE=true node deploy/publish-premium.mjs --slug nature-4k-vol-1 --thumb <file> --live
 *   NATURE_LIVE=true node deploy/publish-premium.mjs --slug nature-4k-vol-1 --thumb <file> --live --publish-at 2026-12-22T15:00:00Z
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { refreshYouTubeAccessToken } from "../services/publisher/src/live.mjs";
import { createYouTubeClient } from "../services/publisher/src/youtube.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_ROOT = path.join(ROOT, "exports", "nature-4k");
const STATE_FILE = path.join(ROOT, "data", "nature-state.json");

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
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

function parseArgs(argv) {
  const options = { slug: null, live: false, thumb: null, privacy: "public", publishAt: null };
  for (let index = 2; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--slug") options.slug = argv[++index];
    else if (key === "--live") options.live = true;
    else if (key === "--thumb") options.thumb = path.resolve(argv[++index]);
    else if (key === "--privacy") options.privacy = argv[++index];
    else if (key === "--publish-at") options.publishAt = argv[++index];
  }
  return options;
}

function scheduleTime(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new Error(`Invalid --publish-at time: ${raw}`);
  if (ms < Date.now() + 15 * 60_000) throw new Error("--publish-at must be at least 15 minutes in the future (UTC).");
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function chapterStamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

function buildDescription({ brief, provenance, channel }) {
  const lines = [String(brief.description ?? "").trim(), ""];
  const shots = provenance.shots ?? [];
  if (brief.format === "short") {
    // Shorts: short, clean description. No timestamps or long boilerplate.
    lines.push("Footage: licensed stock clips, edited and colour graded for Drift Into Nature.");
    if (provenance.music) {
      const m = provenance.music;
      if (m.attributionText) lines.push(`Music: ${String(m.attributionText).replace(/\n+/g, " ").trim()}`);
      else lines.push(`Music: "${m.title}" by ${m.artist} (${m.license ?? "free licence"}).`);
    }
    lines.push("", "More calm 4K nature films: https://www.youtube.com/@Into_Nature12");
    const keywords = limitTags([...(brief.tags ?? []), ...(channel.tags ?? [])]).join(", ");
    if (keywords) lines.push("", keywords);
    const hashtags = [...new Set([...(brief.hashtags ?? []), ...(channel.hashtags ?? [])])];
    if (hashtags.length) lines.push("", hashtags.join(" "));
    return lines.join("\n").slice(0, 4900);
  }
  // Timestamps help viewers jump to a scene and help YouTube understand the film
  // (the leading channels in this niche publish a timestamp list too).
  if (shots.length >= 3) {
    lines.push("Timestamps:");
    let lastLabel = "";
    for (const shot of shots) {
      const label = String(shot.title ?? "Scene").replace(/\s+/g, " ").trim().slice(0, 70) || "Scene";
      if (label === lastLabel) continue;
      lastLabel = label;
      lines.push(`${chapterStamp(shot.startSeconds)} ${label}`);
    }
    lines.push("");
  }
  const credits = [];
  const seen = new Set();
  for (const shot of shots) {
    const key = shot.file;
    if (seen.has(key)) continue;
    seen.add(key);
    const who = shot.author ? ` by ${shot.author}` : "";
    credits.push(`${shot.title ?? path.basename(shot.file)}${who} (${shot.license ?? "licensed"})`);
  }
  if (credits.length) {
    lines.push("Footage (licensed stock, not filmed on location):");
    lines.push(credits.join("; "));
    lines.push("");
  }
  if (provenance.music) {
    const m = provenance.music;
    if (m.attributionText) {
      // CC BY tracks need the artist credit line and the licence link.
      lines.push(`Music: ${String(m.attributionText).replace(/\n+/g, " ").trim()}`);
    } else {
      lines.push(`Music: "${m.title}" by ${m.artist} (${m.license ?? "free licence"}).`);
    }
  }
  if (provenance.ambience?.files?.length) {
    lines.push(`Ambience: ${provenance.ambience.files.join(", ")} (Mixkit Sound Effects Free License).`);
  }
  // Structured sections like the leading channels in this niche use. They give
  // viewers a reason to stay and give YouTube clear, honest topics for search.
  const highlights = Array.isArray(brief.highlights) ? brief.highlights.map(String).filter(Boolean) : [];
  if (highlights.length) {
    lines.push("What you will see:");
    for (const item of highlights) lines.push(`• ${item}`);
    lines.push("");
  }
  const bestFor = Array.isArray(brief.bestFor) ? brief.bestFor.map(String).filter(Boolean) : [];
  if (bestFor.length) {
    lines.push("Best for:");
    for (const item of bestFor) lines.push(`• ${item}`);
    lines.push("");
  }
  const viewingTips = Array.isArray(brief.viewingTips) ? brief.viewingTips.map(String).filter(Boolean) : [];
  if (viewingTips.length) {
    lines.push("Viewing tips:");
    for (const item of viewingTips) lines.push(`• ${item}`);
    lines.push("");
  }
  lines.push("Edited, colour graded and scored for Drift Into Nature. Original sound design and opening titles.");
  lines.push("");
  lines.push("This film is a calm 4K screen experience. It contains no narration and no paid promotion.");
  // Keyword line (only true words from our tag list, like the niche leaders do).
  const keywords = limitTags([...(brief.tags ?? []), ...(channel.tags ?? [])]).join(", ");
  if (keywords) lines.push("", keywords);
  const hashtags = [...new Set([...(brief.hashtags ?? []), ...(channel.hashtags ?? [])])];
  if (hashtags.length) lines.push("", hashtags.join(" "));
  return lines.join("\n").slice(0, 4900);
}

/** YouTube allows up to 500 characters of tags. Use up to 40 honest tags. */
function limitTags(list, maxCount = 40, maxChars = 480) {
  const out = [];
  const seen = new Set();
  let chars = 0;
  for (const raw of list) {
    const tag = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    const cost = tag.length + (out.length ? 1 : 0);
    if (out.length >= maxCount || chars + cost > maxChars) continue;
    seen.add(key);
    out.push(tag);
    chars += cost;
  }
  return out;
}

async function main(argv) {
  await loadEnvFile(path.join(ROOT, ".env.nature"));
  const env = process.env;
  const options = parseArgs(argv);
  if (!options.slug) throw new Error("Usage: node deploy/publish-premium.mjs --slug <slug> [--thumb <jpg>] [--live]");
  const dir = path.join(OUT_ROOT, options.slug);
  const files = (await import("node:fs/promises")).readdir;
  const entries = await files(dir);
  const videoName = entries.find((name) => /-2160p\.mp4$/.test(name)) ?? entries.find((name) => /-1080p\.mp4$/.test(name));
  if (!videoName) throw new Error(`No rendered MP4 in ${path.relative(ROOT, dir)}`);
  const videoFile = path.join(dir, videoName);
  const briefFile = path.join(dir, `${options.slug}.brief.json`);
  const provenanceFile = path.join(dir, "provenance.json");
  const brief = JSON.parse(await readFile(briefFile, "utf8"));
  const provenance = JSON.parse(await readFile(provenanceFile, "utf8"));
  let channel = {};
  try {
    channel = JSON.parse(await readFile(path.join(ROOT, "config", "channels", "into-nature.json"), "utf8"));
  } catch {
    // Optional.
  }
  const publishAt = scheduleTime(options.publishAt);
  const thumbFile = options.thumb ?? (await exists(path.join(dir, `${options.slug}-thumb-a.jpg`))) ? options.thumb ?? path.join(dir, `${options.slug}-thumb-a.jpg`) : null;
  const title = String(brief.uploadTitle ?? brief.headline).slice(0, 100);
  const description = buildDescription({ brief, provenance, channel });
  const tags = limitTags([...(brief.tags ?? []), ...(channel.tags ?? [])]);
  const privacyStatus = publishAt ? "private" : options.privacy;
  const dryRun = !options.live || env.NATURE_LIVE !== "true";
  console.log(
    JSON.stringify(
      {
        dryRun,
        liveGate: env.NATURE_LIVE === "true",
        video: path.relative(ROOT, videoFile).replaceAll("\\", "/"),
        bytes: (await stat(videoFile)).size,
        resolution: provenance.resolution,
        durationSeconds: provenance.durationSeconds,
        thumbnail: thumbFile ? path.relative(ROOT, thumbFile).replaceAll("\\", "/") : null,
        title,
        tags,
        categoryId: String(brief.categoryId ?? "15"),
        privacyStatus,
        publishAt,
        description,
      },
      null,
      2,
    ),
  );
  if (dryRun) {
    console.log("Dry run only. Pass --live with NATURE_LIVE=true to upload.");
    return;
  }
  const creds = {
    clientId: String(env.NATURE_YOUTUBE_CLIENT_ID ?? "").trim(),
    clientSecret: String(env.NATURE_YOUTUBE_CLIENT_SECRET ?? "").trim(),
    refreshToken: String(env.NATURE_YOUTUBE_REFRESH_TOKEN ?? "").trim(),
  };
  if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) throw new Error("Missing NATURE_YOUTUBE_* credentials.");
  const refreshed = await refreshYouTubeAccessToken(creds);
  const client = createYouTubeClient({ accessToken: refreshed.accessToken });
  const channelInfo = await client.getChannel().catch(() => ({ displayName: null }));
  console.log(`Uploading ${Math.round((await stat(videoFile)).size / 1048576)} MB as ${channelInfo.displayName ?? "channel"} ...`);
  const buffer = await readFile(videoFile);
  const uploaded = await client.uploadVideo(buffer, {
    title,
    description,
    tags,
    privacyStatus,
    publishAt,
    categoryId: String(brief.categoryId ?? "15"),
    madeForKids: false,
  });
  console.log(`Uploaded: https://www.youtube.com/watch?v=${uploaded.videoId}${publishAt ? ` (scheduled ${publishAt})` : ""}`);
  let thumbnailResult = null;
  if (thumbFile && (await exists(thumbFile))) {
    const bytes = await readFile(thumbFile);
    const response = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(uploaded.videoId)}&uploadType=media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshed.accessToken}`, "Content-Type": "image/jpeg", "Content-Length": String(bytes.length) },
      body: bytes,
      signal: AbortSignal.timeout(120_000),
    });
    thumbnailResult = { ok: response.ok, status: response.status };
    console.log(`Thumbnail set: ${response.ok ? "yes" : `failed (HTTP ${response.status})`}`);
  }
  const report = {
    schemaVersion: 1,
    kind: "premium-4k",
    publishedAt: new Date().toISOString(),
    slug: options.slug,
    channel: channelInfo.displayName ?? null,
    privacyStatus,
    publishAt,
    videoId: uploaded.videoId,
    url: `https://www.youtube.com/watch?v=${uploaded.videoId}`,
    file: path.relative(ROOT, videoFile).replaceAll("\\", "/"),
    resolution: provenance.resolution,
    durationSeconds: provenance.durationSeconds,
    thumbnail: thumbnailResult,
    title,
    description,
    tags,
  };
  await writeFile(path.join(dir, "publish-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  let state = { schemaVersion: 1, uploads: [] };
  try {
    state = JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    // First upload.
  }
  state.uploads = (state.uploads ?? []).filter((u) => u.videoId !== uploaded.videoId);
  state.uploads.unshift(report);
  state.updatedAt = report.publishedAt;
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  console.log(`Saved publish report for ${options.slug}.`);
}

main(process.argv).catch((error) => {
  console.error(String(error?.message ?? error));
  process.exitCode = 1;
});
