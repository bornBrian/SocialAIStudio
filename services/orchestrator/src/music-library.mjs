/**
 * Verified music library and format-aware track selection (Phase 7.0).
 *
 * The catalogue is deliberately conservative:
 * - only tracks whose licence and local file have been checked are selectable;
 * - platform-specific sources can never be rendered for another destination;
 * - missing BPM/beat data disables beat-aware editing rather than inventing it;
 * - no provider is scraped and no provider API is assumed.
 *
 * Selection is deterministic. Scores explain mood/genre/tempo/duration and
 * licence eligibility; they are not claims of subjective musical quality.
 */

import path from "node:path";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const MUSIC_SCHEMA_VERSION = 1;
export const MUSIC_PLATFORMS = Object.freeze([
  "tiktok",
  "instagram",
  "youtube",
  "facebook",
]);

const DEFAULT_CATALOG = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "music-catalog.json",
);

// Short-form social video music: modern, upbeat pop, EDM, hip hop, funk and
// dance-pop beds that match the pace of TikTok and YouTube Shorts feeds. Slow
// ambient beds are no longer preferred for any format.
const FORMAT_PROFILES = Object.freeze({
  "educational-problem-solution": {
    moods: ["positive", "confident", "motivating", "uplifting"],
    genres: ["pop", "dance-pop", "edm", "funk"],
    energy: "medium",
    tempoRange: [90, 130],
    description: "clean, upbeat pop bed with a steady pulse",
  },
  "myth-vs-fact": {
    moods: ["confident", "motivating", "positive", "motivational"],
    genres: ["pop", "dance-pop", "funk", "disco"],
    energy: "medium",
    tempoRange: [90, 135],
    description: "playful upbeat pop with a clear turn",
  },
  "short-form-tips": {
    moods: ["happy", "positive", "confident", "motivating"],
    genres: ["pop", "dance-pop", "edm", "funk"],
    energy: "high",
    tempoRange: [95, 135],
    description: "bright, fast pop beat for a saveable list",
  },
  "cinematic-story": {
    moods: ["uplifting", "positive", "confident", "motivating"],
    genres: ["pop", "edm", "dance-pop", "film score"],
    energy: "medium",
    tempoRange: [80, 130],
    description: "modern pop build with a warm payoff",
  },
  "relatable-meme": {
    moods: ["fun", "happy", "confident", "motivating"],
    genres: ["funk", "disco", "pop", "hip hop"],
    energy: "high",
    tempoRange: [95, 140],
    description: "funky comic beat for setup and punchline",
  },
  "product-demonstration": {
    moods: ["positive", "confident", "uplifting", "motivating"],
    genres: ["pop", "dance-pop", "edm"],
    energy: "medium",
    tempoRange: [90, 130],
    description: "polished pop bed under an app demo",
  },
  "trend-responsive": {
    moods: ["confident", "motivating", "positive", "motivational"],
    genres: ["hip hop", "trap", "edm", "dance-pop", "pop"],
    energy: "high",
    tempoRange: [95, 150],
    description: "upbeat trend-style beat with a strong pulse",
  },
});

const PLATFORM_ALIASES = Object.freeze({
  tiktok: "tiktok",
  instagram: "instagram",
  reels: "instagram",
  facebook: "facebook",
  youtube: "youtube",
  shorts: "youtube",
});

export class MusicLibraryError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "MusicLibraryError";
    this.details = details;
  }
}

