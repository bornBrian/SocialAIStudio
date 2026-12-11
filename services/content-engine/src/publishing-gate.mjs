/**
 * Publishing safety gate.
 *
 * Phase 4E requirement: acquisition, technical quality, licence verification,
 * model/property releases, trademark review, platform integration and human
 * approval are separate decisions. This module is the single place that
 * combines them, and it fails closed.
 *
 * A Pexels licence is *not* treated as a model or property release, and a
 * passing ffprobe check is not treated as brand or legal approval.
 *
 * Failing closed means more than defaulting booleans to false: an asset must
 * carry explicit verified-or-not-required evidence for every rights dimension,
 * and a human approval must name the asset it covers.
 */

/** Stable identity used to bind an approval to exactly one asset. */
export function assetKeyFor(asset) {
  if (!asset) return null;
  if (typeof asset.assetKey === "string" && asset.assetKey !== "") {
    return asset.assetKey;
  }
  if (
    asset.pexelsVideoId !== undefined &&
    asset.pexelsVideoId !== null &&
    String(asset.pexelsVideoId).trim() !== ""
  ) {
    return `pexels:${asset.pexelsVideoId}`;
  }
  return null;
}

export const GATE_IDS = Object.freeze([
  "technicalQuality",
  "licenseVerified",
  "modelRelease",
  "propertyRelease",
  "trademarkReview",
  "brandPolicy",
  "platformIntegration",
  "humanApproval",
]);

const DEFAULT_GATES = Object.freeze({
  technicalQuality: false,
  licenseVerified: false,
  modelRelease: false,
  propertyRelease: false,
  trademarkReview: false,
  brandPolicy: false,
  platformIntegration: false,
  humanApproval: false,
});

const RELEASE_OK = new Set(["verified", "not-required"]);
const REVIEW_OK = new Set(["approved", "not-required"]);

const GATE_LABELS = {
  technicalQuality: "Technical quality inspection passed",
  licenseVerified: "Licence verified against the source terms",
  modelRelease: "Depicted people cleared for commercial use",
  propertyRelease: "Depicted property/brands cleared",
  trademarkReview: "Brand and trademark review completed",
  brandPolicy: "Brand policy and claims review completed",
  platformIntegration: "Platform account + API permission verified",
  humanApproval: "Named human approved this specific asset",
};

/**
 * @param {object} input
 * @param {object} input.gates           booleans for every GATE_ID
 * @param {object} [input.asset]         provenance record
 * @param {object} [input.brand]         brand profile
 * @param {string} [input.platform]      tiktok | reels | shorts
 * @param {object} [input.approval]      { approvedBy, approvedAt, scope, expiresAt }
 * @param {Date}   [input.now]
 */
export function evaluatePublishing({
  gates = {},
  asset = null,
  brand = null,
  platform = null,
  approval = null,
  now = new Date(),
}) {
  const resolved = { ...DEFAULT_GATES, ...gates };
  const blockers = [];

  for (const id of GATE_IDS) {
    if (resolved[id] === true) continue;

    blockers.push({ gate: id, reason: GATE_LABELS[id] });
  }

  // Explicit asset evidence. A caller asserting a gate true is not evidence:
  // the record must also carry an accepted value for that dimension.
  const assetKey = assetKeyFor(asset);

  if (!asset) {
    for (const gate of [
      "licenseVerified",
      "modelRelease",
      "propertyRelease",
      "trademarkReview",
    ]) {
      blockers.push({ gate, reason: "No asset record provided to evaluate" });
    }
  } else {
    if (!assetKey) {
      blockers.push({
        gate: "licenseVerified",
        reason: "Asset record has no stable identity (assetKey or pexelsVideoId)",
      });
    }

    if (asset.approvedForPublishing !== true) {
      blockers.push({
        gate: "humanApproval",
        reason: "Asset record is not marked approvedForPublishing: true",
      });
    }

    if (asset.rightsReview !== "approved") {
      blockers.push({
        gate: "licenseVerified",
        reason: `Rights review is "${asset.rightsReview ?? "missing"}", not "approved"`,
      });
    }

    if (!RELEASE_OK.has(asset.modelReleaseStatus)) {
      blockers.push({
        gate: "modelRelease",
        reason: `Model release status is "${asset.modelReleaseStatus ?? "missing"}"`,
      });
    }

    if (!RELEASE_OK.has(asset.propertyReleaseStatus)) {
      blockers.push({
        gate: "propertyRelease",
        reason: `Property release status is "${asset.propertyReleaseStatus ?? "missing"}"`,
      });
    }

    if (!REVIEW_OK.has(asset.trademarkReviewStatus)) {
      blockers.push({
        gate: "trademarkReview",
        reason: `Trademark review status is "${asset.trademarkReviewStatus ?? "missing"}"`,
      });
    }
  }

  if (brand?.publishing?.approved !== true) {
    blockers.push({
      gate: "brandPolicy",
      reason: "Brand publishing approval is not enabled",
    });
  }

  if (!platform) {
    blockers.push({ gate: "platformIntegration", reason: "No target platform selected" });
  }

  if (!approval) {
    blockers.push({
      gate: "humanApproval",
      reason: "No approval record for this asset",
    });
  } else {
    const required = ["approvedBy", "approvedAt", "scope", "assetKey"];

    for (const field of required) {
      if (!approval[field]) {
        blockers.push({
          gate: "humanApproval",
          reason: `Approval record is missing "${field}"`,
        });
      }
    }

    if (approval.scope && platform && approval.scope !== platform) {
      blockers.push({
        gate: "platformIntegration",
        reason: `Approval scope "${approval.scope}" does not match platform "${platform}"`,
      });
    }

    if (approval.assetKey && assetKey && approval.assetKey !== assetKey) {
      blockers.push({
        gate: "humanApproval",
        reason: `Approval is for "${approval.assetKey}", not "${assetKey}"`,
      });
    }

    if (approval.expiresAt && new Date(approval.expiresAt) <= now) {
      blockers.push({
        gate: "humanApproval",
        reason: `Approval expired at ${approval.expiresAt}`,
      });
    }
  }

  const unique = [];
  const seen = new Set();

  for (const blocker of blockers) {
    const key = `${blocker.gate}:${blocker.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(blocker);
  }

  const openGates = [...new Set(unique.map((blocker) => blocker.gate))];

  return {
    publishable: unique.length === 0,
    openGates,
    blockers: unique,
    summary:
      unique.length === 0
        ? "All publishing gates satisfied."
        : `Blocked by ${openGates.length} gate(s): ${openGates.join(", ")}`,
    evaluatedAt: now.toISOString(),
  };
}

/** Human-readable checklist used in reports and PR comments. */
export function formatGateReport(result) {
  const lines = [`Publishing decision: ${result.publishable ? "ALLOWED" : "BLOCKED"}`, ""];

  for (const id of GATE_IDS) {
    const open = result.openGates.includes(id);
    lines.push(`${open ? "[ ]" : "[x]"} ${id}: ${GATE_LABELS[id]}`);
  }

  if (result.blockers.length) {
    lines.push("", "Reasons:");
    for (const blocker of result.blockers) {
      lines.push(`- ${blocker.gate}: ${blocker.reason}`);
    }
  }

  return lines.join("\n");
}
