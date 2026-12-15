/**
 * Caption layout engine.
 *
 * Pure functions only: given a platform spec, typography and (optionally)
 * detected face rectangles, decide where each caption line is drawn. Keeping
 * this deterministic and dependency-free means it can be unit tested without
 * FFmpeg and reused by any renderer.
 *
 * The layout never scales text non-uniformly, never repositions footage, and
 * never touches timing — it only chooses coordinates inside the safe area.
 */

import {
  loadFontMetrics,
  measureTextWithFont,
  setActiveFontMetrics,
} from "./font-metrics.mjs";

// Fallback advance widths, used only when the real font tables are unavailable.
// They are Heuristic approximations, not a substitute for loading the font.
const NARROW = new Set(["i", "l", "j", "t", "f", "r", "I", "J", "1", "."]);
const WIDE = new Set(["m", "w", "M", "W", "@", "%", "—", "–"]);
const SPACE = new Set([" "]);

function charRatio(char, weight) {
  let ratio;

  if (SPACE.has(char)) ratio = 0.28;
  else if (NARROW.has(char)) ratio = 0.32;
  else if (WIDE.has(char)) ratio = 0.93;
  else if (/[A-Z0-9]/.test(char)) ratio = 0.63;
  else if (/[a-z]/.test(char)) ratio = 0.55;
  else ratio = 0.4;

  return weight === "bold" ? ratio * 1.04 : ratio;
}

export function measureText(text, fontSize, weight = "bold") {
  const exact = measureTextWithFont(text, fontSize);

  if (exact !== null) return exact;

  let width = 0;

  for (const char of String(text)) {
    width += charRatio(char, weight) * fontSize;
  }

  return width;
}

/**
 * Greedy word wrap at a pixel width. A single word wider than the limit is
 * split so it can never overflow the safe area.
 *
 * This function never drops words. Line-count limits are enforced by the
 * caller (font shrinking / layout), because silently truncating a headline is
 * a content bug, not a layout solution.
 */
export function wrapText(text, { maxWidth, fontSize, weight = "bold" }) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);

  if (words.length === 0) return [];

  const lines = [];
  let current = "";

  const fits = (value) => measureText(value, fontSize, weight) <= maxWidth;

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;

    if (fits(candidate)) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      current = "";
    }

    if (fits(word)) {
      current = word;
      continue;
    }

    // Split an over-long single word character by character.
    let chunk = "";

    for (const char of word) {
      if (fits(chunk + char)) {
        chunk += char;
      } else {
        if (chunk) lines.push(chunk);
        chunk = char;
      }
    }

    current = chunk;
  }

  if (current) lines.push(current);

  return lines;
}

