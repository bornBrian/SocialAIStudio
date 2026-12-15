import test from "node:test";
import assert from "node:assert/strict";

import { probeMedia } from "./probe.mjs";

test("probeMedia reads video and audio facts", () => {
  const spawn = () => ({
    status: 0,
    stdout: JSON.stringify({
      streams: [
        { codec_type: "video", codec_name: "h264", width: 1080, height: 1920 },
        { codec_type: "audio", codec_name: "aac" },
      ],
      format: { duration: "18.000000", size: "6320561", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    }),
  });

  const facts = probeMedia("ignored.mp4", { spawn });
  assert.equal(facts.ok, true);
  assert.equal(facts.videoCodec, "h264");
  assert.equal(facts.audioCodec, "aac");
  assert.equal(facts.container, "mp4");
  assert.equal(facts.bytes, 6320561);
});

test("probeMedia fails honestly when ffprobe is missing or has no video", () => {
  assert.equal(probeMedia("x.mp4", { spawn: () => ({ error: new Error("ENOENT"), status: null }) }).ok, false);
  assert.equal(
    probeMedia("x.mp4", { spawn: () => ({ status: 0, stdout: JSON.stringify({ streams: [] }) }) }).ok,
    false,
  );
});
