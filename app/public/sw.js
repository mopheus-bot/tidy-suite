/**
 * Tidy marketing-surface service worker (v1).
 *
 * Strategy: stale-while-revalidate. The browser serves the cached version
 * immediately, then fetches a fresh copy in the background. The next visit
 * gets the new version.
 *
 * Cached at install:
 *   - 5 marketing pages
 *   - 2 favicons (the inline-SVG ones, but the browser caches the page)
 *   - og image
 *   - 2 new mockup images
 *
 * NOT cached: the SaaS app at /app/* (auth-gated, dynamic) or any /api/*
 * endpoint. Those never hit the service worker because they're not same-
 * origin GETs from cached pages.
 *
 * Bypassed: any non-GET request, anything to a different origin, and
 * anything that returns a non-2xx response.
 *
 * Update: shipped via wrangler deploy (the file is in public/). The
 * `sw.js` URL changes if its bytes change (browser compares byte-for-byte),
 * so updates take effect on the next page load after deploy.
 */
const CACHE = 'tidy-marketing-v1';
const PRECACHE = [
  '/',
  '/about',
  '/about.html',
  '/contact',
  '/contact.html',
  '/privacy',
  '/privacy.html',
  '/terms',
  '/terms.html',
  '/imgs/og.png',
  '/imgs/calculator.png',
  '/imgs/invoice.png',
  '/imgs/pdf.png',
  '/imgs/pipeline.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only handle same-origin GETs.
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Bypass the SaaS app and the API.
  if (url.pathname.startsWith('/app/') || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          // Only cache successful basic responses.
          if (res && res.status === 200 && res.type === 'basic') {
            cache.put(req, res.clone()).catch(() => undefined);
          }
          return res;
        })
        .catch(() => cached);
      // Return cached immediately if present, otherwise wait for network.
      return cached || network;
    })
  );
});
