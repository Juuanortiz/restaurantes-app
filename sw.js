// Service worker: permite instalar la app y abrirla sin conexión.
// Estrategia "network first" para los archivos propios: siempre se usa la última versión publicada si hay red.
// Se pide con cache: 'no-cache' para saltarse la caché HTTP del navegador (GitHub Pages la pone a 10 min):
// si no, se podía mezclar un index.html nuevo con un app.js viejo.
const CACHE = 'mis-sitios-v10';
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/db.js', 'js/extract.js', 'js/gphotos.js', 'js/cloud.js', 'js/osm.js', 'js/gmaps.js', 'js/wrapped.js', 'manifest.webmanifest', 'icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
