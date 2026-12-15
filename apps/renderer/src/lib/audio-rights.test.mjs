import test from "node:test";
import assert from "node:assert/strict";

import { enforceMusicRights, musicRightsDecision } from "./audio-rights.mjs";

const track = {
  rightsStatus: "verified",
  allowedDestinations: ["tiktok", "instagram", "youtube", "facebook"],
  externalVideoExport: true,
};

test("verified cross-platform music is accepted only for listed destinations", () => {
  assert.equal(musicRightsDecision(track, "tiktok").ok, true);
  assert.equal(musicRightsDecision(track, "reels").destination, "instagram");
  assert.equal(musicRightsDecision(track, "shorts").destination, "youtube");

  assert.equal(musicRightsDecision({ ...track, allowedDestinations: ["tiktok"] }, "shorts").ok, false);
  assert.match(musicRightsDecision({ ...track, allowedDestinations: ["tiktok"] }, "shorts").reason, /not youtube/);
});

test("unknown rights are rejected while labelled synthesis is allowed", () => {
  assert.equal(musicRightsDecision({ rightsStatus: "unknown" }, "tiktok").ok, false);
  assert.equal(musicRightsDecision({ synthetic: true, rightsStatus: "unknown" }, "tiktok").ok, true);
  assert.equal(musicRightsDecision({ rightsStatus: "owned-original" }, "tiktok").ok, true);
});

test("enforcement separates accepted and rejected entries", () => {
  const result = enforceMusicRights([
    track,
    { trackId: "tiktok-only", rightsStatus: "verified", allowedDestinations: ["tiktok"] },
  ], "shorts");

  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].entry.trackId, "tiktok-only");
});
