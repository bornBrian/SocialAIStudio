/**
 * Brand profile configuration.
 *
 * Only presentation/copy fields are editable here. Publishing flags are
 * intentionally not writable from the dashboard and audio/asset paths remain
 * owned by the production configuration.
 */
import path from "node:path";
import { readdir } from "node:fs/promises";

import { readJson, writeJsonAtomic } from "./fs-utils.mjs";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const PLATFORMS = new Set(["tiktok", "reels", "shorts", "generic"]);
const ASPECTS = new Set(["9:16", "4:5", "1:1", "16:9"]);
const CATEGORIES = new Set(["skincare", "technology", "lifestyle", "reactions", "product-demos", "memes"]);
const ANCHORS = new Set(["lower-third", "center", "upper-third"]);

function text(value, { field, max, min = 0, errors }) {
  if (typeof value !== "string") {
    errors.push({ field, message: `${field} must be a string` });
    return "";
  }
  const trimmed = value.trim();
  if (trimmed.length < min) errors.push({ field, message: `${field} is required` });
  if (trimmed.length > max) errors.push({ field, message: `${field} must be at most ${max} characters` });
  return trimmed;
}

function stringArray(value, { field, maxItems, maxLength, pattern, errors }) {
  if (!Array.isArray(value)) {
    errors.push({ field, message: `${field} must be a list` });
    return [];
  }
  if (value.length > maxItems) {
    errors.push({ field, message: `${field} may contain at most ${maxItems} items` });
  }
  const cleaned = [];

  for (const raw of value.slice(0, maxItems)) {
    const entry = String(raw ?? "").trim();
    if (!entry) continue;
    if (entry.length > maxLength) {
      errors.push({ field, message: `${field} entries must be at most ${maxLength} characters` });
      continue;
    }
    if (pattern && !pattern.test(entry)) {
      errors.push({ field, message: `${field} entry "${entry}" is not valid` });
      continue;
    }
    cleaned.push(entry);
  }

  return cleaned;
}

function number(value, { field, min, max, errors }) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    errors.push({ field, message: `${field} must be a number between ${min} and ${max}` });
    return min;
  }
  return parsed;
}

function mergePlain(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base;
  return { ...(base ?? {}), ...patch };
}

/**
 * Builds a validated copy of the brand. Unknown fields from the existing
 * profile are preserved; unknown fields from the request are ignored.
 */
