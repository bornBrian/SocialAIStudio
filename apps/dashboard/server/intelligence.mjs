/**
 * Dashboard wiring for the Phase 7.9 intelligence layer.
 *
 * The service owns per-brand local storage and reuses the existing production
 * queue and campaign store. It never calls a paid service and never enables
 * publishing or scheduling.
 */

import { createIntelligenceStore } from "../../../services/intelligence/src/workspace.mjs";
import { createCampaignRunner } from "../../../services/intelligence/src/runner.mjs";

export function createIntelligenceService({
  dataDir,
  brandStore,
  campaignStore,
  queue,
  analytics,
  now = () => new Date(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const store = createIntelligenceStore({ dataDir, now });
  const runner = createCampaignRunner({
    store,
    brandStore,
    campaignStore,
    queue,
    analytics,
    now,
  });

  return {
    store,
    runner,

    overview: () => runner.overview(),
    controls: () => runner.controls(),
    updateControls: (patch, options) => runner.updateControls(patch, options),
    workspace: (brandId) => runner.workspace(brandId),
    research: (brandId, options = {}) => runner.research(brandId, { ...options, fetchImpl }),
    propose: (brandId, options) => runner.propose(brandId, options),
    startRun: (payload) => runner.startRun(payload),
    sync: (options) => runner.sync(options),
    retryRun: (payload) => runner.retryRun(payload),
    decision: (payload) => runner.decision(payload),
    learning: (brandId) => runner.learning(brandId),
    acceptRecommendation: (payload) => runner.acceptRecommendation(payload),
    rejectRecommendation: (payload) => runner.rejectRecommendation(payload),
    recordExperimentOutcome: (payload) => runner.recordExperimentOutcome(payload),
  };
}
