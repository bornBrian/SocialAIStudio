#!/usr/bin/env python3
"""Football research pipeline (Milestone 2 rebuild).

Builds a tiered research package for a discovered backlog story or an explicit
topic. Source dates are split into publication date and event date. Wikipedia is
background only.

Usage:
  python deploy/football-research.py --story-id story-xxxxxxxxxxxx
  python deploy/football-research.py --topic "Some subject" --wiki-title "Some subject"
  python deploy/football-research.py --slug some-slug

Output: data/football/editorial/stories/<slug>/research.json, sources.json, research.md
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from football_editorial import research as research_mod  # noqa: E402
from football_editorial.common import write_json  # noqa: E402
from football_editorial.pipeline import _resolve_story, _log  # noqa: E402


def main(argv=None):
    p = argparse.ArgumentParser(description="FootbaPlays research pipeline (Milestone 2)")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--story-id", default=None)
    p.add_argument("--topic", default=None)
    p.add_argument("--wiki-title", default=None)
    p.add_argument("--central-question", default=None)
    p.add_argument("--output-slug", default=None)
    p.add_argument("--max-articles", type=int, default=6)
    p.add_argument("--quiet", action="store_true")
    args = p.parse_args(argv)

    story = None
    if args.story_id or args.slug:
        story = research_mod._story_lookup(story_id=args.story_id, slug=args.slug)
        if story is None and not args.topic:
            print("Story not found in backlog: %s" % (args.story_id or args.slug), file=sys.stderr)
            return 2
    research, paths = research_mod.build_research(
        story=story, topic=args.topic, wiki_title=args.wiki_title,
        central_question=args.central_question, output_slug=args.output_slug,
        max_full_articles=args.max_articles, log=None if args.quiet else _log,
    )
    q = research["research_quality"]
    print("Research saved: %s" % paths["research"])
    print("Sources: %d total, %d full text, %d independent full-text publishers, %d official full text" % (
        q["source_count"], q["full_text_source_count"], q["full_text_publishers"], q["official_full_text_count"],
    ))
    for g in research["gaps"]:
        print("Gap: " + g)
    return 0


if __name__ == "__main__":
    sys.exit(main())
