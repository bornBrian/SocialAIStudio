import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createUploadLedger, executePublication, workflowFor } from "./execution.mjs";
import { evaluatePublication } from "./publications.mjs";

const ready = {
  id: "pub-1",
  campaignId: "campaign-1",
  brandId: "brand-1",
  platform: "tiktok",
  status: "ready",
  approval: { reviewer: "Ada", approvedAt: "2026-12-14T10:00:00.000Z" },
  validation: { status: "ready" },
};

test("execution refuses before any adapter is touched", async () => {
  let touched = false;
  const adapter = {
    publish() {
      touched = true;
    },
  };
  const result = await executePublication({ publication: ready, adapter, confirmed: true });
  assert.equal(result.status, 409);
  assert.equal(result.published, false);
  assert.equal(touched, false);
  assert.ok(result.reasons.some((reason) => /disabled by code/.test(reason)));
});

test("a record without human approval stays blocked", async () => {
  const result = await executePublication({ publication: { ...ready, approval: null }, adapter: {} });
  assert.ok(result.reasons.some((reason) => /approval/i.test(reason)));
  assert.equal(evaluatePublication({ ...ready, approval: null }).publishable, false);
});

test("Instagram workflow reports the public-host blocker honestly", () => {
  const workflow = workflowFor("instagram", { hasPublicMediaUrl: false });
  assert.equal(workflow.transport, "PULL_FROM_URL");
  assert.ok(workflow.blockers.some((reason) => /public/i.test(reason)));

  const readyHost = workflowFor("instagram", { hasPublicMediaUrl: true });
  assert.equal(readyHost.blockers.length, 0);
});

test("the upload ledger prevents a duplicate in-flight or confirmed upload", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-ledger-"));
  try {
    const ledger = createUploadLedger({ directory });
    assert.equal((await ledger.claim("pub-1")).record.state, "uploading");
    assert.equal((await ledger.claim("pub-1")).status, 409);

    const premature = await ledger.confirmPublished("pub-1", { platformPostId: null, confirmed: true });
    assert.equal(premature.status, 409);

    await ledger.confirmPublished("pub-1", { platformPostId: "post-9", confirmed: true });
    assert.equal((await ledger.get("pub-1")).state, "published");
    assert.equal((await ledger.claim("pub-1")).status, 409);

    const reloaded = createUploadLedger({ directory });
    assert.equal((await reloaded.get("pub-1")).platformPostId, "post-9");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
