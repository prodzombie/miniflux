// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {once} from "node:events";
import {chromium} from "playwright";

const assets = new Map();
for (const name of ["service_worker", "studio", "studio_offline"]) {
    assets.set(name, await readFile(new URL("../internal/ui/static/js/" + name + ".js", import.meta.url), "utf8"));
}
const script = "let articleHTMLPolicy;\n" + assets.get("studio") + "\n" + assets.get("studio_offline") +
    '\n navigator.serviceWorker.register("/reader/worker.js", {scope: "/reader/"});';
const notes = {one: {entry_id: 1, body: "First version", quote: "Body", tags: [], updated: "v1"}};
const receipts = new Map();
let uid = 1;
let dropResponse = false;
let latest = 50;
const entry = id => ({
    id, title: "Article " + id, content: "<p>Body <em>" + id + "</em></p><script>window.injected = true</script>",
    status: "unread", starred: false, published: new Date(id * 1000).toISOString(), revision: String(id),
});

async function serve(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.slice("/reader/".length);
    const send = (type, body) => {
        res.setHeader("Content-Type", type);
        res.end(body);
    };
    const json = body => send("application/json", JSON.stringify(body));
    const html = body => send("text/html", '<!doctype html><html lang="en">' + body + "</html>");
    if (path === "healthcheck") return send("text/plain", "OK");
    if (path === "worker.js") return send("text/javascript", assets.get("service_worker"));
    if (path === "app.js") return send("text/javascript", script);
    if (path === "offline-reader.js") return send("text/javascript", assets.get("studio_offline"));
    if (path === "offline") {
        const owner = req.headers["x-offline-shell"] ? "" : 'data-offline-user="' + uid + '"';
        return html('<body data-offline-base="/reader/" ' + owner +
            '><main><a href="/reader/unread">Refresh</a></main><script type="module" src="/reader/offline-reader.js"></script></body>');
    }
    if (path === "logout") {
        uid = 0;
        return html("<body>Signed out</body>");
    }
    if (path === "unread") {
        return html('<body data-studio-user="' + uid + '" data-entries-status-url="/reader/entry/status">' +
            '<div class="topbar"></div><div class="entry" data-id="1"></div>' +
            '<form method="post" action="/reader/logout"><button>Log out</button></form>' +
            '<script type="module" src="/reader/app.js"></script></body>');
    }
    if (!path.startsWith("studio/") || Number(req.headers["x-studio-user"]) !== uid) {
        res.writeHead(401);
        return res.end();
    }
    switch (path) {
        case "studio/docs": return json(uid === 1 ? {note: notes} : {});
        case "studio/latest": return json(Array.from({length: latest}, (_, i) => entry(i + 1)));
        case "studio/content": return json(entry(Number(url.searchParams.get("id"))));
        case "studio/edition": return json([{...entry(99), content: "<p>Frozen version</p>"}]);
        case "studio/put": {
            let raw = "";
            for await (const chunk of req) raw += chunk;
            const body = JSON.parse(raw);
            assert.equal(body.expected_user_id, uid);
            if (body.kind !== "note") return json({ok:true});
            if (!receipts.has(body.token)) {
                const conflict = (notes[body.key]?.updated || "") !== body.expected_note_updated;
                notes[conflict ? body.conflict_key : body.key] = body.value;
                receipts.set(body.token, {conflict});
            }
            if (dropResponse) {
                dropResponse = false;
                return res.destroy();
            }
            return json(receipts.get(body.token));
        }
        default: return json([]);
    }
}

