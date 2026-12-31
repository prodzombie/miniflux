import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";

globalThis.Studio = { t: english => english };
await import("../internal/ui/static/js/studio_offline.js");
const { operation } = Studio.offlineHelpers;

Deno.test("read and star commands keep their original retry token", () => {
    const body = {id: 42, status: "read", starred: true, token: "original"};
    assert.deepEqual(operation("state", body, null, "retry"), {action: "state", body});
});

Deno.test("offline edits include their base version and a stable conflict key", () => {
    const note = {kind: "note", key: "my-note", value: {body: "edited"}};
    const queued = operation("put", note, {updated: "v1"}, "edit-1");
    assert.equal(queued.body.expected_note_updated, "v1");
    assert.equal(queued.body.conflict_key, "edit-1");
    assert.deepEqual(operation("put", queued.body, {updated: "v2"}, "edit-2"), queued);
    const removal = operation("remove", {kind: "note", key: "my-note"}, {updated: "v1"}, "delete-1");
    assert.equal(removal.body.expected_note_updated, "v1");
});

Deno.test("progress writes omit note conflict metadata", () => {
    const body = {kind: "progress", key: "42", value: {percent: 60}};
    assert.deepEqual(operation("put", body, null, "progress-1").body, {...body, token: "progress-1"});
});
Deno.test("a conflict redirects dependent edits and deletes to the same copy", () => {
    const { redirectEdit } = Studio.offlineHelpers;
    const conflict = {key: "original", conflict_key: "copy", value: {updated: "v2"}};
    const edit = operation("put", {kind: "note", key: "original", value: {updated: "v3"}}, conflict.value, "edit");
    const stale = operation("put", {kind: "note", key: "original", value: {updated: "other"}}, {updated: "v1"}, "stale");
    const remove = operation("remove", {kind: "note", key: "original"}, edit.body.value, "delete");
    assert.equal(redirectEdit(edit, conflict, "v2"), true);
    assert.equal(redirectEdit(stale, conflict, "v3"), false);
    assert.equal(redirectEdit(remove, conflict, "v3"), true);
    assert.deepEqual([edit.body.key, stale.body.key, remove.body.key], ["copy", "original", "copy"]);
    assert.equal(edit.body.token, "edit");
    assert.equal(remove.body.token, "delete");
});

Deno.test("the service worker caches only the public shell and its versioned script", async () => {
    const source = await readFile(new URL("../internal/ui/static/js/service_worker.js", import.meta.url), "utf8");
    const scope = "https://example.test/reader/";
    const handlers = {};
    const stored = new Map();
    let offline = false;
    let html = '<script src="/reader/js/abc/offline-reader.js"></script>';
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
    assert.deepEqual([...stored.keys()], [scope + "js/abc/offline-reader.js", scope + "offline"]);
    html += '<body data-offline-user="42">';
    await assert.rejects(install(), /Private offline page/);
    offline = true;
    const request = {method: "GET", url: scope + "unread/entry/1", mode: "navigate"};
    const fallback = await new Promise(resolve => handlers.fetch({request, respondWith: resolve}));
    assert.equal(await fallback.text(), '<script src="/reader/js/abc/offline-reader.js"></script>');
    handlers.fetch({request: {...request, mode: "cors", url: scope + "studio/docs"}, respondWith: () => assert.fail()});
});

Deno.test("oversized UTF-8 notes cannot block replay of later operations", () => {
    const {checkSize} = Studio.offlineHelpers;
    assert.doesNotThrow(() => checkSize({kind:"note",value:{body:"Caffè"}}));
    assert.throws(() => checkSize({kind:"note",value:{body:"è".repeat(1024 * 1024)}}));
});

Deno.test("offline sync fetches notes and progress only for cached articles in bounded batches", async () => {
    const calls = [];
    const fetchBatch = async path => {
        calls.push(path);
        return calls.length === 1 ? {note: {one: 1}} : {progress: {101: 75}};
    };
    const {cachedDocuments} = Studio.offlineHelpers;
    assert.deepEqual(await cachedDocuments([], fetchBatch), {note: {}, progress: {}});
    const ids = Array.from({length: 101}, (_, i) => i + 1);
    const docs = await cachedDocuments(ids, fetchBatch);
    assert.deepEqual(calls, ["docs?entries=" + ids.slice(0,100).join(","), "docs?entries=101"]);
    assert.deepEqual(docs, {note: {one: 1}, progress: {101: 75}});
});

Deno.test("a concurrent edit prevents a false offline success after a bounded retry", async () => {
    const {refreshDocuments} = Studio.offlineHelpers;
    for (const afterReplay of [false, true]) {
        const calls = [];
        const saved = await refreshDocuments(async () => {
            calls.push("download");
            return calls.length === 3 && afterReplay;
        }, async () => calls.push("replay"));
        assert.equal(saved, afterReplay);
        assert.deepEqual(calls, ["download", "replay", "download"]);
    }
});
