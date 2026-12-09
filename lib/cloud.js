// Conexión desde fuera de casa (Supabase): cuenta, registro del ordenador y "en línea" (Presence).
// - Apagado por defecto. Solo habla con Supabase si el interruptor está encendido y hay sesión
//   (o mientras se inicia/cierra sesión o se crea una cuenta, porque lo pide el usuario).
// - La contraseña no se guarda: solo la sesión, cifrada con DPAPI, en DATA_DIR/cloud.json.
// - Si no hay internet o Supabase falla, lo local sigue igual y se reintenta con esperas crecientes.
// - En su canal privado pc:<id> dice "estoy aquí" (Presence) y hace de cartero de las órdenes de los
//   móviles (evento 'cmd') y sus respuestas ('res'). Abrirlas y comprobarlas es cosa de lib/remote.js.
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { DATA_DIR, PC_NAME } = require('./paths');
const secret = require('./secret');
const CONFIG = require('../public/cloud-config.js');

const FILE = path.join(DATA_DIR, 'cloud.json');
const DAY = 24 * 60 * 60 * 1000;
// Cada cuánto se pregunta a Supabase si la sesión sigue valiendo (por si se cerró desde otro dispositivo)
const SESSION_CHECK_MS = Number(process.env.PANEL_SESSION_CHECK_MS) || 5 * 60 * 1000;
const KICKED = 'Se cerró la sesión desde otro dispositivo. Vuelve a entrar.';
const MAX_WAIT = 10 * 60 * 1000;

const events = new EventEmitter();
let computerId = null, version = '';
let saved = { enabled: false, email: null, session: null, lastSeenSent: 0 }; // lo que hay en cloud.json
let store = new Map();      // lo que supabase-js guarda (la sesión), descifrado, solo en memoria
let client = null, channel = null;
let status = 'off';         // off | signed_out | connecting | online | offline | taken | error
let detail = '';            // explicación para la ventana
let retryTimer = null, dailyTimer = null, checkTimer = null, waitMs = 0, failing = false, generation = 0;

// ---------- Guardar y leer cloud.json ----------
function writeFile() {
  try { fs.writeFileSync(FILE, JSON.stringify(saved, null, 2)); }
  catch (err) { console.error('  ! No se pudo guardar cloud.json:', err.message); }
}

let saving = Promise.resolve();
function persistSession() { // se llama cada vez que supabase-js cambia la sesión (entrar, renovar, salir)
  saving = saving.then(async () => {
    saved.session = store.size ? await secret.protect(JSON.stringify([...store])) : null;
    writeFile();
  }).catch((err) => console.error('  ! No se pudo cifrar la sesión:', err.message));
  return saving;
}

const storage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, v); persistSession(); },
  removeItem: (k) => { if (store.delete(k)) persistSession(); },
};

