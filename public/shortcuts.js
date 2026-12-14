// Accesos rápidos: cuadrícula de botones, modo Editar, editor y explorador de carpetas del portátil.
(() => {
  const P = window.Panel;
  const I = window.PanelIcons;
  const $ = (id) => document.getElementById(id);

  const COLORS = { coral: '#ff5c4d', cielo: '#47c2ff', sol: '#ffc629', menta: '#3fe0a0', lila: '#b48cff', rosa: '#ff7ac6' };
  const TYPES = {
    folder: { label: 'Carpeta', icon: 'folder', pick: 'Elegir carpeta en el portátil', filter: 'dirs' },
    program: { label: 'Programa', icon: 'app', pick: 'Elegir programa en el portátil', filter: 'program' },
    file: { label: 'Archivo', icon: 'file', pick: 'Elegir archivo en el portátil', filter: 'file' },
    url: { label: 'Página web', icon: 'globe' },
    rutina: { label: 'Rutina', icon: 'bolt' }, // se crean en el ordenador; aquí solo se elige cuál
  };
  let rutinas = []; // las que hay en el ordenador (nombre, aspecto y nº de pasos)
  P.on('rutinas', (m) => { rutinas = m.list || []; if (draft && draft.type === 'rutina') syncForm(); });

  const screen = $('screenShortcuts'), grid = $('scGrid'), empty = $('scEmpty'), hint = $('scHint'), editBtn = $('scEdit');
  const editor = $('editor'), form = $('edForm');
  const picker = $('picker');

  let items = [];
  let loaded = false;
  let editing = false;
  let quickArmed = null, quickTimer = null; // acceso con el "✕" pulsado una vez (pide confirmar)
  let dragging = false;
  let dragMoved = false;

  // ---------- Avisos breves ----------
  let toastTimer;
  function toast(text, kind) {
    const t = $('toast');
    t.textContent = text;
    t.className = 'toast' + (kind ? ' toast--' + kind : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'bad' ? 5500 : 2600);
  }

  P.toast = toast; // también lo usan las pegatinas NFC (nfc.js)

  // Botón "Atrás": las capas se gestionan en app.js (compartidas con la música)
  const openLayer = (fn) => P.openLayer(fn);
  const closeLayer = () => P.closeLayer();

  // ---------- Pantalla principal ----------
  $('openShortcuts').addEventListener('click', () => {
    P.show('shortcuts');
    openLayer(() => { setEditing(false); P.show('panel'); });
    requestList();
    render();
  });
  $('scBack').addEventListener('click', closeLayer);

  function requestList() { P.send({ type: 'shortcuts_get' }); }

  P.on('ready', () => { if (P.screen === 'shortcuts') requestList(); });
  P.on('reset', () => {
    // Se cambia de ordenador: sus accesos son otros
    items = [];
    loaded = false;
    pendingSave = false;
    $('toast').hidden = true;
    editor.hidden = true;
    picker.hidden = true;
    setEditing(false);
  });

  P.on('shortcuts', (m) => {
    items = m.items || [];
    loaded = true;
    if (!dragging) render();
    if (pendingSave) { pendingSave = false; closeLayer(); } // "Atrás" cierra el editor
  });

  P.on('shortcuts_error', (m) => {
    if (pendingSave) {
      pendingSave = false;
      $('edSave').disabled = false;
      $('edError').textContent = m.message;
    } else {
      toast(m.message, 'bad');
      requestList();
    }
  });

  P.on('error', (m) => toast(m.message || 'Ha ocurrido un error.', 'bad'));

  P.on('run_result', (m) => {
    if (m.rutina) { if (!m.ok) toast(m.message, 'bad'); return; } // la tarjeta de abajo cuenta cómo va
    if (m.ok) toast(`${m.name}: abierto en el portátil`, 'ok');
    else { toast(m.message, 'bad'); if (m.missing) requestList(); }
  });

  function setEditing(on) {
    editing = on;
    quickArmed = null;
    editBtn.textContent = on ? 'Listo' : 'Editar';
    editBtn.classList.toggle('on', on);
    editBtn.setAttribute('aria-pressed', String(on));
    render();
  }
  editBtn.addEventListener('click', () => setEditing(!editing));

  function render() {
    grid.textContent = '';
    grid.classList.toggle('editing', editing);
    hint.hidden = !editing;
    empty.hidden = !(loaded && items.length === 0 && !editing);
    for (const it of items) grid.append(tileEl(it));
    if (editing) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'addtile';
      add.dataset.add = '1';
      add.innerHTML = `${I.svg('plus', 32)}<span>Añadir acceso</span>`;
      grid.append(add);
    }
  }

  function tileEl(it) {
    const el = document.createElement('div');
    el.className = 'tile' + (it.problem ? ' tile--bad' : '');
    el.dataset.id = it.id;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.style.setProperty('--c', COLORS[it.color] || COLORS.cielo);
    if (it.problem) el.title = it.problem;

    const badge = document.createElement('span');
    badge.className = 'tile__badge';
    badge.innerHTML = I.svg(it.icon, 30);

    const text = document.createElement('span');
    text.className = 'tile__text';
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

    const grip = document.createElement('span');
    grip.className = 'tile__grip';
    grip.setAttribute('aria-hidden', 'true');
    grip.innerHTML = I.svg('grip', 26);

    el.append(badge, text, grip);

    // En modo editar: quitar el acceso directamente (pide tocar dos veces)
    if (editing) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'tile__del' + (quickArmed === it.id ? ' armed' : '');
      del.setAttribute('aria-label', quickArmed === it.id ? `Confirmar: quitar «${it.name}»` : `Quitar «${it.name}»`);
      if (quickArmed === it.id) del.textContent = `¿Quitar «${it.name}»? Toca otra vez`;
      else del.innerHTML = I.svg('close', 22);
      el.append(del);
    }
    return el;
  }

  function quickDelete(id) {
    clearTimeout(quickTimer);
    const it = items.find((i) => i.id === id);
    if (!it) return;
    if (quickArmed !== id) {
      quickArmed = id;
      quickTimer = setTimeout(() => { quickArmed = null; if (editing) render(); }, 4000);
      render();
      const again = grid.querySelector('.tile__del.armed');
      if (again) again.focus();
      return;
    }
    quickArmed = null;
    if (saveItems(items.filter((i) => i.id !== id))) toast(`«${it.name}» quitado. En el portátil no se ha borrado nada.`, 'ok');
    render();
  }

  grid.addEventListener('click', (e) => {
    const del = e.target.closest('.tile__del');
    if (del) return quickDelete(del.closest('.tile').dataset.id);
    if (e.target.closest('.tile__grip') || dragMoved) return;
    if (e.target.closest('[data-add]')) return openEditor(null);
    const tile = e.target.closest('.tile');
    if (!tile) return;
    const it = items.find((i) => i.id === tile.dataset.id);
    if (!it) return;
    if (editing) openEditor(it);
    else run(it);
  });
  grid.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('tile')) { e.preventDefault(); e.target.click(); }
  });

  function run(it) {
    if (!P.send({ type: 'run', id: it.id })) return toast('Sin conexión con el portátil.', 'bad');
    if (navigator.vibrate) navigator.vibrate(12);
    if (it.type !== 'rutina') toast(`Abriendo ${it.name}…`);
  }

  function saveItems(list) {
    items = list;
    const clean = list.map(({ problem, ...rest }) => rest);
    if (!P.send({ type: 'shortcuts_save', items: clean })) {
      toast('Sin conexión con el portátil. No se ha guardado.', 'bad');
      return false;
    }
    return true;
  }

  // ---------- Reordenar arrastrando ----------
  grid.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.tile__grip');
    if (!grip || !editing || dragging) return;
    e.preventDefault();
    if (e.target.releasePointerCapture) { try { e.target.releasePointerCapture(e.pointerId); } catch { /* nada */ } }
    startDrag(grip.closest('.tile'), e);
  });

  function startDrag(tile, e) {
    dragging = true;
    dragMoved = false;
    const r = tile.getBoundingClientRect();
    const gx = e.clientX - r.left, gy = e.clientY - r.top;
    let x = e.clientX, y = e.clientY;
    tile.classList.add('dragging');

    const place = () => {
      tile.style.transform = 'none';
      const n = tile.getBoundingClientRect();
      tile.style.transform = `translate(${x - gx - n.left}px, ${y - gy - n.top}px) scale(1.05)`;
    };
    place();

    const onMove = (ev) => {
      x = ev.clientX; y = ev.clientY;
      dragMoved = true;
      if (y < 90) window.scrollBy(0, -14); else if (y > window.innerHeight - 90) window.scrollBy(0, 14);
      tile.style.transform = 'none';
      const hit = [...grid.querySelectorAll('.tile:not(.dragging)')].find((s) => {
        const b = s.getBoundingClientRect();
        return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
      });
      if (hit) {
        if (tile.compareDocumentPosition(hit) & Node.DOCUMENT_POSITION_FOLLOWING) hit.after(tile);
        else hit.before(tile);
      }
      place();
    };
    const end = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      tile.classList.remove('dragging');
      tile.style.transform = '';
      dragging = false;
      const order = [...grid.querySelectorAll('.tile')].map((t) => t.dataset.id);
      const byId = new Map(items.map((i) => [i.id, i]));
      const next = order.map((id) => byId.get(id)).filter(Boolean);
      const changed = next.some((it, i) => it !== items[i]);
      setTimeout(() => { dragMoved = false; }, 0);
      if (changed && next.length === items.length) saveItems(next);
      render();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  // ---------- Editor de un acceso ----------
  let draft, editingId, iconTouched, pendingSave = false, delArmed = false, delTimer;
  const edName = $('edName'), edUrl = $('edUrl'), edError = $('edError'), edDelete = $('edDelete');

  const newId = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 8);

  // Iconos y colores se dibujan una sola vez
  $('edIcons').innerHTML = I.CHOOSABLE.map((k) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}">${I.svg(k, 26)}</button>`).join('');
  $('edColors').innerHTML = Object.entries(COLORS).map(([k, hex]) => `<button type="button" role="radio" data-v="${k}" aria-label="${k}" style="--c:${hex}"></button>`).join('');

  function openEditor(item) {
    editingId = item ? item.id : null;
    draft = item
      ? { name: item.name, type: item.type, target: item.target, icon: item.icon, color: item.color }
      : { name: '', type: 'folder', target: '', icon: 'folder', color: 'cielo' };
    iconTouched = !!item;
    pendingSave = false;
    P.send({ type: 'rutinas_get' });
    $('toast').hidden = true; // que un aviso antiguo no tape Guardar
    $('edSave').disabled = false;
    edError.textContent = '';
    $('edTitle').textContent = item ? 'Editar acceso' : 'Nuevo acceso';
    edName.value = draft.name;
    edUrl.value = draft.type === 'url' ? draft.target : '';
    disarmDelete();
    edDelete.hidden = !item;
    $('edNfc').hidden = !item || !P.native; // solo los ya guardados, y solo en la app de Android
    syncForm();
    editor.hidden = false;
    editor.querySelector('.sheet__panel').scrollTop = 0;
    openLayer(() => { editor.hidden = true; });
  }

  function syncForm() {
    for (const b of $('edType').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.type));
    const isUrl = draft.type === 'url', isRut = draft.type === 'rutina';
    $('edTargetUrl').hidden = !isUrl;
    $('edTargetPath').hidden = isUrl || isRut;
    $('edTargetRut').hidden = !isRut;
    if (isRut) {
      const box = $('edRutList');
      box.textContent = '';
      $('edRutNone').hidden = rutinas.length > 0;
      for (const r of rutinas) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rutpick' + (draft.target === r.id ? ' is-on' : '');
        b.setAttribute('aria-pressed', String(draft.target === r.id));
        b.dataset.id = r.id;
        b.innerHTML = `${I.svg(r.icon, 22)}<span></span><small>▸ ${r.steps} ${r.steps === 1 ? 'paso' : 'pasos'}</small>`;
        b.querySelector('span').textContent = r.name;
        box.append(b);
      }
    } else if (!isUrl) {
      $('edTargetLabel').textContent = TYPES[draft.type].label;
      const set = !!draft.target;
      $('edPickText').textContent = set ? draft.target : TYPES[draft.type].pick;
      $('edPick').classList.toggle('pick--set', set);
    }
    for (const b of $('edIcons').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.icon));
    for (const b of $('edColors').children) b.setAttribute('aria-checked', String(b.dataset.v === draft.color));
    $('edIcons').style.setProperty('--sel', COLORS[draft.color]);
  }

  $('edType').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.dataset.v === draft.type) return;
    draft.type = b.dataset.v;
    draft.target = '';
    edUrl.value = '';
    if (!iconTouched) draft.icon = TYPES[draft.type].icon;
    edError.textContent = '';
    syncForm();
  });
  $('edIcons').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    draft.icon = b.dataset.v; iconTouched = true; syncForm();
  });
  $('edColors').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    draft.color = b.dataset.v; syncForm();
  });
  edName.addEventListener('input', () => { draft.name = edName.value; edError.textContent = ''; });
  edUrl.addEventListener('input', () => { draft.target = edUrl.value; edError.textContent = ''; });
  $('edRutList').addEventListener('click', (e) => {
    const b = e.target.closest('.rutpick'); if (!b) return;
    const r = rutinas.find((x) => x.id === b.dataset.id); if (!r) return;
    draft.target = r.id;
    if (!draft.name.trim()) { draft.name = r.name; edName.value = r.name; }
    if (!iconTouched) { draft.icon = r.icon; draft.color = r.color; }
    edError.textContent = '';
    syncForm();
  });

  $('edPick').addEventListener('click', () => {
    openPicker(draft.type, ({ path, name }) => {
      draft.target = path;
      if (!draft.name.trim() && name) { draft.name = name.slice(0, 30); edName.value = draft.name; }
      edError.textContent = '';
      syncForm();
    });
  });

  $('edCancel').addEventListener('click', closeLayer);
  $('edBack').addEventListener('click', closeLayer);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = draft.name.trim();
    const target = draft.target.trim();
    if (!name) return void (edError.textContent = 'Ponle un nombre al acceso.');
    if (!target) return void (edError.textContent = draft.type === 'url' ? 'Escribe la dirección de la página.' : draft.type === 'rutina' ? 'Elige una rutina.' : 'Elige qué se abre en el portátil.');
    const entry = { id: editingId || newId(), name, type: draft.type, target, icon: draft.icon, color: draft.color };
    // Si mientras tanto lo quitaron desde el ordenador, gana este último cambio: vuelve a la lista
    const list = items.some((i) => i.id === entry.id) ? items.map((i) => (i.id === entry.id ? entry : i)) : [...items, entry];
    pendingSave = true;
    $('edSave').disabled = true;
    if (!saveItems(list)) { pendingSave = false; $('edSave').disabled = false; edError.textContent = 'Sin conexión con el portátil.'; }
  });

  $('edNfc').addEventListener('click', () => {
    const it = items.find((i) => i.id === editingId);
    if (it && P.openNfc) P.openNfc(it);
  });

  // Quitar: hay que tocar dos veces. Solo quita el botón, nunca borra nada del portátil.
  function disarmDelete() {
    delArmed = false;
    clearTimeout(delTimer);
    edDelete.classList.remove('armed');
    edDelete.textContent = 'Quitar este acceso';
    $('edDeleteNote').hidden = true;
  }
  edDelete.addEventListener('click', () => {
    if (!delArmed) {
      delArmed = true;
      edDelete.classList.add('armed');
      edDelete.textContent = '¿Seguro? Toca otra vez para quitarlo';
      $('edDeleteNote').hidden = false;
      delTimer = setTimeout(disarmDelete, 4000);
      return;
    }
    disarmDelete();
    pendingSave = true;
    if (!saveItems(items.filter((i) => i.id !== editingId))) { pendingSave = false; edError.textContent = 'Sin conexión con el portátil.'; }
  });

  // ---------- Explorador de carpetas del portátil (solo lectura) ----------
  const pk = { mode: 'folder', filter: 'dirs', reqId: 0, parent: null, path: '', title: '', entries: [], cb: null };
  const pkList = $('pkList'), pkFoot = $('pkFoot');

  function openPicker(type, onPick) {
    pk.mode = type; pk.filter = TYPES[type].filter; pk.cb = onPick;
    picker.hidden = false;
    openLayer(() => { picker.hidden = true; });
    browse('');
  }

  function browse(p) {
    pk.reqId += 1;
    pkList.innerHTML = '<p class="picker__msg">Leyendo…</p>';
    pkFoot.hidden = true;
    if (!P.send({ type: 'browse', path: p, filter: pk.filter, reqId: pk.reqId })) {
      pkList.innerHTML = '<p class="picker__msg">Sin conexión con el portátil.</p>';
    }
  }

  P.on('browse_result', (m) => {
    if (m.reqId !== pk.reqId) return;
    pk.parent = m.parent; pk.path = m.path; pk.title = m.title; pk.entries = m.entries;
    $('pkTitle').textContent = m.title;
    $('pkPath').textContent = m.path && m.path !== 'apps:' ? m.path : '';
    $('pkUp').disabled = m.parent === null;
    pkList.textContent = '';
    if (!m.entries.length) {
      const msg = document.createElement('p');
      msg.className = 'picker__msg';
      msg.textContent = pk.mode === 'folder' ? 'No hay más carpetas aquí.' : 'No hay nada que elegir en esta carpeta.';
      pkList.append(msg);
    }
    m.entries.forEach((en, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pk-item';
      b.dataset.i = i;
      const ic = document.createElement('span');
      ic.className = 'pk-item__ic';
      ic.innerHTML = I.svg(en.icon === 'drive' ? 'drive' : en.icon === 'app' ? 'app' : en.dir ? 'folder' : 'file', 24);
      const name = document.createElement('span');
      name.className = 'pk-item__name';
      name.textContent = en.name;
      b.append(ic, name);
      if (en.dir) {
        const go = document.createElement('span');
        go.className = 'pk-item__go';
        go.textContent = '›';
        b.append(go);
      }
      pkList.append(b);
    });
    if (m.truncated) {
      const msg = document.createElement('p');
      msg.className = 'picker__msg';
      msg.textContent = 'Solo se muestran los primeros 600. Entra en una subcarpeta para ver más.';
      pkList.append(msg);
    }
    pkList.scrollTop = 0;
    pkFoot.hidden = !(pk.mode === 'folder' && m.path && m.path !== 'apps:');
  });

  P.on('browse_error', (m) => {
    if (m.reqId !== pk.reqId) return;
    pkList.innerHTML = '';
    const msg = document.createElement('p');
    msg.className = 'picker__msg';
    msg.textContent = m.message;
    pkList.append(msg);
    pkFoot.hidden = true;
    $('pkUp').disabled = pk.parent === null && !pk.path; // se puede volver al inicio
  });

  pkList.addEventListener('click', (e) => {
    const b = e.target.closest('.pk-item'); if (!b) return;
    const en = pk.entries[Number(b.dataset.i)];
    if (!en) return;
    if (en.dir) return browse(en.path);
    const isApp = en.path.startsWith('shell:');
    pick({ path: en.path, name: isApp ? en.name : en.name.replace(/\.[^.]+$/, '') });
  });
  $('pkUp').addEventListener('click', () => { if (pk.parent !== null) browse(pk.parent); });
  $('pkClose').addEventListener('click', closeLayer);
  $('pkChoose').addEventListener('click', () => pick({ path: pk.path, name: pk.title }));

  function pick(result) {
    const cb = pk.cb;
    closeLayer();
    if (cb) cb(result);
  }
})();
