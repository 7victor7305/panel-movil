// Puente con los controles multimedia de Windows (los de las teclas de música) y el volumen.
// El ayudante de PowerShell solo se arranca mientras hay algún móvil mirando la pantalla de música.
'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const path = require('path');

const HELPER = path.join(require('./paths').APP_DIR, 'lib', 'media-helper.ps1');
const POLL_MS = 1000;          // cada cuánto se pregunta a Windows qué suena
const IDLE_STOP_MS = 60 * 1000; // sin móviles mirando, se apaga el ayudante pasado este tiempo
const COVER_RETRIES_MS = [0, 1200, 3000, 6000]; // algunas apps tardan en dar la carátula

const APP_NAMES = [
  [/spotify/i, 'Spotify'], [/msedge|edge/i, 'Microsoft Edge'], [/chrome/i, 'Google Chrome'], [/firefox/i, 'Firefox'],
  [/brave/i, 'Brave'], [/opera/i, 'Opera'], [/vlc/i, 'VLC'], [/zunemusic|mediaplayer/i, 'Reproductor multimedia'],
  [/itunes/i, 'iTunes'], [/applemusic/i, 'Apple Music'], [/youtube/i, 'YouTube'], [/amazonmusic|amazon.*music/i, 'Amazon Music'],
  [/deezer/i, 'Deezer'], [/tidal/i, 'Tidal'], [/foobar/i, 'foobar2000'], [/musicbee/i, 'MusicBee'], [/winamp/i, 'Winamp'],
];

function friendlyApp(appId) {
  const id = String(appId || '');
  for (const [re, name] of APP_NAMES) if (re.test(id)) return name;
  // "Empresa.Programa_hash!Clase" -> "Programa"
  const base = id.split('!')[0].split('_')[0].replace(/\.exe$/i, '');
  const last = base.split('.').pop() || base;
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : 'Reproductor';
}

