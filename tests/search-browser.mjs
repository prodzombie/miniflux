import assert from "node:assert/strict";
import {chromium, webkit} from "playwright";

const {STUDIO_URL: base, STUDIO_PASSWORD: password} = process.env;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(password);

for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
        const page = await browser.newPage({viewport: {width: 1280, height: 800}});
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(base);
        await page.fill("input[name=username]", "search-" + engine.name());
        await page.fill("input[name=password]", password);
        await page.press("input[name=password]", "Enter");
        await page.locator(".primary-nav [data-page=bookmarks]").waitFor();
        await page.waitForFunction(() => window.Studio?.pref("lastDownload", 0) > 0);

        const search = base + "/search?q=lighthouse&unread=1";
        await page.setViewportSize({width: 375, height: 812});
        await page.locator("[data-page=search]").click();
        const field = page.locator("#search-input");
        await field.fill("lighthouse");
        await page.locator(".search-filter input").check();
        const nav = await page.locator(".primary-nav").boundingBox();
        const box = await field.boundingBox();
        assert.ok(box.y + box.height <= nav.y && nav.y - box.y - box.height < 20);
        await page.locator(".search-input-row button").click();
        await page.waitForURL(search);
        assert.equal(await field.inputValue(), "lighthouse");
        assert.ok(await page.locator(".search-filter input").isChecked());
        if (process.env.STUDIO_ARTIFACTS) {
            await page.screenshot({path: process.env.STUDIO_ARTIFACTS + "/" + engine.name() + "-search.png"});
        }
        await field.focus();
        await page.evaluate(() => {
            Object.defineProperty(visualViewport, "height", {value: 400, configurable: true});
            visualViewport.dispatchEvent(new Event("resize"));
            window.scrollTo(0, document.body.scrollHeight);
        });
        const bar = await page.locator(".bottom-search").boundingBox();
        const last = await page.locator(".entry-item").last().boundingBox();
        assert.ok(Math.abs(bar.y + bar.height - 400) < 1 && last.y + last.height <= bar.y);
        await page.evaluate(() => {
            delete visualViewport.height;
            visualViewport.dispatchEvent(new Event("resize"));
        });
        await page.setViewportSize({width: 1280, height: 800});
        const titles = page.locator(".item-title a");
        assert.deepEqual((await titles.allTextContents()).map(s => s.trim()), ["Lighthouse journal", "Visible article 8"]);
        assert.equal(await titles.first().locator("mark").innerText(), "Lighthouse");
        assert.equal(await page.locator(".item-preview mark").innerText(), "lighthouse");
        await titles.first().click();
        await page.locator(".next-article").click();
        await page.locator(".entry-header h1").filter({hasText: "Visible article 8"}).waitFor();
        await page.locator("[data-reader-back]").click();
        await page.waitForURL(search);
        await page.locator("#search-input").waitFor();
        assert.equal(await titles.count(), 0);

        await page.setViewportSize({width: 375, height: 812});
        await page.emulateMedia({colorScheme:"dark"});
        await page.goto(base + "/unread?offset=60");
        const recent = page.locator("[data-recent-history]");
        await recent.waitFor();
        const filters = page.locator(".unread-categories");
        assert.equal(await filters.count(), 0);
        assert.ok((await page.locator(".unread-hero").boundingBox()).y < (await page.locator(".article-list-heading").boundingBox()).y);
        assert.equal(await page.locator(".unread-counter").innerText(), "0");
        assert.deepEqual((await titles.allTextContents()).map(s => s.trim()), [
            "Visible article 8", "Lighthouse journal", "Visible article 1", "Visible article 2", "Visible article 3",
        ]);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await titles.first().click();
        await page.waitForURL("**/history/entry/*");
        await page.locator("[data-reader-back]").click();
        await recent.waitFor();

        const unread = page.locator(".hide-read-items .item-status-unread");
        async function restore() {
            const item = recent.locator(".entry-item").first();
            await item.locator("summary").click();
            await item.locator("[data-toggle-status]").click();
            await unread.waitFor();
            await filters.waitFor();
        }
        await restore();
        await page.keyboard.press("j");
        await page.keyboard.press("m");
        await recent.waitFor();
        await restore();
        await page.keyboard.press("Shift+A");
        await recent.waitFor();
        await restore();
        const swipe = () => unread.evaluate(item => window.Studio.swipe(item, -100));
        await swipe();
        await page.locator(".studio-toast button").click();
        await unread.waitFor();
        await swipe();
        await recent.waitFor();
        assert.deepEqual(errors, []);
        console.log("PASS", engine.name());
    } finally {
        await browser.close();
    }
}
