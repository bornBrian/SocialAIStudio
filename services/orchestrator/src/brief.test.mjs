import test from "node:test";
import assert from "node:assert/strict";

import { CampaignInputError, hashBrief, validateBrief } from "./brief.mjs";

const brand = {
  id: "clearskin-ai",
  name: "ClearSkin AI",
  endCard: { cta: "Search: ClearSkin AI" },
};

const valid = {
  brand: "clearskin-ai",
  productOrTopic: "skin barrier repair",
  objective: "education",
  audience: "skincare beginners",
  platforms: ["tiktok", "reels"],
  durationDays: 14,
  category: "skincare",
  researchQueries: ["skin barrier"],
};

test("valid brief is normalised with defaults and a stable hash", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  const brief = validateBrief(valid, { brand, now });

  assert.equal(brief.campaignId, "clearskin-ai-2026-12-12" + "-" + brief.briefHash.slice(0, 6));
  assert.equal(brief.callToAction, "Search: ClearSkin AI");
  assert.deepEqual(brief.platforms, ["tiktok", "reels"]);
  assert.equal(brief.campaignWindow.endDate, "2026-12-26");
  assert.equal(hashBrief(brief), brief.briefHash);

  const again = validateBrief(valid, { brand, now });
  assert.equal(again.briefHash, brief.briefHash);
  assert.equal(again.campaignId, brief.campaignId);
});

test("missing and invalid fields are reported together", () => {
  assert.throws(
    () =>
      validateBrief(
        {
          brand: "clearskin-ai",
          objective: "vibes",
          platforms: ["myspace"],
          durationDays: 0,
          category: "skincare",
        },
        { brand },
      ),
    (error) => {
      assert.ok(error instanceof CampaignInputError);
      const joined = error.fields.join("\n");
      assert.match(joined, /productOrTopic is required/);
      assert.match(joined, /audience is required/);
      assert.match(joined, /objective must be one of/);
      assert.match(joined, /unsupported platform "myspace"/);
      assert.match(joined, /durationDays must be an integer/);
      return true;
    },
  );
});

test("brand mismatch and unknown category fail closed", () => {
  assert.throws(
    () => validateBrief({ ...valid, brand: "other-brand" }, { brand }),
    /does not match the loaded profile/,
  );

  assert.throws(
    () =>
      validateBrief(
        { ...valid, category: undefined },
        { brand: { ...brand, id: "unknown-brand" }, now: new Date("2026-12-12") },
      ),
    /category is required/,
  );
});

test("category defaults to skincare for ClearSkin AI only", () => {
  const brief = validateBrief(
    { ...valid, category: undefined },
    { brand, now: new Date("2026-12-12") },
  );

  assert.equal(brief.category, "skincare");
  assert.equal(brief.callToAction, "Search: ClearSkin AI");
});
