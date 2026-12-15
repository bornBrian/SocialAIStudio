import test from "node:test";
import assert from "node:assert/strict";

import { validatePlatformPackage } from "./validation.mjs";

const media = {
  width: 1080,
  height: 1920,
  durationSeconds: 18,
  bytes: 6_000_000,
  container: "mp4",
  videoCodec: "h264",
  audioCodec: "aac",
};

const approval = { decision: "approved", reviewer: "Ada Reviewer", approvedAt: "2026-12-14T10:00:00.000Z" };

function valid(overrides = {}) {
  return validatePlatformPackage({
    platform: "tiktok",
    campaignId: "campaign-1",
    brandId: "brand-a",
    caption: "A calm skincare note. Footage by Pexels.",
    hashtags: ["#skincare"],
    media,
    approval,
    footageProvider: "Pexels",
    ...overrides,
  });
}

test("a correct vertical package passes platform checks", () => {
  const result = valid();
  assert.equal(result.ok, true);
  assert.equal(result.status, "ready");
  assert.equal(result.blockers.length, 0);
  assert.equal(result.checks.find((entry) => entry.id === "aspect").status, "pass");
  assert.equal(result.checks.find((entry) => entry.id === "humanApproval").status, "pass");
});

test("validation never claims that live publishing is available", () => {
  const result = valid();
  assert.equal(result.livePublishingEnabled, false);
  assert.equal(result.checks.find((entry) => entry.id === "livePolicy").status, "warn");
});

test("a wrong aspect is a blocker", () => {
  const result = valid({ media: { ...media, width: 1920, height: 1080 } });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((entry) => entry.id === "aspect"));
});

test("a caption above the platform limit is a blocker", () => {
  const result = valid({ caption: "x".repeat(2300) });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((entry) => entry.id === "caption"));
});

test("missing human approval blocks the package", () => {
  const result = valid({ approval: null });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((entry) => entry.id === "humanApproval"));
});

test("missing brand identity blocks a cross-brand publication", () => {
  const result = valid({ brandId: "" });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((entry) => entry.id === "brand"));
});

test("YouTube requires a title and enforces the Shorts duration", () => {
  const withoutTitle = validatePlatformPackage({
    platform: "youtube",
    campaignId: "c",
    brandId: "b",
    caption: "Caption",
    media: { ...media, durationSeconds: 240 },
    approval,
  });
  assert.equal(withoutTitle.ok, false);
  assert.ok(withoutTitle.blockers.some((entry) => entry.id === "title"));
  assert.ok(withoutTitle.blockers.some((entry) => entry.id === "duration"));

  const withTitle = validatePlatformPackage({
    platform: "youtube",
    campaignId: "c",
    brandId: "b",
    caption: "Caption",
    title: "A short vertical note #Shorts",
    media,
    approval,
  });
  assert.equal(withTitle.ok, true);
});

test("missing media facts fail instead of guessing", () => {
  const result = valid({ media: null });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some((entry) => entry.id === "media"));
});
