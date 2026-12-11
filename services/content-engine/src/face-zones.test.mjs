import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { readFile, rm, access } from "node:fs/promises";

const serviceDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repoRoot = path.resolve(serviceDir, "../..");
const output = path.resolve(
  serviceDir,
  "../../tmp/face-zones-integration.json",
);
const selectionFile = path.join(serviceDir, "data", "selected-media.json");

function pythonCommand() {
  for (const candidate of ["python", "python3", "py"]) {
    try {
      execFileSync(candidate, ["-c", "import cv2"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try the next interpreter.
    }
  }

  return null;
}

after(async () => {
  await rm(output, { force: true });
});

test("face-zone stage analyses exactly the selected clips", async (t) => {
  const python = pythonCommand();

  if (!python) {
    t.skip("Python with OpenCV is not available");
    return;
  }

  try {
    await access(selectionFile);
  } catch {
    t.skip("No selected-media.json yet (tests run before the pipeline)");
    return;
  }

  const selection = JSON.parse(await readFile(selectionFile, "utf8"));
  const expected = selection.assets.map((asset) => asset.filename).sort();

  execFileSync(
    python,
    ["src/face-zones.py", "--selected", "--output", output],
    { cwd: serviceDir, stdio: "pipe" },
  );

  const report = JSON.parse(await readFile(output, "utf8"));
  const actual = Object.keys(report).sort();

  assert.deepEqual(actual, expected, "report must match the selected media only");

  for (const [filename, result] of Object.entries(report)) {
    assert.equal(result.error, undefined, `${filename} failed to decode`);
    assert.ok(Array.isArray(result.faces), `${filename} has no faces array`);
    assert.ok(result.samples > 0, `${filename} was not sampled`);

    for (const face of result.faces) {
      for (const key of ["x", "y", "w", "h"]) {
        assert.ok(face[key] >= 0 && face[key] <= 1, `${filename} ${key} out of range`);
      }
      assert.ok(face.x + face.w <= 1.001, `${filename} face exceeds frame width`);
      assert.ok(face.y + face.h <= 1.001, `${filename} face exceeds frame height`);
      assert.ok(face.time >= 0 && face.time <= 60, `${filename} face time out of range`);
    }
  }

  // The renderer resolves this exact default path on CI.
  assert.equal(
    path.relative(repoRoot, output).startsWith("tmp"),
    true,
    "test output stays inside the repo tmp folder",
  );
});
