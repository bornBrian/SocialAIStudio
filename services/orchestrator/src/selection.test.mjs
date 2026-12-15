import test from "node:test";
import assert from "node:assert/strict";

import {
  hashSelection,
  SceneDurationError,
  SelectionValidationError,
  validateSceneDurations,
  validateSelection,
} from "./selection.mjs";
import { selection as fixture, brief } from "./test-support.mjs";

const NOW = new Date("2026-12-12T10:00:00Z");

function clone() {
  return structuredClone(fixture);
}

test("a matching selection passes and produces a stable hash", () => {
  const one = validateSelection({ selection: clone(), brief, now: NOW });
  const two = validateSelection({ selection: clone(), brief, now: NOW });

  assert.equal(one.selectionHash, two.selectionHash);
  assert.equal(one.selectionHash, hashSelection(fixture));
  assert.equal(one.assetCount, 3);
  assert.equal(one.categoryMatches, true);
  assert.deepEqual(one.warnings, []);
});

test("the selection hash changes when the media changes", () => {
  const changed = clone();
  changed.assets[0].filename = "different.mp4";

  assert.notEqual(hashSelection(changed), hashSelection(fixture));
});

test("a category mismatch is rejected unless explicitly allowed", () => {
  const foreign = clone();
  foreign.category = "technology";

  assert.throws(
    () => validateSelection({ selection: foreign, brief, now: NOW }),
    (error) => {
      assert.ok(error instanceof SelectionValidationError);
      assert.match(error.message, /does not match brief category "skincare"/);
      return true;
    },
  );

  const allowed = validateSelection({
    selection: foreign,
    brief,
    now: NOW,
    allowForeignSelection: true,
  });

  assert.equal(allowed.categoryMatches, false);
  assert.ok(allowed.warnings.some((warning) => /explicit override/.test(warning)));
});

test("a stale reused selection is rejected unless explicitly allowed", () => {
  const stale = clone();
  stale.generatedAt = new Date(NOW.getTime() - 8 * 86_400_000).toISOString();

  assert.throws(
    () =>
      validateSelection({
        selection: stale,
        brief,
        now: NOW,
        requireFresh: true,
      }),
    /older than the 168 h limit/,
  );

  const allowed = validateSelection({
    selection: stale,
    brief,
    now: NOW,
    requireFresh: true,
    allowStaleSelection: true,
  });

  assert.ok(allowed.warnings.some((warning) => /allowed by an explicit override/.test(warning)));
});

test("a reused selection without a timestamp is rejected when freshness matters", () => {
  const undated = clone();
  delete undated.generatedAt;

  assert.throws(
    () =>
      validateSelection({
        selection: undated,
        brief,
        now: NOW,
        requireFresh: true,
      }),
    /no valid generatedAt timestamp/,
  );

  const allowed = validateSelection({
    selection: undated,
    brief,
    now: NOW,
    requireFresh: false,
  });

  assert.equal(allowed.selectionGeneratedAt, null);
});

test("malformed assets and approved assets are rejected", () => {
  const malformed = clone();
  delete malformed.assets[1].relativePath;

  assert.throws(
    () => validateSelection({ selection: malformed, brief, now: NOW }),
    /missing relativePath/,
  );

  const approved = clone();
  approved.assets[0].approvedForPublishing = true;

  assert.throws(
    () => validateSelection({ selection: approved, brief, now: NOW }),
    /approvedForPublishing/,
  );

  const empty = clone();
  empty.assets = [];

  assert.throws(
    () => validateSelection({ selection: empty, brief, now: NOW }),
    /contains no assets/,
  );
});

test("scene durations must fit inside their source clips", () => {
  const scenes = [
    { order: 1, purpose: "hook", durationSeconds: 5 },
    { order: 2, purpose: "development", durationSeconds: 6 },
    { order: 3, purpose: "payoff", durationSeconds: 7 },
  ];

  assert.deepEqual(
    validateSceneDurations({ scenes, assets: fixture.assets }),
    { scenesChecked: 3, assetsChecked: 3 },
  );

  const tooLong = scenes.map((scene, index) =>
    index === 1 ? { ...scene, durationSeconds: 12 } : scene,
  );

  assert.throws(
    () => validateSceneDurations({ scenes: tooLong, assets: fixture.assets }),
    (error) => {
      assert.ok(error instanceof SceneDurationError);
      assert.match(error.message, /scene 2/);
      assert.match(error.message, /clip-b\.mp4 is 11s/);
      assert.equal(error.details.failures[0].sceneDurationSeconds, 12);
      assert.equal(error.details.failures[0].assetDurationSeconds, 11);
      return true;
    },
  );

  assert.throws(
    () => validateSceneDurations({ scenes, assets: fixture.assets.slice(0, 2) }),
    /needs 3 clip\(s\).*contains 2/,
  );
});
