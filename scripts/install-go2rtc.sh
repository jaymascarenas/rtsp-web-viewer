#!/usr/bin/env bash
# Downloads the pinned go2rtc release for this Mac into bin/ (bin/ is git-ignored)
# and verifies its SHA-256 before installing it.
#
# To use a different go2rtc version, set both GO2RTC_VERSION and GO2RTC_SHA256
# (the zip's digest, shown on the release page next to each asset):
#   GO2RTC_VERSION=v1.9.16 GO2RTC_SHA256=<sha256 of the zip> scripts/install-go2rtc.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PINNED=v1.9.15
VERSION="${GO2RTC_VERSION:-$PINNED}"
case "$(uname -m)" in
  arm64)  ASSET=go2rtc_mac_arm64.zip; PINNED_SHA=d0cf858a71803dce2377423bc830639137ee96c335f88e9912e7f7898374266d ;;
  x86_64) ASSET=go2rtc_mac_amd64.zip; PINNED_SHA=7ca6075421b824eebe0383d20bd42a6f6a7ec7591a60931d42290f1d375169b9 ;;
  *) echo "Unsupported architecture: $(uname -m)"; exit 1 ;;
esac

if [[ -n "${GO2RTC_SHA256:-}" ]]; then
  SHA="$GO2RTC_SHA256"
elif [[ "$VERSION" == "$PINNED" ]]; then
  SHA="$PINNED_SHA"
else
  echo "GO2RTC_VERSION=$VERSION has no pinned checksum; also set GO2RTC_SHA256 to the zip's SHA-256."
  exit 1
fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "Downloading go2rtc $VERSION ($ASSET)…"
curl -fsSL -o "$TMP/go2rtc.zip" "https://github.com/AlexxIT/go2rtc/releases/download/$VERSION/$ASSET"
GOT="$(shasum -a 256 "$TMP/go2rtc.zip" | awk '{print $1}')"
if [[ "$GOT" != "$SHA" ]]; then
  echo "Checksum mismatch for $ASSET — not installing."
  echo "  expected $SHA"
  echo "  got      $GOT"
  exit 1
fi
echo "Checksum OK."
unzip -q "$TMP/go2rtc.zip" -d "$TMP/x"
mkdir -p "$ROOT/bin"
install -m 755 "$TMP/x/go2rtc" "$ROOT/bin/go2rtc"
xattr -d com.apple.quarantine "$ROOT/bin/go2rtc" 2>/dev/null || true
"$ROOT/bin/go2rtc" -version
