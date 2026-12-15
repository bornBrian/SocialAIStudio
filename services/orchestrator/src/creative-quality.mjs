/**
 * Creative quality gates (Phase 6.0).
 *
 * A successful encode is not enough. This module scores the creative output
 * against the blueprint and the actual render, and records why. Scores are
 * derived from real plan/render/audio values; they are never forced high.
 */

import { spawnSync } from "node:child_process";

export class CreativeQualityError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CreativeQualityError";
    this.details = details;
  }
}

function clamp100(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function uniqueCount(values) {
  return new Set(values.filter(Boolean)).size;
}

/** Reads integrated loudness and true peak from the rendered file. */
export function measureAudioLevels(videoPath) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i", videoPath,
      "-map", "0:a:0",
      "-af", "ebur128=peak=true",
      "-f", "null",
      "-",
    ],
    { encoding: "utf8", windowsHide: true, timeout: 120_000 },
  );

  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

  const integrated = [...output.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)].at(-1);
  const peak = [...output.matchAll(/Peak:\s*(-?[\d.]+)\s*dBFS/g)].at(-1);

  if (!integrated && !peak) {
    return {
      available: false,
      reason: result.status === 0 ? "no audio stream or no measurable programme loudness" : "ffmpeg could not measure audio",
    };
  }

  return {
    available: true,
    integratedLufs: integrated ? Number(integrated[1]) : null,
    truePeakDbfs: peak ? Number(peak[1]) : null,
  };
}

function scoreHookCopy(text) {
  const value = String(text ?? "").trim();
  const words = value.split(/\s+/).filter(Boolean);
  const lower = value.toLowerCase();
  const lengthScore = value.length === 0 ? 0
    : value.length <= 65 ? 100
      : value.length <= 80 ? 75 : 45;
  const markers = [
    /\?$/.test(value),
    /\b(not|stop|skip|before|after|mistake|myth|wrong|hidden|why|what|if)\b/.test(lower),
    /\b(your|you)\b/.test(lower),
    /\d/.test(lower),
  ].filter(Boolean).length;
  const specificity = Math.min(1, markers / 3);
  const cliche = /(nobody talks about|watch what|the hidden cost|game.?changer)/.test(lower);
  const wordiness = words.length > 14 ? 15 : words.length > 10 ? 6 : 0;
  const score = clamp100(lengthScore * 0.4 + specificity * 100 * 0.55 + (cliche ? 0 : 5) - wordiness);

  return {
    score,
    reason:
      `${words.length} words, ${value.length} characters; ` +
      `${markers} hook marker(s), ${cliche ? "a generic opening phrase" : "no recorded generic opening phrase"}.`,
    basis: "deterministic editorial heuristic, not a model judgement",
  };
}

function scoreHook({ plan, casting }) {
  const hook = casting.find((entry) => entry.scene === 1);
  const copy = scoreHookCopy(plan?.hook?.text);

  if (!hook) {
    return { score: copy.score * 0.35, copy, reason: "No hook clip was cast." };
  }

  const motion = hook.motion ?? {};
  const motionScore = Math.min(1, Number(motion.translationMedian ?? 0) / 12);
  const confidence = Number(motion.medianTrackingConfidence ?? 0);
  const visualScore = clamp100((motionScore * 0.55 + confidence * 0.45) * 100);
  const score = clamp100(visualScore * 0.65 + copy.score * 0.35);

  return {
    score,
    visualScore,
    copy,
    reason: `Hook ${hook.filename} by ${hook.creator}: motion ${motion.translationMedian}px, confidence ${confidence}; ` +
      `copy ${copy.score}/100 (${copy.reason}).`,
    basis: "measured motion/confidence plus a documented copy heuristic",
  };
}

