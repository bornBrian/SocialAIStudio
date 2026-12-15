/**
 * Story-aware footage casting (Phase 6.0).
 *
 * Reuses the content engine's existing eligibility and motion rules, then casts
 * clips for specific scene purposes instead of taking the first three rows:
 *
 * - the hook gets the most dynamic, readable clip;
 * - the development beat prefers stable, explanatory motion;
 * - the payoff gets a different creator and a stronger visual lift;
 * - consecutive creators/compositions are avoided, and a weak sequence fails
 *   rather than forcing unsuitable footage.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

import {
  getMotionData,
  isEligible,
} from "../../content-engine/src/select-media.mjs";
import {
  compareFrameHashes,
  REPEATED_COMPOSITION_THRESHOLD,
  signatureForFilename,
  visualSimilarityForSequence,
} from "../../content-engine/src/frame-similarity.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(scriptDirectory, "../../..");

/** Loads the catalogue, motion report and recent selection history. */
export async function loadCreativeSource({ dataDirectory }) {
  const readJson = async (name, fallback) => {
    try {
      return JSON.parse(await readFile(path.join(dataDirectory, name), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return fallback;
      throw new Error(`Could not read ${name}: ${error.message}`);
    }
  };

  const catalogue = await readJson("media-catalog.json", null);
  const motionReport = await readJson("motion-report.json", null);
  const history = await readJson("selection-history.json", { selections: [] });

  if (!catalogue || !Array.isArray(catalogue.assets)) {
    throw new CreativeSequenceError(
      "Media catalogue is missing or invalid. Run the media pipeline before creative casting.",
    );
  }

  if (!motionReport || typeof motionReport !== "object") {
    throw new CreativeSequenceError(
      "Motion report is missing. Run motion analysis before creative casting.",
    );
  }

  const recentFiles = new Set(
    (history.selections ?? [])
      .slice(-20)
      .flatMap((entry) => entry.files ?? []),
  );

  return { catalogueAssets: catalogue.assets, motionReport, recentFiles };
}

export class CreativeSequenceError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CreativeSequenceError";
    this.details = details;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roleScore({ purpose, motion, asset, recentFiles }) {
  const stability = Number(motion.stabilityScore ?? 0);
  const translation = Number(motion.translationMedian ?? 0);
  const confidence = Number(motion.medianTrackingConfidence ?? 0);
  const recentPenalty = recentFiles.has(asset.filename) ? 8 : 0;

  if (purpose === "hook") {
    return clamp(translation * 2.2 + confidence * 28 + stability * 0.7 - recentPenalty, 0, 200);
  }

  if (purpose === "payoff") {
    return clamp(translation * 1.4 + confidence * 24 + stability * 0.9 - recentPenalty, 0, 200);
  }

  return clamp(stability * 1.7 - Math.abs(translation - 6) * 0.7 + confidence * 20 - recentPenalty, 0, 200);
}

const INTENT_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "your",
  "you", "shot", "scene", "clip", "close-up", "closeup", "before", "after", "visible",
]);

function intentTerms(scene) {
  const raw = [
    ...(Array.isArray(scene?.searchTerms) ? scene.searchTerms : []),
    scene?.visualIntent ?? "",
  ].join(" ");

  return [...new Set(
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((term) => term.length > 2 && !INTENT_STOPWORDS.has(term)),
  )].slice(0, 12);
}

function scoreIntent(asset, scene, textForAsset) {
  const terms = intentTerms(scene);
  if (terms.length === 0) return { score: 0, matched: [], terms: [] };
  const text = textForAsset(asset);
  const matched = terms.filter((term) => text.includes(term));
  return {
    score: Math.min(1, matched.length / 3),
    matched,
    terms,
  };
}

function shotSignature(asset) {
  const creator = String(asset.creator ?? "unknown").toLowerCase();
  const orientation = `${asset.width}x${asset.height}`;
  const bucket = Math.round(Number(asset.durationSeconds ?? 0) / 5);

  return `${creator}:${orientation}:${bucket}`;
}

