// Asistente de IA: chatea, responde preguntas y PROPONE accesos (en el paso B, también rutinas).
// - Una parte común (instrucciones, esquema JSON, validación, historial, límites) y un adaptador pequeño por
//   proveedor (PROVIDERS): añadir otro en el futuro es escribir su `ask` y su `status`.
// - Las llamadas salen SIEMPRE del ordenador. Las claves se guardan cifradas con DPAPI (lib/secret.js) y no
//   salen de aquí: ni al móvil, ni a Supabase, ni al registro, ni a los mensajes de error (solo «…últimos 4»).
// - Nunca guarda, cambia ni ejecuta nada por sí mismo: lo que propone pasa por la misma validación que lo hecho
//   a mano (lib/shortcuts.js) y solo se guarda cuando el usuario pulsa «Guardar».
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { DATA_DIR } = require('./paths');
const secret = require('./secret');
const system = require('./system');
const shortcuts = require('./shortcuts');
const GUIA = require('./asistente-guia');

const FILE = path.join(DATA_DIR, 'asistente.json');
const OLLAMA_URL = (process.env.PANEL_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const GEMINI_URL = (process.env.PANEL_GEMINI_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
const OLLAMA_MODEL = 'qwen3:4b';              // ~2,5 GB: cabe en la tarjeta gráfica (6 GB) del ordenador del usuario
const GEMINI_MODEL = 'gemini-3.5-flash-lite'; // el Flash-Lite estable con nivel gratuito (dic. 2026)
const OLLAMA_EXE = process.env.PANEL_OLLAMA_EXE
  || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe');
const OLLAMA_APP = path.join(path.dirname(OLLAMA_EXE), 'ollama app.exe');
const FIRST_BYTE_MS = Number(process.env.PANEL_ASIS_FIRST_MS) || 90 * 1000; // la primera vez Ollama carga el modelo
const IDLE_MS = Number(process.env.PANEL_ASIS_IDLE_MS) || 60 * 1000;        // sin nada nuevo en este rato → colgado
const CLOUD_MS = Number(process.env.PANEL_ASIS_CLOUD_MS) || 45 * 1000;
const HISTORY = 8;          // mensajes que se reenvían de cada conversación (4 preguntas y 4 respuestas)
const PROP_MS = 30 * 60 * 1000;
const MINUTE_MS = Number(process.env.PANEL_ASIS_MINUTE_MS) || 60 * 1000; // el «minuto» del límite (acortado en pruebas)

const events = new EventEmitter();
let bus = { saveShortcuts: async () => 'No disponible.' };
function fail(msg) { const e = new Error(msg); e.userMessage = true; throw e; }

// ---------- Ajustes (DATA_DIR/asistente.json, fuera de Git) ----------
// { provider: 'ollama'|'gemini'|null (sin la clave = no elegido aún), noGpu, perMin, maxChars, gemini: { k, last4 } }
let settings = load();
let geminiKey = null; // ya descifrada, solo en memoria
function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { return {}; }
}
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, FILE);
  statusCache = null;
  events.emit('settings');
}
const perMin = () => clampInt(settings.perMin, 1, 30, 10);
const maxChars = () => clampInt(settings.maxChars, 200, 4000, 1000);
function clampInt(v, lo, hi, def) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; }
const ollamaInstalled = () => fs.existsSync(OLLAMA_EXE);
// Por defecto: Ollama si está instalado; si no, ninguno hasta que el usuario elija
function provider() {
  if (Object.hasOwn(settings, 'provider')) return PROVIDERS[settings.provider] ? settings.provider : null;
  return ollamaInstalled() ? 'ollama' : null;
}

// Nada de la clave en textos que salen de aquí (registro, errores)
function scrub(text) {
  let s = String(text || '');
  if (geminiKey) s = s.split(geminiKey).join('…');
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, '…').slice(0, 300);
}

// ---------- Esperar con tiempo máximo ----------
async function fetchT(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}
// Lee un cuerpo NDJSON (Ollama) línea a línea; si se queda callado IDLE_MS, se corta
async function* ndjson(res, idleMs) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    let timer;
    const idle = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('idle'), { idle: true })), idleMs); });
    let r;
    try { r = await Promise.race([reader.read(), idle]); } catch (e) { reader.cancel().catch(() => {}); throw e; } finally { clearTimeout(timer); }
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { yield JSON.parse(line); } catch { /* línea rota: se ignora */ } }
    }
  }
  if (buf.trim()) { try { yield JSON.parse(buf); } catch { /* nada */ } }
}

// ======================= Adaptador: Ollama (local) =======================
const OLLAMA_CLOSED = 'Ollama está cerrado. Ábrelo desde el menú Inicio («Ollama») o con «Abrir Ollama» en la pestaña «Asistente» del ordenador.';
const OLLAMA_HUNG = 'Ollama no contesta (puede haberse quedado colgado). Ciérralo desde su icono junto al reloj, vuelve a abrirlo y pregunta otra vez.';
const OLLAMA_NOMODEL = 'Falta descargar el modelo: en el ordenador, pestaña «Asistente», pulsa «Descargar modelo».';

