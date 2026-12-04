const CACHE_NAME = "uartdebug-shell-20261107-chat-sync-v1";
// Generated from local frontend references by stamp_frontend_build.py --generate.
const APP_SHELL_ASSETS = [
  "/",
  "/AVR-Programming.css",
  "/AVR-Programming.js",
  "/avr",
  "/avr-chat-message-tools.js",
  "/avr-hardware-flow.js",
  "/avr-mini-project-archive.js",
  "/avr-mini-projects.js",
  "/avr-project-chat.js",
  "/avr-project-format.js",
  "/avr-reference-state.js",
  "/avr-workspace-layout.js",
  "/avr-workspace-persistence.js",
  "/avr.html",
  "/favicon.ico",
  "/home.css",
  "/icons/favicon-192.png",
  "/icons/logo-512.png",
  "/icons/sign-in-with-google-light.svg",
  "/index.html",
  "/legal.css",
  "/manifest.webmanifest",
  "/privacy",
  "/privacy.html",
  "/terms",
  "/terms.html",
  "/uart",
  "/uart-annotations.js",
  "/uart-navigation.js",
  "/uart.css",
  "/uart.html",
  "/uart.js",
  "/ui-annotations.css",
  "/ui-annotations.js",
  "/ui-controls.css",
  "/ui-controls.js",
  "/ui-notifications.css",
  "/ui-notifications.js",
  "/ui-service-worker.js",
  "/ui-theme.css",
  "/ui-tooltips.css",
  "/ui-tooltips.js",
  "/updi-test.js",
  "/vendor/chart.umd.js",
  "/vendor/codemirror/5.65.16/addon/edit/closebrackets.min.js",
  "/vendor/codemirror/5.65.16/addon/edit/matchbrackets.min.js",
  "/vendor/codemirror/5.65.16/addon/hint/anyword-hint.min.js",
  "/vendor/codemirror/5.65.16/addon/hint/show-hint.min.css",
  "/vendor/codemirror/5.65.16/addon/hint/show-hint.min.js",
  "/vendor/codemirror/5.65.16/codemirror.min.css",
  "/vendor/codemirror/5.65.16/codemirror.min.js",
  "/vendor/codemirror/5.65.16/mode/clike/clike.min.js",
  "/vendor/codemirror/5.65.16/mode/markdown/markdown.js",
  "/vendor/codemirror/5.65.16/theme/material-darker.min.css",
  "/vendor/uartdebug-markdown.js"
];

const APP_SHELL_PATHS = new Set(APP_SHELL_ASSETS);
const LEGACY_PATHS = new Set([
  "/index_old.html",
  "/c-canvas.html",
  "/c-canvas.js",
  "/c-canvas.css",
  "/AVR-Programming.html",
  "/AVR-Programming/",
  "/terminal.html",
  "/terminal/",
  "/uart/",
  "/updi-test.html",
]);

const CACHEABLE_DESTINATIONS = new Set(["style", "script", "image", "font"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // A fresh shell must not inherit an older immutable HTTP-cache entry.
      .then((cache) => cache.addAll(APP_SHELL_ASSETS.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith("uartdebug-shell-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) return;
  if (LEGACY_PATHS.has(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  const shouldUseShellCache =
    APP_SHELL_PATHS.has(url.pathname) &&
    (CACHEABLE_DESTINATIONS.has(request.destination) || !request.destination);

  if (shouldUseShellCache && shouldUseNetworkFirstForAsset(request)) {
    event.respondWith(networkFirstWithCacheFallback(request));
    return;
  }

  if (shouldUseShellCache) {
    event.respondWith(cacheFirstWithBackgroundUpdate(event, request));
  }
});

function shouldUseNetworkFirstForAsset(request) {
  return (
    request.destination === "style" ||
    request.destination === "script" ||
    request.destination === "image"
  );
}

async function handleNavigationRequest(request) {
  const cache = await caches.open(CACHE_NAME);
  const url = new URL(request.url);
  const cacheKey = APP_SHELL_PATHS.has(url.pathname) ? url.pathname : "/index.html";

  try {
    const freshResponse = await fetch(request, { cache: "no-cache" });
    if (freshResponse && freshResponse.ok && APP_SHELL_PATHS.has(url.pathname)) {
      cache.put(cacheKey, freshResponse.clone());
    }
    return freshResponse;
  } catch (error) {
    const cachedPage = (await cache.match(cacheKey)) || (await cache.match("/index.html"));
    if (cachedPage) return cachedPage;

    return new Response("Offline", {
      status: 503,
      statusText: "Offline",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function cacheFirstWithBackgroundUpdate(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(request);

  if (cachedResponse) {
    event.waitUntil(updateCachedAsset(cache, request));
    return cachedResponse;
  }

  const networkResponse = await fetch(request, { cache: "no-cache" });
  if (networkResponse && networkResponse.ok) {
    cache.put(request, networkResponse.clone());
  }
  return networkResponse;
}

async function networkFirstWithCacheFallback(request) {
  const cache = await caches.open(CACHE_NAME);
  const cacheKey = new URL(request.url).pathname;

  try {
    const freshResponse = await fetch(request, { cache: "no-cache" });
    if (freshResponse && freshResponse.ok) {
      await cache.put(cacheKey, freshResponse.clone());
    }
    return freshResponse;
  } catch (error) {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) return cachedResponse;
    throw error;
  }
}

async function updateCachedAsset(cache, request) {
  try {
    const freshResponse = await fetch(request, { cache: "no-cache" });
    if (freshResponse && freshResponse.ok) {
      await cache.put(request, freshResponse.clone());
    }
  } catch (error) {
    // Keep serving last cached version when update fails.
  }
}