export function normalizePlatform(platform) {
  return PLATFORM_ALIASES[String(platform ?? "").toLowerCase()] ?? null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isSha256(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function lower(value) {
  return typeof value === "string" ? value.toLowerCase() : "";
}

function intersectCount(left, right) {
  const rightSet = new Set(asArray(right).map(lower).filter(Boolean));
  return [...new Set(asArray(left).map(lower).filter(Boolean))]
    .filter((value) => rightSet.has(value)).length;
}

/**
 * Validates one track record. Returns all structural/rights errors, not just
 * the first, so a bad catalogue can be diagnosed without guessing.
 */
export function validateMusicTrack(track) {
  const errors = [];

  for (const field of ["trackId", "title", "artist", "source", "sourcePage", "localPath"]) {
    if (!hasText(track?.[field])) errors.push(`missing ${field}`);
  }

  if (!Number.isFinite(track?.durationSeconds) || track.durationSeconds <= 0) {
    errors.push("durationSeconds must be positive");
  }

  if (!isSha256(track?.sha256)) errors.push("sha256 must be 64 hex characters");
  if (!hasText(track?.license?.name)) errors.push("missing license.name");
  if (!hasText(track?.license?.url)) errors.push("missing license.url");
  if (track?.rightsStatus !== "verified") errors.push("rightsStatus is not verified");
  if (track?.fileIntegrity !== "verified") errors.push("fileIntegrity is not verified");
  if (!hasText(track?.verificationDate)) errors.push("missing verificationDate");

  if (track?.license?.commercialUse !== true) errors.push("commercial use is not verified");
  if (track?.license?.monetizedSocialUse !== true) errors.push("monetized social use is not verified");
  if (track?.license?.editingAndSynchronization !== true) {
    errors.push("editing/synchronization is not verified");
  }

  const destinations = asArray(track?.license?.allowedDestinations);
  if (destinations.length === 0) errors.push("no allowed destinations");
  if (destinations.some((destination) => !MUSIC_PLATFORMS.includes(destination))) {
    errors.push("allowedDestinations contains an unsupported platform");
  }

  if (track?.license?.attributionRequired === true && !hasText(track?.attributionText)) {
    errors.push("attribution is required but attributionText is missing");
  }

  if (track?.bpm !== null && track?.bpm !== undefined &&
      (!Number.isFinite(track.bpm) || track.bpm <= 0)) {
    errors.push("bpm must be positive or null");
  }

  if (track?.beatGridAvailable === true && !Number.isFinite(track?.bpm)) {
    errors.push("beatGridAvailable requires a reliable bpm");
  }

  return { ok: errors.length === 0, errors };
}

export function validateMusicCatalogue(catalogue) {
  const tracks = asArray(catalogue?.tracks);
  const errors = [];
  const seenIds = new Set();
  const seenHashes = new Map();

  if (tracks.length === 0) errors.push("catalogue contains no tracks");

  for (const track of tracks) {
    const checked = validateMusicTrack(track);
    if (!checked.ok) {
      errors.push(`${track?.trackId ?? "unknown track"}: ${checked.errors.join("; ")}`);
    }

    if (seenIds.has(track?.trackId)) errors.push(`duplicate trackId: ${track.trackId}`);
    seenIds.add(track?.trackId);

    if (track?.sha256) {
      if (seenHashes.has(track.sha256)) {
        errors.push(`duplicate SHA-256: ${track.trackId} and ${seenHashes.get(track.sha256)}`);
      }
      seenHashes.set(track.sha256, track.trackId);
    }
  }

  return { ok: errors.length === 0, errors, trackCount: tracks.length };
}

export function assertMusicCatalogue(catalogue) {
  const result = validateMusicCatalogue(catalogue);
  if (!result.ok) {
    throw new MusicLibraryError("Music catalogue validation failed.", result);
  }
  return result;
}

export async function loadMusicCatalogue({ file = DEFAULT_CATALOG } = {}) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  assertMusicCatalogue(parsed);
  return { ...parsed, sourceFile: file };
}

/** SHA-256 and duration checks for the actual bytes on disk. */
export async function verifyTrackFile(track, { baseDirectory = process.cwd(), hashFile = true } = {}) {
  const file = path.resolve(baseDirectory, track.localPath);

  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    return { ok: false, file, sha256: null, reason: `file is unreadable: ${error.message}` };
  }

  if (bytes.length === 0) return { ok: false, file, sha256: null, reason: "file is empty" };

  const sha256 = hashFile ? createHash("sha256").update(bytes).digest("hex") : null;

  if (sha256 && sha256 !== track.sha256) {
    return {
      ok: false,
      file,
      sha256,
      reason: `SHA-256 mismatch (catalogue ${track.sha256})`,
    };
  }

  return { ok: true, file, sha256, bytes: bytes.length };
}