async function load() {
  try { saved = { ...saved, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { return; }
  if (!saved.session) return;
  try { store = new Map(JSON.parse(await secret.unprotect(saved.session))); }
  catch {
    // Cifrada por otro usuario de Windows u otro ordenador: hay que volver a iniciar sesión
    console.log('  ! La sesión guardada no se puede leer: hay que iniciar sesión otra vez.');
    store = new Map();
    saved.session = null;
    writeFile();
  }
}

// ---------- Estado para la ventana ----------
let lastSent = '';
function setStatus(s, d = '') {
  status = s;
  detail = d;
  const now = JSON.stringify(getStatus()); // avisa si cambia cualquier cosa (también el correo)
  if (now === lastSent) return;
  lastSent = now;
  events.emit('change');
}
function getStatus() {
  return { type: 'cloud_status', status, detail, enabled: saved.enabled, email: hasSession() ? saved.email : null };
}
const hasSession = () => store.size > 0;

// ---------- Cliente de Supabase (solo existe mientras hace falta) ----------
function getClient() {
  if (client) return client;
  if (!CONFIG.url || !CONFIG.publishableKey) throw new Error('Falta la configuración de Supabase.');
  const { createClient } = require('@supabase/supabase-js');
  client = createClient(CONFIG.url, CONFIG.publishableKey, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    realtime: { params: { log_level: 'error' } },
  });
  const mine = client;
  mine.auth.onAuthStateChange((event) => {
    // No lo hemos pedido aquí: la sesión ya no vale («cerrar en todos», contraseña cambiada en otro dispositivo...)
    if (event === 'SIGNED_OUT' && !expectSignOut && client === mine) setTimeout(kicked, 0);
  });
  return client;
}

let kicking = false;
async function kicked() {
  if (kicking || !saved.email) return; // (supabase-js puede haber borrado ya la sesión: se mira el correo)
  kicking = true;
  console.log('  ! La sesión de Supabase se ha cerrado desde otro dispositivo.');
  generation++;
  await signOutLocal();
  saved.email = null;
  writeFile();
  kicking = false;
  setStatus(saved.enabled ? 'signed_out' : 'off', KICKED);
}

// ¿Sigue valiendo la sesión? (sin internet no se sabe: no se hace nada)
async function checkSession() {
  if (!client || !hasSession() || expectSignOut) return;
  try {
    const { error } = await client.auth.getUser();
    if (error && !isNetworkError(error) && (error.status === 401 || error.status === 403 || /session|jwt|not.?found|missing/i.test(`${error.message} ${error.code}`))) await kicked();
  } catch { /* sin internet */ }
}
let expectSignOut = false; // true mientras cerramos sesión nosotros (para no confundirlo con un cierre desde fuera)

async function dropClient() {
  clearTimeout(retryTimer);
  clearInterval(dailyTimer);
  clearInterval(checkTimer);
  retryTimer = dailyTimer = checkTimer = null;
  const c = client;
  client = channel = null;
  if (!c) return;
  try { c.auth.stopAutoRefresh(); } catch { /* nada */ }
  try { await c.removeAllChannels(); } catch { /* nada */ }
  try { c.realtime.disconnect(); } catch { /* nada */ }
}

// ---------- Ponerse "en línea" ----------
function shouldRun() { return saved.enabled && hasSession(); }

function scheduleRetry(why) {
  if (!failing) console.log(`  ! Sin conexión con Supabase (${why}). Lo local sigue funcionando; se reintentará.`);
  failing = true;
  setStatus('offline', /pausa|no responde/.test(why)
    ? 'El servicio de cuentas no responde (si lleva días sin usarse, puede estar en pausa). Se reintentará solo.'
    : 'Sin conexión con internet o con el servidor. Se reintentará solo.');
  waitMs = Math.min(MAX_WAIT, waitMs ? waitMs * 2 : 5000);
  const gen = generation;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { if (gen === generation) goOnline(); }, waitMs);
}

const isNetworkError = (e) => !e || e.name === 'AuthRetryableFetchError' || /fetch|network|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/i.test(`${e.message} ${e.cause && e.cause.code}`);

async function registerComputer(c) {
  const name = PC_NAME.slice(0, 80);
  const ins = await c.from('computers').insert({ id: computerId, name });
  if (!ins.error) return 'ok';
  if (ins.error.code !== '23505') throw ins.error; // 23505 = ya existe
  // Ya existe: si es de esta cuenta, se actualiza; si no se puede, es de otra cuenta
  const upd = await c.from('computers').update({ name, last_seen: new Date().toISOString() }).eq('id', computerId).select('id');
  if (upd.error) throw upd.error;
  return upd.data && upd.data.length ? 'ok' : 'taken';
}

async function touchLastSeen() {
  if (!client || status !== 'online' || Date.now() - saved.lastSeenSent < DAY - 60 * 1000) return;
  const r = await client.from('computers').update({ last_seen: new Date().toISOString() }).eq('id', computerId);
  if (!r.error) { saved.lastSeenSent = Date.now(); writeFile(); }
}

