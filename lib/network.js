// Averigua sola la dirección de este ordenador en la red local.
'use strict';
const os = require('os');
const dgram = require('dgram');

function listed() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      // 169.254.x.x son tarjetas sin red de verdad: el móvil no llegaría
      if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) out.push(i.address);
    }
  }
  return out.sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')));
}

// La dirección de la tarjeta por la que sale Windows (la WiFi en uso).
// "connect" en UDP no envía nada por la red: solo pregunta a Windows qué tarjeta usaría.
function currentIp() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    let done = false;
    const finish = (ip) => {
      if (done) return;
      done = true;
      try { s.close(); } catch { /* ya cerrado */ }
      resolve(ip && ip !== '0.0.0.0' ? ip : listed()[0] || null);
    };
    s.on('error', () => finish(null));
    s.connect(53, '8.8.8.8', (err) => finish(err ? null : s.address().address));
  });
}

// Nombre que no cambia aunque cambie la dirección (no todos los móviles lo entienden)
function localName() {
  const h = os.hostname().toLowerCase();
  return /^[a-z0-9-]{1,63}$/.test(h) ? h + '.local' : null;
}

module.exports = { currentIp, localName };
