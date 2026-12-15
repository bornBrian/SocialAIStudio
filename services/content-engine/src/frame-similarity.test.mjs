import test from "node:test";
import assert from "node:assert/strict";

import {
  compareFrameHashes,
  dhashFromGray,
  hammingDistance,
  hashSimilarity,
  sampleFrameTimes,
  visualSimilarityForSequence,
  NEAR_DUPLICATE_THRESHOLD,
  REPEATED_COMPOSITION_THRESHOLD,
} from "./frame-similarity.mjs";

function gradientBuffer(increasing = true) {
  const buffer = Buffer.alloc(9 * 8);
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 9; column += 1) {
      buffer[row * 9 + column] = increasing ? column * 20 : 200 - column * 20;
    }
  }
  return buffer;
}

test("dHash is deterministic and encodes left-to-right gradients", () => {
  const increasing = dhashFromGray(gradientBuffer(true));
  const decreasing = dhashFromGray(gradientBuffer(false));

  assert.equal(increasing.length, 16);
  assert.equal(decreasing.length, 16);
  assert.equal(increasing, "0000000000000000");
  assert.equal(decreasing, "ffffffffffffffff");
  assert.equal(dhashFromGray(gradientBuffer(true)), increasing);
});

test("hamming distance and similarity are bounded and symmetric", () => {
  assert.equal(hammingDistance("0000000000000000", "ffffffffffffffff"), 64);
  assert.equal(hashSimilarity("0000000000000000", "ffffffffffffffff"), 0);
  assert.equal(hashSimilarity("ffffffffffffffff", "ffffffffffffffff"), 1);
  assert.equal(hashSimilarity("0000000000000001", "0000000000000000"), 0.984);
});

test("identical clips are near-duplicates and repeated compositions", () => {
  const hashes = ["0123456789abcdef", "fedcba9876543210", "00ff00ff00ff00ff"];
  const comparison = compareFrameHashes(hashes, [...hashes]);

  assert.equal(comparison.similarity, 1);
  assert.equal(comparison.max, 1);
  assert.equal(comparison.nearDuplicate, true);
  assert.equal(comparison.repeatedComposition, true);
  assert.equal(comparison.thresholds.nearDuplicate, NEAR_DUPLICATE_THRESHOLD);
  assert.equal(comparison.thresholds.repeatedComposition, REPEATED_COMPOSITION_THRESHOLD);
});

test("unrelated clips are not reported as repeated compositions", () => {
  const comparison = compareFrameHashes(
    ["0000000000000000", "0000000000000000", "0000000000000000"],
    ["ffffffffffffffff", "ffffffffffffffff", "ffffffffffffffff"],
  );

  assert.equal(comparison.similarity, 0);
  assert.equal(comparison.nearDuplicate, false);
  assert.equal(comparison.repeatedComposition, false);
});

test("frame sample times stay inside the clip", () => {
  assert.deepEqual(sampleFrameTimes(10), [2, 5, 8]);
  assert.deepEqual(sampleFrameTimes(2), [0.4, 1, 1.6]);
  assert.deepEqual(sampleFrameTimes(0), []);
  assert.deepEqual(sampleFrameTimes(Number.NaN), []);
});

test("sequence comparison reports near duplicates and missing signatures", () => {
  const signatures = {
    clips: {
      "a.mp4": { hashes: ["1111111111111111", "2222222222222222"] },
      "b.mp4": { hashes: ["1111111111111111", "2222222222222222"] },
      "c.mp4": { hashes: ["ffffffffffffffff", "0000000000000000"] },
    },
  };

  const result = visualSimilarityForSequence(signatures, ["a.mp4", "b.mp4", "c.mp4"]);
  assert.equal(result.pairs.length, 3);
  assert.equal(result.nearDuplicates, 1);
  assert.equal(result.repeatedCompositions, 1);
  assert.equal(result.maxSimilarity, 1);
  assert.equal(result.missing.length, 0);
  assert.match(result.method, /dHash/);

  const missing = visualSimilarityForSequence(signatures, ["a.mp4", "missing.mp4"]);
  assert.equal(missing.pairs.length, 0);
  assert.equal(missing.missing.length, 1);
});
