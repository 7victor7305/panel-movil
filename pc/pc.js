// Ventana del ordenador: pestañas, "Vincular móvil" (QR o enlace) y los móviles emparejados.
// La conexión es una sola: lo de los accesos (accesos.js) la usa a través de window.PC.
(() => {
  const $ = (id) => document.getElementById(id);
  const qr = $('qr'), count = $('count'), devs = $('devs');
  let ws = null, state = null, deadline = 0, armed = null, armTimer = null;
  let mode = 'qr';       // cómo se enseña el código: 'qr' o 'link'
  let expired = false;   // el último código caducó sin usarse
  let cancelled = false; // ...o se anuló a propósito

  const listeners = {};
  const emit = (type, msg) => { for (const fn of listeners[type] || []) fn(msg); };
  function send(obj) {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(obj));
    return true;
  }
  window.PC = { send, on: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } };

  const tabs = [...document.querySelectorAll('[data-tab]')];
  function showTab(name) {
    for (const t of tabs) {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => showTab(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const next = tabs[(i + 1) % tabs.length];
      showTab(next.dataset.tab);
      next.focus();
    });
  });

  function connect() {
    ws = new WebSocket(`ws://${location.host}/pc-ws`);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type !== 'state') return emit(msg.type, msg);
      const before = state;
      state = msg;
      if (state.link) expired = cancelled = false;
      else if (before && before.link && !state.lastPaired && !cancelled) expired = true;
      deadline = Date.now() + state.expiresIn;
      setStatus('on', 'En marcha');
      render();
    };
    ws.onclose = () => {
      emit('offline');
      setStatus('off', 'Parado');
      state = null;
      $('active').hidden = true;
      $('idle').hidden = false;
      $('start').disabled = true;
      showResult('El panel está cerrado. Ábrelo otra vez desde el menú Inicio («Panel Móvil»).');
      setTimeout(connect, 2000);
    };
  }
  function setStatus(kind, text) {
    $('status').className = 'status ' + kind;
    $('statusText').textContent = text;
  }

  function render() {
    $('name').textContent = state.name;
    $('version').textContent = state.version ? `Panel Móvil ${state.version}` : '';
    $('notice').hidden = !state.addressChanged;
    // Quién está viendo la pantalla ahora mismo
    const who = state.screenWatching || [];
    $('watching').hidden = !who.length;
    $('watchingText').textContent = who.length === 1 ? `El móvil «${who[0]}» está viendo tu pantalla`
      : `Los móviles ${who.map((n) => `«${n}»`).join(' y ')} están viendo tu pantalla`;
    $('screenAllow').checked = state.screenAllowLocal !== false;
    $('screenAllowRemote').checked = state.screenAllowRemote === true;
    // Quién está controlando el ordenador ahora mismo (el aviso de «ver» se esconde: este ya lo dice todo)
    $('controlling').hidden = !state.controlling;
    if (state.controlling) { $('controllingText').textContent = `El móvil «${state.controlling}» está controlando tu ordenador`; $('watching').hidden = true; }
    $('controlAllow').checked = state.controlAllow === true;
    $('addr').textContent = state.address ? `Dirección en la red: ${state.address}` : '';

    const active = !!state.link;
    $('active').hidden = !active;
    $('idle').hidden = active;
    $('start').disabled = !state.address;
    if (active) {
      qr.innerHTML = state.qr; // dibujo generado por el propio ordenador
      $('linkText').textContent = state.link;
      const text = `Abre este enlace en el móvil para vincularlo con «${state.name}» (misma WiFi): ${state.link}`;
      $('whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent(text);
      $('mail').href = `mailto:?subject=${encodeURIComponent('Vincular Panel Móvil')}&body=${encodeURIComponent(text)}`;
      setMode(mode);
    } else {
      showResult(!state.address ? 'Este ordenador no está conectado a ninguna red.'
        : state.lastPaired ? `¡Vinculado! «${state.lastPaired}» ya puede usar este ordenador.`
        : expired ? 'El código ha caducado sin usarse. Crea otro cuando quieras.' : '', !!state.lastPaired);
      $('idleText').hidden = !!state.lastPaired;
      $('start').textContent = state.lastPaired ? 'Vincular otro móvil' : 'Vincular móvil';
    }
    tick();
    renderDevices();
  }

  function showResult(text, ok) {
    const r = $('result');
    r.hidden = !text;
    r.textContent = text;
    r.className = 'pc__result' + (ok ? ' pc__result--ok' : '');
  }

  function setMode(m) {
    mode = m;
    $('modeQr').hidden = m !== 'qr';
    $('modeLink').hidden = m !== 'link';
    document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
  }

  function tick() {
    if (!state || !state.link) { count.textContent = ''; return; }
    const s = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (!s) { // caducado: vuelve al botón (el ordenador avisa también, por si acaso)
      state.link = null;
      expired = true;
      return render();
    }
    count.textContent = `Caduca en ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  setInterval(tick, 500);

  const when = (ms) => new Date(ms).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function renderDevices() {
    devs.textContent = '';
    $('empty').hidden = state.devices.length > 0;
    for (const d of state.devices) {
      const li = document.createElement('li');
      li.className = 'dev' + (d.online ? ' dev--on' : '');
      const dot = document.createElement('span');
      dot.className = 'dev__dot';
      const text = document.createElement('span');
      text.className = 'dev__text';
      const b = document.createElement('b');
      b.textContent = d.name;
      const small = document.createElement('small');
      small.textContent = d.remote ? 'Conectado ahora por internet' : d.online ? 'Conectado ahora' : `Última vez: ${when(d.lastSeen)}`;
      text.append(b, small);
      const btn = document.createElement('button');
      btn.className = 'btn btn--danger' + (armed === d.id ? ' armed' : '');
      btn.textContent = armed === d.id ? '¿Seguro? Pulsa otra vez' : 'Desvincular';
      btn.addEventListener('click', () => {
        clearTimeout(armTimer);
        if (armed === d.id) { armed = null; send({ type: 'unlink', id: d.id }); return; }
        armed = d.id;
        armTimer = setTimeout(() => { armed = null; if (state) renderDevices(); }, 4000);
        renderDevices();
        devs.querySelector('.armed').focus();
      });
      // Permiso de este móvil para controlar (apagado de serie; solo vale con el interruptor general encendido)
      const ctl = document.createElement('label');
      ctl.className = 'dev__ctl' + (d.canControl ? ' dev__ctl--on' : '');
      ctl.title = 'Si está marcado (y «Permitir controlar este ordenador» encendido), este móvil puede mover el ratón y hacer clic mientras mira la pantalla';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!d.canControl;
      box.addEventListener('change', () => send({ type: 'control_device', id: d.id, on: box.checked }));
      ctl.append(box, document.createTextNode('Puede controlar'));
      li.append(dot, text, ctl, btn);
      devs.append(li);
    }
  }

  $('start').addEventListener('click', () => { mode = 'qr'; send({ type: 'new_code' }); });
  $('cancel').addEventListener('click', () => { cancelled = true; send({ type: 'cancel_code' }); });
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.link);
      $('copy').textContent = '¡Copiado!';
    } catch {
      getSelection().selectAllChildren($('linkText')); // si no deja copiar, al menos queda seleccionado
      $('copy').textContent = 'Pulsa Ctrl + C';
    }
    setTimeout(() => { $('copy').textContent = 'Copiar enlace'; }, 2500);
  });
  $('dismiss').addEventListener('click', () => send({ type: 'dismiss_change' }));
  $('watchingCut').addEventListener('click', () => send({ type: 'screen_cut' }));
  $('screenAllow').addEventListener('change', () => send({ type: 'screen_allow', on: $('screenAllow').checked }));
  $('screenAllowRemote').addEventListener('change', () => send({ type: 'screen_allow_remote', on: $('screenAllowRemote').checked }));
  $('controlAllow').addEventListener('change', () => send({ type: 'control_allow', on: $('controlAllow').checked }));
  $('controllingCut').addEventListener('click', () => send({ type: 'control_cut' }));
  // Se conecta cuando ya han cargado todos los guiones, para no perder ningún aviso
  document.addEventListener('DOMContentLoaded', connect);
})();
