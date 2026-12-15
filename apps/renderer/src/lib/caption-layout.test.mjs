import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";

import {
  configureFontMetrics,
  layoutCaption,
  measureText,
  normaliseFaceRects,
  wrapText,
  chooseBlockY,
} from "./caption-layout.mjs";
import { resolvePlatform, PLATFORM_IDS, resolveAspect } from "./platform-specs.mjs";

function findDejaVuBold() {
  const candidates = [
    process.env.DEJAVU_BOLD_FONT,
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  ].filter(Boolean);

  if (process.env.APPDATA) {
    const pythonRoot = path.join(process.env.APPDATA, "Python");

    if (existsSync(pythonRoot)) {
      for (const version of ["Python314", "Python313", "Python312", "Python311"]) {
        candidates.push(
          path.join(
            pythonRoot,
            version,
            "site-packages",
            "matplotlib",
            "mpl-data",
            "fonts",
            "ttf",
            "DejaVuSans-Bold.ttf",
          ),
        );
      }
    }
  }

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

const dejavuFont = findDejaVuBold();
const fontWorkDir = path.join("tmp", "dejavu-caption-test");
const fontCopy = path.join(fontWorkDir, "DejaVuSans-Bold.ttf");

// Reads a binary PPM frame (P6) and returns the left/right extent of
// non-black pixels. This is measurement of what FFmpeg/FreeType actually draws.
function ppmExtent(buffer) {
  const tokens = [];
  let cursor = 0;

  while (tokens.length < 4 && cursor < buffer.length) {
    while (cursor < buffer.length && /\s/.test(String.fromCharCode(buffer[cursor]))) cursor += 1;
    if (String.fromCharCode(buffer[cursor]) === "#") {
      while (cursor < buffer.length && buffer[cursor] !== 10) cursor += 1;
      continue;
    }
    const start = cursor;
    while (cursor < buffer.length && !/\s/.test(String.fromCharCode(buffer[cursor]))) cursor += 1;
    tokens.push(buffer.toString("ascii", start, cursor));
  }

  const width = Number(tokens[1]);
  const height = Number(tokens[2]);
  cursor += 1;

  let left = Infinity;
  let right = -Infinity;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = cursor + (y * width + x) * 3;
      if (buffer[offset] > 40 || buffer[offset + 1] > 40 || buffer[offset + 2] > 40) {
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }

  return { width, left, right };
}

function renderLineRightEdge({ text, fontSize, x, y }) {
  const lineFile = path.join(fontWorkDir, "line.txt");
  writeFileSync(lineFile, text, "utf8");

  const filterPath = (value) => value.split(path.sep).join("/");
  const result = spawnSync(
    "ffmpeg",
    [
      "-v", "error",
      "-f", "lavfi",
      "-i", "color=black:s=1080x300",
      "-vf",
      `drawtext=fontfile=${filterPath(fontCopy)}:textfile=${filterPath(lineFile)}:fontsize=${fontSize}:fontcolor=white:x=${x}:y=${y}`,
      "-frames:v", "1",
      "-f", "image2pipe",
      "-vcodec", "ppm",
      "-",
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  );

  if (result.status !== 0) {
    throw new Error(`FFmpeg text render failed: ${result.stderr?.toString() ?? "unknown"}`);
  }

  return ppmExtent(result.stdout);
}

const typography = {
  headlineSize: 62,
  headlineLineHeight: 1.18,
  maxHeadlineLines: 2,
  widthSafetyFactor: 0.9,
  eyebrowSize: 25,
  eyebrowGap: 34,
  blockBottomMargin: 32,
};

// Audit measurement: the heuristic under-measured real glyph widths by up to
// 3.4% (Segoe UI Bold). Tests allow 4% so a small font-metric difference can
// never push a line back into the platform rail.
const MEASUREMENT_ERROR = 1.04;

const HEADLINES = [
  "YOUR SKINCARE ROUTINE IS MISSING SOMETHING?",
  "KNOW YOUR SKIN. NOT JUST YOUR ROUTINE.",
  "SCAN. UNDERSTAND. TRACK VISIBLE CHANGES.",
  "A MUCH LONGER HEADLINE THAT MUST WRAP ACROSS SEVERAL LINES WITHOUT EVER LEAVING THE SAFE AREA",
  "SUPERCALIFRAGILISTICEXPIALIDOCIOUS-THING",
];

test("wrapping never exceeds the requested width", () => {
  for (const headline of HEADLINES) {
    const lines = wrapText(headline, {
      maxWidth: 760,
      fontSize: 62,
      weight: "bold",
      maxLines: 3,
    });

    assert.ok(lines.length > 0);

    for (const line of lines) {
      assert.ok(
        measureText(line, 62, "bold") <= 760 + 1,
        `line overflows: "${line}" (${measureText(line, 62, "bold")})`,
      );
    }
  }
});

test("wrapping never drops words, even when lines exceed the preferred count", () => {
  for (const headline of HEADLINES) {
    const lines = wrapText(headline, { maxWidth: 300, fontSize: 62, weight: "bold" });
    // Over-long single words may be split; no characters may be lost.
    const rejoined = lines.join("").replace(/\s+/g, "");

    assert.equal(rejoined, headline.replace(/\s+/g, ""));
  }
});

test("an exceeded line limit keeps every word and is reported", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const layout = layoutCaption({
    headline: "YOUR SKINCARE ROUTINE IS MISSING SOMETHING?",
    typography: { ...typography, maxHeadlineLines: 1 },
    spec,
  });
  const rendered = layout.headline.lines.map((line) => line.text).join(" ");

  assert.equal(
    rendered.replace(/\s+/g, ""),
    "YOURSKINCAREROUTINEISMISSINGSOMETHING?",
  );
  assert.ok(layout.headline.lines.length > 1);
  assert.ok(
    layout.warnings.some((warning) => /all words were kept/.test(warning)),
    "an exceeded line limit must be reported",
  );
});

test("default ClearSkin copy keeps all words on two lines", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const layout = layoutCaption({
    headline: "YOUR SKINCARE ROUTINE IS MISSING SOMETHING?",
    typography,
    spec,
  });

  assert.equal(layout.headline.lines.length, 2);
  assert.equal(
    layout.headline.lines.map((line) => line.text).join(" ").replace(/\s+/g, " "),
    "YOUR SKINCARE ROUTINE IS MISSING SOMETHING?",
  );
});

