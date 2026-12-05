# rtsp-web-viewer

Live multi-camera web viewer for RTSP cameras (built and tested with TP-Link Tapo) running on a Mac,
with remote access over Tailscale.
[go2rtc](https://github.com/AlexxIT/go2rtc) (`bin/go2rtc`, v1.9.15) pulls each camera's RTSP stream once and
re-serves it to the browser as WebRTC (~0.5 s latency), falling back to MSE/HLS.

```
phone / browser ──:1984──▶ gateway/server.mjs (sign-in page + session cookie)
                                 └──▶ go2rtc 127.0.0.1:1985 (local only) ──RTSP──▶ cameras
          ◀════ WebRTC video, UDP/TCP :8555 directly from go2rtc ════
```
The gateway exists because go2rtc only offers HTTP Basic auth, which iOS Safari doesn't re-send on the
video WebSockets (the sign-in prompt keeps coming back).

## 1. Prepare each camera (Tapo app)
1. Camera → ⚙︎ Settings → **Advanced Settings → Camera Account**. Create a username + password (6–32 chars).
   This is *not* your TP-Link cloud login.
2. Find the camera IP (Settings → Device Info) and give it a **DHCP reservation** in your router so it never changes.
3. Battery/solar models (C425, C460, C660…) don't support RTSP.

Stream paths: `stream1` = HD, `stream2` = SD (dual-lens second lens: `stream6` / `stream7`).

## 2. Configure & start
Requires macOS, Node 18+ and Python 3.
```sh
scripts/install-go2rtc.sh   # downloads the pinned go2rtc binary into bin/
scripts/setup.sh     # asks for viewer login + each camera; writes go2rtc.yaml + auth.json (chmod 600)
scripts/start.sh     # installs login agents so go2rtc + the gateway run now and at every login
```
Allow incoming connections if macOS asks about `go2rtc`.

## 3. Watch
- On this Mac: <http://localhost:1984/>
- Other devices at home / anywhere on Tailscale: `http://<mac-tailscale-name-or-100.x-ip>:1984/` — sign in once,
  stays signed in for 30 days on that device. **Sign out** button in the top bar (not shown on the Mac itself, which never needs a login). 5 wrong attempts lock that device out for 5 minutes.
- Grid uses SD streams; click/tap a camera for HD. `Esc` closes. 🔇 toggles sound, 📷 saves a JPEG.
- Tip: in Safari on iPhone, Share → *Add to Home Screen* for an app-like icon.

## Managing
- Add/remove a camera: edit `go2rtc.yaml` (see `go2rtc.example.yaml`) or re-run `scripts/setup.sh`, then `scripts/start.sh`.
- Reorder cameras: prefix stream names in `go2rtc.yaml` with a number (`1_garage_cam_hd`, `1_garage_cam_sd`, `2_…`),
  then `scripts/start.sh`. The number sets the order and isn't shown on the page; unnumbered cameras sort alphabetically after numbered ones.
- Change the viewer login (phone / Tailscale): `scripts/set-login.sh` — signs out all devices; the Mac itself never asks
- Stop and remove the login agent: `scripts/stop.sh`
- Logs: `logs/go2rtc.log`, `logs/gateway.log` (failed sign-ins are logged here). go2rtc's own admin UI is not exposed separately; stream status is at `/api/streams`.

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
`go2rtc.yaml` holds camera passwords; `auth.json` holds the viewer login as a salted scrypt hash (both git-ignored,
mode 600). go2rtc's API listens on 127.0.0.1 only, so everything from other devices goes through the sign-in gateway. Nothing is exposed to the public internet; remote
access is only via your Tailscale tailnet. Don't port-forward 1984/8555 on your router (the page is plain HTTP).

## Credits
- [go2rtc](https://github.com/AlexxIT/go2rtc) by AlexxIT (MIT). `web/video-rtc.js` is vendored unchanged from go2rtc v1.9.15.

## License
MIT — see [LICENSE](LICENSE). `web/video-rtc.js` remains under go2rtc's MIT license (© 2022 Alexey Khit).
