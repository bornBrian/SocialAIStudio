#!/usr/bin/env node
/**
 * Manual, licence-verified music import (Phase 7.0).
 *
 * This is intentionally not a provider scraper. A human downloads an
 * individual track from the official source, checks the licence, then runs this
 * CLI with the source page, licence URL, rights destinations and attribution
 * decision. The CLI hashes the bytes, probes the actual duration and appends a
 * complete record to the persistent catalogue.
 *
 * Example:
 *   node src/music-import.mjs \
 *     --file ../assets/music/mixkit/614-silent-descent.mp3 \
 *     --id mixkit-614 --title "Silent Descent" --artist "Eugenio Mininni" \
 *     --source Mixkit --source-page https://mixkit.co/free-stock-music/discover/silent-descent \
 *     --license "Mixkit Stock Music Free License" \
 *     --license-url https://mixkit.co/license/modal/musicFree \
 *     --rights-profile cross-platform \
 *     --allowed-destinations tiktok,instagram,youtube,facebook \
 *     --commercial-use --monetized-use --editing-allowed --external-export \
 *     --verified-at 2026-12-12
 */

import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { loadMusicCatalogue, normalizePlatform, validateMusicCatalogue } from "./music-library.mjs";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const DEFAULT_CATALOG = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "music-catalog.json");

function parseCli() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      catalog: { type: "string" },
      id: { type: "string" },
      title: { type: "string" },
      artist: { type: "string" },
      source: { type: "string" },
      "source-id": { type: "string" },
      "source-page": { type: "string" },
      "download-url": { type: "string" },
      license: { type: "string" },
      "license-url": { type: "string" },
      "rights-profile": { type: "string", default: "unknown" },
      "allowed-destinations": { type: "string" },
      "commercial-use": { type: "boolean", default: false },
      "monetized-use": { type: "boolean", default: false },
      "editing-allowed": { type: "boolean", default: false },
      "external-export": { type: "boolean", default: false },
      "platform-restricted": { type: "boolean", default: false },
      "attribution-required": { type: "boolean", default: false },
      "attribution-text": { type: "string" },
      genre: { type: "string" },
      mood: { type: "string" },
      energy: { type: "string" },
      tempo: { type: "string" },
      bpm: { type: "string" },
      instrumentation: { type: "string" },
      "verified-at": { type: "string" },
      "download-method": { type: "string" },
      notes: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });

  return values;
}

function usage() {
  return [
    "Usage: node src/music-import.mjs --file <path> --id <id> --title <title> --artist <artist>",
    "  --source <name> --source-page <url> --license <name> --license-url <url>",
    "  --rights-profile <cross-platform|tiktok-only|meta-only|youtube-only|unknown>",
    "  --allowed-destinations <comma-separated> --verified-at <YYYY-MM-DD>",
    "  [--commercial-use --monetized-use --editing-allowed --external-export]",
    "  [--attribution-required --attribution-text <text>] [--dry-run]",
  ].join("\n");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function probeAudio(file) {
  const result = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration,bit_rate:stream=codec_name,sample_rate,channels",
      "-of", "json", file],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );

  if (result.error || result.status !== 0) {
    throw new Error(`ffprobe could not inspect ${file}: ${result.stderr?.trim() || "unknown error"}`);
  }

  const parsed = JSON.parse(result.stdout);
  const duration = Number(parsed.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("audio duration is not measurable");

  return {
    durationSeconds: duration,
    codec: parsed.streams?.[0]?.codec_name ?? null,
    sampleRate: Number(parsed.streams?.[0]?.sample_rate) || null,
    channels: Number(parsed.streams?.[0]?.channels) || null,
  };
}

