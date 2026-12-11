// Píldora «por dónde va» del panel y hoja para elegir cómo conectar con ESTE ordenador:
// Automático (WiFi y, si no, internet), Solo WiFi de casa o Solo por internet. Se guarda en cada ordenador.
// Si por internet falta algo (cuenta, ordenador sin conectar, ordenador apagado), lo dice con un paso claro.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const ICON = {
    wifi: '<path d="M2 9.5a15 15 0 0 1 20 0M5.5 13a10 10 0 0 1 13 0M9 16.5a5 5 0 0 1 6 0"/><circle cx="12" cy="20" r="1" fill="currentColor"/>',
    internet: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    connecting: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
    off: '<path d="M2 9.5a15 15 0 0 1 4-2.6M9.5 5.2A15 15 0 0 1 22 9.5M5.5 13a10 10 0 0 1 3-1.9M9 16.5a5 5 0 0 1 6 0M3 3l18 18"/>',
  };
  const TEXT = { wifi: 'WiFi · conectado', internet: 'Internet · conectado', connecting: 'Conectando…', off: 'Sin conexión' };
  const svg = (k) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;

  // ---------- Píldora ----------
  function renderPill() {
    const k = P.link;
    const pill = $('viaPill');
    pill.className = 'via via--' + k;
    $('viaIc').innerHTML = svg(k);
    $('viaText').textContent = TEXT[k];
    pill.setAttribute('aria-label', `Conexión: ${TEXT[k]}. Toca para elegir cómo conectar`);
    if (!$('viaSheet').hidden) renderSheet();
  }
  P.on('conn', renderPill);

  // ---------- Hoja ----------
  const sheet = $('viaSheet');
  let need = null, asking = 0;

  function close() { sheet.hidden = true; }
  function open() {
    if (!P.currentId) return;
    need = null;
    sheet.hidden = false;
    P.openLayer(close);
    renderSheet();
    checkNeeds();
  }
  $('viaPill').addEventListener('click', open);
  $('troubleVia').addEventListener('click', open);
  $('viaBack').addEventListener('click', () => P.closeLayer());
  $('viaClose').addEventListener('click', () => P.closeLayer());

  function renderSheet() {
    const c = P.computers.find((x) => x.id === P.currentId);
    if (!c) return;
    const k = P.link;
    $('viaTitle').textContent = `Conexión con «${c.name}»`;
    $('viaNow').className = 'via-sheet__now via--' + k;
    $('viaNow').innerHTML = `${svg(k)}<span>Ahora: ${TEXT[k]}</span>`;
    const native = P.native;
    $('viaOpts').hidden = !native;
    $('viaWeb').hidden = native;
    for (const b of document.querySelectorAll('#viaOpts .via-opt')) {
      const on = b.dataset.via === P.via;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    }
    $('viaGo').textContent = k === 'wifi' || k === 'internet' ? 'Reconectar' : 'Conectar';
    const show = need && k !== 'internet' && !(k === 'wifi' && P.via !== 'remote');
    $('viaNeed').hidden = !show;
    $('viaGo').hidden = !!(show && need.kind === 'retry'); // su botón ya es «Reconectar»: no repetirlo
    if (show) {
      $('viaNeedTitle').textContent = need.title;
      $('viaNeedText').textContent = need.text;
      $('viaNeedGo').textContent = need.go;
    }
  }

  for (const b of document.querySelectorAll('#viaOpts .via-opt')) {
    b.addEventListener('click', () => {
      P.setVia(b.dataset.via); // cambia en caliente: se reconecta ya por el camino elegido
      need = null;
      renderSheet();
      checkNeeds();
    });
  }
  $('viaGo').addEventListener('click', () => { P.reconnect(); need = null; renderSheet(); checkNeeds(); });

  // ¿Qué le falta a internet? (solo si se puede usar internet y no está ya conectado por ahí)
  async function checkNeeds() {
    const cl = P.cloud;
    const id = P.currentId;
    if (!P.native || !cl || !cl.enabled || P.via === 'local' || P.link === 'internet') return;
    const mine = ++asking;
    let n = null;
    if (!cl.canReach()) {
      n = { kind: 'login', title: 'Inicia sesión en tu cuenta', text: 'Para conectar por internet, entra con el mismo correo que usas en el ordenador.', go: 'Iniciar sesión' };
    } else {
      const r = await cl.reach(id);
      if (mine !== asking || P.currentId !== id) return;
      if (r.signedIn === false) n = { kind: 'login', title: 'Inicia sesión en tu cuenta', text: 'Para conectar por internet, entra con el mismo correo que usas en el ordenador.', go: 'Iniciar sesión' };
      else if (r.error) n = { kind: 'retry', title: 'Sin internet en el móvil', text: 'Este móvil no llega a internet ahora mismo. Activa los datos o conéctate a una WiFi.', go: 'Reintentar' };
      else if (!r.inAccount) n = { kind: 'retry', title: 'En el ordenador falta pulsar «Conectar por internet»', text: 'En la ventana del ordenador, pestaña «Cuenta», pulsa «Conectar por internet» con este mismo correo. Luego vuelve aquí.', go: 'Ya está: reconectar' };
      else if (!r.online) n = { kind: 'retry', title: 'Tu ordenador no está en línea', text: 'Comprueba que está encendido, con Panel Móvil abierto y conectado por internet (en su pestaña «Cuenta» debe poner «En línea»).', go: 'Reconectar' };
    }
    if (mine !== asking) return;
    need = n;
    if (!sheet.hidden) renderSheet();
  }
  $('viaNeedGo').addEventListener('click', () => {
    if (need && need.kind === 'login') {
      sheet.hidden = true;
      P.resetLayers();
      P.openLogin(); // Mis ordenadores › Fuera de casa › Iniciar sesión (computers.js)
      return;
    }
    P.reconnect();
    need = null;
    renderSheet();
    setTimeout(checkNeeds, 4000);
  });

  P.openVia = open; // para pruebas y para el aviso de «no encuentro el ordenador»
})();
