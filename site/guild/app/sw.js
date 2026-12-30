// Offline access is limited to the public shell. Member data stays on the network.
const prefix = "guild-doctor-shell-";
const version = prefix + "v1";
const assets = new Map([
  ["/guild/app/", "text/html"],
  ["/guild/app/manifest.webmanifest", "application/manifest+json"],
  ["/guild/app/app.js", "text/javascript"],
  ["/guild/app/app.css", "text/css"],
  ["/guild/app/mascot.png", "image/png"],
  ["/guild/app/icon-192.png", "image/png"],
  ["/icon-512.png", "image/png"],
  ["/apple-touch-icon.png", "image/png"],
  ["/fonts/ibm-plex-sans.woff2", "font/woff2"],
]);

async function refresh(path) {
  // Make a clean anonymous request even when the client has a session cookie.
  const response = await fetch(path, {
    credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  const { headers } = response;
  const policy = headers.get("cache-control") || "";
  if (response.status === 200 && !response.redirected && (!response.url || response.url === self.location.origin + path) &&
      headers.get("content-type")?.split(";")[0].trim() === assets.get(path) &&
      /\bpublic\b/i.test(policy) && !/private|no-store/i.test(policy) && !headers.has("set-cookie") &&
      !/\*|cookie|authorization/i.test(headers.get("vary") || "")) {
    // A full or unavailable cache must not prevent an online page from loading.
    try { await (await caches.open(version)).put(path, response.clone()); } catch {}
  }
  return response;
}

self.addEventListener("install", event => {
  event.waitUntil(Promise.all(Array.from(assets.keys(), refresh)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== version).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  const { pathname } = new URL(request.url);
  if (request.method !== "GET" || request.url !== self.location.origin + pathname || !assets.has(pathname) ||
      request.headers.has("authorization") || request.headers.has("range")) return;
  event.respondWith(refresh(pathname).catch(async () => {
    const cache = await caches.open(version);
    return (await cache.match(pathname)) || Response.error();
  }));
});
