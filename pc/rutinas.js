// Ventana del ordenador: rutinas (crear, editar, probar paso a paso, parar y contestar preguntas).
// Las rutinas SOLO se crean aquí; el servidor (lib/rutinas.js) vuelve a validar todo antes de guardar.
(() => {
  const PC = window.PC;
  const I = window.PanelIcons;
  const $ = (id) => document.getElementById(id);
  const COLORS = { coral: '#ff5c4d', cielo: '#47c2ff', sol: '#ffc629', menta: '#3fe0a0', lila: '#b48cff', rosa: '#ff7ac6' };
  const LABEL = {
    abrir: 'Abrir', esperar_programa: 'Esperar a un programa', esperar_ventana: 'Esperar a una ventana',
    preguntar: 'Preguntar en el móvil', avisar: 'Avisar en el móvil', esperar: 'Esperar', musica: 'Música',
  };
  const KINDS = { program: 'Programa', folder: 'Carpeta', url: 'Web', file: 'Archivo' };
  const NEW = {
    abrir: () => ({ type: 'abrir', kind: 'program', target: '', args: '' }),
    esperar_programa: () => ({ type: 'esperar_programa', name: '', timeout: 60 }),
    esperar_ventana: () => ({ type: 'esperar_ventana', title: '', timeout: 60 }),
    preguntar: () => ({ type: 'preguntar', text: '', options: [{ label: 'Sí', go: 'seguir' }, { label: 'No', go: 'cancelar' }], timeout: 120 }),
    avisar: () => ({ type: 'avisar', text: '' }),
    esperar: () => ({ type: 'esperar', seconds: 3 }),
    musica: () => ({ type: 'musica', accion: 'volumen', nivel: 30 }),
  };

  const form = $('rtForm'), stepsEl = $('rtSteps');
  let list = [], templates = [], draft = null, savedJson = '', run = null, seq = 0, pickFor = null, delArmed = false;
  const waiting = new Map();
  const newId = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 8);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function toast(text, kind) {
    const t = $('toast');
    t.textContent = text;
    t.className = 'toast' + (kind ? ' toast--' + kind : '');
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, kind === 'bad' ? 5500 : 2600);
  }
  function ask(msg) {
    return new Promise((resolve) => {
      const reqId = 'rt' + (++seq);
      waiting.set(reqId, resolve);
      if (!PC.send({ ...msg, reqId })) { waiting.delete(reqId); resolve({ type: 'rutina_error', message: 'El panel está cerrado.' }); }
    });
  }
  for (const t of ['rutina_saved', 'rutina_error', 'rutina_started', 'pc_error']) {
    PC.on(t, (m) => { const fn = waiting.get(m.reqId); if (fn) { waiting.delete(m.reqId); fn(m); } });
  }
  PC.on('rutinas_full', (m) => { list = m.list || []; templates = m.templates || []; });
  PC.on('state', () => { if (!list.length) PC.send({ type: 'rutinas_get' }); });
  setTimeout(() => PC.send({ type: 'rutinas_get' }), 300);

  // ---------- Abrir y cerrar el editor ----------
  $('rtIcons').innerHTML = I.CHOOSABLE.map((k) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}">${I.svg(k, 22)}</button>`).join('');
  $('rtColors').innerHTML = Object.entries(COLORS).map(([k, hex]) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}" style="--c:${hex}"></button>`).join('');

  function open(id) {
    const r = id ? list.find((x) => x.id === id) : null;
    if (id && !r) return toast('Esa rutina ya no existe.', 'bad');
    if (window.PCAccesos) window.PCAccesos.close();
    draft = r ? JSON.parse(JSON.stringify(r)) : { id: newId(), name: '', icon: 'bolt', color: 'lila', steps: [], isNew: true };
    savedJson = JSON.stringify(clean(draft));
    $('rtTitle').textContent = r ? 'Editar rutina' : 'Nueva rutina';
    $('rtError').textContent = '';
    $('rtName').value = draft.name;
    $('rtDelete').hidden = !r;
    disarmDelete();
    // Plantillas, solo al crear: se copian y luego se editan
    $('rtTemplates').hidden = !!r || !templates.length;
    $('rtTemplates').innerHTML = templates.map((t) => `<button type="button" class="btn" data-tpl="${esc(t.key)}" title="${esc(t.description)}">Plantilla: ${esc(t.name)}</button>`).join('');
    $('acIdle').hidden = true;
    $('acForm').hidden = true;
    form.hidden = false;
    render();
    $('rtName').focus();
  }
  function close() {
    draft = null;
    form.hidden = true;
    if ($('acForm').hidden) $('acIdle').hidden = false;
  }
  $('rtNew').addEventListener('click', () => open(null));
  $('rtClose').addEventListener('click', close);
  $('rtTemplates').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl]');
    const t = b && templates.find((x) => x.key === b.dataset.tpl);
    if (!t || !draft) return;
    draft.name = t.name; draft.icon = t.icon; draft.color = t.color;
    draft.steps = JSON.parse(JSON.stringify(t.steps)).map((s) => ({ ...NEW[s.type](), ...s }));
    $('rtName').value = draft.name;
    render();
  });
  window.PCRutinas = { open, close, get dirty() { return !!draft && JSON.stringify(clean(draft)) !== savedJson; } };

  // ---------- Pintar el editor ----------
  function clean(d) {
    return {
      id: d.id, name: d.name, icon: d.icon, color: d.color,
      steps: d.steps.map((s) => {
        const o = { ...s };
        if (o.type === 'abrir' && (o.kind !== 'program' || !o.args)) delete o.args;
        return o;
      }),
    };
  }

  function goOptions(i, value) {
    const base = [['seguir', 'Seguir con el siguiente'], ['terminar', 'Terminar (bien)'], ['cancelar', 'Cancelar la rutina']];
    for (let n = i + 2; n <= draft.steps.length; n++) base.push([String(n), `Saltar al paso ${n}`]);
    return base.map(([v, t]) => `<option value="${v}"${String(value) === v ? ' selected' : ''}>${t}</option>`).join('');
  }

  function fields(s, i) {
    switch (s.type) {
      case 'abrir': return `
        <label>Qué se abre<select data-f="kind">${Object.entries(KINDS).map(([k, t]) => `<option value="${k}"${s.kind === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        ${s.kind === 'url'
          ? `<label>Dirección de la web<input data-f="target" type="url" value="${esc(s.target)}" placeholder="https://…"></label>`
          : `<div class="full"><p class="rs__path">${esc(s.target) || 'Todavía no has elegido nada.'}</p><button type="button" class="btn" data-pick="${i}">Examinar…</button></div>`}
        ${s.kind === 'program' ? `<label class="full">Argumentos (opcional)<input data-f="args" type="text" maxlength="200" value="${esc(s.args)}" placeholder="por ejemplo --launch-product=valorant"><span class="rs__hint">Solo letras, números, espacios y - = . , : / \\ @ + # (sin comillas ni símbolos raros).</span></label>` : ''}`;
      case 'esperar_programa': return `
        <label>Nombre del programa<input data-f="name" type="text" maxlength="60" value="${esc(s.name)}" placeholder="notepad"></label>
        <label>Tiempo máximo (s)<input data-f="timeout" type="number" min="1" max="300" value="${esc(s.timeout)}"></label>`;
      case 'esperar_ventana': return `
        <label>El título contiene<input data-f="title" type="text" maxlength="80" value="${esc(s.title)}" placeholder="Bloc de notas"></label>
        <label>Tiempo máximo (s)<input data-f="timeout" type="number" min="1" max="300" value="${esc(s.timeout)}"></label>`;
      case 'preguntar': return `
        <label class="full">Pregunta<input data-f="text" type="text" maxlength="120" value="${esc(s.text)}" placeholder="¿Configurar los gráficos?"></label>
        ${s.options.map((o, k) => `<div class="full rs__opt">
          <label>Botón ${k + 1}<input data-o="${k}" data-of="label" type="text" maxlength="20" value="${esc(o.label)}"></label>
          <label>Y luego<select data-o="${k}" data-of="go">${goOptions(i, o.go)}</select></label>
          <button type="button" class="btn" data-odel="${k}" ${s.options.length < 2 ? 'disabled' : ''} aria-label="Quitar el botón ${k + 1}">✕</button>
        </div>`).join('')}
        ${s.options.length < 3 ? '<button type="button" class="btn full" data-oadd>Añadir botón</button>' : ''}
        <label>Si nadie contesta en (s), se cancela<input data-f="timeout" type="number" min="10" max="600" value="${esc(s.timeout)}"></label>`;
      case 'avisar': return `<label class="full">Aviso<input data-f="text" type="text" maxlength="120" value="${esc(s.text)}" placeholder="Ya puedes jugar"></label>`;
      case 'esperar': return `<label>Segundos<input data-f="seconds" type="number" min="1" max="120" value="${esc(s.seconds)}"></label>`;
      case 'musica': return `
        <label>Qué hacer<select data-f="accion">${[['pausar', 'Pausar'], ['seguir', 'Seguir'], ['volumen', 'Poner el volumen']].map(([v, t]) => `<option value="${v}"${s.accion === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        ${s.accion === 'volumen' ? `<label>Volumen (%)<input data-f="nivel" type="number" min="0" max="100" value="${esc(s.nivel)}"></label>` : ''}`;
      default: return '';
    }
  }

  function render() {
    if (!draft) return;
    for (const b of $('rtIcons').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.icon));
    for (const b of $('rtColors').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.color));
    $('rtIcons').style.setProperty('--sel', COLORS[draft.color]);
    $('rtCount').textContent = `(${draft.steps.length} de 20)`;
    $('rtAdd').disabled = draft.steps.length >= 20;
    stepsEl.innerHTML = draft.steps.map((s, i) => `
      <li class="rs${run && run.id === draft.id && run.step === i + 1 ? ' is-now' : ''}" data-i="${i}" data-n="${i + 1}" draggable="true">
        <div class="rs__head"><b>${LABEL[s.type] || s.type}</b>
          <button type="button" data-up="${i}" ${i ? '' : 'disabled'} aria-label="Subir el paso ${i + 1}">↑</button>
          <button type="button" data-down="${i}" ${i < draft.steps.length - 1 ? '' : 'disabled'} aria-label="Bajar el paso ${i + 1}">↓</button>
          <button type="button" class="rs__del" data-del="${i}" aria-label="Quitar el paso ${i + 1}">✕</button>
        </div>
        <div class="rs__grid">${fields(s, i)}</div>
      </li>`).join('') || '<li class="rs__hint">Todavía no hay pasos. Elige uno abajo y pulsa «Añadir».</li>';
    $('rtTest').disabled = !!run;
  }

  $('rtName').addEventListener('input', () => { if (draft) draft.name = $('rtName').value; });
  $('rtIcons').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && draft) { draft.icon = b.dataset.v; render(); } });
  $('rtColors').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && draft) { draft.color = b.dataset.v; render(); } });
  $('rtAdd').addEventListener('click', () => {
    if (!draft || draft.steps.length >= 20) return;
    draft.steps.push(NEW[$('rtAddType').value]());
    render();
    stepsEl.lastElementChild.scrollIntoView({ block: 'nearest' });
  });

  // Cambios en los campos de un paso
  stepsEl.addEventListener('input', (e) => {
    const li = e.target.closest('.rs'); if (!li || !draft) return;
    const s = draft.steps[Number(li.dataset.i)];
    const el = e.target;
    if (el.dataset.f) s[el.dataset.f] = el.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value;
    if (el.dataset.o !== undefined) s.options[Number(el.dataset.o)][el.dataset.of] = el.value;
  });
  stepsEl.addEventListener('change', (e) => {
    const el = e.target;
    if (el.tagName === 'SELECT' && el.dataset.f) { // cambiar el tipo de "abrir" o la acción de música repinta
      const s = draft.steps[Number(el.closest('.rs').dataset.i)];
      if (el.dataset.f === 'kind') { s.target = ''; s.args = ''; }
      render();
    }
  });
  stepsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !draft) return;
    const steps = draft.steps;
    const li = b.closest('.rs'); const i = li ? Number(li.dataset.i) : -1;
    if (b.dataset.up) { steps.splice(i - 1, 0, ...steps.splice(i, 1)); fixJumps(); return render(); }
    if (b.dataset.down) { steps.splice(i + 1, 0, ...steps.splice(i, 1)); fixJumps(); return render(); }
    if (b.dataset.del !== undefined) { steps.splice(i, 1); fixJumps(); return render(); }
    if (b.dataset.oadd !== undefined) { steps[i].options.push({ label: '', go: 'seguir' }); return render(); }
    if (b.dataset.odel !== undefined) { steps[i].options.splice(Number(b.dataset.odel), 1); return render(); }
    if (b.dataset.pick !== undefined) {
      pickFor = { reqId: 'pk' + (++seq), i };
      if (!PC.send({ type: 'pick_path', reqId: pickFor.reqId, kind: steps[i].kind })) return toast('El panel está cerrado.', 'bad');
      toast('Se abre el selector de Windows. Si no lo ves, mira en la barra de tareas.');
    }
  });
  PC.on('picked', (m) => {
    if (!pickFor || m.reqId !== pickFor.reqId || !draft) return;
    const i = pickFor.i;
    pickFor = null;
    $('toast').hidden = true;
    if (m.busy) return toast('Ya hay un selector abierto.', 'bad');
    if (m.path && draft.steps[i]) { draft.steps[i].target = m.path; render(); }
  });
  // Tras mover o quitar pasos, un salto que ya no apunta hacia delante vuelve a "seguir"
  function fixJumps() {
    draft.steps.forEach((s, i) => {
      if (s.type !== 'preguntar') return;
      for (const o of s.options) if (/^\d+$/.test(String(o.go)) && (Number(o.go) <= i + 1 || Number(o.go) > draft.steps.length)) o.go = 'seguir';
    });
  }

  // Reordenar arrastrando
  let dragFrom = null;
  stepsEl.addEventListener('dragstart', (e) => {
    const li = e.target.closest('.rs'); if (!li || ['INPUT', 'SELECT'].includes(document.activeElement.tagName) && li.contains(document.activeElement)) return e.preventDefault();
    dragFrom = Number(li.dataset.i);
    li.classList.add('is-drag');
    e.dataTransfer.effectAllowed = 'move';
  });
  stepsEl.addEventListener('dragover', (e) => { if (dragFrom !== null) e.preventDefault(); });
  stepsEl.addEventListener('drop', (e) => {
    e.preventDefault();
    const li = e.target.closest('.rs');
    if (dragFrom === null || !li) return;
    const to = Number(li.dataset.i);
    draft.steps.splice(to, 0, ...draft.steps.splice(dragFrom, 1));
    dragFrom = null;
    fixJumps();
    render();
  });
  stepsEl.addEventListener('dragend', () => { dragFrom = null; render(); });

  // ---------- Guardar, probar, quitar ----------
  async function save() {
    if (!draft) return false;
    $('rtError').textContent = 'Guardando…';
    const r = await ask({ type: 'rutina_save', rutina: clean(draft), addTile: !!draft.isNew });
    if (r.type !== 'rutina_saved') { $('rtError').textContent = r.message || 'No se ha podido guardar.'; return false; }
    $('rtError').textContent = '';
    draft.isNew = false;
    savedJson = JSON.stringify(clean(draft));
    $('rtTitle').textContent = 'Editar rutina';
    $('rtDelete').hidden = false;
    $('rtTemplates').hidden = true;
    toast('Rutina guardada. Ya está en la cuadrícula de accesos.', 'ok');
    return true;
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  $('rtTest').addEventListener('click', async () => {
    if (!draft) return;
    if (JSON.stringify(clean(draft)) !== savedJson || draft.isNew) { if (!(await save())) return; }
    const r = await ask({ type: 'rutina_test', id: draft.id });
    if (r.type === 'rutina_started' && !r.ok) toast(r.message, 'bad');
  });
  function disarmDelete() { delArmed = false; $('rtDelete').textContent = 'Quitar'; $('rtDelete').classList.remove('armed'); }
  $('rtDelete').addEventListener('click', async () => {
    if (!draft) return;
    if (!delArmed) { delArmed = true; $('rtDelete').textContent = '¿Quitar la rutina? Otra vez'; $('rtDelete').classList.add('armed'); setTimeout(disarmDelete, 4000); return; }
    disarmDelete();
    await ask({ type: 'rutina_delete', id: draft.id });
    toast('Rutina quitada. En tu ordenador no se ha borrado nada.', 'ok');
    close();
  });

  // ---------- Rutina en marcha: aviso arriba, Parar, y preguntas si la lanzó esta ventana ----------
  const banner = $('rtBanner');
  PC.on('rutina_estado', (m) => {
    run = m.running ? m : null;
    banner.hidden = !run;
    if (run) {
      $('rtBannerTitle').textContent = `Rutina «${run.name}» en marcha (paso ${run.step} de ${run.total})`;
      $('rtBannerStep').textContent = `${run.label}${run.origin ? ` · la lanzó ${run.origin}` : ''}`;
    } else {
      $('rtBannerQ').hidden = true;
    }
    render();
  });
  $('rtBannerStop').addEventListener('click', () => PC.send({ type: 'rutina_parar' }));
  PC.on('rutina_pregunta', (m) => {
    const q = $('rtBannerQ');
    q.hidden = false;
    q.innerHTML = `<p>${esc(m.text)}</p><div>${m.options.map((o, k) => `<button type="button" class="btn${k ? '' : ' btn--main'}" data-ans="${k}">${esc(o)}</button>`).join('')}</div>`;
    q.dataset.run = m.runId;
  });
  $('rtBannerQ').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ans]'); if (!b) return;
    PC.send({ type: 'rutina_respuesta', runId: Number($('rtBannerQ').dataset.run), option: Number(b.dataset.ans) });
    $('rtBannerQ').hidden = true;
  });
  PC.on('rutina_pregunta_fin', () => { $('rtBannerQ').hidden = true; });
  PC.on('rutina_aviso', (m) => {
    const el = $('rtBannerMsg');
    el.textContent = m.text;
    el.classList.toggle('is-uac', !!m.uac);
    el.hidden = false;
    if (!m.uac) toast(m.text, 'ok'); // por si la rutina acaba enseguida y se quita el aviso de arriba
  });
  PC.on('rutina_fin', (m) => {
    $('rtBannerMsg').hidden = true;
    setTimeout(() => toast(m.message, m.ok ? 'ok' : 'bad'), 2200);
  });
})();
