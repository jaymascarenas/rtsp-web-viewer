#!/usr/bin/env bash
# Downloads the pinned go2rtc release for this Mac into bin/ (bin/ is git-ignored).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${GO2RTC_VERSION:-v1.9.15}"
case "$(uname -m)" in
  arm64)  ASSET=go2rtc_mac_arm64.zip ;;
  x86_64) ASSET=go2rtc_mac_amd64.zip ;;
  *) echo "Unsupported architecture: $(uname -m)"; exit 1 ;;
esac

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "Downloading go2rtc $VERSION ($ASSET)…"
curl -fsSL -o "$TMP/go2rtc.zip" "https://github.com/AlexxIT/go2rtc/releases/download/$VERSION/$ASSET"
unzip -q "$TMP/go2rtc.zip" -d "$TMP/x"
mkdir -p "$ROOT/bin"
install -m 755 "$TMP/x/go2rtc" "$ROOT/bin/go2rtc"
xattr -d com.apple.quarantine "$ROOT/bin/go2rtc" 2>/dev/null || true
"$ROOT/bin/go2rtc" -version