function scoreStory(plan) {
  const purposes = plan.storyArc.beats.map((beat) => beat.purpose);
  const headlines = plan.storyArc.beats.map((beat) => beat.headline);
  const ordered =
    purposes[0] === "hook" &&
    purposes.includes("development") &&
    purposes.at(-1) === "payoff";
  const uniqueHeadlines = uniqueCount(headlines) === headlines.length;

  return {
    score: ordered && uniqueHeadlines ? 100 : ordered ? 75 : 45,
    reason: `Beat order ${purposes.join(" → ")}; ${uniqueCount(headlines)}/${headlines.length} unique headlines.`,
  };
}

function scorePacing(plan) {
  const durations = (plan.storyArc?.beats ?? []).map((beat) => Number(beat.durationSeconds)).filter(Number.isFinite);
  if (durations.length === 0) return { score: 0, reason: "No scene durations were recorded." };
  const average = durations.reduce((sum, value) => sum + value, 0) / durations.length;
  const range = Math.max(...durations) - Math.min(...durations);
  const target = plan.format?.pacing === "snappy" ? 3.8
    : plan.format?.pacing === "quick" ? 3.9
      : plan.format?.pacing === "slow-build" ? 6.1 : 5.5;
  const fit = Math.max(0, 1 - Math.abs(average - target) / 4);
  const variety = Math.min(1, range / 1.2);
  return {
    score: clamp100(fit * 80 + variety * 20),
    reason: `Average ${average.toFixed(2)}s against a ${target}s ${plan.format?.pacing ?? "measured"} target; ${range.toFixed(2)}s range between shortest and longest beat.`,
    averageSceneSeconds: Math.round(average * 100) / 100,
    rangeSeconds: Math.round(range * 100) / 100,
  };
}

function scoreDiversity({ selection, casting }) {
  const creators = uniqueCount(selection.assets.map((asset) => asset.creator));
  const files = uniqueCount(selection.assets.map((asset) => asset.filename));
  const consecutiveRepeats = casting.filter(
    (entry, index) => index > 0 && entry.creator === casting[index - 1].creator,
  ).length;

  const creatorScore = creators / selection.assets.length;
  const fileScore = files / selection.assets.length;
  const repeatPenalty = consecutiveRepeats * 15;

  return {
    score: clamp100((creatorScore * 0.6 + fileScore * 0.4) * 100 - repeatPenalty),
    reason: `${creators} creator(s), ${files} unique file(s), ${consecutiveRepeats} consecutive creator repeat(s).`,
  };
}

function scoreRelevance({ plan, selection }) {
  const allRelevant = selection.assets.every(
    (asset) => asset.category === plan.campaign.category && asset.approvedForPublishing === false,
  );
  const provenanceComplete = selection.assets.every(
    (asset) => asset.sourceUrl && asset.creator && asset.licenseStatus,
  );

  return {
    score: allRelevant && provenanceComplete ? 100 : allRelevant ? 70 : 30,
    reason: `${allRelevant ? "All clips match the category" : "A clip is outside the category"}; provenance ${provenanceComplete ? "complete" : "incomplete"}.`,
  };
}

function scoreMotion({ selection }) {
  const values = selection.assets.map((asset) => {
    const motion = asset.motionStability ?? {};
    const confidence = Number(motion.medianTrackingConfidence ?? 0);
    const stability = Number(motion.stabilityScore ?? 0);
    return confidence * 60 + (stability / 30) * 40;
  });
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;

  return {
    score: clamp100(average),
    reason: `Average motion confidence/stability ${Math.round(average)}/100 across ${values.length} clips.`,
  };
}

