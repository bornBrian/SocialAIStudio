/**
 * Performance learning (Phase 7.9).
 *
 * Learning uses measured analytics records only. A metric that was not
 * supplied is absent, never zero. A pattern is reported only when the sample
 * is large enough and the difference is material. Every observation is
 * labelled as a correlation; causation is never claimed.
 */

const MIN_SAMPLE = 3;
const MATERIAL_DIFFERENCE = 0.2;
const DAY_MS = 86_400_000;

export const METRIC_KEYS = Object.freeze([
  "views",
  "reach",
  "likes",
  "comments",
  "shares",
  "saves",
  "watchTimeSeconds",
  "averageWatchTimeSeconds",
  "retentionPercent",
]);

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function round(value, places = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function campaignIndex(campaigns = []) {
  const map = new Map();

  for (const campaign of campaigns) {
    if (!campaign?.campaignId) continue;
    map.set(campaign.campaignId, campaign);
  }

  return map;
}

function groupKey(parts) {
  return parts.map((part) => String(part ?? "unspecified")).join("|");
}

function emptyGroup(key, fields) {
  return {
    key,
    ...fields,
    recordCount: 0,
    metricSums: {},
    metricCounts: {},
    metrics: {},
    campaignIds: new Set(),
    variantIds: new Set(),
  };
}

function addRecord(group, record) {
  group.recordCount += 1;
  group.campaignIds.add(record.campaignId);
  if (record.variantId) group.variantIds.add(record.variantId);

  for (const [key, value] of Object.entries(record.metrics ?? {})) {
    if (!Number.isFinite(value)) continue;
    group.metricSums[key] = (group.metricSums[key] ?? 0) + value;
    group.metricCounts[key] = (group.metricCounts[key] ?? 0) + 1;
  }
}

function finalise(group) {
  const metrics = {};

  for (const key of METRIC_KEYS) {
    if (!group.metricCounts[key]) continue;
    metrics[key] = {
      total: round(group.metricSums[key], 2),
      mean: round(group.metricSums[key] / group.metricCounts[key], 2),
      sampleCount: group.metricCounts[key],
      availability: "measured",
    };
  }

  if (metrics.views?.total > 0) {
    const interactions = ["likes", "comments", "shares", "saves"]
      .filter((key) => metrics[key])
      .reduce((sum, key) => sum + metrics[key].total, 0);
    if (Object.keys(metrics).some((key) => ["likes", "comments", "shares", "saves"].includes(key))) {
      metrics.engagementRate = {
        total: round(interactions / metrics.views.total, 4),
        mean: round(interactions / metrics.views.total, 4),
        sampleCount: group.recordCount,
        availability: "derived from measured values",
        note: "Interactions divided by measured views. Not a platform-reported rate.",
      };
    }
  }

  return {
    key: group.key,
    format: group.format,
    platform: group.platform,
    objective: group.objective,
    variantId: group.variantId ?? null,
    recordCount: group.recordCount,
    campaignCount: group.campaignIds.size,
    campaignIds: [...group.campaignIds],
    variantIds: [...group.variantIds],
    metrics,
    evidenceLevel:
      group.recordCount >= MIN_SAMPLE ? "sufficient" : group.recordCount > 0 ? "low" : "none",
  };
}

function compareGroups(groups) {
  const observations = [];
  const eligible = groups.filter((group) => group.recordCount >= MIN_SAMPLE);

  if (eligible.length < 2) return observations;

  for (const metric of METRIC_KEYS) {
    const withMetric = eligible.filter((group) => group.metrics[metric]?.mean != null);
    if (withMetric.length < 2) continue;

    const sorted = [...withMetric].sort((a, b) => b.metrics[metric].mean - a.metrics[metric].mean);
    const top = sorted[0];
    const bottom = sorted.at(-1);
    const topValue = top.metrics[metric].mean;
    const bottomValue = bottom.metrics[metric].mean;
    if (topValue <= 0 || bottomValue < 0) continue;

    const difference = (topValue - bottomValue) / topValue;
    if (difference < MATERIAL_DIFFERENCE) continue;

    observations.push({
      id: `obs-${metric}-${top.key}-${bottom.key}`.replace(/[^a-z0-9-]+/gi, "-").slice(0, 120),
      metric,
      groups: [top.key, bottom.key],
      top: { key: top.key, mean: topValue, sampleSize: top.recordCount },
      bottom: { key: bottom.key, mean: bottomValue, sampleSize: bottom.recordCount },
      relativeDifference: round(difference, 2),
      statement:
        `${top.format ?? top.key} has a higher measured mean ${metric} than ${bottom.format ?? bottom.key} ` +
        `in this sample (${topValue} vs ${bottomValue}).`,
      interpretation: "correlation, not evidence of causation",
      sampleSize: top.recordCount + bottom.recordCount,
      caveat:
        "Platform mix, audience, timing and creative quality can all explain this difference. It is a candidate experiment, not a proven effect.",
    });
  }

  return observations;
}

function recommendation({
  id,
  brandId,
  type,
  statement,
  basis,
  evidenceLevel,
  sampleSize,
  confidence,
  caveat,
  metric = null,
}) {
  return {
    id,
    brandId,
    type,
    statement,
    basis,
    evidenceLevel,
    sampleSize,
    confidence,
    causation: "not established",
    metric,
    experimentSuggested: true,
    caveat,
    status: "proposed",
  };
}

export function buildLearning({
  brandId,
  analyticsRecords = [],
  campaigns = [],
  now = new Date(),
  minSample = MIN_SAMPLE,
} = {}) {
  const scopedCampaigns = campaigns.filter((campaign) => !brandId || campaign.brandId === brandId);
  const index = campaignIndex(scopedCampaigns);
  // A record with no brandId is accepted only when its campaign belongs to the
  // brand. An unassigned record never enters every brand's learning.
  const records = analyticsRecords.filter((record) => {
    if (!brandId) return true;
    if (record.brandId) return record.brandId === brandId;
    return index.get(record.campaignId)?.brandId === brandId;
  });

  const groupsByFormat = new Map();
  const groupsByPlatform = new Map();
  const totalSums = {};
  const totalCounts = {};
  let zeroValuedRecords = 0;
  let measuredMetricValues = 0;

  for (const record of records) {
    const campaign = index.get(record.campaignId) ?? {};
    const format = campaign.format ?? "unlinked-format";
    const objective = campaign.objective ?? "unlinked-objective";
    const platform = record.platform ?? "other";
    const variantId = record.variantId ?? campaign.variantId ?? null;

    const formatKey = groupKey([format]);
    const platformKey = groupKey([platform]);

    const formatGroup = groupsByFormat.get(formatKey) ?? emptyGroup(formatKey, { format });
    const platformGroup = groupsByPlatform.get(platformKey) ?? emptyGroup(platformKey, { platform });

    addRecord(formatGroup, record);
    addRecord(platformGroup, record);
    groupsByFormat.set(formatKey, formatGroup);
    groupsByPlatform.set(platformKey, platformGroup);

    let recordValueCount = 0;
    for (const [key, value] of Object.entries(record.metrics ?? {})) {
      if (!Number.isFinite(value)) continue;
      recordValueCount += 1;
      measuredMetricValues += 1;
      totalSums[key] = (totalSums[key] ?? 0) + value;
      totalCounts[key] = (totalCounts[key] ?? 0) + 1;
    }
    if (recordValueCount > 0 && Object.values(record.metrics ?? {}).every((value) => Number(value) === 0)) {
      zeroValuedRecords += 1;
    }
  }

  const byFormat = [...groupsByFormat.values()].map(finalise);
  const byPlatform = [...groupsByPlatform.values()].map(finalise);
  const observations = compareGroups(byFormat);
  const totalViews = totalSums.views ?? 0;
  const recordCount = records.length;

  const dataState =
    recordCount === 0
      ? "no-data"
      : measuredMetricValues === 0
        ? "no-measured-values"
        : zeroValuedRecords === recordCount
          ? "zero-valued"
          : recordCount < minSample
            ? "low-data"
            : "sufficient-data";

  const mode = {
    "no-data": "No performance record exists for this brand.",
    "no-measured-values": "Records exist but contain no measured value.",
    "zero-valued": "Measured records exist, but every supplied value is zero.",
    "low-data": `Only ${recordCount} measured record(s) exist; fewer than the ${minSample} required for a pattern.`,
    "sufficient-data": `${recordCount} measured records exist. Patterns are still correlations.`,
  }[dataState];

  const quality = scopedCampaigns
    .filter((campaign) => Number.isFinite(campaign.qualityOverall))
    .map((campaign) => ({
      campaignId: campaign.campaignId,
      qualityOverall: campaign.qualityOverall,
      qualityGrade: campaign.qualityGrade ?? null,
      status: campaign.status ?? null,
      format: campaign.format ?? null,
    }));

  const recommendations = [];

  if (dataState === "no-data" || dataState === "no-measured-values") {
    recommendations.push(
      recommendation({
        id: `rec-${brandId}-baseline`,
        brandId,
        type: "collect-baseline",
        statement:
          "Collect at least three measured results before comparing formats. Imported analytics is the only accepted evidence.",
        basis: mode,
        evidenceLevel: dataState === "no-data" ? "none" : "low",
        sampleSize: 0,
        confidence: "none",
        caveat: "No performance claim is possible. The next step is measurement, not optimisation.",
      }),
    );
  } else if (dataState === "zero-valued" || dataState === "low-data") {
    recommendations.push(
      recommendation({
        id: `rec-${brandId}-more-data`,
        brandId,
        type: "collect-more-data",
        statement: `Add measured results for at least ${Math.max(0, minSample - recordCount)} more post(s) before changing the creative strategy.`,
        basis: mode,
        evidenceLevel: "low",
        sampleSize: recordCount,
        confidence: "none",
        caveat: "With zero or few measured values, no format, hook or platform is better or worse.",
      }),
    );
  } else {
    const best = [...byFormat]
      .filter((group) => group.evidenceLevel === "sufficient" && group.metrics.engagementRate)
      .sort((a, b) => (b.metrics.engagementRate?.mean ?? 0) - (a.metrics.engagementRate?.mean ?? 0))[0];

    if (best) {
      recommendations.push(
        recommendation({
          id: `rec-${brandId}-format-${best.format}`,
          brandId,
          type: "test-format",
          statement: `Run a controlled test of ${best.format}: it has the highest measured engagement rate in this sample (${best.metrics.engagementRate.mean}).`,
          basis: `${best.recordCount} measured record(s); engagement rate is derived from views and interactions.`,
          evidenceLevel: "sufficient",
          sampleSize: best.recordCount,
          confidence: "low",
          metric: "engagementRate",
          caveat: "This is a correlation. Hold format constant and vary one element to learn more.",
        }),
      );
    }

    if (observations.length > 0) {
      const first = observations[0];
      recommendations.push(
        recommendation({
          id: `rec-${brandId}-metric-${first.metric}`,
          brandId,
          type: "test-metric",
          statement: `Design an experiment around measured ${first.metric}: ${first.statement}`,
          basis: first.caveat,
          evidenceLevel: "sufficient",
          sampleSize: first.sampleSize,
          confidence: "low",
          metric: first.metric,
          caveat: "Run one change at a time. The observed difference may have another cause.",
        }),
      );
    }
  }

  const totals = {};
  for (const key of METRIC_KEYS) {
    if (!totalCounts[key]) continue;
    totals[key] = {
      total: round(totalSums[key], 2),
      mean: round(totalSums[key] / totalCounts[key], 2),
      sampleCount: totalCounts[key],
      availability: "measured",
    };
  }

  return {
    schemaVersion: 1,
    brandId,
    generatedAt: now.toISOString(),
    dataState,
    dataStateNote: mode,
    samplePolicy: {
      minimumRecordsForPattern: minSample,
      materialDifference: MATERIAL_DIFFERENCE,
      causation: "never claimed from observational analytics",
    },
    recordCount,
    zeroValuedRecords,
    latestMeasuredAt: records
      .map((record) => record.measuredAt)
      .filter(Boolean)
      .sort()
      .at(-1) ?? null,
    totals,
    byFormat,
    byPlatform,
    observations,
    productionEvidence: {
      note: "Production quality is a readiness signal, not audience performance.",
      campaigns: quality,
      strong: quality.filter((entry) => entry.qualityOverall >= 85).length,
      watch: quality.filter((entry) => entry.qualityOverall < 70).length,
    },
    recommendations,
    caveats: [
      "Only measured imports and official responses are used. Missing metrics are absent, not zero.",
      "No result is simulated, extrapolated or presented as predictive accuracy.",
      dataState === "sufficient-data"
        ? "Every observation is a correlation from a small observational sample."
        : "The sample is not sufficient for a performance conclusion.",
    ],
    publishingEnabled: false,
    schedulingEnabled: false,
  };
}

export function recordExperimentOutcome({
  experiment,
  learning,
  outcomeRecords = [],
  now = new Date(),
} = {}) {
  if (!experiment) return { status: 400, error: "An experiment is required." };
  if (outcomeRecords.length === 0) {
    return {
      status: 409,
      error: "No measured outcome exists for this experiment yet. Outcome evidence must come from an analytics import.",
    };
  }

  const metric = experiment.intendedMetric ?? "views";
  const values = outcomeRecords
    .map((record) => record.metrics?.[metric])
    .filter((value) => Number.isFinite(value));
  const observed = mean(values);

  if (observed === null) {
    return { status: 409, error: `The supplied records have no measured ${metric} value.` };
  }

  return {
    status: 200,
    experiment: {
      ...experiment,
      status: "completed",
      outcome: {
        at: now.toISOString(),
        metric,
        mean: round(observed, 2),
        sampleSize: values.length,
        result: values.length >= MIN_SAMPLE ? "reported" : "inconclusive-low-sample",
        conclusion:
          values.length >= MIN_SAMPLE
            ? "A measured result is recorded. It supports or challenges the recommendation only within this sample; causation is not established."
            : "The sample is too small for a conclusion.",
        learningDataState: learning?.dataState ?? null,
      },
    },
  };
}

export { MIN_SAMPLE, MATERIAL_DIFFERENCE, DAY_MS };
