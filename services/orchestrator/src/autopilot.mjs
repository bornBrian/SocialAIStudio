/**
 * Daily autopilot: pure planning and learning logic.
 *
 * The CLI in `deploy/autopilot.mjs` handles files, processes and the network.
 * This module is deterministic and has no side effects, so every scheduling,
 * topic-selection and study rule is covered by unit tests.
 */
import { CREATIVE_FORMATS, OBJECTIVES } from "./brief.mjs";
import { CREATIVE_FORMAT_RULES } from "./creative-plan.mjs";

export const AUTOPILOT_PLATFORMS = Object.freeze(["youtube", "tiktok", "instagram", "facebook"]);

export const PLATFORM_TO_BRIEF = Object.freeze({
  youtube: "shorts",
  tiktok: "tiktok",
  instagram: "reels",
  facebook: "reels",
});

export const PLATFORM_TO_COPY = Object.freeze({
  youtube: "shorts",
  tiktok: "tiktok",
  instagram: "reels",
  facebook: "reels",
});

export const MAX_POSTS_PER_DAY = 6;
export const DEFAULT_GRACE_HOURS = 6;
export const FORMAT_HISTORY_WINDOW = 14;

export class AutopilotConfigError extends Error {
  constructor(message, fields = []) {
    super(message);
    this.name = "AutopilotConfigError";
    this.fields = fields;
  }
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueStrings(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((entry) => text(entry)).filter(Boolean))];
}

/** Validate `config/autopilot.json`. Throws with every problem listed. */
export function parseAutopilotConfig(raw) {
  const fields = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AutopilotConfigError("Autopilot config must be a JSON object.", ["config"]);
  }

  const brand = text(raw.brand);
  if (!brand) fields.push("brand is required");

  const postsPerDay = Number(raw.postsPerDay);
  if (!Number.isInteger(postsPerDay) || postsPerDay < 1 || postsPerDay > MAX_POSTS_PER_DAY) {
    fields.push(`postsPerDay must be an integer between 1 and ${MAX_POSTS_PER_DAY}`);
  }

  const slotHours = Array.isArray(raw.slotHours)
    ? [...new Set(raw.slotHours.map((hour) => Number(hour)))].sort((a, b) => a - b)
    : [];
  if (slotHours.some((hour) => !Number.isInteger(hour) || hour < 0 || hour > 23)) {
    fields.push("slotHours must contain integers between 0 and 23");
  }
  if (Number.isInteger(postsPerDay) && slotHours.length < postsPerDay) {
    fields.push("slotHours must list at least postsPerDay distinct hours");
  }

  const topics = [];
  for (const [index, entry] of (Array.isArray(raw.topics) ? raw.topics : []).entries()) {
    const id = text(entry?.id);
    const topic = text(entry?.topic);
    if (!id || !/^[a-z0-9-]+$/.test(id)) fields.push(`topics[${index}].id must be a lowercase slug`);
    if (!topic) fields.push(`topics[${index}].topic is required`);
    if (id && topic) {
      topics.push({
        id,
        topic,
        queries: uniqueStrings(entry.queries).slice(0, 3),
        playStoreKeyword: text(entry.playStoreKeyword) || null,
      });
    }
  }
  if (topics.length === 0) fields.push("topics must contain at least one topic");

  const platforms = uniqueStrings(raw.platforms).map((entry) => entry.toLowerCase());
  if (platforms.length === 0) fields.push("platforms must list at least one platform");
  for (const platform of platforms) {
    if (!AUTOPILOT_PLATFORMS.includes(platform)) fields.push(`unsupported platform "${platform}"`);
  }

  const formats = uniqueStrings(raw.formats).map((entry) => entry.toLowerCase());
  const chosenFormats = formats.length ? formats : [...CREATIVE_FORMATS];
  for (const format of chosenFormats) {
    if (!CREATIVE_FORMATS.includes(format)) fields.push(`unsupported format "${format}"`);
  }

  const objective = (text(raw.objective) || "education").toLowerCase();
  if (!OBJECTIVES.includes(objective)) fields.push(`objective must be one of ${OBJECTIVES.join(", ")}`);

  const audience = text(raw.audience);
  if (!audience) fields.push("audience is required");

  if (fields.length) {
    throw new AutopilotConfigError(`Invalid autopilot config: ${fields.join("; ")}`, fields);
  }

  const rawPrivacy = raw.privacy && typeof raw.privacy === "object" ? raw.privacy : {};
  const youtubePrivacyStatus = ["public", "unlisted", "private"].includes(text(rawPrivacy.youtubePrivacyStatus))
    ? text(rawPrivacy.youtubePrivacyStatus)
    : "public";
  const tiktokPrivacyLevel = text(rawPrivacy.tiktokPrivacyLevel) || "SELF_ONLY";

  return {
    brand,
    approver: text(raw.approver),
    liveEnabled: raw.liveEnabled === true,
    postsPerDay,
    slotHours: slotHours.slice(0, MAX_POSTS_PER_DAY),
    topics,
    formats: chosenFormats,
    platforms,
    objective,
    audience,
    callToAction: text(raw.callToAction),
    playStoreUrl: text(raw.playStoreUrl) || null,
    hashtags: uniqueStrings(raw.hashtags),
    categories: uniqueStrings(raw.categories),
    durationDays: Number.isInteger(Number(raw.durationDays)) && Number(raw.durationDays) > 0 ? Number(raw.durationDays) : 7,
    maxDownloads: Math.min(10, Math.max(3, Number(raw.maxDownloads) || 6)),
    learnFromStats: raw.learnFromStats !== false,
    privacy: { youtubePrivacyStatus, tiktokPrivacyLevel },
  };
}

