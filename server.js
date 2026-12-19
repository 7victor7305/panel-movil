// Servidor del panel de control: se ejecuta en el ordenador Windows.
// - Sirve la web (carpeta "public") al móvil.
// - Habla con el móvil por WebSocket.
// - Solo deja pasar a los móviles emparejados con el código QR.
// - Tiene una ventana propia (carpeta "pc") que solo se puede abrir desde este ordenador.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const system = require('./lib/system');
const browser = require('./lib/browse');
const shortcuts = require('./lib/shortcuts');
const media = require('./lib/media');
const dialog = require('./lib/dialog');
const pairing = require('./lib/pairing');
const network = require('./lib/network');
const tray = require('./lib/tray');
const cloud = require('./lib/cloud');
const remote = require('./lib/remote');
const screenShare = require('./lib/screen');
const rutinas = require('./lib/rutinas');
const input = require('./lib/input');
const asistente = require('./lib/asistente');
const { PACKAGED, APP_DIR, DATA_DIR, PC_NAME } = require('./lib/paths');
const { version: VERSION } = require('./package.json');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const PC_DIR = path.join(APP_DIR, 'pc');
const BACKGROUND = process.argv.includes('--background'); // al arrancar con Windows: sin abrir la ventana

// La app instalada no tiene consola: los mensajes van a un archivo, por si hay que averiguar un problema.
if (PACKAGED) {
  const LOG = path.join(DATA_DIR, 'panel.log');
  try { if (fs.statSync(LOG).size > 1024 * 1024) fs.renameSync(LOG, LOG + '.old'); } catch { /* aún no existe */ }
  const write = (...a) => { try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${a.join(' ')}\n`); } catch { /* nada */ } };
  console.log = console.error = write;
  process.on('uncaughtException', (err) => { write('Error inesperado:', err && err.stack); process.exit(1); });
}
const MDNS = process.env.NO_MDNS ? null : network.localName();

let ip = null;              // dirección actual en la red
let addressChanged = false; // para avisar en la ventana del ordenador
let lastPaired = null;      // nombre del último móvil emparejado

// La ventana del ordenador solo se atiende si la petición sale de este mismo ordenador
function isLocalRequest(req) {
  const from = req.socket.remoteAddress;
  const host = req.headers.host;
  return (from === '127.0.0.1' || from === '::1' || from === '::ffff:127.0.0.1')
    && (host === `localhost:${PORT}` || host === `127.0.0.1:${PORT}`);
}

// ---------- Servidor web (archivos estáticos) ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive',
};

// La app de Android que reparte este ordenador: junto al programa instalado, o la recién fabricada en dist/
function apkPath() {
  return [path.join(APP_DIR, 'PanelMovil.apk'), path.join(APP_DIR, 'dist', `PanelMovil-${VERSION}.apk`)]
    .find((p) => fs.existsSync(p)) || null;
}

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end('Petición no válida');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/vincular') urlPath = '/vincular.html';

  // "¿Quién eres?": la app lo pregunta por la WiFi para reencontrar este ordenador si cambia de dirección.
  // Solo dice su identificador (el mismo que da el WebSocket a cualquiera); entrar sigue exigiendo la clave.
  if (urlPath === '/hola') {
    res.writeHead(200, {
      'Content-Type': MIME['.json'],
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    }).end(JSON.stringify({ app: 'panel-movil', id: pairing.computerId }));
    return;
  }

  // Descarga de la app de Android desde el propio ordenador (sin internet)
  if (urlPath === '/descargar/PanelMovil.apk') {
    const apk = apkPath();
    if (!apk) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Este ordenador no tiene la app de Android.');
      return;
    }
    const size = fs.statSync(apk).size;
    res.writeHead(200, {
      'Content-Type': MIME['.apk'],
      'Content-Length': size,
      'Content-Disposition': `attachment; filename="PanelMovil-${VERSION}.apk"`,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    console.log(`  ↓ App de Android descargada (${cleanIp(req.socket.remoteAddress)})`);
    fs.createReadStream(apk).pipe(res);
    return;
  }

  let root = PUBLIC_DIR;
  if (urlPath === '/pc') {
    res.writeHead(302, { Location: '/pc/' }).end();
    return;
  }
  if (urlPath.startsWith('/pc/')) {
    if (!isLocalRequest(req)) {
      res.writeHead(403).end('Prohibido');
      return;
    }
    root = PC_DIR;
    urlPath = urlPath.slice(3) === '/' ? '/index.html' : urlPath.slice(3);
  }

  const filePath = path.join(root, path.normalize(urlPath));
  if (!filePath.startsWith(root + path.sep)) {
    res.writeHead(403).end('Prohibido');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('No encontrado');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });   // móviles
const pcWss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 }); // ventana del ordenador

server.on('upgrade', (req, socket, head) => {
  const target = req.url === '/ws' ? wss
    : req.url === '/pc-ws' && isLocalRequest(req)
      // ...y además desde nuestra ventana, no desde otra web abierta en este ordenador
      && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(req.headers.origin || '')
      && new URL(req.headers.origin).port === String(PORT) ? pcWss : null;
  if (!target) return socket.destroy();
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

function send(ws, obj) {
  if (ws.remote) return ws.post(obj); // móvil conectado por internet (ver "Desde fuera de casa")
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function playBeepOnLaptop() {
  // Sonido de Windows para que notes en el portátil que el botón ha funcionado.
  const p = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command',
     '[System.Media.SystemSounds]::Asterisk.Play(); Start-Sleep -Milliseconds 900'],
    { windowsHide: true, stdio: 'ignore' }
  );
  p.on('error', () => {});
}

function cleanIp(ip) {
  return (ip || '').replace(/^::ffff:/, '');
}

// ---------- Accesos rápidos: una sola lista para los móviles y la ventana del ordenador ----------
// Los envíos van en fila: así una lista antigua nunca llega después de una más nueva.
let shortcutsQueue = Promise.resolve();
function queueShortcuts(targets) {
  shortcutsQueue = shortcutsQueue.then(async () => {
    const items = await shortcuts.listWithStatus();
    for (const c of targets()) send(c, { type: 'shortcuts', items });
  }).catch((err) => console.error('  ! Error al enviar los accesos:', err && err.message));
  return shortcutsQueue;
}
const sendShortcuts = (ws) => queueShortcuts(() => [ws]);
const broadcastShortcuts = () => queueShortcuts(() => [...phones().filter((c) => c.authed), ...pcWss.clients]);

// Guarda la lista (venga de donde venga) y la reparte. Devuelve el mensaje de error, o null si todo va bien.
async function saveShortcuts(items, from) {
  let clean;
  try { clean = shortcuts.validateList(items); }
  catch (err) {
    if (err.userMessage) return err.message;
    throw err;
  }
  shortcuts.save(clean);
  console.log(`  ✎ Accesos rápidos guardados (${clean.length}) desde ${from}`);
  await broadcastShortcuts();
  return null;
}

async function runShortcut(id, origin) {
  const item = shortcuts.find(String(id || ''));
  if (item && item.type === 'rutina') {
    if (!origin) return { ok: false, name: item.name, message: 'Las rutinas se prueban con su botón «Probar».' };
    return { name: item.name, rutina: true, ...(await rutinas.start(item.target, origin)) };
  }
  const r = await shortcuts.open(String(id || ''));
  console.log(`  ▶ ${r.ok ? 'Abierto' : 'No se pudo abrir'}: ${r.name || id}${r.ok ? '' : ' — ' + r.message}`);
  return r;
}

// ---------- Música: solo trabaja mientras algún móvil mira esa pantalla ----------
function mediaSubscribers() {
  return phones().filter((c) => c.authed && c.mediaSub && c.readyState === c.OPEN);
}
function updateMediaActive() { media.setActive(mediaSubscribers().length > 0); }
media.on('state', (st) => { for (const c of mediaSubscribers()) send(c, { type: 'media', ...st }); });
media.on('cover', (cv) => {
  for (const c of mediaSubscribers()) send(c, { type: 'media_cover', key: cv.key, mime: cv.mime, data: cv.data });
});

async function handleAuthed(ws, msg, ip) {
  switch (msg.type) {
    case 'media_sub': {
      ws.mediaSub = true;
      updateMediaActive();
      const snap = media.snapshot();
      if (snap) {
        send(ws, { type: 'media', ...snap.state });
        if (snap.cover) send(ws, { type: 'media_cover', key: snap.cover.key, mime: snap.cover.mime, data: snap.cover.data });
      }
      media.refresh();
      return;
    }
    case 'media_unsub':
      ws.mediaSub = false;
      updateMediaActive();
      return;
    case 'media_cmd':
      if (['playpause', 'next', 'prev'].includes(msg.cmd)) media.command(msg.cmd);
      return;
    case 'media_volume': media.command('volume', msg.level); return;
    case 'media_mute': media.command('mute', !!msg.muted); return;
    case 'media_appvolume': media.command('appvolume', msg.level); return;
    case 'media_appmute': media.command('appmute', !!msg.muted); return;
    case 'media_seek': media.command('seek', msg.pos); return;

    // ---------- Ver la pantalla (solo ver) ----------
    case 'screen_sub': {
      if (ws.remote && !screenShare.allowRemote) return send(ws, { type: 'screen_error', fatal: true, message: 'En el ordenador está apagado «Permitir ver la pantalla por internet» (pestaña «Móviles»).' });
      if (!ws.remote && !screenShare.allowLocal) return send(ws, { type: 'screen_error', fatal: true, message: 'En el ordenador está apagado «Permitir ver la pantalla desde el móvil».' });
      const dev = pairing.find(ws.deviceId);
      screenShare.add(ws, dev ? dev.name : 'Móvil', { quality: msg.quality, screen: Number(msg.screen) });
      return;
    }
    case 'screen_set':
      return screenShare.update(ws, { quality: msg.quality, screen: Number.isInteger(msg.screen) ? msg.screen : undefined, paused: typeof msg.paused === 'boolean' ? msg.paused : undefined });
    case 'screen_ack':
      return screenShare.ack(ws, Number(msg.seq));
    case 'screen_unsub':
      return screenShare.remove(ws);

    // ---------- Controlar el ordenador (solo mientras se mira; permisos en lib/input.js) ----------
    case 'input_start': {
      const dev = pairing.find(ws.deviceId);
      if (!screenShare.isViewer(ws)) return send(ws, { type: 'input_state', active: false, message: 'Para controlar, primero tiene que verse la pantalla.' });
      // Con PIN: la primera vez contesta con un reto (pin); el móvil vuelve con { challenge, proof }
      const proof = typeof msg.proof === 'string' ? { challenge: msg.challenge, proof: msg.proof } : null;
      const r = await input.start(ws, { name: dev ? dev.name : 'Móvil', deviceId: ws.deviceId }, proof);
      if (r.ok && !screenShare.isViewer(ws)) { input.stop(ws, 'ha dejado de ver la pantalla'); return; } // se fue mientras
      return send(ws, { type: 'input_state', active: r.ok, message: r.message || '', ...(r.pin ? { pin: r.pin } : {}) });
    }
    case 'input_stop':
      input.stop(ws, 'lo ha dejado el móvil', '', false, true);
      return;
    case 'input_mouse':
    case 'input_wheel':
    case 'input_key':
    case 'input_text':
    case 'input_alive':
      return input.handle(ws, msg); // sin respuesta: así va fluido

    // ---------- Asistente de IA: las llamadas al proveedor salen de aquí; el móvil solo pregunta ----------
    case 'asis_info':
      return send(ws, { type: 'asis_info', ...(await asistente.info()) });
    case 'asis_ask':
      return askAssistant(ws, msg, phoneWho(ws), !ws.remote); // por internet, sin «poco a poco»: ahorra mensajes
    case 'asis_save':
      return send(ws, { type: 'asis_saved', propId: String(msg.propId || ''), ...(await asistente.saveProposal(msg.propId, phoneWho(ws))) });
    case 'asis_no':
      return asistente.dropProposal(msg.propId, phoneWho(ws));
    case 'asis_reset':
      return asistente.reset(ws.deviceId, String(msg.convId || ''));
    case 'asis_hist_list': // cada móvil ve solo sus conversaciones
      return send(ws, { type: 'asis_hist', list: asistente.histList(ws.deviceId) });
    case 'asis_hist_open':
      return send(ws, { type: 'asis_hist_conv', ...(asistente.histOpen(ws.deviceId, String(msg.convId || '')) || { convId: null, view: [] }) });
    case 'asis_hist_clear':
      asistente.histClear(ws.deviceId);
      return send(ws, { type: 'asis_hist', list: [] });

    case 'shortcuts_get':
      return sendShortcuts(ws);

    case 'shortcuts_save': {
      const error = await saveShortcuts(msg.items, ip);
      if (error) send(ws, { type: 'shortcuts_error', message: error });
      return;
    }

    case 'run':
      if (msg.via === 'nfc') console.log('  ▶ Orden desde una pegatina NFC (enlace panelmovil://ejecutar)');
      return send(ws, { type: 'run_result', id: msg.id, ...(await runShortcut(msg.id, phoneOrigin(ws))) });

    // ---------- Voz: el móvil ya ha entendido la frase y solo manda la orden (nunca el audio ni lo dicho) ----------
    // Lo mismo que tocar un botón: un acceso o una rutina que ya existen (las delicadas preguntan igual), o la música.
    case 'voz_run': {
      const dev = pairing.find(ws.deviceId);
      const id = String(msg.id || '');
      console.log(`  🎙 Orden por voz desde el móvil «${dev ? dev.name : 'Móvil'}»`);
      if (msg.kind === 'rutina') {
        const r = rutinas.get(id);
        if (!r) return send(ws, { type: 'run_result', id, voz: true, rutina: true, ok: false, message: 'Esa rutina ya no existe.' });
        return send(ws, { type: 'run_result', id, voz: true, rutina: true, name: r.name, ...(await rutinas.start(id, phoneOrigin(ws))) });
      }
      return send(ws, { type: 'run_result', id, voz: true, ...(await runShortcut(id, phoneOrigin(ws))) });
    }
    case 'voz_musica': {
      const accion = ['pausar', 'seguir', 'siguiente', 'anterior', 'subir', 'bajar', 'volumen'].includes(msg.accion) ? msg.accion : null;
      const nivel = Number(msg.nivel);
      if (!accion || (accion === 'volumen' && !(Number.isInteger(nivel) && nivel >= 0 && nivel <= 100))) {
        return send(ws, { type: 'voz_result', ok: false, message: 'Esa orden de música no la entiendo.' });
      }
      const dev = pairing.find(ws.deviceId);
      console.log(`  🎙 Música por voz desde el móvil «${dev ? dev.name : 'Móvil'}»`);
      const r = await rutinas.musicNow({ accion, nivel });
      return send(ws, { type: 'voz_result', ok: !r.fail, message: r.fail || '' });
    }

    // ---------- Rutinas: el móvil solo las ve, las lanza (con «run»), contesta y para ----------
    case 'rutinas_get':
      return send(ws, { type: 'rutinas', list: rutinas.summary() });
    case 'rutina_respuesta':
      if (!rutinas.answer(Number(msg.runId), msg.option, ws.deviceId)) send(ws, { type: 'rutina_pregunta_fin', runId: Number(msg.runId) });
      return;
    case 'rutina_propuesta_resp': {
      const r = await rutinas.respond(msg.propId, ['si', 'no', 'hoy'].includes(msg.answer) ? msg.answer : 'no', phoneOrigin(ws));
      if (!r.ok && r.message) send(ws, { type: 'run_result', rutina: true, ok: false, message: r.message });
      return;
    }
    case 'rutina_parar': {
      const dev = pairing.find(ws.deviceId);
      rutinas.stop(`desde el móvil «${dev ? dev.name : 'Móvil'}»`);
      return;
    }

    case 'browse': {
      try {
        const r = await browser.browse(msg.path, msg.filter);
        return send(ws, { type: 'browse_result', reqId: msg.reqId, ...r });
      } catch (err) {
        return send(ws, { type: 'browse_error', reqId: msg.reqId, message: err.message });
      }
    }
  }
}

function authorize(ws, device) {
  ws.authed = true;
  ws.deviceId = device.id;
  pairing.seen(device.id);
  send(ws, { type: 'auth_ok', host: PC_NAME, address: ip ? `${ip}:${PORT}` : null });
  send(ws, rutinas.state());
  rutinas.rebind(device.id, ws); // si había lanzado una rutina, sus preguntas le siguen llegando
  for (const p of rutinas.pendingProposals()) send(ws, p); // «se ha abierto X…» pendiente
  pushPc();
}

// Quién pregunta al asistente (cada uno tiene sus conversaciones y sus propuestas)
function phoneWho(ws) {
  const dev = pairing.find(ws.deviceId);
  return { owner: ws.deviceId, label: `el móvil «${dev ? dev.name : 'Móvil'}»` };
}
const PC_WHO = { owner: 'pc', label: 'la ventana del ordenador' };

// Pregunta y contesta. Si stream, el texto va apareciendo poco a poco (asis_delta, como mucho cada 120 ms)
async function askAssistant(ws, msg, who, stream) {
  const convId = String(msg.convId || '');
  let last = 0;
  const onDelta = stream ? (text) => {
    const now = Date.now();
    if (now - last < 120 || !text) return;
    last = now;
    send(ws, { type: 'asis_delta', convId, reqId: msg.reqId, text });
  } : null;
  const r = await asistente.ask({ convId, text: msg.text, who, onDelta });
  send(ws, { type: 'asis_reply', convId, reqId: msg.reqId, ...r });
}

// Quién lanza una rutina (para mandarle sus preguntas y avisos)
function phoneOrigin(ws) {
  const dev = pairing.find(ws.deviceId);
  return { label: `el móvil «${dev ? dev.name : 'Móvil'}»`, key: ws.deviceId, ws };
}

wss.on('connection', (ws, req) => {
  const from = cleanIp(req.socket.remoteAddress);
  ws.authed = false;
  const nonce = pairing.random(16);
  let pending = null; // reconexión a medias

  // Si no se identifica enseguida, se le echa
  const timer = setTimeout(() => { if (!ws.authed) ws.close(4001, 'sin autenticar'); }, 30 * 1000);
  ws.on('close', () => { clearTimeout(timer); screenShare.remove(ws, 'se ha cortado la conexión'); updateMediaActive(); pushPc(); });
  ws.on('error', () => {});

  send(ws, { type: 'hello', id: pairing.computerId, name: PC_NAME, nonce, mdns: MDNS ? `${MDNS}:${PORT}` : null });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // --- Aún sin identificar: solo emparejar o reconectar ---
    if (!ws.authed) {
      if (msg.type === 'pair') {
        const device = pairing.pair(msg.proof, msg.device, msg.replaces, nonce);
        if (!device) {
          console.log(`  ✖ Código QR no válido o caducado (${from})`);
          return send(ws, { type: 'auth_fail', reason: 'bad_code' });
        }
        lastPaired = device.name;
        addressChanged = false;
        console.log(`  ✔ Móvil emparejado: ${device.name} (${from})`);
        // La clave va cifrada con el código del QR (que no ha viajado): quien escuche la WiFi no la ve.
        send(ws, { type: 'paired', deviceId: device.id, box: device.box });
        const saved = pairing.find(device.id);
        ws.sessKey = pairing.sessionKey(saved, nonce, 'pair'); // por si manda algo por esta misma conexión
        ws.lastSq = 0;
        return authorize(ws, saved);
      }
      if (msg.type === 'resume') {
        const device = pairing.find(String(msg.deviceId));
        if (!device) return send(ws, { type: 'auth_fail', reason: 'unpaired' });
        const cnonce = String(msg.cnonce || '').slice(0, 64);
        pending = { device, cnonce };
        return send(ws, { type: 'prove', proof: pairing.proofFor(device, 'computer', nonce, cnonce) });
      }
      if (msg.type === 'proof' && pending) {
        const { device, cnonce } = pending;
        pending = null;
        if (pairing.find(device.id) && pairing.safeEqual(String(msg.proof), pairing.proofFor(device, 'phone', nonce, cnonce))) {
          console.log(`  ✔ Móvil conectado: ${device.name} (${from})`);
          ws.sessKey = pairing.sessionKey(device, nonce, cnonce);
          ws.lastSq = 0;
          return authorize(ws, device);
        }
        return send(ws, { type: 'auth_fail', reason: 'unpaired' });
      }
      return;
    }

    // --- Ya identificado: cada orden va firmada con la clave de esta conexión y un contador que solo sube ---
    // { sq, m: "<orden en JSON>", sg: HMAC(clave de sesión, "sq|m") }. Así, aunque alguien en la misma WiFi
    // se meta en medio de la conexión, no puede colar ni repetir órdenes. Lo que no cumple, se tira.
    const sq = msg.sq;
    if (!ws.sessKey || !Number.isSafeInteger(sq) || sq <= ws.lastSq || typeof msg.m !== 'string' || typeof msg.sg !== 'string'
      || !pairing.safeEqual(msg.sg, pairing.hmac(ws.sessKey, `${sq}|${msg.m}`))) {
      if (!ws.warnedUnsigned) { ws.warnedUnsigned = true; console.log(`  ✖ Orden sin firma válida desde ${from}: tirada (¿app antigua? hay que instalar la 1.0)`); }
      return;
    }
    ws.lastSq = sq;
    let inner;
    try { inner = JSON.parse(msg.m); } catch { return; }
    if (!inner || typeof inner.type !== 'string') return;
    handlePhone(ws, inner, from);
  });
});

// Órdenes de un móvil ya identificado: las mismas por la WiFi (/ws) y por internet (Supabase)
function handlePhone(ws, msg, from) {
  if (msg.type === 'unpair') { // "Quitar" desde el móvil
    pairing.remove(ws.deviceId);
    console.log(`  ○ Móvil desvinculado desde el propio móvil (${from})`);
    ws.close(1000, 'unpair');
    pushPc();
    return;
  }
  if (msg.type === 'test') {
    console.log(`  ● Botón de prueba pulsado (${from})`);
    playBeepOnLaptop();
    return send(ws, { type: 'test_ok', host: os.hostname(), time: new Date().toISOString() });
  }

  handleAuthed(ws, msg, from).catch((err) => {
    console.error('  ! Error:', err && err.message);
    send(ws, { type: 'error', message: 'Ha ocurrido un error en el portátil.' });
  });
}

// ---------- Desde fuera de casa: móviles que llegan por internet (Supabase) ----------
// Cada móvil conectado así es un "cliente" más, como los de /ws, para no repetir nada de lo de arriba.
// Solo valen órdenes cifradas y firmadas con la clave de un móvil emparejado (lib/remote.js).
const remoteClients = new Map(); // deviceId → cliente
const REMOTE_IDLE_MS = 75 * 1000; // el móvil avisa cada 30 s; si calla más, se da por ido
const REMOTE_MAX = 240 * 1024;   // Supabase (plan gratis) no deja pasar mensajes de más de 256 KB
let staleInputs = 0;             // órdenes de control llegadas tarde y tiradas (para las pruebas)

const phones = () => [...wss.clients, ...remoteClients.values()];

function dropRemote(id) {
  const rc = remoteClients.get(id);
  if (!rc) return;
  clearTimeout(rc.timer);
  remoteClients.delete(id);
  rc.readyState = 3;
  screenShare.remove(rc, 'se ha cortado la conexión');
  updateMediaActive();
  pushPc();
}

function remoteClient(device) {
  let rc = remoteClients.get(device.id);
  if (!rc) {
    rc = {
      remote: true, authed: true, deviceId: device.id, mediaSub: false, OPEN: 1, readyState: 1, timer: null,
      post(obj) {
        const d = pairing.find(this.deviceId);
        if (!d || this.readyState !== 1) return;
        let env = remote.seal(d, obj);
        if (env.c.length > REMOTE_MAX) {
          if (obj.type === 'media_cover') return; // sin carátula, pero la música sigue
          const message = 'Es demasiado grande para mandarlo por internet.';
          env = remote.seal(d, obj.type === 'browse_result' ? { type: 'browse_error', reqId: obj.reqId, message } : { type: 'error', message });
        }
        cloud.sendToPhones(env);
      },
      close() { dropRemote(this.deviceId); },
    };
    remoteClients.set(device.id, rc);
  }
  clearTimeout(rc.timer);
  rc.timer = setTimeout(() => dropRemote(device.id), REMOTE_IDLE_MS);
  return rc;
}

cloud.on('cmd', (envelope) => {
  const r = remote.open(envelope);
  if (!r) return; // sin firma buena de un móvil emparejado, repetida o dañada: ni se contesta
  if (r.clock) { // firma buena pero la hora no cuadra: se le dice la nuestra (firmado) para que se ajuste
    cloud.sendToPhones(remote.seal(r.device, { type: 'remote_clock', now: Date.now() }));
    return;
  }
  if (r.stale) { staleInputs++; return; } // orden de control con más de 30 s: ya no toca (lib/remote.js)
  const { device, msg } = r;
  const isNew = !remoteClients.has(device.id);
  const rc = remoteClient(device);
  if (msg.type === 'hello') {
    if (isNew) console.log(`  ✔ Móvil conectado por internet: ${device.name}`);
    pairing.seen(device.id);
    // now: la hora del ordenador, para que el móvil se ajuste (las órdenes de control caducan a los 30 s)
    send(rc, { type: 'auth_ok', host: PC_NAME, address: ip ? `${ip}:${PORT}` : null, remote: true, now: Date.now() });
    send(rc, rutinas.state());
    rutinas.rebind(device.id, rc);
    pushPc();
    return;
  }
  if (msg.type === 'ping') return send(rc, { type: 'pong' });
  if (msg.type === 'bye') return dropRemote(device.id);
  handlePhone(rc, msg, 'internet');
});
// Sin conexión con Supabase, los móviles de fuera ya no nos oyen
cloud.on('change', () => { if (!cloud.isOnline()) for (const id of [...remoteClients.keys()]) dropRemote(id); });

// ---------- Ventana del ordenador: código QR, móviles emparejados y accesos rápidos ----------
async function pcState() {
  const code = pairing.activeCode();
  // Un mismo enlace para el QR y para enviarlo: lleva el identificador del ordenador, su dirección y el código.
  // Lo que va tras "#" no viaja por la red: el código no queda en ningún registro.
  const url = code && ip ? `http://${ip}:${PORT}/vincular#id=${pairing.computerId}&c=${code.value}` : null;
  const online = new Set([...wss.clients].filter((c) => c.authed && c.readyState === c.OPEN).map((c) => c.deviceId));
  const away = new Set([...remoteClients.keys()].filter((id) => !online.has(id)));
  return {
    type: 'state',
    name: os.hostname(),
    version: VERSION,
    address: ip ? `${ip}:${PORT}` : null,
    link: url,
    qr: url ? await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }) : null,
    apk: !!apkPath(),
    expiresIn: code ? code.expiresAt - Date.now() : 0,
    devices: pairing.devices.map((d) => ({ ...d, online: online.has(d.id) || away.has(d.id), remote: away.has(d.id), canControl: input.canControl(d.id) })),
    addressChanged,
    lastPaired,
    screenWatching: screenShare.watching,   // nombres de los móviles que están viendo la pantalla ahora
    screenAllowLocal: screenShare.allowLocal,
    screenAllowRemote: screenShare.allowRemote,
    controlAllow: input.allow,               // «Permitir controlar este ordenador desde el móvil»
    controlling: input.controlling,          // nombre del móvil que controla ahora (o null)
    controllingRemote: input.controllingRemote,
    controlRemote: input.remote,             // «Permitir controlar desde fuera de casa»
    controlPin: input.hasPin,
    controlPinLocal: input.pinLocal,
    controlLocks: input.locks.map((l) => { const d = pairing.find(l.id); return { id: l.id, name: d ? d.name : 'Móvil', until: l.until }; }),
    controlLastRemote: input.lastRemote,     // { name, at, ms } del último control desde fuera
  };
}

