#!/usr/bin/env python3
"""FootbaPlays editorial engine CLI (Milestone 2).

Usage:
  python deploy/football-editorial.py discover
  python deploy/football-editorial.py research <slug> [--wiki-title "..."]
  python deploy/football-editorial.py claims <slug>
  python deploy/football-editorial.py narrative <slug>
  python deploy/football-editorial.py run <slug>
  python deploy/football-editorial.py smoke

No template fallback. If the LLM call fails, generation stops.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from football_editorial.pipeline import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
