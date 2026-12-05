#!/usr/bin/env bash
# Installs (or refreshes) the launchd agents so go2rtc + the login gateway run now and at every login.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -x "$ROOT/bin/go2rtc"   ]] || { echo "go2rtc not installed — run scripts/install-go2rtc.sh first."; exit 1; }
[[ -f "$ROOT/go2rtc.yaml" ]] || { echo "No go2rtc.yaml yet — run scripts/setup.sh first."; exit 1; }
[[ -f "$ROOT/auth.json"   ]] || { echo "No auth.json yet — run scripts/users.sh add <name> first."; exit 1; }
NODE="$(command -v node)" || { echo "node not found in PATH"; exit 1; }

# v1.0.1: go2rtc's API moved from 127.0.0.1:1985 to a unix socket so web pages can't reach it.
if grep -qE '^[[:space:]]+listen:[[:space:]]*"127\.0\.0\.1:1985"' "$ROOT/go2rtc.yaml"; then
  BAK="$ROOT/go2rtc.yaml.bak-$(date +%Y%m%d-%H%M%S)"
  cp -p "$ROOT/go2rtc.yaml" "$BAK"
  sed -E -i '' 's|^([[:space:]]+)listen:[[:space:]]*"127\.0\.0\.1:1985".*$|\1listen: ""                   # no TCP port: browsers cannot reach the API\
\1unix_listen: "go2rtc.sock"   # the login gateway talks to this|' "$ROOT/go2rtc.yaml"
  echo "Updated go2rtc.yaml: API now on a unix socket (backup: $BAK)"
fi
mkdir -p "$ROOT/logs" "$HOME/Library/LaunchAgents"
for LABEL in com.rtsp-web-viewer.go2rtc com.rtsp-web-viewer.gateway; do
  DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
  sed -e "s#__ROOT__#$ROOT#g" -e "s#__NODE__#$NODE#g" "$ROOT/launchd/$LABEL.plist" > "$DEST"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  # bootout is asynchronous; wait until the old job is gone before bootstrapping again
  for _ in $(seq 1 50); do launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break; sleep 0.1; done
  launchctl bootstrap "gui/$(id -u)" "$DEST"
done
sleep 1.5
if curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1984/api/streams | grep -q 200; then
  echo "Running. Open http://localhost:1984/"
  if [[ "$("$NODE" "$ROOT/gateway/admin.mjs" mode)" == tailscale ]]; then
    "$ROOT/scripts/tailscale-mode.sh" status
  else
    TS="$( (tailscale ip -4 2>/dev/null || /Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4 2>/dev/null) | head -1 || true)"
    [[ -n "$TS" ]] && echo "Remote (Tailscale): http://$TS:1984/"
  fi
else
  echo "Not responding yet — check $ROOT/logs/go2rtc.log and $ROOT/logs/gateway.log"
fi
