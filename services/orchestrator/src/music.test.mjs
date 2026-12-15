import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { importMusicFile } from "./music-import.mjs";

import {
  buildMusicMix,
  checkTrackRights,
  loadMusicCatalogue,
  selectMusicTrack,
  validateMusicCatalogue,
  validateMusicTrack,
  verifyTrackFile,
} from "./music-library.mjs";

const catalogue = await loadMusicCatalogue();
const baseTrack = structuredClone(catalogue.tracks[0]);
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

function invalidTrack(mutator) {
  const track = structuredClone(baseTrack);
  mutator(track);
  return track;
}

test("the shipped catalogue contains only verified, hashed tracks", () => {
  const result = validateMusicCatalogue(catalogue);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(catalogue.tracks.length, 3);
  assert.ok(catalogue.tracks.every((track) => track.rightsStatus === "verified"));
  assert.ok(catalogue.tracks.every((track) => /^[a-f0-9]{64}$/.test(track.sha256)));
});

test("licence eligibility is destination-specific", () => {
  const restricted = invalidTrack((track) => {
    track.trackId = "platform-only";
    track.license.rightsProfile = "tiktok-only";
    track.license.allowedDestinations = ["tiktok"];
    track.license.platformRestricted = true;
    track.license.externalVideoExport = false;
  });

  assert.equal(checkTrackRights(restricted, "tiktok").ok, false);
  assert.equal(checkTrackRights(restricted, "youtube").ok, false);
  assert.match(checkTrackRights(restricted, "youtube").reason, /does not establish|allows/);

  const crossPlatform = checkTrackRights(baseTrack, "shorts");
  assert.equal(crossPlatform.ok, true);
  assert.equal(crossPlatform.platform, "youtube");
});

test("missing licence metadata and missing attribution fail closed", () => {
  const noLicence = invalidTrack((track) => {
    track.license.url = null;
    track.license.commercialUse = false;
  });
  assert.equal(validateMusicTrack(noLicence).ok, false);
  assert.match(validateMusicTrack(noLicence).errors.join("; "), /license.url|commercial/);

  const missingCredit = invalidTrack((track) => {
    track.license.attributionRequired = true;
    track.attributionText = null;
  });
  assert.equal(validateMusicTrack(missingCredit).ok, false);
  assert.match(validateMusicTrack(missingCredit).errors.join("; "), /attributionText/);

  const noRights = invalidTrack((track) => {
    track.rightsStatus = "unknown";
  });
  assert.equal(selectMusicTrack({
    catalogue: { tracks: [noRights] },
    formatId: "cinematic-story",
    platform: "tiktok",
    durationSeconds: 18,
  }).mode, "synthesized");
});

test("duplicate track ids and SHA-256 values are rejected", () => {
  const duplicateId = { schemaVersion: 1, tracks: [baseTrack, { ...baseTrack, sha256: "a".repeat(64) }] };
  assert.equal(validateMusicCatalogue(duplicateId).ok, false);

  const duplicateHash = { schemaVersion: 1, tracks: [baseTrack, { ...baseTrack, trackId: "other" }] };
  assert.equal(validateMusicCatalogue(duplicateHash).ok, false);
});

test("music file integrity detects a hash mismatch and a missing file", async () => {
  const ok = await verifyTrackFile(baseTrack, { baseDirectory: repoRoot });
  assert.equal(ok.ok, true);

  const tampered = { ...baseTrack, sha256: "0".repeat(64) };
  const mismatch = await verifyTrackFile(tampered, { baseDirectory: repoRoot });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /SHA-256 mismatch/);

  const missing = await verifyTrackFile({ ...baseTrack, localPath: "assets/music/mixkit/not-there.mp3" }, {
    baseDirectory: repoRoot,
  });
  assert.equal(missing.ok, false);
});

test("selection matches format mood/tempo and stays deterministic", () => {
  const education = selectMusicTrack({
    catalogue,
    formatId: "educational-problem-solution",
    platform: "tiktok",
    durationSeconds: 18,
  });
  const cinematic = selectMusicTrack({
    catalogue,
    formatId: "cinematic-story",
    platform: "tiktok",
    durationSeconds: 18,
  });
  const meme = selectMusicTrack({
    catalogue,
    formatId: "relatable-meme",
    platform: "tiktok",
    durationSeconds: 18,
  });

  assert.equal(education.mode, "real");
  assert.equal(education.track.trackId, "mixkit-443");
  assert.equal(cinematic.mode, "real");
  assert.equal(cinematic.track.trackId, "mixkit-614");
  assert.equal(meme.mode, "synthesized");
  assert.match(meme.reasons.join(" "), /below the 40 threshold/);

  const repeat = selectMusicTrack({
    catalogue,
    formatId: "educational-problem-solution",
    platform: "tiktok",
    durationSeconds: 18,
  });
  assert.equal(repeat.track.trackId, education.track.trackId);
  assert.deepEqual(repeat.reasons, education.reasons);
});

test("the manual import workflow records a verified track without a provider API", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "music-import-"));
  try {
    const result = await importMusicFile({
      file: path.resolve(repoRoot, baseTrack.localPath),
      baseDirectory: directory,
      catalogFile: path.join(directory, "catalog.json"),
      dryRun: true,
      track: {
        trackId: "test-track",
        title: "Test Track",
        artist: "Test Artist",
        source: "Mixkit",
        sourceId: "999",
        sourcePage: "https://example.com/track",
        license: "Mixkit Stock Music Free License",
        licenseUrl: "https://example.com/licence",
        rightsProfile: "cross-platform",
        allowedDestinations: ["tiktok", "instagram", "youtube", "facebook"],
        commercialUse: true,
        monetizedUse: true,
        editingAllowed: true,
        externalExport: true,
        platformRestricted: false,
        genre: "Ambient",
        mood: "calm,reflective",
        verifiedAt: "2026-12-12",
      },
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.record.sha256, baseTrack.sha256);
    assert.equal(result.record.durationSeconds, baseTrack.durationSeconds);
    assert.equal(result.record.rightsStatus, "verified");
    assert.equal(result.record.license.allowedDestinations.includes("youtube"), true);
    assert.equal(result.record.localPath.startsWith("assets/music/mixkit/"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("mix settings include fades, ducking and no invented beat alignment", () => {
  const selected = selectMusicTrack({
    catalogue,
    formatId: "cinematic-story",
    platform: "tiktok",
    durationSeconds: 18,
  });
  const mix = buildMusicMix({ track: selected.track, direction: { volume: 0.14 }, durationSeconds: 18 });

  assert.equal(mix.fadeIn > 0, true);
  assert.equal(mix.fadeOut > 0, true);
  assert.equal(mix.ducking.enabled, true);
  assert.equal(mix.beatAwareEditing, false);
  assert.match(mix.beatAwareReason, /No verified beat positions/);
  assert.equal(mix.loop, false);
});
