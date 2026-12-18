// Controlar el ordenador desde el móvil (sección «Pantalla» › «Controlar»). Solo por la WiFi (por internet: Fase 3).
// Para controlar hacen falta TRES cosas a la vez:
//   1. el interruptor «Permitir controlar este ordenador desde el móvil» (apagado de serie),
//   2. el permiso «Puede controlar» de ESE móvil (apagado de serie),
//   3. que ese móvil esté mirando la pantalla en ese momento (lib/screen.js).
// Se acaba al momento si falta cualquiera, y además: «Cortar» (ventana, cartel, bandeja), Ctrl+Alt+Fin, desvincular,
// 5 minutos sin tocar. Si alguien usa el ratón o el teclado del ordenador, se pausa 3 s.
// Todo lo que llega se valida (listas cerradas, coordenadas de 0 a 1, límite por segundo). En panel.log solo
// quién, desde dónde y cuánto rato: nunca lo que se escribe.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { APP_DIR, DATA_DIR } = require('./paths');

const HELPER = path.join(APP_DIR, 'lib', 'input-helper.ps1');
const FILE = path.join(DATA_DIR, 'control.json');
const IDLE_MS = Number(process.env.PANEL_INPUT_IDLE_MS) || 5.5 * 60 * 1000; // el móvil corta a los 5 min; esto es la red de seguridad
const PAUSE_MS = 3000;          // alguien usa el ordenador de verdad: pausa
const RATE = 60;                // mensajes por segundo como mucho por móvil (los movimientos ya llegan agrupados a ~30/s)
const MOUSE_ACTS = ['move', 'down', 'up', 'click', 'dbl'];
const BUTTONS = { left: 'l', right: 'r', middle: 'm' };
const WHEEL_MAX = 2400;         // 20 «clics» de rueda por mensaje como mucho
const TEXT_MAX = 500;           // letras por mensaje como mucho
// Teclas especiales que se pueden pulsar (lista cerrada) → código de tecla de Windows
const KEYS = {
  esc: 0x1b, tab: 0x09, enter: 0x0d, backspace: 0x08, delete: 0x2e, insert: 0x2d, space: 0x20,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  printscreen: 0x2c, win: 0x5b,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0x70 + i])),
};
// Letras y números solo con Ctrl, Alt o Windows (atajos como Ctrl+C); lo demás se escribe como texto
const COMBO = Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz'].map((c) => [c, c.toUpperCase().charCodeAt(0)]).concat([...'0123456789'].map((c) => [c, c.charCodeAt(0)])));
const MODS = { ctrl: 1, alt: 2, shift: 4, win: 8 };
// Nunca: Windows+L (bloquearía el ordenador y te dejaría fuera) ni Ctrl+Alt+Supr (Windows no deja simularlo)
const forbidden = (key, m) => (key === 'l' && m & 8) || (key === 'delete' && (m & 3) === 3);

const events = new EventEmitter();
let settings = { allow: false, devices: {} };
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* apagado */ }
if (!settings.devices || typeof settings.devices !== 'object') settings.devices = {};
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(settings, null, 2)); } catch (err) { console.error('  ! No se pudo guardar control.json:', err.message); } };

let ctl = null;   // quien controla: { ws, name, deviceId, since, lastAt, pausedUntil, tokens, refill, dropped, screen }
let proc = null, buf = '', ready = false, locked = false;
let hooks = { screenOf: () => 0, nudge: () => {}, send: () => {} }; // los pone server.js
let stats = { sent: 0, dropped: 0 };

// ---------- Ayudante ----------
function ensureHelper() {
  if (proc) return;
  ready = false;
  buf = '';
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', HELPER],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  proc = p;
  p.stdin.on('error', () => {});
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    if (proc !== p) return;
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { onHelper(JSON.parse(line)); } catch { /* línea rara */ } }
    }
  });
  const gone = () => {
    if (proc !== p) return;
    proc = null;
    ready = false;
    if (ctl) stop(ctl.ws, 'el ayudante del ordenador se ha cerrado', 'Se ha cortado el control en el ordenador. Vuelve a pulsar «Controlar».');
  };
  p.on('error', gone);
  p.on('exit', gone);
}
function tell(line) { try { if (proc) proc.stdin.write(line + '\n'); } catch { /* cerrado */ } }
function stopHelper() {
  if (!proc) return;
  const p = proc;
  proc = null;
  ready = false;
  try { p.stdin.write('frame-off\nquit\n'); } catch { /* ya cerrado */ }
  setTimeout(() => { try { p.kill(); } catch { /* ya cerrado */ } }, 1000);
}

