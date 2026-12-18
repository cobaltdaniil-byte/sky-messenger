const STATIC_CACHE = "sky-static-v22";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(["/", "/manifest.webmanifest", "/favicon.svg", "/icon-192.svg", "/icon-512.svg", "/sky-brand-mark.svg", "/chat-bg-light.svg", "/chat-bg-dark.svg", "/sky-send-dove-v17.svg"]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("sky-static-") && key !== STATIC_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/health"
  ) {
    return;
  }

  if (!["document", "script", "style", "image", "font"].includes(request.destination) &&
      url.pathname !== "/manifest.webmanifest") {
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE);
    try {
      const response = await fetch(new Request(request, { cache: "no-cache" }));
      const cacheControl = response.headers.get("Cache-Control") || "";
      if (response.ok && !/no-store/i.test(cacheControl)) {
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      const cached = await cache.match(request);
      if (cached) return cached;
      if (request.mode === "navigate") {
        return await cache.match("/");
      }
      return Response.error();
    }
  })());
});

// SKY branding release: use the selected dove mark and PWA assets. [deploy-vds]


// A page-triggered notification opens the exact chat when the user returns to SKY.
self.addEventListener("notificationclick", (event) => {
  const data = event.notification?.data;
  const conversationId = data && typeof data.conversationId === "string"
    ? data.conversationId : null;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        client.postMessage({ type: "sky-open-conversation", conversationId });
        await client.focus();
        return;
      }
    }
    await self.clients.openWindow("/");
  })());
});