const browser = await chromium.launch();
const server = createServer((req, res) => serve(req, res).catch(error => res.destroy(error)));
try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port + "/reader/";
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const button = name => page.getByRole("button", {name, exact: true});
    const openLibrary = () => page.evaluate(() => Studio.open("offline"));
    const count = async () => page.evaluate(async () => {
        const db = await new Promise(resolve => {
            const request = indexedDB.open("miniflux-reader:/reader");
            request.onsuccess = () => resolve(request.result);
        });
        return Promise.all(Array.from(db.objectStoreNames, name => new Promise(resolve => {
            const request = db.transaction(name).objectStore(name).count();
            request.onsuccess = () => resolve(request.result);
        })));
    });
    await page.goto(base + "unread");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.waitForFunction(() => window.Studio?.pref("offlineSync", 0) > 0);
    assert.deepEqual(await count(), [2, 1, 50, 0]);
    await page.evaluate(async () => {
        await Studio.offline([52, 51], true);
        await Studio.offlineEdition("issue", {title: "Frozen issue", ids: [99]});
    });
    latest = 1;
    await openLibrary();
    await button("Sync now").click();
    await button("Article 2").waitFor({state: "detached"});
    assert.deepEqual(await count(), [2, 3, 3, 0]);

    await context.setOffline(true);
    await page.goto(base + "unread/entry/1");
    await page.getByText("First version", {exact: true}).waitFor();
    await page.goto(base + "offline");
    await button("Frozen issue").click();
    await button("Article 99").click();
    assert.equal(await page.locator("article").textContent(), "Frozen version");
    await page.goto(base + "offline?session=active");
    await button("Article 52").waitFor();
    assert.deepEqual(await page.locator("section button").allTextContents(), ["Article 52", "Article 51"]);
    await button("Article 52").click();
    const selectPassage = () => page.locator("article p").evaluate(p => getSelection().selectAllChildren(p));
    await selectPassage();
    await button("Highlight").waitFor();
    await page.evaluate(() => getSelection().removeAllRanges());
    await button("Add note").waitFor({state: "hidden"});
    await selectPassage();
    await button("Add note").click();
    await page.locator("textarea").fill("Discard this draft");
    await button("Cancel").click();
    assert.equal(await button("Edit").count(), 0);
    await selectPassage();
    await button("Highlight").click();
    await page.getByText("Highlight saved").waitFor();
    assert.equal(await page.locator("textarea").count(), 0);
    assert.equal((await page.locator("article mark").allTextContents()).join(""), "Body 52");
    await page.goto(base + "unread/entry/52");
    await page.locator("article mark").first().waitFor();
    assert.equal((await page.locator("article mark").allTextContents()).join(""), "Body 52");
    await button("Offline library").click();
    await button("Article 1").click();
    await button("Edit").click();
    await page.locator("textarea").fill("Offline edit");
    await button("Save note").click();
    await page.getByText("Offline edit", {exact: true}).waitFor();
    await button("Edit").click();
    await page.locator("textarea").fill("Final offline edit");
    assert.equal(await page.evaluate(() => window.injected), undefined);
    notes.one = {...notes.one, body: "Other device", updated: "v2"};
    dropResponse = true;
    await context.setOffline(false);
    await page.getByText("Back online. Save or cancel this note to sync.").waitFor();
    assert.equal(await page.locator("textarea").inputValue(), "Final offline edit");
    await button("Save note").click();
    await page.waitForURL(base + "unread");
    await page.waitForFunction(() => window.Studio?.uid === 1);
    await openLibrary();
    await button("Sync now").click();
    await page.getByText(/0 pending changes/).waitFor();
    assert.deepEqual(Object.values(notes).map(note => note.body), ["Other device", "", "Final offline edit"]);
    assert.equal(Object.values(notes).find(note => note.entry_id === 52).quote, "Body 52");
    assert.equal(receipts.size, 3);

    uid = 2;
    await page.goto(base + "unread");
    await page.waitForFunction(() => window.Studio?.pref("offlineSync", 0) > 0);
    assert.deepEqual(await count(), [2, 0, 1, 0]);
    assert.deepEqual(await page.evaluate(async () => {
        const db = await new Promise(resolve => {
            const req = indexedDB.open("miniflux-reader:/reader");
            req.onsuccess = () => resolve(req.result);
        });
        const keys = db.transaction("account").objectStore("account").getAllKeys();
        return new Promise(resolve => { keys.onsuccess = () => resolve(keys.result); });
    }), ["revision", "uid"]);
    await button("Log out").click();
    await page.getByText("Signed out").waitFor();
    assert.deepEqual(await count(), [0, 0, 0, 0]);
    await context.setOffline(true);
    await page.goto(base + "offline");
    await page.getByText("Refresh").waitFor();
    assert.equal(await page.getByRole("button").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS offline browser");
} finally {
    await browser.close();
    server.close();
}
