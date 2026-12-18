/**
 * Campaign entry point.
 *
 * One command turns a campaign brief into a complete package:
 *
 *   brief -> research -> concept selection -> script + copy -> media -> render
 *         -> manifest + approval
 *
 * Phase 5.2 makes replacement transactional:
 *
 * - the run writes into a unique staging directory on the same filesystem as
 *   the final package;
 * - the staged package is verified (manifest, every declared file, non-empty
 *   render, provenance sidecar) before promotion;
 * - promotion moves the previous package aside, renames staging into place and
 *   only then deletes the backup;
 * - any failure deletes staging and restores the previous package.
 *
 * A process-level lock serialises campaigns because the content-engine and
 * renderer state they mutate is shared. See README.md for recovery steps for
 * orphaned staging/backup directories.
 */

import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";

import { loadBrand } from "../../../apps/renderer/src/lib/brand.mjs";
import { resolvePlatform } from "../../../apps/renderer/src/lib/platform-specs.mjs";
import {
  applyAttributionToPlatformCopy,
  buildAttribution,
} from "../../../apps/renderer/src/lib/attribution.mjs";
import { validateBrief, CampaignInputError } from "./brief.mjs";
import { gatherResearch } from "./research.mjs";
import { planConcepts } from "./concepts.mjs";
import { buildScriptPackage } from "./script.mjs";
import {
  assertRenderable,
  probeMediaAvailability,
  readSelection,
  runAcquisitionWorkflow,
  runMediaStages,
  summariseSelection,
} from "./media.mjs";
import {
  buildCampaignBrandProfile,
  collectRenderArtifacts,
  probeVideo,
  runRenderStage,
  verifyRender,
} from "./render.mjs";
import { buildApproval, buildCampaignManifest, renderSummary } from "./manifest.mjs";
import {
  applyCreativePlanToScript,
  buildCreativePlan,
  CreativeFormatError,
} from "./creative-plan.mjs";
import {
  getEligibleCreativeAssets,
  loadCreativeSource,
  materializeCreativeSelection,
  selectCreativeSequence,
} from "./creative-media.mjs";
import {
  buildBrandAudio,
  copyAudioForReview,
  ensureCreativeAudioAssets,
  extractAudioForReview,
} from "./audio-design.mjs";
import {
  buildFreshnessContext,
  DEFAULT_COOLDOWN_DAYS,
  loadUsageHistory,
  recordCreativeUsage,
  summarizeFreshness,
} from "./freshness.mjs";
import {
  buildMusicMix,
  buildMusicProvenance,
  loadMusicCatalogue,
  musicAttributionBlock,
  normalizePlatform,
  selectMusicTrack,
  verifyTrackFile,
} from "./music-library.mjs";
import {
  loadCampaignHistory,
  recentFootageUse,
  recentMusicUse,
  recordCampaignHistory,
} from "./campaign-history.mjs";
import {
  buildTrendIntelligence,
  loadTrendHistory,
  recordTrendSnapshot,
} from "./trend-intelligence.mjs";
import {
  loadFrameSignatures,
  SIGNATURE_FILE as FRAME_SIGNATURE_FILE,
} from "../../content-engine/src/frame-similarity.mjs";
import {
  campaignStatusSummary,
  createCampaignStatus,
  transitionCampaignStatus,
} from "./campaign-state.mjs";
import {
  assertCreativeQuality,
  buildCreativeQuality,
  measureAudioLevels,
} from "./creative-quality.mjs";
import {
  pathExists,
  removeTree,
  renameWithRetry,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.mjs";
import {
  DEFAULT_STAGE_TIMEOUTS,
  STAGING_ORPHAN_MAX_AGE_MS,
  TERMINATION_GRACE_MS,
  resolveStageTimeouts,
} from "./config.mjs";
import { acquireCampaignLock, CampaignLockError } from "./lock.mjs";
import { validateSceneDurations, validateSelection, SelectionValidationError } from "./selection.mjs";
import { verifyCampaignPackage, PackageVerificationError } from "./package-verify.mjs";
import { RenderVerificationError } from "./render.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(scriptDirectory, "../../..");
export const DEFAULT_OUT_ROOT = path.join(PROJECT_ROOT, "exports", "campaigns");
export const DEFAULT_LOCK_PATH = path.join(PROJECT_ROOT, "services", "orchestrator", ".campaign.lock");
const RENDERER_DIRECTORY = path.join(PROJECT_ROOT, "apps", "renderer");
const DEFAULT_USAGE_FILE = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "creative-usage.json");
const MUSIC_CATALOG_FILE = path.join(PROJECT_ROOT, "services", "orchestrator", "data", "music-catalog.json");
// Tests must not mutate the production learning history.
const HISTORY_ROOT = process.env.NODE_TEST_CONTEXT
  ? tmpdir()
  : path.join(PROJECT_ROOT, "services", "orchestrator", "data");
const HISTORY_RUN_SUFFIX = process.env.NODE_TEST_CONTEXT ? `-${process.pid}` : "";
const CAMPAIGN_HISTORY_FILE = path.join(HISTORY_ROOT, `campaign-history${HISTORY_RUN_SUFFIX}.json`);
const TREND_HISTORY_FILE = path.join(HISTORY_ROOT, `trend-history${HISTORY_RUN_SUFFIX}.json`);
const DEFAULT_BRAND = "clearskin-ai";
const BRAND_ID = /^[a-z0-9][a-z0-9-]*$/;

async function writeJson(file, value) {
  await writeJsonAtomic(file, value);
}

async function writeText(file, value) {
  await writeFileAtomic(file, value);
}

function stagingToken(now) {
  return `${now.getTime()}-${process.pid}-${randomUUID().slice(0, 8)}`;
}

/**
 * Removes abandoned staging directories and recovers orphaned backups.
 *
 * Only called while the campaign lock is held, so no other campaign can be
 * writing these directories. A backup whose final package is missing is
 * restored; a backup whose final package exists is deleted.
 */
