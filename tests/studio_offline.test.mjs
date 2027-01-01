import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";

Deno.test("the service worker caches only the public shell and its versioned script", async () => {
    const source = await readFile(new URL("../internal/ui/static/js/service_worker.js", import.meta.url), "utf8");
    const scope = "https://example.test/reader/";
    const handlers = {};
    const stored = new Map();
    let offline = false;
    let html = '<link href="/reader/stylesheets/hash/system.css"><script src="/reader/js/abc/offline-reader.js"></script>';
    const self = {
        location: new URL(scope + "js/abc/service-worker.js"),
        registration: {scope},
        addEventListener: (name, handler) => { handlers[name] = handler; },
        skipWaiting: () => {},
    };
    const cache = {
        put: (url, response) => stored.set(url, response),
        match: url => stored.get(url),
    };
    const fetch = async (url, options) => {
        if (offline) throw new TypeError("disconnected");
        assert.equal(options.credentials, "omit");
        if (url === scope + "offline") {
            assert.equal(options.headers["X-Offline-Shell"], "1");
            return new Response(html);
        }
        return new Response("reader");
    };
    runInNewContext(source, {self, caches: {open: () => cache}, fetch, URL, Response});
    const install = () => new Promise(resolve => handlers.install({waitUntil: resolve}));
    await install();
    assert.deepEqual([...stored.keys()], [scope+"stylesheets/hash/system.css", scope + "js/abc/offline-reader.js", scope + "offline"]);
    html += '<body data-offline-user="42">';
    await assert.rejects(install(), /Private offline page/);
    offline = true;
    const request = {method: "GET", url: scope + "unread/entry/1", mode: "navigate"};
    const fallback = await new Promise(resolve => handlers.fetch({request, respondWith: resolve}));
    assert.equal(await fallback.text(), '<link href="/reader/stylesheets/hash/system.css"><script src="/reader/js/abc/offline-reader.js"></script>');
    handlers.fetch({request: {...request, mode: "cors", url: scope + "studio/docs"}, respondWith: () => assert.fail()});
});

