import test from "node:test";
import assert from "node:assert/strict";

import {
  validateCampaignForm,
  formatBytes,
  formatDuration,
  formatRuntime,
  jobProgress,
  buildQualityRows,
  groupArtifacts,
  statusLabel,
  qualityTone,
  gateLabel,
  escapeHtml,
  creativeFormatLabel,
  reviewState,
  truncate,
} from "../public/lib.mjs";

function validValues(overrides = {}) {
  return {
    brand: "clearskin-ai",
    campaignId: "clearskin-demo",
    productOrTopic: "barrier repair",
    audience: "skincare users",
    objective: "education",
    category: "skincare",
    durationDays: 7,
    platforms: ["tiktok", "reels"],
    concepts: 3,
    maxDownloads: 3,
    acquire: false,
    ...overrides,
  };
}

test("campaign form validation accepts a complete brief", () => {
  assert.deepEqual(validateCampaignForm(validValues()), {});
});

test("campaign form validation rejects missing and malformed fields", () => {
  const errors = validateCampaignForm(validValues({ productOrTopic: "", platforms: [], campaignId: "Bad Id", durationDays: 0 }));
  assert.ok(errors.productOrTopic);
  assert.ok(errors.platforms);
  assert.ok(errors.campaignId);
  assert.ok(errors.durationDays);
});

test("campaign form validation bounds concepts and acquisition downloads", () => {
  assert.ok(validateCampaignForm(validValues({ concepts: 7 })).concepts);
  assert.ok(validateCampaignForm(validValues({ acquire: true, maxDownloads: 11 })).maxDownloads);
  assert.deepEqual(validateCampaignForm(validValues({ acquire: true, maxDownloads: 10 })), {});
});

test("formatting helpers produce stable human values", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  assert.equal(formatDuration(17.2), "17.2 s");
  assert.equal(formatDuration(72), "1m 12s");
  assert.equal(formatRuntime(90), "1m 30s");
  assert.equal(truncate("abcdefgh", 5), "abcd…");
});

test("job progress is clamped and quality tones follow thresholds", () => {
  assert.equal(jobProgress({ progress: -5 }), 0);
  assert.equal(jobProgress({ progress: 140 }), 100);
  assert.equal(jobProgress({}), 0);
  assert.equal(qualityTone(90), "good");
  assert.equal(qualityTone(75), "warn");
  assert.equal(qualityTone(40), "bad");
});

test("quality rows keep the seven primary dimensions in order", () => {
  const rows = buildQualityRows({
    dimensions: {
      technical: { score: 80, reason: "technical" },
      story: { score: 90, reason: "story" },
      visualDiversity: { score: 88, reason: "diversity" },
      scriptOriginality: { score: 95, reason: "original" },
      audio: { score: 84, reason: "audio" },
      platform: { score: 100, reason: "platform" },
      provenanceRights: { score: 92, reason: "rights" },
      creativeCoherence: { score: 90, reason: "alias" },
    },
  });
  assert.deepEqual(rows.map((row) => row.key), [
    "technical",
    "story",
    "visualDiversity",
    "scriptOriginality",
    "audio",
    "platform",
    "provenanceRights",
  ]);
});

test("artifact grouping and labels are presentation-only", () => {
  const groups = groupArtifacts([
    { path: "render/a.mp4", kind: "video" },
    { path: "audio/a.wav", kind: "audio" },
    { path: "campaign-manifest.json", kind: "text" },
    { path: "weird.bin", kind: "other" },
  ]);
  assert.deepEqual(groups.map((group) => group.kind), ["video", "audio", "text", "other"]);
  assert.equal(statusLabel("approval_required"), "Approval required");
  assert.equal(gateLabel("humanApproval"), "Named human approval");
  assert.equal(creativeFormatLabel("myth-vs-fact"), "Myth vs fact");
  assert.equal(reviewState(null).label, "Not reviewed");
  assert.equal(reviewState({ decision: "approved" }).tone, "good");
});

test("HTML escaping neutralises markup from package data", () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});