const waiters = []; // respuestas a «pos» / «map» (solo pruebas)
function onHelper(m) {
  if (m.t === 'ready') {
    ready = true;
    if (!m.hotkey) console.log('  ! No se ha podido reservar el atajo Ctrl+Alt+Fin (lo usa otro programa). Sigue habiendo «Cortar».');
    if (ctl) tell('frame ' + Buffer.from(ctl.name, 'utf8').toString('base64'));
  } else if (m.t === 'hotkey') {
    console.log('  ✋ Ctrl+Alt+Fin en el ordenador: se corta el control y la vista de todos los móviles.');
    events.emit('cut-all');
  } else if (m.t === 'cut') {
    if (ctl) stop(ctl.ws, 'cortado desde el cartel del ordenador', 'Se ha cortado desde el ordenador.', true);
  } else if (m.t === 'local') {
    if (!ctl) return;
    const was = Date.now() < ctl.pausedUntil;
    ctl.pausedUntil = Date.now() + PAUSE_MS;
    if (!was) note(ctl, 'local', 'Alguien está usando el ordenador: el control se pausa unos segundos.');
    clearTimeout(ctl.resumeTimer);
    ctl.resumeTimer = setTimeout(() => { if (ctl && Date.now() >= ctl.pausedUntil) note(ctl, 'resume', ''); }, PAUSE_MS + 50);
  } else if (m.t === 'locked') {
    locked = !!m.on;
    if (ctl) note(ctl, locked ? 'locked' : 'resume', locked ? 'El ordenador está bloqueado (o pide permiso de administrador). Desde el móvil no se puede: hazlo allí.' : '');
  } else if (m.t === 'elevated') {
    if (ctl) note(ctl, 'elevated', 'Esa ventana es «de administrador»: Windows no deja controlarla desde el móvil.');
  } else if (m.t === 'pos' || m.t === 'map') {
    const w = waiters.shift();
    if (w) w(m);
  }
}
function note(c, kind, message) { hooks.send(c.ws, { type: 'input_note', kind, message }); }

// ---------- Empezar y acabar ----------
const fmt = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

// who: { name, deviceId }; ws: la conexión del móvil (que ya está mirando la pantalla: lo comprueba server.js)
function start(ws, who) {
  if (ws.remote) return { ok: false, message: 'Controlar por internet llegará más adelante. Por ahora, solo con la WiFi de casa.' };
  if (!settings.allow) return { ok: false, message: 'En el ordenador está apagado «Permitir controlar este ordenador desde el móvil» (pestaña «Móviles»).' };
  if (!settings.devices[who.deviceId]) return { ok: false, message: `En el ordenador, pestaña «Móviles», activa «Puede controlar» para «${who.name}».` };
  if (ctl && ctl.ws !== ws) return { ok: false, message: `Ya lo está controlando «${ctl.name}». Solo puede uno a la vez.` };
  if (ctl) return { ok: true };
  ctl = { ws, name: who.name, deviceId: who.deviceId, since: Date.now(), lastAt: Date.now(), pausedUntil: 0, tokens: RATE, refill: Date.now(), dropped: 0 };
  ensureHelper();
  if (ready) tell('frame ' + Buffer.from(who.name, 'utf8').toString('base64'));
  ctl.idleTimer = setInterval(() => { if (ctl && Date.now() - ctl.lastAt > IDLE_MS) stop(ctl.ws, '5 minutos sin tocar', 'Se ha dejado de controlar tras 5 minutos sin tocar.'); }, 5000);
  console.log(`  🖱 «${who.name}» empieza a controlar el ordenador (por la WiFi).`);
  events.emit('change', who.name);
  if (locked) setTimeout(() => { if (ctl) note(ctl, 'locked', 'El ordenador está bloqueado (o pide permiso de administrador). Desde el móvil no se puede: hazlo allí.'); }, 50);
  return { ok: true };
}

// why: para el registro; message: lo que se le dice al móvil (si sigue ahí)
function stop(ws, why, message, cut) {
  if (!ctl || (ws && ctl.ws !== ws)) return false;
  const c = ctl;
  ctl = null;
  clearInterval(c.idleTimer);
  clearTimeout(c.resumeTimer);
  console.log(`  🖱 «${c.name}» deja de controlar (${why}) — ${fmt(Date.now() - c.since)}.${c.dropped ? ` (${c.dropped} órdenes rechazadas)` : ''}`);
  hooks.send(c.ws, { type: 'input_state', active: false, reason: cut ? 'cut' : 'stop', message: message || '' });
  stopHelper();
  events.emit('change', null);
  return true;
}

// ---------- Órdenes ----------
const num01 = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const int = (v, max) => Number.isInteger(v) && Math.abs(v) <= max;
const f = (v) => v.toFixed(5);

