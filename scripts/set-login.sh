#!/usr/bin/env bash
# Change the viewer login (used from phones / other devices / Tailscale). Signs out existing sessions.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
read -r -p "New viewer username: " U
read -r -s -p "New viewer password: " P; echo
read -r -s -p "Repeat password:     " P2; echo
[[ "$P" == "$P2" ]] || { echo "Passwords don't match."; exit 1; }
[[ -n "$U" && -n "$P" ]] || { echo "Username and password can't be empty."; exit 1; }
printf '%s' "$(python3 -I -c 'import sys,json;print(json.dumps({"username":sys.argv[1],"password":sys.argv[2]}))' "$U" "$P")" \
  | node "$ROOT/gateway/server.mjs" set-login
echo "Login updated (the gateway picks it up within a few seconds)."
