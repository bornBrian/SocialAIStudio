import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  parseOutputPath,
  RenderVerificationError,
  verifyRender,
} from "./render.mjs";

const campaignBrand = { publishing: { approved: false } };

const goodProperties = {
  width: 1080,
  height: 1920,
  frameRate: "30/1",
  codec: "h264",
  pixelFormat: "yuv420p",
  frames: 600,
  durationSeconds: 20,
  bytes: 8_696_549,
};

async function makeRender({
  videoBytes = "video-bytes",
  sidecar = {
    platform: "tiktok",
    frame: { width: 1080, height: 1920 },
    durationSeconds: 20,
    publishingApproved: false,
  },
  writeSidecar = true,
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "render-verify-"));
  const videoPath = path.join(directory, "render.mp4");
  const provenancePath = path.join(directory, "render.provenance.json");

  await writeFile(videoPath, videoBytes);
  if (writeSidecar) await writeFile(provenancePath, JSON.stringify(sidecar));

  return { videoPath, provenancePath };
}

function baseInput(overrides = {}) {
  return {
    expectedDurationSeconds: 20,
    expectedWidth: 1080,
    expectedHeight: 1920,
    expectedFrameRate: 30,
    campaignBrand,
    platform: "tiktok",
    ...overrides,
  };
}

test("a correct render and sidecar pass verification", async () => {
  const { videoPath, provenancePath } = await makeRender();
  const result = await verifyRender({
    ...baseInput({ videoPath, provenancePath }),
    probe: () => goodProperties,
  });

  assert.equal(result.verified, true);
  assert.equal(result.properties.durationSeconds, 20);
  assert.ok(result.checks.some((check) => /non-empty MP4/.test(check)));
  assert.ok(result.checks.some((check) => /within 0.25s/.test(check)));
});

test("an empty or missing MP4 fails closed", async () => {
  const { videoPath, provenancePath } = await makeRender({ videoBytes: "" });

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath, provenancePath }),
        probe: () => goodProperties,
      }),
    (error) => {
      assert.ok(error instanceof RenderVerificationError);
      assert.match(error.message, /render file is empty/);
      return true;
    },
  );

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath: path.join(tmpdir(), "does-not-exist.mp4"), provenancePath }),
        probe: () => goodProperties,
      }),
    /render file is missing/,
  );
});

test("duration outside 0.25 seconds of the script target fails", async () => {
  const { videoPath, provenancePath } = await makeRender();

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath, provenancePath }),
        probe: () => ({ ...goodProperties, durationSeconds: 20.5 }),
      }),
    /differs from the script target 20s by more than 0.25s/,
  );
});

test("wrong resolution, frame rate or stream fails", async () => {
  const { videoPath, provenancePath } = await makeRender();

  for (const [properties, pattern] of [
    [{ ...goodProperties, width: 720 }, /720x1920; expected 1080x1920/],
    [{ ...goodProperties, frameRate: "24/1" }, /frame rate 24\/1 does not match expected 30/],
    [{ ...goodProperties, codec: null }, /no decodable video stream/],
  ]) {
    await assert.rejects(
      () =>
        verifyRender({
          ...baseInput({ videoPath, provenancePath }),
          probe: () => properties,
        }),
      pattern,
    );
  }
});

test("a missing or unapproved provenance sidecar fails", async () => {
  const missing = await makeRender({ writeSidecar: false });

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath: missing.videoPath, provenancePath: missing.provenancePath }),
        probe: () => goodProperties,
      }),
    /provenance sidecar is missing or invalid/,
  );

  const unapproved = await makeRender({
    sidecar: {
      platform: "tiktok",
      frame: { width: 1080, height: 1920 },
      durationSeconds: 20,
      publishingApproved: true,
    },
  });

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath: unapproved.videoPath, provenancePath: unapproved.provenancePath }),
        probe: () => goodProperties,
      }),
    /publishingApproved: false/,
  );
});

test("missing ffprobe fails closed unless the explicit override is used", async () => {
  const { videoPath, provenancePath } = await makeRender();

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({ videoPath, provenancePath }),
        probe: () => null,
      }),
    /ffprobe could not verify the render \(fail closed\)/,
  );

  const overridden = await verifyRender({
    ...baseInput({ videoPath, provenancePath }),
    probe: () => null,
    allowUnverifiedRender: true,
  });

  assert.equal(overridden.verified, true);
  assert.equal(overridden.unverifiedProperties, true);
});

test("render provenance attribution must cover exactly the selected clips", async () => {
  const sidecar = {
    platform: "tiktok",
    frame: { width: 1080, height: 1920 },
    durationSeconds: 20,
    publishingApproved: false,
    attribution: {
      required: true,
      provider: "Pexels",
      providerUrl: "https://www.pexels.com/",
      assetFilenames: ["a.mp4", "b.mp4"],
      credits: [],
    },
  };

  const matching = await makeRender({ sidecar });
  const passed = await verifyRender({
    ...baseInput({
      videoPath: matching.videoPath,
      provenancePath: matching.provenancePath,
      expectedAttributionFilenames: ["b.mp4", "a.mp4"],
    }),
    probe: () => goodProperties,
  });

  assert.ok(passed.checks.some((check) => /attribution covers 2 selected clip/.test(check)));

  const mismatched = await makeRender({ sidecar });

  await assert.rejects(
    () =>
      verifyRender({
        ...baseInput({
          videoPath: mismatched.videoPath,
          provenancePath: mismatched.provenancePath,
          expectedAttributionFilenames: ["a.mp4", "c.mp4"],
        }),
        probe: () => goodProperties,
      }),
    /provenance attribution covers/,
  );
});

test("the renderer output path must be reported exactly", () => {
  assert.equal(
    parseOutputPath("Rendering...\nOutput: D:\\out\\clip.mp4\nOutput: D:\\out\\clip.mp4\n"),
    "D:\\out\\clip.mp4",
  );
  assert.equal(parseOutputPath("SOCIAL AI STUDIO\nno output here\n"), null);
  assert.equal(parseOutputPath(""), null);
});