/**
 * Metadata-based visual composition proxy. This is deliberately not computer
 * vision: it compares orientation, aspect ratio, duration bucket and motion
 * confidence so repeated compositions can be flagged without pretending to
 * understand image content.
 */
export function compositionSignature(asset) {
  const width = Number(asset?.width);
  const height = Number(asset?.height);
  const duration = Number(asset?.durationSeconds);
  if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(duration) || width <= 0 || height <= 0) {
    return null;
  }
  const orientation = height > width ? "portrait" : width > height ? "landscape" : "square";
  const ratio = Math.round((width / height) * 100) / 100;
  return `${orientation}:${ratio}:${Math.round(duration / 5)}`;
}

export function visualSimilarity(left, right) {
  const leftWidth = Number(left?.width);
  const leftHeight = Number(left?.height);
  const rightWidth = Number(right?.width);
  const rightHeight = Number(right?.height);
  if (![leftWidth, leftHeight, rightWidth, rightHeight].every(Number.isFinite) || leftWidth <= 0 || leftHeight <= 0) {
    return null;
  }

  const leftRatio = leftWidth / leftHeight;
  const rightRatio = rightWidth / rightHeight;
  const ratioScore = 1 - Math.min(1, Math.abs(leftRatio - rightRatio));
  const orientationScore = (leftHeight > leftWidth) === (rightHeight > rightWidth) ? 1 : 0;
  const leftDuration = Number(left?.durationSeconds);
  const rightDuration = Number(right?.durationSeconds);
  const durationScore = Number.isFinite(leftDuration) && Number.isFinite(rightDuration)
    ? 1 - Math.min(1, Math.abs(leftDuration - rightDuration) / 30)
    : 0.5;
  const leftConfidence = Number(left?.motionStability?.medianTrackingConfidence);
  const rightConfidence = Number(right?.motionStability?.medianTrackingConfidence);
  const motionScore = Number.isFinite(leftConfidence) && Number.isFinite(rightConfidence)
    ? 1 - Math.min(1, Math.abs(leftConfidence - rightConfidence))
    : 0.5;

  return Math.round((orientationScore * 0.4 + ratioScore * 0.3 + durationScore * 0.2 + motionScore * 0.1) * 100) / 100;
}

/**
 * @param {object} input
 * @param {object[]} input.catalogueAssets  media-catalog assets
 * @param {object} input.motionReport
 * @param {string} input.category
 * @param {object[]} input.scenes
 * @param {object[]} [input.requirements]
 * @param {Set<string>|string[]} [input.recentFiles]
 */
export function getEligibleCreativeAssets({ catalogueAssets, motionReport, category }) {
  if (!Array.isArray(catalogueAssets)) return [];

  return catalogueAssets
    .filter((asset) => asset.category === category)
    .map((asset) => ({ asset, motion: getMotionData(asset, motionReport) }))
    .filter(({ asset, motion }) => isEligible(asset, category, motion))
    .map(({ asset, motion }) => ({
      ...asset,
      motionStability: motion,
      shotSignature: shotSignature(asset),
      compositionSignature: compositionSignature(asset),
    }));
}

