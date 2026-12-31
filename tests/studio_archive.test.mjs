import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../internal/ui/static/js/studio_archive.js", import.meta.url), "utf8");
const pages = {};
const Studio = {
  t: english => english,
  register: (id, title, run) => { pages[id] = run; },
  ready: () => {},
  timezone: "Europe/Rome",
};
const helpers = "articleDiff, duplicateGroups, rabbitLinks, installment, autoSeries, newParts, utcInstant";
const {articleDiff, duplicateGroups, rabbitLinks, installment, autoSeries, newParts, utcInstant} =
  Function("window", "return " + source.slice(source.indexOf("(() =>")).replace(/\}\)\(\);\s*$/, "return {" + helpers + "}})()"))({Studio});

Deno.test("Registers six archive views", () => {
  assert.deepEqual(Object.keys(pages), ["duplicates", "diff", "rabbit", "series", "past", "editions"]);
});

Deno.test("A diff preserves both original texts, including large and multilingual changes", () => {
  for (const [before, after] of [
    ["a a b a", "b a a"], ["", "Hello"], ["Gli anni 20.", "Gli anni 30."], ["雪 ☀️", "雪 🌙"],
    ["first " + "old ".repeat(2000), "first " + "new ".repeat(2000)],
  ]) {
    const diff = articleDiff(before, after);
    assert.equal(diff.filter(x => x.type !== "ins").map(x => x.text).join(""), before);
    assert.equal(diff.filter(x => x.type !== "del").map(x => x.text).join(""), after);
  }
  assert.deepEqual(articleDiff("one two", "one three").map(x => x.type), ["same", "del", "ins"]);
});

Deno.test("Duplicate clusters join via shared fingerprints and respect ignored entries", () => {
  const entries = [
    {id: 1, canonical: "a"}, {id: 2, canonical: "a", digest: "x"}, {id: 3, digest: "x"}, {id: 4},
  ];
  assert.deepEqual(duplicateGroups(entries, {}), [entries.slice(0, 3)]);
  assert.deepEqual(duplicateGroups(entries, {2: {ignore: true}}), []);
});

Deno.test("Graph links include outgoing links, backlinks, tags and author", () => {
  const a = {id: 1, url: "a", links: ["b"], author: "Rosa", tags: ["Arte"]};
  const b = {id: 2, url: "b", links: ["a"], author: "rosa", tags: ["arte"]};
  assert.deepEqual(rabbitLinks(a, [a, b]), [{entry: b, reasons: ["out", "in", "author", "tag"]}]);
});

Deno.test("Series order and new installments use Roman and Arabic numbers per feed", () => {
  assert.equal(installment("A Typology of Monarchy, Part I: Kingship").number, 1);
  assert.equal(installment("Test (XIV)").number, 14);
  assert.equal(installment("Test part IIII"), null);
  const groups = autoSeries([
    {id: 1, feed_id: 1, title: "Test parte IV"},
    {id: 2, feed_id: 1, title: "Test #2"},
    {id: 3, feed_id: 2, title: "Test #3"},
  ]);
  assert.deepEqual(groups.get("1:test").ids, [2, 1]);
  assert.deepEqual(newParts({source: "1:test", seen: [2]}, groups), [1]);
});

Deno.test("Archive timestamps follow the account time zone and daylight saving time", () => {
  assert.equal(utcInstant("2026-07-01T10:00"), "2026-07-01T08:00:00.000Z");
  assert.equal(utcInstant("2026-01-01T10:00"), "2026-01-01T09:00:00.000Z");
  assert.throws(() => utcInstant("2026-03-29T02:30"));
});
