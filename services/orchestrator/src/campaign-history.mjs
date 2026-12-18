/**
 * Campaign learning history (Phase 7.1).
 *
 * Records what was actually shipped so the planner can avoid repeating the same
 * hook, headline, structure, footage, creative signature or music. The history
 * is deterministic and local; it is never used to invent a trend or engagement
 * result.
 */

import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const DEFAULT_HISTORY = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "campaign-history.json");
const DAY_MS = 86_400_000;
const MAX_CAMPAIGNS = 200;

export function normalizeCreativeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function creativeKey(value) {
  const normalized = normalizeCreativeText(value);
  return normalized ? normalized.slice(0, 180) : null;
}

/**
 * Collapses the topic out of a hook so "More <topic> products is not the
 * answer" is recognised as one reusable template, not a fresh idea merely
 * because the topic changed.
 */
export function hookFamily(value, topic) {
  let normalized = normalizeCreativeText(value);
  const normalizedTopic = normalizeCreativeText(topic);
  if (!normalized) return null;
  if (normalizedTopic) normalized = normalized.split(normalizedTopic).join("{topic}");
  normalized = normalized.replace(/\b\d+\b/g, "{n}");
  return normalized.slice(0, 180) || null;
}

export async function loadCampaignHistory(file = DEFAULT_HISTORY) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return {
      schemaVersion: parsed.schemaVersion ?? 1,
      campaigns: Array.isArray(parsed.campaigns) ? parsed.campaigns : [],
    };
  } catch (error) {
    if (error.code === "ENOENT") return { schemaVersion: 1, campaigns: [] };
    throw new Error(`Could not read campaign history: ${error.message}`);
  }
}

function ageDays(at, now) {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, (now.getTime() - time) / DAY_MS);
}

