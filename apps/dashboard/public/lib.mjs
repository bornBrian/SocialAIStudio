/**
 * Pure presentation helpers shared by the dashboard UI and its Node tests.
 * No DOM access lives here so the module can be imported in both places.
 */

export const PLATFORMS = ["tiktok", "reels", "shorts"];

export const PLATFORM_LABELS = {
  tiktok: "TikTok",
  reels: "Instagram Reels",
  shorts: "YouTube Shorts",
};

export const OBJECTIVES = ["awareness", "consideration", "conversion", "education", "retention"];

export const CATEGORIES = ["skincare", "technology", "lifestyle", "reactions", "product-demos", "memes"];

export const CREATIVE_FORMATS = [
  { id: "educational-problem-solution", label: "Educational problem → solution" },
  { id: "myth-vs-fact", label: "Myth vs fact" },
  { id: "short-form-tips", label: "Short-form tips" },
  { id: "cinematic-story", label: "Cinematic story" },
  { id: "relatable-meme", label: "Relatable meme" },
  { id: "product-demonstration", label: "Product demonstration" },
  { id: "trend-responsive", label: "Trend responsive" },
];

const STATUS_LABELS = {
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  cancelling: "Cancelling",
  interrupted: "Interrupted",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  research: "Research",
  concepts: "Concepts",
  planned: "Planned",
  production: "Production",
  quality_review: "Quality review",
  approval_required: "Approval required",
  packaged: "Packaged",
  unknown: "Unknown",
};

const GATE_LABELS = {
  licenseVerified: "Licence verified",
  modelRelease: "Model release",
  propertyRelease: "Property release",
  trademarkReview: "Trademark review",
  brandPolicy: "Brand policy & claims",
  platformIntegration: "Platform integration",
  humanApproval: "Named human approval",
};

const DIMENSION_LABELS = [
  ["technical", "Technical"],
  ["story", "Story & hook"],
  ["visualDiversity", "Visual diversity"],
  ["scriptOriginality", "Script originality"],
  ["audio", "Audio"],
  ["platform", "Platform fit"],
  ["provenanceRights", "Provenance & rights"],
];

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? String(status ?? "Unknown").replace(/_/g, " ");
}

export function statusTone(status) {
  if (["succeeded", "approval_required", "packaged"].includes(status)) return "good";
  if (["failed", "cancelled"].includes(status)) return "bad";
  if (status === "interrupted") return "warn";
  if (["starting", "running", "cancelling", "queued", "production", "quality_review"].includes(status)) return "active";
  return "neutral";
}

export function qualityTone(score) {
  if (!Number.isFinite(score)) return "neutral";
  if (score >= 85) return "good";
  if (score >= 70) return "warn";
  return "bad";
}

export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" });
}

export function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value < 60) return `${value.toFixed(1)} s`;
  const minutes = Math.floor(value / 60);
  const rest = Math.round(value - minutes * 60);
  return `${minutes}m ${rest}s`;
}

export function formatRuntime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "0s";
  if (value < 60) return `${Math.round(value)}s`;
  const minutes = Math.floor(value / 60);
  return `${minutes}m ${Math.round(value - minutes * 60)}s`;
}

export function truncate(text, length = 100) {
  const value = String(text ?? "");
  return value.length <= length ? value : `${value.slice(0, Math.max(0, length - 1))}…`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function platformLabel(platform) {
  return PLATFORM_LABELS[platform] ?? platform;
}

export function formatPlatforms(platforms) {
  if (!Array.isArray(platforms) || platforms.length === 0) return "—";
  return platforms.map(platformLabel).join(", ");
}

export function creativeFormatLabel(id) {
  return CREATIVE_FORMATS.find((format) => format.id === id)?.label ?? (id ? String(id) : "Auto selected");
}

export function gateLabel(gate) {
  return GATE_LABELS[gate] ?? String(gate ?? "").replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase());
}

