// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import {chromium, webkit} from "playwright";

const {STUDIO_URL: base, STUDIO_PASSWORD: password} = process.env;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(password);
for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
        const page = await browser.newPage({viewport: {width: 390, height: 844}});
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(base + "/");
        await page.locator('input[name="username"]').fill("studio");
        await page.locator('input[name="password"]').fill(password);
        await page.locator('input[name="password"]').press("Enter");
        const dialog = page.locator(".studio-panel");
        await page.locator(".studio-tools").getByText("Studio", {exact: true}).click();
        await dialog.getByRole("button", {name: /^(Series Mode|Serie)$/}).click();
        await dialog.locator("summary").filter({hasText: "Field notes"}).click();
        await dialog.getByText("Field notes part 2", {exact: true}).waitFor();
        const result = await page.evaluate(async () => {
            const S = window.Studio;
            const ids = S.entries.filter(e => e.feed === "Studio feed")
                .sort((a, b) => a.title.localeCompare(b.title)).map(e => e.id);
            await S.set(ids[0], {starred: true});
            const history = await S.api("history?id=" + ids[0]);
            const {key} = await S.api("publish", {ids, title: "Test edition"});
            const items = await S.api("edition?key=" + key);
            const book = await S.api("epub", {key, ids, title: "Test edition"});
            return {ids, history, items, type: book.type, size: book.size};
        });
        assert.equal(result.ids.length, 3);
        const checks = await page.evaluate(async () => {
            const S = window.Studio;
            const id = S.entries[0].id;
            const key = S.uuid();
            const stale = await fetch(S.base + "/studio/docs", {headers: {"X-Studio-User": String(S.uid+1)}});
            const note = {entry_id:id, quote:"chapter", tags:[], body:"A", updated:"a"};
            await S.put("note",key,note);
            const conflict = {kind:"note",key,value:{...note,body:"B",updated:"b"},
                token:S.uuid(),expected_note_updated:"old",conflict_key:S.uuid()};
            await S.api("put",conflict);
            const replay = await S.api("put",conflict);
            const docs = await S.api("docs");
            await S.remove("note",key);
            await S.api("remove",{kind:"note",key:conflict.conflict_key});
            await S.put("snooze",id,{until:new Date(Date.now()+3600000).toISOString()});
            const hidden = !(await S.api("latest")).some(x=>x.id===id);
            await S.remove("snooze",id);
            const planned = S.planSession(S.entries,2);
            return [stale.status,docs.note[key].body,docs.note[conflict.conflict_key].body,
                replay.conflict,hidden,planned.reduce((sum,e)=>sum+e.minutes,0)];
        });
        assert.deepEqual(checks,[401,"A","B",true,true,2]);
        assert.ok(result.history.length >= 3);
        assert.deepEqual(result.items.map(item => item.id), result.ids);
        assert.equal(result.type, "application/epub+zip");
        assert.ok(result.size > 100);
        await page.goto(base + "/unread/entry/" + result.ids[0]);
        await page.locator(".studio-tools").getByRole("button", {name: /^(Article Diff|Confronto versioni)$/}).click();
        await dialog.locator("ins").filter({hasText: "Revised"}).waitFor();
        assert.equal(await dialog.locator("select").first().locator("option").count(), 2);
        await dialog.getByRole("button", {name: "Studio", exact: true}).click();
        await dialog.getByRole("button", {name: /^(Editions|Edizioni)$/}).click();
        await dialog.locator(".sa-row").filter({hasText: "Test edition"})
            .getByRole("button", {name: /^(Read|Leggi)$/}).first().click();
        await dialog.getByRole("button", {name: /^(Save offline|Salva offline)$/}).waitFor();
        await dialog.locator(".sa-row").filter({hasText: "Field notes part 1"})
            .getByRole("button", {name: /^(Read|Leggi)$/}).first().click();
        await dialog.locator(".sa-edition .entry-content").filter({hasText: "Revised chapter 1"}).waitFor();
        if (engine === chromium) {
            await page.evaluate(async id => {
                await navigator.serviceWorker.ready;
                await window.Studio.offline([id]);
            },result.ids[1]);
            await page.context().setOffline(true);
            await page.goto(base+"/unread/entry/"+result.ids[1]);
            await page.locator("article").filter({hasText:"Text for chapter 2"}).waitFor();
            await page.getByRole("button",{name:/^(Star|Aggiungi stella)$/}).click();
            await page.getByRole("button",{name:/^(Remove star|Rimuovi stella)$/}).waitFor();
            await page.context().setOffline(false);
            await page.waitForURL(base+"/unread");
            await page.waitForFunction(async id => (await window.Studio.api("content?id="+id)).starred,result.ids[1]);
        }
        assert.deepEqual(errors, []);
        console.log("PASS", engine.name());
    } catch (error) {
        console.error(engine.name(), error);
        process.exitCode = 1;
    } finally {
        await browser.close();
    }
}
