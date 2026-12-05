#!/usr/bin/env node
// Viewer gateway: the only way into the camera viewer.
//
// Sits in front of go2rtc (whose API listens only on a unix socket, unreachable from browsers),
// decides who is allowed in, and forwards only what the viewer page needs; go2rtc's admin API
// (config, restart, adding streams…) is never reachable.
//
// Two auth modes (auth.json "mode", switched with scripts/tailscale-mode.sh):
//   password   Sign-in page with named accounts (scripts/users.sh) and per-device sessions
//              (scripts/devices.sh). Listens on all interfaces, port 1984.
//   tailscale  No passwords: `tailscale serve` provides HTTPS and tells us which tailnet user is
//              connecting; only allowed users get in. Listens on 127.0.0.1 only:
//                1984  the Mac's own browser
//                1986  backend for `tailscale serve` (identity required, never the local bypass)
// In both modes a browser on the Mac itself, really talking to localhost, never has to sign in.
//
// No dependencies (Node >= 18). Admin commands: gateway/admin.mjs.
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import {
  ROOT, SESSION_DAYS, cachedAuth, cachedSessions, checkPassword, describeDevice,
  dropSessions, pruneExpired, sessionKey, updateSessions,
} from './store.mjs';

const PORT = Number(process.env.GATEWAY_PORT || 1984);
const SERVE_PORT = Number(process.env.GATEWAY_SERVE_PORT || 1986);
// go2rtc's api.unix_listen, relative to ROOT (macOS caps socket paths at 104 bytes, so stay relative)
process.chdir(ROOT);
const UPSTREAM = {socketPath: process.env.GO2RTC_SOCKET || 'go2rtc.sock'};
const COOKIE = 'viewer_session';

const auth = cachedAuth();
const sessions = cachedSessions();
if (!auth()) { console.error('[gateway] auth.json missing — run scripts/setup.sh or scripts/users.sh add <name>'); process.exit(1); }
const MODE = auth().mode; // fixed for this process; tailscale-mode.sh restarts the gateway

/* ---------- who is this? ---------- */
const LOOPBACK_ADDRS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const hostName = h => { try { return new URL('http://' + h).hostname; } catch { return ''; } };
const fromLoopback = req => LOOPBACK_ADDRS.includes(req.socket.remoteAddress);
// The Mac itself skips sign-in, but only when the browser is really talking to localhost: checking the
// Host header too stops DNS rebinding (attacker.example re-pointed at 127.0.0.1) from getting in.
const isLocal = req => fromLoopback(req) && LOCAL_HOSTS.has(hostName(req.headers.host || ''));

const clientIP = req => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
// Tailscale addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48. Traffic to them is WireGuard-encrypted.
function isTailscaleIP(ip) {
  const m = ip.match(/^100\.(\d+)\./);
  return (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) || /^fd7a:115c:a1e0:/i.test(ip);
}

const readCookie = req => (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];

// lastSeen is kept in memory and written at most once a minute.
const seen = new Map();
function sessionUser(req) {
  const id = readCookie(req);
  if (!id) return null;
  const key = sessionKey(id);
  const s = sessions()[key];
  if (!s || s.expires < Date.now() || !auth().users.some(u => u.username === s.user)) return null;
  seen.set(key, {at: Date.now(), ip: clientIP(req)});
  return {user: s.user, via: 'session', key};
}

function tailscaleUser(req) {
  if (!fromLoopback(req) || req.headers['tailscale-funnel-request']) return null; // Funnel = public internet
  const login = req.headers['tailscale-user-login'];
  if (!login) return null; // tagged device or not via tailscale serve
  const allow = auth().tailscale.allow;
  return allow.includes('*') || allow.includes(login) ? {user: login, via: 'tailscale'} : {denied: login};
}

/** {user, via} if allowed in, {denied} for a known but not-allowed Tailscale user, else null. */
function identify(req, listener) {
  if (listener === 'serve') return tailscaleUser(req);
  if (isLocal(req)) return {user: 'this Mac', via: 'local'};
  return MODE === 'password' ? sessionUser(req) : null;
}

/* ---------- cross-site request blocking ---------- */
// Rejects requests another website makes from this browser (CSRF): a mismatched Origin header, or
// Fetch Metadata saying cross-site for anything but following a link to the page.
function crossSite(req) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    try { if (new URL(origin).host !== req.headers.host) return true; } catch { return true; }
  }
  return req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate';
}

/* ---------- brute-force throttle ---------- */
const failures = new Map(); // ip -> {count, until}
function throttled(ip) { const f = failures.get(ip); return f && f.until > Date.now(); }
function recordFailure(ip) {
  const f = failures.get(ip) || {count: 0, until: 0};
  f.count++;
  if (f.count >= 5) { f.until = Date.now() + 5 * 60e3; f.count = 0; }
  failures.set(ip, f);
}

