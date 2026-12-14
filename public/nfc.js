// Pegatinas NFC: el enlace panelmovil://ejecutar?id=<acceso> lanza ese acceso o rutina en el ordenador.
// - El enlace solo lleva el id del acceso (nada de claves). La orden sale por la conexión ya comprobada
//   con la clave del emparejamiento (WiFi) o cifrada y firmada (internet), como cualquier otra.
// - Si el móvil no está emparejado o el ordenador no contesta a tiempo, se avisa y NO se hace nada
//   (aunque conecte más tarde, una orden caducada no se manda nunca).
(() => {
  const P = window.Panel;
  const ID = /^[a-z0-9]{4,40}$/;
  const WAIT_MS = window.PANEL_NFC_WAIT_MS || 20 * 1000; // lo que se espera a conectar con el ordenador
  const say = (text, kind) => (P.toast ? P.toast(text, kind) : null);

  // De qué ordenador es cada acceso (se aprende al ver su lista): así la pegatina va al ordenador correcto
  let where = {};
  try { where = JSON.parse(localStorage.getItem('nfcWhere')) || {}; } catch { /* vacío */ }
  P.on('shortcuts', (m) => {
    if (!P.currentId) return;
    let changed = false;
    for (const it of m.items || []) if (where[it.id] !== P.currentId) { where[it.id] = P.currentId; changed = true; }
    if (changed) try { localStorage.setItem('nfcWhere', JSON.stringify(where)); } catch { /* nada */ }
  });

  function parse(url) {
    const m = /^panelmovil:\/\/ejecutar\/?\?(.*)$/i.exec(String(url || '').trim());
    if (!m) return null;
    const id = new URLSearchParams(m[1]).get('id');
    return ID.test(id || '') ? id : null;
  }
  const linkFor = (id) => `panelmovil://ejecutar?id=${id}`;

  let pending = null; // { id, cid, name, sent, timer }
  function drop() { if (pending) clearTimeout(pending.timer); pending = null; }

  function runFromLink(url) {
    const id = parse(url);
    if (!id) return say('Ese enlace no es de un acceso de Panel Móvil. No se ha hecho nada.', 'bad');
    const list = P.computers;
    if (!list.length) return say('Este móvil no está emparejado con ningún ordenador. Vincúlalo primero con el código QR del ordenador. No se ha hecho nada.', 'bad');
    const cid = list.some((c) => c.id === where[id]) ? where[id] : list.length === 1 ? list[0].id : P.currentId || list[0].id;
    const c = list.find((x) => x.id === cid);
    if (c.revoked) return say(`«${c.name}» ha desvinculado este móvil. Vincúlalo otra vez. No se ha hecho nada.`, 'bad');
    drop();
    if (navigator.vibrate) navigator.vibrate(20);
    // Se va a ese ordenador (y conecta) si no es el de ahora o si se estaba en la lista / bienvenida
    if (P.currentId !== cid || ['welcome', 'computers'].includes(P.screen)) P.select(cid);
    pending = { id, cid, name: c.name, sent: false, timer: setTimeout(giveUp, WAIT_MS) };
    if (P.connected) return fire();
    say(`Conectando con «${c.name}»…`);
    if (P.link === 'off') P.reconnect();
  }

  function fire() {
    if (!pending || pending.sent || !P.connected || P.currentId !== pending.cid) return;
    if (!P.send({ type: 'run', id: pending.id, via: 'nfc' })) return;
    pending.sent = true;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(giveUp, 10 * 1000); // ya enviado: esperar la respuesta
  }

  function giveUp() {
    if (!pending) return;
    const p = pending;
    pending = null;
    if (p.sent) say(`«${p.name}» no ha contestado. Puede que no se haya hecho: míralo en el ordenador.`, 'bad');
    else say(`No llego a «${p.name}»: comprueba que está encendido y con Panel Móvil abierto (fuera de casa, conectado por internet). No se ha hecho nada.`, 'bad');
  }

  P.on('ready', fire);
  P.on('run_result', (m) => {
    if (!pending || !pending.sent || m.id !== pending.id) return;
    drop(); // el aviso de cómo ha ido lo da shortcuts.js; la tarjeta de la rutina, rutinas.js
    if (!m.ok && !m.name) say(`Ese acceso ya no existe en «${(P.computers.find((c) => c.id === P.currentId) || {}).name || 'el ordenador'}». Graba la pegatina otra vez.`, 'bad');
  });

  P.runFromLink = runFromLink;
  P.nfcLink = linkFor;
})();
