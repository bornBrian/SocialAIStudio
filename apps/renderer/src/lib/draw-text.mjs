/**
 * Small FFmpeg `drawtext` builder shared by the production renderer and tests.
 * Keeping it in one place makes the visible-attribution test exercise the same
 * filter construction as a real render.
 */

import path from "node:path";

export function ffPath(value) {
  return path
    .resolve(value)
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):/, "$1\\:");
}

export function drawText(file, options = {}) {
  const {
    size = 62,
    y = 1400,
    color = "white",
    font,
    x = 76,
    shadowColor = "black@0.65",
    shadowOffset = 3,
    borderWidth = 1,
    borderColor = "black@0.25",
    alpha = null,
    enable = null,
  } = options;

  if (!font) throw new Error("drawText requires a font path.");

  const parts = [
    `drawtext=fontfile='${ffPath(font)}'`,
    `textfile='${ffPath(file)}'`,
    `fontsize=${size}`,
    `fontcolor=${color}`,
    `x=${x}`,
    `y=${y}`,
    `shadowcolor=${shadowColor}`,
    `shadowx=2`,
    `shadowy=${shadowOffset}`,
    `borderw=${borderWidth}`,
    `bordercolor=${borderColor}`,
  ];

  if (alpha) parts.push(`alpha='${alpha}'`);
  if (enable) parts.push(`enable='${enable}'`);

  return parts.join(":");
}
