/**
 * Environment contract for the remote batch runner.
 *
 * Two rules, both enforced here:
 *  1. The runner fails closed. A missing required value stops the run before
 *     any campaign work, any Cloudflare call and any publishing decision.
 *  2. Secrets are named, never valued. `describeConfig` returns presence and
 *     length only, so a report or a log line can never leak a value.
 */

const REQUIRED = Object.freeze([
  "GITHUB_REPOSITORY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_KV_NAMESPACE_ID",
  "OAUTH_VAULT_KEY",
]);

const OPTIONAL = Object.freeze([
  "GITHUB_TOKEN",
  "GITHUB_RUN_ID",
  "CLOUDFLARE_MEDIA_WORKER_URL",
  "OAUTH_VAULT_KEY_PREVIOUS",
  "MEDIA_SIGNING_KEY",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "META_APP_ID",
  "META_APP_SECRET",
  "YOUTUBE_CLIENT_ID",
  "YOUTUBE_CLIENT_SECRET",
  "PEXELS_API_KEY",
]);

const SECRETS = Object.freeze([
  "GITHUB_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "OAUTH_VAULT_KEY",
  "OAUTH_VAULT_KEY_PREVIOUS",
  "MEDIA_SIGNING_KEY",
  "TIKTOK_CLIENT_SECRET",
  "META_APP_SECRET",
  "YOUTUBE_CLIENT_SECRET",
  "PEXELS_API_KEY",
]);

function number(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function decodeKey(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return { error: "Key value is empty." };

  let buffer;
  try {
    buffer = Buffer.from(raw, "base64");
  } catch {
    return { error: "Key value is not valid base64." };
  }

  if (buffer.length !== 32) {
    return { error: `Key must decode to 32 bytes, received ${buffer.length}.` };
  }
  return { key: buffer };
}

export function readConfig(env = process.env) {
  const missing = REQUIRED.filter((name) => !String(env[name] ?? "").trim());
  if (missing.length) {
    return { ok: false, missing, reason: "Required configuration is missing." };
  }

  const vaultKey = decodeKey(env.OAUTH_VAULT_KEY);
  if (vaultKey.error) {
    return { ok: false, missing: [], reason: `OAUTH_VAULT_KEY: ${vaultKey.error}` };
  }

  const previous = String(env.OAUTH_VAULT_KEY_PREVIOUS ?? "").trim()
    ? decodeKey(env.OAUTH_VAULT_KEY_PREVIOUS)
    : null;
  if (previous?.error) {
    return { ok: false, missing: [], reason: `OAUTH_VAULT_KEY_PREVIOUS: ${previous.error}` };
  }

  const rawMediaKey = String(env.MEDIA_SIGNING_KEY ?? "").trim();
  const mediaKey = rawMediaKey ? decodeKey(rawMediaKey) : null;
  if (mediaKey?.error) {
    return { ok: false, missing: [], reason: `MEDIA_SIGNING_KEY: ${mediaKey.error}` };
  }

  const ratio = Number(env.STUDIO_QUOTA_STOP_RATIO);

  return {
    ok: true,
    config: {
      repository: String(env.GITHUB_REPOSITORY).trim(),
      githubToken: String(env.GITHUB_TOKEN ?? "").trim() || null,
      runId: String(env.GITHUB_RUN_ID ?? "").trim() || null,
      stateBranch: String(env.STUDIO_STATE_BRANCH ?? "studio-state").trim(),
      leaseTtlMs: number(env.STUDIO_LEASE_TTL_MS, 5_400_000),
      cloudflare: {
        accountId: String(env.CLOUDFLARE_ACCOUNT_ID).trim(),
        apiToken: String(env.CLOUDFLARE_API_TOKEN).trim(),
        kvNamespaceId: String(env.CLOUDFLARE_KV_NAMESPACE_ID).trim(),
        workerUrl: String(env.CLOUDFLARE_MEDIA_WORKER_URL ?? "").trim() || null,
      },
      vaultKey: vaultKey.key,
      previousVaultKeys: previous?.key ? [previous.key] : [],
      mediaSigningKey: mediaKey?.key ?? null,
      dryRun: String(env.STUDIO_BATCH_DRY_RUN ?? "1") !== "0",
      quotaStopRatio: Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? ratio : 0.9,
      dailyLimitPerPlatform: number(env.STUDIO_DAILY_LIMIT_PER_PLATFORM, 1),
      dailyLimitTotal: number(env.STUDIO_DAILY_LIMIT_TOTAL, 5),
      platforms: {
        tiktok: {
          clientKey: String(env.TIKTOK_CLIENT_KEY ?? "").trim() || null,
          clientSecret: String(env.TIKTOK_CLIENT_SECRET ?? "").trim() || null,
        },
        instagram: {
          clientKey: String(env.META_APP_ID ?? "").trim() || null,
          clientSecret: String(env.META_APP_SECRET ?? "").trim() || null,
        },
        youtube: {
          clientKey: String(env.YOUTUBE_CLIENT_ID ?? "").trim() || null,
          clientSecret: String(env.YOUTUBE_CLIENT_SECRET ?? "").trim() || null,
        },
      },
    },
  };
}

/** Presence report only. Safe for logs, reports and test output. */
export function describeConfig(env = process.env) {
  const rows = [...REQUIRED, ...OPTIONAL].map((name) => {
    const value = String(env[name] ?? "");
    return {
      name,
      secret: SECRETS.includes(name),
      present: value.length > 0,
      length: value.length,
    };
  });

  return {
    required: REQUIRED,
    optional: OPTIONAL,
    secrets: SECRETS,
    entries: rows,
    missingRequired: rows.filter((row) => REQUIRED.includes(row.name) && !row.present).map((row) => row.name),
  };
}
