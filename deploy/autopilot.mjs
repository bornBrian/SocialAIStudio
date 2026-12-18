/**
 * Daily autopilot for Social AI Studio.
 *
 * Modes:
 *   --plan   validate config and show today's slots and topic ranking (default)
 *   --study  pull measured platform stats and update topic scores
 *   --run    render and publish every due slot for today (UTC)
 *
 * Live publishing needs BOTH switches:
 *   1. config/autopilot.json: "liveEnabled": true and a named "approver"
 *   2. environment: AUTOPILOT_LIVE=true
 * Otherwise the runner renders only and records the post as awaiting live.
 *
 * Zero-cost design: GitHub Actions is the scheduler, the free Pexels API is
 * the footage source, and the official platform APIs are called with the
 * owner's own free developer credentials. No paid service is used.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadBrand } from "../apps/renderer/src/lib/brand.mjs";
import { validateBrief } from "../services/orchestrator/src/brief.mjs";
import {
  applyStudy,
  campaignIdFor,
  dueSlots,
  formatsForObjective,
  parseAutopilotConfig,
  pickFormat,
  pickTopic,
  PLATFORM_TO_BRIEF,
  PLATFORM_TO_COPY,
  recentAngleIds,
  recentTopicIds,
  topicRanking,
  utcDate,
} from "../services/orchestrator/src/autopilot.mjs";
import { pickAngle } from "../services/orchestrator/src/topic-angles.mjs";
import { createGitState } from "../services/remote-batch/src/git-state.mjs";
import { createLivePublisher, liveReadiness, refreshYouTubeAccessToken } from "../services/publisher/src/live.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = path.join(ROOT, "config", "autopilot.json");
const CAMPAIGN_SCRIPT = path.join(ROOT, "services", "orchestrator", "src", "campaign.mjs");
const OUT_ROOT = path.join(ROOT, "exports", "autopilot");
const BRIEF_ROOT = path.join(OUT_ROOT, "briefs");
const LOCAL_STATE_FILE = path.join(OUT_ROOT, "state.json");
const CAMPAIGN_TIMEOUT_MS = Number(process.env.AUTOPILOT_CAMPAIGN_TIMEOUT_MS) || 45 * 60 * 1000;

// Creative memory. GitHub Actions starts every run in a fresh checkout, so the
// campaign history, footage usage and trend history must live in the autopilot
// state store. Without this, every run repeats the same hook, script and clips.
const MEMORY_DIR = path.join(OUT_ROOT, "memory");
const MEMORY_FILES = {
  campaignHistory: path.join(MEMORY_DIR, "campaign-history.json"),
  creativeUsage: path.join(MEMORY_DIR, "creative-usage.json"),
  trendHistory: path.join(MEMORY_DIR, "trend-history.json"),
};
const MEMORY_DEFAULTS = {
  campaignHistory: path.join(ROOT, "services", "orchestrator", "data", "campaign-history.json"),
  creativeUsage: path.join(ROOT, "services", "orchestrator", "data", "creative-usage.json"),
  trendHistory: path.join(ROOT, "services", "orchestrator", "data", "trend-history.json"),
};

async function readJsonFile(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Writes the state-held creative history to files for the campaign process. */
async function prepareMemory(state) {
  await mkdir(MEMORY_DIR, { recursive: true });
  const stored = state.creativeMemory && typeof state.creativeMemory === "object" ? state.creativeMemory : {};
  for (const key of Object.keys(MEMORY_FILES)) {
    let data = stored[key] ?? null;
    if (!data) data = await readJsonFile(MEMORY_DEFAULTS[key]).catch(() => null);
    if (!data) {
      data = key === "campaignHistory"
        ? { schemaVersion: 1, campaigns: [] }
        : key === "creativeUsage"
          ? { schemaVersion: 2, entries: [] }
          : { schemaVersion: 1, snapshots: [] };
    }
    await writeFile(MEMORY_FILES[key], `${JSON.stringify(data, null, 2)}\n`, "utf8");
  }
}

