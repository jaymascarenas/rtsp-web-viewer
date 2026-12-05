#!/usr/bin/env node
// Tapo Viewer login gateway.
// Sits in front of go2rtc (whose API listens only on a unix socket, unreachable from browsers) and
// replaces HTTP Basic auth with a normal sign-in page + session cookie. It forwards only what the
// viewer page needs; go2rtc's admin API (config, restart, adding streams…) is never reachable. Basic auth doesn't work reliably on iOS Safari because the
// credentials aren't re-sent on the WebSocket connections the video players open.
//
//   node gateway/server.js                 run the gateway
//   node gateway/server.js set-login       read {"username","password"} JSON on stdin, write auth.json
//
// No dependencies (Node >= 18).
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUTH_FILE = path.join(ROOT, 'auth.json');
const LISTEN_PORT = Number(process.env.GATEWAY_PORT || 1984);
// go2rtc's api.unix_listen, relative to ROOT (macOS caps socket paths at 104 bytes, so stay relative)
process.chdir(ROOT);
const UPSTREAM = {socketPath: process.env.GO2RTC_SOCKET || 'go2rtc.sock'};
const COOKIE = 'tapo_session';
const SESSION_DAYS = 30;

/* ---------- credentials ---------- */
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return {salt, hash};
}

if (process.argv[2] === 'set-login') {
  const {username, password} = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!username || !password) { console.error('username and password required'); process.exit(1); }
  const prev = fs.existsSync(AUTH_FILE) ? JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) : {};
  const auth = {
    username,
    ...hashPassword(password),
    // new secret => every existing session is signed out when the login changes
    secret: crypto.randomBytes(32).toString('hex'),
    ...(prev.note ? {note: prev.note} : {}),
  };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2) + '\n', {mode: 0o600});
  fs.chmodSync(AUTH_FILE, 0o600);
  console.log('Wrote', AUTH_FILE);
  process.exit(0);
}

function loadAuth() {
  try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); }
  catch { console.error(`[gateway] ${AUTH_FILE} missing — run scripts/set-login.sh`); process.exit(1); }
}
let auth = loadAuth();
fs.watchFile(AUTH_FILE, {interval: 2000}, () => { auth = loadAuth(); console.log('[gateway] login reloaded'); });

function checkLogin(username, password) {
  const a = Buffer.from(hashPassword(password, auth.salt).hash, 'hex');
  const b = Buffer.from(auth.hash, 'hex');
  const userOk = crypto.timingSafeEqual(
    crypto.createHash('sha256').update(String(username)).digest(),
    crypto.createHash('sha256').update(auth.username).digest());
  return crypto.timingSafeEqual(a, b) && userOk;
}

