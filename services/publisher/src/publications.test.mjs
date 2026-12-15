import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { createPublicationStore, evaluatePublication } from "./publications.mjs";

async function withStore(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "publisher-records-"));
  try {
    await run({ store: createPublicationStore({ directory }), directory });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const input = {
  campaignId: "campaign-a-1",
  brandId: "brand-a",
  platform: "tiktok",
  caption: "A measured skincare note. Footage by Pexels.",
  hashtags: ["#skincare"],
  media: {
    width: 1080,
    height: 1920,
    durationSeconds: 18,
    bytes: 6_000_000,
    container: "mp4",
    videoCodec: "h264",
    audioCodec: "aac",
  },
  footageProvider: "Pexels",
};

test("a publication plan is created without a platform call", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create(input);
    assert.equal(publication.status, "draft");
    assert.equal(publication.livePublishingEnabled, false);
    assert.equal(publication.schedulingEnabled, false);
    assert.equal(publication.publishedAt, null);
  });
});

test("validation passes but publishing stays blocked by policy", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create(input);
    const approved = await store.approve(publication.id, {
      reviewer: "Ada Reviewer",
      confirmed: true,
      notes: "Reviewed the cut.",
    });
    assert.equal(approved.publication.approval.reviewer, "Ada Reviewer");

    const validated = await store.validate(publication.id);
    assert.equal(validated.publication.status, "ready");
    assert.equal(validated.validation.ok, true);

    const attempt = await store.requestPublish(publication.id);
    assert.equal(attempt.status, 409);
    assert.equal(attempt.blocked, true);
    assert.ok(attempt.reasons.some((reason) => /disabled by policy/.test(reason)));
    assert.equal(attempt.publication.status, "blocked");
    assert.equal(attempt.publication.publishedAt, null);
  });
});

test("approval requires explicit confirmation and a reviewer", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create(input);
    assert.ok((await store.approve(publication.id, { reviewer: "Ada" })).error);
    assert.ok((await store.approve(publication.id, { reviewer: "A", confirmed: true })).error);
  });
});

test("invalid media blocks validation and reports platform reasons", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create({
      ...input,
      media: { ...input.media, width: 1920, height: 1080 },
    });
    const validated = await store.validate(publication.id);
    assert.equal(validated.publication.status, "blocked");
    assert.ok(validated.validation.blockers.some((entry) => entry.id === "aspect"));
  });
});

test("validation can refresh stored media facts from a fresh probe", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create({
      ...input,
      media: { ...input.media, container: "mov" },
    });
    await store.approve(publication.id, { reviewer: "Ada Reviewer", confirmed: true });

    const blocked = await store.validate(publication.id);
    assert.equal(blocked.publication.status, "blocked");

    const refreshed = await store.validate(publication.id, { media: input.media });
    assert.equal(refreshed.publication.media.container, "mp4");
    assert.equal(refreshed.publication.status, "ready");
  });
});

test("failed records retry locally without publishing", async () => {
  await withStore(async ({ store }) => {
    const { publication } = await store.create(input);
    await store.fail(publication.id, "render file was unreadable");
    const failed = await store.get(publication.id);
    assert.equal(failed.status, "failed");

    const retried = await store.retry(publication.id);
    assert.equal(retried.publication.status, "draft");
    assert.equal(retried.publication.attempts, 1);
    assert.equal(retried.publication.publishedAt, null);
  });
});

test("duplicate active publications are refused and brands are filterable", async () => {
  await withStore(async ({ store }) => {
    await store.create(input);
    const duplicate = await store.create(input);
    assert.equal(duplicate.status, 409);

    await store.create({ ...input, campaignId: "campaign-b-1", brandId: "brand-b" });
    const brandB = await store.list({ brandId: "brand-b" });
    assert.equal(brandB.length, 1);
    assert.equal(brandB[0].campaignId, "campaign-b-1");
  });
});

test("evaluatePublication never returns a publishable record in this phase", async () => {
  const evaluated = evaluatePublication({
    approval: { reviewer: "Ada", approvedAt: "2026-12-14T10:00:00.000Z" },
    validation: { status: "ready" },
  });
  assert.equal(evaluated.publishable, false);
  assert.equal(evaluated.livePublishingEnabled, false);
  assert.ok(evaluated.reasons.some((reason) => /disabled by policy/.test(reason)));
});
