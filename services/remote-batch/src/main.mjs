/**
 * CLI entry point for the remote batch runner.
 *
 * Modes
 *   --check        validate configuration and the state branch, do nothing else
 *   --status       print vault status and queue summary, no secrets
 *   --rotate-keys  re-seal vault entries from OAUTH_VAULT_KEY_PREVIOUS
 *   --once         run one batch (the default when no flag is given)
 *
 * The runner reuses the existing pipeline. `runCampaign` spawns the real
 * `services/orchestrator/src/campaign.mjs`. `publish` calls the real
 * `executePublication` gate, which still refuses every upload in this phase.
 */

import { spawn } from "node:child_process";
import { readdir, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readConfig, describeConfig } from "./config.mjs";
import { createKvClient } from "./kv-client.mjs";
import { createVault } from "./vault.mjs";
import { createGitState } from "./git-state.mjs";
import { createRunner } from "./runner.mjs";
import { createQuotaProbe } from "./quota.mjs";
import { createMediaPublisher, prepareMediaInput } from "./media-publish.mjs";
import { createBatchOAuth, createTokenProvider } from "./token-provider.mjs";
import { executePublication } from "../../publisher/src/execution.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, "..", "..", "..");
const CAMPAIGN_SCRIPT = path.join(PROJECT_ROOT, "services", "orchestrator", "src", "campaign.mjs");

export const DEFAULT_OUT_ROOT = path.join(PROJECT_ROOT, "exports", "remote-batch");
const DEFAULT_TIMEOUT_MS = 55 * 60 * 1000;

function log(message) {
  process.stdout.write(`${message}\n`);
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

async function newestVideo(directory) {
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
      const nested = await newestVideo(target);
      if (nested) files.push(nested);
    } else if (entry.isFile() && /\.(mp4|mov)$/i.test(entry.name)) {
      const info = await stat(target);
      files.push({ path: target, bytes: info.size, mtimeMs: info.mtimeMs });
    }
  }
  if (!files.length) return null;
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}

export function createCampaignProcess({ outRoot = DEFAULT_OUT_ROOT, timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn } = {}) {
  return async function runCampaignProcess({ campaign }) {
    if (!campaign?.brief || typeof campaign.brief !== "object") {
      return { status: "failed", reason: "The queued campaign has no brief." };
    }
    if (!/^[a-z0-9-]+$/i.test(String(campaign.campaignId ?? ""))) {
      return { status: "failed", reason: "The campaign id is not path-safe." };
    }

    const briefDir = path.join(outRoot, ".briefs");
    await mkdir(briefDir, { recursive: true });
    const briefPath = path.join(briefDir, `${campaign.campaignId}.json`);
    await writeFile(briefPath, `${JSON.stringify(campaign.brief, null, 2)}\n`, "utf8");

    return new Promise((resolve) => {

      const args = [CAMPAIGN_SCRIPT, "--brief", briefPath, "--out", outRoot];
      if (campaign.options?.creative !== false) args.push("--creative");
      if (campaign.options?.acquire) args.push("--acquire");
      if (campaign.options?.offline) args.push("--offline");

      const child = spawnImpl(process.execPath, args, {
        cwd: PROJECT_ROOT,
        windowsHide: true,
        env: process.env,
      });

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

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
      }, timeoutMs);

      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ status: "failed", reason: `The campaign process did not start: ${error.message}` });
      });

      child.on("close", async (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          resolve({ status: "failed", reason: `The campaign process exited with code ${code}. ${tail.slice(-3).join(" | ")}` });
          return;
        }
        const video = await newestVideo(path.join(outRoot, String(campaign.campaignId)));
        resolve({
          status: "succeeded",
          render: video
            ? { path: video.path, bytes: video.bytes, campaignId: campaign.campaignId }
            : null,
          log: tail.slice(-5),
        });
      });
    });
  };
}

