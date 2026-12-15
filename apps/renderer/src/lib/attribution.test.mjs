import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

import {
  applyAttributionToPlatformCopy,
  attributionCaptionBlock,
  attributionMarkdown,
  buildAttribution,
  wrapCreatorNames,
} from "./attribution.mjs";
import { drawText } from "./draw-text.mjs";

const pexelsAsset = (overrides = {}) => ({
  filename: "Pexels-1.mp4",
  creator: "Angela Roma",
  creatorUrl: "https://www.pexels.com/@angela-roma",
  sourceUrl: "https://www.pexels.com/video/example-1/",
  attributionText: "Footage by Angela Roma on Pexels",
  apiAttributionRequired: true,
  ...overrides,
});

function findFont() {
  const candidates = [
    process.env.DEJAVU_REGULAR_FONT,
    "C:/Windows/Fonts/segoeui.ttf",
    "C:/Windows/Fonts/seguisb.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  ].filter(Boolean);

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

test("multiple Pexels creators are credited once, with their own links", () => {
  const attribution = buildAttribution([
    pexelsAsset(),
    pexelsAsset({
      filename: "Pexels-2.mp4",
      creator: "Miriam Alonso",
      creatorUrl: null,
      sourceUrl: "https://www.pexels.com/video/example-2/",
    }),
    pexelsAsset({ filename: "Pexels-3.mp4", creator: "Angela Roma" }),
  ]);

  assert.equal(attribution.required, true);
  assert.equal(attribution.assetCount, 3);
  assert.deepEqual(attribution.creatorNames, ["Angela Roma", "Miriam Alonso"]);
  assert.deepEqual(attribution.assetFilenames, [
    "Pexels-1.mp4",
    "Pexels-2.mp4",
    "Pexels-3.mp4",
  ]);
  assert.match(attribution.lines[0], /Footage by Angela Roma, Miriam Alonso/);
  assert.equal(attribution.lines.at(-1), "Provided by Pexels · www.pexels.com");
  assert.equal(attribution.credits[1].creatorUrl, null, "missing URL is not invented");
  assert.deepEqual(attribution.missing, [
    { filename: "Pexels-2.mp4", missing: ["creatorUrl"] },
  ]);
});

test("assets that do not require API attribution are excluded", () => {
  const attribution = buildAttribution([
    pexelsAsset({ apiAttributionRequired: false }),
    { filename: "local.mp4", creator: "Internal", apiAttributionRequired: false },
    { filename: "no-flag.mp4", creator: "Internal" },
  ]);

  assert.equal(attribution.required, false);
  assert.equal(attribution.assetCount, 0);
  assert.deepEqual(attribution.lines, []);
  assert.equal(attributionCaptionBlock(attribution), "");
});

test("missing creator and asset URL are omitted, never reconstructed", () => {
  const attribution = buildAttribution([
    pexelsAsset({
      creator: null,
      creatorUrl: "https://www.pexels.com/@invented",
      sourceUrl: null,
      attributionText: null,
    }),
  ]);

  assert.equal(attribution.required, true);
  assert.deepEqual(attribution.missing, [
    { filename: "Pexels-1.mp4", missing: ["creator", "sourceUrl"] },
  ]);
  assert.deepEqual(attribution.lines, [
    "Footage via Pexels",
    "Provided by Pexels · www.pexels.com",
  ]);

  const block = attributionCaptionBlock(attribution);
  assert.match(block, /Footage via Pexels/);
  assert.doesNotMatch(block, /invented/, "an orphan creator URL is not used without a name");
  assert.doesNotMatch(block, /example-1/, "a missing asset URL is not fabricated");
});

test("caption block carries clickable Pexels, creator and asset links", () => {
  const block = attributionCaptionBlock(buildAttribution([pexelsAsset()]));

  assert.match(block, /^Footage provided by Pexels \(https:\/\/www\.pexels\.com\/\)/);
  assert.match(block, /Footage by Angela Roma \(https:\/\/www\.pexels\.com\/@angela-roma\)/);
  assert.match(block, /https:\/\/www\.pexels\.com\/video\/example-1\//);
});

test("platform copy gains attribution links and an honest character count", () => {
  const platformCopy = {
    generationMode: "deterministic-template",
    platforms: {
      tiktok: {
        platform: "tiktok",
        caption: "Base caption",
        characterCount: 12,
        captionLimit: 2200,
        warnings: [],
      },
    },
  };

  const withAttribution = applyAttributionToPlatformCopy(
    platformCopy,
    buildAttribution([pexelsAsset()]),
  );
  const caption = withAttribution.platforms.tiktok.caption;

  assert.match(caption, /^Base caption\n\nFootage provided by Pexels/);
  assert.equal(withAttribution.platforms.tiktok.characterCount, caption.length);
  assert.equal(withAttribution.platforms.tiktok.attributionIncluded, true);
  assert.equal(withAttribution.attributionIncluded, true);
  assert.equal(withAttribution.platforms.tiktok.warnings.length, 0);
});

test("an over-limit attributed caption is reported, not silently trimmed", () => {
  const platformCopy = {
    platforms: {
      tiktok: {
        platform: "tiktok",
        caption: "x".repeat(2195),
        characterCount: 2195,
        captionLimit: 2200,
        warnings: [],
      },
    },
  };

  const result = applyAttributionToPlatformCopy(
    platformCopy,
    buildAttribution([pexelsAsset()]),
  );

  assert.ok(result.platforms.tiktok.caption.length > 2200);
  assert.ok(
    result.platforms.tiktok.warnings.some((warning) => /after adding attribution links/.test(warning)),
  );
  assert.match(result.platforms.tiktok.caption, /pexels\.com/);
});

test("summary markdown links Pexels, the photographer and the asset page", () => {
  const markdown = attributionMarkdown(buildAttribution([pexelsAsset()])).join("\n");

  assert.match(markdown, /\[Pexels\]\(https:\/\/www\.pexels\.com\/\)/);
  assert.match(markdown, /\[Angela Roma\]\(https:\/\/www\.pexels\.com\/@angela-roma\)/);
  assert.match(markdown, /\[asset page\]\(https:\/\/www\.pexels\.com\/video\/example-1\/\)/);
});

test("creator lines wrap without dropping or splitting a name", () => {
  const lines = wrapCreatorNames(
    ["Angela Roma", "Miriam Alonso", "A Very Long Photographer Name"],
    { maxChars: 34 },
  );

  assert.ok(lines.length >= 2);
  assert.equal(lines.join(" ").includes("A Very Long Photographer Name"), true);
  assert.equal(lines.join(" ").includes("Angela Roma"), true);
  assert.equal(lines.join(" ").includes("Miriam Alonso"), true);
});

test("the attribution block is visibly drawn by FFmpeg on a 1080x1920 end card", (t) => {
  const font = findFont();

  if (!font) {
    t.skip("no test font available");
    return;
  }

  const directory = path.join("tmp", "attribution-render-test");
  mkdirSync(directory, { recursive: true });

  const lines = buildAttribution([
    pexelsAsset(),
    pexelsAsset({ filename: "Pexels-2.mp4", creator: "Miriam Alonso" }),
  ]).lines;

  const files = lines.map((line, index) => {
    const file = path.join(directory, `credit-${index}.txt`);
    writeFileSync(file, line, "utf8");
    return file;
  });

  const filters = files
    .map((file, index) =>
      drawText(file, {
        size: index === 0 ? 25 : 22,
        y: 1368 + index * 38,
        x: "(w-text_w)/2",
        color: "#D9D9D9",
        font,
        borderWidth: 0,
      }),
    )
    .join(",");

  const result = spawnSync(
    "ffmpeg",
    [
      "-v", "error",
      "-f", "lavfi",
      "-i", "color=c=0x101010:s=1080x1920",
      "-vf", filters,
      "-frames:v", "1",
      "-f", "image2pipe",
      "-vcodec", "ppm",
      "-",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  assert.equal(result.status, 0, result.stderr?.toString() ?? "ffmpeg failed");

  const buffer = result.stdout;
  const header = buffer.toString("ascii", 0, 40).split(/\s+/);
  const width = Number(header[1]);
  const height = Number(header[2]);
  const headerEnd = buffer.indexOf("\n", buffer.indexOf("\n", buffer.indexOf("\n") + 1) + 1) + 1;

  let bright = 0;

  for (let y = 1320; y < 1470; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = headerEnd + (y * width + x) * 3;
      if (buffer[offset] > 90 || buffer[offset + 1] > 90 || buffer[offset + 2] > 90) {
        bright += 1;
      }
    }
  }

  assert.equal(height, 1920);
  assert.ok(bright > 200, `expected visible credit pixels, found ${bright}`);
});
