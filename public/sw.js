// Fetch pages and manifests network-first with an offline fallback; cache other assets first.
// Vite fills both values after writing the complete production build.
const CACHE = 'cloudcover-__BUILD_VERSION__';
const ASSETS = /* PRECACHE */ [];
const bundled = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    if (!ASSETS.length) throw new Error('Missing precache list');
    const requests = ASSETS.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' }));
    await cache.addAll(requests);
    await self.skipWaiting();
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('cloudcover-') && key !== CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('.webmanifest')) {
      try {
        const controller = new AbortController();
        let timeout;
        const response = await Promise.race([
          fetch(request, { signal: controller.signal }),
          new Promise((_, reject) => {
            timeout = setTimeout(() => {
              reject(new Error('Network request timed out'));
              controller.abort();
            }, 3000);
          }),
        ]).finally(() => clearTimeout(timeout));
        if (!response.ok) throw new Error(`Network request failed: ${response.status}`);
        try {
          await cache.put(request, response.clone());
        } catch {
          // A full or unavailable cache must not break an online request.
        }
        return response;
      } catch (error) {
        const cached = await cache.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await cache.match(url.pathname.endsWith('board.html') ? './board.html' : './index.html');
          if (fallback) return fallback;
        }
        throw error;
      }
    }
    // Module, font and stylesheet requests may send Origin even though
    // cache.addAll did not. Hosts serving Vary: Origin would miss offline.
    // Only the exact static URLs in this build have one fixed representation.
    const cached = await cache.match(request, { ignoreVary: bundled.has(request.url) });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      try {
        await cache.put(request, response.clone());
      } catch {
        // A full or unavailable cache must not break an online request.
      }
    }
    return response;
  })());
});
