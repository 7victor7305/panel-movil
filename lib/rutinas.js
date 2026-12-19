// Rutinas: accesos que hacen varios pasos seguidos y pueden preguntar cosas en el móvil por el camino.
// - Se guardan en DATA_DIR/rutinas.json y SOLO se crean/editan desde la ventana del ordenador.
//   El móvil solo las ve, las lanza, contesta sus preguntas y puede pararlas.
// - LISTA BLANCA: el motor solo sabe hacer las acciones de ACTIONS. Cada paso se valida tan estricto como
//   un acceso (lib/shortcuts.js). Prohibido, y no existe aquí: órdenes de consola/PowerShell/scripts escritas a
//   mano, borrar/mover/cambiar archivos, tocar el registro, cerrar programas, descargar, o saltarse avisos de
//   seguridad de Windows (el de «¿Quieres permitir que esta aplicación haga cambios…?» lo acepta la persona).
// - Una sola rutina a la vez; cada paso tiene tiempo máximo; se puede parar siempre; todo va a panel.log.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { APP_DIR, DATA_DIR } = require('./paths');
const shortcuts = require('./shortcuts');
const system = require('./system');
const media = require('./media');

const FILE = path.join(DATA_DIR, 'rutinas.json');
const HELPER = path.join(APP_DIR, 'lib', 'rutinas-helper.ps1');
const MAX_RUTINAS = 30;
const MAX_STEPS = 20;
const OPEN_KINDS = ['program', 'folder', 'url', 'file'];
// Argumentos de un programa: solo letras, números y signos inofensivos. Nada de comillas, & | < > ^ ; $ ` % ni saltos de línea.
const ARGS_OK = /^[A-Za-z0-9 _\-=.,:/\\@+#]*$/;
const GO_WORDS = ['seguir', 'terminar', 'cancelar'];
// Teclas permitidas: SIN letras ni números (no se puede escribir texto ni órdenes), sin Supr/Retroceso (borrar),
// sin Alt+F4 (cerrar) y sin la tecla Windows (abriría "Ejecutar" o el menú Inicio).
const KEYS = {
  enter: 'Intro', esc: 'Esc', tab: 'Tabulador', 'shift+tab': 'Mayús + Tabulador', space: 'Espacio',
  up: 'Flecha arriba', down: 'Flecha abajo', left: 'Flecha izquierda', right: 'Flecha derecha',
  home: 'Inicio', end: 'Fin', pageup: 'Re Pág', pagedown: 'Av Pág', f5: 'F5 (recargar)', f11: 'F11 (pantalla completa)',
  'alt+enter': 'Alt + Intro', 'alt+tab': 'Alt + Tab', 'ctrl+tab': 'Ctrl + Tab', 'ctrl+shift+tab': 'Ctrl + Mayús + Tab',
  play_pause: 'Música: pausar/seguir', next_track: 'Música: siguiente', prev_track: 'Música: anterior',
  vol_up: 'Subir volumen', vol_down: 'Bajar volumen', mute: 'Silenciar',
};
// Botones que una rutina nunca pulsa por su nombre (borrar, desinstalar, formatear…)
const DANGEROUS_BUTTON = /borr|elimin|delet|supr|desinstal|uninstal|format|vaciar|papelera|restablec|reset|cerrar|close|salir|exit|quit|apagar|reinici|shut ?down|restart/i;
const siFalla = (v) => (v === 'seguir' ? 'seguir' : 'parar');
const MUSIC = ['pausar', 'seguir', 'volumen'];

const events = new EventEmitter();
function fail(msg) { const e = new Error(msg); e.userMessage = true; throw e; }
const text = (v, max, what) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) fail(`Falta ${what}.`);
  if (s.length > max) fail(`${what[0].toUpperCase() + what.slice(1)} es demasiado largo (máximo ${max} letras).`);
  return s;
};
const intIn = (v, min, max, def) => {
  const n = v === undefined || v === '' ? def : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(`El número debe estar entre ${min} y ${max}.`);
  return n;
};

