/**
 * Read-only index of campaign packages produced by the orchestrator.
 *
 * Nothing here writes to a package. The dashboard is a review surface over the
 * same self-describing exports the CLI produces, so a package created by the
 * CLI appears in the dashboard and vice versa.
 */
import path from "node:path";
import { readdir } from "node:fs/promises";

import { readJson, readText, safeStat, resolveInside } from "./fs-utils.mjs";

const PACKAGE_MARKERS = ["campaign-manifest.json", "brief.json", "campaign-status.json"];
const IGNORED_PACKAGE_PREFIXES = [".", "_"];

const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov"]);
const AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".m4a", ".aac"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".mjs", ".js", ".csv"]);

export function artifactKind(name) {
  const extension = path.extname(String(name)).toLowerCase();
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return "other";
}

function firstNumber(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function uniqueGates(approval) {
  const gates = new Map();

  for (const gate of approval?.openGates ?? []) {
    if (!gates.has(gate)) gates.set(gate, { gate, reasons: [] });
  }

  for (const blocker of approval?.blockers ?? []) {
    if (!blocker?.gate) continue;
    if (!gates.has(blocker.gate)) gates.set(blocker.gate, { gate: blocker.gate, reasons: [] });
    const entry = gates.get(blocker.gate);
    if (blocker.reason && entry.reasons.length < 4 && !entry.reasons.includes(blocker.reason)) {
      entry.reasons.push(blocker.reason);
    }
  }

  return [...gates.values()];
}

function summarizeAttribution(manifest) {
  const attribution = manifest?.media?.attribution;

  if (!attribution) return null;

  return {
    footage: attribution.footage ?? attribution.assets ?? [],
    music: attribution.music ?? null,
    text: attribution.text ?? null,
  };
}

async function walkArtifacts(directory, { limit = 250 } = {}) {
  const artifacts = [];
  const queue = [""];

  while (queue.length > 0 && artifacts.length < limit) {
    const relative = queue.shift();
    let entries;

    try {
      entries = await readdir(path.join(directory, relative), { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (artifacts.length >= limit) break;
      const child = relative ? `${relative}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        queue.push(child);
        continue;
      }

      if (!entry.isFile()) continue;

      const info = await safeStat(path.join(directory, child));
      artifacts.push({
        path: child,
        name: entry.name,
        directory: relative || ".",
        bytes: info?.size ?? 0,
        modifiedAt: info?.mtime?.toISOString?.() ?? null,
        kind: artifactKind(entry.name),
      });
    }
  }

  return artifacts.sort((a, b) => a.path.localeCompare(b.path));
}

export function createCampaignStore({ projectRoot, extraRoots = [] }) {
  const exportsDirectory = path.join(projectRoot, "exports");
  const cache = new Map();
  let lastScan = null;

  async function exportRoots() {
    const roots = new Set(extraRoots.map((root) => path.resolve(root)));

    try {
      const entries = await readdir(exportsDirectory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) {
          roots.add(path.join(exportsDirectory, entry.name));
        }
      }
    } catch {
      // A project without exports is still a valid empty dashboard.
    }

    return [...roots];
  }

  async function packageDirectories() {
    const found = [];

    for (const root of await exportRoots()) {
      let entries = [];

      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (IGNORED_PACKAGE_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;

        const directory = path.join(root, entry.name);
        let hasMarker = false;

        for (const marker of PACKAGE_MARKERS) {
          if (await safeStat(path.join(directory, marker))) {
            hasMarker = true;
            break;
          }
        }

        if (hasMarker) found.push({ directory, root, directoryName: entry.name });
      }
    }

    return found;
  }

  async function loadSummary(packageInfo) {
    const { directory, root, directoryName } = packageInfo;
    const manifestFile = path.join(directory, "campaign-manifest.json");
    const manifestStat = await safeStat(manifestFile);
    const stamp = `${manifestStat?.mtimeMs ?? 0}:${manifestStat?.size ?? 0}`;
    const cached = cache.get(directory);

    if (cached && cached.stamp === stamp) return cached.summary;

    const [manifest, briefFile, status, quality, approval] = await Promise.all([
      readJson(manifestFile),
      readJson(path.join(directory, "brief.json")),
      readJson(path.join(directory, "campaign-status.json")),
      readJson(path.join(directory, "creative-quality.json")),
      readJson(path.join(directory, "approval.json")),
    ]);

    const manifestBrief = manifest?.brief ?? null;
    const brief = briefFile ?? manifestBrief ?? null;
    const campaignId = manifest?.campaignId ?? brief?.campaignId ?? directoryName;
    const createdAt = manifest?.generatedAt ?? manifestStat?.mtime?.toISOString?.() ?? null;
    const render = manifest?.render ?? null;
    const openGates = uniqueGates(approval ?? manifest?.approval);

    const summary = {
      campaignId,
      brandId: brief?.brand ?? manifest?.brief?.brand ?? null,
      brandName: brief?.brandName ?? null,
      directoryName,
      packagePath: path.relative(projectRoot, directory).replace(/\\/g, "/"),
      absoluteDirectory: directory,
      root: path.relative(projectRoot, root).replace(/\\/g, "/"),
      createdAt,
      topic: brief?.productOrTopic ?? null,
      objective: brief?.objective ?? null,
      audience: brief?.audience ?? null,
      platforms: brief?.platforms ?? [],
      category: brief?.category ?? null,
      durationDays: brief?.durationDays ?? null,
      format:
        manifest?.creative?.format?.id ??
        brief?.creativeDirection?.format ??
        manifest?.creative?.plan?.format?.id ??
        null,
      variantId:
        manifest?.creative?.plan?.storyArc?.variantId ??
        manifest?.creative?.format?.variantId ??
        null,
      status: status?.current ?? manifest?.campaignStatus?.current ?? "packaged",
      statusUpdatedAt: status?.updatedAt ?? manifest?.campaignStatus?.updatedAt ?? null,
      qualityOverall: firstNumber(quality?.overall, manifest?.creative?.quality?.overall),
      qualityGrade: quality?.grade ?? manifest?.creative?.quality?.grade ?? null,
      durationSeconds: firstNumber(render?.properties?.durationSeconds),
      videoFile: render?.videoFile ?? null,
      videoBytes: firstNumber(render?.properties?.bytes),
      verifiedRender: render?.verified ?? false,
      publishingEnabled: false,
      schedulingEnabled: false,
      approvalRequired: true,
      openGateCount: openGates.length,
      openGates: openGates.map((entry) => entry.gate),
      hasQualityReport: Boolean(quality),
      hasPlatformCopy: Boolean(await safeStat(path.join(directory, "platform-copy.json"))),
    };

    cache.set(directory, { stamp, summary });
    return summary;
  }

  return {
    async list() {
      const packages = await packageDirectories();
      const summaries = await Promise.all(packages.map((entry) => loadSummary(entry)));
      const seen = new Map();

      for (const summary of summaries) {
        const existing = seen.get(summary.campaignId);
        if (!existing || String(summary.createdAt ?? "") > String(existing.createdAt ?? "")) {
          seen.set(summary.campaignId, summary);
        }
      }

      lastScan = new Date().toISOString();
      return {
        scannedAt: lastScan,
        campaigns: [...seen.values()].sort((a, b) =>
          String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
        ),
      };
    },

    async get(campaignId) {
      const { campaigns } = await this.list();
      const summary = campaigns.find((entry) => entry.campaignId === campaignId);
      if (!summary) return null;

      const directory = summary.absoluteDirectory;
      const [
        manifest,
        brief,
        status,
        approval,
        quality,
        platformCopy,
        script,
        creativeMedia,
        creativePlan,
        trendIntelligence,
        historyRecord,
        artifacts,
        packageVerification,
      ] = await Promise.all([
        readJson(path.join(directory, "campaign-manifest.json")),
        readJson(path.join(directory, "brief.json")),
        readJson(path.join(directory, "campaign-status.json")),
        readJson(path.join(directory, "approval.json")),
        readJson(path.join(directory, "creative-quality.json")),
        readJson(path.join(directory, "platform-copy.json")),
        readJson(path.join(directory, "script.json")),
        readJson(path.join(directory, "creative-media.json")),
        readJson(path.join(directory, "creative-plan.json")),
        readJson(path.join(directory, "trend-intelligence.json")),
        readJson(path.join(directory, "campaign-history-record.json")),
        walkArtifacts(directory),
        safeStat(path.join(directory, "package-verification.json")),
      ]);

      const manifestSummary = manifest
        ? {
            generatedAt: manifest.generatedAt,
            runId: manifest.runId,
            generation: manifest.generation,
            reproducibility: manifest.reproducibility,
            research: manifest.research
              ? {
                  status: manifest.research.status,
                  statusLabel: manifest.research.statusLabel,
                  query: manifest.research.query,
                  itemCount: manifest.research.itemCount,
                  sources: manifest.research.sources,
                  collectedAt: manifest.research.collectedAt,
                  newestAgeDays: manifest.research.newestAgeDays,
                  reused: manifest.research.reused,
                }
              : null,
            render: manifest.render,
            creative: manifest.creative
              ? {
                  format: manifest.creative.format,
                  music: manifest.creative.music,
                  quality: manifest.creative.quality,
                }
              : null,
            media: manifest.media
              ? {
                  selection: manifest.media.selection,
                  attribution: summarizeAttribution(manifest),
                  acquisition: manifest.media.acquisition,
                  clipUsage: manifest.media.clipUsage,
                }
              : null,
            execution: manifest.execution,
            limitations: manifest.limitations,
          }
        : null;

      return {
        summary,
        brief: brief ?? manifest?.brief ?? null,
        status,
        approval,
        gates: uniqueGates(approval ?? manifest?.approval),
        quality,
        platformCopy,
        script,
        creativeMedia,
        creativePlan: creativePlan
          ? {
              format: creativePlan.format,
              formatAlternatives: creativePlan.formatAlternatives,
              storyArc: creativePlan.storyArc,
              hook: creativePlan.hook,
              typography: creativePlan.typography,
              pacing: creativePlan.pacing,
              footagePolicy: creativePlan.footagePolicy,
              footageRequirements: creativePlan.footageRequirements,
              footageSelection: creativePlan.footageSelection,
              freshness: creativePlan.freshness,
              audio: creativePlan.audio,
              music: creativePlan.music,
              script: creativePlan.script,
            }
          : null,
        trendIntelligence,
        historyRecord,
        manifest: manifestSummary,
        artifacts,
        hasPackageVerification: Boolean(packageVerification),
      };
    },

    async artifactPath(campaignId, relativePath) {
      const { campaigns } = await this.list();
      const summary = campaigns.find((entry) => entry.campaignId === campaignId);
      if (!summary) return null;
      return resolveInside(summary.absoluteDirectory, relativePath);
    },

    async has(campaignId) {
      const { campaigns } = await this.list();
      return campaigns.some((entry) => entry.campaignId === campaignId);
    },

    async campaignIds() {
      const { campaigns } = await this.list();
      return new Set(campaigns.map((entry) => entry.campaignId));
    },

    async readArtifactText(campaignId, relativePath) {
      const absolute = await this.artifactPath(campaignId, relativePath);
      if (!absolute) return null;
      return readText(absolute);
    },
  };
}
