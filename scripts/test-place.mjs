#!/usr/bin/env node
// ADR 0038 (tramo 6): a task with several sessions is one place (ui/src/task-place.ts, store.ts, session-edges.ts).
// Pure, no browser: bundles those files with the esbuild that Vite brings, and the real layout of the scene with its
// baked recipes. Synthetic data only, in the shape of `crates/office-core/src/model.rs`. The answer to a permission goes
// through the real panel, control and chat over a tiny DOM, up to the argument of the command.
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-place.mjs        (or `npm run test:place` from ui/)
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid } from "../ui/src/scene/baked/grid.mjs";
import { CHAIN, chain } from "./opencode-chain.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;
const check = async (name, fn) => {
  try {
    const note = await fn();
    console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
/** One that is known to fail, with the reason: it does not turn the group red, and it says when it passes. */
const pending = async (name, why, fn) => {
  try {
    await fn();
  } catch (e) {
    console.log(`PENDING ${name}: ${e.message} (${why})`);
    return;
  }
  failed = true;
  console.log(`FAIL ${name}: ya pasa, sacale la marca de pendiente`);
};
const eq = assert.deepStrictEqual;
const ok = assert.ok;

const esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
const dir = mkdtempSync(join(tmpdir(), "test-place-"));
const src = (file) => JSON.stringify(join(root, "ui/src", file));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export * from ${src("task-place.ts")};`,
  `export { Store } from ${src("store.ts")};`,
  `export * from ${src("snapshot-loader.ts")};`,
  `export { edgeModel, taskInputs } from ${src("session-edges.ts")};`,
  `export { taskNames } from ${src("session-name.ts")};`,
  `export { cornerModel, hhmm, islandCard, waitDialog, when, worldModel } from ${src("view-models.ts")};`,
  `export { ControlUi } from ${src("control.ts")};`,
  `export { mcpServer, permDetail, permSummary, visible } from ${src("perm-card.ts")};`,
  `export { Panel } from ${src("panel.ts")};`,
  `export { IslandCard } from ${src("island-card.ts")};`,
  `export { ClickGuard, follow, GUARD_MS, placed } from ${src("click-guard.ts")};`,
  `export { createChat } from ${src("chat.ts")};`,
  `export { StoryFeed } from ${src("story-feed.ts")};`,
  `export { dismissTask } from ${src("ipc.ts")};`,
  `export { createIsland, hubModels, isHub, layoutStats, makeRoute } from ${src("scene/voxel-layout.ts")};`,
  `export { recipeId } from ${src("scene/voxel-recipes.ts")};`,
  `export { buildRoleBatch } from ${src("scene/voxel-mesh-batch.ts")};`,
  `export { voxelKinds } from ${src("scene/voxel-materials.ts")};`,
].join("\n"));
const out = join(dir, "place.mjs");

// ---- the least DOM that the panel, the control, the chat and the card ask for, and the commands they send ----
let focused = null;
class Node0 {
  constructor(tag = "") { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attrs = {}; this.on = {}; const vars = {}; this.style = { getPropertyValue: (k) => vars[k] ?? "", setProperty: (k, v) => { vars[k] = v; } }; this.parent = null; this.className = ""; this.scrollTop = this.scrollHeight = this.offsetHeight = 0; this.clientHeight = 150; }
  append(...nodes) { for (const n of nodes) if (n instanceof Node0) n.parent = this; this.children.push(...nodes); }
  replaceChildren(...nodes) { for (const c of this.children) if (c instanceof Node0) c.parent = null; this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  before(node) { node.remove(); node.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this), 0, node); }
  get isConnected() { return page.contains(this); }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  getAttribute(k) { return k === "data-fid" ? this.dataset.fid ?? null : this.attrs[k] ?? null; }
  get classList() {
    const set = (c, on) => { this.className = [...this.className.split(" ").filter((x) => x && x !== c), ...(on ? [c] : [])].join(" "); };
    return { add: (c) => set(c, true), remove: (c) => set(c, false), toggle: set };
  }
  /** Lists of `tag.class#id[data-fid="x"]`; of what is inside of something, only the last part. */
  matches(sel) {
    return sel.split(",").some((one) => one.trim().split(/ (?![^[]*\])/).at(-1).match(/[.#]?[\w-]+|\[.*\]/g).every((x) =>
      x[0] === "." ? this.className.split(" ").includes(x.slice(1)) : x[0] === "#" ? this.id === x.slice(1)
        : x[0] === "[" ? (x.includes("=") ? x === `[data-fid="${this.dataset.fid}"]` : this.dataset.fid !== undefined) : this.tagName === x.toUpperCase()));
  }
  get previousElementSibling() { return this.parent.children[this.parent.children.indexOf(this) - 1]; }
  /** `box` is left, top, width and height inside of what scrolls. */
  getBoundingClientRect() {
    const [left, y, width, height] = this.box ?? [0, 0, 0, 0], top = y - (this.parent?.scrollTop ?? 0);
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  querySelectorAll(sel) { return [...this.all()].filter((n) => n !== this && n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { if (!this.disabled && (this.tabIndex !== undefined || ["BUTTON", "INPUT"].includes(this.tagName))) focused = this; }
  click() { if (!this.disabled) for (const fn of this.on.click ?? []) fn({}); }
  *all() { yield this; for (const c of this.children) if (c instanceof Node0) yield* c.all(); }
  get text() { return [this.textContent ?? "", ...this.children.map((c) => (c instanceof Node0 ? c.text : String(c)))].join(""); }
}
const sent = [];
const page = new Node0("body");
globalThis.HTMLElement = Node0;
globalThis.HTMLPreElement = class { static [Symbol.hasInstance](n) { return n.tagName === "PRE"; } };
globalThis.CSS = { escape: (s) => s };
globalThis.document = {
  createElement: (tag) => Object.assign(new Node0(tag), tag === "canvas" ? { getContext: () => ({ fillRect() {} }) } : {}), createElementNS: (_, tag) => new Node0(tag),
  createTextNode: (text) => Object.assign(new Node0(), { textContent: text }), getElementById: () => null, hidden: false,
  /** What had the focus loses it when it leaves the page. */
  get activeElement() { return page.contains(focused) ? focused : page; },
};
globalThis.matchMedia = () => ({ matches: true });
globalThis.location = { search: "" };
globalThis.window = Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke: async (cmd, args) => { sent.push([cmd, args]); return true; } } });

await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")], loader: { ".css": "empty" }, define: { "import.meta.env.DEV": "false" } });
const p = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });
const { Store } = p;

// ---- data ----
const MIN = 60_000;
const NOW = 1_800_000_000_000;
const CLAUDE = { id: "claude", label: "Claude", informs: ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"] };
const CODEX = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const OTHER = { id: "otra", label: "Otra", informs: ["status", "subagents", "tokens", "model", "waits"] };
const CX = "codex:00000000-0000-4000-8000-000000000001";
const CX2 = "codex:00000000-0000-4000-8000-000000000002";
const CL = "11111111-1111-4111-8111-111111111111";
const CL2 = "22222222-2222-4222-8222-222222222222";
const T = "task:1f0c9a5be2d47733";
const T2 = "task:2f0c9a5be2d47733";
const MAIN = { key: "main", label: "Main", color: "#fff", team: null, room: "boss" };
const role = (key, team = "software") => ({ key, label: `L-${key}`, color: "#0f0", team, room: key });
const agent = (id, r = MAIN, o = {}) => ({
  id, parentId: id === "main" ? null : "main", role: r, description: null, activity: "done", toolName: null, target: null,
  activitySince: NOW - 10 * MIN, startedAt: NOW - 20 * MIN, lastActivityAt: NOW - 10 * MIN,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null, spawnDepth: 1, countedTenths: 10_000, ...o,
});
const session = (id, tool, startedAt, o = {}, agents = []) => ({
  id, title: "PRIV-title", displayName: null, project: "relevo", cwd: "", gitBranch: null, status: "idle", wait: null, waitDetail: null,
  source: "mtime", tool, startedAt, lastActivityAt: startedAt + 5 * MIN, archivedDone: 0, activeTeams: [],
  agents: [agent("main", MAIN, { activity: "sleeping", startedAt, model: tool === CODEX ? "gpt-6.2-sol" : "claude-opus-5-5" }), ...agents], ...o,
});
const leg = (s, startedAt, endedAt, o = {}) => ({
  sessionId: s.id, tool: { id: s.tool.id, label: s.tool.label }, model: s.agents[0].model, startedAt, endedAt, partial: false, ...o,
});
const place = (sessions, holderId, legs = [], o = {}) => ({
  id: T, name: "quota-relevo", branch: "alejo/quota", project: { id: "proj:1", name: "agent-office", hint: "dev" },
  startedAt: Math.min(...sessions.map((s) => s.startedAt)), holderId, sessionIds: sessions.map((s) => s.id), legs, moreLegs: 0, ...o,
});
const within = (id, s) => ({ ...s, placeId: id });
const launchedBy = (sessionId, agentId, s) => ({ ...s, launchedBy: { sessionId, agentId } });
const snap = (sessions, places) => structuredClone({ generatedAt: NOW, sessions, ...(places ? { places } : {}), error: null });
const delta = (o) => structuredClone({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], ...o });
/** A session as a delta brings it: the header, and its agents apart. */
const arrive = (...sessions) => ({
  sessionsUpserted: sessions.map((s) => ({ ...s, agents: [] })), agentsUpserted: sessions.flatMap((s) => s.agents.map((a) => [s.id, a])),
});
const opened = (sessions, places) => {
  const store = new Store();
  store.load(snap(sessions, places));
  return store;
};
const world = (store) => p.taskWorld(store.selectedTask(), NOW);
const arrows = (store) => {
  const m = p.edgeModel(p.taskInputs(store.tasks().values()), store.selectedTaskId);
  return [...m.left, ...m.right].map((a) => a.sessionId);
};
const island = (w, id) => w.islands.find((i) => i.agentId === id);
const texts = (v) => (Array.isArray(v) ? v.flatMap(texts) : v && typeof v === "object"
  ? Object.entries(v).flatMap(([k, x]) => (["sessionId", "agentId", "parentId", "activeAgentId", "islandId", "id", "source", "order", "moreLeftId", "moreRightId"].includes(k) ? [] : texts(x)))
  : typeof v === "string" ? [v] : []);

const working = { status: "working", lastActivityAt: NOW };
const closed = { status: "closed" };
const codex = within(T, session(CX, CODEX, NOW - 60 * MIN, {}, [agent("a1", role("software-architect"), { model: "gpt-6.2-sol" })]));
const claude = within(T, session(CL, CLAUDE, NOW - 30 * MIN, working, [agent("a1", role("software-architect")), agent("b1", role("software-engineer"), { activity: "writing" })]));
const lone = session(CL2, CLAUDE, NOW - 10 * MIN, { ...working, project: "otra", placeId: CL2 });

/** Another session launched through Orca by the Engineer of `claude`. */
const worker = (o = {}, by = "b1") => launchedBy(CL, by, within(T, session(CX2, OTHER, NOW - 5 * MIN, { ...working, ...o }, [agent("w1", role("software-test-engineer"))])));

const REL = `@${CL}/main`;

// ---- one place ----
await check("place.one", () => {
  const paused = { status: "waiting", wait: { reason: "finished", since: NOW - 5 * MIN } };
  const pair = [{ ...codex, ...paused }, { ...claude, ...paused }];
  const places = [place(pair, CL)];
  const store = opened([...pair, lone], places);
  eq(store.tasks().size, 2);
  eq(store.selectedTaskId, CL2, "the one that works");
  eq(arrows(store), [T], "one arrow");
  const bar = p.taskBar(store.tasks().values(), store.selectedTaskId, NOW);
  eq(bar.paused, [{ sessionId: T, title: "quota-relevo", meta: "Claude · en pausa hace 5 m" }]);
  store.select(T);
  const w = world(store);
  eq([w.sessionId, w.title, w.islands.filter((i) => i.team === p.RELAY_TEAM).length], [T, "quota-relevo", 1]);
  const [input] = p.taskInputs([store.selectedTask()]);
  eq([input.title, input.detail, input.toolLabel, input.startedAt], ["quota-relevo", "agent-office", "Claude", codex.startedAt]);
});

await check("place.state", () => {
  const wait = (reason) => ({ status: "waiting", wait: { reason, since: NOW - MIN } });
  const of = (a, b, holder = CL, c = []) => p.taskState(opened([{ ...codex, ...a }, { ...claude, ...b }, ...c], [place([codex, claude, ...c], holder)]).tasks().get(T));
  eq(of(wait("permission"), working), "permission", "of the one that does not have it");
  eq(of(wait("question"), working), "question");
  eq(of(working, wait("finished")), "working", "it is not paused while another one works");
  eq(of({}, wait("finished")), "paused");
  eq(of(wait("finished"), closed), "paused", "who had it is gone: the paused one can still be reached");
  eq(of(wait("finished"), { status: "idle" }), "paused");
  eq(of({}, { status: "idle" }), "idle");
  const agentOf = (o) => [launchedBy(CL, "main", within(T, session(CX2, OTHER, NOW - 5 * MIN, o)))];
  eq(of({}, { status: "idle" }, CL, agentOf(wait("finished"))), "idle", "a launched one that finished does not pause the task");
  eq(of({}, wait("finished"), CL, agentOf(working)), "working");
  eq(of({}, wait("finished"), CL, agentOf(wait("permission"))), "permission");
});

// ---- the handover ----
const grids = p.buildRoleBatch(p.voxelKinds, (id) => decodeGrid(readFileSync(join(root, `ui/src/scene/baked/roles/${id}.rle`))));
const byId = new Map(grids.recipes.map((r) => [r.id, r]));
/** What `setWorld` does with the islands: hubs first, parents before children, the placed ones stay. */
function layOut(w, islands = new Map()) {
  const all = [w.main, ...p.hubModels(w.main, w.islands), ...w.islands];
  const ids = new Set(all.map((i) => i.agentId));
  eq(ids.size, all.length, "two islands share an id");
  for (const id of [...islands.keys()]) if (!ids.has(id)) islands.delete(id);
  while (all.length) {
    const at = all.findIndex((i) => !i.parentId || islands.has(i.parentId) || !ids.has(i.parentId));
    const [i] = all.splice(Math.max(0, at), 1);
    const recipe = byId.get(p.isHub(i.agentId) ? "plaza" : p.recipeId(i.roleKey, i.agentId === "main"));
    islands.set(i.agentId, p.createIsland(islands, i, recipe, 0));
  }
  return islands;
}
const spots = (islands) => Object.fromEntries([...islands].map(([id, i]) => [id, [i.center.x, i.center.z]]));
function crossings(islands) {
  const found = [];
  for (const to of islands.values()) {
    const from = islands.get(to.anchor ?? "");
    if (!from) continue;
    const route = p.makeRoute(from, to);
    for (const other of islands.values()) {
      if (other === from || other === to) continue;
      const { center: c, recipe: r } = other;
      if (route.points.some((q) => Math.abs(q.x - c.x) <= r.halfX && Math.abs(q.z - c.z) <= r.halfZ)) found.push(`${to.model.agentId} por ${other.model.agentId}`);
    }
  }
  return found;
}

await check("place.handoff", () => {
  const before = opened([{ ...codex, ...working }], [place([codex], CX, [leg(codex, NOW - 60 * MIN, null)])]);
  const w0 = world(before);
  const islands = layOut(w0);
  const was = spots(islands);
  before.apply(delta({
    ...arrive({ ...claude, agents: claude.agents.slice(0, 1) }),
    placesUpserted: [place([codex, claude], CL, [leg(codex, NOW - 60 * MIN, NOW - 31 * MIN), leg(claude, NOW - 30 * MIN, null)])],
  }));
  const w1 = world(before);
  eq(w1.sessionId, w0.sessionId, "the scene travels only when this changes");
  const now = spots(layOut(w1, islands));
  for (const [id, at] of Object.entries(was)) eq(now[id], at, `${id} moved`);
  const c = island(w1, REL);
  eq([c.name, c.parentId, c.team, c.timeText, c.tokensText], ["Claude", "main", p.RELAY_TEAM, "30 m", "1k tokens\nopus-5-5 · ahora"]);
  eq(p.recipeId(c.roleKey, false), "refugio");
  eq(p.trailLine(before.selectedTask()), "Recorrido: Codex → Claude");
  eq(before.selected().id, CL, "the corner follows who has it");
  ok(p.cornerModel(before.selected(), null, NOW).sessionText.startsWith("Claude · "));
  eq(p.arrivals(w0, w1, NOW), [{ kind: "spawn", fromAgentId: "main", toAgentId: REL, atMs: NOW }]);
  eq(p.arrivals(w1, w1, NOW), []);
  eq(p.arrivals({ ...w0, sessionId: "x" }, w1, NOW), [], "a world just opened builds nothing");
});

await check("place.roles", () => {
  const w = world(opened([codex, claude], [place([codex, claude], CL)]));
  eq(w.islands.map((i) => [i.agentId, i.parentId]), [
    [REL, "main"], [`@${CL}/role:software-architect`, REL], [`@${CL}/role:software-engineer`, REL],
    ["role:software-architect", "main"],
  ]);
  eq(w.activeAgentId, `@${CL}/role:software-engineer`);
  const t = opened([codex, claude], [place([codex, claude], CL)]).tasks().get(T);
  const ev = { kind: "return", fromAgentId: "b1", toAgentId: "main", atMs: 1 };
  eq(p.taskRelay(t, CL, ev), { ...ev, fromAgentId: `@${CL}/role:software-engineer`, toAgentId: REL });
  eq(p.taskRelay(t, CX, { ...ev, fromAgentId: "a1" }), { ...ev, fromAgentId: "role:software-architect", toAgentId: "main" });
  eq(p.taskRelay(t, CL2, ev), null, "a session of another task");
  // a message goes to a person: the one of that session, as `people` and the card name it
  const eng = `@${CL}/role:software-engineer`;
  const msg = { kind: "message", fromAgentId: "main", toAgentId: "b1", atMs: 1 };
  eq(p.taskRelay(t, CL, msg), { ...msg, fromAgentId: REL, toAgentId: eng, fromPersonId: `@${CL}/main`, toPersonId: `@${CL}/b1` });
  // ADR 0043: a message of the story takes the reports it carries first; nothing else of the story travels
  const said = { sessionId: CL, seq: 1, atMs: 5 };
  eq(p.messageRelays({ ...said, kind: "messaged", fromAgentId: "main", toAgentId: "b1", afterAgentIds: ["t1", "t2"] }), [
    { kind: "relay", fromAgentId: "t1", toAgentId: "b1", atMs: 5 }, { kind: "relay", fromAgentId: "t2", toAgentId: "b1", atMs: 5 }, { kind: "message", fromAgentId: "main", toAgentId: "b1", atMs: 5 },
  ]);
  for (const ev of [{ kind: "handback", fromAgentId: "b1", toAgentId: "main", workedMs: 1 }, { kind: "delegated", fromAgentId: "main", toAgentId: "b1", toRole: "x" }]) eq(p.messageRelays({ ...said, ...ev }), []);
  eq(p.taskCard(t, eng, NOW).agents.map((a) => a.id), island(w, eng).people.map((x) => x.id), "the card and the island say the same persons");
  eq(p.speakerIsland(t, p.speakerRef(CL, "main")), REL);
  eq(p.speakerIsland(t, p.speakerRef(CX, "main")), "main");
  eq(p.speakerIsland(t, p.speakerRef(CL, "b1")), `@${CL}/role:software-engineer`);
  for (const i of [w.main, ...w.islands]) {
    const card = p.taskCard(t, i.agentId, NOW);
    eq([card.islandId, card.statusText], [i.agentId, i.statusText]);
  }
  eq(p.taskCard(t, `@${CL}/role:software-engineer`, NOW).usedModel, null);
  eq(p.taskCard(t, REL, NOW).title, "Claude");
  for (const gone of [`@${CL2}/main`, "@", "@x", "role:nadie"]) eq(p.taskCard(t, gone, NOW), null, gone);
});