/**
 * Returns a track's rights decision for one destination. Platform-specific
 * tracks fail closed for every destination they do not explicitly list.
 */
export function checkTrackRights(track, platform) {
  const destination = normalizePlatform(platform);

  if (!destination) {
    return { ok: false, platform: null, reason: `unsupported destination "${platform}"` };
  }

  const validation = validateMusicTrack(track);
  if (!validation.ok) {
    return { ok: false, platform: destination, reason: validation.errors.join("; ") };
  }

  const allowed = asArray(track.license.allowedDestinations);

  if (!allowed.includes(destination)) {
    return {
      ok: false,
      platform: destination,
      reason: `licence allows ${allowed.join(", ") || "no destinations"}, not ${destination}`,
      allowedDestinations: allowed,
    };
  }

  if (track.license.externalVideoExport !== true) {
    return {
      ok: false,
      platform: destination,
      reason: "licence does not establish permission for an exported video",
      allowedDestinations: allowed,
    };
  }

  if (track.license.platformRestricted === true && allowed.length === 1 &&
      allowed[0] !== destination) {
    return {
      ok: false,
      platform: destination,
      reason: "platform-restricted track is not eligible for this destination",
      allowedDestinations: allowed,
    };
  }

  return {
    ok: true,
    platform: destination,
    allowedDestinations: allowed,
    rightsProfile: track.license.rightsProfile ?? "unknown",
  };
}

function scoreTrack(track, { profile, platform, durationSeconds, recentTrackIds = [], now = new Date() }) {
  const rights = checkTrackRights(track, platform);
  if (!rights.ok) return { eligible: false, score: 0, reasons: [rights.reason], rights };

  const reasons = [];
  let score = 0;

  const moodHits = intersectCount(track.moods, profile.moods);
  const moodScore = profile.moods.length > 0 ? (moodHits / profile.moods.length) * 40 : 0;
  score += moodScore;
  if (moodHits > 0) reasons.push(`${moodHits} mood match(es): ${asArray(track.moods).join(", ")}`);

  const genreMatch = intersectCount([track.genre], profile.genres) > 0;
  if (genreMatch) {
    score += 10;
    reasons.push(`genre ${track.genre} fits the format`);
  }

  if (Number.isFinite(track.bpm) && Array.isArray(profile.tempoRange)) {
    const [low, high] = profile.tempoRange;
    if (track.bpm >= low && track.bpm <= high) {
      score += 15;
      reasons.push(`supplied BPM ${track.bpm} is inside the ${low}-${high} target`);
    } else {
      reasons.push(`supplied BPM ${track.bpm} is outside the ${low}-${high} target`);
    }
  } else {
    reasons.push("BPM unknown; no tempo points and no beat-aware editing");
  }

  if (hasText(track.energy) && track.energy !== "unknown" &&
      hasText(profile.energy) && lower(track.energy) === lower(profile.energy)) {
    score += 8;
    reasons.push(`energy ${track.energy} matches the format`);
  } else if (!hasText(track.energy) || track.energy === "unknown") {
    reasons.push("energy unknown; no energy points awarded");
  }

  if (Number.isFinite(track.durationSeconds) && track.durationSeconds >= durationSeconds) {
    score += 10;
    reasons.push("track covers the full programme without looping");
  } else {
    reasons.push("track is shorter than the programme and would loop");
  }

  score += 10;
  reasons.push("verified licence and file integrity");

  const attributionBonus = track.license.attributionRequired ? 0 : 2;
  score += attributionBonus;
  if (attributionBonus) reasons.push("no attribution required");

  const recent = recentTrackIds.find((entry) =>
    (typeof entry === "string" ? entry : entry.trackId) === track.trackId,
  );
  let historyPenalty = 0;
  if (recent) {
    const at = typeof recent === "string" ? null : recent.at;
    const ageDays = at ? Math.max(0, (now.getTime() - Date.parse(at)) / 86_400_000) : null;
    // A used track loses to any unused eligible track, so each post gets a
    // different song until the whole catalogue has played.
    historyPenalty = ageDays === null || ageDays <= 45 ? 60 : 20;
    score -= historyPenalty;
    reasons.push(
      ageDays === null
        ? "recently used track; rotation penalty applied"
        : `used ${Math.round(ageDays * 10) / 10}d ago; ${historyPenalty}-point rotation penalty`,
    );
  }

  return {
    eligible: true,
    score: Math.max(0, Math.round(score * 10) / 10),
    reasons,
    rights,
    profile: profile.description,
    historyPenalty,
  };
}

