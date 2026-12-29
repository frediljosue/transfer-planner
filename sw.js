// Network first, so a new version always wins. The saved copy is only for when there is no connection.
const NAME = "transfer-planner-files";
self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(NAME).then(c => c.addAll(["./", "manifest.webmanifest", "icon-192.png", "icon-512.png"])));
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    try {
      const res = await fetch(r);
      if (res.ok) e.waitUntil(c.put(r, res.clone()));
      return res;
    } catch (err) {
      const hit = await c.match(r, { ignoreSearch: true }) || r.mode === "navigate" && await c.match("./");
      if (hit) return hit;
      throw err;
    }
  })());
});
