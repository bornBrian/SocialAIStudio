import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runCampaign } from "./campaign.mjs";

const brief = {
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

const research = {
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

function catalogueAsset(filename, id) {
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

const catAssets = [
  catalogueAsset("clip-a.mp4", 1),
  catalogueAsset("clip-b.mp4", 2),
  catalogueAsset("clip-c.mp4", 3),
];

const selection = {
  schemaVersion: 2,
  category: "skincare",
  eligibleCount: 4,
  selectionCount: 3,
  provenanceExclusions: [],
  assets: catAssets.map((asset, index) => ({
    ...asset,
    relativePath: `assets/footage/skincare/${asset.filename}`,
    durationSeconds: 10 + index,
    width: 1080,
    height: 1920,
    creator: "A Creator",
    creatorUrl: "https://www.pexels.com/@a-creator",
    sourceUrl: `https://www.pexels.com/video/${index}`,
    licenseFamily: "pexels",
    licenseSource: "Pexels License",
    licenseStatus: "pexels-license-family-declared",
    attributionText: "Footage by A Creator on Pexels",
    apiAttributionRequired: true,
    approvedForPublishing: false,
  })),
};

function fakeDeps(overrides = {}) {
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
      stages: [{ label: "fake selection", exitCode: 0, output: "selected 3 clips" }],
      selection,
    }),
    readSelection: async () => selection,
    runRenderStage: async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "render-"));
      const outputPath = path.join(directory, "rendered.mp4");
      const provenancePath = path.join(directory, "rendered.provenance.json");
      await writeFile(outputPath, "fake-video-bytes");
      await writeFile(
        provenancePath,
        JSON.stringify({ platform: "tiktok", frame: { width: 1080, height: 1920 }, durationSeconds: 15, publishingApproved: false }),
      );
      return { outputPath, provenancePath, durationMs: 5, log: "renderer log" };
    },
    probeVideo: () => ({
      width: 1080,
      height: 1920,
      frameRate: "30/1",
      codec: "h264",
      pixelFormat: "yuv420p",
      frames: 450,
      durationSeconds: 15,
      bytes: 1000,
    }),
    // Verification rules are unit-tested in render-verify.test.mjs. Campaign
    // tests exercise sequencing, so this stub stands in for a passing check.
    verifyRender: async () => ({
      verified: true,
      properties: {
        width: 1080,
        height: 1920,
        frameRate: "30/1",
        codec: "h264",
        pixelFormat: "yuv420p",
        frames: 450,
        durationSeconds: 15,
        bytes: 1000,
      },
      checks: ["stub verification"],
    }),
  };

  return { ...base, ...overrides };
}

test("one campaign command produces the complete package", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));
  const result = await runCampaign({
    brief,
    outRoot,
    lockPath: path.join(outRoot, ".test.lock"),
    deps: fakeDeps(),
    now: new Date("2026-12-12T10:00:00Z"),
    logger: () => {},
  });

  const directory = path.join(outRoot, "test-campaign");

  for (const relative of [
    "campaign-manifest.json",
    "brief.json",
    "research.json",
    "concepts.json",
    "script.json",
    "platform-copy.json",
    "media-selection.json",
    "media-availability.json",
    "approval.json",
    "summary.md",
    "brand/campaign-brand.json",
    "logs/media.log",
    "logs/render.log",
  ]) {
    await access(path.join(directory, relative));
  }

  await access(path.join(directory, "render", result.manifest.render.videoName));

  const manifest = JSON.parse(
    await readFile(path.join(directory, "campaign-manifest.json"), "utf8"),
  );

  assert.equal(manifest.campaignId, "test-campaign");
  assert.equal(manifest.research.sourceReferences[0].url, "https://example.com/barrier");
  assert.equal(manifest.concepts.alternatives.length, 2);
  assert.ok(manifest.script.scenes.length >= 2);
  assert.equal(manifest.platformCopy.platforms.reels.platform, "reels");
  assert.equal(manifest.media.selection.assets.length, 3);
  assert.ok(manifest.render.videoName.endsWith(".mp4"));
  assert.equal(manifest.render.properties.width, 1080);
  assert.equal(manifest.approval.publishingApproved, false);
  assert.equal(manifest.approval.publishingEnabled, false);
  assert.equal(manifest.approval.schedulingEnabled, false);
  assert.equal(manifest.approval.publishable, false);

  const campaignBrand = JSON.parse(
    await readFile(path.join(directory, "brand/campaign-brand.json"), "utf8"),
  );
  assert.equal(campaignBrand.id, "test-campaign");
  assert.equal(campaignBrand.publishing.approved, false);
  assert.equal(campaignBrand.scenes.length, manifest.script.scenes.length);
});

test("an existing package is not overwritten silently", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));

  const lockPath = path.join(outRoot, ".test.lock");

  await runCampaign({
    brief,
    outRoot,
    lockPath,
    deps: fakeDeps(),
    now: new Date("2026-12-12T10:00:00Z"),
    logger: () => {},
  });

  await assert.rejects(
    () =>
      runCampaign({
        brief,
        outRoot,
        lockPath,
        deps: fakeDeps(),
        now: new Date("2026-12-12T10:00:00Z"),
        logger: () => {},
      }),
    /already exists/,
  );

  const stale = path.join(outRoot, "test-campaign", "render", "stale.mp4");
  await writeFile(stale, "stale", "utf8");

  await runCampaign({
    brief,
    outRoot,
    lockPath,
    deps: fakeDeps(),
    now: new Date("2026-12-12T10:00:00Z"),
    logger: () => {},
    options: { overwrite: true },
  });

  // Overwriting must not leave a previous run's render in the new package.
  await assert.rejects(() => access(stale));
});