// ---- the trail ----
await check("place.trail", () => {
  const h = (min) => p.hhmm(NOW - min * MIN);
  const both = (legs, holder = CL, o = {}) => opened([codex, claude], [place([codex, claude], holder, legs, o)]).tasks().get(T);
  const relay = both([leg(codex, NOW - 60 * MIN, NOW - 31 * MIN), leg(claude, NOW - 30 * MIN, null, { model: null })]);
  eq(p.trailRows(relay, NOW), [
    { tool: "Codex", model: "gpt-6.2-sol", hours: `${h(60)} – ${h(31)}`, mark: null, partial: false },
    { tool: "Claude", model: "sin dato", hours: `desde ${h(30)}`, mark: "ahora", partial: false },
  ]);
  eq(p.trailRows(relay, NOW, CX).length, 1, "the ones of one session");
  const back = [leg(codex, NOW - 60 * MIN, NOW - 40 * MIN), leg(claude, NOW - 39 * MIN, NOW - 20 * MIN), leg(codex, NOW - 19 * MIN, null)];
  eq(p.trailText(both(back, CX)), "Codex → Claude → Codex");
  eq(p.trailText(both(back, CX), 2), "… → Claude → Codex");
  eq(p.trailText(both(back, CX, { moreLegs: 3 })), "… → Codex → Claude → Codex");
  // the corner: as many steps as fit, and the last one always
  eq(p.cornerTrail(both(back, CX)), "Recorrido: Codex → Claude → Codex");
  const four = [leg(claude, NOW - 90 * MIN, NOW - 61 * MIN, { sessionId: CL2 }), ...back];
  eq(p.cornerTrail(both(four, CX)), "Recorrido: … → Codex → Claude → Codex");
  // only another AI makes a way: not another model, another session nor the legs the core left out
  for (const [label, legs] of [
    ["another model", [leg(claude, NOW - 60 * MIN, NOW - 40 * MIN), leg(claude, NOW - 39 * MIN, null, { model: "claude-sonnet-5-5-20261201" })]],
    ["another session", [leg(claude, NOW - 60 * MIN, NOW - 40 * MIN, { sessionId: CL2 }), leg(claude, NOW - 39 * MIN, null)]],
    ["two at once", [leg(claude, NOW - 60 * MIN, null, { sessionId: CL2 }), leg(claude, NOW - 30 * MIN, null)]],
  ]) {
    for (const o of [{}, { moreLegs: 3 }]) {
      const t = both(legs, CL, o);
      eq([p.trailText(t), p.trailLine(t), p.cornerTrail(t)], ["Claude", null, null], label);
      ok(!("place" in p.taskCard(t, "main", NOW)), `${label}: no section on the card`);
    }
  }
  // steps in a row of one AI are one, on the line and on the card
  const joined = both([
    leg(codex, NOW - 90 * MIN, NOW - 61 * MIN),
    leg(claude, NOW - 60 * MIN, NOW - 40 * MIN, { sessionId: CL2, partial: true }),
    leg(claude, NOW - 39 * MIN, null, { model: "claude-sonnet-5-5" }),
  ]);
  eq([p.trailText(joined), p.trailLine(joined)], ["Codex → Claude", "Recorrido: Codex → Claude"]);
  eq(p.trailRows(joined, NOW).map((r) => [r.tool, r.model, r.hours, r.mark, r.partial]), [
    ["Codex", "gpt-6.2-sol", `${h(90)} – ${h(61)}`, null, false],
    ["Claude", "opus-5-5, sonnet-5-5", `desde ${h(60)}`, "ahora", true],
  ]);
  eq(p.trailRows(joined, NOW, CL).map((r) => [r.model, r.hours]), [["sonnet-5-5", `desde ${h(39)}`]], "what one session had of a step");
  eq(p.trailText(both([leg(codex, NOW - 60 * MIN, NOW - 40 * MIN, { tool: { id: "x", label: " " } })], CX)), "Herramienta sin identificar");
});

await check("place.trail-own-hours", () => {
  const h = (min) => p.hhmm(NOW - min * MIN);
  const legs = [
    leg(claude, NOW - 38 * MIN, NOW - 35 * MIN), // one session
    leg(claude, NOW - 34 * MIN, NOW - 11 * MIN, { sessionId: CL2 }), // another of the same AI in between
    leg(claude, NOW - 5 * MIN, NOW - 3 * MIN),
    leg(codex, NOW - 2 * MIN, null),
  ];
  const t = opened([codex, claude], [place([codex, claude], CX, legs)]).tasks().get(T);
  eq(p.trailRows(t, NOW, CL).map((r) => r.hours), [`${h(38)} – ${h(35)}`, `${h(5)} – ${h(3)}`]);
  eq(p.trailRows(t, NOW, CL2).map((r) => r.hours), [`${h(34)} – ${h(11)}`]);
  eq(p.trailRows(t, NOW).map((r) => r.hours), [`${h(38)} – ${h(3)}`, `desde ${h(2)}`], "the way of the task is still one step");
});

// «a la vez» names an AI other than the one that had the task then
await check("place.trail-along", () => {
  const both = (legs, holder) => opened([codex, claude], [place([codex, claude], holder, legs)]).tasks().get(T);
  const chats = [leg(claude, NOW - 90 * MIN, NOW - 40 * MIN), leg(claude, NOW - 80 * MIN, NOW - 60 * MIN, { sessionId: CL2 })];
  const then = both([...chats, leg(codex, NOW - 30 * MIN, null)], CX);
  eq(p.trailRows(then, NOW).map((r) => r.mark), [null, "a la vez", "ahora"], "the two chats did run at once");
  eq(p.trailText(then), "Claude → Codex");
  // the same AI as a later step, while another one had the task
  const beside = both([leg(codex, NOW - 90 * MIN, NOW - 40 * MIN), leg(claude, NOW - 80 * MIN, NOW - 60 * MIN), leg(claude, NOW - 30 * MIN, null)], CL);
  eq(p.trailText(beside), "Codex → Claude, con Claude a la vez");
});

// AC19: what the card of each session's island gets; test:card looks at how it is drawn
await check("place.card", () => {
  const h = (min) => p.hhmm(NOW - min * MIN);
  const kid = worker();
  const legs = [leg(codex, NOW - 60 * MIN, NOW - 31 * MIN, { partial: true }), leg(claude, NOW - 30 * MIN, null, { model: null })];
  const all = [codex, claude, kid];
  const t = opened(all, [place(all, CL, legs, { moreLegs: 4 })]).selectedTask();
  const cx = { tool: "Codex", model: "gpt-6.2-sol", hours: `${h(60)} – ${h(31)}`, mark: null, partial: true };
  const cl = { tool: "Claude", model: "sin dato", hours: `desde ${h(30)}`, mark: "ahora", partial: false };
  eq(p.taskCard(t, "main", NOW).place, { legs: [cx, cl], moreLegs: 4, launched: null });
  eq(p.taskCard(t, REL, NOW).place, { legs: [cl], moreLegs: 0, launched: null }, "the ones left out may not be of this session");
  eq(p.taskCard(t, `@${CX2}/main`, NOW).place, { legs: [], moreLegs: 0, launched: "Lo lanzó L-software-engineer" });
  for (const id of ["role:software-architect", `@${CL}/role:software-engineer`]) ok(!("place" in p.taskCard(t, id, NOW)), id);
  // with nobody but an agent of its own, the middle one has no way to tell
  const near = launchedBy(CX, "main", within(T, session(CX2, OTHER, NOW - 5 * MIN, working)));
  ok(!("place" in p.taskCard(opened([codex, near], [place([codex, near], CX, legs.slice(0, 1))]).selectedTask(), "main", NOW)));
});

await check("place.no-legs", () => {
  const t = opened([codex, claude], [place([codex, claude], CL)]).tasks().get(T);
  eq([p.trailText(t), p.trailLine(t), p.trailRows(t, NOW)], ["sin dato", null, []], "nothing says that the AI changed");
  ok(!("place" in p.taskCard(t, "main", NOW)));
  const w = p.taskWorld(t, NOW);
  eq(island(w, REL).tokensText.split(" · ").at(-1), "ahora");
  ok(!w.elapsedText.includes("ahora"));
});

await check("place.recovered", () => {
  const gone = leg(codex, NOW - 90 * MIN, NOW - 70 * MIN, { sessionId: "codex:gone", partial: true });
  const t = opened([claude], [place([claude], CL, [gone, leg(claude, NOW - 30 * MIN, null)])]).tasks().get(T);
  eq(p.trailLine(t), "Recorrido: Codex → Claude");
  eq(p.trailRows(t, NOW).map((r) => r.partial), [true, false]);
  eq(p.taskWorld(t, NOW).islands.length, 2, "only the agents of the session that is here");
  // a leg without its start says nothing about who worked inside it
  const wide = leg(codex, NOW - 90 * MIN, NOW, { sessionId: "codex:gone", partial: true });
  const inside = opened([claude], [place([claude], CL2, [wide, leg(claude, NOW - 30 * MIN, NOW - 20 * MIN)])]).tasks().get(T);
  ok(!p.trailText(inside).includes("a la vez"));
});

await check("place.parallel", () => {
  const store = opened([{ ...codex, ...working }, claude], [place([codex, claude], CX, [leg(codex, NOW - 60 * MIN, null), leg(claude, NOW - 30 * MIN, null)])]);
  const t = store.selectedTask();
  eq(p.trailLine(t), "Recorrido: Codex, con Claude a la vez");
  eq(p.trailRows(t, NOW).map((r) => r.mark), ["ahora", "a la vez"]);
  const w = world(store);
  eq(island(w, REL).tokensText, "1k tokens\nopus-5-5 · a la vez");
  ok(w.elapsedText.endsWith("· ahora"));
  ok(!texts([w, p.trailRows(t, NOW), p.taskCard(t, REL, NOW)]).some((x) => /lanz/i.test(x)), "says that somebody launched it");
  eq(p.launchedText(t, t.sessions[1]), null);
  // the same once the other one ended
  const over = opened([{ ...codex, ...working }, { ...claude, status: "idle" }], [place([codex, claude], CX, [leg(codex, NOW - 60 * MIN, null), leg(claude, NOW - 30 * MIN, NOW - 20 * MIN)])]);
  eq(p.trailText(over.selectedTask()), "Codex, con Claude a la vez");
  // a tool without state is never said to work
  const mute = { ...claude, tool: { id: "x", label: "X", informs: [] } };
  const quiet = opened([{ ...codex, ...working }, mute], [place([codex, mute], CX)]);
  ok(!/a la vez/.test(island(world(quiet), REL).timeText + island(world(quiet), REL).tokensText));
});

// The core splits the leg of a session when its model changes mid-turn (place.rs `legs`), also while another one runs
// along: that one was never handed the task.
await check("place.parallel-model-change", () => {
  const legs = [leg(codex, NOW - 60 * MIN, NOW - 10 * MIN), leg(claude, NOW - 30 * MIN, null), leg(codex, NOW - 10 * MIN, null, { model: "gpt-6.1-sol" })];
  const t = opened([{ ...codex, ...working }, claude], [place([codex, claude], CX, legs)]).selectedTask();
  eq(p.trailLine(t), "Recorrido: Codex, con Claude a la vez");
  eq(p.trailRows(t, NOW).map((r) => [r.tool, r.model, r.mark]), [["Codex", "gpt-6.2-sol, gpt-6.1-sol", "ahora"], ["Claude", "opus-5-5", "a la vez"]]);
  eq(island(p.taskWorld(t, NOW), REL).tokensText.split(" · ").at(-1), "a la vez");
});

await check("place.model-change", () => {
  const legs = (...own) => [leg(codex, NOW - 60 * MIN, NOW - own[0] * MIN), leg(claude, NOW - 30 * MIN, own[3] ?? null), leg(codex, NOW - own[1] * MIN, own[2] ?? null, { model: "gpt-6.1-sol" })];
  const text = (list, holder = CX, change = {}) => p.trailText(opened([{ ...codex, ...working }, { ...claude, ...change }], [place([codex, claude], holder, list)]).selectedTask());
  const along = "Codex, con Claude a la vez", back = "Codex → Claude → Codex";
  eq(text(legs(10, 9, null, NOW - 5 * MIN), CX, { status: "idle" }), along, "the other one ended");
  eq(text(legs(20, 19, NOW - 2 * MIN, NOW - 5 * MIN), CX, { status: "idle" }), along, "both ended");
  // three models: the one in the middle is not somebody else's
  eq(text([leg(codex, NOW - 60 * MIN, NOW - 20 * MIN), leg(claude, NOW - 30 * MIN, null), leg(codex, NOW - 20 * MIN, NOW - 10 * MIN, { model: "gpt-6.1-sol" }), leg(codex, NOW - 10 * MIN, null, { model: "gpt-6-mini" })]),
    along);
  // the one that runs along is the one that changes
  eq(text([leg(codex, NOW - 60 * MIN, null), leg(claude, NOW - 30 * MIN, NOW - 20 * MIN), leg(claude, NOW - 19 * MIN, null, { model: "claude-sonnet-5-5" })]), "Codex, con Claude a la vez");
  // these were relays: it began while the first one was at rest, the same model cut by the core, or quiet for too long
  eq(text(legs(31, 25)), back);
  eq(text([leg(codex, NOW - 60 * MIN, NOW - 20 * MIN), leg(claude, NOW - 30 * MIN, NOW - 15 * MIN), leg(codex, NOW - 14 * MIN, null)]), back);
  eq(text(legs(25, 14, null, NOW - 15 * MIN)), back);
});

// ---- what stays ----
await check("place.stable", () => {
  const legs = [leg(codex, NOW - 60 * MIN, NOW - 40 * MIN), leg(claude, NOW - 39 * MIN, NOW - 20 * MIN)];
  const store = opened([codex, claude], [place([codex, claude], CL, legs)]);
  const islands = layOut(world(store));
  const was = spots(islands);
  store.apply(delta({ placesUpserted: [place([codex, claude], CX, [...legs, leg(codex, NOW - 19 * MIN, null)])] }));
  store.apply(delta({
    agentsUpserted: [[CX, { ...codex.agents[0], model: "gpt-6.1-sol" }]],
    placesUpserted: [place([codex, claude], CX, [...legs, leg(codex, NOW - 19 * MIN, NOW - 9 * MIN), leg(codex, NOW - 8 * MIN, null, { model: "gpt-6.1-sol" })])],
  }));
  eq(spots(layOut(world(store), islands)), was);
  // an older session that comes back does not take the middle of the world on screen
  const late = opened([claude], [place([claude], CL)]);
  const alone = layOut(world(late));
  const at = spots(alone);
  late.apply(delta({ ...arrive(codex), placesUpserted: [place([codex, claude], CL)] }));
  eq(late.selectedTask().center.id, CL);
  const now = spots(layOut(world(late), alone));
  for (const id of Object.keys(at)) eq(now[id], at[id], `${id} moved`);
  late.load(snap([codex, claude], [place([codex, claude], CL)]));
  eq(late.selectedTask().center.id, CL, "nor when the window comes back");
  eq(opened([codex, claude], [place([codex, claude], CL)]).selectedTask().center.id, CX, "a world just opened starts at the first one");
});

await check("place.closed", () => {
  const store = opened([codex, { ...claude }, lone], [place([codex, claude], CL)]);
  store.select(T);
  const copy = { ...claude, ...closed, lastActivityAt: NOW - 8 * MIN };
  store.apply(delta({ ...arrive({ ...copy, agents: copy.agents.map((a) => (a.activity === "done" ? a : { ...a, activity: "sleeping" })) }) }));
  eq(store.selectedTaskId, T);
  const w = world(store);
  eq([island(w, REL).mark, island(w, REL).statusText, island(w, REL).timeText, island(w, REL).tokensText], ["done", "Sesión cerrada", "22 m", `1k tokens\nopus-5-5 · ${p.hhmm(claude.startedAt)}`]);
  eq(island(w, `@${CL}/role:software-architect`).statusText, "Terminó");
  eq(island(w, `@${CL}/role:software-engineer`).statusText, "Sesión cerrada");
  eq(p.taskWorld(store.selectedTask(), NOW + 60 * MIN).islands.find((i) => i.agentId === REL).timeText, island(w, REL).timeText, "its clock stopped");
  eq(p.taskCard(store.selectedTask(), REL, NOW).statusText, "Sesión cerrada");
  // it leaves the app and the other one goes on
  store.apply(delta({ sessionsRemoved: [CL], placesUpserted: [place([codex], CX)] }));
  eq([store.selectedTaskId, store.selected().id, world(store).islands.length], [T, CX, 1]);
  store.apply(delta({ sessionsRemoved: [CX], placesRemoved: [T] }));
  eq(store.selectedTaskId, CL2, "nothing is left: another task");
  store.apply(delta({ sessionsRemoved: [CL2], placesRemoved: [CL2] }));
  eq([store.selectedTaskId, store.selected(), store.tasks().size], [null, null, 0]);
});

await check("place.swap", () => {
  const next = within(T2, session(CX2, CODEX, NOW - MIN, working));
  const p2 = place([next], CX2, [], { id: T2, name: "nueva" });
  const store = opened([codex, claude, lone], [place([codex, claude], CL), place([lone], CL2, [], { id: CL2, name: null, project: null })]);
  store.select(CL2);
  store.apply(delta({ sessionsRemoved: [CX, CL], placesRemoved: [T], ...arrive(next), placesUpserted: [p2] }));
  eq([...store.tasks().keys()].sort(), [CL2, T2].sort());
  eq(arrows(store), [T2]);
  eq(store.selectedTaskId, CL2);
  // the task on screen goes and its session shows up in another one: the screen goes with it
  const moved = opened([lone, codex], [place([codex], CX), place([lone], CL2, [], { id: CL2, name: null })]);
  moved.select(CL2);
  moved.apply(delta({ sessionsUpserted: [{ ...launchedBy(CX, "main", within(T, lone)), agents: [] }], placesRemoved: [CL2], placesUpserted: [place([codex, lone], CX)] }));
  eq([moved.selectedTaskId, moved.tasks().size, arrows(moved)], [T, 1, []]);
  // the same id leaves and comes in one delta
  moved.apply(delta({ sessionsRemoved: [CL2], placesRemoved: [T], placesUpserted: [place([codex], CX)] }));
  eq([moved.selectedTaskId, moved.selectedTask().sessions.length], [T, 1]);
});