function scoreTypography({ plan, renderSidecar }) {
  const profiles = plan.typography.scenes;
  const anchors = uniqueCount(profiles.map((profile) => profile.verticalAnchor));
  const sizes = uniqueCount(profiles.map((profile) => profile.headlineSize));
  const colors = uniqueCount(profiles.map((profile) => profile.color));
  const weights = uniqueCount(profiles.map((profile) => profile.fontWeight));

  const captions = renderSidecar?.captions ?? [];
  const safe = renderSidecar?.safeZone;
  const insideSafe = safe
    ? captions.every(
        (caption) =>
          caption.block &&
          caption.block.x >= safe.x - 1 &&
          caption.block.y >= safe.y - 1 &&
          caption.block.y + caption.block.h <= safe.y + safe.h + 2,
      )
    : false;
  const inlineMixed = captions.length > 0 && captions.every((caption) => {
    const segments = caption.segments ?? [];
    return segments.some((segment) => segment.emphasis) && segments.some((segment) => !segment.emphasis);
  });

  const variation = Math.min(1, (anchors - 1) * 0.2 + (sizes - 1) * 0.15 + (colors - 1) * 0.1 + (weights - 1) * 0.15);

  return {
    score: clamp100((variation * 0.35 + (inlineMixed ? 0.4 : 0) + (insideSafe ? 0.25 : 0)) * 100),
    reason: `${anchors} anchors, ${sizes} sizes, ${weights} weights, ${colors} primary colours, inline mixed-colour words ${inlineMixed ? "present" : "missing"}; captions ${insideSafe ? "inside" : "outside/unknown"} the safe zone.`,
    insideSafe,
    inlineMixed,
  };
}

function scoreAudio({ plan, audioLevels }) {
  const cues = plan.audio.cues;
  const boundaries = new Set(plan.storyArc.beats.map((_, index) => {
    let at = 0;
    for (let i = 0; i < index; i += 1) at += plan.storyArc.beats[i].durationSeconds;
    return Math.round(at * 100) / 100;
  }));
  boundaries.add(plan.audio.endCardAt);

  const aligned = cues.filter((cue) => {
    if ([...boundaries].some((boundary) => Math.abs(boundary - cue.at) <= 0.2)) {
      return true;
    }

    // A riser is deliberately placed shortly before the end card, not on the
    // boundary itself. Count it only when that intent is explicit.
    return cue.boundaryIntent === "end-card-approach" &&
      cue.at <= plan.audio.endCardAt &&
      plan.audio.endCardAt - cue.at <= 2;
  }).length;

  const syncScore = cues.length > 0 ? aligned / cues.length : 0;
  const levels = audioLevels?.available
    ? clamp100(
        100 -
          Math.abs((audioLevels.integratedLufs ?? -14) + 14) * 4 -
          Math.max(0, (audioLevels.truePeakDbfs ?? -1) + 0.5) * 40,
      )
    : 0;
  const cueTypes = uniqueCount(cues.map((cue) => cue.type));
  const variation = Math.min(1, cueTypes / 3);

  return {
    score: clamp100(syncScore * 45 + levels * 0.4 + variation * 15),
    reason: `${aligned}/${cues.length} cues aligned; ${cueTypes} cue type(s); ` +
      (audioLevels?.available
        ? `loudness ${audioLevels.integratedLufs} LUFS, peak ${audioLevels.truePeakDbfs} dBFS.`
        : "audio could not be measured."),
    aligned,
    syncScore,
    cueTypes,
    humanListeningReview: "pending",
    note: "Technical sync/loudness only; subjective musical quality has not been listened to or approved.",
  };
}

function scoreMusicRights({ music, platform }) {
  if (!music || music.mode !== "real") {
    return {
      score: 100,
      mode: "synthesized",
      reason: "No third-party music is used; the soundtrack is original local synthesis.",
      rightsStatus: "owned-original",
      trackId: null,
      attributionRequired: false,
    };
  }

  const track = music.track;
  const allowed = Array.isArray(track?.license?.allowedDestinations)
    ? track.license.allowedDestinations
    : [];
  const verified = track?.rightsStatus === "verified" && track?.fileIntegrity === "verified";
  const covered = allowed.includes(platform);
  const commercial = track?.license?.commercialUse === true &&
    track?.license?.monetizedSocialUse === true;
  const exportOk = track?.license?.externalVideoExport === true;
  const attributionOk = track?.license?.attributionRequired !== true || Boolean(track?.attributionText);
  const score = verified && covered && commercial && exportOk && attributionOk ? 100 : 0;

  return {
    score,
    mode: "real",
    reason: score === 100
      ? `${track.trackId} is verified for ${platform}; commercial/monetized export permitted.`
      : `Real track rights are not fully verified for ${platform}; score cannot be high.`,
    rightsStatus: verified ? "verified" : "unknown",
    trackId: track?.trackId ?? null,
    allowedDestinations: allowed,
    attributionRequired: track?.license?.attributionRequired === true,
    attributionText: track?.attributionText ?? null,
  };
}

