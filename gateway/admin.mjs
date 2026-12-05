#!/usr/bin/env node
// Admin commands for the viewer gateway. Normally run through scripts/users.sh, scripts/devices.sh
// and scripts/tailscale-mode.sh. Changes take effect on the gateway's next request, except the auth
// mode, which needs a gateway restart (tailscale-mode.sh does that).
//
//   set-user               read {"username","password"} JSON on stdin; add the account or change its
//                          password (signs that account out everywhere)
//   remove-user <name>     delete an account and sign it out everywhere
//   users                  list accounts
//   devices                list signed-in devices
//   signout <id>|--user <name>|--all
//   mode [password|tailscale]
//   allow <login>...       set the Tailscale allow list ("*" = anyone in the tailnet)
import fs from 'node:fs';
import {AUTH_FILE, MODES, dropSessions, hashPassword, loadAuth, loadSessions, pruneExpired, saveAuth} from './store.mjs';

const [cmd, ...args] = process.argv.slice(2);
const die = msg => { console.error(msg); process.exit(1); };
const auth = () => loadAuth() || {mode: 'password', users: [], tailscale: {allow: []}};
const ago = t => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
// Short, stable device id for the CLI: the first 8 chars of the stored hash.
const shortId = key => key.slice(0, 8);

switch (cmd) {
  case 'set-user': {
    const {username, password} = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (!username || !password) die('username and password required');
    if (!/^[\w.@+-]{1,64}$/.test(username)) die('Username may use letters, digits and . _ @ + - (max 64).');
    if (String(password).length < 8) die('Password must be at least 8 characters.');
    const a = auth();
    const existing = a.users.find(u => u.username === username);
    if (existing) Object.assign(existing, hashPassword(password));
    else a.users.push({username, ...hashPassword(password)});
    saveAuth(a);
    const n = dropSessions(v => v.user === username);
    console.log(existing ? `Password changed for ${username}${n ? `; signed out ${n} device(s)` : ''}.` : `Added ${username}.`);
    break;
  }
  case 'remove-user': {
    const [name] = args;
    const a = auth();
    if (!a.users.some(u => u.username === name)) die(`No account named ${name}.`);
    a.users = a.users.filter(u => u.username !== name);
    saveAuth(a);
    const n = dropSessions(v => v.user === name);
    console.log(`Removed ${name}${n ? ` and signed out ${n} device(s)` : ''}.`);
    break;
  }
  case 'users': {
    const a = auth(); pruneExpired();
    const s = Object.values(loadSessions());
    if (!a.users.length) { console.log('No accounts. Add one with: scripts/users.sh add <name>'); break; }
    for (const u of a.users) console.log(`${u.username.padEnd(24)} ${s.filter(x => x.user === u.username).length} device(s) signed in`);
    break;
  }
  case 'devices': {
    pruneExpired();
    const s = Object.entries(loadSessions()).sort((x, y) => y[1].lastSeen - x[1].lastSeen);
    if (!s.length) { console.log('No devices signed in.'); break; }
    console.log(`${'ID'.padEnd(10)}${'ACCOUNT'.padEnd(18)}${'DEVICE'.padEnd(20)}${'LAST SEEN'.padEnd(16)}${'FROM'.padEnd(18)}SIGNED IN`);
    for (const [k, v] of s) {
      console.log(`${shortId(k).padEnd(10)}${v.user.padEnd(18)}${(v.device || '?').padEnd(20)}${ago(v.lastSeen).padEnd(16)}${(v.ip || '?').padEnd(18)}${new Date(v.created).toLocaleDateString()}`);
    }
    break;
  }
  case 'signout': {
    let n;
    if (args[0] === '--all') n = dropSessions(() => true);
    else if (args[0] === '--user' && args[1]) n = dropSessions(v => v.user === args[1]);
    else if (args[0] && args[0].length >= 4) {
      const matches = Object.keys(loadSessions()).filter(k => k.startsWith(args[0]));
      if (matches.length > 1) die(`"${args[0]}" matches ${matches.length} devices; use more characters of the ID.`);
      n = dropSessions((v, k) => k.startsWith(args[0]));
    } else die('Usage: signout <device id> | --user <name> | --all');
    console.log(n ? `Signed out ${n} device(s).` : 'No matching device.');
    break;
  }
  case 'mode': {
    const a = auth();
    if (!args[0]) { console.log(a.mode); break; }
    if (!MODES.includes(args[0])) die(`Mode must be one of: ${MODES.join(', ')}`);
    a.mode = args[0];
    saveAuth(a);
    console.log(`Auth mode: ${a.mode}`);
    break;
  }
  case 'allow': {
    const a = auth();
    if (!args.length) { console.log(a.tailscale.allow.join('\n') || '(nobody)'); break; }
    a.tailscale = {allow: args};
    saveAuth(a);
    console.log(`Tailscale allow list: ${args.join(', ')}`);
    break;
  }
  default:
    die(`Unknown command: ${cmd ?? ''}\nSee the comment at the top of gateway/admin.mjs.\nFile: ${AUTH_FILE}`);
}
