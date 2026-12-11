# Media persistence and storage

Status: local library implemented and verified; runner cache wired into the
workflow (not triggered); no cloud bucket is used. Cloudflare R2 is explicitly
out of scope.

## Why

GitHub-hosted runners are ephemeral. The failed assumption to avoid is that
`assets/footage/` survives between runs — the previous pipeline re-searched and
re-downloaded the same Pexels clips on every dispatch, spending API quota and
time for zero new content.

## Free options evaluated (December 2026)

| Option | Free allowance | Card | Retention / caveats |
| --- | --- | --- | --- |
| **GitHub Actions cache** | 10 GB per repository | no | Entries evicted after 7 days without access; LRU eviction above 10 GB |
| GitHub Actions artifacts | 500 MB on Free (shared with Packages) | no | Retention is per-upload (we use 3 days) |
| GitHub Releases assets | Repo hosting limits | no | Public download URLs; awkward for binary churn |
| **Supabase Storage** | 1 GB storage, 50 MB/file, 5 GB egress (+5 GB cached) | no | Free projects pause after 1 week of inactivity; 2 active projects |
| **Backblaze B2** | 10 GB always free, 3× stored egress | no | Needs an account + application key; S3-compatible |
| Cloudflare R2 | 10 GB-month | **yes** | Excluded by project rule — do not touch the existing bucket |
| Tigris | 5 GB-month | no | Smaller free tier than B2 |

Measured working set: **13 clips / 130.6 MB**, roughly 10 MB per 1080×1920 clip.
The 10 GB cache therefore holds roughly **1,000 clips**, or about 75 clips per
gigabyte — years of preview production at 6 downloads per run if content is
reused.

## Implemented design

`services/content-engine/src/media-library.mjs` is a content-addressed,
metadata-preserving store at `assets/library/`:

```
assets/library/
  index.json                 # key -> { filename, category, bytes, sha256, metadata, uses, lastSeenAt }
  skincare/Pexels-4351016.mp4
```

- **Identity**: `pexels:<id>` when the video id is known, otherwise the first
  32 hex chars of the SHA-256 of the file.
- **Dedupe**: an entry is skipped when key, byte size and full hash match, so
  re-indexing is cheap and idempotent.
- **Merge, not rebuild**: indexing preserves entries for categories that are not
  part of the current run, including `storedAt` and `uses`. Only entries whose
  library file is missing, outside the library, or structurally invalid are
  pruned.
- **Provenance**: the complete acquisition metadata record (creator, source URL,
  licence, review status) travels with the clip.
- **Restore**: `restore --category skincare` verifies each file's SHA-256 before
  copying it back into `assets/footage/skincare/`, then merges missing metadata
  even when the footage file already exists.
- **Recovery**: a corrupt or future-version `index.json` is rejected with a
  warning; the index is rebuilt without deleting library files.
- **Bound**: `prune --keep <n>` removes least-recently-used clips.

Pipeline integration (`media-pipeline.mjs`):

1. **Stage 0 — library restore** (optional; a cold cache is not an error).
2. Stages 1–7 unchanged, plus **stage 7b — face zones** for the selected clips.
3. **Stage 8 — render**, then **stage 9 — library index**.

Workflow: `actions/cache/restore@v4` and `actions/cache/save@v4` use the indexed
content hash (`media-library-${{ hashFiles('assets/library/index.json') }}`)
with the `media-library-` restore prefix. Unchanged libraries reuse one cache
entry instead of writing a new archive every run; new clips produce a new key.
This does not alter render output.

## Why not a cloud bucket now

- R2 is off-limits by project rule.
- Supabase's 1 GB free tier plus a 50 MB per-file cap and inactivity pausing is
  a real operational constraint; it buys nothing over a 10 GB runner cache for
  preview work.
- B2's 10 GB is the best free long-term option if durability across machines is
  required, but it adds an account, keys and a sync step. That is a Phase 5
  decision, not a preview requirement.
- Caches are **not backups**: they are evictable and repo-scoped. Accepted for
  reproducible previews; not accepted for "the only copy of a licensed asset".

## Limits and failure behaviour

- A missing/corrupt index logs a warning and continues with an empty library.
- Restore never overwrites an existing footage file.
- Library writes are atomic (temp file + rename) so an interrupted run cannot
  leave half-written JSON.
- The workflow cache is best-effort: a cache miss simply means re-downloading.

## Next step

When long-term durability is needed, add a sync command for B2 (10 GB free,
S3-compatible) with per-object checksums, and keep the local library as the
working cache. Do not enable a bucket without explicit approval; do not use the
existing R2 bucket.
