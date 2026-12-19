// Móvil: sección «Asistente» (lila). El chat es public/asis-chat.js; las preguntas van al ordenador por la
// conexión de siempre (WiFi o internet, firmadas) y es el ordenador quien llama al proveedor de IA.
(() => {
  const P = window.Panel;
  const $ = (id) => document.getElementById(id);
  const chat = window.AsisChat($('aChat'), { send: (o) => P.send(o), on: (t, fn) => P.on(t, fn) });

  function openAsis() {
    if (P.screen !== 'asistente') {
      P.show('asistente');
      P.openLayer(() => P.show('panel'));
    }
    chat.refresh();
  }
  $('openAsistente').addEventListener('click', openAsis);
  $('aBack').addEventListener('click', () => P.closeLayer());
  // Tras reconectar, se vuelve a preguntar si está listo
  P.on('ready', () => { if (P.screen === 'asistente') chat.refresh(); });

  // Lo dicho por voz que no es una orden directa (public/voz.js): se abre el chat y va como si se hubiera escrito
  P.voiceAsk = (text) => {
    openAsis();
    return chat.ask(text);
  };
})();
