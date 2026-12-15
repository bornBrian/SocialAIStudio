import test from "node:test";
import assert from "node:assert/strict";

import { buildProposals, briefFromProposal, explainCreativePlan, filterNovelOpportunities } from "./proposals.mjs";

const clearskin = {
  id: "clearskin-ai",
  name: "ClearSkin AI",
  description: "Skin analysis app",
  defaultCategory: "skincare",
  defaultPlatform: "tiktok",
  voice: { tone: ["calm", "clinical", "reassuring"] },
  copy: { hashtags: ["#skincare"], disclaimer: "Preview only." },
  endCard: { cta: "Search: ClearSkin AI" },
};

const ritual = {
  id: "ritual-works",
  name: "Ritual Works",
  description: "Independent slow-routine studio",
  defaultCategory: "skincare",
  defaultPlatform: "reels",
  voice: { tone: ["quiet", "practical", "warm"] },
  copy: { hashtags: ["#slowliving"], disclaimer: "Preview only." },
  endCard: { cta: "Follow Ritual Works" },
};

function opportunity(topic, kind = "verified") {
  return {
    id: `opp-${topic}`,
    kind,
    topic,
    angle: `A measured look at ${topic}.`,
    evidence:
      kind === "editorial"
        ? []
        : [{ title: `${topic} headline`, url: "https://news.example/a", source: "Google News", ageDays: 1 }],
    relevance: 0.8,
    why: "Repeated recent public headlines.",
  };
}

const now = new Date("2026-12-14T12:00:00Z");

test("two brands produce independent and different strategies", () => {
  const a = buildProposals({
    brand: clearskin,
    brandId: clearskin.id,
    opportunities: [opportunity("skin barrier repair")],
    now,
  }).proposals[0];
  const b = buildProposals({
    brand: ritual,
    brandId: ritual.id,
    opportunities: [opportunity("evening routine reset")],
    now,
  }).proposals[0];

  assert.equal(a.brandId, "clearskin-ai");
  assert.equal(b.brandId, "ritual-works");
  assert.notEqual(a.objective, b.objective);
  assert.notEqual(a.format.id, b.format.id);
  assert.notEqual(a.platform, b.platform);
  assert.equal(a.campaignId, undefined);
  assert.equal(b.campaignId, undefined);
});

test("a proposal cannot pin a format that depends on run-time evidence", () => {
  const base = {
    id: "prop-conditional",
    topic: "barrier repair",
    objective: "awareness",
    audience: "first-time buyers",
    platform: "tiktok",
    format: { id: "trend-responsive" },
  };
  const brief = briefFromProposal({ proposal: base, brand: clearskin, campaignId: "clearskin-ai-test-01" });
  assert.equal(brief.creativeDirection.format, undefined);
  assert.equal(brief.creativeDirection.preferredFormat, "trend-responsive");
  assert.match(brief.creativeDirection.note, /at production time/);

  const pinned = briefFromProposal({
    proposal: { ...base, format: { id: "myth-vs-fact" } },
    brand: clearskin,
    campaignId: "clearskin-ai-test-02",
  });
  assert.equal(pinned.creativeDirection.format, "myth-vs-fact");
});

test("every proposal carries evidence, alternatives and decision kinds", () => {
  const proposal = buildProposals({
    brand: clearskin,
    brandId: clearskin.id,
    opportunities: [opportunity("skin barrier repair")],
    now,
  }).proposals[0];

  assert.ok(proposal.evidence.length > 0);
  assert.ok(proposal.formatAlternatives.length > 0);
  assert.ok(proposal.decisions.length >= 5);
  assert.equal(proposal.metricsAvailable, false);
  assert.equal(proposal.humanReviewRequired, true);
  assert.equal(proposal.publishingEnabled, false);
  assert.ok(
    Object.values(proposal.decisionKinds).every((kind) => kind !== "model-generated"),
    "deterministic rules must not be disguised as model reasoning",
  );
  for (const decision of proposal.decisions) {
    assert.ok(decision.reasons.length > 0, `${decision.id} needs a reason`);
  }
});

test("a repeated topic is not proposed again", () => {
  const first = buildProposals({
    brand: clearskin,
    brandId: clearskin.id,
    opportunities: [opportunity("skin barrier repair")],
    now,
  }).proposals[0];

  const second = buildProposals({
    brand: clearskin,
    brandId: clearskin.id,
    opportunities: [opportunity("skin barrier repair"), opportunity("winter hydration")],
    proposals: [first],
    now: new Date(now.getTime() + 86_400_000),
  });

  assert.equal(second.proposals.length, 1);
  assert.equal(second.proposals[0].topic, "winter hydration");
  assert.ok(second.skipped.some((entry) => entry.topic === "skin barrier repair"));
});

test("existing campaigns also block the same topic", () => {
  const result = filterNovelOpportunities({
    opportunities: [opportunity("skin barrier repair")],
    campaigns: [{ campaignId: "c1", brandId: clearskin.id, topic: "skin barrier repair", createdAt: now.toISOString() }],
    now,
  });
  assert.equal(result.available.length, 0);
  assert.equal(result.skipped.length, 1);
});

test("hook families rotate across proposals", () => {
  const first = buildProposals({
    brand: clearskin,
    brandId: clearskin.id,
    opportunities: [opportunity("skin barrier repair"), opportunity("winter hydration")],
    now,
  }).proposals;
  assert.equal(first.length, 2);
  assert.notEqual(first[0].hookFamily, first[1].hookFamily);
});

test("creative plan explanation is marked deterministic and includes alternatives", () => {
  const decisions = explainCreativePlan({
    plan: {
      aiUsed: false,
      generationMode: "deterministic-creative-plan",
      format: { id: "myth-vs-fact", reasons: ["Supports awareness."] },
      formatAlternatives: [{ id: "cinematic-story", rejectionReason: "Lower score." }],
      storyArc: { structure: "claim → correction", variantId: "v1", beats: [{ purpose: "hook", headline: "Test" }] },
      hook: { text: "Test", typographyProfile: "myth-label" },
      footageRequirements: [{ purpose: "hook", motion: "meaningful" }],
      music: { mode: "synthesized", reasons: ["No eligible track."] },
      campaign: { platform: "tiktok", aspect: "9:16" },
    },
    brief: { brand: "clearskin-ai", productOrTopic: "skin barrier" },
    campaignId: "c1",
    now,
  });

  assert.ok(decisions.length >= 6);
  assert.ok(decisions.every((decision) => decision.decisionKind !== "model-generated"));
  for (const id of ["format", "structure", "hook", "footage", "music"]) {
    assert.equal(decisions.find((decision) => decision.id === id).decisionKind, "deterministic");
  }
  const format = decisions.find((decision) => decision.id === "format");
  assert.equal(format.alternatives[0].id, "cinematic-story");
});