function optionalNumber(value) {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Publication preparation and the existing gate.
 *
 * Token refresh and media preparation run before the gate so each platform
 * receives the right input. The gate is still closed by code: it returns a
 * refusal and no platform publication call is made. No token is returned.
 */
export async function publishThroughGate({ publication }, { mediaPublisher = null, tokenProvider = null } = {}) {
  const platform = publication?.platform;
  const prepReasons = [];

  let credential = null;
  if (tokenProvider) {
    credential = await tokenProvider.ensure(platform);
    if (!credential?.ok) {
      prepReasons.push(`Credential not ready: ${credential?.reason ?? "unknown reason"}`);
    }
  }

  const prepared = await prepareMediaInput({
    platform,
    render: publication?.render,
    campaignId: publication?.campaignId,
    mediaPublisher,
  });

  let mediaInput = null;
  if (prepared.error) {
    prepReasons.push(`Media not ready: ${prepared.error}`);
  } else if (prepared.kind === "url") {
    mediaInput = {
      platform,
      kind: "url",
      bytes: prepared.bytes,
      contentType: prepared.contentType,
      lifetimeSeconds: prepared.lifetimeSeconds,
      kvRetentionSeconds: prepared.kvRetentionSeconds,
      urlExpiresAt: prepared.urlExpiresAt,
      transport: prepared.transport,
    };
  } else {
    mediaInput = {
      platform,
      kind: "file",
      path: prepared.path,
      bytes: prepared.bytes,
      contentType: prepared.contentType,
      transport: prepared.transport,
    };
  }

  const publicMediaUrl = platform === "instagram" && prepared.kind === "url" ? prepared.url : null;
  const result = await executePublication({
    publication: {
      ...publication,
      mediaInput,
      approval: publication.approval ?? null,
      validation: publication.validation ?? { status: "not_run" },
    },
    adapter: null,
    ledger: null,
    publicMediaUrl,
    confirmed: false,
  });

  return {
    published: false,
    blocked: result.blocked !== false,
    reasons: [...new Set([...(result.reasons ?? ["The publishing gate returned no reason."]), ...prepReasons])],
    livePublishingEnabled: result.livePublishingEnabled === true,
    mediaInput,
    credential: credential
      ? {
          ok: credential.ok === true,
          refreshed: credential.refreshed === true,
          needsReconnect: credential.needsReconnect === true,
          retryable: credential.retryable === true,
          code: credential.code ?? null,
        }
      : null,
  };
}

export async function buildRunner({ env = process.env, overrides = {} } = {}) {
  const parsed = readConfig(env);
  if (!parsed.ok) return { error: parsed };

  const config = parsed.config;
  const kv = createKvClient({
    accountId: config.cloudflare.accountId,
    namespaceId: config.cloudflare.kvNamespaceId,
    apiToken: config.cloudflare.apiToken,
    fetchImpl: overrides.fetchImpl,
  });

  const vault = createVault({
    kv,
    key: config.vaultKey,
    previousKeys: config.previousVaultKeys,
  });

  const state = createGitState({
    directory: overrides.stateDirectory ?? path.join(PROJECT_ROOT, ".studio-state"),
    branch: config.stateBranch,
    git: overrides.git ?? gitRunner,
    remote: overrides.remote ?? process.env.STUDIO_STATE_REMOTE ?? "origin",
  });

  const quotaProbe = createQuotaProbe({
    repository: config.repository,
    token: config.githubToken,
    fetchImpl: overrides.fetchImpl,
  });

  const now = overrides.now ?? (() => new Date());
  const mediaPublisher =
    config.mediaSigningKey && config.cloudflare.workerUrl
      ? createMediaPublisher({
          kv,
          signingKey: config.mediaSigningKey,
          workerBaseUrl: config.cloudflare.workerUrl,
          now,
          fetchImpl: overrides.fetchImpl,
        })
      : null;

  const oauth = createBatchOAuth({
    vault,
    workerBaseUrl: config.cloudflare.workerUrl,
    env,
    directory: overrides.oauthDirectory ?? path.join(os.tmpdir(), "studio-remote-batch-oauth"),
    fetchImpl: overrides.fetchImpl,
    now,
  });
  const tokenProvider = createTokenProvider({ vault, oauth, now });
  const publish =
    overrides.publish ??
    ((input) => publishThroughGate(input, { mediaPublisher, tokenProvider }));

  const runner = createRunner({
    state,
    leaseOwner: `run-${config.runId ?? Date.now()}`,
    leaseTtlMs: config.leaseTtlMs,
    quotaInput: async () => {
      const budget = await kv.measureBudget();
      const probe = await quotaProbe.read();
      return {
        actions: {
          usedMinutes: optionalNumber(env.STUDIO_ACTIONS_MINUTES_USED),
          includedMinutes: 2000,
          paymentMethodPresent: false,
        },
        kv: {
          usedBytes: budget.error ? 0 : budget.bytes,
          limitBytes: budget.limitBytes,
          writesUsed: Number(env.STUDIO_KV_WRITES_USED) || 0,
          writesLimit: 1000,
        },
        probe,
      };
    },
    runCampaign: overrides.runCampaign ?? createCampaignProcess({ outRoot: overrides.outRoot ?? DEFAULT_OUT_ROOT }),
    publish,
    now,
    dryRun: config.dryRun,
    limits: {
      perPlatformPerDay: config.dailyLimitPerPlatform,
      totalPerDay: config.dailyLimitTotal,
    },
    platforms: ["tiktok", "instagram", "youtube"],
    logger: overrides.logger ?? log,
  });

  return { config, kv, vault, state, mediaPublisher, tokenProvider, runner };
}

async function main(argv) {
  const flags = new Set(argv.slice(2));
  const parsed = readConfig(process.env);

  if (flags.has("--check")) {
    const description = describeConfig(process.env);
    log(JSON.stringify({
      mode: "check",
      configuration: { ok: parsed.ok, missing: parsed.ok ? [] : parsed.missing, reason: parsed.ok ? null : parsed.reason },
      presence: description.entries.map((entry) => `${entry.name}: ${entry.present ? "set" : "missing"}`),
      dryRun: String(process.env.STUDIO_BATCH_DRY_RUN ?? "1") !== "0",
      note: "Values are never printed.",
    }, null, 2));
    if (!parsed.ok) process.exitCode = 1;
    return;
  }

  if (!parsed.ok) {
    log(JSON.stringify({ status: "config_error", missing: parsed.missing, reason: parsed.reason }));
    process.exitCode = 1;
    return;
  }

  const built = await buildRunner({ env: process.env });
  if (built.error) {
    log(JSON.stringify({ status: "config_error", reason: built.error.reason }));
    process.exitCode = 1;
    return;
  }

  if (flags.has("--rotate-keys")) {
    const result = await built.vault.rotate(["tiktok", "instagram", "youtube"]);
    log(JSON.stringify({ status: "rotate", keyId: built.vault.keyId, results: result }, null, 2));
    return;
  }

  if (flags.has("--status")) {
    const statuses = await built.vault.statuses(["tiktok", "instagram", "youtube"]);
    const read = await built.state.readDocument("studio-state.json", null);
    log(JSON.stringify({
      status: "status",
      vault: statuses,
      queue: read.error
        ? { error: read.error }
        : {
            campaigns: (read.value?.queue?.campaigns ?? []).length,
            publications: Object.keys(read.value?.ledger ?? {}).length,
            paused: read.value?.paused?.status ?? null,
          },
      dryRun: built.config.dryRun,
    }, null, 2));
    return;
  }

  const report = await built.runner.runOnce();
  log(JSON.stringify(report, null, 2));
  if (report.status === "error" || report.status === "aborted") process.exitCode = 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main(process.argv).catch((error) => {
    log(JSON.stringify({ status: "fatal", reason: String(error?.message ?? error).slice(0, 300) }));
    process.exitCode = 1;
  });
}
