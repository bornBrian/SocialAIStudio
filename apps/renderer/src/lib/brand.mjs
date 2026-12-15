/**
 * Brand profile loading + validation.
 *
 * Brand profiles live in `config/brands/*.json` at the repository root so the
 * renderer, the content engine and future publishing services can share one
 * definition per company/account. Nothing here is ClearSkin-specific.
 */

import path from "node:path";
import { readFile, readdir } from "node:fs/promises";

const REQUIRED_KEYS = ["id", "name", "typography", "endCard", "scenes"];

const DEFAULT_TYPOGRAPHY = {
  headlineSize: 62,
  headlineLineHeight: 1.18,
  maxHeadlineLines: 2,
  widthSafetyFactor: 0.9,
  eyebrowSize: 25,
  eyebrowGap: 34,
  blockBottomMargin: 32,
  verticalAnchor: "lower-third",
  safeAreaOverride: null,
  color: "white",
  eyebrowColor: "white",
  shadowColor: "black@0.65",
  shadowOffset: 3,
  borderWidth: 1,
  borderColor: "black@0.25",
  scrimOpacity: 0.13,
};

function assertNumber(value, label, { min, max, integer = false }) {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }

  if (integer && !Number.isInteger(value)) {
    throw new Error(`${label} must be an integer.`);
  }

  if (value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max} (got ${value}).`);
  }
}

function validateTypography(typography, source) {
  if (typography === undefined || typography === null) return;

  if (typeof typography !== "object" || Array.isArray(typography)) {
    throw new Error(`${source} typography must be an object.`);
  }

  const rules = {
    headlineSize: { min: 12, max: 200 },
    eyebrowSize: { min: 8, max: 100 },
    headlineLineHeight: { min: 1, max: 2.5 },
    eyebrowGap: { min: 0, max: 200 },
    blockBottomMargin: { min: 0, max: 400 },
    maxHeadlineLines: { min: 1, max: 6, integer: true },
    widthSafetyFactor: { min: 0.5, max: 1 },
    shadowOffset: { min: 0, max: 20 },
    borderWidth: { min: 0, max: 20 },
    scrimOpacity: { min: 0, max: 1 },
  };

  for (const [key, rule] of Object.entries(rules)) {
    if (typography[key] === undefined) continue;
    assertNumber(typography[key], `${source} typography.${key}`, rule);
  }

  const override = typography.safeAreaOverride;

  if (override !== undefined && override !== null) {
    if (typeof override !== "object" || Array.isArray(override)) {
      throw new Error(`${source} typography.safeAreaOverride must be an object or null.`);
    }

    for (const key of ["top", "bottom", "left", "right"]) {
      if (override[key] === undefined) continue;
      assertNumber(override[key], `${source} safeAreaOverride.${key}`, {
        min: 0,
        max: 1,
      });
    }

    if (
      Number.isFinite(override.top) &&
      Number.isFinite(override.bottom) &&
      override.bottom <= override.top
    ) {
      throw new Error(`${source} safeAreaOverride.bottom must be below top.`);
    }

    if (
      Number.isFinite(override.left) &&
      Number.isFinite(override.right) &&
      override.right <= override.left
    ) {
      throw new Error(`${source} safeAreaOverride.right must be right of left.`);
    }
  }
}

export function validateBrand(profile, source = "brand profile") {
  for (const key of REQUIRED_KEYS) {
    if (profile[key] === undefined || profile[key] === null) {
      throw new Error(`${source} is missing required key "${key}".`);
    }
  }

  if (typeof profile.endCard.title !== "string" || profile.endCard.title.trim() === "") {
    throw new Error(`${source} endCard.title must be a non-empty string.`);
  }

  validateTypography(profile.typography, source);

  if (!Array.isArray(profile.scenes) || profile.scenes.length === 0) {
    throw new Error(`${source} must define at least one scene.`);
  }

  for (const [index, scene] of profile.scenes.entries()) {
    if (typeof scene.headline !== "string" || scene.headline.trim() === "") {
      throw new Error(`${source} scene ${index + 1} has no headline.`);
    }

    if (!Number.isFinite(scene.duration) || scene.duration <= 0) {
      throw new Error(`${source} scene ${index + 1} has an invalid duration.`);
    }
  }

  return profile;
}

export function applyBrandDefaults(profile) {
  const typography = { ...DEFAULT_TYPOGRAPHY, ...(profile.typography ?? {}) };

  return {
    ...profile,
    defaultPlatform: profile.defaultPlatform ?? "tiktok",
    defaultAspect: profile.defaultAspect ?? "9:16",
    typography,
    audio: {
      enabled: false,
      targetLoudnessLufs: -14,
      truePeakDb: -1.5,
      ducking: { threshold: 0.03, ratio: 6, attackMs: 20, releaseMs: 260, makeup: 1 },
      music: [],
      sfx: [],
      voiceover: null,
      ...(profile.audio ?? {}),
    },
    publishing: {
      requiresHumanApproval: true,
      requiresRightsReview: true,
      requiresReleaseReview: true,
      requiresTrademarkReview: true,
      approved: false,
      ...(profile.publishing ?? {}),
    },
  };
}

export function brandDirectory(projectRoot) {
  return path.join(projectRoot, "config", "brands");
}

export async function loadBrand(projectRoot, brandId) {
  return loadBrandFile(
    path.join(brandDirectory(projectRoot), `${brandId}.json`),
    `Brand profile "${brandId}"`,
  );
}

/**
 * Loads a brand profile from an explicit file. Used by the campaign
 * orchestrator for generated, campaign-specific profiles that must not be
 * written into `config/brands`. Validation and defaults are identical.
 */
export async function loadBrandFile(file, label = "Brand profile file") {
  let raw;

  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`${label} not found. Expected: ${file}`);
    }

    throw error;
  }

  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }

  return applyBrandDefaults(validateBrand(parsed, file));
}

export async function listBrands(projectRoot) {
  const directory = brandDirectory(projectRoot);

  let entries = [];

  try {
    entries = await readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  return entries
    .filter((entry) => entry.endsWith(".json"))
    .map((entry) => entry.replace(/\.json$/, ""))
    .sort();
}

/** Total video duration produced by a brand's default script. */
export function scriptDuration(profile) {
  return profile.scenes.reduce((total, scene) => total + scene.duration, 0);
}