async function goOnline() {
  if (!shouldRun()) return;
  const gen = ++generation;
  setStatus('connecting', 'Conectando con internet…');
  let c;
  try { c = getClient(); } catch (err) { return setStatus('error', err.message); }

  try {
    const { data, error } = await c.auth.getSession();
    if (gen !== generation) return;
    if (error) throw error;
    if (!data.session) { // la sesión ya no vale (la cerraron desde fuera o caducó del todo)
      await signOutLocal();
      return setStatus('signed_out', 'La sesión ha caducado. Inicia sesión otra vez.');
    }
    c.auth.startAutoRefresh(); // renueva la sesión antes de que caduque (en Node no arranca sola)
    const reg = await registerComputer(c);
    if (gen !== generation) return;
    if (reg === 'taken') {
      await dropClient();
      return setStatus('taken', 'Este ordenador ya está registrado en otra cuenta. Entra con esa cuenta, o ciérrale la sesión allí para liberarlo.');
    }
    saved.lastSeenSent = Date.now();
    writeFile();
  } catch (err) {
    if (gen !== generation) return;
    if (isNetworkError(err)) return scheduleRetry('sin internet');
    if (err && (err.status === 400 || err.status === 401 || err.code === 'refresh_token_not_found' || err.code === 'session_not_found')) {
      await signOutLocal();
      return setStatus('signed_out', 'La sesión ya no es válida. Inicia sesión otra vez.');
    }
    console.error('  ! Supabase:', err && (err.message || err.code));
    return scheduleRetry(err && err.status >= 500 ? 'el servicio no responde, ¿proyecto en pausa?' : 'error del servidor');
  }

  // Canal privado del ordenador: solo su dueño puede entrar (reglas de supabase/setup.sql)
  if (channel) { try { await c.removeChannel(channel); } catch { /* nada */ } }
  await c.realtime.setAuth();
  channel = c.channel(`pc:${computerId}`, { config: { private: true, presence: { key: 'pc' } } });
  channel.on('broadcast', { event: 'cmd' }, (m) => { if (gen === generation) events.emit('cmd', m.payload); });
  channel.subscribe(async (st, err) => {
    if (gen !== generation) return;
    if (st === 'SUBSCRIBED') {
      await channel.track({ kind: 'pc', name: PC_NAME, version, since: new Date().toISOString() });
      if (failing) console.log('  ✔ Conectado otra vez con Supabase.');
      else console.log('  ✔ En línea por internet (Supabase).');
      failing = false;
      waitMs = 0;
      setStatus('online', '');
    } else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') {
      // supabase-js reintenta solo; aquí solo se avisa en la ventana (y una vez en el registro)
      if (!failing) console.log(`  ! Canal de Supabase: ${st}${err ? ' — ' + err.message : ''}`);
      failing = true;
      setStatus('offline', 'Sin conexión con internet o con el servidor. Se reintentará solo.');
    }
  });

  clearInterval(dailyTimer);
  dailyTimer = setInterval(() => touchLastSeen().catch(() => {}), 60 * 60 * 1000); // mira cada hora; escribe una vez al día
  clearInterval(checkTimer);
  checkTimer = setInterval(checkSession, SESSION_CHECK_MS);
}

async function goOffline(s, d) {
  generation++;
  await dropClient();
  setStatus(s, d);
}

async function signOutLocal() {
  await dropClient();
  store = new Map();
  await persistSession();
}

// ---------- Lo que pide la ventana del ordenador ----------
const MESSAGES = [
  [/invalid login credentials/i, 'Correo o contraseña incorrectos.'],
  [/email not confirmed/i, 'Falta confirmar el correo: mira tu bandeja de entrada.'],
  [/already registered|already been registered|user already exists/i, 'Ya existe una cuenta con ese correo. Pulsa «Iniciar sesión».'],
  [/password should be at least|weak password/i, 'La contraseña es demasiado corta: usa al menos 8 caracteres.'],
  [/unable to validate email|invalid email|email address .* is invalid/i, 'Ese correo no parece válido.'],
  [/rate limit|too many/i, 'Demasiados intentos seguidos. Espera unos minutos.'],
  [/signups not allowed|signup is disabled/i, 'Ahora mismo no se pueden crear cuentas nuevas.'],
  [/token has expired|otp.*(expired|invalid)|invalid.*(otp|token)/i, 'El código no es correcto o ha caducado. Pide otro.'],
  [/should be different|same_password/i, 'La contraseña nueva tiene que ser distinta de la actual.'],
  [/not authorized|email_address_not_authorized|smtp|sending.*email|error sending/i, 'No se ha podido enviar el correo. El servidor de correo de las cuentas aún no está preparado.'],
  [/reauthentication|reauth/i, 'Por seguridad, cierra sesión y vuelve a entrar antes de cambiar la contraseña.'],
];
function friendly(err) {
  if (isNetworkError(err)) return 'Sin conexión con internet. Comprueba la red y vuelve a intentarlo.';
  const text = `${err && err.message} ${err && err.code}`;
  const hit = MESSAGES.find(([re]) => re.test(text));
  if (hit) return hit[1];
  if (err && err.status >= 500) return 'El servicio de cuentas no responde. Si lleva días sin usarse puede estar en pausa: inténtalo más tarde.';
  console.error('  ! Supabase (cuenta):', err && (err.message || err.code)); // el detalle, solo al registro
  return 'No se ha podido. Inténtalo otra vez.';
}

