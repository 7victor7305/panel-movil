// Rutina en marcha: tarjeta grande abajo (en cualquier pantalla) con el paso que va, sus preguntas con botones
// grandes para el pulgar, sus avisos y «Parar». Las preguntas solo llegan al móvil que la lanzó.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const card = $('rtCard');
  let state = null, question = null, qTimer = null, finTimer = null, msgTimer = null, avisoAt = 0, lingering = false; // lingering: enseñando cómo acabó

  function show(on) {
    card.hidden = !on;
    document.body.classList.toggle('has-rt', on);
  }

  function render() {
    if (state) { clearTimeout(finTimer); lingering = false; }
    if (!state && !question && !lingering) return show(false);
    show(true);
    if (state) {
      $('rtName').textContent = `Rutina «${state.name}»`;
      $('rtStep').textContent = `Paso ${state.step} de ${state.total}: ${state.label}`;
    }
    $('rtStop').hidden = !state;
  }

  P.on('rutina_estado', (m) => {
    state = m.running ? m : null;
    if (!state) { question = null; $('rtQ').hidden = true; }
    render();
  });

  P.on('rutina_pregunta', (m) => {
    question = m;
    $('rtQText').textContent = m.text;
    const opts = $('rtOpts');
    opts.textContent = '';
    m.options.forEach((label, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn' + (k === 0 ? ' btn--main' : '');
      b.textContent = label;
      b.addEventListener('click', () => {
        P.send({ type: 'rutina_respuesta', runId: m.runId, option: k });
        clearQuestion();
      });
      opts.append(b);
    });
    $('rtQ').hidden = false;
    // Cuenta atrás: si nadie contesta, la rutina se cancela sola
    const until = Date.now() + (m.timeout || 120) * 1000;
    clearInterval(qTimer);
    const tick = () => {
      const left = Math.max(0, Math.round((until - Date.now()) / 1000));
      $('rtQTime').textContent = `Si no contestas en ${left} s, se cancela.`;
      if (!left) clearInterval(qTimer);
    };
    tick();
    qTimer = setInterval(tick, 1000);
    if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
    render();
  });
  function clearQuestion() {
    question = null;
    clearInterval(qTimer);
    $('rtQ').hidden = true;
    render();
  }
  P.on('rutina_pregunta_fin', clearQuestion);

  P.on('rutina_aviso', (m) => {
    const el = $('rtMsg');
    el.textContent = m.text;
    el.classList.toggle('is-uac', !!m.uac);
    el.hidden = false;
    $('rtOk').hidden = false;
    if (!m.uac) avisoAt = Date.now();
    clearTimeout(msgTimer);
    if (navigator.vibrate) navigator.vibrate(25);
    render();
  });

  P.on('rutina_fin', (m) => {
    clearQuestion();
    const el = $('rtMsg');
    // Si acaba justo después de un aviso, el aviso se queda a la vista y el final va en la línea de arriba
    if (m.ok && Date.now() - avisoAt < 10000 && !el.hidden) {
      $('rtStep').textContent = m.message;
    } else {
      el.textContent = m.message;
      el.classList.remove('is-uac');
    }
    el.hidden = false;
    $('rtOk').hidden = false;
    lingering = true;
    show(true);
    $('rtStop').hidden = true;
    // Se queda a la vista unos segundos y se va sola (o con «Vale»)
    clearTimeout(finTimer);
    finTimer = setTimeout(() => { lingering = false; if (!state) { $('rtMsg').hidden = true; $('rtOk').hidden = true; show(false); } }, 8000);
  });

  $('rtOk').addEventListener('click', () => {
    $('rtMsg').hidden = true;
    $('rtOk').hidden = true;
    lingering = false;
    if (!state && !question) show(false);
  });
  $('rtStop').addEventListener('click', () => P.send({ type: 'rutina_parar' }));

  // ---------- «Se ha abierto X. ¿Quieres que haga la rutina?» ----------
  const prop = $('rpCard');
  let pending = null;
  P.on('rutina_propuesta', (m) => {
    pending = m;
    $('rpTitle').textContent = `Se ha abierto «${m.program}»`;
    $('rpText').textContent = `¿Quieres que haga la rutina «${m.name}»?`;
    prop.hidden = false;
    if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
  });
  P.on('rutina_propuesta_fin', (m) => { if (pending && pending.propId === m.propId) { pending = null; prop.hidden = true; } });
  const reply = (answer) => {
    if (!pending) return;
    P.send({ type: 'rutina_propuesta_resp', propId: pending.propId, answer });
    pending = null;
    prop.hidden = true;
  };
  $('rpYes').addEventListener('click', () => reply('si'));
  $('rpNo').addEventListener('click', () => reply('no'));
  $('rpToday').addEventListener('click', () => reply('hoy'));

  // Al cambiar de ordenador, lo de la rutina del anterior ya no aplica
  P.on('reset', () => { pending = null; prop.hidden = true; state = null; clearQuestion(); $('rtMsg').hidden = true; $('rtOk').hidden = true; show(false); });
})();