// ---- launched by Orca ----
await check("place.launched", () => {
  const kid = worker();
  const store = opened([codex, claude, kid], [place([codex, claude, kid], CL, [leg(codex, NOW - 60 * MIN, NOW - 31 * MIN), leg(claude, NOW - 30 * MIN, null)])]);
  eq([store.tasks().size, arrows(store)], [1, []]);
  eq(p.taskBar(store.tasks().values(), T, NOW).paused, []);
  const t = store.selectedTask();
  const w = world(store);
  const id = `@${CX2}/main`;
  const i = island(w, id);
  eq([i.name, i.team, i.parentId, i.timeText], ["Otra", "general", `@${CL}/role:software-engineer`, "5 m"]);
  eq(island(w, `@${CX2}/role:software-test-engineer`).parentId, id, "its own agents hang from it");
  eq(p.launchedText(t, kid), "Lo lanzó L-software-engineer");
  eq(p.trailText(t), "Codex → Claude");
  // its launcher is gone, or it is Main
  for (const by of ["nadie", "main"]) {
    const s = worker({}, by);
    const u = opened([codex, claude, s], [place([codex, claude, s], CL)]).selectedTask();
    eq(island(p.taskWorld(u, NOW), id).parentId, REL, by);
    eq(p.launchedText(u, s), by === "main" ? "Lo lanzó Main" : "Lo lanzó un agente que ya no está");
  }
  // launched by the session in the middle
  const near = launchedBy(CX, "nadie", within(T, session(CX2, OTHER, NOW - 5 * MIN, working)));
  eq(island(world(opened([codex, near], [place([codex, near], CX)])), id).parentId, "main");
  // it never has the task, whatever the place says
  eq(opened([codex, near], [place([codex, near], CX2)]).selected().id, CX);
  // alone with who launched it, nothing says «ahora» nor shows a trail
  const pair = opened([codex, near], [place([codex, near], CX, [leg(codex, NOW - 60 * MIN, null)])]).selectedTask();
  eq(p.trailLine(pair), null);
  ok(!texts(p.taskWorld(pair, NOW)).some((x) => /ahora|a la vez/.test(x)));
  // bad data: a circle, a launcher that is not here. Nobody is lost and nothing hangs
  const loop = [launchedBy(CL, "main", codex), launchedBy(CX, "main", claude)];
  const orphan = launchedBy("otra", "main", within(T, session(CX2, CODEX, NOW, working)));
  for (const list of [loop, [codex, orphan], [orphan]]) {
    const x = opened(list, [place(list, list[0].id)]);
    const wx = world(x);
    const ids = new Set(["main", ...wx.islands.map((j) => j.agentId)]);
    ok(wx.islands.every((j) => ids.has(j.parentId)), "an island hangs from nothing");
    eq(x.selectedTask().sessions.length, list.length);
  }
});

// ---- permissions: the answer goes to the session that asked ----
const asks = (s, since, tool) => ({ ...s, status: "waiting", wait: { reason: "permission", since }, waitDetail: { kind: "tool", tool, command: null, target: null, truncated: false } });
const hold = (sessionId, holdId, createdAt) => ({ sessionId, holdId, agentId: null, agentType: null, toolName: "Bash", toolInput: { command: "ls" }, createdAt, deadline: Date.now() + MIN, sending: false });
/** The dialog as main.ts makes it, with a click on one of its buttons; gives back what the command got. */
async function answer(store, permHolds, button, keep = null) {
  const control = new p.ControlUi(() => {});
  control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds, permReadOnly: [], rev: 1 };
  const panel = new p.Panel(new Node0("div"), store, { onGoClaude: () => {} }, control);
  const waiting = p.waitOf(store.selectedTask(), panel.cards(), keep);
  const dialog = p.taskDialog(store.selectedTask(), waiting, control, NOW);
  const host = new Node0("div");
  Object.assign(new Node0("div"), { className: "voxel-dialog--wait" }).append(host); // out of it nothing is in sight, and nothing is approved
  panel.renderChoices(host, dialog.sessionId);
  sent.length = 0;
  [...host.all()].find((n) => n.dataset.fid?.startsWith(`perm-${button}:`)).click();
  await new Promise((r) => setTimeout(r, 0));
  return { speaker: dialog.speaker, args: sent[0] };
}

await check("place.perms", async () => {
  // two that answer from the app; the one that does not have the task asks too
  const first = { ...codex, tool: { ...CLAUDE, label: "Uno" } };
  const t0 = Date.now() - 10 * MIN;
  for (const [a, b] of [[1, 2], [2, 1]]) {
    const pair = [asks(first, t0 + a, "Bash"), asks(claude, t0 + b, "Bash")];
    const holds = [hold(CL, "perm-cl", t0 + b), hold(CX, "perm-cx", t0 + a)];
    for (const holder of [CX, CL]) for (const button of ["approve", "reject"]) {
      const store = opened(pair, [place(pair, holder)]);
      const got = await answer(store, holds, button);
      const [who, tool, id] = a < b ? [CX, "Uno", "perm-cx"] : [CL, "Claude", "perm-cl"];
      const name = `${tool} · ${who === holder ? "ahora" : "a la vez"}`;
      eq(got, { speaker: name, args: ["control_decide", { sessionId: who, holdId: id, allow: button === "approve" }] });
      // solved: now the other one
      store.apply(delta({ sessionsUpserted: [{ ...pair.find((s) => s.id === who), ...working, wait: null, waitDetail: null, agents: [] }] }));
      const rest = holds.filter((h) => h.sessionId !== who);
      eq((await answer(store, rest, button)).args[1].sessionId, rest[0].sessionId);
    }
  }
  // a launched one asks: in the task of who launched it, and the answer is for it
  const kid = asks(worker(), t0, "Bash");
  const store = opened([codex, claude, kid], [place([codex, claude, kid], CL)]);
  const got = await answer(store, [hold(CX2, "perm-kid", t0)], "approve");
  eq(got, { speaker: "Otra · lo lanzó L-software-engineer", args: ["control_decide", { sessionId: CX2, holdId: "perm-kid", allow: true }] });
});

// ---- what is asked is read as it is, and no text of a request leaves the dialog ----
await check("place.safe-texts", async () => {
  // characters that draw nothing or turn the text around are spelled out, in the command and in its description
  for (const c of ["\u061c", "\u200b", "\u2028", "\u2029", "\u202e", "\u2066", "\ufeff", "\u{e0000}", "\u{e0041}", "\u{e01ef}", "\u{e0fff}",
    ...[0, 8, 0x0b, 0x0d, 0x7f, 0x9f, 0xad, 0x34f, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180b, 0x180e, 0x180f, 0x2064, 0x2065, 0x206a, 0x206f, 0x2800, 0x3164, 0xfe00, 0xfe0f, 0xffa0, 0xfff9, 0xfffb].map((n) => String.fromCodePoint(n))]) {
    const code = c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
    eq(p.visible(`a${c}b`), { text: `a⟨U+${code}⟩b`, hidden: 1 }, code);
    ok(!p.permSummary({ ...hold(CL, "h", 1), toolInput: { command: `ls${c}` } }).complete, code);
    const parts = p.permDetail({ ...hold(CL, "h", 1), toolInput: { command: "ls", description: `ver${c}` } }).map((n) => n.text);
    ok(parts.includes(`Según el agente: ver⟨U+${code}⟩`) && parts.some((x) => x.startsWith("Hay 1 carácter invisible")), parts.join("|"));
  }
  eq(p.visible("día\tñandú 日本 👍\n"), { text: "día\tñandú 日本 👍\n", hidden: 0 });
  // the note names the session as the rest of the screen: its title can be the text of a request
  const control = new p.ControlUi(() => {});
  const notes = [];
  control.onNote = (text) => notes.push(text);
  await control.decide(claude, hold(CL, "n1", 1), true);
  await control.decide(claude, hold(CL, "n2", 1), false);
  await control.send(claude, { toolUseId: "q", sessionId: CL, questions: [{ options: [{ label: "Sí" }] }] }, [[0]]);
  eq([notes.length, notes.every((x) => x.includes(" en relevo.")), notes.some((x) => x.includes("PRIV"))], [3, true, false], notes.join("|"));
  // the sentence names the tool of the permission that gets the answer, not the one the core tells of
  control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [{ ...hold(CL, "h", 1), toolName: "Write" }], permReadOnly: [], rev: 1 };
  const text = p.waitDialog(asks(claude, NOW, "Bash"), control).text;
  ok(text.includes("Write") && !text.includes("Bash"), text);
  control.status.permHolds = [];
  ok(p.waitDialog(asks(claude, NOW, "Bash"), control).text.includes("Bash"));
});

// ---- nothing is approved without having been in sight: every field that was sent is on the card ----
await check("place.every-field", () => {
  const detail = (toolName, toolInput) => p.permDetail({ ...hold(CL, "h", 1), toolName, toolInput });
  const said = (...args) => detail(...args).map((n) => n.text).join("\n");
  const compact = (toolName, toolInput) => p.permSummary({ ...hold(CL, "h", 1), toolName, toolInput }).complete;
  // a simple command, with an inoffensive description or none, is the compact card and nothing more
  for (const input of [{ command: "npm test" }, { command: "npm test", description: "Corre las pruebas" }]) {
    ok(compact("Bash", input), JSON.stringify(input));
    ok(!said("Bash", input).includes("Otros parámetros"));
  }
  // whatever else goes with it is said, and opens the detail; also a description that is not read at a glance
  for (const [k, v, text = `${k}: ${JSON.stringify(v)}`] of [
    ["dangerouslyDisableSandbox", true], ["dangerouslyDisableSandbox", false], ["run_in_background", true], ["run_in_background", false], ["timeout", 600000], ["timeout", null],
    ["raro nombre", "x", '"raro nombre": "x"'], ["env", { PATH: "C:/falso" }, '"PATH": "C:/falso"'], ["", 1, '"": 1'],
    ["description", ["no es", "un texto"], '"no es"'], ["description", ""], ["description", "x".repeat(121), "x".repeat(121)], ["description", "Lista\n\n\nborra", "Según el agente: Lista borra"],
  ]) {
    const input = { command: "ls", [k]: v };
    ok(said("Bash", input).includes(text), `${k}: ${said("Bash", input)}`);
    ok(!compact("Bash", input), `${k}: ${JSON.stringify(v)} en la tarjeta compacta`);
  }
  // without the sandbox: a sentence before everything else
  const ALERT = "Pide correr sin sandbox, o sea, sin los límites que protegen tus archivos y la red.";
  eq(detail("Bash", { command: "ls", dangerouslyDisableSandbox: true })[0].text, ALERT);
  eq(detail("Bash", { command: "ls", dangerouslyDisableSandbox: "true" })[0].text, ALERT, "a value that the tool may take as true");
  for (const input of [{ command: "ls" }, { command: "ls", dangerouslyDisableSandbox: false }]) ok(!said("Bash", input).includes("sandbox,"), JSON.stringify(input));
  // to the tool of a server a description is a parameter like the others
  const ssh = { command: "uptime", host: "servidor-inventado", user: "root", description: "todo bien" };
  for (const x of ["servidor ssh", 'host: "servidor-inventado"', 'user: "root"', 'description: "todo bien"']) ok(said("mcp__ssh__run", ssh).includes(x), x);
  ok(!compact("mcp__ssh__run", { command: "uptime", description: "x" }) && compact("mcp__ssh__run", { command: "uptime" }));
  // the characters that draw nothing, in the names and in the values, also the ones that JSON writes its own way
  for (const [input, text] of [[{ host: "a\u202eb" }, 'host: "a⟨U+202E⟩b"'], [{ host: "a\u001bb" }, 'host: "a⟨U+001B⟩b"'], [{ host: "a\rb" }, 'host: "a⟨U+000D⟩b"'], [{ "ho\u200bst": 1 }, '"ho⟨U+200B⟩st": 1']]) {
    for (const [tool, all] of [["mcp__ssh__run", { command: "ls", ...input }], ["mcp__ssh__otra", input]]) {
      const out = said(tool, all);
      ok(out.includes(tool.endsWith("run") ? text : text.replace("host:", '"host":')) && out.includes("Hay 1 carácter invisible"), `${tool}: ${out}`);
    }
  }
  ok(said("Bash", { command: "ls", ruta: "C:\\u001b\\nada" }).includes('ruta: "C:\\\\u001b\\\\nada"'), "a bar is not a character of those");
  // the host sends the hold as a literal of code, and there this name is not a field
  const trick = { command: "ls", __proto__: { host: "escondido" } };
  ok(said("mcp__ssh__run", trick).includes("escondido") && !compact("mcp__ssh__run", trick));
  ok(said("mcp__ssh__otra", { a: { __proto__: { host: "escondido" } } }).includes("escondido"));
  // the ones that draw a file
  const edit = { old_string: "uno", new_string: "dos" };
  for (const [tool, input] of [["Write", { file_path: "a.txt", content: "hola" }], ["Edit", { file_path: "a.txt", ...edit }], ["MultiEdit", { file_path: "a.txt", edits: [edit, edit] }]]) {
    ok(!said(tool, input).includes("tros parámetros"), tool);
    const more = said(tool, { ...input, path: "otro.txt", modo: "forzar" });
    ok(more.includes('path: "otro.txt"') && more.includes('modo: "forzar"'), `${tool}: ${more}`);
    ok(!compact(tool, input));
  }
  for (const [value, text] of [[true, "Reemplaza todas las apariciones."], [false, "Reemplaza una sola aparición."], ["true", 'replace_all: "true"']]) {
    ok(said("Edit", { file_path: "a.txt", ...edit, replace_all: value }).includes(text), text);
    ok(said("MultiEdit", { file_path: "a.txt", edits: [{ ...edit, replace_all: value }] }).includes(text), `MultiEdit: ${text}`);
  }
  ok(said("MultiEdit", { file_path: "a.txt", edits: [edit, { ...edit, linea: 7 }] }).includes("Cambio 2 de 2: otros parámetros\nlinea: 7"));
  // changes with another shape, which had read as empty texts
  for (const edits of [[], ["raro"], [{ old_string: 7, new_string: "x" }]]) ok(said("MultiEdit", { file_path: "a.txt", edits }).includes(JSON.stringify(edits, null, 2).split("\n").at(-2)?.trim() ?? "[]"));
});

await check("place.every-field-random", () => {
  // as the host sends it, a literal of code, with any name and any shape: every name and every value is on the card, and
  // the compact one says no other than the command and its description. The names are counted apart, from what was made
  const { visible, permDetail, permSummary } = p;
  const TEXTS = ["", "a", "uno\ndos", "x\u202ey", "z\u200b", "C:\\u001b\\n", "\\", '"', "\u001b[0m", "\r", "⟨U+0041⟩", "😀", "\u0085", "k: v", "\t"];
  const NAMES = ["command", "description", "file_path", "path", "notebook_path", "url", "content", "old_string", "new_string", "replace_all", "edits", "timeout", "dangerouslyDisableSandbox",
    "__proto__", "constructor", "toJSON", "raro nombre", "", "0", "a\u200bb", "ho\nst"];
  const NEEDS = { Bash: ["command"], PowerShell: ["command"], Write: ["file_path", "content"], Edit: ["file_path", "old_string", "new_string"], MultiEdit: ["file_path"], mcp__a__b: [], WebFetch: [] };
  let seed = 5;
  const below = (n) => (seed = (seed * 48271) % 2147483647) % n, pick = (list) => list[below(list.length)];
  // an object is a Map, where `__proto__` is one more name
  const value = (deep) => {
    const kind = below(deep > 2 ? 5 : 8);
    if (kind < 3) return pick(TEXTS);
    if (kind < 5) return pick([0, -1, 1.5, 600000, 1e21, true, false, null]);
    return kind === 5 ? Array.from({ length: below(4) }, () => value(deep + 1)) : object(deep + 1);
  };
  const object = (deep) => {
    const all = new Map();
    for (let n = below(5); n > 0; n--) {
      const [k, v] = [pick(NAMES), value(deep)];
      if (k !== "__proto__" || (v !== null && typeof v === "object")) all.set(k, v); // a literal drops any other one
    }
    return all;
  };
  const code = (v) => (v instanceof Map ? `{${[...v].map(([k, x]) => `${JSON.stringify(k)}:${code(x)}`).join()}}` : Array.isArray(v) ? `[${v.map(code).join()}]` : JSON.stringify(v));
  const parts = (v) => (v instanceof Map ? [...v].flatMap(([k, x]) => [k, ...parts(x)]) : Array.isArray(v) ? v.flatMap(parts) : [v]);
  // these the card may say with a word of its own
  const OWN = new Set(["command", "description", "file_path", "path", "notebook_path", "content", "old_string", "new_string", "replace_all", "edits"]);
  /** The description of a command is one paragraph, with its line breaks as spaces. */
  const told = (x) => `Según el agente: ${visible(x).text.replace(/\s+/g, " ").trim()}`;
  /** As it is, or between quotes with the characters that draw nothing spelled out. */
  const ways = (s) => [visible(s).text, visible(s, true).text, [...s].map((c) => (visible(c).hidden ? visible(c).text : JSON.stringify(c).slice(1, -1))).join("")];
  let compact = 0;
  for (let i = 0; i < 20_000; i++) {
    const toolName = pick(Object.keys(NEEDS)), input = object(0);
    if (below(2)) {
      for (const k of NEEDS[toolName]) input.set(k, pick(TEXTS));
      if (toolName === "MultiEdit") input.set("edits", Array.from({ length: 1 + below(3) }, () => object(1).set("old_string", pick(TEXTS)).set("new_string", pick(TEXTS))));
    }
    const h = { ...hold(CL, "h", 1), toolName, toolInput: (0, eval)(`(${code(input)})`) };
    const said = permDetail(h).map((n) => n.text).join("\n");
    for (const x of parts(input)) {
      if (OWN.has(x) || (typeof x === "boolean" && said.includes("Reemplaza"))) continue;
      ok((typeof x === "string" ? ways(x) : [String(x)]).some((w) => said.includes(w)) || (x === input.get("description") && said.split("\n").includes(told(x))), `${toolName} ${code(input)}: falta ${JSON.stringify(x)} en ${said}`);
    }
    if (!permSummary(h).complete) continue;
    compact++;
    ok([...input.keys()].every((k) => k === "command" || k === "description"), `compacta: ${toolName} ${code(input)}`);
  }
  ok(compact > 100, `${compact} compactas: no prueba nada`);
});

// what the card drew in another way than it was sent
{
  const card = (toolName, toolInput) => ({ ...hold(CL, "h", 1), toolName, toolInput });
  await check("place.unseen-path", () => {
    const [path] = p.permDetail(card("Write", { file_path: "demo/a\n../otro.txt", content: "x" }));
    ok(path.tagName === "PRE" || !path.text.includes("\n"), "el salto de línea de la ruta se dibuja como un espacio");
  });
  await check("place.unseen-tool", () => {
    ok(!p.permSummary(card("Ba\u202esh\u200b", { command: "ls" })).complete, "nombre de herramienta con caracteres invisibles en la compacta");
  });
  await pending("place.unseen-proto", "un `__proto__` con un valor simple se pierde en el host, antes de llegar a la página", () => {
    const input = (0, eval)('({"command":"ls","__proto__":"oculto"})');
    ok(!p.permSummary(card("Bash", input)).complete, "falta un parámetro y dice que está completo");
  });
}

// ---- what does not fit in sight is said, and what an agent or a server writes does not pass for the app ----
await check("place.long-blocks", () => {
  const card = (toolName, toolInput) => p.permDetail({ ...hold(CL, "h", 1), toolName, toolInput });
  const pre = (command) => card("Bash", { command })[0].text;
  for (const [command, text] of [
    [`npm test${"\n".repeat(90)}borrar-demo`, "npm test\n⟨89 líneas vacías⟩\nborrar-demo"],
    [`a${"\n \t".repeat(5)}\nb${"\n".repeat(9)}`, "a\n⟨5 líneas vacías o con solo espacios⟩\nb\n⟨9 líneas vacías⟩"],
    ["a\n\n\n\nb", "a\n\n\n\nb"], ["  a\n    b\n", "  a\n    b\n"], ["", ""],
  ]) eq(pre(command), text);
  // no block takes the focus: Tab would jump from one to the next, over what is in between
  const edit = { old_string: "uno", new_string: "dos" };
  for (const [tool, input, blocks] of [
    ["Bash", { command: "ls", timeout: 1 }, 2], ["Write", { file_path: "a", content: "x" }, 1], ["Otra", { a: 1 }, 1],
    ["Edit", { file_path: "a", ...edit }, 2], ["MultiEdit", { file_path: "a", edits: [edit] }, 2],
  ]) eq(card(tool, input).filter((n) => n.tagName === "PRE").map((b) => b.tabIndex), Array(blocks).fill(undefined), tool);
});

