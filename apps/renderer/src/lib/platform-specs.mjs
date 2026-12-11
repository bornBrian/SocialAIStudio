/**
 * Platform layout specifications.
 *
 * All insets are expressed as fractions of the frame so the same numbers work
 * at any resolution. They describe the area that is safe from platform UI
 * (top bars, bottom captions/CTA bars, right-hand action rails). The numbers
 * are deliberately conservative: text that fits here also fits when a platform
 * adds its own margins on top.
 *
 * The safe insets are chosen to exclude the interface overlays: the right
 * boundary is the action rail, the bottom boundary is the caption/CTA area and
 * the top boundary is the navigation bar.
 */

const VERTICAL_PLATFORMS = {
  tiktok: {
    label: "TikTok",
    safe: { top: 0.1, bottom: 0.78, left: 0.05, right: 0.84 },
    preferredBlockBottom: 0.755,
  },
  reels: {
    label: "Instagram Reels",
    safe: { top: 0.11, bottom: 0.76, left: 0.05, right: 0.84 },
    preferredBlockBottom: 0.735,
  },
  shorts: {
    label: "YouTube Shorts",
    safe: { top: 0.08, bottom: 0.79, left: 0.05, right: 0.86 },
    preferredBlockBottom: 0.765,
  },
  generic: {
    label: "Generic / in-app",
    safe: { top: 0.06, bottom: 0.92, left: 0.05, right: 0.95 },
    preferredBlockBottom: 0.9,
  },
};

const HORIZONTAL_SAFE = {
  top: 0.08,
  bottom: 0.9,
  left: 0.06,
  right: 0.94,
};

export const PLATFORM_IDS = Object.freeze(Object.keys(VERTICAL_PLATFORMS));

export const ASPECT_PRESETS = Object.freeze({
  "9:16": { width: 1080, height: 1920, family: "vertical" },
  "4:5": { width: 1080, height: 1350, family: "vertical" },
  "1:1": { width: 1080, height: 1080, family: "square" },
  "16:9": { width: 1920, height: 1080, family: "horizontal" },
});

export function resolveAspect(aspect) {
  const preset = ASPECT_PRESETS[aspect];

  if (!preset) {
    throw new Error(
      `Unsupported aspect "${aspect}". Choose one of: ${Object.keys(ASPECT_PRESETS).join(", ")}`,
    );
  }

  return { id: aspect, ...preset };
}

/**
 * Returns the safe rectangle and reserved regions in absolute pixels for a
 * given platform + aspect. Non-vertical aspects fall back to a generic
 * horizontal safe area because platform rails only apply to portraits.
 */
/**
 * Applies an explicit safe-area override from a brand profile. Values are
 * fractions of the frame; anything omitted keeps the platform default.
 */
export function overrideSafeArea(spec, override = {}) {
  if (!override || Object.keys(override).length === 0) return spec;

  const insets = {
    left: override.left ?? spec.safe.x / spec.frame.width,
    top: override.top ?? spec.safe.y / spec.frame.height,
    right: override.right ?? (spec.safe.x + spec.safe.w) / spec.frame.width,
    bottom: override.bottom ?? (spec.safe.y + spec.safe.h) / spec.frame.height,
  };

  const safe = {
    x: Math.round(spec.frame.width * insets.left),
    y: Math.round(spec.frame.height * insets.top),
    w: Math.round(spec.frame.width * (insets.right - insets.left)),
    h: Math.round(spec.frame.height * (insets.bottom - insets.top)),
  };

  return { ...spec, safe };
}

export function resolvePlatform(platform, aspect) {
  const frame = resolveAspect(aspect);
  const spec = VERTICAL_PLATFORMS[platform];

  if (!spec) {
    throw new Error(
      `Unsupported platform "${platform}". Choose one of: ${PLATFORM_IDS.join(", ")}`,
    );
  }

  const insets = frame.family === "vertical" ? spec.safe : HORIZONTAL_SAFE;

  const safe = {
    x: Math.round(frame.width * insets.left),
    y: Math.round(frame.height * insets.top),
    w: Math.round(frame.width * (insets.right - insets.left)),
    h: Math.round(frame.height * (insets.bottom - insets.top)),
  };

  return {
    platform,
    label: spec.label,
    frame,
    safe,
    scale: frame.width / 1080,
    preferredBlockBottom: Math.round(
      frame.height *
        (frame.family === "vertical" ? spec.preferredBlockBottom : 0.88),
    ),
  };
}
