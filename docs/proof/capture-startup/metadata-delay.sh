#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${CAPTURE_DELAY_MARKER:-}" && " $* " == *" metadata "* ]] && mkdir "$CAPTURE_DELAY_MARKER.lock" 2>/dev/null; then
  date +%s > "$CAPTURE_DELAY_MARKER"
  sleep "$CAPTURE_DELAY_SECONDS"
  date +%s > "$CAPTURE_DELAY_MARKER-finished"
fi
exec /home/ubuntu/.cargo/bin/cargo "$@"
