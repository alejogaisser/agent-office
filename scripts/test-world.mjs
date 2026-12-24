// Fase 1.1: checks of the island per role (F11-AC6). Bundles ui/src/view-models.ts and store.ts with the esbuild that Vite brings
// (nothing is added to package.json) into a temp .mjs and imports it. Synthetic sessions only.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chain } from "./opencode-chain.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "test-world-"));
const out = join(dir, "view-models.mjs");
let failed = false;
const check = (name, fn) => {
  try {
    fn();
    console.log(`CHECK ${name} ok`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const eq = (a, b, m) => {
  if (a !== b) throw new Error(`${m ?? "expected"}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
};
const ok = (c, m) => {
  if (!c) throw new Error(m);
};

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const ROLES = {
  main: { key: "main", label: "Main", color: "#fff", team: null, room: "boss" },
  coder: { key: "software-engineer", label: "Engineer", color: "#0f0", team: "software", room: "software-engineer" },
  tester: { key: "software-test-engineer", label: "Test engineer", color: "#ff0", team: "software", room: "software-test-engineer" },
  arch: { key: "software-architect", label: "Architect", color: "#00f", team: "software", room: "software-architect" },
};
// `tool` as the contract has it (ADR 0039)
const CLAUDE = { id: "claude", label: "Claude", informs: ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"] };
const CODEX = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const agent = (id, role, o = {}) => ({
  id,
  parentId: id === "main" ? null : "main",
  role: ROLES[role],
  description: null,
  activity: "done",
  toolName: null,
  target: null,
  activitySince: NOW - 10 * MIN,
  startedAt: NOW - 20 * MIN,
  lastActivityAt: NOW - 10 * MIN,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, partial: false },
  model: null,
  spawnDepth: 1,
  countedTenths: 10_000,
  ...o,
});
const session = (agents, o = {}) => ({
  id: "s1",
  title: "Sesion",
  displayName: "Sesion",
  project: "p",
  cwd: "C:\\p",
  gitBranch: null,
  status: "working",
  wait: null,
  waitDetail: null,
  source: "mtime",
  tool: CLAUDE,
  startedAt: NOW - 60 * MIN,
  lastActivityAt: NOW,
  agents: [agent("main", "main", { activity: "thinking", startedAt: NOW - 60 * MIN, countedTenths: 0 }), ...agents],
  archivedDone: 0,
  activeTeams: ["software"],
  ...o,
});
const rt = (key, calls, doneWorkedMs, countedTenths) => ({ key, calls, doneWorkedMs, countedTenths, tokensPartial: false });
const sub = (w, key) => w.islands.find((i) => i.agentId === `role:${ROLES[key].key}`);

try {
  const entry = { contents: `export * from "./view-models.ts"; export { Store } from "./store.ts";`, resolveDir: join(root, "ui/src"), loader: "ts" };
  await esbuild.build({ stdin: entry, bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
  const vm = await import(pathToFileURL(out).href);
  const { worldModel, islandIdOf, islandRelay, resourceLines, cornerModel, codexWindow, contextLine, contextTitle, islandCard, modelLabel, skillLabel } = vm;
  const hhmmOf = vm.hhmm;

  check("merge", () => {
    const one = session([agent("t1", "tester")]);
    const two = session([agent("t1", "tester"), agent("t2", "tester", { startedAt: NOW - 5 * MIN })]);
    const w1 = worldModel(one, NOW);
    const w2 = worldModel(two, NOW);
    eq(w1.islands.length, 1);
    eq(w2.islands.length, 1, "two testers, one island");
    eq(w1.islands[0].agentId, w2.islands[0].agentId, "stable id");
    eq(w2.islands[0].agentId, "role:software-test-engineer");
    eq(w2.islands[0].roleKey, "software-test-engineer");
  });

  check("id", () => {
    const s = session([agent("t1", "tester")]);
    eq(islandIdOf(s, "main"), "main");
    eq(islandIdOf(s, "t1"), "role:software-test-engineer");
    eq(islandIdOf(s, "zzz"), "zzz");
    eq(islandIdOf(null, "t1"), "t1");
  });

  check("mark", () => {
    const working = session([agent("t1", "tester", { activity: "done" }), agent("t2", "tester", { activity: "running", activitySince: NOW - MIN })]);
    eq(sub(worldModel(working, NOW), "tester").mark, "work");
    eq(sub(worldModel(working, NOW), "tester").statusText, "En ejecución");
    const waiting = session([agent("t1", "tester", { activity: "waiting" }), agent("t2", "tester", { activity: "done" })]);
    eq(sub(worldModel(waiting, NOW), "tester").mark, "wait");
    const done = session([agent("t1", "tester"), agent("t2", "tester")]);
    eq(sub(worldModel(done, NOW), "tester").mark, "done");
    eq(sub(worldModel(done, NOW), "tester").statusText, "Terminó");
  });

  check("totals", () => {
    const base = [agent("t1", "tester", { startedAt: NOW - 40 * MIN, lastActivityAt: NOW - 30 * MIN }), agent("t2", "tester", { startedAt: NOW - 20 * MIN, lastActivityAt: NOW - 10 * MIN })];
    const noRt = sub(worldModel(session(base), NOW), "tester");
    eq(noRt.name, "Test engineer");
    eq(noRt.timeText, "20 m");
    eq(noRt.tokensText, "2k tokens");
    const withRt = sub(worldModel(session(base, { roleTotals: [rt("software-test-engineer", 12, 90 * MIN, 120_000)] }), NOW), "tester");
    eq(withRt.name, "Test engineer");
    eq(withRt.timeText, "1 h 30 m");
    eq(withRt.tokensText, "12k tokens");
    const live = [agent("t1", "tester", { startedAt: NOW - 40 * MIN, lastActivityAt: NOW - 30 * MIN }), agent("t2", "tester", { activity: "running", startedAt: NOW - 5 * MIN, lastActivityAt: NOW })];
    eq(sub(worldModel(session(live), NOW), "tester").timeText, "15 m", "done 10 m + live 5 m");
    eq(sub(worldModel(session([agent("t1", "tester")]), NOW), "tester").name, "Test engineer", "no counter with one call");
    eq(sub(worldModel(session([agent("t1", "tester")], { roleTotals: [rt("software-test-engineer", 1, 10 * MIN, 10_000)] }), NOW), "tester").name, "Test engineer");
  });

  check("parent", () => {
    const s = session([
      agent("c1", "coder", { startedAt: NOW - 30 * MIN }),
      agent("t1", "tester", { parentId: "c1", startedAt: NOW - 20 * MIN }),
    ]);
    const w = worldModel(s, NOW);
    eq(sub(w, "coder").parentId, "main");
    eq(sub(w, "tester").parentId, "role:software-engineer");
    const orphan = session([agent("t1", "tester", { parentId: "gone" })]);
    eq(sub(worldModel(orphan, NOW), "tester").parentId, "main", "archived parent");
  });

  check("cycle", () => {
    const swap = session([
      agent("c1", "coder", { parentId: "t1", startedAt: NOW - 30 * MIN }),
      agent("t1", "tester", { parentId: "c1", startedAt: NOW - 20 * MIN }),
    ]);
    const w = worldModel(swap, NOW);
    ok(w.islands.some((i) => i.parentId === "main"), "one island hangs from main");
    for (const i of w.islands) {
      const seen = new Set();
      let cur = i.parentId;
      while (cur && cur !== "main") {
        ok(!seen.has(cur) && cur !== i.agentId, `loop at ${i.agentId}`);
        seen.add(cur);
        cur = w.islands.find((x) => x.agentId === cur)?.parentId ?? null;
      }
    }
    const self = session([agent("c1", "coder", { startedAt: NOW - 30 * MIN }), agent("c2", "coder", { parentId: "c1", startedAt: NOW - 20 * MIN })]);
    eq(sub(worldModel(self, NOW), "coder").parentId, "main", "coder under coder");
  });

  check("archived", () => {
    const s = session([agent("t1", "tester"), agent("c1", "coder")], {
      archivedDone: 5,
      roleTotals: [rt("software-architect", 2, 0, 0), rt("software-engineer", 1, 0, 0), rt("software-test-engineer", 1, 0, 0)],
    });
    eq(worldModel(s, NOW).archived, 1, "3 keys, 2 islands");
    eq(worldModel(session([agent("t1", "tester")], { archivedDone: 4 }), NOW).archived, 4, "without roleTotals");
  });

  check("relay", () => {
    const s = session([
      agent("c1", "coder", { startedAt: NOW - 30 * MIN }),
      agent("c2", "coder", { startedAt: NOW - 10 * MIN }),
      agent("t2", "tester", { parentId: "c2", startedAt: NOW - 9 * MIN }),
    ]);
    const spawn = islandRelay(s, { kind: "spawn", fromAgentId: "c2", toAgentId: "t2", atMs: 5 });
    eq(spawn.fromAgentId, "role:software-engineer");
    eq(spawn.toAgentId, "role:software-test-engineer");
    eq(spawn.kind, "spawn");
    eq(spawn.atMs, 5);
    const back = islandRelay(s, { kind: "return", fromAgentId: "t2", toAgentId: "c2", atMs: 6 });
    eq(back.fromAgentId, "role:software-test-engineer");
    eq(back.toAgentId, "role:software-engineer");
    eq(islandRelay(s, { kind: "spawn", fromAgentId: "c1", toAgentId: "c2", atMs: 7 }), null, "same role");
    eq(islandRelay(s, { kind: "report", fromAgentId: "c2", toAgentId: "main", atMs: 8 }).toAgentId, "main");
  });

  check("shape", () => {
    const w = worldModel(session([agent("t1", "tester")]), NOW);
    eq(Object.keys(w.islands[0]).sort().join(","), "agentId,mark,name,parentId,people,roleKey,startedAt,statusText,team,timeText,tokensText");
    eq(Object.keys(w).sort().join(","), "activeAgentId,archived,elapsedText,islands,main,sessionId,stage,title");
    eq(Object.keys(w.main).length, 11);
    eq(w.activeAgentId, "main", "main works, no subagent does");
    const w2 = worldModel(session([agent("t1", "tester", { activity: "running" })]), NOW);
    eq(w2.activeAgentId, "role:software-test-engineer");
  });

  check("n1-island-team", () => {
    const extra = {
      explore: { key: "Explore", label: "Explore", color: "#999", team: "general", room: "Explore" },
      spec: { key: "gaisser-agents:product-spec", label: "Spec", color: "#2A9D8F", team: "product", room: "product-spec" },
      bare: { key: "mystery", label: "Mystery", color: "#abc", team: null, room: "mystery" },
    };
    const mk = (id, role) => ({ ...agent(id, "coder"), role });
    const w = worldModel(session([agent("a1", "arch"), mk("e1", extra.explore), mk("p1", extra.spec), mk("m1", extra.bare)]), NOW);
    const team = (key) => w.islands.find((i) => i.roleKey === key).team;
    eq(team("software-architect"), "software");
    eq(team("Explore"), "general");
    eq(team("gaisser-agents:product-spec"), "product");
    eq(team("mystery"), "general", "a role without team");
    eq(w.main.team, null, "main");
    // the only change to the world model is the field: without it the keys are those of before
    const strip = (i) => Object.keys(i).filter((k) => k !== "team").sort().join(",");
    eq(strip(w.main), "agentId,mark,name,parentId,people,roleKey,startedAt,statusText,timeText,tokensText");
    eq(new Set(w.islands.map(strip)).size, 1);
  });

  const MiB = 1048576;
  const g = (cpuPercent, privateBytes, processes = 1) => ({ cpuPercent, privateBytes, processes });
  const none = g(0, 0, 0);
  const res = (app, claude = none, codex = none) => ({ app, claude, codex });
  check("n5-resource-lines", () => {
    const lines = (a, c, x) => resourceLines(res(a, c, x));
    eq(lines(g(1.234, 690 * MiB), g(8.04, 1.4 * 1024 * MiB), none).join("|"), "Agent Office 1,2 % · 690 MB|Claude 8,0 % · 1,4 GB");
    eq(lines(g(12.6, MiB), none, none)[0], "Agent Office 13 % · 1 MB");
    eq(lines(g(0.04, MiB), none, none)[0], "Agent Office 0,0 % · 1 MB");
    eq(lines(g(9.96, MiB), none, none)[0], "Agent Office 10 % · 1 MB");
    eq(lines(g(150, MiB), none, none)[0], "Agent Office 100 % · 1 MB");
    eq(lines(g(NaN, MiB), none, none)[0], "Agent Office 0,0 % · 1 MB");
    eq(lines(g(1, 999.4 * MiB), none, none)[0], "Agent Office 1,0 % · 999 MB");
    eq(lines(g(1, 999.6 * MiB), none, none)[0], "Agent Office 1,0 % · 1,0 GB");
    eq(lines(g(1, MiB), none, g(5, 210 * MiB))[1], "Codex 5,0 % · 210 MB");
    eq(lines(g(1, MiB), none, none).length, 1, "tools with 0 processes are hidden");
    eq(JSON.stringify(resourceLines(null)), "[]");
  });

  check("n5-corner-model", () => {
    const r = res(g(1.234, 690 * MiB), g(8.04, 1.4 * 1024 * MiB));
    eq(JSON.stringify(cornerModel(null, null, NOW, r).resourceLines), JSON.stringify(resourceLines(r)));
    eq(JSON.stringify(cornerModel(null, null, NOW).resourceLines), "[]");
  });

  const cv = (usedTokens, limitTokens, percent, level) => ({ usedTokens, limitTokens, percent, level });
  check("n3-context-line", () => {
    const t = (c) => contextLine(c)?.text;
    eq(t(cv(123002, 200000, 61, "ok")), "Contexto 61 % · 123k de 200k");
    eq(contextLine(cv(123002, 200000, 61, "ok")).fill, 61);
    eq(t(cv(245002, 400000, 61, "ok")), "Contexto 61 % · 245k de 400k");
    eq(t(cv(367000, 400000, 91, "high")), "Contexto 91 % · 367k de 400k");
    eq(t(cv(450000, 1000000, 45, "ok")), "Contexto 45 % · 450k de 1M");
    const unk = contextLine(cv(50000, null, null, null));
    eq(unk.text, "Contexto 50k");
    eq(unk.level, null);
    eq(contextLine(null), null);
    eq(contextLine(undefined), null);
    eq(contextLine(cv(0, 200000, 0, "ok")), null);
    eq(contextLine(cv(300000, 200000, 150, "high")).fill, 100);
    for (const c of [cv(245002, 400000, 61, "ok"), cv(50000, null, null, null)]) {
      eq(/claude|opus|sonnet/i.test(contextLine(c).text), false, "no model name");
    }
  });

  check("n3-corner-model", () => {
    const c = cv(245002, 400000, 61, "ok");
    const s = session([], { context: c });
    eq(JSON.stringify(cornerModel(s, null, NOW).context), JSON.stringify(contextLine(c)));
    eq(cornerModel(null, null, NOW).context, null);
    eq(cornerModel(session([]), null, NOW).context, null);
    eq(contextTitle, "Contra el punto de autocompactación por defecto");
  });

  check("n3-world-unchanged", () => {
    const base = session([agent("t1", "tester")]);
    const withCtx = { ...base, context: cv(245002, 400000, 61, "ok") };
    eq(JSON.stringify(worldModel(withCtx, NOW)), JSON.stringify(worldModel(base, NOW)));
  });

  // ---- N2: the island card ----
  const plug = (r, plugin) => ({ ...ROLES[r], plugin });
  check("n2-island-card", () => {
    // Main: its model and its skills, no plugin
    const s = session([], {});
    s.agents[0].model = "claude-opus-5-5-20261201";
    s.agents[0].skills = ["gaisser-agents:software-team", "pdf"];
    const m = islandCard(s, "main", NOW);
    eq(m.kind, "main");
    eq(m.plugin, null);
    eq(m.agentName, null);
    eq(m.usedModel, "claude-opus-5-5");
    eq(m.skills.join(","), "pdf,software-team");
    eq(m.title, worldModel(s, NOW).main.name);
    // a role of a plugin: texts of the sign, plugin and name, union of the instances and of the role total
    const a1 = agent("a1", "arch", { role: plug("arch", "gaisser-agents"), model: "claude-sonnet-5-5", skills: ["gaisser-agents:x", "y"], activity: "done" });
    const a2 = agent("a2", "arch", { role: plug("arch", "gaisser-agents"), model: "<synthetic>", skills: ["y", "z"], startedAt: NOW - 5 * MIN, activity: "running", activitySince: NOW - MIN });
    const w = session([a1, a2], { roleTotals: [{ ...rt("software-architect", 2, 0, 0), skills: ["gaisser-agents:old"] }] });
    const r = islandCard(w, "role:software-architect", NOW);
    const isl = sub(worldModel(w, NOW), "arch");
    eq(r.kind, "plugin");
    eq(r.plugin, "gaisser-agents");
    eq(r.agentName, "software-architect");
    eq(r.title, isl.name);
    eq(r.statusText, "2 agentes: 1 trabaja, 1 terminó");
    eq(r.timeText, isl.timeText);
    eq(r.tokensText, isl.tokensText);
    eq(r.mark, "work");
    eq(r.usedModel, "claude-sonnet-5-5", "what the sign says, though the representative informed no model");
    eq(r.skills.join(","), "old,x,y,z");
    eq(r.skillsPartial, false);
    // a built-in: no plugin
    const b = islandCard(session([agent("t1", "tester")]), "role:software-test-engineer", NOW);
    eq(b.kind, "builtin");
    eq(b.plugin, null);
    eq(b.agentName, "software-test-engineer");
    eq(b.skills.length, 0);
    // partial reading
    const p = session([agent("t1", "tester")], { roleTotals: [{ ...rt("software-test-engineer", 1, 0, 0), tokensPartial: true }] });
    eq(islandCard(p, "role:software-test-engineer", NOW).skillsPartial, true);
    // unknown islands and hubs have no card
    eq(islandCard(w, "role:nope", NOW), null);
    eq(islandCard(w, "hub:software", NOW), null);
    eq(islandCard(null, "main", NOW), null);
  });

  check("n2-model-label", () => {
    eq(modelLabel("claude-opus-5-5-20261201"), "claude-opus-5-5");
    eq(modelLabel("claude-opus-5-5"), "claude-opus-5-5");
    // one rule for every tool (ADR 0039): the model as it arrives
    for (const id of ["gpt-6.2-sol", "o4-mini", "deepseek-chat", "qwen3:8b", "qwen/qwen3-coder", "a".repeat(64)]) eq(modelLabel(id), id);
    for (const id of [null, undefined, "", "<synthetic>", "C:\\m\\x.gguf", "/m/x.gguf", "C:/m/x.gguf", "a b", "a\nb", "a".repeat(65)]) {
      eq(modelLabel(id), null, JSON.stringify(id));
    }
  });

  check("n2-skill-label", () => {
    eq(skillLabel("a:b:c"), "c");
    eq(skillLabel("pdf"), "pdf");
    eq(skillLabel("gaisser-agents:software-team"), "software-team");
  });

  check("n2-card-privacy", () => {
    const secret = { description: "SECRET-DESC", target: "C:\\x", toolName: "SECRET-TOOL" };
    const s = session([agent("a1", "arch", { ...secret, role: plug("arch", "gaisser-agents"), skills: ["p:q"] })], { title: "SECRET-TITLE", displayName: "SECRET-TITLE" });
    s.agents[0] = { ...s.agents[0], ...secret };
    eq(islandCard(s, "role:software-architect", NOW).agents[0].task, "SECRET-DESC", "the title of the agent, in its row");
    for (const id of ["main", "role:software-architect"]) {
      const card = islandCard(s, id, NOW);
      for (const row of card.agents) delete row.task; // the one place of the card where a title may be
      const json = JSON.stringify(card);
      for (const bad of ["SECRET-DESC", "SECRET-TOOL", "C:\\x", "SECRET-TITLE"]) ok(!json.includes(bad), `${id} leaks ${bad}`);
    }
  });

  // ---- N7: the arrows at the edges (session-edges.ts is pure) ----
  const outEdges = join(dir, "session-edges.mjs");
  await esbuild.build({ stdin: { contents: 'export * from "./session-edges"; export * from "./task-place";', resolveDir: join(root, "ui/src"), loader: "ts" }, bundle: true, format: "esm", platform: "node", outfile: outEdges, logLevel: "silent" });
  const place = await import(pathToFileURL(outEdges).href);
  const { edgeModel, travelDir, adjacent, neighbors, EDGE_MAX_PER_SIDE } = place;
  // sessions that share no task, as a core without tasks sends them
  const alone = (list) => place.groupTasks(list).values();
  const inputsOf = (list) => place.taskInputs(alone(list));
  const barOf = (list, selected, now) => place.taskBar(alone(list), selected, now);
  const inp = (id, startedAt, state = "working") => ({ id, title: `T-${id}`, detail: "", startedAt, state, source: "claude", toolLabel: "Claude" });
  const ids = (list) => list.map((a) => a.sessionId).join(",");
  const sv = (id, startedAt, o = {}) => session([], { id, displayName: `Nombre ${id}`, project: `p-${id}`, startedAt, ...o });

  check("n7-edges-order", () => {
    const list = ["e", "c", "a", "d", "b", "f"].map((id, i) => inp(id, 100 + "abcdef".indexOf(id)));
    const m = edgeModel(list, "c");
    eq(ids(m.left), "b,a", "left: older, nearest first");
    eq(ids(m.right), "d,e,f", "right: newer");
    eq(m.visible, true);
    eq(m.moreLeft + m.moreRight, 0);
    eq(m.order.join(","), "a,b,c,d,e,f");
    // same startedAt: by id
    const tie = edgeModel([inp("b", 1), inp("a", 1), inp("c", 1)], "b");
    eq(ids(tie.left), "a");
    eq(ids(tie.right), "c");
    // at most 3 per side, the rest counted
    const many = Array.from({ length: 10 }, (_, i) => inp(`s${i}`, i));
    const mid = edgeModel(many, "s5");
    eq(EDGE_MAX_PER_SIDE, 3);
    eq(ids(mid.left), "s4,s3,s2");
    eq(mid.moreLeft, 2);
    eq(mid.moreLeftId, "s1", "«+N» goes to the nearest hidden one");
    eq(ids(mid.right), "s6,s7,s8");
    eq(mid.moreRight, 1);
    eq(mid.moreRightId, "s9");
    eq(mid.left.map((a) => a.rank).join(","), "0,1,2");
    eq(mid.left.every((a) => a.side === "left") && mid.right.every((a) => a.side === "right"), true);
    // stale, closed and idle are out; working, waits and pause are in (the filter is the hotbar's)
    const sessions = [
      sv("old", 1, { stale: "quiet" }),
      sv("closed", 2, { status: "closed" }),
      sv("work", 3),
      sv("perm", 4, { status: "waiting", wait: { reason: "permission", since: NOW } }),
      sv("ask", 5, { status: "waiting", wait: { reason: "question", since: NOW } }),
      sv("rest", 6, { status: "waiting", wait: { reason: "finished", since: NOW } }),
      sv("idle", 7, { status: "idle" }),
      sv("me", 8),
    ];
    const f = edgeModel(inputsOf(sessions), "me");
    eq(ids(f.left), "rest,ask,perm", "idle, old and closed are not arrows");
    eq(f.moreLeft, 1);
    eq(f.moreLeftId, "work");
    eq(f.order.join(","), "old,closed,work,perm,ask,rest,idle,me", "the order keeps the hidden ones");
    // a selected session that is not in the list (old) still places the others
    const oldSel = edgeModel(inputsOf(sessions), "old");
    eq(ids(oldSel.right), "work,perm,ask", "a stale selected one still has neighbours");
    eq(edgeModel(inputsOf(sessions), "idle").left.length, 3);
    // no selection, one session, selection unknown: nothing to show
    eq(edgeModel(list, null).visible, false);
    eq(edgeModel(list, "zzz").visible, false);
    eq(edgeModel([inp("a", 1)], "a").visible, false);
    eq(edgeModel([], null).visible, false);
    eq(edgeModel([inp("a", 1), inp("b", 2, "idle")], "a").visible, false, "the only other one is idle");
  });

  check("n7-edges-state", () => {
    const m = edgeModel([inp("p", 1, "permission"), inp("q", 2, "question"), inp("w", 3, "working"), inp("z", 4, "paused"), inp("me", 5)], "me");
    const by = Object.fromEntries(m.left.map((a) => [a.sessionId, a]));
    eq(by.z.state, "paused");
    eq(by.z.stateText, "en pausa");
    eq(by.w.stateText, "trabajando");
    eq(by.q.stateText, "pregunta");
    eq(by.q.blink, false, "the question does not blink");
    eq(by.w.blink, false);
    eq(by.z.blink, false);
    // the fourth is hidden: p asks for a permission
    eq(m.left.length, 3);
    eq(m.moreLeft, 1);
    eq(m.moreBlinkLeft, true);
    const m2 = edgeModel([inp("p", 1, "permission"), inp("a", 2), inp("b", 3), inp("c", 4), inp("me", 5)], "me");
    eq(ids(m2.left), "c,b,a");
    eq(m2.moreBlinkLeft, true, "a hidden permission blinks «+N»");
    eq(m2.left.every((a) => !a.blink), true);
    const m3 = edgeModel([inp("p", 1, "permission"), inp("me", 2)], "me");
    eq(m3.left[0].state, "permission");
    eq(m3.left[0].blink, true);
    eq(m3.left[0].stateText, "pide permiso");
    eq(m3.moreBlinkLeft, false);
    // the wait wins over the work (a session that works and asks)
    const s = [sv("x", 1, { status: "working", wait: { reason: "permission", since: NOW } }), sv("y", 2, { status: "working", wait: { reason: "question", since: NOW } }), sv("me", 3)];
    const f = edgeModel(inputsOf(s), "me");
    eq(f.left.find((a) => a.sessionId === "x").state, "permission");
    eq(f.left.find((a) => a.sessionId === "y").state, "question");
    eq(f.left.find((a) => a.sessionId === "x").blink, true);
    eq(m3.left[0].aria, "Ir a la sesión T-p: pide permiso");
    const named = inputsOf([sv("n", 1)])[0];
    eq(named.title, "Nombre n");
    eq(named.detail, "p-n");
    eq(named.source, "claude");
  });

  check("n7-edges-privacy", () => {
    const secretAgent = agent("a1", "arch", { description: "SECRET-AGENT", target: "SECRET-TARGET", toolName: "SECRET-TOOL" });
    const mk = (id, startedAt, o) => ({
      ...session([secretAgent], { id, startedAt, title: "SECRET-TITLE", displayName: `Nombre ${id}`, project: `proy-${id}`, ...o }),
      waitDetail: { kind: "tool", tool: "SECRET-DETAIL", command: "SECRET-COMMAND", target: "SECRET-TARGET", truncated: false },
    });
    const sessions = [
      mk("a", 1, { status: "waiting", wait: { reason: "permission", since: NOW } }),
      mk("b", 2),
      mk("c", 3, { status: "waiting", wait: { reason: "finished", since: NOW } }),
      mk("d", 4, { displayName: null, project: "C:\\work\\solo" }),
      mk("e", 5),
    ];
    for (const sel of ["a", "c", "e"]) {
      const json = JSON.stringify(edgeModel(inputsOf(sessions), sel));
      ok(!json.includes("SECRET"), `the model for ${sel} leaks: ${json.slice(0, 120)}`);
    }
    ok(JSON.stringify(edgeModel(inputsOf(sessions), "e")).includes("solo"), "the project name does show when there is no display name");
  });

  check("n7-edges-travel", () => {
    const order = ["a", "b", "c", "d"];
    eq(travelDir(order, "b", "d"), 1);
    eq(travelDir(order, "c", "a"), -1);
    eq(travelDir(order, "zz", "a"), 1, "unknown origin");
    eq(travelDir(order, "a", "zz"), 1, "unknown destination");
    eq(travelDir(order, "a", "a"), 1);
    const m = edgeModel(["a", "b", "c", "d", "e", "f", "g"].map((id, i) => inp(id, i)), "d");
    eq(adjacent(m, "right"), "e");
    eq(adjacent(m, "left"), "c");
    eq(adjacent(m, "right"), m.right[0].sessionId);
    const end = edgeModel(["a", "b", "c"].map((id, i) => inp(id, i)), "c");
    eq(adjacent(end, "right"), null, "no one at the extreme");
    eq(adjacent(end, "left"), "b");
    eq(neighbors(m, 4).join(","), "e,c,f,b", "right and left alternate, the nearest first");
    eq(neighbors(m, 1).join(","), "e");
    eq(neighbors(m, 10).join(","), "e,c,f,b,g,a");
    eq(neighbors(end, 4).join(","), "b,a");
    eq(neighbors(edgeModel([], null), 4).length, 0);
  });
  // ---- N4: the 5-hour and weekly limits of the corner block ----
  check("n4-corner", () => {
    const claude = (estimatedPercent, resetsAt = NOW + 120 * MIN) => ({
      status: "estimated", start: NOW - 180 * MIN, resetsAt, usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
      countedTenths: 0, estimatedPercent, calibrationSamples: 1,
    });
    const win = (usedTenths, resetsAt = NOW + 60 * MIN) => ({ usedTenths, sampledAt: NOW - MIN, resetsAt });
    const corner = (quota, codex, now = NOW, s = session([])) => cornerModel(s, quota, now, null, codex);
    const json = (v) => JSON.stringify(v);

    const c = corner(claude(38), null);
    ok(/^Claude 5 h: ~38 % estimado · se libera ~\d\d:\d\d$/.test(c.windowText), c.windowText);
    eq(corner(claude(38, null), null).windowText, "Claude 5 h: ~38 % estimado");
    eq(corner(claude(null), null).windowText, null);
    eq(corner(null, null).windowText, null);
    eq(json(c.codexLines), "[]");

    const both = { fiveHour: win(410), week: win(125) };
    for (const s of [session([]), null]) {
      eq(json(corner(null, both, NOW, s).codexLines), json(["Codex 5 h: 41 % observado", "Codex 7 d: 12,5 % observado"]));
    }
    eq(json(corner(null, { fiveHour: win(1045) }).codexLines), json(["Codex 5 h: 104,5 % observado", "Codex 7 d: sin dato"]));
    eq(json(corner(null, { fiveHour: win(410, NOW), week: win(125) }).codexLines),
      json(["Codex 5 h: sin dato", "Codex 7 d: 12,5 % observado"]), "expired at its reset");
    eq(json(corner(null, {}).codexLines), "[]");
    eq(json(corner(null, both, NOW + 60 * MIN).codexLines), "[]", "both expired");
    eq(codexWindow(both, "week", NOW).usedTenths, 125);
    eq(codexWindow(both, "week", NOW + 60 * MIN), null);
    eq(codexWindow(null, "fiveHour", NOW), null);

    const mixed = corner(claude(38), both);
    ok(!/79/.test([mixed.windowText.replace(/se libera ~\d\d:\d\d/, ""), ...mixed.codexLines].join(" ")), "the two tools are never added");
  });

  // ---- N8B-B2: a Codex session next to Claude's ----
  const b2Vm = await import(pathToFileURL(out).href);
  const outNames = join(dir, "session-name.mjs");
  await esbuild.build({ entryPoints: [join(root, "ui/src/session-name.ts")], bundle: true, format: "esm", platform: "node", outfile: outNames, logLevel: "silent" });
  const { sessionNames } = await import(pathToFileURL(outNames).href);
  const CX1 = "codex:00000000-0000-4000-8000-000000000001";
  const CX2 = "codex:00000000-0000-4000-8000-000000000002";
  // shaped like the core's: no displayName, cwd, skills or story; the folder name in `project`
  const cx = (id, project, startedAt, o = {}) =>
    session([], { id, title: "SECRET-TITLE", displayName: null, project, cwd: "", tool: CODEX, startedAt, ...o });

  check("b2-names", () => {
    const names = sessionNames([cx(CX1, "demo", NOW - 5 * MIN)]);
    eq(names.get(CX1).title, "demo");
    eq(sessionNames([cx(CX1, "Codex", NOW)]).get(CX1).title, "Codex", "the fallback of the core");

    const same = [cx(CX1, "demo", NOW - 5 * MIN), cx(CX2, "demo", NOW - 4 * MIN)];
    const claude = sv("c1", NOW - 3 * MIN, { displayName: null, project: "C:\\x\\otro" });
    const mixed = [cx(CX1, "demo", NOW - 5 * MIN), sv("c1", NOW - 4 * MIN, { displayName: null, project: "C:\\x\\demo" })];
    for (const list of [same, mixed]) {
      const n = sessionNames(list);
      for (const s of list) ok(/^Inicio \d\d:\d\d:\d\d$/.test(n.get(s.id).detail), `detail: ${n.get(s.id).detail}`);
      const m = edgeModel(inputsOf([...list, sv("me", NOW)]), "me");
      eq(new Set(m.left.map((a) => a.aria)).size, 2, "distinct aria");
    }
    // no shared name between the tools: Claude's names are the ones without Codex
    const alone = [claude, sv("c2", NOW - 2 * MIN)];
    const before = sessionNames(alone);
    const after = sessionNames([...alone, cx(CX1, "demo", NOW)]);
    for (const s of alone) eq(JSON.stringify(after.get(s.id)), JSON.stringify(before.get(s.id)));

    eq(inputsOf([cx(CX1, "demo", NOW)])[0].source, "codex");
    const arrows = edgeModel(inputsOf([cx(CX1, "demo", NOW - MIN), sv("me", NOW)]), "me").left;
    eq(arrows[0].source, "codex");
    ok(!arrows[0].aria.includes("Codex"), "the model's aria does not name the tool (edge-arrows.ts adds it)");
    eq(worldModel(cx(CX1, "demo", NOW), NOW).main.name, "Codex");
    const noMain = cx(CX1, "demo", NOW - MIN, { agents: [] });
    eq(worldModel(noMain, NOW).main.name, "Codex");
    eq(worldModel(sv("c", NOW - MIN, { agents: [] }), NOW).main.name, "Claude");
    ok(b2Vm.cornerModel(cx(CX1, "demo", NOW - 5 * MIN), null, NOW).sessionText.startsWith("Codex · "), "corner");
    ok(b2Vm.cornerModel(sv("c", NOW - 5 * MIN), null, NOW).sessionText.startsWith("Claude · "), "corner of Claude");
    eq(b2Vm.cornerModel(null, null, NOW).sessionText, "Sin sesión");
    ok(b2Vm.cornerModel(cx(CX1, "demo", NOW - 5 * MIN), null, NOW).activeText.startsWith("Codex "), "the active Main");
    const paused = barOf([cx(CX1, "demo", NOW - MIN, { status: "waiting", wait: { reason: "finished", since: NOW } })], null, NOW).paused;
    eq(paused[0].meta, "Codex · en pausa recién");
  });

  check("b2-privacy", () => {
    const secret = (id, role) => agent(id, role, { description: "SECRET-AGENT", target: "SECRET-TARGET", toolName: "SECRET-TOOL", model: "gpt-5.1-codex", activity: "writing" });
    const s = cx(CX1, "demo", NOW - 10 * MIN, {
      cwd: "C:\\SECRET-CWD", waitDetail: { kind: "tool", tool: "SECRET-DETAIL", command: "SECRET-COMMAND", target: null, truncated: false },
      agents: [secret("main", "main"), secret("a1", "coder")],
    });
    const other = sv("me", NOW);
    // ids are keys of the models, never a text: look only at what is shown
    const texts = (v, out = []) => {
      if (Array.isArray(v)) v.forEach((x) => texts(x, out));
      else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) if (!["sessionId", "moreLeftId", "moreRightId", "order"].includes(k)) texts(x, out);
      } else if (typeof v === "string") out.push(v);
      return out;
    };
    const role = b2Vm.islandCard(s, `role:${ROLES.coder.key}`, NOW);
    eq(role.agents[0].task, "SECRET-AGENT", "a subagent's title is in its row");
    const world = worldModel(s, NOW);
    eq(world.main.people[0].title, null);
    eq(world.islands[0].people[0].title, "SECRET-AGENT", "and on the label of its person");
    // and only there: not on the sign of a role with a name, not in the arrows nor «Pausa»
    delete role.agents[0].task;
    delete world.islands[0].people[0].title;
    const shown = texts([
      edgeModel(inputsOf([s, other]), "me"), world, b2Vm.islandCard(s, "main", NOW),
      role, barOf([{ ...s, status: "waiting", wait: { reason: "finished", since: NOW } }], null, NOW),
    ]).join(" | ");
    ok(!shown.includes("SECRET"), `leaks: ${shown}`);
    ok(!shown.includes("00000000-0000-4000"), `shows the uuid: ${shown}`);
  });

  check("b2-optional", () => {
    const bare = (o) => {
      const a = agent("a1", "coder", o);
      delete a.model;
      delete a.skills;
      delete a.countedTenths;
      return a;
    };
    const s = cx(CX1, "demo", NOW - MIN, { agents: [bare({ activity: "writing" })] });
    for (const k of ["roleTotals", "tasks", "context", "skills", "countedTenths", "displayName"]) delete s[k];
    const card = b2Vm.islandCard(s, `role:${ROLES.coder.key}`, NOW);
    const main = b2Vm.islandCard(s, "main", NOW);
    eq(card.kind, "nodef"); // Codex does not inform agent definitions
    eq(main.kind, "nodef");
    eq(main.title, "Codex");
    eq(card.plugin, null);
    eq(card.usedModel, null);
    eq(b2Vm.islandCard({ ...s, agents: [agent("a1", "coder", { model: "o4-mini" })] }, card.islandId, NOW).usedModel, "o4-mini");
    // `stage`, `plugin`, `usedModel` and friends are nullable by contract: look at every string and number
    const walk = (v) => {
      if (typeof v === "string") ok(!/undefined|null|NaN/.test(v), v);
      else if (typeof v === "number") ok(Number.isFinite(v), "not a finite number");
      else if (v === undefined) ok(false, "undefined value");
      else if (v) Object.values(v).forEach(walk);
    };
    walk([worldModel(s, NOW), card, main, b2Vm.cornerModel(s, null, NOW)]);
  });

  // ---- AC21: the agents of a task with two sessions ----
  check("p6-roles-by-session", () => {
    const at = (id, tool, startedAt, testers) => ({ ...session(testers, { id, tool, startedAt, placeId: "task:1", displayName: null }) });
    const one = (id, min, tenths) => agent(id, "tester", { startedAt: NOW - min * MIN, lastActivityAt: NOW - (min - 5) * MIN, countedTenths: tenths });
    // the same role, and even the same agent id, in both
    const a = at("codex:a", CODEX, NOW - 90 * MIN, [one("t1", 80, 10_000), one("t2", 70, 20_000)]);
    const b = at("b", CLAUDE, NOW - 30 * MIN, [one("t1", 20, 500_000), agent("c1", "coder")]);
    const places = new Map([["task:1", { id: "task:1", name: "relevo", branch: null, project: null, startedAt: a.startedAt, holderId: "b", sessionIds: [a.id, b.id], legs: [], moreLegs: 0 }]]);
    const [task] = place.groupTasks([b, a], places).values();
    const w = place.taskWorld(task, NOW);
    const key = ROLES.tester.key;
    const testers = w.islands.filter((i) => i.roleKey === key);
    eq(testers.length, 2, "one island per role and session");
    const mine = w.islands.find((i) => i.agentId === `role:${key}`);
    const theirs = w.islands.find((i) => i.agentId === `@b/role:${key}`);
    eq([mine.name, mine.timeText, mine.tokensText, mine.parentId].join("|"), "Test engineer|10 m|3k tokens|main");
    eq([theirs.name, theirs.timeText, theirs.tokensText, theirs.parentId].join("|"), "Test engineer|5 m|50k tokens|@b/main");
    // each one is what its session shows alone, but for where it hangs from
    for (const [s, prefix] of [[a, ""], [b, "@b/"]]) {
      for (const i of worldModel(s, NOW).islands) {
        const there = w.islands.find((x) => x.agentId === `${prefix}${i.agentId}`);
        const people = i.people.map((p) => ({ ...p, id: `${prefix}${p.id}` }));
        eq(JSON.stringify({ ...there, agentId: 0, parentId: 0 }), JSON.stringify({ ...i, agentId: 0, parentId: 0, people }), `${s.id} ${i.agentId}`);
      }
    }
    eq(place.taskCard(task, `@b/role:${key}`, NOW).agents.length, 1, "the card lists the ones of its session");
    eq(place.taskCard(task, `role:${key}`, NOW).agents.length, 2);
    // the corner speaks of who has the task, and never adds the tokens of the other one
    const corner = cornerModel({ ...task.holder, countedTenths: 510_000 }, null, NOW, null, null, place.trailLine(task));
    eq(corner.tokensText, "51k tokens");
    eq(corner.trailText, null, "two AIs without legs: nothing says which one followed which");
    eq(cornerModel(a, null, NOW).trailText, null);
  });

  // ---- AC5 and AC8: tools nobody knows ----
  const tool = (label, informs = []) => ({ id: label.toLowerCase(), label, informs });
  const busy = (o) => session([agent("t1", "tester", { activity: "running", model: "deepseek-chat" })], { id: "q", status: "working", ...o });

  check("tool-no-status", () => {
    for (const s of [busy({ tool: tool("OpenCode", ["subagents", "tokens"]) }), busy({ tool: tool("OpenCode"), stale: null })]) {
      const [arrow] = edgeModel(inputsOf([s, sv("me", NOW)]), "me").left;
      ok(arrow, "a session without status keeps its arrow");
      eq(arrow.state, "unknown");
      eq(arrow.stateText, "sin dato de estado");
      eq(arrow.toolLabel, "OpenCode");
      eq(arrow.blink, false);
      const w = worldModel(s, NOW);
      for (const i of [w.main, ...w.islands]) {
        eq(i.statusText, "Sin dato de estado");
        eq(i.mark, "wait");
      }
      eq(w.activeAgentId, null);
      eq(cornerModel(s, null, NOW).activeText, null);
      eq(worldModel({ ...s, agents: [] }, NOW).main.statusText, "Sin dato de estado");
      eq(barOf([s], "q", NOW).active.length, 0, "not listed as working");
      ok(!/trabajando|En ejecución|Terminó/i.test(JSON.stringify([arrow, w, barOf([s], "q", NOW)])), "says a state");
    }
    // a stale or closed one has no arrow, as any other
    for (const o of [{ stale: "quiet" }, { status: "closed" }]) {
      eq(edgeModel(inputsOf([busy({ tool: tool("OpenCode"), ...o }), sv("me", NOW)]), "me").left.length, 0);
    }
  });

  check("tool-label", () => {
    for (const [o, label] of [[{ tool: tool("OpenCode", ["status"]) }, "OpenCode"], [{ tool: undefined }, "Herramienta sin identificar"]]) {
      const s = busy(o);
      eq(worldModel(s, NOW).main.name, label);
      eq(worldModel({ ...s, agents: [] }, NOW).main.name, label);
      ok(cornerModel(s, null, NOW).sessionText.startsWith(`${label} · `), "corner");
      eq(inputsOf([s])[0].toolLabel, label);
      eq(islandCard(s, "main", NOW).title, label);
      eq(islandCard(s, "main", NOW).usedModel, null);
      eq(islandCard(s, `role:${ROLES.tester.key}`, NOW).usedModel, "deepseek-chat", "any model, as it arrives");
      const paused = barOf([{ ...s, status: "waiting", wait: { reason: "finished", since: NOW } }], null, NOW).paused;
      eq(paused[0].meta, `${label} · en pausa recién`);
    }
  });

  check("tool-no-tokens", () => {
    const s = busy({ tool: tool("OpenCode", ["status"]) });
    eq(cornerModel(s, null, NOW).tokensText, null, "the corner leaves the line out");
    const w = worldModel(s, NOW);
    eq(w.main.tokensText, "sin dato de tokens");
    eq(w.islands[0].tokensText, "sin dato de tokens\ndeepseek-chat"); // AC35: the sign adds the model, on its own line
    eq(worldModel({ ...s, agents: [] }, NOW).main.tokensText, "sin dato de tokens");
  });

  // ---- an agent the core never read: nothing says «0 tokens» nor «recién» of it ----
  const unreadAgent = (id, o = {}) => agent(id, "tester", { countedTenths: 0, startedAt: NOW - 30 * MIN, lastActivityAt: NOW - 30 * MIN, tokens: { partial: true }, ...o });
  const read = (id, o = {}) => agent(id, "tester", { model: "claude-opus-5-5", ...o });
  const short = (calls, doneWorkedMs, countedTenths) => ({ ...rt("software-test-engineer", calls, doneWorkedMs, countedTenths), tokensPartial: true });
  const said = (i) => `${i.timeText} | ${i.tokensText}`;
  const sign = (agents, roleTotals) => said(sub(worldModel(session(agents, { roleTotals }), NOW), "tester"));

  check("unread-sign", () => {
    eq(sign([unreadAgent("t1")]), "sin leer | sin datos");
    eq(sign([unreadAgent("t1")], [short(1, 0, 0)]), "sin leer | sin datos");
    eq(sign([unreadAgent("t1"), unreadAgent("t2")], [short(5, 0, 0)]), "sin leer | sin datos");
    const main = agent("main", "main", { countedTenths: 0, tokens: { partial: true } });
    eq(said(worldModel(session([], { agents: [main] }), NOW).main), "sin leer | sin datos");
  });

  // AC3: its model comes from the end of its file, and it was not read all the same
  check("unread-model", () => {
    const known = unreadAgent("t1", { model: "claude-opus-5-5" });
    eq(sign([known]), "sin leer | sin datos\nopus-5-5");
    const [row] = islandCard(session([known]), `role:${ROLES.tester.key}`, NOW).agents;
    eq([row.head, row.model].join(" | "), "sin leer · Terminó | opus-5-5");
  });

  check("unread-not", () => {
    // just launched and at work
    const born = { countedTenths: 0, activity: "thinking", startedAt: NOW, lastActivityAt: NOW };
    eq(sign([agent("t1", "tester", born)]), "recién | 0 tokens");
    eq(sign([unreadAgent("t1", born)]), "recién | 0 tokens");
    // without the mark it is a read one with nothing to count
    ok(sign([agent("t1", "tester", { countedTenths: 0 })]).endsWith("| 0 tokens"), "without the mark");
    // a tool without tokens keeps saying that
    const mute = session([unreadAgent("t1")], { tool: { id: "x", label: "X", informs: ["status"] } });
    eq(sub(worldModel(mute, NOW), "tester").tokensText, "sin dato de tokens");
    ok(sub(worldModel(mute, NOW), "tester").timeText !== "sin leer");
  });

  // Codex marks `partial` until it has a total: a chat just opened, without turns, is not one that was not read, and it
  // has no count to say
  check("unread-codex-quiet", () => {
    for (const activity of ["waiting", "sleeping"]) {
      const o = { activity, countedTenths: 0, tokens: { partial: true }, startedAt: NOW - 5 * MIN, lastActivityAt: NOW - 5 * MIN };
      const s = session([], { tool: CODEX, agents: [agent("main", "main", o), agent("t1", "tester", o)] });
      const w = worldModel(s, NOW);
      eq(said(w.main), "5 m | sin dato de tokens", `Main ${activity}`);
      eq(said(sub(w, "tester")), "5 m | sin dato de tokens", `subagent ${activity}`);
      eq(islandCard(s, `role:${ROLES.tester.key}`, NOW).agents[0].head, `${hhmmOf(NOW - 5 * MIN)} · ${activity === "sleeping" ? "Inactivo" : "En espera"}`);
    }
  });

  // a finished one of Codex without a total was read: what is missing is its count, with a model or without it
  check("unread-codex-done", () => {
    const codex = (agents, roleTotals) => session(agents, { tool: CODEX, roleTotals });
    for (const model of [null, "gpt-6.1-sol"]) {
      const one = unreadAgent("t1", { model, lastActivityAt: NOW - 20 * MIN });
      const more = model ? `\n${model}` : "";
      for (const totals of [undefined, [short(1, 10 * MIN, 0)]]) {
        const s = codex([one], totals);
        eq(said(sub(worldModel(s, NOW), "tester")), `10 m | sin dato de tokens${more}`);
        const card = islandCard(s, `role:${ROLES.tester.key}`, NOW);
        eq(said(card), `10 m | sin dato de tokens${more}`);
        eq(card.agents[0].head, `${hhmmOf(NOW - 30 * MIN)} · Terminó`);
      }
    }
    // beside one that did tell its tokens, the sum falls short; and with some that left the list nothing says «sin leer»
    const told = read("t2", { countedTenths: 20_000, startedAt: NOW - 9 * MIN, lastActivityAt: NOW - 4 * MIN });
    eq(said(sub(worldModel(codex([unreadAgent("t1"), told]), NOW), "tester")), "5 m | al menos 2k tokens\nopus-5-5");
    ok(!JSON.stringify(worldModel(codex([unreadAgent("t1")], [short(3, 0, 0)]), NOW)).includes("sin leer"), "with some that left");
    const main = agent("main", "main", { countedTenths: 0, tokens: { partial: true }, startedAt: NOW - 9 * MIN, lastActivityAt: NOW - 4 * MIN });
    eq(said(worldModel(session([], { agents: [main], tool: CODEX }), NOW).main), "5 m | sin dato de tokens");
  });

  // OpenCode writes its count at the end of each step: one at work, or cut before that, has none, and it is no zero
  check("uncounted-open", () => {
    const OPENCODE = { id: "opencode", label: "OpenCode", informs: ["status", "subagents", "tokens", "model"] };
    const none = { countedTenths: 0, tokens: { partial: true }, startedAt: NOW - 5 * MIN, lastActivityAt: NOW - 5 * MIN };
    const card = (s, id) => said(islandCard(s, id, NOW));
    for (const activity of ["running", "thinking", "sleeping"]) {
      const s = session([], { tool: OPENCODE, agents: [agent("main", "main", { ...none, activity }), agent("t1", "tester", { ...none, activity })] });
      const want = "5 m | sin dato de tokens";
      eq(said(worldModel(s, NOW).main), want, `Main ${activity}`);
      eq(said(sub(worldModel(s, NOW), "tester")), want, `subagent ${activity}`);
      eq(card(s, "main"), want, `card of Main ${activity}`);
      eq(card(s, `role:${ROLES.tester.key}`), want, `card ${activity}`);
      // beside one that has a count, the sum of the group falls short
      const both = { ...s, agents: [...s.agents, agent("t2", "tester", { activity, countedTenths: 20_000, startedAt: NOW - 5 * MIN })] };
      eq(sub(worldModel(both, NOW), "tester").tokensText, "al menos 2k tokens", `group ${activity}`);
      // with tokens it is as always, whole or in part
      const told = (partial) => ({ activity, countedTenths: 20_000, tokens: { partial }, startedAt: NOW - 5 * MIN });
      for (const [partial, text] of [[false, "2k tokens"], [true, "al menos 2k tokens"]]) {
        const s = session([], { tool: OPENCODE, agents: [agent("main", "main", told(partial)), agent("t1", "tester", told(partial))] });
        eq(worldModel(s, NOW).main.tokensText, text, `Main ${activity}`);
        eq(sub(worldModel(s, NOW), "tester").tokensText, text, `subagent ${activity}`);
      }
    }
    // one of Claude that just began is not one that was not read, also partial: its line stays as it was
    for (const activity of ["thinking", "running", "waiting", "sleeping"]) {
      const born = { ...none, activity, startedAt: NOW, lastActivityAt: NOW };
      const s = session([], { agents: [agent("main", "main", born), agent("t1", "tester", born)] });
      eq(said(worldModel(s, NOW).main), "recién | 0 tokens", `Main of Claude ${activity}`);
      eq(said(sub(worldModel(s, NOW), "tester")), "recién | 0 tokens", `subagent of Claude ${activity}`);
      ok(!islandCard(s, `role:${ROLES.tester.key}`, NOW).agents[0].head.includes("sin leer"), activity);
    }
  });

  check("unread-some", () => {
    // one read and one not: the sums stay, said as short
    const both = [read("t1", { countedTenths: 120_000, startedAt: NOW - 20 * MIN, lastActivityAt: NOW - 3 * MIN }), unreadAgent("t2")];
    const want = "al menos 17 m | al menos 12k tokens\nopus-5-5";
    eq(sign(both), want);
    eq(sign(both, [short(2, 17 * MIN, 120_000)]), want);
    // the ones that left the list, with the role's total partial
    eq(sign([both[0]], [short(3, 17 * MIN, 120_000)]), want);
    eq(sign([both[0]], [rt("software-test-engineer", 3, 17 * MIN, 120_000)]), "17 m | 12k tokens\nopus-5-5", "all of them read");
    eq(sign([unreadAgent("t2")], [short(3, 17 * MIN, 120_000)]), "al menos 17 m | al menos 12k tokens", "only the ones that left were read");
    // a new one at work beside one never read: what it has is its own, and nothing of the other one
    const born = agent("t1", "tester", { countedTenths: 0, activity: "thinking", startedAt: NOW, lastActivityAt: NOW });
    eq(sign([born, unreadAgent("t2")], [short(2, 0, 0)]), "recién | sin datos");
  });

  // read in part: its tokens fall short, and from its start to its end there may be pauses: no time of work
  check("partial-agent", () => {
    const half = unreadAgent("t1", { countedTenths: 20_000, model: "claude-opus-5-5", startedAt: NOW - 300 * MIN, lastActivityAt: NOW - 10 * MIN });
    const want = `empezó ${hhmmOf(NOW - 300 * MIN)} | al menos 2k tokens\nopus-5-5`;
    eq(sign([half]), want);
    // the core adds up only the time that it read
    const known = "al menos 8 m | al menos 2k tokens\nopus-5-5";
    eq(sign([half], [short(1, 8 * MIN, 20_000)]), known);
    eq(sign([half], [short(1, 0, 20_000)]), want);
    const s = session([half], { roleTotals: [short(1, 8 * MIN, 20_000)] });
    eq(said(islandCard(s, `role:${ROLES.tester.key}`, NOW)), known);
    const main = agent("main", "main", { activity: "sleeping", countedTenths: 20_000, tokens: { partial: true }, startedAt: NOW - 300 * MIN });
    const idle = session([], { agents: [main] });
    // its start is the first line that was read, not the one of the session
    eq(said(worldModel(idle, NOW).main), "leído en parte | al menos 2k tokens");
    eq(said(islandCard(idle, "main", NOW)), said(worldModel(idle, NOW).main));
    // at work its time is followed as always, and its tokens still fall short
    const live = { ...half, activity: "running", startedAt: NOW - 3 * MIN, lastActivityAt: NOW };
    eq(sign([live], [short(1, 0, 20_000)]), "3 m | al menos 2k tokens\nopus-5-5");
    eq(said(worldModel(session([], { agents: [{ ...main, activity: "thinking" }] }), NOW).main), "5 h 0 m | al menos 2k tokens");
  });

  check("partial-role", () => {
    const half = unreadAgent("t2", { countedTenths: 20_000, model: "claude-opus-5-5", startedAt: NOW - 300 * MIN, lastActivityAt: NOW - 10 * MIN });
    const full = read("t1", { countedTenths: 100_000, startedAt: NOW - 30 * MIN, lastActivityAt: NOW - 13 * MIN });
    // the time of the role is that of the ones read whole, without the span of the other
    const want = "al menos 17 m | al menos 12k tokens\nopus-5-5";
    eq(sign([full, half]), want);
    // 17 of the whole one and 8 that were read of the other
    const total = "al menos 25 m | al menos 12k tokens\nopus-5-5";
    eq(sign([full, half], [short(2, 25 * MIN, 120_000)]), total);
    eq(sign([full, half], [short(6, 25 * MIN, 120_000)]), total, "with archived ones");
    // one read in part that waits is not in the total: its span may hold pauses
    eq(sign([full, { ...half, activity: "waiting" }], [short(2, 17 * MIN, 120_000)]), want);
    // only read in part, and more that left the list
    eq(sign([half], [short(4, 0, 20_000)]), `empezó ${hhmmOf(NOW - 300 * MIN)} | al menos 2k tokens\nopus-5-5`);
    // one at work beside it: what is at work counts as always
    const busy = read("t3", { activity: "running", countedTenths: 0, startedAt: NOW - 4 * MIN, lastActivityAt: NOW });
    eq(sign([busy, half], [short(2, 8 * MIN, 20_000)]), "al menos 12 m | al menos 2k tokens\nopus-5-5");
  });

  // «sin leer» only when nothing was read: with tokens, the time that was read goes with them
  check("unread-never-with-tokens", () => {
    const quick = read("t1", { countedTenths: 50_000, startedAt: NOW - 10 * MIN, lastActivityAt: NOW - 10 * MIN + 30_000 });
    eq(sign([quick, unreadAgent("t2")], [short(2, 30_000, 50_000)]), "recién | al menos 5k tokens\nopus-5-5");
    eq(sign([quick], [short(9, 30_000, 50_000)]), "recién | al menos 5k tokens\nopus-5-5");
    eq(sign([unreadAgent("t2")], [short(3, 0, 50_000)]), "recién | al menos 5k tokens");
    eq(sign([unreadAgent("t2")], [short(3, 5 * MIN, 0)]), "al menos 5 m | sin datos");
  });

  check("partial-corner", () => {
    const corner = (o) => cornerModel(session([], o), null, NOW).tokensText;
    eq(corner({ countedTenths: 1_220_000, tokensPartial: true }), "al menos 122k tokens");
    eq(corner({ countedTenths: 1_220_000 }), "122k tokens");
    eq(corner({ countedTenths: 0, tokensPartial: true }), "0 tokens", "one of Claude that just began");
    eq(corner({ countedTenths: 0, tokensPartial: true, tool: CODEX }), "sin dato de tokens", "a Codex chat without turns");
    eq(corner({ countedTenths: 0, tool: CODEX }), "0 tokens", "a whole zero");
    eq(corner({ countedTenths: 20_000, tokensPartial: true, tool: CODEX }), "al menos 2k tokens");
  });

  check("unread-card", () => {
    const s = session([read("t1", { startedAt: NOW - 20 * MIN }), unreadAgent("t2")], { roleTotals: [short(2, 10 * MIN, 10_000)] });
    const card = islandCard(s, `role:${ROLES.tester.key}`, NOW);
    eq(said(card), "al menos 10 m | al menos 1k tokens\nopus-5-5");
    eq(card.agents.map((a) => a.head).join(" / "), `${hhmmOf(NOW - 20 * MIN)} · Terminó / sin leer · Terminó`, "its start is not told either");
    eq(card.agents[1].model, "sin dato de modelo");
    const alone = islandCard(session([unreadAgent("t2")]), `role:${ROLES.tester.key}`, NOW);
    eq(said(alone), "sin leer | sin datos");
  });

  // ---- ADR 0040 (AC35-AC38): the model on the signs, and who launched each agent ----
  const foreign = (plugin, name, o = {}) => ({
    key: `${plugin}:${name}`, label: `${name[0].toUpperCase()}${name.slice(1)} (${plugin})`, color: "#abc",
    team: "general", room: "general-other", plugin, ...o,
  });
  const tester = (id, o = {}) => agent(id, "tester", o);
  const testerCard = (s, now = NOW) => islandCard(s, `role:${ROLES.tester.key}`, now);
  const testerSign = (s) => sub(worldModel(s, NOW), "tester").tokensText;

  check("t4-sign-model", () => {
    eq(testerSign(session([tester("t1", { model: "claude-sonnet-5-5-20261201" })])), "1k tokens\nsonnet-5-5");
    eq(testerSign(session([tester("t1", { model: "deepseek-chat" })])), "1k tokens\ndeepseek-chat");
    eq(testerSign(session([tester("t1")])), "1k tokens", "without data the sign is the one of before");
    eq(testerSign(session([tester("t1", { model: "<synthetic>" })])), "1k tokens");
    // the same model with and without date is one; two different ones are counted; an unknown one does not count
    const two = (a, b) => testerSign(session([tester("t1", { model: a }), tester("t2", { model: b })]));
    eq(two("claude-sonnet-5-5", "claude-sonnet-5-5-20261201"), "2k tokens\nsonnet-5-5");
    eq(two("claude-sonnet-5-5", "claude-haiku-4-5"), "2k tokens\n2 modelos");
    eq(two("claude-sonnet-5-5", null), "2k tokens\nsonnet-5-5");
    // the central sign: tool, Main's model and the age; the title stays the session's
    const s = session([]);
    eq(worldModel(s, NOW).elapsedText, "Claude\n1 h 0 m");
    s.agents[0].model = "claude-opus-5-5-20261201";
    eq(worldModel(s, NOW).elapsedText, "Claude · opus-5-5\n1 h 0 m");
    eq(worldModel({ ...s, tool: CODEX }, NOW).elapsedText, "Codex · opus-5-5\n1 h 0 m");
    eq(worldModel({ ...s, tool: undefined, agents: [] }, NOW).elapsedText, "Herramienta sin identificar\n1 h 0 m");
    eq(worldModel(s, NOW).title, "Sesion");
  });

  check("t4-differs", () => {
    const rows = [
      // asked, used, modelDiffers, sign, model on the card line, warning
      ["sonnet", "claude-sonnet-5-5", undefined, "sonnet-5-5", "sonnet-5-5", false],
      [undefined, "claude-sonnet-5-5", undefined, "sonnet-5-5", "sonnet-5-5", false],
      [undefined, null, undefined, null, "sin dato de modelo", false],
      ["haiku", null, undefined, null, "sin dato de modelo (pidió haiku)", false],
      ["claude-opus-5-5", "claude-opus-5-5-20261201", undefined, "opus-5-5", "opus-5-5", false],
      ["opus", "claude-sonnet-5-5", true, "sonnet-5-5 ≠ pedido", "Pidió opus, usó sonnet-5-5", true],
      ["gpt-6.1-sol", "gpt-6.2-sol", true, "gpt-6.2-sol ≠ pedido", "Pidió gpt-6.1-sol, usó gpt-6.2-sol", true],
    ];
    for (const [askedModel, model, modelDiffers, sign, line, warn] of rows) {
      const s = session([tester("t1", { askedModel, model, modelDiffers })]);
      eq(testerSign(s), sign === null ? "1k tokens" : `1k tokens\n${sign}`, `sign ${askedModel}/${model}`);
      const [row] = testerCard(s).agents;
      eq(row.model, line, `card ${askedModel}/${model}`);
      eq(row.warnModel, warn, `warn ${askedModel}/${model}`);
    }
    // one agent that differs marks the sign of the whole island, and only its row warns
    const mixed = session([
      tester("t1", { model: "claude-haiku-4-5", startedAt: NOW - 30 * MIN }),
      tester("t2", { askedModel: "opus", model: "claude-sonnet-5-5", modelDiffers: true }),
    ]);
    eq(testerSign(mixed), "2k tokens\n2 modelos ≠ pedido");
    eq(testerCard(mixed).agents.map((a) => a.warnModel).join(), "true,false");
  });

  check("t4-card-agents", () => {
    const s = session([
      tester("a", { startedAt: NOW - 30 * MIN, model: "claude-haiku-4-5" }),
      tester("b", { startedAt: NOW - 10 * MIN, activity: "running", activitySince: NOW - MIN }),
      tester("c", { startedAt: NOW - 20 * MIN, parentId: "c1" }),
      agent("c1", "coder", { startedAt: NOW - 40 * MIN }),
    ]);
    const c = testerCard(s);
    eq(c.agents.length, 3);
    eq(c.moreAgents, 0);
    eq(c.agents[0].head, `${hhmmOf(NOW - 10 * MIN)} · En ejecución`, "newest first");
    eq(c.agents[0].mark, "work");
    eq(c.agents.map((a) => a.model).join("|"), "sin dato de modelo|sin dato de modelo|haiku-4-5");
    // the tool of the session, whatever it is; without `status` no state is claimed
    const other = testerCard({ ...s, tool: { id: "opencode", label: "OpenCode", informs: [] } });
    ok(other.agentsNote.startsWith("OpenCode · "), other.agentsNote);
    ok(other.agents.every((a) => a.head.endsWith(" · Sin dato de estado") && a.mark === "wait"), "no state");
    // all of them, and how many are missing: the ones that already left the snapshot
    const many = session(Array.from({ length: 11 }, (_, i) => tester(`t${i}`, { startedAt: NOW - (20 - i) * MIN })));
    eq(testerCard(many).agents.length, 11);
    eq(testerCard(many).moreAgents, 0);
    eq(testerCard(many).agents[0].head.slice(0, 5), hhmmOf(NOW - 10 * MIN), "the newest is first");
    eq(testerCard(session([tester("t1")], { roleTotals: [rt("software-test-engineer", 12, 0, 0)] })).moreAgents, 11);
    eq(testerCard(session([tester("t1")], { roleTotals: [rt("software-test-engineer", 12, 0, 0)] })).title, "Test engineer");
    // Main has no list
    eq(islandCard(s, "main", NOW).agents.length, 0);
    eq(islandCard(s, "main", NOW).agentsNote, "");
    // no id reaches the card
    ok(!/"(c1|t0|role:)/.test(JSON.stringify(c.agents)), "an id in the rows");
  });

  // who launched: said once above the list when most of the listed ones share it; the exceptions say their own
  const coder = agent("c1", "coder", { startedAt: NOW - 90 * MIN });
  /** Testers, newest first, each launched by `main`, `c1`, an id that is gone (`x`) or nobody known (`?`). */
  const launched = (by, o = {}) => testerCard(session([coder, ...by.map((p, i) =>
    tester(`t${i}`, { startedAt: NOW - (i + 1) * MIN, ...(p === "?" ? { parentKnown: false } : { parentId: p }) }))], o));
  const who = (c) => [c.agentsNote, ...c.agents.map((a) => (a.launcher === null ? "-" : `${a.launcher}${a.warnLauncher ? "!" : ""}`))].join("|");
  const UNKNOWN = "No sé quién lo lanzó!";
  const GONE = "Lo lanzó un agente que ya no está!";

  // ---- stage 2: the persons of a role, its time by rounds, and what goes from one to another ----
  check("e2-no-count", () => {
    for (const n of [1, 2, 44]) {
      const s = session(Array.from({ length: n }, (_, i) => tester(`t${i}`, { startedAt: NOW - (i + 1) * MIN })));
      const i = sub(worldModel(s, NOW), "tester"), c = testerCard(s);
      eq([i.name, c.title].join("|"), "Test engineer|Test engineer", `${n} agents`);
      eq([i.people.length, c.agents.length, c.moreAgents].join(), `${n},${n},0`);
      eq(c.statusText, n === 1 ? "Terminó" : `${n} agentes: ${n} terminaron`);
    }
  });

  check("e2-card-order", () => {
    const at = (id, activity, min) => tester(id, { activity, activitySince: NOW, startedAt: NOW - min * MIN });
    const s = session([at("d1", "done", 50), at("w1", "running", 40), at("q1", "waiting", 30), at("d2", "done", 10), at("w2", "thinking", 20), at("q2", "sleeping", 45)]);
    const c = testerCard(s);
    eq(c.agents.map((a) => a.id).join(), "w2,w1,q1,q2,d2,d1", "at work, waiting, finished; each newest first");
    eq(c.statusText, "6 agentes: 2 trabajan, 1 en espera, 1 inactivo, 2 terminaron");
    eq(testerCard(session([at("w", "running", 5), at("d", "done", 9)])).statusText, "2 agentes: 1 trabaja, 1 terminó");
    // the ones that left the list had finished
    eq(testerCard({ ...s, roleTotals: [rt("software-test-engineer", 9, 0, 0)] }).statusText, "9 agentes: 2 trabajan, 1 en espera, 1 inactivo, 5 terminaron");
    // the summary says of each one what its row says: an idle one waits for nothing
    const count = (...activities) => testerCard(session(activities.map((a, i) => at(`s${i}`, a, i + 1)))).statusText;
    eq(count("sleeping", "done"), "2 agentes: 1 inactivo, 1 terminó");
    eq(count("sleeping", "sleeping"), "2 agentes: 2 inactivos");
    eq(count("waiting", "waiting"), "2 agentes: 2 en espera");
    eq(count("error", "sleeping", "running"), "3 agentes: 1 trabaja, 1 con error, 1 inactivo");
    eq(testerCard({ ...s, tool: { id: "x", label: "X", informs: [] } }).statusText, "6 agentes: sin dato de estado");
  });

  // the sign and the card count the same: the sign says it to a screen reader, and only its word for who waits is another
  await checkSigns();

  // AC7: 10 minutes, 3 hours without work, and 5 minutes of the second round
  check("e2-round-time", () => {
    const again = { startedAt: NOW - 195 * MIN, roundStartedAt: NOW - 5 * MIN, activity: "thinking", activitySince: NOW, lastActivityAt: NOW };
    const total = [rt("software-test-engineer", 1, 10 * MIN, 10_000)];
    const s = session([tester("t1", again)], { roleTotals: total });
    eq(sub(worldModel(s, NOW), "tester").timeText, "15 m");
    eq(testerCard(s).timeText, "15 m");
    eq(cornerModel(s, null, NOW).activeText, "Test engineer 5 m");
    // read in part and waiting, its round in course is not told; what the core added up is
    const half = tester("t1", { ...again, activity: "waiting", countedTenths: 10_000, tokens: { partial: true } });
    eq(sign([half], [short(1, 10 * MIN, 10_000)]), "al menos 10 m | al menos 1k tokens");
    // read in part and at work again: some of its rounds may be missing, so its time falls short as when it finishes
    const back = { ...half, activity: "thinking", roundStartedAt: NOW - 3 * MIN };
    const want = "al menos 3 m | al menos 1k tokens";
    eq(sign([back], [short(1, 0, 10_000)]), want);
    eq(said(islandCard(session([back], { roleTotals: [short(1, 0, 10_000)] }), `role:${ROLES.tester.key}`, NOW)), want, "the card");
    eq(sign([{ ...back, activity: "done" }], [short(1, 3 * MIN, 10_000)]), want, "the same once it finished");
    eq(sign([read("t2", { ...again, countedTenths: 10_000 })], [rt("software-test-engineer", 1, 10 * MIN, 10_000)]), "15 m | 1k tokens\nopus-5-5", "one read whole");
  });

  // AC20: a message and a deduced relay go from person to person, also inside of one island
  check("e2-relay-persons", () => {
    const s = session([agent("c1", "coder"), agent("c2", "coder"), tester("t1")]);
    const ev = (kind, fromAgentId, toAgentId) => islandRelay(s, { kind, fromAgentId, toAgentId, atMs: 1 });
    const ends = (r) => r && [r.kind, r.fromAgentId, r.fromPersonId, r.toAgentId, r.toPersonId].join("|");
    const eng = "role:software-engineer", test = "role:software-test-engineer";
    eq(ends(ev("message", "main", "c2")), `message|main|main|${eng}|c2`);
    eq(ends(ev("relay", "t1", "c1")), `relay|${test}|t1|${eng}|c1`);
    eq(ends(ev("relay", "c1", "c2")), `relay|${eng}|c1|${eng}|c2`, "two of one island");
    eq(ev("message", "c1", "c1"), null, "nobody writes to itself");
    ok(!("fromPersonId" in ev("message", "gone", "c1")), "one that is not there is no person");
    ok(!("toPersonId" in ev("spawn", "main", "c1")), "a launch is between islands");
    eq(ev("spawn", "c1", "c2"), null);
  });

  // AC21: a tool without messages says so on the card
  check("e2-messages-informed", () => {
    eq(testerCard(session([tester("t1")])).messagesInformed, true);
    eq(testerCard(session([tester("t1")], { tool: CODEX })).messagesInformed, CODEX.informs.includes("story"));
    eq(testerCard(session([tester("t1")], { tool: { id: "x", label: "X", informs: ["status"] } })).messagesInformed, false);
  });

  // ---- stage 3: what the island and the card say of a session of OpenCode (docs/plan/etapa-3-ia-en-islas.md) ----
  // The sessions are the ones of the chain. A check on another tool only changes `tool`, which is what it is about.
  const oc = (name, step) => {
    const { s, at } = chain(vm.Store, name, step);
    return { s, w: worldModel(s, at), corner: cornerModel(s, null, at), card: (id, o) => islandCard({ ...s, ...o }, id === "main" ? id : `role:${id}`, at) };
  };
  const GENERAL = "general-purpose";
  const rowsOf = (c) => c.agents.map((a) => a.model).join(" | ");

  // AC7 and AC13
  check("e3-served", () => {
    const read = (step, o) => {
      const c = oc("servers", step).card(GENERAL, o);
      return `${c.usedModel} · ${c.served} | ${rowsOf(c)}`;
    };
    eq(read(0), "qwen3:8b · lo sirve ollama | qwen3:8b");
    eq(read(1), "2 modelos · los sirve ollama | gemma4:31b | qwen3:8b", "one server for both");
    eq(read(2), "2 modelos · null | deepseek/deepseek-v3 · lo sirve openrouter | qwen3:8b · lo sirve ollama", "each one its own");
    eq(read(3), "qwen3:8b · null | qwen3:8b · lo sirve lmstudio | qwen3:8b · lo sirve ollama", "the same model");
    // of one of them it is not known: it is not said of both
    eq(read(4), "qwen3:8b · null | qwen3:8b | qwen3:8b · lo sirve ollama");
    // one without a model serves nothing, though its server came
    eq(read(5), "qwen3:8b · lo sirve ollama | sin dato de modelo | qwen3:8b");
    eq(read(6), "qwen3:8b · null | sin dato de modelo | qwen3:8b", "without a server");
    eq(read(7), "null · null | sin dato de modelo | sin dato de modelo");
    ok(oc("servers", 7).s.agents.every((a) => !a.model && a.modelVia === "ollama"), "their servers did come");
    const main = (step, o) => { const c = oc("servers", step).card("main", o); return `${c.usedModel} · ${c.served}`; };
    eq(main(0), "qwen3:8b · lo sirve ollama");
    eq(main(2), "qwen3:8b · null", "Main without a server");
    eq(main(3), "null · null", "Main without a model");
    // the list decides, whoever it is: some send the data and do not say that they inform it
    const silent = oc("serverNotInformed");
    ok(silent.s.agents.every((a) => a.id === "main" || a.modelVia) && !silent.s.tool.informs.includes("modelVia"));
    eq(`${silent.card(GENERAL).served} | ${rowsOf(silent.card(GENERAL))}`, "null | deepseek/deepseek-v3 | qwen3:8b");
    for (const tool of [CODEX, { id: "opencode", label: "OpenCode", informs: ["status", "subagents", "model"] }]) {
      eq(main(0, { tool }), "qwen3:8b · null", tool.label);
      eq(read(2, { tool }), "2 modelos · null | deepseek/deepseek-v3 | qwen3:8b", tool.label);
    }
    eq(main(0, { tool: { ...CODEX, informs: [...CODEX.informs, "modelVia"] } }), "qwen3:8b · lo sirve ollama");
    // the sign has no room for it
    const { w, corner } = oc("servers", 2);
    ok(!/sirve|ollama|openrouter/.test(JSON.stringify([w, corner])), "a sign says it");
  });

  // question 2 of the plan
  check("e3-waits-informed", () => {
    const { s, card } = oc("servers", 0);
    const both = (tool) => ["main", GENERAL].map((id) => card(id, { tool }).waitsInformed).join();
    eq(both(s.tool), "false,false");
    eq(both(CODEX), "false,false");
    eq(both(CLAUDE), "true,true");
    eq(both({ ...s.tool, informs: [...s.tool.informs, "waits"] }), "true,true", "the list decides, not the name");
    eq(both({ ...CLAUDE, informs: ["status"] }), "false,false");
    eq(both(undefined), "true,true", "of a session without a tool nothing is said");
  });

  // AC8
  check("e3-context", () => {
    for (let step = 1; step <= 6; step++) eq(JSON.stringify(oc("journey", step).corner.context), JSON.stringify({ text: "Contexto 84k", level: null, fill: 0 }), `step ${step}`);
    eq(oc("journey", 0).corner.context, null, "Main without a count");
    const { s, corner } = oc("withoutParent", 0);
    ok(s.agents[1].tokens.context > 0);
    eq(corner.context, null, "the one of a subagent is not of the talk");
  });

  // «Estado × lo que se lee en pantalla»: AC10 to AC15. The card, as it is drawn, is in `test-place.mjs`
  check("e3-states", () => {
    const { w, card } = oc("states");
    const sees = (key) => {
      const i = w.islands.find((x) => x.agentId === `role:${key}`);
      return [i.name, i.mark, i.statusText, i.tokensText.replace("\n", " · "), card(key).statusText].join(" | ");
    };
    eq(sees("trabaja"), "Trabaja | work | En ejecución | 3k tokens · qwen3:8b | En ejecución");
    eq(sees("termino"), "Termino | done | Terminó | 3k tokens · qwen3:8b | Terminó");
    eq(sees("cortado"), "Cortado | wait | Inactivo | 3k tokens · qwen3:8b | Inactivo");
    eq(sees("termino-en-parte"), "Termino En Parte | done | Terminó | al menos 3k tokens · qwen3:8b | Terminó");
    for (const [key, status] of [["trabaja", "En ejecución"], ["fallo", "Inactivo"], ["termino", "Terminó"]]) {
      ok(sees(`${key}-sin-cuenta`).endsWith(`| ${status} | sin dato de tokens · qwen3:8b | ${status}`), key);
    }
    eq(sees("trabaja-sin-modelo"), "Trabaja Sin Modelo | work | En ejecución | 3k tokens | En ejecución");
    // one that was cut beside one that finished: it is counted as inactive, not as waiting
    eq(card(GENERAL).statusText, "2 agentes: 1 inactivo, 1 terminó");
    // Main alone: at work, just ended, and a while later
    const alone = [0, 1, 2].map((step) => oc("alone", step));
    eq(alone.map((x) => x.w.main.statusText).join(), "En ejecución,En espera,Inactivo");
    for (const x of alone) eq(x.w.islands.length + x.card("main").agents.length, 0);
    // AC9: ours, theirs, and the one that Codex does not say whose it is
    const { s, w: whole } = oc("journey");
    eq(whole.islands.map((i) => i.name).sort().join(), "Explore,General,Revisor");
    const theirs = { ...s, agents: s.agents.map((a) => (a.role.key === GENERAL ? { ...a, role: { ...a.role, key: "general", label: "General (rol externo)" } } : a)) };
    ok(worldModel(theirs, NOW).islands.some((i) => i.name === "General (rol externo)"));
  });

  check("e3-nobody-there", () => {
    const { w, card, corner } = oc("withoutParent");
    eq([w.main.mark, w.main.statusText, w.main.tokensText].join(" | "), "wait | Inactivo | sin dato de tokens");
    for (const key of [GENERAL, "explore"]) eq(card(key).agents[0].launcher, "No sé quién lo lanzó", key);
    eq(card("main").usedModel, null);
    eq(corner.context, null);
  });

  check("e3-lost", () => {
    const before = oc("underWay", 1);
    const { w, card, corner } = oc("underWay", 2);
    for (const i of [w.main, ...w.islands]) eq([i.mark, i.statusText].join(), "wait,Sin dato de estado", i.name);
    eq(w.islands.length, 3);
    eq(w.islands.map((i) => i.tokensText).join(), before.w.islands.map((i) => i.tokensText).join(), "what was read stays");
    eq(w.islands.find((i) => i.name === "Explore").tokensText, "4k tokens\nqwen3:8b");
    for (const key of ["explore", GENERAL, "plan"]) {
      const c = card(key);
      eq([c.agents[0].head.split(" · ")[1], c.usedModel, c.served].join(), "Sin dato de estado,qwen3:8b,lo sirve ollama", key);
    }
    eq(corner.context.text, "Contexto 20k");
    eq(oc("underWay", 3).w.main.statusText, "En ejecución", "it can be read again");
  });

  // AC18: a tool that does not inform its state
  check("e3-only-tokens-and-model", () => {
    const { w, card } = oc("tokensAndModel");
    const c = card("main");
    eq([c.title, c.statusText, c.tokensText, c.usedModel, c.served, c.waitsInformed].join(" | "), "Inventada | Sin dato de estado | 3k tokens | qwen3:8b |  | false");
    eq(w.islands.length, 0);
  });

  check("t4-launcher-majority", () => {
    eq(who(launched(["main", "main", "main"])), "Claude · Los lanzó Main|-|-|-");
    eq(who(launched(["main", "c1", "main"])), "Claude · Los lanzó Main, salvo donde se aclara|-|Lo lanzó Engineer|-");
    eq(who(launched(["c1", "c1", "main"])), "Claude · Los lanzó Engineer, salvo donde se aclara|-|-|Lo lanzó Main");
    eq(who(launched(["main", "?", "main", "x", "main"])), `Claude · Los lanzó Main, salvo donde se aclara|-|${UNKNOWN}|-|${GONE}|-`);
  });

  check("t4-launcher-tie", () => {
    eq(who(launched(["main", "c1"])), "Claude|Lo lanzó Main|Lo lanzó Engineer");
    eq(who(launched(["main", "main", "c1", "c1"])), "Claude|Lo lanzó Main|Lo lanzó Main|Lo lanzó Engineer|Lo lanzó Engineer");
    // half is not most
    eq(who(launched(["main", "main", "?", "x"])), `Claude|Lo lanzó Main|Lo lanzó Main|${UNKNOWN}|${GONE}`);
    // most of them unknown or gone: there is nobody to name above
    eq(who(launched(["?", "?", "main"])), `Claude|${UNKNOWN}|${UNKNOWN}|Lo lanzó Main`);
    eq(who(launched(["x", "x"])), `Claude|${GONE}|${GONE}`);
  });

  check("t4-launcher-one", () => {
    eq(who(launched(["main"])), "Claude · Lo lanzó Main|-");
    eq(who(launched(["c1"])), "Claude · Lo lanzó Engineer|-");
    eq(who(launched(["?"])), `Claude|${UNKNOWN}`);
    eq(who(launched(["x"])), `Claude|${GONE}`);
  });

  check("t4-launcher-unknown", () => {
    const one = (o, ...more) => who(testerCard(session([tester("t1", o), ...more])));
    eq(one({ parentKnown: false }), `Claude|${UNKNOWN}`);
    eq(one({ parentKnown: false, parentId: "c1" }, coder), `Claude|${UNKNOWN}`, "parentKnown wins");
    eq(one({ parentId: null }), `Claude|${UNKNOWN}`);
    eq(one({ parentId: "t1" }), `Claude|${UNKNOWN}`, "its own parent");
    // bad data with a loop: it ends, and nothing in it is trusted, above the list or on a line
    const loop = [tester("t1", { parentId: "c1" }), agent("c1", "coder", { parentId: "a1" }), agent("a1", "arch", { parentId: "t1" })];
    for (const id of ["role:software-test-engineer", "role:software-engineer", "role:software-architect"]) {
      eq(who(islandCard(session(loop), id, NOW)), `Claude|${UNKNOWN}`, id);
    }
    // hanging from a loop is not being in it: its own link stands
    eq(who(testerCard(session([tester("t9", { parentId: "c1" }), agent("c1", "coder", { parentId: "a1" }), agent("a1", "arch", { parentId: "c1" })]))),
      "Claude · Lo lanzó Engineer|-");
    ok(worldModel(session(loop), NOW).islands.some((i) => i.parentId === "main"), "the scene gets a tree");
  });

  check("t4-launcher-more", () => {
    // the note above speaks only for the lines shown
    const nine = (p) => Array.from({ length: 11 }, () => p);
    const left = { roleTotals: [rt("software-test-engineer", 20, 0, 0)] };
    eq(launched(nine("main")).agentsNote, "Claude · Los lanzó Main", "all of them are shown");
    eq(launched(nine("main"), left).agentsNote, "Claude · A estos los lanzó Main");
    eq(launched(["c1", ...nine("main")], left).agentsNote, "Claude · A estos los lanzó Main, salvo donde se aclara");
    eq(launched(["main"], { roleTotals: [rt("software-test-engineer", 5, 0, 0)] }).agentsNote, "Claude · A este lo lanzó Main");
    // the majority is of all of them, not of the newest ones
    eq(launched([...Array(8).fill("main"), ...Array(9).fill("c1")]).agentsNote, "Claude · Los lanzó Engineer, salvo donde se aclara");
  });

  async function checkSigns() {
    const outSigns = join(dir, "voxel-signs.mjs");
    await esbuild.build({ entryPoints: [join(root, "ui/src/scene/voxel-signs.ts")], bundle: true, format: "esm", platform: "node", outfile: outSigns, logLevel: "silent", nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false" } });
    const { createSigns, figureOf } = await import(pathToFileURL(outSigns).href);
    /** As little of an element as a sign needs to be written. */
    const element = () => {
      const attributes = new Map();
      return { dataset: {}, style: {}, textContent: "", children: [], append(...x) { this.children.push(...x); }, replaceChildren(...x) { this.children = x; }, setAttribute: (k, v) => attributes.set(k, v), getAttribute: (k) => attributes.get(k) ?? null };
    };
    /** A board with the sign of the testers; `write` gives it a session, as `showLabel` of the scene does. */
    const board = () => {
      const overlay = element(), signs = createSigns(overlay);
      return (s, meta) => {
        const i = sub(worldModel(s, NOW), "tester");
        const changed = signs.show("x", { title: i.name, meta: meta ?? `${i.timeText} · ${i.tokensText}`, mark: i.mark, statusText: i.statusText, main: false, people: i.people.map(figureOf), without: 0 });
        const root = overlay.children[0];
        return { changed, aria: root.getAttribute("aria-label"), drawn: root.children[1].children[2].children.map((x) => x.dataset.state) };
      };
    };
    const team = (activities, o) => session(activities.map((activity, i) => tester(`t${i}`, { activity, startedAt: NOW - (i + 1) * MIN, activitySince: NOW })), o);
    const words = (text) => text.replace(/esperan? respuesta/, "en espera").match(/\d+ agentes: [^·]*?(?=, (?:recién|\d+ m\b|al menos)|$)/)?.[0].split(": ")[1].split(", ").sort().join() ?? null;
    globalThis.document = { createElement: element };
    try {
      check("e2-sign-as-card", () => {
        const all = ["sleeping", "error", "waiting", "running", "done"];
        const cases = [["error", "done"], ["sleeping", "done"], ["waiting", "done"], ["error", "error"], ["sleeping", "sleeping"], ["waiting", "waiting"], ["error", "sleeping", "waiting"], all, [...all, ...all]];
        for (const activities of cases) {
          const s = team(activities), { aria } = board()(s), said = testerCard(s).statusText;
          ok(words(aria) !== null && words(aria) === words(said), `${activities}: the sign «${aria}», the card «${said}»`);
        }
        ok(board()(team(["error", "done"])).aria.includes("2 agentes: 1 con error, 1 terminó"), "one with an error");
        // drawn as an idle one
        eq(board()(team(["error", "sleeping", "done"])).drawn.sort().join(), "done,idle,idle");
        // nobody knows what they do: neither says that they are idle
        const unknown = team(["sleeping", "error", "waiting"], { tool: { id: "x", label: "X", informs: [] } }), { aria } = board()(unknown);
        eq(testerCard(unknown).statusText, "3 agentes: sin dato de estado");
        ok(aria.includes("Sin dato de estado") && !/agentes:|inactiv|error|espera/.test(aria), aria);
      });
      check("e2-sign-status-alone", () => {
        // the same time, tokens and drawing, and another status: it is written at once and not at the next minute
        const write = board();
        ok(write(team(["error"]), "1 m").aria.includes("Con error"), "the first");
        const next = write(team(["sleeping"]), "1 m");
        ok(next.changed && next.aria.includes("Inactivo") && !next.aria.includes("Con error"), next.aria);
        eq(write(team(["sleeping"]), "1 m").changed, false, "nothing changed");
        const none = write(team(["sleeping"], { tool: { id: "x", label: "X", informs: [] } }), "1 m");
        ok(none.changed && none.aria.includes("Sin dato de estado"), none.aria);
      });
    } finally { delete globalThis.document; }
  }

  const outRecipes = join(dir, "voxel-recipes.mjs");
  await esbuild.build({ entryPoints: [join(root, "ui/src/scene/voxel-recipes.ts")], bundle: true, format: "esm", platform: "node", outfile: outRecipes, logLevel: "silent" });
  const { recipeId } = await import(pathToFileURL(outRecipes).href);

  check("t4-differs-listed", () => {
    // the only one that differs is the oldest of 9 or more: the sign warns, so the card has to say of whom
    for (const n of [8, 9, 12]) {
      const s = session(Array.from({ length: n }, (_, i) => tester(`t${i}`, {
        startedAt: NOW - (i + 1) * MIN, model: "claude-sonnet-5-5", ...(i === n - 1 ? { askedModel: "opus", modelDiffers: true } : {}),
      })));
      ok(worldModel(s, NOW).islands[0].tokensText.endsWith("≠ pedido"), `sign with ${n}`);
      const card = testerCard(s);
      eq(card.agents.length, n);
      eq(card.agents.map((a) => a.model).join("|"), [...Array(n - 1).fill("sonnet-5-5"), "Pidió opus, usó sonnet-5-5"].join("|"), `card with ${n}`);
      eq(card.moreAgents, 0);
    }
    // two names that read the same are no warning anywhere
    const same = session([tester("a", { model: "claude-sonnet-5-5", askedModel: "sonnet-5-5", modelDiffers: true })]);
    ok(!JSON.stringify([worldModel(same, NOW), testerCard(same)]).includes("≠"), "sign");
    eq(testerCard(same).agents[0].warnModel, false);
  });

  check("t4-foreign", () => {
    const at = (id, role, o = {}) => ({ ...agent(id, "tester", o), role });
    // the plugin's name never picks the island's shape, and two plugins keep two islands
    for (const plugin of ["qa-tools", "docs-kit", "security-pack", "coder-hub"]) {
      const w = worldModel(session([at("h1", foreign(plugin, "helper"))]), NOW);
      eq(w.islands[0].roleKey, "helper", plugin);
      eq(recipeId(w.islands[0].roleKey, false), "refugio", plugin);
      eq(w.islands[0].agentId, `role:${plugin}:helper`, "identity");
      eq(w.islands[0].name, `Helper (${plugin})`);
    }
    const w = worldModel(session([at("a", foreign("uno", "tester")), at("b", foreign("dos", "tester")), tester("c")]), NOW);
    eq(w.islands.map((i) => i.agentId).sort().join(), "role:dos:tester,role:software-test-engineer,role:uno:tester");
    eq(w.islands.filter((i) => i.roleKey === "tester").length, 2);
    // the card asks for the definition by the bare name and its plugin, also for a nested one
    const s = session([
      at("a", foreign("otro-plugin", "tester")),
      at("n", foreign("otro", "x", { key: "otro:revision:tester" })),
      at("d", foreign("otro-plugin", "software-devops")),
    ]);
    const card = (key) => islandCard(s, `role:${key}`, NOW);
    eq([card("otro-plugin:tester").plugin, card("otro-plugin:tester").agentName].join(" "), "otro-plugin tester");
    eq([card("otro:revision:tester").plugin, card("otro:revision:tester").agentName].join(" "), "otro tester");
    eq(card("otro-plugin:software-devops").retired, null, "another plugin's agent is never retired");
    eq(card("otro-plugin:tester").kind, "plugin");
  });

  check("t4-chat-foreign", () => {
    const { roleKeyLabel, chatLine } = vm;
    eq(roleKeyLabel("otro-plugin:tester"), "Tester (otro-plugin)");
    eq(roleKeyLabel("otro:revision:software-tester"), "Software Tester (otro)");
    eq(roleKeyLabel("gaisser-agents:software-test-engineer"), "Test engineer");
    eq(roleKeyLabel("dev-team:tester"), "Test engineer");
    eq(roleKeyLabel("software-test-engineer"), "Test engineer");
    const ev = { sessionId: "s1", seq: 1, atMs: NOW, kind: "delegated", fromAgentId: "main", toAgentId: null, toRole: "otro-plugin:tester" };
    const text = chatLine(ev, session([])).text;
    ok(text.includes("Tester (otro-plugin)"), text);
    // the core's own labels (roles.rs at 3353046): a key never reaches the screen raw
    eq(roleKeyLabel("main/externo"), "Main (rol externo)");
    eq(roleKeyLabel("claude"), "Claude (agente)");
    eq(roleKeyLabel("explorer"), "Explorer");
    eq(roleKeyLabel("otro:claude"), "Claude (otro)");
    ok(chatLine({ ...ev, toRole: "main/externo" }, session([])).text.includes("Main (rol externo)"), "main/externo");
    // an earlier agent of the role already carries the core's label
    const role = { key: "Tester", label: "Tester (rol externo)", color: "#abc", team: "general", room: "general-other", plugin: null };
    const known = session([{ ...tester("old", { startedAt: NOW - 30 * MIN }), role }]);
    const line = chatLine({ ...ev, toRole: "Tester" }, known).text;
    ok(line.includes("Tester (rol externo)"), line);
  });

  check("t4-core-labels", () => {
    // sign and card with the labels and keys the core sends; a long one keeps «(rol externo)» whole
    const ext = (key, label) => ({ key, label, color: "#abc", team: "general", room: "general-other", plugin: null });
    const roles = [ext("main/externo", "Main (rol externo)"), ext("claude", "Claude (agente)"), ext("explorer", "Explorer"),
      ext("Tester", "Tester (rol externo)")];
    const s = session(roles.map((role, i) => ({ ...tester(`e${i}`), role })));
    const w = worldModel(s, NOW);
    eq(w.islands.map((i) => i.name).sort().join("|"), "Claude (agente)|Explorer|Main (rol externo)|Tester (rol externo)");
    eq(islandCard(s, "role:main/externo", NOW).title, "Main (rol externo)");
    ok(w.main.agentId === "main" && w.islands.every((i) => i.agentId !== "main"), "Main keeps its island");
    const long = worldModel(session([{ ...tester("l"), role: ext("x", `${"Revisor ".repeat(8)}(rol externo)`) }]), NOW).islands[0].name;
    ok(long.length <= 40 && long.endsWith(" (rol externo)"), long);
  });

  /** A role that names nobody, as the core sends it. */
  const nobody = (key = "subagent", label = "Subagent") => ({ key, label, color: "#abc", team: "general", room: "general-other", plugin: null });
  const untyped = (id, description, o = {}) => ({ ...agent(id, "tester", { description, ...o }), role: nobody() });
  const only = (s) => worldModel(s, NOW).islands[0];
  const cardOf = (s, key = "subagent") => islandCard(s, `role:${key}`, NOW);

  check("t4-title-unnamed", () => {
    const { chatLine, waitDialog } = vm;
    for (const [key, label] of [["subagent", "Subagent"], ["general-purpose", "General"], ["claude", "Claude (agente)"], ["default", "Default"], ["worker", "Worker"]]) {
      const role = nobody(key, label);
      const s = session([{ ...untyped("u1", "Revisar el login", { activity: "running" }), role }]);
      // one alone: the sign and the card are called by the title, which the row does not say again
      eq(only(s).name, "Revisar el login", key);
      eq(only(s).roleKey, key, "the island keeps its key");
      eq(cardOf(s, key).title, "Revisar el login", key);
      eq(cardOf(s, key).agents[0].task, null, key);
      // without a title it is as before
      const bare = session([{ ...untyped("u1", null), role }]);
      eq(only(bare).name, label);
      eq(cardOf(bare, key).title, label);
      eq(cardOf(bare, key).agents[0].task, null);
    }
    // the chat speaks of it by its title, the corner does not
    const s = session([untyped("u1", "Revisar el login", { activity: "running", startedAt: NOW - MIN })], { status: "waiting", wait: { reason: "question", since: NOW } });
    const ev = { sessionId: "s1", seq: 1, atMs: NOW - MIN, kind: "delegated", fromAgentId: "main", toAgentId: "u1", toRole: "subagent" };
    ok(chatLine(ev, s).text.includes("Revisar el login"), chatLine(ev, s).text);
    // the event does not say which: a lone candidate can be a later one (the launched one left the view)
    for (const toAgentId of [null, "gone"]) {
      const line = chatLine({ ...ev, toAgentId }, s).text;
      ok(line.includes("Subagent") && !line.includes("Revisar el login"), line);
    }
    const back = chatLine({ sessionId: "s1", seq: 2, atMs: NOW, kind: "handback", fromAgentId: "u1", workedMs: MIN }, s);
    eq(back.speaker, "Revisar el login");
    ok(back.text.startsWith("Revisar el login: "), back.text);
    eq(waitDialog(s, { permModeFor: () => ({ kind: "none" }) }).speaker, "Claude", "Main asks");
    eq(cornerModel(s, null, NOW).activeText, "Subagent 1 m", "the corner block keeps the general name");
    // two spawned at once and not known which: no title is put on the wrong one
    const two = session([untyped("u1", "Uno", { startedAt: NOW - MIN }), untyped("u2", "Dos", { startedAt: NOW - MIN })]);
    const line = chatLine({ ...ev, toAgentId: null }, two).text;
    ok(line.includes("Subagent") && !/Uno|Dos/.test(line), line);
    // an unnamed one that launched others is named the same way
    const chain = session([untyped("u1", "Repartir el trabajo"), tester("t1", { parentId: "u1" })]);
    eq(testerCard(chain).agentsNote, "Claude · Lo lanzó Repartir el trabajo");
  });

  check("t4-title-several", () => {
    const s = session([
      untyped("u1", "Uno", { startedAt: NOW - 3 * MIN }),
      untyped("u2", null, { startedAt: NOW - 2 * MIN }),
      untyped("u3", "Tres", { startedAt: NOW - MIN }),
    ]);
    eq(only(s).name, "Subagent", "several: the general name");
    eq(cardOf(s).title, "Subagent");
    eq(cardOf(s).agents.map((a) => a.task).join("|"), "Tres||Uno");
    // one visible call of several: still not that agent's name
    const gone = session([untyped("u1", "Uno")], { roleTotals: [rt("subagent", 4, 0, 0)] });
    eq(only(gone).name, "Subagent");
    eq(cardOf(gone).agents[0].task, "Uno");
  });

  check("t4-title-named", () => {
    // a role with a name keeps it on the sign and the chat; in the card each line has its title
    const s = session([tester("a", { description: "Probar la ficha", startedAt: NOW - MIN }), tester("b", { description: "Probar el cartel", startedAt: NOW - 2 * MIN })]);
    eq(only(s).name, "Test engineer");
    eq(testerCard(s).agents.map((a) => a.task).join("|"), "Probar la ficha|Probar el cartel");
    const one = session([tester("a", { description: "Probar la ficha" })]);
    eq(only(one).name, "Test engineer");
    eq(testerCard(one).title, "Test engineer");
    const back = vm.chatLine({ sessionId: "s1", seq: 2, atMs: NOW, kind: "handback", fromAgentId: "a", workedMs: MIN }, one);
    eq(back.speaker, "Test engineer");
    const ext = session([{ ...tester("x", { description: "Probar lo suyo" }), role: foreign("otro-plugin", "tester") }]);
    eq(only(ext).name, "Tester (otro-plugin)");
    eq(islandCard(ext, "role:otro-plugin:tester", NOW).agents[0].task, "Probar lo suyo");
    // a title that only says the name again is left out, in any case and spacing
    for (const same of ["Test engineer", "test-engineer", "  TEST   ENGINEER. ", "test_engineer"]) {
      eq(testerCard(session([tester("a", { description: same })])).agents[0].task, null, same);
    }
    eq(islandCard(session([{ ...tester("x", { description: "tester" }), role: foreign("otro-plugin", "tester") }]), "role:otro-plugin:tester", NOW).agents[0].task, null, "the foreign name");
    eq(only(session([untyped("u1", "subagent")])).name, "Subagent");
    // Main has no title, whatever its description says
    const m = session([]);
    m.agents[0].description = "SECRET-MAIN";
    ok(!JSON.stringify([worldModel(m, NOW), islandCard(m, "main", NOW)]).includes("SECRET"), "Main's description");
  });

  check("t4-title-taken", () => {
    // as a name it would pass for Main, the tool or a role of ours; in its own line of the card it stays
    for (const title of ["Main", "claude", "Test engineer", "test-engineer", "Architect", "Code reviewer"]) {
      const s = session([untyped("u1", title), tester("t1", { parentId: "u1" })]);
      eq(worldModel(s, NOW).islands.find((i) => i.agentId === "role:subagent").name, "Subagent", title);
      eq(cardOf(s).title, "Subagent", title);
      eq(cardOf(s).agents[0].task, title, title);
      eq(testerCard(s).agentsNote, "Claude · Lo lanzó Subagent", title);
    }
  });

  check("t4-title-path", () => {
    const named = (d) => only(session([untyped("u1", d)])).name;
    const paths = [
      String.raw`C:\Users\PRIV-x`, String.raw`Revisar (c:\dev\PRIV-x)`, "Revisar D:/PRIV-x/a.ts", String.raw`Leer \\PRIV-srv\c`, "Leer //PRIV-srv/c",
      "Revisar /home/PRIV-x/app", "Revisar `/Users/PRIV-x`", "ruta=/c/dev/PRIV-x", "Revisar ~/PRIV-x", "C:\u200b\\PRIV-x",
      "file:///home/PRIV-x/app", "Revisar:/home/PRIV-x/x", "**/home/PRIV-x/x**", "_/home/PRIV-x/x_", String.raw`\Users\PRIV-x\app`, "cwd:/c/dev/PRIV-x", "Leer $HOME/PRIV-x", String.raw`Leer %USERPROFILE%\PRIV-x`, "/home//PRIV-x",
      `${"Revisar uno por uno ".repeat(4)}/home/PRIV-x/app`, // the cut must not hide that there was one
    ];
    for (const d of paths) {
      eq(named(d), "Subagent", d);
      const s = session([tester("a", { description: d })]);
      eq(testerCard(s).agents[0].task, null, d);
      ok(!JSON.stringify([worldModel(s, NOW), testerCard(s)]).includes("PRIV"), d);
    }
    for (const d of ["Leer y/o escribir", "Revisar src/ui/main.ts", "Probar /compact", "Tramo 2: carteles", "Ver ./a/b", "Medir 3/4/5", "Probar GET /api/users", "Endpoint /api/v1/login", "Migrar rutas /admin/x", "Usar @/components/x", "Unidad C:/ llena", String.raw`Regex \\d+ en el parser`, "Subir un 5%/mes"]) eq(named(d), d);
  });

  check("t4-title-unsafe", () => {
    const clean = (d) => only(session([untyped("u1", d)])).name;
    eq(clean("Revisar\u202e el\u200b\u0007 login\u2066\ufeff"), "Revisar el login");
    eq(clean("  Revisar\n\nel\tlogin\r\n\u2028ya  "), "Revisar el login ya");
    eq(clean("A\u{e0041}B\u00adC\u3164D\ufe0f"), "ABCD");
    eq(clean(`Z${"\u0301".repeat(40)}algo`), `Z${"\u0301".repeat(2)}algo`, "piled-up accents");
    // nothing left to read is no title
    for (const empty of ["", "   ", "\u200b\u202e\u0007", "...!!", "\u2800\u2800"]) eq(clean(empty), "Subagent", JSON.stringify(empty));
    // markup stays text
    eq(clean("<img src=x onerror=a()>"), "<img src=x onerror=a()>");
    // a long one is cut to one plate, by character
    for (const long of ["x".repeat(400), "palabra ".repeat(60), "😀a".repeat(100), `Arreglar (${"y".repeat(90)})`]) {
      const name = clean(long);
      ok([...name].length <= 40 && name.includes("…"), name);
      ok(!/\p{Cs}/u.test(name), "a character cut in two");
      eq(cardOf(session([untyped("u1", long)])).title, name);
    }
  });

  check("t4-model-section", () => {
    // the newest one, which is the representative, informed no model: the card still says what the sign says
    const s = session([tester("a", { model: "deepseek-chat", startedAt: NOW - 2 * MIN }), tester("b", { startedAt: NOW - MIN, activity: "running", activitySince: NOW })]);
    eq(testerCard(s).usedModel, "deepseek-chat");
    ok(testerCard(s).tokensText.endsWith("\ndeepseek-chat"), testerCard(s).tokensText);
    const two = session([tester("a", { model: "claude-opus-5-5" }), tester("b", { model: "claude-haiku-4-5" }), tester("c")]);
    eq(testerCard(two).usedModel, "2 modelos");
    ok(testerCard(two).tokensText.endsWith("\n2 modelos"), testerCard(two).tokensText);
    // the same model with and without its date is one
    eq(testerCard(session([tester("a", { model: "claude-opus-5-5" }), tester("b", { model: "claude-opus-5-5-20261201" })])).usedModel, "claude-opus-5-5");
    eq(testerCard(session([tester("a"), tester("b", { model: "<synthetic>" })])).usedModel, null);
  });

  check("t4-role-names", () => {
    const { roleKeyLabel } = vm;
    for (const [key, label] of [
      ["software-engineer", "Engineer"], ["engineer", "Engineer"], ["coder", "Engineer"], ["gaisser-agents:software-engineer", "Engineer"],
      ["software-test-engineer", "Test engineer"], ["tester", "Test engineer"], ["software-code-reviewer", "Code reviewer"],
      ["software-security-reviewer", "Security reviewer"], ["software-db-engineer", "DB engineer"], ["software-devops", "DevOps"],
      ["software-docs-writer", "Docs"], ["software-architect", "Architect"], ["software-debugger", "Debugger"],
      ["general-purpose", "General"], ["Explore", "Explorer"], ["Plan", "Planner"], ["otro:coder", "Coder (otro)"],
    ]) eq(roleKeyLabel(key), label, key);
  });

  check("t4-long", () => {
    const plugin = "p".repeat(64);
    const role = foreign(plugin, "n".repeat(64));
    ok(role.label.length >= 130, "the label of the case");
    const model = "m".repeat(64);
    const s = session([{ ...tester("a", { model, askedModel: "opus", modelDiffers: true }), role }]);
    const w = worldModel(s, NOW);
    const [i] = w.islands;
    // both parts survive the cut, with the brackets that say it is another plugin's
    ok(i.name.length <= 40 && /^Nn+…n+ \(p+…p+\)$/.test(i.name), i.name);
    const sign = i.tokensText.split("\n")[1];
    ok(sign.length <= 24 + " ≠ pedido".length && sign.includes("…"), sign);
    s.agents[0].model = model;
    ok(worldModel(s, NOW).elapsedText.length <= "Claude · ".length + 24 + " · 1 h 0 m".length, "central sign");
    // the card has room: everything whole
    const card = islandCard(s, `role:${role.key}`, NOW);
    eq(card.title, role.label);
    eq(card.agents[0].model, `Pidió opus, usó ${model}`);
    // the corner block is a plate too
    s.agents[1] = { ...s.agents[1], activity: "running" };
    ok(cornerModel(s, null, NOW).activeText.length <= 28 + " 20 m".length, cornerModel(s, null, NOW).activeText);
    // a short name leaves its room to the plugin, and the other way round
    const named = (r) => worldModel(session([{ ...tester("b"), role: r }]), NOW).islands[0].name;
    eq(named(foreign("otro-plugin", "tester")), "Tester (otro-plugin)");
    ok(/^Qa \(.{34,35}\)$/.test(named(foreign("q".repeat(64), "qa"))), named(foreign("q".repeat(64), "qa")));
    ok(named(foreign("qa", "q".repeat(64))).endsWith(" (qa)"), named(foreign("qa", "q".repeat(64))));
  });

  // ADR 0041: one person per agent in each island
  check("people-order", () => {
    const s = session([
      agent("t2", "tester", { startedAt: NOW - 5 * MIN, activity: "running", model: "claude-sonnet-5-5-20261201" }),
      agent("c1", "coder", { startedAt: NOW - 30 * MIN }),
      agent("t3", "tester", { startedAt: NOW - 20 * MIN, activity: "waiting" }),
      agent("t1", "tester", { startedAt: NOW - 20 * MIN }),
    ]);
    const w = worldModel(s, NOW);
    const people = sub(w, "tester").people;
    eq(people.map((p) => p.id).join(), "t1,t3,t2", "by start, then by id");
    eq(people.map((p) => p.mark).join(), "done,wait,work");
    eq(people.map((p) => p.statusText).join(), "Terminó,En espera,En ejecución");
    eq(people.map((p) => p.model).join(), ",,sonnet-5-5");
    eq(people[0].model, null);
    eq(people[2].startedAt, NOW - 5 * MIN);
    eq(sub(w, "coder").people.length, 1);
    const unknown = worldModel(session([agent("t1", "tester", { activity: "running" })], { tool: { ...CLAUDE, informs: ["subagents"] } }), NOW);
    eq(sub(unknown, "tester").people[0].statusText, "Sin dato de estado", "a tool without state");
  });

  check("people-name", () => {
    const solo = { key: "subagent", label: "Subagent", color: "#000", team: "general", room: "general-other" };
    const named = (description, role = solo) =>
      worldModel(session([{ ...agent("x1", "tester"), role, description }]), NOW).islands[0].people[0].name;
    eq(named("Arreglar\u202e la\u200b   flecha\n"), "Arreglar la flecha", "one clean line");
    eq(named("Leer C:\\Users\\alguien\\notas.txt"), "Subagent", "a path is not shown");
    ok(named("x".repeat(200)).length <= 40, "cut");
    const long = { ...solo, key: "otro:qa", label: `${"N".repeat(64)} (${"p".repeat(64)})`, plugin: "otro" };
    ok(named(null, long).length <= 40, "a long foreign label is cut");
    eq(named("Arreglar la flecha", ROLES.tester), "Test engineer", "a role names its agent");
  });

  check("people-title", () => {
    const titled = (description, key = "tester") => worldModel(session([{ ...agent("x1", key), description }]), NOW).islands[0].people[0].title;
    eq(titled("Arreglar la flecha"), "Arreglar la flecha");
    eq(titled(null), null);
    eq(titled("Claude"), null, "it would pass for Main");
    ok(!/[\u202e\u200b]/.test(titled("Arre\u202eglar\u200b la flecha") ?? ""), "ready to be drawn");
  });

  check("people-main", () => {
    const w = worldModel(session([agent("t1", "tester")]), NOW);
    eq(w.main.people.length, 1);
    eq(w.main.people[0].id, "main");
    eq(w.main.people[0].name, "Claude");
    eq(w.main.people[0].mark, "work");
    const bare = worldModel({ ...session([]), agents: [] }, NOW);
    eq(bare.main.people.length, 1, "also without Main in the session");
    eq(bare.main.people[0].id, "main");
  });

  const layoutOut = join(dir, "preload.mjs");
  await esbuild.build({
    stdin: { contents: 'export { worldSignature } from "./scene/voxel-preload"; export { hubModels } from "./scene/voxel-layout"; export * from "./task-place";', resolveDir: join(root, "ui/src"), loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], nodePaths: [join(root, "ui", "node_modules")],
    loader: { ".css": "empty" }, define: { "import.meta.env.DEV": "false" }, outfile: layoutOut, logLevel: "silent",
  });
  const { worldSignature, hubModels, groupTasks, taskWorld } = await import(pathToFileURL(layoutOut).href);

  check("people-signature", () => {
    const one = worldModel(session([agent("t1", "tester")]), NOW);
    const two = worldModel(session([agent("t1", "tester"), agent("t2", "tester", { startedAt: NOW - 5 * MIN })]), NOW);
    eq(two.islands[0].people.length, 2);
    eq(worldSignature(two), worldSignature(one), "persons do not move islands");
    ok(!worldSignature(two).includes("t2"), "no person in the signature");
    for (const hub of hubModels(two.main, two.islands)) eq(hub.people.length, 0, "a team hub has nobody");
  });

  check("people-task", () => {
    const mine = session([agent("t1", "tester", { activity: "running" })], { id: "a", placeId: "task:1", startedAt: NOW - 90 * MIN, status: "closed", lastActivityAt: NOW - 80 * MIN });
    const next = session([agent("t1", "tester")], { id: "b", placeId: "task:1" });
    const place = { id: "task:1", name: "relevo", branch: null, project: null, startedAt: NOW - 90 * MIN, holderId: "b", sessionIds: ["a", "b"], legs: [], moreLegs: 0 };
    const w = taskWorld(groupTasks([mine, next], new Map([[place.id, place]])).get("task:1"), NOW);
    const all = [w.main, ...w.islands].flatMap((i) => i.people.map((p) => ({ island: i.agentId, ...p })));
    eq(all.map((p) => p.id).sort().join(), "@b/main,@b/t1,main,t1", "each with the prefix of its session, but the middle one");
    const closed = all.find((p) => p.id === "t1");
    eq(closed.island, "role:software-test-engineer");
    eq(closed.mark, "done", "dimmed with its island");
    eq(closed.statusText, "Sesión cerrada");
    eq(all.find((p) => p.id === "@b/t1").statusText, "Terminó");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
