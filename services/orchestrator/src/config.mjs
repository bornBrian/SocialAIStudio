/**
 * Phase 5.2 execution limits.
 *
 * Every limit here is a safety rail, not a performance target. A stage that
 * exceeds its timeout is terminated and the campaign fails; the previous
 * package is never replaced by a timed-out run.
 */

export const DEFAULT_STAGE_TIMEOUTS = Object.freeze({
  mediaAcquisitionMs: 300_000,
  mediaCatalogueMs: 180_000,
  mediaQualityMs: 900_000,
  motionAnalysisMs: 900_000,
  mediaSelectionMs: 180_000,
  mediaSyncMs: 180_000,
  faceZonesMs: 120_000,
  renderMs: 900_000,
  ffprobeMs: 60_000,
});

/** How long a terminated child gets before it is force-killed. */
export const TERMINATION_GRACE_MS = 5_000;

/** A reused `--skip-media` selection older than this is rejected. */
export const SELECTION_MAX_AGE_MS = 7 * 86_400_000;

/** Orphaned staging/backup directories older than this are recovered. */
export const STAGING_ORPHAN_MAX_AGE_MS = 24 * 3_600_000;

/** How often a lock owner refreshes the lock file's heartbeat (mtime). */
export const LOCK_HEARTBEAT_INTERVAL_MS = 10_000;

/** Allowed clock difference when comparing recorded and OS process start times. */
export const LOCK_IDENTITY_TOLERANCE_MS = 2_000;

/** Grace period for a just-created, not-yet-written lock file. */
export const LOCK_EMPTY_GRACE_MS = 5_000;

const ENV_TIMEOUTS = Object.freeze({
  mediaAcquisitionMs: "CAMPAIGN_MEDIA_ACQUISITION_TIMEOUT_MS",
  mediaCatalogueMs: "CAMPAIGN_MEDIA_CATALOGUE_TIMEOUT_MS",
  mediaQualityMs: "CAMPAIGN_MEDIA_QUALITY_TIMEOUT_MS",
  motionAnalysisMs: "CAMPAIGN_MOTION_ANALYSIS_TIMEOUT_MS",
  mediaSelectionMs: "CAMPAIGN_MEDIA_SELECTION_TIMEOUT_MS",
  mediaSyncMs: "CAMPAIGN_MEDIA_SYNC_TIMEOUT_MS",
  faceZonesMs: "CAMPAIGN_FACE_ZONE_TIMEOUT_MS",
  renderMs: "CAMPAIGN_RENDER_TIMEOUT_MS",
  ffprobeMs: "CAMPAIGN_FFPROBE_TIMEOUT_MS",
});

function positiveInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

/**
 * Resolves per-stage timeouts from defaults, environment variables and
 * explicit options (highest precedence). Zero/negative/invalid values fall
 * through rather than disabling a timeout.
 */
export function resolveStageTimeouts({
  overrides = {},
  env = process.env,
} = {}) {
  const resolved = { ...DEFAULT_STAGE_TIMEOUTS };

  for (const [key, envName] of Object.entries(ENV_TIMEOUTS)) {
    const fromEnv = positiveInteger(env?.[envName]);
    if (fromEnv !== null) resolved[key] = fromEnv;
  }

  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!(key in DEFAULT_STAGE_TIMEOUTS)) continue;
    const explicit = positiveInteger(value);
    if (explicit !== null) resolved[key] = explicit;
  }

  return resolved;
}