class MediaBridge extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.ready = false;
    this.buf = '';
    this.active = false;
    this.awaiting = false;
    this.pollTimer = null;
    this.stopTimer = null;
    this.watchdog = null;
    this.state = null;        // último estado enviado a los móviles
    this.stateAt = 0;
    this.cover = null;        // { key, mime, data }
    this.coverTimers = [];
    this.wantCoverKey = null;
  }

  // ---------- Vida del ayudante ----------
  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    if (on) {
      clearTimeout(this.stopTimer);
      this.ensure();
      this.startPolling();
    } else {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
      this.stopTimer = setTimeout(() => this.shutdown(), IDLE_STOP_MS);
    }
  }

  ensure() {
    if (this.proc) return;
    this.ready = false;
    this.buf = '';
    const p = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => this.onData(d));
    p.stdin.on('error', () => {});
    p.on('error', () => this.onExit(p));
    p.on('exit', () => this.onExit(p));
  }

  onExit(p) {
    if (this.proc !== p) return;
    this.proc = null;
    this.ready = false;
    this.awaiting = false;
    clearTimeout(this.watchdog);
    if (this.active) { // se cayó: se vuelve a levantar tras una pausa corta
      setTimeout(() => { if (this.active) this.ensure(); }, 2000);
    }
  }

  shutdown() {
    clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.coverTimers.forEach(clearTimeout);
    this.coverTimers = [];
    if (this.proc) {
      try { this.proc.stdin.write('quit\n'); } catch { /* ya cerrado */ }
      const p = this.proc;
      setTimeout(() => { try { p.kill(); } catch { /* ya cerrado */ } }, 1500);
      this.proc = null;
    }
    this.ready = false;
    this.state = null;
    this.cover = null;
  }

  startPolling() {
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this.poll(), POLL_MS);
    this.poll();
  }

  write(line) {
    if (!this.proc || !this.ready) return false;
    try { this.proc.stdin.write(line + '\n'); return true; } catch { return false; }
  }

  poll() {
    if (this.awaiting) return;
    if (this.write('poll')) {
      this.awaiting = true;
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(() => { this.awaiting = false; }, 6000); // por si Windows no contesta
    }
  }

  // ---------- Lo que llega del ayudante ----------
  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.t === 'ready') { this.ready = true; if (this.active) this.poll(); }
      else if (m.t === 'state') { this.awaiting = false; clearTimeout(this.watchdog); this.onState(m); }
      else if (m.t === 'cover') this.onCover(m);
    }
  }

  onState(raw) {
    const has = !!raw.has;
    const key = has
      ? crypto.createHash('sha1').update([raw.appId, raw.title, raw.artist, raw.album].join('|')).digest('hex').slice(0, 16)
      : null;
    const status = String(raw.status || '').toLowerCase();
    const s = {
      has,
      key,
      app: has ? friendlyApp(raw.appId) : null,
      title: has ? raw.title || '' : '',
      artist: has ? raw.artist || '' : '',
      album: has ? raw.album || '' : '',
      playing: has && status === 'playing',
      canPlay: !!raw.canPlay, canPause: !!raw.canPause, canNext: !!raw.canNext, canPrev: !!raw.canPrev, canSeek: !!raw.canSeek,
      dur: has ? Number(raw.dur) || 0 : 0,
      pos: has ? Number(raw.pos) || 0 : 0,
      vol: typeof raw.vol === 'number' ? raw.vol : null,
      muted: typeof raw.muted === 'boolean' ? raw.muted : null,
      // Volumen propio de la app que suena (el de su fila en el mezclador de Windows)
      appVol: has && typeof raw.appVol === 'number' ? raw.appVol : null,
      appMuted: has && typeof raw.appMuted === 'boolean' ? raw.appMuted : null,
    };

    const prev = this.state;
    let changed = !prev;
    if (prev) {
      const { pos: p1, ...a } = prev;
      const { pos: p2, ...b } = s;
      changed = JSON.stringify(a) !== JSON.stringify(b);
      if (!changed && s.has) {
        // ¿Se ha movido la barra de progreso más de lo normal? (adelantar/atrasar)
        const expected = p1 + (prev.playing ? (Date.now() - this.stateAt) / 1000 : 0);
        if (Math.abs(s.pos - expected) > 2.5) changed = true;
      }
    }

    if (!prev || prev.key !== s.key) this.requestCover(s.key);
    if (changed) {
      this.state = s;
      this.stateAt = Date.now();
      this.emit('state', s);
    }
  }

  // ---------- Carátula ----------
  requestCover(key) {
    this.coverTimers.forEach(clearTimeout);
    this.coverTimers = [];
    this.cover = null;
    this.wantCoverKey = key;
    if (!key) return;
    COVER_RETRIES_MS.forEach((ms) => {
      this.coverTimers.push(setTimeout(() => {
        if (this.wantCoverKey === key && !this.cover) this.write('cover ' + key);
      }, ms));
    });
  }

  onCover(m) {
    if (m.key !== this.wantCoverKey || !m.b64) return;
    this.cover = { key: m.key, mime: m.mime || 'image/jpeg', data: m.b64 };
    this.coverTimers.forEach(clearTimeout);
    this.coverTimers = [];
    this.emit('cover', this.cover);
  }

  // Para un móvil que acaba de entrar: estado actual (con la hora para que la barra siga sola) y carátula
  snapshot() {
    if (!this.state) return null;
    const s = { ...this.state };
    if (s.has && s.playing) s.pos = Math.min(s.dur || Infinity, s.pos + (Date.now() - this.stateAt) / 1000);
    return { state: s, cover: this.cover };
  }

  // ---------- Órdenes (todas validadas: solo se pueden mandar estas) ----------
  command(name, value) {
    let ok = false;
    switch (name) {
      case 'playpause': case 'next': case 'prev':
        ok = this.write(name); break;
      case 'seek': {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0 && n < 86400) ok = this.write(`seek ${n.toFixed(1)}`);
        break;
      }
      case 'volume': {
        const n = Number(value);
        if (Number.isFinite(n)) ok = this.write(`vol ${Math.min(1, Math.max(0, n)).toFixed(3)}`);
        break;
      }
      case 'mute':
        ok = this.write(`mute ${value ? 1 : 0}`); break;
      case 'appvolume': {
        const n = Number(value);
        if (Number.isFinite(n)) ok = this.write(`avol ${Math.min(1, Math.max(0, n)).toFixed(3)}`);
        break;
      }
      case 'appmute':
        ok = this.write(`amute ${value ? 1 : 0}`); break;
    }
    if (ok) { // se pregunta pronto para que el móvil vea el cambio enseguida
      setTimeout(() => this.poll(), 200);
      setTimeout(() => this.poll(), 700);
    }
    return ok;
  }

  // Fuerza que el siguiente estado se envíe a todos (por ejemplo al entrar un móvil nuevo)
  refresh() { this.poll(); }
}

module.exports = new MediaBridge();
module.exports.friendlyApp = friendlyApp;
