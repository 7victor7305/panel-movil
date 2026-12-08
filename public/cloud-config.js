// Datos del proyecto de Supabase (conexión desde fuera de casa). Los usan el ordenador (server.js) y la app.
// Son públicos a propósito: la "publishable key" solo deja hacer lo que permiten las reglas de
// supabase/setup.sql (cada cuenta solo ve sus ordenadores). La "secret key" NUNCA va aquí.
(function (config) {
  if (typeof module !== 'undefined' && module.exports) module.exports = config;
  else window.PANEL_CLOUD = config;
})({
  url: 'https://vknynodzleanorlemltl.supabase.co',
  publishableKey: 'sb_publishable_vhh4kKE9iZrhDZPFrCrA0g_0t3SSj5u',
});
