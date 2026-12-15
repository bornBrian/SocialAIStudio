/**
 * Platform-neutral performance model.
 *
 * Only measured values supplied by a person or a future official API are
 * stored. There are no estimates, no synthetic views and no virality score.
 * The same record shape can later receive an official platform response.
 */
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "./store-utils.mjs";

export const ANALYTICS_PLATFORMS = Object.freeze(["tiktok", "instagram", "youtube", "other"]);

export const METRIC_DEFINITIONS = Object.freeze({
  views: { label: "Views", type: "integer", description: "Times the post was played." },
  reach: { label: "Reach", type: "integer", description: "Unique accounts reached, where the platform reports it." },
  likes: { label: "Likes", type: "integer", description: "Positive reactions." },
  comments: { label: "Comments", type: "integer", description: "Public comments." },
  shares: { label: "Shares", type: "integer", description: "Shares or sends." },
  saves: { label: "Saves", type: "integer", description: "Saves or bookmarks, where reported." },
  watchTimeSeconds: { label: "Watch time", type: "number", description: "Total watch time in seconds, where reported.", unit: "seconds" },
  averageWatchTimeSeconds: { label: "Average watch time", type: "number", description: "Average seconds watched per view.", unit: "seconds" },
  retentionPercent: { label: "Retention", type: "number", description: "Percentage of the video watched on average.", unit: "percent" },
});

const METRIC_KEYS = Object.keys(METRIC_DEFINITIONS);
const CSV_COLUMNS = [
  "platform",
  "campaignId",
  "brandId",
  "variantId",
  "publicationId",
  "measuredAt",
  ...METRIC_KEYS,
];

function clean(value, max = 160) {
  return String(value ?? "").trim().slice(0, max);
}

function parseMetric(key, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return { value: null };
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0) {
    return { error: `${key} must be a non-negative number` };
  }
  if (METRIC_DEFINITIONS[key].type === "integer" && !Number.isInteger(number)) {
    return { error: `${key} must be a whole number` };
  }
  if (key === "retentionPercent" && number > 100) {
    return { error: "retentionPercent cannot exceed 100" };
  }
  return { value: number };
}

export function validateAnalyticsRecord(raw, index = 0) {
  const errors = [];
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;

  if (!record) {
    return { errors: [{ field: `rows.${index}`, message: "Row must be an object" }] };
  }

  const platform = clean(record.platform, 40).toLowerCase();
  if (!ANALYTICS_PLATFORMS.includes(platform)) {
    errors.push({ field: `rows.${index}.platform`, message: `platform must be one of ${ANALYTICS_PLATFORMS.join(", ")}` });
  }

  const campaignId = clean(record.campaignId, 160);
  if (!campaignId) errors.push({ field: `rows.${index}.campaignId`, message: "campaignId is required" });

  const measuredAtRaw = clean(record.measuredAt, 40);
  const measured = measuredAtRaw ? new Date(measuredAtRaw) : null;
  if (!measured || Number.isNaN(measured.getTime())) {
    errors.push({ field: `rows.${index}.measuredAt`, message: "measuredAt must be an ISO date or date-time" });
  }

  const metrics = {};
  let metricCount = 0;
  for (const key of METRIC_KEYS) {
    const parsed = parseMetric(key, record[key]);
    if (parsed.error) errors.push({ field: `rows.${index}.${key}`, message: parsed.error });
    if (parsed.value !== null && parsed.value !== undefined) {
      metrics[key] = parsed.value;
      metricCount += 1;
    }
  }

  if (metricCount === 0) {
    errors.push({ field: `rows.${index}`, message: "At least one measured metric is required" });
  }

  if (errors.length > 0) return { errors };

  return {
    record: {
      platform,
      campaignId,
      brandId: clean(record.brandId, 80) || null,
      variantId: clean(record.variantId, 160) || null,
      publicationId: clean(record.publicationId, 160) || null,
      measuredAt: measured.toISOString(),
      analyticsSource: clean(record.analyticsSource, 80) || "manual-import",
      metrics,
    },
  };
}

