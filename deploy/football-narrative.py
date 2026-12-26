#!/usr/bin/env python3
"""Football narrative engine (Milestone 2 rebuild).

Generates a structured, spoken documentary script from a research package and
claims register through a real LLM. GitHub Models is the default provider.
There is NO template fallback: any LLM error or invalid narrative stops
generation and exits non-zero, leaving no narrative output.

Usage:
  GITHUB_TOKEN=... python deploy/football-narrative.py <slug>
  python deploy/football-narrative.py <slug> --provider github_models
  python deploy/football-narrative.py <slug> --max-attempts 4

Output (only on success): data/football/editorial/stories/<slug>/narrative.json,
script.txt and report.md
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from football_editorial import pipeline  # noqa: E402


def main(argv=None):
    p = argparse.ArgumentParser(description="FootbaPlays narrative engine (Milestone 2)")
    p.add_argument("slug")
    p.add_argument("--provider", default=None, help="github_models (default) or openai_compatible")
    p.add_argument("--model", default=None)
    p.add_argument("--endpoint", default=None)
    p.add_argument("--max-attempts", type=int, default=2)
    p.add_argument("--quiet", action="store_true")
    args = p.parse_args(argv)
    argv2 = ["narrative", args.slug]
    if args.provider:
        argv2 += ["--provider", args.provider]
    if args.model:
        argv2 += ["--model", args.model]
    if args.endpoint:
        argv2 += ["--endpoint", args.endpoint]
    argv2 += ["--max-attempts", str(args.max_attempts)]
    if args.quiet:
        argv2.append("--quiet")
    return pipeline.main(argv2)


if __name__ == "__main__":
    sys.exit(main())
