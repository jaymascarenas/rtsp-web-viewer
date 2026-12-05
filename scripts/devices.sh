#!/usr/bin/env bash
# Devices signed in to the viewer (password mode).
#   scripts/devices.sh                       list devices, newest activity first
#   scripts/devices.sh signout <id>          sign out one device (ID from the list)
#   scripts/devices.sh signout --user <name> sign out every device of one account
#   scripts/devices.sh signout --all         sign out every device
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "${1:-list}" in
  list)    node "$ROOT/gateway/admin.mjs" devices ;;
  signout) shift; node "$ROOT/gateway/admin.mjs" signout "$@" ;;
  *) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