test("a campaign acquires from deterministic fixtures and records provenance", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));
  const calls = [];

  const acquisitionReport = {
    schemaVersion: 1,
    generatedAt: "2026-12-12T10:00:00.000Z",
    category: "skincare",
    queries: ["skin barrier"],
    downloaded: 3,
    duplicates: 0,
    skipped: 0,
    rejected: { unknownCreator: 1, duplicateIds: 0, invalidCandidate: 0 },
    stoppedReason: "max-downloads",
    provenanceValidated: 3,
    accepted: [],
  };

  const deps = fakeDeps({
    runAcquisitionWorkflow: async ({ category, queries, maxDownloads }) => {
      calls.push({ stage: "acquisition", category, queries, maxDownloads });

      assert.equal(category, "skincare");
      assert.deepEqual(queries, ["skin barrier"]);
      assert.equal(maxDownloads, 1);

      return {
        stages: [
          {
            label: "Media acquisition (Pexels, provenance-enforced)",
            exitCode: 0,
            timedOut: false,
            durationMs: 1,
          },
        ],
        report: acquisitionReport,
      };
    },
    runMediaStages: async () => {
      calls.push({ stage: "selection" });
      return {
        stages: [{ label: "fake selection", exitCode: 0, timedOut: false, output: "" }],
        selection,
      };
    },
  });

  const result = await runCampaign({
    brief,
    outRoot,
    lockPath: path.join(outRoot, ".test.lock"),
    deps,
    now: new Date("2026-12-12T10:00:00Z"),
    logger: () => {},
    options: { acquire: true, maxDownloads: 1 },
  });

  assert.deepEqual(calls.map((call) => call.stage), ["acquisition", "selection"]);

  const directory = path.join(outRoot, "test-campaign");
  const acquisition = JSON.parse(
    await readFile(path.join(directory, "acquisition.json"), "utf8"),
  );
  assert.equal(acquisition.downloaded, 3);
  assert.equal(acquisition.rejected.unknownCreator, 1);

  const manifest = JSON.parse(
    await readFile(path.join(directory, "campaign-manifest.json"), "utf8"),
  );
  assert.equal(manifest.media.acquisition.downloaded, 3);
  assert.equal(manifest.media.acquisition.rejected.unknownCreator, 1);
  assert.equal(manifest.execution.acquisition.requested, true);
  assert.equal(manifest.packageFiles.acquisition, "acquisition.json");
  assert.equal(manifest.media.selection.assets.length, 3);
  assert.equal(result.manifest.approval.publishingApproved, false);
});

test("attribution links reach captions, summary and manifest", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));

  const result = await runCampaign({
    brief,
    outRoot,
    lockPath: path.join(outRoot, ".test.lock"),
    deps: fakeDeps(),
    now: new Date("2026-12-12T10:00:00Z"),
    logger: () => {},
  });

  const directory = path.join(outRoot, "test-campaign");
  const platformCopy = JSON.parse(
    await readFile(path.join(directory, "platform-copy.json"), "utf8"),
  );
  const tiktok = platformCopy.platforms.tiktok;

  assert.equal(tiktok.attributionIncluded, true);
  assert.match(tiktok.caption, /Footage provided by Pexels \(https:\/\/www\.pexels\.com\/\)/);
  assert.match(tiktok.caption, /A Creator \(https:\/\/www\.pexels\.com\/@a-creator\)/);
  assert.match(tiktok.caption, /https:\/\/www\.pexels\.com\/video\/0/);
  assert.equal(tiktok.characterCount, tiktok.caption.length);

  const summary = await readFile(path.join(directory, "summary.md"), "utf8");
  assert.match(summary, /## Attribution/);
  assert.match(summary, /\[Pexels\]\(https:\/\/www\.pexels\.com\/\)/);
  assert.match(summary, /\[A Creator\]\(https:\/\/www\.pexels\.com\/@a-creator\)/);
  assert.match(summary, /\[asset page\]\(https:\/\/www\.pexels\.com\/video\/0\)/);

  assert.equal(result.manifest.media.attribution.required, true);
  assert.equal(result.manifest.media.attribution.assetCount, 3);
  assert.deepEqual(result.manifest.media.attribution.assetFilenames, [
    "clip-a.mp4",
    "clip-b.mp4",
    "clip-c.mp4",
  ]);
  assert.equal(result.manifest.platformCopy.attributionIncluded, true);
});

test("acquisition cannot be combined with a reused selection", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));

  await assert.rejects(
    () =>
      runCampaign({
        brief,
        outRoot,
        lockPath: path.join(outRoot, ".test.lock"),
        deps: fakeDeps(),
        logger: () => {},
        options: { acquire: true, skipMedia: true },
      }),
    /cannot be combined/,
  );

  await assert.rejects(() => access(path.join(outRoot, "test-campaign")));
});

test("a brand id that could escape config/brands is rejected before filesystem use", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));

  await assert.rejects(
    () =>
      runCampaign({
        brief: { ...brief, brand: "../../escape" },
        outRoot,
        lockPath: path.join(outRoot, ".test.lock"),
        deps: fakeDeps(),
        logger: () => {},
      }),
    /not a valid brand id/,
  );

  await assert.rejects(() => access(path.join(outRoot, "test-campaign")));
});

test("invalid briefs fail before any package directory is created", async () => {
  const outRoot = await mkdtemp(path.join(tmpdir(), "campaign-"));

  await assert.rejects(
    () =>
      runCampaign({
        brief: { ...brief, objective: "not-an-objective" },
        outRoot,
        deps: fakeDeps(),
        logger: () => {},
      }),
    /Invalid campaign brief/,
  );
});