/** Reads the updated history files back into the autopilot state. */
async function absorbMemory(state) {
  const memory = {};
  for (const key of Object.keys(MEMORY_FILES)) {
    const data = await readJsonFile(MEMORY_FILES[key]).catch(() => null);
    if (data) memory[key] = data;
  }
  state.creativeMemory = memory;
  return state;
}

function logObject(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function stamp() {
  return new Date().toISOString();
}

async function gitRunner(args, { cwd } = {}) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.on("error", (error) => resolve({ code: 1, stdout, stderr: String(error.message) }));
  });
}

/** File state locally; Git-branch state in Actions when a remote is provided. */
function createStateStore(env) {
  const remote = String(env.AUTOPILOT_STATE_REMOTE ?? "").trim();
  if (!remote) {
    return {
      kind: "file",
      async load() {
        try {
          return JSON.parse(await readFile(LOCAL_STATE_FILE, "utf8"));
        } catch (error) {
          if (error.code === "ENOENT") return null;
          throw error;
        }
      },
      async save(value) {
        await mkdir(path.dirname(LOCAL_STATE_FILE), { recursive: true });
        await writeFile(LOCAL_STATE_FILE, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      },
    };
  }

  const state = createGitState({
    directory: path.join(ROOT, ".studio-state-autopilot"),
    branch: String(env.AUTOPILOT_STATE_BRANCH ?? "studio-state").trim() || "studio-state",
    remote,
    git: gitRunner,
  });

  return {
    kind: "git",
    async load() {
      const read = await state.readDocument("autopilot/state.json", null);
      if (read.error) throw new Error(`State read failed: ${read.error} ${read.detail ?? ""}`.trim());
      return read.value;
    },
    async save(value, message) {
      const written = await state.updateDocument(
        "autopilot/state.json",
        () => ({ next: value, result: { changed: true } }),
        { message: message ?? "chore(autopilot): update state" },
      );
      if (written.error) throw new Error(`State write failed: ${written.error} ${written.detail ?? ""}`.trim());
      return written;
    },
  };
}

async function loadConfig(configPath = CONFIG_PATH) {
  const raw = JSON.parse(await readFile(configPath, "utf8"));
  return parseAutopilotConfig(raw);
}

function liveSwitch(config, env) {
  if (config.liveEnabled !== true) return { live: false, reason: "config liveEnabled is false" };
  if (String(env.AUTOPILOT_LIVE ?? "").toLowerCase() !== "true") {
    return { live: false, reason: "AUTOPILOT_LIVE is not true" };
  }
  if (String(config.approver ?? "").trim().length < 2) {
    return { live: false, reason: "config approver is empty" };
  }
  return { live: true, reason: null };
}

async function newestRender(directory) {
  let entries = [];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await newestRender(target);
      if (nested) files.push(nested);
    } else if (entry.isFile() && /\.mp4$/i.test(entry.name)) {
      const info = await stat(target);
      files.push({ path: target, bytes: info.size, mtimeMs: info.mtimeMs });
    }
  }
  if (!files.length) return null;
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}

/**
 * Renders a platform-specific copy (for example a TikTok cut with the
 * Follow + Like button, or a Shorts cut with the Subscribe button) from the
 * same campaign brand profile and media manifest. Returns null on failure.
 */