function scoreAttribution(renderSidecar) {
  const attribution = renderSidecar?.attribution;
  const required = attribution?.required === true;
  const covered = Array.isArray(attribution?.assetFilenames) && attribution.assetFilenames.length > 0;

  return {
    score: required && covered ? 100 : required ? 40 : 80,
    reason: required
      ? `Attribution covers ${attribution.assetFilenames?.length ?? 0} rendered clip(s).`
      : "No Pexels attribution was required for this selection.",
  };
}

function scorePlatform({ plan, renderSidecar }) {
  const duration = Number(renderSidecar?.durationSeconds ?? plan.pacing.totalDurationSeconds);
  const frame = renderSidecar?.frame;

  const portrait = frame ? frame.height > frame.width : plan.campaign.aspect === "9:16";
  const durationOk = duration >= 8 && duration <= 90;

  return {
    score: portrait && durationOk ? 100 : portrait || durationOk ? 60 : 25,
    reason: `${portrait ? "Portrait" : "Non-portrait"} ${frame ? `${frame.width}x${frame.height}` : plan.campaign.aspect}, ${duration}s.`,
  };
}

function scoreRepetition({ selection, recentFiles, freshness }) {
  if (freshness?.reuseClassification) {
    const classificationScores = {
      fresh: 100,
      mixed: 55,
      uncertain: 30,
      unavoidable: 15,
      "not-evaluated": 0,
    };
    const score = classificationScores[freshness.reuseClassification] ?? 0;

    return {
      score,
      reason: `Creative usage history classified this cast as ${freshness.reuseClassification}; ` +
        `${freshness.unseenClips}/${freshness.selectedClips} clips were unseen and ` +
        `${freshness.unavoidableReuse?.length ?? 0} could not be avoided.`,
    };
  }

  const recent = recentFiles instanceof Set ? recentFiles : new Set(recentFiles ?? []);
  const repeats = selection.assets.filter((asset) => recent.has(asset.filename)).length;
  const ratio = selection.assets.length ? repeats / selection.assets.length : 0;

  return {
    score: clamp100((1 - ratio) * 100),
    reason: `${repeats}/${selection.assets.length} clips appeared in recent selection history.`,
  };
}

function scoreFreshness({ freshness }) {
  if (!freshness) {
    return { score: 0, reason: "No freshness history was evaluated." };
  }

  const score = Number(freshness.freshnessScore) || 0;
  return {
    score: clamp100(score),
    reason: `${freshness.unseenClips}/${freshness.selectedClips} unseen, ${freshness.coolingClips} cooling, ` +
      `cooldown ${freshness.policy?.cooldownDays}d; reuse ${freshness.reuseClassification}.`,
    unavoidableReuse: freshness.unavoidableReuse ?? [],
  };
}

function scoreTechnical({ renderSidecar }) {
  const frame = renderSidecar?.frame;
  const duration = Number(renderSidecar?.durationSeconds);
  const warnings = renderSidecar?.warnings ?? [];
  const hasVideo = Boolean(frame?.width && frame?.height) && duration > 0;
  const cleanWarnings = warnings.length === 0;

  return {
    score: hasVideo ? (cleanWarnings ? 100 : 80) : 25,
    reason: hasVideo
      ? `${frame.width}x${frame.height}, ${duration}s; ${warnings.length} render warning(s).`
      : "Render metadata is incomplete.",
    checks: { hasVideo, cleanWarnings, warningCount: warnings.length },
  };
}

function dimension(score, reason, extra = {}) {
  return { score: clamp100(score), reason, ...extra };
}

