const CACHE_NAME = 'ata-pwa-v0.22.1';
// Mantenha o ?v= igual ao do index.html (Cloudflare guarda .js/.css por URL)
const ASSET_VERSION = '0.22.1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  `/css/styles.css?v=${ASSET_VERSION}`,
  `/js/jarvis-orb.js?v=${ASSET_VERSION}`,
  `/js/agenda.js?v=${ASSET_VERSION}`,
  `/js/telemetry.js?v=${ASSET_VERSION}`,
  `/js/app.js?v=${ASSET_VERSION}`,
  '/manifest.webmanifest',
  '/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) {
    return;
  }
  // Sempre revalida com o servidor (no-cache); o cache local só é usado offline
  const fresh = new Request(event.request.url, { cache: 'no-cache', credentials: 'same-origin' });
  event.respondWith(
    fetch(fresh)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => (
        cached || (event.request.mode === 'navigate' ? caches.match('/index.html') : undefined)
      )))
  );
});
