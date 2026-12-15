/**
 * Campaign manifest and approval state.
 *
 * The manifest is the audit record that ties one brief to one package. It
 * names inputs, research status, the selected concept and rejected
 * alternatives, the script, media provenance, rendered files and the approval
 * decision.
 *
 * Publishing approval is computed by the existing fail-closed publishing gate.
 * This phase supplies no human approval and never flips a gate, so the package
 * is always blocked.
 */

import {
  GATE_IDS,
  assetKeyFor,
  evaluatePublishing,
} from "../../content-engine/src/publishing-gate.mjs";
import { attributionMarkdown } from "../../../apps/renderer/src/lib/attribution.mjs";

const LIMITATIONS = Object.freeze([
  "Autonomous acquisition runs only when --acquire is passed; otherwise the package renders footage already in the catalogue.",
  "Research uses keyless public headline feeds only; no platform analytics or search-volume API is queried.",
  "Concept scoring signals are documented heuristics over headline volume/recency and real eligible-clip counts.",
  "Creative copy is deterministic template composition, not generative AI output; no AI model is called anywhere in this phase.",
  "Real music is used only when a verified catalogue track matches the format and destination; otherwise the clearly labelled synthetic bed is the fallback.",
  "No voiceover is generated; a real or synthetic music bed may be present.",
  "One 9:16 master is rendered for the primary platform; every requested platform gets its own copy, but no platform-specific re-render or crop is produced.",
  "The campaign window is recorded for planning only; no posting dates are scheduled and no platform API is contacted.",
  "Publishing and scheduling are disabled for every campaign package.",
  "Trend observations are public-headline evidence or explicitly labelled editorial suggestions; platform trend APIs are unavailable and are not scraped.",
  "Visual similarity is a metadata-based composition proxy, not computer vision or image understanding.",
]);

/**
 * Evaluates every selected asset against the publishing gate. Technical
 * quality can reflect the real inspection result; all other gates stay closed
 * because this phase cannot grant rights, release, trademark, brand, platform
 * or human approval.
 */
