// Ventana del ordenador, pestaña "Accesos": la misma lista que ven los móviles, para ratón y teclado.
// La lista manda desde el ordenador: aquí solo se pide guardar, y lo que llega es lo que se pinta.
(() => {
  const PC = window.PC;
  const I = window.PanelIcons;
  const $ = (id) => document.getElementById(id);

  const COLORS = { coral: '#ff5c4d', cielo: '#47c2ff', sol: '#ffc629', menta: '#3fe0a0', lila: '#b48cff', rosa: '#ff7ac6' };
  const TYPES = {
    folder: { label: 'Carpeta', icon: 'folder', empty: 'Todavía no has elegido ninguna carpeta.' },
    program: { label: 'Programa', icon: 'app', empty: 'Todavía no has elegido ningún programa.' },
    file: { label: 'Archivo', icon: 'file', empty: 'Todavía no has elegido ningún archivo.' },
    url: { label: 'Página web', icon: 'globe' },
  };
  const APP_PREFIX = 'shell:AppsFolder\\';
  const FIELDS = ['name', 'type', 'target', 'icon', 'color'];

  const grid = $('acGrid'), scroll = $('acScroll'), form = $('acForm');
  const nameIn = $('acName'), urlIn = $('acUrl');

  let items = [];
  let loaded = false;
  let dragging = false, dragMoved = false;

  // Editor
  let draft = null;      // lo que hay en el formulario (null = cerrado)
  let base = null;       // lo guardado cuando se abrió
  let editingId = null;  // null = acceso nuevo
  let iconTouched = false;
  let appName = '';      // nombre de la app elegida en la lista (su ruta no se entiende)
  let pending = null;    // { reqId, id, remove } mientras se guarda desde el editor
  let armed = null;      // qué botón pide un segundo clic: 'delete', 'close' o el id de otro acceso
  let armTimer = null;
  let reqSeq = 0, pickReq = 0, testReq = 0;

  const pick = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k]]));
  const same = (a, b) => FIELDS.every((k) => a[k] === b[k]);
  const dirty = () => !!draft && !same(draft, base);
  const newId = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 8);

  let toastTimer;
  function toast(text, kind) {
    const t = $('toast');
    t.textContent = text;
    t.className = 'toast' + (kind ? ' toast--' + kind : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'bad' ? 5500 : 2600);
  }

  // ---------- Cuadrícula ----------
  function render() {
    const focused = document.activeElement && grid.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    grid.textContent = '';
    $('acEmpty').hidden = !(loaded && !items.length);
    for (const it of items) grid.append(tileEl(it));
    if (focused) {
      const t = grid.querySelector(`[data-id="${focused}"]`);
      if (t) t.focus();
    }
  }

  function tileEl(it) {
    const el = document.createElement('div');
    el.className = 'tile' + (it.problem ? ' tile--bad' : '') + (it.id === editingId && draft ? ' selected' : '');
    el.dataset.id = it.id;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.style.setProperty('--c', COLORS[it.color] || COLORS.cielo);
    if (it.problem) el.title = it.problem;

    const badge = document.createElement('span');
    badge.className = 'tile__badge';
    badge.innerHTML = I.svg(it.icon, 30);
    const text = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'tile__name';
    name.textContent = it.name;
    text.append(name);
    if (it.type === 'rutina') { // marca para distinguir una rutina de un acceso normal
      const st = document.createElement('span');
      st.className = 'tile__steps';
      st.textContent = `▸ ${it.steps || 0} ${it.steps === 1 ? 'paso' : 'pasos'}`;
      text.append(st);
    }
    if (it.problem) {
      const warn = document.createElement('span');
      warn.className = 'tile__warn';
      warn.innerHTML = I.svg('warn', 16);
      warn.append(document.createTextNode('No se encuentra'));
      text.append(warn);
    }
    el.append(badge, text);
    return el;
  }

  function saveList(list) {
    const reqId = ++reqSeq;
    const clean = list.map((it) => ({ id: it.id, ...pick(it) }));
    return PC.send({ type: 'shortcuts_save', reqId, items: clean }) ? reqId : 0;
  }

  function reorder(next) {
    if (next.every((it, i) => it === items[i])) return;
    if (!saveList(next)) return toast('El panel está cerrado. No se ha guardado.', 'bad');
    items = next;
    render();
  }

  grid.addEventListener('click', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile || dragMoved) return;
    const it = items.find((i) => i.id === tile.dataset.id);
    if (it && it.type === 'rutina') { // las rutinas tienen su propio editor (pc/rutinas.js)
      if (dirty()) { requestOpen(it); return; }
      closeEditor();
      return window.PCRutinas && window.PCRutinas.open(it.target);
    }
    if (it) requestOpen(it);
  });

  grid.addEventListener('keydown', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return tile.click(); }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[e.key];
    if (!step || !e.ctrlKey) return;
    e.preventDefault();
    const from = items.findIndex((i) => i.id === tile.dataset.id);
    const to = Math.max(0, Math.min(items.length - 1, from + step));
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    reorder(next);
  });

  // Arrastrar con el ratón: empieza al mover unos píxeles, así un clic normal sigue editando
  grid.addEventListener('pointerdown', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile || e.button !== 0 || dragging) return;
    const r = tile.getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY;
    const gx = startX - r.left, gy = startY - r.top;
    dragMoved = false;

    const onMove = (ev) => {
      const x = ev.clientX, y = ev.clientY;
      if (!dragging) {
        if (Math.hypot(x - startX, y - startY) < 6) return;
        dragging = dragMoved = true;
        tile.classList.add('dragging');
      }
      const box = scroll.getBoundingClientRect();
      if (y < box.top + 40) scroll.scrollTop -= 12; else if (y > box.bottom - 40) scroll.scrollTop += 12;
      tile.style.transform = 'none';
      const hit = [...grid.querySelectorAll('.tile:not(.dragging)')].find((s) => {
        const b = s.getBoundingClientRect();
        return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
      });
      if (hit) {
        if (tile.compareDocumentPosition(hit) & Node.DOCUMENT_POSITION_FOLLOWING) hit.after(tile);
        else hit.before(tile);
      }
      const n = tile.getBoundingClientRect();
      tile.style.transform = `translate(${x - gx - n.left}px, ${y - gy - n.top}px) scale(1.05)`;
    };
    const end = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      dragging = false;
      setTimeout(() => { dragMoved = false; }, 0);
      // Se ordena la lista de AHORA según lo que se ve (pudo llegar un cambio del móvil a medias)
      const order = [...grid.querySelectorAll('.tile')].map((t) => t.dataset.id);
      const at = (it) => { const i = order.indexOf(it.id); return i < 0 ? order.length : i; };
      reorder(items.slice().sort((a, b) => at(a) - at(b)));
      render();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });

  // ---------- Editor ----------
  $('acIcons').innerHTML = I.CHOOSABLE.map((k) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}">${I.svg(k, 22)}</button>`).join('');
  $('acColors').innerHTML = Object.entries(COLORS).map(([k, hex]) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}" style="--c:${hex}"></button>`).join('');

  function disarm() {
    armed = null;
    clearTimeout(armTimer);
    $('acDelete').textContent = 'Quitar';
    $('acDelete').classList.remove('armed');
    $('acCancel').textContent = 'Cerrar';
    if (draft) setNote('');
  }
  function arm(what) {
    disarm();
    armed = what;
    armTimer = setTimeout(disarm, 4000);
  }
  function setNote(text) {
    $('acNote').textContent = text;
    $('acNote').hidden = !text;
  }

  // Cambiar a otro acceso con cambios sin guardar pide un segundo clic
  function requestOpen(item) {
    if (item && draft && item.id === editingId) return;
    const key = item ? item.id : 'new';
    if (dirty() && armed !== key) {
      arm(key);
      return setNote('Tienes cambios sin guardar. Haz clic otra vez para descartarlos.');
    }
    openEditor(item);
    if (!item) nameIn.focus();
  }

  function openEditor(item) {
    disarm();
    editingId = item ? item.id : null;
    base = item ? pick(item) : { name: '', type: 'folder', target: '', icon: 'folder', color: 'cielo' };
    draft = { ...base };
    iconTouched = !!item;
    appName = '';
    pending = null;
    pickReq = testReq = 0;
    setNote('');
    $('acError').textContent = '';
    $('acTitle').textContent = item ? 'Editar acceso' : 'Nuevo acceso';
    nameIn.value = draft.name;
    urlIn.value = draft.type === 'url' ? draft.target : '';
    if (window.PCRutinas) window.PCRutinas.close();
    $('acIdle').hidden = true;
    form.hidden = false;
    sync();
    render();
  }

  function closeEditor() {
    disarm();
    draft = base = editingId = pending = null;
    form.hidden = true;
    $('acIdle').hidden = false;
    render();
  }
  window.PCAccesos = {
    close: () => { if (draft) closeEditor(); },
    pickApp: (cb) => { appPick = cb; openApps(); }, // para «Proponérmela cuando se abra…»
  };

  function sync() {
    for (const b of $('acType').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.type));
    const isUrl = draft.type === 'url';
    $('acTargetUrl').hidden = !isUrl;
    $('acTargetPath').hidden = isUrl;
    if (!isUrl) {
      $('acTargetLabel').textContent = TYPES[draft.type].label;
      const isApp = draft.target.startsWith(APP_PREFIX);
      $('acPath').textContent = !draft.target ? TYPES[draft.type].empty
        : isApp ? `Aplicación instalada: ${appName || draft.name || draft.target.slice(APP_PREFIX.length)}` : draft.target;
      $('acPath').classList.toggle('set', !!draft.target);
      $('acApps').hidden = draft.type !== 'program';
    }
    for (const b of $('acIcons').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.icon));
    for (const b of $('acColors').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.color));
    $('acIcons').style.setProperty('--sel', COLORS[draft.color]);

    const saved = !!editingId && items.some((i) => i.id === editingId);
    $('acDelete').hidden = !saved;
    $('acTest').hidden = !saved;
    // "Probar" abre lo que está guardado: con cambios a medias confundiría
    $('acTest').disabled = dirty();
    $('acTest').title = dirty() ? 'Guarda primero para probarlo' : 'Abrirlo ahora en este ordenador';
    $('acSave').disabled = !!pending;
  }

  function edited() {
    $('acError').textContent = '';
    disarm();
    sync();
  }

  $('acNew').addEventListener('click', () => requestOpen(null));
  nameIn.addEventListener('input', () => { draft.name = nameIn.value; edited(); });
  urlIn.addEventListener('input', () => { draft.target = urlIn.value; edited(); });
  $('acType').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.v === draft.type) return;
    draft.type = b.dataset.v;
    draft.target = draft.type === base.type ? base.target : '';
    urlIn.value = draft.type === 'url' ? draft.target : '';
    if (!iconTouched) draft.icon = TYPES[draft.type].icon;
    pickReq = 0;
    edited();
  });
  $('acIcons').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) { draft.icon = b.dataset.v; iconTouched = true; edited(); }
  });
  $('acColors').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) { draft.color = b.dataset.v; edited(); }
  });

  function chosen(target, name) {
    draft.target = target;
    if (!draft.name.trim() && name) { draft.name = name.slice(0, 30); nameIn.value = draft.name; }
    edited();
  }

  // ---------- Selector de Windows ----------
  $('acBrowse').addEventListener('click', () => {
    pickReq = ++reqSeq;
    if (!PC.send({ type: 'pick_path', reqId: pickReq, kind: draft.type })) return toast('El panel está cerrado.', 'bad');
    toast('Se abre el selector de Windows. Si no lo ves, mira en la barra de tareas.');
  });
  PC.on('picked', (m) => {
    if (m.reqId !== pickReq || !draft) return; // se cambió de acceso mientras tanto
    $('toast').hidden = true;
    if (m.busy) return toast('Ya hay un selector abierto.', 'bad');
    if (!m.path) return;
    const last = m.path.replace(/\\+$/, '').split('\\').pop();
    chosen(m.path, draft.type === 'folder' ? last : last.replace(/\.[^.]+$/, ''));
  });

  // ---------- Aplicaciones instaladas ----------
  const dlg = $('appsDialog'), search = $('appsSearch'), appsList = $('appsList'), appsMsg = $('appsMsg');
  let apps = null, appsReq = 0;
  const plain = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  let appPick = null; // si la pide el editor de rutinas: a quién darle la app elegida
  function openApps() {
    search.value = '';
    appsReq = ++reqSeq;
    dlg.showModal();
    search.focus();
    renderApps();
    if (!PC.send({ type: 'apps_get', reqId: appsReq })) appsMsg.textContent = 'El panel está cerrado.';
  }
  $('acApps').addEventListener('click', () => { appPick = null; openApps(); });
  function renderApps() {
    appsList.textContent = '';
    if (!apps) { appsMsg.textContent = 'Leyendo…'; return; }
    const q = plain(search.value.trim());
    const found = apps.filter((a) => plain(a.name).includes(q));
    appsMsg.textContent = found.length ? '' : 'No hay ninguna aplicación con ese nombre.';
    for (const a of found) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pk-item';
      const ic = document.createElement('span');
      ic.className = 'pk-item__ic';
      ic.innerHTML = I.svg('app', 22);
      const name = document.createElement('span');
      name.className = 'pk-item__name';
      name.textContent = a.name;
      b.append(ic, name);
      b.addEventListener('click', () => {
        dlg.close();
        if (appPick) { const cb = appPick; appPick = null; return cb(a); }
        appName = a.name;
        chosen(a.path, a.name);
      });
      appsList.append(b);
    }
  }
  search.addEventListener('input', renderApps);
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = appsList.querySelector('button');
    if (first) first.click();
  });
  $('appsClose').addEventListener('click', () => dlg.close());
  PC.on('apps', (m) => {
    if (m.reqId !== appsReq) return;
    apps = m.apps;
    renderApps();
  });

  // ---------- Guardar, probar, quitar ----------
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (pending) return;
    const name = draft.name.trim(), target = draft.target.trim();
    const error = !name ? 'Ponle un nombre al acceso.'
      : !target ? (draft.type === 'url' ? 'Escribe la dirección de la página.' : 'Elige qué se abre.') : '';
    if (error) return void ($('acError').textContent = error);
    const id = editingId || newId();
    const entry = { id, ...pick(draft), name, target };
    // Si mientras tanto lo quitaron desde el móvil, gana este último cambio: vuelve a la lista
    const list = items.some((i) => i.id === id) ? items.map((i) => (i.id === id ? entry : i)) : [...items, entry];
    const reqId = saveList(list);
    if (!reqId) return void ($('acError').textContent = 'El panel está cerrado. No se ha guardado.');
    pending = { reqId, id };
    sync();
  });
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 's' && draft && !$('viewShortcuts').hidden) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  $('acDelete').addEventListener('click', () => {
    if (armed !== 'delete') {
      arm('delete');
      $('acDelete').textContent = '¿Seguro? Pulsa otra vez';
      $('acDelete').classList.add('armed');
      return;
    }
    disarm();
    const reqId = saveList(items.filter((i) => i.id !== editingId));
    if (!reqId) return void ($('acError').textContent = 'El panel está cerrado. No se ha guardado.');
    pending = { reqId, id: editingId, remove: true };
    sync();
  });

  $('acCancel').addEventListener('click', () => {
    if (dirty() && armed !== 'close') {
      arm('close');
      $('acCancel').textContent = 'Descartar cambios';
      return;
    }
    closeEditor();
  });

  $('acTest').addEventListener('click', () => {
    testReq = ++reqSeq;
    if (!PC.send({ type: 'shortcuts_test', reqId: testReq, id: editingId })) toast('El panel está cerrado.', 'bad');
  });
  PC.on('test_result', (m) => {
    if (m.reqId !== testReq) return;
    toast(m.ok ? `${m.name}: abierto` : m.message, m.ok ? 'ok' : 'bad');
    if (m.missing) PC.send({ type: 'shortcuts_get' });
  });

  // ---------- Lo que llega del ordenador ----------
  PC.on('shortcuts', (m) => {
    items = m.items || [];
    loaded = true;
    if (draft && editingId && !pending) {
      const now = items.find((i) => i.id === editingId);
      if (!now) {
        if (dirty()) setNote('Este acceso se ha quitado desde otro sitio. Si guardas, vuelve a aparecer.');
        else closeEditor();
      } else if (!same(now, base)) {
        if (dirty()) {
          base = pick(now);
          setNote('Este acceso también se ha cambiado desde otro sitio. Si guardas, se queda lo tuyo.');
        } else openEditor(now);
      }
    }
    if (draft) sync();
    if (!dragging) render();
  });

  PC.on('shortcuts_saved', (m) => {
    if (!pending || m.reqId !== pending.reqId) return;
    const { id, remove } = pending;
    pending = null;
    const it = items.find((i) => i.id === id);
    if (remove || !it) {
      closeEditor();
      toast('Acceso quitado. En el ordenador no se ha borrado nada.', 'ok');
    } else {
      openEditor(it); // tal como ha quedado guardado (p. ej. la web con su https://)
      toast('Guardado. Ya está en tus móviles.', 'ok');
    }
  });

  PC.on('shortcuts_error', (m) => {
    if (pending && m.reqId === pending.reqId) {
      pending = null;
      sync();
      $('acError').textContent = m.message;
    } else {
      toast(m.message, 'bad');
      PC.send({ type: 'shortcuts_get' });
    }
  });

  PC.on('pc_error', (m) => {
    if (m.request === 'apps_get') appsMsg.textContent = 'No se ha podido leer la lista de aplicaciones.';
    else toast(m.message, 'bad');
    if (pending && m.reqId === pending.reqId) { pending = null; sync(); }
  });

  PC.on('offline', () => {
    if (pending) {
      pending = null;
      $('acError').textContent = 'El panel está cerrado. Puede que no se haya guardado.';
      sync();
    }
    if (dlg.open) dlg.close();
  });
})();