export async function cleanupOrphans({
  outRoot,
  campaignId,
  now = new Date(),
  maxAgeMs = STAGING_ORPHAN_MAX_AGE_MS,
  logger = () => {},
}) {
  let entries;

  try {
    entries = await readdir(outRoot, { withFileTypes: true });
  } catch {
    return { removedStaging: 0, restoredBackups: 0, removedBackups: 0 };
  }

  const stagingPrefix = `.${campaignId}.staging-`;
  const backupPrefix = `.${campaignId}.backup-`;
  const finalDirectory = path.join(outRoot, campaignId);
  const result = { removedStaging: 0, restoredBackups: 0, removedBackups: 0 };
  const stale = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith(stagingPrefix) && !entry.name.startsWith(backupPrefix)) continue;

    const full = path.join(outRoot, entry.name);

    try {
      const info = await stat(full);
      if (now.getTime() - info.mtimeMs < maxAgeMs) continue;
      stale.push({ full, name: entry.name });
    } catch {
      // The directory disappeared; nothing to recover.
    }
  }

  for (const entry of stale) {
    if (entry.name.startsWith(stagingPrefix)) {
      await removeTree(entry.full);
      result.removedStaging += 1;
      logger(`Removed abandoned staging directory ${entry.name}.`);
      continue;
    }

    if (await pathExists(finalDirectory)) {
      await removeTree(entry.full);
      result.removedBackups += 1;
      logger(`Removed stale backup ${entry.name}; the final package exists.`);
    } else {
      await renameWithRetry(entry.full, finalDirectory);
      result.restoredBackups += 1;
      logger(`Restored orphaned backup ${entry.name} to ${campaignId}.`);
    }
  }

  return result;
}

/**
 * Promotes staging with a Windows-safe backup dance.
 *
 * Existing package -> backup, staging -> final, backup deleted. If the second
 * rename fails, the backup is moved back. Nothing outside the campaign's own
 * directories is touched.
 */
export async function commitStaging({
  stagingDirectory,
  finalDirectory,
  backupDirectory,
  logger = () => {},
}) {
  let backupCreated = false;

  try {
    if (await pathExists(finalDirectory)) {
      await removeTree(backupDirectory);
      await renameWithRetry(finalDirectory, backupDirectory);
      backupCreated = true;
      logger(`Previous package moved aside: ${path.basename(backupDirectory)}`);
    }

    await renameWithRetry(stagingDirectory, finalDirectory);
  } catch (error) {
    if (backupCreated && !(await pathExists(finalDirectory))) {
      try {
        await renameWithRetry(backupDirectory, finalDirectory);
        logger("Promotion failed; the previous package was restored.");
      } catch (restoreError) {
        throw new Error(
          `Campaign promotion failed and the previous package could not be restored: ` +
            `${restoreError.message}. Backup retained at ${backupDirectory}. ` +
            `Original error: ${error.message}`,
        );
      }
    }

    throw error;
  }

  if (backupCreated) {
    try {
      await removeTree(backupDirectory);
    } catch (error) {
      logger(`WARNING: could not remove backup ${backupDirectory}: ${error.message}`);
    }
  }

  return { promoted: true, backupCreated };
}

/**
 * Runs a complete campaign. A failure never destroys a previously successful
 * package: all writes happen in staging and promotion is atomic per directory.
 *
 * @param {object} input
 * @param {object} input.brief          raw campaign brief object
 * @param {string} [input.briefPath]    source path, recorded for reproducibility
 * @param {string} [input.outRoot]
 * @param {object} [input.options]      { count, offline, researchFile, skipMedia, skipRender, overwrite, includeFaceZones, timeouts, allowForeignSelection, allowStaleSelection, allowUnverifiedRender, acquire, maxDownloads }
 * @param {object} [input.deps]         stage overrides for tests
 * @param {Date}   [input.now]
 * @param {Function} [input.logger]
 * @param {string} [input.lockPath]     campaign lock file
 */
