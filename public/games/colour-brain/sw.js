/* Colour Brain service worker. Scope is this folder only, so it never touches other games.
   Network-first with a cache fallback (same style as the main sw.js). All paths are relative, so it
   works under a GitHub Pages subpath. Bump CACHE whenever a Colour Brain file changes. */
const CACHE = 'colour-brain-v4';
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
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Range requests (an <audio>/<video> seeking or streaming a clip) and audio/media files are sent
  // straight to the network with no caching. A 206 Partial Content response cannot be written to Cache
  // Storage - doing so rejects with net::ERR_CACHE_OPERATION_NOT_SUPPORTED and can leave a sound dropped -
  // and a media request's Range header is not always visible here, so the file-extension check is the
  // reliable guard (the same one the root sw.js uses). Extensions keep it working under a subpath.
  const isMedia = /\.(mp3|m4a|wav|ogg|aac|mp4|webm)$/i.test(url.pathname);
  if (request.headers.has('range') || isMedia) {
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Only ever store a full, same-origin GET 200 - never a 206 partial. Best effort: a response
        // that cannot be cached must never break the request.
        if (request.method === 'GET' && response && response.status === 200 && response.type === 'basic') {
          try {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          } catch (err) { /* ignore: a non-cacheable response is fine */ }
        }
        return response;
      })
      .catch(() => {
        // Network failed: fall back to a cached copy if there is one, else the app shell.
        try {
          return caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match('./colour-brain.html'));
        } catch (err) {
          return fetch(request);
        }
      })
  );
});
