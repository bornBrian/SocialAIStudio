import path from "node:path";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

import { validateBrief, CampaignInputError } from "../../../services/orchestrator/src/brief.mjs";
import { validateReview } from "./reviews.mjs";
import { importTemplateCsv, METRIC_DEFINITIONS } from "../../../services/publisher/src/analytics.mjs";

const BODY_LIMIT = 1_000_000;

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

export function contentTypeFor(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

export function sendText(res, status, body, type = "text/csv; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function methodNotAllowed(res, allowed) {
  sendJson(res, 405, { error: `Method not allowed. Allowed: ${allowed.join(", ")}` }, { Allow: allowed.join(", ") });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      const error = new Error("Request body is too large (limit 1 MB).");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};

  const text = Buffer.concat(chunks).toString("utf8");

  try {
    return JSON.parse(text);
  } catch {
    const error = new Error("Request body is not valid JSON.");
    error.status = 400;
    throw error;
  }
}

function asBoolean(value) {
  return value === true || value === "true" || value === "on" || value === 1;
}

function integerInRange(value, { min, max, field }) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return { error: { field, message: `${field} must be an integer between ${min} and ${max}` } };
  }
  return { value: parsed };
}

function overviewFrom(campaigns, jobs, reviews, extra = {}) {
  const total = campaigns.length;
  const quality = campaigns.filter((campaign) => Number.isFinite(campaign.qualityOverall));
  const averageQuality = quality.length
    ? Math.round((quality.reduce((sum, campaign) => sum + campaign.qualityOverall, 0) / quality.length) * 10) / 10
    : null;
  const approvedReviews = Object.values(reviews).filter((review) => review?.decision === "approved").length;
  const platformCounts = {};
  const formatCounts = {};
  const statusCounts = {};
  let totalDuration = 0;

  for (const campaign of campaigns) {
    for (const platform of campaign.platforms ?? []) {
      platformCounts[platform] = (platformCounts[platform] ?? 0) + 1;
    }
    const format = campaign.format ?? "unspecified";
    formatCounts[format] = (formatCounts[format] ?? 0) + 1;
    statusCounts[campaign.status] = (statusCounts[campaign.status] ?? 0) + 1;
    if (Number.isFinite(campaign.durationSeconds)) totalDuration += campaign.durationSeconds;
  }

  const pendingReview = campaigns.filter(
    (campaign) => campaign.status === "approval_required" && reviews[campaign.campaignId]?.decision !== "approved",
  ).length;

  const brandCounts = {};
  for (const campaign of campaigns) {
    const brand = campaign.brandId ?? "unassigned";
    brandCounts[brand] = (brandCounts[brand] ?? 0) + 1;
  }

  return {
    totals: {
      campaigns: total,
      brands: Object.keys(brandCounts).length,
      publicationPlans: extra.publications?.length ?? 0,
      publicationsBlocked: (extra.publications ?? []).filter((entry) => entry.status === "blocked").length,
      publicationsReady: (extra.publications ?? []).filter((entry) => entry.status === "ready").length,
      analyticsRecords: extra.analytics?.recordCount ?? 0,
      withQualityReports: quality.length,
      averageQuality,
      strong: quality.filter((campaign) => campaign.qualityOverall >= 85).length,
      watch: quality.filter((campaign) => campaign.qualityOverall < 70).length,
      pendingReview,
      approvedReviews,
      renderedDurationSeconds: Math.round(totalDuration * 10) / 10,
      activeJobs: jobs.filter((job) => ["starting", "running", "cancelling"].includes(job.status)).length,
      queuedJobs: jobs.filter((job) => job.status === "queued").length,
      failedJobs: jobs.filter((job) => job.status === "failed").length,
      interruptedJobs: jobs.filter((job) => job.status === "interrupted").length,
      recoveryRequired: jobs.filter((job) => job.recovery?.required).length,
    },
    platformCounts,
    brandCounts,
    formatCounts,
    statusCounts,
    qualityBuckets: {
      strong: quality.filter((campaign) => campaign.qualityOverall >= 85).length,
      solid: quality.filter((campaign) => campaign.qualityOverall >= 70 && campaign.qualityOverall < 85).length,
      watch: quality.filter((campaign) => campaign.qualityOverall < 70).length,
    },
    recent: campaigns.slice(0, 6),
    publishingEnabled: false,
    schedulingEnabled: false,
    note: "Counts are derived from campaign packages on disk. No platform analytics are queried and nothing is pre-seeded.",
  };
}

