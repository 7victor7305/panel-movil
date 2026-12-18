// Chat del asistente: el MISMO en el móvil (public/asistente.js) y en la ventana del ordenador (pc/asistente.js).
// Solo pinta y manda mensajes (asis_*): quien llama al proveedor, valida y guarda es el ordenador (lib/asistente.js).
// AsisChat(root, { send, on }) → { refresh() }
window.AsisChat = (root, link) => {
  const I = window.PanelIcons;
  const COLORS = { coral: '#ff5c4d', cielo: '#47c2ff', sol: '#ffc629', menta: '#3fe0a0', lila: '#b48cff', rosa: '#ff7ac6' };
  const TYPE = { folder: 'Carpeta', program: 'Programa', url: 'Web', file: 'Archivo' };
  const EXAMPLES = ['Hazme una rutina para cuando llegue a casa', '¿Qué puedo hacer con la app?', 'Un botón para abrir Spotify'];
  const WAIT_MS = 150 * 1000;
  const newId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

  root.classList.add('as');
  root.innerHTML = `
    <div class="as__head">
      <span class="as__prov" role="status"></span>
      <button type="button" class="as__new">Nueva conversación</button>
    </div>
    <p class="as__notice" role="note" hidden></p>
    <div class="as__setup" role="alert" hidden><b>Sin configurar</b><p></p></div>
    <div class="as__list" role="log" aria-live="polite"></div>
    <div class="as__chips" aria-label="Ejemplos para empezar"></div>
    <form class="as__form" novalidate>
      <textarea class="as__in" rows="1" maxlength="1000" placeholder="Escribe aquí…" aria-label="Mensaje para el asistente" enterkeyhint="send"></textarea>
      <button type="button" class="as__send" aria-label="Enviar">${I.svg('send', 24)}</button>
    </form>
    <p class="as__count" aria-live="polite"></p>`;
  const q = (s) => root.querySelector(s);
  const list = q('.as__list'), input = q('.as__in'), form = q('.as__form'), chips = q('.as__chips');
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
    if (!text || pending || !(info && info.ready)) return;
    if (text.length > maxChars) { bubble('err', `Es demasiado largo: como mucho ${maxChars} caracteres.`); return; }
    const reqId = ++reqSeq;
    if (!link.send({ type: 'asis_ask', reqId, convId, text })) { bubble('err', 'Sin conexión con el ordenador.'); return; }
    bubble('me', text);
    const el = bubble('bot', '');
    el.classList.add('as__msg--wait');
    el.innerHTML = '<span class="as__dots">Pensando<span>.</span><span>.</span><span>.</span></span>';
    pending = { reqId, el, timer: setTimeout(() => finish({ error: 'No llega la respuesta. Comprueba la conexión y prueba otra vez.' }), WAIT_MS) };
    input.value = '';
    grow();
    sync();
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

  // Tarjeta de vista previa, como en la cuadrícula: «Guardar», «Cambiar algo», «No»
  function tile(it, extra) {
    const t = document.createElement('div');
    t.className = 'tile as__tile' + (extra ? ' ' + extra : '');
    t.style.setProperty('--c', COLORS[it.color] || COLORS.cielo);
    t.innerHTML = `<span class="tile__badge">${I.svg(it.icon || 'app', 30)}</span><span><span class="tile__name"></span><span class="as__kind"></span></span>`;
    t.querySelector('.tile__name').textContent = it.name;
    t.querySelector('.as__kind').textContent = `${TYPE[it.type] || ''} · ${it.target || ''}`;
    return t;
  }
  function proposalCard(p) {
    const card = document.createElement('div');
    card.className = 'as__prop';
    const h = document.createElement('p');
    h.className = 'as__prop-h';
    h.textContent = p.accion === 'editar' ? 'Cambiar este acceso' : 'Acceso nuevo';
    card.append(h);
    if (p.before) {
      const was = document.createElement('p');
      was.className = 'as__was';
      was.textContent = 'Ahora:';
      card.append(was, tile(p.before, 'as__tile--old'));
      const now = document.createElement('p');
      now.className = 'as__was';
      now.textContent = 'Quedaría así:';
      card.append(now);
    }
    card.append(tile(p.item));
    const row = document.createElement('div');
    row.className = 'as__acts';
    const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls; b.textContent = label; b.addEventListener('click', fn); row.append(b); return b; };
    const note = document.createElement('p');
    note.className = 'as__note';
    note.setAttribute('role', 'status');
    const done = (text, ok) => { row.remove(); note.textContent = text; note.classList.toggle('as__note--ok', !!ok); card.classList.add('as__prop--done'); };
    const save = mk('Guardar', 'btn--main', () => {
      save.disabled = true;
      const reqId = ++reqSeq;
      if (!link.send({ type: 'asis_save', reqId, propId: p.propId })) { save.disabled = false; note.textContent = 'Sin conexión con el ordenador.'; return; }
      waiting.set(p.propId, (r) => { if (r.ok) done('✓ ' + r.message, true); else { save.disabled = false; note.textContent = r.message; } });
    });
    mk('Cambiar algo', 'as__btn', () => { input.focus(); input.placeholder = '¿Qué quieres cambiar?'; });
    mk('No', 'as__btn', () => { link.send({ type: 'asis_no', propId: p.propId }); done('Descartado.'); });
    card.append(row, note);
    return card;
  }
  const waiting = new Map(); // propId → qué hacer al saber si se guardó

  link.on('asis_info', (m) => { info = m; maxChars = m.maxChars || 1000; input.maxLength = maxChars; sync(); });
  link.on('asis_delta', (m) => {
    if (!pending || m.reqId !== pending.reqId || !m.text) return;
    pending.el.classList.remove('as__msg--wait');
    pending.el.textContent = m.text;
    scroll();
  });
  link.on('asis_reply', (m) => { if (pending && m.reqId === pending.reqId) finish(m); });
  link.on('asis_saved', (m) => { const fn = waiting.get(m.propId); if (fn) { waiting.delete(m.propId); fn(m); } });

  form.addEventListener('submit', (e) => e.preventDefault());
  q('.as__send').addEventListener('click', () => ask(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
  input.addEventListener('input', () => { grow(); count(); });
  q('.as__new').addEventListener('click', () => {
    link.send({ type: 'asis_reset', convId });
    convId = newId();
    if (pending) { clearTimeout(pending.timer); pending = null; }
    list.textContent = '';
    input.placeholder = 'Escribe aquí…';
    sync();
  });
  sync();
  return { refresh: () => link.send({ type: 'asis_info' }) };
};
