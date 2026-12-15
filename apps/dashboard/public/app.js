import {
  PLATFORMS,
  PLATFORM_LABELS,
  OBJECTIVES,
  CATEGORIES,
  CREATIVE_FORMATS,
  statusLabel,
  statusTone,
  qualityTone,
  formatDate,
  formatDateTime,
  formatBytes,
  formatDuration,
  formatRuntime,
  truncate,
  escapeHtml,
  platformLabel,
  formatPlatforms,
  creativeFormatLabel,
  gateLabel,
  validateCampaignForm,
  jobProgress,
  jobDurationSeconds,
  buildQualityRows,
  groupArtifacts,
  reviewState,
} from "./lib.mjs";

const view = document.getElementById("view");
const titleNode = document.getElementById("view-title");
const subtitleNode = document.getElementById("view-subtitle");
const healthNode = document.getElementById("engine-health");
const queueBadge = document.getElementById("queue-badge");
const recoveryBadge = document.getElementById("recovery-badge");
const refreshButton = document.getElementById("refresh");
const indexNode = document.getElementById("view-index");
const toastRegion = document.getElementById("toast-region");

const NAV_VIEWS = ["overview", "create", "campaigns", "queue", "publishing", "analytics", "brands", "operations", "intelligence"];
const SECTION_INDEX = {
  overview: "01",
  create: "02",
  campaigns: "03",
  campaign: "03",
  queue: "04",
  publishing: "05",
  analytics: "06",
  brands: "07",
  operations: "08",
  intelligence: "09",
};
const VIEW_COPY = {
  overview: ["Overview", "Live production state from campaign packages on disk."],
  create: ["New campaign", "A real brief, executed by the existing production engine."],
  campaigns: ["Campaigns", "Every package on disk, with quality, provenance and review state."],
  queue: ["Production queue", "Real process status, stage progress and recovery controls."],
  publishing: ["Publishing queue", "Validated publication plans for each platform. Live publishing stays closed."],
  analytics: ["Analytics", "Measured performance imports, attributed to the brand, campaign and creative variant."],
  brands: ["Brand configuration", "Independent presentation, voice and end-card copy for every brand."],
  operations: ["Operations", "Measured service health, interrupted work, dependencies and local recovery."],
  intelligence: ["Intelligence", "Research evidence, campaign proposals, creative decisions, performance learning and automation controls."],
  campaign: ["Campaign detail", "Preview, platform copy, quality evidence and review."],
};

const state = {
  view: "overview",
  detailId: null,
  detailTab: "overview",
  overview: null,
  campaigns: [],
  jobs: [],
  queueControl: { paused: false, pausedAt: null, queued: 0 },
  brands: [],
  brandId: null,
  diagnostics: null,
  backups: [],
  detail: null,
  publishing: null,
  connections: null,
  analytics: null,
  intelligence: null,
  intelBrandId: null,
  filters: { q: "", status: "", platform: "", brandId: "" },
  openLogs: new Set(),
  queueSignature: "",
  routeToken: 0,
  pollTick: 0,
  animateNext: false,
};

class ApiError extends Error {
  constructor(message, { status, fields, detail } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields ?? [];
    this.detail = detail ?? null;
  }
}

