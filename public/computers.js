// Pantalla "Mis ordenadores" y lectura del código QR con una foto.
(() => {
  const P = window.Panel;
  const I = window.PanelIcons;
  const $ = (id) => document.getElementById(id);
  const list = $('pcList');
  let renaming = null, armed = null, armTimer = null;

  function open() {
    renaming = armed = null;
    P.show('computers');
    P.openLayer(() => P.show('panel'));
    render();
  }
  $('openComputers').addEventListener('click', open);
  $('troubleList').addEventListener('click', open);
  $('pcBack').addEventListener('click', () => P.closeLayer());
  P.on('computers', () => { if (P.screen === 'computers' && !renaming) render(); });

  function leaveScreen() {
    P.resetLayers();
    renaming = armed = null;
  }

  function button(text, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  function render() {
    list.textContent = '';
    // "Atrás": al panel, o a la bienvenida si aún no hay ningún ordenador vinculado
    $('pcBack').hidden = !P.currentId && !!P.computers.length;
    for (const c of P.computers) {
      const here = c.id === P.currentId;
      const li = document.createElement('li');
      li.className = 'pc-item' + (here ? ' pc-item--here' : '');

      if (renaming === c.id) {
        const form = document.createElement('form');
        form.className = 'pc-item__form';
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 30;
        input.value = c.name;
        input.setAttribute('aria-label', 'Nombre del ordenador');
        const save = button('Guardar', 'btn btn--main', () => {});
        save.type = 'submit';
        form.append(input, save);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          renaming = null;
          P.rename(c.id, input.value);
          render();
        });
        li.append(form);
        list.append(li);
        input.focus();
        input.select();
        continue;
      }

      const main = button('', 'pc-item__main', () => { leaveScreen(); P.select(c.id); });
      const ic = document.createElement('span');
      ic.className = 'pc-item__ic';
      ic.innerHTML = I.svg('monitor', 28);
      const text = document.createElement('span');
      text.className = 'pc-item__text';
      const name = document.createElement('b');
      name.textContent = c.name;
      const sub = document.createElement('small');
      sub.textContent = c.revoked ? 'Desvinculado: escanea otra vez'
        : here && P.remote ? 'Conectado ahora por internet' : here && P.connected ? 'Conectado ahora' : 'Toca para conectar';
      text.append(name, sub);
      const where = CLOUD && !c.revoked ? CLOUD.where(c.id) : null;
      if (where) text.append(reach(where));
      main.append(ic, text);

      const actions = document.createElement('div');
      actions.className = 'pc-item__actions';
      actions.append(
        button('Renombrar', 'pc-item__btn', () => { renaming = c.id; armed = null; render(); }),
        button(armed === c.id ? '¿Seguro? Toca otra vez' : 'Quitar', 'pc-item__btn pc-item__btn--danger' + (armed === c.id ? ' armed' : ''), () => {
          clearTimeout(armTimer);
          if (armed !== c.id) {
            armed = c.id;
            armTimer = setTimeout(() => { armed = null; if (P.screen === 'computers') render(); }, 4000);
            return render();
          }
          armed = null;
          if (here) leaveScreen();
          P.forget(c.id);
          if (here && P.computers.length) P.show('computers');
          if (P.screen === 'computers') render();
        }),
      );
      li.append(main, actions);
      list.append(li);
    }
    renderAccount();
  }

  // ---------- Cuenta y "fuera de casa" (solo en la app de Android) ----------
  const CLOUD = P.cloud && P.cloud.enabled ? P.cloud : null;
  const REACH = { home: 'En casa', online: 'En línea por internet', off: 'Desconectado' };
  function reach(where) {
    const s = document.createElement('span');
    s.className = 'reach reach--' + where;
    s.textContent = REACH[where];
    return s;
  }

  function renderAccount() {
    $('acct').hidden = !CLOUD;
    if (!CLOUD) return;
    const mail = CLOUD.email;
    $('acctOut').hidden = !!mail;
    $('acctIn').hidden = !mail;
    $('acctWho').textContent = mail || '';
    $('acctKicked').hidden = !!mail || !CLOUD.kicked;
    if (!mail) { disarmLogout(); disarmDelete(); disarmAll(); }

    // Ordenadores de la cuenta que este móvil aún no tiene: se ven, pero hay que vincularlos en casa
    const extra = mail ? CLOUD.unpaired() : [];
    $('acctPcs').hidden = !extra.length;
    const ul = $('acctPcList');
    ul.textContent = '';
    for (const r of extra) {
      const li = document.createElement('li');
      li.className = 'pc-item pc-item--cloud';
      const row = document.createElement('div');
      row.className = 'pc-item__main';
      const ic = document.createElement('span');
      ic.className = 'pc-item__ic';
      ic.innerHTML = I.svg('monitor', 28);
      const text = document.createElement('span');
      text.className = 'pc-item__text';
      const name = document.createElement('b');
      name.textContent = r.name || 'Ordenador';
      const sub = document.createElement('small');
      sub.textContent = 'Vincúlalo con el QR estando en casa para poder usarlo desde fuera.';
      text.append(name, sub, reach(r.online ? 'online' : 'off'));
      row.append(ic, text);
      li.append(row);
      // Ordenadores que ya no se usan (otra instalación, uno vendido...): se pueden quitar de la cuenta
      const out = document.createElement('button');
      out.type = 'button';
      out.className = 'acct__link acct__link--danger';
      out.textContent = 'Quitar de la cuenta';
      out.addEventListener('click', async () => {
        if (!out.classList.contains('armed')) {
          out.classList.add('armed');
          out.textContent = '¿Quitarlo? Toca otra vez';
          setTimeout(() => { if (out.isConnected) { out.classList.remove('armed'); out.textContent = 'Quitar de la cuenta'; } }, 4000);
          return;
        }
        out.disabled = true;
        const error = await CLOUD.removeFromAccount(r.id);
        if (error) notify(error);
      });
      li.append(out);
      ul.append(li);
    }
  }

  // En la bienvenida: entrar en la cuenta sin haber vinculado nada (para usarlo hace falta el QR una vez)
  function renderWelcome() {
    $('welcomeAcct').hidden = !CLOUD;
    if (!CLOUD) return;
    const mail = CLOUD.email;
    $('welcomeOut').hidden = !!mail;
    $('welcomeIn').hidden = !mail;
    $('welcomeWho').textContent = mail || '';
  }
  function seeAccount() { // de la bienvenida a Mis ordenadores ("Atrás" vuelve)
    renaming = armed = null;
    P.show('computers');
    P.openLayer(() => { if (!P.computers.length) P.show('welcome'); });
    render();
  }

  if (CLOUD) {
    P.on('cloud', () => {
      if (P.screen === 'computers' && !renaming) render();
      renderWelcome();
    });
    P.on('screen', (which) => { if (which === 'welcome') renderWelcome(); });
    renderWelcome();

    const sheet = $('acctSheet');
    let busy = false, fromWelcome = false, mode = 'login';
    const closeSheet = () => { sheet.hidden = true; ['acctPass', 'acctNew', 'acctCode'].forEach((id) => { $(id).value = ''; }); };
    // Una sola hoja con cuatro usos: entrar, olvidé (1: pedir código; 2: código + nueva) y cambiar contraseña
    const MODES = {
      login: { title: 'Tu cuenta', lead: 'Usa el mismo correo y contraseña que en la pestaña «Cuenta» del ordenador.', go: 'Iniciar sesión' },
      forgot: { title: 'Contraseña nueva', lead: 'Te mandamos un código de 6 cifras por correo para poner una contraseña nueva.', go: 'Enviar código' },
      code: { title: 'Contraseña nueva', lead: 'Mira tu correo (también en «Spam») y escribe el código con tu contraseña nueva.', go: 'Guardar contraseña' },
      password: { title: 'Cambiar contraseña', lead: 'Después, úsala también en el ordenador.', go: 'Guardar' },
    };
    function setMode(m) {
      mode = m;
      $('acctTitle').textContent = MODES[m].title;
      $('acctLead').textContent = MODES[m].lead;
      $('acctLogin').textContent = MODES[m].go;
      $('acctEmailBox').hidden = m === 'password';
      $('acctEmail').readOnly = m === 'code';
      $('acctCodeBox').hidden = m !== 'code';
      $('acctPassBox').hidden = m === 'forgot' || m === 'code';
      $('acctPassLabel').textContent = m === 'password' ? 'Contraseña actual' : 'Contraseña';
      $('acctNewBox').hidden = m !== 'code' && m !== 'password';
      $('acctSignup').hidden = m !== 'login';
      $('acctLogin').parentElement.classList.toggle('acct__actions--one', m !== 'login');
      $('acctForgot').hidden = m !== 'login';
      $('acctCancel').textContent = m === 'forgot' || m === 'code' ? 'Volver' : 'Cancelar';
      $('acctError').textContent = '';
    }
    const openSheet = (m = 'login') => {
      setMode(m);
      sheet.hidden = false;
      P.openLayer(closeSheet);
      (m === 'password' ? $('acctPass') : $('acctEmail')).focus();
    };
    $('acctOpen').addEventListener('click', () => { fromWelcome = false; openSheet(); });
    $('welcomeLogin').addEventListener('click', () => { fromWelcome = true; openSheet(); });
    $('acctPwOpen').addEventListener('click', () => { $('acctOk').textContent = ''; fromWelcome = false; openSheet('password'); });
    $('acctForgot').addEventListener('click', () => { setMode('forgot'); $('acctEmail').focus(); });
    $('welcomeSee').addEventListener('click', seeAccount);
    P.openLogin = () => { // desde la hoja de conexión: Mis ordenadores con la hoja de la cuenta abierta
      renaming = armed = null;
      P.show('computers');
      P.openLayer(() => P.show(P.currentId ? 'panel' : 'welcome'));
      render();
      fromWelcome = false;
      openSheet('login');
    };
    $('acctBack').addEventListener('click', () => P.closeLayer());
    $('acctCancel').addEventListener('click', () => {
      if (mode === 'code') return setMode('forgot');
      if (mode === 'forgot') return setMode('login');
      P.closeLayer();
    });

    async function go(create) {
      if (busy) return;
      busy = true;
      ['acctLogin', 'acctSignup'].forEach((id) => { $(id).disabled = true; });
      $('acctError').textContent = create ? 'Creando la cuenta…' : mode === 'forgot' ? 'Enviando…' : mode === 'login' ? 'Entrando…' : 'Guardando…';
      const error = mode === 'forgot' ? await CLOUD.forgot($('acctEmail').value)
        : mode === 'code' ? await CLOUD.reset($('acctEmail').value, $('acctCode').value, $('acctNew').value)
        : mode === 'password' ? await CLOUD.changePassword($('acctPass').value, $('acctNew').value)
        : await CLOUD.signIn($('acctEmail').value, $('acctPass').value, create);
      busy = false;
      ['acctLogin', 'acctSignup'].forEach((id) => { $(id).disabled = false; });
      $('acctError').textContent = error || '';
      if (error) return;
      if (mode === 'forgot') { setMode('code'); $('acctCode').focus(); return; }
      if (mode === 'password') $('acctOk').textContent = 'Contraseña cambiada. En tus otros dispositivos tendrás que volver a iniciar sesión con ella.';
      if (mode === 'code') $('acctOk').textContent = 'Contraseña cambiada.';
      P.closeLayer();
      if (fromWelcome && P.screen === 'welcome') setTimeout(seeAccount, 50); // tras cerrar la hoja
      else CLOUD.refresh(true);
    }
    $('acctForm').addEventListener('submit', (e) => { e.preventDefault(); go(false); });
    $('acctSignup').addEventListener('click', () => go(true));

    $('acctLogout').addEventListener('click', () => {
      if (!outArmed) {
        outArmed = true;
        $('acctLogout').classList.add('armed');
        $('acctLogout').textContent = '¿Seguro? Toca otra vez';
        outTimer = setTimeout(disarmLogout, 4000);
        return;
      }
      disarmLogout();
      CLOUD.signOut();
    });
  }
  // «Cerrar sesión en todos mis dispositivos»: dos toques
  let allArmed = false, allTimer = null;
  function disarmAll() {
    clearTimeout(allTimer);
    allArmed = false;
    $('acctAll').classList.remove('armed');
    $('acctAll').textContent = 'Cerrar sesión en todos mis dispositivos';
  }
  if (CLOUD) {
    $('acctAll').addEventListener('click', async () => {
      if (!allArmed) {
        allArmed = true;
        $('acctAll').classList.add('armed');
        $('acctAll').textContent = '¿Cerrar en todos? Toca otra vez';
        allTimer = setTimeout(disarmAll, 5000);
        return;
      }
      disarmAll();
      const problem = await CLOUD.signOutAll();
      notify(problem || 'Sesión cerrada en todos tus dispositivos.');
    });
  }

  // «Borrar mi cuenta»: dos toques
  let delArmed = false, delTimer = null;
  function disarmDelete() {
    clearTimeout(delTimer);
    delArmed = false;
    $('acctDelete').classList.remove('armed');
    $('acctDelete').textContent = 'Borrar mi cuenta';
  }
  if (CLOUD) {
    $('acctDelete').addEventListener('click', async () => {
      if (!delArmed) {
        delArmed = true;
        $('acctDelete').classList.add('armed');
        $('acctDelete').textContent = '¿Borrar para siempre? Toca otra vez';
        $('acctOk').textContent = '';
        delTimer = setTimeout(disarmDelete, 5000);
        return;
      }
      disarmDelete();
      $('acctDelete').disabled = true;
      $('acctOk').textContent = 'Borrando…';
      const error = await CLOUD.deleteAccount();
      $('acctDelete').disabled = false;
      $('acctOk').textContent = '';
      notify(error || 'Cuenta borrada. Lo de casa sigue igual.');
    });
  }

  // «Cerrar sesión» pide un segundo toque, como «Quitar»
  let outArmed = false, outTimer = null;
  function disarmLogout() {
    clearTimeout(outTimer);
    outArmed = false;
    $('acctLogout').classList.remove('armed');
    $('acctLogout').textContent = 'Cerrar sesión';
  }

  // ---------- Leer el QR haciendo una foto ----------
  // (la cámara en directo exige https; hacer una foto funciona también en la red de casa)
  const photo = $('photo');
  const message = (text) => { $('welcomeError').textContent = text; $('pcError').textContent = text; };
  let toastTimer;
  function notify(text) { // por si el error llega cuando se está en otra pantalla
    message(text);
    if (P.screen === 'welcome' || P.screen === 'computers') return;
    const t = $('toast');
    t.textContent = text;
    t.className = 'toast toast--bad';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 5500);
  }

  // En la app de Android hay cámara en directo; en el navegador (http) solo se puede hacer una foto
  const LIVE = P.native && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (LIVE) {
    $('welcomeScan').textContent = 'Escanear el código';
    $('welcomeHint').hidden = true;
    $('pcAdd').textContent = 'Añadir: escanear su código QR';
  }

  function takePhoto() {
    photo.value = '';
    photo.click();
  }

  document.querySelectorAll('[data-scan]').forEach((b) => b.addEventListener('click', () => {
    message('');
    if (LIVE) openScanner(); else takePhoto();
  }));

  // ---------- Leer el QR con la cámara en directo ----------
  const scanner = $('qrScanner'), video = $('qrVideo');
  let stream = null, scanTimer = null;

  function stopScanner() {
    clearTimeout(scanTimer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    scanner.hidden = true;
  }

  async function openScanner() {
    $('qrText').textContent = 'Apunta al código QR que se ve en el ordenador';
    scanner.hidden = false;
    P.openLayer(stopScanner);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch {
      stopScanner();
      P.closeLayer();
      message('Sin permiso para la cámara. Puedes darlo en los ajustes del móvil o usar una foto.');
      return;
    }
    if (scanner.hidden) return stopScanner(); // se canceló mientras pedía permiso
    video.srcObject = stream;
    await video.play().catch(() => {});
    scanLoop();
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  function scanLoop() {
    if (!stream) return;
    if (video.videoWidth) {
      const k = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * k);
      canvas.height = Math.round(video.videoHeight * k);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(data.data, data.width, data.height, { inversionAttempts: 'dontInvert' });
      if (found && found.data) {
        if (navigator.vibrate) navigator.vibrate(40);
        stopScanner();
        P.closeLayer();
        leaveScreen();
        P.pairFromUrl(found.data).catch((err) => notify(err.message));
        return;
      }
    }
    scanTimer = setTimeout(scanLoop, 120);
  }

  $('qrClose').addEventListener('click', () => P.closeLayer());
  $('qrPhoto').addEventListener('click', () => { P.closeLayer(); takePhoto(); });

  async function readQr(file) {
    const img = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    for (const side of [1000, 1600, 600]) {
      const k = Math.min(1, side / Math.max(img.width, img.height));
      canvas.width = Math.round(img.width * k);
      canvas.height = Math.round(img.height * k);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(data.data, data.width, data.height);
      if (found) return found.data;
    }
    return null;
  }

  photo.addEventListener('change', async () => {
    const file = photo.files[0];
    if (!file) return;
    message('Leyendo el código…');
    let url = null;
    try { url = await readQr(file); } catch { /* foto ilegible */ }
    if (!url) return message('No veo el código en la foto. Hazla de frente y que salga entero.');
    message('');
    leaveScreen();
    P.pairFromUrl(url).catch((err) => notify(err.message));
  });

  P.on('reset', () => message(''));

  // ---------- Enlaces propios al abrir la app ----------
  //   panelmovil://pair?...         emparejar
  //   panelmovil://ejecutar?id=...  lanzar un acceso o rutina (pegatinas NFC, public/nfc.js)
  //   panelmovil://voz?pc=...       abrir escuchando (widget «Hablar» y atajo del icono, public/voz.js)
  const App = P.native && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (App) {
    let last = null;
    const openLink = (url, launch) => {
      if (!url || !/^panelmovil:/i.test(url)) return;
      // Al abrir la app en frío el enlace llega dos veces (aviso + «con qué se abrió»): el segundo no cuenta.
      // La misma pegatina sí se puede acercar muchas veces; el mismo enlace de vincular, solo una.
      if (launch && url === last) return;
      if (/^panelmovil:\/\/ejecutar/i.test(url)) {
        last = url;
        // Con la app cerrada, el aviso puede llegar antes de que cargue nfc.js: entonces se espera a que cargue
        if (P.runFromLink) return P.runFromLink(url);
        return window.addEventListener('DOMContentLoaded', () => { if (P.runFromLink) P.runFromLink(url); }, { once: true });
      }
      if (/^panelmovil:\/\/voz/i.test(url)) { // el widget se puede tocar muchas veces: como las pegatinas
        last = url;
        if (P.vozFromLink) return P.vozFromLink(url);
        return window.addEventListener('DOMContentLoaded', () => { if (P.vozFromLink) P.vozFromLink(url); }, { once: true });
      }
      if (url === last) return;
      last = url;
      stopScanner();
      leaveScreen();
      P.pairFromUrl(url).catch((err) => notify(err.message));
    };
    App.addListener('appUrlOpen', (e) => openLink(e && e.url));
    window.addEventListener('DOMContentLoaded', () => {
      App.getLaunchUrl().then((r) => openLink(r && r.url, true)).catch(() => {});
    });
  }
})();
