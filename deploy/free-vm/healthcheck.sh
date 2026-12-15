#!/usr/bin/env bash
# Read-only health probe for cron, systemd or an external monitor.
# It calls the public health endpoint, which never contains credentials.
set -u

BASE_URL="${1:-http://127.0.0.1:4317}"
BODY="$(curl -fsS --max-time 5 "${BASE_URL}/api/health" 2>/dev/null)" || {
  echo "UNHEALTHY: no response from ${BASE_URL}/api/health"
  exit 1
}

STATUS="$(printf '%s' "${BODY}" | sed -n 's/.*"status":"\([a-z_]*\)".*/\1/p')"
RECOVERY="$(printf '%s' "${BODY}" | sed -n 's/.*"recoveryRequired":\([0-9]*\).*/\1/p')"

echo "status=${STATUS:-unknown} recoveryRequired=${RECOVERY:-0}"

if [ "${STATUS:-unknown}" = "storage_error" ]; then
  echo "UNHEALTHY: the job store cannot be written."
  exit 1
fi
if [ "${RECOVERY:-0}" != "0" ]; then
  echo "ACTION: interrupted jobs need operator review."
  exit 2
fi
exit 0
