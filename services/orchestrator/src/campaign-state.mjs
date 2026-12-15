/**
 * Campaign status model (Phase 7.1).
 *
 * The state machine is deliberately linear and fail-closed:
 * research -> concepts -> planned -> production -> quality_review -> approval_required
 *
 * Publishing and scheduling are never enabled by a transition. The final state
 * means "a human must approve", not "approved".
 */

export const CAMPAIGN_STATES = Object.freeze([
  "research",
  "concepts",
  "planned",
  "production",
  "quality_review",
  "approval_required",
]);

const NEXT_STATE = Object.freeze({
  research: "concepts",
  concepts: "planned",
  planned: "production",
  production: "quality_review",
  quality_review: "approval_required",
  approval_required: null,
});

export class CampaignStateError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CampaignStateError";
    this.details = details;
  }
}

export function createCampaignStatus({ campaignId, now = new Date() } = {}) {
  if (!campaignId) throw new CampaignStateError("Campaign status needs a campaignId.");
  return {
    schemaVersion: 1,
    campaignId,
    current: "research",
    updatedAt: now.toISOString(),
    history: [
      {
        state: "research",
        at: now.toISOString(),
        automation: "complete",
        reason: "campaign started; permitted public research is the first automated step",
      },
    ],
    publishingEnabled: false,
    schedulingEnabled: false,
    approvalRequired: true,
    approvals: [],
    humanSteps: [
      { step: "creative/rights review", state: "approval_required", status: "pending" },
      { step: "publish/schedule", state: "approval_required", status: "blocked", reason: "publishing and scheduling are disabled" },
    ],
    blockedSteps: [
      { step: "publishing", status: "blocked", reason: "publishing is disabled by policy" },
      { step: "scheduling", status: "blocked", reason: "scheduling is disabled by policy" },
    ],
  };
}

export function transitionCampaignStatus({
  status,
  next,
  now = new Date(),
  reason = null,
  actor = "automation",
  details = null,
}) {
  if (!status?.current) throw new CampaignStateError("A current campaign status is required.");
  const expected = NEXT_STATE[status.current];

  if (!expected) {
    throw new CampaignStateError(`Campaign is already terminal at ${status.current}.`, {
      current: status.current,
    });
  }

  if (next !== expected) {
    throw new CampaignStateError(
      `Invalid campaign transition ${status.current} -> ${next}; expected ${expected}.`,
      { current: status.current, expected, requested: next },
    );
  }

  return {
    ...status,
    current: next,
    updatedAt: now.toISOString(),
    history: [
      ...(status.history ?? []),
      {
        state: next,
        at: now.toISOString(),
        actor,
        automation: actor === "automation" ? "complete" : "human-required",
        reason: reason ?? `advanced to ${next}`,
        ...(details ? { details } : {}),
      },
    ],
    publishingEnabled: false,
    schedulingEnabled: false,
    approvalRequired: true,
    blockedSteps: status.blockedSteps ?? [
      { step: "publishing", status: "blocked", reason: "publishing is disabled by policy" },
      { step: "scheduling", status: "blocked", reason: "scheduling is disabled by policy" },
    ],
  };
}

export function campaignStatusSummary(status) {
  if (!status?.current) return null;
  return {
    current: status.current,
    updatedAt: status.updatedAt,
    publishingEnabled: false,
    schedulingEnabled: false,
    approvalRequired: true,
    automationComplete: status.history
      ?.filter((entry) => entry.actor === "automation")
      .map((entry) => entry.state) ?? [],
    humanSteps: status.humanSteps ?? [],
    blockedSteps: status.blockedSteps ?? [],
  };
}
