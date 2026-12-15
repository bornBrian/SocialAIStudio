/**
 * Media-selection consistency checks.
 *
 * A campaign package claims that its media belongs to this brief. These checks
 * make that claim verifiable: the selection must have the brief's category,
 * a complete renderable structure, a stable content hash, and (for a reused
 * `--skip-media` selection) a provable collection timestamp that is not stale.
 *
 * Scene duration validation compares the script plan with the selected clips
 * before any render. A scene longer than its source clip is rejected rather
 * than silently shortened, sped up or looped.
 */

import { createHash } from "node:crypto";

import { SELECTION_MAX_AGE_MS } from "./config.mjs";

export class SelectionValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SelectionValidationError";
    this.details = details;
  }
}

export class SceneDurationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SceneDurationError";
    this.details = details;
  }
}

const REQUIRED_ASSET_FIELDS = Object.freeze([
  "filename",
  "relativePath",
  "durationSeconds",
  "width",
  "height",
  "sourceUrl",
  "licenseSource",
  "licenseStatus",
]);

/**
 * Stable hash of the selection's identity and media content. The collection
 * timestamp is excluded so the same assets produce the same hash across runs.
 */
export function hashSelection(selection) {
  const canonical = {
    schemaVersion: selection?.schemaVersion ?? null,
    category: selection?.category ?? null,
    assets: (selection?.assets ?? []).map((asset) => ({
      filename: asset.filename ?? null,
      relativePath: asset.relativePath ?? null,
      durationSeconds: asset.durationSeconds ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      source: asset.source ?? null,
      sourceUrl: asset.sourceUrl ?? null,
      licenseSource: asset.licenseSource ?? null,
      licenseStatus: asset.licenseStatus ?? null,
      approvedForPublishing: asset.approvedForPublishing ?? false,
    })),
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

/**
 * @param {object} input
 * @param {object} input.selection
 * @param {object} input.brief
 * @param {boolean} [input.requireFresh]   enforce generatedAt + max age (skip-media)
 * @param {boolean} [input.allowForeignSelection]
 * @param {boolean} [input.allowStaleSelection]
 * @param {Date} [input.now]
 * @param {number} [input.maxAgeMs]
 */
export function validateSelection({
  selection,
  brief,
  requireFresh = false,
  allowForeignSelection = false,
  allowStaleSelection = false,
  now = new Date(),
  maxAgeMs = SELECTION_MAX_AGE_MS,
} = {}) {
  const errors = [];
  const warnings = [];

  if (!selection || typeof selection !== "object" || Array.isArray(selection)) {
    throw new SelectionValidationError("Selection is not an object.");
  }

  if (!Array.isArray(selection.assets) || selection.assets.length === 0) {
    throw new SelectionValidationError(
      "Selection contains no assets. Run the media pipeline or allow the campaign to select media.",
    );
  }

  const assets = selection.assets;

  assets.forEach((asset, index) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)) {
      errors.push(`asset ${index} is not an object`);
      return;
    }

    for (const field of REQUIRED_ASSET_FIELDS) {
      if (field === "durationSeconds" || field === "width" || field === "height") continue;
      if (typeof asset[field] !== "string" || asset[field].trim() === "") {
        errors.push(`asset ${index} (${asset.filename ?? "unnamed"}) is missing ${field}`);
      }
    }

    if (!Number.isFinite(asset.durationSeconds) || asset.durationSeconds <= 0) {
      errors.push(`asset ${index} (${asset.filename ?? "unnamed"}) has no usable duration`);
    }

    if (!Number.isFinite(asset.width) || !Number.isFinite(asset.height) ||
        asset.width <= 0 || asset.height <= 0) {
      errors.push(`asset ${index} (${asset.filename ?? "unnamed"}) has invalid dimensions`);
    }

    if (typeof asset.relativePath === "string") {
      const normalised = asset.relativePath.replace(/\\/g, "/");
      if (normalised.startsWith("/") || /^[A-Za-z]:/.test(normalised) || normalised.includes("..")) {
        errors.push(`asset ${index} (${asset.filename}) has an unsafe relativePath`);
      }
    }

    if (asset.approvedForPublishing === true) {
      errors.push(
        `asset ${index} (${asset.filename ?? "unnamed"}) is marked approvedForPublishing; ` +
          "campaign selection must stay unapproved",
      );
    }
  });

  const category = typeof selection.category === "string" ? selection.category : null;

  if (!category) {
    errors.push("selection.category is missing");
  } else if (brief?.category && category !== brief.category) {
    if (allowForeignSelection) {
      warnings.push(
        `selection category "${category}" differs from brief category "${brief.category}" ` +
          "and was allowed by an explicit override",
      );
    } else {
      errors.push(
        `selection category "${category}" does not match brief category "${brief.category}"; ` +
          "pass --allow-foreign-selection only if this mismatch is intentional",
      );
    }
  }

  const generatedAt = selection.generatedAt ?? null;
  const generatedAtMs = typeof generatedAt === "string" ? Date.parse(generatedAt) : NaN;
  const hasTimestamp = Number.isFinite(generatedAtMs);
  let ageMs = null;

  if (hasTimestamp) ageMs = now.getTime() - generatedAtMs;

  if (requireFresh) {
    if (!hasTimestamp) {
      errors.push(
        "selection has no valid generatedAt timestamp; freshness cannot be proven. " +
          "Rerun selection or pass --allow-stale-selection if you accept this selection.",
      );
    } else if (ageMs > maxAgeMs && !allowStaleSelection) {
      errors.push(
        `selection is ${Math.round(ageMs / 3_600_000)} h old, older than the ` +
          `${Math.round(maxAgeMs / 3_600_000)} h limit; rerun selection or pass ` +
          "--allow-stale-selection if you accept it.",
      );
    } else if (ageMs > maxAgeMs && allowStaleSelection) {
      warnings.push(
        `selection is ${Math.round(ageMs / 3_600_000)} h old and was allowed by an explicit override`,
      );
    }
  }

  if (errors.length > 0) {
    throw new SelectionValidationError(`Selection rejected: ${errors.join("; ")}`, {
      errors,
      warnings,
    });
  }

  return {
    selectionHash: hashSelection(selection),
    selectionGeneratedAt: hasTimestamp ? generatedAt : null,
    ageMs,
    categoryMatches: !category || !brief?.category || category === brief.category,
    warnings,
    assetCount: assets.length,
  };
}

