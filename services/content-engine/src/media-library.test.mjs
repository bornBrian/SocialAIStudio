import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  copyFile,
  mkdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";

import {
  createEmptyIndex,
  indexLibrary,
  ingestFile,
  readIndexSafe,
  restoreCategory,
  validateLibraryIndex,
  LIBRARY_SCHEMA_VERSION,
} from "./media-library.mjs";

const testRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "tmp",
  "media-library-test",
);

const paths = {
  root: testRoot,
  libraryDir: path.join(testRoot, "library"),
  indexFile: path.join(testRoot, "library", "index.json"),
  metadataFile: path.join(testRoot, "asset-metadata.json"),
  footageAll: path.join(testRoot, "footage-all"),
  footageSkincare: path.join(testRoot, "footage-skincare"),
  restoreFootage: path.join(testRoot, "restore-footage"),
  restoreMetadata: path.join(testRoot, "restore-metadata.json"),
};

async function writeFixture() {
  await rm(testRoot, { recursive: true, force: true });

  for (const [relative, content] of [
    ["footage-all/skincare/one.mp4", "skincare-bytes"],
    ["footage-all/technology/two.mp4", "technology-bytes"],
    ["footage-skincare/skincare/one.mp4", "skincare-bytes"],
  ]) {
    const file = path.join(testRoot, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }

  const metadata = {
    schemaVersion: 1,
    assets: [
      { pexelsVideoId: 1, filename: "one.mp4", category: "skincare", sourceUrl: "https://example.com/1" },
      { pexelsVideoId: 2, filename: "two.mp4", category: "technology", sourceUrl: "https://example.com/2" },
    ],
  };

  await writeFile(paths.metadataFile, JSON.stringify(metadata, null, 2));
  await writeFile(paths.restoreMetadata, JSON.stringify({ schemaVersion: 1, assets: [] }, null, 2));
}

after(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

test("indexing merges instead of rebuilding and preserves other categories", async () => {
  await writeFixture();

  const first = await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(first.added, 2);
  assert.deepEqual(
    Object.values(first.index.entries).map((entry) => entry.category).sort(),
    ["skincare", "technology"],
  );

  const technologyBefore = Object.values(first.index.entries).find(
    (entry) => entry.category === "technology",
  );
  const storedAtBefore = technologyBefore.storedAt;

  // Simulate a CI run that only restores/indexes skincare.
  const second = await indexLibrary({
    footageDir: paths.footageSkincare,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(second.added, 0);
  assert.equal(second.skipped, 1);
  assert.equal(second.pruned.length, 0);

  const technologyAfter = Object.values(second.index.entries).find(
    (entry) => entry.category === "technology",
  );

  assert.ok(technologyAfter, "technology entry must survive a skincare-only run");
  assert.equal(technologyAfter.storedAt, storedAtBefore, "storedAt must be preserved");

  // Idempotent: a third pass changes nothing.
  const third = await indexLibrary({
    footageDir: paths.footageSkincare,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(third.added, 0);
  assert.equal(third.skipped, 1);
  assert.equal(Object.keys(third.index.entries).length, 2);
});

test("pruning removes only entries whose library file is missing", async () => {
  await writeFixture();

  await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  await unlink(path.join(paths.libraryDir, "technology", "two.mp4"));

  const result = await indexLibrary({
    footageDir: paths.footageSkincare,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(result.pruned.length, 1);
  assert.equal(result.pruned[0].filename, "two.mp4");
  assert.ok(
    Object.values(result.index.entries).every((entry) => entry.category === "skincare"),
  );
});

test("restore verifies the content hash before copying", async () => {
  await writeFixture();

  await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  const { index } = await readIndexSafe({ indexFile: paths.indexFile });

  const clean = await restoreCategory("technology", {
    index,
    footageDir: paths.restoreFootage,
    libraryDir: paths.libraryDir,
    metadataFile: paths.restoreMetadata,
  });

  assert.deepEqual(clean.restored, ["two.mp4"]);
  assert.deepEqual(clean.invalid, []);

  const metadata = JSON.parse(await readFile(paths.restoreMetadata, "utf8"));
  assert.equal(metadata.assets.length, 1);
  assert.equal(metadata.assets[0].pexelsVideoId, 2);

  // Corrupt the library copy: the hash check must refuse to trust it.
  await writeFile(path.join(paths.libraryDir, "technology", "two.mp4"), "tampered");
  await rm(path.join(paths.restoreFootage, "technology"), { recursive: true, force: true });

  const tampered = await restoreCategory("technology", {
    index,
    footageDir: paths.restoreFootage,
    libraryDir: paths.libraryDir,
    metadataFile: paths.restoreMetadata,
  });

  assert.deepEqual(tampered.restored, []);
  assert.equal(tampered.invalid.length, 1);
  assert.match(tampered.invalid[0].reason, /hash mismatch/);
});

test("restore merges metadata even when the footage file already exists", async () => {
  await writeFixture();

  await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  const { index } = await readIndexSafe({ indexFile: paths.indexFile });

  const restoreDir = path.join(paths.restoreFootage, "technology");
  await mkdir(restoreDir, { recursive: true });
  await copyFile(
    path.join(paths.libraryDir, "technology", "two.mp4"),
    path.join(restoreDir, "two.mp4"),
  );

  const result = await restoreCategory("technology", {
    index,
    footageDir: paths.restoreFootage,
    libraryDir: paths.libraryDir,
    metadataFile: paths.restoreMetadata,
  });

  assert.deepEqual(result.restored, [], "file already present, nothing to copy");

  const metadata = JSON.parse(await readFile(paths.restoreMetadata, "utf8"));
  assert.equal(metadata.assets.length, 1, "metadata is merged for present files");
});

test("invalid index structures are rejected without touching files", async () => {
  await writeFixture();

  for (const invalid of [
    null,
    [],
    {},
    { schemaVersion: 1 },
    { schemaVersion: 1, entries: [] },
    { schemaVersion: 1, entries: { a: { filename: "a.mp4" } } },
    { schemaVersion: 99, entries: {} },
  ]) {
    assert.equal(validateLibraryIndex(invalid).valid, false, JSON.stringify(invalid));
  }

  assert.equal(validateLibraryIndex(createEmptyIndex()).valid, true);
  assert.equal(LIBRARY_SCHEMA_VERSION, 1);

  await mkdir(paths.libraryDir, { recursive: true });
  await writeFile(paths.indexFile, "{not json");

  const recovered = await readIndexSafe({ indexFile: paths.indexFile });
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.unsupported, false);
  assert.deepEqual(recovered.index.entries, {});

  const { index } = await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(index.schemaVersion, LIBRARY_SCHEMA_VERSION);
  assert.equal(Object.keys(index.entries).length, 2);
});

test("a newer index schema is never rewritten or pruned", async () => {
  await writeFixture();

  await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  const valid = JSON.parse(await readFile(paths.indexFile, "utf8"));
  const newer = { ...valid, schemaVersion: LIBRARY_SCHEMA_VERSION + 1 };
  const newerBytes = `${JSON.stringify(newer, null, 2)}\n`;
  await writeFile(paths.indexFile, newerBytes);

  const result = await indexLibrary({
    footageDir: paths.footageAll,
    libraryDir: paths.libraryDir,
    indexFile: paths.indexFile,
    metadataFile: paths.metadataFile,
  });

  assert.equal(result.unsupported, true);
  assert.equal(result.skippedWrite, true);
  assert.equal(result.added, 0);
  assert.deepEqual(result.pruned, []);
  assert.match(result.recoveryReason, /newer than supported/);

  assert.equal(await readFile(paths.indexFile, "utf8"), newerBytes, "index bytes unchanged");
  assert.equal(
    await readFile(path.join(paths.libraryDir, "skincare", "one.mp4"), "utf8"),
    "skincare-bytes",
  );
  assert.equal(
    await readFile(path.join(paths.libraryDir, "technology", "two.mp4"), "utf8"),
    "technology-bytes",
  );

  const read = await readIndexSafe({ indexFile: paths.indexFile });
  assert.equal(read.unsupported, true);
  assert.equal(read.recovered, false);
});

test("unknown clips fall back to a content-hash key and unclassified category", async () => {
  await writeFixture();
  const index = createEmptyIndex();
  const file = path.join(paths.footageAll, "technology", "two.mp4");

  const result = await ingestFile({
    file,
    metadata: null,
    index,
    libraryDir: paths.libraryDir,
    projectRoot: paths.root,
  });

  assert.match(result.key, /^sha256:/);
  assert.equal(index.entries[result.key].category, "unclassified");
  assert.equal(index.entries[result.key].metadata, null);
});
