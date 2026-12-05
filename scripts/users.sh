#!/usr/bin/env bash
# Viewer accounts for password mode (signing in from phones / other devices).
#   scripts/users.sh                 list accounts
#   scripts/users.sh add <name>      add an account (asks for a password)
#   scripts/users.sh passwd <name>   change a password (signs that account out on every device)
#   scripts/users.sh remove <name>   delete an account (signs it out everywhere)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN=(node "$ROOT/gateway/admin.mjs")

ask_password() {
  local p p2
  read -r -s -p "Password for $1 (8+ characters): " p; echo >&2
  read -r -s -p "Repeat password:                " p2; echo >&2
  [[ "$p" == "$p2" ]] || { echo "Passwords don't match." >&2; exit 1; }
  printf '%s' "$p"
}
set_user() {
  local pw; pw="$(ask_password "$1")"
  python3 -I -c 'import sys,json;print(json.dumps({"username":sys.argv[1],"password":sys.argv[2]}))' "$1" "$pw" \
    | "${ADMIN[@]}" set-user
}

case "${1:-list}" in
  list)   "${ADMIN[@]}" users ;;
  add|passwd)
    [[ -n "${2:-}" ]] || { echo "Usage: $0 $1 <name>"; exit 1; }
    set_user "$2" ;;
  remove) [[ -n "${2:-}" ]] || { echo "Usage: $0 remove <name>"; exit 1; }
          "${ADMIN[@]}" remove-user "$2" ;;
  *) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