export function validateBrandPatch(existing, patch) {
  const errors = [];

  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { brand: null, errors: [{ field: "brand", message: "Brand update must be an object" }] };
  }

  if (patch.id !== undefined && patch.id !== existing.id) {
    errors.push({ field: "id", message: "The brand id cannot be changed" });
  }
  if (patch.publishing !== undefined) {
    errors.push({ field: "publishing", message: "Publishing flags are not editable from the control centre" });
  }
  if (patch.audio !== undefined) {
    errors.push({ field: "audio", message: "Audio configuration is managed by the production pipeline" });
  }

  const brand = structuredClone(existing);
  brand.name = text(patch.name ?? existing.name, { field: "name", max: 80, min: 1, errors });
  brand.description = text(patch.description ?? existing.description ?? "", {
    field: "description",
    max: 300,
    errors,
  });

  if (patch.outputStem !== undefined) {
    const stem = text(patch.outputStem, { field: "outputStem", max: 40, min: 1, errors });
    if (stem && !SLUG.test(stem)) errors.push({ field: "outputStem", message: "outputStem must be lowercase letters, numbers and hyphens" });
    brand.outputStem = stem;
  }

  if (patch.defaultPlatform !== undefined) {
    if (!PLATFORMS.has(patch.defaultPlatform)) {
      errors.push({ field: "defaultPlatform", message: "defaultPlatform is not supported" });
    } else {
      brand.defaultPlatform = patch.defaultPlatform;
    }
  }

  if (patch.defaultAspect !== undefined) {
    if (!ASPECTS.has(patch.defaultAspect)) {
      errors.push({ field: "defaultAspect", message: "defaultAspect is not supported" });
    } else {
      brand.defaultAspect = patch.defaultAspect;
    }
  }

  if (patch.defaultCategory !== undefined) {
    if (!CATEGORIES.has(patch.defaultCategory)) {
      errors.push({ field: "defaultCategory", message: "defaultCategory is not supported" });
    } else {
      brand.defaultCategory = patch.defaultCategory;
    }
  }

  if (patch.voice !== undefined) {
    const voice = mergePlain(existing.voice, patch.voice);
    brand.voice = {
      ...voice,
      tone: stringArray(voice.tone ?? [], { field: "voice.tone", maxItems: 20, maxLength: 40, errors }),
      avoid: stringArray(voice.avoid ?? [], { field: "voice.avoid", maxItems: 20, maxLength: 60, errors }),
      language: text(voice.language ?? "en", { field: "voice.language", max: 12, min: 1, errors }),
    };
  }

  if (patch.copy !== undefined) {
    const copy = mergePlain(existing.copy, patch.copy);
    brand.copy = {
      ...copy,
      hashtags: stringArray(copy.hashtags ?? [], {
        field: "copy.hashtags",
        maxItems: 20,
        maxLength: 40,
        pattern: /^#[A-Za-z0-9_]+$/,
        errors,
      }),
      disclaimer: text(copy.disclaimer ?? "", { field: "copy.disclaimer", max: 300, errors }),
    };
  }

  if (patch.endCard !== undefined) {
    const endCard = mergePlain(existing.endCard, patch.endCard);
    const next = {
      ...endCard,
      title: text(endCard.title ?? "", { field: "endCard.title", max: 80, min: 1, errors }),
      tagline: text(endCard.tagline ?? "", { field: "endCard.tagline", max: 120, errors }),
      label: text(endCard.label ?? "", { field: "endCard.label", max: 120, errors }),
      cta: text(endCard.cta ?? "", { field: "endCard.cta", max: 120, errors }),
    };

    if (endCard.background !== undefined) {
      const background = String(endCard.background);
      if (!/^0x[0-9a-fA-F]{6}$/.test(background) && background.length > 20) {
        errors.push({ field: "endCard.background", message: "endCard.background must be a 0xRRGGBB colour" });
      } else {
        next.background = background;
      }
    }

    if (endCard.duration !== undefined) {
      next.duration = number(endCard.duration, { field: "endCard.duration", min: 1, max: 10, errors });
    }

    brand.endCard = next;
  }

  if (patch.typography !== undefined) {
    const typography = mergePlain(existing.typography, patch.typography);
    const next = { ...typography };

    for (const [key, min, max] of [
      ["headlineSize", 12, 200],
      ["headlineLineHeight", 1, 3],
      ["maxHeadlineLines", 1, 6],
      ["widthSafetyFactor", 0.5, 1],
      ["eyebrowSize", 8, 100],
      ["eyebrowGap", 0, 200],
      ["blockBottomMargin", 0, 400],
      ["shadowOffset", 0, 40],
      ["borderWidth", 0, 20],
      ["scrimOpacity", 0, 1],
    ]) {
      if (typography[key] !== undefined) {
        next[key] = number(typography[key], { field: `typography.${key}`, min, max, errors });
      }
    }

    if (typography.verticalAnchor !== undefined) {
      if (!ANCHORS.has(typography.verticalAnchor)) {
        errors.push({ field: "typography.verticalAnchor", message: "typography.verticalAnchor is not supported" });
      } else {
        next.verticalAnchor = typography.verticalAnchor;
      }
    }

    brand.typography = next;
  }

  if (patch.scenes !== undefined) {
    if (!Array.isArray(patch.scenes) || patch.scenes.length < 1 || patch.scenes.length > 8) {
      errors.push({ field: "scenes", message: "scenes must contain between 1 and 8 scenes" });
    } else {
      brand.scenes = patch.scenes.map((scene, index) => ({
        ...scene,
        duration: number(scene?.duration, { field: `scenes.${index}.duration`, min: 1, max: 15, errors }),
        headline: text(scene?.headline ?? "", {
          field: `scenes.${index}.headline`,
          max: 120,
          min: 1,
          errors,
        }),
        eyebrow: text(scene?.eyebrow ?? "", {
          field: `scenes.${index}.eyebrow`,
          max: 120,
          errors,
        }),
      }));
    }
  }

  return { brand: errors.length > 0 ? null : brand, errors };
}

/**
 * A new brand starts from the same documented profile shape as the existing
 * brands. It never copies another brand's id, asset paths, publishing flags or
 * history; only presentation defaults are generated.
 */
