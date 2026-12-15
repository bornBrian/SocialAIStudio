/**
 * Footage freshness and cooldown policy (Phase 6.1).
 *
 * Tracks which clips, creators, shot signatures and source URLs were used by
 * successful creative campaigns. Casting prefers unseen eligible footage; when
 * no unseen clip can fit a role, reuse is labelled unavoidable rather than
 * hidden. Novelty never overrides eligibility, provenance, quality or motion.
 */

import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

export const DEFAULT_COOLDOWN_DAYS = 14;
export const USAGE_SCHEMA_VERSION = 1;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function ageDays(at, now) {
  return Math.max(0, (now.getTime() - Date.parse(at)) / 86_400_000);
}

export async function loadUsageHistory(file) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return {
      schemaVersion: parsed.schemaVersion ?? USAGE_SCHEMA_VERSION,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      migration: parsed.migration ?? null,
      selectionOnly: Array.isArray(parsed.migration?.selectionOnly)
        ? parsed.migration.selectionOnly
        : [],
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { schemaVersion: USAGE_SCHEMA_VERSION, entries: [] };
    }
    throw new Error(`Could not read creative usage history: ${error.message}`);
  }
}

/**
 * Builds last-use maps and a per-asset penalty. The penalty decays linearly
 * across the cooldown so an almost-expired clip is not treated like one used
 * today.
 */
export function buildFreshnessContext({ history, now = new Date(), cooldownDays = DEFAULT_COOLDOWN_DAYS }) {
  const entries = Array.isArray(history?.entries) ? history.entries : [];
  const selectionOnly = Array.isArray(history?.selectionOnly)
    ? history.selectionOnly
    : Array.isArray(history?.migration?.selectionOnly)
      ? history.migration.selectionOnly
      : [];
  const previousCampaignId = entries.at(-1)?.campaignId ?? null;
  const files = new Map();
  const creators = new Map();
  const signatures = new Map();
  const sources = new Map();
  const selectionFiles = new Map();
  const selectionCreators = new Map();
  const selectionSignatures = new Map();

  const remember = (map, key, at, campaignId) => {
    if (!key) return;
    const current = map.get(key);

    if (!current || Date.parse(at) > Date.parse(current.at)) {
      map.set(key, { at, campaignId, uses: (current?.uses ?? 0) + 1 });
    } else {
      current.uses += 1;
    }
  };

  for (const entry of entries) {
    for (const asset of entry.assets ?? []) {
      remember(files, asset.filename, entry.at, entry.campaignId);
      remember(creators, asset.creator, entry.at, entry.campaignId);
      remember(signatures, asset.shotSignature, entry.at, entry.campaignId);
      remember(sources, asset.sourceUrl, entry.at, entry.campaignId);
    }
  }

  // Selection-only evidence is deliberately kept out of the successful-use
  // maps. It raises confidence that a clip was considered, but it can never
  // establish a render or make a clip look fresh.
  for (const entry of selectionOnly) {
    for (const asset of entry.assets ?? []) {
      const at = entry.generatedAt;
      const rememberSelection = (map, key) => {
        if (!key || !at) return;
        const current = map.get(key);
        if (!current || Date.parse(at) > Date.parse(current.at)) {
          map.set(key, { at, runs: (current?.runs ?? 0) + 1 });
        } else {
          current.runs += 1;
        }
      };
      rememberSelection(selectionFiles, asset.filename);
      rememberSelection(selectionCreators, asset.creator);
      rememberSelection(selectionSignatures, asset.shotSignature);
    }
  }

  const stateFor = (map, key) => {
    const previous = key ? map.get(key) : null;

    if (!previous) {
      return { seen: false, cooling: false, ageDays: null, uses: 0, lastCampaignId: null };
    }

    const age = ageDays(previous.at, now);
    return {
      seen: true,
      cooling: age < cooldownDays,
      ageDays: Math.round(age * 10) / 10,
      uses: previous.uses,
      lastCampaignId: previous.campaignId,
    };
  };

  const classify = (asset) => {
    const file = stateFor(files, asset.filename);
    const creator = stateFor(creators, asset.creator);
    const signature = stateFor(signatures, asset.shotSignature);
    const source = stateFor(sources, asset.sourceUrl);
    const selectionFile = selectionFiles.get(asset.filename) ?? null;
    const selectionCreator = selectionCreators.get(asset.creator) ?? null;
    const selectionSignature = selectionSignatures.get(asset.shotSignature) ?? null;
    const selectionOnlyEvidence = !file.seen && Boolean(selectionFile);

    const filePenalty = file.cooling
      ? 60 * (1 - clamp(file.ageDays / cooldownDays, 0, 1))
      : 0;
    const creatorPenalty = creator.cooling
      ? 24 * (1 - clamp(creator.ageDays / cooldownDays, 0, 1))
      : 0;
    const signaturePenalty = signature.cooling
      ? 18 * (1 - clamp(signature.ageDays / cooldownDays, 0, 1))
      : 0;
    const sourcePenalty = source.cooling
      ? 8 * (1 - clamp(source.ageDays / cooldownDays, 0, 1))
      : 0;
    const selectionPenalty = selectionOnlyEvidence
      ? 18 + (selectionCreator ? 8 : 0) + (selectionSignature ? 6 : 0)
      : 0;
    const consecutivePenalty =
      (file.cooling && file.lastCampaignId === previousCampaignId ? 38 : 0) +
      (creator.cooling && creator.lastCampaignId === previousCampaignId ? 16 : 0) +
      (signature.cooling && signature.lastCampaignId === previousCampaignId ? 10 : 0);

    return {
      file,
      creator,
      signature,
      source,
      unseen: !file.seen && !selectionOnlyEvidence,
      selectionOnly: selectionOnlyEvidence,
      evidenceStatus: file.seen
        ? "successful-use"
        : selectionOnlyEvidence
          ? "selection-only"
          : "none",
      selectionOnlyRuns: selectionFile?.runs ?? 0,
      penalty: Math.round((filePenalty + creatorPenalty + signaturePenalty + sourcePenalty + consecutivePenalty + selectionPenalty) * 10) / 10,
      coolingReasons: [
        file.cooling ? `clip used ${file.ageDays}d ago` : null,
        creator.cooling ? `creator used ${creator.ageDays}d ago` : null,
        signature.cooling ? `shot signature used ${signature.ageDays}d ago` : null,
        file.cooling && file.lastCampaignId === previousCampaignId ? "used in the immediately previous campaign" : null,
      ].filter(Boolean),
    };
  };

  return {
    now,
    cooldownDays,
    entries: entries.length,
    previousCampaignId,
    classify,
    stateFor,
  };
}

