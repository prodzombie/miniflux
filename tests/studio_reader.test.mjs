import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

globalThis.Studio = {
    t: english => english,
    register() {},
    pref: (_, fallback) => fallback,
};
await import("../internal/ui/static/js/studio_reader.js");
const { tokenize, anchor, locate, language } = Studio.readerHelpers;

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


Deno.test("a paragraph bookmark follows the same passage across insertions", () => {
    const paragraphs = ["First","Repeated","Second","Repeated","End"];
    const mark = anchor(paragraphs,3);
    assert.equal(locate(["More","More",...paragraphs],mark),5);
    assert.equal(locate(["First","Changed","End"],mark),-1);
    assert.equal(locate(paragraphs,{paragraph:2,excerpt:"Sec"}),2);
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

