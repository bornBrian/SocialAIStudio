/**
 * Dashboard entry point.
 *
 *   node apps/dashboard/server/server.mjs
 *   DASHBOARD_PORT=4317 node apps/dashboard/server/server.mjs
 *
 * Local mode listens on loopback and needs no credentials. A non-loopback bind
 * requires DASHBOARD_AUTH_HASH; otherwise the process refuses to start. TLS is
 * enabled when DASHBOARD_TLS_CERT_FILE and DASHBOARD_TLS_KEY_FILE are set.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createDashboard } from "./app.mjs";
import { readConfig, checkRuntimePaths, ConfigError } from "./config.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

// Every deployment value is validated before a port is opened. A bad
// configuration stops the process with one clear message.
let config;
try {
  config = readConfig({ env: process.env, projectRoot });
  checkRuntimePaths({ dataDir: config.dataDir, outRoot: config.outRoot });
} catch (error) {
  const detail = error instanceof ConfigError ? error.message : `unexpected error: ${error.message}`;
  console.error(`Dashboard could not start: ${detail}`);
  console.error("Check the environment file in deploy/free-vm/social-ai-studio.env.example.");
  process.exit(1);
}

const { dataDir, outRoot, port, host, passwordHash, authRequired, tls: tlsFiles, maxJobsPerDay } = config;

let dashboard;
try {
  dashboard = await createDashboard({
    projectRoot,
    dataDir,
    outRoot,
    auth: {
      required: authRequired,
      passwordHash,
      username: config.username,
      trustProxy: config.trustProxy,
    },
    tls: tlsFiles,
    maxJobsPerDay,
  });
} catch (error) {
  console.error(`Dashboard could not start: ${error.message}`);
  process.exit(1);
}

const scheme = tlsFiles ? "https" : "http";
const address = await dashboard.start({ port, host }).catch(async (error) => {
  await dashboard.close().catch(() => {});
  console.error(`Dashboard could not listen on ${host}:${port}: ${error.message}`);
  process.exit(1);
});

console.log("");
console.log("SOCIAL AI STUDIO - PRODUCTION CONTROL CENTRE");
console.log("--------------------------------------------");
console.log(`Control centre: ${scheme}://${host}:${address.port}`);
console.log(`Authentication: ${dashboard.auth.enabled ? `required (${dashboard.auth.username})` : "local-open on loopback"}`);
console.log(`Queue limit: ${maxJobsPerDay > 0 ? `${maxJobsPerDay} jobs per 24 hours` : "no daily cap"}`);
console.log(`Data directory: ${dataDir}`);
console.log(`Campaign output: ${outRoot}`);
console.log("Publishing: DISABLED | Scheduling: DISABLED | Live uploads: NONE");
console.log("Press Ctrl+C to stop.");
console.log("");

let closing = false;

async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${signal} received; closing the control centre.`);

  // The queue persists final state, stops accepting work and gives the active
  // child a bounded chance to terminate. Partial output is not deleted.
  await dashboard.close().catch((error) => {
    console.error(`Shutdown did not complete cleanly: ${error.message}`);
  });
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
