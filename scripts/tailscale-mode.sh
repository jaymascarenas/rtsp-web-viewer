#!/usr/bin/env bash
# Tailscale sign-in: no viewer passwords, HTTPS from Tailscale, and only tailnet users you allow.
#   scripts/tailscale-mode.sh on [login ...]   switch on; allow these Tailscale logins (default: yours)
#   scripts/tailscale-mode.sh allow <login>... replace the allow list ("*" = anyone in your tailnet)
#   scripts/tailscale-mode.sh off              back to password sign-in
#   scripts/tailscale-mode.sh status
#
# How it works: `tailscale serve` publishes https://<this-mac>.<tailnet>.ts.net/ to your tailnet and
# forwards to the gateway on 127.0.0.1:1986, adding the visitor's Tailscale login, which the gateway
# checks against the allow list. The gateway then listens on 127.0.0.1 only, so the viewer is no
# longer reachable at http://<LAN IP>:1984/ (devices at home use the ts.net address too).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN=(node "$ROOT/gateway/admin.mjs")
SERVE_PORT="${GATEWAY_SERVE_PORT:-1986}"
TARGET="http://127.0.0.1:$SERVE_PORT"
LABEL=com.rtsp-web-viewer.gateway

TS="$(command -v tailscale || true)"
[[ -z "$TS" && -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]] && TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale

need_ts() { [[ -n "$TS" ]] || { echo "Tailscale CLI not found. Install Tailscale and sign in first."; exit 1; }; }
ts_field() { # ts_field <python expression over status json d>
  "$TS" status --json | python3 -I -c "import sys,json;d=json.load(sys.stdin);print($1)"
}
restart_gateway() {
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/$(id -u)/$LABEL"; sleep 1; echo "Gateway restarted."
  else
    echo "Gateway isn't running; start it with scripts/start.sh."
  fi
}
serve_target() { # what this node's :443 currently forwards to ("" if nothing)
  "$TS" serve status --json 2>/dev/null | python3 -I -c '
import sys,json
try: d=json.load(sys.stdin)
except Exception: sys.exit()
for hp,web in (d.get("Web") or {}).items():
    if hp.endswith(":443"):
        for h in (web.get("Handlers") or {}).values(): print(h.get("Proxy","")); sys.exit()'
}

case "${1:-status}" in
  on)
    need_ts; shift
    [[ "$(ts_field 'd.get("BackendState")')" == Running ]] || { echo "Tailscale isn't connected. Sign in to Tailscale first."; exit 1; }
    if [[ "$(ts_field 'bool(d.get("CertDomains"))')" != True ]]; then
      echo "HTTPS certificates aren't enabled for your tailnet yet. Turn them on (one time):"
      echo "  https://login.tailscale.com/admin/dns  ->  HTTPS Certificates  ->  Enable"
      echo "MagicDNS must be on as well. Then run this again."
      exit 1
    fi
    CUR="$(serve_target)"
    if [[ -n "$CUR" && "$CUR" != "$TARGET" ]]; then
      echo "This Mac already serves something else on HTTPS port 443 via Tailscale ($CUR)."
      echo "Remove it first (tailscale serve --https=443 off) or keep using password mode."
      exit 1
    fi
    if (( $# )); then ALLOW=("$@"); else
      ALLOW=("$(ts_field 'd["User"][str(d["Self"]["UserID"])]["LoginName"]')")
    fi
    "${ADMIN[@]}" allow "${ALLOW[@]}"
    "${ADMIN[@]}" mode tailscale
    "$TS" serve --bg --yes "$TARGET" >/dev/null
    restart_gateway
    URL="https://$(ts_field 'd["Self"]["DNSName"].rstrip(".")')/"
    echo
    echo "Tailscale mode is on: $URL"
    echo "Open it on any device signed in to your tailnet as an allowed user (the first load can take"
    echo "a few seconds while Tailscale gets the certificate). The Mac itself still uses http://localhost:1984/."
    echo "Allow someone else: scripts/tailscale-mode.sh allow ${ALLOW[*]} <their login>"
    ;;
  allow)
    shift; (( $# )) || { "${ADMIN[@]}" allow; exit 0; }
    "${ADMIN[@]}" allow "$@"
    ;;
  off)
    need_ts
    [[ "$(serve_target)" == "$TARGET" ]] && "$TS" serve --https=443 off >/dev/null && echo "Stopped tailscale serve."
    "${ADMIN[@]}" mode password
    restart_gateway
    "${ADMIN[@]}" users
    echo "Password mode is on. Add accounts with scripts/users.sh add <name> if there are none."
    ;;
  status)
    echo "Auth mode: $("${ADMIN[@]}" mode)"
    if [[ "$("${ADMIN[@]}" mode)" == tailscale ]]; then
      echo "Allowed Tailscale logins:"; "${ADMIN[@]}" allow | sed 's/^/  /'
      need_ts; echo "tailscale serve :443 -> $(serve_target || true)"
    fi
    ;;
  *) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