function intersects(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

function overlapArea(a, b) {
  if (!intersects(a, b)) return 0;

  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);

  return Math.max(0, w) * Math.max(0, h);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Chooses the vertical band for the caption block.
 *
 * Candidates are: the preferred lower-third position, the top of the safe
 * area, and just above / below every detected face. Each candidate is scored
 * by how much it covers a face (heavily weighted) plus how far it sits from
 * the preferred position. The result is always inside the safe rectangle.
 */
export function chooseBlockY({ blockHeight, spec, faces = [], gap = 24 }) {
  const minY = spec.safe.y;
  const maxY = spec.safe.y + spec.safe.h - blockHeight;
  const preferred = clamp(
    spec.preferredBlockBottom - blockHeight,
    minY,
    Math.max(minY, maxY),
  );

  if (maxY <= minY) {
    return minY;
  }

  const candidates = new Set([Math.round(preferred), Math.round(minY), Math.round(maxY)]);

  for (const face of faces) {
    candidates.add(Math.round(face.y - blockHeight - gap));
    candidates.add(Math.round(face.y + face.h + gap));
  }

  let best = null;

  for (const rawY of candidates) {
    const y = clamp(rawY, minY, maxY);
    const block = {
      x: spec.safe.x,
      y,
      w: spec.safe.w,
      h: blockHeight,
    };

    let covered = 0;

    for (const face of faces) {
      covered += overlapArea(block, face);
    }

    const coverage = block.w * block.h > 0 ? covered / (block.w * block.h) : 0;
    const distance = Math.abs(y - preferred) / spec.safe.h;
    const score = coverage * 100 + distance * 12;

    if (!best || score < best.score) {
      best = { y, score };
    }
  }

  return best.y;
}

/**
 * Loads real glyph advances for the font FFmpeg will draw with. Returns false
 * when the file cannot be parsed; layout then falls back to the heuristic.
 */
export function configureFontMetrics(fontPath) {
  const metrics = loadFontMetrics(fontPath);
  setActiveFontMetrics(metrics);
  return metrics !== null;
}

function emphasisSet(typography) {
  const words = Array.isArray(typography.emphasisWords)
    ? typography.emphasisWords
    : typography.emphasis
      ? [typography.emphasis]
      : [];

  return new Set(words.map((word) => String(word).toLowerCase()));
}

function tokenWeight(token, typography) {
  return token.emphasis
    ? typography.emphasisWeight ?? "bold"
    : typography.fontWeight ?? "bold";
}

function tokenSize(token, typography, fontSize) {
  if (!token.emphasis) return fontSize;

  const ratio = Math.max(1, Math.min(1.15, Number(typography.emphasisSizeRatio) || 1.06));
  return Math.round(fontSize * ratio);
}

/**
 * Word-level rich wrapping. Emphasis words can use a different weight and a
 * slightly larger size; their measured widths are used for positioning, so
 * white and yellow words never overlap and the block stays inside maxWidth.
 */
export function wrapRichText(text, { maxWidth, fontSize, typography }) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);

  if (words.length === 0) return [];

  const emphasis = emphasisSet(typography);
  const baseWeight = typography.fontWeight ?? "bold";
  const spaceWidth = measureText(" ", fontSize, baseWeight);
  const tokens = [];

  for (const [index, word] of words.entries()) {
    const plain = word.replace(/[^\p{L}\p{N}'-]/gu, "").toLowerCase();
    const isEmphasis = emphasis.has(plain);
    const size = tokenSize({ emphasis: isEmphasis }, typography, fontSize);
    const weight = tokenWeight({ emphasis: isEmphasis }, typography);
    const width = measureText(word, size, weight);

    if (width <= maxWidth) {
      tokens.push({
        text: word,
        emphasis: isEmphasis,
        weight,
        size,
        width,
        spaceBefore: index > 0,
      });
      continue;
    }

    // A single word wider than the line is split character by character. The
    // split chunks keep the same style and never drop characters.
    let chunk = "";
    let firstChunk = true;

    for (const char of word) {
      const candidate = chunk + char;

      if (chunk && measureText(candidate, size, weight) > maxWidth) {
        tokens.push({
          text: chunk,
          emphasis: isEmphasis,
          weight,
          size,
          width: measureText(chunk, size, weight),
          spaceBefore: firstChunk ? index > 0 : false,
        });
        chunk = char;
        firstChunk = false;
      } else {
        chunk = candidate;
      }
    }

    if (chunk) {
      tokens.push({
        text: chunk,
        emphasis: isEmphasis,
        weight,
        size,
        width: measureText(chunk, size, weight),
        spaceBefore: firstChunk ? index > 0 : false,
      });
    }
  }

  const lines = [];
  let current = [];
  let currentWidth = 0;

  for (const token of tokens) {
    const gap = current.length > 0 && token.spaceBefore ? spaceWidth : 0;
    const candidateWidth = currentWidth + gap + token.width;

    if (current.length === 0 || candidateWidth <= maxWidth) {
      current.push(token);
      currentWidth = candidateWidth;
      continue;
    }

    lines.push(current);
    current = [{ ...token, spaceBefore: false }];
    currentWidth = token.width;
  }

  if (current.length > 0) lines.push(current);

  return lines.map((line) => {
    let x = 0;
    const placed = line.map((token) => {
      if (token.spaceBefore) x += spaceWidth;
      const placedToken = { ...token, x };
      x += token.width;
      return placedToken;
    });

    return {
      tokens: placed,
      text: placed.map((token, index) => `${index > 0 && token.spaceBefore ? " " : ""}${token.text}`).join(""),
      width: x,
      height: Math.max(...placed.map((token) => token.size)),
    };
  });
}

function availableWidth(typography, spec) {
  const factor = Math.min(
    1,
    Math.max(0.5, Number(typography.widthSafetyFactor) || 0.9),
  );

  return Math.floor(spec.safe.w * factor);
}

function headlineMetrics(text, typography, spec) {
  const maxWidth = availableWidth(typography, spec);
  let size = Math.round(typography.headlineSize * spec.scale);
  const minSize = Math.round(size * 0.72);

  const maxLines = Math.max(1, Number(typography.maxHeadlineLines) || 2);
  let fallback = null;

  for (; size >= minSize; size -= 2) {
    const richLines = wrapRichText(text, { maxWidth, fontSize: size, typography });
    const widest = Math.max(...richLines.map((line) => line.width), 0);
    const tallest = Math.max(...richLines.map((line) => line.height), size);
    const lineHeight = Math.max(
      Math.round(size * (typography.headlineLineHeight ?? 1.18)),
      tallest + 2,
    );
    const height = richLines.length * lineHeight;
    const fits = widest <= maxWidth && height <= spec.safe.h * 0.45;

    if (!fallback && fits) fallback = { size, richLines, lineHeight, height };

    // Prefer a solution that respects the brand's line limit, but never drop
    // words: if the copy needs one more line, allow it rather than truncate.
    if (fits && richLines.length <= maxLines) {
      return { size, richLines, lineHeight, height, exceedsLineLimit: false };
    }
  }

  if (fallback) {
    return { ...fallback, exceedsLineLimit: fallback.richLines.length > maxLines };
  }

  // Last resort: smallest size, all words, even if the block is tall.
  const size2 = minSize;
  const richLines = wrapRichText(text, { maxWidth, fontSize: size2, typography });
  const tallest = Math.max(...richLines.map((line) => line.height), size2);
  const lineHeight = Math.max(
    Math.round(size2 * (typography.headlineLineHeight ?? 1.18)),
    tallest + 2,
  );

  return {
    size: size2,
    richLines,
    lineHeight,
    height: richLines.length * lineHeight,
    exceedsLineLimit: richLines.length > maxLines,
  };
}

/**
 * Full caption layout for one scene.
 *
 * @returns {{
 *   block: {x:number,y:number,w:number,h:number},
 *   eyebrow: null | {text:string,size:number,x:number,y:number},
 *   headline: {size:number,lineHeight:number,lines:Array<{text:string,x:number,y:number}>},
 *   warnings: string[]
 * }}
 */
export function layoutCaption({ eyebrow, headline, typography, spec, faces = [] }) {
  const warnings = [];
  const marginBottom = Math.round(typography.blockBottomMargin * spec.scale);
  const eyebrowGap = Math.round(typography.eyebrowGap * spec.scale);
  const eyebrowSize = Math.round(typography.eyebrowSize * spec.scale);

  const metrics = headlineMetrics(headline, typography, spec);
  let eyebrowLine = null;

  if (metrics.exceedsLineLimit) {
    warnings.push(
      `Headline needs ${metrics.richLines.length} lines (brand limit ${typography.maxHeadlineLines ?? 2}); ` +
        "all words were kept rather than truncated.",
    );
  }

  if (eyebrow) {
    const eyebrowWidth = measureText(eyebrow, eyebrowSize, "regular");

    if (eyebrowWidth <= availableWidth(typography, spec)) {
      eyebrowLine = { text: eyebrow, size: eyebrowSize, width: eyebrowWidth };
    } else {
      warnings.push(`Eyebrow too wide for the safe area, dropped: "${eyebrow}"`);
    }
  }

  const eyebrowHeight = eyebrowLine ? Math.round(eyebrowSize * 1.6) : 0;
  const blockHeight =
    (eyebrowLine ? eyebrowHeight + eyebrowGap : 0) + metrics.height;

  const anchor = typography.verticalAnchor ?? "lower-third";
  let preferredBlockBottom = spec.preferredBlockBottom - marginBottom;

  if (anchor === "center") {
    preferredBlockBottom = spec.safe.y + spec.safe.h / 2 + blockHeight / 2;
  } else if (anchor === "upper-third") {
    preferredBlockBottom = spec.safe.y + marginBottom + blockHeight;
  }

  const effectiveSpec = { ...spec, preferredBlockBottom };

  const blockY = chooseBlockY({ blockHeight, spec: effectiveSpec, faces, gap: Math.round(28 * spec.scale) });

  let cursor = blockY;

  if (eyebrowLine) {
    eyebrowLine.y = cursor;
    eyebrowLine.x = spec.safe.x;
    cursor += eyebrowHeight + eyebrowGap;
  }

  const lines = metrics.richLines.map((line, index) => ({
    text: line.text,
    x: spec.safe.x,
    y: cursor + index * metrics.lineHeight,
  }));

  const segments = [];
  let tokenIndex = 0;

  for (const [lineIndex, line] of metrics.richLines.entries()) {
    for (const token of line.tokens) {
      segments.push({
        text: token.text,
        x: spec.safe.x + token.x,
        y: cursor + lineIndex * metrics.lineHeight,
        width: token.width,
        size: token.size,
        weight: token.weight,
        color: token.emphasis ? typography.emphasisColor ?? "0xFFD400" : typography.color ?? "white",
        emphasis: token.emphasis,
        delaySeconds: Math.round((0.04 + tokenIndex * 0.07) * 100) / 100,
      });
      tokenIndex += 1;
    }
  }

  const widest = Math.max(...metrics.richLines.map((line) => line.width), 0);

  const block = {
    x: spec.safe.x,
    y: blockY,
    w: Math.max(widest, eyebrowLine ? eyebrowLine.width : 0),
    h: blockHeight,
  };

  for (const face of faces) {
    const covered = overlapArea(block, face) / (block.w * block.h || 1);

    if (covered > 0.18) {
      warnings.push(
        `Caption block still overlaps a detected face by ${(covered * 100).toFixed(0)}%`,
      );
    }
  }

  if (metrics.size < Math.round(typography.headlineSize * spec.scale) * 0.72) {
    warnings.push("Headline was shrunk to its minimum size to fit the safe area.");
  }

  return {
    block,
    availableWidth: availableWidth(typography, spec),
    eyebrow: eyebrowLine
      ? {
          text: eyebrowLine.text,
          size: eyebrowLine.size,
          x: eyebrowLine.x,
          y: eyebrowLine.y,
        }
      : null,
    headline: {
      size: metrics.size,
      lineHeight: metrics.lineHeight,
      lines,
      segments,
      emphasisWords: [...emphasisSet(typography)],
    },
    warnings,
  };
}

/**
 * Converts normalised face boxes (`{x,y,w,h}` in 0..1) into pixel rectangles
 * for a frame, optionally padding them so captions keep a little distance.
 */
export function normaliseFaceRects(faces, frame, padding = 0) {
  return (faces ?? []).map((face) => {
    const padX = padding;
    const padY = padding;

    return {
      x: Math.round(face.x * frame.width) - padX,
      y: Math.round(face.y * frame.height) - padY,
      w: Math.round(face.w * frame.width) + padX * 2,
      h: Math.round(face.h * frame.height) + padY * 2,
    };
  });
}

/**
 * Picks the face rectangles visible during a scene window from a face-zone
 * report keyed by filename. Returns [] when no report exists so rendering
 * degrades gracefully to safe-zone placement only.
 */
export function facesForScene(report, filename, { start = 0, duration } = {}) {
  const entry = report?.[filename];

  if (!entry || !Array.isArray(entry.faces)) return [];

  return entry.faces
    .filter((face) => {
      const time = Number(face.time) || 0;
      return time >= start && time <= start + duration;
    })
    .map((face) => ({ x: face.x, y: face.y, w: face.w, h: face.h }));
}