function checkCredentials(email, password) {
  email = String(email || '').trim().toLowerCase();
  password = String(password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw Object.assign(new Error('Escribe un correo válido.'), { userMessage: true });
  if (password.length < 8 || password.length > 200) throw Object.assign(new Error('La contraseña debe tener al menos 8 caracteres.'), { userMessage: true });
  return { email, password };
}

async function signIn(email, password, create) {
  let creds;
  try { creds = checkCredentials(email, password); } catch (err) { return { ok: false, message: err.message }; }
  await signOutLocal(); // por si había otra sesión a medias
  generation++;
  const c = getClient();
  const { data, error } = create ? await c.auth.signUp(creds) : await c.auth.signInWithPassword(creds);
  if (error || !data.session) {
    await signOutLocal();
    setStatus('signed_out', '');
    if (!error && create) return { ok: false, message: 'Cuenta creada. Confirma el correo que te ha llegado y luego inicia sesión.' };
    return { ok: false, message: friendly(error) };
  }
  await afterAuth(creds.email, create ? ' (cuenta nueva)' : '');
  return { ok: true };
}

async function afterAuth(email, note) {
  saved.email = email;
  writeFile();
  await persistSession();
  console.log(`  ✔ Sesión iniciada en Supabase${note}.`);
  if (saved.enabled) goOnline();
  else await goOffline('off', ''); // con el interruptor apagado, no se queda conectado
  setStatus(status, detail);
}

// Con el interruptor apagado, el cliente solo vive mientras se hace lo que pide la ventana
async function idle() { if (!saved.enabled) await goOffline('off', ''); }

// «He olvidado mi contraseña» (1): Supabase manda un correo con un código de 6 cifras
async function forgot(email) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return { ok: false, message: 'Escribe tu correo.' };
  try {
    const { error } = await getClient().auth.resetPasswordForEmail(email);
    if (error) return { ok: false, message: friendly(error) };
    console.log('  ✉ Pedido el código para cambiar la contraseña.');
    return { ok: true };
  } catch (err) { return { ok: false, message: friendly(err) }; }
  finally { if (!hasSession()) await idle(); }
}

// «He olvidado mi contraseña» (2): el código del correo + la contraseña nueva. Queda la sesión iniciada.
async function reset(email, code, password) {
  let creds;
  try { creds = checkCredentials(email, password); } catch (err) { return { ok: false, message: err.message }; }
  code = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6,10}$/.test(code)) return { ok: false, message: 'Escribe el código de 6 cifras que te ha llegado por correo.' };
  await signOutLocal();
  generation++;
  const c = getClient();
  try {
    const v = await c.auth.verifyOtp({ email: creds.email, token: code, type: 'recovery' });
    if (v.error || !v.data.session) { await signOutLocal(); await idle(); return { ok: false, message: friendly(v.error) }; }
    const u = await c.auth.updateUser({ password: creds.password });
    if (u.error) { await signOutLocal(); await idle(); return { ok: false, message: friendly(u.error) }; }
  } catch (err) { await signOutLocal(); await idle(); return { ok: false, message: friendly(err) }; }
  await afterAuth(creds.email, ' (contraseña nueva)');
  return { ok: true };
}

// «Cambiar contraseña»: primero se comprueba la actual (entrando con ella), luego se cambia
async function changePassword(current, password) {
  if (!hasSession() || !saved.email) return { ok: false, message: 'Primero inicia sesión.' };
  if (String(password || '').length < 8 || String(password).length > 200) return { ok: false, message: 'La contraseña nueva debe tener al menos 8 caracteres.' };
  const c = getClient();
  try {
    const s = await c.auth.signInWithPassword({ email: saved.email, password: String(current || '') });
    if (s.error) return { ok: false, message: /invalid login/i.test(s.error.message) ? 'La contraseña actual no es correcta.' : friendly(s.error) };
    const u = await c.auth.updateUser({ password: String(password) });
    if (u.error) return { ok: false, message: friendly(u.error) };
    console.log('  ✔ Contraseña de la cuenta cambiada.');
    return { ok: true, message: 'Contraseña cambiada. En tus otros dispositivos tendrás que volver a iniciar sesión con ella.' };
  } catch (err) { return { ok: false, message: friendly(err) }; }
  finally { await idle(); }
}