async function renderPlatformVariant({ campaignId, briefPlatform, primaryPlatform }) {
  if (briefPlatform === primaryPlatform) return null;
  const brandPath = path.join(OUT_ROOT, campaignId, "brand", "campaign-brand.json");
  const manifestPath = path.join(OUT_ROOT, campaignId, "creative-media.json");
  const rendererDir = path.join(ROOT, "apps", "renderer");
  const result = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "src/render-video.mjs",
        "--brand-file",
        brandPath,
        "--platform",
        briefPlatform,
        "--media-manifest",
        manifestPath,
      ],
      { cwd: rendererDir, windowsHide: true, env: process.env },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", () => {});
    child.on("error", () => resolve({ code: 1, stdout }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
  if (result.code !== 0) return null;
  const matches = [...result.stdout.matchAll(/^Output:\s*(.+)$/gm)];
  const outputPath = matches.length ? matches[matches.length - 1][1].trim() : null;
  if (!outputPath) return null;
  try {
    const info = await stat(outputPath);
    return { path: outputPath, bytes: info.size, mtimeMs: info.mtimeMs, platform: briefPlatform };
  } catch {
    return null;
  }
}

function runCampaignProcess({ briefPath, acquire, maxDownloads }) {
  return new Promise((resolve) => {
    const args = [
      CAMPAIGN_SCRIPT,
      "--brief", briefPath,
      "--out", OUT_ROOT,
      "--creative",
      "--offline",
      "--history-file", MEMORY_FILES.campaignHistory,
      "--usage-file", MEMORY_FILES.creativeUsage,
      "--trend-history-file", MEMORY_FILES.trendHistory,
    ];
    if (acquire) args.push("--acquire", "--max-downloads", String(maxDownloads));

    const child = spawn(process.execPath, args, { cwd: ROOT, windowsHide: true, env: process.env });
    const tail = [];
    const collect = (chunk) => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) tail.push(line.slice(0, 400));
      }
      while (tail.length > 40) tail.shift();
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);

    const timer = setTimeout(() => child.kill("SIGTERM"), CAMPAIGN_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: `Campaign process did not start: ${error.message}`, log: tail.slice(-5) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        reason: code === 0 ? null : `Campaign process exited with code ${code}. ${tail.slice(-3).join(" | ")}`,
        log: tail.slice(-5),
      });
    });
  });
}

function captionFor(platform, platformCopy, config) {
  const copy = platformCopy?.platforms ?? {};
  const entry = copy[PLATFORM_TO_COPY[platform]] ?? Object.values(copy)[0];
  if (!entry) return null;
  let caption = String(entry.caption ?? "").trim();
  if (config.playStoreUrl && !caption.includes(config.playStoreUrl)) {
    caption = `${caption}\n\n${config.playStoreUrl}`;
  }
  return { caption, title: entry.hook ?? null };
}

/** Upload a rendered video to a public GitHub Release so Instagram can fetch it. */
async function uploadMediaToGitHubRelease({ env, videoPath, campaignId, fetchImpl = globalThis.fetch }) {
  const token = String(env.GITHUB_TOKEN ?? "").trim();
  const repo = String(env.GITHUB_REPOSITORY ?? "").trim();
  if (!token || !repo) return { error: "No public media host: set MEDIA_PUBLIC_BASE_URL or GITHUB_TOKEN + GITHUB_REPOSITORY." };

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const info = await (await fetchImpl(`https://api.github.com/repos/${repo}`, { headers })).json();
  if (info.private === true) {
    return { error: "Instagram needs a public URL, but this GitHub repository is private. Make the repo public or set MEDIA_PUBLIC_BASE_URL." };
  }

  const tag = `autopilot-media-${campaignId}`;
  let release = null;
  const created = await fetchImpl(`https://api.github.com/repos/${repo}/releases`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ tag_name: tag, name: `Autopilot media ${campaignId}`, body: "Temporary public media for Instagram Reels." }),
  });
  if (created.ok) {
    release = await created.json();
  } else {
    const existing = await fetchImpl(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers });
    if (!existing.ok) return { error: `Could not create or find media release ${tag}.` };
    release = await existing.json();
  }

  const fileName = path.basename(videoPath);
  const existingAsset = (release.assets ?? []).find((asset) => asset.name === fileName);
  if (existingAsset?.browser_download_url) return { url: existingAsset.browser_download_url };

  const buffer = await readFile(videoPath);
  const uploaded = await fetchImpl(
    `https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(fileName)}`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "video/mp4", "Content-Length": String(buffer.length) },
      body: buffer,
    },
  );
  if (!uploaded.ok) return { error: `GitHub release asset upload failed (HTTP ${uploaded.status}).` };
  const asset = await uploaded.json();
  if (!asset.browser_download_url) return { error: "GitHub did not return a download URL." };
  return { url: asset.browser_download_url };
}

