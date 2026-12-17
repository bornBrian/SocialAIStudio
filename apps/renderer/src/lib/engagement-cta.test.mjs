import test from "node:test";
import assert from "node:assert/strict";

import { resolveEngagementCta, engagementCtaBox } from "./engagement-cta.mjs";
import { resolvePlatform } from "./platform-specs.mjs";

test("Shorts get a subscribe button and TikTok/Reels get follow + like", () => {
  assert.equal(resolveEngagementCta("shorts").label, "SUBSCRIBE");
  assert.equal(resolveEngagementCta("tiktok").label, "FOLLOW + LIKE");
  assert.equal(resolveEngagementCta("reels").label, "FOLLOW + LIKE");
  assert.equal(resolveEngagementCta("generic"), null);
});

test("brand can turn the engagement CTA off", () => {
  assert.equal(resolveEngagementCta("shorts", { engagementCta: { enabled: false } }), null);
});

test("button stays inside the vertical frame and keeps clear of the title", () => {
  for (const platform of ["shorts", "tiktok", "reels"]) {
    const spec = resolvePlatform(platform, "9:16");
    const box = engagementCtaBox({ spec, label: "FOLLOW + LIKE" });
    assert.ok(box.x >= 0 && box.x + box.width <= spec.frame.width);
    assert.ok(box.y > 420 + 250 * (spec.frame.height / 1920));
    assert.ok(box.y + box.height < 870 * (spec.frame.height / 1920));
  }
});
