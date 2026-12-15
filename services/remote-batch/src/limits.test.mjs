import assert from "node:assert/strict";
import test from "node:test";

import { dayKey, checkLimit, reserve, settle, release, summarizeDay } from "./limits.mjs";

const day = "2026-12-14";

test("the day key is UTC", () => {
  assert.equal(dayKey(new Date("2026-12-14T23:30:00.000Z")), "2026-12-14");
  assert.equal(dayKey(new Date("2026-12-15T00:30:00.000Z")), "2026-12-15");
});

test("a fresh brand can publish once per platform", () => {
  const result = checkLimit({ counters: {}, brandId: "clearskin-ai", platform: "tiktok", day });
  assert.equal(result.allowed, true);
  assert.equal(result.current.platform, 0);
});

test("the per-platform limit blocks a second post on the same day", () => {
  const counters = reserve({ counters: {}, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  const result = checkLimit({ counters, brandId: "clearskin-ai", platform: "tiktok", day });

  assert.equal(result.allowed, false);
  assert.match(result.reasons[0], /limit 1/);
});

test("another platform is still allowed", () => {
  const counters = reserve({ counters: {}, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  assert.equal(checkLimit({ counters, brandId: "clearskin-ai", platform: "youtube", day }).allowed, true);
});

test("the brand total limit applies across platforms", () => {
  let counters = {};
  for (const [index, platform] of ["tiktok", "instagram", "youtube"].entries()) {
    counters = reserve({ counters, brandId: "clearskin-ai", platform, day, publicationId: `pub_${index}` });
  }
  const result = checkLimit({
    counters,
    brandId: "clearskin-ai",
    platform: "tiktok",
    day,
    limits: { perPlatformPerDay: 5, totalPerDay: 2 },
  });

  assert.equal(result.allowed, false);
  assert.match(result.reasons.join(" "), /limit 2/);
});

test("a definite failure gives the slot back", () => {
  let counters = reserve({ counters: {}, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  assert.equal(checkLimit({ counters, brandId: "clearskin-ai", platform: "tiktok", day }).allowed, false);

  counters = release({ counters, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  assert.equal(checkLimit({ counters, brandId: "clearskin-ai", platform: "tiktok", day }).allowed, true);
  assert.equal(counters[day].__reservations.pub_a.state, "released");
});

test("an unknown outcome stays counted, so a retry cannot exceed the limit", () => {
  let counters = reserve({ counters: {}, brandId: "clearskin-ai", platform: "instagram", day, publicationId: "pub_b" });
  counters = settle({ counters, day, publicationId: "pub_b", state: "unknown" });

  assert.equal(checkLimit({ counters, brandId: "clearskin-ai", platform: "instagram", day }).allowed, false);
  assert.equal(counters[day].__reservations.pub_b.state, "unknown");
});

test("reserve does not mutate its input", () => {
  const counters = {};
  reserve({ counters, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  assert.deepEqual(counters, {});
});

test("a day summary reports the total and the platforms", () => {
  const counters = reserve({ counters: {}, brandId: "clearskin-ai", platform: "tiktok", day, publicationId: "pub_a" });
  const summary = summarizeDay({ counters, day, brandId: "clearskin-ai" });
  assert.equal(summary.total, 1);
  assert.equal(summary.platforms.tiktok, 1);
});
