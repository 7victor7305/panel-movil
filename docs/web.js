// Web de descarga: destaca la descarga que toca según el dispositivo y enseña la última versión.
(() => {
  const ua = navigator.userAgent;
  const android = /Android/i.test(ua);
  const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const windows = !android && /Windows/i.test(ua);
  const mac = !ios && /Macintosh/i.test(ua);

  const win = document.getElementById('dlWindows');
  const and = document.getElementById('dlAndroid');
  const note = document.getElementById('dlNote');
  const say = (text) => { note.textContent = text; note.hidden = false; };

  if (android) {
    and.classList.add('dl__card--pick');
    and.parentNode.prepend(and); // la del móvil, primero
    say('Estás en un móvil Android: descarga la app aquí. El programa de Windows va en el ordenador.');
  } else if (windows) {
    win.classList.add('dl__card--pick');
    say('Estás en Windows: empieza por el programa del ordenador. La app del móvil la descargarás desde él al vincular.');
  } else if (ios) {
    say('En iPhone no hace falta app: instala el programa en tu ordenador Windows y, al vincular, elige «Usar en el navegador».');
  } else if (mac) {
    say('El programa del ordenador es para Windows 10 y 11. Por ahora no hay versión para Mac.');
  }
  document.documentElement.dataset.device = android ? 'android' : windows ? 'windows' : ios ? 'ios' : 'otro';

  // Última versión publicada (si GitHub no responde, se queda el texto por defecto)
  fetch('https://api.github.com/repos/7victor7305/panel-movil/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel || !rel.tag_name) return;
      const when = new Date(rel.published_at).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
      document.getElementById('version').textContent = `Versión ${rel.tag_name.replace(/^v/, '')} · ${when}`;
      const size = (name) => {
        const a = (rel.assets || []).find((x) => x.name === name);
        return a ? ` · ${(a.size / 1048576).toFixed(a.size < 10485760 ? 1 : 0)} MB` : '';
      };
      win.querySelector('small').textContent += size('PanelMovil-Setup.exe');
      and.querySelector('small').textContent += size('PanelMovil.apk');
    })
    .catch(() => {});
})();
