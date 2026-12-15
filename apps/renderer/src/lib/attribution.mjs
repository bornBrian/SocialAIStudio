/**
 * Pexels API attribution.
 *
 * The Pexels API asks for a prominent link to Pexels and, when possible, a
 * credit for each photographer with a link to the asset page. Attribution must
 * reach the deliverables, not only the internal JSON metadata:
 *
 * - the end card renders a compact credit block;
 * - publishing captions get clickable links;
 * - the summary and render provenance carry the full records.
 *
 * Missing optional values are never invented. A missing creator, creator URL or
 * asset URL is recorded as missing and simply omitted from the rendered/linked
 * form.
 */

export const PEXELS_PROVIDER = Object.freeze({
  name: "Pexels",
  url: "https://www.pexels.com/",
});

function cleanText(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function cleanUrl(value) {
  const text = cleanText(value);
  if (!text) return null;

  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Splits creator names into readable end-card lines without cutting names. */
export function wrapCreatorNames(
  names,
  { prefix = "Footage by ", maxChars = 46 } = {},
) {
  const unique = [...new Set(names.map(cleanText).filter(Boolean))];

  if (unique.length === 0) return [];

  const lines = [];
  let current = prefix;

  for (const name of unique) {
    const candidate = current === prefix ? `${prefix}${name}` : `${current}, ${name}`;

    if (candidate.length <= maxChars || current === prefix) {
      current = candidate;
      continue;
    }

    lines.push(current);
    current = `and ${name}`;
  }

  lines.push(current);
  return lines;
}

/**
 * Builds the attribution record for the assets actually used in a render.
 *
 * Only assets with `apiAttributionRequired === true` are included. Every other
 * asset is ignored, so a non-Pexels clip never receives a false credit.
 */
export function buildAttribution(assets = [], { provider = PEXELS_PROVIDER } = {}) {
  const relevant = (Array.isArray(assets) ? assets : []).filter(
    (asset) => asset?.apiAttributionRequired === true,
  );

  const credits = relevant.map((asset) => {
    const creator = cleanText(asset.creator);
    const creatorUrl = cleanUrl(asset.creatorUrl);
    const sourceUrl = cleanUrl(asset.sourceUrl);

    return {
      filename: cleanText(asset.filename),
      creator,
      creatorUrl,
      sourceUrl,
      attributionText: cleanText(asset.attributionText),
      apiAttributionRequired: true,
      missing: [
        ...(creator ? [] : ["creator"]),
        ...(creatorUrl ? [] : ["creatorUrl"]),
        ...(sourceUrl ? [] : ["sourceUrl"]),
      ],
    };
  });

  const creatorNames = [...new Set(credits.map((credit) => credit.creator).filter(Boolean))];
  const creditLines = wrapCreatorNames(creatorNames);

  return {
    required: credits.length > 0,
    provider: provider.name,
    providerUrl: provider.url,
    assetCount: credits.length,
    assetFilenames: credits.map((credit) => credit.filename).filter(Boolean),
    creatorNames,
    lines: credits.length > 0
      ? [
          ...(creditLines.length > 0 ? creditLines : ["Footage via Pexels"]),
          `Provided by ${provider.name} · ${new URL(provider.url).hostname}`,
        ]
      : [],
    credits,
    missing: credits
      .filter((credit) => credit.missing.length > 0)
      .map((credit) => ({
        filename: credit.filename,
        missing: credit.missing,
      })),
  };
}

/**
 * Caption/description block with clickable URLs. This is plain text intended
 * for platform captions, where URLs are auto-linked by the platform.
 */
export function attributionCaptionBlock(attribution) {
  if (!attribution?.required) return "";

  const lines = [`Footage provided by ${attribution.provider} (${attribution.providerUrl})`];

  for (const credit of attribution.credits) {
    let line = credit.creator
      ? `Footage by ${credit.creator}`
      : `Footage via ${attribution.provider}`;

    if (credit.creator && credit.creatorUrl) line += ` (${credit.creatorUrl})`;
    if (credit.sourceUrl) line += ` — ${credit.sourceUrl}`;

    lines.push(line);
  }

  return lines.join("\n");
}

/**
 * Appends the attribution block to every platform caption. The base caption is
 * never altered beyond the appended block, and character counts/limits are
 * recalculated. Attribution is not trimmed away even when the platform limit is
 * exceeded: the warning stays visible for a human to shorten the copy.
 */
export function applyAttributionToPlatformCopy(platformCopy, attribution) {
  const block = attributionCaptionBlock(attribution);
  const platforms = {};

  for (const [platform, copy] of Object.entries(platformCopy?.platforms ?? {})) {
    if (!block) {
      platforms[platform] = { ...copy };
      continue;
    }

    const caption = `${copy.caption.trimEnd()}\n\n${block}`;
    const warnings = [...(copy.warnings ?? [])];

    if (caption.length > copy.captionLimit) {
      warnings.push(
        `caption exceeds the ${platform} limit of ${copy.captionLimit} characters after adding attribution links`,
      );
    }

    platforms[platform] = {
      ...copy,
      caption,
      characterCount: caption.length,
      attributionIncluded: true,
      warnings,
    };
  }

  return {
    ...platformCopy,
    attributionIncluded: Boolean(block),
    attribution: attribution?.required
      ? {
          provider: attribution.provider,
          providerUrl: attribution.providerUrl,
          assetCount: attribution.assetCount,
          credits: attribution.credits,
        }
      : null,
    platforms,
  };
}

/** Markdown attribution section for the campaign summary. */
export function attributionMarkdown(attribution) {
  if (!attribution?.required) {
    return [
      "## Attribution",
      "",
      "No selected clip requires Pexels API attribution.",
      "",
    ];
  }

  const lines = [
    "## Attribution",
    "",
    `- Provider: [${attribution.provider}](${attribution.providerUrl})`,
    `- Clips requiring attribution: ${attribution.assetCount}`,
    "",
  ];

  for (const credit of attribution.credits) {
    const creator = credit.creator
      ? credit.creatorUrl
        ? `[${credit.creator}](${credit.creatorUrl})`
        : credit.creator
      : "creator not supplied";
    const asset = credit.sourceUrl ? `[asset page](${credit.sourceUrl})` : "asset URL not supplied";
    const filename = credit.filename ?? "unnamed clip";

    lines.push(`- ${filename} — ${creator} on Pexels — ${asset}`);
  }

  return [...lines, ""];
}