async function pushPc() {
  if (!pcWss.clients.size) return;
  const state = await pcState();
  for (const c of pcWss.clients) send(c, state);
}

let expiryTimer = null;
function freshCode() {
  const code = pairing.newCode();
  lastPaired = null;
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(pushPc, code.expiresAt - Date.now() + 50);
}

// Guardar una rutina (editor de la ventana o asistente): validación de lib/rutinas.js; si es nueva, también botón
async function saveRutinaFrom(raw, addTile) {
  let r;
  try { r = rutinas.saveRutina(raw); } catch (err) {
    if (!err.userMessage) throw err;
    return { ok: false, message: err.message };
  }
  // Una rutina nueva aparece también como botón en la cuadrícula (luego se puede quitar o mover)
  if (addTile && !shortcuts.load().some((i) => i.type === 'rutina' && i.target === r.id)) {
    const items = shortcuts.load();
    if (items.length < 60) {
      items.push({ id: 'r' + r.id.slice(0, 30), name: r.name, type: 'rutina', target: r.id, icon: r.icon, color: r.color });
      shortcuts.save(shortcuts.validateList(items));
    }
  }
  await broadcastShortcuts();
  return { ok: true, id: r.id };
}

// Lo que la ventana pide sobre los accesos. Devuelve false si el mensaje no va de esto.
function handlePcShortcuts(ws, msg) {
  const reqId = msg.reqId;
  const jobs = {
    shortcuts_get: () => sendShortcuts(ws),
    shortcuts_save: async () => {
      const error = await saveShortcuts(msg.items, 'el ordenador');
      send(ws, error ? { type: 'shortcuts_error', reqId, message: error } : { type: 'shortcuts_saved', reqId });
    },
    shortcuts_test: async () => send(ws, { type: 'test_result', reqId, ...(await runShortcut(msg.id)) }),
    pick_path: async () => {
      const chosen = await dialog.pick(msg.kind);
      send(ws, { type: 'picked', reqId, path: chosen || '', busy: chosen === null });
    },
    apps_get: async () => {
      const { entries } = await browser.browse('apps:', 'program');
      send(ws, { type: 'apps', reqId, apps: entries.map(({ name, path: target }) => ({ name, path: target })) });
    },
  };
  // Rutinas: SOLO se crean y editan aquí (la ventana del ordenador). Todo pasa por la validación de lib/rutinas.js
  Object.assign(jobs, {
    rutinas_get: () => send(ws, { type: 'rutinas_full', reqId, list: rutinas.list, templates: rutinas.templates() }),
    rutina_save: async () => {
      const r = await saveRutinaFrom(msg.rutina, msg.addTile);
      send(ws, r.ok ? { type: 'rutina_saved', reqId, id: r.id } : { type: 'rutina_error', reqId, message: r.message });
    },
    rutina_delete: async () => {
      rutinas.deleteRutina(String(msg.id || ''));
      shortcuts.dropRutina(String(msg.id || ''));
      await broadcastShortcuts();
      send(ws, { type: 'rutina_saved', reqId, id: null });
    },
    rutina_test: async () => send(ws, { type: 'rutina_started', reqId, ...(await rutinas.start(String(msg.id || ''), { label: 'la ventana del ordenador', key: 'pc', ws })) }),
    rutina_parar: () => { rutinas.stop('desde la ventana del ordenador'); },
    rutina_respuesta: () => { rutinas.answer(Number(msg.runId), msg.option, 'pc'); },
    // Para el editor: ventanas abiertas, botones de una ventana y su foto (para elegir dónde hacer clic)
    rutina_app_programa: async () => { const r = await rutinas.resolveApp(msg.appid); send(ws, { type: 'rutina_app_programa', reqId, ...r }); },
    rutina_procesos: async () => send(ws, { type: 'rutina_procesos', reqId, list: await rutinas.runningPrograms() }),
    rutina_ventanas: async () => { const r = await rutinas.windowList(); send(ws, { type: 'rutina_ventanas', reqId, list: r.ok ? [...new Set(r.list.map((w) => w.t))].slice(0, 60) : [] }); },
    rutina_botones: async () => { const r = await rutinas.windowButtons(msg.title); send(ws, { type: 'rutina_botones', reqId, ok: !!r.ok, list: r.list || [], error: r.error }); },
    rutina_foto: async () => { const r = await rutinas.windowPhoto(msg.title); send(ws, { type: 'rutina_foto', reqId, ok: !!r.ok, w: r.w, h: r.h, jpeg: r.jpeg, error: r.error }); },
  });
  // Asistente (pestaña «Asistente»): el chat del ordenador y sus ajustes. Las claves llegan aquí y no vuelven a salir.
  const asisResult = (error) => send(ws, { type: 'asis_result', reqId, request: msg.type, ok: !error, message: error || '' });
  Object.assign(jobs, {
    asis_info: async () => send(ws, { type: 'asis_info', reqId, ...(await asistente.info()) }),
    asis_ask: () => askAssistant(ws, msg, PC_WHO, true),
    asis_save: async () => send(ws, { type: 'asis_saved', reqId, propId: String(msg.propId || ''), ...(await asistente.saveProposal(msg.propId, PC_WHO)) }),
    asis_no: () => asistente.dropProposal(msg.propId, PC_WHO),
    asis_reset: () => asistente.reset('pc', String(msg.convId || '')),
    asis_test_prop: async () => send(ws, { type: 'asis_tested', reqId, propId: String(msg.propId || ''), ...(await asistente.testProposal(msg.propId, PC_WHO)) }),
    asis_hist_list: () => send(ws, { type: 'asis_hist', reqId, list: asistente.histList('pc') }),
    asis_hist_open: () => send(ws, { type: 'asis_hist_conv', reqId, ...(asistente.histOpen('pc', String(msg.convId || '')) || { convId: null, view: [] }) }),
    asis_hist_clear: () => { asistente.histClear('pc'); send(ws, { type: 'asis_hist', reqId, list: [] }); },
    // «Pendiente de aprobar»: rutinas pedidas desde un móvil (se ven en la pestaña «Accesos»)
    asis_pend_get: async () => send(ws, { type: 'asis_pendientes', reqId, list: await asistente.pendingView() }),
    asis_pend_ok: async () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...(await asistente.approvePending(String(msg.pid || ''))) }),
    asis_pend_no: () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...asistente.rejectPending(String(msg.pid || '')) }),
    asis_pend_test: async () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...(await asistente.testPending(String(msg.pid || ''))) }),
    asis_settings_get: async () => send(ws, { type: 'asis_settings', reqId, ...(await asistente.settingsView()) }),
    asis_provider: () => asisResult(asistente.setProvider(msg.id === null ? null : String(msg.id || ''))),
    asis_key: async () => asisResult(await asistente.setGeminiKey(msg.key)),
    asis_key_remove: () => { asistente.removeGeminiKey(); asisResult(null); },
    asis_test: async () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...(await asistente.test(String(msg.id || ''))) }),
    asis_pull: async () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...(await asistente.pullModel()) }),
    asis_open_ollama: () => send(ws, { type: 'asis_result', reqId, request: msg.type, ...asistente.openOllama() }),
    asis_limits: () => { asistente.setLimits({ perMin: msg.perMin, maxChars: msg.maxChars }); asisResult(null); },
    asis_gpu: () => { asistente.setNoGpu(msg.off === true); asisResult(null); },
  });
  // Cuenta de Supabase (pestaña «Cuenta»): la contraseña solo pasa por aquí, no se guarda
  Object.assign(jobs, {
    cloud_login: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.signIn(msg.email, msg.password, false)) }),
    cloud_signup: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.signIn(msg.email, msg.password, true)) }),
    cloud_logout: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.signOut()) }),
    cloud_logout_all: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.signOutAll()) }),
    cloud_toggle: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.setEnabled(msg.on === true)) }),
    cloud_forgot: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.forgot(msg.email)) }),
    cloud_reset: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.reset(msg.email, msg.code, msg.password)) }),
    cloud_password: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.changePassword(msg.current, msg.password)) }),
    cloud_delete: async () => send(ws, { type: 'cloud_result', reqId, ...(await cloud.deleteAccount()) }),
  });
  if (!Object.hasOwn(jobs, msg.type)) return false;
  Promise.resolve().then(jobs[msg.type]).catch((err) => {
    console.error('  ! Error:', err && err.message);
    send(ws, { type: 'pc_error', reqId, request: msg.type, message: 'No se ha podido. Inténtalo otra vez.' });
  });
  return true;
}

