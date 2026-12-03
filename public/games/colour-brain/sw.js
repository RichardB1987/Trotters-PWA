/* Colour Brain service worker. Scope is this folder only, so it never touches other games.
   Network-first with a cache fallback (same style as the main sw.js). All paths are relative, so it
   works under a GitHub Pages subpath. Bump CACHE whenever a Colour Brain file changes. */
const CACHE = 'colour-brain-v1';
const ASSETS = [
  './', './colour-brain.html', './hand.html', './cards.json', './cb-theme.css', './cb-common.js',
  './cb-art.js', './qr.js', './manifest.json', './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(ASSETS.map((a) => cache.add(a).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('colour-brain-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Only a full, same-origin 200 is ever stored (never a 206 partial).
        if (response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match('./colour-brain.html')))
  );
});
