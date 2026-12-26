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


# --- Speech normalisation -------------------------------------------------
# Kokoro reads digits literally or inconsistently ("two zero two six"). The
# narration is spoken, so years, scorelines, money, percentages and ordinals
# are converted to words before synthesis.

_ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
]
_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_ORDINAL_WORDS = {
    1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth", 6: "sixth",
    7: "seventh", 8: "eighth", 9: "ninth", 10: "tenth", 11: "eleventh",
    12: "twelfth", 13: "thirteenth", 14: "fourteenth", 15: "fifteenth",
    16: "sixteenth", 17: "seventeenth", 18: "eighteenth", 19: "nineteenth",
    20: "twentieth", 30: "thirtieth", 40: "fortieth", 50: "fiftieth",
    60: "sixtieth", 70: "seventieth", 80: "eightieth", 90: "ninetieth",
}


def int_to_words(n: int) -> str:
    n = int(n)
    if n < 20:
        return _ONES[n]
    if n < 100:
        tens, rem = divmod(n, 10)
        return _TENS[tens] + (f"-{_ONES[rem]}" if rem else "")
    if n < 1000:
        hundreds, rem = divmod(n, 100)
        return f"{_ONES[hundreds]} hundred" + (f" and {int_to_words(rem)}" if rem else "")
    if n < 10000:
        thousands, rem = divmod(n, 1000)
        return f"{int_to_words(thousands)} thousand" + (f" {int_to_words(rem)}" if rem else "")
    return " ".join(int_to_words(int(d)) for d in str(n))


def ordinal_to_words(n: int) -> str:
    if n in _ORDINAL_WORDS:
        return _ORDINAL_WORDS[n]
    if n < 100:
        tens, rem = divmod(n, 10)
        return f"{_TENS[tens]}-{_ORDINAL_WORDS[rem]}"
    return int_to_words(n)


def year_to_words(year: int) -> str:
    if 1900 <= year <= 1999:
        rest = year - 1900
        return "nineteen hundred" if rest == 0 else f"nineteen {int_to_words(rest)}"
    if 2000 <= year <= 2009:
        rest = year - 2000
        return "two thousand" if rest == 0 else f"two thousand and {int_to_words(rest)}"
    if 2010 <= year <= 2099:
        return f"twenty {int_to_words(year - 2000)}"
    return int_to_words(year)


