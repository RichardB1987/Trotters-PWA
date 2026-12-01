const CACHE = 'trotters-shell-v3';
const ASSETS = ['/', '/index.html', '/style.css', '/client.js', '/manifest.json', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Range requests (an <audio>/<video> seeking or streaming a clip) and audio files
  // are sent straight to the network. A 206 Partial Content response cannot be written
  // to Cache Storage - doing so throws net::ERR_CACHE_OPERATION_NOT_SUPPORTED and can
  // drop a sound mid-round - so we never try to cache them.
  if (request.headers.has('range') || url.pathname.endsWith('.mp3')) {
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Only ever cache a full, same-origin 200 response - never a 206 partial.
        if (response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((hit) => hit || caches.match('/index.html')))
  );
});
