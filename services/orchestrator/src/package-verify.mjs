/**
 * Pre-promotion package verification.
 *
 * Runs against the staging directory. A package is only promoted to its final
 * path when every file it declares exists, is non-empty, stays inside the
 * package, the manifest re-reads cleanly, and publishing is still blocked.
 */

import path from "node:path";
import { readFile, stat } from "node:fs/promises";

export class PackageVerificationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "PackageVerificationError";
    this.details = details;
  }
}

const REQUIRED_FILES = Object.freeze([
  "campaign-manifest.json",
  "summary.md",
  "brief.json",
  "research.json",
  "media-availability.json",
  "concepts.json",
  "script.json",
  "platform-copy.json",
  "media-selection.json",
  "approval.json",
  "brand/campaign-brand.json",
]);

/**
 * @param {object} input
 * @param {string} input.packageDirectory   staging directory
 * @param {string} [input.expectedCampaignId]
 * @param {boolean} [input.requireRender]
 */
export async function verifyCampaignPackage({
  packageDirectory,
  expectedCampaignId = null,
  requireRender = true,
}) {
  const root = path.resolve(packageDirectory);
  const failures = [];
  const verified = [];

  let manifest;

  try {
    manifest = JSON.parse(await readFile(path.join(root, "campaign-manifest.json"), "utf8"));
  } catch (error) {
    throw new PackageVerificationError(
      `Staged campaign manifest is missing or invalid: ${error.message}`,
    );
  }

  if (expectedCampaignId && manifest.campaignId !== expectedCampaignId) {
    failures.push(
      `manifest campaignId "${manifest.campaignId}" does not match "${expectedCampaignId}"`,
    );
  }

  if (manifest.approval?.publishingApproved !== false) {
    failures.push("manifest does not record publishingApproved: false");
  }

  const declared = manifest.packageFiles ?? {};

  const declaredValues = new Set(Object.values(declared));

  for (const relative of REQUIRED_FILES) {
    if (!declaredValues.has(relative)) {
      failures.push(`packageFiles does not declare ${relative}`);
    }
  }

  if (requireRender) {
    if (!declared.renderVideo) failures.push("packageFiles does not declare the render video");
    if (!declared.renderProvenance) {
      failures.push("packageFiles does not declare the provenance sidecar");
    }
  }

  for (const [key, relative] of Object.entries(declared)) {
    if (typeof relative !== "string" || relative.length === 0) {
      failures.push(`packageFiles.${key} is not a relative path`);
      continue;
    }

    const resolved = path.resolve(root, relative);

    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      failures.push(`packageFiles.${key} escapes the package: ${relative}`);
      continue;
    }

    try {
      const info = await stat(resolved);
      if (!info.isFile()) {
        failures.push(`packageFiles.${key} is not a file: ${relative}`);
      } else if (info.size <= 0) {
        failures.push(`packageFiles.${key} is empty: ${relative}`);
      } else {
        verified.push(relative);
      }
    } catch {
      failures.push(`packageFiles.${key} is missing: ${relative}`);
    }
  }

  if (failures.length > 0) {
    throw new PackageVerificationError(
      `Campaign package verification failed: ${failures.join("; ")}`,
      { failures, verified },
    );
  }

  return { verified, verifiedCount: verified.length, manifest };
}
