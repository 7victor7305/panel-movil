// Música: lo que suena en el portátil + controles y volumen. Se actualiza sola.
(() => {
  const P = window.Panel;
  const I = window.PanelIcons;
  const $ = (id) => document.getElementById(id);

  const el = {
    title: $('mTitle'), artist: $('mArtist'), app: $('mApp'),
    cover: $('mCover'), coverEmpty: $('mCoverEmpty'), bg: $('mBg'),
    prog: $('mProg'), bar: $('mBar'), fill: $('mFill'), pos: $('mPos'), dur: $('mDur'),
    prev: $('mPrev'), play: $('mPlay'), next: $('mNext'),
    appLabel: $('mAppLabel'),
  };

  let st = null;            // último estado que mandó el portátil
  let stAt = 0;             // cuándo llegó (para que la barra avance sola entre avisos)
  let cover = null;         // { key, src }
  let tick = null;

  // Dos barras de volumen con el mismo comportamiento:
  //  - sys: volumen general del portátil
  //  - app: volumen propio de la app que suena (el de su fila en el mezclador de Windows)
  // "hold": mientras la mueves se ignoran los avisos del portátil para que no salte.
  const sliders = {
    sys: { box: $('mVolBox'), mute: $('mMute'), range: $('mVol'), pct: $('mPct'), hold: 0, timer: null, pending: null,
           volMsg: 'media_volume', muteMsg: 'media_mute', volKey: 'vol', muteKey: 'muted', mutedLabel: 'Quitar el silencio', muteLabel: 'Silenciar el portátil' },
    app: { box: $('mAppBox'), mute: $('mAppMute'), range: $('mAppVol'), pct: $('mAppPct'), hold: 0, timer: null, pending: null,
           volMsg: 'media_appvolume', muteMsg: 'media_appmute', volKey: 'appVol', muteKey: 'appMuted', mutedLabel: 'Quitar el silencio de la app', muteLabel: 'Silenciar la app' },
  };

  el.prev.innerHTML = I.svg('prev', 34);
  el.next.innerHTML = I.svg('next', 34);
  el.coverEmpty.innerHTML = I.svg('music', 72);

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
  };
  const nowPos = () => {
    if (!st || !st.has) return 0;
    const p = st.pos + (st.playing ? (Date.now() - stAt) / 1000 : 0);
    return st.dur > 0 ? Math.min(p, st.dur) : p;
  };

  // ---------- Entrar y salir de la pantalla ----------
  function subscribe() { P.send({ type: 'media_sub' }); }
  function unsubscribe() { P.send({ type: 'media_unsub' }); }

  $('openMusic').addEventListener('click', () => {
    P.show('music');
    P.openLayer(() => { unsubscribe(); stopTick(); P.show('panel'); });
    subscribe();
    startTick();
    render();
  });
  $('mBack').addEventListener('click', () => P.closeLayer());

  function startTick() { stopTick(); tick = setInterval(drawProgress, 250); }
  function stopTick() { clearInterval(tick); tick = null; }

  // Tras reconectar el servidor no se acuerda de ti: se vuelve a pedir
  P.on('ready', () => { if (P.screen === 'music') subscribe(); });
  P.on('reset', () => { stopTick(); st = null; cover = null; });
  document.addEventListener('visibilitychange', () => {
    if (P.screen !== 'music') return;
    if (document.visibilityState === 'hidden') { unsubscribe(); stopTick(); }
    else { subscribe(); startTick(); }
  });

  // ---------- Avisos del portátil ----------
  P.on('media', (m) => { st = m; stAt = Date.now(); render(); });
  P.on('media_cover', (c) => { cover = { key: c.key, src: `data:${c.mime};base64,${c.data}` }; render(); });

  // ---------- Dibujo ----------
  function render() {
    const has = !!(st && st.has);
    el.title.textContent = !st ? 'Buscando lo que suena…' : has ? (st.title || 'Sin título') : 'No suena nada';
    el.artist.textContent = !st ? '' : has ? (st.artist || st.album || '') : 'Pon música en Spotify, YouTube u otro reproductor y aparecerá aquí.';
    el.app.hidden = !(has && st.app);
    if (has && st.app) el.app.textContent = st.app;

    const showCover = has && cover && cover.key === st.key;
    el.cover.hidden = !showCover;
    el.coverEmpty.hidden = !!showCover;
    if (showCover) { if (el.cover.src !== cover.src) el.cover.src = cover.src; }
    el.bg.style.backgroundImage = showCover ? `url("${cover.src}")` : '';
    el.bg.classList.toggle('on', !!showCover);

    el.prev.disabled = !(has && st.canPrev);
    el.next.disabled = !(has && st.canNext);
    el.play.disabled = !(has && (st.canPlay || st.canPause));
    const playing = has && st.playing;
    el.play.innerHTML = I.svg(playing ? 'pause' : 'play', 44);
    el.play.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');

    el.prog.hidden = !(has && st.dur > 0);
    el.bar.classList.toggle('seekable', has && st.canSeek);
    el.dur.textContent = has ? fmt(st.dur) : '0:00';
    drawProgress();

    // Volumen del portátil (aunque no suene nada) y de la app que suena (si Windows la tiene en el mezclador)
    if (has && st.app) el.appLabel.textContent = st.app;
    renderSlider(sliders.sys);
    renderSlider(sliders.app);
  }

  function renderSlider(s) {
    const v = st ? st[s.volKey] : null;
    const ok = typeof v === 'number';
    s.box.hidden = !ok;
    if (!ok) return;
    const muted = !!st[s.muteKey];
    s.mute.innerHTML = I.svg(muted || v === 0 ? 'volumeoff' : 'volume', 30);
    s.mute.setAttribute('aria-pressed', String(muted));
    s.mute.setAttribute('aria-label', muted ? s.mutedLabel : s.muteLabel);
    s.range.classList.toggle('muted', muted);
    if (Date.now() > s.hold) setSliderUi(s, Math.round(v * 100));
  }

  function drawProgress() {
    if (!st || !st.has || !(st.dur > 0)) return;
    const p = nowPos();
    const pct = (p / st.dur) * 100;
    el.fill.style.width = pct + '%';
    el.pos.textContent = fmt(p);
    el.bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  function setSliderUi(s, n) {
    s.range.value = n;
    s.range.style.setProperty('--v', n + '%');
    s.pct.textContent = n;
  }

  // ---------- Controles ----------
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(10); };

  el.play.addEventListener('click', () => {
    if (!P.send({ type: 'media_cmd', cmd: 'playpause' })) return;
    buzz();
    if (st && st.has) { // se refleja al instante; el portátil lo confirma enseguida
      st.pos = nowPos(); stAt = Date.now(); st.playing = !st.playing; render();
    }
  });
  el.prev.addEventListener('click', () => { if (P.send({ type: 'media_cmd', cmd: 'prev' })) buzz(); });
  el.next.addEventListener('click', () => { if (P.send({ type: 'media_cmd', cmd: 'next' })) buzz(); });

  // Tocar la barra de progreso para ir a otro punto de la canción
  el.bar.addEventListener('click', (e) => {
    if (!st || !st.has || !st.canSeek || !(st.dur > 0)) return;
    const r = el.bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const pos = ratio * st.dur;
    if (P.send({ type: 'media_seek', pos })) { st.pos = pos; stAt = Date.now(); drawProgress(); buzz(); }
  });

  // Volumen: se envía mientras arrastras, sin saturar al portátil
  function bindSlider(s) {
    const send = (level) => {
      s.pending = level;
      if (s.timer) return;
      s.timer = setTimeout(() => { s.timer = null; P.send({ type: s.volMsg, level: s.pending }); }, 70);
    };
    s.range.addEventListener('input', () => {
      const n = Number(s.range.value);
      s.hold = Date.now() + 1500;
      setSliderUi(s, n);
      send(n / 100);
      if (st && st[s.muteKey]) { // mover el volumen quita el silencio
        st[s.muteKey] = false;
        P.send({ type: s.muteMsg, muted: false });
        render();
      }
    });
    s.range.addEventListener('change', () => {
      s.hold = Date.now() + 1500;
      clearTimeout(s.timer); s.timer = null;
      P.send({ type: s.volMsg, level: Number(s.range.value) / 100 });
    });
    s.mute.addEventListener('click', () => {
      const next = !(st && st[s.muteKey]);
      if (!P.send({ type: s.muteMsg, muted: next })) return;
      buzz();
      if (st) { st[s.muteKey] = next; render(); }
    });
  }
  bindSlider(sliders.sys);
  bindSlider(sliders.app);
})();