export function validateCampaignForm(values) {
  const errors = {};
  const brand = String(values.brand ?? "").trim();
  const campaignId = String(values.campaignId ?? "").trim();
  const topic = String(values.productOrTopic ?? "").trim();
  const audience = String(values.audience ?? "").trim();
  const objective = String(values.objective ?? "").trim();
  const category = String(values.category ?? "").trim();
  const durationDays = Number(values.durationDays);
  const platforms = Array.isArray(values.platforms) ? values.platforms : [];
  const concepts = Number(values.concepts);
  const maxDownloads = values.maxDownloads === "" || values.maxDownloads === undefined ? null : Number(values.maxDownloads);

  if (!brand) errors.brand = "Choose a brand.";
  if (!topic) errors.productOrTopic = "A topic is required.";
  else if (topic.length > 120) errors.productOrTopic = "Topic must be at most 120 characters.";
  if (!audience) errors.audience = "An audience is required.";
  else if (audience.length > 200) errors.audience = "Audience must be at most 200 characters.";
  if (!OBJECTIVES.includes(objective)) errors.objective = "Choose an objective.";
  if (!CATEGORIES.includes(category)) errors.category = "Choose a category.";
  if (platforms.length === 0) errors.platforms = "Select at least one platform.";
  if (platforms.some((platform) => !PLATFORMS.includes(platform))) errors.platforms = "Unsupported platform selected.";
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 90) {
    errors.durationDays = "Duration must be between 1 and 90 days.";
  }
  if (campaignId) {
    if (campaignId.length > 60) errors.campaignId = "Campaign id must be at most 60 characters.";
    else if (!/^[a-z0-9][a-z0-9-]*$/.test(campaignId)) {
      errors.campaignId = "Use lowercase letters, numbers and hyphens only.";
    }
  }
  if (values.creativeFormat && !CREATIVE_FORMATS.some((format) => format.id === values.creativeFormat)) {
    errors.creativeFormat = "Unsupported creative format.";
  }
  if (!Number.isInteger(concepts) || concepts < 2 || concepts > 6) {
    errors.concepts = "Concepts must be between 2 and 6.";
  }
  if (values.acquire) {
    if (maxDownloads !== null && (!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > 10)) {
      errors.maxDownloads = "Downloads must be between 1 and 10.";
    }
  }
  if (String(values.callToAction ?? "").length > 120) errors.callToAction = "CTA must be at most 120 characters.";

  return errors;
}

export function jobProgress(job) {
  const progress = Number(job?.progress);
  if (!Number.isFinite(progress)) return 0;
  return Math.max(0, Math.min(100, Math.round(progress)));
}

export function jobDurationSeconds(job) {
  if (!job?.startedAt) return null;
  const start = new Date(job.startedAt).getTime();
  const end = job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, (end - start) / 1000);
}

export function buildQualityRows(quality) {
  const dimensions = quality?.dimensions ?? {};
  return DIMENSION_LABELS.filter(([key]) => dimensions[key]).map(([key, label]) => ({
    key,
    label,
    score: Number(dimensions[key].score),
    reason: dimensions[key].reason ?? "",
  }));
}

export function groupArtifacts(artifacts) {
  const labels = {
    video: "Video",
    audio: "Audio",
    image: "Images",
    text: "Manifests & reports",
    other: "Other",
  };
  const groups = new Map();

  for (const artifact of artifacts ?? []) {
    const kind = artifact.kind ?? "other";
    if (!groups.has(kind)) groups.set(kind, { kind, label: labels[kind] ?? "Other", items: [] });
    groups.get(kind).items.push(artifact);
  }

  return ["video", "audio", "image", "text", "other"]
    .filter((kind) => groups.has(kind))
    .map((kind) => groups.get(kind));
}

export function reviewState(review) {
  if (!review) return { label: "Not reviewed", tone: "neutral" };
  if (review.decision === "approved") return { label: "Review approved locally", tone: "good" };
  if (review.decision === "rejected") return { label: "Rejected", tone: "bad" };
  return { label: "Changes requested", tone: "bad" };
}

export function safeFileNameForDownload(name) {
  return String(name ?? "artifact").replace(/[^\w.\- ]+/g, "_");
}
