/**
 * Build a validated campaign brief for a manual cloud run.
 *
 * Reads inputs from environment variables set by the workflow, loads the
 * selected brand profile from config/brands, validates the brief with the
 * orchestrator's own validator, and writes the brief JSON. No network calls,
 * no secrets, and no publishing.
 */

import { access, appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadBrand } from "../apps/renderer/src/lib/brand.mjs";
import { validateBrief } from "../services/orchestrator/src/brief.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function value(name, fallback = "") {
  const raw = process.env[name];
  return raw === undefined || raw === null ? fallback : String(raw).trim();
}

function list(name) {
  return value(name)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const brandId = value("CAMPAIGN_BRAND");
  if (!brandId) throw new Error("CAMPAIGN_BRAND is required.");

  const brand = await loadBrand(ROOT, brandId);

  const categoryInput = value("CAMPAIGN_CATEGORY");
  const formatInput = value("CAMPAIGN_CREATIVE_FORMAT");
  const campaignId = value("CAMPAIGN_ID");
  const queries = list("CAMPAIGN_QUERIES");

  const raw = {
    brand: brandId,
    productOrTopic: value("CAMPAIGN_TOPIC", "daily skincare routine"),
    objective: value("CAMPAIGN_OBJECTIVE", "education"),
    audience: value("CAMPAIGN_AUDIENCE", "18-34 skincare beginners"),
    platforms: list("CAMPAIGN_PLATFORMS"),
    durationDays: Number(value("CAMPAIGN_DURATION_DAYS", "7")),
  };

  if (campaignId) raw.campaignId = campaignId;
  if (categoryInput && categoryInput !== "brand-default") raw.category = categoryInput;
  if (queries.length) raw.researchQueries = queries;

  const callToAction = value("CAMPAIGN_CALL_TO_ACTION");
  if (callToAction) raw.callToAction = callToAction;

  if (formatInput && formatInput !== "auto") {
    raw.creativeDirection = { format: formatInput };
  }

  const brief = validateBrief(raw, { brand, now: new Date() });

  const logo = typeof brand.logo === "string" && brand.logo.trim() ? brand.logo.trim() : null;
  if (logo) {
    const logoPath = path.resolve(ROOT, "apps", "renderer", "public", logo);
    if (!(await exists(logoPath))) {
      throw new Error(`Brand logo is missing for ${brandId}: ${logoPath}`);
    }
  }

  const outRoot = path.resolve(ROOT, value("CAMPAIGN_OUT_ROOT", "exports/cloud-campaign"));
  await mkdir(outRoot, { recursive: true });
  const briefPath = path.join(outRoot, "brief.json");
  await writeFile(briefPath, `${JSON.stringify(brief, null, 2)}\n`, "utf8");

  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `campaign_id=${brief.campaignId}\nbrief_path=${briefPath}\nout_root=${outRoot}\n`,
      "utf8",
    );
  }

  console.log(
    JSON.stringify(
      {
        brand: brief.brand,
        brandName: brief.brandName,
        campaignId: brief.campaignId,
        category: brief.category,
        objective: brief.objective,
        platforms: brief.platforms,
        logo,
        briefPath,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(`BRIEF FAILED: ${error.message}`);
  process.exitCode = 1;
});