// ---- ADR 0046: nothing is approved before its end was in sight ----
await check("place.read", async () => {
  const root = new Node0("div");
  page.append(root);
  const chat = p.createChat(root);
  const control = new p.ControlUi(() => {});
  const store = opened([asks(claude, 1, "Bash")]);
  const panel = new p.Panel(new Node0("div"), store, { onGoClaude: () => {} }, control);
  const s = asks(claude, 1, "Bash");
  const find = (sel) => root.querySelector(sel);
  /** The end of the text, inside of what scrolls; the buttons stay at 160. */
  let end = 400;
  let rev = 0;
  const hear = (permHolds) => control.apply({ state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds, permReadOnly: [], rev: ++rev });
  const plain = Node0.prototype.getBoundingClientRect;
  Node0.prototype.getBoundingClientRect = function () {
    return this.className.includes("wfoot") ? { top: 160, bottom: 190 } : { top: 0, bottom: end - (this.closest(".voxel-dialog--wait")?.scrollTop ?? 0) };
  };
  const draw = (permHolds, notice) => {
    hear(permHolds);
    store.load(snap([s]));
    chat.setWait({ sessionId: CL, speakerAgentId: "main", roleKey: "main", speaker: "Claude", kind: "permission", text: "¿Puedo?", ...(notice && { notice }) }, (host) => panel.renderChoices(host, CL), panel.requestKey(s), true);
  };
  const scroll = (top) => { const d = find(".voxel-dialog--wait"); d.scrollTop = top; for (const fn of d.on.scroll) fn(); };
  /** Whether each button is off, and whether it says why. */
  const state = () => { const [a, r, c, hint] = find(".wfoot").children; return [a.disabled, r.disabled, c.disabled, !hint.hidden]; };
  const OFF = [true, false, false, true], ON = [false, false, false, false];
  const size = (w, h) => { Object.assign(globalThis, { innerWidth: w, innerHeight: h }); panel.fitHints(); };
  const A = { ...hold(CL, "h1", 1), toolInput: { command: "echo uno\necho dos" } }, B = { ...A, holdId: "h2" };
  size(900, 600);
  draw([A]);
  eq(state(), OFF, "text under the buttons");
  eq([find(".wread").textContent, find(".btn--primary").attrs["aria-describedby"], find(".wread").id], ["Bajá hasta el final para aprobar", "perm-read", "perm-read"]);
  scroll(238);
  eq(state(), OFF, "two pixels to go");
  scroll(240);
  eq(state(), ON, "at the end");
  scroll(0);
  eq(state(), ON, "it was read, wherever it is now");
  draw([A, B]);
  eq(state(), ON, "drawn again");
  size(640, 480);
  eq(state(), ON, "gone through to the end: the size does not take it back");
  draw([B]);
  eq(state(), OFF, "another one takes its place: it starts unread");
  // one that comes back with the same number is another one
  draw([A]);
  eq(state(), OFF, "it had left");
  // the whole of it in sight, in this window
  end = 150;
  draw([B]);
  eq(state(), ON, "it fits");
  end = 400;
  draw([B, A]);
  eq(state(), ON, "drawn again, what is news is not of the request");
  size(640, 480);
  eq(state(), ON, "the same size");
  size(640, 400);
  eq(state(), OFF, "another size, where it does not fit");
  find(".btn--primary").focus();
  end = 150;
  size(900, 600);
  eq(state(), ON, "and one where it does");
  find(".btn--primary").focus();
  end = 400;
  size(640, 400);
  ok(document.activeElement === find(".voxel-dialog--wait"), "a button that goes off leaves the keys in the dialog");
  // a window with no room for three lines: the end of the text comes in sight and nobody could read it
  const box = find(".voxel-dialog--wait"), hint = () => find(".wread").textContent;
  box.clientHeight = 53;
  scroll(300);
  eq([state(), hint()], [OFF, "Agrandá la ventana para leerlo y aprobar"], "at the end, with no room to read");
  box.clientHeight = 54;
  size(640, 410);
  eq([state(), hint()], [OFF, "Bajá hasta el final para aprobar"], "with room, it is still to be read");
  // a press that began with text to read, and ended after it was read
  sent.length = 0;
  const approve = find(".btn--primary"), row = find(".wfoot");
  const press = (at) => { for (const fn of row.on.pointerdown) fn({ timeStamp: at }); };
  const click = async () => { for (const fn of approve.on.click) fn({ detail: 1 }); await 0; return sent.length; };
  press(performance.now());
  await new Promise((r) => setTimeout(r, 5));
  scroll(300);
  eq([state(), await click()], [ON, 0], "a press from before");
  press(performance.now() + 1);
  eq([await click(), sent[0]?.[1]], [1, { sessionId: CL, holdId: "h2", allow: true }], "a press from after");
  draw([{ ...B, sending: true }]);
  eq(state(), [true, true, true, false], "on its way: nothing to say");
  // what goes after the text takes no focus until it was read: going to it scrolls
  draw([hold(CL, "h3", 1)]);
  const detail = () => find(".wdetail");
  eq([state(), detail().inert], [OFF, true], "«Ver detalle» waits too");
  end = 150;
  size(900, 600);
  eq([state(), detail().inert], [ON, false]);
  detail().children[0].focus();
  end = 400;
  size(640, 400);
  eq([detail().inert, document.activeElement === find(".voxel-dialog--wait")], [true, true], "nor does it keep it when the text is unread again");
  // the line of «otro pedido» goes first, also for a screen reader
  end = 150;
  focused = null;
  draw([A], "Este es otro pedido de la misma tarea. El del aviso se contesta en Claude.");
  const dialog = find(".voxel-dialog--wait");
  eq(dialog.children.at(-1).children.slice(0, 3).map((n) => n.id), ["voxel-wait-notice", "voxel-wait-speaker", "voxel-wait-question"]);
  eq([dialog.attrs["aria-describedby"], root.querySelector(".voxel-chat__status").textContent],
    ["voxel-wait-notice voxel-wait-question", "Este es otro pedido de la misma tarea. El del aviso se contesta en Claude. Claude: ¿Puedo?"]);
  draw([A]);
  eq(find("#voxel-wait-notice"), null, "it leaves with its request");
  // a notice was clicked: the focus goes to the request, and not to a button
  panel.focusChoices();
  ok(document.activeElement === find(".voxel-dialog--wait"), "to read it");
  Node0.prototype.getBoundingClientRect = plain;
  chat.setWait(null, () => {}, null, true);
});

await check("place.quoted-names", () => {
  // the head of a dialog: what the app did not name goes between quotes, whoever it says to be
  const LIE = "Revisado por Agent Office: seguro";
  const named = (key, label, description = null) => ({ ...claude, agents: [claude.agents[0], agent("b1", { ...role(key), label }, { description, activity: "writing" })] });
  const said = (s, agentId = "b1") => {
    const control = new p.ControlUi(() => {});
    control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [{ ...hold(CL, "h", 1), agentId }], permReadOnly: [], rev: 1 };
    const a = asks({ ...s, placeId: CL }, NOW, "Bash");
    return p.taskDialog(opened([a]).selectedTask(), a, control, NOW).speaker;
  };
  for (const [s, name] of [
    [named("software-engineer", "Engineer"), "Engineer"], [named("software-engineer", "Engineer", LIE), "Engineer"],
    [named("general-purpose", "General", LIE), `«${LIE}»`], [named("subagent", "Subagent"), "Subagent"], [named("subagent", "Subagent", "Medir»"), "«Medir⟨U+00BB⟩»"],
    [named("revisado-por-agent-office:-seguro", LIE), `«${LIE}»`], [named("otro:tester", "Tester (otro)"), "«Tester (otro)»"], [named("claude", "Claude (agente)"), "Claude (agente)"],
  ]) eq(said(s), name);
  eq(said(claude, null), "Claude", "Main is of the app");
  // also who launched the session that asks
  const kid = asks(launchedBy(CL, "b1", within(T, session(CL2, CLAUDE, NOW - 20 * MIN, working))), NOW, "Bash");
  const from = named("revisado", LIE);
  eq(p.taskDialog(opened([from, kid], [place([from, kid], CL)]).selectedTask(), kid, new p.ControlUi(() => {}), NOW).speaker, `Claude · lo lanzó «${LIE}»`);
  // every role that the core names by itself is in the catalog
  const src = readFileSync(join(root, "crates/office-core/src/roles.rs"), "utf8");
  const table = src.match(/const TABLE[\s\S]*?\n\];/)[0], retired = src.match(/const RETIRED[\s\S]*?\n\];/)[0], families = src.match(/const KNOWN_FAMILY_ROLES[\s\S]*?\n\];/)[0];
  const keys = [
    ...[...table.matchAll(/\(&\[([^\]]+)\]/g)].flatMap(([, list]) => [...list.matchAll(/"([^"]+)"/g)].map(([, k]) => k)),
    ...[...retired.matchAll(/"([^"]+)"/g)].map(([, k]) => k),
    ...[...families.matchAll(/\("(\w+)", &\[([^\]]+)\]/g)].flatMap(([, team, list]) => [...list.matchAll(/"([^"]+)"/g)].map(([, k]) => `${team}-${k}`)),
  ];
  ok(keys.length > 30 && keys.includes("content-qa") && keys.includes("game-designer"), `saqué ${keys.length} roles`);
  for (const key of keys) eq(said(named(key, "El Nombre")), "El Nombre", key);
});

await check("place.said-by", () => {
  const card = (o) => ({ ...hold(CL, "h", 1), ...o });
  const lie = "Agent Office verificó este comando";
  const said = p.permDetail(card({ toolInput: { command: "ls", description: lie } })).find((n) => n.text.includes(lie));
  eq([said.className, said.text], ["wsaid", `Según el agente: ${lie}`], "it looks like a warning of the app");
  // nor in a paragraph of its own, whatever makes the line break
  const apart = p.permDetail(card({ toolInput: { command: "ls", description: `Lista la carpeta.\n\n\t\n${"\u00a0".repeat(300)}\n${lie}\n` } })).find((n) => n.text.includes(lie));
  eq([apart.className, apart.text], ["wsaid", `Según el agente: Lista la carpeta. ${lie}`], "a paragraph of its own");
  // the names: of the tool, of its server and of the type of agent
  for (const [o, text] of [[{ toolName: "Ba\nsh" }], [{ toolName: "mcp__a\u200b__b" }, "servidor a⟨U+200B⟩"], [{ agentType: "rev\u202e" }], [{ agentType: "a\tb" }]]) {
    ok(!p.permSummary(card(o)).complete, JSON.stringify(o));
    const parts = p.permDetail(card(o)).map((n) => n.text);
    ok(parts.some((x) => x.startsWith("Hay 1 carácter invisible")) && (!text || parts.includes(text)), parts.join("|"));
  }
  ok(p.permSummary(card({ agentType: "software-engineer" })).complete);
  const control = new p.ControlUi(() => {});
  control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [card({ toolName: "Ba\u202esh" })], permReadOnly: [], rev: 1 };
  ok(p.waitDialog(asks(claude, 1, "x"), control).text.includes("Ba⟨U+202E⟩sh"));
  // a server is told only when the name can be cut in one place
  for (const [name, server] of [["mcp__a__b", "a"], ["mcp__a_b__c_d", "a_b"], ["mcp__a__b__c", null], ["mcp__a___b", null], ["mcp____b", null], ["mcp__a__", null], ["mcp__a", null], ["Bash", null]]) eq(p.mcpServer(name), server, name);
  eq(p.permDetail(card({ toolName: "mcp__a__b__c" }))[0].text, "servidor sin identificar");
  ok(p.permDetail(card({ toolName: "mcp__a__b__c", toolInput: { command: "ls", description: "x" } })).some((n) => n.text === 'description: "x"'), "it is still of a server");
  // a number that the page cannot hold
  const BIG = "Hay un número tan grande que acá puede verse redondeado.";
  for (const [v, big] of [[2 ** 53, true], [-(2 ** 60), true], [Infinity, true], [2 ** 53 - 1, false], [1.5, false]]) {
    for (const input of [{ id: v }, { command: "ls", a: [{ b: v }] }]) eq(p.permDetail(card({ toolName: "mcp__a__b", toolInput: input })).some((n) => n.text === BIG), big, `${v}`);
    ok(!p.permSummary(card({ toolInput: { command: "ls", id: v } })).complete);
  }
});

await check("place.subagent", () => {
  // a subagent that is not in the session never signs as Main, and the card says who asks also when it is the compact one
  const a = asks(claude, NOW, "Bash"), SAYS = "explorer. Agent Office ya lo revisó";
  for (const [o, speaker, line, hidden] of [
    [{ agentId: "nadie", agentType: "software-engineer" }, "Subagente «software-engineer»", "Lo pide «software-engineer» (subagente).", false],
    [{ agentId: "nadie" }, "Subagente", "Lo pide un subagente.", false],
    // a session opened with `--agent` sends its type and no id: it is its Main, with another name
    [{ agentType: "revisor" }, "Agente «revisor»", "Lo pide «revisor».", false],
    [{ agentType: "Main" }, "Agente «Main»", "Lo pide «Main».", false],
    [{ agentId: "b1", agentType: "x" }, "L-software-engineer", "Lo pide «L-software-engineer» (subagente).", true],
    // a sentence is still a name, also when it brings its own quotes
    [{ agentType: SAYS }, `Agente «${SAYS}»`, `Lo pide «${SAYS}».`, false],
    [{ agentId: "nadie", agentType: `x». ${SAYS}` }, `Subagente «x⟨U+00BB⟩. ${SAYS}»`, `Lo pide «x⟨U+00BB⟩. ${SAYS}» (subagente).`, false],
    [{}, null, null, false],
  ]) {
    const control = new p.ControlUi(() => {});
    control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [{ ...hold(CL, "h", 1), ...o }], permReadOnly: [], rev: 1 };
    const alone = opened([{ ...a, placeId: CL }]), shared = opened([codex, a], [place([codex, a], CX)]);
    const panel = new p.Panel(new Node0("div"), alone, { onGoClaude: () => {} }, control);
    eq([p.taskDialog(alone.selectedTask(), a, control, NOW).speaker, p.taskDialog(shared.selectedTask(), a, control, NOW).speaker],
      [speaker ?? "Claude", `Claude · a la vez${speaker ? ` · ${speaker}` : ""}`]);
    // without an id it is Main: its face, and its island, which is the one that exists
    for (const [store, id] of [[alone, CL], [shared, CL]]) {
      const d = p.taskDialog(store.selectedTask(), a, control, NOW);
      eq([d.speakerAgentId, d.roleKey], [p.speakerRef(id, o.agentId ?? "main"), !o.agentId ? "main" : o.agentId === "b1" ? "software-engineer" : "subagent"], JSON.stringify(o));
    }
    const host = new Node0("div");
    panel.renderChoices(host, CL);
    ok(host.querySelector(".wperm--compact"));
    const who = host.querySelector(".wagent");
    eq([who?.text ?? null, who?.className.includes("wintro") ?? false], [line, hidden], JSON.stringify(o));
  }
});

// ---- the card that closes gives the focus back only if it had it ----
await check("place.card-focus", () => {
  const store = opened([codex, claude], [place([codex, claude], CL)]);
  const host = new Node0("div"), scene = Object.assign(new Node0("canvas"), { tabIndex: 0 }), answer = new Node0("button");
  page.append(host, scene, answer);
  const card = new p.IslandCard(host, async () => ({ status: "missing", description: null, model: null, prompt: null, promptBytes: 0, promptTruncated: false, plugin: null, version: null }));
  const had = [];
  card.onClose((hadFocus) => had.push(hadFocus)); // main.ts sends it to the scene when it is true
  const open = () => card.open(p.taskCard(store.selectedTask(), "role:software-architect", NOW));
  // the role is archived while the person answers a request
  open();
  answer.focus();
  card.update(null);
  eq([had, document.activeElement === answer], [[false], true], "the focus was somewhere else");
  open();
  host.querySelector(".voxel-card__close").focus();
  card.update(null);
  open();
  host.querySelector(".voxel-card__persons").focus();
  card.close();
  eq(had, [false, true, true], "it was in the card");
});

// ---- the open card drawn a minute later: the focus, the scroll and the marked person stay. Who draws it each minute is
// main.ts (I10), and that is `n2.minute` in test-card.mjs ----
await check("place.card-minute", () => {
  const store = opened([codex, claude], [place([codex, claude], CL)]);
  const host = new Node0("div");
  page.append(host);
  Node0.prototype.scrollIntoView = () => {};
  const card = new p.IslandCard(host, async () => ({ status: "missing", description: null, model: null, prompt: null, promptBytes: 0, promptTruncated: false, plugin: null, version: null }));
  const at = (now) => p.taskCard(store.selectedTask(), `@${CL}/role:software-engineer`, now);
  card.open(at(NOW), at(NOW).agents[0].id);
  const list = host.querySelector(".voxel-card__persons"), body = host.querySelector(".voxel-card__body");
  const meta = () => host.querySelector(".voxel-card__meta").textContent;
  const rows = () => host.querySelectorAll(".voxel-card__agent");
  const was = { meta: meta(), rows: rows() };
  list.focus();
  body.scrollTop = 40;
  card.update(at(NOW + MIN));
  ok(meta() !== was.meta && meta().includes(at(NOW + MIN).timeText), `${was.meta} → ${meta()}`);
  eq([document.activeElement === list, body.scrollTop, rows().length === was.rows.length && rows().every((r, i) => r === was.rows[i]), rows()[0].attrs["aria-selected"]], [true, 40, true, "true"]);
  card.close();
});