export function brandTemplate(input = {}) {
  const errors = [];
  const id = text(input.id, { field: "id", max: 40, min: 1, errors });
  if (id && !SLUG.test(id)) {
    errors.push({ field: "id", message: "id must be lowercase letters, numbers and hyphens" });
  }
  const name = text(input.name, { field: "name", max: 80, min: 1, errors });
  const stem = text(input.outputStem || id, { field: "outputStem", max: 40, min: 1, errors });
  if (stem && !SLUG.test(stem)) {
    errors.push({ field: "outputStem", message: "outputStem must be lowercase letters, numbers and hyphens" });
  }

  const category = input.defaultCategory ?? "lifestyle";
  if (!CATEGORIES.has(category)) errors.push({ field: "defaultCategory", message: "defaultCategory is not supported" });

  const description = text(input.description ?? "", { field: "description", max: 300, errors });
  const tagline = text(input.tagline ?? "MADE WITH CARE.", { field: "tagline", max: 120, errors });
  const cta = text(input.cta ?? `Follow ${name}`, { field: "cta", max: 120, errors });

  if (errors.length > 0) return { errors };

  return {
    brand: {
      $schema: "./brand.schema.json",
      id,
      name,
      description,
      outputStem: stem,
      defaultPlatform: PLATFORMS.has(input.defaultPlatform) ? input.defaultPlatform : "tiktok",
      defaultAspect: "9:16",
      defaultCategory: category,
      voice: {
        tone: ["clear", "practical"],
        avoid: ["miracle cures", "medical claims", "guaranteed results"],
        language: "en",
      },
      typography: {
        headlineSize: 58,
        headlineLineHeight: 1.18,
        maxHeadlineLines: 2,
        widthSafetyFactor: 0.9,
        eyebrowSize: 22,
        eyebrowGap: 30,
        blockBottomMargin: 36,
        verticalAnchor: "lower-third",
        safeAreaOverride: null,
        color: "white",
        eyebrowColor: "0xE9DCC0",
        shadowColor: "black@0.65",
        shadowOffset: 3,
        borderWidth: 1,
        borderColor: "black@0.25",
        scrimOpacity: 0.14,
      },
      copy: {
        hashtags: [`#${stem.replace(/-/g, "")}`],
        disclaimer: "Preview only. Not approved for publishing.",
      },
      endCard: {
        title: name,
        tagline,
        label: "",
        cta,
        background: "0x141210",
      },
      scenes: [
        { duration: 3.5, eyebrow: "A FIRST LOOK", headline: "START WITH ONE CLEAR IDEA." },
        { duration: 3.5, eyebrow: "THE PRACTICE", headline: "KEEP WHAT YOU CAN REPEAT." },
        { duration: 4, eyebrow: name.toUpperCase(), headline: "A SMALLER, CALMER ROUTINE." },
      ],
      audio: {
        enabled: false,
        targetLoudnessLufs: -14,
        truePeakDb: -1.5,
        ducking: { threshold: 0.03, ratio: 6, attackMs: 20, releaseMs: 260, makeup: 1 },
        music: [],
        sfx: [],
        voiceover: null,
      },
      publishing: {
        requiresHumanApproval: true,
        requiresRightsReview: true,
        requiresReleaseReview: true,
        requiresTrademarkReview: true,
        approved: false,
      },
    },
  };
}

export function createBrandStore({ projectRoot }) {
  const directory = path.join(projectRoot, "config", "brands");

  async function loadAll() {
    let entries = [];

    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return [];
    }

    const brands = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      if (entry.name === "brand.schema.json") continue;

      const brand = await readJson(path.join(directory, entry.name));
      if (brand?.id) brands.push(brand);
    }

    return brands.sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    async list() {
      return loadAll();
    },

    async get(id) {
      const brands = await loadAll();
      return brands.find((brand) => brand.id === id) ?? null;
    },

    async create(input) {
      const brands = await loadAll();
      const candidate = brandTemplate(input);
      if (candidate.errors) {
        return { status: 400, error: "Brand configuration is invalid.", fields: candidate.errors };
      }
      if (brands.some((brand) => brand.id === candidate.brand.id)) {
        return { status: 409, error: `Brand "${candidate.brand.id}" already exists.` };
      }
      await writeJsonAtomic(path.join(directory, `${candidate.brand.id}.json`), candidate.brand);
      return { status: 201, brand: candidate.brand };
    },

    async update(id, patch) {
      const existing = await this.get(id);
      if (!existing) return { status: 404, error: `Brand "${id}" was not found.` };

      const result = validateBrandPatch(existing, patch);
      if (result.errors.length > 0) {
        return { status: 400, error: "Brand configuration is invalid.", fields: result.errors };
      }

      await writeJsonAtomic(path.join(directory, `${id}.json`), result.brand);
      return { status: 200, brand: result.brand };
    },
  };
}
