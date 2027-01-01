// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium, webkit} from "playwright";

const {STUDIO_URL: base, STUDIO_PASSWORD: password} = process.env;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(password);
const artifacts = process.env.STUDIO_ARTIFACTS;
async function login(page, username = "studio") {
    await page.goto(base + "/");
    await page.locator('input[name="username"]').fill(username);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('input[name="password"]').press("Enter");
    await page.locator(".primary-nav .studio-tab").waitFor();
}

async function visualChecks(page, engine) {
    const views = await page.evaluate(() => ["library", ...window.Studio.pages.keys()]);
    for (const [width,height] of [[375,812],[390,844],[430,932],[768,1024],[1440,900]]) {
        await page.setViewportSize({width,height});
        for (const colorScheme of ["light","dark"]) {
            await page.emulateMedia({colorScheme});
            for (const view of views) {
                if (engine === webkit) await page.waitForTimeout(125);
                await page.evaluate(id=>window.Studio.open(id),view);
                const screen = page.locator(".studio-panel");
                await screen.locator("#studio-title").waitFor();
                await page.waitForLoadState("networkidle");
                assert.equal(await screen.getByRole("alert").count(),0,view);
                const overflow = await screen.evaluate(el=>el.scrollWidth-el.clientWidth);
                assert.ok(overflow<=1, view+" overflow "+width+" "+overflow);
                if (artifacts) await page.screenshot({path:join(artifacts,[engine.name(),width,colorScheme,view].join("-")+".png")});
            }
            await page.evaluate(()=>window.Studio.close());
            if (artifacts) await page.screenshot({path:join(artifacts,[engine.name(),width,colorScheme,"reader"].join("-")+".png")});
        }
    }
}

