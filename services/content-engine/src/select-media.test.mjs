import test from "node:test";
import assert from "node:assert/strict";

import { isEligible, missingProvenance } from "./select-media.mjs";

test("assets without trustworthy provenance are excluded from selection", () => {
  const bare = { filename: "Pexels-123.mp4" };
  const reasons = missingProvenance(bare);

  assert.ok(reasons.includes("missing sourceUrl"));
  assert.ok(reasons.includes("missing creator"));
  assert.ok(reasons.includes("missing licence declaration"));
  assert.ok(reasons.includes("missing stable Pexels id"));
});

test("unknown creator or licence is treated as missing, never guessed", () => {
  const reasons = missingProvenance({
    filename: "Pexels-123.mp4",
    pexelsVideoId: 123,
    sourceUrl: "https://www.pexels.com/video/example-123/",
    creator: "unknown",
    licenseStatus: "unknown",
    licenseSource: "",
  });

  assert.deepEqual(reasons, ["missing creator", "missing licence declaration"]);
});

test("placeholder creator variants are rejected case-insensitively", () => {
  for (const creator of [
    "unknown",
    "Unknown creator",
    "UNKNOWN CREATOR",
    "unknown Creator",
    " unknown ",
  ]) {
    const reasons = missingProvenance({
      filename: "Pexels-123.mp4",
      pexelsVideoId: 123,
      sourceUrl: "https://www.pexels.com/video/example-123/",
      creator,
      licenseStatus: "pexels-license-family-declared",
      licenseSource: "Pexels License",
    });

    assert.ok(
      reasons.includes("missing creator"),
      `placeholder creator accepted: ${JSON.stringify(creator)}`,
    );
  }
});

test("empty, whitespace-only and missing creators are rejected", () => {
  for (const creator of ["", "   ", undefined, null]) {
    const reasons = missingProvenance({
      filename: "Pexels-123.mp4",
      pexelsVideoId: 123,
      sourceUrl: "https://www.pexels.com/video/example-123/",
      creator,
      licenseStatus: "pexels-license-family-declared",
      licenseSource: "Pexels License",
    });

    assert.ok(reasons.includes("missing creator"));
  }
});

test("a legitimate name containing 'unknown' is not treated as a placeholder", () => {
  assert.deepEqual(
    missingProvenance({
      filename: "Pexels-123.mp4",
      pexelsVideoId: 123,
      sourceUrl: "https://www.pexels.com/video/example-123/",
      creator: "Unknown Roads Studio",
      licenseStatus: "pexels-license-family-declared",
      licenseSource: "Pexels License",
    }),
    [],
  );
});

test("an asset with a placeholder creator cannot enter the selected list", () => {
  const base = {
    filename: "Pexels-123.mp4",
    category: "skincare",
    pexelsVideoId: 123,
    sourceUrl: "https://www.pexels.com/video/example-123/",
    licenseStatus: "pexels-license-family-declared",
    licenseSource: "Pexels License",
    verticalSuitable: true,
    technicalQualityStatus: "technical-check-passed",
    approvedForPublishing: false,
    durationSeconds: 12,
  };
  const motion = { stabilityScore: 20 };

  assert.equal(isEligible({ ...base, creator: "Unknown creator" }, "skincare", motion), false);
  assert.equal(isEligible({ ...base, creator: "Unknown Roads Studio" }, "skincare", motion), true);
});

test("technically rejected or unanalysed footage never becomes eligible", () => {
  const base = {
    filename: "Pexels-123.mp4",
    category: "skincare",
    pexelsVideoId: 123,
    sourceUrl: "https://www.pexels.com/video/example-123/",
    creator: "Test Creator",
    licenseStatus: "pexels-license-family-declared",
    licenseSource: "Pexels License",
    verticalSuitable: true,
    approvedForPublishing: false,
    durationSeconds: 12,
  };
  const motion = { stabilityScore: 20 };

  assert.equal(
    isEligible({ ...base, technicalQualityStatus: "needs-attention" }, "skincare", motion),
    false,
  );
  assert.equal(
    isEligible({ ...base, technicalQualityStatus: "analysis-failed" }, "skincare", motion),
    false,
  );
  assert.equal(
    isEligible({ ...base, technicalQualityStatus: "pending" }, "skincare", motion),
    false,
  );
  assert.equal(
    isEligible({ ...base, technicalQualityStatus: "technical-check-passed" }, "skincare", null),
    false,
    "a clip without reliable motion analysis is not selectable",
  );
});

test("a fully documented Pexels asset passes provenance", () => {
  assert.deepEqual(
    missingProvenance({
      filename: "Pexels-123.mp4",
      pexelsVideoId: 123,
      sourceUrl: "https://www.pexels.com/video/example-123/",
      creator: "Test Creator",
      licenseStatus: "pexels-license-family-declared",
      licenseSource: "Pexels License",
    }),
    [],
  );
});
