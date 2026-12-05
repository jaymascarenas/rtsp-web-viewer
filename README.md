# rtsp-web-viewer

A self-hosted, browser-based live view for your home IP cameras. A Mac on your network pulls each
camera's RTSP stream once and shows them all in one grid, on any phone, tablet or computer, with
~0.5 s latency, behind its own sign-in page. No cloud account and no app to install.

Built and tested with TP-Link Tapo cameras; any camera with an RTSP stream works (see
[Other cameras](#other-cameras)). Remote access is meant to go over [Tailscale](https://tailscale.com),
not the open internet.

**Features**
- Auto-sized grid of all cameras (SD streams); click or tap one for full-screen HD
- WebRTC for low latency, with automatic fallback to MSE/HLS
- Two ways to sign in: **Tailscale mode** (no passwords, HTTPS, only the tailnet users you allow) or
  **password mode** (named accounts, see and sign out individual devices, lockout after failed attempts)
- Survives flaky Wi-Fi cameras: tolerant timeouts and automatic reconnects
- Per-camera sound toggle and JPEG snapshots, saved from the browser
- Runs in the background and at every login via launchd

**Requirements:** macOS (Apple silicon or Intel), Node 18+, Python 3. Linux and Windows aren't supported yet:
the background services use launchd and the installer fetches the macOS go2rtc build.

## How it works
[go2rtc](https://github.com/AlexxIT/go2rtc) (`bin/go2rtc`, v1.9.15) pulls each camera's RTSP stream once and
re-serves it to the browser as WebRTC, falling back to MSE/HLS.

```
phone / browser ──:1984──▶ gateway/server.mjs (sign-in page + session cookie)
                                 └──▶ go2rtc (unix socket go2rtc.sock) ──RTSP──▶ cameras
          ◀════ WebRTC video, UDP/TCP :8555 directly from go2rtc ════
```
The gateway exists because go2rtc only offers HTTP Basic auth, which iOS Safari doesn't re-send on the
video WebSockets (the sign-in prompt keeps coming back).

## 1. Prepare each camera (Tapo app)
Using another brand? Skip to [Other cameras](#other-cameras).

1. Camera → ⚙︎ Settings → **Advanced Settings → Camera Account**. Create a username + password (6–32 chars).
   This is *not* your TP-Link cloud login.
2. Find the camera IP (Settings → Device Info) and give it a **DHCP reservation** in your router so it never changes.
3. Battery/solar models (C425, C460, C660…) don't support RTSP.

Stream paths: `stream1` = HD, `stream2` = SD (dual-lens second lens: `stream6` / `stream7`).

## 2. Configure & start
```sh
scripts/install-go2rtc.sh   # downloads the pinned go2rtc binary into bin/ and verifies its SHA-256
scripts/setup.sh     # asks for a viewer account + each camera; writes go2rtc.yaml + auth.json (chmod 600)
scripts/start.sh     # installs login agents so go2rtc + the gateway run now and at every login
```
Allow incoming connections if macOS asks about `go2rtc`.

## 3. Watch
- On this Mac: <http://localhost:1984/>
- Other devices: depends on the sign-in mode, see [Sign-in](#sign-in). The Mac itself never needs to sign in.
- Grid uses SD streams; click/tap a camera for HD. `Esc` closes. 🔇 toggles sound, 📷 saves a JPEG.
- Tip: in Safari on iPhone, Share → *Add to Home Screen* for an app-like icon.

## Sign-in
Pick one mode. You can switch at any time.

### Tailscale mode (recommended if you use Tailscale)
```sh
scripts/tailscale-mode.sh on                       # allows your own Tailscale login
scripts/tailscale-mode.sh allow you@example.com partner@example.com   # change who's allowed ("*" = whole tailnet)
scripts/tailscale-mode.sh off                      # back to password mode
```
- Open `https://<this-mac>.<tailnet>.ts.net/` on any device signed in to your tailnet as an allowed user.
  There are no passwords and the connection is HTTPS. Removing someone from the tailnet, or from the allow
  list, cuts off their access.
- One-time prerequisite: enable **HTTPS Certificates** (and MagicDNS) at
  <https://login.tailscale.com/admin/dns>. The script tells you if they're missing.
- Uses `tailscale serve` on HTTPS port 443 of this Mac. The gateway then listens on `127.0.0.1` only, so
  `http://<LAN IP>:1984/` stops working. Use the ts.net address at home too, since Tailscale works on the LAN.
- Tailscale [Funnel](https://tailscale.com/kb/1223/funnel) (public internet) requests and tagged devices
  are always refused.

### Password mode (default)
- Open `http://<mac-tailscale-ip>:1984/` (or the Mac's LAN IP at home) and sign in. A device stays signed
  in for 30 days. 5 wrong attempts lock that device out for 5 minutes.
- Accounts: `scripts/users.sh` (list), `scripts/users.sh add <name>`, `passwd <name>`, `remove <name>`.
  Changing a password or removing an account signs it out everywhere.
- Devices: `scripts/devices.sh` lists signed-in devices (account, device, last seen, address);
  `scripts/devices.sh signout <id>` signs out one, e.g. a lost phone. `--user <name>` / `--all` also work.
  The **Sign out** button signs out the current device.
- Over Tailscale the connection is encrypted by WireGuard. Over the home network it's plain HTTP, so the
  sign-in page warns when it's opened from a LAN address.

## Other cameras
`scripts/setup.sh` only knows Tapo stream paths, but the viewer shows any stream go2rtc can read. Copy
`go2rtc.example.yaml` to `go2rtc.yaml`, `chmod 600` it, add your cameras, set the viewer login with
`scripts/set-login.sh`, then run `scripts/start.sh`. Name each camera's streams `<name>_hd` (main stream) and
`<name>_sd` (substream); a stream without a suffix is used for both. Common RTSP paths (check your camera's
manual; ports and paths vary by model and firmware):

| Brand | Main stream (`_hd`) | Substream (`_sd`) |
|---|---|---|
| TP-Link Tapo | `/stream1` | `/stream2` |
| Hikvision | `/Streaming/Channels/101` | `/Streaming/Channels/102` |
| Dahua / Amcrest | `/cam/realmonitor?channel=1&subtype=0` | `/cam/realmonitor?channel=1&subtype=1` |
| Reolink | `/h264Preview_01_main` | `/h264Preview_01_sub` |

## Managing
- Add/remove a camera: edit `go2rtc.yaml` (see `go2rtc.example.yaml`) or re-run `scripts/setup.sh`, then `scripts/start.sh`.
- Reorder cameras: prefix stream names in `go2rtc.yaml` with a number (`1_garage_cam_hd`, `1_garage_cam_sd`, `2_…`),
  then `scripts/start.sh`. The number sets the order and isn't shown on the page; unnumbered cameras sort alphabetically after numbered ones.
- Viewer accounts, devices and sign-in mode: see [Sign-in](#sign-in).
- Stop and remove the login agent: `scripts/stop.sh`
- Logs: `logs/go2rtc.log`, `logs/gateway.log` (failed sign-ins are logged here). go2rtc's admin API isn't reachable from any browser; check stream status with
  `curl --unix-socket go2rtc.sock http://localhost/api/streams` (output includes camera passwords).

## Troubleshooting
- **Tile shows an error / "401"**: wrong Camera Account credentials, or special characters not URL-encoded.
- **Camera keeps dropping (pulsing amber dot)**: Tapo cameras on weak Wi-Fi pause their stream for seconds at a time.
  Stream URLs carry `#timeout=15` so go2rtc tolerates 15 s of silence before reconnecting to the camera (default 5 s);
  go2rtc reconnects transparently and the page waits 30 s (`STALL_MS`) before rebuilding its own connection, or
  15 s+ (`FIRST_FRAME_MS`, with backoff) if the first frame never arrives. `i/o timeout` lines in `logs/go2rtc.log`
  show which camera is struggling — improve its Wi-Fi (closer AP/mesh node, 2.4 GHz) if they're frequent.
- Snapshots (📷) are taken in the browser from the frame on screen, so ffmpeg isn't needed. go2rtc's
  `/api/frame.jpeg` endpoint *does* need ffmpeg (`brew install ffmpeg`) if you want it.
- **"no route to host" / timeout**: camera IP changed or the camera is offline — check the router reservation.
- **Works at home but not remotely (badge stays blank, black video)**: WebRTC candidate missing — make sure your Tailscale
  IP is under `webrtc.candidates`; the player also falls back to MSE automatically.
- Tapo cameras allow only a few simultaneous RTSP clients; go2rtc uses one per stream regardless of viewers,
  but other apps (NVR, VLC) also count against the limit.

## Security
To report a vulnerability, see [SECURITY.md](SECURITY.md).

`go2rtc.yaml` holds camera passwords; `auth.json` holds viewer accounts as salted scrypt hashes; `sessions.json`
holds signed-in devices, storing only a SHA-256 of each session cookie (all git-ignored, mode 600). go2rtc's API listens only on a unix socket (`go2rtc.sock`), which browsers can't reach, so everything
goes through the sign-in gateway. The gateway forwards only what the viewer needs (the page, stream names
and the video WebSocket for existing streams), rejects requests made by other websites, and only skips
sign-in for browsers on the Mac itself that are really talking to `localhost`. In Tailscale mode, identity comes from
the `Tailscale-User-Login` header that `tailscale serve` sets (it strips any copy sent by the client); the gateway
accepts it only on its own 127.0.0.1:1986 listener and never for Funnel requests. Nothing is exposed to the public
internet. Don't port-forward 1984/8555 on your router, and don't enable Tailscale Funnel for this viewer.

## Credits
- [go2rtc](https://github.com/AlexxIT/go2rtc) by AlexxIT (MIT). `web/video-rtc.js` is vendored unchanged from go2rtc v1.9.15.

## License
MIT — see [LICENSE](LICENSE). `web/video-rtc.js` remains under go2rtc's MIT license (© 2022 Alexey Khit).
