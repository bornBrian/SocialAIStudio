#!/usr/bin/env bash
# Drift Into Nature - always-on cloud live loop for a free VM.
#
# Use this on a small always-on Linux VM (for example an Oracle Cloud Always
# Free VM) when you want one long stream that does not depend on your PC and
# does not use GitHub Actions minutes. It streams in 8 hour blocks and opens a
# new broadcast right after the old one ends.
#
# One-time setup on the VM:
#   1. Install: git, ffmpeg, Node.js 20 or newer (e.g. via nvm or NodeSource).
#   2. git clone <your repo> drift && cd drift
#   3. Copy your NATURE_YOUTUBE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN
#      into a file named .env.nature in the repo root (same names as locally).
#   4. Put one or more rendered 4K films in cache/live-films/ (for example
#      download them from the GitHub Actions run artifacts, or render once
#      with deploy/nature-cloud-film.mjs).
#   5. Run:  bash deploy/cloud/drift-live.sh   (or install drift-live.service)
#
# The YouTube channel must be enabled for live streaming first.
set -euo pipefail

cd "$(dirname "$0")/../.."
mkdir -p cache/live-films exports/live

TITLE="${LIVE_TITLE:-4K Nature Live | Calm Waterfalls, Forests & Ocean — Relaxing Scenery}"
HOURS="${LIVE_HOURS:-8}"

while true; do
  shopt -s nullglob
  films=(cache/live-films/*.mp4)
  if [ ${#films[@]} -eq 0 ]; then
    echo "$(date -u +%FT%TZ) No films in cache/live-films. Waiting 5 minutes."
    sleep 300
    continue
  fi
  : > live-films.txt
  for f in "${films[@]}"; do
    echo "$f" >> live-films.txt
  done
  echo "$(date -u +%FT%TZ) Starting a ${HOURS}h live block with ${#films[@]} film(s)."
  NATURE_LIVE=true node deploy/nature-live-stream.mjs --live --playlist live-films.txt --hours "$HOURS" --title "$TITLE" || true
  sleep 20
done