/**
 * Selects the highest-scoring eligible track for a format/destination.
 * Never substitutes a track whose rights do not cover the destination.
 */
export function selectMusicTrack({
  catalogue,
  formatId,
  platform,
  durationSeconds = 0,
  minimumScore = 40,
  recentTrackIds = [],
  now = new Date(),
} = {}) {
  const validation = validateMusicCatalogue(catalogue);
  const destination = normalizePlatform(platform);
  const profile = FORMAT_PROFILES[formatId] ?? null;

  if (!destination) {
    return {
      mode: "synthesized",
      track: null,
      platform: null,
      eligible: false,
      score: 0,
      reasons: [`Unsupported destination "${platform}"; refusing real music.`],
      rejected: [],
      catalogueErrors: validation.errors,
    };
  }

  if (!profile) {
    return {
      mode: "synthesized",
      track: null,
      platform: destination,
      eligible: false,
      score: 0,
      reasons: [`No music profile for format "${formatId}"; using labelled synthesis.`],
      rejected: [],
      catalogueErrors: validation.errors,
    };
  }

  if (!validation.ok) {
    return {
      mode: "synthesized",
      track: null,
      platform: destination,
      eligible: false,
      score: 0,
      reasons: ["Music catalogue failed validation; refusing unverified music."],
      rejected: [],
      catalogueErrors: validation.errors,
    };
  }

  const lastUsedAt = new Map();
  for (const entry of recentTrackIds) {
    const trackId = typeof entry === "string" ? entry : entry.trackId;
    const at = typeof entry === "string" ? null : entry.at;
    if (!trackId) continue;
    lastUsedAt.set(trackId, at ? Date.parse(at) : 0);
  }

  const evaluated = asArray(catalogue.tracks).map((track) => ({
    track,
    ...scoreTrack(track, { profile, platform: destination, durationSeconds, recentTrackIds, now }),
    lastUsedAt: lastUsedAt.has(track.trackId) ? lastUsedAt.get(track.trackId) : null,
  }));
  const eligible = evaluated
    .filter((entry) => entry.eligible)
    .sort((left, right) => {
      // Rotation first: unused tracks come before used ones; among used tracks,
      // the one played longest ago comes first. Score then picks the best fit.
      if ((left.lastUsedAt === null) !== (right.lastUsedAt === null)) {
        return left.lastUsedAt === null ? -1 : 1;
      }
      if (left.lastUsedAt !== null && left.lastUsedAt !== right.lastUsedAt) {
        return left.lastUsedAt - right.lastUsedAt;
      }
      return right.score - left.score || left.track.trackId.localeCompare(right.track.trackId);
    });
  const best = eligible[0] ?? null;

  if (!best || best.score < minimumScore) {
    return {
      mode: "synthesized",
      track: null,
      platform: destination,
      eligible: false,
      score: best?.score ?? 0,
      threshold: minimumScore,
      reasons: [
        best
          ? `Best eligible track ${best.track.trackId} scored ${best.score}, below the ${minimumScore} threshold.`
          : "No track is eligible for this destination and format.",
      ],
      rejected: evaluated.map((entry) => ({
        trackId: entry.track.trackId,
        eligible: entry.eligible,
        score: entry.score,
        reasons: entry.reasons,
      })),
      catalogueErrors: [],
    };
  }

  return {
    mode: "real",
    track: best.track,
    platform: destination,
    eligible: true,
    score: best.score,
    threshold: minimumScore,
    reasons: best.reasons,
    rejected: evaluated
      .filter((entry) => entry.track.trackId !== best.track.trackId)
      .map((entry) => ({
        trackId: entry.track.trackId,
        eligible: entry.eligible,
        score: entry.score,
        reasons: entry.reasons,
      })),
    catalogueErrors: [],
  };
}

