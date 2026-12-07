/*
 * Offline support: lets the app open without connection (e.g. to mark attendance at an
 * event with bad signal). Pages must have been opened once online on this device.
 *
 * - Pages (navigations): network first; offline, the last copy of that page, or of the
 *   attendance screen. The HTML is only the client shell: data comes from the API, which
 *   is a different origin and isn't touched here.
 * - /_next/static: build files with hashed names, cache first.
 * - Other same-origin files (logo, images): served from cache when offline.
 */
const VERSION = "v1";
const PAGES = `pages-${VERSION}`;
const STATIC = `static-${VERSION}`;
const FALLBACK_PAGE = "/asistencia";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([PAGES, STATIC]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

const cacheable = (response) => response && response.ok && response.type === "basic" && !response.redirected;

async function networkFirstPage(request) {
  const url = new URL(request.url);
  const key = url.origin + url.pathname;
  const cache = await caches.open(PAGES);
  try {
    const response = await fetch(request);
    if (cacheable(response)) cache.put(key, response.clone());
    return response;
  } catch (err) {
    const cached = (await cache.match(key)) ?? (await cache.match(url.origin + FALLBACK_PAGE));
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (cacheable(response)) cache.put(request, response.clone());
  return response;
}

async function networkFirstAsset(request) {
  const cache = await caches.open(STATIC);
  try {
    const response = await fetch(request);
    if (cacheable(response)) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;           // API, Supabase: not cached here
  if (url.pathname.startsWith("/api") || url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    if (url.pathname.startsWith("/login")) return;
    event.respondWith(networkFirstPage(request));
  } else if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request));
  } else if (!url.searchParams.has("_rsc") && !request.headers.get("RSC")) {
    // RSC payloads depend on router state headers: when they fail offline, Next falls
    // back to a full navigation, which the page handler above serves from cache
    event.respondWith(networkFirstAsset(request));
  }
});
