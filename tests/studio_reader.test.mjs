import assert from "node:assert/strict";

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
