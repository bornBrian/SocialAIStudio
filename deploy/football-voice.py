"""Zero-cost narration for Football Plays.

Engines:
  kokoro  local Kokoro-82M (Apache 2.0). Works offline, no API key. Voice is a
          weighted blend (default: 60% bm_george + 25% bm_lewis + 15% bm_daniel,
          en-gb, speed 1.02) read from config/channels/footbaplays.json.
  edge    Microsoft Edge neural voice (needs network; may be blocked).

We match a calm British documentary tone with our own voice. We never clone a
real person's voice.

Usage:
  python deploy/football-voice.py <storyboard.json> <work-dir> [--engine kokoro|edge] [--voice NAME] [--speed 1.02] [--rate +4%] [--pitch -3Hz]

Writes <work-dir>/vo/scene-NN.wav (or .mp3) and <work-dir>/vo/vo.json:
  { "voice": "...", "engine": "...", "scenes": [ { "scene_id": 1, "file": "vo/scene-01.wav", "durationSeconds": 4.1 } ] }
"""
import argparse
import asyncio
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHANNEL_FILE = ROOT / "config" / "channels" / "footbaplays.json"

DEFAULT_MODEL_DIRS = [
    str(Path.home() / ".clearskin" / "kokoro"),
    "/usr/share/kokoro",
]
VOICE_PREFIX_LANG = {"a": "en-us", "b": "en-gb"}


def probe_duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    return round(float(out), 3)


def sentences(text: str):
    parts = re.split(r"(?<=[.!?])\s+", re.sub(r"\s+", " ", text).strip())
    return [part.strip() for part in parts if part.strip()]


def chunk_sentences(sents, max_chars):
    chunks, current, length = [], [], 0
    for sentence in sents:
        extra = len(sentence) + (1 if current else 0)
        if current and length + extra > max_chars:
            chunks.append(current)
            current, length = [sentence], len(sentence)
        else:
            current.append(sentence)
            length += extra
    if current:
        chunks.append(current)
    return chunks or [sents]


def trim(audio, sr, floor=0.004):
    import numpy as np
    loud = np.flatnonzero(np.abs(audio) > floor)
    if not len(loud):
        return audio
    pad = int(0.02 * sr)
    return audio[max(0, loud[0] - pad): loud[-1] + pad]


def kokoro_scene(kokoro, text, voice_value, speed, lang, sentence_gap, paragraph_gap, chunk_chars):
    import numpy as np
    sr = 24000
    assembled = [np.zeros(int(round(0.18 * sr)), dtype=np.float32)]
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    for p_index, paragraph in enumerate(paragraphs):
        units = chunk_sentences(sentences(paragraph), chunk_chars)
        for u_index, unit in enumerate(units):
            audio, sr = kokoro.create(" ".join(unit), voice=voice_value, speed=speed, lang=lang)
            audio = trim(np.asarray(audio, dtype=np.float32), sr)
            assembled.append(audio)
            if u_index < len(units) - 1:
                assembled.append(np.zeros(int(round(sentence_gap * sr)), dtype=np.float32))
        if p_index < len(paragraphs) - 1:
            assembled.append(np.zeros(int(round(paragraph_gap * sr)), dtype=np.float32))
    assembled.append(np.zeros(int(round(0.22 * sr)), dtype=np.float32))
    full = np.concatenate(assembled).astype(np.float32)
    peak = float(np.max(np.abs(full))) if len(full) else 0.0
    if peak > 0:
        full = full * (0.70 / peak)
    return full, sr


def resolve_kokoro_voice(kokoro, channel, explicit_voice, explicit_speed):
    import numpy as np
    cfg = channel.get("voice") or {}
    speed = float(explicit_speed or cfg.get("speed") or 1.02)
    lang = str(cfg.get("lang") or "en-gb")
    blend = cfg.get("voiceBlend") or []
    if explicit_voice:
        return kokoro.get_voice_style(explicit_voice), explicit_voice, VOICE_PREFIX_LANG.get(explicit_voice[:1], "en-us"), speed
    parts = [(str(e.get("name", "")).strip(), float(e.get("weight", 0))) for e in blend if isinstance(e, dict)]
    parts = [(n, w) for n, w in parts if n and w > 0]
    if not parts:
        return kokoro.get_voice_style("bm_george"), "bm_george", lang, speed
    total = sum(w for _, w in parts)
    combined = None
    for name, weight in parts:
        style = np.asarray(kokoro.get_voice_style(name), dtype=np.float32) * (weight / total)
        combined = style if combined is None else combined + style
    label = " + ".join(f"{n} {round((w / total) * 100)}%" for n, w in parts)
    return combined.astype(np.float32), label, lang, speed