def normalise_for_speech(text: str, pronunciations=None) -> str:
    """Rewrite spoken text so a TTS voice reads it like a presenter."""
    out = text
    for phrase, spoken in (pronunciations or {}).items():
        out = re.sub(re.escape(phrase), spoken, out, flags=re.IGNORECASE)

    def money(match):
        amount = int(float(match.group(2)))
        currency = {"£": "pounds", "€": "euros", "$": "dollars", "¥": "yen"}.get(match.group(1), "pounds")
        scale = {"b": "billion", "bn": "billion", "m": "million", "k": "thousand"}.get(match.group(3).lower(), "")
        words = f"{int_to_words(amount)} {scale} {currency}".replace("  ", " ")
        return words.strip()

    out = re.sub(r"([£€$¥])\s?(\d+(?:\.\d+)?)\s?(bn|b|m|k)\b", money, out, flags=re.IGNORECASE)

    out = re.sub(r"\b((?:18|19|20)\d0)s\b", lambda m: f"{year_to_words(int(m.group(1)))}s", out)
    out = re.sub(r"\b(\d+(?:\.\d+)?)%", lambda m: f"{int_to_words(int(float(m.group(1))))} per cent", out)
    out = re.sub(r"\b(\d{1,2})-(?:(\d{1,2}))\b",
                 lambda m: f"{int_to_words(int(m.group(1)))} {'all' if m.group(1) == m.group(2) else int_to_words(int(m.group(2)))}",
                 out)
    out = re.sub(r"\b(1[1-9]\d{2}|20\d{2})\b", lambda m: year_to_words(int(m.group(1))), out)
    out = re.sub(r"\b(\d{1,2})(st|nd|rd|th)\b",
                 lambda m: ordinal_to_words(int(m.group(1))), out, flags=re.IGNORECASE)
    out = re.sub(r"\b(\d{1,4})\b", lambda m: int_to_words(int(m.group(1))), out)
    return re.sub(r"\s{2,}", " ", out).strip()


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
    """Synthesise one scene and return (audio, sample_rate, sentence_cues).

    Sentence cues are timed from the real audio: each synthesis chunk knows its
    own duration, and the sentences inside it are apportioned by character
    count. That is accurate enough for captions (a few hundredths of a second)
    and exact for the scene boundary.
    """
    import numpy as np
    sr = 24000
    assembled = [np.zeros(int(round(0.12 * sr)), dtype=np.float32)]
    cursor_samples = len(assembled[0])
    cues = []
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    for p_index, paragraph in enumerate(paragraphs):
        units = chunk_sentences(sentences(paragraph), chunk_chars)
        for u_index, unit in enumerate(units):
            audio, sr = kokoro.create(" ".join(unit), voice=voice_value, speed=speed, lang=lang)
            audio = trim(np.asarray(audio, dtype=np.float32), sr)
            start = cursor_samples / sr
            assembled.append(audio)
            cursor_samples += len(audio)
            total_chars = max(1, sum(len(s) for s in unit))
            char_cursor = 0
            for sentence_text in unit:
                share = len(sentence_text) / total_chars
                seg_start = start + (len(audio) / sr) * (char_cursor / total_chars)
                char_cursor += len(sentence_text)
                seg_end = start + (len(audio) / sr) * (char_cursor / total_chars)
                cues.append({
                    "text": sentence_text,
                    "startSeconds": round(seg_start, 3),
                    "endSeconds": round(seg_end, 3),
                })
            if u_index < len(units) - 1:
                gap = np.zeros(int(round(sentence_gap * sr)), dtype=np.float32)
                assembled.append(gap)
                cursor_samples += len(gap)
        if p_index < len(paragraphs) - 1:
            gap = np.zeros(int(round(paragraph_gap * sr)), dtype=np.float32)
            assembled.append(gap)
            cursor_samples += len(gap)
    tail = np.zeros(int(round(0.20 * sr)), dtype=np.float32)
    assembled.append(tail)
    full = np.concatenate(assembled).astype(np.float32)
    peak = float(np.max(np.abs(full))) if len(full) else 0.0
    if peak > 0:
        full = full * (0.82 / peak)
    return full, sr, cues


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
    pronunciations = cfg.get("pronunciations") or {}
    vo_dir = work_dir / "vo"
    vo_dir.mkdir(parents=True, exist_ok=True)
    result = {"engine": "kokoro", "voice": label, "lang": lang, "speed": speed, "scenes": []}
    total_words = 0
    total_seconds = 0.0
    for scene in scenes:
        scene_id = int(scene.get("scene_id") or len(result["scenes"]) + 1)
        text = str(scene.get("narration") or "").strip()
        if not text:
            continue
        spoken = normalise_for_speech(text, pronunciations)
        audio, sr, cues = kokoro_scene(kokoro, spoken, voice_value, speed, lang, sentence_gap, paragraph_gap, chunk_chars)
        file_name = f"scene-{scene_id:02d}.wav"
        sf.write(vo_dir / file_name, audio, sr)
        duration = round(len(audio) / sr, 3)
        words = len(text.split())
        total_words += words
        total_seconds += duration
        wpm = round(words / duration * 60, 1) if duration else 0.0
        result["scenes"].append({
            "scene_id": scene_id,
            "file": f"vo/{file_name}",
            "durationSeconds": duration,
            "words": words,
            "wordsPerMinute": wpm,
            "sentences": cues,
        })
        print(f"  kokoro scene {scene_id:02d}: {duration:5.2f}s  {wpm:5.1f} wpm - {text[:56]}")
    result["sampleRate"] = 24000
    result["totalWords"] = total_words
    result["totalSeconds"] = round(total_seconds, 3)
    result["wordsPerMinute"] = round(total_words / total_seconds * 60, 1) if total_seconds else 0.0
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

    story = json.loads(Path(args.storyboard).read_text(encoding="utf-8-sig"))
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