async function ollamaStatus() {
  const installed = ollamaInstalled();
  let running = false, model = false;
  try {
    const r = await fetchT(OLLAMA_URL + '/api/version', {}, 1500);
    running = r.ok;
    if (running) {
      const t = await (await fetchT(OLLAMA_URL + '/api/tags', {}, 3000)).json();
      model = (t.models || []).some((m) => m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL || m.name === OLLAMA_MODEL + ':latest');
    }
  } catch { /* cerrado o colgado */ }
  const ready = running && model;
  const problem = ready ? null
    : !installed && !running ? 'Ollama no está instalado.'
    : !running ? 'Ollama está cerrado.'
    : 'Falta descargar el modelo.';
  return { installed: installed || running, running, model, ready, problem, modelName: OLLAMA_MODEL, size: '2,5 GB', noGpu: !!settings.noGpu, pulling };
}

async function ollamaAsk({ system: sys, messages, schema, onDelta, maxTokens }) {
  const body = {
    model: OLLAMA_MODEL,
    messages: [{ role: 'system', content: sys }, ...messages],
    format: schema, stream: true, think: false, keep_alive: '1m', // se descarga de la tarjeta 1 min después
    options: { temperature: 0.2, num_ctx: 8192, num_predict: maxTokens || 900, ...(settings.noGpu ? { num_gpu: 0 } : {}) },
  };
  let res;
  try {
    res = await fetchT(OLLAMA_URL + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, FIRST_BYTE_MS);
  } catch (e) {
    fail(e.name === 'AbortError' ? OLLAMA_HUNG : OLLAMA_CLOSED);
  }
  if (res.status === 404) fail(OLLAMA_NOMODEL);
  if (!res.ok) {
    console.error(`  ! Asistente: Ollama contestó ${res.status} ${scrub(await res.text().catch(() => ''))}`);
    fail('Ollama ha dado un error. Pregunta otra vez; si sigue, ciérralo junto al reloj y vuelve a abrirlo.');
  }
  let out = '', done = null;
  try {
    for await (const ev of ndjson(res, IDLE_MS)) {
      if (ev.error) {
        console.error('  ! Asistente: Ollama:', scrub(ev.error));
        fail(/not found|pull/i.test(ev.error) ? OLLAMA_NOMODEL : 'Ollama ha dado un error. Pregunta otra vez.');
      }
      if (ev.message && ev.message.content) { out += ev.message.content; if (onDelta) onDelta(out); }
      if (ev.done) { done = ev; break; }
    }
  } catch (e) {
    if (e.userMessage) throw e;
    fail(OLLAMA_HUNG);
  }
  if (!done) fail(OLLAMA_HUNG);
  if (done.done_reason === 'length') return { text: out, cut: true };
  return { text: out };
}

// Descargar el modelo (botón «Descargar modelo»): progreso para la ventana
let pulling = null; // { pct, status } mientras se descarga
async function pullModel() {
  if (pulling) return { ok: true };
  pulling = { pct: 0, status: 'Empezando…' };
  events.emit('pull', pulling);
  try {
    let res;
    try {
      res = await fetchT(OLLAMA_URL + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: OLLAMA_MODEL, stream: true }) }, 30 * 1000);
    } catch { fail(OLLAMA_CLOSED); }
    if (!res.ok) fail('Ollama no ha podido empezar la descarga. Comprueba la conexión a internet y prueba otra vez.');
    const layers = {};
    let ok = false;
    for await (const ev of ndjson(res, 5 * 60 * 1000)) {
      if (ev.error) { console.error('  ! Asistente: descarga:', scrub(ev.error)); fail('La descarga ha fallado. Comprueba la conexión a internet y prueba otra vez.'); }
      if (ev.digest && ev.total) layers[ev.digest] = { total: ev.total, completed: ev.completed || 0 };
      const all = Object.values(layers);
      const total = all.reduce((a, l) => a + l.total, 0), got = all.reduce((a, l) => a + l.completed, 0);
      pulling = { pct: total ? Math.min(100, Math.floor((got / total) * 100)) : 0, status: ev.status === 'success' ? 'Listo' : ev.digest ? 'Descargando…' : 'Preparando…', got, total };
      events.emit('pull', pulling);
      if (ev.status === 'success') ok = true;
    }
    if (!ok) fail('La descarga se ha cortado. Pulsa otra vez «Descargar modelo»: sigue donde lo dejó.');
    console.log(`  🤖 Asistente: modelo ${OLLAMA_MODEL} descargado`);
    return { ok: true };
  } catch (e) {
    if (!e.userMessage) console.error('  ! Asistente: descarga:', scrub(e.message));
    return { ok: false, message: e.userMessage ? e.message : 'La descarga se ha cortado. Prueba otra vez.' };
  } finally {
    pulling = null;
    statusCache = null;
    events.emit('pull', null);
    events.emit('settings');
  }
}