test("captions stay inside the safe area on every platform", () => {
  for (const platform of PLATFORM_IDS) {
    const spec = resolvePlatform(platform, "9:16");

    for (const headline of HEADLINES) {
      const layout = layoutCaption({
        eyebrow: "A MORE PERSONAL APPROACH TO SKINCARE",
        headline,
        typography,
        spec,
      });

      const top = layout.eyebrow ? layout.eyebrow.y : layout.block.y;
      const bottom =
        layout.headline.lines.at(-1).y + layout.headline.size;

      assert.ok(
        top >= spec.safe.y - 1,
        `${platform}: caption starts above the safe area`,
      );
      assert.ok(
        bottom <= spec.safe.y + spec.safe.h + 2,
        `${platform}: caption ends below the safe area (${bottom} > ${spec.safe.y + spec.safe.h})`,
      );

      for (const line of layout.headline.lines) {
        assert.ok(
          line.x + measureText(line.text, layout.headline.size, "bold") <=
            spec.safe.x + spec.safe.w + 2,
          `${platform}: line wider than safe area: "${line.text}"`,
        );
      }
    }
  }
});

test("default safety factor leaves measurable headroom on TikTok", () => {
  const spec = resolvePlatform("tiktok", "9:16");

  for (const headline of HEADLINES.slice(0, 3)) {
    const layout = layoutCaption({ headline, typography, spec });

    assert.equal(layout.availableWidth, Math.floor(spec.safe.w * 0.9));

    for (const line of layout.headline.lines) {
      const worstCaseWidth =
        measureText(line.text, layout.headline.size, "bold") * MEASUREMENT_ERROR;

      assert.ok(
        line.x + worstCaseWidth <= spec.safe.x + spec.safe.w,
        `measured overflow risk: "${line.text}" reaches ${Math.round(line.x + worstCaseWidth)} ` +
          `(safe right ${spec.safe.x + spec.safe.w})`,
      );
    }
  }
});