export function buildApproval({
  campaignBrand,
  catalogueAssets = [],
  selection,
  platform,
  now = new Date(),
}) {
  const assets = Array.isArray(selection?.assets) ? selection.assets : [];
  const catalogueByFilename = new Map(
    (catalogueAssets ?? []).map((asset) => [asset.filename, asset]),
  );

  const evaluations = assets.map((selected) => {
    const record = catalogueByFilename.get(selected.filename) ?? selected;
    const technicalPassed = record.technicalQualityStatus === "technical-check-passed";

    const decision = evaluatePublishing({
      gates: { technicalQuality: technicalPassed },
      asset: record,
      brand: campaignBrand,
      platform,
      approval: null,
      now,
    });

    return {
      filename: selected.filename,
      assetKey: assetKeyFor(record),
      technicalQualityVerified: technicalPassed,
      publishable: decision.publishable,
      openGates: decision.openGates,
      blockers: decision.blockers,
    };
  });

  const noSelectedAssets = evaluations.length === 0;
  const selectionBlocker = noSelectedAssets
    ? {
        gate: "selection",
        reason:
          "No selected assets were evaluated. A package without media cannot be approved or published.",
      }
    : null;

  const openGates = [
    ...new Set([
      ...evaluations.flatMap((entry) => entry.openGates),
      ...(noSelectedAssets ? ["selection"] : []),
    ]),
  ];
  const seen = new Set();
  const blockers = [];

  for (const blocker of [
    ...(selectionBlocker ? [selectionBlocker] : []),
    ...evaluations.flatMap((entry) => entry.blockers),
  ]) {
    const key = `${blocker.gate}:${blocker.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    blockers.push(blocker);
  }

  return {
    evaluatedAt: now.toISOString(),
    policy:
      "Fail-closed. A campaign package is a review artifact; publishing requires separate, explicit human approval.",
    publishingEnabled: false,
    schedulingEnabled: false,
    publishingApproved: false,
    publishable: !noSelectedAssets && evaluations.every((entry) => entry.publishable),
    platform,
    gateCount: GATE_IDS.length,
    noSelectedAssets,
    openGates,
    blockers,
    assets: evaluations,
    note: noSelectedAssets
      ? "No selected assets were available, so an explicit selection blocker was recorded."
      : "No approval record was supplied. Asset rights are 'not-reviewed' by the selector, and the " +
        "campaign brand profile keeps publishing.approved: false.",
  };
}

export function buildCampaignManifest({
  brief,
  research,
  conceptPlan,
  script,
  platformCopy,
  media,
  render,
  approval,
  creative = null,
  trendIntelligence = null,
  campaignStatus = null,
  campaignHistory = null,
  historyRecord = null,
  generatedAt,
  runId,
  options,
  execution = null,
}) {
  const selected = conceptPlan.selection.selected;

  const packageFiles = {
    manifest: "campaign-manifest.json",
    brief: "brief.json",
    research: "research.json",
    mediaAvailability: "media-availability.json",
    concepts: "concepts.json",
    script: "script.json",
    platformCopy: "platform-copy.json",
    mediaSelection: "media-selection.json",
    campaignBrand: "brand/campaign-brand.json",
    approval: "approval.json",
    campaignStatus: "campaign-status.json",
    trendIntelligence: "trend-intelligence.json",
    campaignHistoryRecord: "campaign-history-record.json",
    summary: "summary.md",
  };

  if (media.logWritten) packageFiles.mediaLog = "logs/media.log";
  if (media.acquisition) packageFiles.acquisition = "acquisition.json";

  if (creative?.plan) {
    packageFiles.creativePlan = "creative-plan.json";
    packageFiles.creativeMedia = "creative-media.json";
    packageFiles.creativeAudioProvenance = "audio/creative-audio-provenance.json";
    for (const [index, entry] of (creative.audio?.reviewFiles ?? []).entries()) {
      packageFiles[`creativeAudioReview${index + 1}`] = entry.packagePath;
    }
    if (creative.quality) packageFiles.creativeQuality = "creative-quality.json";
  }

  if (render) {
    if (render.videoName) packageFiles.renderVideo = `render/${render.videoName}`;
    else if (render.videoFile) packageFiles.renderVideo = render.videoFile;
    if (render.provenanceName) packageFiles.renderProvenance = `render/${render.provenanceName}`;
    else if (render.provenanceFile) packageFiles.renderProvenance = render.provenanceFile;
    packageFiles.renderLog = "logs/render.log";
  }

  return {
    schemaVersion: 1,
    kind: "social-ai-studio/campaign-manifest",
    campaignId: brief.campaignId,
    generatedAt,
    runId,
    generation: {
      mode: "deterministic-orchestration",
      aiUsed: false,
      aiNote:
        "No paid or hosted AI model is used. Concept templates, scoring, script composition and copy are deterministic; " +
        "research uses public headline feeds only.",
      generator: "services/orchestrator",
    },
    reproducibility: {
      briefHash: brief.briefHash,
      conceptId: selected.id,
      inputs: {
        brief: options.briefPath ?? null,
        researchReusedFrom: options.researchFile ?? null,
        offline: Boolean(options.offline),
      },
      sameInputsNote:
        "The same brief, date and research inputs produce the same campaign id, concept and script. " +
        "Rendered file names include a timestamp.",
    },
    brief,
    research: {
      status: research.status,
      statusLabel: research.statusLabel,
      reused: research.reused,
      query: research.query,
      sources: research.sources,
      collectedAt: research.collectedAt,
      newestPublishedAt: research.newestPublishedAt,
      newestAgeDays: research.newestAgeDays,
      signals: research.signals,
      caveats: research.caveats,
      itemCount: research.itemCount,
      sourceReferences: research.items.map((item) => ({
        title: item.title,
        url: item.url,
        source: item.source,
        publishedAt: item.publishedAt,
      })),
    },
    trendIntelligence: trendIntelligence
      ? {
          file: "trend-intelligence.json",
          researchStatus: trendIntelligence.research.status,
          verifiedCount: trendIntelligence.verifiedTrends.length,
          emergingCount: trendIntelligence.emergingSignals.length,
          staleCount: trendIntelligence.staleSignals.length,
          editorialCount: trendIntelligence.editorialSuggestions.length,
          repeatedTopicCount: trendIntelligence.repeatedTopics.length,
          decliningCount: trendIntelligence.decliningOpportunities.length,
          platformObservations: trendIntelligence.platformObservations,
          confidencePolicy: trendIntelligence.confidencePolicy,
          verifiedTrends: trendIntelligence.verifiedTrends.map((entry) => ({
            topic: entry.topic,
            evidenceCount: entry.evidenceCount,
            sources: entry.sources,
            newestAgeDays: entry.newestAgeDays,
            direction: entry.direction,
          })),
          emergingSignals: trendIntelligence.emergingSignals.map((entry) => ({
            topic: entry.topic,
            evidenceCount: entry.evidenceCount,
            newestAgeDays: entry.newestAgeDays,
          })),
          editorialSuggestions: trendIntelligence.editorialSuggestions.map((entry) => entry.topic),
        }
      : null,
    campaignStatus,
    campaignHistory,
    historyRecord,
    concepts: {
      generationMode: conceptPlan.generationMode,
      aiUsed: conceptPlan.aiUsed,
      note: conceptPlan.note,
      selectedId: selected.id,
      selected,
      selectionReasons: conceptPlan.selection.reasons,
      alternatives: conceptPlan.selection.alternatives,
      ranking: conceptPlan.selection.ranking,
      candidateCount: conceptPlan.candidates.length,
    },
    script,
    platformCopy,
    media: {
      availability: media.availability,
      selection: media.selection,
      attribution: media.attribution ?? null,
      acquisition: media.acquisition ?? null,
      mediaStages: media.stages ?? [],
      clipUsage: {
        selected: media.selection.assets.length,
        usedInScenes: script.scenes.length,
        note: script.footageUsage.note,
      },
    },
    render,
    approval,
    creative: creative?.plan
      ? {
          format: creative.plan.format,
          plan: creative.plan,
          casting: creative.media?.casting ?? [],
          diversity: creative.media?.diversity ?? null,
          freshness: creative.plan.freshness ?? null,
          audio: creative.audio
            ? {
                provenance: creative.audio.provenance ?? null,
                bedVariation: creative.audio.bedVariation ?? null,
                reviewFiles: creative.audio.reviewFiles ?? [],
                mode: creative.audio.provenance?.mode ?? null,
              }
            : null,
          music: creative.music ?? creative.plan.music?.provenance ?? null,
          quality: creative.quality ?? null,
        }
      : null,
    execution,
    limitations: LIMITATIONS,
    packageFiles,
  };
}

function bool(value) {
  return value ? "yes" : "no";
}

/** Human-readable package summary generated from the manifest. */
export function renderSummary(manifest) {
  const { brief, concepts, script, media, render, approval, research } = manifest;
  const selected = concepts.selected;
  const lines = [
    `# Campaign package: ${brief.campaignId}`,
    "",
    `Generated: ${manifest.generatedAt}`,
    `Run id: ${manifest.runId}`,
    "",
    "## Brief",
    "",
    `- Brand: ${brief.brandName} (${brief.brand})`,
    `- Product / topic: ${brief.productOrTopic}`,
    `- Objective: ${brief.objective}`,
    `- Audience: ${brief.audience}`,
    `- Platforms: ${brief.platforms.join(", ")}`,
    `- Campaign window: ${brief.campaignWindow.startDate} → ${brief.campaignWindow.endDate} (${brief.durationDays} days)`,
    `- Category: ${brief.category}`,
    "",
    "## Research",
    "",
    `- Status: ${research.statusLabel}${research.reused ? " (reused saved research)" : ""}`,
    `- Query: ${research.query}`,
    `- Items: ${research.itemCount}; newest: ${research.newestPublishedAt ?? "none"}`,
    "",
    ...(manifest.trendIntelligence
      ? [
          "## Trend intelligence",
          "",
          `- Verified: ${manifest.trendIntelligence.verifiedCount}; emerging: ${manifest.trendIntelligence.emergingCount}; stale: ${manifest.trendIntelligence.staleCount}; editorial: ${manifest.trendIntelligence.editorialCount}`,
          `- Repeated topics: ${manifest.trendIntelligence.repeatedTopicCount}; declining: ${manifest.trendIntelligence.decliningCount}`,
          ...manifest.trendIntelligence.verifiedTrends.map(
            (entry) => `- Verified: ${entry.topic} (${entry.evidenceCount} item(s), newest ${entry.newestAgeDays}d, ${entry.direction})`,
          ),
          ...manifest.trendIntelligence.emergingSignals.map(
            (entry) => `- Emerging: ${entry.topic} (${entry.evidenceCount} item(s), newest ${entry.newestAgeDays}d)`,
          ),
          ...manifest.trendIntelligence.platformObservations.map(
            (entry) => `- Platform ${entry.platform}: ${entry.status} — ${entry.reason}`,
          ),
          "",
        ]
      : []),
    ...research.sources.map(
      (source) => `- ${source.label}: ${source.status} (${source.itemCount} items)${source.error ? ` — ${source.error}` : ""}`,
    ),
    "",
    "Signals are deterministic heuristics over public headline metadata, not analytics.",
    "",
    "## Selected concept",
    "",
    `- Id: ${selected.id}`,
    `- Score: ${selected.evaluation.score}/100 (${selected.evaluation.grade})`,
    `- Structure: ${selected.structureLabel}`,
    `- Hook (${selected.hook.type}): ${selected.hook.text}`,
    `- Platform / duration: ${selected.platform} / ${selected.durationSeconds}s`,
    "",
    "Why this concept:",
    "",
    ...concepts.selectionReasons.map((reason) => `- ${reason}`),
    "",
    `Alternatives rejected: ${concepts.alternatives.length}`,
    "",
    ...concepts.alternatives.map(
      (alternative) =>
        `- ${alternative.id} — ${alternative.score}/100, ${alternative.rejectionReason}`,
    ),
    "",
    "## Script and scenes",
    "",
    "| # | Purpose | Seconds | Eyebrow | Headline |",
    "| - | ------- | ------- | ------- | -------- |",
    ...script.scenes.map(
      (scene) =>
        `| ${scene.order} | ${scene.purpose} | ${scene.durationSeconds} | ${scene.eyebrow} | ${scene.headline} |`,
    ),
    "",
    `End card: ${script.endCard.title} — ${script.endCard.cta} (${script.endCard.durationSeconds}s)`,
    `Total duration: ${script.totalDurationSeconds}s`,
    "",
    "## Platform copy",
    "",
    ...Object.values(manifest.platformCopy.platforms).map(
      (copy) =>
        `### ${copy.platform}\n\n\`\`\`\n${copy.caption}\n\`\`\`\n\n${copy.characterCount}/${copy.captionLimit} characters\n`,
    ),
    "## Media",
    "",
    `- Eligible clips at selection: ${media.selection.eligibleCount ?? "unknown"}`,
    `- Selected: ${media.selection.assets.length}; used in scenes: ${manifest.media.clipUsage.usedInScenes}`,
    "",
    ...media.selection.assets.map(
      (asset) =>
        `- ${asset.filename} — ${asset.creator ?? "unknown creator"}, ${asset.licenseSource ?? "licence unknown"}, ${asset.sourceUrl ?? "no source URL"}`,
    ),
    "",
    `Provenance exclusions: ${media.selection.provenanceExclusions.length}`,
    "",
    ...attributionMarkdown(media.attribution),
    ...(manifest.creative
      ? [
          "## Creative plan",
          "",
          `- Format: ${manifest.creative.format.label} (${manifest.creative.format.score}/100)`,
          `- Pacing: ${manifest.creative.format.pacing}; voice: ${manifest.creative.format.voice}`,
          `- Creator diversity: ${manifest.creative.diversity?.uniqueCreators ?? "?"} unique creator(s), score ${manifest.creative.diversity?.score ?? "?"}`,
          `- Freshness: ${manifest.creative.freshness?.unseenClips ?? "?"}/${manifest.creative.freshness?.selectedClips ?? "?"} unseen, cooldown ${manifest.creative.freshness?.policy?.cooldownDays ?? "?"}d, reuse ${manifest.creative.freshness?.reuseClassification ?? "not-evaluated"}`,
          "",
          "### Casting",
          "",
          "| Scene | Purpose | Clip | Creator | Score |",
          "| ----- | ------- | ---- | ------- | ----- |",
          ...manifest.creative.casting.map(
            (entry) => `| ${entry.scene} | ${entry.purpose} | ${entry.filename} | ${entry.creator} | ${entry.score} |`,
          ),
          "",
          "### Typography",
          "",
          ...manifest.creative.plan.typography.scenes.map(
            (profile) =>
              `- Scene ${profile.scene}: ${profile.id} — ${profile.verticalAnchor}, ${profile.headlineSize}px, emphasis “${profile.emphasis ?? "none"}”, ${profile.animation.entrance}`,
          ),
          "",
          "### Audio",
          "",
          `- Mood: ${manifest.creative.plan.audio.musicMood}`,
          `- Cues: ${manifest.creative.plan.audio.cues.map((cue) => `${cue.type}@${cue.at}s`).join(", ")}`,
          `- Bed variation: ${manifest.creative.plan.audio.bedVariation ?? "warm"}`,
          `- Music mode: ${manifest.creative.music?.mode ?? manifest.creative.plan.music?.mode ?? "synthesized"}`,
          ...(manifest.creative.music?.mode === "real"
            ? [
                `- Track: ${manifest.creative.music.title} — ${manifest.creative.music.artist} (${manifest.creative.music.source})`,
                `- Licence: ${manifest.creative.music.license?.name} — ${manifest.creative.music.license?.url}`,
                `- Rights: ${manifest.creative.music.rightsStatus}; destinations ${(manifest.creative.music.allowedDestinations ?? []).join(", ") || "none"}`,
                `- Selection: ${manifest.creative.music.selectionScore ?? "?"}/100 — ${(manifest.creative.music.selectionReasons ?? []).join("; ")}`,
                `- Beat-aware editing: ${manifest.creative.music.mix?.beatAwareEditing ? "enabled" : "disabled"} — ${manifest.creative.music.mix?.beatAwareReason ?? "no beat grid"}`,
              ]
            : [`- Music reason: ${manifest.creative.plan.music?.reasons?.join(" ") ?? "synthesized fallback"}`]),
          `- Voiceover: ${manifest.creative.plan.audio.voiceover.status} — ${manifest.creative.plan.audio.voiceover.reason}`,
          `- Provenance: audio/creative-audio-provenance.json`,
          `- Human listening files: ${(manifest.creative.audio?.reviewFiles ?? []).map((entry) => entry.packagePath).join(", ") || "none"}`,
          "",
          ...(manifest.creative.quality
            ? [
                "### Creative quality",
                "",
                `- Overall: ${manifest.creative.quality.overall}/100 (${manifest.creative.quality.grade})`,
                ...Object.entries(manifest.creative.quality.dimensions ?? manifest.creative.quality.scores).map(
                  ([key, value]) => `- ${key}: ${value.score}/100 — ${value.reason}`,
                ),
                `- Audio breakdown: real ${manifest.creative.quality.audioBreakdown?.realMusic?.score ?? "?"}, synth ${manifest.creative.quality.audioBreakdown?.synthesizedMusic?.score ?? "?"}, SFX ${manifest.creative.quality.audioBreakdown?.soundEffects?.score ?? "?"}, mix ${manifest.creative.quality.audioBreakdown?.mix?.score ?? "?"}, rights ${manifest.creative.quality.audioBreakdown?.musicRights?.score ?? "?"}`,
                `- Human audio listening: ${manifest.creative.quality.humanListeningReview?.status ?? "pending"}`,
                ...Object.entries(manifest.creative.quality.scores ?? {}).map(
                  ([key, value]) => `  - ${key}: ${value.score}/100 — ${value.reason}`,
                ),
                `- Weaknesses: ${manifest.creative.quality.weaknesses.length === 0 ? "none" : ""}`,
                ...manifest.creative.quality.weaknesses.map((weakness) => `  - ${weakness}`),
                "",
              ]
            : []),
        ]
      : []),
    "## Render",
    "",
    render
      ? [
          `- File: ${render.videoFile ?? `render/${render.videoName}`}`,
          `- Provenance sidecar: ${render.provenanceFile ?? "not found"}`,
          render.properties
            ? `- Verified: ${render.properties.width}x${render.properties.height}, ${render.properties.frameRate} fps, ${render.properties.durationSeconds}s, ${render.properties.codec}/${render.properties.pixelFormat}`
            : "- Video properties: not probed",
          `- Render verification: ${render.verified ? "passed before promotion" : "NOT verified"}`,
        ].join("\n")
      : "- Render skipped for this run",
    "",
    "## Lifecycle",
    "",
    `- Current: ${manifest.campaignStatus?.current ?? "unknown"}`,
    `- Publishing enabled: ${bool(manifest.campaignStatus?.publishingEnabled)}`,
    `- Scheduling enabled: ${bool(manifest.campaignStatus?.schedulingEnabled)}`,
    `- Approval required: ${bool(manifest.campaignStatus?.approvalRequired)}`,
    "",
    "## Approval",
    "",
    `- Publishing enabled: ${bool(approval.publishingEnabled)}`,
    `- Scheduling enabled: ${bool(approval.schedulingEnabled)}`,
    `- Publishing approved: ${bool(approval.publishingApproved)}`,
    `- Publishable: ${bool(approval.publishable)}`,
    `- Open gates: ${approval.openGates.join(", ") || "none"}`,
    "",
    "Blockers:",
    "",
    ...approval.blockers.map((blocker) => `- ${blocker.gate}: ${blocker.reason}`),
    "",
    "## Limits",
    "",
    ...manifest.limitations.map((limitation) => `- ${limitation}`),
    "",
  ];

  return lines.join("\n");
}
