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
    const css = html.match(/href="([^"]*\/stylesheets\/[^"]+\.css)"/)?.[1];
    const script = await fetch(url.href, options);
    if (!script.ok) throw new Error("Offline script unavailable");
    const cache = await caches.open(cacheName);
    if (css) {
        const style = new URL(css, scope);
        if (!style.href.startsWith(scope)) throw new Error("Invalid stylesheet");
        const response = await fetch(style.href, options);
        if (!response.ok) throw new Error("Missing stylesheet");
        await cache.put(style.href, response);
    }
    const sprite = html.match(/href="([^"]+\/sprite\.svg)#/)?.[1];
    if (sprite) {
        const icons = new URL(sprite,scope);
        if (!icons.href.startsWith(scope)) throw new Error("Invalid icons");
        const response = await fetch(icons.href,options);
        if (response.ok) await cache.put(icons.href,response);
    }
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
        const url = new URL(request.url);
        if (url.pathname === new URL(shell).pathname || (url.searchParams.has("local") && /\/entry\/\d+$/.test(url.pathname))) {
            event.respondWith(caches.open(cacheName).then(async cache => await cache.match(shell) || fetch(request)));
            return;
        }
        event.respondWith(fetch(request).catch(async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(shell) || Response.error();
        }));
    } else if ((request.destination === "script" && request.url.endsWith("/offline-reader.js")) || request.destination === "style" || request.url.endsWith("/sprite.svg")) {
        event.respondWith((async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(request) || fetch(request);
        })());
    }
});