test("the audit overflow case is reproduced without the safety factor", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const legacyLayout = layoutCaption({
    headline: "KNOW YOUR SKIN. NOT JUST YOUR ROUTINE.",
    typography: { ...typography, widthSafetyFactor: 1 },
    spec,
  });

  // This is the exact line whose real width the audit measured at 873px while
  // the safe rectangle is 853px wide: heuristic 844 fits, real text does not.
  const offending = legacyLayout.headline.lines.find(
    (line) => line.text === "KNOW YOUR SKIN. NOT JUST",
  );

  assert.ok(offending, "legacy wrapping should still produce the audited line");

  const heuristic = measureText(offending.text, legacyLayout.headline.size, "bold");
  assert.ok(heuristic <= spec.safe.w, "heuristic wrongly believes it fits");
  assert.ok(
    offending.x + heuristic * MEASUREMENT_ERROR > spec.safe.x + spec.safe.w,
    "the audited font metrics must overflow the safe rectangle",
  );

  const fixedLayout = layoutCaption({
    headline: "KNOW YOUR SKIN. NOT JUST YOUR ROUTINE.",
    typography,
    spec,
  });

  assert.equal(
    fixedLayout.headline.lines.some((line) => line.text === "KNOW YOUR SKIN. NOT JUST"),
    false,
    "safe wrapping must not emit the overflowing line",
  );
});

test("a custom safety factor is honoured and clamped", () => {
  const spec = resolvePlatform("tiktok", "9:16");

  const tight = layoutCaption({
    headline: HEADLINES[0],
    typography: { ...typography, widthSafetyFactor: 0.75 },
    spec,
  });

  assert.equal(tight.availableWidth, Math.floor(spec.safe.w * 0.75));

  for (const line of tight.headline.lines) {
    assert.ok(measureText(line.text, tight.headline.size, "bold") <= tight.availableWidth);
  }

  const clamped = layoutCaption({
    headline: HEADLINES[0],
    typography: { ...typography, widthSafetyFactor: 5 },
    spec,
  });

  assert.equal(clamped.availableWidth, spec.safe.w);
});

test("captions keep clear of detectable faces when there is room", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const face = { x: 240, y: 1180, w: 600, h: 620 };

  const layout = layoutCaption({
    eyebrow: "UNDERSTAND YOUR SKIN",
    headline: "KNOW YOUR SKIN.",
    typography,
    spec,
    faces: [face],
  });

  const block = {
    x: spec.safe.x,
    y: layout.block.y,
    w: spec.block?.w ?? layout.block.w,
    h: layout.block.h,
  };

  const overlaps =
    block.y < face.y + face.h &&
    block.y + block.h > face.y &&
    block.x < face.x + face.w &&
    block.x + block.w > face.x;

  assert.equal(overlaps, false, "caption block should be moved off the face");
});

test("face avoidance falls back to the safe band when the frame is crowded", () => {
  const spec = resolvePlatform("reels", "9:16");
  const faces = [{ x: 0, y: spec.safe.y, w: spec.frame.width, h: spec.safe.h }];

  const y = chooseBlockY({ blockHeight: 200, spec, faces });

  assert.ok(y >= spec.safe.y);
  assert.ok(y + 200 <= spec.safe.y + spec.safe.h + 1);
});

test("normalised face rects scale to the frame", () => {
  const frame = { width: 1080, height: 1920 };
  const [rect] = normaliseFaceRects([{ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }], frame);

  assert.deepEqual(rect, { x: 270, y: 960, w: 540, h: 480 });
});

test("aspect presets resolve to expected dimensions", () => {
  assert.deepEqual(resolveAspect("9:16"), {
    id: "9:16",
    width: 1080,
    height: 1920,
    family: "vertical",
  });

  const square = resolvePlatform("tiktok", "1:1");
  assert.equal(square.frame.width, 1080);
  assert.equal(square.frame.height, 1080);
});