export function historyWindow(history, { now = new Date(), days = 45 } = {}) {
  return (history?.campaigns ?? [])
    .filter((entry) => {
      const age = ageDays(entry.at, now);
      return age !== null && age <= days;
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function historyPenaltyForConcept({ concept, brief, history, now = new Date() }) {
  const recent = historyWindow(history, { now, days: 45 });
  const hookKey = creativeKey(concept?.hook?.text);
  const structureKey = normalizeCreativeText(concept?.structureLabel ?? concept?.structure);
  const topicKey = creativeKey(brief?.productOrTopic);
  const hookMatch = recent.find(
    (entry) => hookKey && (entry.hookKey === hookKey || entry.conceptHookKey === hookKey),
  );
  const familyKey = hookFamily(concept?.hook?.text, brief?.productOrTopic);
  const familyMatch = recent.find(
    (entry) => familyKey && entry.hookFamily === familyKey,
  );
  const structureMatch = recent.find(
    (entry) => structureKey && normalizeCreativeText(entry.structure) === structureKey,
  );
  const topicMatch = recent.find((entry) => topicKey && entry.topicKey === topicKey);
  const reasons = [];
  let penalty = 0;

  if (hookMatch) {
    penalty += 35;
    reasons.push(`hook repeated from ${hookMatch.campaignId}`);
  }
  if (familyMatch && !hookMatch) {
    penalty += 20;
    reasons.push(`hook template repeated from ${familyMatch.campaignId}`);
  }
  if (structureMatch) {
    penalty += 12;
    reasons.push(`structure repeated from ${structureMatch.campaignId}`);
  }
  if (topicMatch) {
    penalty += 5;
    reasons.push(`topic repeated from ${topicMatch.campaignId}`);
  }

  return {
    penalty,
    hookReused: Boolean(hookMatch),
    hookFamilyReused: Boolean(familyMatch),
    hookFamily: familyKey,
    structureReused: Boolean(structureMatch),
    topicReused: Boolean(topicMatch),
    recentCampaignIds: [...new Set([hookMatch?.campaignId, familyMatch?.campaignId, structureMatch?.campaignId, topicMatch?.campaignId].filter(Boolean))],
    reasons,
  };
}

export function recentMusicUse(history, { now = new Date(), days = 45 } = {}) {
  const uses = new Map();

  for (const entry of historyWindow(history, { now, days })) {
    for (const trackId of entry.musicTrackIds ?? []) {
      if (!trackId) continue;
      const current = uses.get(trackId);
      if (!current || Date.parse(entry.at) > Date.parse(current.at)) {
        uses.set(trackId, { trackId, at: entry.at, campaignId: entry.campaignId });
      }
    }
  }

  return [...uses.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function recentFootageUse(history, { now = new Date(), days = 45 } = {}) {
  const uses = new Map();

  for (const entry of historyWindow(history, { now, days })) {
    for (const asset of entry.assets ?? []) {
      if (!asset?.filename) continue;
      const current = uses.get(asset.filename);
      if (!current || Date.parse(entry.at) > Date.parse(current.at)) {
        uses.set(asset.filename, {
          filename: asset.filename,
          creator: asset.creator ?? null,
          at: entry.at,
          campaignId: entry.campaignId,
        });
      }
    }
  }

  return [...uses.values()];
}

export async function recordCampaignHistory({ file = DEFAULT_HISTORY, entry }) {
  if (!entry?.campaignId || !entry?.at) {
    throw new Error("recordCampaignHistory needs campaignId and at.");
  }

  const history = await loadCampaignHistory(file);
  const record = {
    campaignId: entry.campaignId,
    at: entry.at,
    status: entry.status ?? "approval_required",
    objective: entry.objective ?? null,
    topic: entry.topic ?? null,
    topicKey: creativeKey(entry.topic),
    platforms: entry.platforms ?? [],
    format: entry.format ?? null,
    conceptId: entry.conceptId ?? null,
    angleId: entry.angleId ?? null,
    structure: entry.structure ?? null,
    hookText: entry.hookText ?? null,
    hookKey: creativeKey(entry.hookText),
    hookFamily: entry.hookFamily ?? hookFamily(entry.hookText ?? entry.conceptHookText, entry.topic),
    conceptHookText: entry.conceptHookText ?? null,
    conceptHookKey: creativeKey(entry.conceptHookText),
    scriptHeadlines: entry.scriptHeadlines ?? [],
    scriptKeys: (entry.scriptHeadlines ?? []).map(creativeKey).filter(Boolean),
    scriptSignatures: entry.scriptSignatures ?? null,
    scriptStructureKey: entry.scriptStructureKey ?? null,
    scriptClaims: entry.scriptClaims ?? null,
    assets: (entry.assets ?? []).map((asset) => ({
      filename: asset.filename ?? null,
      creator: asset.creator ?? null,
      shotSignature: asset.shotSignature ?? null,
    })),
    musicTrackIds: (entry.musicTrackIds ?? []).filter(Boolean),
    publishingEnabled: false,
    schedulingEnabled: false,
  };

  history.campaigns = history.campaigns.filter((existing) => existing.campaignId !== record.campaignId);
  history.campaigns.push(record);
  history.campaigns = history.campaigns
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-MAX_CAMPAIGNS);

  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(history, null, 2)}\n`, "utf8");
  await rename(temporary, file);

  return { history, record };
}

/**
 * Seeds history from retained successful manifests. Older duplicates are kept
 * out of the active learning set but remain visible in the source manifests.
 */
export async function seedHistoryFromManifests({ manifests, now = new Date() }) {
  const byCampaign = new Map();

  for (const { manifest } of manifests) {
    if (!manifest?.campaignId || !manifest?.generatedAt) continue;
    if (!manifest.render || !manifest.media?.selection?.assets?.length) continue;
    const previous = byCampaign.get(manifest.campaignId);
    if (!previous || Date.parse(manifest.generatedAt) > Date.parse(previous.generatedAt)) {
      byCampaign.set(manifest.campaignId, manifest);
    }
  }

  return [...byCampaign.values()]
    .sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt))
    .map((manifest) => ({
      campaignId: manifest.campaignId,
      at: manifest.generatedAt,
      status: "approval_required",
      objective: manifest.brief?.objective ?? null,
      topic: manifest.brief?.productOrTopic ?? null,
      topicKey: creativeKey(manifest.brief?.productOrTopic),
      platforms: manifest.brief?.platforms ?? [],
      format: manifest.creative?.format?.id ?? manifest.creative?.plan?.format?.id ?? null,
      conceptId: manifest.concepts?.selected?.id ?? null,
      structure: manifest.creative?.plan?.storyArc?.structure ?? null,
      hookText: manifest.creative?.plan?.hook?.text ?? null,
      hookKey: creativeKey(manifest.creative?.plan?.hook?.text),
      hookFamily: hookFamily(
        manifest.concepts?.selected?.hook?.text ?? manifest.creative?.plan?.hook?.text,
        manifest.brief?.productOrTopic,
      ),
      conceptHookText: manifest.concepts?.selected?.hook?.text ?? null,
      conceptHookKey: creativeKey(manifest.concepts?.selected?.hook?.text),
      scriptHeadlines: (manifest.creative?.plan?.storyArc?.beats ?? []).map((beat) => beat.headline),
      scriptKeys: (manifest.creative?.plan?.storyArc?.beats ?? []).map((beat) => creativeKey(beat.headline)).filter(Boolean),
      scriptSignatures: manifest.creative?.plan?.scriptCopy?.signatures ?? null,
      scriptStructureKey: manifest.creative?.plan?.scriptCopy?.signatures?.structures?.[0] ?? null,
      scriptClaims: manifest.creative?.plan?.scriptCopy?.claims ?? null,
      assets: (manifest.media.selection.assets ?? []).map((asset) => ({
        filename: asset.filename ?? null,
        creator: asset.creator ?? null,
        shotSignature: asset.shotSignature ?? null,
      })),
      musicTrackIds: manifest.creative?.music?.trackId ? [manifest.creative.music.trackId] : [],
      publishingEnabled: false,
      schedulingEnabled: false,
    }));
}

export { DAY_MS };
