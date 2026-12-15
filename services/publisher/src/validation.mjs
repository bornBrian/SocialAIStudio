/**
 * Platform-specific package validation.
 *
 * Pure functions only. No upload, no network, no secret access. A publication
 * is `ready` only when every hard check passes and a named human approval is
 * present. `ready` still does not mean "publish" in Phase 7.7: the live policy
 * in platforms.mjs keeps every adapter closed.
 */
import { adapterFor, LIVE_POLICY } from "./platforms.mjs";

const PASS = "pass";
const WARN = "warn";
const FAIL = "fail";

function check(id, status, message, evidence = null) {
  return { id, status, message, evidence };
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0;
}

/**
 * @param {object} input
 * @param {string} input.platform             tiktok | instagram | youtube
 * @param {string} input.campaignId
 * @param {string} [input.brandId]
 * @param {string} [input.caption]
 * @param {string} [input.title]
 * @param {string[]} [input.hashtags]
 * @param {object} [input.media]              { width, height, durationSeconds, bytes, container, videoCodec, audioCodec }
 * @param {object} [input.approval]           { reviewer, approvedAt, decision }
 * @param {string} [input.footageProvider]    e.g. Pexels, used for attribution advice
 */
export function validatePlatformPackage({
  platform,
  campaignId,
  brandId,
  caption,
  title,
  hashtags = [],
  media = null,
  approval = null,
  footageProvider = null,
} = {}) {
  const adapter = adapterFor(platform);
  const checks = [];

  checks.push(
    adapter
      ? check("platform", PASS, `${adapter.label} adapter is defined.`)
      : check("platform", FAIL, `Unknown platform "${platform}".`),
  );

  checks.push(
    campaignId
      ? check("campaign", PASS, "Campaign identity is present.", campaignId)
      : check("campaign", FAIL, "Campaign identity is missing."),
  );

  checks.push(
    brandId
      ? check("brand", PASS, "Brand identity is present, so assets and history stay scoped.", brandId)
      : check("brand", FAIL, "Brand identity is missing; publication could cross brand boundaries."),
  );

  if (!adapter) {
    return summarize(checks);
  }

  const { limits } = adapter;
  const facts = media ?? {};

  checks.push(
    media
      ? check("media", PASS, "Media facts are recorded.", facts)
      : check("media", FAIL, "No media facts were supplied, so the file cannot be validated."),
  );

  if (media) {
    checks.push(
      facts.container === limits.container
        ? check("container", PASS, `Container is ${limits.container}.`)
        : check("container", FAIL, `Container must be ${limits.container}; got ${facts.container ?? "unknown"}.`),
    );
    checks.push(
      facts.videoCodec === limits.videoCodec
        ? check("videoCodec", PASS, `Video codec is ${limits.videoCodec}.`)
        : check("videoCodec", FAIL, `Video codec must be ${limits.videoCodec}; got ${facts.videoCodec ?? "unknown"}.`),
    );
    checks.push(
      facts.audioCodec === limits.audioCodec
        ? check("audioCodec", PASS, `Audio codec is ${limits.audioCodec}.`)
        : check("audioCodec", FAIL, `Audio codec must be ${limits.audioCodec}; got ${facts.audioCodec ?? "unknown"}.`),
    );
    checks.push(
      facts.width === limits.width && facts.height === limits.height
        ? check("aspect", PASS, `${facts.width}x${facts.height} matches ${limits.aspect}.`)
        : check("aspect", FAIL, `Frame must be ${limits.width}x${limits.height} (${limits.aspect}); got ${facts.width}x${facts.height}.`),
    );

    if (!positive(facts.durationSeconds)) {
      checks.push(check("duration", FAIL, "Duration is missing or invalid."));
    } else if (facts.durationSeconds < limits.minDurationSeconds || facts.durationSeconds > limits.maxDurationSeconds) {
      checks.push(
        check(
          "duration",
          FAIL,
          `Duration ${facts.durationSeconds}s is outside ${limits.minDurationSeconds}-${limits.maxDurationSeconds}s for ${adapter.label}.`,
        ),
      );
    } else {
      checks.push(check("duration", PASS, `Duration ${facts.durationSeconds}s is inside the platform range.`));
    }

    if (!positive(facts.bytes)) {
      checks.push(check("size", FAIL, "File size is missing or invalid."));
    } else if (facts.bytes > limits.maxBytes) {
      checks.push(check("size", FAIL, `File is larger than the ${limits.maxBytes}-byte limit.`));
    } else {
      checks.push(check("size", PASS, "File size is inside the platform limit."));
    }
  }

  const captionText = String(caption ?? "").trim();
  const captionLength = [...captionText].length;

  if (!captionText) {
    checks.push(check("caption", FAIL, "A platform caption is required."));
  } else if (captionLength > limits.captionCharacters) {
    checks.push(
      check("caption", FAIL, `Caption is ${captionLength} characters; the limit is ${limits.captionCharacters}.`),
    );
  } else {
    checks.push(check("caption", PASS, `Caption is ${captionLength} of ${limits.captionCharacters} characters.`));
  }

  if (limits.titleCharacters > 0) {
    const titleText = String(title ?? "").trim();
    if (!titleText) {
      checks.push(check("title", FAIL, `${adapter.label} requires a title.`));
    } else if ([...titleText].length > limits.titleCharacters) {
      checks.push(check("title", FAIL, `Title exceeds ${limits.titleCharacters} characters.`));
    } else {
      checks.push(check("title", PASS, "Title is present and inside the limit."));
    }
  } else if (title) {
    checks.push(check("title", WARN, `${adapter.label} does not use a separate title; the field will be ignored.`));
  }

  const tagCount = Array.isArray(hashtags) ? hashtags.length : 0;
  if (tagCount > limits.hashtags) {
    checks.push(check("hashtags", FAIL, `${tagCount} hashtags exceed the advisory limit of ${limits.hashtags}.`));
  } else {
    checks.push(check("hashtags", PASS, `${tagCount} hashtag(s) recorded.`));
  }

  if (footageProvider && captionText && !captionText.toLowerCase().includes(String(footageProvider).toLowerCase())) {
    checks.push(
      check("attribution", WARN, `The caption does not mention ${footageProvider}, which supplies the footage.`),
    );
  } else if (footageProvider) {
    checks.push(check("attribution", PASS, `${footageProvider} attribution is present in the caption.`));
  }

  if (adapter.metadata.requiresCover) {
    checks.push(
      check(
        "cover",
        WARN,
        `${adapter.label} uses a cover frame. The adapter will use the first frame until a cover asset is supplied.`,
      ),
    );
  }

  if (approval?.decision === "approved" && approval?.reviewer && approval?.approvedAt) {
    checks.push(
      check("humanApproval", PASS, `Approved by ${approval.reviewer} at ${approval.approvedAt}.`),
    );
  } else {
    checks.push(check("humanApproval", FAIL, "A named human approval is required before this publication."));
  }

  checks.push(
    check(
      "livePolicy",
      WARN,
      "Live publishing is disabled by policy in this phase; a validated package stays queued locally.",
    ),
  );

  return summarize(checks);
}

function summarize(checks) {
  const blockers = checks.filter((entry) => entry.status === FAIL);
  const warnings = checks.filter((entry) => entry.status === WARN);

  return {
    ok: blockers.length === 0,
    status: blockers.length === 0 ? "ready" : "blocked",
    checks,
    blockers,
    warnings,
    livePublishingEnabled: LIVE_POLICY.livePublishingEnabled,
    note: "Validation is local. It does not reserve a platform upload, verify account permissions or guarantee acceptance.",
  };
}