async function study({ config, state, env, fetchImpl = globalThis.fetch }) {
  const base = {
    schemaVersion: 1,
    topicScores: {},
    formatScores: {},
    formatHistory: [],
    posts: [],
    days: {},
    ...(state ?? {}),
  };
  if (config.learnFromStats === false) return { state: base, outcome: { status: "skipped", reason: "learnFromStats is false" } };
  const youtubePosts = base.posts.filter((post) => post.platforms?.youtube?.published && post.platforms.youtube.platformPostId);
  if (!youtubePosts.length) {
    return { state: base, outcome: { status: "skipped", reason: "No published YouTube posts to study yet." } };
  }
  if (!env.YOUTUBE_CLIENT_ID || !env.YOUTUBE_CLIENT_SECRET || !env.YOUTUBE_REFRESH_TOKEN) {
    return { state: base, outcome: { status: "skipped", reason: "YouTube refresh credentials are not set." } };
  }

  try {
    const refreshed = await refreshYouTubeAccessToken({
      clientId: env.YOUTUBE_CLIENT_ID,
      clientSecret: env.YOUTUBE_CLIENT_SECRET,
      refreshToken: env.YOUTUBE_REFRESH_TOKEN,
      fetchImpl,
    });
    const ids = [...new Set(youtubePosts.map((post) => post.platforms.youtube.platformPostId))];
    const stats = [];
    for (let index = 0; index < ids.length; index += 50) {
      const batch = ids.slice(index, index + 50);
      const response = await fetchImpl(
        `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(batch.join(","))}`,
        { headers: { Authorization: `Bearer ${refreshed.accessToken}` } },
      );
      if (!response.ok) throw new Error(`YouTube statistics request failed (HTTP ${response.status}).`);
      const payload = await response.json();
      for (const item of payload.items ?? []) {
        stats.push({
          platform: "youtube",
          platformPostId: item.id,
          metrics: {
            views: Number(item.statistics?.viewCount ?? 0),
            likes: Number(item.statistics?.likeCount ?? 0),
            comments: Number(item.statistics?.commentCount ?? 0),
          },
        });
      }
    }
    const studied = applyStudy({ state: base, stats, studiedAt: stamp() });
    return {
      state: studied.state,
      outcome: {
        status: "ok",
        matched: studied.matched,
        requested: ids.length,
        topicScores: studied.state.topicScores,
        formatScores: studied.state.formatScores ?? {},
        note: "TikTok, Instagram and Facebook metrics are not pulled yet.",
      },
    };
  } catch (error) {
    return { state: base, outcome: { status: "error", reason: String(error?.message ?? error).slice(0, 300) } };
  }
}

async function plan({ config, state, env, now }) {
  const date = utcDate(now);
  const readiness = liveReadiness(env);
  const ensured = dueSlots({ config, state, now, graceHours: 0 });
  const day = ensured.state.days[date];
  const ranking = topicRanking({ config, state: ensured.state });
  const nextTopic = pickTopic({
    topics: config.topics,
    scores: ensured.state.topicScores,
    recentTopicIds: recentTopicIds(ensured.state),
  });
  const allowedFormats = formatsForObjective(config.objective, config.formats);
  const preferredFormat = pickFormat({
    formats: allowedFormats,
    formatHistory: ensured.state.formatHistory,
    formatScores: ensured.state.formatScores,
  });
  const nextAngle = nextTopic
    ? pickAngle({ topicId: nextTopic.id, format: preferredFormat, recentIds: recentAngleIds(ensured.state) })
    : null;
  const nextFormat = nextAngle?.format ?? preferredFormat;
  return {
    mode: "plan",
    date,
    now: now.toISOString(),
    liveSwitch: liveSwitch(config, env),
    liveReadiness: readiness,
    postsPerDay: config.postsPerDay,
    slots: day ? day.slots : [],
    nextTopic: nextTopic ? { id: nextTopic.id, topic: nextTopic.topic } : null,
    nextFormat,
    nextAngle: nextAngle
      ? { id: nextAngle.id, hook: nextAngle.hook, body: nextAngle.body, payoff: nextAngle.payoff }
      : null,
    topicRanking: ranking,
    studiedPosts: ensured.state.posts.length,
    lastStudiedAt: ensured.state.lastStudiedAt ?? null,
    note: "Plan mode starts no campaign, makes no platform call and writes no state.",
  };
}