/** Minimal RFC 4180-ish CSV parser: quoted fields, escaped quotes, CRLF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const input = String(text ?? "").replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];

    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (character !== "\r") {
      field += character;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((entry) => entry.some((value) => String(value).trim() !== ""));
}

export function recordsFromPayload(payload) {
  if (typeof payload === "string") {
    const rows = parseCsv(payload);
    if (rows.length < 2) return { error: "CSV needs a header row and at least one data row." };
    const headers = rows[0].map((header) => header.trim());
    for (const required of ["platform", "campaignId", "measuredAt"]) {
      if (!headers.includes(required)) return { error: `CSV header is missing "${required}".` };
    }
    return {
      records: rows.slice(1).map((row) =>
        Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])),
      ),
      format: "csv",
    };
  }

  if (Array.isArray(payload)) return { records: payload, format: "json" };
  if (payload && Array.isArray(payload.records)) return { records: payload.records, format: "json" };
  return { error: "Import must be a CSV string, a JSON array or an object with a records array." };
}

export function dedupeKey(record) {
  return [
    record.platform,
    record.campaignId,
    record.brandId ?? "",
    record.variantId ?? "",
    record.publicationId ?? "",
    record.measuredAt.slice(0, 10),
  ].join("|");
}

export function summarizeAnalytics(records = []) {
  const totals = Object.fromEntries(METRIC_KEYS.map((key) => [key, 0]));
  const counts = Object.fromEntries(METRIC_KEYS.map((key) => [key, 0]));
  const byPlatform = {};
  const byCampaign = {};
  let latestMeasuredAt = null;

  for (const record of records) {
    const platform = record.platform ?? "other";
    const campaign = record.campaignId ?? "unknown";
    byPlatform[platform] ??= { records: 0, metrics: {} };
    byCampaign[campaign] ??= { records: 0, brandId: record.brandId ?? null, variantIds: new Set(), metrics: {} };
    byPlatform[platform].records += 1;
    byCampaign[campaign].records += 1;
    if (record.variantId) byCampaign[campaign].variantIds.add(record.variantId);

    for (const [key, value] of Object.entries(record.metrics ?? {})) {
      if (!Number.isFinite(value)) continue;
      totals[key] += value;
      counts[key] += 1;
      byPlatform[platform].metrics[key] = (byPlatform[platform].metrics[key] ?? 0) + value;
      byCampaign[campaign].metrics[key] = (byCampaign[campaign].metrics[key] ?? 0) + value;
    }

    if (!latestMeasuredAt || record.measuredAt > latestMeasuredAt) latestMeasuredAt = record.measuredAt;
  }

  return {
    recordCount: records.length,
    latestMeasuredAt,
    totals,
    availability: Object.fromEntries(METRIC_KEYS.map((key) => [key, counts[key] > 0])),
    byPlatform,
    byCampaign: Object.fromEntries(
      Object.entries(byCampaign).map(([campaignId, entry]) => [
        campaignId,
        { ...entry, variantIds: [...entry.variantIds] },
      ]),
    ),
    note: "Totals sum only measured imports. A missing metric is unavailable, not zero. No value is estimated.",
  };
}

export function importTemplateCsv() {
  return `${CSV_COLUMNS.join(",")}\n`;
}

export function createAnalyticsStore({ directory, now = () => new Date() } = {}) {
  if (!directory) throw new Error("createAnalyticsStore requires a directory.");
  const file = path.join(directory, "analytics.json");
  let cache = null;

  async function load() {
    if (cache) return cache;
    const parsed = await readJsonFile(file, null);
    cache = {
      schemaVersion: 1,
      batches: Array.isArray(parsed?.batches) ? parsed.batches : [],
      records: Array.isArray(parsed?.records) ? parsed.records : [],
    };
    return cache;
  }

  return {
    async import(payload, { importedBy = "manual", label = null } = {}) {
      await load();
      const parsed = recordsFromPayload(payload);
      if (parsed.error) return { error: parsed.error, status: 400 };

      const accepted = [];
      const rejected = [];

      parsed.records.forEach((row, index) => {
        const result = validateAnalyticsRecord(row, index);
        if (result.errors) rejected.push({ index, errors: result.errors });
        else accepted.push(result.record);
      });

      if (accepted.length === 0) {
        return { error: "No valid analytics rows were found.", status: 400, rejected };
      }

      const existing = new Set(cache.records.map((record) => dedupeKey(record)));
      const duplicates = [];
      const fresh = [];

      for (const record of accepted) {
        const key = dedupeKey(record);
        if (existing.has(key)) duplicates.push(key);
        else {
          existing.add(key);
          fresh.push({ ...record, importedAt: now().toISOString(), importedBy: clean(importedBy, 80) });
        }
      }

      const batch = {
        id: `import-${now().getTime().toString(36)}-${(cache.batches.length + 1).toString(36)}`,
        format: parsed.format,
        label: label ? clean(label, 120) : null,
        importedAt: now().toISOString(),
        importedBy: clean(importedBy, 80),
        accepted: fresh.length,
        duplicates: duplicates.length,
        rejected: rejected.length,
      };

      cache.records.push(...fresh);
      cache.batches.push(batch);
      await writeJsonAtomic(file, cache);

      return {
        batch,
        accepted: fresh.length,
        duplicates,
        rejected,
        records: fresh,
        note: "Imported as manual evidence. Every value came from the supplied file; nothing was fabricated.",
      };
    },

    async records({ brandId, campaignId, platform } = {}) {
      await load();
      return cache.records
        .filter((record) => (!brandId || record.brandId === brandId))
        .filter((record) => (!campaignId || record.campaignId === campaignId))
        .filter((record) => (!platform || record.platform === platform))
        .sort((a, b) => String(b.measuredAt).localeCompare(String(a.measuredAt)));
    },

    async batches() {
      await load();
      return [...cache.batches].sort((a, b) => String(b.importedAt).localeCompare(String(a.importedAt)));
    },

    async summary(filters = {}) {
      const records = await this.records(filters);
      return summarizeAnalytics(records);
    },

    async reload() {
      cache = null;
      return load();
    },
  };
}
