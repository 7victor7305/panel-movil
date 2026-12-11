// Sección «Pantalla»: ver en el móvil, casi en directo, la pantalla del ordenador (solo VER).
// Las imágenes llegan en binario por la misma conexión; tras dibujar cada una se confirma (screen_ack)
// y solo entonces el ordenador manda la siguiente: si la WiFi va lenta, llegan menos, nunca se atasca.
// Al salir de la sección, bloquear el móvil o perder la conexión, se deja de pedir y el ordenador para.
// Por internet llegan dentro de mensajes normales (screen_frame, cifrados y firmados), "a saltos", y se corta
// sola a los 10 minutos sin tocar el móvil (con aviso «¿Sigues mirando?» 30 s antes) para no gastar el cupo.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const view = $('sView'), img = $('sImg');
  let active = false, paused = false, stopped = false, lastUrl = null, gotAt = 0, times = [];
  let quality = 'normal', screenIdx = 0;
  try { quality = localStorage.getItem('screenQuality') || 'normal'; } catch { /* nada */ }

  // ---------- Entrar y salir ----------
  function open() {
    P.show('screen');
    P.openLayer(close);
    active = true;
    paused = false;
    stopped = false;
    touched = Date.now();
    resetZoom();
    render();
    subscribe();
  }
  function close() {
    if (active) P.send({ type: 'screen_unsub' });
    active = false;
    leaveFull();
    clear();
    P.show('panel');
  }
  $('openScreen').addEventListener('click', open);
  $('sBack').addEventListener('click', () => P.closeLayer());

  function subscribe() {
    if (!active || stopped) return;
    if (!P.connected) return message('Sin conexión con el ordenador. Vuelve al panel y conéctate.');
    if (!img.src) message('Conectando con la pantalla…');
    P.send({ type: 'screen_sub', quality, screen: screenIdx });
    if (paused) P.send({ type: 'screen_set', paused: true });
  }
  // Tras reconectar, el ordenador ya no se acuerda: se pide otra vez
  P.on('ready', () => { if (active) subscribe(); });
  P.on('reset', () => { clear(); screenIdx = 0; });
  document.addEventListener('visibilitychange', () => {
    if (!active) return;
    if (document.hidden) P.send({ type: 'screen_unsub' }); // móvil bloqueado o en otra app: se para ya
    else subscribe();
  });

  // ---------- Imágenes ----------
  P.on('binary', (buf) => { // por la WiFi: binario
    if (!active) return;
    const dv = new DataView(buf);
    const len = dv.getUint32(0, true);
    let head;
    try { head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))); } catch { return; }
    if (head.t !== 'screen') return;
    showFrame(head, new Uint8Array(buf, 4 + len));
  });
  P.on('screen_frame', (m) => { // por internet: la imagen va en base64 dentro del mensaje
    if (!active || typeof m.data !== 'string') return;
    const bin = atob(m.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    showFrame(m, bytes);
  });

  function showFrame(head, bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    const shown = () => {
      if (lastUrl && lastUrl !== url) URL.revokeObjectURL(lastUrl);
      lastUrl = url;
      P.send({ type: 'screen_ack', seq: head.seq }); // lista para la siguiente
      gotAt = Date.now();
      times.push(gotAt);
      img.hidden = false;
      $('sMsg').hidden = true;
      live();
    };
    img.onload = shown;
    img.onerror = () => P.send({ type: 'screen_ack', seq: head.seq });
    img.src = url;
  }

  P.on('screen_info', (m) => {
    const box = $('sScreensBox'), list = $('sScreens');
    screenIdx = m.screen || 0;
    box.hidden = !(m.screens && m.screens.length > 1);
    list.textContent = '';
    (m.screens || []).forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg__btn' + (i === screenIdx ? ' is-on' : '');
      b.setAttribute('aria-pressed', String(i === screenIdx));
      b.textContent = `${i + 1}${s.primary ? ' (principal)' : ''}`;
      b.addEventListener('click', () => { screenIdx = i; resetZoom(); P.send({ type: 'screen_set', screen: i }); });
      list.append(b);
    });
  });
  P.on('screen_error', (m) => {
    if (!active) return;
    message(m.message || 'No se puede ver la pantalla ahora.');
    if (m.fatal) { stopped = true; render(); }
  });
  P.on('screen_stopped', () => {
    if (!active) return;
    stopped = true;
    message('El ordenador ha cortado la vista de la pantalla.');
    render();
  });

  // ---------- Indicador «En directo» ----------
  function live() {
    const now = Date.now();
    times = times.filter((t) => now - t < 2000);
    const el = $('sLive');
    if (stopped) { el.className = 'live live--off'; $('sLiveText').textContent = 'Parado'; }
    else if (paused) { el.className = 'live live--pause'; $('sLiveText').textContent = 'En pausa'; }
    else if (!gotAt || now - gotAt > 3000) { el.className = 'live live--wait'; $('sLiveText').textContent = 'Esperando…'; }
    else { el.className = 'live'; $('sLiveText').textContent = 'En directo'; }
    $('sFps').textContent = !paused && !stopped && times.length > 1 ? `${(times.length / 2).toFixed(0)} img/s` : '';
  }
  setInterval(() => { if (active) live(); }, 1000);

  function message(text) {
    $('sMsg').textContent = text;
    $('sMsg').hidden = false;
    if (!img.src) img.hidden = true;
  }
  function clear() {
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = null;
    img.removeAttribute('src');
    img.hidden = true;
    gotAt = 0;
    times = [];
  }

  // ---------- Botones ----------
  function render() {
    $('sNet').hidden = !P.remote; // «Por internet se ve a saltos»
    $('sPause').textContent = stopped ? 'Volver a ver' : paused ? 'Seguir' : 'Pausar';
    for (const b of document.querySelectorAll('#sQuality .seg__btn')) {
      const on = b.dataset.q === quality;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    live();
  }
  $('sPause').addEventListener('click', () => {
    if (stopped) { stopped = false; paused = false; touched = Date.now(); $('sAsk').hidden = true; render(); return subscribe(); }
    paused = !paused;
    P.send({ type: 'screen_set', paused });
    render();
  });
  for (const b of document.querySelectorAll('#sQuality .seg__btn')) {
    b.addEventListener('click', () => {
      quality = b.dataset.q;
      try { localStorage.setItem('screenQuality', quality); } catch { /* nada */ }
      P.send({ type: 'screen_set', quality });
      render();
    });
  }

  // ---------- Pantalla completa (y se puede girar el móvil) ----------
  function enterFull() {
    view.classList.add('is-full');
    $('sExitFull').hidden = false;
    resetZoom();
    if (view.requestFullscreen) view.requestFullscreen().catch(() => { /* la vista ya ocupa todo igualmente */ });
  }
  function leaveFull() {
    if (!view.classList.contains('is-full')) return;
    view.classList.remove('is-full');
    $('sExitFull').hidden = true;
    resetZoom();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $('sFull').addEventListener('click', enterFull);
  $('sExitFull').addEventListener('click', leaveFull);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) leaveFull(); });

  // ---------- Zoom con dos dedos, mover con uno, doble toque ----------
  let s = 1, tx = 0, ty = 0;
  const pts = new Map();
  let pinch = null, pan = null, lastTap = 0;
  function apply() {
    const r = view.getBoundingClientRect();
    const maxX = (r.width * (s - 1)) / 2, maxY = (r.height * (s - 1)) / 2;
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  }
  function resetZoom() { s = 1; tx = 0; ty = 0; apply(); }
  view.addEventListener('pointerdown', (e) => {
    view.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s };
      pan = null;
    } else if (pts.size === 1) {
      pan = { x: e.clientX, y: e.clientY, tx, ty };
      const now = Date.now();
      if (now - lastTap < 300) { // doble toque: acercar / volver
        if (s > 1) resetZoom(); else { s = 2.5; apply(); }
        lastTap = 0;
      } else lastTap = now;
    }
  });
  view.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      s = Math.max(1, Math.min(5, pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      apply();
    } else if (pan && s > 1) {
      tx = pan.tx + (e.clientX - pan.x);
      ty = pan.ty + (e.clientY - pan.y);
      apply();
    }
  });
  const up = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 1) { const [p] = [...pts.values()]; pan = { x: p.x, y: p.y, tx, ty }; }
    if (!pts.size) pan = null;
  };
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', up);
  window.addEventListener('resize', () => { if (active) apply(); }); // al girar el móvil

  // ---------- Por internet: cortar solo a los 10 minutos sin tocar el móvil ----------
  const IDLE_MS = window.PANEL_SCREEN_IDLE_MS || 10 * 60 * 1000; // (las pruebas lo acortan)
  const WARN_MS = Math.min(30 * 1000, IDLE_MS / 4);
  let touched = Date.now();
  const touch = () => { touched = Date.now(); if (!$('sAsk').hidden && !stopped) $('sAsk').hidden = true; };
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, touch, { passive: true }));
  $('sAskGo').addEventListener('click', touch);
  setInterval(() => {
    if (!active || stopped || paused || !P.remote) { if (!stopped) $('sAsk').hidden = true; return; }
    const idle = Date.now() - touched;
    if (idle >= IDLE_MS) {
      P.send({ type: 'screen_unsub' });
      stopped = true;
      $('sAsk').hidden = true;
      message('Se ha parado tras 10 minutos sin tocar el móvil, para no gastar. Pulsa «Volver a ver».');
      render();
    } else if (idle >= IDLE_MS - WARN_MS) {
      $('sAskText').textContent = `¿Sigues mirando? Se cortará en ${Math.ceil((IDLE_MS - idle) / 1000)} s para no gastar.`;
      $('sAsk').hidden = false;
    }
  }, 1000);
  P.on('conn', () => { if (active) render(); }); // al pasar de WiFi a internet (o al revés)

  render();
})();
