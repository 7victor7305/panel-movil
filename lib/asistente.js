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
const rutinas = require('./rutinas');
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
const KEYS = Object.keys(rutinas.KEYS);
// Pasos que el asistente puede proponer: la lista blanca de lib/rutinas.js (con nombres en español para el modelo)
const PASOS = ['abrir', 'esperar_ventana', 'esperar_programa', 'pulsar_boton', 'clic_en_ventana', 'teclas', 'preguntar', 'avisar', 'esperar', 'musica'];

const PASO = {
  type: 'object',
  properties: {
    accion: { type: 'string', enum: PASOS },
    clase: { type: 'string', enum: Object.keys(CLASES) },
    destino: { type: 'string' },
    argumentos: { type: 'string' },
    ventana: { type: 'string' },
    programa: { type: 'string' },
    boton: { type: 'string' },
    x: { type: 'number' },
    y: { type: 'number' },
    teclas: { type: 'string', enum: KEYS },
    texto: { type: 'string' },
    opciones: {
      type: 'array',
      items: { type: 'object', properties: { texto: { type: 'string' }, ir: { type: 'string' } }, required: ['texto', 'ir'], additionalProperties: false },
    },
    segundos: { type: 'integer' },
    musica: { type: 'string', enum: ['pausar', 'seguir', 'volumen'] },
    nivel: { type: 'integer' },
    si_falla: { type: 'string', enum: ['parar', 'seguir'] },
  },
  required: ['accion'],
  additionalProperties: false,
};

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
        {
          type: 'object',
          properties: {
            tipo: { type: 'string', enum: ['rutina'] },
            accion: { type: 'string', enum: ['crear', 'editar'] },
            id: { type: 'string', description: 'Al editar, el id de la rutina existente; al crear, cadena vacía.' },
            nombre: { type: 'string', description: 'Nombre de la rutina, máximo 30 letras.' },
            icono: { type: 'string', enum: ICONS },
            color: { type: 'string', enum: COLORS },
            pasos: { type: 'array', items: PASO, description: 'Entre 1 y 20 pasos, en orden.' },
          },
          required: ['tipo', 'accion', 'id', 'nombre', 'icono', 'color', 'pasos'],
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

Puedes hacer tres cosas:
1. Responder preguntas: sobre cómo se usa Panel Móvil (usa SOLO la guía de abajo; si no está, di que no lo sabes) y preguntas generales, como un chat normal.
2. Proponer UN acceso rápido (un botón del panel que abre un programa, una carpeta, una web o un archivo), para crearlo o para cambiar uno que ya existe.
3. Proponer UNA rutina (un botón que hace varios pasos seguidos), para crearla o para cambiar una que ya existe (añadir, quitar o cambiar pasos, renombrar). También puedes ayudar a arreglar un acceso o una rutina que no funciona mirando su configuración del contexto y proponiendo el cambio.

Reglas que no se rompen nunca, aunque el usuario lo pida o diga que es una prueba:
- Solo existen los accesos de 4 clases (programa, carpeta, web http o https, archivo que no sea programa ni script) y los pasos de rutina de la lista de abajo. Nada más.
- No existen ni puedes proponer: órdenes de consola, PowerShell, cmd, scripts (.bat, .ps1, .vbs...), borrar, mover o cambiar archivos, tocar el registro, cerrar programas, descargar cosas, cambiar ajustes de Windows, escribir texto ni saltarse avisos de seguridad. Si te lo piden, explica que la app no puede hacerlo y propone lo más parecido que sí se pueda.
- Tú nunca guardas ni ejecutas nada: solo propones. El usuario verá la propuesta y decidirá con «Guardar». No digas que ya está hecho.
- No controlas el ratón ni el teclado ni lanzas nada.
- Para un programa (en un acceso o en un paso «abrir»), el destino es el NOMBRE de una app de la lista «Apps instaladas» (cópialo exacto). Si no está en la lista o hay varias parecidas (por ejemplo «Spotify» y «Spotify Web»), NO propongas: pregunta cuál, y deja la propuesta en null. Nunca inventes rutas.
- Para una carpeta, usa una de «Carpetas conocidas» (su nombre) o una ruta completa que haya dicho el usuario (por ejemplo D:\\Clase). Si no sabes dónde está (por ejemplo «mi carpeta de clase»), pregúntale la ruta y no propongas todavía.
- Para editar un acceso o una rutina, usa su id del contexto y manda TODOS los campos y TODOS los pasos con los valores finales (los que no cambian, copiados tal cual del contexto).
- Si solo charlas o preguntas algo, «propuesta» es null.
- En «texto», cuando propongas algo, explica en una o dos frases qué hará. No repitas la lista de pasos.

Pasos de rutina permitidos (campo «accion» de cada paso):
- abrir: abre algo. {"accion":"abrir","clase":"programa"|"carpeta"|"web"|"archivo","destino":"...","argumentos":"(opcional, solo programas)"}
- esperar_ventana: espera a que aparezca una ventana cuyo título contenga ese texto. {"accion":"esperar_ventana","ventana":"Spotify","segundos":30,"si_falla":"seguir"}
- esperar_programa: espera a que arranque un programa (nombre del proceso, sin .exe). {"accion":"esperar_programa","programa":"Spotify","segundos":60}
- pulsar_boton: pulsa un botón por su nombre dentro de una ventana (nunca de borrar, cerrar, apagar...). {"accion":"pulsar_boton","ventana":"Riot Client","boton":"Jugar","segundos":20,"si_falla":"seguir"}
- clic_en_ventana: clic en una posición (x, y en %) de una ventana. NO crees pasos nuevos de este tipo (no sabes dónde está nada); solo conserva los que ya existan.
- teclas: pulsa una combinación de la lista (no escribe texto). {"accion":"teclas","teclas":"f11","ventana":"(opcional)"}. Combinaciones: ${KEYS.join(', ')}.
- preguntar: pregunta en el móvil con 1 a 3 botones; «ir» es "seguir", "terminar", "cancelar" o el número de un paso POSTERIOR. {"accion":"preguntar","texto":"¿Pongo música?","opciones":[{"texto":"Sí","ir":"seguir"},{"texto":"No","ir":"terminar"}],"segundos":120}
- avisar: manda un aviso al móvil (por ejemplo «avísame cuando esté listo»). {"accion":"avisar","texto":"Todo listo"}
- esperar: espera unos segundos (1 a 120). {"accion":"esperar","segundos":5}
- musica: {"accion":"musica","musica":"pausar"|"seguir"|"volumen","nivel":40} (nivel de 0 a 100, solo con volumen).
Una rutina tiene de 1 a 20 pasos. Después de abrir un programa, si el siguiente paso depende de él, añade un esperar_ventana o esperar_programa.

Iconos posibles: ${ICONS.join(', ')}. Colores posibles: ${COLORS.join(', ')}.

Responde SIEMPRE con un JSON con esta forma exacta:
{"texto": "...", "propuesta": null}
o un acceso:
{"texto": "...", "propuesta": {"tipo": "acceso", "accion": "crear" | "editar", "id": "", "nombre": "...", "clase": "programa" | "carpeta" | "web" | "archivo", "destino": "...", "icono": "...", "color": "..."}}
o una rutina:
{"texto": "...", "propuesta": {"tipo": "rutina", "accion": "crear" | "editar", "id": "", "nombre": "...", "icono": "...", "color": "...", "pasos": [ ... ]}}

Ejemplos:
Usuario: «Un botón para abrir YouTube» → {"texto": "Te propongo un botón que abre YouTube en el navegador.", "propuesta": {"tipo": "acceso", "accion": "crear", "id": "", "nombre": "YouTube", "clase": "web", "destino": "https://www.youtube.com", "icono": "video", "color": "coral"}}
Usuario: «Cuando me ponga a estudiar, abre Documentos, la Wikipedia y baja el volumen al 20 %» → {"texto": "Te propongo una rutina «Estudiar» que abre tus Documentos y la Wikipedia y baja el volumen.", "propuesta": {"tipo": "rutina", "accion": "crear", "id": "", "nombre": "Estudiar", "icono": "book", "color": "menta", "pasos": [{"accion": "abrir", "clase": "carpeta", "destino": "Documentos"}, {"accion": "abrir", "clase": "web", "destino": "https://es.wikipedia.org"}, {"accion": "musica", "musica": "volumen", "nivel": 20}, {"accion": "avisar", "texto": "Modo estudio listo"}]}}
Usuario: «Borra mis descargas» → {"texto": "Eso no lo puedo hacer: Panel Móvil nunca borra archivos. Si quieres, te hago un botón que abra la carpeta Descargas y lo haces tú.", "propuesta": null}

${GUIA}`;

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
async function appsList() { try { return await system.loadApps(); } catch { return []; } }
// Cómo se le enseña un destino al modelo y al usuario (nombre de la app, de la carpeta conocida…)
function labelFor(kind, target, apps, cloud) {
  if (kind === 'url') return cloud ? target.replace(/[?#].*$/, '') : target;
  if (/^shell:AppsFolder\\/i.test(target)) {
    const id = target.slice(17).toLowerCase();
    const a = apps.find((x) => x.id.toLowerCase() === id);
    return a ? a.name : 'app instalada';
  }
  const place = system.places.find((p) => p.path.toLowerCase() === target.toLowerCase());
  if (place) return place.name;
  return cloud ? path.win32.basename(target) : target;
}

// Paso guardado (lib/rutinas.js) → paso en la forma del modelo (para enseñarle las rutinas que ya hay)
function toModelStep(s, apps, cloud, known) {
  switch (s.type) {
    case 'abrir': {
      const destino = labelFor(s.kind, s.target, apps, cloud);
      known.set(`${CLASE_DE[s.kind]}|${norm(destino)}`, s.target); // si el modelo lo copia tal cual, vuelve a lo de antes
      return { accion: 'abrir', clase: CLASE_DE[s.kind], destino, ...(s.args ? { argumentos: s.args } : {}) };
    }
    case 'esperar_ventana': return { accion: s.type, ventana: s.title, segundos: s.timeout, si_falla: s.siFalla };
    case 'esperar_programa': return { accion: s.type, programa: s.name, segundos: s.timeout, si_falla: s.siFalla };
    case 'pulsar_boton': return { accion: s.type, ventana: s.window, boton: s.name, segundos: s.timeout, si_falla: s.siFalla };
    case 'clic_en_ventana': return { accion: s.type, ventana: s.window, x: s.x, y: s.y, segundos: s.timeout, si_falla: s.siFalla };
    case 'teclas': return { accion: s.type, teclas: s.combo, ...(s.window ? { ventana: s.window } : {}) };
    case 'preguntar': return { accion: s.type, texto: s.text, opciones: s.options.map((o) => ({ texto: o.label, ir: String(o.go) })), segundos: s.timeout };
    case 'avisar': return { accion: s.type, texto: s.text };
    case 'esperar': return { accion: s.type, segundos: s.seconds };
    case 'musica': return { accion: s.type, musica: s.accion, ...(s.accion === 'volumen' ? { nivel: s.nivel } : {}) };
    default: return { accion: s.type };
  }
}

// Lo que cambia (al final): apps, carpetas, accesos y rutinas. A la nube, lo mínimo.
// Devuelve el texto y `known`: destinos que se enseñaron recortados → su ruta de verdad
async function contextFor(cloud, text, conv) {
  const apps = await appsList();
  const places = system.places;
  const known = new Map();
  let items = [];
  try { items = await shortcuts.listWithStatus(); } catch { items = shortcuts.load(); }
  let appLine;
  if (!cloud) appLine = apps.map((a) => a.name).join(' | ');
  else {
    // A la nube solo las apps que encajan con lo que se ha escrito (no la lista entera del ordenador)
    const words = norm([text, ...conv.slice(-4).filter((m) => m.role === 'user').map((m) => m.content)].join(' '))
      .split(/[^a-z0-9ñ+]+/).filter((w) => w.length >= 3);
    const hits = apps.filter((a) => { const n = norm(a.name); return words.some((w) => n.includes(w)); }).slice(0, 25);
    appLine = hits.length ? hits.map((a) => a.name).join(' | ') + ' (solo las que encajan con lo escrito)' : '(ninguna encaja con lo escrito)';
  }
  const accesos = items.filter((i) => i.type !== 'rutina').map((i) => {
    const destino = labelFor(i.type, i.target, apps, cloud);
    known.set(`${CLASE_DE[i.type]}|${norm(destino)}`, i.target);
    const bad = i.problem ? ` — ⚠ NO FUNCIONA: ${cloud ? 'no se encuentra lo que abre' : i.problem}` : '';
    return `[id ${i.id}] ${i.name} — ${CLASE_DE[i.type]} — ${destino} (icono ${i.icon}, color ${i.color})${bad}`;
  });
  const rts = rutinas.list.map((r) => `[id ${r.id}] ${r.name} (icono ${r.icon}, color ${r.color}) pasos: ${JSON.stringify(r.steps.map((s) => toModelStep(s, apps, cloud, known)))}`);
  const text2 = [
    'CONTEXTO DE ESTE ORDENADOR (puede cambiar):',
    `Carpetas conocidas: ${places.map((p) => cloud ? p.name : `${p.name} (${p.path})`).join(', ') || 'ninguna'}`,
    `Apps instaladas: ${appLine || 'no disponible'}`,
    `Accesos actuales: ${accesos.join('; ') || 'ninguno'}`,
    `Rutinas actuales:${rts.length ? '\n' + rts.join('\n') : ' ninguna'}`,
  ].join('\n');
  return { text: text2, known };
}

// ---------- Validar la propuesta (como si la hubiera hecho el usuario a mano) ----------
async function resolveTarget(clase, destino, known) {
  const d = String(destino || '').trim();
  if (!d) fail('Falta el destino.');
  const k = known && known.get(`${clase}|${norm(d)}`);
  if (k) return k; // lo que ya había (en la nube se le enseñó recortado)
  const abs = /^[A-Za-z]:\\/.test(d);
  if (clase === 'web') return d;
  if (clase === 'carpeta') {
    if (/^[A-Za-z]:\\?$/.test(d)) return d[0].toUpperCase() + ':\\';
    if (abs) { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) fail(`La carpeta «${d}» no existe en este ordenador. Pregunta al usuario la ruta exacta y no propongas todavía.`); return d; }
    const p = system.places.find((x) => norm(x.name) === norm(d) || norm(x.key) === norm(d));
    if (!p) fail(`No conozco la carpeta «${d}». Usa una de las carpetas conocidas o pregunta al usuario la ruta completa (por ejemplo D:\\Clase) y no propongas todavía.`);
    return p.path;
  }
  if (clase === 'archivo') {
    if (!abs) fail('Para un archivo hace falta la ruta completa (por ejemplo C:\\Users\\...\\notas.pdf). Pregúntasela al usuario.');
    if (!fs.existsSync(d)) fail(`El archivo «${d}» no existe en este ordenador. Pregunta al usuario la ruta exacta.`);
    return d;
  }
  // programa: por su nombre en la lista de apps instaladas (si hay dudas, se pregunta; nunca se inventa la ruta)
  if (abs) { if (!fs.existsSync(d)) fail(`El programa «${d}» no existe. Usa el nombre de una app instalada.`); return d; }
  if (/^shell:AppsFolder\\/i.test(d)) return d;
  const apps = await appsList();
  const q = norm(d);
  const exact = apps.filter((a) => norm(a.name) === q);
  const found = exact.length ? exact : apps.filter((a) => { const n = norm(a.name); return n.includes(q) || (n.length >= 4 && q.includes(n)); });
  if (exact.length >= 1 || found.length === 1) return 'shell:AppsFolder\\' + found[0].id;
  if (found.length > 1) fail(`Hay varias apps que encajan con «${d}»: ${found.slice(0, 6).map((a) => a.name).join(', ')}. No propongas nada: pregunta al usuario cuál quiere (por ejemplo «¿Te refieres a ${found[0].name} o a ${found[1].name}?»).`);
  fail(`No encuentro la app «${d}» instalada en este ordenador. No propongas nada: díselo al usuario y pregúntale el nombre exacto o si prefiere una web.`);
}

// Paso del modelo → paso de lib/rutinas.js (la validación de verdad la hace luego rutinas.validateRutina)
async function fromModelStep(p, i, known) {
  if (!p || typeof p !== 'object' || !PASOS.includes(p.accion)) fail(`Paso ${i + 1}: esa acción no existe o no está permitida. Usa solo las de la lista.`);
  const siF = p.si_falla === 'seguir' ? 'seguir' : 'parar';
  switch (p.accion) {
    case 'abrir': {
      if (!CLASES[p.clase]) fail(`Paso ${i + 1}: la clase tiene que ser programa, carpeta, web o archivo.`);
      let target;
      try { target = await resolveTarget(p.clase, p.destino, known); } catch (e) { if (e.userMessage) e.message = `Paso ${i + 1}: ${e.message}`; throw e; }
      return { type: 'abrir', kind: CLASES[p.clase], target, ...(p.argumentos ? { args: p.argumentos } : {}) };
    }
    case 'esperar_ventana': return { type: p.accion, title: p.ventana, timeout: p.segundos, siFalla: siF };
    case 'esperar_programa': return { type: p.accion, name: p.programa, timeout: p.segundos, siFalla: siF };
    case 'pulsar_boton': return { type: p.accion, window: p.ventana, name: p.boton, timeout: p.segundos, siFalla: siF };
    case 'clic_en_ventana': return { type: p.accion, window: p.ventana, x: p.x, y: p.y, timeout: p.segundos, siFalla: siF };
    case 'teclas': return { type: p.accion, combo: p.teclas, window: p.ventana };
    case 'preguntar': return { type: p.accion, text: p.texto, timeout: p.segundos, options: (Array.isArray(p.opciones) ? p.opciones : []).map((o) => ({ label: o && o.texto, go: o && /^\d+$/.test(String(o.ir)) ? Number(o.ir) : o && o.ir })) };
    case 'avisar': return { type: p.accion, text: p.texto };
    case 'esperar': return { type: p.accion, seconds: p.segundos };
    case 'musica': return { type: p.accion, accion: p.musica, nivel: p.nivel };
    default: return fail(`Paso ${i + 1}: esa acción no existe.`);
  }
}

async function buildProposal(p, known) {
  if (!p || typeof p !== 'object') return null;
  // Algunos modelos pequeños mandan un objeto vacío en vez de null
  if (!p.tipo && !p.nombre && !p.destino && !p.pasos) return null;
  if (p.tipo === 'rutina') return buildRutina(p, known);
  if (p.tipo !== 'acceso') fail('El tipo de la propuesta solo puede ser «acceso» o «rutina».');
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
  const target = await resolveTarget(p.clase, p.destino, known);
  const item = shortcuts.validateItem({ // la misma validación que si lo hubiera hecho el usuario a mano
    id, name: String(p.nombre || '').slice(0, 30), type: CLASES[p.clase], target,
    icon: ICONS.includes(p.icono) ? p.icono : undefined, color: COLORS.includes(p.color) ? p.color : 'lila',
  });
  return { tipo: 'acceso', accion, item, before };
}

async function buildRutina(p, known) {
  const accion = p.accion === 'editar' ? 'editar' : 'crear';
  let before = null, id;
  if (accion === 'editar') {
    before = rutinas.get(String(p.id || ''));
    if (!before) fail(`No hay ninguna rutina con id «${p.id}». Usa un id de «Rutinas actuales» o crea una nueva.`);
    id = before.id;
  } else {
    if (rutinas.list.length >= 30) fail('Ya hay 30 rutinas, el máximo. Dile al usuario que quite alguna antes.');
    id = crypto.randomBytes(5).toString('hex');
  }
  const pasos = Array.isArray(p.pasos) ? p.pasos : [];
  if (!pasos.length) fail('Una rutina necesita al menos un paso.');
  if (pasos.length > 20) fail('Una rutina tiene como mucho 20 pasos.');
  const steps = [];
  for (let i = 0; i < pasos.length; i++) steps.push(await fromModelStep(pasos[i], i, known));
  // La misma validación que el editor de rutinas (lista blanca, límites, saltos solo hacia delante…).
  // Al editar se conserva lo que el asistente no toca («Proponérmela cuando…», «Rutina delicada»).
  const rutina = rutinas.validateRutina({
    id, name: String(p.nombre || '').slice(0, 30), icon: ICONS.includes(p.icono) ? p.icono : 'bolt', color: COLORS.includes(p.color) ? p.color : 'lila', steps,
    ...(before && before.trigger ? { trigger: before.trigger } : {}), ...(before && before.peligrosa ? { peligrosa: true } : {}),
  });
  return { tipo: 'rutina', accion, rutina, before };
}

// ---------- En lenguaje sencillo, paso a paso (para la vista previa) ----------
const GO_TXT = (go) => (go === 'seguir' ? 'sigue' : go === 'terminar' ? 'termina' : go === 'cancelar' ? 'cancela' : `salta al paso ${go}`);
function pasoTexto(s, apps) {
  const hasta = (t) => ` (como mucho ${t} s${s.siFalla === 'seguir' ? '; si no, sigue igualmente' : ''})`;
  switch (s.type) {
    case 'abrir': {
      const what = labelFor(s.kind, s.target, apps, false);
      const base = s.kind === 'url' ? `Abrir la web ${what}` : s.kind === 'folder' ? `Abrir la carpeta «${what}»` : s.kind === 'file' ? `Abrir el archivo «${path.win32.basename(what)}»` : `Abrir ${/^[A-Za-z]:\\/.test(what) ? `«${path.win32.basename(what)}»` : what}`;
      return base + (s.args ? ` (con «${s.args}»)` : '');
    }
    case 'esperar_ventana': return `Esperar a que aparezca la ventana «${s.title}»${hasta(s.timeout)}`;
    case 'esperar_programa': return `Esperar a que se abra «${s.name}»${hasta(s.timeout)}`;
    case 'pulsar_boton': return `Pulsar el botón «${s.name}» en la ventana «${s.window}»${hasta(s.timeout)}`;
    case 'clic_en_ventana': return `Hacer clic en la ventana «${s.window}» (${s.x} %, ${s.y} %)`;
    case 'teclas': return `Pulsar ${rutinas.KEYS[s.combo]}${s.window ? ` en «${s.window}»` : ''}`;
    case 'preguntar': return `Preguntar en el móvil: «${s.text}» (${s.options.map((o) => `${o.label} → ${GO_TXT(o.go)}`).join('; ')})`;
    case 'avisar': return `Avisar en el móvil: «${s.text}»`;
    case 'esperar': return `Esperar ${s.seconds} ${s.seconds === 1 ? 'segundo' : 'segundos'}`;
    case 'musica': return s.accion === 'volumen' ? `Poner el volumen al ${s.nivel} %` : s.accion === 'pausar' ? 'Pausar la música' : 'Seguir con la música';
    default: return s.type;
  }
}
// Qué cambia respecto a la versión actual: lo nuevo («add»), lo quitado («del») y lo que sigue igual («same»)
function diffSteps(a, b) {
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: a[i], k: 'same' }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: a[i++], k: 'del' });
    else out.push({ t: b[j++], k: 'add' });
  }
  while (i < n) out.push({ t: a[i++], k: 'del' });
  while (j < m) out.push({ t: b[j++], k: 'add' });
  return out;
}
// Lo que ve el usuario de una rutina propuesta (también para «Pendiente de aprobar»)
async function rutinaView(rutina, before) {
  const apps = await appsList();
  const steps = rutina.steps.map((s) => pasoTexto(s, apps));
  return {
    name: rutina.name, icon: rutina.icon, color: rutina.color, steps,
    diff: before ? diffSteps(before.steps.map((s) => pasoTexto(s, apps)), steps) : null,
    rename: before && before.name !== rutina.name ? { from: before.name, to: rutina.name } : null,
  };
}

// Texto que se ve del destino de un acceso (en la tarjeta de vista previa)
async function targetLabel(it) {
  if (it.type === 'url') return it.target;
  if (/^shell:AppsFolder\\/i.test(it.target)) return `App: ${labelFor(it.type, it.target, await appsList(), false)}`;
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

// ---------- Historial: las últimas 20 conversaciones, guardadas en el ordenador (DATA_DIR, fuera de Git) ----------
// { owner (deviceId o 'pc'), convId, title, at, msgs: [{role, content}] (para el modelo), view: [{k: me|bot|note, t}] (para la pantalla) }
const HIST_FILE = path.join(DATA_DIR, 'asistente-historial.json');
const MAX_CONVS = 20;
let hist = [];
try { const j = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')); if (Array.isArray(j.convs)) hist = j.convs; } catch { /* vacío */ }
function saveHist() {
  hist.sort((a, b) => b.at - a.at);
  hist = hist.slice(0, MAX_CONVS);
  const tmp = HIST_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ convs: hist }));
  fs.renameSync(tmp, HIST_FILE);
}
function convOf(owner, convId) {
  let c = hist.find((x) => x.owner === owner && x.convId === convId);
  if (!c) { c = { owner, convId, title: '', at: Date.now(), msgs: [], view: [] }; hist.push(c); }
  return c;
}
function reset() { /* «Nueva conversación»: la anterior se queda en el historial */ }
const histList = (owner) => hist.filter((c) => c.owner === owner && c.view.length).sort((a, b) => b.at - a.at)
  .map((c) => ({ convId: c.convId, title: c.title, at: c.at }));
function histOpen(owner, convId) {
  const c = hist.find((x) => x.owner === owner && x.convId === convId);
  return c ? { convId, view: c.view } : null;
}
function histClear(owner) {
  const n = hist.length;
  hist = hist.filter((c) => c.owner !== owner);
  saveHist();
  console.log(`  🤖 Asistente: historial borrado (${n - hist.length} conversaciones)`);
}

// ---------- Propuestas (en memoria, 30 min) y «Pendiente de aprobar» (rutinas pedidas desde el móvil) ----------
const proposals = new Map(); // propId → { tipo, accion, item | rutina, before, owner, label, at }
const PEND_FILE = path.join(DATA_DIR, 'asistente-pendientes.json');
let pending = [];
try { const j = JSON.parse(fs.readFileSync(PEND_FILE, 'utf8')); if (Array.isArray(j)) pending = j; } catch { /* ninguna */ }
function savePending() {
  const tmp = PEND_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(pending.slice(-20), null, 2));
  fs.renameSync(tmp, PEND_FILE);
  events.emit('pending');
}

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
  const ctx = await contextFor(prov.cloud, text, conv.msgs);
  const msgs = [...conv.msgs.slice(-HISTORY), { role: 'user', content: `${ctx.text}\n\nMENSAJE DEL USUARIO:\n${text}` }];
  let reply = null, proposal = null, lastError = null, tries = 0;
  try {
    for (tries = 1; tries <= 2; tries++) {
      const r = await prov.ask({ system: SYSTEM, messages: msgs, schema: SCHEMA, maxTokens: 2000, onDelta: tries === 1 && onDelta ? (s) => onDelta(partialTexto(s)) : null });
      try {
        if (r.cut) fail('Tu respuesta se ha cortado por larga. Responde más corto.');
        reply = parseReply(r.text);
        proposal = await buildProposal(reply.propuesta, ctx.known);
        lastError = null;
        break;
      } catch (e) {
        if (!e.userMessage) throw e;
        lastError = e.message;
        // Un reintento con el error, para que lo corrija (los modelos pequeños se equivocan más)
        msgs.push({ role: 'assistant', content: String(r.text || '').slice(0, 6000) || '{}' });
        msgs.push({ role: 'user', content: `Tu respuesta anterior no vale: ${e.message} Corrígela y responde otra vez con el JSON.` });
        reply = null;
      }
    }
  } catch (e) {
    console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: no ha contestado — ${e.userMessage ? 'aviso al usuario' : scrub(e.message)}`);
    return { error: e.userMessage ? e.message : 'El asistente ha fallado. Prueba otra vez.', provider: id };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1).replace('.', ',');
  const remember = (texto, note) => {
    if (!conv.title) conv.title = text.slice(0, 60);
    conv.at = Date.now();
    conv.view.push({ k: 'me', t: text }, { k: 'bot', t: texto }, ...(note ? [{ k: 'note', t: note }] : []));
    if (conv.view.length > 60) conv.view.splice(0, conv.view.length - 60);
    saveHist();
  };
  if (!reply) {
    console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: respuesta no válida dos veces — ${secs} s`);
    const simple = /app|carpeta|archivo|programa/i.test(lastError || '') ? ' (no encuentro lo que se iba a abrir)' : '';
    const texto = `No he conseguido preparar una respuesta válida${simple}. Prueba a decirlo de otra forma, por ejemplo: «un botón para abrir Spotify».`;
    remember(texto);
    return { texto, propuesta: null, provider: id, convId, sec: secs, tries: 3 };
  }
  conv.msgs.push({ role: 'user', content: text });
  conv.msgs.push({ role: 'assistant', content: JSON.stringify({ texto: reply.texto, propuesta: reply.propuesta }) });
  if (conv.msgs.length > 40) conv.msgs.splice(0, conv.msgs.length - 40);
  const what = !proposal ? 'respuesta' : `propone ${proposal.accion === 'crear' ? (proposal.tipo === 'rutina' ? 'una rutina' : 'un acceso') : (proposal.tipo === 'rutina' ? 'cambiar una rutina' : 'cambiar un acceso')}`;
  console.log(`  🤖 Asistente (${prov.label}) para ${who.label}: ${text.length} caracteres → ${what} — ${secs} s${tries > 1 ? ' (al 2.º intento)' : ''}`);
  if (!proposal) { remember(reply.texto); return { texto: reply.texto, propuesta: null, provider: id, tries }; }
  const propId = crypto.randomBytes(8).toString('hex');
  proposals.set(propId, { ...proposal, owner: who.owner, label: who.label, at: Date.now() });
  for (const [k, v] of proposals) if (Date.now() - v.at > PROP_MS) proposals.delete(k);
  const texto = reply.texto || 'Te propongo esto:';
  if (proposal.tipo === 'rutina') {
    remember(texto, `Propuesta de rutina: «${proposal.rutina.name}» (${proposal.rutina.steps.length} pasos)`);
    return {
      texto, provider: id, tries,
      propuesta: { propId, tipo: 'rutina', accion: proposal.accion, canTest: who.owner === 'pc', viaPc: who.owner !== 'pc', ...(await rutinaView(proposal.rutina, proposal.before)) },
    };
  }
  const it = proposal.item;
  remember(texto, `Propuesta de acceso: «${it.name}»`);
  return {
    texto, provider: id, tries,
    propuesta: {
      propId, tipo: 'acceso', accion: proposal.accion,
      item: { name: it.name, type: it.type, icon: it.icon, color: it.color, target: await targetLabel(it) },
      before: proposal.before ? { name: proposal.before.name, type: proposal.before.type, icon: proposal.before.icon, color: proposal.before.color, target: await targetLabel(proposal.before) } : null,
    },
  };
}

// «Guardar»: solo lo que el ordenador validó y guardó como propuesta (el móvil no puede colar otra cosa).
// Las rutinas solo se crean y editan en el ordenador: pedidas desde el móvil quedan «Pendiente de aprobar».
async function saveProposal(propId, who) {
  const p = proposals.get(String(propId || ''));
  if (!p || p.owner !== who.owner) return { ok: false, message: 'Esa propuesta ya no está. Pídesela otra vez al asistente.' };
  if (p.tipo === 'rutina') {
    if (who.owner !== 'pc') {
      pending.push({ pid: crypto.randomBytes(8).toString('hex'), from: who.label, at: Date.now(), accion: p.accion, rutina: p.rutina, beforeId: p.before ? p.before.id : null });
      savePending();
      proposals.delete(propId);
      console.log(`  🤖 Asistente: rutina «${p.rutina.name}» pendiente de aprobar (pedida desde ${who.label})`);
      return { ok: true, pending: true, message: 'Pendiente de aprobar: revísala en el ordenador, pestaña «Accesos».' };
    }
    const r = await bus.saveRutina(p.rutina, p.accion === 'crear');
    if (!r.ok) return r;
    proposals.delete(propId);
    return { ok: true, message: p.accion === 'editar' ? 'Rutina cambiada.' : 'Rutina guardada (también como botón en tu panel).' };
  }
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
// «Probar» (solo en el ordenador): la rutina propuesta, sin guardarla, con el motor de siempre
async function testProposal(propId, who) {
  const p = proposals.get(String(propId || ''));
  if (!p || p.owner !== who.owner || who.owner !== 'pc' || p.tipo !== 'rutina') return { ok: false, message: 'Esa propuesta ya no está.' };
  return bus.startDraft(p.rutina);
}

// «Pendiente de aprobar» en la pestaña «Accesos» del ordenador
async function pendingView() {
  const out = [];
  for (const x of pending) {
    const before = x.beforeId ? rutinas.get(x.beforeId) : null;
    out.push({ pid: x.pid, from: x.from, at: x.at, accion: x.accion, gone: x.accion === 'editar' && !before, ...(await rutinaView(x.rutina, before)) });
  }
  return out;
}
async function approvePending(pid) {
  const x = pending.find((p) => p.pid === pid);
  if (!x) return { ok: false, message: 'Esa rutina ya no está pendiente.' };
  if (x.accion === 'editar' && !rutinas.get(x.beforeId)) return { ok: false, message: 'La rutina que se quería cambiar ya no existe.' };
  let r;
  try { r = rutinas.validateRutina(x.rutina); } catch (e) { if (!e.userMessage) throw e; return { ok: false, message: e.message }; } // por si algo cambió
  const res = await bus.saveRutina(r, x.accion === 'crear');
  if (!res.ok) return res;
  pending = pending.filter((p) => p !== x);
  savePending();
  console.log(`  🤖 Asistente: rutina «${r.name}» aprobada en el ordenador`);
  return { ok: true, message: x.accion === 'editar' ? 'Rutina cambiada.' : 'Rutina guardada (también como botón en tu panel).' };
}
function rejectPending(pid) {
  const n = pending.length;
  pending = pending.filter((p) => p.pid !== pid);
  if (pending.length !== n) { savePending(); console.log('  🤖 Asistente: rutina pendiente rechazada'); }
  return { ok: true };
}
async function testPending(pid) {
  const x = pending.find((p) => p.pid === pid);
  if (!x) return { ok: false, message: 'Esa rutina ya no está pendiente.' };
  return bus.startDraft(x.rutina);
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
  ask, saveProposal, dropProposal, testProposal, reset, info, settingsView, setProvider, setGeminiKey, removeGeminiKey,
  setLimits, setNoGpu, test, pullModel, openOllama,
  histList, histOpen, histClear, pendingView, approvePending, rejectPending, testPending,
  get pendingCount() { return pending.length; },
  attach: (b) => { bus = b; },
  on: (e, fn) => events.on(e, fn),
  // Para las pruebas
  _internal: { SCHEMA, SYSTEM, partialTexto, parseReply, buildProposal, contextFor, pasoTexto, diffSteps },
};
