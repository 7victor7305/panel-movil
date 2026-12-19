// Chat del asistente: el MISMO en el móvil (public/asistente.js) y en la ventana del ordenador (pc/asistente.js).
// Solo pinta y manda mensajes (asis_*): quien llama al proveedor, valida y guarda es el ordenador (lib/asistente.js).
// AsisChat(root, { send, on }) → { refresh(), ask(texto), ready }.  AsisChat.rutinaBody(view) pinta los pasos de una rutina
// (también lo usa «Pendiente de aprobar» en la pestaña «Accesos» del ordenador).
window.AsisChat = (root, link) => {
  const I = window.PanelIcons;
  const COLORS = window.AsisChat.COLORS;
  const TYPE = { folder: 'Carpeta', program: 'Programa', url: 'Web', file: 'Archivo' };
  const EXAMPLES = ['Hazme una rutina para cuando llegue a casa', '¿Qué puedo hacer con la app?', 'Un botón para abrir Spotify'];
  const WAIT_MS = 150 * 1000;
  const newId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

  root.classList.add('as');
  root.innerHTML = `
    <div class="as__head">
      <span class="as__prov" role="status"></span>
      <span class="as__links"><button type="button" class="as__new as__hist">Historial</button><button type="button" class="as__new as__fresh">Nueva conversación</button></span>
    </div>
    <p class="as__notice" role="note" hidden></p>
    <div class="as__setup" role="alert" hidden><b>Sin configurar</b><p></p></div>
    <div class="as__histbox" hidden>
      <div class="as__histhead"><b>Tus conversaciones</b><button type="button" class="as__new as__histclose">Cerrar</button></div>
      <p class="as__histempty" hidden>Aún no hay conversaciones guardadas.</p>
      <div class="as__histlist"></div>
      <button type="button" class="as__new as__histclear">Borrar historial</button>
      <p class="as__histnote">Se guardan las últimas 20 conversaciones, solo en el ordenador.</p>
    </div>
    <div class="as__list" role="log" aria-live="polite"></div>
    <div class="as__chips" aria-label="Ejemplos para empezar"></div>
    <form class="as__form" novalidate>
      <textarea class="as__in" rows="1" maxlength="1000" placeholder="Escribe aquí…" aria-label="Mensaje para el asistente" enterkeyhint="send"></textarea>
      <button type="button" class="as__send" aria-label="Enviar">${I.svg('send', 24)}</button>
    </form>
    <p class="as__count" aria-live="polite"></p>`;
  const q = (s) => root.querySelector(s);
  const list = q('.as__list'), input = q('.as__in'), form = q('.as__form'), chips = q('.as__chips'), histBox = q('.as__histbox');
  let convId = newId(), reqSeq = 0, pending = null, info = null, maxChars = 1000;

  for (const ex of EXAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'as__chip';
    b.textContent = ex;
    b.addEventListener('click', () => ask(ex));
    chips.append(b);
  }

  function scroll() { list.lastElementChild && list.lastElementChild.scrollIntoView({ block: 'end', behavior: 'smooth' }); }
  function bubble(kind, text) {
    const el = document.createElement('div');
    el.className = 'as__msg as__msg--' + kind;
    el.textContent = text;
    list.append(el);
    chips.hidden = true;
    scroll();
    return el;
  }
  function sync() {
    const ready = !!(info && info.ready);
    q('.as__prov').textContent = info && info.label ? info.label : 'Sin configurar';
    q('.as__prov').classList.toggle('as__prov--off', !ready);
    q('.as__notice').hidden = !(info && info.notice);
    q('.as__notice').textContent = info && info.notice ? info.notice : '';
    q('.as__setup').hidden = ready || !info;
    q('.as__setup p').textContent = info ? info.reason || '' : '';
    q('.as__setup b').textContent = info && info.provider ? 'Falta algo' : 'Sin configurar';
    input.disabled = !ready;
    q('.as__send').disabled = !ready || !!pending;
    for (const c of chips.children) c.disabled = !ready || !!pending;
    chips.hidden = list.children.length > 0;
    count();
  }
  function count() {
    const n = input.value.length;
    q('.as__count').textContent = n > maxChars * 0.8 ? `${n} / ${maxChars}` : '';
  }
  function grow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; }

  function ask(text) {
    text = String(text || '').trim();
    if (!text || pending || !(info && info.ready)) return null;
    if (text.length > maxChars) { bubble('err', `Es demasiado largo: como mucho ${maxChars} caracteres.`); return null; }
    const reqId = ++reqSeq;
    if (!link.send({ type: 'asis_ask', reqId, convId, text })) { bubble('err', 'Sin conexión con el ordenador.'); return null; }
    histBox.hidden = true;
    bubble('me', text);
    const el = bubble('bot', '');
    el.classList.add('as__msg--wait');
    el.innerHTML = '<span class="as__dots">Pensando<span>.</span><span>.</span><span>.</span></span>';
    pending = { reqId, el, timer: setTimeout(() => finish({ error: 'No llega la respuesta. Comprueba la conexión y prueba otra vez.' }), WAIT_MS) };
    input.value = '';
    input.placeholder = 'Escribe aquí…';
    grow();
    sync();
    return reqId;
  }
  function finish(m) {
    if (!pending) return;
    const { el, timer } = pending;
    clearTimeout(timer);
    pending = null;
    el.classList.remove('as__msg--wait');
    if (m.error) {
      el.className = 'as__msg as__msg--err';
      el.textContent = m.error;
    } else {
      el.textContent = m.texto || '';
      if (m.propuesta) list.append(proposalCard(m.propuesta));
    }
    sync();
    scroll();
  }

  // Tarjeta de vista previa, como en la cuadrícula: «Guardar», «Probar» (rutinas, solo en el ordenador), «Cambiar algo», «No»
  function tile(it, extra, kind) {
    const t = document.createElement('div');
    t.className = 'tile as__tile' + (extra ? ' ' + extra : '');
    t.style.setProperty('--c', COLORS[it.color] || COLORS.cielo);
    t.innerHTML = `<span class="tile__badge">${I.svg(it.icon || 'app', 30)}</span><span><span class="tile__name"></span><span class="as__kind"></span></span>`;
    t.querySelector('.tile__name').textContent = it.name;
    t.querySelector('.as__kind').textContent = kind || `${TYPE[it.type] || ''} · ${it.target || ''}`;
    return t;
  }
  function para(cls, text) { const p = document.createElement('p'); p.className = cls; p.textContent = text; return p; }
  function proposalCard(p) {
    const card = document.createElement('div');
    card.className = 'as__prop';
    if (p.tipo === 'rutina') {
      card.append(para('as__prop-h', p.accion === 'editar' ? 'Cambiar esta rutina' : 'Rutina nueva'));
      card.append(tile(p, '', `Rutina · ${p.steps.length} ${p.steps.length === 1 ? 'paso' : 'pasos'}`));
      card.append(window.AsisChat.rutinaBody(p));
      if (p.viaPc) card.append(para('as__was', 'Las rutinas se aprueban en el ordenador: al guardarla quedará «Pendiente de aprobar» en su pestaña «Accesos».'));
    } else {
      card.append(para('as__prop-h', p.accion === 'editar' ? 'Cambiar este acceso' : 'Acceso nuevo'));
      if (p.before) card.append(para('as__was', 'Ahora:'), tile(p.before, 'as__tile--old'), para('as__was', 'Quedaría así:'));
      card.append(tile(p.item));
    }
    const row = document.createElement('div');
    row.className = 'as__acts' + (p.canTest ? ' as__acts--4' : '');
    const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls; b.textContent = label; b.addEventListener('click', fn); row.append(b); return b; };
    const note = para('as__note', '');
    note.setAttribute('role', 'status');
    const done = (text, ok) => { row.remove(); note.textContent = text; note.classList.toggle('as__note--ok', !!ok); card.classList.add('as__prop--done'); };
    const save = mk('Guardar', 'btn--main', () => {
      save.disabled = true;
      if (!link.send({ type: 'asis_save', reqId: ++reqSeq, propId: p.propId })) { save.disabled = false; note.textContent = 'Sin conexión con el ordenador.'; return; }
      waiting.set('s' + p.propId, (r) => {
        if (r.ok) done((r.pending ? '📋 ' : '✓ ') + r.message, true);
        else { save.disabled = false; note.textContent = r.message; }
      });
    });
    if (p.canTest) {
      const test = mk('Probar', 'as__btn', () => {
        test.disabled = true;
        note.textContent = 'Probando en el ordenador… (se para con «Parar» en el aviso de arriba)';
        link.send({ type: 'asis_test_prop', reqId: ++reqSeq, propId: p.propId });
        waiting.set('t' + p.propId, (r) => { test.disabled = false; note.textContent = r.ok ? 'En marcha: míralo en el aviso de arriba.' : r.message; });
      });
    }
    mk('Cambiar algo', 'as__btn', () => { input.focus(); input.placeholder = '¿Qué quieres cambiar?'; });
    mk('No', 'as__btn', () => { link.send({ type: 'asis_no', propId: p.propId }); done('Descartado.'); });
    card.append(row, note);
    return card;
  }
  const waiting = new Map(); // 's'|'t' + propId → qué hacer al saber si se guardó / si empezó la prueba

  // ---------- Historial (guardado en el ordenador) ----------
  function showHist(items) {
    const box = q('.as__histlist');
    box.textContent = '';
    q('.as__histempty').hidden = items.length > 0;
    q('.as__histclear').hidden = !items.length;
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'as__histitem';
      const d = new Date(it.at);
      b.innerHTML = '<b></b><small></small>';
      b.querySelector('b').textContent = it.title || 'Conversación';
      b.querySelector('small').textContent = d.toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      b.addEventListener('click', () => link.send({ type: 'asis_hist_open', convId: it.convId }));
      box.append(b);
    }
  }
  let clearArmed = 0;
  q('.as__hist').addEventListener('click', () => {
    histBox.hidden = !histBox.hidden;
    if (!histBox.hidden) link.send({ type: 'asis_hist_list' });
  });
  q('.as__histclose').addEventListener('click', () => { histBox.hidden = true; });
  q('.as__histclear').addEventListener('click', (e) => { // dos toques
    const b = e.currentTarget;
    if (Date.now() - clearArmed > 4000) { clearArmed = Date.now(); b.textContent = '¿Seguro? Toca otra vez'; setTimeout(() => { b.textContent = 'Borrar historial'; }, 4000); return; }
    clearArmed = 0;
    b.textContent = 'Borrar historial';
    link.send({ type: 'asis_hist_clear' });
  });
  link.on('asis_hist', (m) => showHist(m.list || []));
  link.on('asis_hist_conv', (m) => {
    if (!m.convId || pending) return;
    convId = m.convId; // se sigue esa conversación (el ordenador recuerda lo hablado)
    list.textContent = '';
    for (const v of m.view || []) bubble(v.k === 'me' ? 'me' : v.k === 'note' ? 'note' : 'bot', v.t);
    histBox.hidden = true;
    sync();
    scroll();
  });

  link.on('asis_info', (m) => { info = m; maxChars = m.maxChars || 1000; input.maxLength = maxChars; sync(); });
  link.on('asis_delta', (m) => {
    if (!pending || m.reqId !== pending.reqId || !m.text) return;
    pending.el.classList.remove('as__msg--wait');
    pending.el.textContent = m.text;
    scroll();
  });
  link.on('asis_reply', (m) => { if (pending && m.reqId === pending.reqId) finish(m); });
  link.on('asis_saved', (m) => { const fn = waiting.get('s' + m.propId); if (fn) { waiting.delete('s' + m.propId); fn(m); } });
  link.on('asis_tested', (m) => { const fn = waiting.get('t' + m.propId); if (fn) { waiting.delete('t' + m.propId); fn(m); } });

  form.addEventListener('submit', (e) => e.preventDefault());
  q('.as__send').addEventListener('click', () => ask(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
  input.addEventListener('input', () => { grow(); count(); });
  q('.as__fresh').addEventListener('click', () => {
    convId = newId();
    if (pending) { clearTimeout(pending.timer); pending = null; }
    list.textContent = '';
    histBox.hidden = true;
    input.placeholder = 'Escribe aquí…';
    sync();
  });
  sync();
  // ask(texto) lo usa también la voz (public/voz.js): como si se hubiera escrito; devuelve el reqId o null
  return { refresh: () => link.send({ type: 'asis_info' }), ask, get ready() { return !!(info && info.ready) && !pending; } };
};
window.AsisChat.COLORS = { coral: '#ff5c4d', cielo: '#47c2ff', sol: '#ffc629', menta: '#3fe0a0', lila: '#b48cff', rosa: '#ff7ac6' };
// Pasos de una rutina en sencillo; si es un cambio, lo nuevo en verde y lo quitado tachado
window.AsisChat.rutinaBody = (v) => {
  const wrap = document.createElement('div');
  wrap.className = 'as__rut';
  if (v.rename) {
    const p = document.createElement('p');
    p.className = 'as__rename';
    p.innerHTML = 'Nombre: <del></del> → <ins></ins>';
    p.querySelector('del').textContent = `«${v.rename.from}»`;
    p.querySelector('ins').textContent = `«${v.rename.to}»`;
    wrap.append(p);
  }
  const ol = document.createElement('ol');
  ol.className = 'as__steps';
  let n = 0;
  for (const it of v.diff || v.steps.map((t) => ({ t, k: 'same' }))) {
    const li = document.createElement('li');
    li.className = 'as__step as__step--' + it.k;
    const num = document.createElement('span');
    num.className = 'as__stepn';
    num.textContent = it.k === 'del' ? '−' : String(++n) + '.';
    const txt = document.createElement(it.k === 'del' ? 'del' : it.k === 'add' ? 'ins' : 'span');
    txt.textContent = it.t;
    li.append(num, txt);
    if (it.k === 'add') li.title = 'Nuevo';
    if (it.k === 'del') li.title = 'Se quita';
    ol.append(li);
  }
  wrap.append(ol);
  if (v.diff) {
    const legend = document.createElement('p');
    legend.className = 'as__legend';
    legend.innerHTML = '<ins>En verde: nuevo</ins> · <del>tachado: se quita</del>';
    wrap.append(legend);
  }
  return wrap;
};
