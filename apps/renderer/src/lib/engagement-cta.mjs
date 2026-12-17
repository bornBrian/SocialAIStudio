/**
 * Platform engagement call-to-action button drawn on the end card.
 *
 * Shorts get a red SUBSCRIBE button; TikTok and Reels (Instagram/Facebook)
 * get a FOLLOW + LIKE pill. The overlay is brief (only the end card) and is
 * positioned in clear space between the logo and the title.
 */

const CTA_BY_PLATFORM = Object.freeze({
  shorts: {
    label: "SUBSCRIBE",
    background: "0xFF0033",
    textColor: "white",
    borderColor: "white@0.92",
  },
  tiktok: {
    label: "FOLLOW + LIKE",
    background: "0xFE2C55",
    textColor: "white",
    borderColor: "white@0.92",
  },
  reels: {
    label: "FOLLOW + LIKE",
    background: "0xC13584",
    textColor: "white",
    borderColor: "white@0.92",
  },
});

export function resolveEngagementCta(platform, brand = {}) {
  if (brand?.engagementCta?.enabled === false) return null;
  const preset = CTA_BY_PLATFORM[platform];
  if (!preset) return null;
  return { platform, ...preset };
}

/**
 * Button geometry for the end card. Returns pixel values for a 1080x1920
 * reference frame, scaled to the actual render frame.
 */
export function engagementCtaBox({ spec, label }) {
  const scaleX = spec.frame.width / 1080;
  const scaleY = spec.frame.height / 1920;
  const scale = Math.min(scaleX, scaleY);
  const width = Math.round(460 * scale);
  const height = Math.round(92 * scale);
  const x = Math.round((spec.frame.width - width) / 2);
  const y = Math.round(700 * scaleY);
  const fontSize = Math.round(46 * scale);
  return { x, y, width, height, fontSize, radius: Math.round(24 * scale), label };
}
