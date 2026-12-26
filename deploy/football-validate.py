#!/usr/bin/env python3
"""Football storyboard validator: checks storyboard.json against channel rules.

Usage:
  py -3 deploy/football-validate.py --storyboard tmp/football-storyboard/Vinicius\\ Junior/story.json
  py -3 deploy/football-validate.py --storyboard tmp/football-storyboard/Vinicius\\ Junior/story.json --channel footbaplays
"""

import json
import os
import sys
import argparse

CHANNEL_CONFIG = "config/channels/footbaplays.json"

# Speaking rate for duration verification
SPEAKING_RATE_WPM = 150

# Target ranges
MIN_WORDS = 900
MAX_WORDS = 1500
MIN_DURATION_MINUTES = 6
MAX_DURATION_MINUTES = 10
MIN_SCENE_DURATION = 4.0
MAX_SCENE_DURATION = 6.5

# Forbidden filler phrases (generic padding)
FILLER_PHRASES = [
    "and so the story of",
    "continues.",
    "transition:",
    "summary segment",
    "key takeaways",
]


def load_json(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def validate_storyboard(storyboard_path: str, channel_slug: str = "footbaplays") -> dict:
    """Validate a storyboard against channel rules. Returns errors and warnings."""
    story = load_json(storyboard_path)
    scenes = story.get("scenes", [])
    errors = []
    warnings = []

    # Load channel config
    channel_config = load_json(CHANNEL_CONFIG)
    script_rules = channel_config.get("scriptRules", {})
    visuals = channel_config.get("visuals", {})
    allowed_visual_types = visuals.get("allowedVisualTypes", [])
    forbidden_phrases = [p.lower() for p in script_rules.get("forbiddenPhrases", [])]
    scene_seconds = script_rules.get("sceneSeconds", [4, 6.5])
    max_consecutive_same_visual = visuals.get("maxConsecutiveSameVisual", 1)

    # 1. Check scene count (flexible range)
    scene_count = len(scenes)
    expected_count = script_rules.get("sceneCount", [50, 150])
    if scene_count < expected_count[0] or scene_count > expected_count[1]:
        warnings.append(f"Scene count {scene_count} outside expected range {expected_count}")

    # 2. Calculate actual word count from narration segments
    total_words = 0
    for scene in scenes:
        narration = scene.get("narration_segment", "")
        if narration:
            total_words += len(narration.split())
        else:
            # Fall back to lines
            lines = scene.get("lines", [])
            if isinstance(lines, list):
                for line in lines:
                    if isinstance(line, str):
                        total_words += len(line.split())

    if total_words < MIN_WORDS:
        errors.append(f"Word count {total_words} below minimum {MIN_WORDS}")
    if total_words > MAX_WORDS:
        warnings.append(f"Word count {total_words} above maximum {MAX_WORDS}")

    # 3. Calculate actual total duration from sum of scene durations
    sum_durations = sum(s.get("duration", 0) for s in scenes)
    declared_total = story.get("total", 0)

    # Check that declared total matches sum of durations
    if abs(sum_durations - declared_total) > 0.5:
        errors.append(
            f"Declared total ({declared_total:.1f}s) does not match sum of scene durations "
            f"({sum_durations:.1f}s). Difference: {abs(sum_durations - declared_total):.1f}s"
        )

    # Check duration range (6-10 minutes)
    duration_minutes = sum_durations / 60
    if duration_minutes < MIN_DURATION_MINUTES:
        errors.append(f"Total duration {duration_minutes:.1f} min below minimum {MIN_DURATION_MINUTES} min")
    if duration_minutes > MAX_DURATION_MINUTES:
        warnings.append(f"Total duration {duration_minutes:.1f} min above maximum {MAX_DURATION_MINUTES} min")

    # 4. Check scene durations
    for scene in scenes:
        dur = scene.get("duration", 0)
        if dur < scene_seconds[0] or dur > scene_seconds[1]:
            warnings.append(f"Scene {scene.get('id', '?')} duration {dur:.1f}s outside range {scene_seconds}")

    # Also verify duration matches word count
    for scene in scenes:
        narration = scene.get("narration_segment", "")
        if narration:
            words = len(narration.split())
            expected_dur = max(scene_seconds[0], min(scene_seconds[1], (words / SPEAKING_RATE_WPM) * 60))
            actual_dur = scene.get("duration", 0)
            if abs(expected_dur - actual_dur) > 0.1:
                warnings.append(
                    f"Scene {scene.get('id', '?')} duration {actual_dur:.1f}s does not match "
                    f"word count ({words} words -> {expected_dur:.1f}s)"
                )

    # 5. Check no two consecutive scenes with same visual_type
    for i in range(1, len(scenes)):
        prev_visual = scenes[i-1].get("visual_type", "")
        curr_visual = scenes[i].get("visual_type", "")
        if prev_visual and curr_visual and prev_visual == curr_visual:
            errors.append(f"Scenes {scenes[i-1].get('id', '?')} and {scenes[i].get('id', '?')} have same visual_type: {curr_visual}")

    # 6. Check visual_type is allowed
    for scene in scenes:
        vt = scene.get("visual_type", "")
        if vt and vt not in allowed_visual_types:
            errors.append(f"Scene {scene.get('id', '?')} has invalid visual_type: {vt}")

    # 7. Check forbidden phrases
    all_text = ""
    for scene in scenes:
        narration = scene.get("narration_segment", "")
        if narration:
            all_text += " " + narration
        lines = scene.get("lines", [])
        if isinstance(lines, list):
            for line in lines:
                if isinstance(line, str):
                    all_text += " " + line
        caption = scene.get("caption", "")
        if isinstance(caption, str):
            all_text += " " + caption
    all_text_lower = all_text.lower()
    for phrase in forbidden_phrases:
        if phrase in all_text_lower:
            errors.append(f"Forbidden phrase found: '{phrase}'")

    # 8. Check for generic filler phrases
    for scene in scenes:
        narration = scene.get("narration_segment", "").lower()
        for filler in FILLER_PHRASES:
            if filler in narration:
                warnings.append(f"Scene {scene.get('id', '?')} contains filler phrase: '{filler}'")

    # 9. Check first scene is not a plain logo card
    if scenes:
        first_layout = scenes[0].get("layout", "")
        if first_layout in ["end_card", "logo_card"]:
            errors.append("First scene must not be a plain logo/end card")

    # 10. Check image files exist (if referenced)
    for scene in scenes:
        image_file = scene.get("imageFile", "")
        if image_file:
            if not os.path.exists(image_file):
                warnings.append(f"Scene {scene.get('id', '?')} references missing image: {image_file}")

    # 11. Check music mood changes
    moods = [s.get("music_mood", "") for s in scenes]
    unique_moods = set(moods)
    if len(unique_moods) < 2:
        warnings.append("Only one music mood used throughout - consider varying moods")

    # 12. Check text overflow
    for scene in scenes:
        lines = scene.get("lines", [])
        if isinstance(lines, list):
            for line in lines:
                if isinstance(line, str) and len(line) > 100:
                    warnings.append(f"Scene {scene.get('id', '?')} has very long line ({len(line)} chars) - may overflow")

    # 13. Check each scene has meaningful narration (not empty)
    for scene in scenes:
        narration = scene.get("narration_segment", "")
        lines = scene.get("lines", [])
        has_content = bool(narration.strip()) or (isinstance(lines, list) and any(isinstance(l, str) and l.strip() for l in lines))
        if not has_content:
            errors.append(f"Scene {scene.get('id', '?')} has no narration content")

    # 14. Check visual evidence has claim IDs
    scenes_with_claims = 0
    for scene in scenes:
        claim_ids = scene.get("associated_claim_ids", [])
        if claim_ids:
            scenes_with_claims += 1
    if scenes_with_claims == 0:
        warnings.append("No scenes have associated claim IDs")

    result = {
        "storyboard": storyboard_path,
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "scene_count": scene_count,
        "estimated_words": total_words,
        "sum_durations": round(sum_durations, 1),
        "declared_total": declared_total,
        "duration_minutes": round(duration_minutes, 1),
        "unique_visual_types": len(set(s.get("visual_type", "") for s in scenes)),
        "unique_music_moods": len(unique_moods),
        "scenes_with_claims": scenes_with_claims,
    }

    return result


def main():
    parser = argparse.ArgumentParser(description="Football storyboard validator")
    parser.add_argument("--storyboard", required=True, help="Path to story.json")
    parser.add_argument("--channel", default="footbaplays", help="Channel slug")
    args = parser.parse_args()

    result = validate_storyboard(args.storyboard, args.channel)

    print(f"\n{'='*60}")
    print(f"STORYBOARD VALIDATION: {result['storyboard']}")
    print(f"{'='*60}")
    print(f"Valid: {'PASS' if result['valid'] else 'FAIL'}")
    print(f"Scenes: {result['scene_count']}")
    print(f"Estimated words: {result['estimated_words']}")
    print(f"Sum of durations: {result['sum_durations']:.1f}s ({result['sum_durations']/60:.1f} min)")
    print(f"Declared total: {result['declared_total']:.1f}s")
    print(f"Duration: {result['duration_minutes']:.1f} min")
    print(f"Unique visual types: {result['unique_visual_types']}")
    print(f"Unique music moods: {result['unique_music_moods']}")
    print(f"Scenes with claims: {result['scenes_with_claims']}")

    if result["errors"]:
        print(f"\nERRORS ({len(result['errors'])}):")
        for e in result["errors"]:
            print(f"  ✗ {e}")

    if result["warnings"]:
        print(f"\nWARNINGS ({len(result['warnings'])}):")
        for w in result["warnings"]:
            print(f"  ⚠ {w}")

    if not result["errors"] and not result["warnings"]:
        print("\n✓ No issues found")

    print(f"{'='*60}\n")

    sys.exit(0 if result["valid"] else 1)


if __name__ == "__main__":
    main()