def run_kokoro(scenes, work_dir: Path, explicit_voice, explicit_speed):
    try:
        from kokoro_onnx import Kokoro
    except ImportError:
        print("kokoro-onnx is not installed. Run: python -m pip install kokoro-onnx soundfile", file=sys.stderr)
        sys.exit(1)
    import soundfile as sf
    channel = json.loads(CHANNEL_FILE.read_text(encoding="utf-8"))
    model_dir = next((Path(d) for d in DEFAULT_MODEL_DIRS if (Path(d) / "kokoro-v1.0.onnx").exists()), None)
    if model_dir is None:
        print("Kokoro model not found. Put kokoro-v1.0.onnx and voices-v1.0.bin in ~/.clearskin/kokoro.", file=sys.stderr)
        sys.exit(1)
    kokoro = Kokoro(str(model_dir / "kokoro-v1.0.onnx"), str(model_dir / "voices-v1.0.bin"))
    voice_value, label, lang, speed = resolve_kokoro_voice(kokoro, channel, explicit_voice, explicit_speed)
    cfg = channel.get("voice") or {}
    chunk_chars = max(80, int(cfg.get("chunkChars", 220)))
    sentence_gap = float(cfg.get("sentenceGap", 0.3))
    paragraph_gap = float(cfg.get("paragraphGap", 0.5))
    vo_dir = work_dir / "vo"
    vo_dir.mkdir(parents=True, exist_ok=True)
    result = {"engine": "kokoro", "voice": label, "lang": lang, "speed": speed, "scenes": []}
    for scene in scenes:
        scene_id = int(scene.get("scene_id") or len(result["scenes"]) + 1)
        text = str(scene.get("narration") or "").strip()
        if not text:
            continue
        audio, sr = kokoro_scene(kokoro, text, voice_value, speed, lang, sentence_gap, paragraph_gap, chunk_chars)
        file_name = f"scene-{scene_id:02d}.wav"
        sf.write(vo_dir / file_name, audio, sr)
        duration = round(len(audio) / sr, 3)
        result["scenes"].append({"scene_id": scene_id, "file": f"vo/{file_name}", "durationSeconds": duration})
        print(f"  kokoro scene {scene_id:02d}: {duration:5.2f}s - {text[:60]}")
    return result


async def run_edge(scenes, work_dir: Path, voice, rate, pitch):
    import edge_tts
    vo_dir = work_dir / "vo"
    vo_dir.mkdir(parents=True, exist_ok=True)
    result = {"engine": "edge", "voice": voice, "rate": rate, "pitch": pitch, "scenes": []}
    for scene in scenes:
        scene_id = int(scene.get("scene_id") or len(result["scenes"]) + 1)
        text = str(scene.get("narration") or "").strip()
        if not text:
            continue
        out_file = vo_dir / f"scene-{scene_id:02d}.mp3"
        communicate = edge_tts.Communicate(text, voice=voice, rate=rate, pitch=pitch)
        with out_file.open("wb") as fh:
            async for chunk in communicate.stream():
                if chunk["type"] == "audio":
                    fh.write(chunk["data"])
        duration = probe_duration(out_file)
        result["scenes"].append({"scene_id": scene_id, "file": f"vo/{out_file.name}", "durationSeconds": duration})
        print(f"  edge scene {scene_id:02d}: {duration:5.2f}s - {text[:60]}")
        await asyncio.sleep(0.25)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("storyboard")
    parser.add_argument("work_dir")
    parser.add_argument("--engine", choices=["kokoro", "edge"], default="kokoro")
    parser.add_argument("--voice", default=None)
    parser.add_argument("--speed", type=float, default=None)
    parser.add_argument("--rate", default="+4%")
    parser.add_argument("--pitch", default="-3Hz")
    args = parser.parse_args()

    story = json.loads(Path(args.storyboard).read_text(encoding="utf-8"))
    scenes = story.get("scenes") or []
    if not scenes:
        print("Storyboard has no scenes.", file=sys.stderr)
        sys.exit(1)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    if args.engine == "edge":
        result = asyncio.run(run_edge(scenes, work_dir, args.voice or "en-GB-OliverNeural", args.rate, args.pitch))
    else:
        result = run_kokoro(scenes, work_dir, args.voice, args.speed)
    (work_dir / "vo" / "vo.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    total = sum(s["durationSeconds"] for s in result["scenes"])
    print(f"Voice ready ({result['engine']}): {len(result['scenes'])} scenes, {total:.1f}s, voice {result['voice']}")


if __name__ == "__main__":
    main()