async function annotations(page, engine) {
    const menu = page.locator(".sr-highlight");
    const editor = page.locator(".sr-editor");
    const quote = "winter walk";
    const mark = page.locator("mark[data-sr-note]").filter({hasText:quote});
    const select = async () => {
        await page.locator(".entry-content p").filter({hasText:quote}).first().evaluate((p, text) => {
            const start = p.firstChild.data.indexOf(text);
            const range = document.createRange();
            range.setStart(p.firstChild, start);
            range.setEnd(p.firstChild, start + text.length);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        }, quote);
        await menu.waitFor();
        assert.ok(await menu.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
    };
    const screenshot = async name => {
        if (artifacts) await page.screenshot({path:join(artifacts,engine.name()+"-annotation-"+name+".png")});
    };
    await select();
    await screenshot("selection");
    await menu.getByRole("button",{name:"Highlight",exact:true}).click();
    await mark.waitFor();
    assert.equal(await editor.count(),0);
    await page.locator(".studio-toast").getByRole("button",{name:"Undo"}).click();
    await mark.waitFor({state:"detached"});
    await select();
    await menu.getByRole("button",{name:"Add note"}).click();
    await editor.locator("textarea").fill("Revisit this route in spring.");
    await editor.locator("input").fill("river, #walk, river");
    await screenshot("editor");
    await editor.locator("textarea").press("Control+Enter");
    await mark.waitFor();
    await page.reload();
    await mark.waitFor();
    assert.equal(await mark.getAttribute("data-annotated"),"");
    await mark.click();
    assert.equal(await editor.locator("textarea").inputValue(),"Revisit this route in spring.");
    assert.equal(await editor.locator("input").inputValue(),"river, walk");
    await editor.locator("textarea").fill("Draft");
    page.once("dialog", dialog => dialog.dismiss());
    await editor.getByRole("button",{name:"Cancel"}).click();
    assert.equal(await editor.locator("textarea").inputValue(),"Draft");
    await editor.locator("textarea").fill("Revisit this route in spring.");
    await editor.getByRole("button",{name:"Cancel"}).click();
    await page.evaluate(() => Studio.open("notes"));
    const panel = page.locator(".studio-panel");
    await panel.getByRole("searchbox").fill("#walk");
    await page.mouse.move(1,1);
    const item = panel.locator(".sr-notes section").filter({hasText:quote});
    await item.waitFor();
    await screenshot("library");
    await item.getByRole("button",{name:"Edit"}).click();
    await editor.locator("textarea").fill("Bring a sketchbook.");
    await editor.getByRole("button",{name:"Save"}).click();
    await item.getByText("Bring a sketchbook.").waitFor();
    await item.getByRole("button",{name:"Show passage"}).click();
    assert.ok(await mark.evaluate(el => el === document.activeElement));
    await mark.press("Enter");
    page.once("dialog", dialog => dialog.accept());
    await editor.getByRole("button",{name:"Delete"}).click();
    await mark.waitFor({state:"detached"});
}

async function crossDevice(browser,page,id) {
    const peer = await browser.newPage();
    const other = await browser.newPage();
    try {
        await login(peer);
        await login(other,"other");
        const key = await page.evaluate(async id=>{
            const S=window.Studio;
            const key=S.uuid();
            await S.put("note",key,{entry_id:id,body:"original",updated:"v1",title:"A",quote:"chapter",tags:[]},null);
            return key;
        },id);
        const previous = await peer.evaluate(async key=>(await window.Studio.api("docs")).note[key],key);
        assert.equal(previous.body,"original");
        await page.evaluate(async ({key,previous})=>{
            await window.Studio.put("note",key,{...previous,body:"desktop",updated:"v2"},previous);
        },{key,previous});
        const copies = await peer.evaluate(async ({key,previous})=>{
            const S=window.Studio;
            const command={kind:"note",key,token:S.uuid(),expected_note_updated:previous.updated,conflict_key:S.uuid(),
                value:{...previous,body:"mobile",updated:"v3"}};
            const first=await S.api("put",command);
            const second=await S.api("put",command);
            const notes=(await S.api("docs")).note;
            return [first.conflict,second.conflict,notes[key].body,notes[command.conflict_key].body,Object.values(notes).filter(n=>n.body==="mobile").length];
        },{key,previous});
        assert.deepEqual(copies,[true,true,"desktop","mobile",1]);
        await page.evaluate(() => Studio.open("notes"));
        const desktop = page.locator(".sr-notes section").filter({hasText:"desktop"});
        await desktop.getByRole("button",{name:"Edit"}).click();
        const editor = page.locator(".sr-editor");
        await editor.locator("textarea").fill("Second device draft");
        await peer.evaluate(async key => {
            const note = (await Studio.api("docs")).note[key];
            await Studio.put("note", key, {...note,body:"Newer remote version",updated:"v4"}, note);
        },key);
        await editor.getByRole("button",{name:"Save"}).click();
        await editor.waitFor({state:"detached"});
        await page.locator(".sr-notes").getByText("Newer remote version",{exact:true}).waitFor();
        assert.equal(await page.locator(".sr-notes").getByText("Second device draft",{exact:true}).count(),1);
        await page.evaluate(() => Studio.close());
        const isolated = await other.evaluate(async ({key,id})=>{
            const S=window.Studio;
            return [!!(await S.api("docs")).note?.[key],(await S.query({source:"ids",ids:[id]})).length];
        },{key,id});
        assert.deepEqual(isolated,[false,0]);
        await peer.evaluate(()=>window.Studio.open("session"));
        const panel = peer.locator(".studio-panel");
        await panel.getByRole("button",{name:"5 min",exact:true}).click();
        await panel.getByRole("button",{name:"Start session",exact:true}).click();
        await peer.waitForURL(/\/entry\/\d+$/);
        await peer.reload();
        await peer.locator(".studio-reader-tab").click();
        await peer.locator(".studio-tools").getByRole("button",{name:"Session",exact:true}).waitFor();
        await page.evaluate(()=>window.Studio.open("session"));
        await page.locator(".studio-panel").getByText("Reading plan",{exact:true}).waitFor();
        const active=await page.evaluate(()=>window.Studio.get("session","active"));
        assert.equal(active.budget,5);
        assert.ok(active.queue.reduce((sum,e)=>sum+e.minutes,0)<=5);
        await page.evaluate(async active=>{
            await window.Studio.remove("session","active",active);
            window.Studio.close();
        },active);
        await other.locator(".account summary").click();
        await other.locator(".logout-button").click();
        await other.locator('input[name="username"]').waitFor();
        assert.equal(await other.evaluate(async ()=>{
            const db=await new Promise((resolve,reject)=>{
                const req=indexedDB.open("miniflux-reader:");
                req.onsuccess=()=>resolve(req.result);
                req.onerror=()=>reject(req.error);
            });
            const counts=await Promise.all([...db.objectStoreNames].map(name=>new Promise((resolve,reject)=>{
                const count=db.transaction(name).objectStore(name).count();
                count.onsuccess=()=>resolve(count.result);
                count.onerror=()=>reject(count.error);
            })));
            db.close();
            return counts.reduce((a,b)=>a+b,0);
        }),0);
    } finally {
        await peer.close();
        await other.close();
    }
}
for (const engine of [chromium, webkit]) {
    let browser;
    try {
        browser = await engine.launch();
        const page = await browser.newPage({viewport: {width: 390, height: 844}});
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await login(page);
        const dialog = page.locator(".studio-panel");
        const studioTab = page.locator(".primary-nav .studio-tab");
        assert.equal(await page.locator(".primary-nav a").count(),5);
        await studioTab.click();
        assert.equal(await page.locator(".primary-nav [aria-current=page]").count(),1);
        assert.equal(await studioTab.getAttribute("aria-current"), "page");
        assert.equal(await dialog.getByText("0", {exact:true}).count(),0);
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"hidden"});
        assert.equal(await studioTab.evaluate(link => link === document.activeElement),true);
        await studioTab.click();
        await dialog.getByRole("link",{name:"Reading session", exact:true}).click();
        await page.goBack();
        await dialog.getByRole("heading",{name:"Studio",exact:true}).waitFor();
        await page.evaluate(()=>window.Studio.showPage("session","stale response"));
        assert.equal(await dialog.getByText("stale response").count(),0);
        await page.goBack();
        await page.locator(".primary-nav [aria-current=page]:not(.studio-tab)").waitFor();
        await page.locator(".primary-nav .studio-tab").click();
        await dialog.locator("summary").filter({hasText:/^(Explore|Esplora)$/}).click();
        await dialog.getByRole("link", {name: /^(Series Mode|Serie)$/}).click();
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
            return {ids, history, items, type: book.type, size: book.size, bytes:[...new Uint8Array(await book.arrayBuffer())]};
        });
        assert.equal(result.ids.length, 3);
        if (artifacts) await writeFile(join(artifacts,"edition.epub"),Buffer.from(result.bytes));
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
            await S.api("remove",{kind:"note",key:conflict.conflict_key,token:S.uuid(),expected_note_updated:"b",conflict_key:S.uuid()});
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
        await page.locator(".studio-reader-tab").click();
        await dialog.getByRole("button",{name:"Zen mode",exact:true}).click();
        await page.getByRole("button",{name:"Exit Zen",exact:true}).click();
        await page.locator(".studio-reader-tab").click();
        await page.locator(".studio-tools").getByRole("button", {name: /^(Article Diff|Confronto versioni)$/}).click();
        await dialog.locator("ins").filter({hasText: "Revised"}).waitFor();
        assert.equal(await dialog.locator("select").first().locator("option").count(), 2);
        await dialog.getByRole("button", {name: "Studio", exact: true}).click();
        await dialog.locator("summary").filter({hasText:/^(Explore|Esplora)$/}).click();
        await dialog.getByRole("link", {name: /^(Editions|Edizioni)$/}).click();
        await dialog.locator(".sa-row").filter({hasText: "Test edition"})
            .getByRole("button", {name: /^(Read|Leggi)$/}).first().click();
        await dialog.locator(".sa-edition-title").filter({hasText:"Test edition"}).waitFor();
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
        await page.goto(base + "/unread/entry/" + result.ids[0]);
        if (engine===chromium) await crossDevice(browser,page,result.ids[0]);
        await annotations(page,engine);
        await visualChecks(page,engine);
        assert.deepEqual(errors, []);
        console.log("PASS", engine.name());
    } catch (error) {
        console.error(engine.name(), error);
        process.exitCode = 1;
    } finally {
        await browser?.close();
    }
}
