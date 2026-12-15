import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";

import { createApi, contentTypeFor } from "./api.mjs";
import { createBackup, listBackups, restoreBackup, validateBackup } from "./backup.mjs";
import { createBrandStore } from "./brands.mjs";
import { createCampaignStore } from "./campaign-store.mjs";
import { createDiagnostics } from "./diagnostics.mjs";
import { acquireInstanceLock } from "./instance-lock.mjs";
import { createJobQueue } from "./jobs.mjs";
import { createPublishingService } from "./publishing.mjs";
import { createReviewStore } from "./reviews.mjs";
import { createConnectionsService } from "./connections.mjs";
import { createIntelligenceService } from "./intelligence.mjs";
import { createAnalyticsStore } from "../../../services/publisher/src/analytics.mjs";
import { createTokenVault } from "../../../services/publisher/src/tokens.mjs";
import {
  AUTH_COOKIE,
  CSRF_COOKIE,
  CSRF_HEADER,
  createAuthService,
  isLoopbackHost,
  serializeCookie,
} from "./auth.mjs";

const isLoopbackBind = isLoopbackHost;

export const DASHBOARD_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PUBLIC_DIRECTORY = path.join(DASHBOARD_DIRECTORY, "public");
export const DEFAULT_PORT = 4317;

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }

  let relative = decodeURIComponent(pathname);
  if (relative === "/login") relative = "/login.html";

  if (relative === "/" || relative === "") relative = "/index.html";
  if (relative.includes("\0")) {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }

  const requested = path.resolve(PUBLIC_DIRECTORY, `.${relative}`);
  const prefix = `${PUBLIC_DIRECTORY}${path.sep}`;
  const isInside = requested.startsWith(prefix);
  let target = isInside ? requested : path.join(PUBLIC_DIRECTORY, "index.html");
  let info = null;

  try {
    info = await stat(target);
  } catch {
    info = null;
  }

  if (!info?.isFile()) {
    // Unknown paths without a file extension are SPA routes.
    if (!path.extname(pathname)) {
      target = path.join(PUBLIC_DIRECTORY, "index.html");
      info = await stat(target).catch(() => null);
    }
  }

  if (!info?.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  res.writeHead(200, {
    "Content-Type": contentTypeFor(target),
    "Content-Length": info.size,
    // Filenames are stable and the UI ships with the API; never serve a stale
    // control-centre build after the server restarts.
    "Cache-Control": "no-store",
  });

  if (req.method === "HEAD") return res.end();
  createReadStream(target).pipe(res);
  return undefined;
}

const PUBLIC_PREFIXES = ["/login", "/login.js", "/styles.css", "/fonts/", "/favicon.svg"];
const PUBLIC_API = new Set(["/api/health", "/api/auth/session", "/api/auth/login"]);
const CSRF_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isPublicPath(pathname) {
  if (PUBLIC_API.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Request body is not valid JSON.");
    error.status = 400;
    throw error;
  }
}

