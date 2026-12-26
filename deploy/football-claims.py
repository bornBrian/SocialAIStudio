#!/usr/bin/env python3
"""Football claims verification (Milestone 2 rebuild).

Builds a traceable claims register from a research package:
claim IDs, exact claim, source title/publisher/URL, publication date, event date,
source type, evidence excerpt, verification status, confidence, corroboration
and contradictory evidence. Wikipedia never counts as verification.

Usage:
  python deploy/football-claims.py <slug>
  python deploy/football-claims.py --research data/football/editorial/stories/<slug>/research.json

Output: data/football/editorial/stories/<slug>/claims.json and claims.md
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from football_editorial import claims as claims_mod, research as research_mod  # noqa: E402
from football_editorial.pipeline import _log  # noqa: E402


def main(argv=None):
    p = argparse.ArgumentParser(description="FootbaPlays claims verification (Milestone 2)")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--research", default=None, help="path to a research.json (optional)")
    p.add_argument("--quiet", action="store_true")
    args = p.parse_args(argv)
    if args.research:
        import json
        with open(args.research, "r", encoding="utf-8") as f:
            research = json.load(f)
    elif args.slug:
        research = research_mod.load_research(args.slug)
    else:
        p.error("give a story slug or --research <path>")
    register = claims_mod.build_claims(research, log=None if args.quiet else _log)
    print("Claims register saved for %s: %d claims" % (register["slug"], register["total_claims"]))
    for k, v in sorted(register["status_counts"].items()):
        print("  %-26s %d" % (k, v))
    print("Independent corroboration: %d claims" % register["claims_with_independent_corroboration"])
    print("With contradictory/differing evidence: %d claims" % register["claims_with_contradictory_evidence"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
