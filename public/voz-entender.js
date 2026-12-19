// Voz, «camino rápido»: entiende sin IA las órdenes más usadas a partir del TEXTO que ya ha escrito el
// reconocedor del móvil (el audio nunca llega aquí). Funciona aunque el asistente esté «Sin configurar».
//   entender(texto, { nombre, rutinas: [{id, name, peligrosa}], accesos: [{id, name}] }) →
//     { kind: 'vacio' }
//     { kind: 'prohibido', message }              — control, pantalla, PIN, ajustes, emparejar, borrar, apagar…
//     { kind: 'musica', accion, nivel?, say }     — pausar | seguir | siguiente | anterior | subir | bajar | volumen
//     { kind: 'lanzar', target: {kind, id, name, peligrosa} }
//     { kind: 'elegir', options: [target…], quiza } — dos o más parecidas (o una dudosa: quiza = true)
//     { kind: 'asistente', text }                  — todo lo demás va al asistente de la Fase 4
// Sin dependencias: lo usan la app (window.VozEntender) y las pruebas en Node (module.exports).
(function (root) {
  'use strict';

  // Minúsculas, sin tildes ni signos (la ñ pasa a n), espacios simples
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/%/g, ' por ciento ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Cómo suena (errores típicos del dictado en español): b/v, c/z/s, qu/k, ll/y, h muda, g/j, letras dobles
  function fold(w) {
    return w.replace(/ch/g, '§').replace(/h/g, '').replace(/§/g, 'ch')
      .replace(/v/g, 'b').replace(/w/g, 'u').replace(/qu/g, 'k').replace(/c([ei])/g, 's$1').replace(/z/g, 's')
      .replace(/c/g, 'k').replace(/ll/g, 'y').replace(/g([ei])/g, 'j$1').replace(/x/g, 'ks')
      .replace(/(.)\1+/g, '$1');
  }
  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m || !n) return m || n;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  const sim = (a, b) => (!a && !b ? 1 : 1 - lev(a, b) / Math.max(a.length, b.length));

  // Palabras que no cuentan al comparar nombres («la rutina de llegar a casa» = «Llegar a casa»)
  const FILLER = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'mi', 'mis', 'tu', 'de', 'del', 'al', 'a', 'que', 'se', 'llama',
    'rutina', 'rutinas', 'acceso', 'accesos', 'boton', 'botones', 'programa', 'juego', 'modo', 'llamada', 'llamado', 'por', 'favor', 'ahora']);
  const words = (s) => norm(s).split(' ').filter(Boolean);
  const keyWords = (s) => words(s).filter((w) => !FILLER.has(w)).map(fold);

  // Lo parecido que es lo dicho a un nombre, de 0 a 1
  function score(said, name) {
    const a = keyWords(said), b = keyWords(name);
    if (!a.length || !b.length) return 0;
    const whole = sim(a.join(''), b.join(''));
    // Palabra a palabra (con tolerancia): cuántas de lo dicho están en el nombre y al revés
    const hit = (w, list) => list.some((x) => x === w || (w.length > 3 && x.length > 3 && sim(w, x) >= 0.75));
    const inName = a.filter((w) => hit(w, b)).length, inSaid = b.filter((w) => hit(w, a)).length;
    let tokens = 0;
    if (inSaid === b.length && inName === a.length) tokens = 0.97; // las mismas palabras (quizá otro orden)
    else if (inName === a.length) tokens = 0.8; // todo lo dicho está en el nombre («valorant» → «Valorant ranked»)
    else if (inSaid === b.length) tokens = 0.75; // el nombre entero está en lo dicho, con algo más
    else tokens = 0.6 * (inName + inSaid) / (a.length + b.length);
    return Math.max(whole, tokens);
  }

  const CLEAR = 0.82, MAYBE = 0.62;
  // Busca entre las candidatas. → { best, options } (options: las que compiten con la mejor)
  function find(said, list) {
    const scored = list.map((t) => ({ t, s: score(said, t.name) })).filter((x) => x.s >= MAYBE).sort((x, y) => y.s - x.s);
    if (!scored.length) return null;
    const top = scored[0];
    // Compiten las que están cerca de la mejor, o las que también encajan de lleno (Valorant / Valorant ranked)
    const rivals = scored.filter((x) => x !== top && (x.s >= 0.78 || top.s - x.s < 0.12));
    if (!rivals.length && top.s >= CLEAR) return { best: top.t };
    if (!rivals.length) return { options: [top.t], quiza: true };
    // Mismo nombre dos veces (un acceso y la rutina que abre): se queda con una
    const seen = new Set();
    const opts = [top, ...rivals].filter((x) => { const k = norm(x.t.name); if (seen.has(k)) return false; seen.add(k); return true; });
    if (opts.length === 1) return top.s >= CLEAR ? { best: top.t } : { options: [top.t], quiza: true };
    return { options: opts.slice(0, 3).map((x) => x.t) };
  }

  // ---------- Saludo y nombre del asistente ----------
  const HELLO = /^(hola|oye|oiga|eh|ey|hey|ok|okey|okay|vale|buenas|buenos dias|buenas tardes|buenas noches|venga|escucha)\b ?/;
  const VERB = /^(inicia|iniciar|iniciame|lanza|lanzar|lanzame|ejecuta|ejecutar|ejecutame|arranca|arrancar|pon|poner|ponme|abre|abrir|abreme|activa|empieza|empezar|comienza|haz|hacer|hazme|para|pausa|sigue|siguiente|anterior|sube|baja|quiero|crea|dime|que|como|cual|cuando|donde|por|puedes|me)$/;
  function stripName(t, name) {
    const n = keyWords(name).join('');
    const looksLikeName = (w) => !!n && sim(fold(w), n) >= 0.6;
    let greeted = false;
    for (let i = 0; i < 2; i++) { // «hola, oye Jarvis…»
      const m = HELLO.exec(t);
      if (!m) break;
      t = t.slice(m[0].length);
      greeted = true;
    }
    const first = t.split(' ')[0] || '';
    // Tras un saludo, la palabra siguiente es el nombre aunque se haya entendido mal («hola charvis»), salvo que ya sea la orden
    if (first && (looksLikeName(first) || (greeted && !VERB.test(first)))) t = t.slice(first.length).trim();
    // «…, Jarvis» al final
    const last = t.split(' ').pop();
    if (last && last !== t && looksLikeName(last)) t = t.slice(0, -last.length).trim();
    return t.replace(/\b(por favor|porfa)\b/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ---------- Lo que nunca se hace por voz ----------
  const NO = [
    [/\bpin\b/, 'El PIN de control no se puede usar ni cambiar por voz.'], // antes que «control» («cambia el pin de control»)
    [/\bcontrol(ar|a|e|o)?\b|\bcontrola(me|lo)?\b|\bmanejar? (el )?(ordenador|pc|raton|teclado)/, 'Controlar el ordenador no se puede por voz. Hazlo desde «Pantalla», tocando «Controlar».'],
    [/\b(ver|mira|mirar|muestra|muestrame|ensename|ensena|abre|abreme|comparte|compartir|pon)\b.*\bpantalla\b(?! completa)/, 'Ver la pantalla del ordenador no se abre por voz. Tócalo en «Pantalla» del panel.'],
    [/\b(cambia|cambiar|modifica|toca|activa|desactiva|enciende|apaga|abre|quita)\b.*\b(ajustes|ajuste|configuracion|opciones)\b/, 'Los ajustes no se cambian por voz. Cámbialos tú en la app o en el ordenador.'],
    [/\b(empareja|emparejar|vincula|vincular|desvincula|desvincular|olvida|olvidar)\b/, 'Emparejar o desvincular no se puede por voz. Hazlo desde «Mis ordenadores».'],
    [/^(borra|borrar|borrame|elimina|eliminar|eliminame|formatea)\b|\b(borra|borrar|elimina|eliminar)\b.*\b(rutina|acceso|boton|historial|archivo|carpeta|todo)\b|^(quita|quitar) (la rutina|el acceso|el boton|los accesos|las rutinas|el historial)/, 'Por voz no se borra nada. Si quieres quitar algo, hazlo tú desde la app o el ordenador.'],
    [/\b(apaga|apagar|reinicia|reiniciar|suspende|suspender|hiberna|bloquea|bloquear)\b.*\b(ordenador|pc|equipo|portatil|windows|sesion)\b|\bcierra (la )?sesion\b/, 'Panel Móvil no apaga, reinicia ni bloquea el ordenador, tampoco por voz.'],
  ];

  // ---------- Música ----------
  const NUM = { cero: 0, diez: 10, quince: 15, veinte: 20, veinticinco: 25, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, mitad: 50, maximo: 100, tope: 100 };
  function music(t) {
    const vol = /\bvolumen\b/.test(t);
    if (vol) {
      const m = /\b(\d{1,3})\b/.exec(t) || new RegExp(`\\b(${Object.keys(NUM).join('|')})\\b`).exec(t);
      if (m) {
        const n = /^\d/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
        if (n > 100) return { kind: 'prohibido', message: 'El volumen va de 0 a 100.' };
        return { kind: 'musica', accion: 'volumen', nivel: n, say: `Volumen al ${n} %` };
      }
      if (/\b(sube|subir|subeme|mas alto|aumenta)\b/.test(t)) return { kind: 'musica', accion: 'subir', say: 'Subo el volumen' };
      if (/\b(baja|bajar|bajame|mas bajo|menos|reduce)\b/.test(t)) return { kind: 'musica', accion: 'bajar', say: 'Bajo el volumen' };
      return null;
    }
    const song = /\b(musica|cancion|canciones|tema|audio|spotify|reproduccion)\b/.test(t);
    if (/^(siguiente|pasa|salta)\b|\b(siguiente|proxima) (cancion|tema)\b|\b(pasa|salta|cambia) (de |la |el )?(cancion|tema)\b/.test(t)) return { kind: 'musica', accion: 'siguiente', say: 'Siguiente canción' };
    if (/^anterior\b|\b(cancion|tema) anterior\b|\bvuelve a la (cancion )?anterior\b/.test(t)) return { kind: 'musica', accion: 'anterior', say: 'Canción anterior' };
    if (/^(pausa|pausar|para|parar|deten|detener|stop|silencio|calla)$/.test(t) || (song && /\b(para|parar|pausa|pausar|deten|detener|quita|calla|silencia|corta)\b/.test(t))) return { kind: 'musica', accion: 'pausar', say: 'Pauso la música' };
    if (/^(play|reanuda|continua|sigue)$/.test(t) || (song && /\b(sigue|seguir|continua|continuar|reanuda|reanudar|pon|ponme|play|dale|reproduce|vuelve)\b/.test(t) && !/\b(de|para) \w/.test(t.replace(/^\S+ (la |el )?(musica|cancion)/, '')))) return { kind: 'musica', accion: 'seguir', say: 'Sigo con la música' };
    return null;
  }

  // ---------- Lanzar ----------
  const RUN = /^(inicia|iniciar|iniciame|lanza|lanzar|lanzame|ejecuta|ejecutar|ejecutame|arranca|arrancar|arrancame|pon|poner|ponme|abre|abrir|abreme|activa|activar|empieza|empezar|comienza|haz|hacer|hazme|carga|cargar|entra en|vamos a|vamos con|quiero jugar a|quiero jugar al|quiero)\b ?/;
  // Preguntas o peticiones para el asistente aunque empiecen como una orden («hazme una rutina…», «pon un botón…»)
  const ASK = /^(que|como|cual|cuales|cuando|donde|por que|quien|cuanto|sabes|puedes|me ayudas|ayudame|explica|dime|crea|crear|creame|hazme una|haz una|hazme un|haz un|ponme un|pon un|anade|anademe|cambia|cambiale|modifica|arregla|arreglame|quitale|quita el paso|necesito|quiero una|quiero un)\b/;

  function entender(text, ctx) {
    ctx = ctx || {};
    const raw = String(text || '').trim();
    let t = stripName(norm(raw), ctx.nombre || 'Panel');
    if (!t) return { kind: 'vacio' };
    for (const [re, message] of NO) if (re.test(t)) return { kind: 'prohibido', message };
    if (ASK.test(t)) return { kind: 'asistente', text: raw };
    const mentionsRutina = /\brutinas?\b/.test(t);
    if (!mentionsRutina) { const m = music(t); if (m) return m; }

    const verb = RUN.exec(t);
    const rest = verb ? t.slice(verb[0].length) : t;
    if (!rest) return { kind: 'asistente', text: raw };
    const rutinas = (ctx.rutinas || []).map((r) => ({ kind: 'rutina', id: r.id, name: r.name, peligrosa: !!r.peligrosa }));
    const accesos = (ctx.accesos || []).map((a) => ({ kind: 'acceso', id: a.id, name: a.name }));
    // «la rutina X» → solo rutinas; «abre X» → primero accesos; lo demás, todo junto
    const opener = verb && /^(abre|abrir|abreme)\b/.test(verb[0]);
    const pools = mentionsRutina ? [rutinas] : opener ? [accesos, rutinas] : [[...rutinas, ...accesos]];
    for (const pool of pools) {
      const r = find(rest, pool);
      if (!r) continue;
      if (r.best) return { kind: 'lanzar', target: r.best };
      return { kind: 'elegir', options: r.options, quiza: !!r.quiza };
    }
    // Sin verbo y sin parecido: es una pregunta o algo para el asistente
    return { kind: 'asistente', text: raw };
  }

  const api = { entender, norm, fold, score, stripName };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VozEntender = api;
})(typeof window !== 'undefined' ? window : globalThis);
