import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyBrandDefaults,
  loadBrand,
  listBrands,
  scriptDuration,
  validateBrand,
} from "./brand.mjs";
import { overrideSafeArea, resolvePlatform } from "./platform-specs.mjs";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);

test("the ClearSkin brand profile loads and validates", async () => {
  const brand = await loadBrand(projectRoot, "clearskin-ai");

  assert.equal(brand.id, "clearskin-ai");
  assert.equal(brand.outputStem, "clearskin");
  assert.equal(scriptDuration(brand) + 4, 15);
  assert.equal(brand.publishing.approved, false);
  assert.equal(brand.audio.enabled, false);
});

test("brands are discoverable by id", async () => {
  const brands = await listBrands(projectRoot);
  assert.ok(brands.includes("clearskin-ai"));
});

test("missing required keys are rejected", () => {
  assert.throws(() => validateBrand({ id: "x" }), /required key/);
  assert.throws(
          () =>
        validateBrand({
          id: "x",
          name: "X",
          typography: {},
          endCard: { title: "X" },
          scenes: [],
        }),
      /at least one scene/,
  );
});

test("invalid typography and safe-area values are rejected", () => {
  const base = {
    id: "x",
    name: "X",
    typography: {},
    endCard: { title: "X" },
    scenes: [{ headline: "Hi", duration: 2 }],
  };

  for (const typography of [
    { headlineSize: 0 },
    { headlineSize: 500 },
    { maxHeadlineLines: 0 },
    { widthSafetyFactor: 2 },
    { widthSafetyFactor: 0 },
    { scrimOpacity: 1.5 },
    { safeAreaOverride: { top: 0.8, bottom: 0.2 } },
    { safeAreaOverride: { left: 0.8, right: 0.2 } },
    { safeAreaOverride: { top: -0.1 } },
  ]) {
    assert.throws(
      () => validateBrand({ ...base, typography }),
      /typography|safeAreaOverride/,
      JSON.stringify(typography),
    );
  }

  assert.throws(
    () => validateBrand({ ...base, endCard: {} }),
    /endCard.title/,
  );
});

test("invalid brand JSON fails with the file path", async () => {
  await assert.rejects(loadBrand(projectRoot, "does-not-exist"), /not found/);
});

test("defaults fill typography and publishing safety", () => {
  const brand = applyBrandDefaults({
    id: "x",
    name: "X",
    typography: {},
    endCard: {},
    scenes: [{ headline: "Hi", duration: 2 }],
  });

  assert.equal(brand.typography.headlineSize, 62);
  assert.equal(brand.typography.verticalAnchor, "lower-third");
  assert.equal(brand.publishing.approved, false);
  assert.equal(brand.audio.enabled, false);
});

test("safe area override is applied and clamped to the frame", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const overridden = overrideSafeArea(spec, { top: 0.2, bottom: 0.7 });

  assert.equal(overridden.safe.y, 384);
  assert.equal(overridden.safe.y + overridden.safe.h, 1344);
  assert.equal(overridden.safe.x, spec.safe.x);

  assert.deepEqual(overrideSafeArea(spec, {}), spec);
});
