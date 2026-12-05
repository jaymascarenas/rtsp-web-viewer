# Changelog

## [1.0.0] - 2026-12-05
First public release.

### Features
- Live multi-camera grid in the browser, using go2rtc v1.9.15 (WebRTC with MSE/HLS fallback, ~0.5 s latency)
- Auto layout: near-square grid sized to fit the screen; SD streams in the grid, HD when a camera is opened
- Camera order set by a numeric prefix on stream names (`1_garage_cam_hd`, …)
- Sign-in gateway with salted scrypt password hash, 30-day sessions, lockout after 5 failed attempts,
  and a sign-out button; the Mac itself never needs to sign in
- Tolerates flaky Wi-Fi cameras: `#timeout=15` on streams, stall detection and automatic reconnects
- Sound toggle and in-browser JPEG snapshots
- Interactive setup for TP-Link Tapo cameras; any RTSP camera works by editing `go2rtc.yaml`
- Runs at login via launchd (`com.rtsp-web-viewer.*`)
- `install-go2rtc.sh` verifies the go2rtc download's SHA-256 before installing

[1.0.0]: https://github.com/jaymascarenas/rtsp-web-viewer/releases/tag/v1.0.0