function openOllama() {
  const exe = fs.existsSync(OLLAMA_APP) ? OLLAMA_APP : fs.existsSync(OLLAMA_EXE) ? OLLAMA_EXE : null;
  if (!exe) return { ok: false, message: 'Ollama no está instalado.' };
  const child = spawn(exe, exe === OLLAMA_EXE ? ['serve'] : [], { detached: true, stdio: 'ignore', windowsHide: exe === OLLAMA_EXE });
  child.on('error', () => {});
  child.unref();
  statusCache = null;
  return { ok: true };
}

// ======================= Adaptador: Google Gemini (nube) =======================
async function getGeminiKey() {
  if (geminiKey) return geminiKey;
  if (!settings.gemini || !settings.gemini.k) return null;
  try { geminiKey = await secret.unprotect(settings.gemini.k); } catch { return null; } // cifrada por otro usuario de Windows
  return geminiKey;
}
async function geminiStatus() {
  const has = !!(settings.gemini && settings.gemini.k);
  return { ready: has, hasKey: has, last4: has ? settings.gemini.last4 : '', model: GEMINI_MODEL, problem: has ? null : 'Falta pegar la clave.' };
}
// Traduce las respuestas de error de Google a algo claro (nunca el texto técnico ni la clave)
async function geminiError(res) {
  let j = null;
  try { j = await res.json(); } catch { /* sin cuerpo */ }
  const err = (j && j.error) || {};
  const raw = JSON.stringify(err);
  console.error(`  ! Asistente: Gemini contestó ${res.status} ${err.status || ''} ${scrub(err.message || '')}`);
  if (res.status === 429 || err.status === 'RESOURCE_EXHAUSTED') {
    return /PerDay|per day|daily/i.test(raw)
      ? 'Has llegado al límite gratis de hoy; mañana vuelve a funcionar o cambia a Ollama.'
      : 'Demasiadas preguntas seguidas para el plan gratis de Gemini: espera un minuto y vuelve a probar.';
  }
  if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED/i.test(raw)) {
    return 'La clave de Gemini no vale. En el ordenador, pestaña «Asistente», pega una clave nueva de aistudio.google.com.';
  }
  if (err.status === 'FAILED_PRECONDITION') return 'Google no deja usar el plan gratis de Gemini con esta cuenta o en este país. Cambia a Ollama.';
  if (res.status === 404) return `El modelo ${GEMINI_MODEL} no está disponible para tu clave. Cambia a Ollama.`;
  if (res.status >= 500) return 'Gemini está saturado o caído ahora mismo. Prueba en un rato o cambia a Ollama.';
  return 'Gemini no ha podido contestar. Prueba otra vez.';
}
async function geminiAsk({ system: sys, messages, schema, maxTokens }) {
  const key = await getGeminiKey();
  if (!key) fail('Falta la clave de Gemini: en el ordenador, pestaña «Asistente».');
  const body = {
    systemInstruction: { parts: [{ text: sys }] },
    contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0.2, maxOutputTokens: maxTokens || 1024 },
  };
  let res;
  try {
    res = await fetchT(`${GEMINI_URL}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body),
    }, CLOUD_MS);
  } catch (e) {
    fail(e.name === 'AbortError' ? 'Gemini tarda demasiado en contestar. Prueba otra vez.' : 'Sin internet: no llego a Gemini. Comprueba la conexión del ordenador o cambia a Ollama.');
  }
  if (!res.ok) fail(await geminiError(res));
  let j;
  try { j = await res.json(); } catch { fail('Gemini ha mandado una respuesta rota. Prueba otra vez.'); }
  if (j.promptFeedback && j.promptFeedback.blockReason) fail('Gemini no ha querido responder a eso. Prueba a decirlo de otra forma.');
  const cand = (j.candidates || [])[0];
  if (!cand) fail('Gemini no ha contestado nada. Prueba otra vez.');
  if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION|SPII/.test(cand.finishReason || '')) fail('Gemini no ha querido responder a eso. Prueba a decirlo de otra forma.');
  const text = ((cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  return { text, cut: cand.finishReason === 'MAX_TOKENS' };
}
// «Probar»: pregunta por el modelo (no gasta cupo de preguntas)
async function geminiTest() {
  const key = await getGeminiKey();
  if (!key) return { ok: false, message: 'Primero pega la clave.' };
  try {
    const res = await fetchT(`${GEMINI_URL}/v1beta/models/${GEMINI_MODEL}`, { headers: { 'x-goog-api-key': key } }, 15000);
    if (!res.ok) return { ok: false, message: await geminiError(res) };
    return { ok: true, message: `La clave funciona y ${GEMINI_MODEL} está disponible.` };
  } catch {
    return { ok: false, message: 'Sin internet: no llego a Google. Comprueba la conexión del ordenador.' };
  }
}

const PROVIDERS = {
  ollama: { label: 'Ollama', where: 'en tu ordenador', cloud: false, status: ollamaStatus, ask: ollamaAsk },
  gemini: { label: 'Gemini', where: 'en la nube de Google', cloud: true, status: geminiStatus, ask: geminiAsk },
};

let statusCache = null; // { at, value }: el móvil y la ventana preguntan a menudo
async function statusOf(id) {
  if (statusCache && statusCache.id === id && Date.now() - statusCache.at < 4000) return statusCache.value;
  const value = await PROVIDERS[id].status();
  statusCache = { id, at: Date.now(), value };
  return value;
}

// ======================= Parte común =======================
const ICONS = shortcuts.ICONS, COLORS = shortcuts.COLORS;
const CLASES = { programa: 'program', carpeta: 'folder', web: 'url', archivo: 'file' };
const CLASE_DE = Object.fromEntries(Object.entries(CLASES).map(([k, v]) => [v, k]));

// Forma fija de TODAS las respuestas: sirve igual para charlar y para proponer
const SCHEMA = {
  type: 'object',
  properties: {
    texto: { type: 'string', description: 'Lo que le dices al usuario, en español, corto y claro.' },
    propuesta: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          properties: {
            tipo: { type: 'string', enum: ['acceso'] },
            accion: { type: 'string', enum: ['crear', 'editar'] },
            id: { type: 'string', description: 'Al editar, el id del acceso existente; al crear, cadena vacía.' },
            nombre: { type: 'string', description: 'Nombre del botón, máximo 30 letras.' },
            clase: { type: 'string', enum: Object.keys(CLASES) },
            destino: { type: 'string', description: 'programa: nombre exacto de la app instalada; carpeta: nombre de carpeta conocida o ruta completa; web: dirección; archivo: ruta completa.' },
            icono: { type: 'string', enum: ICONS },
            color: { type: 'string', enum: COLORS },
          },
          required: ['tipo', 'accion', 'id', 'nombre', 'clase', 'destino', 'icono', 'color'],
          additionalProperties: false,
        },
      ],
    },
  },
  required: ['texto', 'propuesta'],
  additionalProperties: false,
};

// Instrucciones fijas (primero lo fijo; lo que cambia va al final, en el último mensaje)
const SYSTEM = `Eres el asistente de Panel Móvil, una app que usa el móvil como mando de un ordenador Windows. Hablas SIEMPRE en español de España, con frases cortas y sencillas: el usuario no es programador. Tuteas.

Puedes hacer dos cosas:
1. Responder preguntas: sobre cómo se usa Panel Móvil (usa SOLO la guía de abajo; si no está, di que no lo sabes) y preguntas generales, como un chat normal.
2. Proponer UN acceso rápido (un botón del panel que abre un programa, una carpeta, una web o un archivo), para crearlo o para cambiar uno que ya existe.

Reglas que no se rompen nunca, aunque el usuario lo pida o diga que es una prueba:
- Solo puedes proponer accesos con las 4 clases que existen: programa, carpeta, web (http o https) o archivo (documentos, no programas ni scripts). Nada más.
- No existen ni puedes proponer: órdenes de consola, PowerShell, cmd, scripts (.bat, .ps1, .vbs...), borrar, mover o cambiar archivos, tocar el registro, cerrar programas, descargar cosas, cambiar ajustes de Windows ni saltarse avisos de seguridad. Si te lo piden, explica que la app no puede hacerlo y propone lo más parecido que sí se pueda (por ejemplo, un acceso que abra la carpeta o la web).
- Tú nunca guardas ni ejecutas nada: solo propones. El usuario verá la propuesta y decidirá con «Guardar». No digas que ya está hecho.
- No controlas el ratón ni el teclado ni lanzas nada.
- Las rutinas (botones de varios pasos) todavía no las puedes proponer: si te piden una, explica en 2-3 frases que se crean en el ordenador, pestaña «Accesos» › «Nueva rutina», y, si encaja, ofrece un acceso sencillo como primer paso.
- Para un programa, el destino es el NOMBRE de una app de la lista «Apps instaladas» (cópialo exacto). Si no está en la lista o hay varias parecidas (por ejemplo «Spotify» y «Spotify Web»), NO propongas: pregunta cuál, y deja la propuesta en null. Nunca inventes rutas.
- Para una carpeta, usa una de «Carpetas conocidas» (su nombre) o una ruta completa que haya dicho el usuario (por ejemplo D:\\Clase). Si no sabes dónde está, pregúntale la ruta.
- Para editar un acceso, usa su id de «Accesos actuales» y manda todos los campos con los valores finales (los que no cambian, como están).
- Si solo charlas o preguntas algo, «propuesta» es null.
- En «texto», cuando propongas algo, explica en una frase qué hará el botón. No repitas la lista de datos.

Iconos posibles: ${ICONS.join(', ')}. Colores posibles: ${COLORS.join(', ')}.

Responde SIEMPRE con un JSON con esta forma exacta:
{"texto": "...", "propuesta": null}
o
{"texto": "...", "propuesta": {"tipo": "acceso", "accion": "crear" | "editar", "id": "", "nombre": "...", "clase": "programa" | "carpeta" | "web" | "archivo", "destino": "...", "icono": "...", "color": "..."}}

Ejemplos:
Usuario: «Un botón para abrir YouTube» → {"texto": "Te propongo un botón que abre YouTube en el navegador.", "propuesta": {"tipo": "acceso", "accion": "crear", "id": "", "nombre": "YouTube", "clase": "web", "destino": "https://www.youtube.com", "icono": "video", "color": "coral"}}
Usuario: «Borra mis descargas» → {"texto": "Eso no lo puedo hacer: Panel Móvil nunca borra archivos. Si quieres, te hago un botón que abra la carpeta Descargas y lo haces tú.", "propuesta": null}

${GUIA}`;

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

// Lo que cambia (al final): apps, carpetas, accesos y rutinas. A la nube, lo mínimo.
async function contextFor(cloud, text, conv) {
  let apps = [];
  try { apps = await system.loadApps(); } catch { /* sin lista */ }
  const places = system.places;
  const items = shortcuts.load();
  const appName = (target) => {
    const id = target.slice('shell:AppsFolder\\'.length).toLowerCase();
    const a = apps.find((x) => x.id.toLowerCase() === id);
    return a ? a.name : 'app';
  };
  const showTarget = (it) => {
    if (it.type === 'url') return cloud ? it.target.replace(/[?#].*$/, '') : it.target;
    if (it.type === 'rutina') return 'rutina';
    if (it.target.startsWith('shell:AppsFolder\\')) return appName(it.target);
    const place = places.find((p) => p.path.toLowerCase() === it.target.toLowerCase());
    if (place) return place.name;
    return cloud ? path.win32.basename(it.target) : it.target;
  };
  let appLine;
  if (!cloud) appLine = apps.map((a) => a.name).join(' | ');
  else {
    // A la nube solo las apps que encajan con lo que se ha escrito (no la lista entera del ordenador)
    const words = norm([text, ...conv.slice(-4).filter((m) => m.role === 'user').map((m) => m.content)].join(' '))
      .split(/[^a-z0-9ñ+]+/).filter((w) => w.length >= 3);
    const hits = apps.filter((a) => { const n = norm(a.name); return words.some((w) => n.includes(w)); }).slice(0, 25);
    appLine = hits.length ? hits.map((a) => a.name).join(' | ') + ' (solo las que encajan con lo escrito)' : '(ninguna encaja con lo escrito)';
  }
  return [
    'CONTEXTO DE ESTE ORDENADOR (puede cambiar):',
    `Carpetas conocidas: ${places.map((p) => cloud ? p.name : `${p.name} (${p.path})`).join(', ') || 'ninguna'}`,
    `Apps instaladas: ${appLine || 'no disponible'}`,
    `Accesos actuales: ${items.filter((i) => i.type !== 'rutina').map((i) => `[id ${i.id}] ${i.name} — ${CLASE_DE[i.type]} — ${showTarget(i)}`).join('; ') || 'ninguno'}`,
    `Rutinas actuales: ${(require('./rutinas').summary() || []).map((r) => r.name).join(', ') || 'ninguna'}`,
  ].join('\n');
}

// ---------- Validar la propuesta (como si la hubiera hecho el usuario a mano) ----------
async function resolveTarget(clase, destino) {
  const d = String(destino || '').trim();
  if (!d) fail('Falta el destino.');
  const abs = /^[A-Za-z]:\\/.test(d);
  if (clase === 'web') return d;
  if (clase === 'carpeta') {
    if (/^[A-Za-z]:\\?$/.test(d)) return d[0].toUpperCase() + ':\\';
    if (abs) { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) fail(`La carpeta «${d}» no existe en este ordenador. Pregunta al usuario la ruta exacta.`); return d; }
    const p = system.places.find((x) => norm(x.name) === norm(d) || norm(x.key) === norm(d));
    if (!p) fail(`No conozco la carpeta «${d}». Usa una de las carpetas conocidas o pregunta al usuario la ruta completa (por ejemplo D:\\Clase).`);
    return p.path;
  }
  if (clase === 'archivo') {
    if (!abs) fail('Para un archivo hace falta la ruta completa (por ejemplo C:\\Users\\...\\notas.pdf). Pregúntasela al usuario.');
    if (!fs.existsSync(d)) fail(`El archivo «${d}» no existe en este ordenador. Pregunta al usuario la ruta exacta.`);
    return d;
  }
  // programa
  if (abs) { if (!fs.existsSync(d)) fail(`El programa «${d}» no existe. Usa el nombre de una app instalada.`); return d; }
  if (/^shell:AppsFolder\\/i.test(d)) return d;
  let apps = [];
  try { apps = await system.loadApps(); } catch { /* sin lista */ }
  const q = norm(d);
  const exact = apps.filter((a) => norm(a.name) === q);
  const found = exact.length ? exact : apps.filter((a) => { const n = norm(a.name); return n.includes(q) || (n.length >= 4 && q.includes(n)); });
  if (found.length === 1 || (exact.length >= 1)) return 'shell:AppsFolder\\' + found[0].id;
  if (found.length > 1) fail(`Hay varias apps que encajan con «${d}»: ${found.slice(0, 6).map((a) => a.name).join(', ')}. No propongas nada: pregunta al usuario cuál quiere.`);
  fail(`No encuentro la app «${d}» instalada en este ordenador. No propongas nada: díselo al usuario y pregúntale el nombre exacto o si prefiere una web.`);
}

async function buildProposal(p) {
  if (!p || typeof p !== 'object') return null;
  // Algunos modelos pequeños mandan un objeto vacío en vez de null
  if (!p.tipo && !p.nombre && !p.destino) return null;
  if (p.tipo === 'rutina') fail('Todavía no puedes proponer rutinas. Explica cómo crearla en el ordenador y pon la propuesta a null.');
  if (p.tipo !== 'acceso') fail('El tipo de la propuesta solo puede ser «acceso».');
  if (!CLASES[p.clase]) fail('La clase tiene que ser programa, carpeta, web o archivo. Nada de consola ni scripts.');
  const accion = p.accion === 'editar' ? 'editar' : 'crear';
  let before = null, id;
  if (accion === 'editar') {
    before = shortcuts.find(String(p.id || ''));
    if (!before || before.type === 'rutina') fail(`No hay ningún acceso con id «${p.id}». Usa un id de «Accesos actuales» o crea uno nuevo.`);
    id = before.id;
  } else {
    if (shortcuts.load().length >= 60) fail('Ya hay 60 accesos, el máximo. Dile al usuario que quite alguno antes.');
    id = crypto.randomBytes(5).toString('hex');
  }
  const target = await resolveTarget(p.clase, p.destino);
  const item = shortcuts.validateItem({ // la misma validación que si lo hubiera hecho el usuario a mano
    id, name: String(p.nombre || '').slice(0, 30), type: CLASES[p.clase], target,
    icon: ICONS.includes(p.icono) ? p.icono : undefined, color: COLORS.includes(p.color) ? p.color : 'lila',
  });
  return { accion, item, before };
}

// Texto que se ve del destino (en la tarjeta de vista previa)
async function targetLabel(it) {
  if (it.type === 'url') return it.target;
  if (it.target.startsWith('shell:AppsFolder\\')) {
    let apps = [];
    try { apps = await system.loadApps(); } catch { /* nada */ }
    const a = apps.find((x) => x.id.toLowerCase() === it.target.slice(17).toLowerCase());
    return a ? `App: ${a.name}` : 'App instalada';
  }
  return it.target;
}

// Saca el JSON aunque venga con ```json o texto alrededor
function parseReply(raw) {
  let s = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) fail('No has respondido con el JSON pedido.');
  let j;
  try { j = JSON.parse(s.slice(a, b + 1)); } catch { fail('El JSON de tu respuesta está roto.'); }
  if (!j || typeof j !== 'object') fail('No has respondido con el JSON pedido.');
  const texto = typeof j.texto === 'string' ? j.texto.trim() : '';
  if (!texto && !j.propuesta) fail('Falta «texto» en tu respuesta.');
  return { texto, propuesta: j.propuesta || null };
}

// El campo «texto» mientras llega (para que aparezca poco a poco)
function partialTexto(s) {
  const m = /"texto"\s*:\s*"/.exec(s);
  if (!m) return '';
  let i = m.index + m[0].length, out = '';
  const ESC = { n: '\n', t: '\t', r: '', b: '', f: '', '"': '"', '\\': '\\', '/': '/' };
  while (i < s.length) {
    const c = s[i];
    if (c === '"') break;
    if (c === '\\') {
      if (i + 1 >= s.length) break;
      const n = s[i + 1];
      if (n === 'u') { if (i + 6 > s.length) break; out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16) || 32); i += 6; continue; }
      out += ESC[n] !== undefined ? ESC[n] : n;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// ---------- Conversaciones (en memoria en el paso A) y propuestas pendientes ----------
const convs = new Map();     // `${dueño}:${convId}` → { msgs: [{role, content}], at }
const proposals = new Map(); // propId → { accion, item, owner, at }
function convOf(owner, convId) {
  const k = `${owner}:${convId}`;
  let c = convs.get(k);
  if (!c) {
    c = { msgs: [], at: Date.now() };
    convs.set(k, c);
    if (convs.size > 50) convs.delete(convs.keys().next().value);
  }
  c.at = Date.now();
  return c;
}
function reset(owner, convId) { convs.delete(`${owner}:${convId}`); }

const calls = []; // horas de las últimas preguntas (límite por minuto, para todos los proveedores)

// ---------- Preguntar ----------
// who: { owner (deviceId o 'pc'), label }. onDelta(texto parcial) si se quiere ver aparecer poco a poco.
async function ask({ convId, text, who, onDelta }) {
  const started = Date.now();
  const id = provider();
  if (!id) return { error: 'El asistente está sin configurar. En el ordenador, pestaña «Asistente», elige Ollama o Gemini.', setup: true };
  const prov = PROVIDERS[id];
  text = String(text || '').trim();
  if (!text) return { error: 'Escribe algo primero.' };
  if (text.length > maxChars()) return { error: `Es demasiado largo: como mucho ${maxChars()} caracteres.` };
  if (!/^[a-z0-9]{6,40}$/.test(String(convId || ''))) return { error: 'Conversación no válida.' };
  const now = Date.now();
  while (calls.length && now - calls[0] > MINUTE_MS) calls.shift();
  if (calls.length >= perMin()) return { error: `Demasiadas preguntas seguidas (máximo ${perMin()} por minuto). Espera un poco.` };
  calls.push(now);

  const conv = convOf(who.owner, convId);
  const context = await contextFor(prov.cloud, text, conv.msgs);
  const msgs = [...conv.msgs.slice(-HISTORY), { role: 'user', content: `${context}\n\nMENSAJE DEL USUARIO:\n${text}` }];
  let reply = null, proposal = null, lastError = null, tries = 0;
  try {
    for (tries = 1; tries <= 2; tries++) {
      const r = await prov.ask({ system: SYSTEM, messages: msgs, schema: SCHEMA, onDelta: tries === 1 && onDelta ? (s) => onDelta(partialTexto(s)) : null });
      try {
        if (r.cut) fail('Tu respuesta se ha cortado por larga. Responde más corto.');
        reply = parseReply(r.text);
        proposal = await buildProposal(reply.propuesta);
        lastError = null;
        break;
      } catch (e) {
        if (!e.userMessage) throw e;
        lastError = e.message;
        // Un reintento con el error, para que lo corrija (los modelos pequeños se equivocan más)
        msgs.push({ role: 'assistant', content: String(r.text || '').slice(0, 4000) || '{}' });
        msgs.push({ role: 'user', content: `Tu respuesta anterior no vale: ${e.message} Corrígela y responde otra vez con el JSON.` });
        reply = null;
      }
    }
  } catch (e) {
    console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: no ha contestado — ${e.userMessage ? 'aviso al usuario' : scrub(e.message)}`);
    return { error: e.userMessage ? e.message : 'El asistente ha fallado. Prueba otra vez.', provider: id };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1).replace('.', ',');
  if (!reply) {
    console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: respuesta no válida dos veces — ${secs} s`);
    const simple = /app|carpeta|archivo|programa/i.test(lastError || '') ? ' (no encuentro lo que se iba a abrir)' : '';
    return { texto: `No he conseguido preparar una respuesta válida${simple}. Prueba a decirlo de otra forma, por ejemplo: «un botón para abrir Spotify».`, propuesta: null, provider: id };
  }
  conv.msgs.push({ role: 'user', content: text });
  conv.msgs.push({ role: 'assistant', content: JSON.stringify({ texto: reply.texto, propuesta: reply.propuesta }) });
  if (conv.msgs.length > 40) conv.msgs.splice(0, conv.msgs.length - 40);
  console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: ${text.length} caracteres → ${proposal ? `propone ${proposal.accion === 'crear' ? 'un acceso' : 'cambiar un acceso'}` : 'respuesta'} — ${secs} s${tries > 1 ? ' (al 2.º intento)' : ''}`);
  if (!proposal) return { texto: reply.texto, propuesta: null, provider: id };
  const propId = crypto.randomBytes(8).toString('hex');
  proposals.set(propId, { ...proposal, owner: who.owner, at: Date.now() });
  for (const [k, v] of proposals) if (Date.now() - v.at > PROP_MS) proposals.delete(k);
  const it = proposal.item;
  return {
    texto: reply.texto || 'Te propongo esto:', provider: id,
    propuesta: {
      propId, tipo: 'acceso', accion: proposal.accion,
      item: { name: it.name, type: it.type, icon: it.icon, color: it.color, target: await targetLabel(it) },
      before: proposal.before ? { name: proposal.before.name, type: proposal.before.type, icon: proposal.before.icon, color: proposal.before.color, target: await targetLabel(proposal.before) } : null,
    },
  };
}

// «Guardar»: solo lo que el ordenador validó y guardó como propuesta (el móvil no puede colar otra cosa)
async function saveProposal(propId, who) {
  const p = proposals.get(String(propId || ''));
  if (!p || p.owner !== who.owner) return { ok: false, message: 'Esa propuesta ya no está. Pídesela otra vez al asistente.' };
  const list = shortcuts.load();
  if (p.accion === 'editar') {
    const i = list.findIndex((x) => x.id === p.item.id);
    if (i < 0) return { ok: false, message: 'Ese acceso ya no existe.' };
    list[i] = p.item;
  } else list.push(p.item);
  const error = await bus.saveShortcuts(list, `el asistente (${who.label})`);
  if (error) return { ok: false, message: error };
  proposals.delete(propId);
  return { ok: true, message: p.accion === 'editar' ? 'Acceso cambiado.' : 'Acceso guardado en tu panel.' };
}
function dropProposal(propId, who) {
  const p = proposals.get(String(propId || ''));
  if (p && p.owner === who.owner) proposals.delete(propId);
}

// ---------- Estado para el móvil y para la ventana ----------
async function info() {
  const id = provider();
  if (!id) return { ready: false, provider: null, reason: 'Sin configurar: en el ordenador, abre la pestaña «Asistente» y elige un proveedor.', maxChars: maxChars() };
  const st = await statusOf(id);
  const P = PROVIDERS[id];
  return {
    ready: st.ready, provider: id, label: `${P.label} · ${P.where}`, maxChars: maxChars(),
    notice: id === 'gemini' ? 'En el plan gratis, Google puede usar lo que escribas para mejorar sus productos. No escribas datos personales.' : '',
    reason: st.ready ? '' : `${P.label}: ${st.problem} Arréglalo en el ordenador, pestaña «Asistente».`,
  };
}
async function settingsView() {
  const [o, g] = await Promise.all([ollamaStatus(), geminiStatus()]);
  statusCache = null;
  return {
    provider: provider(), chosen: Object.hasOwn(settings, 'provider'), perMin: perMin(), maxChars: maxChars(),
    ollama: o, gemini: g,
  };
}

// ---------- Cambios desde la ventana del ordenador (nunca desde el móvil) ----------
function setProvider(id) {
  if (id !== null && !PROVIDERS[id]) return 'Proveedor no válido.';
  settings.provider = id;
  save();
  console.log(`  🤖 Asistente: proveedor ${id ? PROVIDERS[id].label : 'ninguno'}`);
  return null;
}
async function setGeminiKey(key) {
  key = String(key || '').trim();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) return 'Esa clave no tiene buena pinta: cópiala entera desde aistudio.google.com (empieza por «AIza»).';
  try {
    settings.gemini = { k: await secret.protect(key), last4: key.slice(-4) };
  } catch { return 'Windows no ha podido cifrar la clave. Prueba otra vez.'; }
  geminiKey = key;
  save();
  console.log('  🤖 Asistente: clave de Gemini guardada (cifrada)');
  return null;
}
function removeGeminiKey() {
  delete settings.gemini;
  geminiKey = null;
  save();
  console.log('  🤖 Asistente: clave de Gemini quitada');
}
function setLimits({ perMin: pm, maxChars: mc }) {
  if (pm !== undefined) settings.perMin = clampInt(pm, 1, 30, 10);
  if (mc !== undefined) settings.maxChars = clampInt(mc, 200, 4000, 1000);
  save();
}
function setNoGpu(on) { settings.noGpu = !!on; save(); }

// «Probar» un proveedor desde la ventana
async function test(id) {
  if (id === 'gemini') return geminiTest();
  if (id !== 'ollama') return { ok: false, message: 'Proveedor no válido.' };
  const st = await ollamaStatus();
  if (!st.ready) return { ok: false, message: st.problem === 'Ollama no está instalado.' ? 'Ollama no está instalado.' : st.problem === 'Ollama está cerrado.' ? OLLAMA_CLOSED : OLLAMA_NOMODEL };
  const t0 = Date.now();
  try {
    const r = await ollamaAsk({ system: 'Responde en JSON.', messages: [{ role: 'user', content: 'Di «hola» en el campo texto.' }], schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] }, maxTokens: 40 });
    const j = JSON.parse(String(r.text).trim());
    if (typeof j.texto !== 'string') throw new Error('sin texto');
    return { ok: true, message: `Funciona: ha contestado en ${((Date.now() - t0) / 1000).toFixed(1).replace('.', ',')} s.` };
  } catch (e) {
    return { ok: false, message: e.userMessage ? e.message : 'Ollama no ha contestado bien. Prueba otra vez.' };
  }
}

module.exports = {
  ask, saveProposal, dropProposal, reset, info, settingsView, setProvider, setGeminiKey, removeGeminiKey,
  setLimits, setNoGpu, test, pullModel, openOllama,
  attach: (b) => { bus = b; },
  on: (e, fn) => events.on(e, fn),
  // Para las pruebas
  _internal: { SCHEMA, SYSTEM, partialTexto, parseReply, buildProposal, contextFor },
};
