#!/usr/bin/env node
// ADR 0038 (tramo 9): one arrow per project and a list with its tasks (ui/src/project-view.ts, store.ts,
// session-edges.ts). Pure, no browser: bundles those files with the esbuild that Vite brings. Synthetic data only, in
// the shape of `crates/office-core/src/model.rs`. What needs the page (focus, keys, layout) is in test:card
// (`project.*`).
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-project.mjs        (or `npm run test:project` from ui/)
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
const eq = assert.deepStrictEqual;
const ok = assert.ok;

const esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
const dir = mkdtempSync(join(tmpdir(), "test-project-"));
const src = (file) => JSON.stringify(join(root, "ui/src", file));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export * from ${src("project-view.ts")};`,
  `export { Store } from ${src("store.ts")};`,
  `export { adjacent, edgeModel } from ${src("session-edges.ts")};`,
  `export { projectNames } from ${src("session-name.ts")};`,
  `export { askedBy, taskBar, taskDialog, waitOf } from ${src("task-place.ts")};`,
  `export { ControlUi, withHeldPerms } from ${src("control.ts")};`,
  `export { nextWait, waitList } from ${src("waiting-list.ts")};`,
].join("\n"));
const out = join(dir, "project.mjs");

globalThis.document = { activeElement: null, hidden: false };
globalThis.location = { search: "" };
globalThis.window = globalThis;

await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false" } });
const p = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });
const { Store } = p;

// ---- data ----
const MIN = 60_000;
const NOW = 1_800_000_000_000;
const CLAUDE = { id: "claude", label: "Claude", informs: ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"] };
const CODEX = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const MAIN = { key: "main", label: "Main", color: "#fff", team: null, room: "boss" };
const agent = (id, o = {}) => ({
  id, parentId: id === "main" ? null : "main", role: MAIN, description: null, activity: "done", toolName: null, target: null,
  activitySince: NOW - 10 * MIN, startedAt: NOW - 20 * MIN, lastActivityAt: NOW - 10 * MIN,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: "claude-opus-5-5", spawnDepth: 1, countedTenths: 10_000, ...o,
});
const A = { id: "proj:00000000000000aa", name: "agent-office", hint: "dev" };
const B = { id: "proj:00000000000000bb", name: "agent-office", hint: "orca-prueba" };
const C = { id: "proj:00000000000000cc", name: "otro", hint: null };
const working = { status: "working", lastActivityAt: NOW };
const asking = (since = NOW - MIN, reason = "permission") => ({
  status: "waiting", wait: { reason, since }, waitDetail: reason === "permission" ? { kind: "tool", tool: "Bash", command: "SECRET-CMD", target: null, truncated: false } : null,
});
const paused = (since = NOW - 5 * MIN) => ({ status: "waiting", wait: { reason: "finished", since } });

/** A session in a task of its own, and its place. `name` null: a main checkout (or no git), named after the session. */
function task(id, { from = 30, name = id, branch = name, project = A, o = {}, tool = CLAUDE, agents = [] } = {}) {
  const startedAt = NOW - from * MIN;
  const placeId = name === null ? id : `task:${id}`;
  const session = {
    id, title: "SECRET-TITLE", displayName: null, project: name ?? "agent-office", cwd: "", gitBranch: branch, status: "idle", wait: null, waitDetail: null,
    source: "mtime", tool, startedAt, lastActivityAt: startedAt + MIN, archivedDone: 0, activeTeams: [], placeId,
    agents: [agent("main", { startedAt }), ...agents], ...o,
  };
  const place = {
    id: placeId, name, branch, project, startedAt, holderId: id, sessionIds: [id], moreLegs: 0,
    legs: [{ sessionId: id, tool: { id: tool.id, label: tool.label }, model: "claude-opus-5-5", startedAt, endedAt: null, partial: false }],
  };
  return { session, place };
}
const snap = (list) => structuredClone({ generatedAt: NOW, sessions: list.map((x) => x.session), places: list.map((x) => x.place), error: null });
const delta = (o) => structuredClone({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], ...o });
const arrive = (...list) => ({
  sessionsUpserted: list.map((x) => ({ ...x.session, agents: [] })),
  agentsUpserted: list.flatMap((x) => x.session.agents.map((a) => [x.session.id, a])),
  placesUpserted: list.map((x) => x.place),
});
const leave = (...list) => ({ sessionsRemoved: list.map((x) => x.session.id), placesRemoved: list.map((x) => x.place.id) });
const opened = (list) => {
  const store = new Store();
  store.load(snap(list));
  return store;
};
const inputs = (store) => p.projectInputs(store.projects(), store.waits());
const key = (store) => p.projectKey(store.selectedTask());
const edges = (store) => p.edgeModel(inputs(store), key(store));
const all = (m) => [...[...m.left].reverse(), ...m.right];
const listOf = (store, now = NOW) => p.taskList(store.projects().find((x) => x.id === key(store)), store.selectedTaskId, store.waits(), now);
const rows = (store) => listOf(store).rows.map((r) => `${r.mark}${r.name}${r.suffix ? ` · ${r.suffix}` : ""}`);
/** Everything the arrows and the list say, without the ids that only the code uses. */
const texts = (v) => (Array.isArray(v) ? v.flatMap(texts) : v && typeof v === "object"
  ? Object.entries(v).flatMap(([k, x]) => (["sessionId", "taskId", "projectId", "id", "source", "order", "moreLeftId", "moreRightId"].includes(k) ? [] : texts(x)))
  : typeof v === "string" ? [v] : []);

// a repository with three tasks, another one with one, and a session without git
const main = task("m1", { from: 90, name: "quota", branch: "alejo/quota", o: working });
const orca = task("m2", { from: 60, name: "Test-Orca", branch: "alejogaisser/Test-Orca", tool: CODEX });
const third = task("m3", { from: 30, name: "flechas" });
const solo = task("s1", { from: 45, name: "solo", project: C, o: working });
const bare = task("g1", { from: 80, name: null, branch: null, project: null, o: working });
const base = [main, orca, third, solo, bare];

await check("project.arrow", () => {
  const store = opened(base);
  store.select("g1"); // from a session without git, both projects have their arrow
  const arrows = all(edges(store));
  eq(arrows.map((a) => [a.sessionId, a.title, a.toolLabel, a.state]), [[A.id, "agent-office", "3 tareas", "working"], [C.id, "solo", "Claude", "working"]]);
  eq(arrows[0].aria, "Ir al proyecto agent-office: trabajando");
  eq(arrows[1].aria, "Ir a la sesión solo (otro): trabajando", "one task: as before there were projects");
  // from the repository, the session without git keeps its arrow, under its own id
  store.select("task:m1");
  eq(all(edges(store)).map((a) => [a.sessionId, a.toolLabel]), [["g1", "Claude"], [C.id, "Claude"]]);
  // the state of several: the most urgent, and paused only when all are
  const of = (...states) => {
    const list = states.map((o, i) => task(`t${i}`, { from: 30 - i, o }));
    const s = opened([...list, bare]);
    s.select("g1");
    return all(edges(s)).map((a) => a.state).join();
  };
  eq(of(working, asking()), "permission");
  eq(of(working, asking(NOW, "question")), "question");
  eq(of(paused(), working), "working");
  eq(of(paused(), paused()), "paused");
  eq(of(paused(), {}), "idle", "not paused, and it can still be reached");
  eq(of({}, {}), "", "nothing to tell: no arrow, as an idle session had none");
  eq(of(paused(), { tool: { id: "x", label: "X", informs: [] } }), "unknown");
  // «+N» says projects when one of the hidden ones is one
  const many = Array.from({ length: 4 }, (_, i) => task(`z${i}`, { from: 10 - i, project: { id: `proj:${i}`, name: `p${i}`, hint: null }, o: working }));
  const far = opened([...base, ...many]);
  far.select("task:z3");
  const m = edges(far);
  eq([m.moreLeft, m.moreGroupedLeft, m.moreGroupedRight], [3, true, undefined]);
});

await check("project.order", () => {
  const busy = { ...orca, session: { ...orca.session, ...working } };
  const store = opened([main, busy, third, solo, bare]);
  store.select(solo.place.id);
  const before = store.projects().map((x) => x.id);
  eq(before, [A.id, "g1", C.id]);
  // the oldest session of the repository leaves: it started after the bare one, and keeps its place
  store.apply(delta(leave(main)));
  eq(store.projects().map((x) => x.id), before);
  eq(all(edges(store)).map((a) => a.sessionId), [A.id, "g1"]);
  // and after the window reloads
  store.load(snap([busy, third, solo, bare]));
  eq(store.projects().map((x) => x.id), before);
  // the core finds later an older session of the last project: nothing moves, in the arrows nor in the list
  const found = task("s0", { from: 200, name: "vieja", project: C, o: working });
  store.apply(delta(arrive(found)));
  eq(store.projects().map((x) => x.id), before, "an older session found later");
  store.apply(delta({ placesUpserted: [{ ...solo.place, startedAt: NOW - 300 * MIN }] }));
  eq(store.projects().map((x) => x.id), before, "an older start of the same task");
  store.apply(delta(leave(found)));
  // inside the list neither
  store.select("task:m2");
  const listed = listOf(store).rows.map((r) => r.taskId);
  store.apply(delta({ placesUpserted: [{ ...orca.place, startedAt: NOW }] }));
  eq(listOf(store).rows.map((r) => r.taskId), listed);
});

await check("project.enter", () => {
  const t = (id, from, at, o = {}) => task(id, { from, o: { lastActivityAt: NOW - at * MIN, ...o } });
  const busy = { status: "working" };
  const table = [
    ["the longest wait", [t("a", 30, 1, busy), t("b", 20, 2, asking(NOW - MIN)), t("c", 10, 3, asking(NOW - 9 * MIN, "question"))], "a", "c"],
    ["a wait before the one looked at", [t("a", 30, 1, busy), t("b", 20, 2, asking())], "a", "b"],
    ["the one looked at, if it works", [t("a", 30, 9, busy), t("b", 20, 1, busy)], "a", "a"],
    ["not if it stopped", [t("a", 30, 1), t("b", 20, 5, busy)], "a", "b"],
    ["the one that works with the latest activity", [t("a", 30, 5, busy), t("b", 20, 2, busy), t("c", 10, 1)], undefined, "b"],
    ["else the latest", [t("a", 30, 5), t("b", 20, 2), t("c", 10, 9, paused())], undefined, "b"],
    ["a quiet one before an older one", [t("a", 30, 5), t("b", 20, 1, { stale: "quiet" })], undefined, "a"],
    ["never a closed one", [t("a", 30, 5), t("b", 20, 1, { status: "closed" })], "b", "a"],
  ];
  for (const [why, list, viewed, wanted] of table) {
    const store = opened(list);
    const got = p.pickTask([...store.tasks().values()], store.waitingForUser(), viewed && `task:${viewed}`);
    eq(got.id, `task:${wanted}`, why);
    // and it is what the app opens on
    if (!viewed) eq(store.selectedTaskId, `task:${wanted}`, `on opening the app: ${why}`);
  }
  // each project remembers the one looked at, while it works
  const busyOld = task("m4", { from: 20, name: "uno", o: { ...working, lastActivityAt: NOW - 5 * MIN } });
  const store = opened([busyOld, main, solo]);
  store.select(busyOld.place.id);
  store.select(solo.place.id);
  eq(store.openIn(A.id), busyOld.place.id);
  eq(store.openIn(C.id), solo.place.id);
  store.apply(delta(arrive({ ...busyOld, session: { ...busyOld.session, status: "idle" } })));
  eq(store.openIn(A.id), main.place.id);
  eq(store.openIn("proj:nada"), null);
  // the project on screen empties: over all of them, the one looked at before it, while it works
  const a = task("a1", { from: 50, project: A, o: { ...working, lastActivityAt: NOW - 9 * MIN } });
  const b = task("b1", { from: 40, project: B, o: working });
  const c = task("c1", { from: 30, project: C, o: working });
  for (const [why, last, wanted] of [["it works", a, a], ["it stopped", { ...a, session: { ...a.session, status: "idle" } }, c]]) {
    const all3 = opened([a, b, { ...c, session: { ...c.session, lastActivityAt: NOW - MIN } }]);
    all3.select(a.place.id);
    all3.select(b.place.id);
    all3.apply(delta(arrive(last)));
    all3.apply(delta(leave(b)));
    eq(all3.selectedTaskId, wanted.place.id, why);
  }
  // a delta before the first snapshot: the first load picks again, unless the person picked
  const waits = task("w9", { from: 5, project: C, o: asking() });
  const early = new Store();
  early.apply(delta(arrive(main)));
  eq(early.selectedTaskId, main.place.id);
  early.load(snap([main, waits]));
  eq(early.selectedTaskId, waits.place.id, "the first snapshot picks by the rule");
  const chosen = new Store();
  chosen.apply(delta(arrive(main, orca)));
  chosen.select(orca.place.id);
  chosen.load(snap([main, orca, waits]));
  eq(chosen.selectedTaskId, orca.place.id, "what the person picked stays");
  // a later load does not pick again
  early.apply(delta(arrive(main)));
  early.select(main.place.id);
  early.load(snap([main, waits]));
  eq(early.selectedTaskId, main.place.id);
  // a held permission that the core has not dated counts too
  store.waits = () => [{ ...busyOld.session, ...asking() }];
  eq(store.openIn(A.id), busyOld.place.id);
});

await check("project.perms", () => {
  const store = opened(base);
  store.select(main.place.id);
  const world = store.selectedTaskId;
  // another task of the same project asks: nothing moves, its row and «Tareas» blink, and its dialog is not shown here
  const asks = { ...orca, session: { ...orca.session, ...asking(), tool: CLAUDE } };
  store.apply(delta(arrive(asks)));
  eq(store.selectedTaskId, world, "no journey");
  eq(p.waitOf(store.selectedTask(), store.waits(), null), undefined, "no dialog");
  let list = listOf(store);
  eq(list.rows.map((r) => [r.name, r.mark, r.blink]), [["quota", "\u25cf", false], ["Test-Orca", "!", true], ["flechas", "", false]]);
  eq([list.asks, list.more], ["permission", null]);
  eq(all(edges(store)).some((a) => a.blink), false, "no arrow of this project");
  // of another project: its arrow, as before
  store.select(solo.place.id);
  eq(all(edges(store)).filter((a) => a.blink).map((a) => a.sessionId), [A.id]);
  // entering it opens the one that asks, with its dialog, for its session
  eq(store.openIn(A.id), orca.place.id);
  store.select(orca.place.id);
  const control = new p.ControlUi(() => {});
  const waiting = p.waitOf(store.selectedTask(), store.waits(), null);
  eq([waiting.id, p.taskDialog(store.selectedTask(), waiting, control, NOW).sessionId], ["m2", "m2"]);
  list = listOf(store);
  eq([list.asks, list.rows[1].blink, list.rows[1].selected], [null, false, true], "the one on screen does not blink");
  // a question of another task too
  store.apply(delta(arrive({ ...third, session: { ...third.session, ...asking(NOW - MIN, "question") } })));
  eq([listOf(store).asks, listOf(store).rows[2].blink], ["question", false]);
  store.apply(delta(arrive(third)));
  // held by the hook and not yet in the core: it blinks all the same
  const held = opened(base);
  held.select(main.place.id);
  held.waits = () => [{ ...third.session, ...asking() }];
  eq(listOf(held).rows.map((r) => r.blink), [false, false, true]);
  eq(all(p.edgeModel(inputs(held), C.id)).find((a) => a.sessionId === A.id).blink, true);
  // a task that appears is one more row, and nothing moves
  store.apply(delta(arrive(task("m9", { from: 1, o: working }))));
  eq([store.selectedTaskId, listOf(store).count], [orca.place.id, 4]);
});

await check("project.list", () => {
  eq(listOf(opened([solo, bare])), null, "one task");
  eq(listOf(opened([bare])), null, "no project");
  const legs = [
    { sessionId: "cx", tool: { id: "codex", label: "Codex" }, model: "gpt-6.2-sol", startedAt: NOW - 90 * MIN, endedAt: NOW - 61 * MIN, partial: false },
    { ...main.place.legs[0], startedAt: NOW - 60 * MIN },
  ];
  const shared = { place: { ...main.place, legs }, session: { ...main.session, agents: [agent("main"), agent("a"), agent("b")] } };
  const store = opened([shared, orca, third]);
  store.select(shared.place.id);
  const list = listOf(store);
  eq(list.rows.map((r) => [r.name, r.meta, r.hint]), [
    ["quota", "Codex \u2192 Claude \u00b7 opus-5-5 \u00b7 2 agentes", "alejo/quota"],
    ["Test-Orca", "Codex \u00b7 opus-5-5", "alejogaisser/Test-Orca"],
    ["flechas", "Claude \u00b7 opus-5-5", "flechas"],
  ]);
  eq(list.rows[0].aria, "quota: trabajando, Codex \u2192 Claude \u00b7 opus-5-5 \u00b7 2 agentes");
  // without a branch, the name of the task; without legs, the tool
  const plain = task("n1", { from: 5, name: "sin-rama", branch: null });
  const none = { ...plain, place: { ...plain.place, legs: [] } };
  const two = opened([main, none]);
  eq([listOf(two).rows[1].name, listOf(two).rows[1].meta], ["sin-rama", "Claude \u00b7 opus-5-5"]);
  // one AI alone is no way: not with another model, another session nor the legs the core left out
  const same = [{ ...legs[1], sessionId: "antes", model: "claude-sonnet-5-5", startedAt: NOW - 90 * MIN, endedAt: NOW - 61 * MIN }, legs[1]];
  const one = opened([{ ...shared, place: { ...shared.place, legs: same, moreLegs: 3 } }, third]);
  eq(listOf(one).rows[0].meta, "Claude \u00b7 opus-5-5 \u00b7 2 agentes");
  // four rows and «+N»: the one on screen is always one of them, and «+N» has every row, also while another one waits
  const seven = Array.from({ length: 7 }, (_, i) => task(`r${i}`, { from: 70 - i }));
  const big = opened(seven);
  big.select("task:r0");
  const every = () => listOf(big).more.all.map((r) => r.name);
  eq([listOf(big).count, rows(big), listOf(big).more.count, listOf(big).more.blink], [7, ["r0", "r1", "r2", "r3"], 3, false]);
  eq(every(), ["r0", "r1", "r2", "r3", "r4", "r5", "r6"]);
  big.select("task:r5");
  eq([rows(big), listOf(big).more.count], [["r0", "r1", "r2", "r5"], 3], "the one on screen is in sight");
  // a hidden one asks: «+N» blinks, and the others are still within reach
  big.select("task:r0");
  big.apply(delta(arrive({ ...seven[6], session: { ...seven[6].session, ...asking() } })));
  eq([listOf(big).more.blink, listOf(big).asks, listOf(big).more.all[6].blink], [true, "permission", true]);
  eq(every().slice(4), ["r4", "r5", "r6"]);
});

await check("project.dismiss", () => {
  const stopped = { ...third, session: { ...third.session, ...paused() } };
  const other = { ...orca, session: { ...orca.session, ...paused(), tool: CLAUDE } };
  const elsewhere = { ...solo, session: { ...solo.session, ...asking() } };
  const store = opened([main, other, stopped, elsewhere]);
  eq(store.selectedTaskId, elsewhere.place.id, "the one that waits opens first");
  // «Pausa» has one entry per task, of every project
  eq(p.taskBar(store.tasks().values(), null, NOW).paused.map((x) => x.sessionId), [other.place.id, stopped.place.id]);
  // the one on screen goes: another of its project, though another project waits
  store.select(stopped.place.id);
  store.apply(delta(leave(stopped)));
  eq(store.selectedTaskId, main.place.id);
  eq([...store.tasks().keys()].sort(), [main.place.id, other.place.id, elsewhere.place.id].sort(), "the others stay");
  // by the rule: the one that waits
  const asks = { ...other, session: { ...other.session, ...asking() } };
  store.apply(delta(arrive(asks)));
  store.apply(delta(leave(main)));
  eq(store.selectedTaskId, other.place.id);
  // with nothing left in the project, the rule over all of them
  store.apply(delta(leave(other)));
  eq(store.selectedTaskId, elsewhere.place.id);
  store.apply(delta(leave(elsewhere)));
  eq([store.selectedTaskId, store.projects()], [null, []]);
});

await check("project.names", () => {
  const info = (id, name, hint) => ({ id, info: { id, name, hint } });
  const of = (...list) => [...p.projectNames(list).values()].map((n) => (n.suffix ? `${n.name} \u00b7 ${n.suffix}` : n.name));
  eq(of(info("1", "agent-office", "dev"), info("2", "otro", "dev")), ["agent-office", "otro"], "nothing without a twin");
  eq(of(info("1", "agent-office", "dev"), info("2", "Agent-Office", "orca-prueba")), ["agent-office \u00b7 dev", "Agent-Office \u00b7 orca-prueba"]);
  eq(of(info("1", "x", "dev"), info("2", "x", "dev"), info("3", "x", "DEV")), ["x \u00b7 dev", "x \u00b7 dev \u00b7 2", "x \u00b7 DEV \u00b7 3"]);
  eq(of(info("1", "x", null), info("2", "x", null)), ["x", "x \u00b7 2"]);
  eq(of(info("1", "x", "C:\\PRIV-a\\dev"), info("2", "x", "/home/PRIV-b/w")), ["x \u00b7 dev", "x \u00b7 w"]);
  // on the arrows: one project with several tasks and its twin with one, in a main checkout
  const twin = task("w1", { from: 10, name: null, branch: "main", project: B, o: working });
  const store = opened([main, orca, twin, solo]);
  store.select(solo.place.id);
  eq(all(edges(store)).map((a) => [a.title, a.suffix]), [["agent-office", "dev"], ["agent-office", "orca-prueba"]]);
  eq(all(edges(store))[1].aria, "Ir a la sesión agent-office \u00b7 orca-prueba: trabajando");
  // a task of its own name needs no suffix, and two that read the same do
  const lone = (id, project, name) => task(id, { from: 10, name, project, o: working });
  const titles = (a, b) => {
    const s = opened([lone("q1", A, a), lone("q2", B, b), solo]);
    s.select(solo.place.id);
    return all(edges(s)).map((x) => x.suffix ?? "-");
  };
  eq(titles("uno", "dos"), ["-", "-"]);
  eq(titles("igual", "igual"), ["dev", "orca-prueba"]);
  // two sessions of the main checkout are two rows, told apart, and nothing says they are one task
  const one = task("k1", { from: 20, name: null, branch: "main" });
  const two = task("k2", { from: 10, name: null, branch: "main" });
  const checkout = opened([one, two]);
  // only what differs between them: the hour each one started, in the row, its tooltip and what is read aloud
  const hm = (minutes) => new Date(NOW - minutes * MIN).toTimeString().slice(0, 5);
  eq(rows(checkout), [`main \u00b7 ${hm(20)}`, `main \u00b7 ${hm(10)}`]);
  eq(listOf(checkout).rows.map((r) => r.hint), [`main \u00b7 ${hm(20)}`, `main \u00b7 ${hm(10)}`]);
  ok(listOf(checkout).rows[0].aria.startsWith(`main \u00b7 ${hm(20)}:`), listOf(checkout).rows[0].aria);
  // with the day when it is not today
  const day = 24 * 60;
  const old = task("k0", { from: 3 * day, name: null, branch: "main" });
  const at = new Date(NOW - 3 * day * MIN);
  const dm = [at.getDate(), at.getMonth() + 1].map((n) => String(n).padStart(2, "0")).join("/");
  eq(rows(opened([old, one])), [`main \u00b7 ${dm} ${hm(3 * day)}`, `main \u00b7 ${hm(20)}`]);
  // the same minute too: a number, and no hour that says nothing
  eq(rows(opened([one, task("k3", { from: 20, name: null, branch: "main" })])), ["main", "main \u00b7 2"]);
  // with names of their own, those; the hour only between the two that share one, and first
  const called = (x, displayName) => ({ ...x, session: { ...x.session, displayName } });
  eq(rows(opened([called(one, "Sesión 0"), called(two, "Sesión 1")])), ["main \u00b7 Sesión 0", "main \u00b7 Sesión 1"]);
  const three = task("k4", { from: 5, name: null, branch: "main" });
  eq(rows(opened([called(one, "Igual"), called(two, "Otra"), called(three, "Igual")])),
    [`main \u00b7 ${hm(20)} \u00b7 Igual`, "main \u00b7 Otra", `main \u00b7 ${hm(5)} \u00b7 Igual`]);
  // two branches that end the same say what is before
  const x = task("b1", { from: 20, name: "x", branch: "feature/login" });
  const y = task("b2", { from: 10, name: "y", branch: "fix/login" });
  eq(rows(opened([x, y])), ["feature/login", "fix/login"]);
});

await check("project.travel", () => {
  const list = ["t1", "t2", "t3"];
  const at = (taskId, projectId = "a", l = list) => ({ taskId, projectId, list: l });
  const order = ["a", "b"];
  eq(p.journey(at("t1"), at("t3"), order, order), 1, "down the list");
  eq(p.journey(at("t3"), at("t1"), order, order), -1);
  eq(p.journey(at("t2"), at("t3", "a", ["t1", "t3"]), order, order), 1, "the one that left is still in the old list");
  eq(p.journey(at("t2"), at("t1", "a", ["t1", "t3"]), order, order), -1);
  eq(p.journey(at("t9", "a"), at("u", "b", ["u"]), order, order), 1, "between projects, toward the arrow");
  eq(p.journey(at("u", "b", ["u"]), at("t1"), order, order), -1);
  eq(p.journey(at("u", "b", ["u"]), at("t1"), ["a"], order), -1, "the project that left is in the order of before");
});

await check("project.late", () => {
  // the session comes before its place: a task of its own, then it takes its project and the screen stays with it
  const early = { session: { ...orca.session }, place: null };
  const store = opened([solo]);
  store.apply(delta({ sessionsUpserted: [{ ...early.session, agents: [] }], agentsUpserted: early.session.agents.map((a) => ["m2", a]) }));
  eq(store.projects().map((x) => [x.id, x.info]), [["m2", null], [C.id, C]]);
  store.select("m2");
  store.apply(delta({ placesUpserted: [orca.place] }));
  eq([store.selectedTaskId, key(store)], [orca.place.id, A.id]);
  // a task that changes of project: the same task, in the other list
  store.apply(delta(arrive(main)));
  eq(listOf(store).count, 2);
  store.apply(delta({ placesUpserted: [{ ...orca.place, project: C }] }));
  eq([store.selectedTaskId, key(store), listOf(store).count], [orca.place.id, C.id, 2]);
  eq(store.projects().find((x) => x.id === A.id).tasks.map((t) => t.id), [main.place.id]);
});

await check("project.privacy", () => {
  const worker = task("m5", { from: 3, name: "otra", o: asking() });
  const store = opened([...base, worker]);
  store.select(main.place.id);
  const shown = texts([inputs(store), edges(store), listOf(store)]).join(" | ");
  store.select("g1");
  const rest = texts(edges(store)).join(" | ");
  for (const bad of ["SECRET", "task:", "proj:"]) ok(!`${shown} | ${rest}`.includes(bad), `shows ${bad}`);
});

// ---- ADR 0055: «Esperan» ----
const ANTIGRAVITY = { id: "antigravity", label: "Antigravity", informs: ["status", "subagents", "tokens", "model", "waits"] };
/** `x`, with another session in its task. */
const joined = (x, y) => {
  const place = { ...x.place, sessionIds: [...x.place.sessionIds, y.session.id] };
  return [{ ...x, place }, { session: { ...y.session, placeId: place.id }, place }];
};
const heldPerm = (sessionId, ago, o = {}) => ({
  sessionId, holdId: `h-${sessionId}`, agentId: null, agentType: null, toolName: "SECRET-TOOL", toolInput: { command: "SECRET-CMD" }, createdAt: NOW - ago * MIN, deadline: NOW + MIN, sending: false, ...o,
});
/** As the panel gives them: the core's and the ones of the hook. */
const cards = (store, held = []) => p.withHeldPerms(store.waitingForUser(), store.sessions.values(), { state: "active", permHolds: held });
const waitingOf = (store, held, onScreen = null) => p.waitList(store.projects(), cards(store, held), onScreen, NOW);
const said = (m) => m.rows.map((r) => `${r.mark} ${[r.name, r.suffix].filter(Boolean).join(" \u00b7 ")} | ${r.meta.replaceAll("\u00a0", " ")}`);
const hour = (from) => new Date(NOW - from * MIN).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

await check("waiting.rows", () => {
  // AC6: three projects, two waits in one task (the later one only the hook knows of), and one without a project
  const [one, two] = joined(task("w1", { from: 40, name: "llms", o: asking(NOW - 7 * MIN, "question") }), task("w2", { from: 25, o: working }));
  const read = task("w3", { from: 20, name: "guion", project: C, tool: ANTIGRAVITY, o: asking(NOW - 72 * MIN, "question") });
  const twin = task("w4", { from: 10, name: "agent-office", project: B, o: asking(NOW - 20_000) });
  const alone = task("w5", { from: 50, name: null, branch: null, project: null, o: { ...asking(NOW - 5 * MIN), displayName: "Mi sesión" } });
  const still = task("w6", { from: 5, name: "quieta", o: paused() });
  const store = opened([one, two, read, twin, alone, still, main]);
  const held = [heldPerm("w2", 9)];
  const m = waitingOf(store, held, "w2");
  eq(m.rows.map((r) => r.sessionId), ["w3", "w2", "w1", "w5", "w4"], "one per session, the oldest first");
  eq(said(m), [
    "? otro \u00b7 guion | pregunta \u00b7 Antigravity \u00b7 1 h 12 m",
    `! agent-office \u00b7 dev \u00b7 llms \u00b7 inicio ${hour(25)} | pide permiso \u00b7 Claude \u00b7 9 m`,
    `? agent-office \u00b7 dev \u00b7 llms \u00b7 inicio ${hour(40)} | pregunta \u00b7 Claude \u00b7 7 m`,
    "! Mi sesión \u00b7 agent-office | pide permiso \u00b7 Claude \u00b7 5 m",
    "! agent-office \u00b7 orca-prueba | pide permiso \u00b7 Claude \u00b7 recién",
  ]);
  eq(m.rows.filter((r) => r.selected).map((r) => r.sessionId), ["w2"]);
  eq([m.blink, m.rows.at(-1).aria], [true, "agent-office \u00b7 orca-prueba: pide permiso, Claude, recién"]);
  // it blinks for the ones that are not on screen, and without any there is no list
  const only = opened([one, main]);
  eq([waitingOf(only, [], "w1").blink, waitingOf(only, [], null).blink, waitingOf(opened([main, still]))], [false, true, null]);
});

await check("waiting.future", () => {
  // the core may date a wait a little ahead: it has just begun, and never a negative time
  const [row] = waitingOf(opened([task("f1", { name: "guion", o: asking(NOW + 90 * MIN) })])).rows;
  eq([row.meta, row.aria.split(", ").at(-1)], ["pide permiso \u00b7 Claude \u00b7 recién", "recién"]);
});

await check("waiting.twins", () => {
  // the same task, tool and minute: a number, and it stays with its session whoever waits longer
  const [one, two] = joined(task("v1", { from: 30, o: asking(NOW - MIN) }), task("v2", { from: 30, o: asking(NOW - 9 * MIN) }));
  eq(waitingOf(opened([one, two])).rows.map((r) => [r.sessionId, r.suffix]), [["v2", "v1 \u00b7 2"], ["v1", "v1 \u00b7 1"]]);
  // another tool already tells them apart
  const [a, b] = joined(task("v3", { from: 30, o: asking(NOW - 2 * MIN) }), task("v4", { from: 20, tool: ANTIGRAVITY, o: asking(NOW - MIN) }));
  eq(waitingOf(opened([a, b])).rows.map((r) => r.suffix), ["v3", "v3"]);
});

await check("waiting.privacy", () => {
  // AC7: a secret in every field with a text that an AI, the user or the system wrote
  const secret = (s) => ({
    ...s, title: "SECRET-TITLE", cwd: "C:/SECRET-CWD", waitToolUseId: "SECRET-USE",
    waitDetail: s.wait?.reason === "question"
      ? { kind: "questions", questions: [{ question: "SECRET-QUESTION", header: "SECRET-HEADER", multiSelect: false, options: [{ label: "SECRET-LABEL", description: "SECRET-DESCRIPTION" }] }] }
      : { kind: "tool", tool: "SECRET-TOOL", command: "SECRET-CMD", target: "C:/SECRET-PATH", truncated: false },
    agents: s.agents.map((x) => ({ ...x, description: "SECRET-AGENT", target: "SECRET-TARGET", toolName: "SECRET-NAME" })),
  });
  const list = [
    ...joined(task("x1", { from: 40, o: asking(NOW - 3 * MIN, "question") }), task("x2", { from: 40, o: { ...asking(NOW - 2 * MIN), launchedBy: { sessionId: "x1", agentId: "SECRET-LAUNCHER" } } })),
    task("x3", { from: 30, name: null, project: null, o: working }),
    task("x4", { from: 20, name: "C:/SECRET-DIR/carpeta", project: { ...C, name: "C:/SECRET-DIR/repo" }, o: asking(NOW - MIN) }), orca,
    task("x5", { from: 10, tool: CODEX, o: working }),
  ].map((x) => ({ ...x, session: secret(x.session) }));
  const m = waitingOf(opened(list), [heldPerm("x3", 1, { agentId: "SECRET-ID", agentType: "SECRET-TYPE" })]);
  eq([m.rows.length, m.silent], [4, "Codex no avisa si espera."]);
  const shown = texts(m).join(" | ");
  for (const bad of ["SECRET", "task:", "proj:", ":/", "x5"]) ok(!shown.includes(bad), `shows ${bad}: ${shown}`);
});

await check("waiting.silent", () => {
  // AC13: by what each tool informs, whatever its id or its name says
  const asks = task("y0", { o: asking() });
  const at = (id, tool, o = working) => task(id, { tool, o });
  const foot = (...list) => waitingOf(opened([asks, ...list])).silent;
  const tool = (id, label, informs) => ({ id, label, informs });
  const OPEN = tool("opencode", "OpenCode", ["status", "tokens"]);
  eq(foot(at("y1", CLAUDE)), null, "only Claude");
  eq(foot(at("y1", CODEX), at("y2", CODEX)), "Codex no avisa si espera.");
  eq(foot(at("y1", OPEN), at("y2", CODEX)), "Codex y OpenCode no avisan si esperan.");
  eq(foot(at("y1", OPEN), at("y2", CODEX), at("y3", tool("z", "Zeta", ["status"]))), "Codex, OpenCode y Zeta no avisan si esperan.");
  eq(foot(at("y1", tool("codex", "Codex", ["status", "waits"]))), null, "a Codex that tells its waits");
  eq(foot(at("y1", tool("claude", "Claude", ["status"]))), "Claude no avisa si espera.", "a Claude that does not");
  eq(foot(at("y1", CODEX, { status: "idle" })), null, "not at work");
  eq(foot(at("y1", CODEX, { ...working, stale: true })), null, "old");
  eq(foot(at("y1", tool("w", "Sin estado", []))), null, "nobody knows whether it works");
});

await check("waiting.next", () => {
  const ids = (...list) => list.map((id) => ({ id }));
  const three = ids("a", "b", "c");
  // AC9: around the list; from what does not wait, the oldest; alone, the same one; without waits, none
  eq(["a", "b", "c", "x", null].map((from) => p.nextWait(three, null, from)), ["b", "c", "a", "a", "a"]);
  eq([p.nextWait(ids("a"), "a", "a"), p.nextWait([], "a", "a")], ["a", null]);
  // B is answered here, A (same task) is only read, C is of another task: going to A shows B, and the next is C
  const [b, a] = joined(task("n1", { from: 40, o: asking(NOW - 9 * MIN) }), task("n2", { from: 30, o: asking(NOW - 8 * MIN) }));
  const c = task("n3", { from: 20, project: C, o: asking(NOW - 7 * MIN) });
  const store = opened([b, a, c]);
  const waits = cards(store);
  let shown = null, went = null;
  const visited = [];
  for (let i = 0; i < 6; i++) {
    const id = p.nextWait(waits, went, shown?.id ?? null);
    store.select(store.taskOf(id).id);
    shown = p.waitOf(store.selectedTask(), waits, p.askedBy(waits.find((w) => w.id === id)), undefined, (s) => s.id !== "n2");
    went = id;
    visited.push(`${id}>${shown.id}`);
  }
  eq(visited, ["n1>n1", "n2>n1", "n3>n3", "n1>n1", "n2>n1", "n3>n3"]);
});

process.exit(failed ? 1 : 0);
