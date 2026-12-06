/*
 * Hax service worker — low-bandwidth, offline-first.
 *
 * Strategy:
 *   navigation  -> network first, fall back to the cached shell, then /offline
 *   static/_next-> stale-while-revalidate (hashed filenames make this safe)
 *   everything else -> network, no cache
 *
 * Data is NOT cached here: the app owns its data in IndexedDB.
 */
const VERSION = "hax-v1";
const SHELL_CACHE = `${VERSION}-shell`;
const STATIC_CACHE = `${VERSION}-static`;

const SHELL_URLS = ["/home", "/sell", "/stock", "/ledgers", "/growth", "/offline"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Individual failures (e.g. a route that 404s) must not fail the install.
      await Promise.allSettled(SHELL_URLS.map((url) => cache.add(new Request(url, { cache: "reload" }))));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // App routes
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(SHELL_CACHE);
          cache.put(request, fresh.clone());
          return fresh;
        } catch {
          const cached = (await caches.match(request)) || (await caches.match("/home"));
          return cached || caches.match("/offline");
        }
      })(),
    );
    return;
  }

  // Build assets and icons
  if (url.pathname.startsWith("/_next/static") || url.pathname.match(/\.(png|svg|woff2?|css|js)$/)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((res) => {
            if (res.ok) cache.put(request, res.clone());
            return res;
          })
          .catch(() => undefined);
        return cached || (await network) || new Response("", { status: 504 });
      })(),
    );
  }
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});