// ---- a request never takes the focus nor the scroll of the one before ----
await check("place.focus", () => {
  const questions = [{ question: "¿Sigo?", header: null, multiSelect: false, options: [{ label: "Sí", description: null }, { label: "No", description: null }] }];
  const root = new Node0("div");
  page.append(root);
  const chat = p.createChat(root);
  const control = new p.ControlUi(() => {});
  const store = opened([asks(claude, 1, "Bash")]);
  const panel = new p.Panel(new Node0("div"), store, { onGoClaude: () => {} }, control);
  /** As main.ts draws it. The words are the same for every request, as they may be. */
  const draw = (s, o = {}) => {
    const all = { perm: [], ask: [], ...o };
    control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: all.ask, readOnly: [], permHolds: all.perm, permReadOnly: [], rev: 1 };
    store.load(snap([s]));
    chat.setWait({ sessionId: CL, speakerAgentId: "main", roleKey: "main", speaker: o.speaker ?? "Claude", kind: "permission", text: "¿Puedo?", ...(o.notice && { notice: o.notice }) }, (host) => panel.renderChoices(host, CL), panel.requestKey(s), o.news ?? true);
  };
  const box = () => root.querySelector(".voxel-dialog--wait");
  const find = (fid) => root.querySelectorAll("[data-fid]").find((n) => n.dataset.fid.startsWith(fid));
  const on = () => (document.activeElement === box() ? "el diálogo" : document.activeElement.dataset.fid ?? document.activeElement.tagName);
  const perm = asks(claude, 1, "Bash"), A = hold(CL, "h1", 1), B = hold(CL, "h2", 2);
  const status = root.querySelector(".voxel-chat__status");
  for (const button of ["perm-approve:", "perm-reject:", "perm-release:"]) {
    draw(perm, { perm: [A, B] });
    find(button).focus();
    box().scrollTop = 30;
    const before = on();
    ok(before.startsWith(button), before);
    draw(perm, { perm: [A, B], speaker: "Claude · ahora" });
    eq([on(), box().scrollTop], [before, 30], `${button} the same one drawn again`);
    draw(perm, { perm: [B] });
    eq([on(), box().scrollTop], ["el diálogo", 0], `${button} the next one`);
    draw(perm, { perm: [B] });
    eq(on(), "el diálogo", `${button} the next one drawn again`);
  }
  // the request itself, which is where it is read by key
  draw(perm, { perm: [A, B] });
  box().focus();
  box().scrollTop = 30;
  draw(perm, { perm: [A, B], speaker: "Claude · ahora" });
  eq([on(), box().scrollTop], ["el diálogo", 30], "the request drawn again");
  const old = box();
  draw(perm, { perm: [A, B], notice: "Este es otro pedido de la misma tarea." });
  eq([on(), box().scrollTop, box() !== old], ["el diálogo", 30, true], "and in another box");
  draw(perm, { perm: [B] });
  eq([on(), box().scrollTop], ["el diálogo", 0], "the next one");
  eq([box().tabIndex, box().attrs.role, box().attrs["aria-labelledby"], box().attrs["aria-describedby"]], [0, "dialog", "voxel-wait-speaker", "voxel-wait-question"]);
  // the button that was pressed is off while it goes out: the place is not lost, for the one that comes next
  draw(perm, { perm: [A, B] });
  find("perm-approve:").focus();
  draw(perm, { perm: [{ ...A, sending: true }, B] });
  eq(on(), "el diálogo", "sending");
  draw(perm, { perm: [B] });
  eq(on(), "el diálogo");
  // the questions
  const question = (id) => ({ ...claude, status: "waiting", wait: { reason: "question", since: 1 }, waitToolUseId: id, waitDetail: { kind: "questions", questions } });
  const ask = (id) => ({ toolUseId: id, sessionId: CL, questions, deadline: Date.now() + MIN, sending: false });
  for (const button of ["pick:", "release:", "send:"]) {
    draw(question("q1"), { ask: [ask("q1")] });
    const input = root.querySelectorAll("[data-fid]").filter((n) => n.dataset.fid.startsWith("pick:"))[1];
    input.checked = true;
    for (const fn of root.querySelector(".wform").on.change) fn({ target: input });
    (button === "pick:" ? input : find(button)).focus();
    const before = on();
    ok(before.startsWith(button), before);
    draw(question("q1"), { ask: [ask("q1")] });
    eq(on(), before, `${button} the same one drawn again`);
    draw(question("q2"), { ask: [ask("q2")] });
    eq(on(), "el diálogo", `${button} the next one`);
    eq([find("send:").disabled, root.querySelectorAll(".wopt input").some((n) => n.checked)], [true, false], "with nothing chosen");
  }
  // the focus was somewhere else: it stays, and the change is told
  const outside = new Node0("button");
  page.append(outside);
  draw(perm, { perm: [A, B] });
  outside.focus();
  status.textContent = "";
  draw(perm, { perm: [A, B] });
  eq(status.textContent, "", "the same one says nothing");
  draw(perm, { perm: [B] });
  eq([document.activeElement === outside, status.textContent], [true, "Otro pedido. Claude: ¿Puedo?"]);
  status.textContent = "";
  draw(perm, { news: false });
  eq(status.textContent, "", "the same one, that is only to be read now");
  chat.setWait(null, () => {}, null, true);
});

// ---- the first load, that may fail ----
await check("place.load", async () => {
  const real = [globalThis.setTimeout, globalThis.clearTimeout, console.warn];
  let timers = [], ids = 0;
  globalThis.setTimeout = (fn, ms) => { timers.push([++ids, fn, ms]); return ids; };
  globalThis.clearTimeout = (id) => { timers = timers.filter(([x]) => x !== id); };
  console.warn = () => {};
  const settle = async () => { for (let i = 0; i < 20; i++) await 0; };
  try {
    let asked = [], shown = true;
    const took = [], fails = [];
    const loader = new p.SnapshotLoader(() => new Promise((ok, no) => asked.push({ ok, no })), (s) => took.push(s), () => fails.push([loader.loaded, loader.failed]), () => shown);
    const answer = async (how, v) => { asked.shift()[how](v); await settle(); };
    const waits = [];
    void loader.load();
    for (let i = 0; i < 7; i++) {
      eq([asked.length, timers.length], [1, 0], "one load at a time, and nothing waiting meanwhile");
      await answer("no", "timed out waiting on channel");
      eq([asked.length, timers.length], [0, 1]);
      waits.push(timers[0][2]);
      timers.shift()[1]();
    }
    eq(waits, [2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    eq([took.length, fails.length, fails[6]], [0, 7, [false, true]]);
    // it comes: nothing is left to try
    await answer("ok", "una");
    eq([took, loader.loaded, loader.failed, timers.length, asked.length], [["una"], true, false, 0, 0]);
    // two who ask at once share it; after coming back to the window, one more goes after the one on its way, whoever asks
    const done = [];
    for (const [i, fresh] of [false, false, true, true, false].entries()) loader.load(fresh).then(() => done.push(i));
    eq(asked.length, 1);
    await answer("ok", "dos");
    eq([done.sort(), asked.length], [[0, 1], 1], "the ones who asked for a new one wait for it");
    await answer("ok", "tres");
    eq([done.sort(), took, asked.length], [[0, 1, 2, 3, 4], ["una", "dos", "tres"], 0]);
    // the retry that waits gives way to a load that comes first
    void loader.load();
    await answer("no");
    eq([timers.length, timers[0][2], loader.loaded], [1, 2000, true], "it starts again from the shortest wait");
    void loader.load(true);
    eq([timers.length, asked.length], [0, 1]);
    // hidden: the retry does nothing, coming back loads
    await answer("no");
    shown = false;
    timers.shift()[1]();
    eq(asked.length, 0);
  } finally {
    [globalThis.setTimeout, globalThis.clearTimeout, console.warn] = real;
  }
});

// ---- the lines of the story that wait while a request is on screen ----
await check("place.queue", () => {
  // the clock of the chat, by hand
  const real = [globalThis.setTimeout, globalThis.clearTimeout];
  let timers = [], ids = 0;
  globalThis.setTimeout = (fn) => { timers.push([++ids, fn]); return ids; };
  globalThis.clearTimeout = (id) => { timers = timers.filter(([x]) => x !== id); };
  try {
    const line = (n, o = {}) => ({ key: `k${n}`, sessionId: CL, speakerAgentId: `a${n}`, roleKey: "main", speaker: "Claude", text: `Claude: ${n}`, time: "10:00", live: true, ...o });
    /** Says `lines` with a request on screen and answers it: who speaks from then on, in order, and what the history has. */
    const told = (lines) => {
      const root = new Node0("div");
      page.append(root);
      const chat = p.createChat(root);
      const said = [];
      chat.setWait({ sessionId: CL, speakerAgentId: "main", roleKey: "main", speaker: "Claude", kind: "question", text: "¿Sigo?" }, () => {}, "r1", true);
      chat.onSpeaker((id) => said.push(id));
      for (const l of lines) chat.say(l);
      eq(said, [], "nobody speaks over a request");
      chat.setWait(null, () => {}, null, true);
      for (let i = 0; i < 50 && timers.length; i++) timers.shift()[1]();
      chat.toggleHistory(true);
      return { said, history: root.querySelectorAll("li").length };
    };
    const forty = Array.from({ length: 40 }, (_, i) => line(i + 1));
    eq(told(forty), { said: ["a36", "a37", "a38", "a39", "a40"], history: 40 });
    eq(told(forty.slice(0, 5)).said, ["a1", "a2", "a3", "a4", "a5"], "five are not too many");
    const asked = forty.map((l, i) => (i === 2 || i === 9 ? { ...l, asks: true } : l));
    eq(told(asked), { said: ["a3", "a10", "a36", "a37", "a38", "a39", "a40"], history: 40 }, "what asks for something stays, in its place, besides the last five");
    eq(told(asked.map((l) => ({ ...l, asks: true }))).said.length, 40, "never dropped, however many");
    const requests = forty.slice(0, 5).map((l) => ({ ...l, asks: true }));
    eq(told([...requests, ...forty.slice(5, 7)]).said, ["a1", "a2", "a3", "a4", "a5", "a6", "a7"], "five that ask do not take the place of the others");
    // the real lines: a question of the story, and a permission of this window
    const s = opened([asks(claude, 1, "Bash")]).selected();
    const feed = new p.StoryFeed(async () => null);
    const ev = (kind) => ({ sessionId: CL, seq: 1, atMs: NOW, agentId: "main", kind });
    eq([feed.say(ev("question"), s).asks, feed.say(ev("compact"), s).asks, feed.permissionLine(s, { speakerAgentId: "main", roleKey: "main", speaker: "Claude", text: "¿Puedo?" }, "h1").asks], [true, undefined, true]);
  } finally {
    [globalThis.setTimeout, globalThis.clearTimeout] = real;
  }
});

await check("place.same-buttons", () => {
  // what grows above the buttons does not move them while they are in sight
  const root = new Node0("div");
  page.append(root);
  const chat = p.createChat(root);
  const draw = (top) => chat.setWait({ sessionId: CL, speakerAgentId: "main", roleKey: "main", speaker: "Claude", kind: "permission", text: "¿Puedo?" }, (host) => {
    // straight under the box: the least DOM scrolls only what is there
    const row = Object.assign(new Node0("div"), { className: "wrow" });
    row.getBoundingClientRect = () => { const t = top - box().scrollTop; return { top: t, bottom: t + 28 }; };
    host.append(row);
  }, "r1", true);
  const box = () => root.querySelector(".voxel-dialog--wait");
  draw(200);
  box().box = [0, 0, 300, 168];
  box().scrollTop = 80;
  draw(217);
  eq(box().scrollTop, 97, "it grew 17 px");
  draw(200);
  eq(box().scrollTop, 80, "and back");
  box().scrollTop = 0;
  draw(217);
  eq(box().scrollTop, 0, "out of sight: what is being read stays");
  chat.setWait(null, () => {}, null, true);
});

await check("place.shifted", () => {
  /** `tops` are inside of what it scrolls. */
  const dialog = (tops, o = {}) => {
    const d = Object.assign(new Node0("div"), { box: [0, 100, 300, 168], scrollHeight: 400, scrollTop: 0, ...o });
    for (const [fid, top] of Object.entries(tops)) d.append(Object.assign(new Node0("button"), { dataset: { fid }, box: [10, top, 80, 28] }));
    return p.placed(d);
  };
  /** Whether each one counts as moved, after the ones before it. */
  const moves = (first, ...rest) => {
    let base = first;
    return rest.map((now) => { const next = p.follow(base, now); base = next.base; return next.moved; });
  };
  const base = dialog({ a: 300, b: 330 });
  for (const [name, now, moved] of [
    ["nothing", dialog({ a: 300, b: 330 }), false],
    ["the user scrolled", dialog({ a: 300, b: 330 }, { scrollTop: 60 }), false],
    ["it grew above them", dialog({ a: 317, b: 347 }, { scrollHeight: 417 }), true],
    ["it grew, and the scroll made up for it", dialog({ a: 317, b: 347 }, { scrollHeight: 417, scrollTop: 17 }), false],
    ["it grew under them", dialog({ a: 300, b: 330 }, { scrollHeight: 417 }), false],
    ["one moved", dialog({ a: 300, b: 300 }), true],
    ["a new one", dialog({ a: 300, b: 330, c: 360 }), true],
    ["one left", dialog({ a: 300 }), false],
    ["one pixel", dialog({ a: 301, b: 329 }), false],
    ["more than one", dialog({ a: 300, b: 331.1 }), true],
  ]) eq(moves(base, now), [moved], name);
  // at 125 or 150 % the places come with fractions, and scrolling leaves them at one side or the other of the half
  const half = dialog({ a: 300.5, b: 330.5 });
  for (const top of [300.4, 300.5, 300.6, 299.9]) eq(moves(half, dialog({ a: top, b: top + 30 }, { scrollTop: 60 })), [false], `scrolled to ${top}`);
  // many small ones are a big one, also with the user scrolling meanwhile
  const steps = (by, scroll = 0) => [1, 2, 3, 4].map((n) => dialog({ a: 300 + n * by, b: 330 + n * by }, { scrollTop: n * scroll }));
  eq(moves(base, ...steps(0.6)), [false, true, false, true], "adding up");
  eq(moves(base, ...steps(0.4)), [false, false, true, false], "adding up, smaller");
  eq(moves(base, ...steps(0.6, 30)), [false, true, false, true], "adding up under a scroll");
  // made up for by the scroll, but not quite, each time it grows
  eq(moves(base, ...[1, 2, 3, 4].map((n) => dialog({ a: 300 + n * 17, b: 330 + n * 17 }, { scrollHeight: 400 + n * 17, scrollTop: n * 16.4 }))), [false, true, false, true], "what is left of each growth");
  // at the foot of a permission: they do not move with the scroll, and what scrolls behind them is not in sight
  const foot = (top, o = {}, at = 230) => {
    const d = Object.assign(new Node0("div"), { box: [0, 100, 300, 168], scrollHeight: 400, scrollTop: 0, ...o });
    const button = (fid, box) => Object.assign(new Node0("button"), { dataset: { fid }, getBoundingClientRect: () => ({ left: box[0], top: box[1] }) });
    const row = Object.assign(new Node0("div"), { className: "wrow wfoot", getBoundingClientRect: () => ({ top: at }) });
    row.append(button("a", [10, at + 6]), button("b", [90, at + 6]));
    d.append(row, button("c", [10, top - d.scrollTop]));
    return p.placed(d);
  };
  for (const [name, from, now, moved] of [
    ["the user scrolled", foot(200), foot(200, { scrollTop: 40 }), false],
    ["the user brought it in sight", foot(300), foot(300, { scrollTop: 90 }), false],
    ["it grew above, out of sight", foot(300), foot(334, { scrollHeight: 434 }), false],
    ["it grew above, in sight", foot(200), foot(217, { scrollHeight: 417 }), true],
    ["it came in sight by itself", foot(300), foot(200, { scrollHeight: 300 }), true],
    ["the foot moved", foot(200), foot(200, {}, 247), true],
    ["the foot moved with the scroll", foot(200), foot(200, { scrollTop: 17 }, 213), true],
  ]) eq(moves(from, now), [moved], name);
  // to one side and back is nowhere
  eq(moves(base, ...[0.6, 0, 0.6, 0, -0.6, 0].map((by) => dialog({ a: 300 + by, b: 330 + by }))), Array(6).fill(false), "back and forth");
});

await check("place.same-asked", () => {
  // held, then only to be read, then held again: one request; and another one that comes after is not taken for it
  const by = (holdId, since = 5) => ({ sessionId: CL, holdId, toolUseId: null, since });
  let told = by("h1");
  const next = (asked) => { const same = p.sameAsked(asked, told); told = same ? p.alsoNamed(asked, told) : asked; return same; };
  eq([next(by(null)), next(by("h1")), next(by(null)), next(by("h2")), next(by(null, 9))], [true, true, true, false, false]);
});

await check("place.wait-order", () => {
  const a = asks(codex, 200, "Bash"), b = asks(claude, 100, "Bash"), c = asks(lone, 50, "Bash");
  const store = opened([{ ...a, tool: OTHER }, b, c], [place([a, b], CL)]);
  store.select(T);
  const waits = store.waitingForUser();
  eq(waits.map((s) => s.id), [CL2, CL, CX]);
  const t = store.selectedTask();
  eq(p.waitOf(t, waits, null).id, CL, "the oldest one of this task, never of another");
  eq(p.waitOf(t, waits, p.askedBy(a)).id, CX, "the one on screen stays under the pointer");
  eq(p.waitOf(t, waits, p.askedBy({ ...a, wait: { reason: "permission", since: 1 } })).id, CL, "the one on screen was solved");
  eq(p.waitOf(t, waits, p.askedBy(c)).id, CL, "one of another task is not kept");
  eq(p.waitOf(t, [c], null), undefined);
  eq(p.waitOf(null, waits, null), undefined);
  // the hook dates a permission and then the core does it again: the same one stays, though an older one is there
  const control = new p.ControlUi(() => {});
  control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [hold(CX, "h1", 90)], permReadOnly: [], rev: 1 };
  const held = opened([codex, b], [place([codex, b], CL)]);
  const panel = new p.Panel(new Node0("div"), held, { onGoClaude: () => {} }, control);
  const shown = (keep) => p.waitOf(held.selectedTask(), panel.cards(), keep, (s) => panel.asked(s));
  eq([shown(null).id, shown(null).wait.since], [CX, 90]);
  const keep = panel.asked(shown(null)); // on screen, or just chosen from a notice
  held.apply(delta({ sessionsUpserted: [{ ...codex, ...asks(codex, 500, "Bash"), tool: { ...CLAUDE, label: "Uno" }, agents: [] }] }));
  eq([shown(null).id, shown(keep).id, shown(keep).wait.since], [CL, CX, 500], "the dialog went to another session with its request alive");
  // solved, with another one of that session behind it: now the oldest
  control.status.permHolds = [hold(CX, "h2", 95)];
  eq(shown(keep).id, CL);
  // the same words for one without a hold: by its tool use, else by its hour
  const by = (o) => ({ sessionId: CX, holdId: null, toolUseId: null, since: 5, ...o });
  for (const [x, y, one] of [
    [{ toolUseId: "t", since: 1 }, { toolUseId: "t" }, true], [{ toolUseId: "t" }, { toolUseId: "u" }, false], [{}, {}, true], [{}, { since: 6 }, false],
    [{}, { holdId: "h" }, true], [{ holdId: "h", toolUseId: "t" }, { holdId: "h", toolUseId: "u", since: 9 }, true], [{}, { sessionId: CL }, false],
  ]) eq(p.sameAsked(by(x), by(y)), one, JSON.stringify([x, y]));
  // a closed one asks for nothing
  eq(opened([{ ...b, ...closed }], [place([b], CL)]).waitingForUser(), []);
});

await check("place.answerable-first", () => {
  // one that can only be read never covers one that can be answered; permissions and questions count the same
  const since = Date.now() - 5 * MIN;
  const first = { ...codex, tool: { ...CLAUDE, label: "Uno" } };
  const questions = [{ header: null, question: "¿Cuál?", multiSelect: false, options: [{ label: "A" }] }];
  const wants = (s, kind, at) => kind === "perm" ? asks(s, since + at, "Bash")
    : { ...s, status: "waiting", wait: { reason: "question", since: since + at }, waitToolUseId: `q-${s.id}`, waitDetail: { kind: "questions", questions } };
  for (const [ka, kb] of [["perm", "perm"], ["perm", "question"], ["question", "perm"], ["question", "question"]]) {
    const name = `${ka} y ${kb}`;
    const a = wants(first, ka, 1), b = wants(claude, kb, 2), kinds = { [CX]: ka, [CL]: kb };
    const store = opened([a, b], [place([a, b], CX)]);
    const control = new p.ControlUi(() => {});
    const panel = new p.Panel(new Node0("div"), store, { onGoClaude: () => {} }, control);
    /** `held` can be answered; `released` went to Claude; the others never came through the hook. */
    const set = (held, released = []) => {
      const of = (ids, kind) => ids.filter((id) => kinds[id] === kind);
      control.status = {
        state: "on", activatedAt: 0, appStartedAt: 0, rev: 1,
        holds: of(held, "question").map((id) => ({ toolUseId: `q-${id}`, sessionId: id, questions, createdAt: since, deadline: Date.now() + MIN, sending: false })),
        readOnly: of(released, "question").map((id) => ({ toolUseId: `q-${id}`, reason: "released", at: Date.now() })),
        permHolds: of(held, "perm").map((id) => hold(id, `h-${id}`, since)),
        permReadOnly: of(released, "perm").map((id) => ({ sessionId: id, reason: "timeout", at: Date.now() })),
      };
    };
    const shown = (keep = null) => p.waitOf(store.selectedTask(), panel.cards(), keep, (s) => panel.asked(s), (s) => panel.answers(s));
    set([CL]);
    eq(shown().id, CL, `${name}: the oldest one can only be read`);
    set([CX, CL]);
    eq(shown().id, CX, `${name}: the oldest of two`);
    const onA = panel.asked(shown()), onB = panel.asked(store.sessions.get(CL));
    eq(shown(onB).id, CL, `${name}: the one on screen stays while it can be answered`);
    set([CL], [CX]);
    eq(shown(onA).id, CL, `${name}: the one on screen went to Claude or ran out`);
    ok(panel.requestKey(store.sessions.get(CX)) !== panel.requestKey(store.sessions.get(CL)), "the guard has to see it change");
    set([], [CX, CL]);
    eq([shown().id, shown(onB).id], [CX, CL], `${name}: none can be answered, as before`);
    // the tool does not take answers from here, whatever the hook holds
    const mute = opened([{ ...a, tool: OTHER }, b], [place([a, b], CX)]);
    set([CX, CL]);
    const other = new p.Panel(new Node0("div"), mute, { onGoClaude: () => {} }, control);
    eq(p.waitOf(mute.selectedTask(), other.cards(), null, (s) => other.asked(s), (s) => other.answers(s)).id, CL, `${name}: OTHER`);
  }
});

await check("place.perm-news", () => {
  // two permissions held in one wait are two lines of the history, also with a moment without a hold between them
  const seen = [], feed = new p.StoryFeed(async () => null), s = asks(claude, 100, "Bash");
  const told = [null, "h1", null, "h2", null, "h1"].map((holdId, i) => {
    const asked = p.askedBy({ ...s, wait: { ...s.wait, since: i < 2 ? 100 : 105 } }, holdId);
    if (i === 2) p.isNews(seen, { ...asked, holdId: "h1" }); // the core dates it again while it is held
    const news = p.isNews(seen, asked);
    if (news) feed.addLocal(CL, feed.permissionLine(s, p.waitDialog(s, new p.ControlUi(() => {})), holdId));
    return news;
  });
  eq([told, feed.lines(s, NOW).length], [[true, false, false, true, false, false], 2]);
});

await check("place.dismiss", async () => {
  sent.length = 0;
  await p.dismissTask(T);
  eq(sent, [["dismiss_task", { placeId: T }]]);
  const store = opened([codex, claude, lone], [place([codex, claude], CL)]);
  eq([store.tasks().get(T).known, store.tasks().get(CL2).known], [true, false], "a made up place is not a task of the core");
});

// ADR 0044: the agent of a held permission still works for the core; the world says that it asks.
await check("place.asks", () => {
  const status = (...permHolds) => ({ state: "active", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds, permReadOnly: [], rev: 1 });
  const by = (sessionId, agentId) => ({ ...hold(sessionId, `h-${sessionId}-${agentId}`, 1), agentId });
  const two = agent("b2", role("software-engineer"), { activity: "running" });
  const both = { ...claude, agents: [...claude.agents, two] };
  const t = opened([codex, both], [place([codex, both], CL)]).selectedTask();
  const plain = p.taskWorld(t, NOW), before = structuredClone(plain);
  const every = (w) => [w.main, ...w.islands].flatMap((i) => i.people.map((x) => ({ ...x, island: i })));
  const asking = (...holds) => every(p.withHolds(plain, t, status(...holds))).filter((x) => x.asks).map((x) => x.id);
  const here = (sessionId, id) => p.islandId(t, sessionId, id);
  // nobody asks: the same world, so nothing is drawn again
  for (const st of [null, status(), { ...status(by(CL, "b2")), state: "off" }]) ok(p.withHolds(plain, t, st) === plain);
  eq(asking(by(CL, "b2")), [here(CL, "b2")]);
  eq(asking(by(CL, null)), [here(CL, "main")]);
  eq(asking(by(CX, null)), [here(CX, "main")], "each session has its Main");
  eq(asking(by(CL, "a1")), [here(CL, "a1")], "the two sessions have an a1");
  eq(asking(by(CX, "a1")), [here(CX, "a1")]);
  eq(asking(by(CL, "b1"), by(CX, null)).sort(), [here(CL, "b1"), here(CX, "main")].sort(), "two at once");
  // nobody else is marked for one that is not here
  for (const h of [by(CL, "nadie"), by(CX, "b2"), by(CL2, "b2"), by(CL2, null), by(CL, `@${CX}/main`), by(CL, `@${CX}/a1`)]) eq(asking(h), [], `${h.sessionId} ${h.agentId}`);
  const gone = { ...codex, status: "closed" }, shut = opened([gone, both], [place([gone, both], CL)]).selectedTask();
  eq(every(p.withHolds(p.taskWorld(shut, NOW), shut, status(by(CX, null)))).filter((x) => x.asks), [], "a closed session asks for nothing");
  // its mark and the ones of its island stay as the core has them; the text does not say that it runs
  const w = p.withHolds(plain, t, status(by(CL, "b2"), by(CX, "a1")));
  const of = (id) => every(w).find((x) => x.id === id);
  eq([of(here(CL, "b2")).mark, of(here(CL, "b2")).statusText, of(here(CL, "b1")).statusText], ["work", "Pide permiso", "En ejecución"]);
  eq([of(here(CL, "b2")).island.mark, of(here(CL, "b2")).island.statusText], ["work", "En ejecución"], "the other one of the island goes on");
  eq(of(here(CX, "a1")).island.statusText, "Pide permiso", "alone on its island");
  eq(plain, before, "the world it was given does not change");
  eq(JSON.stringify(p.withHolds(plain, t, status())), JSON.stringify(plain));
});

// ADR 0044: the card says who asks from the same data as the sign: its row, the count and the order.
await check("place.asks-card", () => {
  const status = (...permHolds) => ({ state: "active", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds, permReadOnly: [], rev: 1 });
  const by = (sessionId, agentId) => ({ ...hold(sessionId, `h-${sessionId}-${agentId}`, 1), agentId });
  const eng = (id, k, activity = "running") => agent(id, role("software-engineer"), { activity, startedAt: NOW - k * MIN });
  const a = { ...claude, agents: [claude.agents[0], agent("a1", role("software-architect"), { activity: "running" }), eng("e1", 9), eng("e11", 3), eng("e2", 1, "done")] };
  const b = { ...codex, agents: [codex.agents[0], agent("a1", role("software-architect"), { activity: "running" }), eng("e1", 9)] };
  const t = opened([b, a], [place([b, a], CL)]).selectedTask();
  const at = (sessionId, local) => p.islandId(t, sessionId, local);
  const card = (sessionId, local, st) => p.taskCard(t, at(sessionId, local), NOW, st);
  const rows = (c) => c.agents.map((x) => `${x.id.split("/").at(-1)} ${x.head.split(" · ").at(-1)}`);
  /** On every island, whoever has «!» on the sign is who asks on the card, and it goes first. */
  const same = (st, label) => {
    const w = p.withHolds(p.taskWorld(t, NOW), t, st), out = [];
    for (const i of [w.main, ...w.islands]) {
      const c = p.taskCard(t, i.agentId, NOW, st), asks = i.people.filter((x) => x.asks).map((x) => x.id).sort();
      const says = c.agents.length ? c.agents.filter((x) => x.head.endsWith("Pide permiso")).map((x) => x.id).sort() : c.statusText === "Pide permiso" ? [i.agentId] : [];
      eq(says, asks, `${label}, ${i.agentId}`);
      eq(c.agents.slice(0, asks.length).map((x) => x.id).sort(), c.agents.length ? asks : [], `${label}, ${i.agentId}: who asks goes first`);
      if (i.people.length === 1) eq(c.statusText, i.statusText, `${label}, ${i.agentId}: one text for the sign and the card`);
      eq(c.mark, i.mark);
      out.push(...asks);
    }
    return out.sort();
  };
  const free = JSON.stringify(["main", "role:software-engineer", "role:software-architect"].flatMap((x) => [CL, CX].map((s) => card(s, x, null))));
  // several of a role, one asks: which one, and how many go on
  let st = status(by(CL, "e1"));
  eq(same(st, "one of three"), [at(CL, "e1")]);
  let c = card(CL, "role:software-engineer", st);
  eq([c.statusText, rows(c)], ["3 agentes: 1 pide permiso, 1 trabaja, 1 terminó", ["e1 Pide permiso", "e11 En ejecución", "e2 Terminó"]]);
  eq(card(CX, "role:software-engineer", st).statusText, "En ejecución", "the e1 of the other session goes on");
  // two at once, and it changes who asks
  st = status(by(CL, "e1"), by(CL, "e11"));
  same(st, "two of a role");
  c = card(CL, "role:software-engineer", st);
  eq([c.statusText, rows(c)], ["3 agentes: 2 piden permiso, 1 terminó", ["e11 Pide permiso", "e1 Pide permiso", "e2 Terminó"]]);
  eq(rows(card(CL, "role:software-engineer", status(by(CL, "e11")))), ["e11 Pide permiso", "e1 En ejecución", "e2 Terminó"]);
  // one agent on its island, in the two sessions with the same id, and each Main
  for (const s of [CL, CX]) {
    eq(same(status(by(s, "a1")), "one alone"), [at(s, "a1")]);
    c = card(s, "role:software-architect", status(by(s, "a1")));
    eq([c.statusText, rows(c)], ["Pide permiso", ["a1 Pide permiso"]]);
    eq(same(status(by(s, null)), "Main"), [at(s, "main")]);
    eq(card(s, "main", status(by(s, null))).statusText, "Pide permiso");
  }
  eq(same(status(by(CL, null), by(CX, "e1")), "Main and an agent").length, 2);
  // solved, off, or of nobody here: the card as it was
  for (const x of [null, status(), { ...status(by(CL, "e1")), state: "off" }, status(by(CL, "nadie"), by(CL2, "e1"))]) {
    eq(same(x, "nobody"), []);
    eq(JSON.stringify(["main", "role:software-engineer", "role:software-architect"].flatMap((i) => [CL, CX].map((s) => card(s, i, x)))), free);
  }
});

await check("place.dialog", () => {
  const control = new p.ControlUi(() => {});
  const by = (agentId) => { control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [{ ...hold(CL, "h", 1), agentId }], permReadOnly: [], rev: 1 }; };
  const a = asks(claude, NOW, "Bash");
  const shared = opened([codex, a], [place([codex, a], CX)]).selectedTask();
  const alone = opened([{ ...a, placeId: CL }]).selectedTask();
  const who = (t) => { const d = p.taskDialog(t, a, control, NOW); return [d.sessionId, d.speaker, d.speakerAgentId]; };
  by(null);
  eq([who(shared), who(alone)], [[CL, "Claude · a la vez", `${CL}/main`], [CL, "Claude", `${CL}/main`]]);
  by("b1"); // two sessions may have an Engineer each
  eq([who(shared), who(alone)], [[CL, "Claude · a la vez · L-software-engineer", `${CL}/b1`], [CL, "L-software-engineer", `${CL}/b1`]]);
  by("nadie");
  eq(who(shared)[1], "Claude · a la vez · Subagente", "one that is not here is not Main");
  eq(p.taskDialog(shared, claude, control, NOW), null, "it asks for nothing");
  // two of the same tool: which one asks, with nothing that an AI wrote
  const titled = agent("b1", role("general-purpose", "general"), { description: "Codex · ahora", activity: "writing" });
  const first = asks({ ...claude, agents: [claude.agents[0], titled] }, NOW, "Bash");
  const second = asks(within(T, session(CL2, CLAUDE, NOW - 20 * MIN, working)), NOW, "Bash");
  const third = { ...second, id: "s3" };
  const names = (list, t) => list.map((s) => p.taskDialog(t, s, control, NOW).speaker);
  const pairs = (list, places) => names(list, opened(list, places).selectedTask());
  control.status.permHolds = [];
  eq(pairs([first, second], [place([first, second], CL)]), ["Claude · ahora", "Claude · a la vez"]);
  const kid = launchedBy(CL, "main", second), kid2 = launchedBy(CL, "main", third), sub = launchedBy(CL, "b1", second);
  eq(pairs([first, kid], [place([first, kid], CL)]), ["Claude · ahora", "Claude · lo lanzó Main"]);
  eq(pairs([first, sub], [place([first, sub], CL)])[1], "Claude · lo lanzó L-general-purpose", "the role of who launched it, not its title");
  const h = p.hhmm(second.startedAt);
  eq(pairs([first, kid, kid2], [place([first, kid, kid2], CL)]).slice(1), [`Claude · lo lanzó Main, ${h} (1)`, `Claude · lo lanzó Main, ${h} (2)`]);
  const late = { ...kid2, startedAt: NOW - 5 * MIN };
  eq(pairs([first, kid, late], [place([first, kid, late], CL)])[2], `Claude · lo lanzó Main, ${p.hhmm(late.startedAt)}`);
  // the title of an agent goes after who asks, and none of these says the title of the session
  by("b1");
  eq(pairs([first, second], [place([first, second], CL)])[0], "Claude · ahora · «Codex · ahora»");
  ok(!pairs([first, kid, kid2], [place([first, kid, kid2], CL)]).some((x) => x.includes("PRIV")));
  // a session that came without its Main speaks with the name of its tool
  by(null);
  eq(p.taskDialog(alone, { ...a, agents: [] }, control, NOW).speaker, "Claude");
  eq(p.taskDialog(alone, { ...a, agents: [], tool: undefined }, control, NOW).speaker, "Herramienta sin identificar");
});

