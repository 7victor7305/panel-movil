// Conexión con el ordenador: emparejamiento por QR, reconexión y pantallas principales.
(() => {
  const $ = (id) => document.getElementById(id);
  const statusEl = $('status'), statusText = $('statusText');
  const testBtn = $('testBtn'), testResult = $('testResult');

  // Dentro de la app de Android la página no la sirve el ordenador: se conecta a la dirección guardada
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

  let sess = null; // { key, sq }: firma de las órdenes por la WiFi (una clave por conexión)
  let ws = null, authed = false, retry = 0, tries = 0, reconnectTimer = null, giveUpTimer = null, sentAt = 0, pairing = false;
  // Por internet (solo en la app, con cuenta): far = conexión en marcha (public/cloud.js)
  let far = null, farTimer = null, homeTimer = null, lastFarFail = 0, probe = null;
  let farWhy = null; // por qué falló lo último por internet (para explicarlo en pantalla)

  // ---------- Mis ordenadores (guardados en el móvil) ----------
  // { id, name, address, mdns, deviceId, secret, revoked, lastVia: 'local' | 'remote', via: 'auto' | 'local' | 'remote' }
  // via = por dónde quiere conectarse la persona (se elige en la píldora del panel). Sin app, solo hay WiFi.
  let computers = [], currentId = null;
  try {
    const saved = JSON.parse(localStorage.getItem('computers')) || {};
    computers = Array.isArray(saved.list) ? saved.list : [];
    currentId = saved.current || null;
  } catch { /* se empieza de cero */ }
  localStorage.removeItem('token'); // resto de la época del PIN

  const current = () => computers.find((c) => c.id === currentId) || null;
  function store() {
    localStorage.setItem('computers', JSON.stringify({ list: computers, current: currentId }));
    emit('computers', {});
  }

  // ---------- Pantallas ----------
  let screen = '';
  function show(which) {
    screen = which;
    document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.id !== 'screen' + which[0].toUpperCase() + which.slice(1); });
    window.scrollTo(0, 0);
    emit('screen', which);
  }
  let statusKind = '';
  function setStatus(kind, text) {
    statusKind = kind;
    statusEl.className = 'status ' + kind;
    statusText.textContent = text;
    emit('conn', {}); // la píldora del panel (via.js) se pinta con esto
  }
  const viaOf = (c) => (!NATIVE || !c ? 'local' : c.via === 'local' || c.via === 'remote' ? c.via : 'auto');

  // Pequeña "puerta" para que otras partes de la app (accesos rápidos, música...) hablen con el ordenador.
  const listeners = {};
  let alive = []; // quien espera la respuesta de checkAlive()
  function emit(type, m) {
    if (type === 'rutinas' && alive.length) { const a = alive; alive = []; a.forEach((fn) => fn()); }
    (listeners[type] || []).forEach((fn) => fn(m));
  }

  // ¿Sigue viva la conexión? Tras estar la app en segundo plano, Android puede haberla cortado sin avisar:
  // la app creería estar conectada y una orden se perdería. Se pregunta algo inofensivo (la lista de rutinas);
  // si no contesta enseguida, se reconecta ya. Devuelve true si estaba viva.
  function checkAlive() {
    return new Promise((resolve) => {
      if (!authed) return resolve(false);
      const fn = () => { clearTimeout(t); resolve(true); };
      const t = setTimeout(() => {
        alive = alive.filter((x) => x !== fn);
        resolve(false);
        if (authed) reconnect();
      }, far ? 3000 : 1500);
      alive.push(fn);
      if (!window.Panel.send({ type: 'rutinas_get' })) { clearTimeout(t); alive = alive.filter((x) => x !== fn); resolve(false); reconnect(); }
    });
  }
  const layers = [];
  window.Panel = {
    send(obj) {
      if (!authed) return false;
      if (far) return far.send(obj); // por internet: las mismas órdenes, cifradas y firmadas
      // Por la WiFi, cada orden va firmada con la clave de esta conexión y un contador (server.js)
      if (ws && ws.readyState === 1 && sess) {
        const m = JSON.stringify(obj), sq = ++sess.sq;
        ws.send(JSON.stringify({ type: 's', sq, m, sg: hmacSha256(sess.key, `${sq}|${m}`) }));
        return true;
      }
      return false;
    },
    on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    show,
    get screen() { return screen; },
    // Cada pantalla o ventana que se abre añade una capa; "Atrás" (o Esc) cierra solo la de arriba.
    openLayer(close) { layers.push(close); history.pushState({ layer: layers.length }, ''); },
    closeLayer() { history.back(); },
    resetLayers() { layers.length = 0; },

    get computers() { return computers; },
    get currentId() { return currentId; },
    get connected() { return authed; },
    get remote() { return authed && !!far; }, // conectado por internet, no por la WiFi
    // Por dónde va ahora: 'wifi' | 'internet' | 'connecting' | 'off'
    get link() { return authed ? (far ? 'internet' : 'wifi') : statusKind === 'off' ? 'off' : 'connecting'; },
    get via() { return viaOf(current()); },
    get farWhy() { return farWhy; },
    // Elegir por dónde (se guarda en ese ordenador) y probar ya
    setVia(v) {
      const c = current();
      if (!c || !NATIVE || !['auto', 'local', 'remote'].includes(v)) return;
      c.via = v;
      store();
      reconnect();
    },
    reconnect,
    checkAlive,
    native: NATIVE,
    select, rename, forget, pairFromUrl,
    emitCloud() { emit('cloud', {}); }, // la cuenta o el "en línea" han cambiado (cloud.js)
  };
  window.addEventListener('popstate', () => { const fn = layers.pop(); if (fn) fn(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && layers.length) history.back(); });

  // ---------- Conexión ----------
  function disconnect() {
    clearTimeout(reconnectTimer);
    clearTimeout(giveUpTimer);
    clearTimeout(farTimer);
    clearInterval(homeTimer);
    authed = false;
    sess = null;
    probe = null;
    if (search) { const s = search; search = null; s.cancel(); }
    if (far) { const f = far; far = null; f.close(); }
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); ws = null; }
  }

  function candidates(c) {
    const here = c.id === originId ? location.host : null;
    return [...new Set([c.address, here, c.mdns].filter(Boolean))];
  }
  let originId = null; // qué ordenador ha servido esta página

  // Habla con una dirección y comprueba que allí está de verdad ESE ordenador
  function handshake(sock, c, onResult) {
    let nonce = null, cnonce = null;
    return (m) => {
      if (m.type === 'hello') {
        if (m.id !== c.id) return onResult('other');
        nonce = m.nonce;
        cnonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        if (m.mdns) c.mdns = m.mdns;
        sock.send(JSON.stringify({ type: 'resume', deviceId: c.deviceId, cnonce }));
      } else if (m.type === 'prove') {
        if (m.proof !== hmacSha256(c.secret, `computer|${c.id}|${nonce}|${cnonce}`)) return onResult('other');
        sock.send(JSON.stringify({ type: 'proof', proof: hmacSha256(c.secret, `phone|${c.id}|${nonce}|${cnonce}`) }));
      } else if (m.type === 'auth_ok') onResult('ok', m, hmacSha256(c.secret, `sesion|${c.id}|${c.deviceId}|${nonce}|${cnonce}`));
      else if (m.type === 'auth_fail') onResult('unpaired');
    };
  }

  function connect() {
    disconnect();
    const c = current();
    if (!c) return;
    if (c.revoked) return showTrouble(c, 'revoked');
    setStatus('', 'Conectando…');

    const list = candidates(c);
    // «Solo por internet»: ni se prueba la WiFi
    if (viaOf(c) === 'remote') {
      const cl = window.Panel.cloud;
      if (cl && cl.canReach()) return goRemote(c, list);
      farWhy = 'no_account';
      lastFarFail = Date.now();
      setStatus('off', 'Sin conexión');
      return showTrouble(c, 'lost');
    }
    // La última vez fue por internet: primero se mira deprisa si ya está en casa; si no, directo por internet
    if (NATIVE && c.lastVia === 'remote' && tries === 0 && canRemote()) {
      const mine = probe = {};
      atHome(c).then((host) => {
        if (probe !== mine) return; // mientras tanto se ha cambiado de ordenador, emparejado...
        probe = null;
        if (!host) return goRemote(c, list);
        c.address = host;
        c.lastVia = 'local';
        store();
        connect();
      });
      return;
    }
    const address = list[tries % list.length];
    const sock = new WebSocket(`ws://${address}/ws`);
    ws = sock;
    sock.binaryType = 'arraybuffer'; // las imágenes de «Pantalla» llegan en binario
    giveUpTimer = setTimeout(() => sock.close(), 5000);

    const step = handshake(sock, c, (result, m, key) => {
      if (result === 'ok') {
        clearTimeout(giveUpTimer);
        sess = { key, sq: 0 };
        authed = true;
        retry = 0;
        tries = 0;
        c.address = m.address || address;
        c.lastVia = 'local';
        store();
        setStatus('on', 'Conectado');
        $('trouble').hidden = true;
        emit('ready', m);
        preferName(c);
      } else if (result === 'unpaired') {
        c.revoked = true;
        store();
        connect();
      } else sock.close(); // en esa dirección ahora hay otro equipo: no le damos nada
    });

    sock.onmessage = (ev) => {
      if (typeof ev.data !== 'string') { if (authed) emit('binary', ev.data); return; } // imagen de la pantalla
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (!authed || m.type === 'auth_fail') return step(m);
      if (m.type === 'test_ok') testOk(m);
      emit(m.type, m); // el resto de mensajes los atienden otras partes de la app
    };

    sock.onclose = () => {
      clearTimeout(giveUpTimer);
      authed = false;
      emit('computers', {});
      if (c.revoked) return;
      setStatus('off', 'Sin conexión');
      tries++;
      // En la app, con cuenta: si no está en ninguna dirección conocida, se prueba por internet
      if (NATIVE && tries >= list.length && canRemote()) return goRemote(c, list);
      afterFail(c, list);
    };
  }

  function afterFail(c, list) {
    if (viaOf(c) === 'remote') { // solo por internet: se avisa ya y se reintenta con calma
      showTrouble(c, 'lost');
      reconnectTimer = setTimeout(connect, Math.min(2000 * 2 ** retry++, 15000));
      return;
    }
    // En la app: si no está en ninguna dirección conocida, se busca por la WiFi (como mucho una vez por minuto)
    if (NATIVE && tries >= list.length && Date.now() - lastSearch > 60 * 1000) return searchFor(c, list);
    if (tries >= Math.max(3, list.length * 2)) showTrouble(c, 'lost');
    reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
  }

  // ---------- Desde fuera de casa: por internet (solo en la app, con la cuenta iniciada) ----------
  // Las órdenes y respuestas son las mismas que por la WiFi; public/cloud.js las cifra, firma y lleva.
  function canRemote() { // solo en Automático (en «Solo por internet» se va directo, en «Solo WiFi» nunca)
    const cl = window.Panel.cloud;
    return !!(cl && cl.canReach() && viaOf(current()) === 'auto' && Date.now() - lastFarFail > 20 * 1000);
  }

  // «Conectar» / «Reconectar»: probar ya, olvidando esperas y fallos anteriores
  function reconnect() {
    if (!current() || pairing) return;
    retry = 0;
    tries = 0;
    lastFarFail = 0;
    farWhy = null;
    $('trouble').hidden = true;
    connect();
  }

  function goRemote(c, list) {
    ws = null;
    setStatus('', 'Conectando por internet…');
    const link = far = window.Panel.cloud.open(c, {
      onMessage(m) {
        if (far !== link) return;
        if (!authed) {
          if (m.type !== 'auth_ok') return;
          clearTimeout(farTimer);
          authed = true;
          retry = 0;
          tries = 0;
          if (m.address) c.address = m.address; // así, al volver a casa, sabe dónde está
          c.lastVia = 'remote';
          store();
          setStatus('on', 'Conectado por internet');
          $('trouble').hidden = true;
          emit('ready', m);
          clearInterval(homeTimer);
          if (viaOf(c) === 'auto') homeTimer = setInterval(() => backHome(c), 20 * 1000); // solo Automático vuelve sola a la WiFi
          return;
        }
        if (m.type === 'auth_fail') { // lo han desvinculado desde el ordenador
          c.revoked = true;
          store();
          return connect();
        }
        if (m.type === 'test_ok') testOk(m);
        emit(m.type, m);
      },
      onClose(why) {
        if (far !== link) return;
        far = null;
        clearTimeout(farTimer);
        clearInterval(homeTimer);
        const was = authed;
        authed = false;
        emit('computers', {});
        setStatus('off', 'Sin conexión');
        if (was) { tries = 0; retry = 0; reconnectTimer = setTimeout(connect, 1000); return; }
        lastFarFail = Date.now(); // no se vuelve a intentar por internet hasta dentro de 20 s
        farWhy = why;
        afterFail(c, list);
      },
    });
    farTimer = setTimeout(() => { if (far === link && !authed) link.lost(navigator.onLine === false ? 'offline' : 'timeout'); }, 10 * 1000);
  }

  // ¿Contesta por la WiFi en alguna de sus direcciones? (pregunta rápida a /hola)
  function atHome(c) {
    return new Promise((resolve) => {
      const list = candidates(c);
      let left = list.length;
      if (!left) return resolve(null);
      for (const host of list) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1500);
        fetch(`http://${host}/hola`, { signal: ctrl.signal, cache: 'no-store' })
          .then((r) => r.json())
          .then((h) => { if (h && h.id === c.id) resolve(host); })
          .catch(() => {})
          .finally(() => { clearTimeout(timer); if (--left === 0) resolve(null); });
      }
    });
  }

  // Conectado por internet: si vuelve a estar en casa, se pasa a la WiFi (más rápida y sin gastar datos)
  async function backHome(c) {
    if (!far || !authed || current() !== c) return;
    const host = await atHome(c);
    if (!host || !far || current() !== c) return;
    c.address = host;
    c.lastVia = 'local';
    store();
    disconnect();
    tries = 0;
    retry = 0;
    connect();
  }

  // ---------- Reencontrar el ordenador si ha cambiado de dirección (solo en la app) ----------
  // Pregunta "¿quién eres?" (/hola) a las direcciones de su misma red (x.y.z.1 a x.y.z.254) y se queda con
  // la que dice ser ESE ordenador. Después, la conexión normal comprueba con la clave que es él de verdad.
  // (Con WebSocket no vale: el navegador frena a propósito muchas conexiones fallidas seguidas.)
  let search = null, lastSearch = 0;

  function findOnNetwork(c) {
    const m = /^(\d+\.\d+\.\d+)\.(\d+):(\d+)$/.exec(c.address || '');
    const hosts = [];
    if (m) for (let i = 1; i < 255; i++) if (String(i) !== m[2]) hosts.push(`${m[1]}.${i}:${m[3]}`);
    const asking = new Set();
    let finish;
    const promise = new Promise((resolve) => {
      let next = 0, ended = false;
      finish = (host) => {
        if (ended) return;
        ended = true;
        for (const ctrl of asking) ctrl.abort();
        asking.clear();
        resolve(host);
      };
      const launch = () => {
        while (!ended && asking.size < 32 && next < hosts.length) {
          const host = hosts[next++];
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 1500);
          asking.add(ctrl);
          fetch(`http://${host}/hola`, { signal: ctrl.signal, cache: 'no-store' })
            .then((r) => r.json())
            .then((h) => { if (h && h.id === c.id) finish(host); })
            .catch(() => {})
            .finally(() => {
              clearTimeout(timer);
              asking.delete(ctrl);
              if (ended) return;
              if (next < hosts.length) launch();
              else if (!asking.size) finish(null);
            });
        }
      };
      if (hosts.length) launch(); else finish(null);
    });
    return { promise, cancel: () => finish(null) };
  }

  function searchFor(c, list) {
    lastSearch = Date.now();
    setStatus('', `Buscando «${c.name}» en la WiFi…`);
    const mine = search = findOnNetwork(c);
    mine.promise.then((host) => {
      if (search !== mine) return; // se ha cancelado (cambio de ordenador, emparejar...)
      search = null;
      if (host) {
        c.address = host;
        store();
        tries = 0;
        retry = 0;
        return connect();
      }
      setStatus('off', 'Sin conexión');
      if (tries >= Math.max(3, list.length * 2)) showTrouble(c, 'lost');
      reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
    });
  }

  // Lo que se le dice a la persona según por qué no llega (nunca un error técnico)
  const FAR_TEXT = {
    offline: ['Sin internet', 'Este móvil no tiene internet y no encuentra «%» por la WiFi. Conéctate a una WiFi o activa los datos.'],
    timeout: ['No contesta', 'No contesta ni por la WiFi ni por internet. Comprueba que está encendido, con Panel Móvil abierto y conectado por internet (en su pestaña «Cuenta», «Conectar por internet»).'],
    denied: ['No está en tu cuenta', '«%» no está en la cuenta con la que has entrado. En el ordenador, pestaña «Cuenta», pulsa «Conectar por internet» con el mismo correo.'],
    no_account: ['Falta iniciar sesión', 'Para usarlo por internet, inicia sesión con tu cuenta (toca «Conectar»), o elige «Automático» o «Solo WiFi de casa».'],
    signed_out: ['Se cerró la sesión', 'Se cerró la sesión desde otro dispositivo (o ha caducado). Para usarlo fuera de casa, vuelve a entrar en Mis ordenadores › Fuera de casa.'],
    fail: ['No llego por internet', 'El servicio de cuentas no responde ahora mismo (si lleva días sin usarse, puede estar en pausa). Inténtalo más tarde, o en casa por la WiFi.'],
    channel: ['No llego por internet', 'La conexión por internet falla ahora mismo. Lo sigo intentando.'],
  };

  function showTrouble(c, why) {
    if (why === 'revoked') setStatus('off', 'Desvinculado');
    $('troubleVia').hidden = why === 'revoked'; // «Conectar» (elegir por dónde) solo si no hay que volver a vincular
    $('troubleScan').classList.toggle('btn--main', why === 'revoked');
    const cl = window.Panel.cloud;
    const info = why !== 'lost' || !NATIVE ? null
      : cl && cl.kicked ? FAR_TEXT.signed_out
      : farWhy && Date.now() - lastFarFail < 90 * 1000 ? FAR_TEXT[farWhy] : null;
    if (info) {
      $('troubleTitle').textContent = info[0];
      $('troubleText').textContent = info[1].replace('%', c.name);
      $('trouble').hidden = false;
      return;
    }
    $('troubleTitle').textContent = why === 'revoked' ? 'Hay que volver a vincular' : `No encuentro «${c.name}»`;
    $('troubleText').textContent = why === 'revoked'
      ? `«${c.name}» ha desvinculado este móvil. En el ordenador, pulsa «Vincular móvil» y escanea el código otra vez.`
      : NATIVE && viaOf(c) !== 'local' && window.Panel.cloud && window.Panel.cloud.canReach()
        ? 'Comprueba que está encendido y con Panel Móvil abierto. Fuera de casa, además, conectado por internet (pestaña «Cuenta» del ordenador). Lo sigo buscando.'
        : NATIVE
        ? 'Comprueba que está encendido, con Panel Móvil abierto y en la misma WiFi que este móvil. Lo sigo buscando.'
        : 'Comprueba que está encendido, con el panel abierto y en la misma WiFi. Si su dirección ha cambiado, vincúlalo otra vez.';
    $('trouble').hidden = false;
  }

  // Al volver a la app (desbloquear el móvil, cambiar de app) reconecta ya, sin esperar.
  // Por internet cada mensaje cuenta: al salir de la app se cierra, y al volver se abre otra vez.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (far) { disconnect(); setStatus('off', 'Sin conexión'); emit('computers', {}); }
      return;
    }
    if (current() && !pairing && !far && !probe && (!ws || ws.readyState > 1)) {
      retry = 0;
      connect();
    } else if (authed && ws) checkAlive(); // parece abierta, pero puede estar muerta: se comprueba
  });

  // Si el móvil entiende el nombre fijo del ordenador ("equipo.local"), la app se pasa a él:
  // así el icono de la pantalla de inicio sigue funcionando aunque cambie la dirección.
  let triedName = false;
  function preferName(c) {
    if (NATIVE || triedName || c.id !== originId || !c.mdns || location.host === c.mdns || !/^\d+\.\d+\.\d+\.\d+:/.test(location.host)) return;
    triedName = true;
    const probe = new WebSocket(`ws://${c.mdns}/ws`);
    const timer = setTimeout(() => probe.close(), 4000);
    const step = handshake(probe, c, (result) => {
      clearTimeout(timer);
      probe.onclose = null;
      probe.close();
      if (result !== 'ok') return;
      // La lista viaja tras la "#", que nunca se envía por la red
      const bag = btoa(unescape(encodeURIComponent(localStorage.getItem('computers'))));
      location.replace(`http://${c.mdns}/#move=${bag}`);
    });
    probe.onmessage = (ev) => { try { step(JSON.parse(ev.data)); } catch { /* nada */ } };
  }

  // ---------- Elegir, renombrar y quitar ----------
  function leaveCurrent() {
    disconnect();
    retry = 0;
    tries = 0;
    $('trouble').hidden = true;
    testResult.className = 'test__result';
    testResult.textContent = 'Pulsa el botón y el ordenador hará un sonido.';
    emit('reset', {}); // cada ordenador tiene sus propios accesos: se olvida lo del anterior
  }

  function select(id) {
    leaveCurrent();
    currentId = id;
    store();
    openPanel();
  }

  function rename(id, name) {
    const c = computers.find((x) => x.id === id);
    if (!c || !name.trim()) return;
    c.name = name.trim().slice(0, 30);
    store();
    if (id === currentId) $('hostName').textContent = c.name;
  }

  function forget(id) {
    if (id === currentId) {
      window.Panel.send({ type: 'unpair' }); // si está conectado, también se borra en el ordenador
      leaveCurrent();
      currentId = null;
    }
    computers = computers.filter((c) => c.id !== id);
    store();
    if (!computers.length) showWelcome();
  }

  function openPanel() {
    const c = current();
    if (!c) return computers.length ? show('computers') : showWelcome();
    $('hostName').textContent = c.name;
    show('panel');
    connect();
  }

  function showWelcome(message) {
    setStatus('', 'Sin emparejar');
    $('welcomeError').textContent = message || '';
    show('welcome');
  }

  // ---------- Emparejar ----------
  const LOCAL = /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[a-z0-9-]+\.local|localhost|127\.0\.0\.1)(:\d{1,5})?$/i;

  function deviceName() {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    const m = /Android [^;)]*; ([^;)]+)/.exec(ua);
    if (m && m[1].trim() !== 'K') return m[1].replace(/ Build.*/, '').trim();
    return /Android/.test(ua) ? 'Móvil Android' : 'Navegador';
  }

  // Enlaces que valen para emparejar (devuelve { host, id, code } o null):
  //   http://192.168.1.20:3000/vincular#id=<ordenador>&c=<código>   (QR y enlace de "Vincular móvil")
  //   panelmovil://pair?a=192.168.1.20:3000&id=<ordenador>&c=<código> (enlace propio de la app)
  //   http://192.168.1.20:3000/#pair=<código>                          (QR de versiones anteriores)
  function parseLink(text) {
    let host, q, code;
    try {
      const app = /^panelmovil:\/\/pair\/?\?(.*)$/i.exec(text);
      if (app) {
        q = new URLSearchParams(app[1]);
        host = q.get('a');
      } else {
        const u = new URL(text);
        if (u.protocol !== 'http:') return null;
        host = u.host;
        const old = /^#pair=([0-9a-f]{32})$/.exec(u.hash);
        q = old ? new URLSearchParams({ c: old[1] }) : u.pathname === '/vincular' ? new URLSearchParams(u.hash.slice(1)) : null;
      }
      code = q && q.get('c');
    } catch { return null; }
    const id = q.get('id');
    if (!/^[0-9a-f]{32}$/.test(code || '') || !LOCAL.test(host || '') || (id && !/^[0-9a-f]{16}$/.test(id))) return null;
    return { host, id, code };
  }

  function pairFromUrl(url) {
    const link = parseLink(String(url || '').trim());
    if (!link) return Promise.reject(new Error('Ese código no es de Panel Móvil.'));
    const { code } = link;
    const u = { host: link.host };

    leaveCurrent();
    pairing = true;
    setStatus('', 'Emparejando…');
    return new Promise((resolve, reject) => {
      const sock = new WebSocket(`ws://${u.host}/ws`);
      let hello = null, done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        pairing = false;
        clearTimeout(timer);
        sock.close();
        if (err) {
          reject(new Error(err));
          if (current()) openPanel(); else showWelcome(err);
        } else resolve();
      };
      const timer = setTimeout(() => finish('No llego al ordenador. ¿Está el móvil en la misma WiFi?'), 8000);

      sock.onerror = () => finish('No llego al ordenador. ¿Está el móvil en la misma WiFi?');
      sock.onclose = () => finish('El ordenador ha cortado la conexión. Inténtalo otra vez.');
      sock.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === 'hello') {
          // En esa dirección hay otro ordenador (p. ej. ha cambiado la WiFi): no se le manda el código
          if (link.id && m.id !== link.id) return finish('Ese enlace es de otro ordenador o su dirección ha cambiado. Crea uno nuevo en el ordenador.');
          hello = m;
          const old = computers.find((c) => c.id === m.id);
          // El código del QR no se manda: se demuestra que se tiene (y con él se saca la clave que llega cifrada)
          sock.send(JSON.stringify({
            type: 'pair', proof: hmacSha256(code, `pair|${m.id}|${m.nonce}`), device: deviceName(),
            replaces: old && { deviceId: old.deviceId, proof: hmacSha256(old.secret, `replace|${m.nonce}`) },
          }));
        } else if (m.type === 'paired' && hello) {
          const pad = hmacSha256(code, `clave|${hello.id}|${hello.nonce}|${m.deviceId}`);
          const box = String(m.box || '');
          if (!/^[0-9a-f]{64}$/.test(box)) return finish('El ordenador tiene una versión antigua de Panel Móvil. Actualízalo y vuelve a escanear.');
          const secret = box.match(/../g).map((h, i) => (parseInt(h, 16) ^ parseInt(pad.slice(i * 2, i * 2 + 2), 16)).toString(16).padStart(2, '0')).join('');
          const old = computers.find((c) => c.id === hello.id);
          const entry = {
            id: hello.id, name: old ? old.name : String(hello.name || 'Ordenador').slice(0, 30),
            address: u.host, mdns: hello.mdns, deviceId: m.deviceId, secret,
          };
          computers = old ? computers.map((c) => (c === old ? entry : c)) : [...computers, entry];
          currentId = entry.id;
          store();
          finish();
          openPanel();
        } else if (m.type === 'auth_fail') {
          finish('Ese código ya se ha usado o ha caducado. Crea otro en el ordenador y vuelve a escanear.');
        }
      };
    });
  }

  // ---------- Botón de prueba ----------
  testBtn.addEventListener('click', () => {
    if (!window.Panel.send({ type: 'test' })) return;
    sentAt = performance.now();
    testResult.className = 'test__result';
    testResult.textContent = 'Enviando…';
  });
  function testOk() {
    const ms = Math.round(performance.now() - sentAt);
    testBtn.classList.remove('ok'); void testBtn.offsetWidth; testBtn.classList.add('ok');
    testResult.className = 'test__result ok';
    testResult.textContent = `¡Funciona! «${current().name}» ha respondido en ${ms} ms.`;
    if (navigator.vibrate) navigator.vibrate(40);
  }

  if ('serviceWorker' in navigator && window.isSecureContext && !NATIVE) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // ---------- Arranque (cuando ya han cargado las demás partes) ----------
  window.addEventListener('DOMContentLoaded', () => {
    const hash = location.hash;
    if (hash) history.replaceState(null, '', location.pathname); // el código no se queda en la barra

    // Averigua qué ordenador es el que ha servido esta página
    if (!NATIVE) {
      const who = new WebSocket(`ws://${location.host}/ws`);
      who.onmessage = (ev) => {
        try { const m = JSON.parse(ev.data); if (m.type === 'hello') originId = m.id; } catch { /* nada */ }
        who.close();
      };
    }

    if (hash.startsWith('#move=')) {
      try {
        const bag = JSON.parse(decodeURIComponent(escape(atob(hash.slice(6)))));
        const ids = new Set(bag.list.map((c) => c.id));
        computers = [...computers.filter((c) => !ids.has(c.id)), ...bag.list];
        currentId = bag.current;
        store();
      } catch { /* enlace dañado */ }
    }

    if (hash.startsWith('#pair=')) pairFromUrl(`${location.origin}/${hash}`).catch(() => {});
    else if (current()) openPanel();
    else if (computers.length) show('computers');
    else showWelcome();
  });
})();
