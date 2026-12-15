/**
 * Deployment configuration validation for the dashboard.
 *
 * Every value that can stop a deployment is checked before the process opens a
 * port: port range, host, authentication hash format, TLS file pair, data and
 * output directories, the daily job limit and the proxy flag. A bad value
 * produces one clear message and a non-zero exit, never a partially started
 * service.
 */
import path from "node:path";
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from "node:fs";

import { isLoopbackHost } from "./auth.mjs";

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const SCRYPT_PATTERN = /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/;
const HOST_PATTERN = /^[A-Za-z0-9.:-]+$/;

function fail(message) {
  throw new ConfigError(message);
}

function readPort(value, fallback) {
  if (value === undefined || value === "") return fallback;
  if (!/^\d{1,5}$/.test(String(value))) fail(`DASHBOARD_PORT must be a whole number, not "${value}".`);
  const port = Number(value);
  if (port < 1 || port > 65535) fail(`DASHBOARD_PORT must be between 1 and 65535, not ${port}.`);
  return port;
}

function readDailyLimit(value) {
  if (value === undefined || value === "") return 0;
  if (!/^\d{1,4}$/.test(String(value))) {
    fail(`DASHBOARD_MAX_JOBS_PER_DAY must be a whole number of 0 or more, not "${value}".`);
  }
  return Number(value);
}

function readBooleanFlag(value, name) {
  if (value === undefined || value === "") return false;
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  fail(`${name} must be "1" or "0", not "${value}".`);
  return false;
}

function readFileOption(value, name) {
  if (!value) return null;
  const absolute = path.resolve(value);
  try {
    accessSync(absolute, constants.R_OK);
  } catch {
    fail(`${name} points to a file that cannot be read: ${absolute}`);
  }
  return absolute;
}

export function readConfig({ env = process.env, projectRoot, defaultPort = 4317 } = {}) {
  if (!projectRoot) fail("The dashboard configuration needs the project directory.");

  const port = readPort(env.DASHBOARD_PORT, defaultPort);
  const host = String(env.DASHBOARD_HOST || "127.0.0.1").trim();
  if (!host) fail("DASHBOARD_HOST must not be empty.");
  if (!HOST_PATTERN.test(host)) fail(`DASHBOARD_HOST is not a valid host name or address: "${host}".`);

  const authMode = String(env.DASHBOARD_AUTH || "").trim().toLowerCase();
  if (authMode && authMode !== "required" && authMode !== "optional") {
    fail('DASHBOARD_AUTH must be "required", "optional" or unset.');
  }

  const passwordHash = env.DASHBOARD_AUTH_HASH ? String(env.DASHBOARD_AUTH_HASH).trim() : null;
  if (passwordHash && !SCRYPT_PATTERN.test(passwordHash)) {
    fail(
      "DASHBOARD_AUTH_HASH is not a valid scrypt hash. " +
        "Generate one with: node apps/dashboard/scripts/hash-password.mjs",
    );
  }

  const authRequired = authMode === "required" || Boolean(passwordHash) || !isLoopbackHost(host);
  if (authRequired && !passwordHash) {
    fail(
      `Authentication is required for ${host}, but DASHBOARD_AUTH_HASH is not set. ` +
        "Generate one with: node apps/dashboard/scripts/hash-password.mjs",
    );
  }

  const certFile = readFileOption(env.DASHBOARD_TLS_CERT_FILE, "DASHBOARD_TLS_CERT_FILE");
  const keyFile = readFileOption(env.DASHBOARD_TLS_KEY_FILE, "DASHBOARD_TLS_KEY_FILE");
  const caFile = readFileOption(env.DASHBOARD_TLS_CA_FILE, "DASHBOARD_TLS_CA_FILE");
  if (Boolean(certFile) !== Boolean(keyFile)) {
    fail("HTTPS needs both DASHBOARD_TLS_CERT_FILE and DASHBOARD_TLS_KEY_FILE. Only one is set.");
  }
  if (caFile && !certFile) fail("DASHBOARD_TLS_CA_FILE is set without a certificate and key.");

  const dataDir = path.resolve(
    env.DASHBOARD_DATA_DIR || path.join(projectRoot, "apps", "dashboard", "data"),
  );
  const outRoot = path.resolve(env.DASHBOARD_OUT_ROOT || path.join(projectRoot, "exports", "campaigns"));

  if (path.relative(dataDir, outRoot) === "" || !path.relative(dataDir, outRoot).startsWith("..")) {
    fail("DASHBOARD_DATA_DIR and DASHBOARD_OUT_ROOT must be different directories, and output must not sit inside data.");
  }

  return {
    projectRoot,
    host,
    port,
    authRequired,
    passwordHash,
    username: String(env.DASHBOARD_AUTH_USER || "operator").trim() || "operator",
    trustProxy: readBooleanFlag(env.DASHBOARD_TRUST_PROXY, "DASHBOARD_TRUST_PROXY"),
    tls: certFile && keyFile ? { certFile, keyFile, caFile } : null,
    dataDir,
    outRoot,
    maxJobsPerDay: readDailyLimit(env.DASHBOARD_MAX_JOBS_PER_DAY),
  };
}

/**
 * Proves that the process can write to both state directories. This catches a
 * wrong mount, a read-only volume or a missing permission before listening.
 */
export function checkRuntimePaths({ dataDir, outRoot }) {
  for (const [label, directory] of [
    ["DASHBOARD_DATA_DIR", dataDir],
    ["DASHBOARD_OUT_ROOT", outRoot],
  ]) {
    try {
      mkdirSync(directory, { recursive: true });
    } catch (error) {
      fail(`${label} cannot be created: ${directory} (${error.code ?? error.message})`);
    }
    const probe = path.join(directory, `.write-check-${process.pid}`);
    try {
      writeFileSync(probe, "ok", "utf8");
    } catch (error) {
      fail(`${label} is not writable: ${directory} (${error.code ?? error.message})`);
    } finally {
      try {
        rmSync(probe, { force: true });
      } catch {
        // A leftover probe file is harmless and never part of a package.
      }
    }
  }
}
