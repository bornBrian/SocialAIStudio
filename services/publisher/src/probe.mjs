/**
 * Local media probe for platform validation.
 *
 * Reads real stream and container facts with ffprobe. It makes no network
 * call. The injection point exists so tests do not need a real video file.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

export function probeMedia(file, { spawn = spawnSync } = {}) {
  const result = spawn(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,width,height",
      "-show_entries",
      "format=duration,size,format_name",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );

  if (result.error || result.status !== 0) {
    return { ok: false, reason: "ffprobe could not read the media file." };
  }

  try {
    const parsed = JSON.parse(result.stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    const format = parsed.format ?? {};

    if (!video) return { ok: false, reason: "The file has no video stream." };

    return {
      ok: true,
      width: video.width ?? null,
      height: video.height ?? null,
      durationSeconds: format.duration ? Number(Number(format.duration).toFixed(3)) : null,
      bytes: format.size ? Number(format.size) : null,
      // ffprobe reports the whole MP4 family as "mov,mp4,m4a,..."; the upload
      // contract names the real container, which the extension settles.
      container:
        path.extname(String(file)).toLowerCase() === ".mp4"
          ? "mp4"
          : String(format.format_name ?? "").split(",")[0] || null,
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
    };
  } catch {
    return { ok: false, reason: "ffprobe output was not valid JSON." };
  }
}
