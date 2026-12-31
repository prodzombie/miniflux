import assert from "node:assert/strict";

globalThis.Studio = { t: english => english };
await import("../internal/ui/static/js/studio_offline.js");
const { operation } = Studio.offlineHelpers;

Deno.test("read and star commands keep their original retry token", () => {
    const body = {id: 42, status: "read", starred: true, token: "original"};
    assert.deepEqual(operation("state", body, null, "retry"), {action: "state", body});
});

Deno.test("offline edits include their base version and a stable conflict key", () => {
    const note = {kind: "note", key: "my-note", value: {body: "edited"}};
    const queued = operation("put", note, {updated: "v1"}, "edit-1");
    assert.equal(queued.body.expected_note_updated, "v1");
    assert.equal(queued.body.conflict_key, "edit-1");
    assert.deepEqual(operation("put", queued.body, {updated: "v2"}, "edit-2"), queued);
    const removal = operation("remove", {kind: "note", key: "my-note"}, {updated: "v1"}, "delete-1");
    assert.equal(removal.body.expected_note_updated, "v1");
});

Deno.test("progress writes omit note conflict metadata", () => {
    const body = {kind: "progress", key: "42", value: {percent: 60}};
    assert.deepEqual(operation("put", body, null, "progress-1").body, {...body, token: "progress-1"});
});