test("DejaVu rendered captions stay inside the TikTok rail", { skip: dejavuFont ? false : "DejaVuSans-Bold.ttf not available" }, () => {
  mkdirSync(fontWorkDir, { recursive: true });
  copyFileSync(dejavuFont, fontCopy);

  try {
    assert.equal(configureFontMetrics(fontCopy), true, "font tables load");

    const spec = resolvePlatform("tiktok", "9:16");
    const safeLeft = spec.safe.x;
    const safeRight = spec.safe.x + spec.safe.w;

    assert.equal(safeRight, 907, "TikTok safe right boundary");

    for (const headline of [
      "YOUR SKINCARE ROUTINE IS MISSING SOMETHING?",
      "SCAN. UNDERSTAND. TRACK VISIBLE CHANGES.",
    ]) {
      const layout = layoutCaption({ eyebrow: null, headline, typography, spec, faces: [] });
      const words = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

      assert.equal(
        words(layout.headline.lines.map((line) => line.text).join(" ")),
        words(headline),
        "every word is preserved",
      );
      assert.ok(
        layout.headline.size >= Math.round(62 * 0.72),
        "text is not shrunk below the minimum readable size",
      );

      for (const line of layout.headline.lines) {
        const rendered = renderLineRightEdge({
          text: line.text,
          fontSize: layout.headline.size,
          x: line.x,
          y: 50,
        });

        assert.ok(rendered.right > rendered.left, `line rendered: ${line.text}`);
        assert.ok(
          rendered.left >= safeLeft - 2,
          `"${line.text}" starts outside the safe area (${rendered.left})`,
        );
        assert.ok(
          rendered.right <= safeRight,
          `"${line.text}" crosses safe right ${safeRight} at ${rendered.right}`,
        );
        assert.ok(
          measureText(line.text, layout.headline.size) >= rendered.right - rendered.left - 1,
          `layout measurement is conservative for "${line.text}"`,
        );
      }
    }
  } finally {
    rmSync(fontWorkDir, { recursive: true, force: true });
  }
});

test("inline emphasis mixes white and yellow words without overlap", () => {
  const spec = resolvePlatform("tiktok", "9:16");
  const layout = layoutCaption({
    eyebrow: "EDUCATION · TIKTOK",
    headline: "The skin barrier repair step almost everyone skips.",
    typography: {
      ...typography,
      fontWeight: "regular",
      emphasisWords: ["barrier", "skips"],
      emphasisColor: "0xFFD400",
      emphasisWeight: "bold",
      emphasisSizeRatio: 1.06,
      maxHeadlineLines: 3,
    },
    spec,
    faces: [],
  });

  const segments = layout.headline.segments;
  assert.equal(segments.some((segment) => segment.color === "0xFFD400"), true);
  assert.equal(segments.some((segment) => segment.color === "white"), true);
  assert.equal(segments.map((segment) => segment.text).join(" ").replace(/\s+/g, " "), "The skin barrier repair step almost everyone skips.");

  for (const line of new Set(segments.map((segment) => segment.y))) {
    const ordered = segments.filter((segment) => segment.y === line).sort((a, b) => a.x - b.x);

    for (let index = 1; index < ordered.length; index += 1) {
      assert.ok(
        ordered[index - 1].x + ordered[index - 1].width <= ordered[index].x + 0.01,
        "inline word boxes overlap",
      );
    }

    for (const segment of ordered) {
      assert.ok(segment.x >= spec.safe.x - 0.01);
      assert.ok(segment.x + segment.width <= spec.safe.x + spec.safe.w + 0.01);
      assert.ok(segment.y >= spec.safe.y - 0.01);
      assert.ok(segment.y + segment.size <= spec.safe.y + spec.safe.h + 0.01);
    }
  }

  assert.equal(layout.block.h <= spec.safe.h, true);
});

test("unknown platform and aspect fail with a helpful message", () => {
  assert.throws(() => resolvePlatform("myspace", "9:16"), /Unsupported platform/);
  assert.throws(() => resolvePlatform("tiktok", "3:7"), /Unsupported aspect/);
});
