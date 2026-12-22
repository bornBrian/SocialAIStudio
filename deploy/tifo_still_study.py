"""Collect public Tifo still frames + transcripts for a style study.

YouTube blocks full video download from this network (HTTP 403), so this
script uses the official public preview stills that YouTube serves for every
video (maxres1-3, sd1-3, hq1-3, maxresdefault) plus the auto transcript.
The stills show the layout, palette, type and illustration style across the
film's running time. Only used to study; nothing is reused in our films.

Usage: python deploy/tifo_still_study.py [out_dir]
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "tmp" / "tifo-study-out"

VIDEOS = [
    ("scfC01I9wAI", "Real Madrid & Vinicius Junior"),
    ("TGFBaILwv7E", "FIFA's secret plan to sell the World Cup"),
    ("sm8E0N8qWW8", "Why does everyone hate Millwall?"),
    ("LfdVyDkj6kg", "What happened to Schalke?"),
]


def fetch(url, dest: Path, timeout=25):
    r = subprocess.run(["curl", "-sS", "-L", "-m", str(timeout), "-o", str(dest), "-w", "%{http_code}", url], capture_output=True, text=True)
    return r.stdout.strip() == "200" and dest.exists() and dest.stat().st_size > 3000


def vtt_to_text(vtt: str) -> str:
    words = []
    for block in re.split(r"\n\s*\n", vtt):
        lines = [l for l in block.split("\n") if l and "-->" not in l and not l.startswith(("WEBVTT", "Kind:", "Language:"))]
        text = re.sub(r"<[^>]+>", "", " ".join(lines)).strip()
        if text:
            words.append(text)
    raw = " ".join(words).split()
    out, i = [], 0
    while i < len(raw):
        if i + 2 < len(raw) and raw[i] == raw[i + 1] == raw[i + 2]:
            out.append(raw[i]); i += 3
        elif i + 1 < len(raw) and raw[i] == raw[i + 1]:
            out.append(raw[i]); i += 2
        else:
            out.append(raw[i]); i += 1
    return " ".join(out)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    summary = []
    for vid, label in VIDEOS:
        folder = OUT / vid
        folder.mkdir(exist_ok=True)
        meta = subprocess.run(
            ["python", "-m", "yt_dlp", "--skip-download", "--no-warnings", "--print", "%(title)s\t%(duration)s\t%(view_count)s\t%(upload_date)s", f"https://www.youtube.com/watch?v={vid}"],
            capture_output=True, text=True, timeout=120,
        ).stdout.strip().split("\t")
        info = {"id": vid, "label": label, "title": meta[0] if len(meta) > 0 else "", "durationSeconds": float(meta[1]) if len(meta) > 1 and meta[1] else 0, "views": int(meta[2]) if len(meta) > 2 and meta[2] else 0, "uploadDate": meta[3] if len(meta) > 3 else ""}
        stills = []
        for name in ["maxresdefault", "maxres1", "maxres2", "maxres3", "sd1", "sd2", "sd3", "hq1", "hq2", "hq3"]:
            dest = folder / f"{name}.jpg"
            if dest.exists() and dest.stat().st_size > 3000:
                stills.append(name)
                continue
            if fetch(f"https://i.ytimg.com/vi/{vid}/{name}.jpg", dest):
                stills.append(name)
            elif dest.exists():
                dest.unlink()
        info["stills"] = stills
        # Transcript.
        subprocess.run(["python", "-m", "yt_dlp", "--skip-download", "--no-warnings", "--write-auto-subs", "--sub-langs", "en.*", "--sub-format", "vtt", "-o", str(folder / "cap.%(ext)s"), f"https://www.youtube.com/watch?v={vid}"], capture_output=True, text=True, timeout=180)
        vtts = sorted(folder.glob("cap*.vtt"))
        if vtts:
            text = vtt_to_text(vtts[0].read_text(encoding="utf-8", errors="ignore"))
            (folder / "transcript.txt").write_text(text, encoding="utf-8")
            info["words"] = len(text.split())
            info["wordsPerMinute"] = round(info["words"] / (max(1.0, info["durationSeconds"]) / 60), 1) if info["durationSeconds"] else None
        (folder / "metadata.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
        summary.append(info)
        print(json.dumps({k: info.get(k) for k in ("id", "label", "durationSeconds", "views", "words", "wordsPerMinute", "stills")}), flush=True)
    (OUT / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
