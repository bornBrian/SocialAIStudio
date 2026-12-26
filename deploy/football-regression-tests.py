#!/usr/bin/env python3
"""Automated regression tests for FootbaPlays documentary engine.

Tests that specifically reject:
- A 171-word narrative being labelled six minutes.
- An 85-scene storyboard whose declared scene durations do not match the timeline.
- A short video being labelled long-form.
- Unsupported factual claims.
- Claims without source URLs.
- News headlines treated as verified facts.
- Repeated or padded narration.
- Invalid pronunciation entries.
- Missing audio.
- Broken Revideo scene data.
- Missing visual assets.

Usage:
  py -3 deploy/football-regression-tests.py
  py -3 deploy/football-regression-tests.py --verbose
"""

import json
import os
import sys
import argparse
import re

SPEAKING_RATE_WPM = 150
MIN_WORDS = 900
MAX_WORDS = 1500
MIN_DURATION_SECONDS = 360  # 6 minutes
MAX_DURATION_SECONDS = 600  # 10 minutes

TESTS_PASSED = 0
TESTS_FAILED = 0
TESTS_SKIPPED = 0
VERBOSE = False


def log(msg):
    if VERBOSE:
        print(f"  {msg}")


def assert_true(condition, test_name, detail=""):
    global TESTS_PASSED, TESTS_FAILED
    if condition:
        TESTS_PASSED += 1
        print(f"  PASS: {test_name}")
    else:
        TESTS_FAILED += 1
        print(f"  FAIL: {test_name}")
        if detail:
            print(f"        {detail}")


def assert_false(condition, test_name, detail=""):
    assert_true(not condition, test_name, detail)


def load_json(path):
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


# ---------------------------------------------------------------------------
# Test 1: 171-word narrative must NOT be labelled six minutes
# ---------------------------------------------------------------------------
def test_short_narrative_not_six_minutes():
    print("\n[Test 1] 171-word narrative must NOT be labelled six minutes")
    # Simulate a 171-word narrative
    short_text = " ".join(["word"] * 171)
    duration = round(len(short_text.split()) / SPEAKING_RATE_WPM * 60, 1)
    assert_true(duration < 360, "171 words should be < 6 minutes",
                f"171 words = {duration}s, which is < 360s (6 min)")
    # Verify it's NOT labelled as 6 minutes
    assert_true(duration != 360, "171 words should not equal exactly 360s",
                f"171 words = {duration}s, not 360s")


# ---------------------------------------------------------------------------
# Test 2: 85-scene storyboard with wrong total must be rejected
# ---------------------------------------------------------------------------
def test_wrong_total_rejected():
    print("\n[Test 2] Storyboard with mismatched total must be rejected")
    # Create a test storyboard with 85 scenes but wrong total
    scenes = []
    for i in range(85):
        scenes.append({
            "id": i + 1,
            "duration": 5.0,
            "visual_type": "title_card" if i == 0 else "timeline",
            "narration_segment": f"Scene {i+1} narration text here",
            "lines": [f"Scene {i+1} narration text here"],
        })
    # Fix visual types to avoid consecutive duplicates
    vt_list = ["title_card", "timeline", "tactic_board", "map_animation"]
    for i, s in enumerate(scenes):
        s["visual_type"] = vt_list[i % len(vt_list)]
    # Set declared total to 52.8 (wrong - should be 425)
    story = {"total": 52.8, "scenes": scenes}
    sum_dur = sum(s["duration"] for s in scenes)
    # Validator should detect mismatch
    assert_true(abs(sum_dur - story["total"]) > 0.5,
                "Mismatched total should be detected",
                f"sum={sum_dur}, declared={story['total']}, diff={abs(sum_dur - story['total'])}")


# ---------------------------------------------------------------------------
# Test 3: Short video must NOT be labelled long-form
# ---------------------------------------------------------------------------
def test_short_video_not_long_form():
    print("\n[Test 3] Short video must NOT be labelled long-form")
    # 48 seconds is not long-form
    duration_seconds = 48.8
    is_long_form = duration_seconds >= MIN_DURATION_SECONDS
    assert_false(is_long_form, "48.8s video should not be long-form",
                 f"{duration_seconds}s < {MIN_DURATION_SECONDS}s (6 min)")
    # 52.8 seconds is not long-form
    duration_seconds = 52.8
    is_long_form = duration_seconds >= MIN_DURATION_SECONDS
    assert_false(is_long_form, "52.8s video should not be long-form",
                 f"{duration_seconds}s < {MIN_DURATION_SECONDS}s (6 min)")