// «Borrar mi cuenta»: la borra en Supabase (con sus ordenadores) y olvida la sesión aquí
async function deleteAccount() {
  if (!hasSession()) return { ok: false, message: 'Primero inicia sesión.' };
  generation++;
  try {
    const c = getClient();
    if (channel) await c.removeChannel(channel).catch(() => {});
    expectSignOut = true;
    const { error } = await c.rpc('delete_my_account');
    if (error) throw error;
  } catch (err) {
    expectSignOut = false;
    await idle();
    if (saved.enabled) goOnline();
    return { ok: false, message: friendly(err) };
  }
  await signOutLocal();
  saved.email = null;
  writeFile();
  expectSignOut = false;
  console.log('  ○ Cuenta de Supabase borrada.');
  setStatus(saved.enabled ? 'signed_out' : 'off', '');
  return { ok: true };
}

// Cerrar sesión: el ordenador sale de la cuenta (se quita de "computers") y se olvida la sesión.
async function signOut(everywhere = false) {
  let note = '';
  if (hasSession()) {
    generation++;
    try {
      const c = getClient();
      if (channel) await c.removeChannel(channel).catch(() => {});
      const del = await c.from('computers').delete().eq('id', computerId);
      if (del.error) throw del.error;
      expectSignOut = true;
      // "local" = solo aquí; "global" = «Cerrar sesión en todos mis dispositivos» (por si se pierde un móvil)
      const out = await c.auth.signOut({ scope: everywhere ? 'global' : 'local' });
      if (everywhere && out.error) throw out.error;
    } catch (err) {
      note = everywhere ? 'No se ha podido cerrar la sesión en los demás dispositivos (¿sin internet?). Aquí sí se ha cerrado: vuelve a entrar y pruébalo otra vez.'
        : isNetworkError(err) ? 'Sin internet: la sesión se ha cerrado aquí, pero el ordenador seguirá en tu cuenta hasta que vuelvas a entrar y salir.' : '';
    }
  }
  await signOutLocal();
  expectSignOut = false;
  saved.email = null;
  writeFile();
  console.log(everywhere ? '  ○ Sesión de Supabase cerrada en todos los dispositivos.' : '  ○ Sesión de Supabase cerrada.');
  setStatus(saved.enabled ? 'signed_out' : 'off', '');
  return { ok: true, message: note };
}

async function setEnabled(on) {
  saved.enabled = !!on;
  writeFile();
  if (!saved.enabled) {
    await goOffline('off', '');
    console.log('  ○ Uso fuera de casa: apagado.');
  } else if (!hasSession()) {
    setStatus('signed_out', '');
  } else {
    console.log('  ● Uso fuera de casa: encendido.');
    waitMs = 0;
    failing = false;
    goOnline();
  }
  return { ok: true };
}

// Respuesta para los móviles (ya cifrada y firmada). Devuelve false si ahora no hay conexión.
function sendToPhones(payload) {
  if (!channel || status !== 'online') return false;
  channel.send({ type: 'broadcast', event: 'res', payload }).catch(() => {});
  return true;
}
const isOnline = () => status === 'online';

// ---------- Arranque ----------
async function start(opts) {
  computerId = opts.computerId;
  version = opts.version || '';
  await load();
  if (!saved.enabled) return setStatus('off', '');
  if (!hasSession()) return setStatus('signed_out', '');
  goOnline();
}

// Al salir del programa, dejar el canal con educación (los demás ven "Desconectado" al momento)
async function shutdown() {
  if (!client) return;
  await Promise.race([dropClient(), new Promise((r) => setTimeout(r, 1500))]);
}

module.exports = {
  start, shutdown, getStatus, signIn, signOut, signOutAll: () => signOut(true), checkSession, setEnabled, forgot, reset, changePassword, deleteAccount,
  sendToPhones, isOnline, on: (e, fn) => events.on(e, fn),
};
