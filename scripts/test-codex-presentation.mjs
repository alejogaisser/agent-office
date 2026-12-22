import assert from "node:assert/strict";
import { visibleDelta, visibleSnapshot } from "../ui/src/session-presentation.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const legacy = { id: uuid, title: "Claude" };
const codex = { id: "codex:" + uuid, title: "Codex", provider: "codex" };
const legacyCodex = { ...codex, provider: undefined };
const agent = { id: "main" };
const empty = {
  sessionsUpserted: [],
  sessionsRemoved: [],
  agentsUpserted: [],
  agentsRemoved: [],
  spawned: [],
  handoffs: [],
};
const mixed = { generatedAt: 1, sessions: [legacy, codex], error: null };

assert.deepEqual(visibleSnapshot(mixed), { ...mixed, sessions: [legacy] });
assert.equal(mixed.sessions.length, 2);
assert.deepEqual(visibleSnapshot({ ...mixed, sessions: [legacy, legacyCodex] }).sessions, [legacy]);

const codexOnly = {
  ...empty,
  sessionsUpserted: [codex],
  sessionsRemoved: [codex.id],
  agentsUpserted: [[codex.id, agent]],
  agentsRemoved: [[codex.id, agent.id]],
};
assert.equal(visibleDelta(codexOnly), null);

const claudeOnly = {
  ...empty,
  sessionsUpserted: [legacy],
  sessionsRemoved: [legacy.id],
  agentsUpserted: [[legacy.id, agent]],
  agentsRemoved: [[legacy.id, agent.id]],
};
const mixedDelta = {
  ...empty,
  sessionsUpserted: [...claudeOnly.sessionsUpserted, ...codexOnly.sessionsUpserted],
  sessionsRemoved: [...claudeOnly.sessionsRemoved, ...codexOnly.sessionsRemoved],
  agentsUpserted: [...claudeOnly.agentsUpserted, ...codexOnly.agentsUpserted],
  agentsRemoved: [...claudeOnly.agentsRemoved, ...codexOnly.agentsRemoved],
};
assert.deepEqual(visibleDelta(mixedDelta), claudeOnly);
assert.deepEqual(visibleDelta(claudeOnly), claudeOnly);
console.log("Codex presentation gate passed");