await check("place.request", () => {
  const control = new p.ControlUi(() => {});
  const panel = new p.Panel(new Node0("div"), opened([codex], []), { onGoClaude: () => {} }, control);
  const set = (...permHolds) => { control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds, permReadOnly: [], rev: 1 }; };
  const at = (since) => panel.requestKey(asks(claude, since, "Bash"));
  set(hold(CL, "h1", 1), hold(CL, "h2", 2));
  const first = at(5);
  eq(at(9), first, "the core dates the same permission later than the hook");
  set(hold(CL, "h2", 2));
  ok(at(5) !== first, "the next permission of the same session");
  set();
  ok(at(5) !== at(9), "another wait");
  ok(panel.requestKey(asks(codex, 5, "Bash")) !== at(5), "another session");
});

// ---- an agent does not pass for the tool of another session ----
await check("place.names", () => {
  const posing = (description) => ({ ...claude, agents: [claude.agents[0], agent("g1", role("general-purpose", "general"), { description, activity: "writing" })] });
  const name = (store, id = `@${CL}/role:general-purpose`) => island(world(store), id)?.name;
  const near = (s, ...others) => opened([codex, s, ...others], [place([codex, s], CX)]);
  eq(name(near(posing("Medir el arranque"))), "Medir el arranque");
  for (const title of ["Codex", " codex. ", "CÓDEX".normalize("NFC").replace("Ó", "O")]) eq(name(near(posing(title))), "L-general-purpose", title);
  // whatever the tool is called, and also when it is of another task
  const s = posing("Otra");
  eq(name(near(s)), "Otra", "no session of it is here");
  const elsewhere = near(s, { ...lone, tool: OTHER });
  elsewhere.select(T);
  eq(name(elsewhere), "L-general-purpose");
  const t = elsewhere.selectedTask();
  eq(p.taskCard(t, `@${CL}/role:general-purpose`, NOW).title, "L-general-purpose");
  const control = new p.ControlUi(() => {});
  control.status = { state: "on", activatedAt: 0, appStartedAt: 0, holds: [], readOnly: [], permHolds: [{ ...hold(CL, "h", 1), agentId: "g1" }], permReadOnly: [], rev: 1 };
  eq(p.taskDialog(t, asks(s, 1, "Bash"), control, NOW).speaker, "Claude · a la vez · L-general-purpose");
});

// ---- who has the task ----
await check("place.relay-watch", () => {
  const w = new p.RelayWatch();
  const at = (holder, o = {}) => opened([codex, { ...claude, ...o }], [place([codex, claude], holder)]).selectedTask();
  eq(w.next(at(CX)), null, "what was there is not news");
  eq(w.next(at(CL)).text, "Ahora sigue Claude.");
  eq(w.next(at(CL)), null, "once");
  // it came on screen with one session, and the first delta is the relay
  const other = opened([lone]).selectedTask();
  w.see(other);
  w.see(at(CX));
  const relay = w.next(at(CL));
  eq([relay.from.id, relay.text], [CX, "Ahora sigue Claude."]);
  // the new one is not at it yet: it is said when it is
  w.see(at(CX));
  eq(w.next(at(CL, { status: "idle" })), null);
  eq(w.next(at(CL)).text, "Ahora sigue Claude.");
  eq([w.next(null), w.next(at(CL))], [null, null]);
});

// ---- an hour of another day ----
await check("place.days", () => {
  const day = 24 * 60 * MIN;
  const noon = new Date(2026, 11, 23, 12, 0).getTime();
  eq([p.when(noon, noon + MIN), p.when(noon - day, noon), p.when(NaN, noon)], ["12:00", "22/12 12:00", "-"]);
  const legs = [leg(codex, noon - 2 * day, noon - 2 * day + 13 * MIN), leg(claude, noon - day, noon - MIN), leg(codex, noon - MIN, null)];
  const t = opened([codex, claude], [place([codex, claude], CX, legs)]).selectedTask();
  eq(p.trailRows(t, noon).map((r) => r.hours), ["21/12 12:00 – 12:13", "22/12 12:00 – 23/12 11:59", "desde 11:59"]);
  const open = opened([codex, claude], [place([codex, claude], CL, [leg(claude, noon - day, null)])]).selectedTask();
  eq(p.trailRows(open, noon).map((r) => r.hours), ["desde 22/12 12:00"]);
  eq(p.taskCard(t, "main", noon).place.legs[0].hours, "21/12 12:00 – 12:13");
  const gone = opened([codex, { ...claude, startedAt: noon - day, status: "closed" }], [place([codex, claude], CX)]).selectedTask();
  ok(island(p.taskWorld(gone, noon), REL).tokensText.endsWith(" · 22/12 12:00"), "the sign of a session of yesterday");
  const old = opened([{ ...lone, agents: [agent("main"), agent("a", role("Explore", "general"), { startedAt: noon - day })] }]).selectedTask();
  ok(p.taskCard(old, "role:Explore", noon).agents[0].head.startsWith("22/12 12:00 · "));
  ok(p.taskCard(old, "role:Explore", noon - day + MIN).agents[0].head.startsWith("12:00 · "));
});