export async function runCampaign({
  brief: rawBrief,
  briefPath = null,
  outRoot = DEFAULT_OUT_ROOT,
  options = {},
  deps = {},
  now = new Date(),
  logger = console.log,
  lockPath = DEFAULT_LOCK_PATH,
} = {}) {
  const brandId = typeof rawBrief?.brand === "string" && rawBrief.brand.trim()
    ? rawBrief.brand.trim()
    : DEFAULT_BRAND;

  // The brand id becomes a filename before any profile is validated, so it is
  // checked against the slug contract first.
  if (!BRAND_ID.test(brandId)) {
    throw new CampaignInputError(
      `brand "${brandId}" is not a valid brand id (lowercase a-z, 0-9, hyphens only).`,
      ["brand"],
    );
  }

  const resolvedDeps = {
    loadBrand,
    gatherResearch,
    probeMediaAvailability,
    runAcquisitionWorkflow,
    runMediaStages,
    readSelection,
    assertRenderable,
    runRenderStage,
    collectRenderArtifacts,
    probeVideo,
    verifyRender,
    verifyPackage: verifyCampaignPackage,
    validateSelection,
    validateSceneDurations,
    writeJson,
    writeText,
    loadCreativeSource,
    getEligibleCreativeAssets,
    selectCreativeSequence,
    materializeCreativeSelection,
    ensureCreativeAudioAssets,
    copyAudioForReview,
    extractAudioForReview,
    buildBrandAudio,
    loadUsageHistory,
    buildFreshnessContext,
    summarizeFreshness,
    recordCreativeUsage,
    measureAudioLevels,
    buildCreativeQuality,
    assertCreativeQuality,
    ...deps,
  };

  const timeouts = resolveStageTimeouts({ overrides: options.timeouts ?? {} });
  const brand = await resolvedDeps.loadBrand(PROJECT_ROOT, brandId);
  const brief = validateBrief(rawBrief, { brand, now });
  const packageDirectory = path.join(outRoot, brief.campaignId);

  if (options.acquire && options.skipMedia) {
    throw new CampaignInputError(
      "--acquire cannot be combined with --skip-media: acquisition refreshes the media pipeline.",
      ["acquire", "skipMedia"],
    );
  }

  const campaignHistoryFile = options.campaignHistoryFile
    ? path.resolve(options.campaignHistoryFile)
    : CAMPAIGN_HISTORY_FILE;
  const trendHistoryFile = options.trendHistoryFile
    ? path.resolve(options.trendHistoryFile)
    : TREND_HISTORY_FILE;

  const lock = await acquireCampaignLock({ lockPath, now, logger });
  let stagingDirectory = null;
  let backupDirectory = null;
  let signalReleased = false;

  // An interrupted run must not leave a stale lock for the next operator. The
  // lock is released asynchronously before the process exits; if the process
  // is killed outright, the dead-PID recovery path handles it.
  const releaseOnSignal = (signal) => {
    if (signalReleased) return;
    signalReleased = true;
    logger(`\nReceived ${signal}; releasing the campaign lock before exit.`);
    lock.release().finally(() => {
      process.exitCode = signal === "SIGINT" ? 130 : 143;
      process.exit();
    });
  };

  process.once("SIGINT", releaseOnSignal);
  process.once("SIGTERM", releaseOnSignal);

  try {
    await cleanupOrphans({
      outRoot,
      campaignId: brief.campaignId,
      now,
      maxAgeMs: options.orphanMaxAgeMs ?? STAGING_ORPHAN_MAX_AGE_MS,
      logger,
    });

    if ((await pathExists(packageDirectory)) && !options.overwrite) {
      throw new Error(
        `Campaign package already exists: ${packageDirectory}. Pass --overwrite to replace it.`,
      );
    }

    const token = stagingToken(now);
    stagingDirectory = path.join(outRoot, `.${brief.campaignId}.staging-${token}`);
    backupDirectory = path.join(outRoot, `.${brief.campaignId}.backup-${token}`);

    await mkdir(stagingDirectory, { recursive: true });

    logger(`\nSOCIAL AI STUDIO - CAMPAIGN ${brief.campaignId}`);
    logger("------------------------------------------------");
    logger(`Brand: ${brief.brandName} | Topic: ${brief.productOrTopic}`);
    logger(`Objective: ${brief.objective} | Platforms: ${brief.platforms.join(", ")}`);
    logger(`Package: ${packageDirectory}`);
    logger(`Staging: ${stagingDirectory}`);

    await resolvedDeps.writeJson(path.join(stagingDirectory, "brief.json"), brief);

    let campaignStatus = createCampaignStatus({ campaignId: brief.campaignId, now });
    const writeCampaignStatus = async () => {
      await resolvedDeps.writeJson(
        path.join(stagingDirectory, "campaign-status.json"),
        campaignStatus,
      );
    };
    await writeCampaignStatus();

    const campaignHistory = await loadCampaignHistory(campaignHistoryFile);

    logger("\n[1/7] Research");
    const research = await resolvedDeps.gatherResearch({
      brief,
      offline: Boolean(options.offline),
      researchFile: options.researchFile ?? null,
      now,
    });
    await resolvedDeps.writeJson(path.join(stagingDirectory, "research.json"), research);
    logger(
      `Research status: ${research.status} (${research.itemCount} item(s), ${research.sources.filter((source) => source.status === "ok").length} source(s) ok)`,
    );

    const trendHistory = await loadTrendHistory(trendHistoryFile);
    const trendIntelligence = buildTrendIntelligence({
      research,
      category: brief.category,
      topic: brief.productOrTopic,
      platform: brief.platforms[0],
      now,
      history: trendHistory,
    });
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "trend-intelligence.json"),
      trendIntelligence,
    );
    logger(
      `Trend intelligence: ${trendIntelligence.verifiedTrends.length} verified, ` +
        `${trendIntelligence.emergingSignals.length} emerging, ` +
        `${trendIntelligence.editorialSuggestions.length} editorial; ` +
        `platform observations ${trendIntelligence.platformObservations.map((entry) => `${entry.platform}:${entry.status}`).join(", ")}`,
    );

    let stages = [];
    let acquisition = null;

    if (options.acquire) {
      logger("[2/7] Autonomous media acquisition");

      const acquisitionRun = await resolvedDeps.runAcquisitionWorkflow({
        category: brief.category,
        queries: brief.researchQueries,
        logger,
        timeouts,
        graceMs: TERMINATION_GRACE_MS,
        maxDownloads: options.maxDownloads ?? null,
      });

      stages.push(...(acquisitionRun.stages ?? []));
      acquisition = acquisitionRun.report ?? null;

      if (!acquisition) {
        throw new Error("Acquisition did not produce a report; refusing to continue.");
      }

      await resolvedDeps.writeJson(
        path.join(stagingDirectory, "acquisition.json"),
        acquisition,
      );

      logger(
        `Acquired ${acquisition.downloaded} clip(s); ` +
          `${acquisition.duplicates} duplicate(s), ` +
          `${acquisition.rejected?.unknownCreator ?? 0} unknown-creator candidate(s) rejected.`,
      );
    }

    logger(`[${options.acquire ? "3/7" : "2/7"}] Media availability probe (read-only)`);
    const availability = await resolvedDeps.probeMediaAvailability({
      category: brief.category,
    });
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "media-availability.json"),
      availability,
    );
    logger(
      availability.available
        ? `Eligible clips: ${availability.eligibleCount} of ${availability.categoryAssets} ${brief.category} asset(s)`
        : `Media unavailable: ${availability.reason}`,
    );

    logger(`[${options.acquire ? "4/7" : "3/7"}] Concept generation and selection`);
    const conceptPlan = planConcepts({
      brief,
      brand,
      research,
      eligibleClipCount: availability.eligibleCount,
      count: options.count ?? 3,
      date: now.toISOString().slice(0, 10),
      history: campaignHistory,
      now,
    });
    await resolvedDeps.writeJson(path.join(stagingDirectory, "concepts.json"), conceptPlan);
    campaignStatus = transitionCampaignStatus({
      status: campaignStatus,
      next: "concepts",
      now,
      reason: `${conceptPlan.candidates.length} differentiated concepts generated; ${conceptPlan.rejectedDuplicates.length} duplicate(s) removed`,
    });
    await writeCampaignStatus();

    const selected = conceptPlan.selection.selected;
    logger(`Selected: ${selected.id} (${selected.evaluation.score}/100)`);
    for (const alternative of conceptPlan.selection.alternatives) {
      logger(`  rejected: ${alternative.id} — ${alternative.rejectionReason}`);
    }

    logger(`[${options.acquire ? "5/7" : "4/7"}] Script, scenes and platform copy`);
    let { script, platformCopy: basePlatformCopy } = buildScriptPackage({
      concept: selected,
      brief,
      brand,
    });
    let platformCopy = basePlatformCopy;
    await resolvedDeps.writeJson(path.join(stagingDirectory, "script.json"), script);
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "platform-copy.json"),
      platformCopy,
    );

    for (const warning of script.copyWarnings) logger(`WARNING: ${warning}`);

    let creativePlan = null;
    let creativeSource = null;
    let creativeMedia = null;
    let audioDesign = null;
    let audioConfig = null;
    let audioReviewFiles = [];
    let freshnessContext = null;
    let frameSignatures = null;
    let musicSelection = null;
    let musicProvenance = null;
    const usageFile = options.usageFile
      ? path.resolve(options.usageFile)
      : DEFAULT_USAGE_FILE;

    if (options.creative) {
      logger("Creative planning: format, story, casting and sound direction");
      creativeSource = await resolvedDeps.loadCreativeSource({
        dataDirectory: path.join(PROJECT_ROOT, "services", "content-engine", "data"),
      });

      frameSignatures = await loadFrameSignatures(FRAME_SIGNATURE_FILE);

      const usageHistory = await resolvedDeps.loadUsageHistory(usageFile);
      const cooldownDays = Number.isFinite(Number(options.cooldownDays))
        ? Math.max(0, Number(options.cooldownDays))
        : Number(process.env.CREATIVE_FOOTAGE_COOLDOWN_DAYS) || DEFAULT_COOLDOWN_DAYS;
      freshnessContext = resolvedDeps.buildFreshnessContext({
        history: usageHistory,
        now,
        cooldownDays,
      });

      const eligibleCreativeAssets = getEligibleCreativeAssets({
        catalogueAssets: creativeSource.catalogueAssets,
        motionReport: creativeSource.motionReport,
        category: brief.category,
      });

      creativePlan = buildCreativePlan({
        brief,
        brand,
        concept: selected,
        research,
        scenes: script.scenes,
        assets: eligibleCreativeAssets,
        endCardDuration: script.endCard.durationSeconds,
        history: campaignHistory,
        now,
      });

      script = applyCreativePlanToScript({ script, plan: creativePlan });

      const musicCatalogue = await loadMusicCatalogue({ file: MUSIC_CATALOG_FILE });
      const recentTracks = recentMusicUse(campaignHistory, { now, days: 45 });
      const rejectedTracks = [];
      for (let attempt = 0; attempt <= musicCatalogue.tracks.length; attempt += 1) {
        musicSelection = selectMusicTrack({
          catalogue: musicCatalogue,
          formatId: creativePlan.format.id,
          platform: selected.platform,
          durationSeconds: creativePlan.pacing.totalDurationSeconds,
          recentTrackIds: [
            ...recentTracks,
            ...rejectedTracks.map((entry) => ({ trackId: entry.trackId, at: now.toISOString() })),
          ],
          now,
        });

        if (musicSelection.mode !== "real") break;

        const integrity = await verifyTrackFile(musicSelection.track, { baseDirectory: PROJECT_ROOT });
        if (integrity.ok) break;

        rejectedTracks.push({ trackId: musicSelection.track.trackId, reason: integrity.reason });
        logger(`Music file rejected: ${musicSelection.track.trackId} — ${integrity.reason}`);

        if (rejectedTracks.length >= musicCatalogue.tracks.length) {
          musicSelection = {
            ...musicSelection,
            mode: "synthesized",
            track: null,
            eligible: false,
            reasons: [
              ...musicSelection.reasons,
              ...rejectedTracks.map((entry) => `Rejected ${entry.trackId}: ${entry.reason}`),
            ],
            integrityFailure: rejectedTracks.map((entry) => `${entry.trackId}: ${entry.reason}`).join("; "),
          };
          break;
        }
      }

      const musicMix = musicSelection.mode === "real"
        ? buildMusicMix({
            track: musicSelection.track,
            direction: creativePlan.audio,
            durationSeconds: creativePlan.pacing.totalDurationSeconds,
            formatId: creativePlan.format.id,
          })
        : null;
      musicSelection = { ...musicSelection, mix: musicMix };
      musicProvenance = buildMusicProvenance({
        track: musicSelection.track,
        selection: musicSelection,
        mix: musicMix,
        platform: selected.platform,
      });
      creativePlan.music = {
        mode: musicSelection.mode,
        platform: musicSelection.platform,
        score: musicSelection.score,
        threshold: musicSelection.threshold ?? null,
        reasons: musicSelection.reasons,
        rejected: musicSelection.rejected,
        mix: musicMix,
        provenance: musicProvenance,
      };

      logger(
        musicSelection.mode === "real"
          ? `Music: ${musicSelection.track.title} — ${musicSelection.track.artist} (${musicSelection.track.source}, ${musicSelection.score}/100 fit)`
          : `Music: synthesized fallback — ${musicSelection.reasons.join(" ")}`,
      );

      await resolvedDeps.writeJson(path.join(stagingDirectory, "script.json"), script);

      logger(`Creative format: ${creativePlan.format.label} (${creativePlan.format.score})`);
      logger(`Story structure: ${creativePlan.storyArc.structure}`);
      for (const alternative of creativePlan.formatAlternatives) {
        logger(`  not selected: ${alternative.id} — ${alternative.rejectionReason}`);
      }

      await resolvedDeps.writeJson(path.join(stagingDirectory, "creative-plan.json"), creativePlan);
      campaignStatus = transitionCampaignStatus({
        status: campaignStatus,
        next: "planned",
        now,
        reason: "creative format, story, footage policy, music and platform copy planned",
      });
      await writeCampaignStatus();
    } else {
      campaignStatus = transitionCampaignStatus({
        status: campaignStatus,
        next: "planned",
        now,
        reason: "non-creative campaign plan prepared",
      });
      await writeCampaignStatus();
    }

    logger(`[${options.acquire ? "6/7" : "5/7"}] Media selection and renderer sync`);
    let selection;
    let mediaLogWritten = false;

    if (options.creative) {
      // Campaigns in the same phase (e.g. clearskin-72-*) must not share the
      // same clip merely to finish their demonstrations. This is stricter than
      // freshness and is applied only when enough eligible clips remain.
      const phasePrefix = `${brief.campaignId.split("-").slice(0, 2).join("-")}-`;
      const crossBrandAvoid = options.avoidAssetsFile
        ? await readFile(path.resolve(options.avoidAssetsFile), "utf8")
            .then((text) => JSON.parse(text))
            .catch(() => [])
        : [];
      const phaseAvoidFiles = [...new Set([
        ...(Array.isArray(crossBrandAvoid) ? crossBrandAvoid : []),
        ...(campaignHistory.campaigns ?? [])
          .filter((entry) => entry.campaignId?.startsWith(phasePrefix) && entry.campaignId !== brief.campaignId)
          .flatMap((entry) => (entry.assets ?? []).map((asset) => asset.filename))
          .filter(Boolean),
      ])];

      const casting = resolvedDeps.selectCreativeSequence({
        catalogueAssets: creativeSource.catalogueAssets,
        motionReport: creativeSource.motionReport,
        category: brief.category,
        scenes: script.scenes,
        requirements: creativePlan.footageRequirements,
        recentFiles: [
          ...(creativeSource.recentFiles instanceof Set
            ? [...creativeSource.recentFiles]
            : creativeSource.recentFiles ?? []),
          ...recentFootageUse(campaignHistory, { now, days: 45 }).map((entry) => entry.filename),
        ],
        freshness: freshnessContext,
        footagePolicy: creativePlan.footagePolicy,
        frameSignatures,
        phaseAvoidFiles,
      });

      if (casting.phaseFootageAvoidance?.requested > 0) {
        logger(
          `Same-phase footage avoidance: ${casting.phaseFootageAvoidance.applied ? "applied" : "fell back"} ` +
            `(${casting.phaseFootageAvoidance.excluded.length} clip(s) excluded).`,
        );
      }

      selection = casting.selection;
      const materialized = await resolvedDeps.materializeCreativeSelection({
        selection,
        stagingDirectory,
        rendererDirectory: RENDERER_DIRECTORY,
      });

      creativeMedia = {
        ...casting,
        manifestPath: materialized.manifestPath,
        manifest: materialized.manifest,
      };

      creativePlan.hook.openingVisual.selectedClip = casting.casting[0]?.filename ?? null;
      creativePlan.freshness = resolvedDeps.summarizeFreshness({
        context: freshnessContext,
        selection,
        casting: casting.casting,
      });
      creativePlan.footageSelection = {
        mode: "creative-sequence",
        casting: casting.casting,
        diversity: casting.diversity,
        footagePolicy: casting.footagePolicy,
        phaseFootageAvoidance: casting.phaseFootageAvoidance,
        freshness: creativePlan.freshness,
        rejected: casting.rejected,
        manifest: "creative-media.json",
      };
      await resolvedDeps.writeJson(path.join(stagingDirectory, "creative-plan.json"), creativePlan);

      logger(
        `Creative cast: ${casting.selection.assets.map((asset) => `${asset.filename} (${asset.creator})`).join(", ")}`,
      );
      logger(`Creator diversity: ${casting.diversity.uniqueCreators}/${casting.selection.assets.length} unique`);

      stages.push({
        label: "Creative casting",
        exitCode: 0,
        output: JSON.stringify({ casting: casting.casting, diversity: casting.diversity }, null, 2),
      });

      await mkdir(path.join(stagingDirectory, "logs"), { recursive: true });
      await resolvedDeps.writeText(
        path.join(stagingDirectory, "logs", "media.log"),
        stages.map((stage) => `### ${stage.label}\n${stage.output ?? "(no output)"}\n`).join("\n"),
      );
      mediaLogWritten = true;
    } else if (options.skipMedia) {
      selection = await resolvedDeps.readSelection();
      logger("Media stages skipped; using the existing selection.");
    } else {
      const mediaRun = await resolvedDeps.runMediaStages({
        category: brief.category,
        includeFaceZones: options.includeFaceZones !== false,
        logger,
        timeouts,
        graceMs: TERMINATION_GRACE_MS,
      });
      stages.push(...(mediaRun.stages ?? []));
      selection = mediaRun.selection;

      const mediaLog = stages
        .map((stage) => `### ${stage.label}\n${stage.output ?? "(no output)"}\n`)
        .join("\n");
      await mkdir(path.join(stagingDirectory, "logs"), { recursive: true });
      await resolvedDeps.writeText(
        path.join(stagingDirectory, "logs", "media.log"),
        mediaLog,
      );
      mediaLogWritten = true;
    }

    if (stages.some((stage) => stage.timedOut)) {
      throw new Error("A media stage timed out; refusing to build a campaign package.");
    }

    if (options.creative && creativePlan) {
      audioDesign = await resolvedDeps.ensureCreativeAudioAssets({
        directory: path.join(RENDERER_DIRECTORY, "audio", "generated"),
        duration: Math.ceil(creativePlan.pacing.totalDurationSeconds) + 2,
        bedVariation: creativePlan.audio.bedVariation,
        music: musicSelection,
        now,
      });
      audioConfig = resolvedDeps.buildBrandAudio({
        direction: creativePlan.audio,
        files: audioDesign.files,
        music: musicSelection,
        durationSeconds: creativePlan.pacing.totalDurationSeconds,
      });

      await mkdir(path.join(stagingDirectory, "audio"), { recursive: true });
      audioReviewFiles = await resolvedDeps.copyAudioForReview({
        files: audioDesign.files,
        destinationDirectory: path.join(stagingDirectory, "audio"),
      });
      await resolvedDeps.writeJson(
        path.join(stagingDirectory, "audio", "creative-audio-provenance.json"),
        audioDesign.provenance,
      );
    }

    resolvedDeps.assertRenderable(selection);

    const selectionCheck = resolvedDeps.validateSelection({
      selection,
      brief,
      requireFresh: Boolean(options.skipMedia),
      allowForeignSelection: Boolean(options.allowForeignSelection),
      allowStaleSelection: Boolean(options.allowStaleSelection),
      now,
    });

    for (const warning of selectionCheck.warnings) logger(`WARNING: ${warning}`);

    const mediaSelection = {
      ...summariseSelection(selection),
      selectionHash: selectionCheck.selectionHash,
      selectionGeneratedAt: selectionCheck.selectionGeneratedAt,
      selectionAgeMs: selectionCheck.ageMs,
      selectionWarnings: selectionCheck.warnings,
    };
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "media-selection.json"),
      mediaSelection,
    );

    // A scene longer than its clip would silently shorten the final video.
    resolvedDeps.validateSceneDurations({
      scenes: script.scenes,
      assets: selection.assets,
    });

    // Attribution is derived from the selected clips only, after selection, so
    // the caption, summary and render use exactly the footage that is rendered.
    const attribution = buildAttribution(selection.assets);
    platformCopy = applyAttributionToPlatformCopy(platformCopy, attribution);

    const musicCredit = musicAttributionBlock(musicSelection?.track);
    if (musicCredit) {
      platformCopy = {
        ...platformCopy,
        musicAttribution: {
          required: true,
          text: musicSelection.track.attributionText,
        },
        platforms: Object.fromEntries(
          Object.entries(platformCopy.platforms ?? {}).map(([platform, copy]) => [
            platform,
            {
              ...copy,
              caption: `${copy.caption.trimEnd()}\n\n${musicCredit}`,
              characterCount: copy.caption.trimEnd().length + 2 + musicCredit.length,
              musicAttributionIncluded: true,
            },
          ]),
        ),
      };
    } else {
      platformCopy = {
        ...platformCopy,
        musicAttribution: {
          required: false,
          text: musicSelection?.track?.attributionText ?? null,
        },
      };
    }

    // The initial copy was written before selection; replace it with the
    // attributed version now that the actual clips are known.
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "platform-copy.json"),
      platformCopy,
    );

    const campaignBrand = buildCampaignBrandProfile({
      brand,
      brief,
      script,
      platformCopy,
      creativePlan,
      audioConfig,
    });
    const campaignBrandPath = path.join(stagingDirectory, "brand", "campaign-brand.json");
    await resolvedDeps.writeJson(campaignBrandPath, campaignBrand);

    logger(`[${options.acquire ? "7/7" : "6/7"}] Production render`);
    let render = null;
    campaignStatus = transitionCampaignStatus({
      status: campaignStatus,
      next: "production",
      now,
      reason: "planned package handed to the renderer",
    });
    await writeCampaignStatus();

    if (options.skipRender) {
      logger("Render skipped by request.");
    } else {
      const result = await resolvedDeps.runRenderStage({
        rendererDirectory: RENDERER_DIRECTORY,
        brandProfilePath: campaignBrandPath,
        platform: selected.platform,
        outputStem: campaignBrand.outputStem,
        mediaManifestPath: creativeMedia?.manifestPath ?? null,
        logger,
        timeoutMs: timeouts.renderMs,
        graceMs: TERMINATION_GRACE_MS,
      });

      const artifacts = await resolvedDeps.collectRenderArtifacts({
        outputPath: result.outputPath,
        provenancePath: result.provenancePath,
        destinationDirectory: path.join(stagingDirectory, "render"),
      });

      const frame = resolvePlatform(
        selected.platform,
        brand.defaultAspect ?? "9:16",
      ).frame;

      const verification = await resolvedDeps.verifyRender({
        videoPath: artifacts.video,
        provenancePath: artifacts.provenance,
        probe: (file) => resolvedDeps.probeVideo(file, { timeoutMs: timeouts.ffprobeMs }),
        expectedDurationSeconds: script.totalDurationSeconds,
        expectedWidth: frame.width,
        expectedHeight: frame.height,
        expectedFrameRate: 30,
        expectedAttributionFilenames: selection.assets
          .filter((asset) => asset.apiAttributionRequired === true)
          .map((asset) => asset.filename),
        allowUnverifiedRender: Boolean(options.allowUnverifiedRender),
        campaignBrand,
        platform: selected.platform,
      });

      const properties = verification.properties;

      await mkdir(path.join(stagingDirectory, "logs"), { recursive: true });
      await resolvedDeps.writeText(
        path.join(stagingDirectory, "logs", "render.log"),
        result.log ?? "",
      );

      render = {
        videoFile: `render/${artifacts.videoName}`,
        videoName: artifacts.videoName,
        provenanceFile: artifacts.provenanceName
          ? `render/${artifacts.provenanceName}`
          : null,
        provenanceName: artifacts.provenanceName,
        // Diagnostic only: the renderer's own output path, outside the package.
        sourceVideoFile: result.outputPath,
        durationMs: result.durationMs,
        timeoutMs: result.timeoutMs ?? timeouts.renderMs,
        properties,
        verified: true,
        verificationChecks: verification.checks,
        verification: properties
          ? `ffprobe: ${properties.width}x${properties.height}, ${properties.frameRate} fps, ` +
            `${properties.durationSeconds}s, ${properties.codec}/${properties.pixelFormat}, ${properties.bytes} bytes`
          : "ffprobe unavailable; render accepted only by an explicit attended-preview override",
      };

      logger(
        `Rendered and verified: ${artifacts.videoName}${properties ? ` (${properties.width}x${properties.height}, ${properties.durationSeconds}s)` : ""}`,
      );

      if (options.creative && creativePlan) {
        const mix = await resolvedDeps.extractAudioForReview({
          videoPath: artifacts.video,
          outputPath: path.join(stagingDirectory, "audio", "final-mix.wav"),
        });
        audioReviewFiles.push({ kind: "mix", file: path.basename(mix.file), packagePath: mix.packagePath });

        const audioLevels = resolvedDeps.measureAudioLevels(artifacts.video);
        const quality = resolvedDeps.buildCreativeQuality({
          plan: creativePlan,
          selection,
          casting: creativeMedia.casting,
          renderSidecar: verification.sidecar,
          audioLevels,
          // Creative-frame repetition already comes from the persisted usage
          // history. The content engine's legacy selection history is not a
          // second creative cooldown and must not double-penalise freshness.
          recentFiles: [],
          freshness: creativePlan.freshness,
          music: musicSelection,
          audioProvenance: musicProvenance,
          platform: normalizePlatform(selected.platform) ?? selected.platform,
          humanListeningReview: "pending",
          now,
        });

        resolvedDeps.assertCreativeQuality(quality);
        await resolvedDeps.writeJson(path.join(stagingDirectory, "creative-quality.json"), quality);

        render.creativeQuality = quality;
        logger(`Creative quality: ${quality.overall}/100 (${quality.grade})`);
        for (const weakness of quality.weaknesses) logger(`WARNING: ${weakness}`);
      }
    }

    campaignStatus = transitionCampaignStatus({
      status: campaignStatus,
      next: "quality_review",
      now,
      reason: render ? "render and creative quality checks completed" : "render skipped; quality review is incomplete",
    });
    await writeCampaignStatus();

    const approval = buildApproval({
      campaignBrand,
      catalogueAssets: availability.assets ?? [],
      selection,
      platform: selected.platform,
      now,
    });
    await resolvedDeps.writeJson(path.join(stagingDirectory, "approval.json"), approval);

    campaignStatus = transitionCampaignStatus({
      status: campaignStatus,
      next: "approval_required",
      now,
      reason: "automation finished; explicit human approval is required and publishing remains disabled",
    });
    await writeCampaignStatus();

    const generatedAt = now.toISOString();
    const runId = `${brief.briefHash}-${generatedAt.replace(/[:.]/g, "-")}`;
    const historyRecord = {
      campaignId: brief.campaignId,
      at: generatedAt,
      status: "approval_required",
      objective: brief.objective,
      topic: brief.productOrTopic,
      platforms: brief.platforms,
      format: creativePlan?.format?.id ?? null,
      conceptId: selected.id,
      angleId: creativePlan?.scriptCopy?.pinnedAngleId ?? null,
      structure: creativePlan?.storyArc?.structure ?? null,
      hookText: creativePlan?.hook?.text ?? null,
      conceptHookText: selected.hook?.text ?? null,
      scriptHeadlines: (creativePlan?.storyArc?.beats ?? script.scenes ?? []).map((beat) => beat.headline),
      scriptSignatures: creativePlan?.scriptCopy?.signatures ?? null,
      scriptStructureKey: creativePlan?.scriptCopy?.signatures?.structures?.[0] ?? null,
      scriptClaims: creativePlan?.scriptCopy?.claims ?? null,
      assets: (creativeMedia?.manifest?.assets ?? selection?.assets ?? []).map((asset) => ({
        filename: asset.filename,
        creator: asset.creator ?? null,
        shotSignature: asset.shotSignature ?? null,
      })),
      musicTrackIds: musicProvenance?.trackId ? [musicProvenance.trackId] : [],
      publishingEnabled: false,
      schedulingEnabled: false,
    };
    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "campaign-history-record.json"),
      historyRecord,
    );

    const execution = {
      mode: "transactional-staging",
      staging: {
        directory: path.basename(stagingDirectory),
        sameFilesystemAsPackage: true,
        promotedOnlyAfterVerification: true,
      },
      timeouts,
      terminationGraceMs: TERMINATION_GRACE_MS,
      ffprobeTimeoutMs: timeouts.ffprobeMs,
      acquisition: acquisition
        ? {
            requested: true,
            downloaded: acquisition.downloaded,
            duplicates: acquisition.duplicates,
            rejected: acquisition.rejected,
            stoppedReason: acquisition.stoppedReason,
            report: "acquisition.json",
          }
        : { requested: false },
      creative: options.creative
        ? {
            requested: true,
            format: creativePlan?.format?.id ?? null,
            plan: "creative-plan.json",
            manifest: creativeMedia ? "creative-media.json" : null,
            audioProvenance: audioDesign ? "audio/creative-audio-provenance.json" : null,
            audioReviewFiles: audioReviewFiles.map((entry) => entry.packagePath),
            quality: render?.creativeQuality ? "creative-quality.json" : null,
            freshness: creativePlan?.freshness ?? null,
            music: musicProvenance,
          }
        : { requested: false },
      mediaStages: stages.map((stage) => ({
        label: stage.label,
        exitCode: stage.exitCode ?? null,
        durationMs: stage.durationMs ?? null,
        timeoutMs: stage.timeoutMs ?? null,
        timedOut: Boolean(stage.timedOut),
        skipped: Boolean(stage.skipped),
        reason: stage.reason ?? null,
      })),
      render: render
        ? {
            durationMs: render.durationMs,
            timeoutMs: render.timeoutMs,
            timedOut: false,
          }
        : null,
      lock: {
        path: lockPath,
        pid: lock.record.pid,
        hostname: lock.record.hostname,
        acquiredAt: lock.record.startedAt,
      },
      selection: {
        hash: selectionCheck.selectionHash,
        generatedAt: selectionCheck.selectionGeneratedAt,
        ageMs: selectionCheck.ageMs,
        reused: Boolean(options.skipMedia),
        warnings: selectionCheck.warnings,
      },
    };

    const manifest = buildCampaignManifest({
      brief,
      research,
      conceptPlan,
      script,
      platformCopy,
      media: {
        availability,
        selection: mediaSelection,
        attribution,
        stages,
        acquisition,
        logWritten: mediaLogWritten,
      },
      render,
      approval,
      creative: options.creative
        ? {
            plan: creativePlan,
            media: creativeMedia,
            audio: { ...audioDesign, reviewFiles: audioReviewFiles },
            music: musicProvenance,
            musicSelection,
            quality: render?.creativeQuality ?? null,
          }
        : null,
      trendIntelligence,
      campaignStatus: campaignStatusSummary(campaignStatus),
      campaignHistory: {
        priorCampaigns: campaignHistory.campaigns.length,
        recentMusic: recentMusicUse(campaignHistory, { now, days: 45 }),
        record: "campaign-history-record.json",
      },
      historyRecord,
      generatedAt,
      runId,
      execution,
      options: {
        briefPath,
        researchFile: options.researchFile ?? null,
        offline: Boolean(options.offline),
        creative: Boolean(options.creative),
        cooldownDays: freshnessContext?.cooldownDays ?? null,
      },
    });

    await resolvedDeps.writeJson(
      path.join(stagingDirectory, "campaign-manifest.json"),
      manifest,
    );
    await resolvedDeps.writeText(
      path.join(stagingDirectory, "summary.md"),
      renderSummary(manifest),
    );

    // Every declared artifact, the re-read manifest and the fail-closed
    // approval state are verified before the package can be promoted.
    const packageVerification = await resolvedDeps.verifyPackage({
      packageDirectory: stagingDirectory,
      expectedCampaignId: brief.campaignId,
      requireRender: Boolean(render),
    });

    logger(`\nStaged package verified (${packageVerification.verifiedCount} file(s)).`);

    await commitStaging({
      stagingDirectory,
      finalDirectory: packageDirectory,
      backupDirectory,
      logger,
    });

    stagingDirectory = null;
    backupDirectory = null;

    if (research.itemCount > 0) {
      try {
        await recordTrendSnapshot({ file: trendHistoryFile, intelligence: trendIntelligence, now });
      } catch (error) {
        logger(`WARNING: could not record trend history: ${error.message}`);
      }
    }

    try {
      await recordCampaignHistory({ file: campaignHistoryFile, entry: historyRecord });
    } catch (error) {
      logger(`WARNING: could not record campaign history: ${error.message}`);
    }

    if (options.creative && creativePlan && selection) {
      try {
        await resolvedDeps.recordCreativeUsage({
          file: usageFile,
          entry: {
            campaignId: brief.campaignId,
            format: creativePlan.format.id,
            assets: selection.assets.map((asset) => ({
              filename: asset.filename,
              creator: asset.creator,
              shotSignature: asset.shotSignature,
              sourceUrl: asset.sourceUrl,
            })),
          },
          now,
        });
      } catch (error) {
        logger(`WARNING: could not record creative usage history: ${error.message}`);
      }
    }

    logger("\nCAMPAIGN PACKAGE COMPLETE");
    logger(`Package: ${packageDirectory}`);
    logger(`Manifest: ${path.join(packageDirectory, "campaign-manifest.json")}`);
    logger("Publishing: DISABLED (approval blocked, scheduling disabled)");

    return {
      campaignId: brief.campaignId,
      packageDirectory,
      manifest,
      render,
      approval,
      execution,
      packageVerification,
    };
  } catch (error) {
    if (stagingDirectory && (await pathExists(stagingDirectory))) {
      await removeTree(stagingDirectory).catch((cleanupError) => {
        logger(`WARNING: could not remove staging ${stagingDirectory}: ${cleanupError.message}`);
      });
    }

    if (
      backupDirectory &&
      (await pathExists(backupDirectory)) &&
      !(await pathExists(packageDirectory))
    ) {
      try {
        await renameWithRetry(backupDirectory, packageDirectory);
        logger("Restored the previous package after a failed campaign.");
      } catch (restoreError) {
        logger(
          `WARNING: previous package backup remains at ${backupDirectory}: ${restoreError.message}`,
        );
      }
    }

    throw error;
  } finally {
    process.removeListener("SIGINT", releaseOnSignal);
    process.removeListener("SIGTERM", releaseOnSignal);
    await lock.release();
  }
}

