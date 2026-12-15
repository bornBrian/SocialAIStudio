/** Shared fixtures for orchestrator tests. Not a test file. */

import path from "node:path";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

export const brief = {
  campaignId: "test-campaign",
  brand: "clearskin-ai",
  productOrTopic: "skin barrier repair",
  objective: "education",
  audience: "skincare beginners",
  platforms: ["tiktok", "reels"],
  durationDays: 7,
  category: "skincare",
  researchQueries: ["skin barrier"],
};

export const research = {
  schemaVersion: 1,
  status: "live",
  statusLabel: "live public sources",
  reused: false,
  query: "skin barrier",
  sources: [{ id: "googlenews", label: "Google News RSS", status: "ok", itemCount: 2 }],
  collectedAt: "2026-12-12T00:00:00Z",
  itemCount: 2,
  topicMentionCount: 1,
  newestPublishedAt: "2026-12-11T00:00:00Z",
  newestAgeDays: 1,
  items: [
    {
      title: "What skin barrier repair means",
      url: "https://example.com/barrier",
      source: "googlenews",
      publishedAt: "2026-12-11T00:00:00Z",
      ageDays: 1,
      heat: null,
    },
  ],
  signals: {
    status: "live-derived",
    searchDemand: 0.6,
    freshness: 0.9,
    competition: 0.3,
    basis: { caveat: "heuristics, not analytics" },
  },
  caveats: ["Public headlines are context, not proof of demand."],
  aiUsed: false,
  generationMode: "deterministic-heuristics",
};

export function catalogueAsset(filename, id) {
  return {
    filename,
    pexelsVideoId: id,
    technicalQualityStatus: "technical-check-passed",
    rightsReview: "not-reviewed",
    modelReleaseStatus: "not-verified",
    propertyReleaseStatus: "not-verified",
    trademarkReviewStatus: "not-verified",
    approvedForPublishing: false,
  };
}

export const catAssets = [
  catalogueAsset("clip-a.mp4", 1),
  catalogueAsset("clip-b.mp4", 2),
  catalogueAsset("clip-c.mp4", 3),
];

export const selection = {
  schemaVersion: 2,
  generatedAt: "2026-12-12T09:00:00Z",
  category: "skincare",
  eligibleCount: 4,
  selectionCount: 3,
  provenanceExclusions: [],
  selectionPolicy: "test-policy",
  assets: catAssets.map((asset, index) => ({
    ...asset,
    relativePath: `assets/footage/skincare/${asset.filename}`,
    durationSeconds: 10 + index,
    width: 1080,
    height: 1920,
    creator: "A Creator",
    source: "Pexels",
    sourceUrl: `https://www.pexels.com/video/${index}`,
    licenseFamily: "pexels",
    licenseSource: "Pexels License",
    licenseStatus: "pexels-license-family-declared",
    approvedForPublishing: false,
  })),
};

/** Builds a fake render sidecar plus a tiny non-empty MP4 stand-in. */
async function fakeRender() {
  const directory = await mkdtemp(path.join(tmpdir(), "render-"));
  const outputPath = path.join(directory, "rendered.mp4");
  const provenancePath = path.join(directory, "rendered.provenance.json");

  await writeFile(outputPath, "fake-video-bytes");
  await writeFile(
    provenancePath,
    JSON.stringify({
      platform: "tiktok",
      frame: { width: 1080, height: 1920 },
      durationSeconds: 20,
      publishingApproved: false,
    }),
  );

  return { outputPath, provenancePath, durationMs: 5, log: "renderer log" };
}

export function fakeDeps(overrides = {}) {
  const base = {
    gatherResearch: async () => research,
    probeMediaAvailability: async () => ({
      available: true,
      category: "skincare",
      categoryAssets: 4,
      eligibleCount: 4,
      renderable: true,
      provenanceExclusions: [],
      assets: catAssets,
    }),
    runMediaStages: async () => ({
      stages: [
        {
          label: "fake selection",
          exitCode: 0,
          durationMs: 1,
          timeoutMs: 180000,
          timedOut: false,
          output: "selected 3 clips",
        },
      ],
      selection,
    }),
    readSelection: async () => selection,
    runRenderStage: fakeRender,
    probeVideo: () => ({
      width: 1080,
      height: 1920,
      frameRate: "30/1",
      codec: "h264",
      pixelFormat: "yuv420p",
      frames: 600,
      durationSeconds: 20,
      bytes: 1000,
    }),
    verifyRender: async () => ({
      verified: true,
      properties: {
        width: 1080,
        height: 1920,
        frameRate: "30/1",
        codec: "h264",
        pixelFormat: "yuv420p",
        frames: 600,
        durationSeconds: 20,
        bytes: 1000,
      },
      checks: ["stub verification"],
    }),
  };

  return { ...base, ...overrides };
}

/** Returns a sorted list of {relative, sha256, bytes} for every file under root. */
export async function snapshotTree(root) {
  const files = [];

  async function walk(directory, relative = "") {
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        const content = await readFile(full);
        files.push({
          relative: rel,
          sha256: createHash("sha256").update(content).digest("hex"),
          bytes: (await stat(full)).size,
        });
      }
    }
  }

  await walk(root);
  files.sort((a, b) => a.relative.localeCompare(b.relative));

  return files;
}

export function treeDigest(files) {
  return createHash("sha256")
    .update(files.map((file) => `${file.relative}:${file.sha256}`).join("\n"))
    .digest("hex");
}

/** Directory names in outRoot matching staging/backup patterns. */
export async function lifecycleDirectories(outRoot, campaignId) {
  const entries = await readdir(outRoot, { withFileTypes: true });

  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter(
      (name) =>
        name.startsWith(`.${campaignId}.staging-`) ||
        name.startsWith(`.${campaignId}.backup-`),
    );
}