async function run({ config, env, store, now, fetchImpl = globalThis.fetch }) {
  let state = { schemaVersion: 1, topicScores: {}, formatScores: {}, formatHistory: [], posts: [], days: {} };
  let current = await store.load();
  if (current && typeof current === "object") state = { ...state, ...current };

  await prepareMemory(state);
  const studied = await study({ config, state, env, fetchImpl });
  state = studied.state;

  const due = dueSlots({ config, state, now });
  state = due.state;
  const date = due.date;
  const live = liveSwitch(config, env);
  const mission = [];

  if (!due.due.length) {
    await absorbMemory(state);
    await store.save(state, "chore(autopilot): study update");
    return { mode: "run", date, status: "idle", due: [], study: studied.outcome, liveSwitch: live };
  }

  const brandProfile = await loadBrand(ROOT, config.brand);
  // TikTok rotates its refresh token on every refresh. Write the new token to a
  // private file; the workflow copies it into the GitHub secret after the run.
  const persistTikTokRefreshToken = async (token) => {
    const file = String(env.AUTOPILOT_TIKTOK_REFRESH_TOKEN_FILE ?? "").trim();
    const target = file || path.join(ROOT, ".studio-state-autopilot", "tiktok-refresh-token");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, String(token), { encoding: "utf8", mode: 0o600 });
  };
  const publisher = createLivePublisher({ env, fetchImpl, onTikTokRefreshToken: persistTikTokRefreshToken });

  for (const slot of due.due) {
    const day = state.days[date];
    const topic = pickTopic({
      topics: config.topics,
      scores: state.topicScores,
      recentTopicIds: recentTopicIds(state),
    });
    const preferredFormat = pickFormat({
      formats: formatsForObjective(config.objective, config.formats),
      formatHistory: state.formatHistory,
      formatScores: state.formatScores,
    });
    const angle = pickAngle({
      topicId: topic.id,
      format: preferredFormat,
      recentIds: recentAngleIds(state),
    });
    // A curated angle carries its own format so its lines and labels agree.
    const format = angle?.format ?? preferredFormat;
    const campaignId = campaignIdFor({ brand: config.brand, date, slot: slot.slot });

    day.slots[slot.index] = {
      ...day.slots[slot.index],
      status: "running",
      campaignId,
      topicId: topic.id,
      format,
      angleId: angle?.id ?? null,
      startedAt: stamp(),
    };
    await store.save(state, `chore(autopilot): start ${campaignId}`);

    const rawBrief = {
      brand: config.brand,
      campaignId,
      productOrTopic: topic.topic,
      objective: config.objective,
      audience: config.audience,
      platforms: [...new Set(config.platforms.map((platform) => PLATFORM_TO_BRIEF[platform]))],
      durationDays: config.durationDays,
      researchQueries: topic.queries.length ? topic.queries : [topic.topic],
      creativeDirection: angle
        ? {
            format,
            note: "Selected by the daily autopilot from the curated topic angle bank.",
            angleId: angle.id,
            script: {
              hook: angle.hook,
              body: angle.body,
              payoff: angle.payoff,
              visuals: angle.visuals.map((visual) => ({
                visualIntent: visual.visualIntent,
                searchTerms: [...visual.searchTerms],
              })),
            },
          }
        : { format, note: "Selected by the daily autopilot." },
    };
    if (config.callToAction) rawBrief.callToAction = config.callToAction;
    if (config.categories[0]) rawBrief.category = config.categories[0];

    await mkdir(BRIEF_ROOT, { recursive: true });
    const briefPath = path.join(BRIEF_ROOT, `${campaignId}.json`);
    const acquire = Boolean(env.PEXELS_API_KEY) && String(env.AUTOPILOT_ACQUIRE ?? "true") !== "false";
    let brief = validateBrief(rawBrief, { brand: brandProfile, now });
    await writeFile(briefPath, `${JSON.stringify(brief, null, 2)}\n`, "utf8");
    let outcome = await runCampaignProcess({ briefPath, acquire, maxDownloads: config.maxDownloads });

    // If the requested format is rejected for this footage or objective, let
    // the creative planner choose an allowed format and retry once.
    if (!outcome.ok && /CreativeFormatError|is unavailable/i.test(String(outcome.reason ?? ""))) {
      const autoBrief = { ...rawBrief };
      if (angle) {
        autoBrief.creativeDirection = { ...rawBrief.creativeDirection };
        delete autoBrief.creativeDirection.format;
      } else {
        delete autoBrief.creativeDirection;
      }
      brief = validateBrief(autoBrief, { brand: brandProfile, now });
      await writeFile(briefPath, `${JSON.stringify(brief, null, 2)}\n`, "utf8");
      outcome = await runCampaignProcess({ briefPath, acquire, maxDownloads: config.maxDownloads });
    }
    if (!outcome.ok) {
      day.slots[slot.index] = {
        ...day.slots[slot.index],
        status: "failed",
        lastError: outcome.reason,
        finishedAt: stamp(),
      };
      await absorbMemory(state);
      await store.save(state, `chore(autopilot): ${campaignId} failed`);
      mission.push({ campaignId, slot: slot.slot, status: "failed", reason: outcome.reason });
      continue;
    }

    const video = await newestRender(path.join(OUT_ROOT, campaignId, "render"));
    if (!video) {
      day.slots[slot.index] = {
        ...day.slots[slot.index],
        status: "failed",
        lastError: "The campaign finished without a rendered MP4.",
        finishedAt: stamp(),
      };
      await absorbMemory(state);
      await store.save(state, `chore(autopilot): ${campaignId} missing render`);
      mission.push({ campaignId, slot: slot.slot, status: "failed", reason: "No rendered MP4." });
      continue;
    }

    // The campaign renders the first brief platform only. Other platforms get
    // their own copy so each platform shows its own end-card button.
    const primaryBriefPlatform = brief.platforms[0];
    const platformVideos = {};
    for (const platform of config.platforms) {
      const briefPlatform = PLATFORM_TO_BRIEF[platform];
      if (briefPlatform === primaryBriefPlatform) {
        platformVideos[platform] = video;
        continue;
      }
      const variant = await renderPlatformVariant({ campaignId, briefPlatform, primaryPlatform: primaryBriefPlatform });
      if (!variant) {
        console.log(`WARNING: could not render the ${platform} variant (${briefPlatform}); using the main video.`);
      }
      platformVideos[platform] = variant ?? video;
    }

    let platformCopy = null;
    try {
      platformCopy = JSON.parse(await readFile(path.join(OUT_ROOT, campaignId, "platform-copy.json"), "utf8"));
    } catch {
      platformCopy = null;
    }

    const platforms = {};
    let publicMediaUrl = null;
    for (const platform of config.platforms) {
      const copy = captionFor(platform, platformCopy, config);
      if (!copy) {
        platforms[platform] = { published: false, reasons: ["No platform copy exists in the package."] };
        continue;
      }
      if (!live.live) {
        platforms[platform] = { published: false, awaitingLive: true, reasons: [`Live publishing is off: ${live.reason}.`] };
        continue;
      }
      if (!publisher.readiness[platform]?.ready) {
        platforms[platform] = {
          published: false,
          reasons: [`Missing credentials: ${publisher.readiness[platform]?.missing.join(", ") ?? "unknown"}.`],
        };
        continue;
      }

      const platformVideo = platformVideos[platform] ?? video;

      if (platform === "instagram" && !publicMediaUrl) {
        const base = String(env.MEDIA_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
        if (base) {
          publicMediaUrl = `${base}/${encodeURIComponent(path.basename(platformVideo.path))}`;
        } else {
          const uploaded = await uploadMediaToGitHubRelease({ env, videoPath: platformVideo.path, campaignId, fetchImpl });
          if (uploaded.error) {
            platforms[platform] = { published: false, reasons: [uploaded.error] };
            continue;
          }
          publicMediaUrl = uploaded.url;
        }
      }

      const result = await publisher.publish({
        platform,
        videoPath: platformVideo.path,
        caption: copy.caption,
        title: copy.title,
        privacyStatus: config.privacy.youtubePrivacyStatus,
        privacyLevel: config.privacy.tiktokPrivacyLevel,
        publicMediaUrl,
      });
      platforms[platform] = {
        published: result.published === true,
        platformPostId: result.platformPostId ?? null,
        url: result.url ?? null,
        reasons: result.reasons ?? [],
      };
    }

    const publishedCount = Object.values(platforms).filter((entry) => entry.published).length;
    const status = live.live ? (publishedCount === config.platforms.length ? "published" : publishedCount > 0 ? "partial" : "publish_failed") : "rendered";

    let historyRecord = null;
    try {
      historyRecord = JSON.parse(
        await readFile(path.join(OUT_ROOT, campaignId, "campaign-history-record.json"), "utf8"),
      );
    } catch {
      historyRecord = null;
    }

    const post = {
      id: campaignId,
      campaignId,
      date,
      slot: slot.slot,
      topicId: topic.id,
      topic: topic.topic,
      format,
      angleId: historyRecord?.angleId ?? angle?.id ?? null,
      hookText: historyRecord?.hookText ?? null,
      structure: historyRecord?.structure ?? null,
      musicTrackId: historyRecord?.musicTrackIds?.[0] ?? null,
      scriptHeadlines: historyRecord?.scriptHeadlines ?? [],
      videoBytes: video.bytes,
      approval: live.live ? { reviewer: config.approver, approvedAt: stamp(), scope: "autopilot" } : null,
      platforms,
      createdAt: stamp(),
    };
    const existingIndex = state.posts.findIndex((entry) => entry.id === campaignId);
    if (existingIndex >= 0) state.posts[existingIndex] = { ...state.posts[existingIndex], ...post };
    else state.posts.push(post);
    state.formatHistory = [...state.formatHistory, format].slice(-50);

    day.slots[slot.index] = {
      ...day.slots[slot.index],
      status,
      published: platforms,
      finishedAt: stamp(),
    };
    await absorbMemory(state);
    await store.save(state, `chore(autopilot): finished ${campaignId}`);
    mission.push({ campaignId, slot: slot.slot, status, platforms });
  }

  return { mode: "run", date, status: "ok", mission, study: studied.outcome, liveSwitch: live };
}

async function main(argv) {
  const flags = new Set(argv.slice(2));
  const now = new Date();
  const env = process.env;
  const config = await loadConfig();

  if (flags.has("--plan")) {
    const store = createStateStore(env);
    const state = await store.load();
    logObject(await plan({ config, state, env, now }));
    return;
  }

  if (flags.has("--study")) {
    const store = createStateStore(env);
    const state = await store.load();
    const studied = await study({ config, state, env });
    await store.save(studied.state, "chore(autopilot): study update");
    logObject({
      mode: "study",
      study: studied.outcome,
      topicScores: studied.state.topicScores,
      formatScores: studied.state.formatScores ?? {},
    });
    return;
  }

  if (flags.has("--run")) {
    const store = createStateStore(env);
    const report = await run({ config, env, store, now });
    await mkdir(OUT_ROOT, { recursive: true });
    await writeFile(path.join(OUT_ROOT, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    logObject(report);
    return;
  }

  logObject({ mode: "none", note: "Pass --plan, --study or --run." });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main(process.argv).catch((error) => {
    process.stdout.write(`${JSON.stringify({ status: "error", reason: String(error?.message ?? error).slice(0, 500) }, null, 2)}\n`);
    process.exitCode = 1;
  });
}