export function summarizeFreshness({ context, selection, casting }) {
  const classifications = selection.assets.map((asset) => ({
    ...context.classify(asset),
    filename: asset.filename,
    creator: asset.creator,
  }));
  const unseen = classifications.filter((entry) => entry.unseen).length;
  const cooling = classifications.filter((entry) => !entry.unseen && entry.file.cooling).length;
  const selectionOnly = classifications.filter((entry) => entry.selectionOnly).length;
  const unavoidable = casting
    .filter((entry) => entry.reuseClass === "unavoidable")
    .map((entry) => entry.filename);
  const reuseClassification = selectionOnly > 0
    ? unseen === 0 && cooling === 0
      ? "uncertain"
      : "mixed"
    : unavoidable.length === 0
      ? "fresh"
      : unavoidable.length === selection.assets.length
        ? "unavoidable"
        : "mixed";

  return {
    policy: {
      cooldownDays: context.cooldownDays,
      historyEntries: context.entries,
      preferUnseen: true,
      noveltyNeverOverrides: ["eligibility", "provenance", "technical quality", "licence", "motion checks"],
    },
    unseenClips: unseen,
    coolingClips: cooling,
    selectionOnlyClips: selectionOnly,
    selectedClips: selection.assets.length,
    freshnessScore: selection.assets.length
      ? Math.round(((unseen + cooling * 0.25 + selectionOnly * 0.15) / selection.assets.length) * 100)
      : 0,
    unavoidableReuse: unavoidable,
    reuseClassification,
    evidenceNote: selectionOnly > 0
      ? "Selection-only history cannot certify a render or a fresh clip; those clips are marked uncertain/mixed, not fresh."
      : "All selected clips with history have successful-use evidence.",
    clips: classifications.map((entry) => ({
      filename: entry.filename,
      creator: entry.creator,
      unseen: entry.unseen,
      selectionOnly: entry.selectionOnly,
      evidenceStatus: entry.evidenceStatus,
      selectionOnlyRuns: entry.selectionOnlyRuns,
      cooling: entry.file.cooling,
      lastUsedAgeDays: entry.file.ageDays,
      penalty: entry.penalty,
      reasons: entry.coolingReasons,
    })),
  };
}

export async function recordCreativeUsage({ file, entry, now = new Date() }) {
  const history = await loadUsageHistory(file);

  history.entries.push({
    schemaVersion: USAGE_SCHEMA_VERSION,
    campaignId: entry.campaignId,
    format: entry.format,
    at: now.toISOString(),
    assets: (entry.assets ?? []).map((asset) => ({
      filename: asset.filename,
      creator: asset.creator ?? null,
      shotSignature: asset.shotSignature ?? null,
      sourceUrl: asset.sourceUrl ?? null,
    })),
  });

  history.entries = history.entries.slice(-100);

  // Preserve migration evidence (original entries, superseded runs and
  // selection-only history) when recording a new successful campaign.
  const next = {
    schemaVersion: history.schemaVersion ?? USAGE_SCHEMA_VERSION,
    entries: history.entries,
    ...(history.migration ? { migration: history.migration } : {}),
  };

  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await rename(temporary, file);

  return history;
}
