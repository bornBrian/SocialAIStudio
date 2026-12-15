/**
 * Free-quota governor.
 *
 * Policy: at 90 % of any free allowance the runner stops new production. It
 * does not delete queued work and it never upgrades a plan. Nothing here can
 * create a charge, because no plan in this design has a payment method.
 */

export const UNKNOWN_ACTIONS_REASON =
  "GitHub Actions monthly usage is unknown. Autonomous production is paused until usage can be measured. Manual dry-runs are permitted; scheduled execution is not yet safe.";

export const DEFAULTS = Object.freeze({
  stopRatio: 0.9,
  actionsIncludedMinutes: 2000,
  kvLimitBytes: 1024 * 1024 * 1024,
  kvDailyWrites: 1000,
  mediaBytesPerRun: 12 * 1024 * 1024,
});

function ratio(used, limit) {
  if (!Number.isFinite(limit) || limit <= 0) return 1;
  return Math.max(0, used) / limit;
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}

function resolveStopRatio(value) {
  const requested = Number(value);
  // A ratio of 1 or more would disable the guard, so it is not accepted.
  return Number.isFinite(requested) && requested > 0 && requested < 1 ? requested : DEFAULTS.stopRatio;
}

export function evaluateQuota(input = {}, options = {}) {
  const stopRatio = resolveStopRatio(options.stopRatio);
  const actionsLimit = Number(input.actions?.includedMinutes) || DEFAULTS.actionsIncludedMinutes;
  const rawActionsUsed = input.actions?.usedMinutes;
  const actionsKnown =
    rawActionsUsed !== null &&
    rawActionsUsed !== undefined &&
    rawActionsUsed !== "" &&
    Number.isFinite(Number(rawActionsUsed)) &&
    Number(rawActionsUsed) >= 0;
  const actionsUsed = actionsKnown ? Number(rawActionsUsed) : null;
  const kvLimit = Number(input.kv?.limitBytes) || DEFAULTS.kvLimitBytes;
  const kvUsed = Number(input.kv?.usedBytes) || 0;
  const writesLimit = Number(input.kv?.writesLimit) || DEFAULTS.kvDailyWrites;
  const writesUsed = Number(input.kv?.writesUsed) || 0;

  const actionsRatio = actionsKnown ? ratio(actionsUsed, actionsLimit) : null;
  const kvRatio = ratio(kvUsed, kvLimit);
  const writesRatio = ratio(writesUsed, writesLimit);

  const reasons = [];
  if (!actionsKnown) {
    reasons.push(UNKNOWN_ACTIONS_REASON);
  } else if (actionsRatio >= stopRatio) {
    reasons.push(`GitHub Actions minutes at ${pct(actionsRatio)} of the included allowance.`);
  }
  if (kvRatio >= stopRatio) {
    reasons.push(`Cloudflare KV storage at ${pct(kvRatio)} of the 1 GiB free budget.`);
  }
  if (writesRatio >= stopRatio) {
    reasons.push(`Cloudflare KV writes at ${pct(writesRatio)} of the 1 000 per day free budget.`);
  }
  if (input.actions?.paymentMethodPresent === true) {
    reasons.push("A payment method is attached to the account. This run refuses to start expensive work.");
  }

  return {
    allowProduction: reasons.length === 0,
    status: reasons.length === 0 ? "ok" : "paused_quota",
    reasons,
    unknownActionsUsage: !actionsKnown,
    usage: {
      actionsMinutes: { used: actionsUsed, known: actionsKnown, limit: actionsLimit, ratio: actionsRatio },
      kvStorage: { usedBytes: kvUsed, limitBytes: kvLimit, ratio: kvRatio },
      kvWrites: { used: writesUsed, limit: writesLimit, ratio: writesRatio },
    },
    policy: {
      stopRatio,
      upgradeAllowed: false,
      queuePreserved: true,
      note: "Work stays queued. No plan is upgraded and no charge can start.",
    },
  };
}

/**
 * Cheap pre-flight: does the remaining Actions allowance cover the estimated
 * cost of this run? Prevents a run that would be cut off mid-render.
 */
export function canAffordRun(estimatedMinutes, input = {}, options = {}) {
  const actionsLimit = Number(input.actions?.includedMinutes) || DEFAULTS.actionsIncludedMinutes;
  const rawActionsUsed = input.actions?.usedMinutes;
  const actionsKnown =
    rawActionsUsed !== null &&
    rawActionsUsed !== undefined &&
    rawActionsUsed !== "" &&
    Number.isFinite(Number(rawActionsUsed)) &&
    Number(rawActionsUsed) >= 0;
  const stopRatio = resolveStopRatio(options.stopRatio);
  const estimate = Number(estimatedMinutes) || 0;

  if (!actionsKnown) {
    return {
      allowed: false,
      usageKnown: false,
      remainingMinutes: null,
      estimateMinutes: estimate,
      reason: UNKNOWN_ACTIONS_REASON,
    };
  }

  const actionsUsed = Number(rawActionsUsed);
  const budgetStop = actionsLimit * stopRatio;
  const remaining = Math.max(0, budgetStop - actionsUsed);

  return {
    allowed: estimate <= remaining,
    usageKnown: true,
    remainingMinutes: Math.round(remaining * 10) / 10,
    estimateMinutes: estimate,
    reason: estimate <= remaining
      ? null
      : `A run needs about ${estimate} minutes but only ${Math.round(remaining)} minutes remain before the ${pct(stopRatio)} stop line.`,
  };
}

/** Reads the current Actions usage for the repository. Read-only. */
export function createQuotaProbe({ repository, token, fetchImpl = globalThis.fetch, includedMinutes = DEFAULTS.actionsIncludedMinutes } = {}) {
  return {
    async read() {
      if (!repository || !token) {
        return { ok: false, reason: "GITHUB_TOKEN or GITHUB_REPOSITORY is missing." };
      }

      const response = await fetchImpl(`https://api.github.com/repos/${repository}/actions/runs?per_page=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "studio-remote-batch",
        },
      });

      if (!response.ok) {
        return { ok: false, reason: `GitHub API returned ${response.status}.`, status: response.status };
      }

      const payload = await response.json().catch(() => null);
      const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
      const latest = runs[0] ?? null;

      return {
        ok: true,
        includedMinutes,
        latestRun: latest
          ? { id: latest.id, status: latest.status, conclusion: latest.conclusion, createdAt: latest.created_at }
          : null,
        usageAvailable: false,
        usageReason:
          "The repository Actions API exposes run metadata only. Account-wide monthly minutes need the account billing endpoint and a token with wider scope. This run-fixed token cannot measure them reliably.",
        note: "The free minute balance is shown in the account billing page. This probe reads run metadata only and never supplies a usage number.",
      };
    },
  };
}