export async function createDashboard({
  projectRoot,
  dataDir,
  outRoot,
  runner,
  extraRoots = [],
  now = () => new Date(),
  instanceId,
  mediaProbe,
  auth: authOptions = {},
  tls = null,
  maxJobsPerDay = 0,
} = {}) {
  if (authOptions.required === true && !authOptions.passwordHash) {
    throw new Error("Authentication is required, but no dashboard password hash was configured.");
  }
  if (!projectRoot) throw new Error("createDashboard requires a projectRoot.");
  if (!dataDir) throw new Error("createDashboard requires a dataDir.");
  if (!outRoot) throw new Error("createDashboard requires an outRoot.");

  const startedAt = now();
  const lock = await acquireInstanceLock({ dataDir, instanceId, now: startedAt });
  const lockInstanceId = lock.record.instanceId;

  const auth = await createAuthService({
    dataDir,
    passwordHash: authOptions.passwordHash ?? null,
    required: authOptions.required === true,
    username: authOptions.username ?? "operator",
    trustProxy: authOptions.trustProxy === true,
    now,
  });
  await auth.load();

  let queue;
  let reviewStore;
  let campaignStore;
  let brandStore;
  let publishing;
  let analyticsStore;
  let connections;
  let intelligence;

  try {
    brandStore = createBrandStore({ projectRoot });
    campaignStore = createCampaignStore({ projectRoot, extraRoots: [outRoot, ...extraRoots] });
    reviewStore = createReviewStore({ dataDir });
    const tokenVault = createTokenVault({ directory: path.join(dataDir, "credentials"), now });
    publishing = createPublishingService({
      dataDir,
      campaignStore,
      reviewStore,
      now,
      vault: tokenVault,
      ...(mediaProbe ? { probe: mediaProbe } : {}),
    });
    connections = createConnectionsService({ dataDir, vault: tokenVault, now });
    analyticsStore = createAnalyticsStore({ directory: dataDir, now });
    queue = createJobQueue({
      projectRoot,
      dataDir,
      outRoot,
      runner,
      now,
      instanceId: lockInstanceId,
      maxJobsPerDay,
      campaignExists: (campaignId) => campaignStore.has(campaignId),
      campaignInspect: (campaignId) => campaignStore.get(campaignId),
    });

    await queue.init();
    intelligence = createIntelligenceService({
      dataDir,
      brandStore,
      campaignStore,
      queue,
      analytics: analyticsStore,
      now,
    });
  } catch (error) {
    await lock.release().catch(() => {});
    throw error;
  }

  const backupStore = {
    list: () => listBackups({ dataDir }),
    create: ({ label, includeMedia = false, maxMediaBytes } = {}) =>
      createBackup({
        dataDir,
        outRoot,
        label: label ?? "manual",
        includeMedia: includeMedia === true,
        now: now(),
        ...(Number.isFinite(maxMediaBytes) && maxMediaBytes > 0 ? { maxMediaBytes } : {}),
      }),
    validate: (name) => validateBackup({ dataDir, name }),
    restore: ({ name, confirm, force = false }) =>
      restoreBackup({ dataDir, outRoot, name, confirm, force: force === true, now: now() }),
  };

  const diagnostics = createDiagnostics({
    dataDir,
    outRoot,
    queue,
    listBackups: backupStore.list,
    startedAt,
    instanceId: lockInstanceId,
  });

  const api = createApi({
    projectRoot,
    outRoot,
    brandStore,
    campaignStore,
    reviewStore,
    queue,
    backupStore,
    diagnostics,
    publishing,
    analytics: analyticsStore,
    connections,
    intelligence,
  });

  const requestListener = async (req, res) => {
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);

    try {
      const url = new URL(req.url ?? "/", "http://dashboard.local");
      const pathname = url.pathname;
      const secure = Boolean(tls) || (authOptions.trustProxy === true && req.headers["x-forwarded-proto"] === "https");

      if (secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");

      if (auth.enabled) {
        if (pathname === "/api/auth/login" && req.method === "POST") {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (error) {
            res.writeHead(error.status ?? 400, { "Content-Type": "application/json; charset=utf-8" });
            res.end(`${JSON.stringify({ error: error.message })}\n`);
            return;
          }
          const result = await auth.login({ req, password: body?.password });
          const cookies = [];
          if (result.ok) {
            cookies.push(
              serializeCookie(AUTH_COOKIE, result.sessionId, {
                ...auth.cookieOptions({ secure }).session,
                maxAgeSeconds: auth.sessionTtlMs / 1000,
              }),
            );
            cookies.push(
              serializeCookie(CSRF_COOKIE, result.csrfToken, {
                ...auth.cookieOptions({ secure }).csrf,
                maxAgeSeconds: auth.sessionTtlMs / 1000,
              }),
            );
          }
          const payload = result.ok
            ? { authenticated: true, username: auth.username, csrfToken: result.csrfToken }
            : { error: result.error };
          res.writeHead(result.ok ? 200 : result.status, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...(cookies.length ? { "Set-Cookie": cookies } : {}),
            ...(result.retryAfter ? { "Retry-After": String(result.retryAfter) } : {}),
          });
          res.end(`${JSON.stringify(payload)}\n`);
          return;
        }

        if (pathname === "/api/auth/logout" && req.method === "POST") {
          if (!auth.sessionFrom(req) || !auth.csrfValid(req)) {
            res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
            res.end(`${JSON.stringify({ error: "A valid session and CSRF token are required." })}\n`);
            return;
          }
          await auth.logout(req);
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Set-Cookie": [
              serializeCookie(AUTH_COOKIE, "", { ...auth.cookieOptions({ secure }).session, maxAgeSeconds: 0 }),
              serializeCookie(CSRF_COOKIE, "", { ...auth.cookieOptions({ secure }).csrf, maxAgeSeconds: 0 }),
            ],
          });
          res.end(`${JSON.stringify({ authenticated: false })}\n`);
          return;
        }

        if (pathname === "/api/auth/session") {
          const session = auth.sessionFrom(req);
          if (session) {
            res.setHeader(
              "Set-Cookie",
              serializeCookie(CSRF_COOKIE, auth.csrfToken(req), {
                ...auth.cookieOptions({ secure }).csrf,
                maxAgeSeconds: auth.sessionTtlMs / 1000,
              }),
            );
          }
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(
            `${JSON.stringify({
              authEnabled: true,
              authenticated: Boolean(session),
              username: session?.username ?? null,
              csrfToken: session ? auth.csrfToken(req) : null,
            })}\n`,
          );
          return;
        }

        if (!isPublicPath(pathname)) {
          const session = auth.sessionFrom(req);
          if (!session) {
            if (pathname.startsWith("/api/") || pathname.startsWith("/oauth/")) {
              res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
              res.end(`${JSON.stringify({ error: "Authentication required.", authRequired: true })}\n`);
              return;
            }
            if (req.method === "GET" || req.method === "HEAD") {
              res.writeHead(302, { Location: "/login", "Cache-Control": "no-store" });
              res.end();
              return;
            }
            res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
            res.end(`${JSON.stringify({ error: "Authentication required.", authRequired: true })}\n`);
            return;
          }
          if (CSRF_METHODS.has(req.method ?? "") && !auth.csrfValid(req)) {
            res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(`${JSON.stringify({ error: "The request failed its CSRF check. Reload the page and try again." })}\n`);
            return;
          }
        }

        if (pathname === "/login") {
          if (auth.sessionFrom(req)) {
            res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
            res.end();
            return;
          }
          res.setHeader(
            "Set-Cookie",
            serializeCookie(CSRF_COOKIE, auth.csrfToken(req), {
              ...auth.cookieOptions({ secure }).csrf,
              maxAgeSeconds: 60 * 60,
            }),
          );
        }
      }

      const handled = await api.handle(req, res);
      if (handled === false) await serveStatic(req, res, pathname);
    } catch (error) {
      console.error("[dashboard] unhandled request error:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ error: "Unhandled dashboard error.", detail: error.message }));
    }
  };

  let tlsConfig = tls;
  if (tlsConfig && (tlsConfig.certFile || tlsConfig.keyFile)) {
    const [cert, key] = await Promise.all([
      tlsConfig.certFile ? readFile(tlsConfig.certFile) : null,
      tlsConfig.keyFile ? readFile(tlsConfig.keyFile) : null,
    ]);
    if (!cert || !key) throw new Error("TLS mode requires both DASHBOARD_TLS_CERT_FILE and DASHBOARD_TLS_KEY_FILE.");
    tlsConfig = { cert, key, ...(tlsConfig.caFile ? { ca: await readFile(tlsConfig.caFile) } : {}) };
  } else {
    tlsConfig = null;
  }

  const server = tlsConfig ? https.createServer(tlsConfig, requestListener) : http.createServer(requestListener);

  let closing = null;

  return {
    server,
    auth,
    queue,
    brandStore,
    campaignStore,
    reviewStore,
    backupStore,
    diagnostics,
    publishing,
    analyticsStore,
    connections,
    intelligence,

    async start({ port = DEFAULT_PORT, host = "127.0.0.1" } = {}) {
      try {
        if (!auth.enabled && !isLoopbackBind(host)) {
          throw new Error(
            `Refusing to listen on ${host} without authentication. Configure DASHBOARD_AUTH_HASH or bind to 127.0.0.1.`,
          );
        }
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => {
            server.removeListener("error", reject);
            resolve();
          });
        });
      } catch (error) {
        await lock.release().catch(() => {});
        throw error;
      }
      return server.address();
    },

    async close() {
      if (closing) return closing;
      closing = (async () => {
        // Stop accepting connections first, then give the queue a bounded
        // opportunity to persist and terminate its child safely.
        const serverClosed = new Promise((resolve) => {
          if (!server.listening) return resolve();
          server.close(() => resolve());
        });
        server.closeAllConnections?.();
        await queue.shutdown().catch((error) => {
          console.error("[dashboard] queue shutdown failed:", error);
        });
        await Promise.race([
          serverClosed,
          new Promise((resolve) => setTimeout(resolve, 3_000)),
        ]);
        await lock.release().catch(() => {});
      })();
      return closing;
    },
  };
}