// ---------- Acciones permitidas (validación de cada paso) ----------
// index = posición del paso (0…), total = nº de pasos: para que "preguntar" solo pueda saltar HACIA DELANTE (sin bucles)
const ACTIONS = {
  abrir(s) {
    const kind = OPEN_KINDS.includes(s.kind) ? s.kind : fail('Elige qué se abre (programa, carpeta, web o archivo).');
    const it = shortcuts.validateItem({ id: 'paso0', name: 'paso', type: kind, target: s.target });
    let args = String(s.args == null ? '' : s.args).trim();
    if (args) {
      if (kind !== 'program') fail('Los argumentos solo se pueden poner a un programa.');
      if (args.length > 200) fail('Los argumentos son demasiado largos (máximo 200 letras).');
      if (!ARGS_OK.test(args)) fail('Los argumentos solo pueden llevar letras, números, espacios y - = . , : / \\ @ + #');
      if (/\.(bat|cmd)$/i.test(it.target)) fail('Por seguridad, a un .bat o .cmd no se le pueden poner argumentos.');
    }
    return { type: 'abrir', kind, target: it.target, ...(args ? { args } : {}) };
  },
  esperar_ventana(s) {
    return { type: 'esperar_ventana', title: text(s.title, 80, 'el título de la ventana'), timeout: intIn(s.timeout, 1, 300, 60), siFalla: siFalla(s.siFalla) };
  },
  esperar_programa(s) {
    const name = text(s.name, 60, 'el nombre del programa').replace(/\.exe$/i, '');
    if (!/^[A-Za-z0-9 ._()-]+$/.test(name)) fail('El nombre del programa solo puede llevar letras, números, espacios y . _ ( ) -');
    return { type: 'esperar_programa', name, timeout: intIn(s.timeout, 1, 300, 60), siFalla: siFalla(s.siFalla) };
  },
  pulsar_boton(s) {
    const name = text(s.name, 60, 'el nombre del botón');
    if (DANGEROUS_BUTTON.test(name)) fail('Por seguridad, una rutina no pulsa botones de borrar, desinstalar, formatear, restablecer, cerrar o apagar.');
    return { type: 'pulsar_boton', window: text(s.window, 80, 'el título de la ventana'), name, timeout: intIn(s.timeout, 1, 120, 20), siFalla: siFalla(s.siFalla) };
  },
  clic_en_ventana(s) {
    const pct = (v, what) => {
      const n = Math.round(Number(v) * 10) / 10;
      if (!Number.isFinite(n) || n < 0 || n > 100) fail(`La posición ${what} debe estar entre 0 y 100 %.`);
      return n;
    };
    return { type: 'clic_en_ventana', window: text(s.window, 80, 'el título de la ventana'), x: pct(s.x, 'horizontal'), y: pct(s.y, 'vertical'), timeout: intIn(s.timeout, 1, 120, 20), siFalla: siFalla(s.siFalla) };
  },
  teclas(s) {
    const combo = String(s.combo || '').toLowerCase();
    if (!Object.hasOwn(KEYS, combo)) fail('Esa combinación de teclas no está en la lista permitida.');
    const win = s.window == null || String(s.window).trim() === '' ? '' : text(s.window, 80, 'el título de la ventana');
    return { type: 'teclas', combo, ...(win ? { window: win } : {}) };
  },
  preguntar(s, index, total) {
    const options = Array.isArray(s.options) ? s.options : [];
    if (options.length < 1 || options.length > 3) fail('Una pregunta lleva entre 1 y 3 botones.');
    return {
      type: 'preguntar',
      text: text(s.text, 120, 'la pregunta'),
      options: options.map((o) => {
        const label = text(o && o.label, 20, 'el texto del botón');
        let go = o && o.go;
        if (typeof go === 'string' && /^\d+$/.test(go)) go = Number(go);
        if (typeof go === 'number') {
          if (!Number.isInteger(go) || go <= index + 1 || go > total) fail('Un botón solo puede saltar a un paso que venga DESPUÉS de la pregunta.');
        } else if (!GO_WORDS.includes(go)) go = 'seguir';
        return { label, go };
      }),
      timeout: intIn(s.timeout, 10, 600, 120),
    };
  },
  avisar(s) { return { type: 'avisar', text: text(s.text, 120, 'el aviso') }; },
  esperar(s) { return { type: 'esperar', seconds: intIn(s.seconds, 1, 120, 3) }; },
  musica(s) {
    const accion = MUSIC.includes(s.accion) ? s.accion : fail('Elige qué hacer con la música.');
    return accion === 'volumen' ? { type: 'musica', accion, nivel: intIn(s.nivel, 0, 100, 30) } : { type: 'musica', accion };
  },
};