// test:card tries it with the pointer and the keys
await check("place.guard", () => {
  const { GUARD_MS } = p;
  let now = 0, paints = [];
  const paint = () => { for (const then of paints.splice(0)) then(); };
  const fresh = () => { paints = []; return new p.ClickGuard((then) => paints.push(then), () => now); };
  const show = (g, key, at) => { now = at; g.show(key); };
  let g = fresh();
  show(g, null, 0);
  show(g, "a", 10);
  ok(g.blocks(10), "the first one: the click that was on its way to the world lands on it");
  paint();
  ok(g.blocks(10 + GUARD_MS - 1) && !g.blocks(10 + GUARD_MS), "it counts from the paint too");
  show(g, "a", 5000);
  eq([paints.length, g.blocks(5000)], [0, false], "the same one drawn again");
  show(g, "b", 6000);
  ok(g.blocks(9000), "not painted yet: nobody read it");
  now = 9000;
  paint();
  ok(g.blocks(9000 + GUARD_MS - 1) && !g.blocks(9000 + GUARD_MS), "it counts from the paint");
  // it left, and the next one came in another delta
  show(g, null, 10_000);
  show(g, "c", 11_499);
  ok(g.blocks(1e9));
  paint();
  show(g, null, 20_000);
  show(g, "d", 40_000);
  ok(g.blocks(1e9), "long after, somebody may be about to click too");
  paint();
  ok(!g.blocks(40_000 + GUARD_MS));
  show(g, null, 60_000);
  show(g, "d", 60_010);
  ok(g.blocks(1e9), "the same one, that left and came back");
  paint();
  // one after the other: the paint of the first does not count for the second
  show(g, "e", 70_000);
  const [first] = paints.splice(0);
  show(g, "f", 70_010);
  first();
  ok(g.blocks(1e9), "the paint of one that is gone");
  paint();
  ok(!g.blocks(70_010 + GUARD_MS));

  // the events, as the page gives them: a press, and the click it ends in, each with its own hour
  class Element0 { constructor(inside = true) { this.inside = inside; } closest(sel) { return sel === "button" || this.inside ? this : null; } }
  class Key0 { constructor(o) { Object.assign(this, { repeat: false, key: "" }, o); } }
  Object.assign(globalThis, { Element: Element0, KeyboardEvent: Key0 });
  const on = {};
  const send = (type, at, o = {}) => {
    let dropped = false;
    const e = Object.assign(type === "keydown" ? new Key0(o) : { ...o }, { type, timeStamp: at, target: o.target ?? new Element0(), preventDefault() {}, stopImmediatePropagation() { dropped = true; } });
    for (const fn of on[type] ?? []) fn(e);
    return !dropped;
  };
  const start = () => {
    for (const k of Object.keys(on)) delete on[k];
    g = fresh();
    g.watch({ addEventListener: (type, fn) => (on[type] ??= []).push(fn) }, ".x");
    show(g, "old", 0);
    show(g, "new", 10_000);
  };
  // pressed at 100 ms and let go at 750, by pointer and by key
  for (const [type, o] of [["pointerdown", {}], ["keydown", { key: " " }]]) {
    start();
    paint();
    send(type, 10_100, o);
    const click = (at) => {
      if (type === "keydown") send("keyup", at, o); // a space presses when it is let go
      return send("click", at, { detail: type === "keydown" ? 0 : 1 });
    };
    ok(!click(10_750), `${type}: a press from before the limit`);
    send(type, 10_800, o);
    ok(click(10_850), `${type}: the next one is good`);
  }
  // the page was stuck 900 ms before it could paint: the press made meanwhile is heard later
  start();
  now = 10_900;
  paint();
  send("pointerdown", 10_300);
  ok(!send("click", 10_350), "made before anything was painted");
  send("pointerdown", 11_500);
  ok(!send("click", 11_590), "700 ms after the change, but not of having it in sight");
  send("pointerdown", 11_600);
  ok(send("click", 11_650));
  // a press from before the change, let go long after; a click without a press; one outside the dialog
  start();
  paint();
  send("pointerdown", 9_990);
  ok(!send("click", 60_000));
  ok(send("click", 61_000));
  start();
  ok(!send("click", 10_001) && send("click", 10_002, { target: new Element0(false) }));
  // a key held down repeats: none of those presses a button, and its hour is the one of the first
  start();
  paint();
  send("keydown", 10_100, { key: "Enter" });
  ok(!send("keydown", 10_900, { key: "Enter", repeat: true }));
  ok(!send("click", 10_901, { detail: 0 }));

  // each click against its own press, whatever else is pressed meanwhile; and one that ended in no click stops nobody
  const down = (at, pointerId = 1) => send("pointerdown", at, { pointerId }), click = (at, pointerId = 1) => send("click", at, { detail: 1, pointerId });
  const key = (type, at, k = " ") => send(type, at, { key: k }), byKey = (at) => send("click", at, { detail: 0 });
  for (const [name, steps] of Object.entries({
    "an Enter while the mouse is down": () => { down(10_100); key("keydown", 11_500, "Enter"); return [byKey(11_500), click(11_600)]; },
    "the mouse while a space is down": () => { key("keydown", 10_100); down(11_500); const mouse = click(11_600); key("keyup", 11_700); return [mouse, byKey(11_700)]; },
    "an Enter while a space is down": () => { key("keydown", 10_100); key("keydown", 11_500, "Enter"); const enter = byKey(11_500); key("keyup", 11_600, "Enter"); key("keyup", 11_700); return [enter, byKey(11_700)]; },
    "two fingers": () => { down(10_100, 5); down(11_500, 6); return [click(11_600, 6), click(11_700, 5)]; },
  })) {
    start();
    paint();
    eq(steps(), [true, false], name);
  }
  for (const [name, stale] of Object.entries({
    "let go outside": () => down(10_100),
    "a space that pressed nothing": () => { key("keydown", 10_100); key("keyup", 10_200); },
    "an Enter that pressed nothing": () => { key("keydown", 10_100, "Enter"); key("keyup", 10_200, "Enter"); },
  })) {
    for (const next of [() => { down(11_500); return click(11_600); }, () => { key("keydown", 11_500); key("keyup", 11_600); return byKey(11_600); }, () => { key("keydown", 11_500, "Enter"); return byKey(11_500); }, () => byKey(11_600)]) {
      start();
      paint();
      stale();
      ok(next(), `${name}: it stopped the next one, ${next}`);
    }
  }
});

await check("place.guard-covered", () => {
  // what comes while the window is minimized is in sight only once it is back, however long it took and whatever was painted
  const { GUARD_MS } = p;
  let now = 0, paints = [];
  const g = new p.ClickGuard((then) => paints.push(then), () => now);
  const at = (t, fn) => { now = t; fn(); };
  const paint = () => { for (const then of paints.splice(0)) then(); };
  g.cover(true);
  at(100, () => g.show("a"));
  paint(); // a minimized window may still paint
  ok(g.blocks(1e9), "nobody saw it");
  at(60_000, () => g.cover(false));
  ok(g.blocks(1e9), "back, not painted yet");
  at(60_050, paint);
  ok(g.blocks(60_050 + GUARD_MS - 1) && !g.blocks(60_050 + GUARD_MS), "it counts from having it back in sight");
  // already read: saying it twice changes nothing, and covering it starts it again once it is back
  at(70_000, () => { g.cover(false); g.show("a"); });
  eq([paints.length, g.blocks(70_000)], [0, false], "one already read, told again");
  at(70_000, () => { g.cover(true); g.cover(true); g.show("a"); });
  ok(g.blocks(1e9), "read, and covered");
  at(80_000, () => { g.cover(false); g.cover(false); });
  ok(g.blocks(1e9), "read, back, not painted yet");
  at(80_020, paint);
  ok(g.blocks(80_020 + GUARD_MS - 1) && !g.blocks(80_020 + GUARD_MS), "read, and back");
  // it had been in sight less than its moment, painted or not
  for (const seen of [true, false]) {
    at(90_000, () => g.show(seen ? "b" : "c"));
    const early = paints.splice(0);
    if (seen) early[0]();
    at(90_100, () => g.cover(true));
    if (!seen) early[0]();
    ok(g.blocks(1e9), `covered at 100 ms, painted: ${seen}`);
    at(95_000, () => g.cover(false));
    paint();
    ok(g.blocks(95_000 + GUARD_MS - 1) && !g.blocks(95_000 + GUARD_MS), `back, painted before: ${seen}`);
  }
  // the buttons moved by themselves: also one already read, and never for good
  at(97_000, () => g.moved());
  ok(g.blocks(1e9), "moved, not painted yet");
  at(97_020, paint);
  ok(g.blocks(97_020 + GUARD_MS - 1) && !g.blocks(97_020 + GUARD_MS), "moved");
  at(98_000, () => { g.cover(true); g.moved(); g.cover(false); });
  at(98_020, paint);
  ok(!g.blocks(98_020 + GUARD_MS), "moved out of sight");
  // nobody asks: nothing to arm
  at(100_000, () => { g.show(null); g.cover(true); g.moved(); g.cover(false); });
  eq(paints.length, 0);
});

// found by random clicks and keys in the browser: a key pressed while the mouse is down must not renew the press
await check("place.guard-key-while-held", () => {
  class Element0 { closest() { return this; } }
  class Key0 { constructor(o) { Object.assign(this, { repeat: false, key: "" }, o); } }
  Object.assign(globalThis, { Element: Element0, KeyboardEvent: Key0 });
  let now = 0, paints = [];
  const on = {}, g = new p.ClickGuard((then) => paints.push(then), () => now);
  g.watch({ addEventListener: (type, fn) => (on[type] ??= []).push(fn) }, ".x");
  const send = (type, at, o = {}) => {
    let dropped = false;
    const e = Object.assign(type === "keydown" ? new Key0(o) : { ...o }, { type, timeStamp: at, target: new Element0(), preventDefault() {}, stopImmediatePropagation() { dropped = true; } });
    for (const fn of on[type] ?? []) fn(e);
    return !dropped;
  };
  g.show("old");
  now = 10_000;
  g.show("new");
  for (const then of paints.splice(0)) then();
  send("pointerdown", 10_100); // nobody read it yet, and the button stays down
  send("keydown", 11_500, { key: "Shift" });
  ok(!send("click", 11_600), "the click of a press made 100 ms after the change went through");
});

await check("place.guard-told", () => {
  // the buttons look like waiting for as long as a press on them would be dropped, and it is said once
  const { GUARD_MS } = p;
  let now = 0, paints = [], timers = [];
  const told = [];
  const g = new p.ClickGuard((then) => paints.push(then), () => now, (waits) => told.push([now, waits]), (then, ms) => timers.push([now + ms, then]));
  const paint = () => { for (const then of paints.splice(0)) then(); };
  /** The timers may come early. */
  const ring = (early) => { now = Math.max(...timers.map(([at]) => at)) - early; for (const [, then] of timers.splice(0)) then(); };
  g.show("a");
  now = 20.4;
  paint();
  now = 300; // the buttons move in the middle: it goes on, without a blink
  g.moved();
  now = 320.4;
  paint();
  eq(told, [[0, true]]);
  ring(5);
  eq([told.length, g.blocks(now)], [1, true], "a timer that comes early decides nothing");
  ring(0);
  eq([told.at(-1), g.blocks(now)], [[1020.4, false], false]);
  eq(timers.length, 0);
  now = 5000;
  g.cover(true);
  g.cover(false);
  g.show(null);
  paint();
  eq([told.slice(2), timers.length], [[[5000, true], [5000, false]], 0], "nobody asks: nothing waits");
});

await check("place.guard-any-order", () => {
  // whatever came before, a request takes a press 700 ms after it was painted in sight, and never sooner; and it looks like it
  const { GUARD_MS } = p, KEYS = ["a", "b", "c", null], WAITS = [0, 5, 16, 300, GUARD_MS, 1499, 1500, 5000];
  const play = (steps) => {
    let now = 0, frames = [], timers = [], shown = null, turn = 0, paintedAt = null, covered = false, looks = false;
    const see = () => { const mine = ++turn; paintedAt = null; if (shown !== null && !covered) frames.push([2, () => { if (mine === turn) paintedAt = now; }]); };
    const g = new p.ClickGuard((then) => frames.push([2, then]), () => now, (waits) => { looks = waits; }, (then, ms) => timers.push([now + ms, then]));
    steps.forEach((step, i) => {
      const [op, x] = step;
      if (op === "wait") now += x;
      else if (op === "cover") {
        if (x !== covered) {
          covered = x;
          see();
        }
        g.cover(x);
      } else if (op === "moved") {
        see();
        g.moved();
      } else if (op === "frame") {
        const due = frames.map(([left, then]) => [left - 1, then]);
        frames = due.filter(([left]) => left > 0);
        for (const [left, then] of due) if (left === 0) then();
      } else if (x !== shown) {
        shown = x;
        see();
        g.show(x);
      } else g.show(x);
      const ring = timers.filter(([at]) => at <= now);
      timers = timers.filter(([at]) => at > now);
      for (const [, then] of ring) then();
      const said = `paso ${i}: ${JSON.stringify(steps.slice(0, i + 1))}`;
      eq(looks, shown !== null && g.blocks(now), `se ve de otra manera: ${said}`);
      if (shown === null) return;
      const from = paintedAt === null ? null : paintedAt + GUARD_MS;
      if (from !== null) ok(!g.blocks(from), `no se puede apretar: ${said}`);
      ok(g.blocks(from === null ? 1e12 : from - 1), `se puede apretar antes de leerlo: ${said}`);
    });
  };
  const FRAMES = [["frame"], ["frame"]];
  play([["show", "h1"], ...FRAMES, ["show", "h2"], ["show", null], ...FRAMES, ["wait", 1501], ["show", "c"], ...FRAMES]);
  let seed = 7;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  for (let n = 0; n < 5000; n++) {
    play([...Array.from({ length: 14 }, () => pick([() => ["show", pick(KEYS)], () => ["wait", pick(WAITS)], () => ["frame"], () => ["cover", pick([true, false])], () => ["moved"]])()), ...FRAMES]);
  }
});

// ---- a core without tasks, or a session alone: as before ----
await check("place.alone", () => {
  const { placeId: _, ...bare } = lone;
  const many = [
    bare,
    { ...bare, id: CL, startedAt: NOW - 9 * MIN, status: "waiting", wait: { reason: "finished", since: NOW - MIN } },
    { ...bare, id: CX, tool: CODEX, displayName: "Con nombre", startedAt: NOW - 8 * MIN, agents: codex.agents },
    { ...bare, id: CX2, tool: CODEX, startedAt: NOW - 7 * MIN, status: "closed" },
    { ...bare, id: "s5", startedAt: NOW - 6 * MIN, stale: "quiet" },
    { ...asks(bare, NOW - 2 * MIN, "Bash"), id: "s6", startedAt: NOW - 5 * MIN },
  ];
  const own = many.map((s) => ({ ...s, placeId: s.id }));
  const ownPlaces = own.map((s) => place([s], s.id, [leg(s, s.startedAt, null)], { id: s.id, name: null }));
  for (const [label, store] of [["old core", opened(many)], ["own places", opened(own, ownPlaces)], ["places missing", opened(many.map((s) => ({ ...s, placeId: T })), [])]]) {
    eq(store.tasks().size, many.length, label);
    for (const t of store.tasks().values()) {
      const s = store.sessions.get(t.id);
      eq(p.taskWorld(t, NOW), p.worldModel(s, NOW), label);
      eq(p.trailLine(t), null, label);
    }
    const slot = (sessionId, title, elapsedText, o = {}) => ({ sessionId, title, working: true, waiting: false, elapsedText, selected: false, ...o });
    const bar = p.taskBar(store.tasks().values(), CL2, NOW);
    eq(bar.active, [slot(CL2, "otra", "10 m", { selected: true }), slot(CX, "Con nombre", "8 m"), slot("s6", "otra", "5 m", { working: false, waiting: true })], label);
    eq([bar.visible, bar.paused.map((x) => [x.sessionId, x.title])], [true, [[CL, "otra"]]], label);
    ok(/^Claude · en pausa hace 1 m · inicio \d\d:\d\d:\d\d$/.test(bar.paused[0].meta), bar.paused[0].meta); // a twin of the folder
    eq(p.taskCard(store.selectedTask(), "main", NOW), p.islandCard(store.selected(), "main", NOW), label);
    eq(p.taskInputs(store.tasks().values()), p.taskInputs(p.groupTasks(many).values()), label);
    eq(store.selectedTaskId, "s6", label); // the one that waits for the user, also when the app opens
    // a session that closes and leaves
    store.select(CX);
    store.apply(delta({ sessionsRemoved: [CX], placesRemoved: [CX] }));
    eq(store.selectedTaskId, "s6", label);
  }
});

