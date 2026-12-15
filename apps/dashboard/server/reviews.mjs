/**
 * Human review records.
 *
 * These records are deliberately separate from the orchestrator's fail-closed
 * `approval.json`. Recording a review never flips a publishing gate: the
 * dashboard reports `publishingEnabled: false` on every response.
 */
import path from "node:path";

import { readJson, writeJsonAtomic } from "./fs-utils.mjs";

const DECISIONS = new Set(["approved", "changes_requested", "rejected"]);
const CHECKLIST = [
  "rightsAndLicensing",
  "brandAndClaims",
  "technicalQuality",
  "creativeQuality",
  "provenanceReviewed",
];

export function validateReview(body, now = new Date()) {
  const errors = [];
  const reviewer = typeof body?.reviewer === "string" ? body.reviewer.trim() : "";
  const decision = typeof body?.decision === "string" ? body.decision.trim() : "";
  const notes = typeof body?.notes === "string" ? body.notes.trim() : "";
  const checklist = body?.checklist;

  if (reviewer.length < 2) errors.push({ field: "reviewer", message: "Reviewer name is required (at least 2 characters)" });
  if (reviewer.length > 80) errors.push({ field: "reviewer", message: "Reviewer name must be at most 80 characters" });
  if (!DECISIONS.has(decision)) errors.push({ field: "decision", message: "Decision must be approved, changes_requested or rejected" });
  if (notes.length > 2000) errors.push({ field: "notes", message: "Notes must be at most 2000 characters" });
  if (!checklist || typeof checklist !== "object" || Array.isArray(checklist)) {
    errors.push({ field: "checklist", message: "A review checklist is required" });
  } else {
    for (const key of CHECKLIST) {
      if (checklist[key] !== undefined && typeof checklist[key] !== "boolean") {
        errors.push({ field: `checklist.${key}`, message: `Checklist item ${key} must be true or false` });
      }
    }
  }

  if (decision === "approved") {
    for (const key of CHECKLIST) {
      if (checklist?.[key] !== true) {
        errors.push({ field: `checklist.${key}`, message: "All checks must be confirmed before approving" });
      }
    }
  }

  if (errors.length > 0) return { errors };

  return {
    review: {
      campaignId: null,
      reviewer,
      decision,
      notes,
      checklist: Object.fromEntries(CHECKLIST.map((key) => [key, checklist[key] === true])),
      reviewedAt: now.toISOString(),
      publishingEnabled: false,
      schedulingEnabled: false,
      note: "Review recorded locally. Publishing and scheduling remain disabled by policy.",
    },
  };
}

export function createReviewStore({ dataDir }) {
  const file = path.join(dataDir, "reviews.json");
  let cache = null;

  async function load() {
    if (cache) return cache;
    const parsed = await readJson(file, { schemaVersion: 1, reviews: {} });
    cache = {
      schemaVersion: 1,
      reviews: parsed?.reviews && typeof parsed.reviews === "object" ? parsed.reviews : {},
    };
    return cache;
  }

  return {
    async get(campaignId) {
      const state = await load();
      return state.reviews[campaignId] ?? null;
    },

    async list() {
      const state = await load();
      return state.reviews;
    },

    async save(campaignId, review) {
      const state = await load();
      state.reviews[campaignId] = { ...review, campaignId };
      await writeJsonAtomic(file, state);
      return state.reviews[campaignId];
    },

    async reload() {
      cache = null;
      return load();
    },
  };
}
