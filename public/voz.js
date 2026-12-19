// Hablarle a la app: micro del panel y de «Asistente» (y, más adelante, el widget). Solo en la app de Android.
// - El micro SOLO se enciende al tocarlo y se apaga solo: 1,5 s de silencio tras hablar o 10 s como mucho.
//   Nunca escucha en segundo plano: al irse la app a segundo plano se corta.
// - El reconocimiento lo hace el móvil (@capgo/capacitor-speech-recognition, preferiblemente sin internet).
//   El audio no sale del móvil ni se guarda: al ordenador solo va la ORDEN ya entendida, por la conexión de
//   siempre (WiFi comprobada con la clave del emparejamiento, o internet cifrado y firmado).
// - Camino rápido sin IA (public/voz-entender.js): rutinas, accesos y música. Lo demás, al asistente.
// - Nada se ejecuta sin verlo: cuenta atrás de 3 s con «Cancelar» (se puede quitar) y, para las rutinas
//   delicadas, el «¿Seguro?» con botón de siempre (ese no se puede quitar).
// - Lo dicho no se guarda en ningún sitio (salvo en el historial del asistente si va por él).
(() => {
  const P = window.Panel;
  const V = window.VozEntender;
  const $ = (id) => document.getElementById(id);
  const MAX_MS = window.PANEL_VOZ_MAX_MS || 10 * 1000;
  const SILENCE_MS = window.PANEL_VOZ_SILENCE_MS || 1500;
  const COUNT_S = 3;
  const WAIT_PC_MS = window.PANEL_VOZ_WAIT_MS || 8 * 1000;
  const FAKE = !!window.PANEL_VOZ_FAKE; // pruebas: reconocedor y voz falsos (se les pasa el texto)
  const plugin = (name) => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name];
  const SR = () => plugin('SpeechRecognition');
  const TTS = () => plugin('TextToSpeech');
  const AVAILABLE = FAKE || (P.native && !!SR());

  const MIC = (s) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>`;
  const GEAR = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

  // ---------- Ajustes (solo en este móvil) ----------
  const DEF = { nombre: 'Panel', lang: 'es-ES', tts: false, countdown: true };
  let cfg = { ...DEF };
  try { cfg = { ...DEF, ...(JSON.parse(localStorage.getItem('voz')) || {}) }; } catch { /* de serie */ }
  const LANGS = [['es-ES', 'Español (España)'], ['es-MX', 'Español (México)'], ['es-US', 'Español (Estados Unidos)'], ['es-AR', 'Español (Argentina)']];
  function saveCfg() { try { localStorage.setItem('voz', JSON.stringify(cfg)); } catch { /* nada */ } }
  const flag = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) === '1'; localStorage.setItem(k, v ? '1' : '0'); } catch { /* nada */ } return false; };

  // ---------- La hoja de la voz ----------
  const sheet = document.createElement('div');
  sheet.className = 'sheet vz';
  sheet.id = 'vozSheet';
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="sheet__back"></div>
    <div class="sheet__panel vz__panel" role="dialog" aria-modal="true" aria-labelledby="vzTitle">
      <div class="vz__head"><h2 id="vzTitle">Te escucho</h2><button type="button" class="vz__gear" id="vzGear" aria-label="Ajustes de voz">${GEAR}</button></div>
      <div class="vz__orb" id="vzOrb" aria-hidden="true"><span class="vz__wave"></span><span class="vz__wave"></span><span class="vz__mic">${MIC(46)}</span><span class="vz__count" id="vzCount"></span></div>
      <p class="vz__said" id="vzSaid" aria-live="polite"></p>
      <p class="vz__text" id="vzText" aria-live="polite"></p>
      <div class="vz__steps" id="vzSteps" hidden></div>
      <div class="vz__opts" id="vzOpts"></div>
      <div class="vz__cfg" id="vzCfg" hidden>
        <label class="field"><span class="field__label">Nombre del asistente</span><input type="text" id="vzName" maxlength="20" autocomplete="off"></label>
        <label class="field"><span class="field__label">Idioma en el que hablas</span><select id="vzLang" class="vz__select">${LANGS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
        <label class="vz__check"><input type="checkbox" id="vzTts"><span><b>Responder en voz alta</b><small>Lee respuestas cortas con la voz en español del móvil. Se calla si tocas la pantalla.</small></span></label>
        <label class="vz__check"><input type="checkbox" id="vzCountdown"><span><b>Cuenta atrás de 3 segundos</b><small>Antes de lanzar algo, por si te ha entendido mal. Las rutinas delicadas piden confirmación siempre.</small></span></label>
        <p class="vz__note">El micro solo se enciende cuando lo tocas. Lo que dices no se guarda: al ordenador solo llega la orden escrita.</p>
      </div>
      <div class="vz__acts" id="vzActs"></div>
    </div>`;
  document.body.append(sheet);
  const el = { title: $('vzTitle'), orb: $('vzOrb'), count: $('vzCount'), said: $('vzSaid'), text: $('vzText'), opts: $('vzOpts'), acts: $('vzActs'), cfg: $('vzCfg'), steps: $('vzSteps') };

  let mode = 'closed'; // closed | perm | denied | cloud | listen | think | count | done | cfg
  let session = 0; // cada vez que se abre: así lo que llega tarde de una vez anterior no se mezcla
  function btn(label, cls, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (cls || '');
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }
  function paint(m, { title, said, text, acts = [], opts = [], steps } = {}) {
    mode = m;
    sheet.dataset.mode = m;
    el.title.textContent = title || '';
    el.said.textContent = said || '';
    el.said.hidden = !said;
    el.text.textContent = text || '';
    el.text.hidden = !text;
    el.opts.textContent = '';
    opts.forEach((b) => el.opts.append(b));
    el.acts.textContent = '';
    acts.forEach((b) => el.acts.append(b));
    el.cfg.hidden = m !== 'cfg';
    el.steps.hidden = !steps;
    el.steps.innerHTML = steps || '';
    el.orb.hidden = m === 'cfg' || m === 'perm' || m === 'denied' || m === 'cloud';
    el.count.textContent = '';
  }
  const closeBtn = (label = 'Cerrar') => btn(label, '', () => P.closeLayer());
  const againBtn = () => btn('Hablar otra vez', 'btn--main vz__again', () => listen(session));

  function open() {
    if (!AVAILABLE) return;
    stopTalking();
    if (!sheet.hidden) { if (mode === 'listen') return stopListening(); return listen(session); } // tocar el micro otra vez
    sheet.hidden = false;
    document.body.classList.add('vz-open');
    P.openLayer(close);
    start(++session);
  }
  function close() {
    session++;
    clearInterval(countTimer);
    countTimer = null;
    if (mode === 'listen') abortListening();
    sheet.hidden = true;
    document.body.classList.remove('vz-open');
    mode = 'closed';
  }
  sheet.querySelector('.sheet__back').addEventListener('click', () => P.closeLayer());

  // ---------- Permiso del micrófono y aviso de «sin internet» ----------
  async function permState() {
    if (FAKE) return window.PANEL_VOZ_FAKE.perm || 'granted';
    try { const r = await SR().checkPermissions(); return r.speechRecognition; } catch { return 'denied'; }
  }
  async function start(s) {
    const st = await permState();
    if (s !== session) return;
    if (st === 'granted') return checkOffline(s);
    // Ya lo negó una vez: no se vuelve a pedir en cada toque, se explica cómo darlo
    if (flag('vozDenied')) return showDenied(s);
    paint('perm', {
      title: 'Permiso para el micrófono',
      text: 'Panel Móvil usa el micrófono solo mientras tocas el micro, para entender lo que dices. El audio no sale del móvil.',
      acts: [btn('Permitir', 'btn--main', async () => {
        let r;
        try { r = FAKE ? { speechRecognition: window.PANEL_VOZ_FAKE.answer || 'granted' } : await SR().requestPermissions(); } catch { r = { speechRecognition: 'denied' }; }
        if (s !== session) return;
        if (r.speechRecognition === 'granted') { flag('vozDenied', false); return checkOffline(s); }
        flag('vozDenied', true);
        showDenied(s);
      }), closeBtn('Ahora no')],
    });
  }
  function showDenied(s) {
    paint('denied', {
      title: 'Falta el permiso del micrófono',
      text: 'Para hablarle a la app, dale permiso en los ajustes del móvil:',
      steps: '<ol class="vz__ol"><li>Abre <b>Ajustes</b> del móvil.</li><li><b>Aplicaciones</b> › <b>Gestión de aplicaciones</b> › <b>Panel Móvil</b>.</li><li><b>Permisos</b> › <b>Micrófono</b> › <b>Permitir solo mientras se usa la app</b>.</li></ol>',
      acts: [btn('Ya lo he dado', 'btn--main', async () => {
        if ((await permState()) === 'granted') { flag('vozDenied', false); return checkOffline(s); }
        el.text.textContent = 'Todavía no tiene permiso. Sigue los pasos y vuelve a tocar «Ya lo he dado».';
      }), closeBtn()],
    });
  }

  let offlineOk = null; // ¿tiene el español sin internet? (se mira una vez por arranque)
  async function hasOffline() {
    if (offlineOk !== null) return offlineOk;
    if (FAKE) return (offlineOk = window.PANEL_VOZ_FAKE.offline !== false);
    try { offlineOk = !!(await SR().isOnDeviceRecognitionAvailable({ language: cfg.lang })).available; } catch { offlineOk = false; }
    return offlineOk;
  }
  async function checkOffline(s) {
    const off = await hasOffline();
    if (s !== session) return;
    if (off || flag('vozCloudOk')) return listen(s);
    cloudNote(s);
  }
  function cloudNote(s) { // una vez: sin el paquete de voz, Google procesa el audio en internet
    paint('cloud', {
      title: 'Tu voz iría a internet',
      text: 'Este móvil aún no tiene descargado el español para entender la voz sin internet. Funciona igual, pero Google procesará el audio en su nube. Si lo descargas, todo se queda en el móvil.',
      acts: [btn('Entendido, seguir', 'btn--main', () => { flag('vozCloudOk', true); listen(s); }), btn('Cómo descargarlo', '', () => {
        el.steps.hidden = false;
        el.steps.innerHTML = '<ol class="vz__ol"><li>Abre <b>Ajustes</b> del móvil › <b>Google</b> (o <b>Ajustes adicionales</b> › <b>Teclado y método de entrada</b>).</li><li><b>Idiomas y voz</b> (o «Dictado por voz de Google») › <b>Reconocimiento sin conexión</b>.</li><li>Descarga <b>Español (España)</b> y vuelve aquí.</li></ol>';
        offlineOk = null; // al volver se mira otra vez
      })],
    });
  }

  // ---------- Escuchar ----------
  let rec = null; // { said, timers, handles, done }
  function listen(s) {
    if (s !== session) return;
    clearInterval(countTimer);
    countTimer = null;
    stopTalking();
    paint('listen', { title: 'Te escucho', text: `Di, por ejemplo: «${cfg.nombre}, inicia la rutina…»`, acts: [btn('Parar', 'btn--stop', () => stopListening())] });
    el.said.hidden = false;
    el.said.classList.add('is-live');
    const mine = rec = { said: '', s, done: false, handles: [], max: setTimeout(() => stopListening(), MAX_MS), quiet: null };
    const onText = (t) => {
      if (rec !== mine || mine.done) return;
      t = String(t || '').trim();
      if (!t || t === mine.said) return;
      mine.said = t;
      el.said.textContent = t;
      el.text.textContent = '';
      clearTimeout(mine.quiet);
      mine.quiet = setTimeout(() => stopListening(), SILENCE_MS); // ya ha hablado: 1,5 s callado = ha terminado
    };
    const onEnd = () => finishListening(mine);
    if (FAKE) {
      window.PANEL_VOZ_FAKE.listening = true;
      window.PANEL_VOZ_FAKE.onText = onText;
      window.PANEL_VOZ_FAKE.onEnd = onEnd;
      return;
    }
    const sr = SR();
    Promise.all([
      sr.addListener('partialResults', (e) => onText(e.accumulatedText || (e.matches && e.matches[0]) || '')),
      sr.addListener('listeningState', (e) => { if ((e.state || e.status) === 'stopped') onEnd(); }),
      sr.addListener('error', (e) => { mine.error = e && e.code; onEnd(); }),
    ]).then((hs) => { mine.handles = hs; if (mine.done) hs.forEach((h) => h.remove()); }).catch(() => {});
    const opts = { language: cfg.lang, partialResults: true, popup: false, maxResults: 3 };
    sr.start({ ...opts, useOnDeviceRecognition: !!offlineOk }).catch((err) => {
      if (rec !== mine) return;
      // El español sin internet no estaba de verdad (p. ej. solo «disponible para descargar"): sin él, avisado ya
      if (offlineOk) { offlineOk = false; if (!flag('vozCloudOk')) { mine.done = true; cleanup(mine); return cloudNote(s); } return sr.start(opts).catch(() => failMic(mine)); }
      failMic(mine, err);
    });
  }
  function failMic(mine) {
    if (rec !== mine) return;
    mine.done = true;
    cleanup(mine);
    paint('done', { title: 'No puedo escuchar', text: 'El micrófono o el reconocimiento de voz del móvil no responden. Comprueba que tienes la app «Google» y vuelve a probar.', acts: [againBtn(), closeBtn()] });
  }
  function cleanup(mine) {
    clearTimeout(mine.max);
    clearTimeout(mine.quiet);
    mine.handles.forEach((h) => { try { h.remove(); } catch { /* nada */ } });
    mine.handles = [];
    el.said.classList.remove('is-live');
    if (FAKE) { window.PANEL_VOZ_FAKE.listening = false; window.PANEL_VOZ_FAKE.onText = null; window.PANEL_VOZ_FAKE.onEnd = null; }
    if (rec === mine) rec = null;
  }
  function stopListening() {
    const mine = rec;
    if (!mine || mine.done) return;
    if (FAKE) return finishListening(mine);
    SR().stop().catch(() => {});
    setTimeout(() => finishListening(mine), 700); // por si el reconocedor no avisa de que ha parado
  }
  function abortListening() {
    const mine = rec;
    if (!mine) return;
    mine.done = true;
    cleanup(mine);
    if (!FAKE) SR().stop().catch(() => {});
  }
  function finishListening(mine) {
    if (mine.done) return;
    mine.done = true;
    const said = mine.said;
    cleanup(mine);
    if (!FAKE) SR().stop().catch(() => {});
    if (mine.s !== session) return;
    if (!said) return paint('done', { title: 'No te he oído', text: 'Toca «Hablar otra vez» y habla cerca del móvil.', acts: [againBtn(), closeBtn()] });
    handle(said, mine.s);
  }
  // Al irse la app a segundo plano (o bloquear el móvil), el micro se apaga ya
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { if (mode === 'listen') abortListening(); stopTalking(); if (mode === 'listen') P.closeLayer(); } });

  // ---------- Entender y hacer ----------
  let lists = { rutinas: null, accesos: null };
  P.on('rutinas', (m) => { lists.rutinas = m.list || []; });
  P.on('shortcuts', (m) => { lists.accesos = (m.items || []).filter((it) => it.type !== 'rutina'); });
  P.on('reset', () => { lists = { rutinas: null, accesos: null }; });
  P.on('ready', () => { lists = { rutinas: null, accesos: null }; });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(test, ms) { const end = Date.now() + ms; while (!test() && Date.now() < end) await sleep(100); return test(); }
  function pcName() { const c = P.computers.find((x) => x.id === P.currentId); return c ? c.name : 'tu ordenador'; }

  // Antes de nada, el ordenador tiene que estar al otro lado (y no se guarda la orden para luego)
  async function reachPc(s) {
    if (!P.currentId) { notFound(s, 'Este móvil no está emparejado con ningún ordenador.'); return false; }
    if (!P.connected) {
      el.text.textContent = `Buscando «${pcName()}»…`;
      if (P.link === 'off') P.reconnect();
      if (!(await waitFor(() => P.connected || s !== session, WAIT_PC_MS)) || s !== session) { if (s === session) notFound(s); return false; }
    } else if (!(await P.checkAlive()) || s !== session) {
      if (s !== session) return false;
      if (!(await waitFor(() => P.connected || s !== session, WAIT_PC_MS)) || s !== session) { if (s === session) notFound(s); return false; }
    }
    return true;
  }
  function notFound(s, why) {
    const text = why || `No encuentro «${pcName()}». ¿Está encendido y con Panel Móvil abierto? No se ha hecho nada.`;
    paint('done', { title: 'No encuentro tu ordenador', said: el.said.textContent, text, acts: [againBtn(), closeBtn()] });
    talk(why || 'No encuentro tu ordenador. ¿Está encendido?');
  }

  async function handle(said, s) {
    paint('think', { title: 'Has dicho', said, text: 'Un momento…' });
    if (!(await reachPc(s))) return;
    // Los nombres de las rutinas y los accesos, recién pedidos
    if (!lists.rutinas) P.send({ type: 'rutinas_get' });
    if (!lists.accesos) P.send({ type: 'shortcuts_get' });
    await waitFor(() => (lists.rutinas && lists.accesos) || s !== session, 3000);
    if (s !== session) return;
    const r = V.entender(said, { nombre: cfg.nombre, rutinas: lists.rutinas || [], accesos: lists.accesos || [] });
    if (r.kind === 'vacio') { paint('done', { title: 'Has dicho', said, text: '¿Qué quieres que haga? Toca «Hablar otra vez».', acts: [againBtn(), closeBtn()] }); return talk('¿Qué quieres que haga?'); }
    if (r.kind === 'prohibido') { paint('done', { title: 'Eso no se puede por voz', said, text: r.message, acts: [closeBtn('Vale')] }); return talk(r.message); }
    if (r.kind === 'musica') return music(r, said, s);
    if (r.kind === 'lanzar') return launch(r.target, said, s);
    if (r.kind === 'elegir') return choose(r, said, s);
    return toAssistant(r.text, said, s);
  }

  function choose(r, said, s) {
    const names = r.options.map((t) => `«${t.name}»`);
    const question = r.quiza ? `¿Te refieres a ${names[0]}?` : `¿Cuál? ${names.slice(0, -1).join(', ')} o ${names[names.length - 1]}`;
    paint('done', {
      title: 'Has dicho', said, text: question,
      opts: r.options.map((t) => btn(r.quiza ? `Sí, ${t.name}` : t.name, 'btn--main vz__opt', () => launch(t, said, s))),
      acts: [btn(r.quiza ? 'No' : 'Ninguna', '', () => P.closeLayer()), againBtn()],
    });
    talk(r.quiza ? `¿Te refieres a ${r.options[0].name}?` : `¿${r.options.map((t) => t.name).join(' o ')}?`);
  }

  let countTimer = null;
  function launch(t, said, s) {
    if (s !== session) return;
    const what = t.kind === 'rutina' ? `la rutina «${t.name}»` : `«${t.name}»`;
    // Rutina delicada: sin cuenta atrás; el ordenador pregunta «¿Seguro?» y se contesta con el botón de abajo
    if (t.peligrosa) {
      paint('think', { title: 'Has dicho', said, text: `«${t.name}» es una rutina delicada: confírmala con el botón.` });
      talk(`${t.name} es una rutina delicada. Confírmala con el botón.`);
      return fire(t, said, s);
    }
    if (!cfg.countdown) { paint('think', { title: 'Has dicho', said, text: `Lanzando ${what}…` }); talk(`Lanzando ${t.name}`); return fire(t, said, s); }
    let left = COUNT_S;
    paint('count', { title: 'Has dicho', said, text: `Lanzando ${what}…`, acts: [btn('Cancelar', 'btn--stop vz__cancel', () => { clearInterval(countTimer); countTimer = null; paint('done', { title: 'Cancelado', said, text: 'No se ha hecho nada.', acts: [againBtn(), closeBtn()] }); talk('Cancelado'); })] });
    el.count.textContent = String(left);
    el.orb.classList.remove('is-counting'); void el.orb.offsetWidth; el.orb.classList.add('is-counting');
    talk(`Lanzando ${t.name}`);
    clearInterval(countTimer);
    countTimer = setInterval(() => {
      if (s !== session) { clearInterval(countTimer); countTimer = null; return; }
      left--;
      el.count.textContent = left > 0 ? String(left) : '';
      if (left <= 0) { clearInterval(countTimer); countTimer = null; el.orb.classList.remove('is-counting'); fire(t, said, s); }
    }, 1000);
  }

  let waiting = null; // { id, s, t, timer }
  async function fire(t, said, s) {
    if (!(await reachPc(s))) return;
    if (!P.send({ type: 'voz_run', kind: t.kind, id: t.id })) return notFound(s);
    paint('think', { title: 'Has dicho', said, text: `Enviado a «${pcName()}»…` });
    waiting = { id: t.id, s, t, said, timer: setTimeout(() => { if (waiting && waiting.s === s) { waiting = null; paint('done', { title: 'Sin respuesta', said, text: `«${pcName()}» no ha contestado. Puede que no se haya hecho: míralo en el ordenador.`, acts: [closeBtn()] }); } }, 10 * 1000) };
  }
  P.on('run_result', (m) => {
    if (!m.voz || !waiting || m.id !== waiting.id) return;
    const w = waiting;
    waiting = null;
    clearTimeout(w.timer);
    if (w.s !== session) return;
    if (!m.ok) { paint('done', { title: 'No se ha podido', said: w.said, text: m.message || 'No se ha podido hacer.', acts: [closeBtn()] }); return talk(m.message || 'No se ha podido.'); }
    if (w.t.peligrosa) return; // se cierra al llegar el «¿Seguro?» (rutina_pregunta)
    paint('done', { title: 'Hecho', said: w.said, text: w.t.kind === 'rutina' ? `✓ Rutina «${w.t.name}» en marcha.` : `✓ «${w.t.name}» abierto en «${pcName()}».`, acts: [closeBtn('Vale')] });
    setTimeout(() => { if (w.s === session && mode === 'done') P.closeLayer(); }, 1500); // la tarjeta de la rutina se ve abajo
  });
  // Las preguntas de la rutina (también el «¿Seguro?» de las delicadas) salen en la tarjeta de abajo, como siempre
  P.on('rutina_pregunta', (m) => {
    if (!sheet.hidden && (mode === 'think' || mode === 'done')) P.closeLayer();
    talk(`${m.text} ${m.options && m.options.length ? 'Opciones: ' + m.options.join(', ') + '.' : ''}`);
  });

  function music(r, said, s) {
    paint('think', { title: 'Has dicho', said, text: `${r.say}…` });
    if (!P.send({ type: 'voz_musica', accion: r.accion, ...(r.nivel !== undefined ? { nivel: r.nivel } : {}) })) return notFound(s);
    const timer = setTimeout(() => { if (s === session && mode === 'think') paint('done', { title: 'Sin respuesta', said, text: 'El ordenador no ha contestado.', acts: [closeBtn()] }); }, 10 * 1000);
    const once = (m) => {
      clearTimeout(timer);
      if (s !== session) return;
      if (m.ok) { paint('done', { title: 'Hecho', said, text: `✓ ${r.say}.`, acts: [closeBtn('Vale')] }); talk(r.say); setTimeout(() => { if (s === session && mode === 'done') P.closeLayer(); }, 1500); }
      else { paint('done', { title: 'No se ha podido', said, text: m.message, acts: [closeBtn()] }); talk(m.message); }
    };
    musicWait = once; // solo cuenta la última orden de música
  }
  let musicWait = null;
  P.on('voz_result', (m) => { const fn = musicWait; musicWait = null; if (fn) fn(m); });

  // Camino 2: el asistente, como si se hubiera escrito en su chat (con sus límites y su «Guardar»)
  let asisInfo = null;
  P.on('asis_info', (m) => { asisInfo = m; });
  P.on('ready', () => { asisInfo = null; });
  async function toAssistant(text, said, s) {
    if (!asisInfo) { P.send({ type: 'asis_info' }); await waitFor(() => asisInfo || s !== session, 3000); }
    if (s !== session) return;
    if (!asisInfo || !asisInfo.ready) {
      const msg = 'Eso no lo entiendo sin el asistente, y el asistente no está configurado en el ordenador. Sin él puedo lanzar rutinas y accesos («inicia la rutina…», «abre…») y manejar la música.';
      paint('done', { title: 'No te he entendido', said, text: msg, acts: [againBtn(), closeBtn()] });
      return talk('No te he entendido. El asistente no está configurado.');
    }
    if (!P.voiceAsk) return;
    P.closeLayer(); // «atrás» llega un instante después: se espera para no cerrar también el chat
    await waitFor(() => mode === 'closed', 1500);
    const reqId = P.voiceAsk(text);
    if (reqId) asking = reqId;
  }
  let asking = null;
  P.on('asis_reply', (m) => {
    if (!asking || m.reqId !== asking) return;
    asking = null;
    if (m.error) return talk(m.error);
    talk(summary(m.texto) + (m.propuesta ? ' Te he preparado una propuesta: revísala y toca Guardar si te gusta.' : ''));
  });
  // Respuestas largas: solo la primera o dos primeras frases, y nunca más de ~220 letras
  function summary(t) {
    const parts = String(t || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]*/g) || [];
    let out = '';
    for (const p of parts) { if ((out + p).length > 220 || out.split(/[.!?]/).length > 2) break; out += p; }
    return (out || String(t || '').slice(0, 200)).trim();
  }

  // ---------- Hablar en voz alta (opcional, apagado de serie) ----------
  let voiceIdx = null; // la voz en español instalada en el móvil que no necesita internet
  async function pickVoice() {
    if (voiceIdx !== null) return voiceIdx;
    try {
      const { voices } = await TTS().getSupportedVoices();
      const want = cfg.lang.toLowerCase(), base = want.slice(0, 2);
      let i = voices.findIndex((v) => v.localService && v.lang && v.lang.toLowerCase().replace('_', '-') === want);
      if (i < 0) i = voices.findIndex((v) => v.localService && v.lang && v.lang.toLowerCase().startsWith(base));
      voiceIdx = i;
    } catch { voiceIdx = -1; }
    return voiceIdx;
  }
  let talking = false;
  async function talk(text) {
    if (!cfg.tts || !text) return;
    text = String(text).replace(/[«»]/g, '').slice(0, 300);
    if (FAKE) { (window.PANEL_VOZ_FAKE.spoken = window.PANEL_VOZ_FAKE.spoken || []).push(text); talking = true; return; }
    const tts = TTS();
    if (!tts) return;
    const v = await pickVoice();
    if (v < 0) return; // sin voz en español instalada en el móvil: no se usa la de internet
    talking = true;
    tts.speak({ text, lang: cfg.lang, rate: 1.0, voice: v, queueStrategy: 0 }).catch(() => {}).finally(() => { talking = false; });
  }
  function stopTalking() {
    if (!talking) return;
    talking = false;
    if (FAKE) { window.PANEL_VOZ_FAKE.stopped = (window.PANEL_VOZ_FAKE.stopped || 0) + 1; return; }
    const tts = TTS();
    if (tts) tts.stop().catch(() => {});
  }
  document.addEventListener('pointerdown', () => stopTalking(), true); // tocar la pantalla lo calla

  // ---------- Ajustes de voz ----------
  function showCfg() {
    if (mode === 'listen') abortListening();
    clearInterval(countTimer);
    paint('cfg', { title: 'Ajustes de voz', acts: [btn('Listo', 'btn--main', () => { readCfg(); listen(session); }), closeBtn()] });
    $('vzName').value = cfg.nombre;
    $('vzLang').value = cfg.lang;
    $('vzTts').checked = cfg.tts;
    $('vzCountdown').checked = cfg.countdown;
  }
  function readCfg() {
    const name = $('vzName').value.replace(/\s+/g, ' ').trim().slice(0, 20);
    const lang = $('vzLang').value;
    if (lang !== cfg.lang) { offlineOk = null; voiceIdx = null; }
    cfg = { nombre: name || DEF.nombre, lang: LANGS.some(([v]) => v === lang) ? lang : DEF.lang, tts: $('vzTts').checked, countdown: $('vzCountdown').checked };
    saveCfg();
    paintMics();
    syncWidget();
  }
  ['vzName', 'vzLang', 'vzTts', 'vzCountdown'].forEach((id) => $(id).addEventListener('change', readCfg));
  $('vzGear').addEventListener('click', showCfg);

  // ---------- Los botones de micro ----------
  // Panel: uno pequeño y discreto junto a «Mis ordenadores». Asistente: uno grande encima de la caja de texto.
  const small = document.createElement('button');
  small.type = 'button';
  small.className = 'vz-mic';
  small.id = 'vozMic';
  small.innerHTML = MIC(22);
  const row = document.querySelector('#screenPanel .top__row');
  if (row) row.append(small);
  const big = document.createElement('div');
  big.className = 'vz-big';
  big.innerHTML = `<button type="button" class="vz-mic vz-mic--big" id="vozMicBig">${MIC(34)}</button><span class="vz-big__t"><b id="vozBigName"></b><small>Toca y habla. Se apaga solo.</small></span>`;
  const asis = $('screenAsistente');
  if (asis) asis.querySelector('.bar').after(big);
  function paintMics() {
    small.setAttribute('aria-label', `Hablar con ${cfg.nombre}`);
    small.title = `Hablar con ${cfg.nombre}`;
    $('vozMicBig').setAttribute('aria-label', `Hablar con ${cfg.nombre}`);
    $('vozBigName').textContent = `Hablar con ${cfg.nombre}`;
  }
  paintMics();
  // En el navegador no hay micro: el de Chrome manda el audio a Google, y eso no se hace a escondidas
  small.hidden = !AVAILABLE;
  big.hidden = !AVAILABLE;
  small.addEventListener('click', open);
  $('vozMicBig').addEventListener('click', open);

  // ---------- Widget «Hablar» y atajo del icono (solo en la app) ----------
  // panelmovil://voz?pc=<id>: va a ese ordenador (o al último usado) y SOLO enciende el micro.
  // Nunca ejecuta nada por sí mismo: lo que se diga pasa por lo mismo que al tocar el micro.
  P.vozFromLink = async (url) => {
    if (!AVAILABLE) return;
    const m = /[?&]pc=([^&#]*)/i.exec(String(url || ''));
    const pc = m && /^[0-9a-f]{16}$/.test(m[1]) ? m[1] : null;
    if (document.hidden) await waitFor(() => !document.hidden, 2000); // viene de segundo plano
    const known = pc && P.computers.find((c) => c.id === pc);
    if (pc && !known && P.toast) P.toast('Ese ordenador ya no está en este móvil: hablo con el último que usaste.', 'bad');
    const target = known ? pc : P.currentId;
    if (target && (P.currentId !== target || ['welcome', 'computers'].includes(P.screen))) P.select(target);
    if (!sheet.hidden) { if (mode !== 'listen') listen(session); return; }
    open();
  };
  // Lo que enseña el widget (solo ids y nombres, nunca claves) y el atajo «Hablar con <nombre>»
  let widgetTimer = null;
  function syncWidget() {
    const w = plugin('PanelWidget');
    if (!w || !P.native) return;
    clearTimeout(widgetTimer);
    widgetTimer = setTimeout(() => {
      w.update({ computers: P.computers.map((c) => ({ id: c.id, name: c.name })), current: P.currentId || '', nombre: cfg.nombre }).catch(() => {});
    }, 300);
  }
  P.on('computers', syncWidget);
  syncWidget();

  P.voz = {
    available: AVAILABLE,
    open,
    get mode() { return mode; },
    get settings() { return { ...cfg }; },
    summary,
  };
})();