// Valida una orden. Devuelve la línea para el ayudante, o null si no vale (se descarta sin más).
function lineFor(msg, screen) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.type === 'input_mouse') {
    if (!MOUSE_ACTS.includes(msg.a) || !num01(msg.x) || !num01(msg.y)) return null;
    const b = msg.b === undefined ? 'l' : BUTTONS[msg.b];
    if (!b) return null;
    return `${msg.a} ${screen} ${f(msg.x)} ${f(msg.y)} ${b}`;
  }
  if (msg.type === 'input_wheel') {
    const dy = msg.dy === undefined ? 0 : msg.dy, dx = msg.dx === undefined ? 0 : msg.dx;
    if (!num01(msg.x) || !num01(msg.y) || !int(dy, WHEEL_MAX) || !int(dx, WHEEL_MAX) || (!dy && !dx)) return null;
    if (msg.ctrl !== undefined && typeof msg.ctrl !== 'boolean') return null;
    return `wheel ${screen} ${f(msg.x)} ${f(msg.y)} ${dy} ${dx} ${msg.ctrl ? 1 : 0}`;
  }
  if (msg.type === 'input_key') {
    const mods = msg.mods === undefined ? [] : msg.mods;
    if (!Array.isArray(mods) || mods.length > 4 || new Set(mods).size !== mods.length || !mods.every((m) => Object.hasOwn(MODS, m))) return null;
    const m = mods.reduce((t, k) => t | MODS[k], 0);
    const n = msg.n === undefined ? 1 : msg.n;
    if (!Number.isInteger(n) || n < 1 || n > 50) return null;
    let vk;
    if (typeof msg.key !== 'string') return null;
    if (Object.hasOwn(KEYS, msg.key)) vk = KEYS[msg.key];
    else if (Object.hasOwn(COMBO, msg.key) && m & (1 | 2 | 8)) vk = COMBO[msg.key];
    else return null;
    if (forbidden(msg.key, m)) return null;
    return `key ${vk.toString(16)} ${m} ${n}`;
  }
  if (msg.type === 'input_text') {
    if (typeof msg.text !== 'string' || !msg.text || msg.text.length > TEXT_MAX) return null;
    // Sin caracteres de control (salvo salto de línea y tabulador)
    const text = msg.text.replace(/\r\n?/g, '\n');
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return null;
    return `text ${Buffer.from(text, 'utf8').toString('base64')}`;
  }
  return null;
}

function handle(ws, msg) {
  if (!ctl || ctl.ws !== ws) return; // no está controlando: se ignora (no se contesta nada)
  const now = Date.now();
  // Límite por segundo (cubo de fichas): lo que pase de ahí se tira
  ctl.tokens = Math.min(RATE, ctl.tokens + ((now - ctl.refill) / 1000) * RATE);
  ctl.refill = now;
  if (ctl.tokens < 1) { ctl.dropped++; stats.dropped++; return; }
  ctl.tokens--;
  const line = lineFor(msg, hooks.screenOf(ws));
  if (!line) { ctl.dropped++; stats.dropped++; return; }
  ctl.lastAt = now;
  if (now < ctl.pausedUntil || locked || !ready) return; // alguien usa el ordenador, bloqueado o aún arrancando
  tell(line);
  stats.sent++;
  if (!line.startsWith('move')) hooks.nudge(ws); // que se vea el resultado sin esperar a la siguiente imagen
}

// ---------- Permisos (ventana del ordenador) ----------
function setAllow(on) {
  settings.allow = !!on;
  save();
  if (!on && ctl) stop(ctl.ws, 'se ha apagado el permiso en el ordenador', 'En el ordenador se ha apagado «Permitir controlar».', true);
}
function setDevice(id, on) {
  if (on) settings.devices[id] = true; else delete settings.devices[id];
  save();
  if (!on && ctl && ctl.deviceId === id) stop(ctl.ws, 'se le ha quitado el permiso', 'En el ordenador se ha quitado el permiso de controlar a este móvil.', true);
}
function forgetDevice(id) { // desvinculado: pierde el permiso para siempre
  if (settings.devices[id]) { delete settings.devices[id]; save(); }
  if (ctl && ctl.deviceId === id) stop(ctl.ws, 'desvinculado');
}

// Solo para pruebas: dónde está el puntero / qué píxel sale de un punto
function ask(line) {
  return new Promise((resolve) => {
    if (!proc) return resolve(null);
    const w = (m) => { clearTimeout(t); resolve(m); };
    const t = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(null); }, 3000);
    waiters.push(w);
    tell(line);
  });
}

module.exports = {
  start, stop, handle, setAllow, setDevice, forgetDevice, lineFor,
  attach(h) { hooks = { ...hooks, ...h }; },
  stopAll(why, message) { if (ctl) stop(ctl.ws, why, message, true); },
  isController: (ws) => !!ctl && ctl.ws === ws,
  canControl: (id) => !!settings.devices[id],
  get allow() { return settings.allow; },
  get controlling() { return ctl ? ctl.name : null; },
  get helperRunning() { return !!proc; },
  get stats() { return stats; },
  testAsk: ask,
  testTell: (line) => { if (process.env.PANEL_INPUT_TEST) tell(line); },
  on: (e, fn) => events.on(e, fn),
};