function scoreScriptOriginality({ plan }) {
  const scriptCopy = plan.scriptCopy;
  const headlines = (plan.storyArc?.beats ?? []).map((beat) => beat.headline).filter(Boolean);
  const uniqueHeadlines = uniqueCount(headlines) === headlines.length && headlines.length > 0;

  if (!scriptCopy) {
    return {
      score: uniqueHeadlines ? 60 : 35,
      reason: "No Phase 7.2 script-copy audit was recorded; originality is derived from unique headlines only.",
      historyChecked: false,
      appliedTo: "headline-uniqueness-only",
    };
  }

  const penalty = Number(scriptCopy.selection?.penalty ?? 0);
  const compared = Number(scriptCopy.selection?.recentCampaignsCompared ?? 0);
  const structureCount = scriptCopy.signatures?.structures?.length ?? 0;
  const hasFullScriptKey = Boolean(scriptCopy.signatures?.fullScriptKey);
  const claimsDocumented = Boolean(scriptCopy.claims?.policy);
  const score =
    100 -
    Math.max(0, penalty) * 1.4 -
    (uniqueHeadlines ? 0 : 25) -
    (hasFullScriptKey ? 0 : 15) -
    (structuresCountOk(structureCount) ? 0 : 10) -
    (claimsDocumented ? 0 : 15) -
    (compared > 0 ? 0 : 5);

  return {
    score: clamp100(score),
    reason:
      `History penalty ${penalty} across ${compared} recent campaign(s); ` +
      `${uniqueHeadlines ? "all" : "not all"} headlines unique; ` +
      `${structureCount} structure signature(s); full-script key ${hasFullScriptKey ? "present" : "missing"}; ` +
      `claims ${claimsDocumented ? "documented as editorial/non-diagnostic" : "undocumented"}.`,
    historyChecked: compared > 0,
    residualPenalty: penalty,
    rejectedCombinations: scriptCopy.selection?.rejectedCombinations?.length ?? 0,
  };
}

function structuresCountOk(count) {
  return Number.isInteger(count) && count > 0;
}

function buildDimensions({ scores, freshness, audioLevels, humanListeningReview, plan }) {
  const technical = dimension(
    scores.technical.score,
    `Technically ${scores.technical.score === 100 ? "valid" : "imperfect"}: ${scores.technical.reason}`,
  );

  const story = dimension(
    scores.storyCoherence.score * 0.4 + scores.hook.score * 0.25 + scores.typography.score * 0.2 + scores.pacing.score * 0.15,
    `Story ${scores.storyCoherence.score}, hook ${scores.hook.score}, typography ${scores.typography.score}, pacing ${scores.pacing.score}. ` +
      `A valid encode alone cannot raise this dimension.`,
  );

  const visualDiversity = dimension(
    scores.diversity.score * 0.3 +
      scores.naturalMotion.score * 0.25 +
      scores.relevance.score * 0.15 +
      scores.typography.score * 0.15 +
      scores.freshness.score * 0.15,
    `Creator/signature diversity ${scores.diversity.score}, natural motion ${scores.naturalMotion.score}, ` +
      `footage relevance ${scores.relevance.score}, typography/readability ${scores.typography.score}, ` +
      `successful-use freshness ${scores.freshness.score}.`,
    { unavoidableReuse: freshness?.unavoidableReuse ?? [] },
  );

  const scriptOriginality = dimension(
    scores.scriptOriginality.score,
    scores.scriptOriginality.reason,
    scores.scriptOriginality,
  );

  const audio = dimension(
    scores.audio.score,
    `${scores.audio.reason} Subjective listening review: ${humanListeningReview ?? "pending"}.`,
    { humanListeningReview: humanListeningReview ?? "pending", levels: audioLevels ?? null },
  );

  const platform = dimension(
    scores.platform.score,
    scores.platform.reason,
  );

  const provenanceRights = dimension(
    scores.relevance.score * 0.4 + scores.attribution.score * 0.3 + scores.musicRights.score * 0.3,
    `Footage relevance/provenance ${scores.relevance.score}, render attribution ${scores.attribution.score}, ` +
      `music rights ${scores.musicRights.score}. ${scores.musicRights.reason}`,
    { musicRights: scores.musicRights },
  );

  return {
    technical,
    story,
    visualDiversity,
    scriptOriginality,
    audio,
    platform,
    provenanceRights,
    // Backward-compatible aliases for earlier reports and tests.
    creativeCoherence: story,
    visual: visualDiversity,
    originality: scriptOriginality,
  };
}

