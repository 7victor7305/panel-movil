// Cuenta de Supabase en el móvil (solo en la app de Android) y "¿dónde está cada ordenador?":
// «En casa» (contesta por la WiFi), «En línea por internet» (se ve en su canal privado) o «Desconectado».
// Todavía no manda órdenes por internet (eso llega en la Fase 2).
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
  let channels = [], watching = false, lastRefresh = 0, refreshing = false;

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
      if (event === 'SIGNED_OUT' || (!email && was)) { account = new Map(); online.clear(); unwatch(); }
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
  ];
  const friendly = (err) => {
    const text = `${err && err.message} ${err && err.code} ${err && err.name}`;
    const hit = MESSAGES.find(([re]) => re.test(text));
    return hit ? hit[1] : 'No se ha podido. Inténtalo otra vez.';
  };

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

  async function signOut() {
    unwatch();
    try { if (client) await client.auth.signOut({ scope: 'local' }); } catch { /* sin internet: se borra igual */ }
    try { Object.keys(localStorage).filter((k) => AUTH_KEY.test(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* nada */ }
    email = null;
    account = new Map();
    online.clear();
    emit();
  }

  // ---------- ¿Está en casa? (pregunta por la WiFi a su última dirección) ----------
  async function checkHome(c) {
    if (c.id === P.currentId && P.connected) { home.set(c.id, true); return; }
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

  // ---------- Mirar "en línea" mientras se ve la pantalla Mis ordenadores ----------
  function unwatch() {
    watching = false;
    const old = channels;
    channels = [];
    if (client) old.forEach((ch) => client.removeChannel(ch).catch(() => {}));
  }

  async function watch() {
    if (!client || !email) return;
    unwatch();
    watching = true;
    await client.realtime.setAuth();
    for (const id of account.keys()) {
      const ch = client.channel(`pc:${id}`, { config: { private: true } });
      ch.on('presence', { event: 'sync' }, () => {
        const st = ch.presenceState();
        online.set(id, !!(st.pc && st.pc.length));
        emit();
      }).subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { online.set(id, false); emit(); }
      });
      channels.push(ch);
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
    if (which === 'computers') refresh(true);
    else if (watching) unwatch();
  });
  document.addEventListener('visibilitychange', () => {
    if (!ENABLED) return;
    if (document.hidden) unwatch();
    else if (P.screen === 'computers') refresh(true);
  });

  P.cloud = {
    enabled: ENABLED,
    get email() { return email; },
    signIn, signOut, refresh,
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
