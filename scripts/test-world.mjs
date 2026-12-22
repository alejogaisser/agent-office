// Fase 1.1: checks of the island per role (F11-AC6). Bundles ui/src/view-models.ts with the esbuild that Vite brings
// (nothing is added to package.json) into a temp .mjs and imports it. Synthetic sessions only.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
  coder: { key: "software-engineer", label: "Coder", color: "#0f0", team: "software", room: "software-engineer" },
  tester: { key: "software-test-engineer", label: "Tester", color: "#ff0", team: "software", room: "software-test-engineer" },
  arch: { key: "software-architect", label: "Architect", color: "#00f", team: "software", room: "software-architect" },
};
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
  await esbuild.build({ entryPoints: [join(root, "ui/src/view-models.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
  const { worldModel, islandIdOf, islandRelay, resourceLines, cornerModel, codexWindow, contextLine, contextTitle, islandCard, modelLabel, skillLabel } = await import(pathToFileURL(out).href);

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
    eq(noRt.name, "Tester x2");
    eq(noRt.timeText, "20 m");
    eq(noRt.tokensText, "2k tokens");
    const withRt = sub(worldModel(session(base, { roleTotals: [rt("software-test-engineer", 12, 90 * MIN, 120_000)] }), NOW), "tester");
    eq(withRt.name, "Tester x12");
    eq(withRt.timeText, "1 h 30 m");
    eq(withRt.tokensText, "12k tokens");
    const live = [agent("t1", "tester", { startedAt: NOW - 40 * MIN, lastActivityAt: NOW - 30 * MIN }), agent("t2", "tester", { activity: "running", startedAt: NOW - 5 * MIN, lastActivityAt: NOW })];
    eq(sub(worldModel(session(live), NOW), "tester").timeText, "15 m", "done 10 m + live 5 m");
    eq(sub(worldModel(session([agent("t1", "tester")]), NOW), "tester").name, "Tester", "no counter with one call");
    eq(sub(worldModel(session([agent("t1", "tester")], { roleTotals: [rt("software-test-engineer", 1, 10 * MIN, 10_000)] }), NOW), "tester").name, "Tester");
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
    eq(Object.keys(w.islands[0]).sort().join(","), "agentId,mark,name,parentId,roleKey,startedAt,statusText,team,timeText,tokensText");
    eq(Object.keys(w).sort().join(","), "activeAgentId,archived,elapsedText,islands,main,sessionId,stage,title");
    eq(Object.keys(w.main).length, 10);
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
    eq(strip(w.main), "agentId,mark,name,parentId,roleKey,startedAt,statusText,timeText,tokensText");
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
    eq(r.statusText, isl.statusText);
    eq(r.timeText, isl.timeText);
    eq(r.tokensText, isl.tokensText);
    eq(r.mark, "work");
    eq(r.usedModel, null, "the representative is the working one, with a synthetic model");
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
    eq(modelLabel("<synthetic>"), null);
    eq(modelLabel("gpt-x"), null);
    eq(modelLabel(""), null);
    eq(modelLabel(null), null);
    eq(modelLabel("claude"), null);
    eq(modelLabel("claude-Opus"), null);
    eq(modelLabel("claude-" + "a".repeat(41)), null);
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
    for (const id of ["main", "role:software-architect"]) {
      const json = JSON.stringify(islandCard(s, id, NOW));
      for (const bad of ["SECRET-DESC", "SECRET-TOOL", "C:\\x", "SECRET-TITLE"]) ok(!json.includes(bad), `${id} leaks ${bad}`);
    }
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
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
