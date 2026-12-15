# Remote batch foundation — implementation report

Date: 14 December 2026
Scope: secure foundation only. No DNS change, no service registration, no billing, no account connection, no publication, no commit, no push.

---

## 1. Verdict on this step

The secure foundation is written and its unit tests pass: **83 of 83**.

It is **not** deployed, **not** connected to Cloudflare, **not** connected to any social account, and it has **not** published anything. Every claim below is a local test result. Where I have no evidence, this report says so.

Acceptance items G1–G8 from your brief:

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 1 | Full remote render with the PC off | **Not proven** | The Actions workflow exists but has never run. The campaign process path is untested end to end. |
| 2 | State restoration on a later run | **Partially proven** | Git state store, lease and CAS retry pass unit tests with a simulated remote. No real branch exists. |
| 3 | Media upload and public HTTPS retrieval | **Partially proven** | Worker media route passes 9 tests locally. No KV namespace and no Worker exist. |
| 4 | OAuth connection and token refresh | **Partially proven** | Callback, state validation, sealing and replay refusal pass 20 tests. Real platform exchange not run. |
| 5 | Real controlled publishing test | **Blocked by design** | `LIVE_POLICY.livePublishingEnabled` is false. The gate refused, as intended. |
| 6 | Duplicate prevention and retry recovery | **Proven in unit tests** | 12 idempotency tests, 10 runner tests. |
| 7 | Analytics retrieval | **Not started** | Existing `analytics-official.mjs` is unchanged and unused here. |
| 8 | Quota exhaustion pauses work | **Proven in unit tests** | 7 quota tests, 1 runner pause test. |

---

## 2. Files added

No existing application logic was edited. Two tracked files changed: `.gitignore` (one rule) and this report.

```
services/remote-batch/
  package.json              test and CLI scripts
  .env.example              every variable, no values
  src/config.mjs            fail-closed config, presence-only reporting
  src/kv-client.mjs         Cloudflare KV client, 25 MiB and 1 GiB guards
  src/vault.mjs             AES-256-GCM OAuth vault in KV, rotation, recovery
  src/git-state.mjs         state branch, atomic updates, durable lease
  src/quota.mjs             free-quota governor, 90 % stop rule
  src/limits.mjs            daily limits per brand and platform, UTC
  src/idempotency.mjs       publication ledger, no duplicate post
  src/runner.mjs            headless batch entry point
  src/main.mjs              CLI: --check, --status, --rotate-keys, --once
  worker/worker.mjs         media host + OAuth start/callback/status
  worker/wrangler.toml      Free plan config, no R2, no paid add-on
  src/*.test.mjs            8 test files, 83 tests

.github/workflows/studio-batch.yml    scheduled batch, dry run by default
deploy/audit-source.mjs               read-only source allowlist audit
```

The runner calls the existing code, it does not copy it:

- `createCampaignProcess` spawns the real `services/orchestrator/src/campaign.mjs` with the same arguments the dashboard uses.
- `publishThroughGate` calls the real `executePublication` in `services/publisher/src/execution.mjs`, so the closed publishing gate still applies.

---

## 3. Test results

```
node --test services/remote-batch/src/*.test.mjs
tests 83   pass 83   fail 0
```

| File | Tests | What it proves |
|---|---|---|
| `vault.test.mjs` | 8 | Round trip, no clear-text token in KV, status leaks nothing, wrong key gives `needs_reauth` without deleting, tamper fails, rotation re-seals and the old key stops working, refresh keeps the old refresh token |
| `git-state.test.mjs` | 8 | Document round trip, conditional no-write, corrupt document quarantined and never overwritten, lease exclusive, expired lease taken over, stale owner cannot release, rejected push retried, contention reported |
| `kv-client.test.mjs` | 9 | 25 MiB refused before the request, token only in the auth header, error message redacted, 503 retried three times, 404 treated as absent, budget summed across pages, over-budget write refused, write counter accurate |
| `quota.test.mjs` | 7 | 90 % stop for minutes, storage and daily writes, payment-method refusal, ratio cannot be set to 1 or more, run refused when minutes cannot cover it |
| `limits.test.mjs` | 9 | UTC day, per-platform cap, brand total cap, definite failure returns the slot, unknown outcome keeps the slot, input never mutated |
| `idempotency.test.mjs` | 12 | Stable id, published is never re-sent, missing platform id becomes reconcile, in-flight is not restarted, stale claim reconciled, definite failure retried, unknown failure reconciled, attempt limit, summary |
| `runner.test.mjs` | 10 | Quota pause keeps the queue, second owner does nothing, render then gate refusal, failure requeued, third failure marked failed but kept, published never re-sent, daily limit defers, dry run starts nothing, lease released, corrupt state aborts without writing |
| `worker.test.mjs` | 20 | Media served with integrity headers, HEAD, expired 410, bad signature 403, size 409, hash 409, missing 404, POST 405, OAuth start, single-use state, cross-platform state refused, expired state 410, redirect mismatch refused before any call, sealed entry with no clear text, replay refused, failed identity stores nothing |

