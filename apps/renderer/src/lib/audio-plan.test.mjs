import test from "node:test";
import assert from "node:assert/strict";

import { buildAudioPlan, buildSrt, formatSrtTimestamp } from "./audio-plan.mjs";

test("no audio assets means a silent plan", () => {
  const plan = buildAudioPlan({ duration: 15 });

  assert.equal(plan.enabled, false);
  assert.deepEqual(plan.inputs, []);
  assert.deepEqual(plan.filters, []);
  assert.equal(plan.outputLabel, null);
});

test("music bed gets trim, volume and fades", () => {
  const plan = buildAudioPlan({
    duration: 15,
    firstInputIndex: 5,
    music: [
      { path: "/music/bed.mp3", volume: 0.3, fadeIn: 1, fadeOut: 2, loop: true },
    ],
  });

  assert.equal(plan.enabled, true);
  assert.equal(plan.inputs.length, 1);
  assert.equal(plan.inputs[0].loop, true);

  const graph = plan.filters.join(";");
  assert.match(graph, /atrim=start=0:end=15/);
  assert.match(graph, /volume=0.3/);
  assert.match(graph, /afade=t=in:st=0:d=1/);
  assert.match(graph, /afade=t=out:st=13:d=2/);
  assert.match(graph, /loudnorm=I=-14:TP=-1.5/);
  assert.match(graph, /aresample=48000/);
  assert.match(graph, /alimiter=limit=0.6:level=0/);
  assert.doesNotMatch(graph, /limit=0\.95/);
  assert.match(graph, /\[aout\]/);
});

test("a chosen music section trims start to start + programme duration", () => {
  const plan = buildAudioPlan({
    duration: 15,
    firstInputIndex: 5,
    music: [{ path: "/music/bed.mp3", volume: 0.2, start: 42, fadeIn: 1, fadeOut: 2 }],
  });

  const graph = plan.filters.join(";");
  assert.match(graph, /atrim=start=42:end=57/);
  assert.match(graph, /afade=t=out:st=13:d=2/);
});

test("voiceover ducks the music with sidechain compression", () => {
  const plan = buildAudioPlan({
    duration: 15,
    firstInputIndex: 5,
    music: [{ path: "/music/bed.mp3" }],
    voiceover: { path: "/vo/take.wav", start: 0.5 },
    ducking: { threshold: 0.04, ratio: 8, attackMs: 15, releaseMs: 300 },
  });

  const graph = plan.filters.join(";");
  assert.match(graph, /sidechaincompress=threshold=0.04:ratio=8:attack=15:release=300/);
  assert.match(graph, /adelay=500\|500/);
  assert.match(graph, /amix=inputs=2/);
});

test("sound effects are delayed to their cue and clamped", () => {
  const plan = buildAudioPlan({
    duration: 15,
    firstInputIndex: 3,
    sfx: [
      { path: "/sfx/whoosh.wav", time: 3.5, volume: 0.5 },
      { path: "/sfx/late.wav", time: 99 },
    ],
  });

  assert.equal(plan.inputs.length, 1, "out-of-range cue must not open an input");
  assert.match(plan.filters.join(";"), /adelay=3500\|3500/);
  assert.ok(plan.warnings.some((warning) => /outside the video/.test(warning)));
});

test("missing paths are warnings, not fatal", () => {
  const plan = buildAudioPlan({
    duration: 15,
    music: [{ file: "no-path.mp3" }],
  });

  assert.equal(plan.enabled, false);
  assert.ok(plan.warnings.some((warning) => /without a file path/.test(warning)));
});

test("invalid duration fails loudly", () => {
  assert.throws(() => buildAudioPlan({ duration: 0 }), /positive video duration/);
});

test("SRT timestamps and cue serialisation", () => {
  assert.equal(formatSrtTimestamp(0), "00:00:00,000");
  assert.equal(formatSrtTimestamp(65.5), "00:01:05,500");
  assert.equal(formatSrtTimestamp(3723.25), "01:02:03,250");

  const srt = buildSrt([
    { start: 1, end: 2.5, text: "Second cue" },
    { start: 0, end: 1, text: "First cue" },
    { start: 3, end: 3, text: "dropped" },
  ]);

  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,000\nFirst cue/);
  assert.match(srt, /2\n00:00:01,000 --> 00:00:02,500\nSecond cue/);
  assert.doesNotMatch(srt, /dropped/);
});
