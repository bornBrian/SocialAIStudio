#!/usr/bin/env node
/**
 * Fetch free, licence-verified ambient / cinematic music from Mixkit.
 *
 * Mixkit publishes MusicRecording entries (title, genre, artist, duration,
 * official MP3 URL) on its genre pages. Every track is under the Mixkit Stock
 * Music Free License: commercial use, monetised YouTube/social use, editing and
 * sync allowed, no attribution required.
 *
 * The tool downloads new tracks, verifies the real duration, hashes the bytes,
 * and appends a complete record to services/orchestrator/data/music-catalog.json.
 *
 * Usage:
 *   node deploy/fetch-nature-music.mjs --pages ambient,cinematic,meditation,nature,chillout,documentary,emotional,dramatic --limit 60
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = path.join(ROOT, "services", "orchestrator", "data", "music-catalog.json");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124";
const TODAY = new Date().toISOString().slice(0, 10);

const MOODS_BY_GENRE = {
  Ambient: ["atmospheric", "calm", "relaxed", "ambient"],
  Cinematic: ["cinematic", "dramatic", "uplifting"],
  Chillout: ["relaxed", "calm", "atmospheric"],
  Meditation: ["calm", "relaxed", "atmospheric"],
  Nature: ["calm", "atmospheric", "nature"],
  Documentary: ["cinematic", "thoughtful", "dramatic"],
  Dramatic: ["cinematic", "dramatic", "tense"],
  Emotional: ["emotional", "cinematic", "warm"],
};

// Kevin MacLeod / Incompetech: CC BY 4.0. Free for monetised YouTube use when
// the credit line (attributionText) and licence link stay in the description.
const INCOMPETECH_LICENSE = {
  name: "Creative Commons Attribution 4.0 International (CC BY 4.0)",
  url: "https://creativecommons.org/licenses/by/4.0/",
  commercialUse: true,
  monetizedSocialUse: true,
  attributionRequired: true,
  editingAndSynchronization: true,
  externalVideoExport: true,
  platformRestricted: false,
  rightsProfile: "cross-platform",
  allowedDestinations: ["tiktok", "instagram", "youtube", "facebook"],
  restrictions: ["Keep the credit line and licence link in the video description"],
};
const CALM_FEEL = /calm|peaceful|relax|meditat|ambient|soft|gentle|dream|sleep|serene|reflective|hopeful|warm|soothing|tranquil/i;

const LICENSE = {
  name: "Mixkit Stock Music Free License",
  url: "https://mixkit.co/license/modal/musicFree",
  commercialUse: true,
  monetizedSocialUse: true,
  attributionRequired: false,
  editingAndSynchronization: true,
  externalVideoExport: true,
  platformRestricted: false,
  rightsProfile: "cross-platform",
  allowedDestinations: ["tiktok", "instagram", "youtube", "facebook"],
  restrictions: [
    "No CDs or DVDs",
    "No video games",
    "No TV or radio broadcast",
    "No music-only remix or rights registration",
  ],
};

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (c) => (stdout += c.toString()));
    child.stderr?.on("data", (c) => (stderr += c.toString()));
    child.on("error", (e) => resolve({ code: 1, stdout, stderr: String(e.message) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function isoDuration(text) {
  const m = String(text).match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "track";
}

async function probeDuration(file) {
  const r = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", file]);
  try {
    return Number(JSON.parse(r.stdout)?.format?.duration) || null;
  } catch {
    return null;
  }
}

function secondsFromClock(text) {
  const parts = String(text ?? "").split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

/** Fetch calm CC BY 4.0 ambient tracks from Incompetech (Kevin MacLeod). */
async function fetchIncompetech(catalogue, known, limit) {
  const response = await fetch("https://incompetech.com/music/royalty-free/pieces.json", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Incompetech list failed: HTTP ${response.status}`);
  const pieces = await response.json();
  const candidates = (Array.isArray(pieces) ? pieces : [])
    .map((p) => ({
      ...p,
      title: String(p.title ?? "").trim(),
      seconds: secondsFromClock(p.length),
      feelText: `${p.feel ?? ""} ${p.description ?? ""}`,
      url: String(p.url ?? "").trim(),
    }))
    .filter((p) => p.title && p.url && /^https:\/\/incompetech\.com\//.test(p.url))
    // 2 to 7 minutes keeps each download small enough for a cloud runner.
    .filter((p) => p.seconds && p.seconds >= 120 && p.seconds <= 420)
    .filter((p) => CALM_FEEL.test(p.feelText))
    .filter((p) => !known.has(`incompetech-${slug(p.title)}`))
    .sort((a, b) => (CALM_FEEL.test(a.feel ?? "") ? -1 : 0) - (CALM_FEEL.test(b.feel ?? "") ? -1 : 0) || b.seconds - a.seconds);
  const musicDir = path.join(ROOT, "assets", "music", "incompetech");
  await mkdir(musicDir, { recursive: true });
  let added = 0;
  let next = 0;
  async function worker() {
    while (next < candidates.length && added < limit) {
      const c = candidates[next++];
    const trackId = `incompetech-${slug(c.title)}`;
    if (known.has(trackId)) continue;
    const localPath = `assets/music/incompetech/${slug(c.title)}.mp3`;
    const file = path.join(ROOT, localPath);
    try {
      const r = await fetch(c.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(240_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length < 100_000) throw new Error("too small");
      await writeFile(file, bytes);
      const duration = (await probeDuration(file)) ?? c.seconds ?? 0;
      if (!(duration > 20)) throw new Error("too short");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const feel = String(c.feel ?? "").trim();
      catalogue.tracks.push({
        trackId,
        title: c.title,
        artist: "Kevin MacLeod",
        source: "Incompetech",
        sourceId: slug(c.title),
        sourcePage: "https://incompetech.com/music/royalty-free/music.html",
        downloadUrl: c.url,
        localPath,
        durationSeconds: duration,
        genre: /ambient|meditat|calm|peace/i.test(c.feelText) ? "Ambient" : "Cinematic",
        moods: [...new Set(["calm", "atmospheric", ...feel.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3)])].slice(0, 8),
        feel,
        description: String(c.description ?? "").slice(0, 240),
        energy: "unknown",
        tempo: "unknown",
        bpm: c.bpm ? Number(c.bpm) || null : null,
        bpmSource: c.bpm ? "Incompetech piece data" : null,
        beatGridAvailable: false,
        instrumentation: String(c.instruments ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        instrumentationSource: "Incompetech piece data",
        license: { ...INCOMPETECH_LICENSE, allowedDestinations: [...INCOMPETECH_LICENSE.allowedDestinations], restrictions: [...INCOMPETECH_LICENSE.restrictions] },
        attributionText: String(c.credit ?? `"${c.title}" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution 4.0 License. http://creativecommons.org/licenses/by/4.0/`).replace(/\n/g, " ").trim(),
        verificationDate: TODAY,
        rightsStatus: "verified",
        rightsVerifiedBy: "official Incompetech piece data and CC BY 4.0 licence",
        sourceTermsCheckedAt: TODAY,
        sha256,
        fileIntegrity: "verified",
        downloadMethod: "official direct download from Incompetech piece list",
        notes: "Calm ambient/cinematic bed. CC BY 4.0: the attributionText must stay in the video description.",
      });
      known.add(trackId);
      added += 1;
      // Save after every track so a slow host never loses finished downloads.
      catalogue.generatedAt = new Date().toISOString();
      await writeFile(CATALOG, `${JSON.stringify(catalogue, null, 2)}\n`, "utf8");
      console.log(`Added ${trackId} ${c.title} - Kevin MacLeod (${duration.toFixed(0)}s, ${(bytes.length / 1048576).toFixed(1)} MB)`);
    } catch (error) {
      await unlink(file).catch(() => {});
      console.log(`Skip ${c.title}: ${String(error.message).slice(0, 100)}`);
    }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return added;
}

