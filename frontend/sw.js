const CACHE_NAME = "chrono-glass-v6";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/css/app.css",
  "/js/app.js",
  "/js/holidays.js",
  "/js/calendar-tools.js",
  "/manifest.json",
  "/favicon.ico",
  "/icons/chrono-192.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => /^chrono-glass-v\d+$/.test(k) && k !== CACHE_NAME)
        .map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin ||
      (!STATIC_ASSETS.includes(url.pathname) && url.pathname !== "/js/xlsx.js")) return;
  // Keep one cache entry across notification links such as /?date=YYYY-MM-DD.
  const key = url.pathname;
  const response = fetch(event.request);
  event.waitUntil(response.then(res => {
    if (!res.ok || res.redirected || res.type !== "basic") return;
    const copy = res.clone();
    return caches.open(CACHE_NAME).then(cache => cache.put(key, copy));
  }).catch(() => {}));
  event.respondWith(response.catch(async () => {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(key)) || Response.error();
  }));
});

async function applyPushBadge(badge) {
  if (!badge || !navigator.setAppBadge || badge.owner == null) return;
  const cache = await caches.open("chrono-badge-device");
  const owner = await cache.match("/__chrono-badge-owner");
  if (!owner || await owner.text() !== String(badge.owner)) return;
  const today = new Date();
  const date = [today.getFullYear(), today.getMonth()+1, today.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
  const count = badge.counts?.[date];
  if (!Number.isInteger(count) || count < 0) return;
  if (count) await navigator.setAppBadge(count);
  else await navigator.clearAppBadge();
}

self.addEventListener("push", (event) => {
  let payload = { title: "行历 · 工作计划提醒", body: "您有一项日程即将开始", date: "" };
  try {
    if (event.data) {
      payload = Object.assign(payload, event.data.json());
    }
  } catch (e) {
    if (event.data) payload.body = event.data.text();
  }
  const targetUrl = payload.date ? `/?date=${encodeURIComponent(payload.date)}` : "/";
  event.waitUntil(Promise.all([
    applyPushBadge(payload.badge).catch(() => {}),
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/chrono-192.png",
      badge: "/icons/chrono-192.png",
      tag: payload.id || "chrono-reminder",
      renotify: true,
      data: { url: targetUrl }
    })
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.postMessage({ type: "JUMP_DATE", url: targetUrl });
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
