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
    const mine = pending = { id, cid, name: c.name, sent: false, timer: setTimeout(giveUp, WAIT_MS) };
    say(`Conectando con «${c.name}»…`);
    // Al acercar la pegatina la app suele venir de segundo plano: la conexión puede parecer abierta y estar
    // muerta. Se comprueba antes de mandar nada (si no contesta, checkAlive reconecta y 'ready' la manda).
    if (P.connected) return void P.checkAlive().then((ok) => { if (ok && pending === mine) fire(); });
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

  // ---------- Grabar un acceso en una pegatina («Grabar en pegatina NFC», en el editor del acceso) ----------
  const $ = (id) => document.getElementById(id);
  const sheet = $('nfcSheet');
  const Nfc = () => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PanelNfc;
  let item = null, writing = false, mode = null, settingsOpened = false;

  // Lo que se enseña en cada caso: [título, texto, botón principal, ¿ofrecer copiar el enlace?]
  const VIEW = {
    wait: ['Acerca la pegatina', 'Pon la pegatina pegada a la parte de atrás del móvil (cerca de la cámara) y no la muevas hasta que vibre.', null, false],
    ok: ['¡Pegatina grabada!', 'Al acercar el móvil desbloqueado a esta pegatina se hará «%». Si es una rutina, sus preguntas saldrán aquí como siempre.', null, false],
    no_nfc: ['Este móvil no tiene NFC', 'No puede grabar pegatinas. Puedes copiar el enlace y grabarlo con otro móvil (con una app de NFC, como «registro de URL») o usarlo en un atajo.', null, true],
    nfc_off: ['El NFC está apagado', 'Enciéndelo en los ajustes del móvil (Ajustes › Conexión y compartir › NFC) y vuelve aquí. También puedes copiar el enlace.', 'Abrir ajustes de NFC', true],
    io: ['Se ha apartado demasiado pronto', 'No ha dado tiempo a grabarla. Vuelve a acercarla y déjala quieta un par de segundos.', 'Intentar otra vez', false],
    readonly: ['Esa pegatina está bloqueada', 'Está protegida contra escritura y no se puede grabar. Usa otra pegatina.', 'Probar con otra', false],
    too_small: ['La pegatina es demasiado pequeña', 'No cabe el enlace. Usa una pegatina NTAG213, NTAG215 o NTAG216.', 'Probar con otra', false],
    not_ndef: ['Esa pegatina no sirve', 'No es del tipo que se puede grabar (NDEF). Usa una pegatina NTAG213, NTAG215 o NTAG216.', 'Probar con otra', false],
    fail: ['No se ha podido grabar', 'Algo ha fallado en el NFC del móvil. Inténtalo otra vez.', 'Intentar otra vez', true],
  };

  function paint(m) {
    mode = m;
    const [title, text, main, copy] = VIEW[m];
    $('nfcTitle').textContent = title;
    $('nfcText').textContent = text.replace('%', item ? item.name : '');
    $('nfcIc').className = 'nfc__ic' + (m === 'wait' ? ' is-wait' : m === 'ok' ? ' is-ok' : ' is-bad');
    $('nfcMain').hidden = !main;
    if (main) $('nfcMain').textContent = main;
    $('nfcCopy').hidden = !copy;
    $('nfcLinkBox').hidden = !copy;
    $('nfcLink').textContent = item ? linkFor(item.id) : '';
    $('nfcClose').textContent = m === 'ok' ? 'Vale' : m === 'wait' ? 'Cancelar' : 'Cerrar';
  }

  async function begin() {
    const nfc = Nfc();
    if (!nfc) return paint('no_nfc');
    let st;
    try { st = await nfc.status(); } catch { st = { supported: false }; }
    if (sheet.hidden) return;
    if (!st.supported) return paint('no_nfc');
    if (!st.enabled) return paint('nfc_off');
    paint('wait');
    writing = true;
    let r;
    try { r = await nfc.write({ url: linkFor(item.id) }); } catch { r = { ok: false, error: 'fail' }; }
    writing = false;
    if (sheet.hidden || (r && r.error === 'cancelled')) return;
    if (r && r.ok) {
      if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
      return paint('ok');
    }
    paint(VIEW[r && r.error] ? r.error : 'fail');
  }

  function open(it) {
    if (!it || !ID.test(it.id)) return;
    item = it;
    sheet.hidden = false;
    P.openLayer(close);
    paint('wait');
    $('nfcText').textContent = 'Comprobando el NFC…';
    begin();
  }
  function close() {
    sheet.hidden = true;
    if (writing) { writing = false; const nfc = Nfc(); if (nfc) nfc.cancel().catch(() => {}); }
  }
  $('nfcClose').addEventListener('click', () => P.closeLayer());
  $('nfcBack').addEventListener('click', () => P.closeLayer());
  $('nfcMain').addEventListener('click', () => {
    if (mode === 'nfc_off') {
      settingsOpened = true;
      const nfc = Nfc();
      if (nfc) nfc.openSettings().catch(() => {});
      return;
    }
    begin();
  });
  // Al volver de los ajustes con el NFC ya encendido, se empieza solo
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && settingsOpened && !sheet.hidden && mode === 'nfc_off') { settingsOpened = false; begin(); }
  });

  $('nfcCopy').addEventListener('click', async () => {
    const text = item ? linkFor(item.id) : '';
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const ta = document.createElement('textarea'); // por si el portapapeles moderno no está
      ta.value = text; document.body.append(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { /* nada */ }
      ta.remove();
    }
    say(ok ? 'Enlace copiado.' : 'No se ha podido copiar: mantén pulsado el enlace para seleccionarlo.', ok ? 'ok' : 'bad');
  });

  P.openNfc = open;
})();
