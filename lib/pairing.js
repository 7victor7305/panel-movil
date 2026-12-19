// Emparejamiento con "Vincular móvil" (QR o enlace).
// - El QR y el enlace llevan el mismo código aleatorio de UN SOLO USO, que caduca a los 15 minutos
//   (da tiempo a mandarse el enlace y a instalar la app).
// - Al usarlo, el móvil recibe su propia clave secreta, que ya no vuelve a viajar:
//   después, móvil y ordenador se demuestran mutuamente que la conocen.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./paths');

const FILE = path.join(DATA_DIR, 'config.json');
const CODE_MS = Number(process.env.CODE_MS) || 15 * 60 * 1000;
const MAX_DEVICES = 20;

const random = (n) => crypto.randomBytes(n).toString('hex');
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

let data;
try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { data = null; }
if (!data || typeof data.computerId !== 'string') {
  // Primera vez (o venimos de la versión con PIN: el PIN y sus sesiones se descartan)
  data = { computerId: random(8), devices: [], lastIp: null };
  save();
}
if (!Array.isArray(data.devices)) data.devices = [];

function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
}

// ---------- Código del QR ----------
let code = null; // { value, expiresAt }
function newCode() {
  code = { value: random(16), expiresAt: Date.now() + CODE_MS };
  return code;
}
function activeCode() {
  if (code && code.expiresAt <= Date.now()) code = null;
  return code;
}
function cancelCode() { code = null; }

const find = (id) => data.devices.find((d) => d.id === id);

function cleanName(name) {
  return String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || 'Móvil';
}

// Devuelve el móvil nuevo, o null si el código no vale. El código se gasta al primer acierto.
// Desde la 1.0 el código del QR NUNCA viaja por la WiFi: el móvil demuestra que lo tiene
// (proof = HMAC(código, "pair|<ordenador>|<nonce>")) y la clave nueva se le manda cifrada con él (boxFor).
// Así, quien escuche la WiFi al emparejar no se entera ni del código ni de la clave.
function pair(proof, deviceName, replaces, nonce) {
  const c = activeCode();
  if (!c || typeof proof !== 'string' || !safeEqual(proof, hmac(c.value, `pair|${data.computerId}|${nonce}`))) return null;
  code = null;
  // Si este móvil ya estaba emparejado y lo demuestra, se sustituye en vez de duplicarse
  if (replaces) {
    const old = find(replaces.deviceId);
    if (old && safeEqual(String(replaces.proof), hmac(old.secret, `replace|${nonce}`))) {
      data.devices = data.devices.filter((d) => d !== old);
    }
  }
  const device = { id: random(8), secret: random(32), name: cleanName(deviceName), created: Date.now(), lastSeen: Date.now() };
  data.devices.push(device);
  if (data.devices.length > MAX_DEVICES) data.devices.shift();
  save();
  // La clave (32 bytes) va mezclada (XOR) con HMAC(código, …): solo quien tiene el QR la puede sacar
  const pad = Buffer.from(hmac(c.value, `clave|${data.computerId}|${nonce}|${device.id}`), 'hex');
  const box = Buffer.from(device.secret, 'hex').map((b, i) => b ^ pad[i]).toString('hex');
  return { ...device, box };
}

// Clave de la sesión por la WiFi (una por conexión): firma cada orden del móvil (ver server.js)
const sessionKey = (device, nonce, cnonce) => hmac(device.secret, `sesion|${data.computerId}|${device.id}|${nonce}|${cnonce}`);
const hmacHex = hmac;

// Prueba mutua al reconectar
const proofFor = (device, who, nonce, cnonce) => hmac(device.secret, `${who}|${data.computerId}|${nonce}|${cnonce}`);

function seen(id) {
  const d = find(id);
  if (d) { d.lastSeen = Date.now(); save(); }
}
function remove(id) {
  const before = data.devices.length;
  data.devices = data.devices.filter((d) => d.id !== id);
  if (data.devices.length !== before) save();
}

// Apunta la dirección actual. Devuelve la anterior si ha cambiado.
function noteIp(ip) {
  if (!ip || ip === data.lastIp) return null;
  const old = data.lastIp;
  data.lastIp = ip;
  save();
  return old;
}

module.exports = {
  get computerId() { return data.computerId; },
  get devices() { return data.devices.map(({ secret, ...rest }) => rest); },
  find, pair, remove, seen, noteIp, proofFor, sessionKey, hmac: hmacHex, safeEqual, newCode, activeCode, cancelCode, random,
};