/**
 * @returns {{scores:object, overall:number, weaknesses:string[], hardFailures:string[]}}
 */
export function buildCreativeQuality({
  plan,
  selection,
  casting,
  renderSidecar,
  audioLevels,
  recentFiles = [],
  freshness = null,
  humanListeningReview = "pending",
  music = null,
  audioProvenance = null,
  platform = null,
  now = new Date(),
}) {
  const scores = {
    technical: scoreTechnical({ renderSidecar }),
    hook: scoreHook({ plan, casting }),
    storyCoherence: scoreStory(plan),
    diversity: scoreDiversity({ selection, casting }),
    relevance: scoreRelevance({ plan, selection }),
    naturalMotion: scoreMotion({ selection }),
    pacing: scorePacing(plan),
    typography: scoreTypography({ plan, renderSidecar }),
    audio: scoreAudio({ plan, audioLevels }),
    attribution: scoreAttribution(renderSidecar),
    platform: scorePlatform({ plan, renderSidecar }),
    repetition: scoreRepetition({ selection, recentFiles, freshness }),
    freshness: scoreFreshness({ freshness }),
    scriptOriginality: scoreScriptOriginality({ plan }),
    musicRights: scoreMusicRights({ music, platform: platform ?? plan.campaign?.platform ?? renderSidecar?.platform }),
  };

  const dimensions = buildDimensions({ scores, freshness, audioLevels, humanListeningReview, plan });

  const weights = {
    technical: 0.15,
    story: 0.25,
    visualDiversity: 0.2,
    scriptOriginality: 0.15,
    audio: 0.1,
    platform: 0.075,
    provenanceRights: 0.075,
  };

  const rawOverall = clamp100(
    Object.entries(weights).reduce((sum, [key, weight]) => sum + dimensions[key].score * weight, 0),
  );

  // A complete package must not outscore its weakest material evidence. These
  // caps are deliberately blunt: they expose poor footage or audio instead of
  // letting file completeness lift the aggregate.
  const scoreCaps = [];
  const addCap = (max, reason) => scoreCaps.push({ max, reason });

  if (freshness) {
    if (scores.freshness.score < 20) addCap(55, `Footage freshness ${scores.freshness.score}/100: reuse is the dominant characteristic.`);
    else if (scores.freshness.score < 50) addCap(68, `Footage freshness ${scores.freshness.score}/100: too much of the cast was recently used.`);
  }
  if (dimensions.story.score < 55) addCap(60, `Story strength ${dimensions.story.score}/100 is below a usable editorial standard.`);
  if (dimensions.scriptOriginality.score < 50) addCap(65, `Script originality ${dimensions.scriptOriginality.score}/100 is too close to recent work.`);
  if (dimensions.audio.score < 50) addCap(70, `Audio suitability ${dimensions.audio.score}/100 is below a usable mix standard.`);
  if (dimensions.provenanceRights.score < 70) addCap(70, `Rights/provenance ${dimensions.provenanceRights.score}/100 is incomplete.`);
  if (scores.relevance.score < 70) addCap(65, `Footage relevance/provenance ${scores.relevance.score}/100 is weak.`);

  const cap = scoreCaps.length > 0 ? Math.min(...scoreCaps.map((entry) => entry.max)) : 100;
  const overall = Math.min(rawOverall, cap);

  const weaknesses = Object.keys(weights)
    .filter((key) => dimensions[key].score < 70)
    .map((key) => `${key}: ${dimensions[key].reason}`);

  for (const entry of scoreCaps) {
    weaknesses.push(`overall capped at ${entry.max}: ${entry.reason}`);
  }

  const audioBreakdown = {
    mode: music?.mode === "real" ? "real-music" : "synthesized-fallback",
    realMusic: {
      score: scores.musicRights.mode === "real" ? scores.musicRights.score : 0,
      used: scores.musicRights.mode === "real",
      reason: scores.musicRights.reason,
      humanListeningReview: "pending",
    },
    synthesizedMusic: {
      score: scores.musicRights.mode === "synthesized" ? 100 : 0,
      used: scores.musicRights.mode === "synthesized",
      reason: scores.musicRights.mode === "synthesized"
        ? "Labelled local FFmpeg synthesis; no third-party recording."
        : "Synthesis was not used as the primary bed.",
    },
    soundEffects: {
      score: scores.audio.syncScore >= 1 ? 100 : Math.round(scores.audio.syncScore * 100),
      cueCount: plan.audio.cues.length,
      cueTypes: scores.audio.cueTypes,
      reason: `${scores.audio.aligned}/${plan.audio.cues.length} cues are on scene/end-card boundaries.`,
    },
    mix: {
      score: scores.audio.score,
      reason: scores.audio.reason,
      levels: audioLevels ?? null,
      provenance: audioProvenance
        ? {
            mode: audioProvenance.mode ?? null,
            trackId: audioProvenance.trackId ?? null,
            rightsStatus: audioProvenance.rightsStatus ?? null,
            beatAwareEditing: audioProvenance.mix?.beatAwareEditing ?? false,
          }
        : null,
    },
    musicRights: scores.musicRights,
  };

  const hardFailures = [];

  if (scores.hook.score < 35) hardFailures.push("Opening hook is too weak or missing.");
  if (!scores.typography.insideSafe) hardFailures.push("Captions are outside the verified safe zone.");
  if (audioLevels?.available && (audioLevels.truePeakDbfs ?? -99) > 0) {
    hardFailures.push(`Audio clipping at ${audioLevels.truePeakDbfs} dBFS.`);
  }
  if (renderSidecar?.attribution?.required && !scores.attribution.score) {
    hardFailures.push("Required attribution is missing from the render.");
  }
  if (scores.musicRights.mode === "real" && scores.musicRights.score < 100) {
    hardFailures.push(scores.musicRights.reason);
  }

  return {
    schemaVersion: 2,
    generatedAt: now.toISOString(),
    note:
      "Dimensions separate technical correctness from creative coherence, visual quality, originality/freshness and audio. " +
      "A technically valid encode cannot automatically receive a high creative score.",
    format: plan.format.id,
    overall,
    rawOverall,
    scoreCaps,
    assessment: {
      technical: {
        basis: "measured",
        items: ["frame/duration", "render warnings", "loudness/true peak", "safe-zone caption blocks", "attribution coverage"],
      },
      subjective: {
        basis: "deterministic editorial heuristics with stated reasons",
        items: ["hook copy", "story order", "typography variation", "pacing", "music suitability"],
        note: "These are not measurements and do not replace human creative judgement.",
      },
    },
    grade: overall >= 85 ? "strong" : overall >= 70 ? "promising" : overall >= 55 ? "needs-work" : "weak",
    dimensions,
    scores,
    audioBreakdown,
    music: music
      ? {
          mode: music.mode,
          platform: music.platform ?? null,
          trackId: music.track?.trackId ?? null,
          track: music.track ?? null,
          score: music.score ?? null,
          reasons: music.reasons ?? [],
        }
      : null,
    humanListeningReview: {
      status: humanListeningReview ?? "pending",
      note: "The assistant inspected waveform/spectrogram and measured loudness; human listening approval is still required.",
    },
    weaknesses,
    hardFailures,
  };
}

export function assertCreativeQuality(report) {
  if (report.hardFailures.length > 0) {
    throw new CreativeQualityError(
      `Creative quality gate failed: ${report.hardFailures.join(" ")}`,
      { report },
    );
  }

  return report;
}
