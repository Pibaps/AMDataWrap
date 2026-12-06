// Minimal local PWA Service Worker for AMDataWrap.
// Caches ONLY static build assets under /assets/ and NEVER intercepts /api/*, /apis/*, or /ws/*.

const CACHE_NAME = "amdatawrap-static-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache dynamic API, SSE, or WebSocket endpoints
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/apis/") ||
    url.pathname.startsWith("/ws/")
  ) {
    return;
  }

  // Cache-first only for hashed Vite static assets
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const resp = await fetch(req);
        if (resp.ok) {
          cache.put(req, resp.clone());
        }
        return resp;
      })
    );
  }
});
