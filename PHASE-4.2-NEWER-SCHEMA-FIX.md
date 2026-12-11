# SOCIAL AI STUDIO — PHASE 4.2: NEWER-SCHEMA DATA-PRESERVATION FIX

Baseline: current Phase 4.1 working tree (uncommitted)
Scope: audit blocker B1 (newer-index overwrite) and B2 (report claim) only.
Date: 2026-12-12
Result: **fixed and verified. 63/63 tests pass.**

---

## 1. Code change — `services/content-engine/src/media-library.mjs`

`readIndexSafe` now returns three distinct recoveries instead of conflating
newer schemas with corruption:

| Condition | `recovered` | `unsupported` | Behavior |
| --- | --- | --- | --- |
| No index yet | `false` | `false` | Empty index, normal first run |
| Malformed/invalid JSON | `true` | `false` | Rebuild from footage; files untouched |
| `schemaVersion > 1` | `false` | `true` | Index and files untouched |

`validateLibraryIndex` marks a newer schema with `unsupported: true`, and
`indexLibrary` returns early before creating the merge object, ingesting,
pruning or writing:

```js
if (unsupported) {
  return {
    added: 0, skipped: 0, total: 0,
    index: null, pruned: [],
    recovered: false, unsupported: true,
    skippedWrite: true,
    recoveryReason: reason,   // "schemaVersion N is newer than supported 1"
  };
}
```

The `index` CLI command warns and exits 0 without touching the file:

> `Index not updated: schemaVersion 2 is newer than supported 1. The existing index and library files were left untouched.`

Stage 9 therefore continues the pipeline (render already finished) but performs
no index mutation. Malformed-index recovery is unchanged and still never
deletes library files; only an entry-level prune can unlink.

## 2. Regression test — `services/content-engine/src/media-library.test.mjs`

New test **“a newer index schema is never rewritten or pruned”**:

1. indexes a real two-clip fixture through `indexLibrary`;
2. rewrites the index with `schemaVersion + 1` preserving valid entries;
3. captures the exact serialized bytes;
4. reruns the real `indexLibrary()` path over both footage files;
5. asserts `unsupported: true`, `skippedWrite: true`, `added: 0`, `pruned: []`;
6. asserts the index file is **byte-for-byte identical**;
7. asserts both library files still exist with original content;
8. asserts `readIndexSafe` reports `unsupported: true, recovered: false`.

The existing malformed-JSON test now also asserts `unsupported: false` and
continues to assert safe rebuild without deleting files.

## 3. Report correction — `PHASE-4.1-RELEASE-CORRECTIONS.md`

- P0-2 bullet now says malformed JSON is rebuilt without deleting files, while
  a newer schema is **left completely untouched (no write, no prune)**.
- P2 #12 now states `indexLibrary` refuses to write or prune for a newer schema
  and leaves its bytes unchanged, with regression coverage.

No claim beyond what the test establishes.

## 4. Verification

```
node --check services/content-engine/src/media-library.mjs          → OK
node --check services/content-engine/src/media-library.test.mjs     → OK
cd services/content-engine && node --test src/*.test.mjs            → 36/36 pass, 0 fail, 0 skip
cd apps/renderer && node --test src/lib/*.test.mjs                  → 27/27 pass, 0 fail, 0 skip
git diff --check                                                    → clean
```

**63 tests total**, up from 62.

Real library untouched by the work: `assets/library/index.json` mtime unchanged,
`stats` reports 13 clips / 130.6 MB. No Pexels requests, renders, or pipeline
executions were performed.

## 5. Files changed in Phase 4.2

```
services/content-engine/src/media-library.mjs
services/content-engine/src/media-library.test.mjs
PHASE-4.1-RELEASE-CORRECTIONS.md
PHASE-4.2-NEWER-SCHEMA-FIX.md   (this report)
```

Nothing else was modified. No staging, commit, push, dispatch, workflow,
renderer, brand, cache or environment changes.

## 6. Remaining note

`restore` and `stats` still read a newer-schema index as an empty index (they
warn only for malformed recovery). They do not write, so no data is lost; this
was outside the audit's B1 write/prune requirement and is not changed here.
