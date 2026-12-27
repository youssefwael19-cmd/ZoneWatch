/**
 * Minimal service worker.
 *
 * Only the app shell is cached so the app opens instantly and shows something
 * offline. API responses are never cached — stale prices or stale zones shown
 * as if they were live would be worse than an honest error.
 */

const CACHE = "zone-watch-shell-v11";
const SHELL = [
  "/",
  "/privacy",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never serve stale market data.
  if (url.pathname.startsWith("/api/")) return;
  if (event.request.method !== "GET") return;

  const isHtml = event.request.mode === "navigate" || url.pathname === "/" || url.pathname.endsWith(".html");
  const request = isHtml ? new Request(event.request, { cache: "no-store" }) : event.request;
  event.respondWith(
    fetch(request)
      .then((response) => {
        const copy = response.clone();
        if (!isHtml) caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => undefined);
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match("/")))
  );
});
