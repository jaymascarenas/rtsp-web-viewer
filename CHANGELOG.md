# Changelog

## [1.1.0] - 2026-12-05
### Added
- **Tailscale mode** (`scripts/tailscale-mode.sh on`): no viewer passwords. `tailscale serve` provides
  HTTPS, and only the Tailscale logins on the allow list get in. Funnel and tagged devices are refused.
- **Multiple viewer accounts** in password mode: `scripts/users.sh add | passwd | remove`.
- **Per-device sign-out**: `scripts/devices.sh` lists signed-in devices; `signout <id>` signs out one.
  Sessions are stored server-side (`sessions.json`, cookie hashes only), so the Sign out button now
  really ends the session.
- The sign-in page warns when it's opened over unencrypted HTTP from the home network.
- Passwords must be at least 8 characters (new or changed ones).

### Changed
- Admin commands moved to `gateway/admin.mjs`; `scripts/set-login.sh` now adds an account or changes
  its password instead of replacing the only login.

### Upgrading
`git pull && scripts/start.sh`. Your existing login keeps working (v1.0 `auth.json` is read as a single
account). Devices that were signed in have to sign in once more.

## [1.0.1] - 2026-12-05
### Security
- Fixed: any website open in a browser on the Mac could rewrite go2rtc's config and restart it, which
  runs arbitrary commands (`exec:` sources). The gateway now forwards only what the viewer needs, rejects
  cross-site requests (Origin / Fetch Metadata), and go2rtc's API moved from `127.0.0.1:1985` to a unix
  socket that browsers can't reach.
- Fixed: DNS rebinding could get past the "the Mac itself doesn't need to sign in" rule. That rule now
  also requires the `Host` header to be `localhost` / `127.0.0.1` / `[::1]`.
- `/api/streams` returns stream names only; it previously included camera RTSP URLs with passwords.
- The video WebSocket only accepts `src=<existing stream>` (no ad-hoc sources or `dst=` publishing).

### Upgrading
`git pull && scripts/start.sh`. `start.sh` switches an existing `go2rtc.yaml` to the unix socket
automatically (keeping a backup). Hand-edited configs: replace `listen: "127.0.0.1:1985"` under `api:`
with `listen: ""` and `unix_listen: "go2rtc.sock"`.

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

[1.1.0]: https://github.com/jaymascarenas/rtsp-web-viewer/releases/tag/v1.1.0
[1.0.1]: https://github.com/jaymascarenas/rtsp-web-viewer/releases/tag/v1.0.1
[1.0.0]: https://github.com/jaymascarenas/rtsp-web-viewer/releases/tag/v1.0.0