**Two defects were found and fixed while testing.**

1. A product defect: `evaluateQuota` accepted a stop ratio of 2, which silently disabled the 90 % guard. It now rejects any ratio outside (0, 1).
2. A test defect: the media tamper test could replace a signature character with the same character, so it passed for the wrong reason. It now always changes the first signature character. The suite passed three times in a row after the fix.

No other check was run. I did not run the existing Phase 8.1 test suites because no Phase 8.1 file changed.

---

## 4. Security design (correction A and B)

- **Nothing sensitive is committed.** The vault lives in Cloudflare KV, ciphertext only. `.env` files and `*.key` stay out of Git; the audit refuses them.
- **Keys stay in secrets.** `OAUTH_VAULT_KEY` and `MEDIA_SIGNING_KEY` are GitHub Actions secrets. Key rotation uses `OAUTH_VAULT_KEY_PREVIOUS` and `--rotate-keys`.
- **One unavoidable exception, stated plainly.** The Worker must seal a token at the callback before it can say "connected", so it needs the vault key too. That key therefore exists as a **Worker secret** as well as an Actions secret. It is not in Git. The alternative, passing a plaintext token from the Worker to GitHub for sealing, is worse. If you reject this exception, OAuth callbacks must move back to the dashboard, which must then be online.
- **Token refresh.** `vault.replaceAfterRefresh` keeps the old refresh token when the provider does not return a new one, and `reveal` reports `expired` and `refreshable` so a refresh is explicit.
- **Recovery.** A corrupt or undecryptable entry is never deleted. It is reported as `needs_reauth`, which means "reconnect this account".
- **No secret in output.** `--check` prints presence and length only. Error messages from Cloudflare are redacted against the token value; a test asserts this.
- **Cloudflare token scope.** Use one API token limited to `Workers KV Storage: Edit` and `Workers Scripts: Edit` for the one account. Do not create a global key.
- **OAuth callback.** `start` creates 32 random bytes of state with a 10-minute KV TTL. `callback` deletes the state before exchanging the code, so a replay fails. It checks platform, expiry, redirect URI, the exchanged token, and the account identity. Nothing is stored until identity succeeds.

---

## 5. Campaign runner and idempotency (correction C)

- Order: quota → lease → daily limit → claim → render → publish.
- The claim is written **before** the process starts. A crash leaves `running`, and the next run sees a stale claim instead of starting a second campaign.
- A failed campaign returns to `queued` with `nextAttemptAt` and `lastError`. The third failure sets `failed` and **keeps the record**. No queued campaign is deleted anywhere in the code.
- Duplicate protection uses a deterministic id, `sha256(brand|platform|campaignId|slot)`. A published record is never sent again.
- An unknown outcome becomes `needs_reconcile`, not a retry. Only a definite failure may retry, and the attempt limit is 3.
- Limits: 1 post per brand per platform per day, 5 per brand per day, UTC. A blocked or failed call returns its slot.
- `concurrency: studio-batch` in the workflow plus the lease in the state branch give two independent guards.

---

## 6. Media (correction D)

- The Worker validates the existing token format from `services/publisher/src/media-delivery.mjs`: id, expiry, HMAC-SHA256 with the media key.
- It checks signature, expiry, 25 MiB cap, stored size, SHA-256 integrity and an allowed content type.
- Default TTL is 15 minutes and the maximum is 1 hour, from the existing module. **This is too short for Instagram** when processing is delayed, because the container is polled after the fetch. Raise the TTL to 3600 s for Instagram and keep the KV TTL at least 6 hours so a retry can fetch again.
- Cleanup is automatic: every media value is written with a KV `expirationTtl`, so expiry deletes it. The 1 GiB budget is checked before each write.

---

## 7. Git audit (correction F)