function validateRutina(raw) {
  if (!raw || typeof raw !== 'object') fail('Rutina no válida.');
  const id = String(raw.id || '');
  if (!/^[a-z0-9]{4,40}$/.test(id)) fail('Identificador no válido.');
  const name = text(raw.name, 30, 'el nombre');
  const icon = shortcuts.ICONS.includes(raw.icon) ? raw.icon : 'bolt';
  const color = shortcuts.COLORS.includes(raw.color) ? raw.color : 'lila';
  const steps = Array.isArray(raw.steps) ? raw.steps : [];
  if (!steps.length) fail('Añade al menos un paso.');
  if (steps.length > MAX_STEPS) fail(`Como mucho ${MAX_STEPS} pasos.`);
  const clean = steps.map((s, i) => {
    const act = s && Object.hasOwn(ACTIONS, s.type) ? ACTIONS[s.type] : null;
    if (!act) fail(`Paso ${i + 1}: esa acción no existe o no está permitida.`);
    try { return act(s, i, steps.length); } catch (err) { if (err.userMessage) err.message = `Paso ${i + 1}: ${err.message}`; throw err; }
  });
  // Disparador opcional: «Proponérmela cuando se abra…» (solo PROPONE en el móvil; nunca se ejecuta sola)
  let trigger = null;
  if (raw.trigger && raw.trigger.process) {
    const proc = text(raw.trigger.process, 60, 'el programa que se vigila').replace(/\.exe$/i, '');
    if (!/^[A-Za-z0-9 ._()-]+$/.test(proc)) fail('El programa que se vigila solo puede llevar letras, números, espacios y . _ ( ) -');
    trigger = { process: proc, label: raw.trigger.label ? text(raw.trigger.label, 40, 'el nombre del programa') : proc };
  }
  // «Delicada»: antes de empezar pide confirmación en el móvil, venga de donde venga (botón, pegatina NFC, propuesta)
  const peligrosa = raw.peligrosa === true;
  return { id, name, icon, color, steps: clean, ...(trigger ? { trigger } : {}), ...(peligrosa ? { peligrosa } : {}) };
}

// ---------- Guardar ----------
let list = [];
try { list = JSON.parse(fs.readFileSync(FILE, 'utf8')).map((r) => { try { return validateRutina(r); } catch { return null; } }).filter(Boolean); } catch { /* ninguna */ }
function persist() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, FILE);
  events.emit('list');
  updateWatcher();
}
const get = (id) => list.find((r) => r.id === id) || null;

function saveRutina(raw) {
  const r = validateRutina(raw);
  const i = list.findIndex((x) => x.id === r.id);
  if (i < 0 && list.length >= MAX_RUTINAS) fail(`Como mucho ${MAX_RUTINAS} rutinas.`);
  if (i < 0) list.push(r); else list[i] = r;
  persist();
  console.log(`  ✎ Rutina guardada: «${r.name}» (${r.steps.length} pasos)`);
  return r;
}
function deleteRutina(id) {
  const r = get(id);
  if (!r) return false;
  if (current && current.rutina.id === id) stop('se ha quitado la rutina');
  list = list.filter((x) => x !== r);
  persist();
  console.log(`  ✎ Rutina quitada: «${r.name}»`);
  return true;
}
// Lo que ve el móvil: sin rutas ni argumentos, solo nombre, aspecto y nº de pasos
const summary = () => list.map((r) => ({ id: r.id, name: r.name, icon: r.icon, color: r.color, steps: r.steps.length, ...(r.peligrosa ? { peligrosa: true } : {}) }));

// ---------- Plantillas (se copian y se pueden editar) ----------
// Dónde está el Riot Client: lo dice su propio archivo de instalación (si no, la ruta de siempre)
function riotClient() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(process.env.ProgramData || 'C:\\ProgramData', 'Riot Games', 'RiotClientInstalls.json'), 'utf8'));
    if (typeof j.rc_default === 'string' && /^[A-Za-z]:[\\/]/.test(j.rc_default)) return path.win32.normalize(j.rc_default);
  } catch { /* sin Riot */ }
  return 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe';
}

function templates() {
  const docs = system.placePath('Personal');
  return [
    {
      key: 'valorant', name: 'Valorant', icon: 'game', color: 'coral',
      description: 'Abre Valorant directamente desde el Riot Client; si el launcher se queda en su página, pulsa «Jugar».',
      steps: [
        // La forma más fiable: el Riot Client acepta abrir el juego directamente (lo mismo que su acceso del escritorio)
        { type: 'abrir', kind: 'program', target: riotClient(), args: '--launch-product=valorant --launch-patchline=live' },
        { type: 'esperar_programa', name: 'VALORANT-Win64-Shipping', timeout: 25, siFalla: 'seguir' },
        // Si el launcher se ha quedado en la página del juego, se pulsa «Jugar» (por accesibilidad, sin ratón)
        { type: 'pulsar_boton', window: 'Riot Client', name: 'Jugar', timeout: 15, siFalla: 'seguir' },
        { type: 'esperar_programa', name: 'VALORANT-Win64-Shipping', timeout: 180 },
        { type: 'avisar', text: 'Valorant se está abriendo. ¡Suerte!' },
      ],
    },
    {
      key: 'estudio', name: 'Modo estudio', icon: 'book', color: 'menta',
      description: 'Abre tu carpeta de Documentos y una web, y baja el volumen al 30 %.',
      steps: [
        ...(docs ? [{ type: 'abrir', kind: 'folder', target: docs }] : []),
        { type: 'abrir', kind: 'url', target: 'https://es.wikipedia.org' },
        { type: 'musica', accion: 'volumen', nivel: 30 },
        { type: 'avisar', text: 'Modo estudio listo. ¡A por ello!' },
      ],
    },
  ];
}

