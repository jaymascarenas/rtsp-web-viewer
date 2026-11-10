#!/usr/bin/env node
// Tapo Viewer login gateway.
// Sits in front of go2rtc (which listens only on 127.0.0.1) and replaces HTTP Basic auth with a
// normal sign-in page + session cookie. Basic auth doesn't work reliably on iOS Safari because the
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
const UPSTREAM = {host: '127.0.0.1', port: Number(process.env.GO2RTC_PORT || 1985)};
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
const isLoopback = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const authorized = req => isLoopback(req) || validSession(req);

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
  const up = net.connect(UPSTREAM.port, UPSTREAM.host, () => {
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
  proxyHTTP(req, res);
});

server.on('upgrade', (req, socket, head) => {
  if (!authorized(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return;
  }
  proxyUpgrade(req, socket, head);
});

server.listen(LISTEN_PORT, () => console.log(`[gateway] listening on :${LISTEN_PORT} -> go2rtc ${UPSTREAM.host}:${UPSTREAM.port}`));
