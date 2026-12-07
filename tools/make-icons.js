// Genera los iconos de la app (PNG) sin dependencias externas.
const zlib = require('zlib'), fs = require('fs'), path = require('path');
function crc(buf) { let c, crc = ~0; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size), cx = size / 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + .5 - cx, y + .5 - cx) / size;
      let rgb = [10, 16, 48];
      if (d < .22) rgb = [255, 92, 77];                        // punto central
      else if (d > .32 && d < .38) rgb = [243, 245, 255];       // anillo
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of [192, 512]) fs.writeFileSync(path.join(__dirname, '..', 'public', `icon-${s}.png`), png(s));

// ---------- icon.ico para Windows (programa, instalador y bandeja) ----------
// Mismo dibujo, en un cuadrado redondeado y suavizado para que se vea bien también a 16 px.
function sample(u, v) { // u, v entre 0 y 1; devuelve [r, g, b, a]
  const r = 0.2, q = (t) => Math.max(0, Math.abs(t - 0.5) - (0.5 - r));
  if (Math.hypot(q(u), q(v)) > r) return [0, 0, 0, 0];
  const d = Math.hypot(u - 0.5, v - 0.5);
  if (d < 0.22) return [255, 92, 77, 255];
  if (d > 0.32 && d < 0.38) return [243, 245, 255, 255];
  return [10, 16, 48, 255];
}
function rgba(size) { // filas de arriba abajo, 4x4 muestras por píxel
  const out = Buffer.alloc(size * size * 4), N = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const acc = [0, 0, 0, 0];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const c = sample((x + (i + 0.5) / N) / size, (y + (j + 0.5) / N) / size);
      acc[0] += c[0] * c[3]; acc[1] += c[1] * c[3]; acc[2] += c[2] * c[3]; acc[3] += c[3];
    }
    const o = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) out[o + k] = acc[3] ? Math.round(acc[k] / acc[3]) : 0;
    out[o + 3] = Math.round(acc[3] / (N * N));
  }
  return out;
}
function pngFromRgba(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function dib(size, px) { // formato clásico (BMP de 32 bits) para los tamaños pequeños: lo entiende todo Windows
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0); head.writeInt32LE(size, 4); head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14);
  const body = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const s = (y * size + x) * 4, d = ((size - 1 - y) * size + x) * 4;
    body[d] = px[s + 2]; body[d + 1] = px[s + 1]; body[d + 2] = px[s]; body[d + 3] = px[s + 3];
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size); // todo a 0: manda el canal alfa
  return Buffer.concat([head, body, mask]);
}
const sizes = [16, 24, 32, 48, 64, 256];
const images = sizes.map((s) => (s >= 256 ? pngFromRgba(s, rgba(s)) : dib(s, rgba(s))));
const dir = Buffer.alloc(6 + 16 * sizes.length);
dir.writeUInt16LE(1, 2); dir.writeUInt16LE(sizes.length, 4);
let offset = dir.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  dir[e] = s >= 256 ? 0 : s; dir[e + 1] = s >= 256 ? 0 : s;
  dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6);
  dir.writeUInt32LE(images[i].length, e + 8); dir.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
fs.writeFileSync(path.join(__dirname, '..', 'icon.ico'), Buffer.concat([dir, ...images]));

// ---------- Iconos de la app de Android (android/app/src/main/res) ----------
// Icono adaptable: fondo azul noche (color) + dibujo centrado con margen, que Android recorta a su forma.
const res = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
function drawn(size, shape) { // shape: 'square' (cuadrado redondeado), 'round' (círculo) o 'fore' (solo el dibujo, transparente)
  const k = shape === 'fore' ? 72 / 108 : 1; // en el adaptable, el dibujo debe caber en la zona segura
  return pngFromRgba(size, (() => {
    const out = Buffer.alloc(size * size * 4), N = 4;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0, 0];
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const u = (x + (i + 0.5) / N) / size, v = (y + (j + 0.5) / N) / size;
        let c;
        if (shape === 'square') c = sample(u, v);
        else {
          const d = Math.hypot(u - 0.5, v - 0.5) / k;
          if (shape === 'round' && Math.hypot(u - 0.5, v - 0.5) > 0.5) c = [0, 0, 0, 0];
          else if (d < 0.22) c = [255, 92, 77, 255];
          else if (d > 0.32 && d < 0.38) c = [243, 245, 255, 255];
          else c = shape === 'fore' ? [0, 0, 0, 0] : [10, 16, 48, 255];
        }
        acc[0] += c[0] * c[3]; acc[1] += c[1] * c[3]; acc[2] += c[2] * c[3]; acc[3] += c[3];
      }
      const o = (y * size + x) * 4;
      for (let q = 0; q < 3; q++) out[o + q] = acc[3] ? Math.round(acc[q] / acc[3]) : 0;
      out[o + 3] = Math.round(acc[3] / (N * N));
    }
    return out;
  })());
}
if (fs.existsSync(res)) {
  const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [name, f] of Object.entries(dens)) {
    const dir = path.join(res, 'mipmap-' + name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), drawn(48 * f, 'square'));
    fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), drawn(48 * f, 'round'));
    fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), drawn(108 * f, 'fore'));
  }
  fs.writeFileSync(path.join(res, 'values', 'ic_launcher_background.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0A1030</color>\n</resources>\n');
}
console.log('Iconos creados');
