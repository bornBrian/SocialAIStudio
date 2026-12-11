/* global console, process */

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readFile,
  writeFile,
  mkdir,
  access,
} from "node:fs/promises";
import { spawn } from "node:child_process";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const publicDir = path.join(root, "public");
const outputDir = path.join(root, "out");

const manifestPath = path.join(root, "src", "generated-media.json");
const logoOverride = process.env.SOCIAL_AI_STUDIO_BRAND_LOGO;
const logoPath = logoOverride
  ? path.resolve(root, logoOverride)
  : path.join(publicDir, "branding", "clearskin-icon.png");

let fontPath = null;
let regularFontPath = null;

const scenes = [
  {
    duration: 3.5,
    eyebrow: "A MORE PERSONAL APPROACH TO SKINCARE",
    lines: ["YOUR SKINCARE ROUTINE", "IS MISSING SOMETHING?"],
  },
  {
    duration: 3.5,
    eyebrow: "UNDERSTAND YOUR SKIN",
    lines: ["KNOW YOUR SKIN.", "NOT JUST YOUR ROUTINE."],
  },
  {
    duration: 4,
    eyebrow: "CLEARSKIN AI",
    lines: ["SCAN. UNDERSTAND.", "TRACK VISIBLE CHANGES."],
  },
];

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

function ffPath(value) {
  return path.resolve(value)
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):/, "$1\\:");
}

function drawText(file, options = {}) {
  const {
    size = 62,
    y = 1400,
    color = "white",
    font = fontPath,
    x = 76,
  } = options;

  return [
    `drawtext=fontfile='${ffPath(font)}'`,
    `textfile='${ffPath(file)}'`,
    `fontsize=${size}`,
    `fontcolor=${color}`,
    `x=${x}`,
    `y=${y}`,
    "shadowcolor=black@0.65",
    "shadowx=2",
    "shadowy=3",
    "borderw=1",
    "bordercolor=black@0.25",
  ].join(":");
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

async function saveText(filename, content) {
  const file = path.join(outputDir, filename);
  await writeFile(file, content, "utf8");
  return file;
}

async function main() {
  await mkdir(outputDir, { recursive: true });

  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  );

  if (!Array.isArray(manifest.assets) || manifest.assets.length < 3) {
    throw new Error(
      "At least three selected media assets are required. " +
        "Run the content pipeline and renderer sync first.",
    );
  }

  const assets = manifest.assets.slice(0, 3);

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
      `Run "npm run media:sync" in services/content-engine to refresh renderer media.`,
    );

    if (asset.approvedForPublishing !== true) {
      console.log(`PREVIEW ONLY: ${asset.filename} is not approved.`);
    }
  }

  await requireFile(
    logoPath,
    "Brand logo",
    "Set SOCIAL_AI_STUDIO_BRAND_LOGO or add the logo under apps/renderer/public/branding.",
  );

  fontPath = await resolveFont("bold", "SOCIAL_AI_STUDIO_FONT_BOLD");
  regularFontPath = await resolveFont(
    "regular",
    "SOCIAL_AI_STUDIO_FONT_REGULAR",
  );

  const text = [];

  for (let i = 0; i < scenes.length; i += 1) {
    const scene = scenes[i];

    const eyebrow = await saveText(
      `scene-${i + 1}-eyebrow.txt`,
      scene.eyebrow,
    );

    const lineOne = await saveText(
      `scene-${i + 1}-line-one.txt`,
      scene.lines[0],
    );

    const lineTwo = await saveText(
      `scene-${i + 1}-line-two.txt`,
      scene.lines[1],
    );

    text.push({ eyebrow, lineOne, lineTwo });
  }

  const title = await saveText("end-title.txt", "ClearSkin AI");
  const tagline = await saveText("end-tagline.txt", "YOUR SKIN, MEASURED.");
  const label = await saveText("end-label.txt", "AVAILABLE ON GOOGLE PLAY");
  const cta = await saveText("end-cta.txt", "Search: ClearSkin AI");

  const args = [];

  for (const asset of assets) {
    args.push("-i", path.resolve(publicDir, asset.src));
  }

  args.push(
    "-f", "lavfi",
    "-i", "color=c=0x101010:s=1080x1920:r=30:d=4",
    "-loop", "1",
    "-framerate", "30",
    "-t", "4",
    "-i", logoPath,
  );

  const filters = [];

  for (let i = 0; i < scenes.length; i += 1) {
    const scene = scenes[i];
    const files = text[i];

    filters.push(
      `[${i}:v]` +
      `trim=duration=${scene.duration},` +
      "setpts=PTS-STARTPTS," +
      "scale=1080:1920:force_original_aspect_ratio=increase," +
      "crop=1080:1920," +
      "setsar=1," +
      "fps=30," +
      "drawbox=x=0:y=0:w=iw:h=ih:color=black@0.13:t=fill," +
      `${drawText(files.eyebrow, {
        size: 25,
        y: 1240,
        color: "0xE9DCC0",
        font: regularFontPath,
      })},` +
      `${drawText(files.lineOne, {
        size: 62,
        y: 1330,
      })},` +
      `${drawText(files.lineTwo, {
        size: 62,
        y: 1410,
      })}` +
      `[scene${i}]`,
    );
  }

  filters.push(
    "[3:v]setsar=1[cardbase]",
    "[4:v]scale=250:-1[logo]",
    "[cardbase][logo]overlay=(W-w)/2:420:shortest=1[cardlogo]",
    `[cardlogo]${drawText(title, {
      size: 76,
      y: 870,
      x: "(w-text_w)/2",
    })}[cardtitle]`,
    `[cardtitle]${drawText(tagline, {
      size: 34,
      y: 990,
      color: "0xE9DCC0",
      font: regularFontPath,
      x: "(w-text_w)/2",
    })}[cardtagline]`,
    `[cardtagline]${drawText(label, {
      size: 28,
      y: 1170,
      color: "0xE9DCC0",
      font: regularFontPath,
      x: "(w-text_w)/2",
    })}[cardlabel]`,
    `[cardlabel]${drawText(cta, {
      size: 43,
      y: 1230,
      x: "(w-text_w)/2",
    })}[endcard]`,
    "[scene0][scene1][scene2][endcard]concat=n=4:v=1:a=0[outv]",
  );

  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-");

  const output = path.join(
    outputDir,
    `clearskin-modern-${timestamp}.mp4`,
  );

  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[outv]",
    "-an",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "18",
    "-r", "30",
    "-fps_mode", "cfr",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    "-y", output,
  );

  console.log("\nSOCIAL AI STUDIO - MODERN PREVIEW");
  console.log("--------------------------------");
  console.log("Clips:", assets.map((asset) => asset.filename).join(", "));
  console.log("Bold font:", fontPath);
  console.log("Regular font:", regularFontPath);
  console.log("Natural playback: source timing preserved (trim + timestamp reset)");
  console.log("Frame rate: 30 FPS constant");
  console.log("Audio: not added yet");
  console.log("Publishing: disabled");
  console.log("Output:", output);
  console.log("\nRendering...\n");

  await runFFmpeg(args);

  console.log("\nRENDER COMPLETED");
  console.log(output);
}

main().catch((error) => {
  console.error("\nRENDER FAILED:", error.message);
  process.exitCode = 1;
});
