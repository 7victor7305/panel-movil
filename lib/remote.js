// Órdenes desde fuera de casa (segundo candado). Supabase solo hace de cartero: cada mensaje va
// - cifrado (AES-256-GCM) con una clave sacada de la del emparejamiento, para que nadie más lo lea, y
// - firmado (HMAC-SHA256) con la clave del emparejamiento, con su hora y un número que no se repite,
//   para que nadie pueda inventarse una orden ni reenviar una vieja.
// Solo un móvil emparejado con el QR conoce esa clave: sin ella, el ordenador no hace caso.
'use strict';
const crypto = require('crypto');
const pairing = require('./pairing');

const WINDOW_MS = 5 * 60 * 1000; // margen de hora entre el móvil y el ordenador
// Las órdenes de control (input_*) caducan mucho antes: un clic o una tecla que llega 4 minutos tarde (retenida
// por el camino) haría algo que ya no toca. El móvil ajusta su hora con la del ordenador al conectar (auth_ok.now).
const INPUT_WINDOW_MS = 30 * 1000;
const STARTED = Date.now();      // nada legítimo puede ser de antes de arrancar (no hay cola)
const seen = new Map();          // deviceId → Map(número → hora), para no aceptar nada dos veces

const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');
const encKey = (device) => Buffer.from(hmac(device.secret, `cifrar|${pairing.computerId}|${device.id}`), 'hex');
const signed = (dir, device, e) => `${dir}|${pairing.computerId}|${device.id}|${e.t}|${e.n}|${e.iv}|${e.c}`;

// Mensaje del ordenador para un móvil
function seal(device, obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(device), iv);
  const c = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
  const e = { to: device.id, t: Date.now(), n: pairing.random(12), iv: iv.toString('base64'), c };
  e.h = hmac(device.secret, signed('responder', device, e));
  return e;
}

// Mensaje de un móvil: { device, msg } si es bueno; { device, clock: true } si solo falla la hora; o null
function open(e) {
  if (!e || typeof e !== 'object') return null;
  const { d, t, n, iv, c, h } = e;
  if (typeof d !== 'string' || typeof n !== 'string' || typeof iv !== 'string' || typeof c !== 'string' || typeof h !== 'string') return null;
  if (!Number.isSafeInteger(t) || !/^[0-9a-f]{16,64}$/.test(n) || c.length > 400000) return null;
  const device = pairing.find(d);
  if (!device) return null; // no es de un móvil emparejado
  if (!pairing.safeEqual(h, hmac(device.secret, signed('pedir', device, e)))) return null;

  // Firma buena: ahora, que sea reciente y que no se haya usado ya
  const now = Date.now();
  if (Math.abs(now - t) > WINDOW_MS || t < STARTED - 2000) return { device, clock: true };
  let mine = seen.get(device.id);
  if (!mine) seen.set(device.id, (mine = new Map()));
  for (const [k, at] of mine) if (now - at > 2 * WINDOW_MS) mine.delete(k);
  if (mine.has(n)) return null;
  mine.set(n, now);

  try {
    const raw = Buffer.from(c, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(device), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const text = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString('utf8');
    const msg = JSON.parse(text);
    if (!msg || typeof msg.type !== 'string') return null;
    if (msg.type.startsWith('input_') && Math.abs(now - t) > INPUT_WINDOW_MS) return { device, stale: true };
    return { device, msg };
  } catch { return null; }
}

module.exports = { seal, open, WINDOW_MS, INPUT_WINDOW_MS };
