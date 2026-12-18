// Cuenta de Supabase en el móvil (solo en la app de Android) y "¿dónde está cada ordenador?":
// «En casa» (contesta por la WiFi), «En línea por internet» (se ve en su canal privado) o «Desconectado».
// Y el "cartero" para usar el panel por internet (open): cada orden va cifrada y firmada con la clave
// del emparejamiento (como en lib/remote.js del ordenador); Supabase no puede leerla ni inventarla.
// Sin sesión no se conecta a Supabase; la librería solo se carga cuando hace falta.
(() => {
  const P = window.Panel;
  const CFG = window.PANEL_CLOUD || {};
  const ENABLED = P.native && !!(CFG.url && CFG.publishableKey);

  let client = null, loading = null;
  let email = null;                 // cuenta con la que se ha entrado (null = sin sesión)
  let account = new Map();          // ordenadores de la cuenta: id → { id, name, last_seen }
  const online = new Map();         // id → true/false según su canal (Presence)
  const home = new Map();           // id → true/false según si contesta por la WiFi
  const chans = new Map();          // id → { ch, users: Set('watch' | 'link'), status, waiters }
  let watching = false, lastRefresh = 0, refreshing = false;
  let link = null;                  // conexión por internet en marcha (una como mucho)
  let leaving = false;              // true mientras cerramos sesión nosotros
  let kicked = false;               // la sesión se cerró desde otro sitio (contraseña cambiada, cuenta borrada...)
  const removing = new Map();       // id → canal que se está cerrando (hay que esperar para abrirlo otra vez)

  const emit = () => P.emitCloud && P.emitCloud();
  const AUTH_KEY = /^sb-.+-auth-token$/;
  const hasStoredSession = () => { try { return Object.keys(localStorage).some((k) => AUTH_KEY.test(k)); } catch { return false; } };

  // La librería de Supabase (≈220 KB) solo se carga si hay sesión o se va a iniciar
  function lib() {
    if (window.supabase) return Promise.resolve(window.supabase);
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/supabase.js';
        s.onload = () => resolve(window.supabase);
        s.onerror = () => { loading = null; reject(new Error('No se ha podido cargar')); };
        document.head.append(s);
      });
    }
    return loading;
  }

  async function getClient() {
    if (client) return client;
    const sb = await lib();
    // La sesión se guarda en el almacenamiento de la app (no va a las copias de Google: allowBackup=false)
    client = sb.createClient(CFG.url, CFG.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: window.localStorage },
    });
    client.auth.onAuthStateChange((event, session) => {
      const was = email;
      email = session && session.user ? session.user.email : null;
      if (event === 'SIGNED_OUT' || (!email && was)) {
        if (!leaving && was) kicked = true;
        account = new Map(); online.clear(); unwatch(); if (link) link.lost('signed_out');
      }
      if (email) kicked = false;
      if (was !== email) emit();
    });
    return client;
  }

  // ---------- Al abrir la app: ¿había sesión? ----------
  async function init() {
    if (!ENABLED || !hasStoredSession()) return;
    try {
      const c = await getClient();
      const { data } = await c.auth.getSession(); // sin internet, devuelve la guardada sin fallar
      email = data.session && data.session.user ? data.session.user.email : null;
      emit();
    } catch { /* sin internet: se intentará al abrir Mis ordenadores */ }
  }

  // ---------- Entrar, crear cuenta y salir ----------
  const MESSAGES = [
    [/invalid login credentials/i, 'Correo o contraseña incorrectos.'],
    [/email not confirmed/i, 'Falta confirmar el correo: mira tu bandeja de entrada.'],
    [/already registered|already been registered|user already exists/i, 'Ya existe una cuenta con ese correo. Pulsa «Iniciar sesión».'],
    [/password should be at least|weak password/i, 'La contraseña es demasiado corta: usa al menos 8 caracteres.'],
    [/unable to validate email|invalid email|email address .* is invalid/i, 'Ese correo no parece válido.'],
    [/rate limit|too many/i, 'Demasiados intentos seguidos. Espera unos minutos.'],
    [/failed to fetch|network|load failed|no se ha podido cargar/i, 'Sin conexión con internet. Comprueba la red y vuelve a intentarlo.'],
    [/token has expired|otp.*(expired|invalid)|invalid.*(otp|token)/i, 'El código no es correcto o ha caducado. Pide otro.'],
    [/should be different|same_password/i, 'La contraseña nueva tiene que ser distinta de la actual.'],
    [/not authorized|email_address_not_authorized|smtp|sending.*email|error sending/i, 'No se ha podido enviar el correo. El servidor de correo de las cuentas aún no está preparado.'],
    [/reauthentication|reauth/i, 'Por seguridad, cierra sesión y vuelve a entrar antes de cambiar la contraseña.'],
  ];
  const friendly = (err) => {
    const text = `${err && err.message} ${err && err.code} ${err && err.name}`;
    const hit = MESSAGES.find(([re]) => re.test(text));
    if (hit) return hit[1];
    if (err && err.status >= 500) return 'El servicio de cuentas no responde. Si lleva días sin usarse puede estar en pausa: inténtalo más tarde.';
    console.warn('Panel: cuenta', err); // nunca en pantalla
    return 'No se ha podido. Inténtalo otra vez.';
  };
  const validEmail = (m) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m);

  // «He olvidado mi contraseña» (1): llega un código de 6 cifras por correo
  async function forgot(mail) {
    mail = String(mail || '').trim().toLowerCase();
    if (!validEmail(mail)) return 'Escribe tu correo.';
    try {
      const { error } = await (await getClient()).auth.resetPasswordForEmail(mail);
      return error ? friendly(error) : null;
    } catch (err) { return friendly(err); }
  }

  // «He olvidado mi contraseña» (2): código + contraseña nueva; queda la sesión iniciada
  async function reset(mail, code, password) {
    mail = String(mail || '').trim().toLowerCase();
    code = String(code || '').replace(/\s+/g, '');
    if (!/^\d{6,10}$/.test(code)) return 'Escribe el código de 6 cifras que te ha llegado por correo.';
    if (String(password || '').length < 8) return 'La contraseña nueva debe tener al menos 8 caracteres.';
    try {
      const c = await getClient();
      const v = await c.auth.verifyOtp({ email: mail, token: code, type: 'recovery' });
      if (v.error || !v.data.session) return friendly(v.error);
      const u = await c.auth.updateUser({ password: String(password) });
      if (u.error) return friendly(u.error);
      email = v.data.session.user.email;
      lastRefresh = 0;
      emit();
      return null;
    } catch (err) { return friendly(err); }
  }

  // «Cambiar contraseña»: se comprueba la actual entrando con ella, y luego se cambia
  async function changePassword(current, password) {
    if (!email) return 'Primero inicia sesión.';
    if (String(password || '').length < 8) return 'La contraseña nueva debe tener al menos 8 caracteres.';
    try {
      const c = await getClient();
      const s = await c.auth.signInWithPassword({ email, password: String(current || '') });
      if (s.error) return /invalid login/i.test(s.error.message) ? 'La contraseña actual no es correcta.' : friendly(s.error);
      const u = await c.auth.updateUser({ password: String(password) });
      return u.error ? friendly(u.error) : null;
    } catch (err) { return friendly(err); }
  }

  // «Borrar mi cuenta»: la borra en Supabase con todos sus ordenadores (función de supabase/setup.sql)
  async function deleteAccount() {
    if (!email) return 'Primero inicia sesión.';
    try {
      const c = await getClient();
      leaving = true;
      const { error } = await c.rpc('delete_my_account');
      leaving = false;
      if (error) return friendly(error);
    } catch (err) { leaving = false; return friendly(err); }
    await signOut();
    return null;
  }

  async function signIn(mail, password, create) {
    mail = String(mail || '').trim().toLowerCase();
    password = String(password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return 'Escribe un correo válido.';
    if (password.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
    try {
      const c = await getClient();
      const creds = { email: mail, password };
      const { data, error } = create ? await c.auth.signUp(creds) : await c.auth.signInWithPassword(creds);
      if (error) return friendly(error);
      if (!data.session) return 'Cuenta creada. Confirma el correo que te ha llegado y luego inicia sesión.';
      email = data.session.user.email;
      lastRefresh = 0;
      emit();
      return null;
    } catch (err) { return friendly(err); }
  }

  // everywhere = «Cerrar sesión en todos mis dispositivos» (por si se pierde un móvil). Devuelve un error o null.
  async function signOut(everywhere = false) {
    unwatch();
    if (link) link.lost('signed_out');
    leaving = true;
    let problem = null;
    try {
      if (client) {
        const out = await client.auth.signOut({ scope: everywhere ? 'global' : 'local' });
        if (everywhere && out.error) problem = 'No se ha podido cerrar en los demás dispositivos (¿sin internet?). En este sí se ha cerrado.';
      }
    } catch { if (everywhere) problem = 'No se ha podido cerrar en los demás dispositivos (¿sin internet?). En este sí se ha cerrado.'; }
    leaving = false;
    kicked = false;
    try { Object.keys(localStorage).filter((k) => AUTH_KEY.test(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* nada */ }
    email = null;
    account = new Map();
    online.clear();
    emit();
    return problem;
  }

  // ¿Sigue valiendo la sesión? Si se cerró desde otro dispositivo, Supabase lo dice y supabase-js la borra
  // (avisa con SIGNED_OUT → kicked). Se mira al volver a la app, al abrir Mis ordenadores y cada 5 minutos.
  let lastCheck = 0;
  async function check(force) {
    if (!client || !email || leaving || (!force && Date.now() - lastCheck < 60 * 1000)) return;
    lastCheck = Date.now();
    try {
      const { error } = await client.auth.getUser();
      if (error && email && /session|jwt|not.?found|missing/i.test(`${error.message} ${error.code}`) && !/fetch|network/i.test(error.message)) {
        kicked = true;
        await signOut();
        kicked = true; // signOut lo borra: aquí sí ha sido desde fuera
        emit();
      }
    } catch { /* sin internet: no se sabe */ }
  }
  setInterval(() => { if (!document.hidden) check(true); }, 5 * 60 * 1000);

  // ---------- ¿Está en casa? (pregunta por la WiFi a su última dirección) ----------
  async function checkHome(c) {
    if (c.id === P.currentId && P.connected && !P.remote) { home.set(c.id, true); return; }
    if (!c.address) { home.set(c.id, false); return; }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    try {
      const r = await fetch(`http://${c.address}/hola`, { signal: ctrl.signal, cache: 'no-store' });
      const j = await r.json();
      home.set(c.id, j && j.app === 'panel-movil' && j.id === c.id);
    } catch { home.set(c.id, false); }
    clearTimeout(t);
  }

  // ---------- Canales privados pc:<id> (uno por ordenador, compartido entre "en línea" y la conexión) ----------
  function channelFor(id) {
    let entry = chans.get(id);
    if (entry) return entry;
    const ch = client.channel(`pc:${id}`, { config: { private: true } });
    entry = { ch, users: new Set(), status: 'joining', waiters: [] };
    ch.on('presence', { event: 'sync' }, () => {
      if (chans.get(id) !== entry) return;
      const st = ch.presenceState();
      const on = !!(st.pc && st.pc.length);
      online.set(id, on);
      emit();
      if (!on && link && link.id === id && link.ready) link.lost('gone'); // el ordenador se ha ido
    });
    ch.on('broadcast', { event: 'res' }, (m) => { if (chans.get(id) === entry && link && link.id === id) link.receive(m.payload); });
    ch.subscribe((status, err) => {
      if (chans.get(id) !== entry) return;
      entry.status = status;
      if (status === 'SUBSCRIBED') { entry.waiters.splice(0).forEach((w) => w(true)); return; }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        online.set(id, false);
        emit();
        entry.waiters.splice(0).forEach((w) => w(false));
        // Sin permiso = ese ordenador no está en esta cuenta (o ha cerrado sesión en él)
        if (link && link.id === id) link.lost(status === 'CHANNEL_ERROR' && /unauthori|permission/i.test(err && err.message) ? 'denied' : 'channel');
      }
    });
    chans.set(id, entry);
    return entry;
  }
  function joined(entry) {
    if (entry.status === 'SUBSCRIBED') return Promise.resolve(true);
    return new Promise((resolve) => entry.waiters.push(resolve));
  }
  function release(id, who) {
    const entry = chans.get(id);
    if (!entry) return;
    entry.users.delete(who);
    if (entry.users.size) return;
    chans.delete(id);
    entry.waiters.splice(0).forEach((w) => w(false));
    if (client) removing.set(id, client.removeChannel(entry.ch).catch(() => {}).finally(() => removing.delete(id)));
  }

  // ---------- Mirar "en línea" mientras se ve la pantalla Mis ordenadores ----------
  function unwatch() {
    watching = false;
    for (const id of [...chans.keys()]) release(id, 'watch');
  }

  async function watch() {
    if (!client || !email) return;
    unwatch();
    watching = true;
    await client.realtime.setAuth();
    for (const id of account.keys()) {
      await removing.get(id);
      if (!watching) return;
      channelFor(id).users.add('watch');
    }
  }

  // Se llama al entrar en Mis ordenadores (y al volver a la app con esa pantalla delante)
  async function refresh(force) {
    if (!ENABLED || refreshing || (!force && Date.now() - lastRefresh < 15000 && watching)) return;
    refreshing = true;
    lastRefresh = Date.now();
    await Promise.all(P.computers.map(checkHome));
    emit();
    try {
      if (email || hasStoredSession()) {
        const c = await getClient();
        const { data, error } = await c.from('computers').select('id,name,last_seen').order('name');
        if (error) throw error;
        account = new Map(data.map((r) => [r.id, r]));
        for (const id of [...online.keys()]) if (!account.has(id)) online.delete(id);
        if (P.screen === 'computers') await watch();
      }
    } catch { /* sin internet: se queda lo último que se supo */ }
    refreshing = false;
    emit();
  }

  P.on('screen', (which) => {
    if (!ENABLED) return;
    if (which === 'computers') { check(); refresh(true); }
    else if (watching) unwatch();
  });
  document.addEventListener('visibilitychange', () => {
    if (!ENABLED) return;
    if (document.hidden) unwatch();
    else { check(); if (P.screen === 'computers') refresh(true); }
  });

  // ---------- Cifrar y firmar (igual que lib/remote.js en el ordenador) ----------
  const subtle = window.crypto && window.crypto.subtle;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const hexBytes = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
  const toHex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const randomHex = (n) => toHex(crypto.getRandomValues(new Uint8Array(n)));
  function b64(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i += 0x8000) out += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(out);
  }
  const unb64 = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
  let clockOffset = 0; // diferencia con la hora del ordenador (la dice él, firmada, si no cuadra)

  async function keysFor(c) {
    const aes = await subtle.importKey('raw', hexBytes(hmacSha256(c.secret, `cifrar|${c.id}|${c.deviceId}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const mac = await subtle.importKey('raw', enc.encode(c.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return { aes, mac };
  }
  const sign = async (k, text) => toHex(await subtle.sign('HMAC', k.mac, enc.encode(text)));

  async function seal(c, k, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, k.aes, enc.encode(JSON.stringify(obj))));
    const e = { d: c.deviceId, t: Date.now() + clockOffset, n: randomHex(12), iv: b64(iv), c: b64(ct) };
    e.h = await sign(k, `pedir|${c.id}|${c.deviceId}|${e.t}|${e.n}|${e.iv}|${e.c}`);
    return e;
  }

  async function unseal(c, k, e) {
    if (!e || e.to !== c.deviceId || typeof e.c !== 'string' || typeof e.iv !== 'string') return null;
    const good = await sign(k, `responder|${c.id}|${c.deviceId}|${e.t}|${e.n}|${e.iv}|${e.c}`);
    if (good !== e.h) return null; // no lo ha firmado nuestro ordenador
    try {
      return JSON.parse(dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) }, k.aes, unb64(e.c))));
    } catch { return null; }
  }

  // ---------- Usar el panel por internet ----------
  // open(c, { onMessage, onClose }) → { send(obj), close() }. Manda "hello"; el ordenador contesta auth_ok.
  // Avisa cada 30 s de que sigue ahí; si el ordenador calla 70 s o se va de su canal, se da por perdida.
  function open(c, handlers) {
    if (link) link.lost('replaced');
    const me = {
      id: c.id, ready: false, closed: false, keys: null, seen: new Set(), heard: Date.now(), timer: null, retry: null,
      queue: Promise.resolve(),
      async receive(e) {
        if (me.closed || !me.keys || !e || me.seen.has(e.n)) return; // repetido
        const m = await unseal(c, me.keys, e);
        if (!m || me.closed) return;
        me.seen.add(e.n);
        if (me.seen.size > 500) me.seen = new Set([...me.seen].slice(-250));
        me.heard = Date.now();
        if (m.type === 'remote_clock') { // nuestra hora no cuadra con la suya: se ajusta y se repite el saludo
          clockOffset = Number(m.now) - Date.now();
          if (me.retry) { const r = me.retry; me.retry = null; me.send(r); }
          return;
        }
        if (m.type === 'auth_ok') {
          me.ready = true;
          // La hora del ordenador: las órdenes de control caducan a los 30 s, así que se ajusta si difiere más de 3 s
          if (Number.isFinite(m.now) && Math.abs(m.now - (Date.now() + clockOffset)) > 3000) clockOffset = m.now - Date.now();
        }
        if (m.type === 'pong') return;
        handlers.onMessage(m);
      },
      send(obj) {
        if (me.closed) return false;
        if (obj.type === 'hello' && !me.ready) me.retry = obj;
        me.queue = me.queue.then(async () => {
          const entry = chans.get(c.id);
          if (!entry || entry.status !== 'SUBSCRIBED') return;
          await entry.ch.send({ type: 'broadcast', event: 'cmd', payload: await seal(c, me.keys, obj) });
        }).catch(() => {});
        return true;
      },
      lost(why) {
        if (me.closed) return;
        me.close(false);
        handlers.onClose(why);
      },
      close(sayBye = true) {
        if (me.closed) return;
        if (sayBye && me.ready) me.send({ type: 'bye' });
        me.closed = true;
        clearInterval(me.timer);
        if (link === me) link = null;
        me.queue.then(() => release(c.id, 'link'));
      },
    };
    link = me;
    (async () => {
      if (!subtle) throw new Error('sin cifrado');
      me.keys = await keysFor(c);
      const cl = await getClient();
      if (!email) {
        const { data } = await cl.auth.getSession();
        email = data.session && data.session.user ? data.session.user.email : null;
        if (!email) throw Object.assign(new Error('sin sesión'), { why: 'signed_out' });
      }
      await check();
      if (!email) throw Object.assign(new Error('sin sesión'), { why: 'signed_out' });
      await cl.realtime.setAuth();
      await removing.get(c.id);
      if (me.closed) return;
      const entry = channelFor(c.id);
      entry.users.add('link');
      if (!(await joined(entry))) throw new Error('canal');
      if (me.closed) return;
      me.send({ type: 'hello' });
      me.timer = setInterval(() => {
        if (me.ready && Date.now() - me.heard > 70 * 1000) return me.lost('silence');
        me.send({ type: 'ping' });
      }, 30 * 1000);
    })().catch((err) => me.lost(err && err.why ? err.why : navigator.onLine === false ? 'offline' : 'fail'));
    return me;
  }

  async function removeFromAccount(id) {
    try {
      const c = await getClient();
      const { error } = await c.from('computers').delete().eq('id', id);
      if (error) return friendly(error);
      account.delete(id);
      online.delete(id);
      release(id, 'watch');
      emit();
      return null;
    } catch (err) { return friendly(err); }
  }

  // Para la hoja de conexión: ¿hay sesión?, ¿el ordenador está en la cuenta?, ¿está en línea ahora?
  async function reach(id) {
    if (!ENABLED) return { signedIn: false };
    try {
      const c = await getClient();
      if (!email) {
        const { data } = await c.auth.getSession();
        email = data.session && data.session.user ? data.session.user.email : null;
      }
      if (!email) return { signedIn: false };
      const { data, error } = await c.from('computers').select('id').eq('id', id);
      if (error) throw error;
      if (!data.length) return { signedIn: true, inAccount: false };
      await c.realtime.setAuth();
      await removing.get(id);
      const entry = channelFor(id);
      entry.users.add('reach');
      const ok = await Promise.race([joined(entry), new Promise((r) => setTimeout(() => r(false), 6000))]);
      for (let i = 0; ok && !online.get(id) && i < 15; i++) await new Promise((r) => setTimeout(r, 200)); // la lista de presentes llega justo después
      const on = !!online.get(id);
      release(id, 'reach');
      return { signedIn: true, inAccount: true, online: on };
    } catch { return { error: true }; } // sin internet
  }

  P.cloud = {
    enabled: ENABLED,
    get email() { return email; },
    signIn, signOut, signOutAll: () => signOut(true), check, refresh, open, reach, forgot, reset, changePassword, deleteAccount, removeFromAccount,
    get kicked() { return kicked; }, // para decir «se ha cerrado la sesión» en vez de nada
    // ¿Se puede intentar por internet? (hay sesión; si el ordenador no está, el intento falla solo)
    canReach() { return ENABLED && !!(email || hasStoredSession()); },
    // Dónde está un ordenador vinculado: 'home', 'online', 'off' o null (aún no se sabe)
    where(id) {
      if (home.get(id)) return 'home';
      if (email && online.get(id)) return 'online';
      if (!home.has(id)) return null;
      return 'off';
    },
    // Ordenadores de la cuenta que este móvil aún no tiene vinculados
    unpaired() {
      const mine = new Set(P.computers.map((c) => c.id));
      return [...account.values()].filter((r) => !mine.has(r.id)).map((r) => ({ ...r, online: !!online.get(r.id) }));
    },
  };

  init();
})();
