#!/usr/bin/env bash
# Prepares an Ubuntu 24.04 server for Social AI Studio.
# Run as root from the repository root on the server:
#
#   sudo bash deploy/free-vm/install.sh
#
# This script does not start the service and does not open a firewall port.
# Follow deploy/free-vm/README.md for the remaining steps.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root." >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
APP_DIR="/opt/social-ai-studio"
STATE_DIR="/var/lib/social-ai-studio"
ENV_DIR="/etc/social-ai-studio"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 24 is required. Install it first (for example from NodeSource) and re-run." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${NODE_MAJOR}" -lt 24 ]; then
  echo "Node.js 24 or newer is required; found $(node --version)." >&2
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "FFmpeg and FFprobe are required for rendering. Install them with: apt install -y ffmpeg" >&2
  exit 1
fi

id -u socialai >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/social-ai-studio socialai

mkdir -p "${APP_DIR}" "${STATE_DIR}/data" "${STATE_DIR}/exports/campaigns" "${ENV_DIR}"

echo "Copying code to ${APP_DIR} (existing state directories are not touched)."
tar -C "${REPO_DIR}" --exclude=.git --exclude=node_modules --exclude=apps/dashboard/data --exclude=exports -cf - . \
  | tar -C "${APP_DIR}" -xf -

if [ ! -f "${ENV_DIR}/social-ai-studio.env" ]; then
  install -m 0640 -o root -g socialai "${APP_DIR}/deploy/free-vm/social-ai-studio.env.example" "${ENV_DIR}/social-ai-studio.env"
  echo "Created ${ENV_DIR}/social-ai-studio.env. Set DASHBOARD_AUTH_HASH before starting."
fi

install -m 0644 "${APP_DIR}/deploy/free-vm/social-ai-studio.service" /etc/systemd/system/
install -m 0644 "${APP_DIR}/deploy/free-vm/social-ai-studio-backup.service" /etc/systemd/system/
install -m 0644 "${APP_DIR}/deploy/free-vm/social-ai-studio-backup.timer" /etc/systemd/system/

chown -R socialai:socialai "${STATE_DIR}" "${APP_DIR}/apps/dashboard/public"
chmod 0700 "${STATE_DIR}"

systemctl daemon-reload
echo ""
echo "Next steps:"
echo "  1. node ${APP_DIR}/apps/dashboard/scripts/hash-password.mjs"
echo "  2. Put the hash in ${ENV_DIR}/social-ai-studio.env"
echo "  3. Install Caddy, copy deploy/free-vm/Caddyfile, edit the domain"
echo "  4. systemctl enable --now social-ai-studio.service"
echo "  5. systemctl enable --now social-ai-studio-backup.timer"
echo ""
echo "TLS stays closed until Caddy is configured and DNS points at this host."
