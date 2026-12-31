import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./js/reading.js", import.meta.url), "utf8");
const root = "https://example.org/reader/";
const list = root + "search?q=sea%20blue&offset=60&unread=1";
const article = root + "search/entry/1?q=sea+blue&unread=1";
const next = root + "search/entry/2?q=sea+blue&unread=1";
const fallback = root + "unread";

function link(href, selector) {
    return { href, origin: new URL(href).origin, matches: s => s.split(", ").includes(selector) };
}

function tab() {
    const storage = new Map();
    const sessionStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
    };
    function load(href, blocked = false) {
        const back = href === list ? null : link(fallback, ".reader-bar [data-reader-back]");
        const listeners = {};
        const addEventListener = (name, handler) => { listeners[name] = handler; };
        let scroll;
        const page = {
            URL, location: new URL(href),
            document: { querySelector: () => back, addEventListener },
            window: { scrollY: 410, addEventListener, scrollTo: (x, y) => { scroll = y; } },
            get sessionStorage() {
                if (blocked) throw new Error("Storage is disabled");
                return sessionStorage;
            },
        };
        runInNewContext(script, page);
        return {
            back,
            navigate: page.rememberReadingOrigin,
            click: (anchor, options = {}) => listeners.click({ target: { closest: () => anchor }, ...options }),
            show: () => {
                listeners.pageshow?.();
                return scroll;
            },
        };
    }
    return { load, storage };
}

const firstLink = link(article, ".items .entry-item .item-title a");

test("the reader preserves the query, offset and scroll across taps and keyboard navigation", () => {
    const { load, storage } = tab();
    load(list).click(firstLink);
    const first = load(article);
    assert.equal(first.back.href, list);
    first.navigate(link(next, ".reader-bar a[data-page]"));
    const second = load(next);
    assert.equal(second.back.href, list);
    second.click(link(article, ".reader-bar a[data-page]"));
    const previous = load(article);
    assert.equal(previous.back.href, list);
    previous.click(previous.back);
    assert.equal(load(list).show(), 410);
    assert.equal(storage.size, 0);
});

test("direct links, modified clicks and disabled storage preserve the default back link", () => {
    const { load } = tab();
    assert.equal(load(article).back.href, fallback);
    load(list).navigate(firstLink);
    assert.equal(load(next).back.href, fallback);
    for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) {
        load(list).click(firstLink, { [modifier]: true });
        assert.equal(load(article).back.href, fallback);
    }
    load(list).navigate(firstLink);
    assert.equal(load(article, true).back.href, fallback);
    load(list, true).navigate(firstLink);
});

test("invalid or cross-origin reading history cannot replace the back link", () => {
    const { load, storage } = tab();
    for (const value of [
        "{", "null",
        JSON.stringify({ list: "https://elsewhere.example/", destination: article, scroll: 42 }),
        JSON.stringify({ list, destination: article, scroll: -1 }),
    ]) {
        storage.set("miniflux.readingOrigin", value);
        assert.equal(load(article).back.href, fallback);
    }
});
