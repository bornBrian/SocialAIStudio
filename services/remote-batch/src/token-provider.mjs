/**
 * Batch-path OAuth token refresh.
 *
 * This wires the tested publisher OAuth service into the headless batch runner.
 * It never returns or logs a token: callers receive only a readiness summary.
 *
 * Handles:
 *  - a valid token: no network call;
 *  - an expired, refreshable token: refresh and re-seal it in the vault;
 *  - a revoked or unrecoverable credential: report needsReconnect, keep the
 *    record for the operator and never print the token;
 *  - a provider that does not return a new refresh token: keep the existing
 *    refresh token.
 */

import { createOAuthService } from "../../publisher/src/oauth.mjs";
import { adapterFor, CREDENTIAL_ENV, PLATFORM_IDS } from "../../publisher/src/platforms.mjs";

const REAUTH_CODES = new Set([
  "invalid_grant",
  "invalid_token",
  "revoked",
  "access_denied",
  "unauthorized_client",
  "invalid_client",
  "no_refresh_token",
  "unauthorized",
  "not_configured",
  "not_connected",
  "token_corrupt",
]);

/** Adapt the remote KV vault to the shape the publisher OAuth service uses. */
export function createOAuthVaultAdapter(vault) {
  return {
    async reveal(platform) {
      const token = await vault.reveal(platform);
      if (!token) return null;
      if (token.status === "ok") return token;
      if (token.status === "needs_reauth") return { corrupt: true, reason: token.reason ?? "needs_reauth" };
      return null;
    },

    async put(platform, record) {
      if (typeof vault.replaceAfterRefresh === "function") {
        const existing = await vault.reveal(platform);
        if (existing?.status === "ok") return vault.replaceAfterRefresh(platform, record);
      }
      return vault.put(platform, record);
    },
  };
}

function safeReason(value, fallback) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 200) : fallback;
}

export function createTokenProvider({ vault, oauth, now = () => new Date(), refreshWindowMs = 120_000 } = {}) {
  if (!vault) throw new Error("createTokenProvider requires a vault.");
  if (!oauth || typeof oauth.getAccessToken !== "function") {
    throw new Error("createTokenProvider requires the OAuth service.");
  }

  return {
    async ensure(platform) {
      if (!PLATFORM_IDS.includes(platform)) {
        return { ok: false, code: "unknown_platform", needsReconnect: false, retryable: false, reason: `Unknown platform "${platform}".` };
      }

      const current = await vault.reveal(platform);
      if (current.status === "missing" || current.status === "not_connected") {
        return { ok: false, code: "not_connected", needsReconnect: true, retryable: false, reason: "No connected account. Connect the account first." };
      }
      if (current.status === "needs_reauth") {
        return {
          ok: false,
          code: "needs_reauth",
          needsReconnect: true,
          retryable: false,
          reason: "The stored credential cannot be used. Connect the account again.",
        };
      }
      if (current.status !== "ok") {
        return { ok: false, code: "vault_read_failed", needsReconnect: false, retryable: true, reason: "The credential store could not be read." };
      }

      const expiresAt = current.expiresAt ? new Date(current.expiresAt).getTime() : null;
      const expiring = expiresAt !== null && Number.isFinite(expiresAt) && expiresAt - now().getTime() <= refreshWindowMs;
      if (!expiring) {
        return {
          ok: true,
          status: "ok",
          refreshed: false,
          expiresAt: current.expiresAt ?? null,
          accountId: current.accountId ?? null,
          fingerprint: current.fingerprint ?? null,
        };
      }

      const refreshed = await oauth.getAccessToken(platform, { forceRefresh: true });
      if (refreshed?.error) {
        const code = String(refreshed.code ?? "refresh_failed");
        const message = String(refreshed.error ?? "");
        const needsReconnect =
          REAUTH_CODES.has(code) ||
          refreshed.status === 401 ||
          /invalid_grant|invalid_token|revoked|access_denied|unauthorized/i.test(message);
        return {
          ok: false,
          code,
          needsReconnect,
          retryable: !needsReconnect && (refreshed.status ?? 0) >= 500,
          reason: safeReason(message, "The credential could not be refreshed."),
        };
      }

      const next = await vault.reveal(platform);
      if (next.status !== "ok") {
        return {
          ok: false,
          code: next.status === "needs_reauth" ? "needs_reauth" : "vault_read_failed",
          needsReconnect: next.status === "needs_reauth",
          retryable: next.status !== "needs_reauth",
          reason: "The refreshed credential could not be read from the vault.",
        };
      }

      return {
        ok: true,
        status: "ok",
        refreshed: true,
        expiresAt: next.expiresAt ?? null,
        accountId: next.accountId ?? refreshed.accountId ?? null,
        fingerprint: next.fingerprint ?? null,
      };
    },
  };
}

/**
 * Build the OAuth service for the batch runner. The redirect URI is not used
 * for a refresh, but the shared config reader requires one, so the Worker
 * callback URL is supplied when the environment does not set it.
 */
export function createBatchOAuth({ vault, workerBaseUrl = null, env = process.env, directory, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const base = workerBaseUrl ? String(workerBaseUrl).replace(/\/+$/, "") : null;
  const oauthEnv = { ...env };
  for (const platform of PLATFORM_IDS) {
    const names = CREDENTIAL_ENV[platform];
    if (base && !String(oauthEnv[names.redirectUri] ?? "").trim()) {
      oauthEnv[names.redirectUri] = `${base}${adapterFor(platform).auth.redirectPath}`;
    }
  }
  return createOAuthService({
    directory,
    vault: createOAuthVaultAdapter(vault),
    env: oauthEnv,
    fetchImpl,
    now,
  });
}
