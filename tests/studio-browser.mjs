// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import {chromium,webkit} from "playwright";
const {STUDIO_URL:base,STUDIO_PASSWORD:password,STUDIO_ARTIFACTS:artifacts}=process.env;
assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);

for (const engine of [chromium,webkit]) {
    const browser = await engine.launch();
    const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const page = await context.newPage();
    await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
            if (!document.querySelector(".paragraph-pin")) return;
            performance.mark("reader-ready");
            observer.disconnect();
        });
        observer.observe(document,{subtree:true,childList:true});
    });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror",error => { console.error(error); errors.push(error.message); });
    page.on("console",message => {if (message.type()==="error") console.error(message.text().slice(0,200));});
    const shot = name => page.screenshot({path:artifacts+"/"+engine.name()+"-"+name+".png"});
    async function eventually(check) {
        const deadline = Date.now()+10000;
        while (!await page.evaluate(check)) {
            if (Date.now()>=deadline) throw Error(check.toString());
            await new Promise(resolve=>setTimeout(resolve,80));
        }
    }
    const idle = () => page.waitForFunction(()=>window.Studio?.pref("lastDownload",0)>0);
    try {
        await page.goto(base);
        await page.fill("input[name=username]","studio");
        await page.fill("input[name=password]",password);
        await page.press("input[name=password]","Enter");
        await page.locator(".primary-nav [data-page=bookmarks]").waitFor();
        await idle();
        await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
        assert.deepEqual(await page.locator(".unread-categories a").allInnerTexts(),["All","Studio fixtures"]);
        await shot("home");
        await page.locator(".account summary").click();
        await page.locator("[data-statistics]").click();
        await page.locator(".reading-stats strong").first().waitFor();
        await page.locator(".studio-panel input").check();
        await page.locator(".studio-panel header button").click();
        await page.locator(".item-title a").filter({hasText:"part 2"}).first().click();
        await page.locator(".paragraph-pin").first().waitFor({state:"attached"});
        console.log(engine.name(),"reader ready (ms)",await page.evaluate(()=>Math.round(performance.getEntriesByName("reader-ready")[0].startTime)));
        assert.equal(await page.locator("[data-toggle-status]").getAttribute("data-value"),"unread");
        await page.locator(".reader-display").click();
        await page.locator(".studio-panel input").first().fill("21");
        await page.locator(".studio-panel header button").click();
        async function bookmark(index) {
            const paragraph = page.locator(".entry-content p").nth(index);
            const pin = paragraph.locator(".paragraph-pin");
            assert.equal(await pin.evaluate(node=>getComputedStyle(node).pointerEvents),"none");
            await paragraph.tap();
            await page.waitForFunction(i=>getComputedStyle(document.querySelectorAll(".paragraph-pin")[i]).pointerEvents==="auto",index);
            assert.equal(await pin.getAttribute("aria-pressed"),"false");
            await pin.tap();
        }
        await bookmark(0);
        await page.locator("p.bookmarked").waitFor();
        await shot("reader");
        await page.locator("[data-toggle-starred]").click();
        await page.waitForFunction(()=>document.querySelector("[data-toggle-starred]").dataset.value==="star");
        await context.setOffline(true);
        await page.reload();
        await page.locator("p.bookmarked").waitFor();
        assert.equal(await page.locator(".entry-content").evaluate(node=>getComputedStyle(node).fontSize),"21px");
        await bookmark(1);
        await page.waitForFunction(()=>document.querySelectorAll("p.bookmarked").length===2);
        await page.evaluate(()=>{window.dispatchEvent(new Event("touchmove"));window.scrollTo(0,1600);});
        await eventually(async()=> (await Studio.documents()).some(d=>d.kind==="progress" && d.value.percent>0 && d.value.percent<100));
        await page.goto(base+"/unread");
        await page.locator(".resume").first().waitFor();
        await shot("resume");
        await page.locator(".resume").first().click();
        await page.waitForFunction(()=>scrollY>1000);
        const meter = page.locator(".sr-meter");
        await meter.waitFor();
        await page.evaluate(()=>Studio.changeState(document.querySelector(".entry"),{status:"read"}));
        await meter.waitFor({state:"hidden"});
        await page.goto(base+"/unread");
        await page.locator(".resume-block").waitFor({state:"attached"});
        assert.equal(await page.locator(".resume").count(),0);
        await page.goto(base+"/search");
        await page.locator(".bottom-search input").fill("part 2");
        assert.deepEqual(await page.locator(".item-title a").allInnerTexts(),["Field notes part 2"]);
        await page.goto(base+"/starred");
        await page.locator(".item-title a").filter({hasText:"part 2"}).click();
        await meter.waitFor({state:"attached"});
        assert.equal(await meter.isVisible(),false);
        assert.equal(await page.evaluate(()=>scrollY),0);
        await page.evaluate(()=>Studio.changeState(document.querySelector(".entry"),{status:"unread"}));
        await meter.waitFor();
        await page.locator(".reader-bar [aria-label=Bookmarks]").click();
        await page.locator(".studio-panel a").last().click();
        await page.locator(".passages a").first().waitFor();
        assert.equal(await page.locator(".passages a").count(),2);
        await shot("bookmarks");
        const field = page.locator(".bottom-search input");
        const box = await field.boundingBox();
        const nav = await page.locator(".primary-nav").boundingBox();
        assert.ok(box.y+box.height<=nav.y && nav.y-box.y-box.height<20);
        await field.fill("Paragraph 2");
        assert.equal(await page.locator(".passages a").count(),1);
        await field.press("Enter");
        await page.locator(".passages a").first().click();
        await page.locator("p.bookmarked").first().waitFor();
        const href = page.url();
        await context.setOffline(false);
        await page.evaluate(()=>Studio.sync());
        await eventually(async()=>Object.keys((await Studio.api("docs")).bookmark||{}).length===2);
        assert.equal(page.url(),href);
        await page.evaluate(()=>{window.dispatchEvent(new Event("touchmove"));scrollTo(0,document.body.scrollHeight);});
        await page.waitForFunction(()=>document.querySelector("[data-toggle-status]").dataset.value==="read");
        await eventually(async()=> (await Studio.api("periods")).length>0);
        await page.goto(base+"/starred");
        await page.locator(".item-title a").filter({hasText:"part 2"}).first().waitFor();
        const remaining = await page.evaluate(async()=>{
            await Studio.ready;
            await Studio.sync();
            await new Promise((resolve,reject)=>{
                const open = indexedDB.open("miniflux-reader:"+Studio.base);
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    const tx = db.transaction(["documents","outbox"],"readwrite");
                    const note = {kind:"note",key:"legacy",value:{quote:"old highlight"}};
                    tx.objectStore("documents").put(note);
                    tx.objectStore("outbox").add({action:"put",body:{...note,token:Studio.uuid()}});
                    tx.onabort = () => reject(tx.error);
                    tx.oncomplete = () => { db.close(); resolve(); };
                };
            });
            await Studio.sync();
            return (await Studio.documents()).map(d=>d.kind);
        });
        assert.ok(!remaining.includes("note") && !remaining.includes("legacyNote"));
        assert.equal(remaining.filter(kind=>kind==="bookmark").length,2);
        assert.ok(remaining.includes("progress"));
        await page.evaluate(async()=>{
            const docs=await Studio.api("docs");
            for (const key of Object.keys(docs.bookmark)) await Studio.api("remove",{kind:"bookmark",key,token:Studio.uuid()});
            const id=Object.values(docs.bookmark)[0].entry_id;
            await Studio.api("state",{id,status:"unread",starred:false,token:Studio.uuid()});
        });
        assert.deepEqual(errors,[]);
        console.log("PASS",engine.name());
    } catch (error) {
        console.error(await page.evaluate(async ()=>(await Studio.documents()).map(d=>[d.kind,d.key,d.value.percent,d.value.id])));
        console.error(page.url(),(await page.locator("body").innerText()).slice(0,400));
        await shot("error");
        throw error;
    } finally {await browser.close();}
}