// ---------- Ayudante (solo mientras hay una rutina en marcha) ----------
let helper = null, hbuf = '', hseq = 0;
const waiting = new Map(); // id → resolve
function ensureHelper() {
  if (helper) return;
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  helper = p;
  hbuf = '';
  p.stdin.on('error', () => {});
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    hbuf += d;
    let i;
    while ((i = hbuf.indexOf('\n')) >= 0) {
      const line = hbuf.slice(0, i).trim();
      hbuf = hbuf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(Buffer.from(line, 'base64').toString('utf8')); } catch { continue; }
      const fn = waiting.get(m.id);
      if (fn) { waiting.delete(m.id); fn(m); }
    }
  });
  const gone = () => {
    if (helper !== p) return;
    helper = null;
    for (const [, fn] of waiting) fn({ ok: false, error: 'El ayudante se ha cerrado.' });
    waiting.clear();
  };
  p.on('exit', gone);
  p.on('error', gone);
}
function stopHelper() {
  if (!helper || watchTimer) return; // el vigilante de programas lo sigue usando
  const p = helper;
  helper = null;
  try { p.stdin.write(Buffer.from(JSON.stringify({ id: 0, cmd: 'quit' })).toString('base64') + '\n'); } catch { /* ya cerrado */ }
  setTimeout(() => { try { p.kill(); } catch { /* ya cerrado */ } }, 800);
}
function ask(cmd, extra = {}) {
  ensureHelper();
  const id = ++hseq;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    helper.stdin.write(Buffer.from(JSON.stringify({ id, cmd, ...extra }), 'utf8').toString('base64') + '\n');
  });
}
// ¿Está Windows enseñando su aviso de permisos (UAC)? Se mira si existe el proceso del aviso, nada más.
function uacShowing() {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FI', 'IMAGENAME eq consent.exe', '/NH'], { windowsHide: true }, (err, out) => resolve(!err && /consent\.exe/i.test(String(out))));
  });
}

// ---------- Motor ----------
let current = null; // { runId, rutina, i, origin, stopReason, waiters:Set, question }
let runSeq = 0;
let bus = { toOrigin: () => {}, broadcast: () => {} }; // lo pone server.js

function describe(s) {
  switch (s.type) {
    case 'abrir': return `Abrir ${s.kind === 'url' ? 'la web' : s.kind === 'folder' ? 'la carpeta' : s.kind === 'file' ? 'el archivo' : 'el programa'} «${path.win32.basename(s.target.replace(/[\\/]+$/, '')) || s.target}»`;
    case 'esperar_ventana': return `Esperar a la ventana «${s.title}»`;
    case 'esperar_programa': return `Esperar a que se abra «${s.name}»`;
    case 'preguntar': return `Pregunta: ${s.text}`;
    case 'avisar': return `Aviso: ${s.text}`;
    case 'esperar': return `Esperar ${s.seconds} s`;
    case 'musica': return s.accion === 'volumen' ? `Volumen al ${s.nivel} %` : s.accion === 'pausar' ? 'Pausar la música' : 'Seguir con la música';
    case 'pulsar_boton': return `Pulsar «${s.name}» en «${s.window}»`;
    case 'clic_en_ventana': return `Clic en «${s.window}» (${s.x} %, ${s.y} %)`;
    case 'teclas': return `Teclas: ${KEYS[s.combo]}${s.window ? ` en «${s.window}»` : ''}`;
    default: return s.type;
  }
}

function state() {
  if (!current) return { type: 'rutina_estado', running: false };
  const r = current.rutina, s = r.steps[current.i];
  return {
    type: 'rutina_estado', running: true, runId: current.runId, id: r.id, name: r.name,
    step: current.i + 1, total: r.steps.length, label: current.label || (s ? describe(s) : ''),
    origin: current.origin.label, question: current.question || null,
  };
}
const publish = () => { bus.broadcast(state()); events.emit('state', state()); };

// Espera "parable": se resuelve con lo que llegue antes (resultado, tiempo agotado o «Parar»)
function wait(ms, fn) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); current && current.waiters.delete(end); resolve(v); };
    const t = setTimeout(() => end({ timeout: true }), ms);
    if (current) current.waiters.add(end);
    if (fn) fn(end);
  });
}
const sleep = (ms) => wait(ms).then((v) => (v && v.stopped ? v : null));

