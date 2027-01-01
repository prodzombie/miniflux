import {test} from "node:test";
import assert from "node:assert/strict";
const sent = [];
let enabled = false;
globalThis.Studio = {ready:true,article:{textContent:"hello world"},pref:()=>enabled,write:async (_,row)=>sent.push(row)};
globalThis.window = {addEventListener() {}};
globalThis.document = {addEventListener() {},querySelector:()=>null};
await import("../internal/ui/static/js/reader_statistics.js");

test("only opted-in active time counts and a completion is only recorded once", () => {
    const advance = n => {for (let i=0;i<n;i++) Studio.record(1,Date.now(),true);};
    advance(20);
    assert.equal(sent.length,0);
    enabled = true;
    advance(30);
    assert.deepEqual(sent.map(r=>[r.seconds,r.completed]),[[5,true],[10,false]]);
    const totals = Studio.stats(sent.map(r=>({...r,entry_id:1,day:"2026-01-02",completed:true})));
    assert.equal(totals.finished.size,1);
    assert.equal(totals.total,15);
});
