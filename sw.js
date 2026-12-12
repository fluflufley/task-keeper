// Network-first service worker: always fetches the latest version when online,
// falls back to the cached copy when offline (so the app opens without signal).
const CACHE = 'task-keeper-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const cacheable = url.origin === self.location.origin || url.hostname === 'www.gstatic.com';
  if (!cacheable) return;
  // Own files: revalidate with the server so a new deploy shows up immediately.
  // gstatic URLs are versioned, so the normal HTTP cache is fine for them.
  const network = url.origin === self.location.origin ? fetch(req, { cache: 'no-cache' }) : fetch(req);
  e.respondWith(
    network
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || Response.error())),
  );
});
