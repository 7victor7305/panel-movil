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
    // "Atrás" solo tiene sentido si se ha llegado desde el panel
    $('pcBack').hidden = !P.currentId;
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
        : here && P.connected ? 'Conectado ahora' : 'Toca para conectar';
      text.append(name, sub);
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

  // ---------- Enlaces propios (panelmovil://pair?...) al abrir la app ----------
  const App = P.native && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (App) {
    let last = null;
    const openLink = (url) => {
      if (!url || url === last || !/^panelmovil:/i.test(url)) return;
      last = url;
      stopScanner();
      leaveScreen();
      P.pairFromUrl(url).catch((err) => notify(err.message));
    };
    App.addListener('appUrlOpen', (e) => openLink(e && e.url));
    window.addEventListener('DOMContentLoaded', () => {
      App.getLaunchUrl().then((r) => openLink(r && r.url)).catch(() => {});
    });
  }
})();
