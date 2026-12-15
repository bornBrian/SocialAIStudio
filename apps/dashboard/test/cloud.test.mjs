/**
 * Phase 8.0 acceptance checks for remote operation.
 *
 * These tests exercise real HTTP sockets, real scrypt verification, real
 * cookies, a real self-signed TLS listener and real files on disk. Nothing is
 * mocked except the campaign runner, which never starts a production process.
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import https from "node:https";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createDashboard } from "../server/app.mjs";
import { hashPassword, verifyPassword, parseCookies } from "../server/auth.mjs";
import { createBackup, validateBackup } from "../server/backup.mjs";
import { createJobQueue } from "../server/jobs.mjs";

const PASSWORD = "correct-horse-battery-desk";
const cleanups = [];

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function createRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-cloud-"));
  const dataDir = path.join(root, "apps", "dashboard", "data");
  const outRoot = path.join(root, "exports", "campaigns");
  await mkdir(dataDir, { recursive: true });
  await mkdir(outRoot, { recursive: true });
  await mkdir(path.join(root, "config", "brands"), { recursive: true });
  await writeJson(path.join(root, "config", "brands", "acme.json"), {
    id: "acme",
    name: "Acme Skin",
    description: "Test brand",
    outputStem: "acme",
    defaultPlatform: "tiktok",
    defaultAspect: "9:16",
    voice: { tone: ["calm"], avoid: [], language: "en" },
    typography: {
      headlineSize: 62,
      eyebrowSize: 25,
      maxHeadlineLines: 2,
      scrimOpacity: 0.13,
      verticalAnchor: "lower-third",
    },
    copy: { hashtags: [], disclaimer: "Preview only." },
    endCard: { title: "Acme", tagline: "TEST", label: "LABEL", cta: "Search", background: "0x101010" },
    scenes: [{ duration: 3, eyebrow: "EYEBROW", headline: "HEADLINE" }],
    publishing: { requiresHumanApproval: true, approved: false },
  });
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return { root, dataDir, outRoot };
}

function setCookies(response) {
  return response.headers.getSetCookie?.() ?? [];
}

function cookieValue(list, name) {
  for (const cookie of list) {
    const [pair] = cookie.split(";");
    const index = pair.indexOf("=");
    if (pair.slice(0, index).trim() === name) return decodeURIComponent(pair.slice(index + 1));
  }
  return null;
}

async function startAuthedDashboard({ root, dataDir, outRoot }, extra = {}) {
  const passwordHash = await hashPassword(PASSWORD);
  const dashboard = await createDashboard({
    projectRoot: root,
    dataDir,
    outRoot,
    runner: () => {
      throw new Error("The cloud acceptance test does not start production runs.");
    },
    auth: { passwordHash },
    ...extra,
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => dashboard.close());
  return { dashboard, base: `http://127.0.0.1:${address.port}` };
}

async function signIn(base) {
  const page = await fetch(`${base}/login`);
  const guestCookies = setCookies(page);
  const guestCsrf = cookieValue(guestCookies, "studio_csrf");
  assert.ok(guestCsrf, "The sign-in page must set a CSRF cookie.");

  // Browsers send the guest CSRF cookie automatically. Node's fetch has no
  // cookie jar, so the double-submit cookie is sent explicitly here.
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-csrf-token": guestCsrf,
      cookie: `studio_csrf=${guestCsrf}`,
    },
    body: JSON.stringify({ password: PASSWORD }),
  });
  return { login, cookies: setCookies(login), guestCookies };
}

test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
});

test("1. password hashing uses scrypt and rejects a wrong password", async () => {
  const encoded = await hashPassword("a-sufficiently-long-password");
  assert.match(encoded, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPassword("a-sufficiently-long-password", encoded), true);
  assert.equal(await verifyPassword("a-sufficiently-long-passwore", encoded), false);
  assert.equal(await verifyPassword("anything", "plain-text"), false);
  await assert.rejects(() => hashPassword("short"), /at least 12 characters/);
});

test("2. unauthenticated remote requests are rejected, health stays public", async () => {
  const fixture = await createRoot();
  const { base } = await startAuthedDashboard(fixture);

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const overview = await fetch(`${base}/api/overview`);
  assert.equal(overview.status, 401);
  assert.equal((await overview.json()).error, "Authentication required.");

  const page = await fetch(`${base}/`, { redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/login");

  const script = await fetch(`${base}/app.js`, { redirect: "manual" });
  assert.equal(script.status, 302);
});

test("3. login, CSRF enforcement and logout work over real HTTP", async () => {
  const fixture = await createRoot();
  const { base } = await startAuthedDashboard(fixture);
  const { login, cookies } = await signIn(base);
  assert.equal(login.status, 200, await login.text());

  const sessionId = cookieValue(cookies, "studio_session");
  const csrf = cookieValue(cookies, "studio_csrf");
  assert.ok(sessionId && csrf, "Login must set a session cookie and a CSRF cookie.");
  assert.match(cookies.find((cookie) => cookie.startsWith("studio_session=")), /HttpOnly/);
  assert.match(cookies.find((cookie) => cookie.startsWith("studio_session=")), /SameSite=Lax/);

  const cookieHeader = `studio_session=${sessionId}; studio_csrf=${csrf}`;
  const overview = await fetch(`${base}/api/overview`, { headers: { cookie: cookieHeader } });
  assert.equal(overview.status, 200);
  assert.equal((await overview.json()).publishingEnabled, false);

  const withoutToken = await fetch(`${base}/api/queue/pause`, {
    method: "POST",
    headers: { cookie: cookieHeader, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(withoutToken.status, 403);

  const withToken = await fetch(`${base}/api/queue/pause`, {
    method: "POST",
    headers: { cookie: cookieHeader, "Content-Type": "application/json", "x-csrf-token": csrf },
    body: "{}",
  });
  assert.equal(withToken.status, 200);
  assert.equal((await withToken.json()).control.paused, true);

  const logout = await fetch(`${base}/api/auth/logout`, {
    method: "POST",
    headers: { cookie: cookieHeader, "x-csrf-token": csrf },
  });
  assert.equal(logout.status, 200);

  const after = await fetch(`${base}/api/overview`, { headers: { cookie: cookieHeader } });
  assert.equal(after.status, 401);
});

test("4. repeated failed sign-ins are rate-limited", async () => {
  const fixture = await createRoot();
  const { base } = await startAuthedDashboard(fixture);
  const page = await fetch(`${base}/login`);
  const csrf = cookieValue(setCookies(page), "studio_csrf");

  let status = 0;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-csrf-token": csrf, cookie: `studio_csrf=${csrf}` },
      body: JSON.stringify({ password: "not-the-password" }),
    });
    status = response.status;
    await response.text();
  }
  assert.equal(status, 401);

  const blocked = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": csrf, cookie: `studio_csrf=${csrf}` },
    body: JSON.stringify({ password: "not-the-password" }),
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});

test("5. a session survives a dashboard restart", async () => {
  const fixture = await createRoot();
  const passwordHash = await hashPassword(PASSWORD);
  const first = await createDashboard({
    projectRoot: fixture.root,
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    runner: () => {
      throw new Error("no production runs in this test");
    },
    auth: { passwordHash },
  });
  const address = await first.start({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${address.port}`;
  const { login, cookies } = await signIn(base);
  assert.equal(login.status, 200);
  const cookieHeader = `studio_session=${cookieValue(cookies, "studio_session")}; studio_csrf=${cookieValue(cookies, "studio_csrf")}`;
  await first.close();

  const saved = JSON.parse(await readFile(path.join(fixture.dataDir, "auth-sessions.json"), "utf8"));
  assert.equal(saved.sessions.length, 1);
  assert.equal("sessionId" in saved.sessions[0], false, "Raw session identifiers must not be stored.");
  assert.match(saved.sessions[0].idHash, /^[a-f0-9]{64}$/);

  const second = await createDashboard({
    projectRoot: fixture.root,
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    runner: () => {
      throw new Error("no production runs in this test");
    },
    auth: { passwordHash },
  });
  const secondAddress = await second.start({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => second.close());
  const resumed = await fetch(`http://127.0.0.1:${secondAddress.port}/api/overview`, {
    headers: { cookie: cookieHeader },
  });
  assert.equal(resumed.status, 200);
});

test("6. HTTPS serves the dashboard with HSTS when a certificate is configured", async (t) => {
  const probe = spawnSync("openssl", ["version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("openssl is not available to create a test certificate.");
    return;
  }

  const fixture = await createRoot();
  const certFile = path.join(fixture.root, "cert.pem");
  const keyFile = path.join(fixture.root, "key.pem");
  const generated = spawnSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
      "-subj", "/CN=127.0.0.1",
      "-keyout", keyFile,
      "-out", certFile,
    ],
    { encoding: "utf8" },
  );
  assert.equal(generated.status, 0, generated.stderr);

  const passwordHash = await hashPassword(PASSWORD);
  const dashboard = await createDashboard({
    projectRoot: fixture.root,
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    runner: () => {
      throw new Error("no production runs in this test");
    },
    auth: { passwordHash },
    tls: { certFile, keyFile },
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => dashboard.close());

  const { status, headers, body } = await new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: "127.0.0.1",
        port: address.port,
        path: "/api/health",
        method: "GET",
        rejectUnauthorized: false,
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
      },
    );
    request.on("error", reject);
    request.end();
  });

  assert.equal(status, 200);
  assert.equal(JSON.parse(body).ok, true);
  assert.match(headers["strict-transport-security"], /max-age=31536000/);

  const loginPage = await new Promise((resolve, reject) => {
    const request = https.request(
      { host: "127.0.0.1", port: address.port, path: "/login", method: "GET", rejectUnauthorized: false },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, text }));
      },
    );
    request.on("error", reject);
    request.end();
  });
  assert.equal(loginPage.status, 200);
  assert.match(loginPage.text, /Sign in/);
  assert.match(loginPage.text, /\/login\.js/);
});

test("7. a non-loopback bind without authentication is refused before listening", async () => {
  const fixture = await createRoot();
  const dashboard = await createDashboard({
    projectRoot: fixture.root,
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    runner: () => {
      throw new Error("no production runs in this test");
    },
  });
  cleanups.push(() => dashboard.close());
  await assert.rejects(
    () => dashboard.start({ port: 0, host: "0.0.0.0" }),
    /Refusing to listen on 0\.0\.0\.0 without authentication/,
  );
});

test("8. queue pause persists across restarts and blocks new starts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-pause-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const outRoot = path.join(root, "exports");
  await mkdir(path.join(dataDir, "briefs"), { recursive: true });
  await mkdir(outRoot, { recursive: true });
  await writeJson(path.join(dataDir, "jobs.json"), { schemaVersion: 2, jobs: [] });

  const runs = [];
  const queue = createJobQueue({
    projectRoot: root,
    dataDir,
    outRoot,
    runner: ({ job, onExit }) => {
      runs.push(job.campaignId);
      onExit({ code: null, signal: null, error: "test runner did not execute a render" });
      return { pid: null };
    },
    campaignExists: async () => false,
  });
  await queue.init();
  cleanups.push(() => queue.shutdown({ timeoutMs: 200 }));
  await queue.pause({ by: "test" });

  const brief = {
    campaignId: "paused-campaign",
    productOrTopic: "pause fixture",
    brand: "acme",
    objective: "education",
    audience: "test",
    platforms: ["tiktok"],
    category: "skincare",
  };
  const queued = await queue.enqueue({ brief, campaignId: "paused-campaign" });
  assert.equal(queued.status, 202, queued.error);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(runs, [], "No job may start while the queue is paused.");

  const restarted = createJobQueue({
    projectRoot: root,
    dataDir,
    outRoot,
    runner: ({ job, onExit }) => {
      runs.push(job.campaignId);
      onExit({ code: null, signal: null, error: "test runner did not execute a render" });
      return { pid: null };
    },
    campaignExists: async () => false,
  });
  await restarted.init();
  cleanups.push(() => restarted.shutdown({ timeoutMs: 200 }));
  assert.equal(restarted.controlState().paused, true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(runs, [], "A paused queue must stay paused after a restart.");

  await restarted.resume({ by: "test" });
  const deadline = Date.now() + 3_000;
  while (runs.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.deepEqual(runs, ["paused-campaign"]);
});

test("9. backup includes intelligence state and excludes credentials", async () => {
  const fixture = await createRoot();
  await writeJson(path.join(fixture.dataDir, "jobs.json"), { schemaVersion: 2, jobs: [] });
  await writeJson(path.join(fixture.dataDir, "reviews.json"), { reviews: {} });
  await writeJson(path.join(fixture.dataDir, "analytics.json"), { records: [] });
  await writeJson(path.join(fixture.dataDir, "intelligence", "brands", "acme", "proposals.json"), {
    proposals: [{ id: "p1" }],
  });
  await writeJson(path.join(fixture.dataDir, "credentials", "tokens.json"), { ciphertext: "must-not-copy" });

  const backup = await createBackup({ dataDir: fixture.dataDir, label: "cloud test" });
  const files = backup.files.map((file) => file.path);
  assert.ok(files.includes("jobs.json"));
  assert.ok(files.includes("analytics.json"));
  assert.ok(files.includes("intelligence/brands/acme/proposals.json"));
  assert.equal(files.some((file) => file.startsWith("credentials/")), false);
  assert.equal(files.some((file) => file.includes("must-not-copy")), false);

  const valid = await validateBackup({ dataDir: fixture.dataDir, name: backup.name });
  assert.equal(valid.valid, true, valid.errors.join(" "));
  const manifest = JSON.parse(
    await readFile(path.join(fixture.dataDir, "backups", backup.name, "backup-manifest.json"), "utf8"),
  );
  assert.ok(manifest.excluded.some((entry) => /credential vault/.test(entry)));
});
