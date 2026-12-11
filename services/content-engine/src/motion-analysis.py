
import cv2
import numpy as np
import os
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FOOTAGE_DIR = ROOT / "assets" / "footage"
REPORT_FILE = ROOT / "services" / "content-engine" / "data" / "motion-report.json"

detector = cv2.ORB_create(nfeatures=1200)
matcher = cv2.BFMatcher(cv2.NORM_HAMMING)

def analyse(path):
    cap = cv2.VideoCapture(str(path))

    if not cap.isOpened():
        return {"error": "Could not open video"}

    fps = cap.get(cv2.CAP_PROP_FPS)
    interval = max(1, round(fps / 2)) if fps > 0 else 12

    translations = []
    rotations = []
    confidences = []
    previous = None
    sampled_frames = 0
    index = 0

    while True:
        ok, frame = cap.read()
        if not ok:
            break

        if index % interval == 0:
            height, width = frame.shape[:2]
            new_width = 480
            frame = cv2.resize(
                frame,
                (new_width, round(height * new_width / width))
            )
            current = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            sampled_frames += 1

            if previous is not None:
                kp1, des1 = detector.detectAndCompute(previous, None)
                kp2, des2 = detector.detectAndCompute(current, None)

                if des1 is not None and des2 is not None:
                    pairs = matcher.knnMatch(des1, des2, k=2)
                    good = [
                        m for pair in pairs if len(pair) == 2
                        for m, n in [pair]
                        if m.distance < 0.75 * n.distance
                    ]

                    if len(good) >= 12:
                        src = np.float32(
                            [kp1[m.queryIdx].pt for m in good]
                        )
                        dst = np.float32(
                            [kp2[m.trainIdx].pt for m in good]
                        )

                        matrix, mask = cv2.estimateAffinePartial2D(
                            src, dst,
                            method=cv2.RANSAC,
                            ransacReprojThreshold=3.0
                        )

                        if matrix is not None and mask is not None:
                            confidence = float(mask.sum() / len(good))
                            dx = float(matrix[0, 2])
                            dy = float(matrix[1, 2])
                            angle = float(np.degrees(
                                np.arctan2(matrix[1, 0], matrix[0, 0])
                            ))

                            translations.append(float(np.hypot(dx, dy)))
                            rotations.append(abs(angle))
                            confidences.append(confidence)

            previous = current

        index += 1

    cap.release()

    def summary(values):
        if not values:
            return None

        return {
            "median": round(float(np.median(values)), 3),
            "p95": round(float(np.percentile(values, 95)), 3),
            "maximum": round(float(np.max(values)), 3)
        }

    return {
        "sampledFrames": sampled_frames,
        "trackedTransitions": len(translations),
        "translationPixels": summary(translations),
        "rotationDegrees": summary(rotations),
        "medianTrackingConfidence": (
            round(float(np.median(confidences)), 3)
            if confidences else None
        )
    }

def main():
    REPORT_FILE.parent.mkdir(parents=True, exist_ok=True)

    try:
        report = json.loads(REPORT_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        report = {}

    videos = sorted(
        p for p in FOOTAGE_DIR.rglob("*")
        if p.is_file() and p.suffix.lower() in {".mp4", ".mov", ".m4v"}
    )

    print("\nSOCIAL AI STUDIO - AUTOMATED MOTION ANALYSIS")
    print("-------------------------------------------")
    print("Videos found:", len(videos))

    analysed = 0
    reused = 0

    for path in videos:
        filename = path.name
        stat = path.stat()
        cached = report.get(filename)

        if (
            cached
            and cached.get("fileSize") == stat.st_size
            and cached.get("modifiedTimeNs") == stat.st_mtime_ns
        ):
            print("Cached:", filename)
            reused += 1
            continue

        print("\nAnalysing:", filename)

        result = analyse(path)
        result["fileSize"] = stat.st_size
        result["modifiedTimeNs"] = stat.st_mtime_ns

        report[filename] = result
        analysed += 1

        print(json.dumps(result, indent=2))

    current_names = {p.name for p in videos}
    report = {
        name: value for name, value in report.items()
        if name in current_names
    }

    REPORT_FILE.write_text(
        json.dumps(report, indent=2),
        encoding="utf-8"
    )

    print("\n-------------------------------------------")
    print("Videos analysed:", analysed)
    print("Cached results reused:", reused)
    print("Motion report:", REPORT_FILE)

if __name__ == "__main__":
    main()