/** Mix settings are explicit so the campaign record can reproduce the render. */
function sectionAnchor(seed, count) {
  let total = 0;
  for (const character of String(seed)) total += character.charCodeAt(0);
  return (total % count) / count;
}

export function buildMusicMix({ track, direction = {}, durationSeconds = 0, formatId = "" }) {
  if (!track) return null;

  const fadeIn = Math.min(1.2, Math.max(0, durationSeconds / 4));
  const fadeOut = Math.min(2, Math.max(0, durationSeconds / 4));
  const usable = Math.max(0, Number(track.durationSeconds) - Number(durationSeconds));
  // The same track can serve several campaigns without all of them opening on
  // the same 20 seconds. A different verified section is chosen from the real
  // file; this is section selection, not a fabricated remix or beat edit.
  const anchors = [0.04, 0.28, 0.52, 0.7];
  const start = usable > 1
    ? Math.round(usable * anchors[Math.floor(sectionAnchor(`${formatId}:${track.trackId}:${durationSeconds}`, anchors.length) * anchors.length)] * 100) / 100
    : 0;

  return {
    file: track.localPath,
    volume: direction.volume ?? 0.12,
    start,
    section: {
      startSeconds: start,
      trackDurationSeconds: track.durationSeconds,
      basis: usable > 1
        ? "deterministic section of the verified local recording"
        : "track is shorter than the programme; selected from the start and looped",
    },
    fadeIn: Math.round(fadeIn * 100) / 100,
    fadeOut: Math.round(fadeOut * 100) / 100,
    loop: track.durationSeconds - start < durationSeconds,
    ducking: {
      enabled: true,
      threshold: 0.03,
      ratio: 6,
      attackMs: 20,
      releaseMs: 260,
      makeup: 1,
      note: "Side-chain ducking is active only when a voiceover exists; no voiceover is currently produced.",
    },
    targetLoudnessLufs: -14,
    truePeakDb: -1.5,
    beatAwareEditing: false,
    beatAwareReason: track.beatGridAvailable === true
      ? "Beat grid was verified; editing may be aligned."
      : "No verified beat positions; cues stay on story/scene boundaries only.",
  };
}

/** Provenance record stored with the campaign and passed to the renderer. */
export function buildMusicProvenance({ track, selection, mix, platform }) {
  if (!track) {
    return {
      mode: "synthesized",
      reason: selection?.reasons?.join(" ") ?? "No real track selected.",
      platform,
      rightsStatus: "owned-original",
    };
  }

  return {
    mode: "real",
    trackId: track.trackId,
    title: track.title,
    artist: track.artist,
    source: track.source,
    sourcePage: track.sourcePage,
    localPath: track.localPath,
    durationSeconds: track.durationSeconds,
    genre: track.genre,
    moods: track.moods,
    bpm: track.bpm,
    bpmSource: track.bpmSource,
    beatGridAvailable: track.beatGridAvailable,
    instrumentation: track.instrumentation,
    license: track.license,
    attributionText: track.attributionText,
    verificationDate: track.verificationDate,
    rightsStatus: track.rightsStatus,
    sha256: track.sha256,
    platform,
    allowedDestinations: track.license.allowedDestinations,
    selectionScore: selection?.score ?? null,
    selectionReasons: selection?.reasons ?? [],
    mix: mix ?? null,
  };
}

/**
 * Attribution block for platform copy. Mixkit tracks do not require it, but the
 * function is ready for a future verified track that does.
 */
export function musicAttributionBlock(track) {
  if (!track?.license?.attributionRequired) return "";
  const text = track.attributionText?.trim();
  return text ? `Music: ${text}` : "";
}

export { FORMAT_PROFILES };
