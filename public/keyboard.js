// «Controlar» › «Teclado»: lo que se escribe con el teclado del móvil va al ordenador.
// Los teclados de Android (Gboard, el de Realme…) escriben «componiendo» palabras y casi nunca dicen qué tecla se
// pulsó (keydown llega como 229). Por eso NO se miran las teclas: se compara el texto de una caja invisible antes y
// después de cada cambio (evento «input») y se manda la diferencia:
//   - lo que sobra por el final → tantos Retroceso como letras (input_key backspace, n)
//   - lo nuevo → como texto (input_text: tildes, ñ, ¿ ¡ y emojis llegan tal cual; Intro y Tab como teclas)
// Así, si el autocorrector cambia «aola» por «hola», se borran y se escriben solo las letras distintas: nada se duplica.
// La caja empieza con unos espacios de relleno para que «borrar» funcione aunque no hayas escrito nada todavía.
// Encima del teclado, una fila de teclas especiales; Ctrl, Alt, Mayús y Win son «pegajosas»: se encienden,
// se combinan con la siguiente tecla y se apagan solas.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const ta = $('kIn'), bar = $('kBar');
  const FILL = ' '.repeat(24);
  let prev = FILL, composing = false, open = false, armClose = null;
  const mods = new Set();

  // ---------- Abrir y cerrar ----------
  function reset() {
    ta.value = FILL;
    prev = FILL;
    try { ta.setSelectionRange(FILL.length, FILL.length); } catch { /* nada */ }
  }
  function show() {
    if (!P.control || !P.control.on) return;
    if (!open) { fullH = vvH(); kbSeen = false; } // alto sin el teclado del móvil
    open = true;
    reset();
    bar.hidden = false;
    document.body.classList.add('kb-open');
    ta.focus({ preventScroll: true });
    layout();
  }
  function hide() {
    flushQueue(); // lo que quedaba por mandar, sale
    open = false;
    ta.blur();
    bar.hidden = true;
    document.body.classList.remove('kb-open');
    clearMods();
    disarm();
  }
  const toggle = () => (open && document.activeElement === ta ? hide() : show());
  $('cKb').addEventListener('click', toggle);
  $('cFloatKb').addEventListener('click', toggle);
  $('kHide').addEventListener('click', hide);
  ta.addEventListener('blur', () => { if (open) setTimeout(() => { if (open && document.activeElement !== ta) hide(); }, 150); });
  // Si se deja de controlar (por lo que sea), fuera el teclado
  new MutationObserver(() => { if (open && !document.body.classList.contains('is-ctl')) hide(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // Tocar los botones de la fila (o la imagen) no debe quitarle el foco a la caja: si no, se cierra el teclado
  for (const el of [bar, $('sView')]) el.addEventListener('mousedown', (e) => { if (open) e.preventDefault(); });

  // Que el teclado no tape la imagen: la imagen se queda en lo que deja libre el teclado, con la fila encima
  // Si el teclado del móvil se cierra por su cuenta (gesto o botón de atrás), la caja sigue con el foco pero el
  // teclado ya no está: se vuelve al ratón, igual que con el botón «Ratón».
  let fullH = 0, kbSeen = false;
  const vvH = () => (window.visualViewport ? visualViewport.height : innerHeight);
  function layout() {
    const vv = window.visualViewport;
    const h = vvH(), top = vv ? vv.offsetTop : 0;
    document.documentElement.style.setProperty('--vvh', `${h}px`);
    document.documentElement.style.setProperty('--vvt', `${top}px`);
    if (!open) return;
    if (h < fullH * 0.8) kbSeen = true;
    else if (kbSeen && h > fullH * 0.9) hide();
  }
  if (window.visualViewport) { visualViewport.addEventListener('resize', layout); visualViewport.addEventListener('scroll', layout); }
  window.addEventListener('resize', layout);

  // ---------- Mandar ----------
  const send = (m) => (P.control && P.control.on ? P.send(m) : false);
  // Por internet (cada mensaje cuenta en el cupo de Supabase) lo escrito no va letra a letra: se junta y se manda
  // al acabar una palabra (espacio, Intro) o a los 500 ms. Si se borra lo que aún no ha salido, ni se manda.
  const far = () => !!P.remote;
  let queue = [], qTimer = null;
  function queueOp(op) { // { bs: n } o { text: s }
    let last = queue[queue.length - 1];
    if (op.bs) {
      while (op.bs > 0 && last && last.text) { // borrar lo que aún está en la cola
        const parts = seg ? [...seg.segment(last.text)].map((x) => x.segment) : [...last.text];
        const drop = Math.min(op.bs, parts.length);
        last.text = parts.slice(0, parts.length - drop).join('');
        op.bs -= drop;
        if (!last.text) { queue.pop(); last = queue[queue.length - 1]; }
      }
      if (op.bs > 0) { if (last && last.bs) last.bs += op.bs; else queue.push(op); }
    } else if (op.text) {
      if (last && last.text) last.text += op.text; else queue.push(op);
      if (/\s$/.test(op.text)) return flushQueue(); // acaba una palabra (espacio, Intro, tabulador)
    }
    if (!qTimer && queue.length) qTimer = setTimeout(flushQueue, 500);
  }
  function flushQueue() {
    clearTimeout(qTimer);
    qTimer = null;
    const q = queue;
    queue = [];
    for (const op of q) {
      if (op.bs) for (let left = op.bs; left > 0; left -= 50) send({ type: 'input_key', key: 'backspace', ...(Math.min(50, left) > 1 ? { n: Math.min(50, left) } : {}) });
      else for (let i = 0; i < op.text.length; i += 400) send({ type: 'input_text', text: op.text.slice(i, i + 400) });
    }
  }
  function key(name, n) {
    flushQueue(); // lo escrito antes va primero
    const ms = [...mods];
    send({ type: 'input_key', key: name, ...(ms.length ? { mods: ms } : {}), ...(n > 1 ? { n } : {}) });
    if (ms.length) clearMods();
    touch();
  }
  function text(s) {
    if (!s) return;
    if (far() && !mods.size) { queueOp({ text: s }); return touch(); }
    flushQueue();
    if (mods.size) { // con Ctrl/Alt/Win encendidas: cada letra o número es un atajo (Ctrl+C…); lo demás, texto
      const ms = [...mods];
      for (const ch of s) {
        const k = ch.toLowerCase();
        if (/^[a-z0-9]$/.test(k) && (mods.has('ctrl') || mods.has('alt') || mods.has('win'))) send({ type: 'input_key', key: k, mods: ms });
        else send({ type: 'input_text', text: ch });
      }
      clearMods();
    } else {
      for (let i = 0; i < s.length; i += 400) send({ type: 'input_text', text: s.slice(i, i + 400) });
    }
    touch();
  }
  const touch = () => { if (P.control && P.control.touch) P.control.touch(); };

  // ---------- Lo escrito: diferencia entre antes y ahora ----------
  ta.addEventListener('compositionstart', () => { composing = true; });
  ta.addEventListener('compositionend', () => { composing = false; setTimeout(tidy, 0); });
  // Cuántas «letras» de verdad hay en un trozo: un emoji (👍, 👍🏽, 👨‍👩‍👧) es UNA, aunque por dentro sean varias piezas.
  // En Windows un Retroceso borra un emoji entero, así que hay que contar así para no borrar de más.
  const seg = window.Intl && Intl.Segmenter ? new Intl.Segmenter('es', { granularity: 'grapheme' }) : null;
  const letters = (s) => (seg ? [...seg.segment(s)].length : [...s].length);
  ta.addEventListener('input', () => {
    const now = ta.value;
    let i = 0;
    while (i < prev.length && i < now.length && prev[i] === now[i]) i++;
    // Si el corte cae a mitad de un emoji (dos piezas que empiezan igual), se retrocede al principio de la letra
    if (seg && i > 0 && i < prev.length) {
      for (const g of seg.segment(prev)) { if (g.index < i && g.index + g.segment.length > i) { i = g.index; break; } }
    }
    const del = letters(prev.slice(i)), add = now.slice(i);
    prev = now;
    if (del > 0 && far() && !mods.size) { queueOp({ bs: del }); touch(); }
    else {
      if (del > 0) key('backspace', Math.min(del, 50));
      if (del > 50) for (let k = 50; k < del; k += 50) key('backspace', Math.min(50, del - k));
    }
    if (add) text(add);
    tidy();
  });
  // Se rellena otra vez cuando se queda corta (o muy larga), pero nunca a mitad de una palabra en composición
  function tidy() {
    if (composing) return;
    if (ta.value.length < 8 || ta.value.length > 400) reset();
    else if (ta.selectionStart !== ta.value.length) { try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* nada */ } }
  }

  // ---------- Fila de teclas especiales ----------
  function clearMods() { mods.clear(); paintMods(); }
  function paintMods() {
    for (const b of bar.querySelectorAll('[data-mod]')) {
      const on = mods.has(b.dataset.mod);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  const SHORT = {
    copiar: ['c', ['ctrl']], pegar: ['v', ['ctrl']], deshacer: ['z', ['ctrl']], todo: ['a', ['ctrl']],
    alttab: ['tab', ['alt']], inicio: ['win', []], escritorio: ['d', ['win']], cerrar: ['f4', ['alt']],
  };
  function disarm() {
    clearTimeout(armClose);
    armClose = null;
    const b = bar.querySelector('[data-sc="cerrar"]');
    b.classList.remove('armed');
    b.textContent = 'Alt+F4';
  }
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.id === 'kHide') return;
    touch();
    if (b.dataset.mod) {
      if (mods.has(b.dataset.mod)) mods.delete(b.dataset.mod); else mods.add(b.dataset.mod);
      return paintMods();
    }
    if (b.dataset.key) return key(b.dataset.key);
    const sc = SHORT[b.dataset.sc];
    if (!sc) return;
    // Alt+F4 cierra la ventana de delante: hay que tocar dos veces
    if (b.dataset.sc === 'cerrar' && !armClose) {
      b.classList.add('armed');
      b.textContent = '¿Cerrar ventana? Toca otra vez';
      armClose = setTimeout(disarm, 3000);
      return;
    }
    if (b.dataset.sc === 'cerrar') disarm();
    flushQueue();
    clearMods();
    send({ type: 'input_key', key: sc[0], ...(sc[1].length ? { mods: sc[1] } : {}) });
  });

  P.keyboard = { show, hide, get open() { return open; } };
})();