async function pollUntil(seconds, check) {
  const end = Date.now() + seconds * 1000;
  let n = 0, warned = false;
  while (Date.now() < end) {
    if (!current || current.stopReason) return { stopped: true };
    const r = await check();
    if (r && r.fail) return r;
    if (r) return { ok: true };
    // Si mientras tanto Windows pide permiso (p. ej. el juego al arrancar), se avisa en el móvil
    if (++n % 3 === 0 && !warned && (await uacShowing())) {
      warned = true;
      bus.toOrigin(current.origin, { type: 'rutina_aviso', runId: current.runId, uac: true, text: 'Windows pide permiso en el ordenador: acéptalo allí (o di que no para cancelar).' });
    }
    const s = await sleep(700);
    if (s && s.stopped) return s;
  }
  return { timeout: true };
}

const STEP = {
  async abrir(s) {
    let warned = false;
    const opening = ask('open', { file: s.target, args: s.args || '' });
    // Si Windows enseña su aviso de permisos, se avisa en el móvil y se espera a que la persona decida allí
    const watcher = setInterval(async () => {
      if (warned || !current) return;
      if (await uacShowing()) {
        warned = true;
        current.label = 'Esperando a que aceptes el aviso de Windows en el ordenador';
        publish();
        bus.toOrigin(current.origin, { type: 'rutina_aviso', runId: current.runId, uac: true, text: 'Windows pide permiso en el ordenador: acéptalo allí (o di que no para cancelar).' });
      }
    }, 1200);
    const r = await wait(120 * 1000, (end) => opening.then(end));
    clearInterval(watcher);
    current && (current.label = null);
    if (r.stopped || r.timeout) return r.timeout ? { fail: 'Windows no ha terminado de abrirlo a tiempo.' } : r;
    if (r.cancel) return { cancel: 'Se dijo que no en el aviso de Windows.' };
    if (!r.ok) return { fail: 'Windows no ha podido abrirlo.', detail: r.error };
    return {};
  },
  async esperar_ventana(s) {
    const want = s.title.toLowerCase();
    const r = await pollUntil(s.timeout, async () => {
      const w = await ask('windows');
      return w.ok && w.list.some((x) => x.t.toLowerCase().includes(want));
    });
    return r.timeout ? { fail: `No ha aparecido la ventana «${s.title}» en ${s.timeout} s.` } : r;
  },
  async esperar_programa(s) {
    const want = s.name.toLowerCase();
    const r = await pollUntil(s.timeout, async () => {
      const p = await ask('procs');
      return p.ok && p.list.some((n) => n.toLowerCase() === want);
    });
    return r.timeout ? { fail: `No se ha abierto «${s.name}» en ${s.timeout} s.` } : r;
  },
  async preguntar(s) {
    current.question = { text: s.text, options: s.options.map((o) => o.label), timeout: s.timeout };
    publish();
    bus.toOrigin(current.origin, { type: 'rutina_pregunta', runId: current.runId, text: s.text, options: current.question.options, timeout: s.timeout });
    const r = await wait(s.timeout * 1000, (end) => { current.answer = end; });
    current.answer = null;
    current.question = null;
    bus.toOrigin(current.origin, { type: 'rutina_pregunta_fin', runId: current.runId });
    if (r.stopped) return r;
    if (r.timeout) return { cancel: `Nadie ha contestado a «${s.text}» en ${s.timeout} s.` };
    const opt = s.options[r.option];
    console.log(`    → respuesta: «${opt.label}»`);
    if (opt.go === 'terminar') return { end: true };
    if (opt.go === 'cancelar') return { cancel: `Cancelada al contestar «${opt.label}».` };
    if (typeof opt.go === 'number') return { jump: opt.go - 1 };
    return {};
  },
  async avisar(s) {
    bus.toOrigin(current.origin, { type: 'rutina_aviso', runId: current.runId, text: s.text });
    return {};
  },
  async esperar(s) { return (await sleep(s.seconds * 1000)) || {}; },
  async pulsar_boton(s) {
    const r = await pollUntil(s.timeout, async () => {
      const a = await ask('press', { title: s.window, name: s.name });
      if (a.ok) return true;
      if (a.error === 'blocked') return { fail: 'Esa ventana es de un programa que las rutinas no pueden tocar.' };
      if (a.error === 'noinvoke') return { fail: `El botón «${s.name}» no se deja pulsar así. Prueba con «Clic en la ventana».` };
      return false; // aún no está la ventana o el botón: se sigue esperando
    });
    return r.timeout ? { fail: `No se ha encontrado el botón «${s.name}» en «${s.window}» en ${s.timeout} s.` } : r;
  },
  async clic_en_ventana(s) {
    let last = '';
    const r = await pollUntil(s.timeout, async () => {
      const a = await ask('click', { title: s.window, x: s.x, y: s.y });
      if (a.ok) return true;
      if (a.error === 'blocked') return { fail: 'Esa ventana es de un programa que las rutinas no pueden tocar.' };
      last = a.error;
      return false; // no está, no se ha podido poner delante o algo la tapa: se reintenta
    });
    if (!r.timeout) return r;
    return { fail: last === 'notfront' || last === 'covered' ? `No se ha podido poner «${s.window}» delante; no se hace clic para no pulsar otra cosa.` : `No ha aparecido la ventana «${s.window}» en ${s.timeout} s.` };
  },
  async teclas(s) {
    const r = await pollUntil(10, async () => {
      const a = await ask('keys', { title: s.window || '', combo: s.combo });
      if (a.ok) return true;
      if (a.error === 'blocked') return { fail: 'La ventana de delante es de un programa que las rutinas no pueden tocar.' };
      if (a.error === 'badkey') return { fail: 'Esa combinación de teclas no está permitida.' };
      return false;
    });
    return r.timeout ? { fail: s.window ? `No se ha podido poner «${s.window}» delante para las teclas.` : 'No hay ninguna ventana delante.' } : r;
  },
  musica: (s) => musicNow(s),
};

