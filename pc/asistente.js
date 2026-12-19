// Ventana del ordenador, pestaña «Asistente»: el mismo chat que el móvil (asis-chat.js) y los ajustes:
// proveedor, Ollama (abrir, descargar el modelo, sin tarjeta gráfica), clave de Gemini (cifrada; aquí solo «…últimos 4»),
// probar y límites. Todo pasa por el servidor (lib/asistente.js).
(() => {
  const $ = (id) => document.getElementById(id);
  const chat = window.AsisChat($('aspChat'), { send: PC.send, on: PC.on });
  let st = null, reqSeq = 0;
  const busy = {}; // botón → esperando respuesta

  function msg(text, kind) {
    const m = $('aspMsg');
    m.textContent = text || '';
    m.className = 'asp__msg' + (kind ? ' asp__msg--' + kind : '');
  }
  function request(type, extra, btn) {
    const reqId = 'as' + (++reqSeq);
    if (!PC.send({ type, reqId, ...extra })) { msg('El panel está cerrado.', 'bad'); return; }
    if (btn) { btn.disabled = true; busy[reqId] = btn; }
    return reqId;
  }

  function render() {
    if (!st) return;
    const o = st.ollama, g = st.gemini;
    for (const c of document.querySelectorAll('.asp__card')) c.setAttribute('aria-checked', String(c.dataset.prov === st.provider));
    $('aspStOllama').textContent = o.ready ? '✓ listo' : `falta algo: ${o.problem}`;
    $('aspStOllama').className = 'asp__st' + (o.ready ? ' asp__st--ok' : '');
    $('aspStGemini').textContent = g.ready ? '✓ listo' : `falta algo: ${g.problem}`;
    $('aspStGemini').className = 'asp__st' + (g.ready ? ' asp__st--ok' : '');
    $('aspNone').hidden = !st.provider;
    $('aspOllama').hidden = st.provider !== 'ollama';
    $('aspGemini').hidden = st.provider !== 'gemini';
    // Ollama paso a paso
    $('aspO1').className = o.installed ? 'done' : '';
    $('aspO2').className = o.running ? 'done' : o.installed ? '' : 'later';
    $('aspO3').className = o.model ? 'done' : o.running ? '' : 'later';
    $('aspOpen').hidden = o.running || !o.installed;
    $('aspPull').hidden = o.model || !o.running || !!o.pulling;
    $('aspModel').textContent = o.modelName;
    $('aspSize').textContent = o.size;
    $('aspNoGpu').checked = !!o.noGpu;
    $('aspTestO').disabled = !o.ready;
    pullBar(o.pulling);
    // Gemini
    $('aspKeyOk').hidden = !g.hasKey;
    $('aspLast4').textContent = g.hasKey ? '…' + g.last4 : '';
    $('aspTestG').disabled = $('aspKeyDel').disabled = !g.hasKey;
    $('aspGModel').textContent = g.model;
    if (document.activeElement !== $('aspPerMin')) $('aspPerMin').value = st.perMin;
    if (document.activeElement !== $('aspMax')) $('aspMax').value = st.maxChars;
  }
  function pullBar(p) {
    $('aspBar').hidden = !p;
    $('aspBarTxt').textContent = p ? `${p.status} ${p.pct} %${p.total ? ` (${(p.got / 1e9).toFixed(2).replace('.', ',')} de ${(p.total / 1e9).toFixed(2).replace('.', ',')} GB)` : ''}` : '';
    $('aspBarFill').style.width = p ? p.pct + '%' : '0';
  }

  // Tras «Abrir Ollama»: se pregunta cada 2 s hasta que conteste (como mucho 40 s) y se dice cómo ha ido
  let opening = 0;
  function waitOllama() {
    opening = Date.now();
    const tick = () => {
      if (!opening) return;
      if (Date.now() - opening > 40 * 1000) { opening = 0; msg('Ollama no arranca. Ábrelo desde el menú Inicio («Ollama») y espera a ver su icono junto al reloj.', 'bad'); return; }
      PC.send({ type: 'asis_settings_get' });
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 1500);
  }
  PC.on('asis_settings', (m) => {
    st = m; render(); chat.refresh();
    if (opening && m.ollama.running) { opening = 0; msg(m.ollama.model ? 'Ollama abierto ✓ Ya puedes usar el asistente.' : 'Ollama abierto ✓ Ahora pulsa «Descargar modelo».', 'ok'); }
  });
  PC.on('asis_pull', (m) => { if (st) st.ollama.pulling = m.pulling; pullBar(m.pulling); if (!m.pulling) PC.send({ type: 'asis_settings_get' }); });
  PC.on('asis_result', (m) => {
    const btn = busy[m.reqId];
    if (btn) { btn.disabled = false; delete busy[m.reqId]; }
    if (m.request === 'asis_key' && m.ok) { $('aspKey').value = ''; msg('Clave guardada (cifrada). Pulsa «Probar» para comprobarla.', 'ok'); return; }
    if (m.request === 'asis_key_remove') { msg('Clave quitada de este ordenador.', 'ok'); return; }
    if (m.request === 'asis_open_ollama' && m.ok) { msg('Abriendo Ollama… (tarda unos segundos)'); waitOllama(); return; }
    if (m.request === 'asis_limits' && m.ok) { msg('Límites guardados.', 'ok'); return; }
    if (m.request === 'asis_pull' && m.ok) { msg('Modelo descargado. Ya puedes usar el asistente.', 'ok'); return; }
    if (m.message) msg(m.message, m.ok ? 'ok' : 'bad');
  });

  for (const c of document.querySelectorAll('.asp__card')) {
    c.addEventListener('click', () => { msg(''); request('asis_provider', { id: c.dataset.prov }); });
  }
  $('aspNone').addEventListener('click', () => { msg(''); request('asis_provider', { id: null }); });
  $('aspOpen').addEventListener('click', (e) => request('asis_open_ollama', {}, e.currentTarget));
  $('aspPull').addEventListener('click', (e) => { msg('Descargando el modelo… puedes seguir usando el ordenador.'); request('asis_pull', {}, e.currentTarget); });
  $('aspTestO').addEventListener('click', (e) => { msg('Probando… (la primera vez tarda un poco: carga el modelo)'); request('asis_test', { id: 'ollama' }, e.currentTarget); });
  $('aspTestG').addEventListener('click', (e) => { msg('Probando…'); request('asis_test', { id: 'gemini' }, e.currentTarget); });
  $('aspNoGpu').addEventListener('change', (e) => request('asis_gpu', { off: e.currentTarget.checked }));
  $('aspKeyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const key = $('aspKey').value.trim();
    if (!key) { msg('Primero pega la clave.', 'bad'); return; }
    msg('Guardando…');
    request('asis_key', { key }, e.submitter || null);
  });
  let delArmed = 0;
  $('aspKeyDel').addEventListener('click', (e) => { // dos clics, como «Quitar» en Accesos
    const b = e.currentTarget;
    if (Date.now() - delArmed > 4000) { delArmed = Date.now(); b.textContent = '¿Seguro? Pulsa otra vez'; setTimeout(() => { b.textContent = 'Quitar clave'; }, 4000); return; }
    delArmed = 0;
    b.textContent = 'Quitar clave';
    request('asis_key_remove', {}, b);
  });
  $('aspLimForm').addEventListener('submit', (e) => {
    e.preventDefault();
    request('asis_limits', { perMin: Number($('aspPerMin').value), maxChars: Number($('aspMax').value) });
  });

  // ---------- «Pendiente de aprobar» (pestaña «Accesos»): rutinas que el asistente preparó desde un móvil ----------
  function renderPending(items) {
    $('pendBox').hidden = !items.length;
    $('pendBadge').hidden = !items.length;
    $('pendBadge').textContent = items.length ? String(items.length) : '';
    const box = $('pendList');
    box.textContent = '';
    for (const p of items) {
      const card = document.createElement('div');
      card.className = 'pend__item';
      const h = document.createElement('p');
      h.className = 'pend__h';
      h.innerHTML = '<b></b><span></span>';
      h.querySelector('b').textContent = `${p.accion === 'editar' ? 'Cambiar la rutina' : 'Rutina nueva'} «${p.name}»`;
      h.querySelector('span').textContent = ` · pedida desde ${p.from}, ${new Date(p.at).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
      card.append(h, window.AsisChat.rutinaBody(p));
      if (p.gone) card.append(Object.assign(document.createElement('p'), { className: 'pend__warn', textContent: 'La rutina que se quería cambiar ya no existe: solo se puede rechazar.' }));
      const row = document.createElement('div');
      row.className = 'pend__acts';
      const note = Object.assign(document.createElement('p'), { className: 'pend__note' });
      note.setAttribute('role', 'status');
      const mk = (label, cls, type) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn ac__small ' + cls;
        b.textContent = label;
        b.addEventListener('click', () => {
          b.disabled = true;
          const reqId = request(type, { pid: p.pid });
          pendWait.set(reqId, (r) => { b.disabled = false; note.textContent = r.message || (type === 'asis_pend_test' && r.ok ? 'En marcha: míralo en el aviso de arriba.' : ''); });
        });
        row.append(b);
        return b;
      };
      if (!p.gone) mk('Aprobar', 'btn--main', 'asis_pend_ok');
      if (!p.gone) mk('Probar', '', 'asis_pend_test');
      mk('Rechazar', '', 'asis_pend_no');
      card.append(row, note);
      box.append(card);
    }
  }
  const pendWait = new Map();
  PC.on('asis_pendientes', (m) => renderPending(m.list || []));
  PC.on('asis_result', (m) => { const fn = pendWait.get(m.reqId); if (fn) { pendWait.delete(m.reqId); fn(m); } });

  // Al abrir la pestaña (y cada 10 s mientras está abierta: por si se abre o se cierra Ollama)
  const tab = $('tabAsis');
  const refresh = () => { if (tab.getAttribute('aria-selected') === 'true') PC.send({ type: 'asis_settings_get' }); };
  tab.addEventListener('click', refresh);
  setInterval(refresh, 10 * 1000);
  PC.on('offline', () => { st = null; });
})();