function list(value) {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function normalizeDestinations(value) {
  return [...new Set(list(value).map(normalizePlatform).filter(Boolean))];
}

export async function importMusicFile({
  file,
  catalogFile = DEFAULT_CATALOG,
  baseDirectory = PROJECT_ROOT,
  dryRun = false,
  track: input = {},
} = {}) {
  if (!file) throw new Error("--file is required");

  const sourceFile = path.resolve(baseDirectory, file);
  const bytes = await readFile(sourceFile);
  if (bytes.length === 0) throw new Error("music file is empty");

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const probe = probeAudio(sourceFile);
  const sourceId = input.sourceId ?? input.trackId?.replace(/^.*?-/, "") ?? null;
  const trackId = input.trackId;
  const extension = path.extname(sourceFile).toLowerCase() || ".mp3";
  const localPath = path.posix.join(
    "assets",
    "music",
    String(input.source ?? "unknown").toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    `${sourceId ?? trackId}${extension}`,
  );
  const destination = path.resolve(baseDirectory, localPath);
  const allowedDestinations = normalizeDestinations(input.allowedDestinations);

  const record = {
    trackId,
    title: input.title ?? null,
    artist: input.artist ?? null,
    source: input.source ?? null,
    sourceId,
    sourcePage: input.sourcePage ?? null,
    downloadUrl: input.downloadUrl ?? null,
    localPath,
    durationSeconds: probe.durationSeconds,
    codec: probe.codec,
    sampleRate: probe.sampleRate,
    channels: probe.channels,
    genre: input.genre ?? null,
    moods: list(input.mood),
    energy: input.energy ?? "unknown",
    tempo: input.tempo ?? "unknown",
    bpm: input.bpm === undefined || input.bpm === "" ? null : Number(input.bpm),
    bpmSource: input.bpmSource ?? (input.bpm ? "supplied by importer argument" : null),
    beatGridAvailable: false,
    instrumentation: list(input.instrumentation),
    instrumentationSource: input.instrumentation ? (input.instrumentationSource ?? "import metadata") : null,
    license: {
      name: input.license ?? null,
      url: input.licenseUrl ?? null,
      commercialUse: input.commercialUse === true,
      monetizedSocialUse: input.monetizedUse === true,
      attributionRequired: input.attributionRequired === true,
      editingAndSynchronization: input.editingAllowed === true,
      externalVideoExport: input.externalExport === true,
      platformRestricted: input.platformRestricted !== false,
      rightsProfile: input.rightsProfile ?? "unknown",
      allowedDestinations,
      restrictions: list(input.restrictions),
    },
    attributionText: input.attributionText ?? null,
    verificationDate: input.verifiedAt ?? null,
    rightsStatus: input.verifiedAt ? "verified" : "unverified",
    rightsVerifiedBy: input.rightsVerifiedBy ?? "manual import: human checked official source page and licence",
    sourceTermsCheckedAt: input.verifiedAt ?? null,
    sha256,
    fileIntegrity: "verified",
    downloadMethod: input.downloadMethod ?? "manual official download",
    notes: input.notes ?? null,
  };

  let catalogue;
  try {
    catalogue = JSON.parse(await readFile(catalogFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    catalogue = { schemaVersion: 1, tracks: [] };
  }

  if (catalogue.tracks.some((entry) => entry.trackId === trackId)) {
    throw new Error(`trackId ${trackId} already exists`);
  }
  if (catalogue.tracks.some((entry) => entry.sha256 === sha256)) {
    throw new Error(`this file is already catalogued by SHA-256 ${sha256}`);
  }

  catalogue.tracks.push(record);
  catalogue.generatedAt = new Date().toISOString();
  const validation = validateMusicCatalogue(catalogue);

  if (!validation.ok) {
    throw new Error(`imported record is not valid:\n${validation.errors.join("\n")}`);
  }

  if (!dryRun) {
    await mkdir(path.dirname(destination), { recursive: true });
    if (path.resolve(destination) !== path.resolve(sourceFile)) {
      await copyFile(sourceFile, destination);
    }
    await writeFile(catalogFile, `${JSON.stringify(catalogue, null, 2)}\n`, "utf8");
  }

  return { record, catalogue, validation, destination, dryRun };
}

async function main() {
  const cli = parseCli();
  if (cli.help) {
    console.log(usage());
    return;
  }

  if (!cli.file || !cli.id || !cli.title || !cli.artist || !cli.source ||
      !cli["source-page"] || !cli.license || !cli["license-url"] || !cli["verified-at"]) {
    throw new Error(`Missing required metadata.\n\n${usage()}`);
  }

  const allowedDestinations = normalizeDestinations(cli["allowed-destinations"]);
  if (allowedDestinations.length === 0) {
    throw new Error("--allowed-destinations must name at least one platform");
  }

  const result = await importMusicFile({
    file: cli.file,
    catalogFile: cli.catalog ? path.resolve(cli.catalog) : DEFAULT_CATALOG,
    dryRun: cli["dry-run"],
    track: {
      trackId: cli.id,
      title: cli.title,
      artist: cli.artist,
      source: cli.source,
      sourceId: cli["source-id"],
      sourcePage: cli["source-page"],
      downloadUrl: cli["download-url"],
      license: cli.license,
      licenseUrl: cli["license-url"],
      rightsProfile: cli["rights-profile"],
      allowedDestinations,
      commercialUse: cli["commercial-use"],
      monetizedUse: cli["monetized-use"],
      editingAllowed: cli["editing-allowed"],
      externalExport: cli["external-export"],
      platformRestricted: cli["platform-restricted"],
      attributionRequired: cli["attribution-required"],
      attributionText: cli["attribution-text"],
      genre: cli.genre,
      mood: cli.mood,
      energy: cli.energy,
      tempo: cli.tempo,
      bpm: cli.bpm,
      instrumentation: cli.instrumentation,
      verifiedAt: cli["verified-at"],
      restrictions: [],
      downloadMethod: cli["download-method"],
      notes: cli.notes,
    },
  });

  console.log(JSON.stringify({
    dryRun: result.dryRun,
    trackId: result.record.trackId,
    sha256: result.record.sha256,
    durationSeconds: result.record.durationSeconds,
    localPath: result.record.localPath,
    catalogueTracks: result.catalogue.tracks.length,
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`Music import failed: ${error.message}`);
    process.exitCode = 1;
  });
}