function csrfToken() {
  const match = document.cookie.match(/(?:^|; )studio_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function api(path, options = {}) {
  const method = String(options.method ?? "GET").toUpperCase();
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(method === "GET" || method === "HEAD" ? {} : { "x-csrf-token": csrfToken() ?? "" }),
    ...(options.headers ?? {}),
  };
  const response = await fetch(path, {
    ...options,
    headers,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 401 && data?.authRequired) {
    window.location.assign("/login");
    throw new ApiError("Authentication required.", { status: 401 });
  }
  if (!response.ok) {
    throw new ApiError(data?.error ?? `Request failed (${response.status}).`, {
      status: response.status,
      fields: data?.fields,
      detail: data?.detail,
    });
  }
  return data;
}

function primePreviewVideos() {
  for (const video of view.querySelectorAll("video[data-seek-preview]")) {
    if (video.dataset.primed) continue;
    video.dataset.primed = "true";
    const frame = video.closest(".screening-frame");
    const reveal = () => frame?.classList.add("is-ready");
    const seek = () => {
      try {
        if (video.readyState >= 2 && video.currentTime === 0) {
          video.currentTime = Math.min(0.8, Math.max(0.1, (video.duration || 1) * 0.08));
        }
        if (video.readyState >= 3) reveal();
      } catch {
        // A browser may reject an early seek; the designed poster remains.
      }
    };
    video.addEventListener("loadeddata", seek, { once: true });
    video.addEventListener("seeked", reveal, { once: true });
    video.addEventListener("playing", reveal, { once: true });
    if (video.readyState >= 2) seek();
  }
}

function setView(html) {
  view.innerHTML = html;
  view.setAttribute("aria-busy", "false");
  view.classList.remove("is-fresh");
  if (state.animateNext) {
    state.animateNext = false;
    void view.offsetWidth;
    view.classList.add("is-fresh");
  }
  primePreviewVideos();
}

function setBusy(label = "Loading…") {
  view.setAttribute("aria-busy", "true");
  view.innerHTML = `<div class="loading-panel">${escapeHtml(label)}</div>`;
}

function toast(message, tone = "ok") {
  const node = document.createElement("div");
  node.className = `toast ${tone === "ok" ? "" : tone}`;
  node.textContent = message;
  toastRegion.append(node);
  setTimeout(() => node.remove(), 5200);
}

function badge(text, tone = "neutral") {
  return `<span class="badge ${tone}">${escapeHtml(text)}</span>`;
}

function statCard(label, value, foot, tone = "") {
  return `
    <div class="stat-card">
      <div class="stat-label">${escapeHtml(label)}</div>
      <div class="stat-value ${tone}">${escapeHtml(value)}</div>
      <div class="stat-foot">${escapeHtml(foot)}</div>
    </div>`;
}

function qualityBadge(score) {
  if (!Number.isFinite(score)) return badge("No score", "neutral");
  return badge(`${score}/100`, qualityTone(score));
}

function emptyState(title, body, action = "") {
  return `<div class="empty"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span>${action ? `<div style="margin-top:14px">${action}</div>` : ""}</div>`;
}

function errorPanel(message, action = true) {
  return `
    <div class="panel">
      <div class="panel-header"><div><h2>Could not load this view</h2><p>${escapeHtml(message)}</p></div></div>
      ${action ? `<button class="button secondary" type="button" data-action="retry-route">Try again</button>` : ""}
    </div>`;
}

function fileUrl(campaignId, relativePath, download = false) {
  const base = `/api/campaigns/${encodeURIComponent(campaignId)}/file?path=${encodeURIComponent(relativePath)}`;
  return download ? `${base}&download=1` : base;
}

function parseRoute() {
  const raw = window.location.hash.replace(/^#\/?/, "").trim();
  if (!raw) return { view: "overview", id: null };
  const [first, second] = raw.split("/");
  if (first === "campaign" && second) return { view: "campaign", id: decodeURIComponent(second) };
  if (NAV_VIEWS.includes(first)) return { view: first, id: null };
  return { view: "overview", id: null };
}

function navigate(nextView, id = null) {
  const target = id ? `#/${nextView}/${encodeURIComponent(id)}` : `#/${nextView}`;
  if (window.location.hash === target) {
    void renderRoute();
  } else {
    window.location.hash = target;
  }
}

function updateNav(activeView) {
  const navKey = activeView === "campaign" ? "campaigns" : activeView;
  for (const item of document.querySelectorAll(".nav-item")) {
    item.classList.toggle("active", item.dataset.nav === navKey);
  }
  const [title, subtitle] = VIEW_COPY[activeView] ?? VIEW_COPY.overview;
  titleNode.textContent = title;
  subtitleNode.textContent = subtitle;
  indexNode.textContent = SECTION_INDEX[activeView] ?? "01";
}

function updateQueueBadge(jobs) {
  const active = jobs.filter((job) => ["queued", "starting", "running", "cancelling"].includes(job.status)).length;
  queueBadge.hidden = active === 0;
  queueBadge.textContent = String(active);
  const recovery = jobs.filter((job) => job.recovery?.required).length;
  recoveryBadge.hidden = recovery === 0;
  recoveryBadge.textContent = String(recovery);
}

async function checkHealth() {
  try {
    const health = await api("/api/health");
    const status = health.status ?? "ok";
    healthNode.className = `health ${status === "ok" ? "ok" : status === "storage_error" ? "bad" : "warn"}`;
    healthNode.textContent =
      status === "ok"
        ? "Engine online"
        : status === "recovery_required"
          ? "Recovery required"
          : status === "storage_error"
            ? "State storage error"
            : "Engine degraded";
    return health;
  } catch {
    healthNode.className = "health bad";
    healthNode.textContent = "Engine unreachable";
    return null;
  }
}

async function loadJobs() {
  const [data, control] = await Promise.all([api("/api/jobs"), api("/api/queue").catch(() => null)]);
  state.jobs = data.jobs ?? [];
  if (control?.control) state.queueControl = control.control;
  updateQueueBadge(state.jobs);
  return state.jobs;
}

async function loadOperations() {
  const [diagnostics, backups] = await Promise.all([api("/api/diagnostics"), api("/api/backups")]);
  state.diagnostics = diagnostics;
  state.backups = backups.backups ?? [];
  return diagnostics;
}

async function loadPublishing() {
  state.publishing = await api("/api/publishing");
  return state.publishing;
}

async function loadConnections() {
  state.connections = await api("/api/connections");
  return state.connections;
}

async function loadAnalytics() {
  state.analytics = await api("/api/analytics");
  return state.analytics;
}

async function loadIntelligence() {
  state.intelligence = await api("/api/intelligence");
  return state.intelligence;
}

async function loadCampaigns() {
  const params = new URLSearchParams();
  if (state.filters.q) params.set("q", state.filters.q);
  if (state.filters.status) params.set("status", state.filters.status);
  if (state.filters.platform) params.set("platform", state.filters.platform);
  if (state.filters.brandId) params.set("brandId", state.filters.brandId);
  const data = await api(`/api/campaigns?${params.toString()}`);
  state.campaigns = data.campaigns ?? [];
  return state.campaigns;
}

function qualityBuckets(overview) {
  const buckets = overview.qualityBuckets ?? {};
  const total = (buckets.strong ?? 0) + (buckets.solid ?? 0) + (buckets.watch ?? 0);
  return [
    { key: "strong", label: "Strong", value: buckets.strong ?? 0, className: "" },
    { key: "solid", label: "Solid", value: buckets.solid ?? 0, className: "warn" },
    { key: "watch", label: "Watch", value: buckets.watch ?? 0, className: "bad" },
  ].map((bucket) => ({
    ...bucket,
    percent: total > 0 ? Math.round((bucket.value / total) * 100) : 0,
    total,
  }));
}

function renderOverview(overview, jobs) {
  const totals = overview.totals;
  const buckets = qualityBuckets(overview);
  const bucketTotal = buckets[0]?.total ?? 0;
  const activeJobs = jobs.filter((job) => job.status === "running" || job.status === "queued");
  const recentJobs = activeJobs.length > 0 ? activeJobs.slice(0, 4) : jobs.slice(0, 4);
  const recent = overview.recent ?? [];
  const latest = recent[0] ?? null;
  const pendingTarget = recent.find((campaign) => campaign.status === "approval_required") ?? latest;
  const activeCount = (totals.activeJobs ?? 0) + (totals.queuedJobs ?? 0);
  const today = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
  const latestVideo = latest?.videoFile
    ? `<div class="screening-frame">
         <div class="screening-poster" aria-hidden="true">
           <span class="poster-kicker">Now screening</span>
           <span class="poster-title">${escapeHtml(latest.topic ?? latest.campaignId)}</span>
           <span class="poster-meta">${escapeHtml(latest.campaignId)}</span>
           <span class="poster-rule"></span>
         </div>
         <video controls playsinline preload="auto" data-seek-preview src="${fileUrl(latest.campaignId, latest.videoFile)}#t=0.8"></video>
       </div>`
    : emptyState("No rendered cut yet", "A package with a verified MP4 will appear here as soon as production completes.");

  const campaignEntries = recent.length
    ? recent
        .slice(0, 5)
        .map(
          (campaign, index) => `
        <article class="campaign-entry" data-action="open-campaign" data-id="${escapeHtml(campaign.campaignId)}" tabindex="0" aria-label="Open ${escapeHtml(campaign.campaignId)}">
          <span class="entry-no">${String(index + 1).padStart(2, "0")}</span>
          <div class="entry-body">
            <h3>${escapeHtml(campaign.topic ?? campaign.campaignId)}</h3>
            <p class="entry-meta"><span class="mono">${escapeHtml(campaign.campaignId)}</span> · ${escapeHtml(creativeFormatLabel(campaign.format))} · ${escapeHtml(formatDate(campaign.createdAt))}</p>
          </div>
          <div class="entry-quality">
            <strong class="${qualityTone(campaign.qualityOverall)}">${campaign.qualityOverall == null ? "—" : escapeHtml(campaign.qualityOverall)}</strong>
            <small>Quality</small>
          </div>
          <div class="entry-state">
            ${badge(statusLabel(campaign.status), statusTone(campaign.status))}
            <span class="gate-note">${campaign.openGateCount ?? 0} gate${(campaign.openGateCount ?? 0) === 1 ? "" : "s"} open</span>
          </div>
        </article>`,
        )
        .join("")
    : emptyState("The desk is empty", "No campaign packages have been produced yet. Start with a brief.");

  const activityRows = recentJobs.length
    ? recentJobs
        .map(
          (job) => `
        <div class="activity-row">
          <div>
            <div class="cell-title">${escapeHtml(job.campaignId)}</div>
            <div class="cell-sub">${escapeHtml(job.stageLabel ?? "Waiting for the first stage")}</div>
          </div>
          <div class="right">
            ${badge(statusLabel(job.status), statusTone(job.status))}
            <div class="cell-sub">${escapeHtml(formatDateTime(job.createdAt))}</div>
          </div>
        </div>`,
        )
        .join("")
    : `<p class="small muted" style="padding:14px 0">No production jobs yet. A new brief starts the real orchestrator.</p>`;

  const qualityStack = buckets
    .map((bucket) => `<span class="${bucket.key}" style="width:${bucket.percent}%" title="${escapeHtml(bucket.label)}: ${bucket.value}"></span>`)
    .join("");

  setView(`
    <div class="stack">
      <section class="overview-lead">
        <div class="overview-lead-copy">
          <span class="kicker">The production desk / ${escapeHtml(today)}</span>
          <h2>Campaigns<br />are made here.<br /><em>Publishing is not.</em></h2>
          <p class="lead">A researched, cast, rendered and quality-checked campaign package — every time. The studio stops at human review, so nothing leaves this machine unexamined.</p>
          <div class="lead-actions">
            <button class="button" type="button" data-action="go-create">Start a campaign</button>
            ${
              pendingTarget
                ? `<button class="button ghost" type="button" data-action="open-campaign" data-id="${escapeHtml(pendingTarget.campaignId)}">${totals.pendingReview > 0 ? "Review latest package" : "Open latest package"}</button>`
                : ""
            }
          </div>
        </div>

        <aside class="desk-status" aria-label="Desk status">
          <div class="desk-line"><span>Engine</span><strong class="ok">Online</strong></div>
          <div class="desk-line"><span>Awaiting review</span><strong>${totals.pendingReview}</strong></div>
          <div class="desk-line"><span>Production</span><strong>${activeCount > 0 ? `${activeCount} active` : "Idle"}</strong></div>
          <div class="desk-line"><span>Latest cut</span><strong>${escapeHtml(latest?.campaignId ?? "None yet")}</strong></div>
          <p class="desk-note">Observed from campaign packages on disk. No platform analytics, no pre-seeded campaigns, no fabricated progress.</p>
        </aside>
      </section>

      <section class="ledger" aria-label="Production ledger">
        <div>
          <span class="ledger-label">Packages on disk</span>
          <strong>${totals.campaigns}</strong>
          <small>${totals.withQualityReports} with a seven-dimension quality report</small>
        </div>
        <div>
          <span class="ledger-label">Mean quality</span>
          <strong class="${qualityTone(totals.averageQuality)}">${totals.averageQuality == null ? "—" : escapeHtml(totals.averageQuality)}</strong>
          <small>${totals.strong} package${totals.strong === 1 ? "" : "s"} at 85 or above</small>
        </div>
        <div>
          <span class="ledger-label">Awaiting a human</span>
          <strong class="${totals.pendingReview > 0 ? "warn" : "good"}">${totals.pendingReview}</strong>
          <small>${totals.approvedReviews} internal review approval${totals.approvedReviews === 1 ? "" : "s"} recorded</small>
        </div>
        <div>
          <span class="ledger-label">Rendered runtime</span>
          <strong>${escapeHtml(formatRuntime(totals.renderedDurationSeconds))}</strong>
          <small>${totals.failedJobs} failed job${totals.failedJobs === 1 ? "" : "s"} available for recovery</small>
        </div>
      </section>

      <div class="overview-grid">
        <section class="desk-column" aria-labelledby="desk-campaigns">
          <div class="section-head">
            <span class="section-no">01</span>
            <h2 id="desk-campaigns">Campaigns on the desk</h2>
            <button class="link-button" type="button" data-action="go-campaigns">Full index →</button>
          </div>
          <div class="campaign-index">${campaignEntries}</div>

          <div class="section-head" style="margin-top:6px">
            <span class="section-no">02</span>
            <h2>Queue activity</h2>
            <button class="link-button" type="button" data-action="go-queue">Open queue →</button>
          </div>
          <div class="activity-list">${activityRows}</div>
        </section>

        <aside class="desk-column">
          <section class="screening" aria-labelledby="latest-cut">
            <div class="screening-head">
              <div><span class="kicker">Latest cut</span><h2 id="latest-cut" style="margin-top:4px">Screening room</h2></div>
              ${latest?.verifiedRender ? badge("Verified", "good") : ""}
            </div>
            ${latestVideo}
            ${
              latest
                ? `<div class="screening-meta"><strong>${escapeHtml(latest.topic ?? latest.campaignId)}</strong><span>${escapeHtml(latest.campaignId)}${latest.durationSeconds ? ` · ${escapeHtml(formatDuration(latest.durationSeconds))}` : ""}</span></div>`
                : ""
            }
            ${latest ? `<div class="button-row" style="justify-content:center;margin-top:12px"><button class="button ghost small" type="button" data-action="open-campaign" data-id="${escapeHtml(latest.campaignId)}">Open dossier</button></div>` : ""}
          </section>

          <section class="panel" aria-labelledby="gate-head">
            <div class="panel-header">
              <div><h2 id="gate-head">The gate</h2><p>Enforced by the orchestrator and the package schema, not by this interface.</p></div>
            </div>
            <div class="guardrail">
              <div class="guardrail-line"><span>Publishing</span>${badge("Disabled", "warn")}</div>
              <div class="guardrail-line"><span>Scheduling</span>${badge("Disabled", "warn")}</div>
              <div class="guardrail-line"><span>Platform calls</span>${badge("None", "teal")}</div>
              <div class="guardrail-line"><span>Human approval</span>${badge("Required", "warn")}</div>
            </div>
            <p class="small muted" style="margin-top:14px">A local review record is an internal note. It cannot approve a licence, verify a release, open a publishing gate or distort <span class="mono">approval.json</span>.</p>
          </section>
        </aside>
      </div>

      <section class="panel quality-wide" aria-labelledby="quality-head">
        <div class="panel-header">
          <div><h2 id="quality-head">Quality distribution</h2><p>Seven independently scored dimensions per package. High scores are evidence, not a publishing permission.</p></div>
        </div>
        ${bucketTotal > 0 ? `<div class="quality-stack" role="img" aria-label="Quality distribution: ${buckets.map((bucket) => `${bucket.label} ${bucket.value}`).join(", ")}">${qualityStack}</div>` : `<p class="small muted">No quality reports are available yet.</p>`}
        <div class="quality-key">
          ${buckets
            .map(
              (bucket) => `<div class="quality-key-item"><div><span class="swatch ${bucket.key === "strong" ? "" : bucket.key}"></span><span>${escapeHtml(bucket.label)} <span class="faint">· ${bucket.key === "strong" ? "85+" : bucket.key === "solid" ? "70–84" : "below 70"}</span></span></div><span class="count">${bucket.value}</span></div>`,
            )
            .join("")}
        </div>
      </section>
    </div>
  `);
}

function fieldError(field) {
  return `<div class="error" data-error="${field}"></div>`;
}

function renderCreate() {
  if (state.brands.length === 0) {
    setView(emptyState("No brand profiles found", "Add a brand profile under config/brands before creating a campaign."));
    return;
  }

  const firstBrand = state.brands.find((brand) => brand.id === state.brandId) ?? state.brands[0];
  state.brandId = firstBrand.id;
  const brandOptions = state.brands
    .map((brand) => `<option value="${escapeHtml(brand.id)}" ${brand.id === firstBrand.id ? "selected" : ""}>${escapeHtml(brand.name)}</option>`)
    .join("");
  const platformChecks = PLATFORMS.map((platform) => {
    const checked = platform === (firstBrand.defaultPlatform ?? "tiktok");
    return `<label class="check-chip"><input type="checkbox" name="platforms" value="${platform}" ${checked ? "checked" : ""} />${escapeHtml(PLATFORM_LABELS[platform])}</label>`;
  }).join("");
  const objectiveOptions = OBJECTIVES.map(
    (objective) => `<option value="${objective}" ${objective === "education" ? "selected" : ""}>${escapeHtml(objective[0].toUpperCase() + objective.slice(1))}</option>`,
  ).join("");
  const categoryOptions = CATEGORIES.map(
    (category) => `<option value="${category}" ${category === "skincare" ? "selected" : ""}>${escapeHtml(category)}</option>`,
  ).join("");
  const formatOptions = [
    `<option value="">Auto-select from the brief</option>`,
    ...CREATIVE_FORMATS.map((format) => `<option value="${format.id}">${escapeHtml(format.label)}</option>`),
  ].join("");

  setView(`
    <div class="stack">
      <div class="campaigns-head">
        <div>
          <span class="kicker">Commission a package</span>
          <h2>Write the brief.<br /><em>The studio does the rest.</em></h2>
          <p>A validated brief goes straight to the existing engine: research, concepts, casting, a local FFmpeg render, the quality gate and an approval_required package.</p>
        </div>
        ${badge("Real engine", "teal")}
      </div>

      <div class="create-layout">
        <section class="panel sheet">
          <div class="form-head">
            <div><span class="kicker">Production brief</span><h2>New campaign</h2><p>Nothing here is mocked. Submitting launches services/orchestrator/src/campaign.mjs.</p></div>
            <span class="eyebrow">Local render</span>
          </div>
          <form id="campaign-form" novalidate>
            <div class="form-grid">
              <div class="form-section-title span-2"><span>01</span> Brand &amp; identification</div>
              <div class="field" data-field="brand">
              <label for="brand">Brand</label>
              <select class="select" id="brand" name="brand">${brandOptions}</select>
              ${fieldError("brand")}
            </div>
            <div class="field" data-field="campaignId">
              <label for="campaignId">Campaign ID <span class="hint">(optional)</span></label>
              <input class="input" id="campaignId" name="campaignId" placeholder="Auto-generated from brand, date and brief hash" maxlength="60" />
              <span class="hint">Existing packages are never overwritten.</span>
              ${fieldError("campaignId")}
            </div>
            <div class="form-section-title span-2"><span>02</span> The subject</div>
            <div class="field span-2" data-field="productOrTopic">
              <label for="productOrTopic">Topic or product</label>
              <input class="input" id="productOrTopic" name="productOrTopic" placeholder="e.g. winter skin barrier hydration" maxlength="120" />
              ${fieldError("productOrTopic")}
            </div>
            <div class="field span-2" data-field="audience">
              <label for="audience">Audience</label>
              <input class="input" id="audience" name="audience" placeholder="Who is this for, and what do they currently believe?" maxlength="200" />
              ${fieldError("audience")}
            </div>
            <div class="field" data-field="objective">
              <label for="objective">Objective</label>
              <select class="select" id="objective" name="objective">${objectiveOptions}</select>
              ${fieldError("objective")}
            </div>
            <div class="field" data-field="category">
              <label for="category">Media category</label>
              <select class="select" id="category" name="category">${categoryOptions}</select>
              <span class="hint">Decides which footage pool is eligible.</span>
              ${fieldError("category")}
            </div>
            <div class="form-section-title span-2"><span>03</span> Direction &amp; distribution</div>
            <div class="field" data-field="creativeFormat">
              <label for="creativeFormat">Creative format</label>
              <select class="select" id="creativeFormat" name="creativeFormat">${formatOptions}</select>
              ${fieldError("creativeFormat")}
            </div>
            <div class="field" data-field="durationDays">
              <label for="durationDays">Campaign window (days)</label>
              <input class="input" id="durationDays" name="durationDays" type="number" min="1" max="90" value="7" />
              ${fieldError("durationDays")}
            </div>
            <div class="field span-2" data-field="platforms">
              <label>Target platforms</label>
              <div class="check-row">${platformChecks}</div>
              ${fieldError("platforms")}
            </div>
            <div class="field" data-field="callToAction">
              <label for="callToAction">Call to action <span class="hint">(optional)</span></label>
              <input class="input" id="callToAction" name="callToAction" placeholder="${escapeHtml(firstBrand.endCard?.cta ?? "Search ClearSkin AI")}" maxlength="120" />
              ${fieldError("callToAction")}
            </div>
            <div class="field" data-field="researchQueries">
              <label for="researchQueries">Research queries <span class="hint">(optional)</span></label>
              <input class="input" id="researchQueries" name="researchQueries" placeholder="Comma separated; defaults to the topic" maxlength="300" />
            </div>
            <div class="form-section-title span-2"><span>04</span> Production options</div>
            <div class="field span-2">
              <div class="grid two">
                <label class="toggle-row">
                  <input type="checkbox" name="creative" checked />
                  <span><strong>Creative planning</strong><span>Format, casting, typography, sound and seven-dimension quality.</span></span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" name="offline" />
                  <span><strong>Offline research</strong><span>Skip public headline feeds and label research unavailable.</span></span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" name="acquire" id="acquire-toggle" />
                  <span><strong>Acquire new footage</strong><span>Run Pexels acquisition before selection. Requires the local API key.</span></span>
                </label>
                <div class="field" data-field="maxDownloads">
                  <label for="maxDownloads">New clips to acquire</label>
                  <input class="input" id="maxDownloads" name="maxDownloads" type="number" min="1" max="10" value="3" />
                  <span class="hint">Only used when acquisition is enabled. Phase caps still apply.</span>
                  ${fieldError("maxDownloads")}
                </div>
                <div class="field" data-field="concepts">
                  <label for="concepts">Concepts to generate</label>
                  <input class="input" id="concepts" name="concepts" type="number" min="2" max="6" value="3" />
                  ${fieldError("concepts")}
                </div>
              </div>
            </div>
          </div>

          <div class="form-errors" id="campaign-form-errors" hidden></div>

          <div class="form-actions">
            <span class="small muted">Rendering is local and typically takes 1–5 minutes. The queue reports the real process stage.</span>
            <button class="button" type="submit" id="campaign-submit">Start production</button>
          </div>
        </form>
        </section>

        <aside class="create-aside">
          <section class="brand-slate">
            <span class="kicker">On the slate</span>
            <strong>${escapeHtml(firstBrand.name)}</strong>
            <p>${escapeHtml(firstBrand.description ?? "Presentation and voice come from the brand profile.")}</p>
            <dl class="kv">
              <dt>Default platform</dt><dd>${escapeHtml(platformLabel(firstBrand.defaultPlatform))}</dd>
              <dt>Aspect</dt><dd>${escapeHtml(firstBrand.defaultAspect ?? "—")}</dd>
              <dt>Fallback scenes</dt><dd>${(firstBrand.scenes ?? []).length}</dd>
              <dt>Hashtags</dt><dd>${(firstBrand.copy?.hashtags ?? []).length}</dd>
            </dl>
          </section>

          <section class="aside-note">
            <span class="kicker">The run</span>
            <h3>Deterministic and transactional.</h3>
            <ol class="process-list">
              <li>Brief validation and public research</li>
              <li>Concept scoring and duplicate rejection</li>
              <li>Creative plan, script and platform copy</li>
              <li>Footage casting with freshness and provenance checks</li>
              <li>Local FFmpeg render and technical verification</li>
              <li>Quality gate, manifest and approval_required state</li>
            </ol>
          </section>

          <section class="aside-note">
            <span class="kicker">Fail-closed</span>
            <h3>Nothing is published.</h3>
            <p>Publishing and scheduling stay disabled. No platform API is called, no secret is read, and a failed run leaves the previous package untouched.</p>
            <div class="badge-row">
              ${badge("Publishing disabled", "warn")}
              ${badge("Scheduling disabled", "warn")}
              ${badge("Human review", "warn")}
            </div>
          </section>
        </aside>
      </div>
    </div>
  `);
}

function renderCampaignRows() {
  const rows = state.campaigns.length
    ? state.campaigns
        .map(
          (campaign, index) => `
      <tr class="clickable" data-action="open-campaign" data-id="${escapeHtml(campaign.campaignId)}" tabindex="0" aria-label="Open ${escapeHtml(campaign.campaignId)}">
        <td class="cell-index">${String(index + 1).padStart(2, "0")}</td>
        <td>
          <div class="cell-title">${escapeHtml(campaign.topic ?? campaign.campaignId)}</div>
          <div class="cell-sub mono">${escapeHtml(campaign.campaignId)} · ${escapeHtml(campaign.brandId ?? "no brand")}</div>
        </td>
        <td>${escapeHtml(creativeFormatLabel(campaign.format))}</td>
        <td>${escapeHtml(formatPlatforms(campaign.platforms))}</td>
        <td>${qualityBadge(campaign.qualityOverall)}</td>
        <td>${badge(statusLabel(campaign.status), statusTone(campaign.status))}</td>
        <td class="muted nowrap">${escapeHtml(campaign.durationSeconds ? formatDuration(campaign.durationSeconds) : "—")}</td>
        <td class="muted nowrap">${escapeHtml(formatDate(campaign.createdAt))}</td>
      </tr>`,
        )
        .join("")
    : `<tr><td colspan="8"><div class="empty" style="border:none"><strong>No campaigns match these filters</strong><span>Adjust the search or create a new campaign.</span></div></td></tr>`;

  const rowsNode = document.getElementById("campaign-rows");
  if (rowsNode) rowsNode.innerHTML = rows;
  const countNode = document.getElementById("campaign-count");
  if (countNode) countNode.textContent = `${state.campaigns.length} package${state.campaigns.length === 1 ? "" : "s"}`;
}

function renderCampaigns() {
  const statuses = ["research", "concepts", "planned", "production", "quality_review", "approval_required"];
  const statusOptions = [
    `<option value="">All statuses</option>`,
    ...statuses.map((status) => `<option value="${status}" ${state.filters.status === status ? "selected" : ""}>${escapeHtml(statusLabel(status))}</option>`),
  ].join("");
  const platformOptions = [
    `<option value="">All platforms</option>`,
    ...PLATFORMS.map((platform) => `<option value="${platform}" ${state.filters.platform === platform ? "selected" : ""}>${escapeHtml(PLATFORM_LABELS[platform])}</option>`),
  ].join("");
  const brandOptions = [
    `<option value="">All brands</option>`,
    ...state.brands.map(
      (brand) => `<option value="${escapeHtml(brand.id)}" ${state.filters.brandId === brand.id ? "selected" : ""}>${escapeHtml(brand.name)}</option>`,
    ),
  ].join("");

  setView(`
    <div class="stack">
      <div class="campaigns-head">
        <div>
          <span class="kicker">Campaign index</span>
          <h2>Every cut on one desk.</h2>
          <p>Each row is a real package on disk. Open one for the cut, its quality evidence, provenance, platform copy and review record.</p>
        </div>
        <button class="button" type="button" data-action="go-create">New campaign</button>
      </div>

      <div class="filter-bar">
        <div class="filter-field" style="flex:1">
          <label for="campaign-search">Search the index</label>
          <input class="input" id="campaign-search" type="search" placeholder="Campaign, topic or format…" value="${escapeHtml(state.filters.q)}" />
        </div>
        <div class="filter-field">
          <label for="campaign-status">State</label>
          <select class="select" id="campaign-status">${statusOptions}</select>
        </div>
        <div class="filter-field">
          <label for="campaign-platform">Platform</label>
          <select class="select" id="campaign-platform">${platformOptions}</select>
        </div>
        <div class="filter-field">
          <label for="campaign-brand">Brand</label>
          <select class="select" id="campaign-brand">${brandOptions}</select>
        </div>
        <span class="filter-count" id="campaign-count"></span>
      </div>

      <div class="panel flush">
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>#</th><th>Campaign</th><th>Format</th><th>Platforms</th><th>Quality</th><th>State</th><th>Runtime</th><th>Created</th></tr></thead>
            <tbody id="campaign-rows"></tbody>
          </table>
        </div>
      </div>

      <div class="info-box">Publishing is disabled for every package. A high quality score is evidence for review, not permission to publish.</div>
    </div>
  `);
  renderCampaignRows();
}

function publishingTone(status) {
  if (status === "ready") return "good";
  if (status === "blocked" || status === "failed") return "bad";
  if (status === "queued") return "active";
  return "neutral";
}

function connectionTone(state) {
  if (state === "connected") return "good";
  if (state === "expired" || state === "failed") return "bad";
  if (state === "pending") return "active";
  return "neutral";
}

function renderPublishing() {
  const data = state.publishing ?? { publications: [], readiness: { platforms: [] } };
  const publications = data.publications ?? [];
  const platforms = data.readiness?.platforms ?? [];
  const connectionsData = state.connections ?? { connections: [], policy: {}, mediaHosting: {}, officialAnalytics: {} };
  const connections = connectionsData.connections ?? [];
  const campaigns = state.campaigns ?? [];

  const campaignOptions = campaigns.length
    ? campaigns
        .map(
          (campaign) =>
            `<option value="${escapeHtml(campaign.campaignId)}">${escapeHtml(campaign.campaignId)} · ${escapeHtml(campaign.brandId ?? "no brand")} · ${escapeHtml(formatPlatforms(campaign.platforms))}</option>`,
        )
        .join("")
    : `<option value="">No campaign packages on disk</option>`;

  const connectionCards = renderConnections(connections);

  const adapterCards = platforms
    .map(
      (entry) => `
      <div class="panel">
        <div class="panel-header">
          <div><h2>${escapeHtml(entry.label ?? entry.platform)}</h2><p>${escapeHtml(entry.documentation ?? "")}</p></div>
          ${badge(entry.ready ? "Ready locally" : entry.configured ? "Token missing" : "Credentials missing", entry.ready ? "good" : "warn")}
        </div>
        <dl class="kv">
          <dt>Credential names</dt><dd class="mono">${escapeHtml(entry.missing?.length ? entry.missing.join(", ") : "all present")}</dd>
          <dt>Local token</dt><dd>${entry.token?.configured ? `Stored · ${escapeHtml(entry.token.fingerprint ?? "")}` : "None"}</dd>
          <dt>Account state</dt><dd>${escapeHtml((connections.find((connection) => connection.platform === entry.platform)?.state) ?? "disconnected")}</dd>
          <dt>Scopes</dt><dd class="mono small">${escapeHtml((entry.scopes ?? []).join(" "))}</dd>
          <dt>Caption limit</dt><dd>${escapeHtml(String(entry.limits?.captionCharacters ?? "—"))} characters</dd>
        </dl>
        <p class="small muted">${escapeHtml((entry.dependencies ?? [])[0] ?? "")}</p>
      </div>`,
    )
    .join("");

  const rows = publications.length
    ? publications
        .map((publication) => {
          const blockers = publication.blockedReasons ?? [];
          return `<tr>
            <td><div class="cell-title">${escapeHtml(publication.campaignId)}</div><div class="cell-sub mono">${escapeHtml(publication.id)}</div></td>
            <td>${escapeHtml(publication.brandId ?? "—")}</td>
            <td>${escapeHtml(publication.platformLabel ?? publication.platform)}</td>
            <td>${badge(publication.status, publishingTone(publication.status))}</td>
            <td class="small muted">${blockers.length ? escapeHtml(blockers[0]) : "No open blocker recorded"}${blockers.length > 1 ? ` (+${blockers.length - 1})` : ""}</td>
            <td class="small muted">${publication.approval ? escapeHtml(publication.approval.reviewer) : "Not approved"}</td>
            <td class="nowrap">
              <button class="button ghost small" type="button" data-action="pub-approve" data-id="${escapeHtml(publication.id)}">Approve</button>
              <button class="button ghost small" type="button" data-action="pub-validate" data-id="${escapeHtml(publication.id)}">Validate</button>
              <button class="button ghost small" type="button" data-action="pub-media" data-id="${escapeHtml(publication.id)}">Preview link</button>
              <button class="button ghost small" type="button" data-action="pub-attempt" data-id="${escapeHtml(publication.id)}">Attempt publish</button>
              <button class="button ghost small" type="button" data-action="pub-retry" data-id="${escapeHtml(publication.id)}">Retry</button>
              <button class="button ghost small" type="button" data-action="pub-remove" data-id="${escapeHtml(publication.id)}">Remove</button>
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="7"><div class="empty" style="border:none"><strong>No publication plans yet</strong><span>Prepare a plan from a rendered campaign. Nothing is uploaded.</span></div></td></tr>`;

  setView(`
    <div class="stack">
      <div class="campaigns-head">
        <div>
          <span class="kicker">Publication readiness</span>
          <h2>Plan the post.<br /><em>Nothing leaves the desk.</em></h2>
          <p>A plan binds one campaign to one platform, validates the real file, records named human approval and then stops at the closed publishing gate.</p>
        </div>
        <div class="badge-row">
          ${badge("Publishing disabled", "warn")}
          ${badge("Scheduling disabled", "warn")}
          ${badge("No platform calls", "teal")}
        </div>
      </div>

      <section class="panel sheet">
        <div class="form-head">
          <div><span class="kicker">New publication plan</span><h2>Prepare one platform</h2><p>The caption, hashtags and media facts come from the campaign package. The file is probed with ffprobe.</p></div>
        </div>
        <form id="publication-form">
          <div class="form-grid">
            <div class="field span-2" data-field="campaignId">
              <label for="publication-campaign">Campaign</label>
              <select class="select" id="publication-campaign" name="campaignId">${campaignOptions}</select>
              ${fieldError("campaignId")}
            </div>
            <div class="field" data-field="platform">
              <label for="publication-platform">Platform</label>
              <select class="select" id="publication-platform" name="platform">
                <option value="tiktok">TikTok</option>
                <option value="reels">Instagram Reels</option>
                <option value="shorts">YouTube Shorts</option>
              </select>
              ${fieldError("platform")}
            </div>
            <div class="field" data-field="title">
              <label for="publication-title">YouTube title <span class="hint">(optional)</span></label>
              <input class="input" id="publication-title" name="title" maxlength="100" placeholder="Auto from the hook, with #Shorts" />
              ${fieldError("title")}
            </div>
          </div>
          <div class="form-errors" id="publication-form-errors" hidden></div>
          <div class="form-actions">
            <span class="small muted">A plan is local. Approve and Validate are separate actions. The attempt will be refused.</span>
            <button class="button" type="submit">Create plan</button>
          </div>
        </form>
      </section>

      <section class="panel flush">
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Campaign / plan</th><th>Brand</th><th>Platform</th><th>State</th><th>Blocker</th><th>Approved by</th><th>Actions</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>

      <div class="section-head"><span class="section-no">02</span><h2>Account connections</h2></div>
      <div class="grid three">${connectionCards || `<p class="small muted">Connection status is unavailable.</p>`}</div>
      <div class="info-box">A connected state means the provider verified the account and the token is encrypted locally. It does not enable publishing. Media hosting: ${escapeHtml(connectionsData.mediaHosting?.warning ?? "unknown")} Official analytics: ${connectionsData.officialAnalytics?.enabled ? "enabled" : "closed by policy"}.</div>

      <div class="section-head"><span class="section-no">03</span><h2>External dependencies</h2></div>
      <div class="grid three">${adapterCards || `<p class="small muted">Adapter status is unavailable.</p>`}</div>
      <div class="info-box">Credentials are reported by variable name only. No secret value is read, printed or stored by this page. Live publishing and scheduling are disabled by code, not by a checkbox.</div>
    </div>
  `);
}

function renderConnections(cards) {
  return cards
    .map(
      (connection) => `
      <div class="panel">
        <div class="panel-header">
          <div><h2>${escapeHtml(connection.label)}</h2><p>${escapeHtml(connection.redirectPath ?? "")}</p></div>
          ${badge(connection.state, connectionTone(connection.state))}
        </div>
        <dl class="kv">
          <dt>Credentials</dt><dd class="mono">${escapeHtml(connection.missing?.length ? connection.missing.join(", ") : "all present")}</dd>
          <dt>Account</dt><dd>${connection.token?.accountId ? escapeHtml(connection.token.accountId) : "Not verified"}</dd>
          <dt>Token</dt><dd>${connection.token?.configured ? `Encrypted · ${escapeHtml(connection.token.fingerprint ?? "")}` : "None"}</dd>
          <dt>Expires</dt><dd>${connection.token?.expiresAt ? escapeHtml(formatDateTime(connection.token.expiresAt)) : "Unknown"}</dd>
        </dl>
        <div class="form-actions">
          <button class="button ghost small" type="button" data-action="conn-start" data-platform="${escapeHtml(connection.platform)}" ${connection.configured ? "" : "disabled"}>Connect</button>
          <button class="button ghost small" type="button" data-action="conn-disconnect" data-platform="${escapeHtml(connection.platform)}" ${connection.token?.configured ? "" : "disabled"}>Disconnect</button>
        </div>
        ${connection.missing?.length ? `<p class="small muted">Set the credential names, then restart the dashboard.</p>` : ""}
        ${connection.lastFailure ? `<p class="small muted">Last failure: ${escapeHtml(connection.lastFailure.message ?? connection.lastFailure.code ?? "unknown")}</p>` : ""}
      </div>`,
    )
    .join("");
}

function renderAnalytics() {
  const data = state.analytics ?? { summary: null, records: [], batches: [], metrics: {} };
  const summary = data.summary ?? { totals: {}, availability: {}, byCampaign: {} };
  const metrics = data.metrics ?? {};
  const metricKeys = Object.keys(metrics);
  const campaigns = Object.entries(summary.byCampaign ?? {});
  const records = data.records ?? [];
  const batches = data.batches ?? [];

  const cards = ["views", "likes", "comments", "shares", "saves", "reach"]
    .filter((key) => metrics[key])
    .map((key) =>
      statCard(metrics[key].label, summary.availability?.[key] ? Number(summary.totals[key] ?? 0).toLocaleString() : "Unavailable", summary.availability?.[key] ? "Measured imports" : "Not reported by the supplied data"),
    )
    .join("");

  const campaignRows = campaigns.length
    ? campaigns
        .map(([campaignId, entry]) => `
          <tr>
            <td><div class="cell-title">${escapeHtml(campaignId)}</div><div class="cell-sub mono">${escapeHtml(entry.brandId ?? "no brand")}</div></td>
            <td>${escapeHtml((entry.variantIds ?? []).join(", ") || "—")}</td>
            ${metricKeys.map((key) => `<td class="nowrap">${Number.isFinite(entry.metrics?.[key]) ? escapeHtml(Number(entry.metrics[key]).toLocaleString()) : "—"}</td>`).join("")}
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="${metricKeys.length + 2}"><div class="empty" style="border:none"><strong>No performance imports yet</strong><span>Import measured platform figures below. The studio does not invent them.</span></div></td></tr>`;

  const recordRows = records.length
    ? records
        .slice(0, 40)
        .map(
          (record) => `<tr>
            <td>${escapeHtml(formatDate(record.measuredAt))}</td>
            <td>${escapeHtml(record.platform)}</td>
            <td class="mono">${escapeHtml(record.campaignId)}</td>
            <td>${escapeHtml(record.brandId ?? "—")}</td>
            <td class="mono small">${escapeHtml(record.variantId ?? "—")}</td>
            <td>${metricKeys.map((key) => `<span class="nowrap">${escapeHtml(metrics[key].label)} ${Number.isFinite(record.metrics?.[key]) ? escapeHtml(Number(record.metrics[key]).toLocaleString()) : "—"}</span>`).join(" · ")}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="6"><div class="empty" style="border:none"><strong>No records</strong><span>The import form accepts CSV or JSON.</span></div></td></tr>`;

  const batchRows = batches.length
    ? batches
        .slice(0, 10)
        .map(
          (batch) => `<div class="activity-row"><div><div class="cell-title">${escapeHtml(batch.label ?? batch.id)}</div><div class="cell-sub">${escapeHtml(batch.importedBy)} · ${escapeHtml(formatDateTime(batch.importedAt))}</div></div><div class="right"><span class="small">${batch.accepted} accepted · ${batch.duplicates} duplicate · ${batch.rejected} rejected</span></div></div>`,
        )
        .join("")
    : `<p class="small muted">No import batches.</p>`;

  setView(`
    <div class="stack">
      <div class="campaigns-head">
        <div>
          <span class="kicker">Performance</span>
          <h2>Measure later.<br /><em>Attribute now.</em></h2>
          <p>Every row carries its platform, campaign and creative variant. Totals show only measured imports; a missing metric stays unavailable.</p>
        </div>
        <a class="button ghost" href="/api/analytics/template" download="analytics-template.csv">CSV template</a>
      </div>

      <section class="ledger">${cards || `<p class="small muted">No metrics have been imported.</p>`}</section>

      <section class="panel sheet">
        <div class="form-head"><div><span class="kicker">Manual import</span><h2>Measured figures only</h2><p>Paste platform analytics, or import the documented CSV. Each row needs platform, campaign, date and at least one metric.</p></div></div>
        <form id="analytics-form">
          <div class="form-grid">
            <div class="field" data-field="importedBy">
              <label for="analytics-importedBy">Imported by</label>
              <input class="input" id="analytics-importedBy" name="importedBy" maxlength="80" placeholder="Operator name" />
            </div>
            <div class="field" data-field="label">
              <label for="analytics-label">Batch label <span class="hint">(optional)</span></label>
              <input class="input" id="analytics-label" name="label" maxlength="120" placeholder="e.g. week 50 official export" />
            </div>
            <div class="field span-2" data-field="csv">
              <label for="analytics-csv">CSV rows</label>
              <textarea class="textarea" id="analytics-csv" name="csv" rows="6" placeholder="platform,campaignId,brandId,variantId,measuredAt,views,likes,..."></textarea>
              <span class="hint">JSON rows are also accepted by the API. No value is estimated or filled in.</span>
              ${fieldError("csv")}
            </div>
          </div>
          <div class="form-errors" id="analytics-form-errors" hidden></div>
          <div class="form-actions">
            <span class="small muted">Imports are local. Official analytics retrieval is implemented but closed by policy in this phase.</span>
            <button class="button" type="submit">Import measured rows</button>
          </div>
        </form>
      </section>

      <section class="panel flush">
        <div class="panel-header"><div><h2>By campaign and variant</h2><p>Attribution uses the campaign package and the creative variant recorded at production.</p></div></div>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Campaign</th><th>Variant</th>${metricKeys.map((key) => `<th>${escapeHtml(metrics[key].label)}</th>`).join("")}</tr></thead>
            <tbody>${campaignRows}</tbody>
          </table>
        </div>
      </section>

      <section class="panel flush">
        <div class="panel-header"><div><h2>Imported records</h2><p>Newest first, capped at 40 rows on screen.</p></div></div>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Measured</th><th>Platform</th><th>Campaign</th><th>Brand</th><th>Variant</th><th>Metrics</th></tr></thead>
            <tbody>${recordRows}</tbody>
          </table>
        </div>
      </section>

      <div class="grid two">
        <section class="panel"><div class="panel-header"><div><h2>Import batches</h2><p>Each batch records who imported what, and how many rows were rejected or duplicate.</p></div></div>${batchRows}</section>
        <section class="panel"><div class="panel-header"><div><h2>What this is not</h2><p>An honest limit.</p></div></div><p class="small muted">This page does not predict virality, does not claim a causal lift and does not query a platform. Recommendations are prepared only when measured rows exist.</p></section>
      </div>
    </div>
  `);
}

function renderJobLog(job) {
  const lines = (job.logs ?? [])
    .map((entry) => `<span class="${escapeHtml(entry.stream ?? "stdout")}">${escapeHtml(entry.line)}</span>`)
    .join("\n");
  return `<details class="log" ${state.openLogs.has(job.id) ? "open" : ""} data-log-id="${escapeHtml(job.id)}">
    <summary>Production log · ${(job.logs ?? []).length} line(s)</summary>
    <pre class="log-output">${lines || "No output yet."}</pre>
  </details>`;
}

function jobCard(job) {
  const active = ["queued", "starting", "running", "cancelling"].includes(job.status);
  const inFlight = ["starting", "running"].includes(job.status);
  const progress = jobProgress(job);
  const elapsed = jobDurationSeconds(job);
  const actions = [];

  if (inFlight) {
    actions.push(`<button class="button danger small" type="button" data-action="cancel-job" data-id="${escapeHtml(job.id)}">Cancel</button>`);
  }
  if (job.status === "failed" || job.status === "cancelled") {
    actions.push(`<button class="button secondary small" type="button" data-action="retry-job" data-id="${escapeHtml(job.id)}">Retry</button>`);
  }
  if (job.status === "interrupted") {
    actions.push(`<button class="button secondary small" type="button" data-action="open-operations" data-id="${escapeHtml(job.id)}">Review recovery</button>`);
  }
  if (job.status === "succeeded" || job.recovery?.packagePresent) {
    actions.push(`<button class="button secondary small" type="button" data-action="open-campaign" data-id="${escapeHtml(job.campaignId)}">Open campaign</button>`);
  }
  if (!active && !job.recovery?.required) {
    actions.push(`<button class="button ghost small" type="button" data-action="dismiss-job" data-id="${escapeHtml(job.id)}">Dismiss</button>`);
  }

  return `
    <div class="job-card ${inFlight || job.status === "cancelling" ? "running" : ""} ${job.recovery?.required ? "needs-review" : ""}">
      <div class="job-head">
        <div>
          <h3>${escapeHtml(job.campaignId)} ${badge(statusLabel(job.status), statusTone(job.status))}</h3>
          <div class="job-meta">
            <span class="mono">${escapeHtml(job.id)}</span>
            <span>Queued ${escapeHtml(formatDateTime(job.createdAt))}</span>
            ${elapsed != null ? `<span>${active ? "Elapsed" : "Runtime"} ${escapeHtml(formatRuntime(elapsed))}</span>` : ""}
            ${job.summary?.qualityOverall ? `<span>Quality ${job.summary.qualityOverall}/100</span>` : ""}
          </div>
        </div>
        <div class="button-row">${actions.join("")}</div>
      </div>

      <div class="job-stage">
        <span>${escapeHtml(job.stageLabel ?? "—")}${job.stageTotal ? ` · stage ${job.stageIndex}/${job.stageTotal}` : ""}</span>
        <span class="mono">${progress}%</span>
      </div>
      <div class="progress ${["starting", "running"].includes(job.status) && progress <= 2 ? "indeterminate" : ""}"><span style="width:${progress}%"></span></div>

      ${job.recovery?.required ? `<div class="error-box warn"><strong>Recovery required.</strong> ${escapeHtml(job.recovery.reason)}${job.recovery.childAlive ? ` Child pid ${escapeHtml(job.recovery.childPid)} may still be alive.` : ""}</div>` : ""}
      ${job.error && !job.recovery?.required ? `<div class="error-box">${escapeHtml(job.error)}</div>` : ""}
      ${renderJobLog(job)}
    </div>`;
}

function renderQueue() {
  const active = state.jobs.filter((job) => ["queued", "starting", "running", "cancelling"].includes(job.status));
  const finished = state.jobs.filter((job) => !["queued", "starting", "running", "cancelling"].includes(job.status));
  const recovery = state.jobs.filter((job) => job.recovery?.required);
  const signature = JSON.stringify(
    state.jobs.map((job) => [job.id, job.status, job.progress, job.stageLabel, job.logs?.length ?? 0, job.error, job.recovery?.required, job.recovery?.childAlive]),
  );
  state.queueSignature = signature;

  setView(`
    <div class="stack">
      <div class="queue-lead">
        <div>
          <span class="kicker">Production queue</span>
          <h2>${active.length ? "The floor is running." : "The floor is quiet."}</h2>
          <p class="muted" style="margin-top:7px;max-width:56ch;font-size:0.79rem">One pipeline at a time. Stage output below is read from the real child process, not a timer.</p>
        </div>
        <div class="active-count" aria-label="${active.length} active jobs">${String(active.length).padStart(2, "0")}</div>
      </div>

      ${state.queueControl?.paused ? `<div class="recovery-banner" style="border-color:var(--brick,#a3462e)">
        <div><span class="kicker">Queue paused</span><h3>New jobs will not start.</h3><p>Paused ${escapeHtml(formatDateTime(state.queueControl.pausedAt))} by ${escapeHtml(state.queueControl.pausedBy ?? "operator")}. A running campaign is not terminated. ${state.queueControl.queued ?? 0} job(s) wait in the queue.</p></div>
        <button class="button secondary small" type="button" data-action="resume-queue">Resume queue</button>
      </div>` : ""}

      ${recovery.length ? `<div class="recovery-banner">
        <div><span class="kicker">Operator review</span><h3>${recovery.length} job${recovery.length === 1 ? "" : "s"} need recovery.</h3><p>Interrupted work is never marked successful. Inspect the package, orphan process and diagnostics before you retry.</p></div>
        <button class="button secondary small" type="button" data-action="open-operations">Open operations</button>
      </div>` : ""}

      <div class="queue-layout">
        <div class="desk-column">
          <div class="section-head">
            <span class="section-no">01</span>
            <h2>Active production</h2>
            ${badge(`${active.length} active`, active.length ? "active" : "neutral")}
          </div>
          <div class="stack" style="gap:0">
            ${active.length ? active.map(jobCard).join("") : `<div class="empty"><strong>Nothing on the floor</strong><span>Start a campaign and the real orchestrator output will appear here.</span></div>`}
          </div>

          <div class="section-head" style="margin-top:6px">
            <span class="section-no">02</span>
            <h2>Job history</h2>
            <span class="eyebrow">${finished.length} record${finished.length === 1 ? "" : "s"}</span>
          </div>
          <div class="stack" style="gap:0">
            ${finished.length ? finished.map(jobCard).join("") : `<div class="empty"><strong>No finished jobs</strong><span>Completed, failed and cancelled runs are kept here for recovery.</span></div>`}
          </div>
        </div>

        <aside class="queue-aside">
          <section class="panel">
            <div class="panel-header"><div><h2>Recovery &amp; controls</h2><p>Real actions against the persisted job record.</p></div></div>
            <div class="stack tight small muted">
              <p><strong style="color:var(--ink)">Cancel</strong> terminates the child process tree and lets the orchestrator remove its staging directory and release the lock.</p>
              <p><strong style="color:var(--ink)">Retry</strong> re-runs the saved brief. Existing successful packages are never overwritten.</p>
              <p><strong style="color:var(--ink)">Dismiss</strong> removes a finished job record only; campaign packages and logs on disk are untouched.</p>
              <p><strong style="color:var(--ink)">Interrupted</strong> requires operator review. The dashboard never marks a job successful after a restart or an unconfirmed process exit.</p>
            </div>
            <div class="panel-footer">
              <div class="button-row">
                <button class="button ghost small" type="button" data-action="go-create">New campaign</button>
                <button class="button ${state.queueControl?.paused ? "secondary" : "ghost"} small" type="button" data-action="${state.queueControl?.paused ? "resume-queue" : "pause-queue"}">${state.queueControl?.paused ? "Resume queue" : "Pause queue"}</button>
                <button class="button ghost small" type="button" data-action="open-operations">Operations</button>
                <button class="button ghost small" type="button" data-action="refresh-jobs">Refresh queue</button>
              </div>
            </div>
          </section>

          <section class="aside-note">
            <span class="kicker">Observed stages</span>
            <h3>Seven real steps.</h3>
            <ol class="process-list">
              <li>Research and trend context</li>
              <li>Media availability probe</li>
              <li>Concept generation and selection</li>
              <li>Creative plan, cast and copy</li>
              <li>Local render and verification</li>
              <li>Quality gate and package</li>
              <li>Human review required</li>
            </ol>
          </section>

          <section class="aside-note">
            <span class="kicker">Guardrail</span>
            <h3>No publishing controls.</h3>
            <p>There is no publish or schedule action in this product. The queue ends at a reviewable package and cannot call a platform API.</p>
          </section>
        </aside>
      </div>
    </div>
  `);
}

function diagnosticsTone(status) {
  if (status === "ok") return "good";
  if (status === "degraded") return "warn";
  return "bad";
}

function renderRecoveryCard(record, job) {
  const actions = [];
  if (record.childAlive) {
    actions.push(`<button class="button danger small" type="button" data-action="recovery-terminate" data-id="${escapeHtml(record.id)}">Terminate orphan</button>`);
  }
  if (job?.recovery?.required) {
    actions.push(`<button class="button secondary small" type="button" data-action="recovery-ack" data-id="${escapeHtml(record.id)}">Acknowledge review</button>`);
  }
  if (!record.childAlive && !record.packagePresent) {
    actions.push(`<button class="button secondary small" type="button" data-action="retry-job" data-id="${escapeHtml(record.id)}">Retry safely</button>`);
  }
  if (record.packagePresent) {
    actions.push(`<button class="button ghost small" type="button" data-action="open-campaign" data-id="${escapeHtml(record.campaignId)}">Inspect package</button>`);
  }

  return `<article class="recovery-card">
    <div class="job-head">
      <div>
        <h3>${escapeHtml(record.campaignId)} ${badge("Interrupted", "warn")}</h3>
        <p class="recovery-reason">${escapeHtml(record.reason)}</p>
      </div>
      <div class="button-row">${actions.join("")}</div>
    </div>
    <dl class="recovery-facts">
      <div><dt>Previous state</dt><dd>${escapeHtml(record.previousStatus ?? "—")}</dd></div>
      <div><dt>Detected</dt><dd>${escapeHtml(formatDateTime(record.detectedAt))}</dd></div>
      <div><dt>Child process</dt><dd>${record.childPid ? `${escapeHtml(record.childPid)} · ${record.childAlive ? "alive" : "not alive"}` : "Not recorded"}</dd></div>
      <div><dt>Output</dt><dd>${record.packagePresent ? "Package present" : "No package"}${record.stagingPresent ? " · staging present" : ""}</dd></div>
    </dl>
  </article>`;
}

function renderOperations() {
  const diagnostics = state.diagnostics;
  if (!diagnostics) {
    setView(errorPanel("Diagnostics were not loaded."));
    return;
  }

  const service = diagnostics.service;
  const queue = diagnostics.queue;
  const recoveryRecords = diagnostics.recovery ?? [];
  const dependencyRows = (diagnostics.dependencies ?? [])
    .map(
      (dependency) => `<tr>
        <td>${escapeHtml(dependency.name)}</td>
        <td>${dependency.available ? badge("Available", "good") : badge(dependency.required ? "Missing" : "Optional · missing", dependency.required ? "bad" : "warn")}</td>
        <td class="mono">${escapeHtml(dependency.version ?? dependency.error ?? "—")}</td>
      </tr>`,
    )
    .join("");

  const backupRows = state.backups
    .map(
      (backup) => `<tr>
        <td class="mono">${escapeHtml(backup.name)}</td>
        <td class="col-created">${escapeHtml(formatDateTime(backup.createdAt))}</td>
        <td class="col-contents">${escapeHtml(backup.files)} file${backup.files === 1 ? "" : "s"} · ${escapeHtml(formatBytes(backup.bytes))}</td>
        <td class="col-manifest">${backup.valid ? badge("Manifest present", "good") : badge("Unreadable", "bad")}</td>
        <td><div class="button-row">
          <button class="button ghost small" type="button" data-action="backup-validate" data-name="${escapeHtml(backup.name)}">Validate</button>
          <button class="button secondary small" type="button" data-action="backup-restore" data-name="${escapeHtml(backup.name)}">Restore</button>
        </div></td>
      </tr>`,
    )
    .join("");

  const diskRow = (label, disk) => `<div class="disk-row">
    <div><span class="kicker">${escapeHtml(label)}</span><strong>${disk?.freeBytes != null ? `${formatBytes(disk.freeBytes)} free` : "Unavailable"}</strong></div>
    <span class="muted mono">${disk?.totalBytes ? `${formatBytes(disk.totalBytes)} total · ${disk.usedPercent}% used` : escapeHtml(disk?.error ?? "No measurement")}</span>
    ${disk?.low ? badge("Below 1 GB", "bad") : ""}
  </div>`;

  const lastFailure = diagnostics.lastFailure;

  setView(`
    <div class="stack">
      <div class="queue-lead">
        <div>
          <span class="kicker">Operations</span>
          <h2>${service.status === "ok" ? "Service healthy." : service.status === "recovery_required" ? "Operator review required." : "Service degraded."}</h2>
          <p class="muted" style="margin-top:7px;max-width:62ch;font-size:0.79rem">Every value below is measured from the running service, the persisted queue, the filesystem or a dependency probe. No health score is simulated.</p>
        </div>
        ${badge(service.status.replace(/_/g, " "), diagnosticsTone(service.status))}
      </div>

      <div class="grid stats">
        ${statCard("Service", service.status === "ok" ? "Healthy" : "Needs attention", `Instance ${String(service.instanceId ?? "").slice(0, 8)} · pid ${service.pid}`, diagnosticsTone(service.status))}
        ${statCard("Worker", queue.active ? "Active" : "Idle", queue.active ? `${queue.active.campaignId} · ${queue.active.stageLabel ?? "working"}` : "No child process", queue.active ? "active" : "")}
        ${statCard("Waiting", String(queue.queued ?? 0).padStart(2, "0"), "Queued jobs, persisted", "")}
        ${statCard("Recovery", String(queue.recoveryRequired ?? 0).padStart(2, "0"), "Interrupted jobs for review", queue.recoveryRequired ? "warn" : "")}
      </div>

      <div class="queue-layout">
        <div class="desk-column">
          <div class="section-head">
            <span class="section-no">01</span><h2>Recovery records</h2>${badge(`${recoveryRecords.length} open`, recoveryRecords.length ? "warn" : "neutral")}
          </div>
          <div class="stack" style="gap:0">
            ${recoveryRecords.length ? recoveryRecords.map((record) => renderRecoveryCard(record, state.jobs.find((job) => job.id === record.id))).join("") : `<div class="empty"><strong>No interrupted work</strong><span>Queued jobs resume only when their saved brief exists and no package is present. Running jobs are reconciled on startup.</span></div>`}
          </div>

          <div class="section-head" style="margin-top:6px">
            <span class="section-no">02</span><h2>Dependencies &amp; disk</h2><span class="eyebrow">Measured now</span>
          </div>
          <div class="grid two">
            <section class="panel flush"><div class="table-wrap"><table class="data"><thead><tr><th>Dependency</th><th>State</th><th>Version / detail</th></tr></thead><tbody>${dependencyRows}</tbody></table></div></section>
            <section class="panel">
              <div class="panel-header"><div><h2>Local capacity</h2><p>Free space for state and campaign exports.</p></div></div>
              <div class="stack tight">${diskRow("Dashboard data", diagnostics.disk?.data)}${diskRow("Campaign exports", diagnostics.disk?.exports)}</div>
            </section>
          </div>

          <div class="section-head" style="margin-top:6px">
            <span class="section-no">03</span><h2>Local backups</h2><button class="button secondary small" type="button" data-action="backup-create">Create backup</button>
          </div>
          <section class="panel flush">
            ${state.backups.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Backup</th><th class="col-created">Created</th><th class="col-contents">Contents</th><th class="col-manifest">Manifest</th><th>Actions</th></tr></thead><tbody>${backupRows}</tbody></table></div>` : `<div class="empty"><strong>No local backups</strong><span>Create one to capture job state, reviews and saved briefs. Campaign videos are not copied.</span></div>`}
          </section>
        </div>

        <aside class="queue-aside">
          <section class="panel">
            <div class="panel-header"><div><h2>Service record</h2><p>Single-owner, loopback-only control centre.</p></div></div>
            <dl class="recovery-facts single">
              <div><dt>Uptime</dt><dd>${escapeHtml(formatRuntime(service.uptimeSeconds))}</dd></div>
              <div><dt>Instance</dt><dd class="mono">${escapeHtml(service.instanceId ?? "—")}</dd></div>
              <div><dt>Last state write</dt><dd>${escapeHtml(formatDateTime(queue.lastSavedAt))}</dd></div>
              <div><dt>Instance lock</dt><dd>${diagnostics.instanceLock?.present ? "Held by this instance" : "Not present"}</dd></div>
              <div><dt>State warning</dt><dd>${queue.storageWarning ? "Persisted state was preserved" : "None"}</dd></div>
            </dl>
            ${queue.lastSaveError ? `<div class="error-box">Last state write failed: ${escapeHtml(queue.lastSaveError.message)}</div>` : ""}
            ${queue.storageWarning ? `<div class="error-box warn">${escapeHtml(queue.storageWarning.message ?? "The queue could not read its persisted state. The original file was preserved.")}</div>` : ""}
          </section>

          <section class="panel">
            <div class="panel-header"><div><h2>Last failure</h2><p>From the newest persisted job with error text.</p></div></div>
            ${lastFailure ? `<div class="stack tight small"><span class="mono">${escapeHtml(lastFailure.id)} · ${escapeHtml(lastFailure.status)}</span><strong>${escapeHtml(lastFailure.campaignId)}</strong><p>${escapeHtml(lastFailure.error)}</p><span class="muted">${escapeHtml(lastFailure.stageLabel ?? "")} · ${escapeHtml(formatDateTime(lastFailure.at))}</span></div>` : `<p class="muted small">No failure has been recorded.</p>`}
          </section>

          <section class="aside-note">
            <span class="kicker">Restore procedure</span>
            <h3>Validated and reversible.</h3>
            <ol class="process-list">
              <li>Stop new work; restore is blocked while jobs are queued or active.</li>
              <li>Validate the backup manifest and every checksum.</li>
              <li>A pre-restore safety backup is always created first.</li>
              <li>Only jobs, reviews and missing briefs are written.</li>
              <li>Campaign packages and videos are never overwritten.</li>
            </ol>
          </section>
        </aside>
      </div>
    </div>
  `);
}

function sceneRow(scene, index) {
  return `<div class="scene-row" data-scene-index="${index}">
    <div class="scene-grid">
      <div class="field"><label>Duration</label><input class="input" name="sceneDuration" type="number" min="1" max="15" step="0.5" value="${Number(scene.duration) || 3}" /></div>
      <div class="field"><label>Eyebrow</label><input class="input" name="sceneEyebrow" value="${escapeHtml(scene.eyebrow ?? "")}" maxlength="120" /></div>
      <div class="field"><label>Headline</label><input class="input" name="sceneHeadline" value="${escapeHtml(scene.headline ?? "")}" maxlength="120" /></div>
      <button class="button ghost small" type="button" data-action="remove-scene" title="Remove scene">Remove</button>
    </div>
  </div>`;
}

function renderBrands() {
  if (state.brands.length === 0) {
    setView(emptyState("No brand profiles", "Add a JSON profile under config/brands and refresh."));
    return;
  }

  if (!state.brandId || !state.brands.some((brand) => brand.id === state.brandId)) {
    state.brandId = state.brands[0].id;
  }

  const brand = state.brands.find((entry) => entry.id === state.brandId);
  const brandTabs = state.brands
    .map(
      (entry) => `<button class="tab ${entry.id === brand.id ? "active" : ""}" type="button" data-action="select-brand" data-id="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</button>`,
    )
    .join("");

  const typography = brand.typography ?? {};
  const scenes = (brand.scenes ?? []).map(sceneRow).join("");

  setView(`
    <div class="stack">
      <div class="tabs brand-tabs" style="margin-bottom:0">${brandTabs}</div>

      <div class="grid detail-main brand-layout">
        <div class="panel sheet">
          <div class="form-head">
            <div><span class="kicker">Presentation &amp; voice</span><h2>Brand profile</h2><p class="mono">${escapeHtml(brand.id)}</p></div>
            ${badge("Publishing locked", "warn")}
          </div>

          <form id="brand-form">
            <div class="form-grid">
              <div class="field" data-field="name">
                <label for="brand-name">Name</label>
                <input class="input" id="brand-name" name="name" value="${escapeHtml(brand.name ?? "")}" maxlength="80" />
                ${fieldError("name")}
              </div>
              <div class="field" data-field="outputStem">
                <label for="brand-outputStem">Output stem</label>
                <input class="input" id="brand-outputStem" name="outputStem" value="${escapeHtml(brand.outputStem ?? "")}" maxlength="40" />
                ${fieldError("outputStem")}
              </div>
              <div class="field span-2" data-field="description">
                <label for="brand-description">Description</label>
                <textarea class="textarea" id="brand-description" name="description" maxlength="300">${escapeHtml(brand.description ?? "")}</textarea>
                ${fieldError("description")}
              </div>
              <div class="field" data-field="defaultPlatform">
                <label for="brand-defaultPlatform">Default platform</label>
                <select class="select" id="brand-defaultPlatform" name="defaultPlatform">
                  ${["tiktok", "reels", "shorts", "generic"].map((platform) => `<option value="${platform}" ${brand.defaultPlatform === platform ? "selected" : ""}>${escapeHtml(platform)}</option>`).join("")}
                </select>
                ${fieldError("defaultPlatform")}
              </div>
              <div class="field" data-field="defaultAspect">
                <label for="brand-defaultAspect">Default aspect</label>
                <select class="select" id="brand-defaultAspect" name="defaultAspect">
                  ${["9:16", "4:5", "1:1", "16:9"].map((aspect) => `<option value="${aspect}" ${brand.defaultAspect === aspect ? "selected" : ""}>${escapeHtml(aspect)}</option>`).join("")}
                </select>
                ${fieldError("defaultAspect")}
              </div>

              <div class="field span-2">
                <label>Voice</label>
                <div class="form-grid">
                  <div class="field" data-field="tone">
                    <label for="brand-tone">Tone (comma separated)</label>
                    <input class="input" id="brand-tone" name="tone" value="${escapeHtml((brand.voice?.tone ?? []).join(", "))}" />
                    ${fieldError("voice.tone")}
                  </div>
                  <div class="field" data-field="avoid">
                    <label for="brand-avoid">Avoid (comma separated)</label>
                    <input class="input" id="brand-avoid" name="avoid" value="${escapeHtml((brand.voice?.avoid ?? []).join(", "))}" />
                    ${fieldError("voice.avoid")}
                  </div>
                  <div class="field" data-field="language">
                    <label for="brand-language">Language</label>
                    <input class="input" id="brand-language" name="language" value="${escapeHtml(brand.voice?.language ?? "en")}" maxlength="12" />
                    ${fieldError("voice.language")}
                  </div>
                </div>
              </div>

              <div class="field span-2">
                <label>Copy</label>
                <div class="form-grid">
                  <div class="field" data-field="hashtags">
                    <label for="brand-hashtags">Hashtags (one per line)</label>
                    <textarea class="textarea" id="brand-hashtags" name="hashtags">${escapeHtml((brand.copy?.hashtags ?? []).join("\n"))}</textarea>
                    ${fieldError("copy.hashtags")}
                  </div>
                  <div class="field" data-field="disclaimer">
                    <label for="brand-disclaimer">Disclaimer</label>
                    <textarea class="textarea" id="brand-disclaimer" name="disclaimer" maxlength="300">${escapeHtml(brand.copy?.disclaimer ?? "")}</textarea>
                    ${fieldError("copy.disclaimer")}
                  </div>
                </div>
              </div>

              <div class="field span-2">
                <label>End card</label>
                <div class="form-grid">
                  <div class="field" data-field="endCardTitle"><label for="brand-endCardTitle">Title</label><input class="input" id="brand-endCardTitle" name="endCardTitle" value="${escapeHtml(brand.endCard?.title ?? "")}" maxlength="80" />${fieldError("endCard.title")}</div>
                  <div class="field" data-field="endCardTagline"><label for="brand-endCardTagline">Tagline</label><input class="input" id="brand-endCardTagline" name="endCardTagline" value="${escapeHtml(brand.endCard?.tagline ?? "")}" maxlength="120" />${fieldError("endCard.tagline")}</div>
                  <div class="field" data-field="endCardLabel"><label for="brand-endCardLabel">Label</label><input class="input" id="brand-endCardLabel" name="endCardLabel" value="${escapeHtml(brand.endCard?.label ?? "")}" maxlength="120" />${fieldError("endCard.label")}</div>
                  <div class="field" data-field="endCardCta"><label for="brand-endCardCta">CTA</label><input class="input" id="brand-endCardCta" name="endCardCta" value="${escapeHtml(brand.endCard?.cta ?? "")}" maxlength="120" />${fieldError("endCard.cta")}</div>
                  <div class="field" data-field="endCardBackground"><label for="brand-endCardBackground">Background</label><input class="input" id="brand-endCardBackground" name="endCardBackground" value="${escapeHtml(brand.endCard?.background ?? "0x101010")}" />${fieldError("endCard.background")}</div>
                  <div class="field" data-field="endCardDuration"><label for="brand-endCardDuration">Duration (s)</label><input class="input" id="brand-endCardDuration" name="endCardDuration" type="number" min="1" max="10" step="0.5" value="${Number(brand.endCard?.duration) || 3}" />${fieldError("endCard.duration")}</div>
                </div>
              </div>

              <div class="field span-2">
                <label>Typography</label>
                <div class="form-grid">
                  <div class="field" data-field="headlineSize"><label for="brand-headlineSize">Headline size</label><input class="input" id="brand-headlineSize" name="headlineSize" type="number" min="12" max="200" value="${Number(typography.headlineSize) || 62}" />${fieldError("typography.headlineSize")}</div>
                  <div class="field" data-field="eyebrowSize"><label for="brand-eyebrowSize">Eyebrow size</label><input class="input" id="brand-eyebrowSize" name="eyebrowSize" type="number" min="8" max="100" value="${Number(typography.eyebrowSize) || 25}" />${fieldError("typography.eyebrowSize")}</div>
                  <div class="field" data-field="maxHeadlineLines"><label for="brand-maxHeadlineLines">Max headline lines</label><input class="input" id="brand-maxHeadlineLines" name="maxHeadlineLines" type="number" min="1" max="6" value="${Number(typography.maxHeadlineLines) || 2}" />${fieldError("typography.maxHeadlineLines")}</div>
                  <div class="field" data-field="scrimOpacity"><label for="brand-scrimOpacity">Scrim opacity</label><input class="input" id="brand-scrimOpacity" name="scrimOpacity" type="number" min="0" max="1" step="0.01" value="${Number(typography.scrimOpacity) || 0}" />${fieldError("typography.scrimOpacity")}</div>
                  <div class="field" data-field="verticalAnchor"><label for="brand-verticalAnchor">Vertical anchor</label><select class="select" id="brand-verticalAnchor" name="verticalAnchor">${["lower-third", "center", "upper-third"].map((anchor) => `<option value="${anchor}" ${typography.verticalAnchor === anchor ? "selected" : ""}>${anchor}</option>`).join("")}</select>${fieldError("typography.verticalAnchor")}</div>
                </div>
              </div>

              <div class="field span-2">
                <label>Fallback scenes</label>
                <div id="scene-rows">${scenes}</div>
                <div class="button-row"><button class="button ghost small" type="button" data-action="add-scene">Add scene</button></div>
              </div>
            </div>

            <div class="form-errors" id="brand-form-errors" hidden></div>
            <div class="form-actions">
              <span class="small muted">Only presentation and copy fields are editable. Audio, asset paths and publishing flags are read-only.</span>
              <button class="button" type="submit" id="brand-submit">Save brand</button>
            </div>
          </form>
        </div>

        <div class="stack">
          <div class="panel">
            <div class="panel-header"><div><h2>Publishing policy</h2><p>Read-only, enforced by the orchestrator.</p></div></div>
            <div class="stack tight small">
              <div class="gate open"><span class="mark">!</span><div><strong>Human approval required</strong><p>${brand.publishing?.requiresHumanApproval ? "Enabled" : "Disabled"}</p></div></div>
              <div class="gate open"><span class="mark">!</span><div><strong>Brand publishing approved</strong><p>${brand.publishing?.approved ? "true" : "false"}</p></div></div>
              <div class="gate closed"><span class="mark">✓</span><div><strong>Dashboard publishing control</strong><p>Not present. This UI cannot enable publishing or scheduling.</p></div></div>
            </div>
          </div>
          <div class="panel">
            <div class="panel-header"><div><h2>Current profile</h2><p>Used by the real renderer.</p></div></div>
            <dl class="kv">
              <dt>Brand id</dt><dd class="mono">${escapeHtml(brand.id)}</dd>
              <dt>Default category</dt><dd>${escapeHtml(brand.defaultCategory ?? "—")}</dd>
              <dt>Aspect</dt><dd>${escapeHtml(brand.defaultAspect ?? "—")}</dd>
              <dt>Default platform</dt><dd>${escapeHtml(platformLabel(brand.defaultPlatform))}</dd>
              <dt>Scenes</dt><dd>${(brand.scenes ?? []).length}</dd>
              <dt>Hashtags</dt><dd>${(brand.copy?.hashtags ?? []).length}</dd>
            </dl>
          </div>

          <section class="panel">
            <div class="panel-header"><div><h2>Add a brand</h2><p>A new independent profile. No assets, history or settings are copied from another brand.</p></div></div>
            <form id="brand-create-form">
              <div class="form-grid">
                <div class="field" data-field="id"><label for="new-brand-id">Brand id</label><input class="input" id="new-brand-id" name="id" maxlength="40" placeholder="e.g. northline" />${fieldError("id")}</div>
                <div class="field" data-field="name"><label for="new-brand-name">Name</label><input class="input" id="new-brand-name" name="name" maxlength="80" />${fieldError("name")}</div>
                <div class="field span-2" data-field="description"><label for="new-brand-description">Description</label><textarea class="textarea" id="new-brand-description" name="description" maxlength="300"></textarea>${fieldError("description")}</div>
                <div class="field" data-field="defaultCategory"><label for="new-brand-category">Media category</label><select class="select" id="new-brand-category" name="defaultCategory">${CATEGORIES.map((category) => `<option value="${category}">${escapeHtml(category)}</option>`).join("")}</select>${fieldError("defaultCategory")}</div>
                <div class="field" data-field="defaultPlatform"><label for="new-brand-platform">Default platform</label><select class="select" id="new-brand-platform" name="defaultPlatform">${["tiktok", "reels", "shorts", "generic"].map((platform) => `<option value="${platform}">${escapeHtml(platform)}</option>`).join("")}</select>${fieldError("defaultPlatform")}</div>
                <div class="field" data-field="tagline"><label for="new-brand-tagline">End-card tagline</label><input class="input" id="new-brand-tagline" name="tagline" maxlength="120" />${fieldError("tagline")}</div>
                <div class="field" data-field="cta"><label for="new-brand-cta">Call to action</label><input class="input" id="new-brand-cta" name="cta" maxlength="120" />${fieldError("cta")}</div>
              </div>
              <div class="form-errors" id="brand-create-errors" hidden></div>
              <div class="form-actions"><span class="small muted">Created locally under config/brands. Publishing stays locked.</span><button class="button" type="submit">Create brand</button></div>
            </form>
          </section>
        </div>
      </div>
    </div>
  `);
}

function detailHead(detail) {
  const summary = detail.summary;
  const review = reviewState(detail.review);
  return `
    <div class="detail-head">
      <div class="detail-title">
        <button class="back-link" type="button" data-action="go-campaigns">← Campaign index</button>
        <span class="kicker" style="display:block;margin-top:14px">Campaign dossier · ${escapeHtml(formatDate(summary.createdAt))}</span>
        <h1 style="margin-top:6px">${escapeHtml(summary.campaignId)}</h1>
        <p class="detail-topic">${escapeHtml(summary.topic ?? "No topic")}</p>
        <div class="detail-meta">
          <span>${escapeHtml(creativeFormatLabel(summary.format))}</span>
          <span>${escapeHtml(formatPlatforms(summary.platforms))}</span>
          <span>${escapeHtml(statusLabel(summary.status))}</span>
          <span>${escapeHtml(review.label)}</span>
        </div>
        <div class="detail-actions">
          <button class="button ghost small" type="button" data-action="copy-path" data-path="${escapeHtml(summary.packagePath)}">Copy package path</button>
          ${detail.latestJob ? `<button class="button ghost small" type="button" data-action="go-queue">Job ${escapeHtml(detail.latestJob.status)}</button>` : ""}
        </div>
      </div>
      <div class="detail-score">
        <span class="score-number ${qualityTone(summary.qualityOverall)}">${summary.qualityOverall == null ? "—" : escapeHtml(summary.qualityOverall)}</span>
        <span class="score-label">Quality / 100</span>
        <div class="detail-flags">
          ${badge(statusLabel(summary.status), statusTone(summary.status))}
          ${badge("Publishing disabled", "warn")}
          ${badge("Scheduling disabled", "warn")}
        </div>
      </div>
    </div>`;
}

function renderDetailOverview(detail) {
  const summary = detail.summary;
  const brief = detail.brief ?? {};
  const status = detail.status ?? {};
  const manifest = detail.manifest ?? {};
  const research = manifest.research;
  const creative = detail.creativePlan;
  const render = manifest.render;
  const trend = detail.trendIntelligence;

  const timeline = (status.history ?? [])
    .map(
      (entry) => `
      <li>
        <strong>${escapeHtml(statusLabel(entry.state))}</strong>
        <span>${escapeHtml(formatDateTime(entry.at))}${entry.actor ? ` · ${escapeHtml(entry.actor)}` : ""}</span>
        ${entry.reason ? `<p>${escapeHtml(entry.reason)}</p>` : ""}
      </li>`,
    )
    .join("");

  return `
    <div class="grid detail-main">
      <div class="stack">
        <div class="panel">
          <div class="panel-header"><div><h2>Brief</h2><p>The exact validated input for this package.</p></div>${badge("Reproducible", "teal")}</div>
          <dl class="kv">
            <dt>Topic</dt><dd>${escapeHtml(brief.productOrTopic ?? "—")}</dd>
            <dt>Objective</dt><dd>${escapeHtml(brief.objective ?? "—")}</dd>
            <dt>Audience</dt><dd>${escapeHtml(brief.audience ?? "—")}</dd>
            <dt>Platforms</dt><dd>${escapeHtml(formatPlatforms(brief.platforms))}</dd>
            <dt>Window</dt><dd>${escapeHtml(brief.campaignWindow?.startDate ?? "—")} → ${escapeHtml(brief.campaignWindow?.endDate ?? "—")} (${brief.durationDays ?? "—"} days)</dd>
            <dt>Category</dt><dd>${escapeHtml(brief.category ?? "—")}</dd>
            <dt>Format</dt><dd>${escapeHtml(creativeFormatLabel(brief.creativeDirection?.format))}</dd>
            <dt>CTA</dt><dd>${escapeHtml(brief.callToAction ?? "—")}</dd>
            <dt>Brief hash</dt><dd class="mono">${escapeHtml(brief.briefHash ?? manifest.reproducibility?.briefHash ?? "—")}</dd>
          </dl>
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Campaign state</h2><p>Linear, fail-closed state machine.</p></div>${badge(status.current ?? "unknown", statusTone(status.current))}</div>
          ${timeline ? `<ul class="timeline">${timeline}</ul>` : `<p class="muted small">No campaign-status.json in this package.</p>`}
          <div class="panel-footer">
            <div class="button-row">
              ${badge(`Publishing ${status.publishingEnabled ? "enabled" : "disabled"}`, "warn")}
              ${badge(`Scheduling ${status.schedulingEnabled ? "enabled" : "disabled"}`, "warn")}
              ${badge(`Approval ${status.approvalRequired === false ? "not required" : "required"}`, "warn")}
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Creative decisions</h2><p>Chosen format, story and casting policy.</p></div></div>
          <dl class="kv">
            <dt>Format</dt><dd>${escapeHtml(creative?.format?.label ?? creativeFormatLabel(detail.summary.format))}${creative?.format?.score != null ? ` · score ${escapeHtml(creative.format.score)}` : ""}</dd>
            <dt>Structure</dt><dd>${escapeHtml(creative?.storyArc?.structure ?? "—")}</dd>
            <dt>Hook</dt><dd>${escapeHtml(creative?.hook?.text ?? detail.script?.hook ?? "—")}</dd>
            <dt>Footage policy</dt><dd>${escapeHtml(creative?.footagePolicy?.mode ?? creative?.footageSelection?.mode ?? "—")}</dd>
            <dt>Freshness</dt><dd>${creative?.freshness?.score != null ? `${creative.freshness.score}/100 · ${creative.freshness.status ?? ""}` : "—"}</dd>
            <dt>Music</dt><dd>${escapeHtml(creative?.music?.track?.title ? `${creative.music.track.title} — ${creative.music.track.artist}` : creative?.music?.mode ?? "—")}</dd>
          </dl>
        </div>
      </div>

      <div class="stack">
        ${
          detail.summary.videoFile
            ? `<section class="screening" aria-labelledby="dossier-screening">
                 <div class="screening-head">
                   <div><span class="kicker">The cut</span><h2 id="dossier-screening" style="margin-top:4px">Screening room</h2></div>
                   ${detail.summary.verifiedRender ? badge("Verified", "good") : badge("Unverified", "warn")}
                 </div>
                 <div class="screening-frame">
                   <div class="screening-poster" aria-hidden="true">
                     <span class="poster-kicker">Now screening</span>
                     <span class="poster-title">${escapeHtml(summary.topic ?? summary.campaignId)}</span>
                     <span class="poster-meta">${escapeHtml(summary.campaignId)}</span>
                     <span class="poster-rule"></span>
                   </div>
                   <video controls playsinline preload="auto" data-seek-preview src="${fileUrl(detail.summary.campaignId, detail.summary.videoFile)}#t=0.8"></video>
                 </div>
                 <div class="screening-meta">
                   <strong>${escapeHtml(summary.topic ?? summary.campaignId)}</strong>
                   <span>${summary.durationSeconds ? escapeHtml(formatDuration(summary.durationSeconds)) : "—"}${detail.summary.videoBytes ? ` · ${escapeHtml(formatBytes(detail.summary.videoBytes))}` : ""}</span>
                 </div>
                 <div class="button-row" style="justify-content:center;margin-top:12px">
                   <button class="button ghost small" type="button" data-action="detail-tab" data-tab="preview">Preview &amp; copy</button>
                 </div>
               </section>`
            : ""
        }
        <div class="panel">
          <div class="panel-header"><div><h2>Research</h2><p>Public headline feeds only.</p></div>${badge(research?.status ?? "unknown", research?.status === "live" ? "good" : "neutral")}</div>
          <dl class="kv">
            <dt>Query</dt><dd>${escapeHtml(research?.query ?? brief.researchQueries?.join(", ") ?? "—")}</dd>
            <dt>Headlines</dt><dd>${escapeHtml(research?.itemCount ?? "—")}</dd>
            <dt>Newest</dt><dd>${research?.newestAgeDays != null ? `${Number(research.newestAgeDays).toFixed(1)} days` : "—"}</dd>
            <dt>Sources</dt><dd>${(research?.sources ?? []).map((source) => `${escapeHtml(source.label ?? source.id)}: ${escapeHtml(source.status)} (${escapeHtml(source.itemCount ?? 0)})`).join("<br>") || "—"}</dd>
          </dl>
          ${trend ? `<div class="panel-footer small muted">Trend intelligence: ${escapeHtml(trend.verifiedTrends?.length ?? 0)} verified · ${escapeHtml(trend.emergingSignals?.length ?? 0)} emerging · ${escapeHtml(trend.editorialSuggestions?.length ?? 0)} editorial</div>` : ""}
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Render</h2><p>Verified locally with ffprobe.</p></div>${render?.verified ? badge("Verified", "good") : badge("Unverified", "warn")}</div>
          <dl class="kv">
            <dt>File</dt><dd class="mono">${escapeHtml(render?.videoFile ?? "—")}</dd>
            <dt>Resolution</dt><dd>${render?.properties ? `${render.properties.width}×${render.properties.height} · ${render.properties.frameRate} fps · ${render.properties.codec}` : "—"}</dd>
            <dt>Duration</dt><dd>${render?.properties?.durationSeconds != null ? formatDuration(render.properties.durationSeconds) : "—"}</dd>
            <dt>Size</dt><dd>${formatBytes(render?.properties?.bytes)}</dd>
            <dt>Generated</dt><dd>${escapeHtml(formatDateTime(manifest.generatedAt ?? detail.summary.createdAt))}</dd>
            <dt>Run ID</dt><dd class="mono">${escapeHtml(manifest.runId ?? "—")}</dd>
          </dl>
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Package</h2><p>Self-describing export directory.</p></div></div>
          <dl class="kv">
            <dt>Path</dt><dd class="mono">${escapeHtml(detail.summary.packagePath)}</dd>
            <dt>Root</dt><dd class="mono">${escapeHtml(detail.summary.root)}</dd>
            <dt>Artifacts</dt><dd>${detail.artifacts.length}</dd>
            <dt>Verification</dt><dd>${detail.hasPackageVerification ? "package-verification.json present" : "manifest verified at promotion"}</dd>
          </dl>
        </div>

      </div>

      ${detail.manifest?.limitations?.length ? `<section class="panel limitations-wide"><div class="panel-header"><div><h2>Recorded limitations</h2><p>Declared by the pipeline, not hidden.</p></div></div><ul class="small muted">${detail.manifest.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>` : ""}
    </div>`;
}

function renderDetailPreview(detail) {
  const video = detail.summary.videoFile;
  const audioArtifact = (detail.artifacts ?? []).find((artifact) => artifact.path === "audio/final-mix.wav");
  const platforms = detail.platformCopy?.platforms ?? {};
  const entries = Object.entries(platforms);

  const captions = entries.length
    ? entries
        .map(
          ([platform, copy]) => `
      <div class="caption-block">
        <div class="copy-line">
          <div>
            <h3>${escapeHtml(platformLabel(platform))}</h3>
            <p class="small muted">${escapeHtml(copy.characterCount ?? copy.caption?.length ?? 0)} characters · limit ${escapeHtml(copy.captionLimit ?? "—")} · ${escapeHtml(copy.aspect ?? "")}</p>
          </div>
          <button class="button ghost small" type="button" data-action="copy-caption" data-platform="${escapeHtml(platform)}">Copy caption</button>
        </div>
        <pre>${escapeHtml(copy.caption ?? "")}</pre>
        <div class="badge-row">
          ${badge(`Hook ${copy.characterCount ? "ready" : "missing"}`, copy.hook ? "good" : "warn")}
          ${badge(`${(copy.hashtags ?? []).length} hashtags`, "neutral")}
          ${copy.attributionIncluded ? badge("Attribution included", "teal") : ""}
          ${(copy.warnings ?? []).length ? badge(`${copy.warnings.length} warning(s)`, "warn") : ""}
        </div>
      </div>`,
        )
        .join("")
    : `<div class="empty"><strong>No platform copy in this package</strong><span>platform-copy.json was not found.</span></div>`;

  return `
    <div class="grid detail-main">
      <div class="stack">
        <div class="panel">
          <div class="panel-header"><div><h2>Video preview</h2><p>Served from the campaign package with byte-range support.</p></div>${detail.summary.verifiedRender ? badge("Render verified", "good") : badge("Not verified", "warn")}</div>
          ${
            video
              ? `<div class="video-frame"><video controls playsinline preload="metadata" data-seek-preview src="${fileUrl(detail.summary.campaignId, video)}"></video></div>
                 <div class="panel-footer button-row">
                   <a class="button ghost small" href="${fileUrl(detail.summary.campaignId, video, true)}">Download MP4</a>
                   <span class="small muted mono">${escapeHtml(video)}</span>
                 </div>`
              : `<div class="empty"><strong>No rendered video</strong><span>This package was produced with --skip-render or the render failed.</span></div>`
          }
        </div>

        ${
          audioArtifact
            ? `<div class="panel">
                 <div class="panel-header"><div><h2>Final audio mix</h2><p>Human listening review remains pending unless recorded.</p></div></div>
                 <div class="audio-row">
                   <audio controls preload="none" src="${fileUrl(detail.summary.campaignId, audioArtifact.path)}"></audio>
                   <a class="button ghost small" href="${fileUrl(detail.summary.campaignId, audioArtifact.path, true)}">Download WAV</a>
                 </div>
               </div>`
            : ""
        }
      </div>

      <div class="stack">
        ${captions}
        <div class="info-box">Captions are deterministic templates with brand copy, CTA and footage attribution. Publishing and scheduling remain disabled.</div>
      </div>
    </div>`;
}

function renderDetailQuality(detail) {
  const quality = detail.quality;
  if (!quality) {
    return emptyState(
      "No quality report in this package",
      "creative-quality.json was not present. Older packages may predate the seven-dimension report.",
    );
  }

  const rows = buildQualityRows(quality);
  const audio = quality.dimensions?.audio;

  return `
    <div class="grid detail-main">
      <div class="stack">
        <div class="panel">
          <div class="panel-header"><div><h2>Overall quality</h2><p>Aggregate of seven separately scored dimensions.</p></div></div>
          <div style="display:flex;align-items:baseline;gap:12px;flex-wrap:wrap">
            <span class="stat-value ${qualityTone(quality.overall)}" style="font-size:2.6rem">${escapeHtml(quality.overall ?? "—")}</span>
            <span class="muted">/ 100</span>
            ${badge(String(quality.grade ?? "ungraded").toUpperCase(), qualityTone(quality.overall))}
            ${badge(creativeFormatLabel(quality.format), "neutral")}
          </div>
          <p class="small muted" style="margin-top:10px">${escapeHtml(quality.note ?? "")}</p>
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Dimensions</h2><p>Each is scored independently.</p></div></div>
          ${rows
            .map(
              (row) => `
            <div class="quality-row">
              <div class="quality-row-head"><span>${escapeHtml(row.label)}</span><span>${escapeHtml(row.score)}/100</span></div>
              <div class="quality-bar"><span class="${qualityTone(row.score) === "warn" ? "warn" : qualityTone(row.score) === "bad" ? "bad" : ""}" style="width:${Math.max(0, Math.min(100, row.score))}%"></span></div>
              <p>${escapeHtml(row.reason)}</p>
            </div>`,
            )
            .join("")}
        </div>
      </div>

      <div class="stack">
        <div class="panel">
          <div class="panel-header"><div><h2>Weaknesses</h2><p>Reported by the quality gate.</p></div></div>
          ${
            (quality.weaknesses ?? []).length
              ? `<ul class="small muted" style="margin:0;padding-left:18px;line-height:1.7">${quality.weaknesses.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
              : `<p class="small muted">No weaknesses were reported.</p>`
          }
          ${
            (quality.hardFailures ?? []).length
              ? `<div class="error-box" style="margin-top:12px">${quality.hardFailures.map((item) => escapeHtml(item)).join("<br>")}</div>`
              : ""
          }
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Audio</h2><p>Measured levels and music rights.</p></div></div>
          <dl class="kv">
            <dt>Loudness</dt><dd>${audio?.levels?.available ? `${escapeHtml(audio.levels.integratedLufs)} LUFS` : "Not measured"}</dd>
            <dt>True peak</dt><dd>${audio?.levels?.available ? `${escapeHtml(audio.levels.truePeakDbfs)} dBFS` : "—"}</dd>
            <dt>Listening review</dt><dd>${escapeHtml(audio?.humanListeningReview ?? quality.humanListeningReview ?? "pending")}</dd>
            <dt>Music mode</dt><dd>${escapeHtml(quality.music?.mode ?? "—")}</dd>
            <dt>Track</dt><dd>${escapeHtml(quality.music?.trackId ?? "—")}</dd>
            <dt>Rights</dt><dd>${escapeHtml(quality.dimensions?.provenanceRights?.musicRights?.rightsStatus ?? "—")}</dd>
          </dl>
        </div>
      </div>
    </div>`;
}

function renderDetailProvenance(detail) {
  const assets =
    detail.creativeMedia?.assets ??
    detail.manifest?.media?.selection?.assets ??
    [];
  const gates = detail.gates ?? [];
  const music = detail.quality?.music ?? detail.creativePlan?.music ?? null;
  const attributionText = (detail.manifest?.media?.attribution?.text ?? "")
    || assets.map((asset) => asset.attributionText).filter(Boolean).join("\n");

  return `
    <div class="stack">
      <div class="panel">
        <div class="panel-header">
          <div><h2>Publishing gates</h2><p>Fail-closed. A local review cannot open these gates.</p></div>
          ${badge(`${gates.length} open`, "warn")}
        </div>
        <div class="gate-list">
          ${
            gates.length
              ? gates
                  .map(
                    (gate) => `
              <div class="gate open">
                <span class="mark">!</span>
                <div><strong>${escapeHtml(gateLabel(gate.gate))}</strong>${gate.reasons.map((reason) => `<p>${escapeHtml(reason)}</p>`).join("")}</div>
              </div>`,
                  )
                  .join("")
              : `<div class="gate closed"><span class="mark">✓</span><div><strong>No open gates in approval.json</strong><p>Publishing is still disabled by policy.</p></div></div>`
          }
        </div>
      </div>

      <div class="panel">
        <div class="panel-header"><div><h2>Footage provenance</h2><p>${assets.length} selected clip(s), creator and licence evidence.</p></div></div>
        <div class="grid two">
          ${
            assets.length
              ? assets
                  .map(
                    (asset) => `
              <div class="provenance-card">
                <h4><span class="mono">${escapeHtml(asset.filename)}</span>${badge(asset.rightsReview ?? "not-reviewed", asset.rightsReview === "approved" ? "good" : "warn")}</h4>
                <p>${escapeHtml(asset.creator ?? "Unknown creator")} · ${escapeHtml(asset.source ?? "Unknown source")}</p>
                <p>${asset.sourceUrl ? `<a href="${escapeHtml(asset.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source page</a>` : "No source URL"}</p>
                <dl class="kv small" style="margin-top:8px">
                  <dt>Licence</dt><dd>${escapeHtml(asset.licenseSource ?? asset.licenseFamily ?? "—")}</dd>
                  <dt>Status</dt><dd>${escapeHtml(asset.licenseStatus ?? "—")}</dd>
                  <dt>Model release</dt><dd>${escapeHtml(asset.modelReleaseStatus ?? "—")}</dd>
                  <dt>Property release</dt><dd>${escapeHtml(asset.propertyReleaseStatus ?? "—")}</dd>
                  <dt>Trademark</dt><dd>${escapeHtml(asset.trademarkReviewStatus ?? "—")}</dd>
                </dl>
                ${asset.attributionText ? `<div class="attribution-text">${escapeHtml(asset.attributionText)}</div>` : ""}
              </div>`,
                  )
                  .join("")
              : emptyState("No footage assets recorded", "This package has no creative-media.json selection.")
          }
        </div>
      </div>

      <div class="panel">
        <div class="panel-header"><div><h2>Music & attribution</h2><p>Only verified tracks are used; otherwise the mix is clearly labelled.</p></div></div>
        <dl class="kv">
          <dt>Mode</dt><dd>${escapeHtml(music?.mode ?? "—")}</dd>
          <dt>Track</dt><dd>${escapeHtml(music?.track?.title ?? music?.trackId ?? "—")}</dd>
          <dt>Artist</dt><dd>${escapeHtml(music?.track?.artist ?? "—")}</dd>
          <dt>Rights status</dt><dd>${escapeHtml(music?.provenance?.rightsStatus ?? music?.track?.rightsStatus ?? "—")}</dd>
          <dt>Attribution required</dt><dd>${music?.track?.attributionRequired ? "Yes" : "No"}</dd>
        </dl>
        ${attributionText ? `<div class="attribution-text">${escapeHtml(attributionText)}</div>` : `<p class="small muted" style="margin-top:10px">No combined attribution text was recorded.</p>`}
      </div>
    </div>`;
}

function renderDetailReview(detail) {
  const review = detail.review;
  const reviewMeta = reviewState(review);
  const reviewScenes = detail.script?.scenes ?? detail.creativePlan?.storyArc?.beats ?? [];
  const reviewFootage = detail.creativeMedia?.manifest?.assets ?? detail.creativeMedia?.assets ?? [];
  const reviewMusic = detail.creativePlan?.music;
  const reviewMusicRecord = reviewMusic?.track ?? reviewMusic?.provenance ?? null;
  const reviewWeaknesses = detail.quality?.weaknesses ?? [];
  const checklist = [
    ["rightsAndLicensing", "Rights and licensing reviewed"],
    ["brandAndClaims", "Brand policy and cosmetic claims approved"],
    ["technicalQuality", "Technical quality inspected"],
    ["creativeQuality", "Creative quality inspected"],
    ["provenanceReviewed", "Footage/music provenance checked"],
  ];

  return `
    <div class="grid detail-main">
      <div class="panel">
        <div class="panel-header"><div><h2>Human review</h2><p>Recorded locally against this campaign. It does not modify approval.json.</p></div>${badge(reviewMeta.label, reviewMeta.tone)}</div>

        ${
          review
            ? `<div class="info-box" style="margin-bottom:14px">
                 <strong>${escapeHtml(review.reviewer)}</strong> · ${escapeHtml(review.decision === "approved" ? "Approved for internal review" : review.decision === "rejected" ? "Rejected" : "Changes requested")} · ${escapeHtml(formatDateTime(review.reviewedAt))}
                 ${review.notes ? `<div style="margin-top:6px">${escapeHtml(review.notes)}</div>` : ""}
               </div>`
            : ""
        }

        <div class="info-box" style="margin-bottom:14px">
          <strong>Creative evidence for this decision</strong>
          <div class="small muted" style="margin-top:8px;line-height:1.7">
            <div><strong>Scenes:</strong> ${reviewScenes.length > 0
              ? reviewScenes.map((scene, index) => `${index + 1}. ${escapeHtml(scene.sceneLabel ?? scene.purpose ?? "scene")} — ${escapeHtml(scene.headline ?? "")}`).join(" · ")
              : "No scene script was recorded."}</div>
            <div><strong>Footage and creators:</strong> ${reviewFootage.length > 0
              ? reviewFootage.map((asset) => `${escapeHtml(asset.filename)} (${escapeHtml(asset.creator ?? "unknown")})`).join(" · ")
              : "No creative-media manifest was recorded."}</div>
            <div><strong>Music:</strong> ${escapeHtml(reviewMusicRecord?.title
              ? `${reviewMusicRecord.title} — ${reviewMusicRecord.artist} · ${reviewMusicRecord.source ?? "source not recorded"} · ${reviewMusicRecord.rightsStatus ?? "rights not recorded"} · ${reviewMusicRecord.attributionText ? `credit: ${reviewMusicRecord.attributionText}` : "no attribution required"}`
              : reviewMusic?.mode === "synthesized" ? "Original local synthesis; no third-party music" : "No music record")}</div>
            <div><strong>Weaknesses:</strong> ${reviewWeaknesses.length > 0 ? escapeHtml(reviewWeaknesses.join(" | ")) : "None reported by the quality gate."}</div>
            <div><strong>Listening:</strong> human listening is ${escapeHtml(detail.quality?.humanListeningReview?.status ?? "pending")}; the score is not a substitute.</div>
          </div>
        </div>

        <form id="review-form">
          <div class="form-grid">
            <div class="field" data-field="reviewer">
              <label for="review-reviewer">Reviewer name</label>
              <input class="input" id="review-reviewer" name="reviewer" value="${escapeHtml(review?.reviewer ?? "")}" maxlength="80" placeholder="Named human reviewer" />
              <div class="error" data-error="reviewer"></div>
            </div>
            <div class="field" data-field="decision">
              <label for="review-decision">Decision</label>
              <select class="select" id="review-decision" name="decision">
                <option value="approved" ${review?.decision === "approved" ? "selected" : ""}>Approve for internal review</option>
                <option value="changes_requested" ${review?.decision === "changes_requested" ? "selected" : ""}>Request changes</option>
                <option value="rejected" ${review?.decision === "rejected" ? "selected" : ""}>Reject this package</option>
              </select>
              <div class="error" data-error="decision"></div>
            </div>
            <div class="field span-2">
              <label>Checklist</label>
              <div class="stack tight">
                ${checklist
                  .map(
                    ([key, label]) => `
                  <label class="toggle-row">
                    <input type="checkbox" name="${key}" ${review?.checklist?.[key] ? "checked" : ""} />
                    <span><strong>${escapeHtml(label)}</strong></span>
                  </label>`,
                  )
                  .join("")}
              </div>
              <div class="error" data-error="checklist"></div>
            </div>
            <div class="field span-2">
              <label for="review-notes">Notes</label>
              <textarea class="textarea" id="review-notes" name="notes" maxlength="2000" placeholder="What was checked, and any conditions for use.">${escapeHtml(review?.notes ?? "")}</textarea>
              <div class="error" data-error="notes"></div>
            </div>
          </div>
          <div class="form-errors" id="review-form-errors" hidden></div>
          <div class="form-actions">
            <span class="small muted">All five checks are required for an approval record.</span>
            <button class="button" type="submit" id="review-submit">Record review</button>
          </div>
        </form>
      </div>

      <div class="stack">
        <div class="panel">
          <div class="panel-header"><div><h2>Policy</h2><p>Unchanged by the dashboard.</p></div></div>
          <div class="stack tight">
            ${badge("Publishing disabled", "warn")}
            ${badge("Scheduling disabled", "warn")}
            ${badge("No platform API calls", "teal")}
            <p class="small muted">A review approval is an internal review record only. It cannot set publishingEnabled, approve a licence, verify a model release or schedule a post.</p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header"><div><h2>Open gates</h2><p>${(detail.gates ?? []).length} remain open.</p></div></div>
          <div class="gate-list">
            ${(detail.gates ?? [])
              .map(
                (gate) => `<div class="gate open"><span class="mark">!</span><div><strong>${escapeHtml(gateLabel(gate.gate))}</strong>${gate.reasons.slice(0, 2).map((reason) => `<p>${escapeHtml(reason)}</p>`).join("")}</div></div>`,
              )
              .join("") || `<p class="small muted">No open gates recorded.</p>`}
          </div>
        </div>
      </div>
    </div>`;
}

function renderDetailArtifacts(detail) {
  const groups = groupArtifacts(detail.artifacts);
  const downloadAll = detail.artifacts.map((artifact) => fileUrl(detail.summary.campaignId, artifact.path, true));

  return `
    <div class="panel">
      <div class="panel-header">
        <div><h2>Campaign artifacts</h2><p>${detail.artifacts.length} file(s) in ${escapeHtml(detail.summary.packagePath)}.</p></div>
        <button class="button ghost small" type="button" data-action="copy-path" data-path="${escapeHtml(detail.summary.packagePath)}">Copy path</button>
      </div>
      ${
        groups.length
          ? groups
              .map(
                (group) => `
          <div class="artifact-group">
            <h3>${escapeHtml(group.label)} <span class="muted small">${group.items.length}</span></h3>
            ${group.items
              .map(
                (artifact) => `
              <div class="artifact-row">
                <div>
                  <div class="path">${escapeHtml(artifact.path)}</div>
                  <div class="meta">${escapeHtml(formatBytes(artifact.bytes))} · ${escapeHtml(formatDateTime(artifact.modifiedAt))}</div>
                </div>
                <div class="button-row">
                  ${artifact.kind === "text" ? `<a class="button ghost small" href="${fileUrl(detail.summary.campaignId, artifact.path)}" target="_blank" rel="noopener">Open</a>` : ""}
                  <a class="button ghost small" href="${fileUrl(detail.summary.campaignId, artifact.path, true)}">Download</a>
                </div>
              </div>`,
              )
              .join("")}
          </div>`,
              )
              .join("")
          : emptyState("No artifacts found", "The package directory is empty or unreadable.")
      }
      <div class="info-box" style="margin-top:16px">${downloadAll.length} downloadable artifact(s). Files are served read-only from the package directory.</div>
    </div>`;
}

function renderDetailBody() {
  const detail = state.detail;
  if (!detail) return "";
  switch (state.detailTab) {
    case "preview":
      return renderDetailPreview(detail);
    case "quality":
      return renderDetailQuality(detail);
    case "provenance":
      return renderDetailProvenance(detail);
    case "review":
      return renderDetailReview(detail);
    case "artifacts":
      return renderDetailArtifacts(detail);
    default:
      return renderDetailOverview(detail);
  }
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) return;
  const tabs = [
    ["overview", "Overview"],
    ["preview", "Preview & copy"],
    ["quality", "Quality"],
    ["provenance", "Provenance"],
    ["review", "Review"],
    ["artifacts", "Artifacts"],
  ];

  setView(`
    ${detailHead(detail)}
    <div class="tabs detail-tabs" role="tablist">
      ${tabs.map(([id, label]) => `<button class="tab ${state.detailTab === id ? "active" : ""}" type="button" role="tab" aria-selected="${state.detailTab === id}" data-action="detail-tab" data-tab="${id}">${label}</button>`).join("")}
    </div>
    <div id="detail-body">${renderDetailBody()}</div>
  `);
}

function renderDetailTab() {
  const body = document.getElementById("detail-body");
  if (body) body.innerHTML = renderDetailBody();
  for (const tab of document.querySelectorAll(".tab[data-action='detail-tab']")) {
    const active = tab.dataset.tab === state.detailTab;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  primePreviewVideos();
}

function intelTone(state) {
  if (["verified", "sufficient-data", "review_ready", "accepted", "produced"].includes(state)) return "good";
  if (["emerging", "low-data", "retrying", "in_production", "changes_requested"].includes(state)) return "warn";
  if (["rejected", "failed", "quality_rejected", "unavailable"].includes(state)) return "bad";
  return "neutral";
}

function renderIntelOpportunities(workspace) {
  const opportunities = workspace.opportunities ?? [];
  if (opportunities.length === 0) {
    return emptyState(
      "No opportunities yet",
      "Run research for this brand. Offline research returns editorial ideas only and claims no trend evidence.",
    );
  }

  return `<div class="grid two">${opportunities
    .slice(0, 8)
    .map(
      (entry) => `
      <article class="panel flush">
        <div class="panel-header">
          <div><h3>${escapeHtml(entry.topic)}</h3><p>${escapeHtml(entry.angle)}</p></div>
          ${badge(entry.kind, intelTone(entry.kind))}
        </div>
        <p class="small muted">${escapeHtml(entry.why)} · relevance ${entry.relevance ?? "n/a"} · evidence ${entry.evidenceCount}</p>
        <p class="small muted">${escapeHtml(entry.metricsNote)}</p>
        ${
          entry.evidence?.length
            ? `<ul class="small">${entry.evidence
                .slice(0, 4)
                .map(
                  (item) =>
                    `<li>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)} <span class="muted">${escapeHtml(item.source ?? "")}${item.ageDays != null ? ` · ${item.ageDays}d` : ""}</span></li>`,
                )
                .join("")}</ul>`
            : `<p class="small muted">No trend evidence is attached.</p>`
        }
      </article>`,
    )
    .join("")}</div>`;
}

function renderIntelProposals(workspace) {
  const proposals = (workspace.proposals ?? []).slice().reverse();
  if (proposals.length === 0) {
    return emptyState("No proposals yet", "Research first, then generate proposals. Repeated topics, hooks and structures are held back.");
  }

  return proposals
    .map(
      (proposal) => `
      <article class="panel">
        <div class="panel-header">
          <div><h3>${escapeHtml(proposal.topic)}</h3><p>${escapeHtml(proposal.objective)} · ${escapeHtml(proposal.format?.label ?? proposal.format?.id ?? "no format")} · ${escapeHtml(proposal.platform)}</p></div>
          <div class="badge-row">${badge(proposal.status, intelTone(proposal.status))}${badge(proposal.evidenceLevel, intelTone(proposal.evidenceLevel))}</div>
        </div>
        <p class="small">${escapeHtml(proposal.angle)}</p>
        <p class="small muted">${escapeHtml(proposal.objectiveWhy)}</p>
        <p class="small muted"><strong>Hook direction:</strong> ${escapeHtml(proposal.hookDirection)} — ${escapeHtml(proposal.hookWhy)}</p>
        <p class="small muted"><strong>Evidence:</strong> ${proposal.evidenceCount} item(s) · ${escapeHtml(proposal.researchNote)}</p>
        <details class="small">
          <summary>Decision record (${proposal.decisions?.length ?? 0})</summary>
          ${(proposal.decisions ?? [])
            .map(
              (decision) => `<div style="margin:10px 0"><strong>${escapeHtml(decision.question)}</strong> ${badge(decision.decisionKind, "neutral")}<br />${escapeHtml(decision.decision)}<br /><span class="muted">${decision.reasons.map(escapeHtml).join(" ")}</span></div>`,
            )
            .join("")}
          ${(proposal.formatAlternatives ?? [])
            .map((entry) => `<div class="muted">Not selected: ${escapeHtml(entry.label ?? entry.id)} — ${escapeHtml(entry.rejectionReason)}</div>`)
            .join("")}
        </details>
        ${
          proposal.status === "proposed"
            ? `<div class="button-row" style="margin-top:14px"><button class="button small" type="button" data-action="int-run" data-id="${escapeHtml(proposal.id)}">Start automated production</button></div>`
            : `<p class="small muted">Campaign: ${escapeHtml(proposal.campaignId ?? "not started")}</p>`
        }
      </article>`,
    )
    .join("");
}

function renderIntelRuns(workspace) {
  const runs = (workspace.runs ?? []).slice().reverse();
  if (runs.length === 0) {
    return emptyState("No production runs", "A run is a real orchestrator process. It stops at human review.");
  }

  return runs
    .map(
      (run) => `
      <article class="panel flush">
        <div class="panel-header">
          <div><h3>${escapeHtml(run.campaignId)}</h3><p>${escapeHtml(run.stageLabel ?? run.status)} · attempt ${run.attempts}/${run.maxAttempts}</p></div>
          ${badge(run.status, intelTone(run.status))}
        </div>
        ${
          run.evaluation
            ? `<p class="small">Quality ${run.evaluation.quality ?? "n/a"} · render ${run.evaluation.verifiedRender ? "verified" : "not verified"} · ${escapeHtml(run.evaluation.decision)}</p><p class="small muted">${run.evaluation.reasons.map(escapeHtml).join(" ")}</p>`
            : `<p class="small muted">Evidence appears after the package is inspected.</p>`
        }
        ${run.recovery?.required ? `<p class="small bad">Recovery required: ${escapeHtml(run.recovery.reason)}</p>` : ""}
        <div class="button-row">
          ${["queued", "running", "retrying"].includes(run.status) ? `<button class="button ghost small" type="button" data-action="int-sync">Sync evidence</button>` : ""}
          ${run.status === "failed" ? `<button class="button secondary small" type="button" data-action="int-retry" data-id="${escapeHtml(run.id)}">Retry with limits</button>` : ""}
          ${run.status === "review_ready" ? `<button class="button small" type="button" data-action="int-decision" data-id="${escapeHtml(run.id)}" data-decision="accepted">Accept review package</button><button class="button ghost small" type="button" data-action="int-decision" data-id="${escapeHtml(run.id)}" data-decision="changes_requested">Request changes</button>` : ""}
          ${run.status === "rejected" ? `<button class="button ghost small" type="button" data-action="int-decision" data-id="${escapeHtml(run.id)}" data-decision="rejected">Record rejection</button>` : ""}
        </div>
        ${run.history?.length ? `<details class="small"><summary>Run history (${run.history.length})</summary>${run.history.map((entry) => `<div class="muted">${formatDateTime(entry.at)} · ${escapeHtml(entry.status)} · ${escapeHtml(entry.reason)}</div>`).join("")}</details>` : ""}
      </article>`,
    )
    .join("");
}

function renderIntelLearning(workspace) {
  const learning = workspace.learning?.current ?? workspace.learning ?? null;
  if (!learning) return emptyState("No learning snapshot", "Learning is computed from measured analytics imports only.");

  const metrics = Object.entries(learning.totals ?? {})
    .filter(([, metric]) => metric?.total != null)
    .map(([key, metric]) => statCard(key, Number(metric.total).toLocaleString(), `${metric.sampleCount} measured value(s)`))
    .join("");

  return `
    <div class="panel">
      <div class="panel-header"><div><h2>Performance learning</h2><p>${escapeHtml(learning.dataStateNote)}</p></div>${badge(learning.dataState, intelTone(learning.dataState))}</div>
      ${metrics ? `<div class="grid three">${metrics}</div>` : `<p class="small muted">No measured metric exists for this brand. Nothing is estimated.</p>`}
      ${
        learning.observations?.length
          ? learning.observations.map((observation) => `<div class="panel dark" style="margin-top:12px"><strong>${escapeHtml(observation.statement)}</strong><p class="small">${escapeHtml(observation.interpretation)}. ${escapeHtml(observation.caveat)}</p><p class="small muted">Sample ${observation.sampleSize}</p></div>`).join("")
          : `<p class="small muted">No pattern is reported: the sample is zero, low or shows no material difference.</p>`
      }
    </div>
    <div class="panel">
      <div class="panel-header"><div><h2>Recommended next experiments</h2><p>Recommendations are tied to measured evidence. Causation is never claimed.</p></div></div>
      ${
        learning.recommendations?.length
          ? learning.recommendations
              .map(
                (recommendation) => `
                <article class="panel flush" style="margin-bottom:12px">
                  <div class="panel-header"><div><h3>${escapeHtml(recommendation.statement)}</h3><p>${escapeHtml(recommendation.basis)}</p></div>${badge(recommendation.evidenceLevel, intelTone(recommendation.evidenceLevel))}</div>
                  <p class="small muted">${escapeHtml(recommendation.caveat)}</p>
                  <div class="button-row"><button class="button small" type="button" data-action="int-accept-rec" data-id="${escapeHtml(recommendation.id)}">Accept experiment</button><button class="button ghost small" type="button" data-action="int-reject-rec" data-id="${escapeHtml(recommendation.id)}">Decline</button></div>
                </article>`,
              )
              .join("")
          : `<p class="small muted">No recommendation exists for the current data state.</p>`
      }
    </div>`;
}

function renderIntelligence() {
  const data = state.intelligence;
  if (!data) {
    setView(errorPanel("Intelligence data is unavailable."));
    return;
  }

  const workspaces = data.workspaces ?? [];
  const selected = workspaces.find((entry) => entry.brandId === state.intelBrandId) ?? workspaces[0] ?? null;
  if (selected) state.intelBrandId = selected.brandId;
  const controls = data.controls ?? {};
  const activeRuns = (selected?.runs ?? []).filter((run) => ["queued", "running", "retrying"].includes(run.status));
  const failures = (selected?.runs ?? []).filter((run) => run.status === "failed" || run.recovery?.required);

  const brandTabs = workspaces
    .map(
      (workspace) =>
        `<button class="button ${workspace.brandId === selected?.brandId ? "small" : "secondary small"}" type="button" data-action="int-brand" data-id="${escapeHtml(workspace.brandId)}">${escapeHtml(workspace.brandName)}</button>`,
    )
    .join(" ");

  setView(`
    <div class="section-head"><div><span class="kicker">Autonomous operation</span><h2>Intelligence workspace</h2><p>Research evidence, campaign proposals, creative decisions and measured learning. Publishing stays closed.</p></div><div class="badge-row">${badge(controls.paused ? "Paused" : "Running", controls.paused ? "warn" : "good")}${badge("Human review required", "teal")}${badge("Publishing closed", "bad")}</div></div>

    <form class="panel" id="intel-controls">
      <div class="panel-header"><div><h2>Autonomous operating controls</h2><p>Limits apply before any automated action. Pause stops new research, proposals and production; running work still reports its outcome.</p></div><button class="button small" type="button" data-action="int-save-controls">Save controls</button></div>
      <div class="grid three">
        <label class="small"><input type="checkbox" name="researchAutomation" ${controls.researchAutomation ? "checked" : ""}/> Research automation</label>
        <label class="small"><input type="checkbox" name="proposalGeneration" ${controls.proposalGeneration ? "checked" : ""}/> Campaign proposal generation</label>
        <label class="small"><input type="checkbox" name="productionAutomation" ${controls.productionAutomation ? "checked" : ""}/> Production automation</label>
        <label class="small">Max campaigns per day <input name="maxCampaignsPerDay" type="number" min="1" max="20" value="${Number(controls.maxCampaignsPerDay) || 2}" /></label>
        <label class="small">Max production retries <input name="maxProductionRetries" type="number" min="0" max="5" value="${Number(controls.maxProductionRetries) || 0}" /></label>
        <label class="small">Max resource units / 24h <input name="maxResourceUnits" type="number" min="1" max="40" value="${Number(controls.maxResourceUnits) || 3}" /></label>
      </div>
      <p class="small muted">Human review is always required. Publishing and scheduling have no control here and remain disabled by code. Attempts in 24h: ${data.usage?.attemptsLast24h ?? 0}.</p>
      <div class="button-row"><button class="button ${controls.paused ? "" : "secondary"} small" type="button" data-action="int-toggle-pause">${controls.paused ? "Resume automation" : "Pause automation"}</button><button class="button ghost small" type="button" data-action="int-refresh">Refresh evidence</button></div>
    </form>

    <div class="section-head"><div><span class="kicker">Independent brands</span><h2>${escapeHtml(selected?.brandName ?? "No brand")}</h2><p>Each brand has its own research, proposals, decisions, learning and run history.</p></div><div class="button-row">${brandTabs}</div></div>

    ${selected ? `
      <div class="grid three">
        ${statCard("Research", selected.research ? selected.research.statusLabel : "Not run", selected.research ? `${selected.research.opportunityCount} opportunit(ies)` : "Run research to begin")}
        ${statCard("Proposals", String(selected.proposals?.length ?? 0), "Novel topics only")}
        ${statCard("Active runs", String(activeRuns.length), `${failures.length} failure(s) to review`)}
        ${statCard("Learning", selected.learning?.current?.dataState ?? "no-data", selected.learning?.current?.dataStateNote ?? "Measured imports only")}
      </div>

      <div class="panel">
        <div class="panel-header"><div><h2>Research opportunities</h2><p>${selected.research ? `Status: ${escapeHtml(selected.research.statusLabel)} · queries: ${(selected.research.queries ?? []).map(escapeHtml).join(", ")}` : "No research has run for this brand."}</p></div><div class="button-row"><button class="button small" type="button" data-action="int-research">Run research</button><button class="button ghost small" type="button" data-action="int-research-offline">Run offline</button><button class="button secondary small" type="button" data-action="int-propose">Generate proposals</button></div></div>
        ${renderIntelOpportunities(selected)}
        ${selected.rejectedOpportunities?.length ? `<details class="small" style="margin-top:12px"><summary>Rejected or stale evidence (${selected.rejectedOpportunities.length})</summary>${selected.rejectedOpportunities.map((entry) => `<div class="muted">${escapeHtml(entry.topic)} — ${escapeHtml(entry.reason)}</div>`).join("")}</details>` : ""}
      </div>

      <div class="panel"><div class="panel-header"><div><h2>Campaign proposals</h2><p>Every proposal names its objective, format, hook direction and rejected alternatives.</p></div></div>${renderIntelProposals(selected)}</div>

      <div class="panel"><div class="panel-header"><div><h2>Production pipeline</h2><p>Real orchestrator runs, quality decisions and recovery state.</p></div><button class="button ghost small" type="button" data-action="int-sync">Sync all runs</button></div>${renderIntelRuns(selected)}${failures.length ? `<p class="small bad">Automation failures need review: ${failures.map((run) => escapeHtml(run.campaignId)).join(", ")}.</p>` : ""}</div>

      ${renderIntelLearning(selected)}

      <div class="panel"><div class="panel-header"><div><h2>Decision history</h2><p>Every record is marked deterministic, heuristic, evidence-derived or model-generated.</p></div></div>
        ${(selected.decisions ?? []).length ? (selected.decisions ?? []).slice(0, 20).map((decision) => `<div class="panel flush" style="margin-bottom:8px"><strong>${escapeHtml(decision.question)}</strong> ${badge(decision.decisionKind, "neutral")}<p class="small">${escapeHtml(decision.decision)}</p><p class="small muted">${escapeHtml((decision.reasons ?? []).join(" "))}</p></div>`).join("") : `<p class="small muted">No decision has been recorded yet.</p>`}
      </div>

      <div class="panel"><div class="panel-header"><div><h2>Experiments and automation log</h2><p>Accepted recommendations and their measured outcomes.</p></div></div>
        ${(selected.experiments ?? []).length ? (selected.experiments ?? []).map((experiment) => `<div class="panel flush" style="margin-bottom:8px"><div class="panel-header"><div><h3>${escapeHtml(experiment.recommendation ?? experiment.recommendationId)}</h3><p>${escapeHtml(experiment.status)} · outcome ${escapeHtml(experiment.outcome?.result ?? "pending measured data")}</p></div>${badge(experiment.status, intelTone(experiment.status))}</div>${experiment.outcome ? `<p class="small muted">${escapeHtml(experiment.outcome.conclusion)}</p>` : `<button class="button ghost small" type="button" data-action="int-outcome" data-id="${escapeHtml(experiment.id)}">Record measured outcome</button>`}</div>`).join("") : `<p class="small muted">No experiment has been accepted yet.</p>`}
        <details class="small" style="margin-top:12px"><summary>Recent automation events</summary>${(selected.latestAudit ?? []).map((entry) => `<div class="muted">${formatDateTime(entry.at)} · ${escapeHtml(entry.action)} · ${escapeHtml(entry.decision ?? entry.status ?? "")}</div>`).join("")}</details>
      </div>
    ` : emptyState("No brands", "Create a brand profile before using the intelligence workspace.")}
  `);
}

async function renderRoute() {
  const token = ++state.routeToken;
  state.animateNext = true;
  const route = parseRoute();
  state.view = route.view;
  state.detailId = route.id;
  if (route.view !== "campaign") state.detail = null;
  updateNav(route.view);

  try {
    if (route.view === "campaign") {
      setBusy("Loading campaign package…");
      const detail = await api(`/api/campaigns/${encodeURIComponent(route.id)}`);
      if (token !== state.routeToken) return;
      state.detail = detail;
      state.detailTab = "overview";
      updateNav("campaign");
      renderDetail();
      return;
    }

    if (route.view === "overview") {
      setBusy("Reading campaign packages…");
      const [overview, jobs] = await Promise.all([api("/api/overview"), loadJobs()]);
      if (token !== state.routeToken) return;
      state.overview = overview;
      renderOverview(overview, jobs);
      return;
    }

    if (route.view === "create") {
      setBusy("Loading brand profiles…");
      const data = await api("/api/brands");
      if (token !== state.routeToken) return;
      state.brands = data.brands ?? [];
      renderCreate();
      return;
    }

    if (route.view === "campaigns") {
      setBusy("Loading campaigns…");
      const [, brands] = await Promise.all([loadCampaigns(), api("/api/brands")]);
      if (token !== state.routeToken) return;
      state.brands = brands.brands ?? [];
      renderCampaigns();
      return;
    }

    if (route.view === "publishing") {
      setBusy("Reading publication plans…");
      const [publishing, connections] = await Promise.all([loadPublishing(), loadConnections(), loadCampaigns()]);
      if (token !== state.routeToken) return;
      state.publishing = publishing;
      state.connections = connections;
      renderPublishing();
      return;
    }

    if (route.view === "analytics") {
      setBusy("Reading performance imports…");
      await loadAnalytics();
      if (token !== state.routeToken) return;
      renderAnalytics();
      return;
    }

    if (route.view === "queue") {
      setBusy("Reading production queue…");
      await loadJobs();
      if (token !== state.routeToken) return;
      renderQueue();
      return;
    }

    if (route.view === "brands") {
      setBusy("Loading brand profiles…");
      const data = await api("/api/brands");
      if (token !== state.routeToken) return;
      state.brands = data.brands ?? [];
      renderBrands();
      return;
    }

    if (route.view === "operations") {
      setBusy("Measuring service state…");
      await Promise.all([loadJobs(), loadOperations()]);
      if (token !== state.routeToken) return;
      renderOperations();
      return;
    }

    if (route.view === "intelligence") {
      setBusy("Reading brand intelligence…");
      await loadIntelligence();
      if (token !== state.routeToken) return;
      renderIntelligence();
      return;
    }
  } catch (error) {
    if (token !== state.routeToken) return;
    setView(errorPanel(error.message));
  }
}

/* ---------- Form submissions ---------- */

function clearFormErrors(form) {
  for (const node of form.querySelectorAll(".error[data-error]")) node.textContent = "";
  for (const node of form.querySelectorAll(".invalid")) node.classList.remove("invalid");
  const box = form.querySelector(".form-errors");
  if (box) {
    box.hidden = true;
    box.innerHTML = "";
  }
}

function showFormErrors(form, fields) {
  const box = form.querySelector(".form-errors");
  const list = [];

  for (const field of fields ?? []) {
    const key = field.field ?? "form";
    const errorNode = form.querySelector(`[data-error="${key}"]`);
    if (errorNode && !errorNode.textContent) errorNode.textContent = field.message;
    const input = form.querySelector(`[name="${key}"]`);
    if (input) input.classList.add("invalid");
    list.push(field.message);
  }

  if (box && list.length) {
    box.hidden = false;
    box.innerHTML = `<div class="error-box">${list.map((message) => escapeHtml(message)).join("<br>")}</div>`;
  }
}

function campaignPayload(form) {
  const data = new FormData(form);
  return {
    brand: data.get("brand"),
    campaignId: String(data.get("campaignId") ?? "").trim(),
    productOrTopic: String(data.get("productOrTopic") ?? "").trim(),
    audience: String(data.get("audience") ?? "").trim(),
    objective: data.get("objective"),
    category: data.get("category"),
    creativeFormat: data.get("creativeFormat"),
    durationDays: Number(data.get("durationDays")),
    platforms: data.getAll("platforms"),
    callToAction: String(data.get("callToAction") ?? "").trim(),
    researchQueries: String(data.get("researchQueries") ?? "").trim(),
    concepts: Number(data.get("concepts")),
    maxDownloads: form.querySelector("#acquire-toggle")?.checked ? Number(data.get("maxDownloads")) : undefined,
    creative: data.get("creative") === "on",
    offline: data.get("offline") === "on",
    acquire: data.get("acquire") === "on",
  };
}

async function submitCampaign(form) {
  clearFormErrors(form);
  const payload = campaignPayload(form);
  const errors = validateCampaignForm(payload);

  if (Object.keys(errors).length > 0) {
    showFormErrors(
      form,
      Object.entries(errors).map(([field, message]) => ({ field, message })),
    );
    return;
  }

  const button = form.querySelector("#campaign-submit");
  button.disabled = true;
  button.textContent = "Queueing…";

  try {
    const result = await api("/api/campaigns", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    toast(`Queued ${result.campaignId}. The real pipeline is starting.`);
    state.openLogs.add(result.job.id);
    await loadJobs().catch(() => {});
    navigate("queue");
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "form", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Start production";
  }
}

async function submitBrand(form) {
  clearFormErrors(form);
  if (!state.brandId) return;

  const data = new FormData(form);
  const scenes = [...form.querySelectorAll(".scene-row")].map((row) => ({
    duration: Number(row.querySelector("[name='sceneDuration']").value),
    eyebrow: row.querySelector("[name='sceneEyebrow']").value,
    headline: row.querySelector("[name='sceneHeadline']").value,
  }));

  const payload = {
    name: data.get("name"),
    description: data.get("description"),
    outputStem: data.get("outputStem"),
    defaultPlatform: data.get("defaultPlatform"),
    defaultAspect: data.get("defaultAspect"),
    voice: {
      tone: String(data.get("tone") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean),
      avoid: String(data.get("avoid") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean),
      language: data.get("language"),
    },
    copy: {
      hashtags: String(data.get("hashtags") ?? "")
        .split(/[\n,]/)
        .map((entry) => entry.trim())
        .filter(Boolean),
      disclaimer: data.get("disclaimer"),
    },
    endCard: {
      title: data.get("endCardTitle"),
      tagline: data.get("endCardTagline"),
      label: data.get("endCardLabel"),
      cta: data.get("endCardCta"),
      background: data.get("endCardBackground"),
      duration: Number(data.get("endCardDuration")),
    },
    typography: {
      headlineSize: Number(data.get("headlineSize")),
      eyebrowSize: Number(data.get("eyebrowSize")),
      maxHeadlineLines: Number(data.get("maxHeadlineLines")),
      scrimOpacity: Number(data.get("scrimOpacity")),
      verticalAnchor: data.get("verticalAnchor"),
    },
    scenes,
  };

  const button = form.querySelector("#brand-submit");
  button.disabled = true;
  button.textContent = "Saving…";

  try {
    const result = await api(`/api/brands/${encodeURIComponent(state.brandId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    const index = state.brands.findIndex((brand) => brand.id === state.brandId);
    if (index >= 0) state.brands[index] = result.brand;
    toast("Brand profile saved.");
    renderBrands();
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "form", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Save brand";
  }
}

async function submitPublication(form) {
  clearFormErrors(form);
  const data = new FormData(form);
  const payload = {
    campaignId: data.get("campaignId"),
    platform: data.get("platform"),
    title: String(data.get("title") ?? "").trim(),
  };

  if (!payload.campaignId) {
    showFormErrors(form, [{ field: "campaignId", message: "Choose a campaign first." }]);
    return;
  }

  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  button.textContent = "Preparing…";

  try {
    const result = await api("/api/publishing", { method: "POST", body: JSON.stringify(payload) });
    toast(`Plan ${result.publication.id} created locally. Nothing was uploaded.`);
    await loadPublishing();
    renderPublishing();
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "form", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Create plan";
  }
}

async function submitAnalytics(form) {
  clearFormErrors(form);
  const data = new FormData(form);
  const csv = String(data.get("csv") ?? "");

  if (!csv.trim()) {
    showFormErrors(form, [{ field: "csv", message: "Paste at least one CSV data row." }]);
    return;
  }

  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  button.textContent = "Importing…";

  try {
    const result = await api("/api/analytics", {
      method: "POST",
      body: JSON.stringify({
        csv,
        importedBy: String(data.get("importedBy") ?? "").trim() || "operator",
        label: String(data.get("label") ?? "").trim() || null,
      }),
    });
    toast(`Imported ${result.accepted} measured row(s); ${result.duplicates.length} duplicate(s), ${result.rejected.length} rejected.`);
    await loadAnalytics();
    renderAnalytics();
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "csv", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Import measured rows";
  }
}

async function submitBrandCreate(form) {
  clearFormErrors(form);
  const data = new FormData(form);
  const payload = {
    id: String(data.get("id") ?? "").trim(),
    name: String(data.get("name") ?? "").trim(),
    description: String(data.get("description") ?? "").trim(),
    defaultCategory: data.get("defaultCategory"),
    defaultPlatform: data.get("defaultPlatform"),
    tagline: String(data.get("tagline") ?? "").trim(),
    cta: String(data.get("cta") ?? "").trim(),
  };

  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  button.textContent = "Creating…";

  try {
    const result = await api("/api/brands", { method: "POST", body: JSON.stringify(payload) });
    state.brands.push(result.brand);
    state.brandId = result.brand.id;
    toast(`Brand ${result.brand.name} created. It is independent from every other brand.`);
    renderBrands();
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "form", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Create brand";
  }
}

async function submitReview(form) {
  clearFormErrors(form);
  if (!state.detail) return;

  const data = new FormData(form);
  const checklist = {
    rightsAndLicensing: data.get("rightsAndLicensing") === "on",
    brandAndClaims: data.get("brandAndClaims") === "on",
    technicalQuality: data.get("technicalQuality") === "on",
    creativeQuality: data.get("creativeQuality") === "on",
    provenanceReviewed: data.get("provenanceReviewed") === "on",
  };

  const payload = {
    reviewer: data.get("reviewer"),
    decision: data.get("decision"),
    notes: data.get("notes"),
    checklist,
  };

  const button = form.querySelector("#review-submit");
  button.disabled = true;
  button.textContent = "Recording…";

  try {
    const result = await api(`/api/campaigns/${encodeURIComponent(state.detail.summary.campaignId)}/review`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    state.detail = { ...state.detail, review: result.review, gates: state.detail.gates };
    toast("Review recorded. Publishing remains disabled.");
    renderDetail();
  } catch (error) {
    if (error.fields?.length) showFormErrors(form, error.fields);
    else showFormErrors(form, [{ field: "form", message: error.message }]);
  } finally {
    button.disabled = false;
    button.textContent = "Record review";
  }
}

/* ---------- In-view events ---------- */

view.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === "campaign-form") void submitCampaign(form);
  else if (form.id === "brand-form") void submitBrand(form);
  else if (form.id === "brand-create-form") void submitBrandCreate(form);
  else if (form.id === "publication-form") void submitPublication(form);
  else if (form.id === "analytics-form") void submitAnalytics(form);
  else if (form.id === "review-form") void submitReview(form);
});

let filterTimer = null;

view.addEventListener("input", (event) => {
  const target = event.target;
  if (target.id === "campaign-search") {
    state.filters.q = target.value;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(async () => {
      try {
        await loadCampaigns();
        renderCampaignRows();
      } catch (error) {
        toast(error.message, "bad");
      }
    }, 220);
  }
});

view.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.id === "campaign-status") {
    state.filters.status = target.value;
    try {
      await loadCampaigns();
      renderCampaignRows();
    } catch (error) {
      toast(error.message, "bad");
    }
  }
  if (target.id === "campaign-platform") {
    state.filters.platform = target.value;
    try {
      await loadCampaigns();
      renderCampaignRows();
    } catch (error) {
      toast(error.message, "bad");
    }
  }
  if (target.id === "campaign-brand") {
    state.filters.brandId = target.value;
    try {
      await loadCampaigns();
      renderCampaignRows();
    } catch (error) {
      toast(error.message, "bad");
    }
  }
});

view.addEventListener("toggle", (event) => {
  const details = event.target;
  if (details?.dataset?.logId) {
    if (details.open) state.openLogs.add(details.dataset.logId);
    else state.openLogs.delete(details.dataset.logId);
  }
}, true);

view.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const target = event.target;
  if (!target.matches("tr[data-action][tabindex], article[data-action][tabindex]")) return;
  event.preventDefault();
  target.click();
});

view.addEventListener("click", async (event) => {
  const trigger = event.target.closest("[data-action]");
  if (!trigger) return;
  const { action } = trigger.dataset;
  const id = trigger.dataset.id;

  try {
    if (action === "retry-route") {
      await renderRoute();
      return;
    }
    if (action === "go-campaigns") return navigate("campaigns");
    if (action === "go-queue") return navigate("queue");
    if (action === "go-create") return navigate("create");
    if (action === "open-campaign") return navigate("campaign", id);
    if (action === "open-job") return navigate("queue");
    if (action === "open-operations") return navigate("operations");
    if (action === "open-intelligence") return navigate("intelligence");

    if (action === "int-brand") {
      state.intelBrandId = id;
      renderIntelligence();
      return;
    }

    if (action === "int-refresh" || action === "int-sync") {
      if (action === "int-sync") await api("/api/intelligence/runs/sync", { method: "POST" });
      await loadIntelligence();
      renderIntelligence();
      toast(action === "int-sync" ? "Production evidence synced." : "Intelligence refreshed.");
      return;
    }

    if (action === "int-save-controls") {
      const form = trigger.closest("form");
      const data = new FormData(form);
      const result = await api("/api/intelligence/controls", {
        method: "PUT",
        body: JSON.stringify({
          researchAutomation: data.get("researchAutomation") === "on",
          proposalGeneration: data.get("proposalGeneration") === "on",
          productionAutomation: data.get("productionAutomation") === "on",
          maxCampaignsPerDay: Number(data.get("maxCampaignsPerDay")),
          maxProductionRetries: Number(data.get("maxProductionRetries")),
          maxResourceUnits: Number(data.get("maxResourceUnits")),
          updatedBy: "dashboard operator",
        }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(`Controls saved. ${result.controls.paused ? "Automation stays paused." : "Publishing stays closed."}`);
      return;
    }

    if (action === "int-toggle-pause") {
      const paused = !(state.intelligence?.controls?.paused === true);
      await api("/api/intelligence/controls", {
        method: "PUT",
        body: JSON.stringify({ paused, updatedBy: "dashboard operator" }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(paused ? "Automation paused. Running work still reports its outcome." : "Automation resumed within the saved limits.");
      return;
    }

    if (action === "int-research" || action === "int-research-offline") {
      const brandId = state.intelBrandId;
      const result = await api(`/api/intelligence/brands/${encodeURIComponent(brandId)}/research`, {
        method: "POST",
        body: JSON.stringify({ offline: action === "int-research-offline" }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(
        `${result.research.opportunities.length} opportunity(ies) recorded · research ${result.research.status}.`,
        result.research.status === "unavailable" ? "warn" : "ok",
      );
      return;
    }

    if (action === "int-propose") {
      const result = await api(`/api/intelligence/brands/${encodeURIComponent(state.intelBrandId)}/proposals`, {
        method: "POST",
        body: JSON.stringify({ max: 3 }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(
        result.proposals.length
          ? `${result.proposals.length} proposal(s) created. ${result.skipped?.length ?? 0} held back.`
          : result.reason ?? "No novel proposal was available.",
        result.proposals.length ? "ok" : "warn",
      );
      return;
    }

    if (action === "int-run") {
      if (!window.confirm("Start a real production run for this proposal? It stops at human review and cannot publish.")) return;
      const result = await api("/api/intelligence/runs", {
        method: "POST",
        body: JSON.stringify({ brandId: state.intelBrandId, proposalId: id }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(`Queued ${result.run.campaignId}. Publishing stays closed.`);
      return;
    }

    if (action === "int-retry") {
      const result = await api(`/api/intelligence/runs/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        body: JSON.stringify({ brandId: state.intelBrandId }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(`Retry ${result.run.attempts} queued. Campaign history was kept.`);
      return;
    }

    if (action === "int-decision") {
      const decision = trigger.dataset.decision;
      const note = window.prompt("Review note (optional):", "") ?? "";
      const result = await api(`/api/intelligence/runs/${encodeURIComponent(id)}/decision`, {
        method: "POST",
        body: JSON.stringify({ brandId: state.intelBrandId, decision, note }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(result.note ?? "Review decision recorded. Publishing stays closed.");
      return;
    }

    if (action === "int-accept-rec" || action === "int-reject-rec") {
      const verb = action === "int-accept-rec" ? "accept" : "reject";
      const note = window.prompt(`Note for this ${verb}ed recommendation (optional):`, "") ?? "";
      await api(`/api/intelligence/recommendations/${encodeURIComponent(id)}/${verb}`, {
        method: "POST",
        body: JSON.stringify({ brandId: state.intelBrandId, note }),
      });
      await loadIntelligence();
      renderIntelligence();
      toast(`Recommendation ${verb}ed. ${verb === "accept" ? "Outcome evidence is still pending measured analytics." : ""}`);
      return;
    }

    if (action === "int-outcome") {
      try {
        await api(`/api/intelligence/experiments/${encodeURIComponent(id)}/outcome`, {
          method: "POST",
          body: JSON.stringify({ brandId: state.intelBrandId }),
        });
        await loadIntelligence();
        renderIntelligence();
        toast("Measured outcome recorded.");
      } catch (error) {
        toast(error.message, "warn");
      }
      return;
    }

    if (action === "pub-approve") {
      const reviewer = window.prompt("Named human reviewer for this publication:");
      if (reviewer == null) return;
      if (reviewer.trim().length < 2) {
        toast("A reviewer name of at least 2 characters is required.", "warn");
        return;
      }
      if (!window.confirm(`Record approval by ${reviewer.trim()} for this platform publication? This does not publish anything.`)) return;
      const result = await api(`/api/publishing/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        body: JSON.stringify({ reviewer: reviewer.trim(), confirmed: true, notes: "Approved from the publishing queue." }),
      });
      await loadPublishing();
      renderPublishing();
      toast(
        result.validation?.ok
          ? "Approval recorded and platform validation passed. Publishing stays closed."
          : "Approval recorded. Validation still reports blockers; publishing stays closed.",
        result.validation?.ok ? "ok" : "warn",
      );
      return;
    }

    if (action === "pub-validate") {
      const result = await api(`/api/publishing/${encodeURIComponent(id)}/validate`, { method: "POST" });
      await loadPublishing();
      renderPublishing();
      toast(
        result.validation?.ok
          ? "Platform validation passed. The live gate is still closed."
          : `Validation found ${result.validation?.blockers?.length ?? 0} blocker(s).`,
        result.validation?.ok ? "ok" : "warn",
      );
      return;
    }

    if (action === "pub-media") {
      const result = await api(`/api/publishing/${encodeURIComponent(id)}/media-link`, { method: "POST" });
      window.open(result.localUrl, "_blank", "noopener");
      toast(
        result.publicUrl
          ? "Signed preview created. The public host is external and not provisioned here."
          : "Signed local preview opened. It expires in 15 minutes; no public host is configured.",
        "warn",
      );
      return;
    }

    if (action === "conn-start") {
      const platform = trigger.dataset.platform;
      const result = await api(`/api/connections/${encodeURIComponent(platform)}/start`, { method: "POST" });
      window.open(result.authorizeUrl, "_blank", "noopener");
      toast(`Opened ${platformLabel(platform)} authorization. The account is connected only after the provider callback succeeds.`);
      return;
    }

    if (action === "conn-disconnect") {
      const platform = trigger.dataset.platform;
      if (!window.confirm(`Disconnect ${platformLabel(platform)}? The local token will be deleted.`)) return;
      const result = await api(`/api/connections/${encodeURIComponent(platform)}/disconnect`, { method: "POST" });
      await loadConnections();
      renderPublishing();
      toast(result.warning ?? `${platformLabel(platform)} disconnected.`, result.warning ? "warn" : "ok");
      return;
    }

    if (action === "pub-attempt") {
      try {
        await api(`/api/publishing/${encodeURIComponent(id)}/publish`, { method: "POST" });
        toast("Unexpected: a publish attempt should be refused.", "bad");
      } catch (error) {
        toast(error.message, "warn");
      }
      await loadPublishing();
      renderPublishing();
      return;
    }

    if (action === "pub-retry") {
      await api(`/api/publishing/${encodeURIComponent(id)}/retry`, { method: "POST" });
      await loadPublishing();
      renderPublishing();
      toast("Local publication plan reset to draft. No upload was attempted.");
      return;
    }

    if (action === "pub-remove") {
      if (!window.confirm("Remove this local publication plan? Published records are kept and cannot be removed.")) return;
      await api(`/api/publishing/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadPublishing();
      renderPublishing();
      toast("Publication plan removed.");
      return;
    }

    if (action === "refresh-jobs") {
      await loadJobs();
      renderQueue();
      return;
    }

    if (action === "pause-queue" || action === "resume-queue") {
      const verb = action === "pause-queue" ? "pause" : "resume";
      await api(`/api/queue/${verb}`, { method: "POST", body: JSON.stringify({ by: "dashboard operator" }) });
      await loadJobs();
      renderQueue();
      toast(verb === "pause" ? "Queue paused. No new job will start." : "Queue resumed.");
      return;
    }

    if (action === "copy-path") {
      await navigator.clipboard.writeText(trigger.dataset.path ?? "");
      toast("Package path copied.");
      return;
    }

    if (action === "copy-caption") {
      const platform = trigger.dataset.platform;
      const caption = state.detail?.platformCopy?.platforms?.[platform]?.caption ?? "";
      await navigator.clipboard.writeText(caption);
      toast(`${platformLabel(platform)} caption copied.`);
      return;
    }

    if (action === "detail-tab") {
      state.detailTab = trigger.dataset.tab;
      renderDetailTab();
      return;
    }

    if (action === "cancel-job") {
      if (!window.confirm("Cancel this production job? Staging will be removed and the lock released.")) return;
      await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      await loadJobs();
      renderQueue();
      toast("Cancellation requested.");
      return;
    }

    if (action === "retry-job") {
      await api(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: "POST" });
      await loadJobs();
      navigate("queue");
      toast("Job requeued from the saved brief.");
      return;
    }

    if (action === "dismiss-job") {
      await api(`/api/jobs/${encodeURIComponent(id)}/dismiss`, { method: "POST" });
      await loadJobs();
      renderQueue();
      toast("Job record dismissed.");
      return;
    }

    if (action === "refresh-operations") {
      await Promise.all([loadJobs(), loadOperations()]);
      renderOperations();
      return;
    }

    if (action === "backup-create") {
      const result = await api("/api/backups", {
        method: "POST",
        body: JSON.stringify({ label: "operator backup" }),
      });
      await loadOperations();
      renderOperations();
      toast(`Backup ${result.backup.name} created and checksummed.`);
      return;
    }

    if (action === "backup-validate") {
      const name = trigger.dataset.name;
      const result = await api(`/api/backups/${encodeURIComponent(name)}/validate`, { method: "POST" });
      toast(result.valid ? "Backup manifest and checksums are valid." : `Backup is not valid: ${result.errors.join(" ")}`, result.valid ? "ok" : "bad");
      return;
    }

    if (action === "backup-restore") {
      const name = trigger.dataset.name;
      const typed = window.prompt(
        `Restore ${name}?\n\nType the exact backup name to continue. A pre-restore safety backup will be created first. Campaign videos are not changed.`,
      );
      if (typed == null) return;
      if (typed !== name) {
        toast("Restore cancelled: the backup name did not match.", "warn");
        return;
      }
      const result = await api(`/api/backups/${encodeURIComponent(name)}/restore`, {
        method: "POST",
        body: JSON.stringify({ confirm: typed }),
      });
      await Promise.all([loadJobs(), loadOperations(), checkHealth()]);
      renderOperations();
      toast(`Restore complete. Safety backup: ${result.preRestoreBackup}`);
      return;
    }

    if (action === "recovery-terminate") {
      if (!window.confirm("Terminate the recorded orphan process tree? Verify first that the PID has not been reused.")) return;
      const result = await api(`/api/jobs/${encodeURIComponent(id)}/recovery`, {
        method: "POST",
        body: JSON.stringify({ action: "terminate_process" }),
      });
      await Promise.all([loadJobs(), loadOperations(), checkHealth()]);
      renderOperations();
      toast(result.message ?? "Termination requested.");
      return;
    }

    if (action === "recovery-ack") {
      const note = window.prompt("Record what you inspected before acknowledging this interruption.", "Inspected partial output and process state.");
      if (note == null) return;
      await api(`/api/jobs/${encodeURIComponent(id)}/recovery`, {
        method: "POST",
        body: JSON.stringify({ action: "acknowledge", note }),
      });
      await Promise.all([loadJobs(), loadOperations(), checkHealth()]);
      renderOperations();
      toast("Recovery record acknowledged.");
      return;
    }

    if (action === "select-brand") {
      state.brandId = id;
      renderBrands();
      return;
    }

    if (action === "add-scene") {
      const rows = document.getElementById("scene-rows");
      if (!rows) return;
      const index = rows.querySelectorAll(".scene-row").length;
      if (index >= 8) {
        toast("At most 8 scenes are supported.", "warn");
        return;
      }
      rows.insertAdjacentHTML("beforeend", sceneRow({ duration: 3, eyebrow: "", headline: "" }, index));
      return;
    }

    if (action === "remove-scene") {
      const rows = document.getElementById("scene-rows");
      if (!rows) return;
      if (rows.querySelectorAll(".scene-row").length <= 1) {
        toast("At least one scene is required.", "warn");
        return;
      }
      trigger.closest(".scene-row")?.remove();
      return;
    }
  } catch (error) {
    toast(error.message, "bad");
  }
});

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => navigate(item.dataset.nav));
});

refreshButton.addEventListener("click", async () => {
  refreshButton.disabled = true;
  await checkHealth();
  await renderRoute();
  refreshButton.disabled = false;
});

window.addEventListener("hashchange", () => void renderRoute());

/* ---------- Polling ---------- */

setInterval(async () => {
  if (document.hidden) return;
  try {
    const jobs = await loadJobs();
    state.pollTick += 1;

    if (state.view === "queue") {
      const signature = JSON.stringify(
        jobs.map((job) => [job.id, job.status, job.progress, job.stageLabel, job.logs?.length ?? 0, job.error]),
      );
      if (signature !== state.queueSignature) renderQueue();
    }

    if (state.view === "overview" && state.pollTick % 3 === 0) {
      const overview = await api("/api/overview");
      state.overview = overview;
      renderOverview(overview, jobs);
    }

    if (state.view === "operations" && state.pollTick % 3 === 0) {
      await loadOperations();
      renderOperations();
    }

    if (state.view === "intelligence" && state.pollTick % 3 === 0) {
      await api("/api/intelligence/runs/sync", { method: "POST" }).catch(() => {});
      await loadIntelligence();
      renderIntelligence();
    }
  } catch {
    healthNode.className = "health bad";
    healthNode.textContent = "Engine unreachable";
  }
}, 4000);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void checkHealth();
});

document.querySelector(".skip-link")?.addEventListener("click", (event) => {
  event.preventDefault();
  view.focus();
});

/* ---------- Boot ---------- */

async function showAuthState() {
  const button = document.getElementById("signout");
  if (!button) return;
  try {
    const session = await api("/api/auth/session");
    if (!session.authEnabled) return;
    button.hidden = false;
    if (session.username) button.textContent = `Sign out (${session.username})`;
    button.addEventListener("click", async () => {
      button.disabled = true;
      await api("/api/auth/logout", { method: "POST" })
        .catch(() => {})
        .finally(() => window.location.assign("/login"));
    });
  } catch {
    // The session check is advisory; the API still enforces authentication.
  }
}

void (async () => {
  const params = new URLSearchParams(window.location.search);
  const connection = params.get("connection");

  await showAuthState();
  const connectionStatus = params.get("connectionStatus");

  await checkHealth();
  await loadJobs().catch(() => {});

  if (connection) {
    toast(
      connectionStatus === "connected"
        ? `${platformLabel(connection)} connected and account verified. Publishing stays closed.`
        : `${platformLabel(connection)} connection failed: ${params.get("reason") ?? "unknown reason"}`,
      connectionStatus === "connected" ? "ok" : "bad",
    );
    window.history.replaceState(null, "", `${window.location.pathname}#publishing`);
    await navigate("publishing");
    return;
  }

  await renderRoute();
})();
