# Security policy

## Reporting a vulnerability
Please **don't open a public issue** for security problems. Report them privately through
GitHub: go to this repository's **Security** tab and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with it. I'll reply as soon as
I can and credit you in the fix unless you'd rather stay anonymous.

## Scope
In scope: the sign-in gateway (`gateway/`, including Tailscale mode's identity handling), the web viewer (`web/`, except the vendored
`web/video-rtc.js`) and the setup scripts (`scripts/`), for example an auth bypass, session forgery, or
credentials being written somewhere other than the git-ignored, mode-600 `go2rtc.yaml` / `auth.json`.

Out of scope, report upstream instead:
- go2rtc itself and `web/video-rtc.js`: <https://github.com/AlexxIT/go2rtc>
- Camera firmware.

## Intended deployment
The viewer serves plain HTTP and is designed for a home LAN plus a private network such as Tailscale.
Exposing ports 1984 or 8555 directly to the internet is unsupported.
