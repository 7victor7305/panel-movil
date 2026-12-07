// Página del enlace "Vincular móvil": http://<ordenador>:3000/vincular#id=<ordenador>&c=<código>
// - En Android intenta abrir la app (enlace "intent:"); si no está instalada, Chrome vuelve aquí
//   con ?sin=app y se enseña cómo descargarla desde el propio ordenador.
// - En cualquier móvil se puede usar también desde el navegador, como siempre.
(() => {
  const $ = (id) => document.getElementById(id);
  const q = new URLSearchParams(location.hash.slice(1));
  const id = q.get('id'), code = q.get('c');
  if (!/^[0-9a-f]{16}$/.test(id || '') || !/^[0-9a-f]{32}$/.test(code || '')) {
    $('vBad').hidden = false;
    return;
  }

  const android = /Android/i.test(navigator.userAgent);
  const noApp = new URLSearchParams(location.search).get('sin') === 'app';
  const appLink = `panelmovil://pair?a=${encodeURIComponent(location.host)}&id=${id}&c=${code}`;
  const fallback = `${location.origin}/vincular?sin=app${location.hash}`;
  const intent = `intent://pair?a=${encodeURIComponent(location.host)}&id=${id}&c=${code}`
    + `#Intent;scheme=panelmovil;package=es.panelmovil.app;S.browser_fallback_url=${encodeURIComponent(fallback)};end`;

  $('vOpenBtn').href = intent;
  $('vDone').href = intent;
  $('vWebBtn').href = `/#pair=${code}`;
  $('vWeb').hidden = false;

  function showInstall() {
    $('vOpen').hidden = true;
    $('vInstall').hidden = false;
    // ¿Tiene este ordenador la app para repartir?
    fetch('/descargar/PanelMovil.apk', { method: 'HEAD' }).then((r) => {
      if (r.ok) return;
      $('vDownload').hidden = true;
      $('vNoApk').hidden = false;
    }).catch(() => {});
  }

  if (!android) {
    $('vOther').hidden = false;
    $('vWebText').hidden = true;
    $('vWebBtn').className = 'bigbtn';
    return;
  }
  if (noApp) return showInstall();

  $('vOpen').hidden = false;
  $('vNoApp').addEventListener('click', showInstall);
  // Algunos navegadores no entienden "intent:": para ellos, el enlace propio de la app
  if (!/Chrome|SamsungBrowser/i.test(navigator.userAgent)) $('vOpenBtn').href = $('vDone').href = appLink;
  setTimeout(() => { location.href = $('vOpenBtn').href; }, 400);
})();
