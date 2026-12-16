const CACHE = 'trotters-shell-v6';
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

  // Range requests (an <audio>/<video> seeking or streaming a clip) and any audio/media file go straight
  // to the network and are NEVER written to Cache Storage. cache.put() rejects on a 206 Partial Content
  // response with net::ERR_CACHE_OPERATION_NOT_SUPPORTED (logged as "Failed to load resource"), which
  // can also leave a pooled <audio> player stuck in its error state so the sound is dropped on every
  // later tap. A media request's Range header is not always visible in the fetch event, so we guard three
  // ways: the request destination (audio/video), a Range header, and the media file extension.
  const isMedia = /\.(mp3|m4a|wav|ogg|aac|mp4|webm)$/i.test(url.pathname);
  if (request.destination === 'audio' || request.destination === 'video' || request.headers.has('range') || isMedia) {
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Only ever store a full, same-origin GET 200 - never a 206 partial. Best effort: a response
        // that cannot be cached (storage blocked / tracking prevention) must never break the request.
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
          return caches.match(request).then((hit) => hit || caches.match('/index.html'));
        } catch (err) {
          return fetch(request);
        }
      })
  );
});
