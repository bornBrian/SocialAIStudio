/**
 * Minimal TrueType advance-width reader for the production caption font.
 *
 * The renderer draws with FFmpeg/FreeType. The old caption engine guessed glyph
 * widths from character classes, which under-measured DejaVu Sans Bold by
 * ~12% and pushed captions past the TikTok rail. This module reads the actual
 * `cmap`/`hmtx` tables so wrapping uses the same advances FreeType will draw.
 *
 * Kerning is intentionally ignored: DejaVu's kern pairs are negative, so
 * ignoring them over-estimates width, which is the safe direction. A small
 * constant covers the 1 px border and 2 px shadow the renderer adds.
 */

import { readFileSync } from "node:fs";

const BORDER_AND_SHADOW_PX = 3;

let activeMetrics = null;

export function setActiveFontMetrics(metrics) {
  activeMetrics = metrics;
}

export function clearActiveFontMetrics() {
  activeMetrics = null;
}

export function measureTextWithFont(text, fontSize) {
  if (!activeMetrics) return null;
  return activeMetrics.measure(text, fontSize);
}

function readTable(buffer, tables, tag) {
  const table = tables[tag];

  if (!table) throw new Error(`Font is missing the ${tag} table`);

  return table;
}

function parseTables(buffer) {
  const numTables = buffer.readUInt16BE(4);
  const tables = {};

  for (let index = 0; index < numTables; index += 1) {
    const record = 12 + index * 16;
    const tag = buffer.toString("ascii", record, record + 4);
    const offset = buffer.readUInt32BE(record + 8);
    const length = buffer.readUInt32BE(record + 12);

    if (offset + length > buffer.length) continue;

    tables[tag] = { offset, length };
  }

  return tables;
}

function findFormat4Cmap(buffer, cmap) {
  const count = buffer.readUInt16BE(cmap.offset + 2);

  for (let index = 0; index < count; index += 1) {
    const record = cmap.offset + 4 + index * 8;
    const platform = buffer.readUInt16BE(record);
    const encoding = buffer.readUInt16BE(record + 2);
    const offset = cmap.offset + buffer.readUInt32BE(record + 4);

    if (offset + 2 > buffer.length) continue;
    if (buffer.readUInt16BE(offset) !== 4) continue;
    if (!((platform === 3 && (encoding === 1 || encoding === 10)) || platform === 0)) {
      continue;
    }

    return offset;
  }

  return null;
}

export function loadFontMetrics(fontPath) {
  try {
    const buffer = readFileSync(fontPath);
    const tables = parseTables(buffer);
    const unitsPerEm = buffer.readUInt16BE(readTable(buffer, tables, "head").offset + 18);
    const numberOfHMetrics = buffer.readUInt16BE(
      readTable(buffer, tables, "hhea").offset + 34,
    );
    const cmap = findFormat4Cmap(buffer, readTable(buffer, tables, "cmap"));

    if (!unitsPerEm || !numberOfHMetrics || cmap === null) return null;

    const segmentCount = buffer.readUInt16BE(cmap + 6) / 2;
    const endCodes = cmap + 14;
    const startCodes = endCodes + segmentCount * 2 + 2;
    const deltas = startCodes + segmentCount * 2;
    const rangeOffsets = deltas + segmentCount * 2;
    const hmtx = readTable(buffer, tables, "hmtx").offset;
    const advanceCache = new Map();

    const glyphFor = (code) => {
      for (let index = 0; index < segmentCount; index += 1) {
        const end = buffer.readUInt16BE(endCodes + index * 2);

        if (code > end) continue;

        const start = buffer.readUInt16BE(startCodes + index * 2);

        if (code < start) return 0;

        const delta = buffer.readInt16BE(deltas + index * 2);
        const rangeOffset = buffer.readUInt16BE(rangeOffsets + index * 2);

        if (rangeOffset === 0) return (code + delta) & 0xffff;

        const glyphOffset =
          rangeOffsets + index * 2 + rangeOffset + (code - start) * 2;

        if (glyphOffset + 2 > buffer.length) return 0;

        const glyph = buffer.readUInt16BE(glyphOffset);

        return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
      }

      return 0;
    };

    const advanceFor = (glyph) => {
      if (advanceCache.has(glyph)) return advanceCache.get(glyph);

      const metricIndex = Math.min(glyph, numberOfHMetrics - 1);
      const offset = hmtx + metricIndex * 4;
      const advance =
        offset + 2 <= buffer.length ? buffer.readUInt16BE(offset) : 0;

      advanceCache.set(glyph, advance);

      return advance;
    };

    return {
      fontPath,
      unitsPerEm,
      measure(text, fontSize) {
        let units = 0;

        for (const char of String(text)) {
          const glyph = glyphFor(char.codePointAt(0));
          units += advanceFor(glyph) || unitsPerEm * 0.55;
        }

        return (units / unitsPerEm) * fontSize + BORDER_AND_SHADOW_PX;
      },
    };
  } catch {
    return null;
  }
}
