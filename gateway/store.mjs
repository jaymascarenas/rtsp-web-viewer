// Shared state for the gateway and its admin CLI: viewer accounts / auth mode (auth.json) and
// signed-in devices (sessions.json). Both files are git-ignored and written mode 600.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AUTH_FILE = path.join(ROOT, 'auth.json');
export const SESSIONS_FILE = path.join(ROOT, 'sessions.json');
export const SESSION_DAYS = 30;
export const MODES = ['password', 'tailscale'];

/* ---------- files ---------- */
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
// Write to a temp file and rename, so a reader never sees half a file.
function writeJSON(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', {mode: 0o600});
  fs.renameSync(tmp, file);
}
// Re-reads a file only when its mtime changes, so CLI edits take effect on the next request.
function cachedFile(file, load) {
  let mtime = -1, value;
  return () => {
    let m = 0;
    try { m = fs.statSync(file).mtimeMs; } catch { /* missing */ }
    if (m !== mtime) { value = load(); mtime = m; }
    return value;
  };
}

/* ---------- auth.json ----------
 * {
 *   "mode": "password" | "tailscale",
 *   "users": [{"username", "salt", "hash"}],           // password mode
 *   "tailscale": {"allow": ["alice@example.com"]}      // tailscale mode; ["*"] = any tailnet user
 * }
 * v1.0 files ({username, salt, hash, secret}) are read as a single user.
 */
export function loadAuth() {
  const raw = readJSON(AUTH_FILE, null);
  if (!raw) return null;
  const users = Array.isArray(raw.users) ? raw.users
    : raw.username ? [{username: raw.username, salt: raw.salt, hash: raw.hash}] : [];
  return {
    mode: MODES.includes(raw.mode) ? raw.mode : 'password',
    users,
    tailscale: {allow: Array.isArray(raw.tailscale?.allow) ? raw.tailscale.allow : []},
  };
}
export const saveAuth = auth => writeJSON(AUTH_FILE, auth);
export const cachedAuth = () => cachedFile(AUTH_FILE, loadAuth);

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return {salt, hash: crypto.scryptSync(String(password), salt, 32).toString('hex')};
}

const DUMMY = hashPassword(crypto.randomBytes(16).toString('hex'));
/** Returns the username if the password matches, else null. Same work whether or not the user exists. */
export function checkPassword(auth, username, password) {
  const user = auth.users.find(u => u.username === username);
  const salt = user ? user.salt : DUMMY.salt;
  const got = Buffer.from(hashPassword(password, salt).hash, 'hex');
  const want = Buffer.from(user ? user.hash : DUMMY.hash, 'hex');
  return crypto.timingSafeEqual(got, want) && user ? user.username : null;
}

/* ---------- sessions.json ----------
 * { "<sha256 of cookie value>": {user, created, expires, lastSeen, ip, device} }
 * Only hashes are stored, so reading the file doesn't let anyone sign in as a device.
 */
export const sessionKey = id => crypto.createHash('sha256').update(id).digest('hex');
export const loadSessions = () => readJSON(SESSIONS_FILE, {});
export const cachedSessions = () => cachedFile(SESSIONS_FILE, loadSessions);
/** Read-modify-write, always starting from what's on disk (the CLI may have changed it). */
export function updateSessions(fn) {
  const s = loadSessions();
  fn(s);
  writeJSON(SESSIONS_FILE, s);
  return s;
}
export function dropSessions(pred) {
  let n = 0;
  updateSessions(s => { for (const [k, v] of Object.entries(s)) if (pred(v, k)) { delete s[k]; n++; } });
  return n;
}
export const pruneExpired = () => dropSessions(v => v.expires < Date.now());

/** "iPhone · Safari" from a User-Agent, good enough to tell your devices apart. */
export function describeDevice(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Unknown device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}
