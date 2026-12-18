// «Pantalla» › «Controlar»: el dedo hace de ratón del ordenador, por la WiFi o por internet.
// El ordenador solo hace caso si están los dos permisos (su interruptor y «Puede controlar» para este móvil) y
// mientras se mira la pantalla; por internet, además, su interruptor de «fuera de casa» y el PIN de control (que
// aquí se pide cada vez y no se guarda: con él se firma un reto del ordenador y se olvida).
// Por internet (Supabase cuenta cada mensaje) no se mandan movimientos sueltos: Toque directo manda solo el clic,
// arrastrar manda el inicio, unos pocos puntos y el final, y la rueda se agrupa. Corta a los 3 min sin tocar.
// Aquí se convierten los gestos en órdenes pequeñas, sin respuesta (va fluido):
//   input_mouse {a: move|down|up|click|dbl, b: left|right|middle, x, y}   (x, y de 0 a 1 en la pantalla del ordenador)
//   input_wheel {x, y, dy, ctrl}                                            (dy: 120 = un clic de rueda; + arriba)
// Gestos, «Toque directo»: tocar = clic · dos toques = doble clic · deslizar = mover el puntero ·
//   mantener ½ s = clic derecho (se llena un círculo) o, sin soltar, mover = arrastrar ·
//   dos dedos que se separan = zoom de la imagen en el móvil · dos dedos juntos arriba/abajo = rueda ·
//   tocar con dos dedos = clic derecho. Con zoom, si el dedo se acerca a un borde, la imagen le sigue.
// «Touchpad»: la imagen quieta; el dedo mueve el puntero (se ve un puntero amarillo), tocar = clic,
//   mantener ½ s = clic derecho o arrastrar, dos dedos = rueda, tocar con dos dedos = clic derecho.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const view = $('sView');
  const LOCAL_IDLE_MS = window.PANEL_CONTROL_IDLE_MS || 5 * 60 * 1000;
  const REMOTE_IDLE_MS = window.PANEL_CONTROL_REMOTE_IDLE_MS || 3 * 60 * 1000;
  const HOLD_MS = 500, SLOP = 10, MOVE_MS = 33, DBL_MS = 400, DBL_PX = 30, WHEEL_PX = 40, EDGE_PX = 44, GAIN = 1.6;
  // Por internet: arrastrar = inicio + como mucho 8 puntos (uno cada 300 ms) + final; la rueda, junta cada 350 ms
  const DRAG_REMOTE_MS = 300, DRAG_REMOTE_PTS = 8, WHEEL_REMOTE_MS = 350;
  const ALIVE_MS = window.PANEL_CONTROL_ALIVE_MS || 60 * 1000; // «sigo aquí» mientras se toca el móvil sin mandar nada
  const far = () => !!P.remote;

  let on = false, asking = false, touchpad = false, rightArmed = false, rightTimer = null, wasRemote = false;
  let touched = Date.now(), lastPoint = { x: 0.5, y: 0.5 }, cursor = { x: 0.5, y: 0.5 };
  try { touchpad = localStorage.getItem('controlTouchpad') === '1'; } catch { /* nada */ }

  // ---------- Empezar y dejar de controlar ----------
  function msg(text, kind) {
    const el = $('cMsg');
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'c-msg' + (kind ? ' c-msg--' + kind : '');
    if (text && view.classList.contains('is-full') && P.toast) P.toast(text, kind === 'bad' ? 'bad' : undefined); // a pantalla completa no se ve la barra
  }
  function begin() {
    if (on || asking) return;
    if (!P.connected) return msg('Sin conexión con el ordenador.', 'bad');
    if ($('sImg').hidden) return msg('Espera a que se vea la pantalla y vuelve a pulsar «Controlar».', 'bad');
    asking = true;
    msg('Pidiendo permiso al ordenador…');
    P.send({ type: 'input_start' });
    render();
  }
  function end(text, kind) { // «Mirar», «Dejar de controlar», 5 minutos sin tocar…
    if (on || asking) P.send({ type: 'input_stop' });
    local(false);
    msg(text || '', kind);
  }
  function local(active) {
    on = active;
    asking = false;
    wasRemote = active && far();
    reset();
    closePin();
    $('cAsk').hidden = true;
    if (active) touched = Date.now();
    render();
  }
  P.on('input_state', (m) => {
    if (m.active) {
      local(true);
      msg(far() ? 'Controlando por internet.' : touchpad ? 'Controlando. Modo touchpad: el dedo mueve el puntero.' : 'Controlando. Toca donde quieras hacer clic.', 'ok');
      if (navigator.vibrate) navigator.vibrate(20);
    } else if (m.pin && asking) {
      askPin(m.pin, m.message); // hace falta el PIN (o estaba mal: otro intento con un reto nuevo)
    } else {
      const was = on || asking;
      local(false);
      if (was || m.message) msg(m.message || 'Se ha dejado de controlar.', m.message ? 'bad' : undefined);
    }
  });

  // ---------- PIN de control ----------
  // El ordenador manda un reto de un solo uso; aquí se firma con una clave sacada del PIN (PBKDF2, igual que
  // allí) y se manda solo la firma. El PIN no sale del móvil ni se guarda: se borra de la caja al usarlo.
  let pinReq = null, pinOpen = false;
  const enc = new TextEncoder();
  const hexBytes = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
  const toHex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
  async function pinProof(pin, req) {
    const s = window.crypto && window.crypto.subtle;
    const c = P.computers.find((x) => x.id === P.currentId);
    if (!s || !c) throw new Error('sin cifrado');
    const base = await s.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await s.deriveBits({ name: 'PBKDF2', salt: hexBytes(req.salt), iterations: req.iter, hash: 'SHA-256' }, base, 256);
    const key = await s.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return toHex(await s.sign('HMAC', key, enc.encode(`pin|${c.id}|${c.deviceId}|${req.challenge}`)));
  }
  function askPin(req, error) {
    if (!req || !/^[0-9a-f]{32}$/.test(req.challenge) || !/^[0-9a-f]{32}$/.test(req.salt) || !(req.iter >= 100000 && req.iter <= 2000000)) return;
    pinReq = req;
    if (!window.crypto || !window.crypto.subtle) {
      local(false);
      return msg('Este ordenador pide un PIN para controlar, y en el navegador no se puede comprobar. Usa la app de Android.', 'bad');
    }
    $('pinError').textContent = error || '';
    $('pinGo').disabled = false;
    $('pinGo').textContent = 'Controlar';
    $('pinLead').textContent = far()
      ? 'Para controlar por internet, escribe el PIN de 6 cifras que pusiste en el ordenador. No se guarda en el móvil.'
      : 'Escribe el PIN de 6 cifras que pusiste en el ordenador. No se guarda en el móvil.';
    if (!pinOpen) {
      pinOpen = true;
      $('pinSheet').hidden = false;
      // Atrás o «Cancelar»: no se controla. (Si se cierra porque ya se controla, closePin ya ha puesto pinOpen a false.)
      P.openLayer(() => {
        const cancelled = pinOpen;
        pinOpen = false;
        $('pinSheet').hidden = true;
        $('pinIn').value = '';
        if (cancelled && asking && !on) { local(false); msg(''); }
      });
    }
    $('pinIn').value = '';
    setTimeout(() => $('pinIn').focus(), 50);
  }
  function closePin() {
    pinReq = null;
    if (!pinOpen) return;
    pinOpen = false;
    $('pinSheet').hidden = true;
    $('pinIn').value = '';
    P.closeLayer();
  }
  $('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('pinIn').value.trim();
    $('pinIn').value = '';
    if (!/^\d{6}$/.test(pin)) { $('pinError').textContent = 'El PIN tiene 6 cifras.'; return; }
    if (!pinReq || !asking) return;
    const req = pinReq;
    pinReq = null;
    $('pinGo').disabled = true;
    $('pinGo').textContent = 'Comprobando…';
    $('pinError').textContent = '';
    try {
      const proof = await pinProof(pin, req);
      if (asking) P.send({ type: 'input_start', challenge: req.challenge, proof });
    } catch { local(false); msg('No se ha podido comprobar el PIN en este móvil.', 'bad'); }
  });
  $('pinCancel').addEventListener('click', () => P.closeLayer());
  $('pinBack').addEventListener('click', () => P.closeLayer());
  P.on('input_note', (m) => {
    if (!on) return;
    if (m.kind === 'resume') return msg('');
    msg(m.message, m.kind === 'local' ? 'warn' : 'bad');
  });
  // Lo que corta el control también en el móvil (el ordenador ya lo ha cortado por su lado)
  P.on('screen_stopped', () => { if (on || asking) { local(false); msg('Se ha cortado desde el ordenador.', 'bad'); } });
  P.on('reset', () => { local(false); msg(''); });
  P.on('conn', () => { if (!P.connected && (on || asking)) { local(false); msg('Se ha cortado la conexión: se ha dejado de controlar.', 'bad'); } });
  P.on('screen', (w) => { if (w !== 'screen' && (on || asking)) end(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && (on || asking)) end(); });

  for (const b of $('cMode').querySelectorAll('.seg__btn')) {
    b.addEventListener('click', () => (b.dataset.m === 'control' ? begin() : end()));
  }
  $('cStop').addEventListener('click', () => end());
  $('cFloatStop').addEventListener('click', () => end());

  function render() {
    const ctl = on || asking;
    for (const b of $('cMode').querySelectorAll('.seg__btn')) {
      const sel = (b.dataset.m === 'control') === ctl;
      b.classList.toggle('is-on', sel);
      b.setAttribute('aria-checked', String(sel));
    }
    $('cBar').hidden = !on;
    $('cFloat').hidden = !on;
    view.classList.toggle('is-ctl', on);
    document.body.classList.toggle('is-ctl', on);
    for (const id of ['cTouch', 'cFloatMode']) {
      $(id).setAttribute('aria-pressed', String(touchpad));
      $(id).classList.toggle('is-on', touchpad);
    }
    $('cFloatMode').textContent = touchpad ? 'Toque directo' : 'Touchpad';
    for (const id of ['cRight', 'cFloatRight']) {
      $(id).setAttribute('aria-pressed', String(rightArmed));
      $(id).classList.toggle('is-on', rightArmed);
    }
    $('sNote').textContent = on
      ? (touchpad ? 'Touchpad: desliza para mover el puntero, toca para clic, mantén ½ s para clic derecho o para arrastrar, dos dedos para la rueda.'
        : 'Toca para clic, dos toques para doble clic, mantén ½ s para clic derecho o (sin soltar) para arrastrar. Dos dedos: separar = zoom, juntos arriba/abajo = rueda.')
      : 'Solo se ve: desde aquí no se mueve el ratón ni se pulsa nada. Dos dedos para acercar, doble toque para volver.';
    $('cNet').hidden = !(on && far()); // «Por internet el control va a saltos…»
    showPtr();
  }

  // ---------- Botones de la barra ----------
  function setTouchpad(v) {
    touchpad = v;
    try { localStorage.setItem('controlTouchpad', v ? '1' : '0'); } catch { /* nada */ }
    if (v) { P.screenZoom.reset(); cursor = { ...lastPoint }; }
    reset();
    render();
  }
  $('cTouch').addEventListener('click', () => { touch(); setTouchpad(!touchpad); });
  $('cFloatMode').addEventListener('click', () => { touch(); setTouchpad(!touchpad); });
  const armRight = () => {
    touch();
    rightArmed = !rightArmed;
    clearTimeout(rightTimer);
    if (rightArmed) rightTimer = setTimeout(() => { rightArmed = false; render(); }, 8000);
    render();
  };
  $('cRight').addEventListener('click', armRight);
  $('cFloatRight').addEventListener('click', armRight);
  const here = () => (touchpad ? cursor : lastPoint);
  $('cWheelUp').addEventListener('click', () => wheel(here(), 360));
  $('cWheelDown').addEventListener('click', () => wheel(here(), -360));
  $('cZoomIn').addEventListener('click', () => wheel(here(), 120, true));
  $('cZoomOut').addEventListener('click', () => wheel(here(), -120, true));

  // ---------- Mandar órdenes ----------
  const r5 = (n) => Math.round(n * 1e5) / 1e5;
  let pendingMove = null, moveTimer = null, lastMoveAt = 0;
  function sendMove(p) {
    // Por internet, el puntero solo se mueve arrastrando (y con pocos puntos): los clics ya llevan su sitio
    if (far() && !(g && g.kind === 'drag')) return;
    pendingMove = p;
    const wait = (far() ? DRAG_REMOTE_MS : MOVE_MS) - (Date.now() - lastMoveAt);
    if (wait <= 0) flushMove();
    else if (!moveTimer) moveTimer = setTimeout(flushMove, wait);
  }
  function flushMove() {
    clearTimeout(moveTimer);
    moveTimer = null;
    if (!pendingMove || !on) return;
    if (far()) { // por internet: solo durante un arrastre, y como mucho DRAG_REMOTE_PTS puntos (el final va con «up»)
      if (!g || g.kind !== 'drag' || (g.pts = (g.pts || 0) + 1) > DRAG_REMOTE_PTS) { pendingMove = null; return; }
    }
    P.send({ type: 'input_mouse', a: 'move', x: r5(pendingMove.x), y: r5(pendingMove.y) });
    lastMoveAt = Date.now();
    pendingMove = null;
  }
  function mouse(a, p, b) {
    if (!on || !p) return;
    clearTimeout(moveTimer); moveTimer = null; pendingMove = null; // el clic ya lleva el puntero a su sitio
    flushWheel();
    P.send({ type: 'input_mouse', a, b: b || 'left', x: r5(p.x), y: r5(p.y) });
    lastPoint = p;
    touch();
  }
  // Por internet la rueda se junta (350 ms) en un solo mensaje
  let wheelAcc = null, wheelTimer = null;
  function wheel(p, dy, ctrl) {
    if (!on || !p) return;
    touch();
    if (!far()) return P.send({ type: 'input_wheel', x: r5(p.x), y: r5(p.y), dy, ...(ctrl ? { ctrl: true } : {}) });
    if (wheelAcc && wheelAcc.ctrl !== !!ctrl) flushWheel();
    if (!wheelAcc) wheelAcc = { dy: 0, ctrl: !!ctrl };
    wheelAcc.p = p;
    wheelAcc.dy = Math.max(-2400, Math.min(2400, wheelAcc.dy + dy));
    if (!wheelTimer) wheelTimer = setTimeout(flushWheel, WHEEL_REMOTE_MS);
  }
  function flushWheel() {
    clearTimeout(wheelTimer);
    wheelTimer = null;
    const w = wheelAcc;
    wheelAcc = null;
    if (!w || !w.dy || !on) return;
    P.send({ type: 'input_wheel', x: r5(w.p.x), y: r5(w.p.y), dy: w.dy, ...(w.ctrl ? { ctrl: true } : {}) });
  }
  function touch() { touched = Date.now(); if (!$('cAsk').hidden) $('cAsk').hidden = true; }

  // ---------- Gestos ----------
  const fingers = new Map(); // dedo → {x, y}
  let g = null;              // gesto en curso
  let lastClick = null;      // para que dos toques seguidos sean un doble clic de verdad
  const pt = (x, y) => P.screenPoint(x, y);
  const mid = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };

  function reset() {
    if (g && g.kind === 'drag' && on) mouse('up', touchpad ? cursor : g.last || lastPoint);
    if (g) clearTimeout(g.hold);
    g = null;
    fingers.clear();
    hideRing();
    stopEdge();
  }

  function pointer(e) {
    if (!on) return;
    if (e.type === 'pointerdown') return down(e);
    if (e.type === 'pointermove') return move(e);
    return up(e);
  }

  function down(e) {
    touch();
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) {
      g = { kind: 'pending', id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, t: Date.now() };
      g.hold = setTimeout(held, HOLD_MS);
      showRing(e.clientX, e.clientY);
    } else if (fingers.size === 2) {
      if (g) { clearTimeout(g.hold); if (g.kind === 'drag') mouse('up', touchpad ? cursor : g.last || lastPoint); }
      hideRing();
      stopEdge();
      const m = mid();
      g = { kind: 'two', m0: m, d0: m.d, t: Date.now(), decided: null };
    }
  }

  function held() {
    if (!g || g.kind !== 'pending') return;
    g.kind = 'held';
    $('cRing').classList.add('is-done');
    if (navigator.vibrate) navigator.vibrate(25);
  }

  function move(e) {
    if (!fingers.has(e.pointerId) || !g) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    touch();
    if (g.kind === 'two') return twoMove();
    if (e.pointerId !== g.id) return;
    const far = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > SLOP;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    g.x = e.clientX; g.y = e.clientY;
    if (g.kind === 'pending' && far) { clearTimeout(g.hold); hideRing(); g.kind = 'hover'; }
    if (g.kind === 'held' && far) { // mantener y mover: arrastrar con el botón izquierdo
      hideRing();
      g.kind = 'drag';
      mouse('down', touchpad ? cursor : pt(g.sx, g.sy) || lastPoint);
    }
    if (g.kind !== 'hover' && g.kind !== 'drag') return;
    if (touchpad) {
      const a = P.screenClient(0, 0), b = P.screenClient(1, 1);
      if (!a || !b) return;
      cursor = { x: clamp01(cursor.x + (dx / (b.x - a.x)) * GAIN), y: clamp01(cursor.y + (dy / (b.y - a.y)) * GAIN) };
      sendMove(cursor);
      lastPoint = cursor;
      showPtr();
    } else {
      const p = pt(e.clientX, e.clientY);
      if (p) { sendMove(p); g.last = p; lastPoint = p; }
      edge(e.clientX, e.clientY);
    }
  }
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  function twoMove() {
    if (fingers.size < 2) return;
    const m = mid();
    if (!g.decided) {
      if (!touchpad && Math.abs(m.d - g.d0) > 16) g.decided = 'pinch';
      else if (Math.hypot(m.x - g.m0.x, m.y - g.m0.y) > 14) g.decided = 'scroll';
      else return;
      g.z0 = P.screenZoom.get();
      g.m0 = m; g.d0 = m.d; g.lastY = m.y; g.acc = 0;
    }
    if (g.decided === 'pinch') {
      // Acercar alrededor de los dedos: el punto que hay entre ellos se queda debajo
      const z = g.z0, ns = Math.max(1, Math.min(5, z.s * (m.d / g.d0)));
      const k = ns / z.s;
      P.screenZoom.set(ns, m.x - z.cx - (g.m0.x - z.cx - z.tx) * k, m.y - z.cy - (g.m0.y - z.cy - z.ty) * k);
    } else {
      g.acc += m.y - g.lastY;
      g.lastY = m.y;
      const p = touchpad ? cursor : pt(m.x, m.y) || lastPoint;
      while (Math.abs(g.acc) >= WHEEL_PX) { // dedos hacia abajo = la página baja hacia ti (como en el móvil) = rueda arriba
        const dir = Math.sign(g.acc);
        wheel(p, 120 * dir);
        g.acc -= dir * WHEEL_PX;
      }
    }
  }

  function up(e) {
    const f = fingers.get(e.pointerId);
    fingers.delete(e.pointerId);
    if (!g) return;
    if (g.kind === 'two') {
      if (!fingers.size) {
        // Tocar con dos dedos (sin moverlos) = clic derecho
        if (!g.decided && e.type === 'pointerup' && Date.now() - g.t < 350) mouse('click', touchpad ? cursor : pt(g.m0.x, g.m0.y) || lastPoint, 'right');
        g = null;
      }
      return;
    }
    if (e.pointerId !== g.id) return;
    clearTimeout(g.hold);
    hideRing();
    stopEdge();
    const k = g.kind;
    const x = f ? f.x : g.x, y = f ? f.y : g.y;
    if (e.type === 'pointercancel') { if (k === 'drag') mouse('up', touchpad ? cursor : g.last || lastPoint); g = null; return; }
    if (k === 'pending') tap(x, y);
    else if (k === 'held') mouse('click', touchpad ? cursor : pt(g.sx, g.sy), 'right');
    else if (k === 'drag') mouse('up', touchpad ? cursor : g.last || lastPoint);
    else if (k === 'hover') flushMove();
    g = null;
  }

  function tap(x, y) {
    let p = touchpad ? cursor : pt(x, y);
    if (!p) return; // en las bandas negras: nada
    if (rightArmed) { rightArmed = false; clearTimeout(rightTimer); render(); return mouse('click', p, 'right'); }
    const now = Date.now();
    const second = lastClick && now - lastClick.t < DBL_MS && Math.hypot(x - lastClick.cx, y - lastClick.cy) < DBL_PX;
    if (navigator.vibrate) navigator.vibrate(8);
    if (far()) {
      // Por internet dos clics sueltos pueden llegar demasiado separados para Windows: se espera un momento por si
      // llega el segundo toque y entonces se manda UN doble clic
      if (second && tapTimer) { clearTimeout(tapTimer); tapTimer = null; const first = lastClick.p; lastClick = null; return mouse('dbl', first); }
      lastClick = { p, t: now, cx: x, cy: y };
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => { tapTimer = null; mouse('click', p); }, DBL_MS);
      return;
    }
    // Segundo toque cerca y enseguida: en el MISMO sitio que el primero, para que Windows lo cuente como doble clic
    if (second) { p = lastClick.p; lastClick = null; }
    else lastClick = { p, t: now, cx: x, cy: y };
    mouse('click', p);
  }
  let tapTimer = null;

  // ---------- Con zoom: la imagen sigue al dedo cerca de los bordes ----------
  let edgeRaf = null, edgeV = null;
  function edge(x, y) {
    const z = P.screenZoom.get();
    if (z.s <= 1.01) return stopEdge();
    const r = view.getBoundingClientRect();
    const vx = x < r.left + EDGE_PX ? 1 : x > r.right - EDGE_PX ? -1 : 0;
    const vy = y < r.top + EDGE_PX ? 1 : y > r.bottom - EDGE_PX ? -1 : 0;
    if (!vx && !vy) return stopEdge();
    edgeV = { vx, vy, x, y };
    if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeStep);
  }
  function edgeStep() {
    edgeRaf = null;
    if (!edgeV || !g || (g.kind !== 'hover' && g.kind !== 'drag')) return;
    const z = P.screenZoom.get();
    P.screenZoom.set(z.s, z.tx + edgeV.vx * 7, z.ty + edgeV.vy * 7);
    const p = pt(edgeV.x, edgeV.y);
    if (p) { sendMove(p); g.last = p; lastPoint = p; }
    edgeRaf = requestAnimationFrame(edgeStep);
  }
  function stopEdge() { edgeV = null; if (edgeRaf) cancelAnimationFrame(edgeRaf); edgeRaf = null; }

  // ---------- Círculo de «mantener pulsado» y puntero del touchpad ----------
  function place(el, x, y) {
    const r = view.getBoundingClientRect();
    el.style.left = `${x - r.left - view.clientLeft}px`;
    el.style.top = `${y - r.top - view.clientTop}px`;
  }
  function showRing(x, y) {
    const ring = $('cRing');
    ring.classList.remove('is-run', 'is-done');
    place(ring, x, y);
    ring.hidden = false;
    void ring.offsetWidth; // vuelve a empezar la animación
    ring.classList.add('is-run');
  }
  function hideRing() { $('cRing').hidden = true; $('cRing').classList.remove('is-run', 'is-done'); }
  function showPtr() {
    const el = $('cPtr');
    const c = on && touchpad && P.screenClient(cursor.x, cursor.y);
    el.hidden = !c;
    if (c) place(el, c.x, c.y);
  }
  window.addEventListener('resize', () => setTimeout(showPtr, 50));

  // ---------- 5 minutos sin tocar (3 por internet): se deja de controlar (aviso 30 s antes) ----------
  $('cAskGo').addEventListener('click', touch);
  let aliveAt = 0;
  setInterval(() => {
    if (!on) return;
    const idle = Date.now() - touched;
    const IDLE_MS = wasRemote ? REMOTE_IDLE_MS : LOCAL_IDLE_MS;
    const WARN_MS = Math.min(30 * 1000, IDLE_MS / 4);
    // Tocando el móvil sin mandar nada (mirar, hacer zoom…): se le dice al ordenador «sigo aquí» cada minuto
    if (idle < ALIVE_MS && Date.now() - aliveAt > ALIVE_MS) { aliveAt = Date.now(); P.send({ type: 'input_alive' }); }
    if (idle >= IDLE_MS) end(`Se ha dejado de controlar tras ${wasRemote ? 3 : 5} minutos sin tocar.`, 'warn');
    else if (idle >= IDLE_MS - WARN_MS) {
      $('cAskText').textContent = `¿Sigues controlando? Se dejará en ${Math.ceil((IDLE_MS - idle) / 1000)} s.`;
      $('cAsk').hidden = false;
      if (view.classList.contains('is-full') && P.toast) P.toast($('cAskText').textContent + ' Toca la pantalla para seguir.');
    }
  }, 1000);

  P.control = { get on() { return on; }, pointer, end, touch }; // touch: el teclado también cuenta como «estoy aquí»
  render();
})();
