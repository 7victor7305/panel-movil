// Controlar el ordenador desde el móvil (sección «Pantalla» › «Controlar»), por la WiFi o desde fuera de casa.
// Para controlar hacen falta TRES cosas a la vez:
//   1. el interruptor «Permitir controlar este ordenador desde el móvil» (apagado de serie),
//   2. el permiso «Puede controlar» de ESE móvil (apagado de serie),
//   3. que ese móvil esté mirando la pantalla en ese momento (lib/screen.js).
// Desde fuera de casa (por internet), además:
//   4. el interruptor «Permitir controlar desde fuera de casa» (apagado de serie; solo se enciende con el 1, con
//      «Permitir ver la pantalla por internet» y con un PIN puesto),
//   5. el PIN de control en cada sesión (también por la WiFi si se pide en la ventana). El PIN nunca viaja:
//      el móvil firma un reto de un solo uso con una clave sacada del PIN (PBKDF2) y aquí solo se guarda esa
//      clave, con sal y cifrada con DPAPI. 5 fallos = ese móvil no puede controlar en 15 minutos.
//   Dura como mucho 30 minutos seguidos (luego, PIN otra vez) y se corta a los 3 minutos sin tocar el móvil.
// Se acaba al momento si falta cualquiera, y además: «Cortar» (ventana, cartel, bandeja), Ctrl+Alt+Fin, desvincular,
// 5 minutos sin tocar. Si alguien usa el ratón o el teclado del ordenador, se pausa 3 s.
// Todo lo que llega se valida (listas cerradas, coordenadas de 0 a 1, límite por segundo). En panel.log solo
// quién, desde dónde y cuánto rato: nunca lo que se escribe (ni el PIN, que aquí no llega).
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { APP_DIR, DATA_DIR } = require('./paths');
const pairing = require('./pairing');
const secret = require('./secret');

// (solo en pruebas, PANEL_INPUT_TEST + PANEL_INPUT_HELPER: un ayudante falso que apunta las órdenes sin pulsar nada)
const HELPER = (process.env.PANEL_INPUT_TEST && process.env.PANEL_INPUT_HELPER) || path.join(APP_DIR, 'lib', 'input-helper.ps1');
const FILE = path.join(DATA_DIR, 'control.json');
const IDLE_MS = Number(process.env.PANEL_INPUT_IDLE_MS) || 5.5 * 60 * 1000; // el móvil corta a los 5 min; esto es la red de seguridad
// Por internet: 3 min sin tocar (el móvil corta a los 3; esto es la red de seguridad) y 30 min seguidos como mucho
const REMOTE_IDLE_MS = Number(process.env.PANEL_INPUT_REMOTE_IDLE_MS) || 3.25 * 60 * 1000;
const REMOTE_MAX_MS = Number(process.env.PANEL_INPUT_REMOTE_MAX_MS) || 30 * 60 * 1000;
const PAUSE_MS = 3000;          // alguien usa el ordenador de verdad: pausa
const RATE = 60;                // mensajes por segundo como mucho por móvil (los movimientos ya llegan agrupados a ~30/s)
const RATE_REMOTE = 10;         // por internet no se mandan movimientos sueltos: con esto sobra (y cuida el cupo de Supabase)
// PIN: clave = PBKDF2-SHA256(PIN, sal, ITER) — lo mismo que calcula el móvil con WebCrypto (no tiene scrypt)
const PIN_ITER = 300000;
const PIN_TRIES = 5;
const PIN_LOCK_MS = Number(process.env.PANEL_PIN_LOCK_MS) || 15 * 60 * 1000;
const CHALLENGE_MS = 2 * 60 * 1000; // un reto vale 2 minutos y una sola vez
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
// control.json: allow, devices {id: true}, remote (fuera de casa), pinLocal (pedir PIN también por WiFi),
// pin {salt, iter, k: clave del PIN cifrada con DPAPI}, locks {id: {fails, until}}, lastRemote {name, at, ms}
let settings = { allow: false, devices: {}, remote: false, pinLocal: false, pin: null, locks: {}, lastRemote: null };
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* apagado */ }
if (!settings.devices || typeof settings.devices !== 'object') settings.devices = {};
if (!settings.locks || typeof settings.locks !== 'object') settings.locks = {};
if (!settings.pin || typeof settings.pin.k !== 'string') { settings.pin = null; settings.remote = false; settings.pinLocal = false; }
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(settings, null, 2)); } catch (err) { console.error('  ! No se pudo guardar control.json:', err.message); } };

