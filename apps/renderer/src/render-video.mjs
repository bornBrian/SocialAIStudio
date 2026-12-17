/* global console, process */

/**
 * Production renderer (FFmpeg).
 *
 * Phase 4A: captions are laid out inside platform safe zones, wrapped to the
 * safe width, and pushed away from detected faces. Typography, copy and brand
 * identity come from a brand profile in `config/brands/`.
 *
 * Phase 4B: optional audio (music bed, SFX, voiceover with ducking). Audio is
 * off unless the brand enables it or `--audio` is passed, so the default output
 * remains a silent 1080x1920 / 30 fps / 15 s preview that CI already verifies.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { spawn } from "node:child_process";

import { loadBrand, loadBrandFile, scriptDuration } from "./lib/brand.mjs";
import {
  resolvePlatform,
  overrideSafeArea,
  PLATFORM_IDS,
  ASPECT_PRESETS,
} from "./lib/platform-specs.mjs";
import {
  configureFontMetrics,
  layoutCaption,
  facesForScene,
  normaliseFaceRects,
} from "./lib/caption-layout.mjs";
import { buildAudioPlan, buildSrt } from "./lib/audio-plan.mjs";
import { enforceMusicRights } from "./lib/audio-rights.mjs";
import { buildAttribution } from "./lib/attribution.mjs";
import { resolveEngagementCta, engagementCtaBox } from "./lib/engagement-cta.mjs";
import { drawText } from "./lib/draw-text.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = path.resolve(root, "..", "..");

const publicDir = path.join(root, "public");
const outputDir = path.join(root, "out");
const manifestPath = path.join(root, "src", "generated-media.json");
const defaultFaceZonePath = path.join(
  projectRoot,
  "services",
  "content-engine",
  "data",
  "face-zones.json",
);

const logoOverride = process.env.SOCIAL_AI_STUDIO_BRAND_LOGO;

let fontPath = null;
let regularFontPath = null;

function usage() {
  return [
    "Usage: node src/render-video.mjs [options]",
    "",
    "  --brand <id>         Brand profile id from config/brands (default: clearskin-ai)",
    "  --brand-file <path>  Load a brand profile from an explicit JSON file",
    "  --platform <id>      tiktok | reels | shorts | generic",
    "  --aspect <ratio>     9:16 | 4:5 | 1:1 | 16:9",
    "  --audio              Force audio on (requires audio files in the brand profile)",
    "  --no-audio           Force a silent render",
    "  --media-manifest <p> Campaign-specific media manifest (default: src/generated-media.json)",
    "  --face-zones <path>  Face-zone report (default: services/content-engine/data/face-zones.json)",
    "  --no-face-zones      Ignore face zones and use safe-zone placement only",
    "  --dry-run            Print the FFmpeg command without rendering",
    "  --help               Show this message",
  ].join("\n");
}

function parseCli() {
  const { values } = parseArgs({
    options: {
      brand: { type: "string", default: "clearskin-ai" },
      "brand-file": { type: "string" },
      platform: { type: "string" },
      aspect: { type: "string" },
      audio: { type: "boolean", default: false },
      "no-audio": { type: "boolean", default: false },
      "media-manifest": { type: "string" },
      "face-zones": { type: "string" },
      "no-face-zones": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });

  return values;
}

function fontCandidates(kind) {
  const windowsDirectory = process.env.WINDIR || "C:/Windows";
  const macSupplemental = "/System/Library/Fonts/Supplemental";

  if (kind === "bold") {
    return [
      path.join(windowsDirectory, "Fonts", "segoeuib.ttf"),
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
      "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
      path.join(macSupplemental, "Arial Bold.ttf"),
      "/Library/Fonts/Arial Bold.ttf",
    ];
  }

  return [
    path.join(windowsDirectory, "Fonts", "seguisb.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    path.join(macSupplemental, "Arial.ttf"),
    "/Library/Fonts/Arial.ttf",
  ];
}

async function resolveFont(kind, envVariable) {
  const candidates = [];

  if (process.env[envVariable]) {
    candidates.push(path.resolve(root, process.env[envVariable]));
  }

  candidates.push(...fontCandidates(kind));

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error(
    `No ${kind} font file was found. Set ${envVariable} to an absolute .ttf ` +
      `path or install a fallback font. Tried:\n` +
      candidates.map((candidate) => `  - ${candidate}`).join("\n"),
  );
}

async function requireFile(filePath, label, hint) {
  try {
    await access(filePath);
  } catch {
    throw new Error(
      `${label} not found:\n  ${filePath}\n` +
        (hint ? `${hint}\n` : "") +
        "Fix the path or run the media pipeline first.",
    );
  }
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
    });

    child.once("error", reject);

    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}`));
    });
  });
}

async function saveText(directory, filename, content) {
  const file = path.join(directory, filename);
  await writeFile(file, content, "utf8");
  return file;
}

async function loadFaceZones(cli) {
  if (cli["no-face-zones"]) {
    return { report: null, source: null, note: "disabled by --no-face-zones" };
  }

  const file = cli["face-zones"]
    ? path.resolve(projectRoot, cli["face-zones"])
    : defaultFaceZonePath;

  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return { report: parsed, source: file, note: null };
  } catch (error) {
    if (error.code === "ENOENT") {
      return {
        report: null,
        source: null,
        note: `no face-zone report at ${file} (safe-zone placement only)`,
      };
    }

    throw new Error(`Could not read face-zone report ${file}: ${error.message}`);
  }
}

async function resolveAudioAssets(brand, cli, platform) {
  const audioRoot = path.join(root, "audio");
  const config = brand.audio ?? {};
  const forcedOn = cli.audio || process.env.SOCIAL_AI_STUDIO_AUDIO === "1";
  const forcedOff = cli["no-audio"];

  if (forcedOff) {
    return { enabled: false, music: [], sfx: [], voiceover: null, warnings: ["audio disabled by --no-audio"] };
  }

  const enabledByBrand = config.enabled === true;

  if (!forcedOn && !enabledByBrand) {
    return { enabled: false, music: [], sfx: [], voiceover: null, warnings: [] };
  }

  const warnings = [];
  const resolveEntry = async (entry, label) => {
    if (!entry || typeof entry.file !== "string") return null;

    const file = path.isAbsolute(entry.file)
      ? entry.file
      : path.join(audioRoot, entry.file);

    if (!(await fileExists(file))) {
      warnings.push(`Missing ${label}: ${path.relative(root, file)}`);
      return null;
    }

    return { ...entry, path: file };
  };

  const musicEntries = [];

  for (const [index, entry] of (config.music ?? []).entries()) {
    const resolved = await resolveEntry(entry, `music track ${index + 1}`);
    if (resolved) musicEntries.push(resolved);
  }

  const rights = enforceMusicRights(musicEntries, platform);
  for (const { index, entry, decision } of rights.rejected) {
    warnings.push(
      `Rejected music track ${index + 1} (${entry.trackId ?? entry.file}): ${decision.reason}`,
    );
  }
  const music = rights.accepted;

  const sfx = [];

  for (const [index, entry] of (config.sfx ?? []).entries()) {
    const resolved = await resolveEntry(entry, `sound effect ${index + 1}`);
    if (resolved) sfx.push(resolved);
  }

  const voiceover = config.voiceover
    ? await resolveEntry(config.voiceover, "voiceover")
    : null;

  return {
    enabled: music.length > 0 || sfx.length > 0 || Boolean(voiceover),
    music,
    sfx,
    voiceover,
    warnings,
  };
}

async function main() {
  const cli = parseCli();

  if (cli.help) {
    console.log(usage());
    return;
  }

  const brand = cli["brand-file"]
    ? await loadBrandFile(path.resolve(projectRoot, cli["brand-file"]))
    : await loadBrand(projectRoot, cli.brand);
  const platform = cli.platform ?? brand.defaultPlatform;
  const aspect = cli.aspect ?? brand.defaultAspect;
  const spec = overrideSafeArea(
    resolvePlatform(platform, aspect),
    brand.typography.safeAreaOverride,
  );

  if (!PLATFORM_IDS.includes(platform)) {
    throw new Error(`Unknown platform ${platform}`);
  }

  if (!ASPECT_PRESETS[aspect]) {
    throw new Error(`Unknown aspect ${aspect}`);
  }

  await mkdir(outputDir, { recursive: true });

  const resolvedManifestPath = cli["media-manifest"]
    ? path.resolve(projectRoot, cli["media-manifest"])
    : manifestPath;
  const manifest = JSON.parse(await readFile(resolvedManifestPath, "utf8"));

  if (!Array.isArray(manifest.assets) || manifest.assets.length < brand.scenes.length) {
    throw new Error(
      `This brand needs ${brand.scenes.length} selected media assets. ` +
        "Run the content pipeline and renderer sync first.",
    );
  }

  const assets = manifest.assets.slice(0, brand.scenes.length);
  // Only the clips actually used in this render are credited.
  const attribution = buildAttribution(assets);

  for (const asset of assets) {
    if (!asset.src || path.isAbsolute(asset.src)) {
      throw new Error(`Invalid media path: ${asset.filename}`);
    }

    const input = path.resolve(publicDir, asset.src);

    if (!input.startsWith(`${publicDir}${path.sep}`)) {
      throw new Error(`Media path is outside the public directory: ${asset.src}`);
    }

    await requireFile(
      input,
      "Selected footage file",
      'Run "npm run media:sync" in services/content-engine to refresh renderer media.',
    );

    if (asset.approvedForPublishing !== true) {
      console.log(`PREVIEW ONLY: ${asset.filename} is not approved.`);
    }
  }

  const brandLogo =
    typeof brand.logo === "string" && brand.logo.trim() ? brand.logo.trim() : null;
  const logoSpec = logoOverride ?? brandLogo;
  const logoPath = logoSpec
    ? path.resolve(logoOverride ? root : publicDir, logoSpec)
    : null;

  if (logoPath) {
    await requireFile(
      logoPath,
      "Brand logo",
      "Set brand.logo in the brand profile, add the logo under apps/renderer/public/branding, or set SOCIAL_AI_STUDIO_BRAND_LOGO.",
    );
  }

  fontPath = await resolveFont("bold", "SOCIAL_AI_STUDIO_FONT_BOLD");
  regularFontPath = await resolveFont("regular", "SOCIAL_AI_STUDIO_FONT_REGULAR");
  const exactMetrics = configureFontMetrics(fontPath);
  console.log(
    "Caption measuring:",
    exactMetrics ? "font advance tables" : "heuristic fallback",
  );

  const faceZones = await loadFaceZones(cli);
  const typography = brand.typography;

  // Face boxes are normalised to the source clip. They remain valid only when
  // the render does not crop the frame, i.e. 9:16 source into 9:16 output.
  const faceAvoidanceSupported = aspect === "9:16";
  const faceAvoidanceNote = faceZones.report
    ? faceAvoidanceSupported
      ? "enabled"
      : `disabled for aspect ${aspect} (supported: 9:16)`
    : faceZones.note;
  const endCardDuration = brand.endCard.duration ?? 4;
  const totalDuration = scriptDuration(brand) + endCardDuration;

  const textDir = path.join(outputDir, "text");
  await mkdir(textDir, { recursive: true });

  const sceneLayouts = [];
  const layoutWarnings = [];

  for (const [index, scene] of brand.scenes.entries()) {
    const asset = assets[index];
    const sceneTypography = { ...typography, ...(scene.typography ?? {}) };
    const sceneAnimation = scene.typography?.animation ?? null;
    const singleLineDuration = Number(scene.duration);
    const alphaExpression = sceneAnimation?.entrance === "fade"
      ? `min(if(lt(t,${sceneAnimation.entranceSeconds ?? 0.28}),t/${sceneAnimation.entranceSeconds ?? 0.28},1),if(gt(t,${singleLineDuration}-${sceneAnimation.exitSeconds ?? 0.2}),max(0,(${singleLineDuration}-t)/${sceneAnimation.exitSeconds ?? 0.2}),1))`
      : null;
    const enableExpression = sceneAnimation ? `between(t,0,${singleLineDuration})` : null;
    const rawFaces =
      faceZones.report && faceAvoidanceSupported
        ? facesForScene(faceZones.report, asset.filename, {
            start: 0,
            duration: scene.duration,
          })
        : [];
    const faces = normaliseFaceRects(rawFaces, spec.frame);

    const layout = layoutCaption({
      eyebrow: scene.eyebrow,
      headline: scene.headline,
      typography: sceneTypography,
      spec,
      faces,
    });

    for (const warning of layout.warnings) {
      layoutWarnings.push(`scene ${index + 1}: ${warning}`);
    }

    const eyebrowFile = layout.eyebrow
      ? await saveText(textDir, `scene-${index + 1}-eyebrow.txt`, layout.eyebrow.text)
      : null;

    const segments = [];

    for (const [segmentIndex, segment] of layout.headline.segments.entries()) {
      segments.push({
        ...segment,
        file: await saveText(
          textDir,
          `scene-${index + 1}-word-${segmentIndex + 1}.txt`,
          segment.text,
        ),
      });
    }

    sceneLayouts.push({
      scene,
      asset,
      layout,
      eyebrowFile,
      segments,
      typography: sceneTypography,
      alphaExpression,
      enableExpression,
      faces: faces.length,
    });
  }

  const endCardText = {
    title: await saveText(textDir, "end-title.txt", brand.endCard.title),
    tagline: await saveText(textDir, "end-tagline.txt", brand.endCard.tagline),
    label: await saveText(textDir, "end-label.txt", brand.endCard.label),
    cta: await saveText(textDir, "end-cta.txt", brand.endCard.cta),
  };

  const engagementCta = resolveEngagementCta(platform, brand);
  const engagementCtaText = engagementCta
    ? await saveText(textDir, "end-engagement-cta.txt", engagementCta.label)
    : null;

  const attributionTextFiles = [];

  for (const [index, line] of attribution.lines.entries()) {
    attributionTextFiles.push(
      await saveText(textDir, `end-attribution-${index + 1}.txt`, line),
    );
  }

  const audio = await resolveAudioAssets(brand, cli, platform);
  const firstAudioInput =
    assets.length + 1 + (logoPath ? 1 : 0); // assets + colour source (+ optional logo)

  const audioPlan = buildAudioPlan({
    duration: totalDuration,
    firstInputIndex: firstAudioInput,
    music: audio.music,
    sfx: audio.sfx,
    voiceover: audio.voiceover,
    ducking: brand.audio?.ducking,
    targetLoudnessLufs: brand.audio?.targetLoudnessLufs,
    truePeakDb: brand.audio?.truePeakDb,
  });

  const warnings = [
    ...audio.warnings,
    ...audioPlan.warnings,
    ...layoutWarnings,
  ];

  const args = [];

  for (const asset of assets) {
    args.push("-i", path.resolve(publicDir, asset.src));
  }

  const layoutScale = Math.min(spec.frame.width / 1080, spec.frame.height / 1920);

  args.push(
    "-f",
    "lavfi",
    "-i",
    `color=c=${brand.endCard.background}:s=${spec.frame.width}x${spec.frame.height}:r=30:d=${endCardDuration}`,
  );

  if (logoPath) {
    args.push(
      "-loop",
      "1",
      "-framerate",
      "30",
      "-t",
      String(endCardDuration),
      "-i",
      logoPath,
    );
  }

  const filters = [];

  for (const [index, entry] of sceneLayouts.entries()) {
    const { scene, layout, eyebrowFile, segments, typography: sceneTypography, alphaExpression, enableExpression } = entry;
    const sceneAnimation = sceneTypography.animation ?? null;
    const singleLineDuration = Number(scene.duration);
    const requestedStart = Math.max(0, Number(scene.sourceStartSeconds) || 0);
    const assetDuration = Number(entry.asset.durationSeconds);
    const maxStart = Number.isFinite(assetDuration) && assetDuration > 0
      ? Math.max(0, assetDuration - singleLineDuration - 0.05)
      : requestedStart;
    const sourceStart = Math.min(requestedStart, maxStart);
    const transition = scene.transition ?? null;
    const fadeSeconds = Math.max(0, Number(transition?.fadeSeconds) || 0);
    const steps = [
      `[${index}:v]trim=start=${sourceStart.toFixed(2)}:duration=${scene.duration}`,
      "setpts=PTS-STARTPTS",
      `scale=${spec.frame.width}:${spec.frame.height}:force_original_aspect_ratio=increase`,
      `crop=${spec.frame.width}:${spec.frame.height}`,
      "setsar=1",
      "fps=30",
    ];

    if (sceneTypography.scrimOpacity > 0) {
      steps.push(
        `drawbox=x=0:y=0:w=iw:h=ih:color=black@${sceneTypography.scrimOpacity}:t=fill`,
      );
    }

    if (layout.eyebrow && eyebrowFile) {
      steps.push(
        drawText(eyebrowFile, {
          size: layout.eyebrow.size,
          x: layout.eyebrow.x,
          y: layout.eyebrow.y,
          color: sceneTypography.eyebrowColor,
          font: regularFontPath,
          shadowColor: sceneTypography.shadowColor,
          borderWidth: sceneTypography.borderWidth,
          borderColor: sceneTypography.borderColor,
          alpha: alphaExpression,
          enable: enableExpression,
        }),
      );
    }

    for (const segment of segments) {
      const delay = Number(segment.delaySeconds) || 0;
      const entrance = sceneAnimation?.entranceSeconds ?? 0.28;
      const exit = sceneAnimation?.exitSeconds ?? 0.2;
      const wordAlpha = sceneAnimation?.entrance === "fade"
        ? `min(if(lt(t,${delay}),0,if(lt(t,${delay + entrance}),(t-${delay})/${entrance},1)),if(gt(t,${singleLineDuration}-${exit}),max(0,(${singleLineDuration}-t)/${exit}),1))`
        : null;

      steps.push(
        drawText(segment.file, {
          size: segment.size,
          x: Math.round(segment.x),
          y: Math.round(segment.y),
          color: segment.color,
          font: segment.weight === "regular" ? regularFontPath : fontPath,
          shadowColor: sceneTypography.shadowColor,
          borderWidth: sceneTypography.borderWidth,
          borderColor: sceneTypography.borderColor,
          alpha: wordAlpha,
          enable: enableExpression,
        }),
      );
    }

    // Deliberate transition: only formats that request a dip get one. It is
    // applied after captions so the whole beat resolves together, and the
    // opening scene never fades in from black.
    if (fadeSeconds > 0 && transition?.type === "dip-to-black") {
      if (index > 0) steps.push(`fade=t=in:st=0:d=${fadeSeconds}`);
      if (index < sceneLayouts.length - 1) {
        steps.push(`fade=t=out:st=${Math.max(0, singleLineDuration - fadeSeconds)}:d=${fadeSeconds}`);
      }
    }

    filters.push(`${steps.join(",")}[scene${index}]`);
  }

  const cardIndex = assets.length;
  const logoIndex = assets.length + 1;
  const cardScale = Math.round(250 * layoutScale);
  const centred = "(w-text_w)/2";
  let endCardBase = "cardbase";

  const endCardFilters = [`[${cardIndex}:v]setsar=1[cardbase]`];

  if (logoPath) {
    endCardFilters.push(
      `[${logoIndex}:v]scale=${cardScale}:-1[logo]`,
      `[cardbase][logo]overlay=(W-w)/2:${Math.round(420 * (spec.frame.height / 1920))}:shortest=1[cardlogo]`,
    );
    endCardBase = "cardlogo";
  }

  endCardFilters.push(
    `[${endCardBase}]${drawText(endCardText.title, {
      size: Math.round(76 * layoutScale),
      y: Math.round(870 * (spec.frame.height / 1920)),
      x: centred,
      color: typography.color,
      font: fontPath,
      shadowColor: typography.shadowColor,
    })}[cardtitle]`,
    `[cardtitle]${drawText(endCardText.tagline, {
      size: Math.round(34 * layoutScale),
      y: Math.round(990 * (spec.frame.height / 1920)),
      color: typography.eyebrowColor,
      font: regularFontPath,
      x: centred,
      shadowColor: typography.shadowColor,
    })}[cardtagline]`,
    `[cardtagline]${drawText(endCardText.label, {
      size: Math.round(28 * layoutScale),
      y: Math.round(1170 * (spec.frame.height / 1920)),
      color: typography.eyebrowColor,
      font: regularFontPath,
      x: centred,
      shadowColor: typography.shadowColor,
    })}[cardlabel]`,
    `[cardlabel]${drawText(endCardText.cta, {
      size: Math.round(43 * layoutScale),
      y: Math.round(1230 * (spec.frame.height / 1920)),
      x: centred,
      color: typography.color,
      font: fontPath,
      shadowColor: typography.shadowColor,
    })}[cardcta]`,
  );

  // Compact credit block below the CTA, inside the end-card safe margin. It is
  // two short lines for a typical campaign and never a full credits page.
  let endCardLabel = "cardcta";

  for (const [index, file] of attributionTextFiles.entries()) {
    const nextLabel = `cardcredit${index}`;
    endCardFilters.push(
      `[${endCardLabel}]${drawText(file, {
        size: Math.round((index === 0 ? 25 : 22) * layoutScale),
        y: Math.round((1368 + index * 38) * (spec.frame.height / 1920)),
        x: centred,
        color: typography.eyebrowColor,
        font: regularFontPath,
        shadowColor: typography.shadowColor,
      })}[${nextLabel}]`,
    );
    endCardLabel = nextLabel;
  }

  if (engagementCta && engagementCtaText) {
    // Brief platform CTA button: Subscribe on Shorts; Follow + Like on
    // TikTok and Reels. It sits on the end card only.
    const box = engagementCtaBox({ spec, label: engagementCta.label });
    const nextLabel = "cardengage";
    endCardFilters.push(
      `[${endCardLabel}]drawbox=x=${box.x}:y=${box.y}:w=${box.width}:h=${box.height}:color=${engagementCta.background}:t=fill,` +
        `drawbox=x=${box.x}:y=${box.y}:w=${box.width}:h=${box.height}:color=${engagementCta.borderColor}:t=4,` +
        `${drawText(engagementCtaText, {
          size: box.fontSize,
          x: "(w-text_w)/2",
          y: `${box.y}+(${box.height}-text_h)/2`,
          color: engagementCta.textColor,
          font: fontPath,
          shadowColor: "black@0.45",
          borderWidth: 0,
        })}[${nextLabel}]`,
    );
    endCardLabel = nextLabel;
  }

  filters.push(...endCardFilters);

  const concatInputs = [
    ...brand.scenes.map((_, index) => `[scene${index}]`),
    `[${endCardLabel}]`,
  ].join("");

  filters.push(
    `${concatInputs}concat=n=${brand.scenes.length + 1}:v=1:a=0[outv]`,
  );

  if (audioPlan.enabled) {
    filters.push(...audioPlan.filters);
  }

  for (const input of audioPlan.inputs) {
    if (input.loop) {
      args.push("-stream_loop", "-1");
    }

    args.push("-i", input.path);
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stem = brand.outputStem ?? brand.id;
  const output = path.join(outputDir, `${stem}-modern-${timestamp}.mp4`);

  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[outv]",
  );

  if (audioPlan.enabled) {
    args.push(
      "-map",
      `[${audioPlan.outputLabel}]`,
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-ar",
      String(audioPlan.sampleRate),
      "-ac",
      "2",
    );
  } else {
    args.push("-an");
  }

  args.push(
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-r",
    "30",
    "-fps_mode",
    "cfr",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-y",
    output,
  );

  const provenance = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    brand: brand.id,
    platform,
    platformLabel: spec.label,
    aspect,
    frame: { width: spec.frame.width, height: spec.frame.height },
    durationSeconds: totalDuration,
    audio: {
      enabled: audioPlan.enabled,
      musicTracks: audioPlan.inputs.length ? audio.music.length : 0,
      sfx: audio.sfx.length,
      voiceover: Boolean(audio.voiceover),
      musicRights: audio.music.map((entry) => ({
        trackId: entry.trackId ?? null,
        rightsStatus: entry.rightsStatus ?? null,
        mode: entry.rights?.mode ?? null,
        destination: entry.rights?.destination ?? null,
        allowedDestinations: entry.allowedDestinations ?? [],
        synthetic: entry.synthetic === true,
      })),
    },
    captions: sceneLayouts.map((entry) => ({
      filename: entry.asset.filename,
      sourceStartSeconds: Math.min(
        Math.max(0, Number(entry.scene.sourceStartSeconds) || 0),
        Number.isFinite(Number(entry.asset.durationSeconds))
          ? Math.max(0, Number(entry.asset.durationSeconds) - Number(entry.scene.duration) - 0.05)
          : Number(entry.scene.sourceStartSeconds) || 0,
      ),
      transition: entry.scene.transition ?? null,
      eyebrow: entry.layout.eyebrow?.text ?? null,
      lines: entry.layout.headline.lines.map((line) => line.text),
      emphasis: entry.typography.emphasis ?? null,
      emphasisWords: entry.typography.emphasisWords ?? [],
      segments: entry.layout.headline.segments?.map((segment) => ({
        text: segment.text,
        x: Math.round(segment.x),
        y: Math.round(segment.y),
        size: segment.size,
        weight: segment.weight,
        color: segment.color,
        emphasis: segment.emphasis,
        delaySeconds: segment.delaySeconds,
      })) ?? [],
      typographyProfile: entry.typography.id ?? null,
      animation: entry.typography.animation ?? null,
      block: entry.layout.block,
      facesDetected: entry.faces,
    })),
    safeZone: spec.safe,
    engagementCta: engagementCta
      ? { platform: engagementCta.platform, label: engagementCta.label }
      : null,
    attribution,
    faceZones: faceZones.source,
    faceAvoidance: {
      supported: faceAvoidanceSupported,
      status: faceAvoidanceNote,
      clipsWithFaces: sceneLayouts.filter((entry) => entry.faces > 0).length,
    },
    warnings,
    publishingApproved: false,
  };

  const provenancePath = output.replace(/\.mp4$/, ".provenance.json");

  console.log("\nSOCIAL AI STUDIO - PRODUCTION RENDER");
  console.log("-----------------------------------");
  console.log("Brand:", brand.name, `(${brand.id})`);
  console.log("Platform:", spec.label, `(${platform})`);
  console.log("Frame:", `${spec.frame.width}x${spec.frame.height}`, `(${aspect})`);
  console.log("Safe zone:", JSON.stringify(spec.safe));
  console.log("Face zones:", faceZones.source ?? faceZones.note);
  console.log("Face avoidance:", faceAvoidanceNote);
  console.log("Clips:", assets.map((asset) => asset.filename).join(", "));
  console.log("Bold font:", fontPath);
  console.log("Regular font:", regularFontPath);
  console.log("Natural playback: source timing preserved (trim + timestamp reset)");
  console.log("Frame rate: 30 FPS constant");
  console.log("Audio:", audioPlan.enabled ? "enabled" : "silent");
  console.log(
    "Attribution:",
    attribution.required
      ? `${attribution.assetCount} Pexels clip(s), visible on the end card`
      : "not required",
  );
  console.log("Publishing: disabled");

  for (const warning of warnings) {
    console.log(`WARNING: ${warning}`);
  }

  if (cli["dry-run"]) {
    console.log("\nFFmpeg arguments:\n", args.map((arg) => JSON.stringify(arg)).join(" "));
    console.log("\nDRY RUN - nothing rendered.");
    return;
  }

  console.log("Output:", output);
  console.log("\nRendering...\n");

  await runFFmpeg(args);

  await writeFile(provenancePath, JSON.stringify(provenance, null, 2) + "\n", "utf8");

  if (audio.voiceover?.cues) {
    const srt = buildSrt(audio.voiceover.cues);
    const srtPath = output.replace(/\.mp4$/, ".srt");

    if (srt.trim() !== "") {
      await writeFile(srtPath, srt, "utf8");
      console.log("Subtitles (sidecar):", srtPath);
    }
  }

  console.log("\nRENDER COMPLETED");
  console.log(output);
  console.log("Provenance:", provenancePath);
}

main().catch((error) => {
  console.error("\nRENDER FAILED:", error.message);
  process.exitCode = 1;
});
