import {VideoRTC} from './video-rtc.js';

/* ---------- player element: go2rtc's VideoRTC with our own status hooks ---------- */
class CamStream extends VideoRTC {
  constructor() {
    super();
    this.mode = 'webrtc,mse,hls,mjpeg'; // lowest latency first, fall back automatically
    this.media = 'video,audio';
  }

  oninit() {
    super.oninit();
    this.video.controls = false;
    this.video.muted = true;
    // Status is driven by real frame progress (the WebRTC signalling socket closes once video flows).
    this.video.addEventListener('timeupdate', () => {
      this.lastProgress = Date.now();
      this.playedThisConn = true;
      this.failedAttempts = 0;
      this.setState('live');
    });

    // Watchdog. Two cases:
    //  - Never got a frame on this connection (camera slow to answer RTSP, first attempt stalled):
    //    retry after FIRST_FRAME_MS, backing off on repeated failures.
    //  - Was playing, then frames stopped: go2rtc reconnects to the camera on its own and re-attaches
    //    this viewer transparently, so just show "reconnecting" and only tear down after STALL_MS.
    this.lastProgress = Date.now();
    this.failedAttempts = 0;
    this.watchdog = setInterval(() => {
      if (!this.isConnected) { if (this.wsState === WebSocket.CLOSED) clearInterval(this.watchdog); return; }
      if (!this.wsURL || this.wsState === WebSocket.CLOSED) return;
      const idle = Date.now() - this.lastProgress;
      if (idle > 3000 && this.state === 'live') this.setState('reconnecting');
      const limit = this.playedThisConn
        ? CamStream.STALL_MS
        : Math.min(CamStream.FIRST_FRAME_MS * (1 + this.failedAttempts * 0.5), 45000);
      if (idle > limit) {
        console.warn(`[tapo] no video for ${Math.round(idle / 1000)}s, reconnecting`, this.wsURL);
        if (!this.playedThisConn) this.failedAttempts++;
        this.reconnect();
      }
    }, 1000);
  }

  reconnect() {
    clearTimeout(this.reconnectTID); this.reconnectTID = 0;
    const old = this.ws;
    this.ondisconnect();
    this.lastProgress = Date.now();
    this.playedThisConn = false;
    // Wait for the old socket's close event, otherwise VideoRTC's onclose would clobber the new socket.
    if (old && old.readyState !== WebSocket.CLOSED) {
      old.addEventListener('close', () => this.onconnect(), {once: true});
    } else {
      this.onconnect();
    }
  }

  onconnect() {
    const ok = super.onconnect();
    if (ok) { this.lastProgress = Date.now(); this.setState('connecting'); }
    return ok;
  }

  onopen() {
    const r = super.onopen();
    this.onmessage['cam'] = msg => {
      // MSE and WebRTC are tried in parallel; ignore an error from one if video is already playing
      if (msg.type === 'error' && !(this.video.readyState >= 2 && !this.video.paused)) { this.state = 'error'; this.emit('error', msg.value); }
      else if (['mse', 'hls', 'mp4', 'mjpeg'].includes(msg.type)) this.emit('mode', msg.type.toUpperCase());
    };
    return r;
  }

  onpcvideo(ev) {
    super.onpcvideo(ev);
    if (this.pcState !== WebSocket.CLOSED) this.emit('mode', 'RTC');
  }

  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.emit(s);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent('cam:' + type, {detail}));
  }
}
CamStream.FIRST_FRAME_MS = 15000; // no first frame within this -> retry (Tapo can take ~10 s to answer)
CamStream.STALL_MS = 30000;       // frames stopped -> give go2rtc's own camera reconnect this long first
customElements.define('cam-stream', CamStream);

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
// A leading "<number>_" on a stream name sets display order and is hidden from the label.
const prettify = id => id.replace(/^\d+_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const wsURL = src => 'api/ws?src=' + encodeURIComponent(src);

/** Groups go2rtc streams "<id>_hd"/"<id>_sd" into cameras. A stream without suffix is used for both. */
function groupStreams(names) {
  const cams = new Map();
  for (const n of names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true}))) { // 2_ before 10_
    const m = n.match(/^(.*)_(hd|sd)$/);
    const id = m ? m[1] : n;
    const cam = cams.get(id) || {id, name: prettify(id)};
    if (m) cam[m[2]] = n; else cam.hd = cam.sd = n;
    cams.set(id, cam);
  }
  for (const c of cams.values()) { c.hd ||= c.sd; c.sd ||= c.hd; }
  return [...cams.values()];
}

function makePlayer(src, {onState, onMode, onError}) {
  const p = document.createElement('cam-stream');
  p.background = true; // keep streaming when the tab is hidden (go2rtc default would pause)
  p.addEventListener('cam:connecting', () => onState('connecting'));
  p.addEventListener('cam:reconnecting', () => onState('reconnecting'));
  p.addEventListener('cam:live', () => { onState('live'); onError(''); });
  p.addEventListener('cam:error', e => { onState('error'); onError(e.detail); });
  p.addEventListener('cam:mode', e => onMode(e.detail));
  p.src = new URL(wsURL(src), location.href);
  return p;
}

