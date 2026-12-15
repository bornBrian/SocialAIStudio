/**
 * Local, per-brand intelligence storage (Phase 7.9).
 *
 * Every brand has its own directory. Research, proposals, decisions, runs,
 * learning, experiments and audit entries never share a file across brands.
 * A brand id is validated before it becomes a path segment.
 */

import path from "node:path";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";

import { DEFAULT_CONTROLS, normalizeControls, validateControlsPatch } from "./controls.mjs";

const BRAND_ID = /^[a-z0-9][a-z0-9-]*$/;
const DOC_LIMITS = Object.freeze({
  research: 10,
  opportunities: 200,
  proposals: 100,
  decisions: 400,
  runs: 100,
  learning: 20,
  experiments: 100,
  audit: 500,
});

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flush: true });
  try {
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function assertBrandId(brandId) {
  const value = String(brandId ?? "").trim();
  if (!BRAND_ID.test(value)) {
    const error = new Error("brandId must be a lowercase slug (a-z, 0-9, hyphens).");
    error.status = 400;
    throw error;
  }
  return value;
}

function listOf(doc, key) {
  return Array.isArray(doc?.[key]) ? doc[key] : [];
}

export function createIntelligenceStore({ dataDir, now = () => new Date() }) {
  if (!dataDir) throw new Error("createIntelligenceStore requires a dataDir.");

  const root = path.join(dataDir, "intelligence");
  const controlsFile = path.join(root, "controls.json");
  const brandsRoot = path.join(root, "brands");
  const locks = new Map();

  function brandDirectory(brandId) {
    const id = assertBrandId(brandId);
    const directory = path.join(brandsRoot, id);
    const base = path.resolve(brandsRoot);
    const resolved = path.resolve(directory);
    if (!resolved.startsWith(`${base}${path.sep}`)) {
      const error = new Error("Brand directory escapes the intelligence root.");
      error.status = 400;
      throw error;
    }
    return { id, directory };
  }

  function docFile(brandId, name) {
    return path.join(brandDirectory(brandId).directory, `${name}.json`);
  }

  async function withLock(key, work) {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    locks.set(key, chained);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (locks.get(key) === chained) locks.delete(key);
    }
  }

  return {
    root,

    async controls() {
      const raw = await readJson(controlsFile, null);
      return normalizeControls(raw ?? DEFAULT_CONTROLS);
    },

    async updateControls(patch, { updatedBy = "operator" } = {}) {
      return withLock("controls", async () => {
        const current = await this.controls();
        const result = validateControlsPatch(current, patch, { now: now(), updatedBy });
        if (result.errors.length > 0) return result;
        await writeJsonAtomic(controlsFile, result.controls);
        return result;
      });
    },

    async brand(brandId) {
      const { id, directory } = brandDirectory(brandId);
      const [research, opportunities, proposals, decisions, runs, learning, experiments, audit] =
        await Promise.all([
          readJson(path.join(directory, "research.json"), null),
          readJson(path.join(directory, "opportunities.json"), { items: [], rejected: [] }),
          readJson(path.join(directory, "proposals.json"), { items: [] }),
          readJson(path.join(directory, "decisions.json"), { items: [] }),
          readJson(path.join(directory, "runs.json"), { items: [] }),
          readJson(path.join(directory, "learning.json"), { snapshots: [] }),
          readJson(path.join(directory, "experiments.json"), { items: [] }),
          readJson(path.join(directory, "audit.json"), { items: [] }),
        ]);

      return {
        brandId: id,
        research,
        opportunities: opportunities ?? { items: [], rejected: [] },
        proposals: proposals ?? { items: [] },
        decisions: decisions ?? { items: [] },
        runs: runs ?? { items: [] },
        learning: learning ?? { snapshots: [] },
        experiments: experiments ?? { items: [] },
        audit: audit ?? { items: [] },
        files: {
          directory,
          research: "research.json",
          opportunities: "opportunities.json",
          proposals: "proposals.json",
          decisions: "decisions.json",
          runs: "runs.json",
          learning: "learning.json",
          experiments: "experiments.json",
          audit: "audit.json",
        },
      };
    },

    async setDoc(brandId, name, value) {
      const { id } = brandDirectory(brandId);
      const limit = DOC_LIMITS[name];
      let payload = value;

      if (limit && Array.isArray(value)) payload = { items: value.slice(-limit) };
      await writeJsonAtomic(docFile(id, name), payload);
      return payload;
    },

    async append(brandId, name, entry) {
      return withLock(`${brandId}:${name}`, async () => {
        const file = docFile(brandId, name);
        const existing = (await readJson(file, null)) ?? { items: [] };
        const items = Array.isArray(existing.items) ? existing.items : [];
        items.push(entry);
        const limit = DOC_LIMITS[name] ?? 100;
        const next = { ...existing, items: items.slice(-limit) };
        await writeJsonAtomic(file, next);
        return next;
      });
    },

    async updateCollection(brandId, name, updater) {
      return withLock(`${brandId}:${name}`, async () => {
        const file = docFile(brandId, name);
        const existing = (await readJson(file, null)) ?? { items: [] };
        const next = updater(existing);
        await writeJsonAtomic(file, next);
        return next;
      });
    },

    async listBrands() {
      try {
        const entries = await readdir(brandsRoot, { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory() && BRAND_ID.test(entry.name)).map((entry) => entry.name);
      } catch {
        return [];
      }
    },

    async recentRuns({ limit = 50 } = {}) {
      const brands = await this.listBrands();
      const runs = [];

      for (const brandId of brands) {
        const state = await this.brand(brandId);
        for (const run of listOf(state.runs, "items")) {
          runs.push({ ...run, brandId: run.brandId ?? brandId });
        }
      }

      return runs
        .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
        .slice(0, limit);
    },

    async audit(brandId, entry) {
      return this.append(brandId, "audit", {
        at: now().toISOString(),
        ...entry,
      });
    },
  };
}