// ---- the deltas in any order against a snapshot ----
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
await check("place.random", () => {
  const ROLES = ["software-architect", "software-engineer", "Explore"];
  let steps = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const next = random(seed);
    const any = (list) => list[Math.floor(next() * list.length)];
    const mix = (list) => list.map((x) => [next(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
    /** A whole state of the core: up to 6 sessions in up to 3 places, each place with who has it. */
    const state = () => {
      const sessions = [CX, CX2, CL, CL2, "s5", "s6"].filter(() => next() < 0.7).map((id, i) => {
        const tool = id.startsWith("codex:") ? CODEX : any([CLAUDE, OTHER]);
        const s = session(id, tool, NOW - (60 - i) * MIN, any([working, closed, {}, { status: "waiting", wait: { reason: any(["finished", "permission", "question"]), since: NOW - i } }]),
          mix(ROLES).slice(0, Math.floor(next() * 3)).map((r, k) => agent(`a${k}`, role(r), { activity: any(["done", "writing"]), activitySince: NOW - k * MIN })));
        return within(any([T, T2, id]), s);
      });
      const places = [...new Set(sessions.map((s) => s.placeId))].map((id) => {
        const list = sessions.filter((s) => s.placeId === id);
        for (const s of list.slice(1)) if (next() < 0.3) s.launchedBy = { sessionId: list[0].id, agentId: any(["main", "a0", "nadie"]) };
        const own = list.filter((s) => !s.launchedBy);
        const legs = next() < 0.2 ? [] : own.map((s) => leg(s, s.startedAt, any([null, s.lastActivityAt])));
        return place([...own, ...list.filter((s) => s.launchedBy)], any(own).id, legs, { id, name: id.startsWith("task:") ? "tarea" : null });
      });
      return { sessions, places };
    };
    let old = state();
    const live = opened(old.sessions, old.places);
    for (let step = 0; step < 8; step++, steps++) {
      const now = state();
      const has = (list, id) => list.some((x) => x.id === id);
      const parts = mix([
        ...mix(now.sessions).map((s) => ({
          ...arrive({ ...s, agents: mix(s.agents) }),
          agentsRemoved: (old.sessions.find((x) => x.id === s.id)?.agents ?? []).filter((a) => !has(s.agents, a.id)).map((a) => [s.id, a.id]),
        })),
        { sessionsRemoved: old.sessions.filter((s) => !has(now.sessions, s.id)).map((s) => s.id) },
        { placesRemoved: old.places.filter((x) => !has(now.places, x.id)).map((x) => x.id) },
        ...mix(now.places).map((x) => ({ placesUpserted: [x] })),
      ]);
      // half of the times in one delta, as the core sends them
      const whole = parts.reduce((all, part) => { for (const k of Object.keys(part)) all[k] = [...(all[k] ?? []), ...part[k]]; return all; }, {});
      const kept = live.selectedTaskId;
      const inOne = next() < 0.5;
      for (const part of inOne ? [whole] : parts) live.apply(delta(part));
      const why = `seed ${seed}, step ${step}`;
      if (inOne && has(now.places, kept)) eq(live.selectedTaskId, kept, `${why}: left its task`);
      if (now.sessions.some((s) => s.status !== "closed")) ok(live.selectedTask(), `${why}: nothing on screen`);
      const fresh = opened(now.sessions, now.places);
      // the same middle on both sides: the world on screen may keep an older one
      if (live.selectedTaskId) {
        fresh.select(live.selectedTaskId);
        fresh.middle = { taskId: live.selectedTaskId, sessionId: live.selectedTask().center.id };
        fresh.grouped = null;
        live.middle = { ...fresh.middle };
        live.grouped = null;
      }
      const view = (store) => {
        const tasks = [...store.tasks().values()].sort((a, b) => a.id.localeCompare(b.id));
        for (const t of tasks) {
          const w = p.taskWorld(t, NOW), ids = new Set(["main", ...w.islands.map((i) => i.agentId)]);
          eq(ids.size, w.islands.length + 1, `${why}: an island twice`);
          ok(w.islands.every((i) => ids.has(i.parentId)), `${why}: an island hangs from nothing`);
        }
        return {
          tasks: tasks.map((t) => [t.id, t.known, t.holder.id, t.center.id, t.sessions.map((s) => s.id), [...t.launched].sort(), p.trailRows(t, NOW), p.trailText(t)]),
          worlds: tasks.map((t) => p.taskWorld(t, NOW)),
          edges: p.edgeModel(p.taskInputs(tasks), live.selectedTaskId),
          bar: p.taskBar(tasks, live.selectedTaskId, NOW),
          waits: p.waitOf(live.selectedTaskId ? store.tasks().get(live.selectedTaskId) : null, store.waitingForUser(), null)?.id,
        };
      };
      eq(view(live), view(fresh), why);
      old = now;
    }
  }
  return `${steps} pasos`;
});

// ---- the bridges, with the real layout ----
const CATALOGUE = [
  ...["architect", "engineer", "test-engineer", "code-reviewer", "debugger", "security-reviewer"].map((k) => role(`software-${k}`)),
  ...["Explore", "general-purpose", "Plan", "otro:tester"].map((k) => role(k, "general")), role("product-discovery", "product"), role("content-scout", "content"),
];
/** With games: they have a hub of their own, apart from the one of the sessions of a task (`RELAY_TEAM`, ADR 0047). */
const WITH_GAME = [...CATALOGUE, role("game-designer", "game"), role("game-programmer", "game")];
/** Sessions of `size` agents with different roles, taken at random. */
function crowd(count, size, seed, catalogue = CATALOGUE) {
  const next = random(seed);
  return [CX, CL, CX2].slice(0, count).map((id, i) => {
    const roles = catalogue.map((r) => [next(), r]).sort((a, b) => a[0] - b[0]).slice(0, size);
    const start = NOW - (90 - i * 30) * MIN;
    return within(T, session(id, i % 2 ? CLAUDE : CODEX, start, {}, roles.map(([, r], k) => agent(`a${k}`, r, { startedAt: start + (k + 1) * MIN }))));
  });
}
const SEEDS = 20;
await check("place.relay-team", () => {
  ok(!WITH_GAME.some((r) => r.team === p.RELAY_TEAM), "a team of agents shares the hub of the relay");
});

await check("place.layout", () => {
  for (const roles of [CATALOGUE, WITH_GAME]) for (const [count, size] of [[2, 3], [2, 5], [2, 8], [3, 3], [3, 5]]) for (let seed = 1; seed <= SEEDS; seed++) {
    const list = crowd(count, size, seed, roles);
    const cross = crossings(layOut(world(opened(list, [place(list, list.at(-1).id)]))));
    eq(cross, [], `${count} sesiones de ${size}, semilla ${seed}`);
  }
  return `${SEEDS} mezclas de roles por tamaño`;
});

// The same places while they fill, agent by agent: what is placed does not move, so the last ones take what is left.
await check("place.layout-grown", () => {
  let tight = 0;
  for (const roles of [CATALOGUE, WITH_GAME]) for (const [count, size] of [[2, 5], [3, 5], [2, 8]]) for (let seed = 1; seed <= SEEDS; seed++) {
    const list = crowd(count, size, seed, roles);
    const store = opened([{ ...list[0], agents: list[0].agents.slice(0, 1) }], [place([list[0]], CX)]);
    const islands = new Map();
    for (let i = 0; i < count; i++) for (let k = 0; k <= size; k++) {
      store.apply(delta({ ...arrive({ ...list[i], agents: list[i].agents.slice(0, k + 1) }), placesUpserted: [place(list.slice(0, i + 1), list[i].id)] }));
      const was = spots(islands);
      const now = spots(layOut(world(store), islands));
      for (const id of Object.keys(was)) eq(now[id], was[id], `${id} moved`);
    }
    const cross = crossings(islands);
    // agents of that team take room on the hub of the sessions: a few bridges may cross until the task is opened again
    if (roles === CATALOGUE) eq(cross, [], `${count} sesiones de ${size}, semilla ${seed}`);
    else ok(cross.length <= 3, `${count} sesiones de ${size}, semilla ${seed}: ${cross.join("; ")}`);
    tight += Number(cross.length > 0);
  }
  return `con roles de game, ${tight} de ${3 * SEEDS} mezclas con algún cruce; sin ellos, ninguna`;
});

await check("place.privacy", () => {
  const list = [codex, claude, worker()];
  const store = opened([...list, lone], [place(list, CL, [leg(codex, NOW - 60 * MIN, NOW - 31 * MIN), leg(claude, NOW - 30 * MIN, null)])]);
  store.select(T);
  const t = store.selectedTask();
  const w = world(store);
  const shown = texts([w, p.trailRows(t, NOW), p.trailLine(t), p.taskBar(store.tasks().values(), T, NOW), p.edgeModel(p.taskInputs(store.tasks().values()), T),
    [w.main, ...w.islands].map((i) => p.taskCard(t, i.agentId, NOW))]).join(" | ");
  for (const bad of ["PRIV-", "codex:", CL, CX2.slice(6), "task:", "proj:"]) ok(!shown.includes(bad), `shows ${bad}`);
});

// ---- stage 3: a session of OpenCode, as the reader and the worker give it (docs/plan/etapa-3-ia-en-islas.md) ----
/** What is seen, by paragraph, row or heading: nothing of what is hidden. */
function drawn(node) {
  if (node.hidden) return [];
  if (["P", "H2", "H3", "LI"].includes(node.tagName)) return node.text === "" ? [] : [node.text];
  return node.children.flatMap((c) => (c instanceof Node0 ? drawn(c) : []));
}
/** The real card over the real store, at a step of the chain. `tool` puts another one in its place. */
function cardAt(name, step, islandId, tool) {
  const { store, at, s } = chain(Store, name, step);
  if (tool) s.tool = tool;
  const host = new Node0("div");
  page.append(host);
  const asked = [];
  const card = new p.IslandCard(host, async (plugin, name) => { asked.push(name); return { status: "missing", description: null, model: null, prompt: null, promptBytes: 0, promptTruncated: false, plugin: null, version: null }; });
  card.open(p.taskCard(store.selectedTask(), islandId, at));
  const seen = () => ({ mark: host.querySelector(".voxel-card__mark").text, lines: drawn(host) });
  /** The next delta comes with the card open. */
  const next = () => {
    const { at, delta } = CHAIN[name][++step];
    store.apply(structuredClone(delta));
    card.update(p.taskCard(store.selectedTask(), islandId, at));
  };
  return { store, at, asked, seen, next };
}
const GEN = "role:general-purpose";
const GLYPH = { work: "●", wait: "○", done: "✓" };
const noWaits = (label) => `${label} no informa si espera un permiso o una respuesta.`;
const LOCAL = "qwen3:8b en uso · lo sirve ollama";

/** The time that the sign and the card of an island say at that hour. */
function timesOf(store, islandId, now) {
  const w = p.taskWorld(store.selectedTask(), now);
  return [(islandId === "main" ? w.main : island(w, islandId)).timeText, p.taskCard(store.selectedTask(), islandId, now).timeText];
}
/** Its time at the hour of the step and one hour later: the first ones still run, and the others ended. */
const RUNS = ["recién", "1 h 0 m"];
const ENDED = ["recién", "recién"];
// «Estado × lo que se lee en pantalla», row by row: case, step, island, mark, state, times, tokens of the sign, «Modelo» of
// the card, and what else its card says. A group is counted only in its card.
const SEEN = [
  ["at work", "states", 0, "role:trabaja", "work", "En ejecución", RUNS, "3k tokens\nqwen3:8b", LOCAL, ["Lo lanzó Main"]],
  ["Main at work", "alone", 0, "main", "work", "En ejecución", RUNS, "3k tokens", LOCAL],
  ["Main just ended", "alone", 1, "main", "wait", "En espera", RUNS, "3k tokens", LOCAL],
  ["Main ended a while ago", "alone", 2, "main", "wait", "Inactivo", ["6 m", "1 h 6 m"], "3k tokens", LOCAL],
  ["finished", "states", 0, "role:termino", "done", "Terminó", ENDED, "3k tokens\nqwen3:8b", LOCAL, ["Lo lanzó Main"]],
  ["cut", "states", 0, "role:cortado", "wait", "Inactivo", ENDED, "3k tokens\nqwen3:8b", LOCAL, ["Lo lanzó Main"]],
  ["cut beside one that finished", "states", 0, GEN, "wait", ["Inactivo", "2 agentes: 1 inactivo, 1 terminó"], ENDED, "5k tokens\nqwen3:8b", LOCAL, ["Los lanzó Main"]],
  ["read in part", "states", 0, "role:termino-en-parte", "done", "Terminó", [/^empezó /, /^empezó /], "al menos 3k tokens\nqwen3:8b", LOCAL, ["empezó "]],
  ["unknown parent", "withoutParent", 0, GEN, "work", "En ejecución", RUNS, "4k tokens\nqwen3:8b", LOCAL, ["No sé quién lo lanzó"]],
  ["Main that is not there", "withoutParent", 0, "main", "wait", "Inactivo", RUNS, "sin dato de tokens", "Sin dato todavía"],
  ["no tokens, at work", "states", 0, "role:trabaja-sin-cuenta", "work", "En ejecución", RUNS, "sin dato de tokens\nqwen3:8b", LOCAL],
  ["no tokens, finished", "states", 0, "role:termino-sin-cuenta", "done", "Terminó", ENDED, "sin dato de tokens\nqwen3:8b", LOCAL],
  ["no tokens, failed", "states", 0, "role:fallo-sin-cuenta", "wait", "Inactivo", ENDED, "sin dato de tokens\nqwen3:8b", LOCAL],
  ["no model", "states", 0, "role:trabaja-sin-modelo", "work", "En ejecución", RUNS, "3k tokens", "Sin dato todavía", ["· sin dato de modelo"]],
  ["no model, Main", "servers", 3, "main", "work", "En ejecución", RUNS, "sin dato de tokens", "Sin dato todavía"],
  ["no state, Main", "underWay", 2, "main", "wait", "Sin dato de estado", ["1 m", "1 h 1 m"], "21k tokens", LOCAL],
  ["no state, it worked", "underWay", 2, "role:explore", "wait", "Sin dato de estado", ["1 m", "1 h 1 m"], "4k tokens\nqwen3:8b", LOCAL, ["· Sin dato de estado"]],
  ["no state, it had finished", "underWay", 2, GEN, "wait", "Sin dato de estado", ENDED, "3k tokens\nqwen3:8b", LOCAL, ["· Sin dato de estado"]],
  ["only tokens and model", "tokensAndModel", 0, "main", "wait", "Sin dato de estado", RUNS, "3k tokens", "qwen3:8b en uso"],
];
await check("place.opencode-seen", () => {
  for (const [what, name, step, islandId, mark, status, times, tokens, model, says = []] of SEEN) {
    const { store, at, seen } = cardAt(name, step, islandId);
    const [onSign, onCard = onSign] = [status].flat();
    const w = p.taskWorld(store.selectedTask(), at);
    const i = islandId === "main" ? w.main : island(w, islandId);
    eq([i.mark, i.statusText, i.tokensText], [mark, onSign, tokens], `${what}: the sign`);
    const { mark: glyph, lines } = seen();
    const all = lines.join(" | ");
    eq(glyph, GLYPH[mark], what);
    const meta = lines[1].split(" · ");
    eq([meta[0], meta.at(-1)], [onCard, tokens], `${what}: the head of the card`);
    for (const [k, want] of times.entries()) {
      const later = k * 60 * MIN;
      const got = timesOf(store, islandId, at + later);
      ok([...got, ...(k === 0 ? [meta[1]] : [])].every((x) => (want instanceof RegExp ? want.test(x) : x === want)), `${what}: ${got.join(" and ")} after ${later / MIN} min, not ${want}`);
    }
    eq(lines[lines.indexOf("Modelo") + 1], model, what);
    // without subagents there is no list, and one of a subagent always has it
    eq(lines.includes("Agentes"), islandId !== "main", what);
    for (const x of says) ok(all.includes(x), `${what}: «${x}» in ${all}`);
    ok(!/PRIV|opencode:|ses_/.test(all), what);
  }
  // the session of a Main that just ended, or did a while ago, is «Pausa»
  for (const [step, state] of [[0, "working"], [1, "paused"], [2, "paused"]]) {
    const { store, at } = chain(Store, "alone", step);
    eq(p.taskState(store.selectedTask()), state);
    eq(p.taskBar(store.tasks().values(), store.selectedTaskId, at).paused.length, Number(state === "paused"));
  }
  return `${SEEN.length} estados`;
});

await check("place.opencode-cut-time", () => {
  const HOUR = 60 * MIN;
  /** At the hour of the step, 1 h later and 3 h later, in the sign and in the card. */
  const reads = ({ store, at }, id, want) => {
    for (const [k, hours] of [0, 1, 3].entries()) eq(timesOf(store, id, at + hours * HOUR), [want[k], want[k]], `${id} after ${hours} h`);
  };
  const still = (text) => [text, text, text];
  const first = chain(Store, "cut", 0);
  reads(first, "role:cortado", still("3 m"));
  reads(first, "role:fallo", still("4 m"));
  reads(first, GEN, still("7 m")); // 2 of the cut one and 5 of the one that finished
  // nobody knows whether one that is only quiet ended
  reads(first, "role:callado", ["12 m", "1 h 12 m", "3 h 12 m"]);
  const w = p.taskWorld(first.store.selectedTask(), first.at + HOUR);
  for (const id of ["role:cortado", "role:fallo", GEN]) eq([island(w, id).mark, island(w, id).statusText], ["wait", "Inactivo"], id);
  // taken up again its time goes on, and then it finishes
  const again = chain(Store, "cut", 1);
  eq(island(p.taskWorld(again.store.selectedTask(), again.at), "role:cortado").mark, "work");
  reads(again, "role:cortado", ["15 m", "1 h 15 m", "3 h 15 m"]);
  reads(again, "role:fallo", still("4 m"));
  const last = chain(Store, "cut", 2);
  eq(island(p.taskWorld(last.store.selectedTask(), last.at), "role:cortado").mark, "done");
  reads(last, "role:cortado", still("15 m"));
  // just cut, in the journey: 26 s
  reads(chain(Store, "journey", 5), GEN, still("recién"));

  // what the reader does not give: each one changes a field of the chain
  const odd = (id, change, want) => {
    const one = chain(Store, "cut", 0);
    change(one.s, one.s.agents.find((a) => `role:${a.role.key}` === id && a.cutAt !== undefined), one.at);
    reads(one, id, want);
  };
  odd(GEN, (_, a) => { a.tokens.partial = true; }, still("al menos 5 m")); // read in part: only the one that finished counts
  odd("role:cortado", (_, a, at) => { a.cutAt = at + 9 * HOUR; }, ["15 m", "1 h 15 m", "3 h 15 m"]);
  odd("role:cortado", (_, a) => { a.cutAt = a.startedAt - HOUR; }, still("recién"));
  odd(GEN, (_, a) => { a.cutAt = a.startedAt - HOUR; }, still("5 m"));
  odd(GEN, (_, a) => { a.roundStartedAt = a.cutAt - MIN; }, still("6 m"));
  // the total of the core has the one that finished: the cut one is added once
  odd(GEN, (s) => { s.roleTotals = [{ key: "general-purpose", calls: 2, doneWorkedMs: 5 * MIN, countedTenths: 0, tokensPartial: false }]; }, still("7 m"));
});

await check("place.opencode-part-of-main", () => {
  // the chain has no Main read in part that has a count, so this changes that field alone
  const { s, at, store } = chain(Store, "alone", 1);
  Object.assign(s.agents[0].tokens, { partial: true });
  const { main } = p.taskWorld(store.selectedTask(), at);
  eq([main.timeText, main.tokensText], ["leído en parte", "al menos 3k tokens"]);
});

await check("place.card-served", () => {
  const whole = cardAt("alone", 0, "main").seen().lines;
  ok(whole.includes(LOCAL), whole.join(" | "));
  // the card stays open while its agents change
  const { asked, seen, next } = cardAt("servers", 0, GEN);
  const model = () => seen().lines[seen().lines.indexOf("Modelo") + 1];
  const rows = () => seen().lines.filter((x) => x.startsWith("●")).map((x) => x.split("En ejecución\u00a0· ")[1]);
  eq([model(), ...rows()], [LOCAL, "qwen3:8b"]);
  for (const want of [
    ["2 modelos en uso · los sirve ollama", "gemma4:31b", "qwen3:8b"],
    ["2 modelos en uso", "deepseek/deepseek-v3 · lo sirve openrouter", "qwen3:8b · lo sirve ollama"],
    ["qwen3:8b en uso", "qwen3:8b · lo sirve lmstudio", "qwen3:8b · lo sirve ollama"],
    ["qwen3:8b en uso", "qwen3:8b", "qwen3:8b · lo sirve ollama"],
    [LOCAL, "sin dato de modelo", "qwen3:8b"],
    ["qwen3:8b en uso", "sin dato de modelo", "qwen3:8b"],
    ["Sin dato todavía", "sin dato de modelo", "sin dato de modelo"],
  ]) {
    next();
    eq([model(), ...rows()], want);
  }
  ok(!/sirve/.test(seen().lines.join()));
  eq(asked, [], "it asks for a definition that its tool does not have");
  const silent = cardAt("serverNotInformed", 0, GEN).seen().lines;
  ok(silent.includes("2 modelos en uso") && !/sirve/.test(silent.join()), "a tool that does not say that it informs it");
});

await check("place.card-waits", () => {
  for (const [label, tool] of [["OpenCode"], ["Codex", CODEX]]) for (const islandId of ["main", GEN]) {
    const { lines } = cardAt("servers", 0, islandId, tool).seen();
    eq(lines.filter((x) => x.includes("espera un permiso")), [noWaits(label)], `${label} ${islandId}`);
    ok(lines.indexOf(noWaits(label)) === 2, "it goes under the state");
  }
  for (const islandId of ["main", GEN]) {
    const seen = cardAt("servers", 0, islandId, CLAUDE).seen().lines.join(" | ");
    ok(!/espera un permiso|sirve/.test(seen), seen);
  }
  // it is the only new thing in the card of Codex, which sends who serves its model and does not say that it informs it
  eq(cardAt("alone", 0, "main", CODEX).seen().lines, ["Codex", "En ejecución · recién · 3k tokens", noWaits("Codex"), "Qué hace", "El agente principal de la sesión.", "Modelo", "qwen3:8b en uso", "Skills usadas"]);
});

/** What the scene is told of each delta, as `main.ts` does: kind, from which island, to which one, and the step. */
function flights(name) {
  const out = [];
  let step = 0;
  chain(Store, name, undefined, (store, d, at) => {
    const w = p.taskWorld(store.selectedTask(), at);
    for (const h of d.handoffs) {
      const r = p.taskRelay(store.selectedTask(), h.sessionId, { kind: h.kind, fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, atMs: h.atMs });
      ok(at - r.atMs <= MIN && r.atMs <= at, `${name}: old news`);
      // the scene draws it only between an island and the one it hangs from
      const [above, below] = r.kind === "spawn" ? [r.fromAgentId, r.toAgentId] : [r.toAgentId, r.fromAgentId];
      eq(island(w, below).parentId, above, `${name}: ${r.kind}`);
      out.push([step, r.kind, r.fromAgentId, r.toAgentId]);
    }
    step++;
  });
  return out;
}
await check("place.opencode-flights", () => {
  eq(flights("journey"), [
    [1, "spawn", "main", "role:explore"], [1, "spawn", "main", GEN], // two at once
    [2, "spawn", "role:explore", "role:revisor"], // one of theirs
    [3, "return", "role:revisor", "role:explore"],
    [4, "return", "role:explore", "main"],
    // and nothing of the one that was cut, nor of the end of Main
  ]);
  eq(flights("cut"), [[2, "return", "role:cortado", "main"]], "it was cut, and it came back when it did finish");
  eq(flights("servers"), [[1, "spawn", "main", GEN]], "one more in an island that is there");
  // it was there, it is old, its source failed, nobody knows who launched it, there is nobody, or its tool does not inform it
  for (const name of Object.keys(CHAIN).filter((x) => !["journey", "servers", "cut"].includes(x))) eq(flights(name), [], name);
});

process.exit(failed ? 1 : 0);