/* ---------- pages ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const STYLE = `:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f12;color:#e8eaee;
font:15px/1.4 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;padding:16px}
.card{width:100%;max-width:340px;background:#17191e;border:1px solid #262931;border-radius:12px;padding:24px}
h1{font-size:18px;margin:0 0 16px}label{display:block;font-size:13px;color:#8a909c;margin:12px 0 4px}
input{width:100%;font:inherit;font-size:16px;padding:10px 12px;border-radius:8px;border:1px solid #262931;background:#0e0f12;color:inherit}
button{margin-top:18px;width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:8px;background:#4f8cff;color:#fff}
.msg{color:#ff6b61;font-size:13px;margin-top:12px;min-height:1em}
.warn{font-size:12px;color:#e0b252;background:#2a2414;border-radius:8px;padding:8px 10px;margin:0 0 12px}
p{color:#b8bcc6;font-size:14px}code{font-size:13px}`;

function page(res, status, body) {
  res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0e0f12">
<title>Cameras</title><style>${STYLE}</style></head><body>${body}</body></html>`);
}

function loginPage(req, res, msg = '', status = 200) {
  // Plain HTTP from a non-Tailscale address = home Wi-Fi/LAN: the password travels unencrypted.
  const warn = isTailscaleIP(clientIP(req)) ? '' : `<p class="warn">⚠︎ This connection isn't encrypted, so others
on this network could see your password. Use this Mac's Tailscale address instead when you can.</p>`;
  page(res, status, `<form class="card" method="post" action="login">
<h1>Cameras</h1>${warn}
<label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button><div class="msg">${esc(msg)}</div>
</form>`);
}

function noAccessPage(res, who) {
  page(res, 403, `<div class="card"><h1>No access</h1>${who
    ? `<p>Your Tailscale account <code>${esc(who)}</code> isn't on this viewer's allow list.</p>
<p>Ask the owner to run <code>scripts/tailscale-mode.sh allow ${esc(who)}</code>.</p>`
    : `<p>This viewer only accepts signed-in Tailscale users. Open it through its
<code>https://….ts.net</code> address from a device logged in to the tailnet.</p>`}</div>`);
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/* ---------- what the viewer may reach ---------- */
const STATIC_FILES = new Set(['/', '/index.html', '/app.js', '/video-rtc.js', '/style.css']);
const isRead = req => req.method === 'GET' || req.method === 'HEAD';

