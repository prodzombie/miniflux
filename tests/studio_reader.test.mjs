import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

globalThis.Studio = {
    t: english => english,
    register() {},
    ready() {},
    pref: (_, fallback) => fallback,
};
await import("../internal/ui/static/js/studio_reader.js");
const { tokenize, locateQuote, language } = Studio.readerHelpers;

Deno.test("code highlighting preserves every character across supported languages", () => {
    const fixtures = {
        go: "func main() {\n\tfmt.Println(\"<script>\")\n}",
        js: "const x = '<img src=x>'; // comment",
        ts: "interface Item { id: number }",
        python: "def f():\n    return 'hello'",
        bash: "if true; then echo $HOME; fi",
        sql: "SELECT * FROM table WHERE id = 5;",
        zig: "pub fn main() void {}",
        rust: "let x = 1; // comment",
        json: '{"title":"hello","enabled":true}',
        yaml: "items:\n  - example",
    };
    for (const [lang, text] of Object.entries(fixtures)) {
        const tokens = tokenize(text, lang);
        assert.equal(tokens.map(([, value]) => value).join(""), text);
        assert.ok(tokens.some(([type]) => type), lang);
    }
    assert.deepEqual(tokenize("<script>", "unknown"), [["", "<script>"]]);
    assert.equal(language({dataset: {}, className: "language-typescript"}), "ts");
});

Deno.test("quote context survives edits and missing passages become orphans", () => {
    const anchor = {quote: "second", prefix: "the ", suffix: " quote", start: 0};
    const text = "second in line, then the second quote";
    assert.equal(locateQuote(text, anchor), text.lastIndexOf("second"));
    assert.equal(locateQuote("changed text", anchor), -1);
    assert.equal(locateQuote("a a a", {quote: "a", start: 2}), 2);
});

Deno.test("article swipes navigate while custom directions and off are respected", async () => {
    const result = [];
    globalThis.goToPage = page => result.push(page);
    Studio.snooze = id => result.push(id);
    await Studio.swipe({dataset: {id: "7"}}, -80, true);
    await Studio.swipe({dataset: {id: "7"}}, 80, true);
    Studio.pref = name => name === "listLeft" ? "snooze" : "off";
    await Studio.swipe({dataset: {id: "7"}}, -80);
    await Studio.swipe({dataset: {id: "7"}}, 80);
    assert.deepEqual(result, ["next", "previous", 7]);
});

Deno.test("undo reverses only the last swipe and does not consult the activity log", async () => {
    const calls = [];
    const control = {dataset: {value: "unstar"}, isConnected: true};
    const item = {dataset: {id: "7"}, querySelector: () => control};
    let undo;
    Studio.pref = name => name === "listLeft" ? "star" : "undo";
    Studio.set = async (id, value) => calls.push([id, value.starred]);
    Studio.toast = (_, label, fn) => { if (label === "Undo") undo = fn; };
    globalThis.setStarredButtonState = (button, value) => { button.dataset.value = value; };
    await Studio.swipe(item, -80);
    assert.equal(control.dataset.value, "star");
    await undo();
    assert.equal(control.dataset.value, "unstar");
    await Studio.swipe(item, 80);
    assert.deepEqual(calls, [[7, true], [7, false]]);
});

Deno.test("touch navigation ignores taps, multitouch and active text selections", async () => {
    const source = await readFile(new URL("../internal/ui/static/js/touch_handler.js", import.meta.url), "utf8");
    const swipes = [];
    let selection = "";
    const window = {
        Studio: { swipe: (_, distance, article) => swipes.push([distance, article]) },
        getSelection: () => selection,
    };
    const target = { closest: () => null, classList: { contains: () => true }, style: {} };
    const document = { querySelector: () => target };
    const handler = runInNewContext(source + "\nnew TouchHandler()", { window, document });
    const touch = clientX => ({ clientX, clientY: 10, target });
    const event = (...xs) => ({ target, touches: xs.map(touch), preventDefault() {} });

    handler.onItemTouchStart(event(180));
    handler.onItemTouchEnd(event());
    handler.onContentTouchStart(event(180));
    handler.onContentTouchEnd(event());
    handler.onItemTouchStart(event(180));
    handler.onItemTouchMove(event(70));
    handler.onItemTouchMove(event(70, 180));
    handler.onItemTouchEnd(event());
    handler.onContentTouchStart(event(180));
    handler.onContentTouchMove(event(70));
    selection = "selected text";
    handler.onContentTouchEnd(event());
    assert.deepEqual(swipes, []);

    selection = "";
    handler.onContentTouchStart(event(180));
    handler.onContentTouchMove(event(70));
    handler.onContentTouchEnd(event());
    handler.onItemTouchStart(event(70));
    handler.onItemTouchMove(event(180));
    handler.onItemTouchEnd(event());
    assert.deepEqual(swipes, [[-110, true], [110, undefined]]);
});

Deno.test("tracking requires explicit consent and discards pending seconds on withdrawal", () => {
    const calls = [];
    let consent = false;
    Studio.pref = name => name === "tracking" && consent;
    Studio.prefer = (_, value) => { consent = value; };
    Studio.activity = async (...args) => calls.push(args);
    Studio.id = 42;
    const { record, flushActivity } = Studio.readerHelpers;
    const time = Date.parse("2026-03-29T00:59:58Z");

    record(time, true);
    flushActivity();
    assert.deepEqual(calls, []);
    Studio.toggleTracking(true);
    record(time, true);
    Studio.toggleTracking(false);
    flushActivity();
    assert.deepEqual(calls, []);

    Studio.toggleTracking(true);
    for (let i = 0; i < 7; i++) record(time + i * 1000, true);
    flushActivity();
    assert.deepEqual(calls, [
        [42, 2, false, "2026-03-29T00:59:58.000Z"],
        [42, 5, true, "2026-03-29T01:00:00.000Z"],
    ]);
    record(time + 7000, true);
    consent = false;
    flushActivity();
    assert.equal(calls.length, 2);
});

Deno.test("Markdown preserves multiline quotes, tags and the reader's note", () => {
    const markdown = Studio.readerHelpers.markdown({
        title: "Test", url: "https://example.invalid/", quote: "First\nSecond",
        body: "A **note**", tags: ["Due parole", "Città"],
    });
    assert.equal(markdown, "## Test\n\nhttps://example.invalid/\n\n> First\n> Second\n\nA **note**\n\n#Due_parole #Città");
});
