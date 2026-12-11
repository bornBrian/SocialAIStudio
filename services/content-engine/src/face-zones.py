"""
Face zone detection for caption placement.

Samples each clip a couple of times per second, finds the largest frontal face
and writes normalised bounding boxes. The renderer uses those boxes to keep
captions off faces instead of guessing.

This is a placement hint, not a face recognition system: no identities, no
embeddings, no data leaves the machine. When no face is found the clip simply
has no boxes and captions fall back to the platform safe zone.

Output: services/content-engine/data/face-zones.json

The renderer consumes this report only for 9:16 output: boxes are normalised to
source frames, so a crop to another aspect would invalidate the mapping.
"""

import argparse
import json
import sys
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[3]
FOOTAGE_DIR = ROOT / "assets" / "footage"
SELECTION_FILE = ROOT / "services" / "content-engine" / "data" / "selected-media.json"
OUTPUT_FILE = ROOT / "services" / "content-engine" / "data" / "face-zones.json"

MIN_FACE_RATIO = 0.03          # ignore specks smaller than 3% of the frame width
SAMPLE_FPS = 2                 # samples per second
MAX_SAMPLES = 60               # hard cap per clip


def load_cascade():
    candidates = [
        Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml",
        Path(cv2.data.haarcascades) / "haarcascade_frontalface_alt2.xml",
    ]

    for candidate in candidates:
        if candidate.exists():
            cascade = cv2.CascadeClassifier(str(candidate))
            if not cascade.empty():
                return cascade

    return None


def analyse(path, cascade):
    capture = cv2.VideoCapture(str(path))

    if not capture.isOpened():
        return {"error": "Could not open video"}

    fps = capture.get(cv2.CAP_PROP_FPS) or 30
    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    step = max(1, round(fps / SAMPLE_FPS))

    faces = []
    index = 0
    samples = 0

    while samples < MAX_SAMPLES:
        ok, frame = capture.read()

        if not ok:
            break

        if index % step != 0:
            index += 1
            continue

        index += 1
        samples += 1

        height, width = frame.shape[:2]
        grey = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        grey = cv2.equalizeHist(grey)

        detections = cascade.detectMultiScale(
            grey,
            scaleFactor=1.12,
            minNeighbors=6,
            minSize=(max(32, int(width * 0.08)), max(32, int(width * 0.08))),
        )

        if len(detections) == 0:
            continue

        # Keep the largest face: it is the subject we must not cover.
        x, y, w, h = max(detections, key=lambda box: box[2] * box[3])

        if w / width < MIN_FACE_RATIO:
            continue

        faces.append(
            {
                "time": round(samples / SAMPLE_FPS, 2),
                "x": round(x / width, 4),
                "y": round(y / height, 4),
                "w": round(w / width, 4),
                "h": round(h / height, 4),
            }
        )

    capture.release()

    return {
        "samples": samples,
        "frameCount": frame_count,
        "faces": faces,
    }


def selected_footage():
    """Only the clips the renderer will actually use."""
    if not SELECTION_FILE.exists():
        raise SystemExit(
            f"Selection file not found: {SELECTION_FILE}. Run media selection first."
        )

    selection = json.loads(SELECTION_FILE.read_text(encoding="utf-8"))
    assets = selection.get("assets") or []
    paths = []

    for asset in assets:
        relative = asset.get("relativePath")

        if not relative:
            continue

        path = (ROOT / relative).resolve()

        if not path.is_relative_to(FOOTAGE_DIR.resolve()):
            print(f"  skipped unsafe path: {relative}")
            continue

        if path.is_file():
            paths.append(path)

    if not paths:
        raise SystemExit("No selected footage files were found on disk.")

    return sorted(paths)


def main():
    parser = argparse.ArgumentParser(description="Detect face zones for caption placement")
    parser.add_argument(
        "--selected",
        action="store_true",
        help="Analyse only clips referenced by data/selected-media.json",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=OUTPUT_FILE,
        help="Report path (default: data/face-zones.json)",
    )
    args = parser.parse_args()

    cascade = load_cascade()

    if cascade is None:
        print("OpenCV face cascade not found; writing an empty report.")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text("{}\n", encoding="utf-8")
        return 0

    report = {}

    if args.selected:
        print("Face-zone source: selected media")
        video_files = selected_footage()
    else:
        print("Face-zone source: all footage")
        video_files = sorted(
            [path for path in FOOTAGE_DIR.rglob("*.mp4") if path.is_file()]
        )

    if not video_files:
        print(f"No footage found under {FOOTAGE_DIR}.")
        return 0

    print(f"Detecting face zones in {len(video_files)} clip(s)...")

    for path in video_files:
        result = analyse(path, cascade)
        report[path.name] = result
        count = len(result.get("faces", []))
        print(f"  {path.name}: {count} face sample(s)")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, indent=2) + "\n",
        encoding="utf-8",
    )

    print(f"\nFace zones written: {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
