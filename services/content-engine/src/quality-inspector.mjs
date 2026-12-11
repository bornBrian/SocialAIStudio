
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../../..");
const catalogueFile = path.join(scriptDirectory, "..", "data", "media-catalog.json");
const outputDirectory = path.join(scriptDirectory, "..", "data");

async function runFFmpeg(args) {
  const { stderr } = await execFileAsync("ffmpeg", args, {
    maxBuffer: 10 * 1024 * 1024,
    timeout: 180000,
    windowsHide: true,
  });

  return stderr;
}

function average(values) {
  if (!values.length) return null;
  return Number(
    (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2),
  );
}

function extractSamples(stderr) {
  const keys = ["YLOW", "YAVG", "YHIGH", "SATAVG"];
  const values = {};

  for (const key of keys) {
    values[key] = [
      ...stderr.matchAll(
        new RegExp(`lavfi\\.signalstats\\.${key}=([\\d.]+)`, "g"),
      ),
    ]
      .map((match) => Number(match[1]))
      .filter(Number.isFinite);
  }

  const count = Math.min(...keys.map((key) => values[key].length));

  const frames = Array.from({ length: count }, (_, index) => ({
    darkLevel: values.YLOW[index],
    brightness: values.YAVG[index],
    brightLevel: values.YHIGH[index],
    saturation: values.SATAVG[index],
  }));

  return {
    sampleCount: frames.length,
    averageBrightness: average(frames.map((frame) => frame.brightness)),
    averageDarkLevel: average(frames.map((frame) => frame.darkLevel)),
    averageBrightLevel: average(frames.map((frame) => frame.brightLevel)),
    averageSaturation: average(frames.map((frame) => frame.saturation)),
    averageContrastRange: average(
      frames.map((frame) => frame.brightLevel - frame.darkLevel),
    ),
  };
}

async function analyseVideo(asset) {
  const filePath = path.join(projectRoot, asset.relativePath);

  const technicalOutput = await runFFmpeg([
    "-hide_banner",
    "-i", filePath,
    "-vf",
    "scale=320:-2,blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-50dB:d=2,blurdetect",
    "-an",
    "-f", "null",
    "-",
  ]);

  const brightnessOutput = await runFFmpeg([
    "-hide_banner",
    "-i", filePath,
    "-vf",
    "scale=320:-2,fps=1,signalstats,metadata=mode=print",
    "-an",
    "-f", "null",
    "-",
  ]);

  const blackIntervals = [];
  const frozenIntervals = [];

  for (const line of technicalOutput.split(/\r?\n/)) {
    const blackMatch = line.match(
      /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/,
    );

    if (blackMatch) {
      blackIntervals.push({
        start: Number(blackMatch[1]),
        end: Number(blackMatch[2]),
        duration: Number(blackMatch[3]),
      });
    }

    const freezeMatch = line.match(/freeze_start:([\d.]+)/);

    if (freezeMatch) {
      frozenIntervals.push({
        start: Number(freezeMatch[1]),
      });
    }
  }

  const blurScores = [
    ...technicalOutput.matchAll(/blur mean:\s*([-\d.]+)/g),
  ]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite);

  const visualMetrics = extractSamples(brightnessOutput);
  const flags = [];

  if (blackIntervals.length > 0) {
    flags.push("black-frames-detected");
  }

  if (frozenIntervals.length > 0) {
    flags.push("possible-frozen-segment");
  }

  if (visualMetrics.sampleCount === 0) {
    flags.push("brightness-analysis-unavailable");
  } else {
    if (visualMetrics.averageBrightness < 35) {
      flags.push("possible-underexposure");
    }

    if (visualMetrics.averageBrightness > 220) {
      flags.push("possible-overexposure");
    }
  }

  if (blurScores.length === 0) {
    flags.push("blur-analysis-unavailable");
  }

  return {
    filename: asset.filename,
    analysedAt: new Date().toISOString(),
    analysisResolution: "320px-wide",
    blackIntervals,
    frozenIntervals,
    blurMean: average(blurScores),
    visualMetrics,
    flags,
    qualityStatus: flags.length
      ? "needs-attention"
      : "technical-check-passed",
    visualReview: "pending",
    approvedForPublishing: false,
  };
}

async function main() {
  console.log("\nSOCIAL AI STUDIO - AUTOMATED QUALITY INSPECTION");
  console.log("----------------------------------------------");

  const catalogue = JSON.parse(await readFile(catalogueFile, "utf8"));
  const results = [];

  for (const asset of catalogue.assets) {
    console.log(`Analysing: ${asset.filename}`);

    try {
      const result = await analyseVideo(asset);
      results.push(result);

      console.log(`  Status: ${result.qualityStatus}`);
      console.log(`  Blur mean: ${result.blurMean ?? "Unavailable"}`);
      console.log(
        `  Brightness: ${result.visualMetrics.averageBrightness ?? "Unavailable"}`,
      );
      console.log(
        `  Contrast range: ${result.visualMetrics.averageContrastRange ?? "Unavailable"}`,
      );
      console.log(
        `  Flags: ${result.flags.length ? result.flags.join(", ") : "None"}`,
      );
    } catch (error) {
      results.push({
        filename: asset.filename,
        analysedAt: new Date().toISOString(),
        qualityStatus: "analysis-failed",
        error: error.message,
        visualReview: "pending",
        approvedForPublishing: false,
      });

      console.error(`  Analysis failed: ${error.message}`);
    }
  }

  await mkdir(outputDirectory, { recursive: true });

  const report = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    totalAnalysed: results.length,
    technicalChecksPassed: results.filter(
      (item) => item.qualityStatus === "technical-check-passed",
    ).length,
    needingAttention: results.filter(
      (item) => item.qualityStatus === "needs-attention",
    ).length,
    analysisFailures: results.filter(
      (item) => item.qualityStatus === "analysis-failed",
    ).length,
    results,
  };

  await writeFile(
    path.join(outputDirectory, "quality-report.json"),
    JSON.stringify(report, null, 2) + "\n",
    "utf8",
  );

  console.log("\n----------------------------------------------");
  console.log(`Videos analysed: ${results.length}`);
  console.log(`Technical checks passed: ${report.technicalChecksPassed}`);
  console.log(`Need attention: ${report.needingAttention}`);
  console.log(`Analysis failures: ${report.analysisFailures}`);
  console.log("Report: data/quality-report.json");
  console.log("Original videos were not modified.");
  console.log("Publishing approval remains disabled for every asset.");
}

main().catch((error) => {
  console.error(`Quality inspection failed: ${error.message}`);
  process.exitCode = 1;
});