// Stream names only. go2rtc's /api/streams also returns each source URL, i.e. camera passwords.
function upstreamStreams() {
  return new Promise((resolve, reject) => {
    http.get({...UPSTREAM, path: '/api/streams'}, r => {
      let data = '';
      r.on('data', c => { data += c; });
      r.on('end', () => { try { resolve(Object.keys(JSON.parse(data))); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
let namesCache = {at: 0, names: null};
async function streamNames() {
  if (!namesCache.names || Date.now() - namesCache.at > 5000) namesCache = {at: Date.now(), names: await upstreamStreams()};
  return namesCache.names;
}

// The player's WebSocket: only /api/ws?src=<an existing stream>, nothing else (no dst= publishing,
// no ad-hoc sources).
async function wsAllowed(url) {
  if (url.pathname !== '/api/ws') return false;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'src') return false;
  try { return (await streamNames()).includes(url.searchParams.get('src')); } catch { return false; }
}

/* ---------- proxy ---------- */
function proxyHTTP(req, res) {
  const up = http.request({...UPSTREAM, method: req.method, path: req.url, headers: req.headers}, upRes => {
    res.writeHead(upRes.statusCode, upRes.headers);
    upRes.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('go2rtc is not reachable'); });
  req.pipe(up);
}

function proxyUpgrade(req, socket, head) {
  const up = net.connect(UPSTREAM.socketPath, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(raw + '\r\n');
    if (head?.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  const close = () => { socket.destroy(); up.destroy(); };
  up.on('error', close); socket.on('error', close);
  up.on('close', close); socket.on('close', close);
}

/* ---------- requests ---------- */
const text = (res, status, body) => { res.writeHead(status, {'Content-Type': 'text/plain'}); res.end(body); };

async function handle(req, res, listener) {
  const url = new URL(req.url, 'http://x');
  if (crossSite(req)) return text(res, 403, 'Forbidden');

  if (MODE === 'password' && listener === 'direct') {
    if (url.pathname === '/login' && req.method === 'POST') return login(req, res);
    // POST only, so a stray link or prefetch can't sign you out
    if (url.pathname === '/logout' && req.method === 'POST') {
      const id = readCookie(req);
      if (id) { const key = sessionKey(id); dropSessions((v, k) => k === key); }
      res.writeHead(303, {'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`, 'Location': './'});
      return res.end();
    }
  }

  const who = identify(req, listener);
  if (!who?.user) {
    if (url.pathname.startsWith('/api/')) return text(res, 401, 'Unauthorized');
    return MODE === 'password' && listener === 'direct' ? loginPage(req, res) : noAccessPage(res, who?.denied);
  }

  // Lets the page show who is signed in, and a sign-out button only where signing out means something
  if (url.pathname === '/session') {
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    return res.end(JSON.stringify({user: who.user, canSignOut: who.via === 'session'}));
  }
  if (url.pathname === '/api/streams' && isRead(req)) {
    try {
      const names = await upstreamStreams();
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      return res.end(JSON.stringify(Object.fromEntries(names.map(n => [n, {}]))));
    } catch {
      return text(res, 502, 'go2rtc is not reachable');
    }
  }
  // Static page files, plus HLS playlists/segments (the player's fallback on older iOS)
  if (isRead(req) && (STATIC_FILES.has(url.pathname) || url.pathname.startsWith('/api/hls/'))) return proxyHTTP(req, res);
  return url.pathname.startsWith('/api/') ? text(res, 403, 'Forbidden') : text(res, 404, 'Not found');
}

async function login(req, res) {
  const ip = clientIP(req);
  if (throttled(ip)) return loginPage(req, res, 'Too many attempts. Try again in a few minutes.', 429);
  let form;
  try { form = new URLSearchParams(await readBody(req)); } catch { return loginPage(req, res, 'Bad request', 400); }
  const user = checkPassword(auth(), form.get('username') || '', form.get('password') || '');
  if (!user) {
    recordFailure(ip);
    console.log(`[gateway] failed login from ${ip}`);
    return loginPage(req, res, 'Wrong username or password.', 401);
  }
  failures.delete(ip);
  const id = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  updateSessions(s => {
    s[sessionKey(id)] = {user, created: now, expires: now + SESSION_DAYS * 864e5, lastSeen: now, ip,
      device: describeDevice(req.headers['user-agent'])};
  });
  console.log(`[gateway] ${user} signed in from ${ip} (${describeDevice(req.headers['user-agent'])})`);
  res.writeHead(303, {
    'Set-Cookie': `${COOKIE}=${id}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; SameSite=Lax`,
    'Location': './', 'Cache-Control': 'no-store',
  });
  res.end();
}

async function upgrade(req, socket, head, listener) {
  const deny = (code, msg) => socket.end(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`);
  socket.on('error', () => {});
  if (crossSite(req)) return deny(403, 'Forbidden');
  if (!identify(req, listener)?.user) return deny(401, 'Unauthorized');
  if (!(await wsAllowed(new URL(req.url, 'http://x')))) return deny(403, 'Forbidden');
  proxyUpgrade(req, socket, head);
}

function listen(listener, port, host) {
  const server = http.createServer((req, res) => handle(req, res, listener).catch(() => {
    if (!res.headersSent) text(res, 500, 'Internal error'); else res.destroy();
  }));
  server.on('upgrade', (req, socket, head) => upgrade(req, socket, head, listener).catch(() => socket.destroy()));
  server.listen(port, host, () => console.log(`[gateway] ${MODE} mode: ${listener} listener on ${host || '*'}:${port}`));
}

/* ---------- housekeeping ---------- */
function flushSeen() {
  if (!seen.size) return;
  const batch = new Map(seen); seen.clear();
  updateSessions(s => { for (const [k, v] of batch) if (s[k]) { s[k].lastSeen = v.at; s[k].ip = v.ip; } });
}
setInterval(() => { try { flushSeen(); pruneExpired(); } catch (e) { console.error('[gateway] sessions:', e.message); } }, 60e3).unref();

/* ---------- start ---------- */
console.log(`[gateway] go2rtc at unix:${UPSTREAM.socketPath}`);
if (MODE === 'tailscale') {
  console.log(`[gateway] tailscale mode, allowed: ${auth().tailscale.allow.join(', ') || '(nobody — run scripts/tailscale-mode.sh allow <login>)'}`);
  listen('direct', PORT, '127.0.0.1');
  listen('serve', SERVE_PORT, '127.0.0.1');
} else {
  if (!auth().users.length) console.warn('[gateway] no viewer accounts yet — run scripts/users.sh add <name>');
  console.warn('[gateway] password mode: sign-ins over the home network are unencrypted HTTP. Prefer Tailscale (scripts/tailscale-mode.sh on).');
  listen('direct', PORT);
}