// Música de una vez (paso «musica» de las rutinas y órdenes por voz). El ayudante de la música solo corre si
// alguien lo usa: se enciende un momento para dar la orden (y se deja como estaba). accion: pausar | seguir |
// volumen (nivel 0–100) | siguiente | anterior | subir | bajar (±10 sobre el volumen de ahora). → {} o { fail }
async function musicNow(s) {
  const was = media.active; // si un móvil está mirando «Música», se queda encendido
  media.setActive(true);
  let ready = false;
  for (let i = 0; i < 25 && !ready; i++) {
    ready = !!media.snapshot();
    if (!ready) { const st = await sleep(200); if (st) { media.setActive(was); return st; } }
  }
  const snap = media.snapshot();
  const state = (snap && snap.state) || {};
  let ok;
  if (s.accion === 'volumen') ok = media.command('volume', s.nivel / 100);
  else if (s.accion === 'subir' || s.accion === 'bajar') {
    const now = typeof state.vol === 'number' ? state.vol : 0.5;
    ok = media.command('volume', Math.min(1, Math.max(0, now + (s.accion === 'subir' ? 0.1 : -0.1))));
  } else if (s.accion === 'siguiente') ok = media.command('next');
  else if (s.accion === 'anterior') ok = media.command('prev');
  else {
    const playing = !!state.playing;
    ok = (s.accion === 'pausar') === playing ? media.command('playpause') : true; // ya estaba así
  }
  await sleep(800);
  media.setActive(was);
  return ok ? {} : { fail: 'No se ha podido hablar con el control de música de Windows.' };
}