Fresh `git status --porcelain=v1 -uall`: **308 entries**.

| Decision | Count | Meaning |
|---|---|---|
| Include | 213 | Production source, config, docs, workflows, `.gitignore` |
| Review | 4 | Deleted `PHASE-4*.md` reports. Kept out of the change until you confirm |
| Exclude | 91 | `exports/`, `apps/dashboard/data/`, `.cloud-preview/`, media, keys, `.env` files |

Restated from the tree: `apps/dashboard/`, `services/orchestrator/`, `services/publisher/`, `services/intelligence/`, `deploy/` are still untracked. The remote design cannot work until they are in the repository.

**No branch was created, nothing was staged, nothing was committed, nothing was pushed.** I chose to stop at the review point: the 25 modified tracked files have diffs I have not read line by line, and committing them as "the source" would mix unfinished work into the deployment commit.

Regenerate the audit any time:

```bash
node deploy/audit-source.mjs          # report only
node deploy/audit-source.mjs --stage  # prepare the index for review, still no commit
```

---

## 8. Remaining blockers

1. **Source is not in Git.** Blocks every GitHub path. Needs your approval to commit and push.
2. **No Cloudflare account resources.** Three KV namespaces and one Worker do not exist. Creating them is free and needs no card, but it is a service registration, which you told me not to do.
3. **No tunnel or public hostname.** The Worker runs on `<name>.workers.dev`, which is public HTTPS without DNS. `media.britechapps.com` would need one DNS record later.
4. **Publishing gate is closed.** `LIVE_POLICY.livePublishingEnabled` is false. Opening it is a code change with your approval, and it must come after acceptance items 1–4 pass.
5. **OAuth apps are not configured.** Client secrets and redirect URIs must be set in each platform console.
6. **Instagram TTL.** Raise the media TTL to 3600 s for Instagram before the first real post (see section 6).
7. **The state branch does not exist.** The runner creates it on the first real run, or you can create it empty.
8. **Analytics.** Not implemented in the batch path. Existing official analytics code is unchanged.

---

## 9. Exact next actions

Step 1 — review the source audit, then prepare the commit (not pushed):

```bash
node deploy/audit-source.mjs
node deploy/audit-source.mjs --stage
git diff --cached --stat
git switch -c deploy/remote-batch
git commit -m "feat(remote-batch): secure foundation for zero-cost remote operation"
```

Step 2 — create the Cloudflare resources (free, no card). Needs your go-ahead:

```bash
npx wrangler kv namespace create STUDIO_MEDIA
npx wrangler kv namespace create STUDIO_VAULT
npx wrangler kv namespace create STUDIO_OAUTH_STATE
```

Step 3 — generate the two keys locally and never commit them:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Step 4 — add the GitHub Actions secrets listed in `services/remote-batch/.env.example`.

Step 5 — prove the local path before any deploy:

```bash
cd services/remote-batch
node --test src/*.test.mjs
node src/main.mjs --check
```

Step 6 — deploy the Worker to `workers.dev` only, then test it:

```bash
cd services/remote-batch/worker
npx wrangler deploy
curl -s https://<worker>.workers.dev/healthz
```

Step 7 — first real batch run, dry run, with the PC off:

```bash
gh workflow run studio-batch.yml -f dry_run=true
gh run watch
```

Step 8 — only after steps 5–7 pass: OAuth connect, then media retrieval, then one controlled post with your approval.

---

## 10. Free quota position

| Resource | Free allowance | Used now | Charged? |
|---|---|---|---|
| GitHub Actions, private repo | 2,000 min / month | 0 by this work | No card, usage stops |
| Cloudflare KV | 1 GiB, 100 k reads/day, 1 k writes/day | 0 | No card |
| Cloudflare Workers | 100 k requests/day, 10 ms CPU | 0 | No card |
| Pexels API | 20 k requests/month | 0 | No card |
| R2 | — | — | **Not used. It needs a card.** |

The governor stops at 90 % of each allowance, keeps the queue, and cannot upgrade a plan. No code path in this work can create a charge.

---

## 11. What I did not do

- I did not commit, stage, push, reset or rebase anything.
- I did not create a branch, a KV namespace, a Worker or a DNS record.
- I did not connect an account or publish a post.
- I did not modify any Phase 8.1 logic, including the publishing gate.
- I did not run a cloud render. There is no evidence yet that the batch path renders a real campaign with the PC off.
