/**
 * Campaign brief validation.
 *
 * A brief is the only human input to a campaign run. Everything downstream is
 * derived from it, so malformed input fails here with an actionable message
 * rather than half-way through a render.
 *
 * This module never invents values: optional fields either have a documented
 * brand-derived default or are reported as missing.
 */

import { createHash } from "node:crypto";

export const OBJECTIVES = Object.freeze([
  "awareness",
  "consideration",
  "conversion",
  "education",
  "retention",
]);

export const PLATFORMS = Object.freeze(["tiktok", "reels", "shorts"]);

// Mirrors the category allowlist in services/content-engine. Kept as an input
// contract rather than imported so the orchestrator validates before spawning
// any engine stage.
export const CREATIVE_FORMATS = Object.freeze([
  "educational-problem-solution",
  "myth-vs-fact",
  "short-form-tips",
  "cinematic-story",
  "relatable-meme",
  "product-demonstration",
  "trend-responsive",
]);

export const CATEGORIES = Object.freeze([
  "skincare",
  "technology",
  "lifestyle",
  "reactions",
  "product-demos",
  "memes",
]);

const DEFAULT_CATEGORY_BY_BRAND = Object.freeze({
  "clearskin-ai": "skincare",
});

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export class CampaignInputError extends Error {
  constructor(message, fields = []) {
    super(message);
    this.name = "CampaignInputError";
    this.fields = fields;
  }
}