/**
 * Every scene is rendered by trimming its clip to the scene duration. Reject a
 * plan whose scene is longer than the clip it maps to, instead of producing a
 * silently short video. One clip per scene, in selection order.
 */
export function validateSceneDurations({ scenes, assets }) {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    throw new SceneDurationError("Script has no scenes to validate.");
  }

  if (!Array.isArray(assets) || assets.length < scenes.length) {
    throw new SceneDurationError(
      `Script needs ${scenes.length} clip(s) but the selection contains ` +
        `${Array.isArray(assets) ? assets.length : 0}.`,
      { sceneCount: scenes.length, assetCount: Array.isArray(assets) ? assets.length : 0 },
    );
  }

  const failures = [];

  for (const scene of scenes) {
    const asset = assets[scene.order - 1];

    if (!asset) {
      failures.push({
        scene: scene.order,
        reason: "no selected clip maps to this scene",
      });
      continue;
    }

    if (!Number.isFinite(asset.durationSeconds)) {
      failures.push({
        scene: scene.order,
        asset: asset.filename ?? null,
        reason: "selected clip has no readable duration",
      });
      continue;
    }

    if (scene.durationSeconds > asset.durationSeconds) {
      failures.push({
        scene: scene.order,
        purpose: scene.purpose ?? null,
        asset: asset.filename ?? null,
        sceneDurationSeconds: scene.durationSeconds,
        assetDurationSeconds: asset.durationSeconds,
        excessSeconds: Math.round((scene.durationSeconds - asset.durationSeconds) * 1000) / 1000,
      });
    }
  }

  if (failures.length > 0) {
    const summary = failures
      .map((failure) =>
        failure.asset
          ? `scene ${failure.scene} (${failure.purpose ?? "scene"}) needs ${failure.sceneDurationSeconds}s ` +
            `but ${failure.asset} is ${failure.assetDurationSeconds}s`
          : `scene ${failure.scene}: ${failure.reason}`,
      )
      .join("; ");

    throw new SceneDurationError(
      `Scene duration validation failed: ${summary}. ` +
        "Footage is never sped up or looped to hide this; choose a shorter scene or another clip.",
      { failures },
    );
  }

  return { scenesChecked: scenes.length, assetsChecked: scenes.length };
}
