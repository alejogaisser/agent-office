// N8B-B2: Codex sessions are shown next to Claude's. What is left of the presentation module is the one question
// about the tool: `provider` decides, never the id, and without it (or with an unknown value) it is Claude.
import assert from "node:assert/strict";
import * as presentation from "../ui/src/session-presentation.ts";

const { providerLabel, providerOf } = presentation;

assert.equal(providerOf({}), "claude");
assert.equal(providerOf({ provider: undefined }), "claude");
assert.equal(providerOf({ provider: "claude" }), "claude");
assert.equal(providerOf({ provider: "otro" }), "claude");
assert.equal(providerOf({ provider: "codex" }), "codex");
assert.equal(providerOf({ id: "codex:11111111-1111-4111-8111-111111111111" }), "claude", "the id prefix is not asked");
assert.equal(providerLabel("claude"), "Claude");
assert.equal(providerLabel("codex"), "Codex");
assert.deepEqual(Object.keys(presentation).sort(), ["providerLabel", "providerOf"], "nothing filters sessions or deltas");
console.log("Codex presentation checks passed");