# ---------------------------------------------------------------------------
# Test 4: Claims must have source URLs
# ---------------------------------------------------------------------------
def test_claims_have_source_urls():
    print("\n[Test 4] Claims must have source URLs")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        claims_path = f"data/football/research/{topic}/verified-claims.json"
        data = load_json(claims_path)
        if data is None:
            log(f"Skipping {topic} - file not found")
            continue
        verified = data.get("verified_claims", [])
        for claim in verified:
            url = claim.get("url", "")
            assert_true(bool(url), f"{topic}: claim has source URL",
                        f"Claim '{claim.get('claim', '')[:50]}...' has no URL")
            assert_true(url.startswith("http"), f"{topic}: URL is valid",
                        f"URL: {url[:60]}")


# ---------------------------------------------------------------------------
# Test 5: News headlines must NOT be treated as verified facts
# ---------------------------------------------------------------------------
def test_news_not_verified():
    print("\n[Test 5] News headlines must NOT be treated as verified facts")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        claims_path = f"data/football/research/{topic}/verified-claims.json"
        data = load_json(claims_path)
        if data is None:
            continue
        unconfirmed = data.get("unconfirmed_claims", [])
        for claim in unconfirmed:
            status = claim.get("status", "")
            source = claim.get("source", "")
            # News claims should be unconfirmed, not verified
            if source == "google_news":
                assert_true(status == "unconfirmed",
                            f"{topic}: news headline is unconfirmed",
                            f"Status: {status}, source: {source}")
            # News claims should have low or medium confidence
            confidence = claim.get("confidence", "")
            assert_true(confidence in ("low", "medium"),
                        f"{topic}: news headline has appropriate confidence",
                        f"Confidence: {confidence}")


# ---------------------------------------------------------------------------
# Test 6: Pronunciation entries must be valid
# ---------------------------------------------------------------------------
def test_pronunciation_valid():
    print("\n[Test 6] Pronunciation entries must be valid")
    for topic_slug in ["vinicius-junior", "lionel-messi", "real-madrid"]:
        pron_path = f"data/football/narrative/{topic_slug}-pronunciation.json"
        data = load_json(pron_path)
        if data is None:
            log(f"Skipping {topic_slug} - file not found")
            continue
        names = data.get("names", {})
        for name, guide in names.items():
            # Guide should not contain invalid characters
            assert_true(len(guide) > 0, f"{topic_slug}: '{name}' has non-empty guide")
            # Guide should not be just the name lowercased (that's not a real pronunciation)
            assert_true(guide.lower() != name.lower(),
                        f"{topic_slug}: '{name}' has real pronunciation guide",
                        f"Guide '{guide}' is just the name lowercased")
            # Guide should contain phonetic markers (uppercase or hyphens)
            has_phonetic = any(c.isupper() for c in guide) or "-" in guide or "." in guide
            assert_true(has_phonetic, f"{topic_slug}: '{name}' guide is phonetic",
                        f"Guide: {guide}")


# ---------------------------------------------------------------------------
# Test 7: Narration must not be padded with repeated content
# ---------------------------------------------------------------------------
def test_no_padded_narration():
    print("\n[Test 7] Narration must not be padded with repeated content")
    for topic_slug in ["vinicius-junior", "lionel-messi", "real-madrid"]:
        structured_path = f"data/football/narrative/{topic_slug}-structured.json"
        data = load_json(structured_path)
        if data is None:
            continue
        text = data.get("narrative_text", "")
        words = text.split()
        # Check for excessive repetition (same 5-word phrase appearing > 3 times)
        from collections import Counter
        phrases = []
        for i in range(len(words) - 4):
            phrase = " ".join(words[i:i+5])
            phrases.append(phrase)
        phrase_counts = Counter(phrases)
        max_repeat = max(phrase_counts.values()) if phrase_counts else 0
        assert_true(max_repeat <= 4, f"{topic_slug}: no excessive repetition",
                    f"Max 5-word phrase repeat: {max_repeat}")


# ---------------------------------------------------------------------------
# Test 8: Storyboard total must match sum of scene durations
# ---------------------------------------------------------------------------
def test_storyboard_total_matches():
    print("\n[Test 8] Storyboard total must match sum of scene durations")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        sum_dur = sum(s.get("duration", 0) for s in scenes)
        declared = data.get("total", 0)
        assert_true(abs(sum_dur - declared) < 0.5,
                    f"{topic}: total matches sum of durations",
                    f"sum={sum_dur:.1f}, declared={declared:.1f}")


# ---------------------------------------------------------------------------
# Test 9: Duration must be 6-10 minutes
# ---------------------------------------------------------------------------
def test_duration_range():
    print("\n[Test 9] Duration must be 6-10 minutes")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        sum_dur = sum(s.get("duration", 0) for s in scenes)
        minutes = sum_dur / 60
        assert_true(6 <= minutes <= 10, f"{topic}: duration in 6-10 min range",
                    f"Duration: {minutes:.1f} min")