export function selectCreativeSequence({
  catalogueAssets,
  motionReport,
  category,
  scenes,
  requirements = [],
  recentFiles = [],
  freshness = null,
  footagePolicy = null,
  frameSignatures = null,
  phaseAvoidFiles = [],
}) {
  if (!Array.isArray(catalogueAssets) || catalogueAssets.length === 0) {
    throw new CreativeSequenceError("No catalogue assets are available for creative casting.");
  }

  const recent = recentFiles instanceof Set ? recentFiles : new Set(recentFiles);

  const eligibleAll = getEligibleCreativeAssets({ catalogueAssets, motionReport, category });
  const policyText = (asset) =>
    `${asset.filename ?? ""} ${asset.sourceUrl ?? ""}`.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const policyAvoid = (asset) =>
    (footagePolicy?.avoidKeywords ?? []).some((keyword) => policyText(asset).includes(keyword.toLowerCase()));
  const policyPreferred = (asset) =>
    (footagePolicy?.preferKeywords ?? []).some((keyword) => policyText(asset).includes(keyword.toLowerCase()));
  const policyFiltered = footagePolicy
    ? eligibleAll.filter((asset) => !policyAvoid(asset))
    : eligibleAll;
  const policyFallback = policyFiltered.length < scenes.length;
  const policyBase = policyFallback ? eligibleAll : policyFiltered;
  // Same-phase avoidance is stricter than freshness: it keeps separate
  // demonstrations from sharing the same clip when enough alternatives pass
  // every existing eligibility, motion, provenance and quality gate. It never
  // relaxes a gate; if too few clips remain, the phase rule falls back and the
  // reuse is reported instead of hidden.
  const phaseAvoid = new Set((phaseAvoidFiles ?? []).filter(Boolean));
  const phaseFiltered = phaseAvoid.size > 0
    ? policyBase.filter((asset) => !phaseAvoid.has(asset.filename))
    : policyBase;
  const phaseFallback = phaseFiltered.length < scenes.length;
  const eligible = phaseFallback ? policyBase : phaseFiltered;
  const freshnessFor = (asset) => freshness?.classify(asset) ?? null;

  const distinctCreators = new Set(eligible.map((asset) => asset.creator).filter(Boolean));

  if (eligible.length < scenes.length) {
    throw new CreativeSequenceError(
      `Creative sequence needs ${scenes.length} eligible clips but only ${eligible.length} exist. ` +
        "No unrelated footage is substituted.",
      { eligibleCount: eligible.length, sceneCount: scenes.length },
    );
  }

  if (distinctCreators.size < scenes.length) {
    throw new CreativeSequenceError(
      `Creative sequence rejected: ${scenes.length} scenes need ${scenes.length} distinct creators ` +
        `but only ${distinctCreators.size} are available.`,
      { creators: [...distinctCreators], sceneCount: scenes.length },
    );
  }

  const usedCreators = new Set();
  const usedSignatures = new Set();
  const selected = [];
  const casting = [];

  for (const [index, scene] of scenes.entries()) {
    const requirement = requirements[index] ?? {};
    const minDuration = Math.max(
      Number(scene.durationSeconds ?? 0),
      Number(requirement.minimumDurationSeconds ?? 0),
    );

    const durationFit = eligible
      .filter((asset) => !selected.some((chosen) => chosen.filename === asset.filename))
      .filter((asset) => asset.durationSeconds >= minDuration);
    const creatorFree = durationFit.filter((asset) => !usedCreators.has(asset.creator));
    const unseenFree = freshness
      ? creatorFree.filter((asset) => freshnessFor(asset)?.unseen === true)
      : [];
    // Prefer unseen footage for this role, but never at the cost of a unique
    // creator or a clip that is too short. If no unseen clip can fit, reuse is
    // labelled unavoidable rather than silently treated as fresh.
    const pool = unseenFree.length > 0
      ? unseenFree
      : creatorFree.length > 0
        ? creatorFree
        : durationFit;

    const scored = pool
      .map((asset) => {
        const creatorPenalty = usedCreators.has(asset.creator) ? 10_000 : 0;
        const intentMatch = scoreIntent(asset, scene, policyText);
        const intentBonus = Math.round(intentMatch.score * 18);
        const signaturePenalty = usedSignatures.has(asset.shotSignature) ? 500 : 0;
        const frameComparison = selected.length > 0 && frameSignatures
          ? selected
              .map((chosen) => {
                const left = signatureForFilename(frameSignatures, asset.filename);
                const right = signatureForFilename(frameSignatures, chosen.filename);
                return left && right ? compareFrameHashes(left.hashes, right.hashes) : null;
              })
              .filter(Boolean)
              .sort((a, b) => b.similarity - a.similarity)[0]
          : null;
        const visualPenalty = frameComparison
          ? Math.round(frameComparison.similarity * 400)
          : selected.length > 0
            ? Math.round(Math.max(...selected.map((chosen) => visualSimilarity(asset, chosen) ?? 0)) * 300)
            : 0;
        const freshnessPenalty = freshnessFor(asset)?.penalty ?? 0;
        const preferenceBonus = policyPreferred(asset) ? 8 : 0;
        const baseScore = roleScore({
          purpose: scene.purpose,
          motion: asset.motionStability,
          asset,
          recentFiles: recent,
        });

        return {
          asset,
          baseScore,
          score: baseScore + preferenceBonus + intentBonus - creatorPenalty - signaturePenalty - visualPenalty - freshnessPenalty,
          frameComparison,
          intentMatch,
          freshness: freshnessFor(asset),
        };
      })
      .sort((a, b) => b.score - a.score || a.asset.filename.localeCompare(b.asset.filename));

    const best = scored[0];

    if (!best || best.baseScore <= 0) {
      throw new CreativeSequenceError(
        `No suitable clip for scene ${scene.order} (${scene.purpose}) at ${minDuration}s.`,
        { scene: scene.order, purpose: scene.purpose },
      );
    }

    selected.push(best.asset);
    usedCreators.add(best.asset.creator);
    usedSignatures.add(best.asset.shotSignature);

    const reuseClass = !best.freshness
      ? "not-evaluated"
      : best.freshness.unseen
        ? "fresh"
        : unseenFree.length === 0
          ? "unavoidable"
          : "deliberate";

    const intentPool = durationFit.filter(
      (asset) => scoreIntent(asset, scene, policyText).score > 0,
    ).length;
    const scarcity = {
      level: intentPool === 0 ? "no-matching-footage"
        : intentPool === 1 ? "single-option"
          : intentPool < scenes.length ? "limited" : "adequate",
      matchingClips: intentPool,
      eligibleClips: durationFit.length,
      note: intentPool === 0
        ? "No eligible clip contained the scene-intent terms; casting fell back to role, motion, creator and freshness evidence."
        : `${intentPool} eligible clip(s) matched at least one scene-intent term.`,
    };

    casting.push({
      scene: scene.order,
      sceneLabel: scene.sceneLabel ?? null,
      purpose: scene.purpose,
      visualIntent: scene.visualIntent ?? null,
      filename: best.asset.filename,
      creator: best.asset.creator,
      score: Math.round(best.score * 100) / 100,
      reuseClass,
      freshness: best.freshness,
      motion: best.asset.motionStability,
      intentMatch: {
        score: Math.round(best.intentMatch.score * 100) / 100,
        matched: best.intentMatch.matched,
        considered: best.intentMatch.terms,
      },
      scarcity,
      reasons: [
        `${scene.purpose} cast for ${scene.purpose === "hook" ? "motion and stop-power" : scene.purpose === "payoff" ? "visual lift and a new creator" : "stable explanatory motion"}.`,
        policyPreferred(best.asset)
          ? `Matches the format footage policy (${footagePolicy.preferKeywords.join(", ")}).`
          : "No policy keyword match; selected on role and freshness score.",
        `Creator ${best.asset.creator} is not reused in another scene.`,
        best.intentMatch.matched.length > 0
          ? `Scene intent matched footage metadata on: ${best.intentMatch.matched.join(", ")}.`
          : "Scene intent did not match metadata text; selection reports that limitation instead of inventing relevance.",
        `Clip is ${best.asset.durationSeconds}s and fits the ${minDuration}s scene requirement.`,
        reuseClass === "fresh"
          ? "Unseen in the cooldown history; chosen ahead of used footage."
          : reuseClass === "unavoidable"
            ? "No unseen clip could fill this role; reuse is reported as unavoidable."
            : recent.has(best.asset.filename)
              ? "Used recently; only chosen because it still scored best."
              : "Not used in the recent selection history.",
        selected.length > 0
          ? best.frameComparison
            ? `Real-frame dHash similarity ${best.frameComparison.similarity} was considered against ${selected.length} earlier scene(s); this compares decoded pixels, not creators.`
            : `Metadata-composition proxy similarity was considered against ${selected.length} earlier scene(s); no real-frame signature was available.`
          : "First scene establishes the visual baseline.",
      ],
    });
  }

  const uniqueCreators = new Set(selected.map((asset) => asset.creator)).size;
  const uniqueSignatures = new Set(selected.map((asset) => asset.shotSignature)).size;
  const metadataPairs = [];
  for (let left = 0; left < selected.length; left += 1) {
    for (let right = left + 1; right < selected.length; right += 1) {
      const similarity = visualSimilarity(selected[left], selected[right]);
      if (similarity !== null) {
        metadataPairs.push({
          left: selected[left].filename,
          right: selected[right].filename,
          similarity,
          repeatedComposition: similarity >= 0.9,
        });
      }
    }
  }
  const frameVisual = frameSignatures
    ? visualSimilarityForSequence(
        frameSignatures,
        selected.map((asset) => asset.filename),
      )
    : null;
  const maxVisualSimilarity = frameVisual?.maxSimilarity ?? (metadataPairs.length > 0
    ? Math.max(...metadataPairs.map((pair) => pair.similarity))
    : null);
  const nearDuplicatePairs = frameVisual?.nearDuplicates ?? 0;
  const diversityScore =
    Math.round(
      ((uniqueCreators / selected.length) * 0.6 + (uniqueSignatures / selected.length) * 0.4) * 100 -
        nearDuplicatePairs * 15,
    ) / 100;

  if (diversityScore < 0.9) {
    throw new CreativeSequenceError(
      `Creative sequence rejected: diversity ${diversityScore} is too low (needs 0.90).`,
      { diversityScore, casting },
    );
  }

  const selection = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    category,
    selectionCount: selected.length,
    eligibleCount: eligible.length,
    provenanceExclusions: [],
    selectionPolicy: {
      mode: "creative-sequence",
      requiresSourceProvenance: true,
      requiresTechnicalPass: true,
      requiresMotionAnalysis: true,
      requiresUniqueCreators: true,
      minimumDiversity: 0.9,
      publishingApproved: false,
    },
    assets: selected.map((asset) => ({
      ...asset,
      selectionScore: casting.find((entry) => entry.filename === asset.filename)?.score ?? 0,
      approvedForPublishing: false,
    })),
  };

  return {
    selection,
    casting,
    diversity: {
      score: diversityScore,
      uniqueCreators,
      uniqueSignatures,
      creators: [...new Set(selected.map((asset) => asset.creator))],
      sources: [...new Set(selected.map((asset) => asset.source ?? "unknown"))],
      sourceCount: new Set(selected.map((asset) => asset.source ?? "unknown")).size,
      visual: frameVisual
        ? {
            method: frameVisual.method,
            limitation: frameVisual.limitation,
            thresholds: frameVisual.thresholds,
            frameSignatures: selected.map((asset) => ({
              filename: asset.filename,
              hashes: signatureForFilename(frameSignatures, asset.filename)?.hashes ?? null,
            })),
            pairs: frameVisual.pairs,
            missingSignatures: frameVisual.missing,
            maxSimilarity: frameVisual.maxSimilarity,
            nearDuplicates: nearDuplicatePairs,
            repeatedCompositions: frameVisual.repeatedCompositions,
            metadataProxy: {
              label: "supplemental metadata proxy; not a frame comparison",
              pairs: metadataPairs,
              maxSimilarity: metadataPairs.length > 0
                ? Math.max(...metadataPairs.map((pair) => pair.similarity))
                : null,
              repeatedCompositions: metadataPairs.filter((pair) => pair.repeatedComposition).length,
            },
          }
        : {
            method: "metadata-based composition proxy (orientation/aspect/duration/motion); not computer vision",
            fallback: true,
            limitation: "No real-frame signatures were available for this campaign.",
            signatures: selected.map((asset) => ({
              filename: asset.filename,
              compositionSignature: asset.compositionSignature,
            })),
            pairs: metadataPairs,
            maxSimilarity: maxVisualSimilarity,
            repeatedCompositions: metadataPairs.filter((pair) => pair.repeatedComposition).length,
          },
    },
    footagePolicy: footagePolicy
      ? {
          ...footagePolicy,
          applied: !policyFallback,
          fallbackReason: policyFallback
            ? "Policy filtering left too few eligible clips; all eligible footage was considered and the limitation is reported."
            : null,
          excluded: eligibleAll.filter((asset) => policyAvoid(asset)).map((asset) => asset.filename),
        }
      : null,
    phaseFootageAvoidance: {
      requested: phaseAvoid.size,
      applied: !phaseFallback && phaseAvoid.size > 0,
      excluded: policyBase.filter((asset) => phaseAvoid.has(asset.filename)).map((asset) => asset.filename),
      fallbackReason: phaseFallback && phaseAvoid.size > 0
        ? "Avoiding same-phase clips left fewer eligible clips than scenes; all eligible footage was considered and reuse is reported."
        : null,
    },
    rejected: eligibleAll
      .filter((asset) => !selected.some((chosen) => chosen.filename === asset.filename))
      .map((asset) => ({
        filename: asset.filename,
        creator: asset.creator,
        reason: policyAvoid(asset)
          ? `Excluded by footage policy: ${footagePolicy.avoidKeywords.join(", ")}.`
          : "Not the best role fit after creator/signature diversity constraints.",
      })),
  };
}