export function createApi({
  projectRoot,
  outRoot,
  brandStore,
  campaignStore,
  reviewStore,
  queue,
  backupStore,
  diagnostics,
  publishing,
  analytics,
  connections,
  intelligence,
}) {
  async function jobWithCampaign(job) {
    if (!job) return job;
    let campaignSummary = null;
    if (job.status === "succeeded" || job.recovery?.packagePresent || job.summary) {
      const detail = await campaignStore.get(job.campaignId).catch(() => null);
      campaignSummary = detail?.summary ?? job.summary ?? null;
    }
    return { ...job, campaign: campaignSummary };
  }

  async function handleStream(req, res, campaignId, relativePath, download) {
    const absolute = await campaignStore.artifactPath(campaignId, relativePath);
    if (!absolute) return sendJson(res, 404, { error: "Campaign or artifact was not found." });

    let info;
    try {
      info = await stat(absolute);
    } catch {
      return sendJson(res, 404, { error: "Artifact was not found." });
    }

    if (!info.isFile()) return sendJson(res, 404, { error: "Artifact is not a file." });

    const type = contentTypeFor(absolute);
    const baseHeaders = {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${path.basename(absolute).replace(/"/g, "")}"`,
    };
    const range = req.headers.range;

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${info.size}` });
        return res.end();
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : info.size - 1;

      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= info.size) {
        res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${info.size}` });
        return res.end();
      }

      const boundedEnd = Math.min(end, info.size - 1);
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${boundedEnd}/${info.size}`,
        "Content-Length": boundedEnd - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(absolute, { start, end: boundedEnd }).pipe(res);
      return undefined;
    }

    res.writeHead(200, { ...baseHeaders, "Content-Length": info.size });
    if (req.method === "HEAD") return res.end();
    createReadStream(absolute).pipe(res);
    return undefined;
  }

  async function handleMediaPreview(req, res, token) {
    if (!connections) return sendJson(res, 503, { error: "Media delivery is not available." });
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(res, ["GET", "HEAD"]);

    const resolved = await connections.resolveMedia(token);
    if (resolved.error) return sendJson(res, resolved.status ?? 404, { error: resolved.error, code: resolved.code ?? null });

    const info = await stat(resolved.file).catch(() => null);
    if (!info?.isFile()) return sendJson(res, 404, { error: "The delivered file is missing." });

    const headers = {
      "Content-Type": resolved.contentType ?? "video/mp4",
      "Content-Length": info.size,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Content-Disposition": `inline; filename="${path.basename(resolved.file)}"`,
      "X-Content-SHA256": resolved.sha256,
    };

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${info.size}` });
        return res.end();
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : info.size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= info.size) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${info.size}` });
        return res.end();
      }
      const boundedEnd = Math.min(end, info.size - 1);
      res.writeHead(206, {
        ...headers,
        "Content-Range": `bytes ${start}-${boundedEnd}/${info.size}`,
        "Content-Length": boundedEnd - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(resolved.file, { start, end: boundedEnd }).pipe(res);
      return undefined;
    }

    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    createReadStream(resolved.file).pipe(res);
    return undefined;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://dashboard.local");
    const segments = url.pathname.split("/").filter(Boolean);
    const isOAuth = segments[0] === "oauth";

    if (!isOAuth && segments[0] !== "api") return false;

    try {
      if (isOAuth) {
        if (segments.length !== 3 || segments[2] !== "callback") {
          return sendJson(res, 404, { error: "OAuth route was not found." });
        }
        if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
        if (!connections) return sendJson(res, 503, { error: "Connections are not available." });

        const platform = segments[1];
        const result = await connections.callback(platform, Object.fromEntries(url.searchParams));
        const target = new URL("/", "http://dashboard.local");
        target.searchParams.set("connection", platform);
        target.searchParams.set("connectionStatus", result.ok ? "connected" : "failed");
        if (result.error) target.searchParams.set("reason", String(result.error).slice(0, 240));
        res.writeHead(303, { Location: `${target.pathname}?${target.searchParams}`, "Cache-Control": "no-store" });
        return res.end();
      }

      if (segments.length === 2 && segments[1] === "health") {
        if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
        const measured = diagnostics ? await diagnostics.collect() : null;
        return sendJson(res, 200, {
          ok: true,
          status: measured?.service?.status ?? "ok",
          service: "social-ai-studio-dashboard",
          instanceId: measured?.service?.instanceId ?? null,
          recoveryRequired: measured?.queue?.recoveryRequired ?? 0,
          activeJob: measured?.queue?.active ?? null,
          now: new Date().toISOString(),
          publishingEnabled: false,
          schedulingEnabled: false,
          platformCalls: false,
        });
      }

      if (segments.length === 2 && segments[1] === "diagnostics") {
        if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
        if (!diagnostics) return sendJson(res, 503, { error: "Diagnostics are not available." });
        return sendJson(res, 200, await diagnostics.collect());
      }

      if (segments[1] === "backups") {
        if (segments.length === 2) {
          if (req.method === "GET") return sendJson(res, 200, { backups: await backupStore.list() });
          if (req.method === "POST") {
            const body = await readBody(req);
            const maxMediaBytes = Number(body?.maxMediaBytes);
            const backup = await backupStore.create({
              label: body?.label,
              includeMedia: body?.includeMedia === true,
              ...(Number.isFinite(maxMediaBytes) && maxMediaBytes > 0 ? { maxMediaBytes } : {}),
            });
            return sendJson(res, 201, { backup });
          }
          return methodNotAllowed(res, ["GET", "POST"]);
        }

        const name = decodeURIComponent(segments[2]);

        if (segments.length === 4 && segments[3] === "validate") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          return sendJson(res, 200, await backupStore.validate(name));
        }

        if (segments.length === 4 && segments[3] === "restore") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          if (!queue.beginMaintenance()) {
            return sendJson(res, 409, {
              error: "Restore is allowed only when no job is queued or running. Finish or cancel the queue first.",
            });
          }
          try {
            const restored = await backupStore.restore({
              name,
              confirm: body?.confirm,
              force: body?.force === true,
            });
            await queue.reloadFromDisk({ resume: false });
            await reviewStore.reload();
            return sendJson(res, 200, {
              ...restored,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          } finally {
            queue.endMaintenance();
          }
        }

        return methodNotAllowed(res, ["POST"]);
      }

      if (segments.length === 2 && segments[1] === "overview") {
        if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
        const [{ campaigns }, jobs, reviews, publications, analyticsSummary] = await Promise.all([
          campaignStore.list(),
          queue.list(),
          reviewStore.list(),
          publishing ? publishing.list() : [],
          analytics ? analytics.summary() : null,
        ]);
        return sendJson(
          res,
          200,
          overviewFrom(campaigns, jobs, reviews, { publications, analytics: analyticsSummary }),
        );
      }

      if (segments[1] === "queue") {
        if (segments.length === 2) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          return sendJson(res, 200, {
            control: queue.controlState(),
            publishingEnabled: false,
            schedulingEnabled: false,
            note: "Pausing stops new jobs from starting. A running campaign is not terminated.",
          });
        }
        if (segments.length === 3 && (segments[2] === "pause" || segments[2] === "resume")) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const by = String(body?.by ?? "operator").slice(0, 80);
          const result =
            segments[2] === "pause" ? await queue.pause({ by }) : await queue.resume({ by });
          return sendJson(res, result.status, {
            control: result.control,
            publishingEnabled: false,
            schedulingEnabled: false,
          });
        }
        return sendJson(res, 404, { error: "Queue route was not found." });
      }

      if (segments[1] === "brands") {
        if (segments.length === 2) {
          if (req.method === "GET") {
            return sendJson(res, 200, { brands: await brandStore.list() });
          }
          if (req.method === "POST") {
            const body = await readBody(req);
            const result = await brandStore.create(body);
            if (result.error) {
              return sendJson(res, result.status, { error: result.error, fields: result.fields ?? [] });
            }
            return sendJson(res, 201, { brand: result.brand, publishingEditable: false });
          }
          return methodNotAllowed(res, ["GET", "POST"]);
        }

        const brandId = decodeURIComponent(segments[2]);

        if (segments.length === 3) {
          if (req.method === "GET") {
            const brand = await brandStore.get(brandId);
            if (!brand) return sendJson(res, 404, { error: `Brand "${brandId}" was not found.` });
            return sendJson(res, 200, { brand, editable: true, publishingEditable: false });
          }

          if (req.method === "PUT") {
            const body = await readBody(req);
            const result = await brandStore.update(brandId, body);
            if (result.error) {
              return sendJson(res, result.status, { error: result.error, fields: result.fields ?? [] });
            }
            return sendJson(res, 200, { brand: result.brand, publishingEditable: false });
          }

          return methodNotAllowed(res, ["GET", "PUT"]);
        }
      }

      if (segments[1] === "media" && segments[2] === "preview" && segments.length === 4) {
        return handleMediaPreview(req, res, decodeURIComponent(segments[3]));
      }

      if (segments[1] === "connections") {
        if (!connections) return sendJson(res, 503, { error: "Connections are not available." });

        if (segments.length === 2) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          return sendJson(res, 200, await connections.statuses());
        }

        const platform = String(segments[2] ?? "").toLowerCase();

        if (segments.length === 3) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          const status = await connections.status(platform);
          if (status.error) return sendJson(res, status.status ?? 400, status);
          return sendJson(res, 200, status);
        }

        const action = segments[3];

        if (action === "start" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await connections.start(platform);
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 200, result);
        }

        if (action === "disconnect" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await connections.disconnect(platform);
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 200, result);
        }

        if (action === "analytics" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await connections.officialAnalytics(platform, await readBody(req));
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, result.status ?? 200, result);
        }

        return sendJson(res, 404, { error: "Connection route was not found." });
      }

      if (segments[1] === "publishing") {
        if (!publishing) return sendJson(res, 503, { error: "Publishing service is not available." });

        if (segments.length === 2) {
          if (req.method === "GET") {
            const [readiness, publications] = await Promise.all([
              publishing.readiness(),
              publishing.list({
                brandId: url.searchParams.get("brandId") || undefined,
                platform: url.searchParams.get("platform") || undefined,
                campaignId: url.searchParams.get("campaignId") || undefined,
              }),
            ]);
            return sendJson(res, 200, {
              publications,
              readiness,
              publishingEnabled: readiness.livePublishingEnabled,
              schedulingEnabled: readiness.schedulingEnabled,
            });
          }

          if (req.method === "POST") {
            const body = await readBody(req);
            const result = await publishing.createFromCampaign({
              campaignId: String(body.campaignId ?? "").trim(),
              platform: String(body.platform ?? "").trim(),
              title: body.title,
            });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, 201, {
              publication: result.publication,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          return methodNotAllowed(res, ["GET", "POST"]);
        }

        const action = segments[2];

        if (action === "readiness" && segments.length === 3) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          return sendJson(res, 200, await publishing.readiness());
        }

        if (action === "preview" && segments.length === 3) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const result = await publishing.preview(
            String(body.campaignId ?? "").trim(),
            String(body.platform ?? "").trim(),
          );
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 200, { ...result, publishingEnabled: false, schedulingEnabled: false });
        }

        const publicationId = decodeURIComponent(action);

        if (segments.length === 3) {
          if (req.method === "GET") {
            const publication = await publishing.get(publicationId);
            if (!publication) return sendJson(res, 404, { error: "Publication was not found." });
            return sendJson(res, 200, { publication, publishingEnabled: false, schedulingEnabled: false });
          }
          if (req.method === "DELETE") {
            const result = await publishing.remove(publicationId);
            if (result.error) return sendJson(res, 404, { error: result.error });
            return sendJson(res, 200, result);
          }
          return methodNotAllowed(res, ["GET", "DELETE"]);
        }

        const step = segments[3];

        if (step === "approve" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const result = await publishing.approve(publicationId, {
            reviewer: body.reviewer,
            notes: body.notes,
            confirmed: body.confirmed === true || body.confirmed === "true",
          });
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 200, {
            ...result,
            publishingEnabled: false,
            schedulingEnabled: false,
            note: "Publication approval recorded locally. A named review and a passed validation are required; live publishing stays closed.",
          });
        }

        if (step === "validate" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await publishing.validate(publicationId);
          if (result.error) return sendJson(res, result.status ?? 404, result);
          return sendJson(res, 200, { ...result, publishingEnabled: false, schedulingEnabled: false });
        }

        if (step === "publish" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await publishing.requestPublish(publicationId);
          if (result.error) return sendJson(res, result.status ?? 404, result);
          return sendJson(res, result.status ?? 409, {
            ...result,
            error: result.reasons?.join(" ") ?? "Publication was blocked.",
          });
        }

        if (step === "retry" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await publishing.retry(publicationId);
          if (result.error) return sendJson(res, result.status ?? 404, result);
          return sendJson(res, 200, result);
        }

        if (step === "fail" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const result = await publishing.fail(publicationId, body.reason);
          if (result.error) return sendJson(res, result.status ?? 404, result);
          return sendJson(res, 200, result);
        }

        if (step === "media-link" && segments.length === 4) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          if (!connections) return sendJson(res, 503, { error: "Media delivery is not available." });
          const source = await publishing.mediaSource(publicationId);
          if (source.error) return sendJson(res, source.status ?? 404, source);
          const body = await readBody(req);
          const result = await connections.linkMedia({
            file: source.file,
            campaignId: source.campaignId,
            mimeType: source.mimeType,
            label: source.label,
            ttlSeconds: body.ttlSeconds,
          });
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 201, {
            ...result,
            publishingEnabled: false,
            schedulingEnabled: false,
            note: "The link is a short-lived preview. It does not publish or host the file publicly.",
          });
        }

        return sendJson(res, 404, { error: "Publishing route was not found." });
      }

      if (segments[1] === "analytics") {
        if (!analytics) return sendJson(res, 503, { error: "Analytics store is not available." });

        if (segments.length === 3 && segments[2] === "template") {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          return sendText(res, 200, importTemplateCsv());
        }

        if (segments.length === 2) {
          if (req.method === "GET") {
            const filters = {
              brandId: url.searchParams.get("brandId") || undefined,
              campaignId: url.searchParams.get("campaignId") || undefined,
              platform: url.searchParams.get("platform") || undefined,
            };
            const [summary, records, batches] = await Promise.all([
              analytics.summary(filters),
              analytics.records(filters),
              analytics.batches(),
            ]);
            return sendJson(res, 200, {
              summary,
              records: records.slice(0, 300),
              batches,
              metrics: METRIC_DEFINITIONS,
              note: "Performance figures come only from manual imports. No platform analytics API is called in this phase.",
            });
          }

          if (req.method === "POST") {
            const body = await readBody(req);
            const payload = body.csv ?? body.records ?? body.rows ?? null;
            if (!payload) {
              return sendJson(res, 400, { error: "Supply csv text or a records array." });
            }
            const result = await analytics.import(payload, {
              importedBy: body.importedBy ?? "operator",
              label: body.label ?? null,
            });
            if (result.error) return sendJson(res, 400, result);
            return sendJson(res, 201, result);
          }

          return methodNotAllowed(res, ["GET", "POST"]);
        }

        return sendJson(res, 404, { error: "Analytics route was not found." });
      }

      if (segments[1] === "intelligence") {
        if (!intelligence) return sendJson(res, 503, { error: "Intelligence service is not available." });

        if (segments.length === 2) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          return sendJson(res, 200, await intelligence.overview());
        }

        if (segments[2] === "controls") {
          if (segments.length === 3 && req.method === "GET") {
            return sendJson(res, 200, { controls: await intelligence.controls(), publishingEnabled: false });
          }
          if (segments.length === 3 && req.method === "PUT") {
            const body = await readBody(req);
            const result = await intelligence.updateControls(body, { updatedBy: body.updatedBy ?? "operator" });
            if (result.errors?.length) {
              return sendJson(res, 400, { error: "Automation controls are invalid.", fields: result.errors });
            }
            return sendJson(res, 200, {
              controls: result.controls,
              publishingEnabled: false,
              schedulingEnabled: false,
              note: "Controls changed. Human review stays required and publishing stays closed.",
            });
          }
          return methodNotAllowed(res, ["GET", "PUT"]);
        }

        if (segments[2] === "brands" && segments[3]) {
          const brandId = decodeURIComponent(segments[3]);

          if (segments.length === 4) {
            if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
            return sendJson(res, 200, await intelligence.workspace(brandId));
          }

          if (segments.length === 5 && segments[4] === "research") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            const body = await readBody(req);
            const result = await intelligence.research(brandId, {
              offline: asBoolean(body.offline),
            });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, result.status ?? 200, {
              ...result,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          if (segments.length === 5 && segments[4] === "proposals") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            const body = await readBody(req);
            const max = body.max === undefined ? 3 : Number(body.max);
            if (!Number.isInteger(max) || max < 1 || max > 6) {
              return sendJson(res, 400, { error: "max must be an integer between 1 and 6." });
            }
            const result = await intelligence.propose(brandId, { max });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, result.status ?? 200, {
              ...result,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          if (segments.length === 5 && segments[4] === "learning") {
            if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
            return sendJson(res, 200, await intelligence.learning(brandId));
          }

          if (segments.length === 5 && segments[4] === "sync") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            return sendJson(res, 200, await intelligence.sync({ brandId }));
          }
        }

        if (segments[2] === "runs") {
          if (segments.length === 3 && req.method === "POST") {
            const body = await readBody(req);
            const result = await intelligence.startRun({
              brandId: String(body.brandId ?? body.brand ?? "").trim(),
              proposalId: String(body.proposalId ?? "").trim(),
              offline: asBoolean(body.offline),
              concepts: body.concepts,
            });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, result.status ?? 202, {
              ...result,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          const runId = decodeURIComponent(segments[3] ?? "");

          if (segments.length === 4 && segments[3] === "sync") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            return sendJson(res, 200, await intelligence.sync({}));
          }

          if (segments.length === 5 && segments[4] === "sync") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            return sendJson(res, 200, await intelligence.sync({ runId }));
          }

          if (segments.length === 5 && segments[4] === "decision") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            const body = await readBody(req);
            const result = await intelligence.decision({
              runId,
              brandId: body.brandId ? String(body.brandId).trim() : null,
              decision: String(body.decision ?? ""),
              note: body.note,
            });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, 200, {
              ...result,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          if (segments.length === 5 && segments[4] === "retry") {
            if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
            const body = await readBody(req);
            const result = await intelligence.retryRun({
              runId,
              brandId: body.brandId ? String(body.brandId).trim() : null,
            });
            if (result.error) return sendJson(res, result.status ?? 400, result);
            return sendJson(res, result.status ?? 202, {
              ...result,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }
        }

        if (segments[2] === "recommendations" && segments[3] && segments[4]) {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const recommendationId = decodeURIComponent(segments[3]);
          const brandId = String(body.brandId ?? "").trim();
          const result =
            segments[4] === "accept"
              ? await intelligence.acceptRecommendation({ brandId, recommendationId, note: body.note })
              : segments[4] === "reject"
                ? await intelligence.rejectRecommendation({ brandId, recommendationId, note: body.note })
                : null;
          if (!result) return sendJson(res, 404, { error: "Recommendation route was not found." });
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, result.status ?? 200, {
            ...result,
            publishingEnabled: false,
            note: "An experiment is a learning record. It does not publish or schedule anything.",
          });
        }

        if (segments[2] === "experiments" && segments[3] && segments[4] === "outcome") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const result = await intelligence.recordExperimentOutcome({
            brandId: String(body.brandId ?? "").trim(),
            experimentId: decodeURIComponent(segments[3]),
          });
          if (result.error) return sendJson(res, result.status ?? 400, result);
          return sendJson(res, 200, { ...result, publishingEnabled: false });
        }

        return sendJson(res, 404, { error: "Intelligence route was not found." });
      }

      if (segments[1] === "campaigns") {
        if (segments.length === 2) {
          if (req.method === "GET") {
            const { campaigns, scannedAt } = await campaignStore.list();
            const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
            const status = url.searchParams.get("status") ?? "";
            const platform = url.searchParams.get("platform") ?? "";
            const brandId = url.searchParams.get("brandId") ?? "";
            const filtered = campaigns.filter((campaign) => {
              if (brandId && campaign.brandId !== brandId) return false;
              if (status && campaign.status !== status) return false;
              if (platform && !(campaign.platforms ?? []).includes(platform)) return false;
              if (!query) return true;
              return [campaign.campaignId, campaign.topic, campaign.format, campaign.objective, campaign.category]
                .filter(Boolean)
                .some((value) => String(value).toLowerCase().includes(query));
            });
            return sendJson(res, 200, {
              scannedAt,
              total: filtered.length,
              campaigns: filtered,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          if (req.method === "POST") {
            const body = await readBody(req);
            const brandId = String(body.brand ?? body.brandId ?? "").trim();
            const brand = await brandStore.get(brandId);
            const fields = [];

            if (!brand) fields.push({ field: "brand", message: `Unknown brand "${brandId}".` });

            const maxDownloads = body.maxDownloads === undefined || body.maxDownloads === ""
              ? { value: null }
              : integerInRange(body.maxDownloads, { min: 1, max: 10, field: "maxDownloads" });
            const concepts = body.concepts === undefined || body.concepts === ""
              ? { value: 3 }
              : integerInRange(body.concepts, { min: 2, max: 6, field: "concepts" });

            for (const check of [maxDownloads, concepts]) {
              if (check.error) fields.push(check.error);
            }

            if (body.creative === false && body.acquire === true) {
              fields.push({ field: "acquire", message: "Acquisition cannot be combined with a non-creative campaign" });
            }

            if (fields.length > 0) return sendJson(res, 400, { error: "Campaign input is invalid.", fields });

            const platforms = Array.isArray(body.platforms)
              ? body.platforms
              : String(body.platforms ?? "")
                  .split(",")
                  .map((entry) => entry.trim())
                  .filter(Boolean);

            const rawBrief = {
              brand: brandId,
              campaignId: body.campaignId ? String(body.campaignId).trim() : undefined,
              productOrTopic: body.productOrTopic ?? body.topic,
              objective: body.objective,
              audience: body.audience,
              platforms,
              durationDays: body.durationDays ?? 7,
              category: body.category ?? undefined,
              researchQueries: Array.isArray(body.researchQueries)
                ? body.researchQueries
                : typeof body.researchQueries === "string"
                  ? body.researchQueries.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean)
                  : undefined,
              callToAction: body.callToAction ?? undefined,
              creativeDirection: body.creativeFormat
                ? { format: body.creativeFormat, note: "Requested from the Social AI Studio control centre." }
                : undefined,
            };

            let brief;
            try {
              brief = validateBrief(rawBrief, { brand, now: new Date() });
            } catch (error) {
              if (error instanceof CampaignInputError) {
                return sendJson(res, 400, {
                  error: error.message,
                  fields: (error.fields ?? []).map((message) => ({ field: "brief", message })),
                });
              }
              throw error;
            }

            if (await campaignStore.has(brief.campaignId)) {
              return sendJson(res, 409, {
                error: `Campaign package ${brief.campaignId} already exists. Existing packages are never overwritten from the dashboard.`,
                fields: [{ field: "campaignId", message: "Choose a different campaign id." }],
              });
            }

            const result = await queue.enqueue({
              brief,
              campaignId: brief.campaignId,
              options: {
                creative: body.creative !== false,
                offline: asBoolean(body.offline),
                acquire: asBoolean(body.acquire),
                maxDownloads: maxDownloads.value,
                concepts: concepts.value,
              },
            });

            if (result.error) return sendJson(res, result.status, { error: result.error });
            return sendJson(res, 202, {
              campaignId: brief.campaignId,
              brief,
              job: result.job,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          return methodNotAllowed(res, ["GET", "POST"]);
        }

        const campaignId = decodeURIComponent(segments[2]);

        if (segments.length === 3) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          const detail = await campaignStore.get(campaignId);
          if (!detail) return sendJson(res, 404, { error: `Campaign "${campaignId}" was not found.` });

          const [review, jobs] = await Promise.all([reviewStore.get(campaignId), queue.list()]);
          const latestJob = jobs.find((job) => job.campaignId === campaignId) ?? null;
          return sendJson(res, 200, {
            ...detail,
            review,
            latestJob: latestJob ? await jobWithCampaign(latestJob) : null,
            publishingEnabled: false,
            schedulingEnabled: false,
          });
        }

        if (segments[3] === "file" && segments.length === 4) {
          if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(res, ["GET", "HEAD"]);
          return handleStream(req, res, campaignId, url.searchParams.get("path"), url.searchParams.get("download") === "1");
        }

        if (segments[3] === "review" && segments.length === 4) {
          if (req.method === "GET") {
            const [detail, review] = await Promise.all([
              campaignStore.get(campaignId),
              reviewStore.get(campaignId),
            ]);
            if (!detail) return sendJson(res, 404, { error: `Campaign "${campaignId}" was not found.` });
            return sendJson(res, 200, {
              campaignId,
              approval: detail.approval,
              gates: detail.gates,
              review,
              publishingEnabled: false,
              schedulingEnabled: false,
            });
          }

          if (req.method === "POST") {
            const detail = await campaignStore.get(campaignId);
            if (!detail) return sendJson(res, 404, { error: `Campaign "${campaignId}" was not found.` });

            const body = await readBody(req);
            const validation = validateReview(body, new Date());
            if (validation.errors) {
              return sendJson(res, 400, { error: "Review is incomplete.", fields: validation.errors });
            }

            const review = await reviewStore.save(campaignId, {
              ...validation.review,
              campaignId,
            });
            return sendJson(res, 200, {
              review,
              publishingEnabled: false,
              schedulingEnabled: false,
              note: "Review stored. Publishing gates remain closed; the orchestrator approval file was not modified.",
            });
          }

          return methodNotAllowed(res, ["GET", "POST"]);
        }
      }

      if (segments[1] === "jobs") {
        if (segments.length === 2) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          const jobs = await queue.list();
          const enriched = await Promise.all(jobs.map(jobWithCampaign));
          return sendJson(res, 200, { jobs: enriched });
        }

        const jobId = decodeURIComponent(segments[2]);

        if (segments.length === 3) {
          if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
          const job = await queue.get(jobId);
          if (!job) return sendJson(res, 404, { error: "Job was not found." });
          return sendJson(res, 200, { job: await jobWithCampaign(job) });
        }

        if (segments.length === 4 && segments[3] === "cancel") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await queue.cancel(jobId);
          if (result.error) return sendJson(res, result.status, { error: result.error });
          return sendJson(res, result.status, { job: await jobWithCampaign(result.job) });
        }

        if (segments.length === 4 && segments[3] === "retry") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await queue.retry(jobId);
          if (result.error) return sendJson(res, result.status, { error: result.error });
          return sendJson(res, result.status, { job: await jobWithCampaign(result.job) });
        }

        if (segments.length === 4 && segments[3] === "dismiss") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const result = await queue.dismiss(jobId);
          if (result.error) return sendJson(res, result.status, { error: result.error });
          return sendJson(res, 200, { dismissed: result.dismissed });
        }

        if (segments.length === 4 && segments[3] === "recovery") {
          if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
          const body = await readBody(req);
          const result = await queue.recoveryAction(jobId, body);
          if (result.error) return sendJson(res, result.status, { error: result.error });
          return sendJson(res, result.status, { job: await jobWithCampaign(result.job), message: result.message ?? null });
        }
      }

      return sendJson(res, 404, { error: "API route was not found." });
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      console.error("[dashboard] request failed:", error);
      return sendJson(res, 500, {
        error: "The dashboard could not complete this request.",
        detail: error.message,
      });
    }
  }

  return { handle, overviewFrom, jobWithCampaign };
}