function usage() {
  return [
    "Usage: node src/campaign.mjs --brief <file> [options]",
    "",
    "  --brief <path>                Campaign brief JSON (required)",
    "  --out <dir>                   Package root (default: exports/campaigns)",
    "  --overwrite                   Replace an existing package after the replacement verifies",
    "  --offline                     Skip network research and label it unavailable",
    "  --research-file <p>           Reuse a saved research.json instead of fetching",
    "  --concepts <n>                Candidate concepts to generate (default: 3)",
    "  --acquire                     Run autonomous Pexels acquisition before selection",
    "  --max-downloads <n>           New clips to acquire for this campaign (1-10)",
          "  --creative                    Plan format/story/typography/audio and cast clips by scene purpose",
    "  --freshness-cooldown-days <n> Creative footage cooldown in days (default: 14)",
          "  --usage-file <path>           Creative usage history (default: services/orchestrator/data/creative-usage.json)",
      "  --history-file <path>         Campaign learning history (default: services/orchestrator/data/campaign-history.json)",
      "  --trend-history-file <path>   Trend snapshots for this history (default: services/orchestrator/data/trend-history.json)",
      "  --avoid-assets-file <path>    JSON array of footage filenames this brand must not reuse",
      "  --skip-media                  Reuse the existing selection (must match the brief)",
    "  --allow-foreign-selection     Accept a selection whose category differs from the brief",
    "  --allow-stale-selection       Accept a reused selection older than 7 days",
    "  --skip-render                 Build the plan and copy without rendering",
    "  --allow-unverified-render     Accept a render on a machine without ffprobe (attended preview)",
    "  --no-face-zones               Skip the optional face-zone hint",
    "  --lock-file <path>            Campaign lock file (default: services/orchestrator/.campaign.lock)",
    "  --help                        Show this message",
    "",
    "Timeouts (ms) can be set with CAMPAIGN_MEDIA_SELECTION_TIMEOUT_MS,",
    "CAMPAIGN_MEDIA_SYNC_TIMEOUT_MS, CAMPAIGN_FACE_ZONE_TIMEOUT_MS,",
    "CAMPAIGN_RENDER_TIMEOUT_MS and CAMPAIGN_FFPROBE_TIMEOUT_MS.",
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      brief: { type: "string" },
      out: { type: "string" },
      overwrite: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      "research-file": { type: "string" },
      concepts: { type: "string" },
      acquire: { type: "boolean", default: false },
      "max-downloads": { type: "string" },
      "skip-media": { type: "boolean", default: false },
      creative: { type: "boolean", default: false },
      "freshness-cooldown-days": { type: "string" },
      "usage-file": { type: "string" },
      "history-file": { type: "string" },
      "trend-history-file": { type: "string" },
      "avoid-assets-file": { type: "string" },
      "allow-foreign-selection": { type: "boolean", default: false },
      "allow-stale-selection": { type: "boolean", default: false },
      "skip-render": { type: "boolean", default: false },
      "allow-unverified-render": { type: "boolean", default: false },
      "no-face-zones": { type: "boolean", default: false },
      "lock-file": { type: "string" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(usage());
    return;
  }

  if (!values.brief) {
    console.error(usage());
    process.exitCode = 1;
    return;
  }

  const briefPath = path.resolve(values.brief);
  const rawBrief = JSON.parse(await readFile(briefPath, "utf8"));

  const count = values.concepts ? Number(values.concepts) : 6;

  if (!Number.isInteger(count) || count < 2 || count > 6) {
    throw new Error("--concepts must be an integer between 2 and 6.");
  }

  const maxDownloads = values["max-downloads"] ? Number(values["max-downloads"]) : null;

  if (maxDownloads !== null && (!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > 10)) {
    throw new Error("--max-downloads must be an integer between 1 and 10.");
  }

  const result = await runCampaign({
    brief: rawBrief,
    briefPath,
    outRoot: values.out ? path.resolve(values.out) : DEFAULT_OUT_ROOT,
    lockPath: values["lock-file"] ? path.resolve(values["lock-file"]) : DEFAULT_LOCK_PATH,
    options: {
      count,
      acquire: values.acquire,
      maxDownloads,
      offline: values.offline,
      researchFile: values["research-file"] ? path.resolve(values["research-file"]) : null,
      skipMedia: values["skip-media"],
      creative: values.creative,
      cooldownDays: values["freshness-cooldown-days"] ? Number(values["freshness-cooldown-days"]) : undefined,
      usageFile: values["usage-file"] ? path.resolve(values["usage-file"]) : null,
      campaignHistoryFile: values["history-file"] ? path.resolve(values["history-file"]) : null,
      trendHistoryFile: values["trend-history-file"] ? path.resolve(values["trend-history-file"]) : null,
      avoidAssetsFile: values["avoid-assets-file"] ? path.resolve(values["avoid-assets-file"]) : null,
      skipRender: values["skip-render"],
      includeFaceZones: !values["no-face-zones"],
      overwrite: values.overwrite,
      allowForeignSelection: values["allow-foreign-selection"],
      allowStaleSelection: values["allow-stale-selection"],
      allowUnverifiedRender: values["allow-unverified-render"],
    },
  });

  return result;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    const known = new Set([
      "CampaignInputError",
      "CampaignLockError",
      "SelectionValidationError",
      "SceneDurationError",
      "RenderVerificationError",
      "PackageVerificationError",
      "CreativeSequenceError",
      "CreativeFormatError",
      "CreativeQualityError",
      "StageTimeoutError",
    ]);

    if (known.has(error.name)) {
      console.error(`\nCAMPAIGN FAILED (${error.name}): ${error.message}`);
    } else if (error instanceof CampaignInputError) {
      console.error(`\nCAMPAIGN INPUT ERROR: ${error.message}`);
    } else {
      console.error(`\nCAMPAIGN FAILED: ${error.message}`);
    }

    process.exitCode = 1;
  });
}

export {
  CampaignLockError,
  SelectionValidationError,
  PackageVerificationError,
  RenderVerificationError,
  DEFAULT_STAGE_TIMEOUTS,
  validateSceneDurations,
};
