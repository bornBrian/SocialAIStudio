import test from "node:test";
import assert from "node:assert/strict";

import { PLATFORM_IDS, adapterReadiness, readinessReport, LIVE_POLICY, adapterFor } from "./platforms.mjs";

test("three platform adapters are defined with documented authorization", () => {
  assert.deepEqual([...PLATFORM_IDS].sort(), ["instagram", "tiktok", "youtube"]);

  for (const platform of PLATFORM_IDS) {
    const adapter = adapterFor(platform);
    assert.ok(adapter.api.documentation.startsWith("https://"));
    assert.ok(adapter.api.authorizationUrl.startsWith("https://"));
    assert.ok(adapter.auth.scopes.length > 0);
    assert.equal(adapter.limits.width, 1080);
    assert.equal(adapter.limits.height, 1920);
    assert.ok(adapter.externalDependencies.length >= 3);
  }
});

test("live publishing and scheduling are closed by policy", () => {
  assert.equal(LIVE_POLICY.livePublishingEnabled, false);
  assert.equal(LIVE_POLICY.schedulingEnabled, false);
  assert.equal(LIVE_POLICY.automaticPublish, false);
});

test("readiness names missing variables but never returns values", () => {
  const secret = "super-secret-value";
  const readiness = adapterReadiness("tiktok", { TIKTOK_CLIENT_KEY: secret });

  assert.equal(readiness.configured, false);
  assert.deepEqual(readiness.missing, ["TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"]);
  assert.equal(JSON.stringify(readiness).includes(secret), false);
});

test("readiness is true only when every credential name is present", () => {
  const env = {
    TIKTOK_CLIENT_KEY: "a",
    TIKTOK_CLIENT_SECRET: "b",
    TIKTOK_REDIRECT_URI: "https://example.test/cb",
  };
  assert.equal(adapterReadiness("tiktok", env).configured, true);
  assert.equal(readinessReport(env).filter((entry) => entry.configured).length, 1);
});

test("an unknown platform is reported without throwing", () => {
  const readiness = adapterReadiness("myspace", {});
  assert.equal(readiness.known, false);
  assert.equal(readiness.configured, false);
});