// origin: { label: nombre de quien la lanza, key: 'pc' o el deviceId del móvil, ws }
async function start(id, origin) {
  const rutina = get(id);
  if (!rutina) return { ok: false, message: 'Esa rutina ya no existe.' };
  return runRutina(rutina, origin);
}
// «Probar» una rutina que aún no está guardada (propuesta del asistente): la misma validación y el mismo motor
async function startDraft(raw, origin) {
  let rutina;
  try { rutina = validateRutina(raw); } catch (err) { if (!err.userMessage) throw err; return { ok: false, message: err.message }; }
  return runRutina(rutina, origin);
}
async function runRutina(rutina, origin) {
  if (current) return { ok: false, message: `Ya hay una rutina en marcha («${current.rutina.name}»). Párala o espera a que acabe.` };
  lastRunAt = Date.now();
  current = { runId: ++runSeq, rutina, i: 0, origin, stopReason: null, waiters: new Set(), question: null, answer: null, label: null };
  const run = current;
  console.log(`  ▸ Rutina «${rutina.name}» en marcha (la lanza ${origin.label}).`);
  publish();
  (async () => {
    let result = { ok: true, message: `Rutina «${rutina.name}» terminada.` };
    try {
      // Rutina delicada lanzada desde un móvil: primero «¿Seguro?» en ese móvil (sin respuesta, no se hace)
      if (rutina.peligrosa && origin.key !== 'pc') {
        run.label = 'Esperando a que confirmes en el móvil';
        console.log('    rutina delicada: se pide confirmación en el móvil');
        const r = await STEP.preguntar({
          text: `«${rutina.name}» es una rutina delicada. ¿Seguro que quieres hacerla ahora?`,
          options: [{ label: 'Sí, hacerla', go: 'seguir' }, { label: 'No', go: 'cancelar' }], timeout: 60,
        });
        if (r.cancel) result = { ok: false, cancelled: true, message: r.cancel.startsWith('Nadie') ? 'Nadie ha confirmado la rutina: no se ha hecho nada.' : 'No se ha hecho nada.' };
        if (r.cancel || r.stopped) run.i = rutina.steps.length; // no se hace ningún paso
      }
      while (run.i < rutina.steps.length) {
        if (run.stopReason) break;
        const s = rutina.steps[run.i];
        run.label = null;
        publish();
        console.log(`    paso ${run.i + 1}/${rutina.steps.length}: ${describe(s)}`);
        const r = await STEP[s.type](s);
        if (run.stopReason || (r && r.stopped)) break;
        if (r.fail && s.siFalla === 'seguir') { console.log(`    (no ha salido: ${r.fail} — sigue, como se pidió)`); run.i++; continue; }
        if (r.fail) { result = { ok: false, message: `Paso ${run.i + 1}: ${r.fail}` }; if (r.detail) console.log(`    ! ${r.detail}`); break; }
        if (r.cancel) { result = { ok: false, cancelled: true, message: r.cancel }; break; }
        if (r.end) break;
        run.i = typeof r.jump === 'number' ? r.jump : run.i + 1;
      }
    } catch (err) {
      console.error('  ! Rutina:', err && err.message);
      result = { ok: false, message: 'Algo ha fallado en la rutina.' };
    }
    if (run.stopReason) result = { ok: false, cancelled: true, message: `Rutina parada (${run.stopReason}).` };
    console.log(`  ▸ ${result.message}`);
    bus.toOrigin(run.origin, { type: 'rutina_fin', runId: run.runId, ...result });
    current = null;
    lastRunAt = Date.now();
    stopHelper();
    publish();
  })();
  return { ok: true, message: `Rutina «${rutina.name}» en marcha` };
}

function stop(reason = 'parada a mano') {
  if (!current) return false;
  current.stopReason = reason;
  for (const end of [...current.waiters]) end({ stopped: true });
  return true;
}

// Ayudas del editor de la ventana del ordenador. Si no hay rutina en marcha, el ayudante se cierra después.
async function editorAsk(cmd, title) {
  const t = String(title || '').trim();
  if (!t || t.length > 80) return { ok: false, error: 'notitle' };
  const r = await ask(cmd, { title: t });
  if (!current) setTimeout(() => { if (!current) stopHelper(); }, 30 * 1000);
  return r;
}
const windowButtons = (title) => editorAsk('buttons', title);
const windowPhoto = (title) => editorAsk('capture', title);
const windowList = async () => { const r = await ask('windows'); if (!current) setTimeout(() => { if (!current) stopHelper(); }, 30 * 1000); return r; };

// Respuesta a una pregunta: solo vale de quien lanzó la rutina, y solo para la pregunta de ahora
function answer(runId, option, key) {
  if (!current || current.runId !== runId || !current.answer || current.origin.key !== key) return false;
  const n = Number(option);
  const q = current.question; // la de ahora: un paso «preguntar» o el «¿Seguro?» de una rutina delicada
  if (!Number.isInteger(n) || n < 0 || !q || n >= q.options.length) return false;
  current.answer({ option: n });
  return true;
}

// Si el móvil que la lanzó se reconecta (o pasa de WiFi a internet), las preguntas siguen llegándole
function rebind(key, ws) {
  if (!current || current.origin.key !== key) return;
  current.origin.ws = ws;
  if (current.question) bus.toOrigin(current.origin, { type: 'rutina_pregunta', runId: current.runId, ...current.question });
}

// ---------- «Proponérmela cuando se abra…» ----------
// Solo si alguna rutina lo usa: cada 3 s se mira qué programas hay en marcha (ayudante ya abierto: barato).
// Cuando uno vigilado ARRANCA (no estaba y ahora sí), se propone en los móviles conectados; sin móviles, nada.
// Nunca se ejecuta sin un «Sí» en un móvil.
const SNOOZE_FILE = path.join(DATA_DIR, 'rutinas-avisos.json'); // «No volver a preguntar hoy»
const WATCH_MS = Number(process.env.PANEL_RUTINAS_WATCH_MS) || 3000;
let watchTimer = null, running = null, lastRunAt = 0, propSeq = 0;
const proposals = new Map(); // propId → { rutinaId, expires, timer }
let snoozed = {};
try { snoozed = JSON.parse(fs.readFileSync(SNOOZE_FILE, 'utf8')) || {}; } catch { /* nada */ }
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD, hora local

