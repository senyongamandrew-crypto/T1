/*
 * Hax service worker — low-bandwidth, offline-first.
 *
 * This file is what makes the installed app open without a network. It is also
 * why installing is a real convenience and not a cosmetic shortcut: the shell,
 * the manifest and the icons are cached on first load, so a phone that loses
 * signal keeps a working till.
 *
 * Strategy:
 *   navigation     -> network first, fall back to the cached shell, then /offline
 *   static/_next   -> stale-while-revalidate (hashed filenames make this safe)
 *   everything else -> network, no cache
 *
 * Data is NOT cached here: the app owns its data in IndexedDB, which is what
 * survives the app being closed, updated or installed.
 *
 * Every URL is built from BASE, read from the registration scope at runtime, so
 * the same file works at a domain root (`/`) and under a sub-path (`/T1/` on a
 * GitHub Pages project site). Hard-coding `/home` here would cache — and later
 * serve — a page from someone else's site on a shared origin.
 *
 * VERSION is bumped whenever the shell list or the strategy changes; the activate
 * handler then deletes every cache that does not start with it.
 */
const VERSION = "hax-v3";
const SHELL_CACHE = `${VERSION}-shell`;
const STATIC_CACHE = `${VERSION}-static`;

/** `/` at a domain root, `/T1` on a project site — never a trailing slash. */
const BASE = new URL(self.registration.scope).pathname.replace(/\/+$/, "");
const at = (path) => `${BASE}/${path}`;

/** The screens a cashier can reach with no signal. */
const SHELL_ROUTES = ["home", "sell", "stock", "ledgers", "growth", "offline"];
/** What the install sheet needs: the manifest and the icons it points at. */
const SHELL_FILES = ["manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];
const SHELL_URLS = [...SHELL_ROUTES, ...SHELL_FILES].map(at);

const HOME = at("home");
const OFFLINE = at("offline");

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
  // Another app on this origin (a second Pages site, a shared server) is not ours.
  if (BASE && !url.pathname.startsWith(`${BASE}/`)) return;

  // App routes: fresh when there is signal, the cached shell when there is not.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(SHELL_CACHE);
          cache.put(request, fresh.clone());
          return fresh;
        } catch {
          return (
            (await caches.match(request)) ||
            (await caches.match(HOME)) ||
            (await caches.match(OFFLINE)) ||
            new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } })
          );
        }
      })(),
    );
    return;
  }

  // Build assets, icons and the manifest
  if (
    url.pathname.startsWith(at("_next/static")) ||
    url.pathname === at("manifest.webmanifest") ||
    /\.(png|svg|woff2?|css|js)$/.test(url.pathname)
  ) {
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

// A new build can ask the waiting worker to take over after the first reload.
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});