// El código solo se crea al pulsar "Vincular móvil". Sigue valiendo aunque se cierre la ventana
// (el enlace puede estar en el móvil mientras se instala la app), hasta que caduca, se usa o se anula.
pcWss.on('connection', (ws) => {
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (handlePcShortcuts(ws, msg)) return;
    if (msg.type === 'new_code') freshCode();
    else if (msg.type === 'cancel_code') { pairing.cancelCode(); lastPaired = null; }
    else if (msg.type === 'dismiss_change') addressChanged = false;
    else if (msg.type === 'screen_cut') { input.stopAll('cortado desde la ventana del ordenador', 'Se ha cortado desde el ordenador.'); screenShare.cutAll(); }
    else if (msg.type === 'control_cut') input.stopAll('cortado desde la ventana del ordenador', 'Se ha cortado desde el ordenador.');
    else if (msg.type === 'control_allow') input.setAllow(msg.on === true);
    else if (msg.type === 'control_device' && pairing.find(String(msg.id))) input.setDevice(String(msg.id), msg.on === true);
    // Desde fuera de casa: interruptor, PIN (llega aquí desde la propia ventana del ordenador, nunca del móvil)
    else if (msg.type === 'control_remote') { const error = input.setRemote(msg.on === true); send(ws, { type: 'control_result', reqId: msg.reqId, ok: !error, message: error || '' }); }
    else if (msg.type === 'control_pin_local') input.setPinLocal(msg.on === true);
    else if (msg.type === 'control_unlock') input.unlock(String(msg.id));
    else if (msg.type === 'control_pin') {
      input.setPin(msg.pin === null ? null : String(msg.pin || '')).then((error) => {
        send(ws, { type: 'control_result', reqId: msg.reqId, ok: !error, message: error || '' });
        pushPc();
      });
      return;
    }
    else if (msg.type === 'input_test_ask' && process.env.PANEL_INPUT_TEST) { // solo pruebas: dónde está el puntero / qué píxel
      if (msg.line === 'stats') send(ws, { type: 'input_test_answer', reqId: msg.reqId, r: { ...input.stats, stale: staleInputs } });
      else if (msg.line === 'fakelocal') { input.testTell('fakelocal'); send(ws, { type: 'input_test_answer', reqId: msg.reqId, r: true }); }
      else if (/^(pos|map \d \d(\.\d+)? \d(\.\d+)?)$/.test(String(msg.line))) input.testAsk(msg.line).then((r) => send(ws, { type: 'input_test_answer', reqId: msg.reqId, r }));
      return;
    }
    else if (msg.type === 'screen_allow') screenShare.setAllowLocal(msg.on === true);
    else if (msg.type === 'screen_allow_remote') { screenShare.setAllowRemote(msg.on === true); if (msg.on !== true) input.remoteViewOff(); }
    else if (msg.type === 'unlink') {
      const far = remoteClients.get(String(msg.id));
      if (far) { send(far, { type: 'auth_fail', reason: 'unpaired' }); dropRemote(far.deviceId); }
      input.forgetDevice(String(msg.id)); // pierde el permiso de controlar (y si controlaba, se acaba ya)
      pairing.remove(String(msg.id));
      for (const c of wss.clients) {
        if (c.deviceId === msg.id) {
          screenShare.remove(c, 'desvinculado');
          send(c, { type: 'auth_fail', reason: 'unpaired' });
          c.authed = false;
          c.mediaSub = false;
          c.close(4002, 'desvinculado');
        }
      }
      updateMediaActive();
      console.log('  ○ Móvil desvinculado desde el ordenador');
    }
    pushPc();
  });
  pushPc();
  sendShortcuts(ws);
  send(ws, cloud.getStatus());
  send(ws, rutinas.state());
  asistente.pendingView().then((list) => send(ws, { type: 'asis_pendientes', list })).catch(() => {});
});
cloud.on('change', () => { const st = cloud.getStatus(); for (const c of pcWss.clients) send(c, st); });
// Rutinas: avisos y preguntas a quien la lanzó; el estado («en marcha, paso 3 de 6») a todos
shortcuts.setRutinas({ exists: rutinas.exists, steps: (id) => (rutinas.get(id) || { steps: [] }).steps.length });
rutinas.attach({
  toOrigin: (origin, obj) => { if (origin && origin.ws) send(origin.ws, obj); },
  toPhones: (obj) => { for (const c of phones().filter((x) => x.authed)) send(c, obj); },
  hasPhones: () => phones().some((x) => x.authed && x.readyState === 1),
  broadcast: (obj) => { for (const c of [...phones().filter((x) => x.authed), ...pcWss.clients]) send(c, obj); },
});
rutinas.on('list', () => {
  for (const c of phones().filter((x) => x.authed)) send(c, { type: 'rutinas', list: rutinas.summary() });
  for (const c of pcWss.clients) send(c, { type: 'rutinas_full', list: rutinas.list, templates: rutinas.templates() });
});

