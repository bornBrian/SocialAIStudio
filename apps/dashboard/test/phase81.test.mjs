/**
 * Phase 8.1 checks for operational readiness.
 *
 * These tests exercise the real sign-in throttle across a restart, real
 * backup and restore on disk (including campaign documents and media), and the
 * deployment configuration validator. Only the campaign runner is replaced.
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createDashboard } from "../server/app.mjs";
import { createBackup, restoreBackup, validateBackup } from "../server/backup.mjs";
import { ConfigError, checkRuntimePaths, readConfig } from "../server/config.mjs";
import { hashPassword } from "../server/auth.mjs";

const PASSWORD = "phase-eight-one-password";
const projectRoot = path.resolve(import.meta.dirname, "../../..");
const cleanups = [];

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function createRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "social-ai-phase81-"));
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

async function startDashboard(fixture, passwordHash) {
  const dashboard = await createDashboard({
    projectRoot: fixture.root,
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    runner: () => {
      throw new Error("Phase 8.1 tests do not start production runs.");
    },
    auth: { passwordHash },
  });
  const address = await dashboard.start({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => dashboard.close());
  return { dashboard, base: `http://127.0.0.1:${address.port}` };
}

async function failedLogin(base, password = "not-the-password") {
  const page = await fetch(`${base}/login`);
  const csrf = cookieValue(setCookies(page), "studio_csrf");
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": csrf, cookie: `studio_csrf=${csrf}` },
    body: JSON.stringify({ password }),
  });
  const body = await response.json();
  return { status: response.status, body };
}

async function writePackage(outRoot, name, { withMedia = true } = {}) {
  const directory = path.join(outRoot, name);
  await writeJson(path.join(directory, "campaign-manifest.json"), { campaignId: name, generatedAt: new Date().toISOString() });
  await writeJson(path.join(directory, "brief.json"), { campaignId: name, brand: "acme" });
  await writeJson(path.join(directory, "campaign-status.json"), { current: "approval_required" });
  await writeJson(path.join(directory, "platform-copy.json"), { platforms: { tiktok: { hook: "hook" } } });
  if (withMedia) {
    await mkdir(path.join(directory, "render"), { recursive: true });
    await writeFile(path.join(directory, "render", "video.mp4"), Buffer.alloc(4096, 7));
    await mkdir(path.join(directory, "audio"), { recursive: true });
    await writeFile(path.join(directory, "audio", "music.wav"), Buffer.alloc(1024, 3));
  }
  return directory;
}

test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
});

test("1. the sign-in limit survives a restart", async () => {
  const fixture = await createRoot();
  const passwordHash = await hashPassword(PASSWORD);
  const first = await startDashboard(fixture, passwordHash);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const result = await failedLogin(first.base);
    assert.equal(result.status, 401);
  }

  const stored = JSON.parse(await readFile(path.join(fixture.dataDir, "auth-throttle.json"), "utf8"));
  assert.ok(stored.attempts.length >= 1, "A failed sign-in window must be persisted.");
  assert.equal(JSON.stringify(stored).includes(PASSWORD), false);
  await first.dashboard.close();

  const second = await startDashboard(fixture, passwordHash);
  const blocked = await failedLogin(second.base, PASSWORD);
  assert.equal(blocked.status, 429, "A restart must not clear a sign-in block.");
  assert.ok(Number(blocked.body.retryAfter ?? 0) >= 0);
});

test("2. backups include campaign documents and index media without copying it", async () => {
  const fixture = await createRoot();
  await writeJson(path.join(fixture.dataDir, "jobs.json"), { schemaVersion: 2, jobs: [] });
  await writeJson(path.join(fixture.dataDir, "reviews.json"), { reviews: {} });
  await writeJson(path.join(fixture.dataDir, "analytics.json"), { records: [] });
  await writeJson(path.join(fixture.dataDir, "credentials", "tokens.json"), { ciphertext: "must-not-copy" });
  await writePackage(fixture.outRoot, "acme-package");

  const backup = await createBackup({ dataDir: fixture.dataDir, outRoot: fixture.outRoot, label: "documents" });
  const files = backup.files.map((file) => file.path);
  assert.ok(files.includes("campaigns/acme-package/campaign-manifest.json"));
  assert.ok(files.includes("campaigns/acme-package/brief.json"));
  assert.equal(files.includes("campaigns/acme-package/render/video.mp4"), false);
  assert.equal(files.some((file) => file.startsWith("credentials/")), false);
  assert.equal(backup.media.included, false);
  assert.ok(backup.media.files.some((file) => file.path === "campaigns/acme-package/render/video.mp4"));
  assert.equal(backup.counts.packages, 1);

  const valid = await validateBackup({ dataDir: fixture.dataDir, name: backup.name });
  assert.equal(valid.valid, true, valid.errors.join(" "));
  assert.equal(valid.mediaIncluded, false);
  assert.equal(valid.mediaFiles, 2);

  const missing = await stat(path.join(fixture.dataDir, "backups", backup.name, "campaigns", "acme-package", "render", "video.mp4")).catch(() => null);
  assert.equal(missing, null, "Media must not be copied unless requested.");

  const withMedia = await createBackup({
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    label: "with media",
    includeMedia: true,
  });
  const mediaFile = await readFile(
    path.join(fixture.dataDir, "backups", withMedia.name, "campaigns", "acme-package", "render", "video.mp4"),
  );
  assert.equal(mediaFile.length, 4096);
  const mediaValid = await validateBackup({ dataDir: fixture.dataDir, name: withMedia.name });
  assert.equal(mediaValid.valid, true, mediaValid.errors.join(" "));
  assert.equal(mediaValid.mediaIncluded, true);
});

test("3. restore never silently replaces newer analytics or publication records", async () => {
  const fixture = await createRoot();
  await writeJson(path.join(fixture.dataDir, "jobs.json"), { schemaVersion: 2, jobs: [] });
  await writeJson(path.join(fixture.dataDir, "reviews.json"), { reviews: {} });
  await writeJson(path.join(fixture.dataDir, "analytics.json"), { records: [{ id: "old" }] });
  await writeJson(path.join(fixture.dataDir, "publications.json"), { publications: [{ id: "old-plan" }] });
  await writePackage(fixture.outRoot, "acme-package");
  // A package file that the backup will carry but the live package lacks.
  await writeJson(path.join(fixture.outRoot, "acme-package", "campaign-history-record.json"), { campaignId: "acme-package" });

  const backup = await createBackup({ dataDir: fixture.dataDir, outRoot: fixture.outRoot, label: "restore test" });
  await rm(path.join(fixture.outRoot, "acme-package", "campaign-history-record.json"));

  // Newer live state written after the backup.
  const newerAnalytics = { records: [{ id: "new" }] };
  await writeJson(path.join(fixture.dataDir, "analytics.json"), newerAnalytics);
  const newer = new Date(Date.now() + 60_000);
  await utimes(path.join(fixture.dataDir, "analytics.json"), newer, newer);
  await writeJson(path.join(fixture.dataDir, "publications.json"), { publications: [{ id: "new-plan" }] });
  await utimes(path.join(fixture.dataDir, "publications.json"), newer, newer);

  const restored = await restoreBackup({
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    name: backup.name,
    confirm: backup.name,
  });

  assert.deepEqual(restored.skippedNewer.sort(), ["analytics.json", "publications.json"]);
  const analytics = JSON.parse(await readFile(path.join(fixture.dataDir, "analytics.json"), "utf8"));
  assert.equal(analytics.records[0].id, "new", "A newer analytics record must survive a restore.");
  const publications = JSON.parse(await readFile(path.join(fixture.dataDir, "publications.json"), "utf8"));
  assert.equal(publications.publications[0].id, "new-plan");
  assert.equal(restored.restoredPackages, 1, "A missing package file must come back.");
  assert.ok(await stat(path.join(fixture.outRoot, "acme-package", "campaign-history-record.json")));

  const forced = await restoreBackup({
    dataDir: fixture.dataDir,
    outRoot: fixture.outRoot,
    name: backup.name,
    confirm: backup.name,
    force: true,
  });
  assert.deepEqual(forced.skippedNewer, []);
  const reverted = JSON.parse(await readFile(path.join(fixture.dataDir, "analytics.json"), "utf8"));
  assert.equal(reverted.records[0].id, "old", "force must replace the newer file.");
});

test("4. deployment configuration is validated before startup", async () => {
  const fixture = await createRoot();
  const base = { projectRoot: fixture.root, dataDir: fixture.dataDir, outRoot: fixture.outRoot };
  const valid = readConfig({
    projectRoot: fixture.root,
    env: { DASHBOARD_DATA_DIR: base.dataDir, DASHBOARD_OUT_ROOT: base.outRoot },
  });
  assert.equal(valid.port, 4317);
  assert.equal(valid.host, "127.0.0.1");
  assert.equal(valid.authRequired, false);

  assert.throws(
    () => readConfig({ projectRoot: fixture.root, env: { DASHBOARD_PORT: "eighty" } }),
    (error) => error instanceof ConfigError && /DASHBOARD_PORT/.test(error.message),
  );
  assert.throws(
    () => readConfig({ projectRoot: fixture.root, env: { DASHBOARD_PORT: "70000" } }),
    /between 1 and 65535/,
  );
  assert.throws(
    () => readConfig({ projectRoot: fixture.root, env: { DASHBOARD_HOST: "0.0.0.0" } }),
    /DASHBOARD_AUTH_HASH is not set/,
  );
  assert.throws(
    () => readConfig({ projectRoot: fixture.root, env: { DASHBOARD_AUTH_HASH: "plain-text" } }),
    /not a valid scrypt hash/,
  );
  const placeholderCert = path.join(fixture.root, "cert.pem");
  await writeFile(placeholderCert, "not a real certificate", "utf8");
  assert.throws(
    () => readConfig({ projectRoot: fixture.root, env: { DASHBOARD_TLS_CERT_FILE: placeholderCert } }),
    /HTTPS needs both/,
  );
  assert.throws(
    () =>
      readConfig({
        projectRoot: fixture.root,
        env: {
          DASHBOARD_TLS_CERT_FILE: path.join(fixture.root, "missing.pem"),
          DASHBOARD_TLS_KEY_FILE: path.join(fixture.root, "missing.key"),
        },
      }),
    /cannot be read/,
  );

  // A data directory that is not writable is caught before listening.
  const blocked = path.join(fixture.root, "not-a-directory");
  await writeFile(blocked, "file", "utf8");
  assert.throws(
    () => checkRuntimePaths({ dataDir: path.join(blocked, "data"), outRoot: fixture.outRoot }),
    /DASHBOARD_DATA_DIR/,
  );

  const real = spawnSync(
    process.execPath,
    ["apps/dashboard/server/server.mjs"],
    {
      cwd: projectRoot,
      encoding: "utf8",
      env: { ...process.env, DASHBOARD_PORT: "eighty", DASHBOARD_AUTH_HASH: "", DASHBOARD_HOST: "127.0.0.1" },
      timeout: 20_000,
    },
  );
  assert.equal(real.status, 1, `The server must exit 1 on bad configuration.\n${real.stderr}`);
  assert.match(real.stderr, /Dashboard could not start: DASHBOARD_PORT must be a whole number/);
  assert.equal(real.stdout.includes("PRODUCTION CONTROL CENTRE"), false);
});
