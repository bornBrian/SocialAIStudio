/**
 * Renderer-side music rights gate (Phase 7.0).
 *
 * The orchestrator selects a track for a destination, but the renderer repeats
 * the check before it builds the FFmpeg graph. A verified track must explicitly
 * list the destination. Synthesized original audio is labelled and allowed.
 */

export const RENDER_PLATFORM_TO_RIGHTS = Object.freeze({
  tiktok: "tiktok",
  reels: "instagram",
  facebook: "facebook",
  shorts: "youtube",
});

export function musicRightsDecision(entry, platform) {
  if (entry?.synthetic === true || entry?.rightsStatus === "owned-original") {
    return { ok: true, mode: "synthesized", reason: "owned original synthesis" };
  }

  if (entry?.rightsStatus !== "verified") {
    return { ok: false, mode: "real", reason: "rights are not verified" };
  }

  const destination = RENDER_PLATFORM_TO_RIGHTS[platform] ?? null;
  if (!destination) {
    return {
      ok: false,
      mode: "real",
      reason: `no rights destination for renderer platform ${platform}`,
    };
  }

  const allowed = Array.isArray(entry.allowedDestinations) ? entry.allowedDestinations : [];
  if (!allowed.includes(destination)) {
    return {
      ok: false,
      mode: "real",
      reason: `licence allows ${allowed.join(", ") || "no destinations"}, not ${destination}`,
      allowedDestinations: allowed,
    };
  }

  return { ok: true, mode: "real", destination, allowedDestinations: allowed };
}

/** Splits music entries into accepted/rejected without letting a bad one pass. */
export function enforceMusicRights(entries, platform) {
  const accepted = [];
  const rejected = [];

  for (const [index, entry] of (entries ?? []).entries()) {
    const decision = musicRightsDecision(entry, platform);
    if (decision.ok) accepted.push({ ...entry, rights: decision });
    else rejected.push({ index, entry, decision });
  }

  return { accepted, rejected };
}