export function utcDate(now) {
  return now.toISOString().slice(0, 10);
}

export function plannedSlots(config, date) {
  return config.slotHours.slice(0, config.postsPerDay).map((hour) => ({
    slot: `${String(hour).padStart(2, "0")}:00`,
    hour,
    date,
    status: "pending",
  }));
}

export function slotTimeMs(date, hour) {
  return Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`);
}

/** Ensure today's slot list exists in state. */
export function ensureDay(state, date, config) {
  const base = state && typeof state === "object" ? state : {};
  const days = { ...(base.days ?? {}) };
  let created = false;
  if (!days[date]) {
    days[date] = { slots: plannedSlots(config, date) };
    created = true;
  } else {
    // Keep existing slots and add any new planned slot after a config edit.
    const slots = [...(days[date].slots ?? [])];
    const have = new Set(slots.map((slot) => slot.slot));
    for (const slot of plannedSlots(config, date)) {
      if (!have.has(slot.slot)) slots.push({ ...slot });
    }
    slots.sort((a, b) => Number(a.slot.slice(0, 2)) - Number(b.slot.slice(0, 2)));
    days[date] = { ...days[date], slots };
  }
  return {
    created,
    state: {
      schemaVersion: 1,
      topicScores: {},
      formatHistory: [],
      posts: [],
      days: {},
      ...base,
      days,
    },
  };
}

/**
 * Slots that are due now: scheduled time has passed, within the grace window,
 * and the slot is still pending. Old pending slots are not run late.
 */
export function dueSlots({ config, state, now, graceHours = DEFAULT_GRACE_HOURS }) {
  const date = utcDate(now);
  const ensured = ensureDay(state, date, config);
  const nowMs = now.getTime();
  const day = ensured.state.days[date];
  const due = [];
  for (const [index, slot] of day.slots.entries()) {
    if (slot.status !== "pending") continue;
    const at = slotTimeMs(date, Number(slot.slot.slice(0, 2)));
    if (nowMs >= at && nowMs - at <= graceHours * 3_600_000) {
      due.push({ slot: slot.slot, hour: Number(slot.slot.slice(0, 2)), index });
    }
  }
  return { state: ensured.state, date, created: ensured.created, due };
}

/**
 * Topic with the best learned score.
 * Topics used in the recent history are skipped while an unused topic exists,
 * so rotation is guaranteed; learned scores decide within the eligible set.
 */
export function pickTopic({ topics, scores = {}, recentTopicIds = [] }) {
  const recent = new Set(recentTopicIds.slice(0, 5));
  const fresh = topics.filter((topic) => !recent.has(topic.id));
  const eligible = fresh.length ? fresh : topics;
  let best = null;
  for (const topic of eligible) {
    const score = Number.isFinite(Number(scores?.[topic.id])) ? Number(scores[topic.id]) : 0;
    // Ties keep the order of the configured topic list, so the first unused
    // topic runs before later ones instead of the alphabetically first id.
    if (!best || score > best.score) {
      best = { topic, score };
    }
  }
  return best?.topic ?? null;
}

/**
 * Formats that the creative planner accepts for an objective without
 * external inputs. Trend-responsive needs live trend data and
 * product-demonstration needs first-party demo footage, so neither is chosen
 * automatically.
 */
export const EXTERNAL_INPUT_FORMATS = Object.freeze(["trend-responsive", "product-demonstration"]);

export function formatsForObjective(objective, formats = []) {
  const wanted = formats?.length ? formats : CREATIVE_FORMATS;
  const allowed = CREATIVE_FORMAT_RULES
    .filter((rule) => rule.objectives.includes(objective) && !EXTERNAL_INPUT_FORMATS.includes(rule.id))
    .map((rule) => rule.id);
  const filtered = wanted.filter((format) => allowed.includes(format));
  return filtered.length ? filtered : allowed;
}

/**
 * Format used least in the recent history. When several formats are tied on
 * use, the format with the better measured score wins. Unmeasured formats
 * keep their configured order so exploration still happens.
 */
export function pickFormat({ formats, formatHistory = [], formatScores = {} }) {
  const recent = formatHistory.slice(-FORMAT_HISTORY_WINDOW);
  const counts = formats.map((format) => ({
    format,
    count: recent.filter((entry) => entry === format).length,
    score: Number.isFinite(Number(formatScores?.[format])) && formatScores?.[format] !== null
      ? Number(formatScores[format])
      : null,
  }));
  if (counts.length === 0) return null;
  const minCount = Math.min(...counts.map((entry) => entry.count));
  return counts
    .filter((entry) => entry.count === minCount)
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))[0].format;
}

export function campaignIdFor({ brand, date, slot }) {
  const compactDate = date.replace(/-/g, "");
  const compactSlot = slot.replace(":", "");
  return `${brand}-auto-${compactDate}-${compactSlot}`;
}

export function recentTopicIds(state, limit = 5) {
  return (state?.posts ?? [])
    .filter((post) => post.topicId)
    .slice(-limit)
    .reverse()
    .map((post) => post.topicId);
}

/** Most recent curated angle ids, newest first. */
export function recentAngleIds(state, limit = 30) {
  return (state?.posts ?? [])
    .filter((post) => post.angleId)
    .slice(-limit)
    .reverse()
    .map((post) => post.angleId);
}

/** Convert measured metrics into one comparable score. */
export function scoreMetrics(metrics) {
  const views = Number(metrics?.views) || 0;
  const likes = Number(metrics?.likes) || 0;
  const comments = Number(metrics?.comments) || 0;
  return views + 5 * likes + 20 * comments;
}

/**
 * Apply measured platform stats to the stored posts and update topic scores.
 * `stats` entries: `{ platform, platformPostId, metrics: { views, likes, comments } }`.
 * The new topic score is a 50/50 blend of the previous score and the fresh
 * average for that topic, so one lucky video cannot dominate forever.
 */
export function applyStudy({ state, stats = [], studiedAt = null }) {
  const base = {
    schemaVersion: 1,
    topicScores: {},
    formatHistory: [],
    posts: [],
    days: {},
    ...(state ?? {}),
  };
  const posts = (base.posts ?? []).map((post) => ({
    ...post,
    ...(post.platforms ? { platforms: { ...post.platforms } } : {}),
  }));
  let matched = 0;

  const findPost = (entry) =>
    posts.find((candidate) => {
      // Flat record used by unit tests.
      if (candidate.platform === entry.platform && String(candidate.platformPostId) === String(entry.platformPostId)) {
        return true;
      }
      // Autopilot record: one post holds one entry per platform.
      const platformEntry = candidate.platforms?.[entry.platform];
      return Boolean(
        platformEntry?.platformPostId &&
        String(platformEntry.platformPostId) === String(entry.platformPostId),
      );
    });

  const blended = (scores, key, fresh) => {
    if (!key) return;
    const previous = Number.isFinite(Number(scores[key])) ? Number(scores[key]) : fresh;
    scores[key] = Math.round((previous * 0.5 + fresh * 0.5) * 100) / 100;
  };

  for (const entry of stats) {
    const post = findPost(entry);
    if (!post) continue;
    const metrics = {
      views: Number(entry.metrics?.views) || 0,
      likes: Number(entry.metrics?.likes) || 0,
      comments: Number(entry.metrics?.comments) || 0,
      studiedAt,
    };
    post.metrics = metrics;
    if (post.platforms?.[entry.platform]) {
      post.platforms[entry.platform] = { ...post.platforms[entry.platform], metrics };
    }
    post.score = scoreMetrics(metrics);
    matched += 1;
  }

  const byTopic = new Map();
  const byFormat = new Map();
  for (const post of posts) {
    if (typeof post.score !== "number") continue;
    if (post.topicId) {
      const list = byTopic.get(post.topicId) ?? [];
      list.push(post.score);
      byTopic.set(post.topicId, list);
    }
    if (post.format) {
      const list = byFormat.get(post.format) ?? [];
      list.push(post.score);
      byFormat.set(post.format, list);
    }
  }

  const average = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
  const topicScores = { ...(base.topicScores ?? {}) };
  for (const [topicId, list] of byTopic.entries()) blended(topicScores, topicId, average(list));
  const formatScores = { ...(base.formatScores ?? {}) };
  for (const [format, list] of byFormat.entries()) blended(formatScores, format, average(list));

  return {
    state: { ...base, posts, topicScores, formatScores, lastStudiedAt: studiedAt },
    matched,
  };
}

/** Ranked topic view for the plan output. */
export function topicRanking({ config, state }) {
  const scores = state?.topicScores ?? {};
  const recent = recentTopicIds(state);
  return config.topics
    .map((topic) => ({
      id: topic.id,
      topic: topic.topic,
      score: Number.isFinite(Number(scores[topic.id])) ? Number(scores[topic.id]) : 0,
      recent: recent.includes(topic.id),
    }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