/**
 * Copies the cast clips into the renderer's selected-footage directory and
 * writes a campaign-specific manifest, so the renderer uses exactly this
 * sequence without depending on the shared selected-media.json.
 */
export async function materializeCreativeSelection({
  selection,
  stagingDirectory,
  rendererDirectory,
  projectRoot = PROJECT_ROOT,
}) {
  const destinationDirectory = path.join(rendererDirectory, "public", "footage", "selected");
  await mkdir(destinationDirectory, { recursive: true });

  const assets = [];

  for (const asset of selection.assets) {
    const source = path.resolve(projectRoot, asset.relativePath);
    const destination = path.join(destinationDirectory, asset.filename);

    if (path.dirname(destination) !== destinationDirectory) {
      throw new Error(`Unsafe creative media filename: ${asset.filename}`);
    }

    await copyFile(source, destination);

    assets.push({
      filename: asset.filename,
      src: `footage/selected/${asset.filename}`,
      durationSeconds: asset.durationSeconds,
      width: asset.width,
      height: asset.height,
      selectionScore: asset.selectionScore,
      creator: asset.creator,
      creatorUrl: asset.creatorUrl,
      sourceUrl: asset.sourceUrl,
      source: asset.source,
      licenseFamily: asset.licenseFamily,
      licenseSource: asset.licenseSource,
      licenseSourceUrl: asset.licenseSourceUrl,
      licenseStatus: asset.licenseStatus,
      rightsReview: asset.rightsReview,
      commercialUse: asset.commercialUse,
      modelReleaseStatus: asset.modelReleaseStatus,
      propertyReleaseStatus: asset.propertyReleaseStatus,
      trademarkReviewStatus: asset.trademarkReviewStatus,
      attributionRequired: asset.attributionRequired,
      attributionText: asset.attributionText,
      apiAttributionRequired: asset.apiAttributionRequired,
      approvedForPublishing: false,
    });
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    category: selection.category,
    mode: "creative-sequence",
    publishingApproved: false,
    assets,
  };

  const manifestPath = path.join(stagingDirectory, "creative-media.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  return { manifest, manifestPath };
}