/* ---------- sessions: stateless signed cookie "<expiry>.<hmac>" ---------- */
const sign = v => crypto.createHmac('sha256', auth.secret).update(v).digest('base64url');
function makeSession() {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return `${exp}.${sign(exp)}`;
}
function validSession(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = Buffer.from(sign(exp)); const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
// The Mac itself skips sign-in, but only when the browser is really talking to localhost: checking the
// Host header too stops DNS rebinding (attacker.example re-pointed at 127.0.0.1) from getting in.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const hostName = h => { try { return new URL('http://' + h).hostname; } catch { return ''; } };
const isLoopback = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && LOCAL_HOSTS.has(hostName(req.headers.host || ''));
const authorized = req => isLoopback(req) || validSession(req);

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

/* ---------- brute-force throttle ---------- */
const failures = new Map(); // ip -> {count, until}
function throttled(ip) { const f = failures.get(ip); return f && f.until > Date.now(); }
function recordFailure(ip) {
  const f = failures.get(ip) || {count: 0, until: 0};
  f.count++;
  if (f.count >= 5) { f.until = Date.now() + 5 * 60e3; f.count = 0; }
  failures.set(ip, f);
}

/* ---------- login page ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
function loginPage(res, msg = '', status = 200) {
  res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0e0f12">
<title>Tapo Viewer</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f12;color:#e8eaee;
font:15px/1.4 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;padding:16px}
form{width:100%;max-width:340px;background:#17191e;border:1px solid #262931;border-radius:12px;padding:24px}
h1{font-size:18px;margin:0 0 16px}label{display:block;font-size:13px;color:#8a909c;margin:12px 0 4px}
input{width:100%;font:inherit;font-size:16px;padding:10px 12px;border-radius:8px;border:1px solid #262931;background:#0e0f12;color:inherit}
button{margin-top:18px;width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:8px;background:#4f8cff;color:#fff}
.msg{color:#ff6b61;font-size:13px;margin-top:12px;min-height:1em}
</style></head><body><form method="post" action="login">
<h1>Cameras</h1>
<label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button><div class="msg">${esc(msg)}</div>
</form></body></html>`);
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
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

/* ---------- server ---------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.socket.remoteAddress;

  if (crossSite(req)) { res.writeHead(403, {'Content-Type': 'text/plain'}); return res.end('Forbidden'); }

  if (url.pathname === '/login' && req.method === 'POST') {
    if (throttled(ip)) return loginPage(res, 'Too many attempts. Try again in a few minutes.', 429);
    let form;
    try { form = new URLSearchParams(await readBody(req)); } catch { return loginPage(res, 'Bad request', 400); }
    if (checkLogin(form.get('username') || '', form.get('password') || '')) {
      failures.delete(ip);
      res.writeHead(303, {
        'Set-Cookie': `${COOKIE}=${makeSession()}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; SameSite=Lax`,
        'Location': './', 'Cache-Control': 'no-store',
      });
      return res.end();
    }
    recordFailure(ip);
    console.log(`[gateway] failed login from ${ip}`);
    return loginPage(res, 'Wrong username or password.', 401);
  }
  // POST only, so a stray link or prefetch can't sign you out
  if (url.pathname === '/logout' && req.method === 'POST') {
    res.writeHead(303, {'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`, 'Location': './'});
    return res.end();
  }
  if (!authorized(req)) {
    if (url.pathname.startsWith('/api/')) { res.writeHead(401, {'Content-Type': 'text/plain'}); return res.end('Unauthorized'); }
    return loginPage(res);
  }
  // Lets the page know whether this device signed in (the Mac itself never has to, so no sign-out there)
  if (url.pathname === '/session') {
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    return res.end(JSON.stringify({canSignOut: !isLoopback(req)}));
  }
  if (url.pathname === '/api/streams' && isRead(req)) {
    try {
      const names = await upstreamStreams();
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      return res.end(JSON.stringify(Object.fromEntries(names.map(n => [n, {}]))));
    } catch {
      res.writeHead(502, {'Content-Type': 'text/plain'}); return res.end('go2rtc is not reachable');
    }
  }
  // Static page files, plus HLS playlists/segments (the player's fallback on older iOS)
  if (isRead(req) && (STATIC_FILES.has(url.pathname) || url.pathname.startsWith('/api/hls/'))) return proxyHTTP(req, res);
  res.writeHead(url.pathname.startsWith('/api/') ? 403 : 404, {'Content-Type': 'text/plain'});
  res.end(url.pathname.startsWith('/api/') ? 'Forbidden' : 'Not found');
});

server.on('upgrade', async (req, socket, head) => {
  const deny = (code, text) => socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
  socket.on('error', () => {});
  if (crossSite(req)) return deny(403, 'Forbidden');
  if (!authorized(req)) return deny(401, 'Unauthorized');
  if (!(await wsAllowed(new URL(req.url, 'http://x')))) return deny(403, 'Forbidden');
  proxyUpgrade(req, socket, head);
});

server.listen(LISTEN_PORT, () => console.log(`[gateway] listening on :${LISTEN_PORT} -> go2rtc unix:${UPSTREAM.socketPath}`));