function updateWatcher() {
  const want = list.some((r) => r.trigger);
  if (want && !watchTimer) {
    running = null; // la primera vuelta solo apunta lo que ya está abierto (eso no se propone)
    watchTimer = setInterval(() => watchTick().catch(() => {}), WATCH_MS);
    watchTick().catch(() => {});
    console.log('  ▸ Vigilando programas para proponer rutinas.');
  } else if (!want && watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
    running = null;
    if (!current) stopHelper();
  }
}

let ticking = false;
async function watchTick() {
  if (ticking) return;
  ticking = true;
  try {
    const r = await ask('procs');
    if (!r.ok) return;
    const now = new Set(r.list.map((n) => n.toLowerCase()));
    const before = running;
    running = now;
    if (!before) return;
    for (const rut of list.filter((x) => x.trigger)) {
      const p = rut.trigger.process.toLowerCase();
      if (!now.has(p) || before.has(p)) continue; // no acaba de arrancar
      if (current || Date.now() - lastRunAt < 60 * 1000) continue; // lo ha abierto una rutina (o hay una en marcha)
      if (snoozed[rut.id] === today()) continue;
      if ([...proposals.values()].some((x) => x.rutinaId === rut.id)) continue;
      propose(rut);
    }
  } finally { ticking = false; }
}

function propose(rut) {
  if (!bus.hasPhones()) { console.log(`  ▸ Se ha abierto «${rut.trigger.label}», pero no hay ningún móvil conectado: no se propone nada.`); return; }
  const propId = ++propSeq;
  const msg = { type: 'rutina_propuesta', propId, id: rut.id, name: rut.name, program: rut.trigger.label };
  const timer = setTimeout(() => endProposal(propId, 'sin respuesta'), 2 * 60 * 1000);
  proposals.set(propId, { rutinaId: rut.id, msg, timer });
  console.log(`  ▸ Se ha abierto «${rut.trigger.label}»: se propone la rutina «${rut.name}» en los móviles.`);
  bus.toPhones(msg);
}
function endProposal(propId, why) {
  const p = proposals.get(propId);
  if (!p) return;
  clearTimeout(p.timer);
  proposals.delete(propId);
  bus.toPhones({ type: 'rutina_propuesta_fin', propId });
  if (why) console.log(`    → propuesta: ${why}`);
}
// Respuesta de un móvil: 'si' (la lanza ese móvil), 'no' (ahora no), 'hoy' (no volver a preguntar hoy)
async function respond(propId, answer, origin) {
  const p = proposals.get(Number(propId));
  if (!p) return { ok: false, message: 'Esa propuesta ya no está.' };
  const rut = get(p.rutinaId);
  if (answer === 'hoy') {
    snoozed[p.rutinaId] = today();
    try { fs.writeFileSync(SNOOZE_FILE, JSON.stringify(snoozed)); } catch { /* nada */ }
  }
  endProposal(Number(propId), answer === 'si' ? `sí (${origin.label})` : answer === 'hoy' ? 'no volver a preguntar hoy' : 'ahora no');
  if (answer !== 'si' || !rut) return { ok: true };
  return start(rut.id, origin);
}
const pendingProposals = () => [...proposals.values()].map((p) => p.msg);

// Qué programa hay detrás de una app de la lista de Inicio, y programas abiertos ahora (para el editor)
async function resolveApp(appid) {
  const a = String(appid || '');
  if (!a || a.length > 400) return { ok: false };
  const r = await ask('resolve', { appid: a });
  if (!current && !watchTimer) setTimeout(() => { if (!current) stopHelper(); }, 30 * 1000);
  if (!r.ok) return { ok: false };
  const base = path.win32.basename(r.target);
  return /\.exe$/i.test(base) ? { ok: true, process: base.replace(/\.exe$/i, '') } : { ok: false };
}
async function runningPrograms() {
  const r = await ask('procs');
  if (!current && !watchTimer) setTimeout(() => { if (!current) stopHelper(); }, 30 * 1000);
  return r.ok ? r.list.filter((n) => /^[A-Za-z0-9 ._()-]{1,60}$/.test(n)).sort((x, y) => x.localeCompare(y)) : [];
}
setTimeout(updateWatcher, 2000); // al arrancar, si alguna rutina lo usa

module.exports = {
  respond, pendingProposals, resolveApp, runningPrograms,
  validateRutina, saveRutina, deleteRutina, get, templates, summary, start, startDraft, stop, answer, rebind, state, musicNow,
  windowButtons, windowPhoto, windowList, KEYS,
  get list() { return list; },
  exists: (id) => !!get(id),
  attach: (b) => { bus = b; },
  on: (e, fn) => events.on(e, fn),
  ACTIONS: Object.keys(ACTIONS),
};