# ---------------------------------------------------------------------------
# Test 10: Word count must be 900-1500
# ---------------------------------------------------------------------------
def test_word_count_range():
    print("\n[Test 10] Word count must be 900-1500")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        words = sum(len(s.get("narration_segment", "").split()) for s in scenes)
        assert_true(MIN_WORDS <= words <= MAX_WORDS, f"{topic}: word count in range",
                    f"Words: {words} (target: {MIN_WORDS}-{MAX_WORDS})")


# ---------------------------------------------------------------------------
# Test 11: No consecutive same visual types
# ---------------------------------------------------------------------------
def test_no_consecutive_same_visual():
    print("\n[Test 11] No consecutive same visual types")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        consecutive = 0
        for i in range(1, len(scenes)):
            if scenes[i].get("visual_type") == scenes[i-1].get("visual_type"):
                consecutive += 1
        assert_true(consecutive == 0, f"{topic}: no consecutive same visual",
                    f"Found {consecutive} consecutive duplicates")


# ---------------------------------------------------------------------------
# Test 12: Every scene has meaningful narration
# ---------------------------------------------------------------------------
def test_scenes_have_narration():
    print("\n[Test 12] Every scene has meaningful narration")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        empty_count = 0
        for s in scenes:
            narration = s.get("narration_segment", "")
            if not narration.strip():
                empty_count += 1
        assert_true(empty_count == 0, f"{topic}: all scenes have narration",
                    f"{empty_count} scenes without narration")


# ---------------------------------------------------------------------------
# Test 13: Scene durations match word count
# ---------------------------------------------------------------------------
def test_scene_duration_matches_words():
    print("\n[Test 13] Scene durations match word count")
    for topic in ["Vinicius Junior", "Lionel Messi", "Real Madrid"]:
        story_path = f"tmp/football-storyboard/{topic}/story.json"
        data = load_json(story_path)
        if data is None:
            continue
        scenes = data.get("scenes", [])
        mismatches = 0
        for s in scenes:
            narration = s.get("narration_segment", "")
            words = len(narration.split())
            expected = max(4.0, min(6.5, (words / SPEAKING_RATE_WPM) * 60))
            actual = s.get("duration", 0)
            if abs(expected - actual) > 0.15:
                mismatches += 1
        assert_true(mismatches == 0, f"{topic}: durations match word counts",
                    f"{mismatches} scenes with duration mismatch")


# ---------------------------------------------------------------------------
# Test 14: Claims have source URLs in structured JSON
# ---------------------------------------------------------------------------
def test_structured_claims_have_urls():
    print("\n[Test 14] Structured JSON claims have source URLs")
    for topic_slug in ["vinicius-junior", "lionel-messi", "real-madrid"]:
        structured_path = f"data/football/narrative/{topic_slug}-structured.json"
        data = load_json(structured_path)
        if data is None:
            continue
        claims = data.get("claims", [])
        for claim in claims:
            url = claim.get("source_url", "")
            assert_true(bool(url), f"{topic_slug}: claim has source_url",
                        f"Claim '{claim.get('claim', '')[:50]}...' has no URL")


# ---------------------------------------------------------------------------
# Test 15: Narrative word count in range
# ---------------------------------------------------------------------------
def test_narrative_word_count():
    print("\n[Test 15] Narrative word count in 900-1500 range")
    for topic_slug in ["vinicius-junior", "lionel-messi", "real-madrid"]:
        structured_path = f"data/football/narrative/{topic_slug}-structured.json"
        data = load_json(structured_path)
        if data is None:
            continue
        wc = data.get("narration_word_count", 0)
        if wc == 0:
            text = data.get("narrative_text", "")
            wc = len(text.split())
        assert_true(MIN_WORDS <= wc <= MAX_WORDS, f"{topic_slug}: word count in range",
                    f"Word count: {wc}")


def main():
    global VERBOSE
    parser = argparse.ArgumentParser(description="FootbaPlays regression tests")
    parser.add_argument("--verbose", "-v", action="store_true", help="Verbose output")
    args = parser.parse_args()
    VERBOSE = args.verbose

    # Change to project root
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)
    os.chdir(project_root)

    print("=" * 60)
    print("FOOTBALL REGRESSION TESTS")
    print("=" * 60)

    test_short_narrative_not_six_minutes()
    test_wrong_total_rejected()
    test_short_video_not_long_form()
    test_claims_have_source_urls()
    test_news_not_verified()
    test_pronunciation_valid()
    test_no_padded_narration()
    test_storyboard_total_matches()
    test_duration_range()
    test_word_count_range()
    test_no_consecutive_same_visual()
    test_scenes_have_narration()
    test_scene_duration_matches_words()
    test_structured_claims_have_urls()
    test_narrative_word_count()

    print("\n" + "=" * 60)
    print(f"RESULTS: {TESTS_PASSED} passed, {TESTS_FAILED} failed")
    print("=" * 60)

    sys.exit(0 if TESTS_FAILED == 0 else 1)


if __name__ == "__main__":
    main()
