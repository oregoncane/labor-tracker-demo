/* Labor Tracker demo service worker (scope: /labor-tracker-demo/).
 *  - Shows notifications requested by the page (registration.showNotification) and handles taps.
 *  - Network-first caching of same-origin GETs so the demo opens offline after one visit.
 *    Network-first means a fresh deploy is always picked up when online.
 * No server push: the demo's notifications are generated in the browser. */

const CACHE = "labor-demo-v1";
const BASE = new URL("./", self.location).pathname; // "/labor-tracker-demo/"

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;

  event.respondWith(
    (async () => {
      try {
        const res = await fetch(req);
        if (res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined);
        }
        return res;
      } catch (err) {
        const cached = (await caches.match(req)) || (req.mode === "navigate" ? await caches.match(BASE) : undefined);
        if (cached) return cached;
        throw err;
      }
    })(),
  );
});

// Optional: if this demo is ever wired to a real push server, show what it sends.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Labor Tracker", {
      body: data.body || "",
      icon: BASE + "icons/icon-192.png",
      badge: BASE + "icons/badge-96.png",
      tag: data.tag || "labor-alert",
      data: { url: BASE },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || BASE, self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).pathname.startsWith(BASE) && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(target.href);
    })(),
  );
});
