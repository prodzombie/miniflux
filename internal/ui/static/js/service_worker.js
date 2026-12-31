// SPDX-License-Identifier: Apache-2.0
const scope = self.registration.scope;
const shell = new URL("offline", scope).href;
const cachePrefix = "miniflux-shell:" + scope + ":";
const cacheName = cachePrefix + self.location.pathname;

async function installShell() {
    const options = {credentials: "omit", cache: "reload", redirect: "error"};
    const page = await fetch(shell, {...options, headers: {"X-Offline-Shell": "1"}});
    if (!page.ok) throw new Error("Offline shell unavailable");
    const html = await page.clone().text();
    if (html.includes("data-offline-user=")) throw new Error("Private offline page");
    const src = html.match(/src="([^"]+\/offline-reader\.js)"/)?.[1];
    if (!src) throw new Error("Offline script missing");
    const url = new URL(src, scope);
    if (!url.href.startsWith(scope) || url.origin !== self.location.origin) throw new Error("Invalid offline script");
    const script = await fetch(url.href, options);
    if (!script.ok) throw new Error("Offline script unavailable");
    const cache = await caches.open(cacheName);
    await cache.put(url.href, script);
    await cache.put(shell, page);
}

self.addEventListener("install", event => {
    event.waitUntil(installShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
        }
        await self.clients.claim();
    })());
});

self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET" || !request.url.startsWith(scope)) return;
    if (request.mode === "navigate") {
        event.respondWith(fetch(request).catch(async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(shell) || Response.error();
        }));
    } else if (request.destination === "script" && request.url.endsWith("/offline-reader.js")) {
        event.respondWith((async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(request) || fetch(request);
        })());
    }
});
