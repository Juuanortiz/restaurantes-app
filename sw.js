// Service worker: permite instalar la app y abrirla sin conexión.
// Estrategia "network first" para los archivos propios: siempre se usa la última versión publicada si hay red.
// Se pide con cache: 'no-cache' para saltarse la caché HTTP del navegador (GitHub Pages la pone a 10 min):
// si no, se podía mezclar un index.html nuevo con un app.js viejo.
importScripts('js/remind-core.js'); // recordatorios de reservas (self.MSRemind)

const CACHE = 'mis-sitios-v11';
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/db.js', 'js/extract.js', 'js/gphotos.js', 'js/cloud.js', 'js/osm.js', 'js/gmaps.js', 'js/wrapped.js', 'js/remind-core.js', 'manifest.webmanifest', 'icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'ms-data').map(k => caches.delete(k)))).then(() => self.clients.claim()));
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

// Recordatorios de reservas con la app cerrada. Solo Chrome/Edge en Android con la app instalada:
// el sistema decide cada cuánto despierta al service worker (como mucho, una vez por hora).
self.addEventListener('periodicsync', e => {
  if (e.tag !== 'ms-reminders') return;
  e.waitUntil(self.MSRemind.check(n => self.registration.showNotification(n.title, {
    body: n.body, tag: n.tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { open: n.placeId },
  })));
});

// Al tocar una notificación: abre la app (o la trae al frente) en la ficha del sitio.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const id = e.notification.data?.open || '';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => new URL(w.url).pathname.startsWith(new URL(self.registration.scope).pathname));
    if (win) {
      await win.focus();
      if (id) win.postMessage({ open: id });
      return;
    }
    await self.clients.openWindow('./' + (id ? '?open=' + encodeURIComponent(id) : '') + '#pendientes');
  })());
});