let ctl = null;   // quien controla: { ws, name, deviceId, remote, since, lastAt, pausedUntil, tokens, refill, dropped }
let proc = null, buf = '', ready = false, locked = false;
let hooks = { screenOf: () => 0, nudge: () => {}, send: () => {}, remoteView: () => false }; // los pone server.js
let pinKey = null;           // la clave del PIN ya descifrada (solo en memoria)
const challenges = new Map(); // deviceId → { value, at } (retos de PIN pendientes, de un solo uso)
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

const fmt =(ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

const hhmm = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

// ---------- PIN de control ----------
// La clave del PIN se descifra (DPAPI) la primera vez que hace falta y se queda en memoria
async function getPinKey() {
  if (!settings.pin) return null;
  if (!pinKey) pinKey = Buffer.from(await secret.unprotect(settings.pin.k), 'hex');
  return pinKey;
}
const pinNeeded = (ws) => !!ws.remote || (settings.pinLocal && !!settings.pin);
const lockOf = (id) => { const l = settings.locks[id]; return l && l.until > Date.now() ? l : null; };
function newChallenge(id) {
  const value = crypto.randomBytes(16).toString('hex');
  challenges.set(id, { value, at: Date.now() });
  return { challenge: value, salt: settings.pin.salt, iter: settings.pin.iter };
}
// Lo que tiene que mandar el móvil: HMAC(clave del PIN, «pin|ordenador|móvil|reto»)
const pinProof = (key, id, challenge) => crypto.createHmac('sha256', key).update(`pin|${pairing.computerId}|${id}|${challenge}`).digest('hex');

// ¿Es buena la prueba del PIN? → { ok } o { ok: false, message, pin? (otro reto para volver a intentarlo) }
async function checkPin(who, proof) {
  const id = who.deviceId;
  const ch = challenges.get(id);
  challenges.delete(id); // un reto, una sola vez
  if (!ch || Date.now() - ch.at > CHALLENGE_MS || typeof proof.challenge !== 'string' || proof.challenge !== ch.value) {
    return { ok: false, message: 'Ha pasado demasiado tiempo. Vuelve a poner el PIN.', pin: newChallenge(id) };
  }
  let key;
  try { key = await getPinKey(); } catch { return { ok: false, message: 'El ordenador no puede leer su PIN. Ponlo otra vez en la ventana del ordenador.' }; }
  if (typeof proof.proof === 'string' && pairing.safeEqual(proof.proof, pinProof(key, id, ch.value))) {
    if (settings.locks[id]) { delete settings.locks[id]; save(); }
    return { ok: true };
  }
  const l = settings.locks[id] = { fails: ((settings.locks[id] || {}).fails || 0) + 1, until: 0 };
  if (l.fails >= PIN_TRIES) {
    l.until = Date.now() + PIN_LOCK_MS;
    l.fails = 0;
    save();
    console.log(`  🔒 PIN de control mal ${PIN_TRIES} veces desde «${who.name}»: no podrá controlar hasta las ${hhmm(l.until)}.`);
    events.emit('change', ctl ? ctl.name : null);
    return { ok: false, message: `PIN incorrecto ${PIN_TRIES} veces. Este móvil no puede controlar hasta las ${hhmm(l.until)}.` };
  }
  save();
  console.log(`  ✖ PIN de control incorrecto desde «${who.name}» (${l.fails} de ${PIN_TRIES}).`);
  const left = PIN_TRIES - l.fails;
  return { ok: false, message: `PIN incorrecto. ${left === 1 ? 'Queda 1 intento' : `Quedan ${left} intentos`}.`, pin: newChallenge(id) };
}

// ---------- Empezar y acabar ----------
// who: { name, deviceId }; ws: la conexión del móvil (que ya está mirando la pantalla: lo comprueba server.js)
// proof: { challenge, proof } si trae la prueba del PIN. Devuelve { ok, message?, pin? } (pin: hay que pedirlo).
async function start(ws, who, proof) {
  if (!settings.allow) return { ok: false, message: 'En el ordenador está apagado «Permitir controlar este ordenador desde el móvil» (pestaña «Móviles»).' };
  if (ws.remote && (!settings.remote || !hooks.remoteView())) return { ok: false, message: 'En el ordenador está apagado «Permitir controlar desde fuera de casa» (pestaña «Móviles»).' };
  if (!settings.devices[who.deviceId]) return { ok: false, message: `En el ordenador, pestaña «Móviles», activa «Puede controlar» para «${who.name}».` };
  if (ctl && ctl.ws !== ws) return { ok: false, message: `Ya lo está controlando «${ctl.name}». Solo puede uno a la vez.` };
  if (ctl) return { ok: true };
  const lock = lockOf(who.deviceId);
  if (lock) return { ok: false, message: `Demasiados PIN incorrectos: este móvil no puede controlar hasta las ${hhmm(lock.until)}.` };
  if (pinNeeded(ws)) {
    if (!settings.pin) return { ok: false, message: 'Falta poner el PIN de control en el ordenador.' };
    if (!proof || !proof.proof) return { ok: false, pin: newChallenge(who.deviceId) };
    const r = await checkPin(who, proof);
    if (!r.ok) return r;
    if (ctl) return { ok: false, message: `Ya lo está controlando «${ctl.name}». Solo puede uno a la vez.` }; // mientras se comprobaba
    if (!settings.allow || (ws.remote && !settings.remote) || !settings.devices[who.deviceId]) return { ok: false, message: 'En el ordenador se ha quitado el permiso.' };
  }
  const remote = !!ws.remote;
  ctl = { ws, name: who.name, deviceId: who.deviceId, remote, since: Date.now(), lastAt: Date.now(), pausedUntil: 0, tokens: remote ? RATE_REMOTE : RATE, refill: Date.now(), dropped: 0 };
  ensureHelper();
  if (ready) tell('frame ' + Buffer.from(who.name, 'utf8').toString('base64'));
  const idle = remote ? REMOTE_IDLE_MS : IDLE_MS;
  ctl.idleTimer = setInterval(() => {
    if (!ctl || Date.now() - ctl.lastAt <= idle) return;
    stop(ctl.ws, remote ? '3 minutos sin tocar' : '5 minutos sin tocar', `Se ha dejado de controlar tras ${remote ? 3 : 5} minutos sin tocar.`);
  }, Math.min(5000, idle / 4));
  if (remote) ctl.maxTimer = setTimeout(() => stop(ws, '30 minutos seguidos por internet', 'Han pasado 30 minutos controlando por internet. Para seguir, vuelve a pulsar «Controlar» y pon el PIN.'), REMOTE_MAX_MS);
  console.log(`  🖱 «${who.name}» empieza a controlar el ordenador (${remote ? 'POR INTERNET, desde fuera de casa' : 'por la WiFi'}).`);
  events.emit('change', who.name);
  if (locked) setTimeout(() => { if (ctl) note(ctl, 'locked', 'El ordenador está bloqueado (o pide permiso de administrador). Desde el móvil no se puede: hazlo allí.'); }, 50);
  return { ok: true };
}

// why: para el registro; message: lo que se le dice al móvil (si sigue ahí)
// quiet: lo ha dejado el propio móvil, que ya lo sabe (por internet, la respuesta llegaría tarde y podría
// anular un «Controlar» pulsado justo después)
function stop(ws, why, message, cut, quiet) {
  if (!ctl || (ws && ctl.ws !== ws)) return false;
  const c = ctl;
  ctl = null;
  clearInterval(c.idleTimer);
  clearTimeout(c.maxTimer);
  clearTimeout(c.resumeTimer);
  const ms = Date.now() - c.since;
  console.log(`  🖱 «${c.name}» deja de controlar${c.remote ? ' por internet' : ''} (${why}) — ${fmt(ms)}.${c.dropped ? ` (${c.dropped} órdenes rechazadas)` : ''}`);
  if (c.remote) { settings.lastRemote = { name: c.name, at: c.since, ms }; save(); }
  if (!quiet) hooks.send(c.ws, { type: 'input_state', active: false, reason: cut ? 'cut' : 'stop', message: message || '' });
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
  const rate = ctl.remote ? RATE_REMOTE : RATE;
  ctl.tokens = Math.min(rate, ctl.tokens + ((now - ctl.refill) / 1000) * rate);
  ctl.refill = now;
  if (ctl.tokens < 1) { ctl.dropped++; stats.dropped++; return; }
  ctl.tokens--;
  if (msg && msg.type === 'input_alive') { ctl.lastAt = now; return; } // «sigo aquí» (se toca el móvil sin mandar nada)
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
  if (!on) settings.remote = false; // sin el permiso general, tampoco desde fuera (al volver a encenderlo, hay que encender ese otra vez)
  save();
  if (!on && ctl) stop(ctl.ws, 'se ha apagado el permiso en el ordenador', 'En el ordenador se ha apagado «Permitir controlar».', true);
}
// «Permitir controlar desde fuera de casa»: solo con «Permitir controlar», «Permitir ver la pantalla por internet» y PIN
function setRemote(on) {
  if (on) {
    if (!settings.allow) return 'Primero enciende «Permitir controlar este ordenador desde el móvil».';
    if (!hooks.remoteView()) return 'Primero enciende «Permitir ver la pantalla por internet».';
    if (!settings.pin) return 'Primero pon un PIN de control.';
  }
  settings.remote = !!on;
  save();
  console.log(on ? '  ● Controlar desde fuera de casa: encendido.' : '  ○ Controlar desde fuera de casa: apagado.');
  if (!on && ctl && ctl.remote) stop(ctl.ws, 'se ha apagado el permiso de fuera de casa', 'En el ordenador se ha apagado «Permitir controlar desde fuera de casa».', true);
  return null;
}
// Si se apaga «ver por internet», se apaga también controlar desde fuera
function remoteViewOff() { if (settings.remote) setRemote(false); }

// PIN de 6 cifras (desde la ventana del ordenador). null = quitarlo. Devuelve un error o null.
const WEAK = /^(\d)\1{5}$|^(012345|123456|234567|345678|456789|987654|876543|765432|654321|543210)$/;
async function setPin(pin) {
  if (pin === null) {
    settings.pin = null;
    pinKey = null;
    settings.pinLocal = false;
    challenges.clear();
    save();
    console.log('  ○ PIN de control quitado (y con él, controlar desde fuera de casa).');
    if (settings.remote) setRemote(false);
    return null;
  }
  pin = String(pin || '');
  if (!/^\d{6}$/.test(pin)) return 'El PIN tiene que ser de 6 cifras.';
  if (WEAK.test(pin)) return 'Ese PIN es demasiado fácil de adivinar. Elige otro.';
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await new Promise((res, rej) => crypto.pbkdf2(pin, Buffer.from(salt, 'hex'), PIN_ITER, 32, 'sha256', (e, k) => (e ? rej(e) : res(k))));
  let k;
  try { k = await secret.protect(key.toString('hex')); } catch { return 'No se ha podido guardar el PIN. Inténtalo otra vez.'; }
  settings.pin = { salt, iter: PIN_ITER, k };
  pinKey = key;
  challenges.clear();
  settings.locks = {}; // PIN nuevo: se olvidan los fallos con el anterior
  save();
  console.log('  ● PIN de control cambiado.');
  return null;
}
function setPinLocal(on) { settings.pinLocal = !!on && !!settings.pin; save(); }
function unlock(id) { if (settings.locks[id]) { delete settings.locks[id]; save(); console.log('  🔓 Desbloqueado el control de un móvil desde la ventana del ordenador.'); } }
function setDevice(id, on) {
  if (on) settings.devices[id] = true; else delete settings.devices[id];
  save();
  if (!on && ctl && ctl.deviceId === id) stop(ctl.ws, 'se le ha quitado el permiso', 'En el ordenador se ha quitado el permiso de controlar a este móvil.', true);
}
function forgetDevice(id) { // desvinculado: pierde el permiso para siempre
  challenges.delete(id);
  if (settings.devices[id] || settings.locks[id]) { delete settings.devices[id]; delete settings.locks[id]; save(); }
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
  start, stop, handle, setAllow, setDevice, forgetDevice, lineFor, setRemote, remoteViewOff, setPin, setPinLocal, unlock,
  attach(h) { hooks = { ...hooks, ...h }; },
  stopAll(why, message) { if (ctl) stop(ctl.ws, why, message, true); },
  isController: (ws) => !!ctl && ctl.ws === ws,
  canControl: (id) => !!settings.devices[id],
  get allow() { return settings.allow; },
  get remote() { return settings.remote; },
  get hasPin() { return !!settings.pin; },
  get pinLocal() { return settings.pinLocal; },
  get lastRemote() { return settings.lastRemote; },
  // Móviles bloqueados por PIN mal: [{ id, until }]
  get locks() { return Object.entries(settings.locks).filter(([, l]) => l.until > Date.now()).map(([id, l]) => ({ id, until: l.until })); },
  get controlling() { return ctl ? ctl.name : null; },
  get controllingRemote() { return !!ctl && ctl.remote; },
  get helperRunning() { return !!proc; },
  get stats() { return stats; },
  testAsk: ask,
  testTell: (line) => { if (process.env.PANEL_INPUT_TEST) tell(line); },
  on: (e, fn) => events.on(e, fn),
};
