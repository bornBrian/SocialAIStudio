
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../../..");
const footageDirectory = path.join(projectRoot, "assets", "footage");

const supportedExtensions = new Set([
  ".mp4",
  ".mov",
  ".mkv",
  ".webm",
  ".m4v",
]);

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "Unknown";

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = (seconds % 60).toFixed(2);

  return `${minutes}m ${remainingSeconds}s`;
}

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function inspectVideo(filePath) {
  const fileInfo = await stat(filePath);

  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      filePath,
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );

  const metadata = JSON.parse(stdout);

  const video = metadata.streams.find(
    (stream) => stream.codec_type === "video",
  );

  const audio = metadata.streams.find(
    (stream) => stream.codec_type === "audio",
  );

  if (!video) {
    throw new Error("No video stream found.");
  }

  const width = video.width;
  const height = video.height;
  const duration = Number(metadata.format.duration);

  const frameRate = video.avg_frame_rate || video.r_frame_rate;

  const orientation =
    width > height
      ? "Landscape"
      : width < height
        ? "Portrait"
        : "Square";

  const verticalSuitable =
    height > width && height >= 1280 && width >= 720;

  return {
    name: path.basename(filePath),
    size: formatSize(fileInfo.size),
    width,
    height,
    orientation,
    duration: formatDuration(duration),
    frameRate,
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name || "No audio",
    verticalSuitable,
  };
}

async function main() {
  console.log("\nSOCIAL AI STUDIO — MEDIA INSPECTOR");
  console.log("---------------------------------");

  const entries = await readdir(footageDirectory, {
    withFileTypes: true,
  });

  const videos = entries.filter(
    (entry) =>
      entry.isFile() &&
      supportedExtensions.has(path.extname(entry.name).toLowerCase()),
  );

  if (videos.length === 0) {
    console.log("No supported video files found.");
    return;
  }

  for (const video of videos) {
    const filePath = path.join(footageDirectory, video.name);

    console.log(`\nFILE: ${video.name}`);

    try {
      const result = await inspectVideo(filePath);

      console.log(`Size: ${result.size}`);
      console.log(`Resolution: ${result.width} × ${result.height}`);
      console.log(`Orientation: ${result.orientation}`);
      console.log(`Duration: ${result.duration}`);
      console.log(`Frame rate: ${result.frameRate}`);
      console.log(`Video codec: ${result.videoCodec}`);
      console.log(`Audio codec: ${result.audioCodec}`);
      console.log(
        `Vertical social format: ${result.verticalSuitable ? "Suitable by dimensions" : "Needs review or reframing"}`,
      );
    } catch (error) {
      console.error(`Inspection failed: ${error.message}`);
    }
  }

  console.log("\nInspection completed. Original files were not modified.");
}

main().catch((error) => {
  console.error(`Media inspection failed: ${error.message}`);
  process.exitCode = 1;
});