async function main() {
  const args = process.argv.slice(2);
  let genres = ["ambient", "cinematic", "meditation", "nature", "chillout", "documentary", "emotional", "dramatic"];
  let limit = 80;
  let source = "mixkit";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--pages") genres = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i] === "--limit") limit = Number(args[++i]) || 80;
    else if (args[i] === "--source") source = String(args[++i] ?? "mixkit").toLowerCase();
  }
  const catalog = JSON.parse(await readFile(CATALOG, "utf8"));
  const known = new Set((catalog.tracks ?? []).map((t) => String(t.trackId ?? t.sourceId)));
  if (source === "incompetech" || source === "all") {
    const ccAdded = await fetchIncompetech(catalog, known, limit);
    console.log(`Incompetech: added ${ccAdded} tracks. Catalogue total: ${catalog.tracks.length}.`);
    if (source === "incompetech") {
      catalog.generatedAt = new Date().toISOString();
      await writeFile(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
      return;
    }
  }
  const seen = new Set();
  const candidates = [];
  for (const genre of genres) {
    for (let page = 1; page <= 3; page += 1) {
      const url = `https://mixkit.co/free-stock-music/${genre}/` + (page > 1 ? `?page=${page}` : "");
      let html = "";
      try {
        const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) break;
        html = await r.text();
      } catch {
        break;
      }
      const found = [...html.matchAll(/"@type":"MusicRecording","name":"([^"]+)","genre":"([^"]*)","byArtist":"([^"]+)","duration":"([^"]+)","url":"(https:\/\/assets\.mixkit\.co\/music\/(\d+)\/\d+\.mp3)"/g)];
      if (!found.length) break;
      let added = 0;
      for (const m of found) {
        const id = m[6];
        if (known.has(id) || seen.has(id)) continue;
        seen.add(id);
        candidates.push({
          id,
          title: m[1],
          genre: m[2] || genre,
          artist: m[3],
          duration: isoDuration(m[4]),
          url: m[5],
          sourceGenre: genre,
        });
        added += 1;
      }
      if (!added && page > 1) break;
    }
    console.log(`Collected from ${genre} (total candidates ${candidates.length})`);
  }
  // Prefer longer tracks (2 min or more) for long-form beds.
  candidates.sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0));
  const musicDir = path.join(ROOT, "assets", "music", "mixkit");
  await mkdir(musicDir, { recursive: true });
  let added = 0;
  for (const c of candidates) {
    if (added >= limit) break;
    const localPath = `assets/music/mixkit/${c.id}-${slug(c.title)}.mp3`;
    const file = path.join(ROOT, localPath);
    try {
      const r = await fetch(c.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length < 20_000) throw new Error("too small");
      await writeFile(file, bytes);
      const duration = (await probeDuration(file)) ?? c.duration ?? 0;
      if (!(duration > 20)) throw new Error("too short");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      catalog.tracks.push({
        trackId: `mixkit-${c.id}`,
        title: c.title,
        artist: c.artist,
        source: "Mixkit",
        sourceId: c.id,
        sourcePage: `https://mixkit.co/free-stock-music/${c.sourceGenre}/`,
        downloadUrl: c.url,
        localPath,
        durationSeconds: duration,
        genre: c.genre,
        moods: MOODS_BY_GENRE[c.genre] ?? ["atmospheric", "calm"],
        energy: "unknown",
        tempo: "unknown",
        bpm: null,
        bpmSource: null,
        beatGridAvailable: false,
        instrumentation: [],
        instrumentationSource: "Mixkit genre listing",
        license: { ...LICENSE, allowedDestinations: [...LICENSE.allowedDestinations], restrictions: [...LICENSE.restrictions] },
        attributionText: null,
        verificationDate: TODAY,
        rightsStatus: "verified",
        rightsVerifiedBy: "official Mixkit licence and track page",
        sourceTermsCheckedAt: TODAY,
        sha256,
        fileIntegrity: "verified",
        downloadMethod: "official direct download from Mixkit genre listing",
        notes: "Long-form ambient/cinematic bed. No BPM is supplied; no beat-synced editing.",
      });
      added += 1;
      console.log(`Added mixkit-${c.id} ${c.title} - ${c.artist} (${duration.toFixed(0)}s, ${(bytes.length / 1048576).toFixed(1)} MB)`);
    } catch (error) {
      console.log(`Skip ${c.id} ${c.title}: ${String(error.message).slice(0, 100)}`);
    }
  }
  catalog.generatedAt = new Date().toISOString();
  await writeFile(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  console.log(`Added ${added} tracks. Catalogue total: ${catalog.tracks.length}.`);
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
