"""Study Tifo films from their own YouTube uploads (for analysis only).

For each video id this script downloads a low-resolution copy and its English
transcript, then writes:
  metadata.json      - title, duration, views, upload date
  transcript.txt     - plain narration text with word count / words per minute
  cuts.json          - scene-cut timestamps, cut count, average shot length
  frames/fNNNN.jpg   - one frame every 2 seconds
  sheet-NN.jpg       - 4x4 contact sheets of those frames

Nothing from Tifo is reused in our films. This is a style study: rhythm,
colour, layout, type and pacing targets.

Usage: python deploy/tifo_frame_study.py [out_dir]
"""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "tmp" / "tifo-study-out"

VIDEOS = [
    ("scfC01I9wAI", "Real Madrid & Vinicius Junior"),
    ("TGFBaILwv7E", "FIFA's secret plan to sell the World Cup"),
    ("sm8E0N8qWW8", "Why does everyone hate Millwall?"),
    ("LfdVyDkj6kg", "What happened to Schalke?"),
]


def run(cmd, timeout=600, cwd=None):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd=cwd)


def probe_duration(path):
    out = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)]).stdout.strip()
    return round(float(out or 0), 2)


def vtt_to_text(vtt):
    words = []
    for block in re.split(r"\n\s*\n", vtt):
        lines = [l for l in block.split("\n") if l and "-->" not in l and not l.startswith(("WEBVTT", "Kind:", "Language:"))]
        text = re.sub(r"<[^>]+>", "", " ".join(lines)).strip()
        if text:
            words.append(text)
    # Auto captions roll lines 2-3 times. Keep a word only when the triple is new.
    raw = " ".join(words).split()
    out = []
    i = 0
    while i < len(raw):
        if i + 2 < len(raw) and raw[i] == raw[i + 1] == raw[i + 2]:
            out.append(raw[i]); i += 3
        elif i + 1 < len(raw) and raw[i] == raw[i + 1]:
            out.append(raw[i]); i += 2
        else:
            out.append(raw[i]); i += 1
    return " ".join(out)


def main():
    out_root = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    out_root.mkdir(parents=True, exist_ok=True)
    summary = []
    for vid, label in VIDEOS:
        folder = out_root / vid
        folder.mkdir(exist_ok=True)
        print(f"== {vid}: {label}", flush=True)

        meta = run(["yt-dlp", "--skip-download", "--no-warnings", "--print", "%(title)s\t%(duration)s\t%(view_count)s\t%(upload_date)s", f"https://www.youtube.com/watch?v={vid}"], timeout=120)
        parts = (meta.stdout.strip().split("\t") + ["", "", "", ""])[:4]
        info = {"id": vid, "label": label, "title": parts[0], "durationSeconds": float(parts[1] or 0), "views": int(parts[2] or 0), "uploadDate": parts[3]}
        (folder / "metadata.json").write_text(json.dumps(info, indent=2), encoding="utf-8")

        # Transcript (auto captions).
        sub = run(["yt-dlp", "--skip-download", "--no-warnings", "--write-auto-subs", "--sub-langs", "en.*", "--sub-format", "vtt", "-o", str(folder / "cap.%(ext)s"), f"https://www.youtube.com/watch?v={vid}"], timeout=180)
        vtts = sorted(folder.glob("cap*.vtt"))
        if vtts:
            text = vtt_to_text(vtts[0].read_text(encoding="utf-8", errors="ignore"))
            (folder / "transcript.txt").write_text(text, encoding="utf-8")
            words = len(text.split())
            info["words"] = words
            info["wordsPerMinute"] = round(words / (max(1.0, info["durationSeconds"]) / 60), 1)
            info["transcriptSource"] = vtts[0].name
        else:
            print("  no transcript:", (sub.stderr or "")[-160:], flush=True)

        # Video at 480p (or lower).
        video = folder / "video.mp4"
        if not video.exists():
            dl = run(["yt-dlp", "--no-warnings", "-f", "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480]/b", "--merge-output-format", "mp4", "-o", str(folder / "video.%(ext)s"), f"https://www.youtube.com/watch?v={vid}"], timeout=900)
            if dl.returncode != 0:
                print("  download failed:", (dl.stderr or "")[-200:], flush=True)
                info["videoDownloaded"] = False
                (folder / "metadata.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
                summary.append(info)
                continue
        info["videoDownloaded"] = True
        info["durationSeconds"] = probe_duration(video)

        # One frame every 2 seconds + contact sheets (4 x 4).
        frames_dir = folder / "frames"
        if frames_dir.exists():
            shutil.rmtree(frames_dir)
        frames_dir.mkdir()
        run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(video), "-vf", "fps=1/2,scale=480:-2", "-q:v", "4", str(frames_dir / "f%04d.jpg")], timeout=300)
        frames = sorted(frames_dir.glob("f*.jpg"))
        info["frames"] = len(frames)
        for sheet_index in range(0, len(frames), 16):
            canvas = Image.new("RGB", (480 * 4, 270 * 4), (0, 0, 0))
            for j, frame in enumerate(frames[sheet_index:sheet_index + 16]):
                im = Image.open(frame).convert("RGB")
                im.thumbnail((480, 270))
                canvas.paste(im, ((j % 4) * 480 + (480 - im.width) // 2, (j // 4) * 270 + (270 - im.height) // 2))
            canvas.save(folder / f"sheet-{sheet_index // 16 + 1:02d}.jpg", quality=86)

        # Scene cuts.
        sc = run(["ffmpeg", "-hide_banner", "-i", str(video), "-vf", "select='gt(scene,0.3)',showinfo", "-an", "-f", "null", "-"], timeout=600)
        cuts = [round(float(m), 2) for m in re.findall(r"pts_time:([0-9.]+)", sc.stderr or "")]
        gaps = [round(b - a, 2) for a, b in zip(cuts, cuts[1:]) if b - a > 0.2]
        cuts_data = {
            "cutCount": len(cuts),
            "cutsPerMinute": round(len(cuts) / (max(1.0, info["durationSeconds"]) / 60), 1),
            "medianShotSeconds": sorted(gaps)[len(gaps) // 2] if gaps else None,
            "longestShots": sorted(gaps, reverse=True)[:10],
            "cutTimes": cuts,
        }
        (folder / "cuts.json").write_text(json.dumps(cuts_data, indent=2), encoding="utf-8")
        info["cutCount"] = len(cuts)
        info["cutsPerMinute"] = cuts_data["cutsPerMinute"]
        info["medianShotSeconds"] = cuts_data["medianShotSeconds"]
        (folder / "metadata.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
        summary.append({k: info.get(k) for k in ("id", "label", "title", "durationSeconds", "views", "uploadDate", "words", "wordsPerMinute", "frames", "cutCount", "cutsPerMinute", "medianShotSeconds", "videoDownloaded")})
        print("  done:", json.dumps(summary[-1]), flush=True)
    (out_root / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("ALL DONE")


if __name__ == "__main__":
    main()
