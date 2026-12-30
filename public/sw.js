const CACHE_NAME = 'dramaclip-shell-v61';
const SLOW_NETWORK_MS = 3000;
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

// If anything here fails, the install fails too and the previous version stays in charge
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(APP_SHELL);
      // JS and CSS file names change on every build, so read them from the page just cached
      const html = await (await cache.match('/index.html')).text();
      await cache.addAll([...html.matchAll(/"(\/assets\/[^"]+)"/g)].map((m) => m[1]));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          // The small AI keeps its files in a cache of its own, and those are not to be downloaded again
          .filter((key) => key.startsWith('dramaclip-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept cross-origin requests, API endpoints, Vite dev modules, or large static dictionaries (cached in IndexedDB)
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/data/')
  ) {
    return;
  }

  event.respondWith(respond(request, url));
});

async function respond(request, url) {
  const saved =
    (await caches.match(request)) ||
    (request.mode === 'navigate' ? await caches.match('/index.html') : undefined);
  // Build files carry a content hash in their name, so a saved one is never out of date
  if (saved && url.pathname.startsWith('/assets/')) return saved;

  // Network-first so a new deploy takes effect immediately. The saved copy steps in when the
  // network fails, or when the signal is so weak that no answer comes within a few seconds.
  const fresh = fetch(request).then((response) => {
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  });
  if (!saved) return fresh;
  return Promise.race([
    fresh.catch(() => saved),
    new Promise((resolve) => setTimeout(() => resolve(saved), SLOW_NETWORK_MS)),
  ]);
}