// Asistente: guarda accesos por el mismo camino que el móvil y la ventana; avisa de los cambios de ajustes
asistente.attach({
  saveShortcuts,
  saveRutina: saveRutinaFrom,
  // «Probar» una propuesta sin guardarla: solo desde la ventana del ordenador (sus preguntas salen en el aviso de arriba)
  startDraft: (r) => rutinas.startDraft(r, { label: 'la ventana del ordenador (prueba del asistente)', key: 'pc', ws: null }),
});
asistente.on('pending', async () => {
  const list = await asistente.pendingView();
  for (const c of pcWss.clients) send(c, { type: 'asis_pendientes', list });
});
asistente.on('settings', async () => {
  const view = await asistente.settingsView();
  for (const c of pcWss.clients) send(c, { type: 'asis_settings', ...view });
  const info = await asistente.info();
  for (const c of phones().filter((x) => x.authed)) send(c, { type: 'asis_info', ...info });
});
asistente.on('pull', (pulling) => { for (const c of pcWss.clients) send(c, { type: 'asis_pull', pulling }); });

// Quién está viendo la pantalla: se dice en la ventana y en el icono de la bandeja
screenShare.on('change', (names) => { pushPc(); tray.setWatching(names); });
// Controlar: solo mientras se mira. Si ese móvil deja de mirar (sale, bloquea, se corta, desvincula), se acaba.
screenShare.on('removed', (ws, why) => input.stop(ws, why ? `ha dejado de ver la pantalla: ${why}` : 'ha dejado de ver la pantalla'));
input.attach({ screenOf: (ws) => screenShare.screenOf(ws), nudge: (ws) => screenShare.nudge(ws), send, remoteView: () => screenShare.allowRemote });
input.on('change', (name) => { pushPc(); tray.setControlling(name); });
// Ctrl+Alt+Fin en el ordenador: fuera el control y la vista de todos
input.on('cut-all', () => { input.stopAll('Ctrl+Alt+Fin en el ordenador', 'Se ha cortado desde el ordenador.'); screenShare.cutAll(); });

