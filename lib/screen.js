// Ver la pantalla del ordenador en el móvil (solo VER). El ayudante (screen-helper.ps1) solo existe mientras
// algún móvil está mirando: con el último que se va, se cierra al momento.
// - Control de flujo: a cada móvil no se le manda la siguiente imagen hasta que confirma la anterior
//   (screen_ack). Así nunca se atasca: si su WiFi va lenta, simplemente recibe menos imágenes, y además
//   se le baja el tamaño hasta que vuelva a ir bien.
// - Una sola captura sirve para todos los móviles que miran la misma pantalla con la misma calidad.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { APP_DIR, DATA_DIR } = require('./paths');

const HELPER = path.join(APP_DIR, 'lib', 'screen-helper.ps1');
const FILE = path.join(DATA_DIR, 'screen.json');
// Calidades que se eligen en el móvil
const QUALITY = {
  ahorro: { w: 640, q: 45, fps: 5 },
  normal: { w: 960, q: 60, fps: 10 },
  alta: { w: 1280, q: 70, fps: 15 },
};
// Por internet (Supabase): "foto cada poco", pequeña. Cada imagen gasta ~4 mensajes del cupo mensual
// (la manda el ordenador y la recibe el móvil, y lo mismo con su confirmación). Ver CLAUDE.md para las cuentas.
const QUALITY_REMOTE = {
  ahorro: { w: 480, q: 40, fps: 1 / 2 },
  normal: { w: 640, q: 50, fps: 1 / 1.5 },
  alta: { w: 800, q: 55, fps: 1 },
};
const SLOW_MS = 450;   // si el móvil tarda más que esto en confirmar, se le bajan el tamaño y la calidad
const FAST_MS = 160;   // ...y si va más rápido que esto un rato, se le suben otra vez

const events = new EventEmitter();
const STATS = !!process.env.PANEL_SCREEN_STATS; // pruebas: cuenta capturas e imágenes enviadas
let grabs = 0, sent = 0;
let settings = { allowLocal: true, allowRemote: false };
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* valores por defecto */ }
const saveSettings = () => { try { fs.writeFileSync(FILE, JSON.stringify(settings, null, 2)); } catch (err) { console.error('  ! No se pudo guardar screen.json:', err.message); } };

const viewers = new Map(); // ws → { name, quality, screen, paused, ready, seq, sentAt, slow, fastRun, lastAt }
let proc = null, buf = Buffer.alloc(0), helperReady = false, busy = null, screens = [], tickTimer = null, failAt = 0;

// ---------- Ayudante ----------
function ensureHelper() {
  if (proc) return;
  helperReady = false;
  buf = Buffer.alloc(0);
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  proc = p;
  p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => onData(p, d));
  p.on('error', () => onExit(p));
  p.on('exit', () => onExit(p));
}

function onExit(p) {
  if (proc !== p) return;
  proc = null;
  helperReady = false;
  busy = null;
  if (viewers.size) setTimeout(() => { if (viewers.size) { ensureHelper(); } }, 1500); // se cayó: otra vez
}

function stopHelper() {
  clearTimeout(tickTimer);
  tickTimer = null;
  busy = null;
  if (!proc) return;
  const p = proc;
  proc = null;
  helperReady = false;
  try { p.stdin.write('quit\n'); } catch { /* ya cerrado */ }
  setTimeout(() => { try { p.kill(); } catch { /* ya cerrado */ } }, 800);
}

function onData(p, d) {
  if (proc !== p) return;
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 5) {
    const len = buf.readUInt32LE(1);
    if (buf.length < 5 + len) break;
    const type = String.fromCharCode(buf[0]);
    const data = buf.subarray(5, 5 + len);
    buf = buf.subarray(5 + len);
    if (type === 'J') onJson(JSON.parse(data.toString('utf8')));
    else if (type === 'F') onFrame(data);
    else if (type === 'E') onError(data.toString('utf8'));
  }
}

function onJson(m) {
  if (m.t === 'ready') {
    helperReady = true;
    proc.stdin.write('screens\n');
  } else if (m.t === 'screens') {
    screens = m.list.map((s) => ({ i: s.i, w: s.w, h: s.h, primary: s.primary }));
    for (const [ws] of viewers) sendInfo(ws);
    schedule(0);
  }
}

// ---------- Reparto de imágenes ----------
const keyOf = (v) => `${v.screen}|${size(v).w}|${size(v).q}`;
function size(v) {
  if (v.remote) return QUALITY_REMOTE[v.quality] || QUALITY_REMOTE.normal; // tamaño fijo: por internet ya va a saltos
  const base = QUALITY[v.quality] || QUALITY.normal;
  const f = [1, 0.75, 0.55][v.slow] || 1; // más lento → más pequeño y algo más comprimido
  return { w: Math.max(480, Math.round(base.w * f)), q: Math.max(35, base.q - v.slow * 10), fps: base.fps };
}

