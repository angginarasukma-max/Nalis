const CACHE_NAME = "nalis-app-shell-v2";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./logo.svg",
  "./manifest.webmanifest",
];
const SHELL_PATHS = new Set(
  APP_SHELL.map((asset) => new URL(asset, self.registration.scope).pathname),
);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("nalis-app-shell-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const requestUrl = new URL(request.url);
  if (request.method !== "GET" || requestUrl.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const appUrl = new URL("./index.html", self.registration.scope);
        const cached = await caches.match(appUrl.href);
        if (!cached) throw new Error("NaLis app shell is not available offline.");
        return cached;
      }),
    );
    return;
  }

  if (!SHELL_PATHS.has(requestUrl.pathname)) return;
  event.respondWith(fetch(request, { cache: "no-cache" }).then(async (response) => {
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  }).catch(async (error) => {
    const cached = await caches.match(request);
    if (cached) return cached;
    throw error;
  }));
});