/** Saves the frame currently shown by a player as a JPEG (done in the browser; no ffmpeg needed). */
function snapshot(player, name) {
  const v = player?.video;
  if (!v || !v.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  c.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `${name.replace(/\s+/g, '_')}_${ts}.jpg`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/jpeg', 0.92);
}

function toggleMute(player, btn) {
  const v = player?.video; if (!v) return;
  v.muted = !v.muted;
  btn.textContent = v.muted ? '🔇' : '🔊';
  if (!v.muted) v.play().catch(() => {});
}

/* ---------- grid ---------- */
const grid = $('#grid');

function buildTile(cam) {
  const tile = document.createElement('section');
  tile.className = 'tile';
  tile.tabIndex = 0;
  tile.innerHTML = `
    <div class="err-msg"></div>
    <div class="overlay">
      <span class="dot" data-state="connecting"></span>
      <span class="name"></span>
      <span class="badge mode"></span>
      <span class="spacer"></span>
      <button class="icon" data-act="mute" title="Toggle sound">🔇</button>
      <button class="icon" data-act="snap" title="Save snapshot">📷</button>
    </div>`;
  $('.name', tile).textContent = cam.name;
  const player = makePlayer(cam.sd, {
    onState: s => $('.dot', tile).dataset.state = s,
    onMode: m => $('.mode', tile).textContent = m,
    onError: e => $('.err-msg', tile).textContent = e,
  });
  tile.prepend(player);

  tile.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'mute') toggleMute(player, e.target);
    else if (act === 'snap') snapshot(player, cam.name);
    else openFocus(cam);
    e.stopPropagation();
  });
  tile.addEventListener('keydown', e => { if (e.key === 'Enter') openFocus(cam); });
  return tile;
}

/* ---------- focus (HD) view ---------- */
const focus = $('#focus');
let focusPlayer = null, focusCam = null;

function openFocus(cam) {
  closeFocus();
  focusCam = cam;
  $('.focus-title', focus).textContent = cam.name + (cam.hd !== cam.sd ? ' · HD' : '');
  $('.focus-mode', focus).textContent = '';
  $('[data-act="mute"]', focus).textContent = '🔇';
  focusPlayer = makePlayer(cam.hd, {
    onState: () => {}, onError: () => {},
    onMode: m => $('.focus-mode', focus).textContent = m,
  });
  $('.focus-stage', focus).appendChild(focusPlayer);
  focus.hidden = false;
  history.pushState({focus: cam.id}, '', '#' + cam.id);
}

function closeFocus(fromHistory = false) {
  if (!focusPlayer) return;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  focusPlayer.ondisconnect(); // background players don't auto-disconnect when removed
  focusPlayer.remove();
  focusPlayer = focusCam = null;
  focus.hidden = true;
  if (!fromHistory && location.hash) history.back();
}

focus.addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') closeFocus();
  else if (act === 'mute') toggleMute(focusPlayer, e.target);
  else if (act === 'snap') snapshot(focusPlayer, focusCam.name + '_HD');
  else if (act === 'full') (document.fullscreenElement ? document.exitFullscreen() : focus.requestFullscreen?.())?.catch?.(() => {});
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.fullscreenElement) closeFocus(); });
window.addEventListener('popstate', () => closeFocus(true));

/* ---------- layout buttons ---------- */
function setCols(v) {
  grid.dataset.cols = v;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cols === v)));
  store.set('tapo.cols', v);
}
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => setCols(b.dataset.cols)));
setCols(store.get('tapo.cols', 'auto'));

/* ---------- clock ---------- */
const clock = $('#clock');
const tick = () => clock.textContent = new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'});
tick(); setInterval(tick, 1000);

/* ---------- sign out (only shown on devices that had to sign in) ---------- */
fetch('session', {cache: 'no-store'})
  .then(r => r.ok ? r.json() : null)
  .then(s => {
    if (!s?.canSignOut) return;
    $('#signout').hidden = false;
    $('#signout button').title = `Signed in as ${s.user}. Sign out of this device`;
  })
  .catch(() => {});

/* ---------- boot ---------- */
async function boot() {
  let names = [];
  try {
    const r = await fetch('api/streams', {cache: 'no-store'});
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
    names = Object.keys(await r.json());
  } catch (e) {
    $('#empty').hidden = false;
    $('#empty').textContent = 'Could not reach go2rtc: ' + e.message;
    return;
  }
  const cams = groupStreams(names);
  // Auto layout: near-square grid (4 cams -> 2 per row, 5-9 -> 3 per row)
  const maxCols = Math.max(1, Math.ceil(Math.sqrt(cams.length)));
  grid.style.setProperty('--max-cols', maxCols);
  grid.style.setProperty('--rows', Math.max(1, Math.ceil(cams.length / maxCols)));
  const setBarH = () => document.documentElement.style.setProperty('--bar-h', $('.bar').offsetHeight + 'px');
  setBarH(); addEventListener('resize', setBarH);
  $('#empty').hidden = cams.length > 0;
  cams.forEach(c => grid.appendChild(buildTile(c)));

  const fromHash = cams.find(c => '#' + c.id === location.hash);
  if (fromHash) { history.replaceState(null, '', location.pathname); openFocus(fromHash); }
}
boot();