function asText(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .filter((entry) => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

function clampText(value, max, field, fields) {
  const text = asText(value);

  if (text.length === 0) {
    fields.push(`${field} is required`);
    return "";
  }

  if (text.length > max) {
    fields.push(`${field} must be at most ${max} characters (got ${text.length})`);
  }

  return text;
}

/** Stable hash of the normalised brief, used as the reproducibility key. */
export function hashBrief(brief) {
  const canonical = JSON.stringify({
    brand: brief.brand,
    productOrTopic: brief.productOrTopic,
    objective: brief.objective,
    audience: brief.audience,
    platforms: [...brief.platforms].sort(),
    durationDays: brief.durationDays,
    category: brief.category,
    researchQueries: brief.researchQueries,
    callToAction: brief.callToAction,
    creativeFormat: brief.creativeDirection?.format ?? null,
    creativeAngleId: brief.creativeDirection?.angleId ?? null,
    creativeHook: brief.creativeDirection?.script?.hook ?? null,
  });

  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * @param {object} raw         parsed campaign brief
 * @param {object} options
 * @param {object} options.brand   loaded brand profile (config/brands)
 * @param {Date}   [options.now]
 */
export function validateBrief(raw, { brand, now = new Date() } = {}) {
  const fields = [];
  const warnings = [];

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CampaignInputError("Campaign brief must be a JSON object.", ["brief"]);
  }

  if (!brand || typeof brand.id !== "string") {
    throw new CampaignInputError("A loaded brand profile is required to validate a brief.", [
      "brand",
    ]);
  }

  const suppliedBrand = asText(raw.brand);

  if (!suppliedBrand) {
    fields.push("brand is required");
  } else if (suppliedBrand !== brand.id) {
    fields.push(`brand "${suppliedBrand}" does not match the loaded profile "${brand.id}"`);
  }

  const productOrTopic = clampText(raw.productOrTopic ?? raw.topic, 120, "productOrTopic", fields);
  const audience = clampText(raw.audience, 200, "audience", fields);

  const objective = asText(raw.objective).toLowerCase();

  if (!OBJECTIVES.includes(objective)) {
    fields.push(`objective must be one of ${OBJECTIVES.join(", ")}`);
  }

  const rawPlatforms = Array.isArray(raw.platforms)
    ? raw.platforms
    : typeof raw.platforms === "string"
      ? raw.platforms.split(",")
      : [];

  const platforms = [
    ...new Set(
      rawPlatforms
        .map((platform) => String(platform).trim().toLowerCase())
        .filter(Boolean),
    ),
  ];

  if (platforms.length === 0) {
    fields.push("platforms must list at least one platform");
  }

  for (const platform of platforms) {
    if (!PLATFORMS.includes(platform)) {
      fields.push(`unsupported platform "${platform}"`);
    }
  }

  const durationDays = Number(raw.durationDays);

  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 90) {
    fields.push("durationDays must be an integer between 1 and 90");
  }

  const category = asText(raw.category).toLowerCase() ||
    asText(brand.defaultCategory).toLowerCase() ||
    DEFAULT_CATEGORY_BY_BRAND[brand.id] ||
    "";

  if (!CATEGORIES.includes(category)) {
    fields.push(
      `category is required and must be one of ${CATEGORIES.join(", ")} ` +
        "(no default exists for this brand)",
    );
  }

  const rawQueries = Array.isArray(raw.researchQueries)
    ? raw.researchQueries
    : typeof raw.researchQueries === "string"
      ? [raw.researchQueries]
      : [];

  const researchQueries = [
    ...new Set(
      rawQueries
        .map((query) => String(query).trim())
        .filter((query) => query.length > 0)
        .map((query) => query.slice(0, 100)),
    ),
  ].slice(0, 3);

  if (researchQueries.length === 0) {
    researchQueries.push(productOrTopic);
    warnings.push("researchQueries not supplied; the product/topic is used as the query");
  }

  const callToAction =
    asText(raw.callToAction) || asText(brand.endCard?.cta) || `Learn more about ${brand.name}`;

  if (asText(raw.callToAction).length === 0) {
    warnings.push("callToAction not supplied; the brand end-card CTA is used");
  }

  const rawDirection = raw.creativeDirection;
  const requestedFormat =
    rawDirection && typeof rawDirection === "object"
      ? asText(rawDirection.format).toLowerCase()
      : "";

  if (requestedFormat && !CREATIVE_FORMATS.includes(requestedFormat)) {
    fields.push(
      `creativeDirection.format must be one of ${CREATIVE_FORMATS.join(", ")}`,
    );
  }

  // Optional pinned script from a curated topic angle. When supplied, these
  // exact lines are used for the three story beats instead of blueprint copy.
  let pinnedScript = null;
  const rawScript = rawDirection && typeof rawDirection === "object" ? rawDirection.script : null;
  if (rawScript !== null && rawScript !== undefined) {
    if (typeof rawScript !== "object" || Array.isArray(rawScript)) {
      fields.push("creativeDirection.script must be an object");
    } else {
      const hook = asText(rawScript.hook);
      const body = asText(rawScript.body);
      const payoff = asText(rawScript.payoff);
      for (const [name, value] of [["hook", hook], ["body", body], ["payoff", payoff]]) {
        if (!value) fields.push(`creativeDirection.script.${name} is required`);
        else if (value.length > 120) {
          fields.push(`creativeDirection.script.${name} must be at most 120 characters`);
        }
      }
      const rawVisuals = Array.isArray(rawScript.visuals) ? rawScript.visuals : [];
      const visuals = rawVisuals.slice(0, 3).map((visual, index) => {
        if (!visual || typeof visual !== "object") {
          fields.push(`creativeDirection.script.visuals[${index}] must be an object`);
          return null;
        }
        const visualIntent = asText(visual.visualIntent);
        const searchTerms = Array.isArray(visual.searchTerms)
          ? visual.searchTerms.map((term) => asText(term)).filter(Boolean).slice(0, 8)
          : [];
        if (!visualIntent) {
          fields.push(`creativeDirection.script.visuals[${index}].visualIntent is required`);
        }
        return { visualIntent, searchTerms };
      });
      if (hook && body && payoff) {
        pinnedScript = {
          angleId: asText(rawDirection.angleId) || null,
          hook,
          body,
          payoff,
          visuals: visuals.filter(Boolean),
        };
      }
    }
  }

  const suppliedId = asText(raw.campaignId);

  if (suppliedId && (suppliedId.length > 60 || !SLUG.test(suppliedId))) {
    fields.push("campaignId must be a lowercase slug (a-z, 0-9, -) of at most 60 characters");
  }

  if (fields.length > 0) {
    throw new CampaignInputError(`Invalid campaign brief: ${fields.join("; ")}`, fields);
  }

  const date = now.toISOString().slice(0, 10);

  const brief = {
    schemaVersion: 1,
    brand: brand.id,
    brandName: brand.name,
    campaignId: suppliedId || "",
    productOrTopic,
    objective,
    objectiveLabel: `Objective: ${objective}`,
    audience,
    platforms,
    durationDays,
    campaignWindow: {
      startDate: date,
      endDate: new Date(now.getTime() + durationDays * 86_400_000)
        .toISOString()
        .slice(0, 10),
      timezone: "UTC",
    },
    category,
    researchQueries,
    callToAction,
    creativeDirection: requestedFormat || pinnedScript
      ? {
          ...(requestedFormat ? { format: requestedFormat } : {}),
          note: asText(rawDirection.note) || "Requested by the campaign brief; unsupported formats still fail honestly.",
          ...(pinnedScript ? { angleId: pinnedScript.angleId, script: pinnedScript } : {}),
        }
      : null,
    warnings,
  };

  brief.briefHash = hashBrief(brief);
  brief.inputHash = brief.briefHash;

  if (!brief.campaignId) {
    brief.campaignId = `${brand.id}-${date}-${brief.briefHash.slice(0, 6)}`;
  }

  return brief;
}

export function briefFromFileContents(text, options) {
  let parsed;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CampaignInputError(`Campaign brief is not valid JSON: ${error.message}`, [
      "brief",
    ]);
  }

  return validateBrief(parsed, options);
}