// ¿Ha cambiado la dirección (otra WiFi, router reiniciado...)?
async function checkAddress() {
  const now = await network.currentIp();
  if (now === ip) return;
  ip = now;
  if (pairing.noteIp(now) && pairing.devices.length) {
    addressChanged = true;
    console.log(`  ! La dirección de este ordenador ha cambiado: ${now}`);
  }
  pushPc();
}

function openWindow() {
  const url = `http://localhost:${PORT}/pc/`;
  if (process.env.NO_WINDOW) return;
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean)
    .map((dir) => path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find((p) => fs.existsSync(p));
  const [cmd, args] = edge
    ? [edge, [`--app=${url}`, '--window-size=1040,880']]
    : ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

async function start() {
  await checkAddress();
  setInterval(checkAddress, 5000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log('\n==============================================');
    console.log(`  PANEL MÓVIL ${VERSION} — servidor en marcha`);
    console.log('==============================================');
    console.log(`\n  Dirección en la red:  ${ip ? `http://${ip}:${PORT}` : 'sin red (conéctate a una WiFi)'}`);
    console.log(`\n  Se abre una ventana con el código QR.`);
    console.log(`  Si no aparece, abre en este ordenador:  http://localhost:${PORT}/pc/`);
    console.log('\n  Para pararlo: icono de la bandeja (junto al reloj) > Salir, o Ctrl + C\n');
    if (!BACKGROUND) openWindow();
    tray.start({ open: openWindow, quit: () => cloud.shutdown().finally(() => process.exit(0)), cut: () => { input.stopAll('cortado desde la bandeja', 'Se ha cortado desde el ordenador.'); screenShare.cutAll(); } }, { hello: PACKAGED && !BACKGROUND });
    // Conexión desde fuera de casa: si está apagada o no hay sesión, no se conecta a nada
    cloud.start({ computerId: pairing.computerId, version: VERSION })
      .catch((err) => console.error('  ! Aviso de la conexión remota:', err && err.message));
  });
}

server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log('\n  El panel ya estaba en marcha: abro su ventana.\n');
  if (!BACKGROUND) openWindow();
  setTimeout(() => process.exit(0), 500);
});
// "ws" repite el error del servidor: ya se atiende arriba
wss.on('error', () => {});

system.init()
  .then(() => shortcuts.seedIfNeeded())
  .catch((e) => console.error('Aviso al preparar el sistema:', e.message))
  .finally(start);

process.on('exit', () => media.shutdown());