function schedule(ms) {
  clearTimeout(tickTimer);
  tickTimer = setTimeout(tick, ms);
}

// Última imagen de cada combinación pantalla/tamaño: si otro móvil la necesita poco después, se le manda
// esa misma en vez de capturar otra vez (dos móviles mirando ≈ el mismo trabajo que uno).
const recent = new Map(); // clave → { id, w, h, jpeg, at, ms }
let frameId = 0;

function deliver(key, fr) {
  const now = Date.now();
  for (const [ws, v] of viewers) {
    if (!v.ready || v.paused || keyOf(v) !== key || v.frame >= fr.id) continue;
    if (v.after && fr.from < v.after) continue; // capturada antes de su clic: se le hace otra

    v.seq++;
    v.frame = fr.id;
    v.ready = false;
    v.sentAt = now;
    v.lastAt = now;
    if (ws.remote) { // por internet: dentro de un mensaje normal, cifrado y firmado como todo lo remoto (lib/remote.js)
      ws.post({ type: 'screen_frame', seq: v.seq, w: fr.w, h: fr.h, screen: v.screen, data: fr.jpeg.toString('base64') });
      sent++;
      continue;
    }
    const head = Buffer.from(JSON.stringify({ t: 'screen', seq: v.seq, w: fr.w, h: fr.h, screen: v.screen, ms: fr.ms }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(head.length, 0);
    try { ws.send(Buffer.concat([len, head, fr.jpeg]), { binary: true }); sent++; } catch { /* se ha ido */ }
  }
}

function tick() {
  tickTimer = null;
  if (!helperReady || busy || !viewers.size) return;
  const now = Date.now();
  // Si un móvil no confirma en 5 s (se perdió la confirmación), se le da por listo para no dejarlo colgado
  for (const v of viewers.values()) if (!v.ready && now - v.sentAt > 5000) v.ready = true;
  // Quiénes pueden recibir ya: han confirmado la anterior, no están en pausa y les toca por sus imágenes/segundo
  const due = [...viewers.values()].filter((v) => v.ready && !v.paused);
  let wait = due.length ? Infinity : 1000, pick = null; // sin nadie listo: se mira al confirmar alguno (o en 1 s)
  for (const v of due) {
    const left = v.lastAt + 1000 / size(v).fps - now;
    if (left <= 0) {
      // ¿Hay una imagen reciente de lo mismo que aún no ha visto? Se le manda esa.
      const fr = recent.get(keyOf(v));
      // (nunca una de antes de su último clic o tecla: tiene que ver el resultado)
      if (fr && fr.id > (v.frame || 0) && fr.from >= (v.after || 0) && now - fr.at < 800 / size(v).fps) { deliver(keyOf(v), fr); continue; }
      if (!pick) pick = v;
    }
    wait = Math.min(wait, Math.max(0, left));
  }
  if (now < failAt) return schedule(failAt - now);
  if (!pick) {
    // Mientras un móvil confirma la anterior, se va capturando la siguiente: al llegar su confirmación ya está
    // lista (no se le manda hasta entonces, así que el control de flujo sigue igual).
    pick = [...viewers.values()].find((v) => !v.ready && !v.paused && now - v.sentAt < 5000
      && v.lastAt + 1000 / size(v).fps - now < 60 // le toca ya o casi
      && !((recent.get(keyOf(v)) || {}).id > (v.frame || 0))) || null;
    if (!pick) return schedule(Math.max(5, wait));
  }
  const k = keyOf(pick);
  busy = { key: k, at: now };
  const sz = size(pick);
  proc.stdin.write(`grab ${pick.screen} ${sz.w} ${sz.q}\n`);
}

function onFrame(data) {
  const b = busy;
  busy = null;
  if (!b) return schedule(0);
  grabs++;
  const fr = { id: ++frameId, w: data.readUInt32LE(0), h: data.readUInt32LE(4), jpeg: data.subarray(8), at: Date.now(), from: b.at };
  fr.ms = fr.at - b.at;
  recent.set(b.key, fr);
  deliver(b.key, fr);
  if (STATS && grabs % 25 === 0) console.log(`  [pantalla] capturas ${grabs}, imágenes enviadas ${sent}`);
  schedule(0);
}

function onError(text) {
  busy = null;
  failAt = Date.now() + 1500; // p. ej. el ordenador está bloqueado: se reintenta con calma
  console.log(`  ! No se puede capturar la pantalla ahora (${text.trim().slice(0, 80)}).`);
  for (const [ws] of viewers) send(ws, { type: 'screen_error', message: 'El ordenador no deja capturar la pantalla ahora mismo (¿está bloqueado?). Se reintenta solo.' });
  schedule(1500);
}

// ---------- Móviles que miran ----------
function send(ws, obj) {
  if (ws.remote) return ws.post(obj);
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}
function sendInfo(ws) {
  const v = viewers.get(ws);
  if (v) send(ws, { type: 'screen_info', screens, screen: v.screen, quality: v.quality });
}

const names = () => [...viewers.values()].map((v) => v.name + (v.remote ? ' (por internet)' : ''));
const changed = () => events.emit('change', names());

function add(ws, name, opts = {}) {
  const isNew = !viewers.has(ws);
  const v = viewers.get(ws) || { name, seq: 0, ready: true, sentAt: 0, slow: 0, fastRun: 0, lastAt: 0, paused: false };
  v.quality = QUALITY[opts.quality] ? opts.quality : v.quality || 'normal';
  v.screen = Number.isInteger(opts.screen) && opts.screen >= 0 ? opts.screen : v.screen || 0;
  v.remote = !!ws.remote;
  v.ready = true;
  viewers.set(ws, v);
  if (isNew) {
    console.log(`  👁 «${name}» empieza a ver la pantalla${v.remote ? ' por internet' : ''}.`);
    changed();
  }
  ensureHelper();
  if (screens.length) sendInfo(ws);
  schedule(0);
}

function update(ws, opts) {
  const v = viewers.get(ws);
  if (!v) return;
  if (QUALITY[opts.quality]) { v.quality = opts.quality; v.slow = 0; v.fastRun = 0; }
  if (Number.isInteger(opts.screen) && opts.screen >= 0) v.screen = Math.min(opts.screen, Math.max(0, screens.length - 1));
  if (typeof opts.paused === 'boolean') v.paused = opts.paused;
  v.ready = true;
  sendInfo(ws);
  schedule(0);
}

function ack(ws, seq) {
  const v = viewers.get(ws);
  if (!v || seq !== v.seq) return;
  const rtt = Date.now() - v.sentAt;
  v.ready = true;
  // La WiFi va lenta: más pequeño. Va bien un rato: se recupera. (Por internet el tamaño ya es fijo y pequeño.)
  if (v.remote) { schedule(0); return; }
  if (rtt > SLOW_MS && v.slow < 2) { v.slow++; v.fastRun = 0; }
  else if (rtt < FAST_MS && v.slow > 0 && ++v.fastRun > 20) { v.slow--; v.fastRun = 0; }
  schedule(0);
}

function remove(ws, why) {
  const v = viewers.get(ws);
  if (!v) return;
  viewers.delete(ws);
  console.log(`  👁 «${v.name}» deja de ver la pantalla${why ? ` (${why})` : ''}.`);
  events.emit('removed', ws, why); // si estaba controlando, se acaba también (lib/input.js)
  if (!viewers.size) { stopHelper(); recent.clear(); } // nadie mira: no se captura nada
  changed();
}

// «Cortar» desde el ordenador: todos dejan de ver
function cutAll(which = () => true) {
  for (const [ws, v] of [...viewers]) {
    if (!which(v)) continue;
    send(ws, { type: 'screen_stopped', reason: 'cut' });
    remove(ws, 'cortado desde el ordenador');
  }
}

function setAllowLocal(on) {
  settings.allowLocal = !!on;
  saveSettings();
  if (!on) cutAll((v) => !v.remote);
}
function setAllowRemote(on) {
  settings.allowRemote = !!on;
  saveSettings();
  if (!on) cutAll((v) => v.remote);
}

module.exports = {
  add, update, ack, remove, cutAll, setAllowLocal, setAllowRemote,
  get allowLocal() { return settings.allowLocal; },
  get allowRemote() { return settings.allowRemote; }, // apagado por defecto
  get watching() { return names(); },
  isViewer: (ws) => viewers.has(ws),
  screenOf: (ws) => (viewers.get(ws) || { screen: 0 }).screen,
  // Tras un clic o una tecla: la siguiente imagen para ese móvil, ya (y otra un poco después, con el resultado).
  // Por internet también, aunque le toque esperar a la «foto cada poco»; la segunda, más tarde (menús que se abren).
  nudge(ws) {
    const v = viewers.get(ws);
    if (!v) return;
    v.lastAt = 0;
    v.after = Date.now();
    schedule(0);
    clearTimeout(v.nudgeTimer);
    v.nudgeTimer = setTimeout(() => { if (viewers.get(ws) === v) { v.lastAt = 0; v.after = Date.now(); schedule(0); } }, v.remote ? 900 : 180);
  },
  get helperRunning() { return !!proc; },
  on: (e, fn) => events.on(e, fn),
};
