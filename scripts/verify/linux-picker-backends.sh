#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
if [[ "$(uname -s)" != Linux ]]; then
  echo 'Linux picker backend checks require Linux.' >&2
  exit 2
fi
command -v dbus-daemon >/dev/null
command -v zenity >/dev/null

cargo test -p lightwell-app --bin lightwell --locked "$@" linux_picker:: -- --include-ignored --nocapture
echo 'Linux picker backend checks passed.'
