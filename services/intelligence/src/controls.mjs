/**
 * Operator controls for autonomous operation (Phase 7.9).
 *
 * These are safety rails, not performance targets. Every automated action asks
 * this module first. A denied action returns named reasons. Nothing here can
 * enable publishing: publishing and scheduling do not exist in this policy.
 */

export const DEFAULT_CONTROLS = Object.freeze({
  schemaVersion: 1,
  researchAutomation: true,
  proposalGeneration: true,
  productionAutomation: false,
  maxCampaignsPerDay: 2,
  maxProductionRetries: 1,
  maxResourceUnits: 3,
  paused: false,
  humanReviewRequired: true,
  updatedAt: null,
  updatedBy: null,
});

const BOOLEAN_KEYS = new Set([
  "researchAutomation",
  "proposalGeneration",
  "productionAutomation",
  "paused",
  "humanReviewRequired",
]);

const INTEGER_LIMITS = Object.freeze({
  maxCampaignsPerDay: [1, 20],
  maxProductionRetries: [0, 5],
  maxResourceUnits: [1, 40],
});

export const AUTOMATION_ACTIONS = Object.freeze({
  research: { flag: "researchAutomation", label: "Research automation" },
  proposals: { flag: "proposalGeneration", label: "Campaign proposal generation" },
  production: { flag: "productionAutomation", label: "Production automation" },
});

export function normalizeControls(raw = {}) {
  const controls = { ...DEFAULT_CONTROLS };

  for (const key of BOOLEAN_KEYS) {
    if (typeof raw[key] === "boolean") controls[key] = raw[key];
  }

  for (const [key, [min, max]] of Object.entries(INTEGER_LIMITS)) {
    const value = Number(raw[key]);
    if (Number.isInteger(value) && value >= min && value <= max) controls[key] = value;
  }

  controls.updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : null;
  controls.updatedBy = typeof raw.updatedBy === "string" ? raw.updatedBy.slice(0, 80) : null;
  // A human review requirement cannot be switched off in this phase. Its
  // purpose is to keep every public post behind a person.
  controls.humanReviewRequired = true;
  return controls;
}

export function validateControlsPatch(current, patch, { now = new Date(), updatedBy = "operator" } = {}) {
  const errors = [];

  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { errors: [{ field: "controls", message: "Controls update must be an object." }] };
  }

  const next = { ...normalizeControls(current) };

  for (const key of BOOLEAN_KEYS) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== "boolean") {
      errors.push({ field: key, message: `${key} must be true or false.` });
      continue;
    }
    next[key] = patch[key];
  }

  for (const [key, [min, max]] of Object.entries(INTEGER_LIMITS)) {
    if (patch[key] === undefined) continue;
    const value = Number(patch[key]);
    if (!Number.isInteger(value) || value < min || value > max) {
      errors.push({ field: key, message: `${key} must be an integer between ${min} and ${max}.` });
      continue;
    }
    next[key] = value;
  }

  if (patch.humanReviewRequired === false) {
    errors.push({
      field: "humanReviewRequired",
      message: "Human review cannot be disabled. Every public post stays behind a person.",
    });
  }

  if (errors.length > 0) return { errors };

  next.humanReviewRequired = true;
  next.updatedAt = now.toISOString();
  next.updatedBy = String(updatedBy ?? "operator").slice(0, 80);
  return { controls: next, errors: [] };
}

/**
 * Counts production attempts recorded in the last rolling 24 hours.
 * `runs` is the combined, read-only run history of every brand workspace.
 */
export function usageFromRuns(runs = [], { now = new Date(), brandId = null } = {}) {
  const since = now.getTime() - 86_400_000;
  let attempts = 0;
  const campaignIds = new Set();

  for (const run of runs) {
    const at = Date.parse(run.createdAt ?? "");
    if (!Number.isFinite(at) || at < since) continue;
    if (brandId && run.brandId !== brandId) continue;
    attempts += Math.max(1, Number(run.attempts) || 1);
    if (run.campaignId) campaignIds.add(run.campaignId);
  }

  return {
    brandId,
    windowHours: 24,
    attempts,
    campaigns: campaignIds.size,
  };
}

/**
 * Decides one automated action. Denials are explicit and stable so the UI can
 * show why automation did nothing.
 */
export function evaluateGate({ controls, action, usage = {}, brandId = null } = {}) {
  const policy = normalizeControls(controls);
  const reasons = [];
  const spec = AUTOMATION_ACTIONS[action];

  if (!spec) return { allowed: false, action, reasons: [`Unknown automation action "${action}".`] };

  if (policy.paused) reasons.push("Automation is paused by the operator.");
  if (!policy[spec.flag]) reasons.push(`${spec.label} is switched off.`);

  if (action === "production") {
    const campaigns = Number(usage.campaigns) || 0;
    const attempts = Number(usage.attempts) || 0;

    if (campaigns >= policy.maxCampaignsPerDay) {
      reasons.push(
        `Daily campaign limit reached (${campaigns}/${policy.maxCampaignsPerDay}) for ${brandId ?? "this brand"}.`,
      );
    }
    if (attempts >= policy.maxResourceUnits) {
      reasons.push(
        `Production resource limit reached (${attempts}/${policy.maxResourceUnits} attempts in 24 hours).`,
      );
    }
  }

  return {
    allowed: reasons.length === 0,
    action,
    brandId,
    paused: policy.paused,
    reasons,
    limits: {
      maxCampaignsPerDay: policy.maxCampaignsPerDay,
      maxProductionRetries: policy.maxProductionRetries,
      maxResourceUnits: policy.maxResourceUnits,
    },
  };
}
