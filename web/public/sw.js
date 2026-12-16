/* DevReady Studio — Offline-First PWA Service Worker
 * Precache manifest & cache version are stamped automatically at build time by Vite.
 * API endpoints (/api/*) and cross-origin Figma API calls are NEVER cached here.
 */

const CACHE_VERSION = '__CACHE_VERSION__';
const SHELL_CACHE = `devready-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `devready-runtime-${CACHE_VERSION}`;

const PRECACHE_URLS = /*__PRECACHE_MANIFEST__*/[];

const FALLBACK_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png'
];

function getPrecacheList() {
  if (Array.isArray(PRECACHE_URLS) && PRECACHE_URLS.length > 0) {
    return Array.from(new Set([...FALLBACK_SHELL, ...PRECACHE_URLS]));
  }
  return FALLBACK_SHELL;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          getPrecacheList().map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                (key.startsWith('devready-shell-') || key.startsWith('devready-runtime-')) &&
                key !== SHELL_CACHE &&
                key !== RUNTIME_CACHE
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Strictly ignore non-HTTP(S) schemes (chrome-extension, blob, data)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // NEVER cache cross-origin calls (Figma API, AWS S3, OAuth) — except Google Fonts stylesheets/woff2
  const isSameOrigin = url.origin === self.location.origin;
  const isGoogleFont =
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com';

  if (!isSameOrigin && !isGoogleFont) return;

  // NEVER intercept or cache serverless API routes (/api/*) or sw.js itself
  if (isSameOrigin && (url.pathname.startsWith('/api/') || url.pathname === '/sw.js')) {
    return;
  }

  // Navigation requests (SPA deep links like /, /inspect, /s/:id): Network-first with offline index.html fallback
  if (isSameOrigin && req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cachedIndex =
            (await caches.match('/index.html')) ||
            (await caches.match('/')) ||
            (await caches.match(req));
          if (cachedIndex) return cachedIndex;
          return new Response(
            '<!doctype html><html><body style="background:#1e1e1e;color:#fff;font-family:system-ui;padding:32px"><h1>DevReady Studio is offline</h1><p>Reconnect briefly once to finish caching the application shell.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  // Immutable Vite hashed assets (/assets/*): Cache-first
  if (isSameOrigin && url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Same-origin static files & Google Fonts: Stale-while-revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
