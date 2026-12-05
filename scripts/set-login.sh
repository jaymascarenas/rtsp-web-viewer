#!/usr/bin/env bash
# Add a viewer account, or change its password (kept for v1.0 users; see scripts/users.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
read -r -p "Viewer username: " U
[[ -n "$U" ]] || { echo "Username can't be empty."; exit 1; }
exec "$ROOT/scripts/users.sh" passwd "$U"
