// Service worker mínimo: guarda la "cáscara" de la app para que abra al instante.
const CACHE = 'panel-1.0.0'; // cambia con cada versión (o cuando cambie un archivo de la lista)
// vendor/supabase.js no va aquí: solo lo usa la app de Android, que no usa este service worker
const SHELL = ['/', '/style.css', '/app.js', '/manifest.webmanifest', '/icon-192.png', '/fonts/archivo.woff2', '/icons.js', '/shortcuts.js', '/music.js', '/computers.js', '/sha256.js', '/vendor/jsQR.js', '/cloud-config.js', '/cloud.js', '/via.js', '/screen.js', '/control.js', '/keyboard.js', '/rutinas.js', '/nfc.js', '/asis-chat.js', '/asistente.js', '/voz-entender.js', '/voz.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
