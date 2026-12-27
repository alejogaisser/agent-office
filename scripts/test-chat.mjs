// ADR 0038: also what the chat says of a relay, and the history of a task with several sessions (story-feed.ts).
// Fase 1 C6: checks of the chat voice (F1-AC14 to F1-AC19). Bundles ui/src/view-models.ts with the esbuild that
// Vite brings (a transitive dependency; nothing is added to package.json) into a temp .mjs and imports it.
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?). Use `vite build --ssr`.", e.message);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "test-chat-"));
const out = join(dir, "view-models.mjs");
let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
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

try {
  await esbuild.build({ entryPoints: [join(root, "ui/src/view-models.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
  const vm = await import(pathToFileURL(out).href);
  const { humanDur, clock, chatLine, voiceOf, permissionText, waitDialog } = vm;

  const MIN = 60_000, H = 60 * MIN;
  await check("humanDur", () => {
    for (const v of [0, 59_999, NaN, -5]) eq(humanDur(v), "menos de un minuto", `humanDur(${v})`);
    eq(humanDur(MIN), "1 minuto");
    eq(humanDur(17 * MIN), "17 minutos");
    eq(humanDur(60 * MIN), "1 h");
    eq(humanDur(72 * MIN), "1 h 12 min");
    eq(humanDur(232 * MIN), "3 h 52 min");
    eq(humanDur(25 * H), "1 d 1 h");
    eq(humanDur(48 * H), "2 d");
    eq(clock(30_000), "recién", "clock under a minute");
    eq(clock(17 * 60_000), "17 m", "clock minutes");
  });

  // ---- fixtures ----
  // every role the core names: its table, the family rooms and the retired agents (old sessions keep their voice)
  const src = readFileSync(join(root, "crates/office-core/src/roles.rs"), "utf8");
  const block = (name) => src.match(new RegExp(`const ${name}:[\\s\\S]*?\\n\\];`))?.[0] ?? "";
  const quoted = (text) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const named = {
    TABLE: [...block("TABLE").matchAll(/&\[([^\]]*)\]/g)].flatMap((m) => quoted(m[1])),
    KNOWN_FAMILY_ROLES: [...block("KNOWN_FAMILY_ROLES").matchAll(/\("(\w+)",\s*&\[([^\]]*)\]/g)].flatMap((m) => quoted(m[2]).map((r) => `${m[1]}-${r}`)),
    RETIRED: quoted(block("RETIRED")),
  };
  for (const [name, found] of Object.entries(named)) ok(found.length, `no saqué ningún rol de ${name} en roles.rs: ¿cambió su forma?`);
  const keys = [...new Set(["main", "subagent", "zzz", ...Object.values(named).flat()])];

  await check("roles", () => {
    const general = new Set(["general-purpose", "subagent", "product-ux", "content-designer", "game-designer", "zzz"]);
    const voices = new Set(["main", "architect", "forge", "lab", "debugger", "review", "docs", "explore", "devops", "db", "diagrammer", "general"]);
    for (const k of keys) {
      const v = voiceOf(k);
      ok(voices.has(v), `${k} -> undefined voice ${v}`);
      eq(v === "general", general.has(k), `${k} -> ${v}: general mismatch (map the new role in view-models.ts)`);
    }
    eq(voiceOf("Explore"), "explore");
    eq(voiceOf("SOFTWARE-Architect"), "architect");
  });

  const VOICE_ROLE = { main: "main", architect: "software-architect", forge: "software-engineer", lab: "software-test-engineer", debugger: "software-debugger", review: "software-code-reviewer", docs: "software-docs-writer", explore: "Explore", devops: "software-devops", db: "software-db-engineer", diagrammer: "software-diagrammer", general: "general-purpose" };
  const mkAgent = (id, role, label) => ({ id, parentId: id === "main" ? null : "main", role: { key: role, label, color: "#000", team: null, room: "r" },
    // a role that names nobody is called by its title; every other description must never reach a line
    description: role === "general-purpose" ? "Titulo propio" : "Plan the change", activity: "working", startedAt: 0, lastActivityAt: 0, tokens: { partial: false }, model: null });
  const session = (id, label = "Network Engineer") => ({
    id, title: "simulated SUBJ-123 Plan the change", displayName: null, project: "p", cwd: "c", startedAt: 0, lastActivityAt: 0, status: "working", wait: null, waitDetail: null, agents: [
      mkAgent("main", "main", "Main"), ...Object.entries(VOICE_ROLE).filter(([v]) => v !== "main").map(([v, r]) => mkAgent(`SUBJ-123-${v}`, r, label)),
      mkAgent("sub-null", "zzz", label),
    ],
  });
  const agentIds = ["main", ...Object.keys(VOICE_ROLE).filter((v) => v !== "main").map((v) => `SUBJ-123-${v}`)];
  const T0 = new Date(2026, 0, 1, 23, 59).getTime();
  const base = (sessionId, seq) => ({ sessionId, seq, atMs: T0 });
  const evs = (sessionId, seq, agentId, other, worked, resets, big) => {
    const dur = big ? 2 * 24 * H + 23 * H : 11 * H + 59 * MIN;
    return [
      { ...base(sessionId, seq), kind: "delegated", fromAgentId: agentId, toAgentId: other, toRole: "software-architect" },
      { ...base(sessionId, seq), kind: "handback", fromAgentId: agentId, toAgentId: "main", workedMs: worked },
      { ...base(sessionId, seq), kind: "milestone", agentId, countedTokens: 1_200_000, elapsedMs: dur },
      { ...base(sessionId, seq), kind: "turnEnded", sessionElapsedMs: dur },
      { ...base(sessionId, seq), kind: "question", agentId },
      { ...base(sessionId, seq), kind: "limit", agentId, resetsAt: resets },
      { ...base(sessionId, seq), kind: "error", agentId },
      { ...base(sessionId, seq), kind: "compact", agentId },
    ];
  };
  const all = [];
  for (const label of ["Network Engineer", "Engineer"]) {
    const s = session("sess-A", label);
    for (let seq = 1; seq <= 12; seq++)
      for (const a of agentIds)
        for (const other of [null, "SUBJ-123-lab", "main"])
          for (const worked of [null, 0, 17 * MIN, 11 * H + 59 * MIN])
            for (const resets of [null, T0])
              for (const big of [false, true]) for (const ev of evs(s.id, seq, a, other, worked, resets, big)) all.push({ ev, s, line: chatLine(ev, s) });
  }
  const bodyOf = (l) => l.text.slice(l.speaker.length + 2);

  await check("coverage", () => {
    const kinds = new Set(all.map((x) => x.ev.kind));
    eq(kinds.size, 8, "event kinds");
    const hb = new Map(), ms = new Map();
    for (const { ev, s, line } of all) {
      ok(!/[{}]|undefined|NaN/.test(line.text), `unresolved: ${line.text}`);
      if (ev.kind === "handback" || ev.kind === "milestone") {
        let v = voiceOf(s.agents.find((a) => a.id === (ev.fromAgentId ?? ev.agentId)).role.key);
        if (ev.kind === "handback" && v === "main") v = "general";
        const m = ev.kind === "handback" ? hb : ms;
        if (!m.has(v)) m.set(v, new Set());
        m.get(v).add(bodyOf(line).replace(/\d+[^.;,]*?(minutos?|min|h)\b/g, "N").replace(/[\d,.]+[kM]?/g, "N"));
      }
    }
    eq(ms.size, 12, "voices in milestone");
    eq(hb.size, 11, "voices in handback (Main speaks as general)");
    for (const [v, set] of ms) ok(set.size >= 2, `milestone ${v} variants ${set.size}`);
    for (const [v, set] of hb) ok(set.size >= 3, `handback ${v} variants ${set.size}`);
    const lead = new Map();
    for (const [v, set] of ms) for (const t of set) { if (lead.has(t) && lead.get(t) !== v) throw new Error(`milestone text shared by ${v} and ${lead.get(t)}: ${t}`); lead.set(t, v); }
    ok(all.some((x) => x.ev.kind === "limit" && x.ev.resetsAt != null && /23:59/.test(x.line.text)), "limit with hour");
    ok(all.some((x) => x.ev.kind === "limit" && x.ev.resetsAt == null), "limit without hour");
  });

  await check("format", () => {
    const allowed = /^[\x20-\x7E áéíóúñ¿¡]+$/;
    for (const { ev, s, line } of all) {
      ok(line.text.startsWith(`${line.speaker}: `), `prefix: ${line.text}`);
      const b = bodyOf(line);
      ok(b.length > 0 && b.length <= 90, `length ${b.length}: ${line.text}`);
      ok(!b.startsWith(`${line.speaker}: `), `repeated prefix: ${line.text}`);
      ok(!b.endsWith(" "), `trailing space: ${line.text}`);
      ok(allowed.test(b), `characters: ${b}`);
      ok(!/[▸—…«»]/u.test(b) && !/\p{Extended_Pictographic}/u.test(b), `forbidden glyph: ${b}`);
      ok(!/<1|un rato/.test(line.text), `bad text: ${line.text}`);
      // `asks` only on a question: the queue of the chat never drops that one
      eq(Object.keys(line).sort().join(","), `${ev.kind === "question" ? "asks," : ""}key,live,roleKey,sessionId,speaker,speakerAgentId,text,time`, "ChatLine fields");
      ok(/^sess-A:\d+$/.test(line.key), `key ${line.key}`);
      ok(s.id === "sess-A");
    }
  });

  await check("unread-handback", () => {
    const ev = { sessionId: "sess-A", seq: 1, atMs: T0, kind: "handback", fromAgentId: "SUBJ-123-lab", toAgentId: "main", workedMs: 0 };
    const as = (change, workedMs = 0) => {
      const s = session("sess-A");
      s.agents = s.agents.map((a) => (a.id === "SUBJ-123-lab" ? { ...a, ...change } : a));
      return chatLine({ ...ev, workedMs }, s).text;
    };
    const never = { activity: "done", countedTenths: 0, tokens: { partial: true } };
    ok(/menos de un minuto/.test(as({ activity: "done" })), `read: ${as({ activity: "done" })}`);
    // what the core knows is said, also of one read in part; what it does not know comes as null
    const half = { ...never, countedTenths: 100 };
    ok(/menos de un minuto/.test(as(half)), `read in part: ${as(half)}`);
    const lost = as(never, null);
    ok(!/menos de un minuto/.test(lost), `never read: ${lost}`);
    ok(as({ activity: "done" }).startsWith(lost), "the same line without its time");
  });

  await check("partial-milestone", () => {
    const ev = { sessionId: "sess-A", seq: 1, atMs: T0, kind: "milestone", agentId: "SUBJ-123-lab", countedTokens: 120_000, elapsedMs: 17 * MIN };
    const as = (change) => {
      const s = session("sess-A");
      s.agents = s.agents.map((a) => (a.id === "SUBJ-123-lab" ? { ...a, countedTenths: 100, ...change } : a));
      const line = chatLine(ev, s);
      return line.text.slice(line.speaker.length + 2);
    };
    eq(as({ activity: "done", tokens: { partial: true } }), "Llevo al menos 120k tokens.");
    const whole = as({ activity: "done" });
    ok(/17 minutos/.test(whole) && !/al menos/.test(whole), whole);
    eq(as({ activity: "running", tokens: { partial: true } }), "Llevo al menos 120k tokens.", "at work too");
  });

  await check("determinism", () => {
    const s = session("sess-A");
    const realNow = Date.now;
    for (const ev of evs("sess-A", 3, "main", "SUBJ-123-lab", 17 * MIN, T0, false)) {
      const a = chatLine(ev, s).text;
      Date.now = () => realNow() + 86_400_000;
      const b = chatLine(ev, s).text;
      Date.now = realNow;
      eq(a, b, "same event, same text");
    }
    const want = { delegated: 3, handback: 3, milestone: 2, turnEnded: 3, question: 3, limit: 3, error: 3, compact: 3 };
    for (const [kind, n] of Object.entries(want)) {
      for (const sid of ["sess-A", "sess-B"]) {
        const ss = session(sid);
        const lines = [];
        for (let q = 1; q <= 12; q++) lines.push(chatLine(evs(sid, q, "SUBJ-123-architect", "SUBJ-123-lab", 17 * MIN, T0, false).find((e) => e.kind === kind), ss).text);
        eq(new Set(lines).size, n, `${kind} variants in 12 events`);
        for (let q = 1; q < lines.length; q++) ok(lines[q] !== lines[q - 1], `${kind} repeats in a row at ${q}`);
      }
    }
    let differs = false;
    for (const kind of ["delegated", "turnEnded", "limit", "error", "compact", "question"]) {
      const f = (sid) => chatLine(evs(sid, 1, "main", "SUBJ-123-lab", 17 * MIN, T0, false).find((e) => e.kind === kind), session(sid)).text;
      if (f("sess-A") !== f("sess-B") || f("sess-A") !== f("sess-Q")) differs = true;
    }
    ok(differs, "changing sessionId changes at least one case");
    const vmSrc = readFileSync(join(root, "ui/src/view-models.ts"), "utf8");
    ok(!vmSrc.includes("Math.random"), "Math.random in view-models.ts");
  });

  await check("facts", () => {
    const s = session("sess-F");
    const mk = (o) => ({ sessionId: "sess-F", seq: 1, atMs: T0, ...o });
    const hbk = chatLine(mk({ kind: "handback", fromAgentId: "SUBJ-123-architect", toAgentId: "main", workedMs: 1_023_000 }), s).text;
    ok(hbk.includes("17 minutos"), hbk);
    const hbn = chatLine(mk({ kind: "handback", fromAgentId: "SUBJ-123-architect", toAgentId: "main", workedMs: null }), s).text;
    ok(!/\d/.test(hbn), `number without data: ${hbn}`);
    const ml = chatLine(mk({ kind: "milestone", agentId: "SUBJ-123-forge", countedTokens: 183_000, elapsedMs: 1_023_000 }), s).text;
    ok(ml.includes("183k") && ml.includes("17 minutos"), ml);
    const te = chatLine(mk({ kind: "turnEnded", sessionElapsedMs: 13_920_000 }), s).text;
    ok(te.includes("3 h 52 min"), te);
    const lm = chatLine(mk({ kind: "limit", agentId: "main", resetsAt: T0 }), s).text;
    ok(lm.includes("23:59"), lm);
    const lmn = chatLine(mk({ kind: "limit", agentId: "main", resetsAt: null }), s).text;
    ok(/\d/.test(lmn.replace("5 h", "")) === false, lmn);
    for (const { line, s: ss, ev } of all) {
      ok(!/SUBJ-|Plan the change|simulated/.test(line.text), `leak: ${line.text}`);
      ok(!line.text.includes(ss.title), "title leak");
      ok(line.text.includes("Titulo propio") === (line.speakerAgentId === "SUBJ-123-general"), `agent title: ${line.text}`);
      if (ev.kind === "handback") ok(!/arregl|resuelt|pasaron|aprob|encontr|atrap|éxito/i.test(line.text), `claim: ${line.text}`);
    }
    const ctl = (id) => ({ permModeFor: () => ({ kind: "other", hold: { agentId: id } }) });
    const tool = (d) => ({ ...s, wait: { reason: "permission", since: 5 }, waitDetail: d });
    const withTool = waitDialog(tool({ kind: "tool", tool: "Bash", command: null, target: null, truncated: false }), ctl(null)).text;
    ok(withTool.includes("Bash"), withTool);
    const noTool = waitDialog(tool({ kind: "questions", questions: [] }), ctl(null)).text;
    ok(!noTool.includes("Bash") && /continuar|seguir/.test(noTool), noTool);
    ok(!waitDialog(tool(null), ctl(null)).text.includes("Bash"));
    ok(permissionText("k:1", null) !== "" && permissionText("k:1", "Edit").includes("Edit"));
    const q = { ...s, wait: { reason: "question", since: 5 }, waitDetail: { kind: "questions", questions: [{ question: "¿Sigo con A?", header: null, multiSelect: false, options: [] }] } };
    eq(waitDialog(q, ctl(null)).text, "¿Sigo con A?");
    eq(waitDialog({ ...q, waitDetail: null }, ctl(null)).text, "Antes de seguir necesito tu palabra.");
  });

  // ADR 0042/0043: a message to an agent already launched: names of the screen only, and the relay says it is a guess
  await check("messaged", () => {
    const agent = (id, role, label, description = null) => ({ ...mkAgent(id, role, label), description });
    const s = { ...session("sess-M"), agents: [
      agent("main", "main", "Main"), agent("c1", "software-engineer", "Engineer", "Arreglar la flecha"),
      agent("t1", "software-test-engineer", "Test engineer"), agent("t2", "software-test-engineer", "Test engineer"),
      agent("a1", "software-architect", "Architect"), agent("g1", "general-purpose", "General", "Titulo propio"),
    ], tool: { id: "claude", label: "Claude", informs: ["status", "story"] } };
    const SECRET = "SECRET-MESSAGE-TEXT";
    const msg = (toAgentId, afterAgentIds = [], o = {}) => chatLine({
      sessionId: s.id, seq: 1, atMs: T0, kind: "messaged", fromAgentId: "main", toAgentId, afterAgentIds,
      message: SECRET, summary: SECRET, ...o,
    }, s);
    const line = msg("c1");
    eq(line.text, "Main le volvió a escribir a Engineer (Arreglar la flecha).");
    eq(line.speaker, "Claude");
    eq(line.speakerAgentId, "main");
    eq(msg("a1").text, "Main le volvió a escribir a Architect.", "without a title");
    eq(msg("g1").text, "Main le volvió a escribir a Titulo propio.", "a title that is the name is said once");
    eq(msg("gone").text, "Main le volvió a escribir a un agente que ya no está.");
    eq(msg("c1", ["t1"]).text, "Main le volvió a escribir a Engineer (Arreglar la flecha). Le llegó el reporte de Test engineer (deducido).");
    eq(msg("c1", ["t1", "a1"]).text.split(". ")[1], "Le llegaron los reportes de Test engineer y Architect (deducido).");
    eq(msg("c1", ["t1", "a1", "gone"]).text.split(". ")[1], "Le llegaron los reportes de Test engineer, Architect y un agente que ya no está (deducido).");
    eq(msg("c1", ["t1", "t2"]).text.split(". ")[1], "Le llegaron los reportes de Test engineer (deducido).", "one name for two of a role");
    eq(msg("main", [], { fromAgentId: "c1" }).text, "Engineer le escribió a Main.");
    eq(msg("c1", [], { fromAgentId: "gone" }).text, "Un agente que ya no está le escribió a Engineer (Arreglar la flecha).");
    for (const l of [line, msg("c1", ["t1"]), msg("gone")]) ok(!JSON.stringify(l).includes(SECRET), l.text);
  });

  // ---- ADR 0038: several sessions in one task ----
  const outFeed = join(dir, "feed.mjs");
  await esbuild.build({
    stdin: { contents: 'export * from "./story-feed"; export * from "./task-place";', resolveDir: join(root, "ui/src"), loader: "ts" },
    bundle: true, format: "esm", platform: "node", outfile: outFeed, logLevel: "silent", define: { "import.meta.env.DEV": "false" },
  });
  const { StoryFeed, groupTasks, relayText } = await import(pathToFileURL(outFeed).href);
  const TOOLS = { claude: { id: "claude", label: "Claude", informs: ["status", "story", "waits"] }, codex: { id: "codex", label: "Codex", informs: ["status"] } };
  const AT = new Date(2026, 0, 1, 10, 0).getTime();
  const sess = (id, tool, min, o = {}) => ({ ...session(id), tool: TOOLS[tool], placeId: "task:1", startedAt: AT + min * MIN, lastActivityAt: AT + min * MIN, ...o });
  const legOf = (s, from, to, o = {}) => ({ sessionId: s.id, tool: { id: s.tool.id, label: s.tool.label }, model: null, startedAt: AT + from * MIN, endedAt: to === null ? null : AT + to * MIN, partial: false, ...o });
  const task = (sessions, holderId, legs) => {
    const place = { id: "task:1", name: "relevo", branch: null, project: null, startedAt: AT, holderId, sessionIds: sessions.map((s) => s.id), legs, moreLegs: 0 };
    return groupTasks(sessions, new Map([[place.id, place]])).get("task:1");
  };
  const told = (sessionId, seq, min, o = {}) => ({ sessionId, seq, atMs: AT + min * MIN, kind: "turnEnded", sessionElapsedMs: 5 * MIN, ...o });

  await check("p6-relay", () => {
    const [cx, cl, cl2] = [sess("codex:a", "codex", 0), sess("b", "claude", 10), sess("c", "claude", 20)];
    const to = (from, holder, all = [cx, cl, cl2]) => relayText(from, task(all, holder.id, []));
    eq(to(cx, cl), "Ahora sigue Claude.");
    eq(to(cl, cx), "Ahora sigue Codex.");
    eq(to(cl, cl2), "Ahora sigue otra sesión de Claude.");
    eq(to(cl, cl), null);
    // it took the task only if it is at it: closed, quiet or done, nobody goes on
    for (const o of [{ status: "closed" }, { status: "idle" }, { status: "waiting", wait: { reason: "finished", since: AT } }]) eq(to(cx, cl, [cx, { ...cl, ...o }]), null, JSON.stringify(o));
    eq(to(cx, cl, [cx, { ...cl, status: "waiting", wait: { reason: "question", since: AT } }]), "Ahora sigue Claude.");
    eq(to(cx, cl, [cx, { ...cl, tool: undefined }]), "Ahora sigue otra sesión.");
    eq(to(cx, cl, [cx, { ...cl, tool: { id: "x", label: "X", informs: [] } }]), null, "a tool without state is not said to work");
    // the one that had it may be gone already
    eq(relayText(cx, task([cl], cl.id, [])), "Ahora sigue Claude.");
  });

  await check("p6-history", async () => {
    const a = sess("a", "claude", 0, { storyRev: 1 }), cx = sess("codex:b", "codex", 10), c = sess("c", "claude", 30, { storyRev: 1 });
    const stories = { a: [told("a", 1, 5), told("a", 2, 40)], c: [told("c", 1, 35), told("c", 2, 40, { kind: "compact", agentId: "main" })] };
    const asked = [];
    const feed = new StoryFeed(async (id) => { asked.push(id); return { entries: stories[id], partial: false }; });
    const legs = [legOf({ ...a, id: "gone" }, -20, -10, { partial: true }), legOf(a, 0, 6), legOf(cx, 10, 25), legOf(c, 30, null)];
    const t = task([a, cx, c], "c", legs);
    for (const s of [c, a]) await feed.load(s); // in any order
    feed.addLocal("c", { key: "local:x", sessionId: "c", speakerAgentId: "main", roleKey: "main", speaker: "Codex", text: "Codex: Ahora sigue Claude.", time: "ya", live: true });
    const lines = feed.taskLines(t, AT);
    eq(lines.slice(0, -1).map((l) => `${l.time} ${l.sessionId}`).join(), "09:40 gone,10:05 a,10:10 codex:b,10:35 c,10:40 a,10:40 c");
    eq(lines.at(-1).text, "Codex: Ahora sigue Claude.");
    // looked at another day, each hour says its own
    const later = AT + 24 * 60 * MIN;
    eq(feed.taskLines(t, later).slice(0, 2).map((l) => l.time).join(), "01/01 09:40,01/01 10:05");
    eq(feed.lines(a, later)[0].time, "01/01 10:05", "also in a session alone");
    eq(lines[0].text, "Claude trabajó acá; el detalle no está disponible");
    eq(lines[2].text, "Codex no informa historial");
    ok(lines.every((l) => l.live === false && l.time), "an old line without its hour");
    eq(new Set(lines.map((l) => l.key)).size, lines.length, "two lines share a key: the history would lose one");
    // one of them alone is as always
    const solo = task([a], "a", [legOf(a, 0, 6)]);
    eq(JSON.stringify(feed.taskLines(solo)), JSON.stringify(feed.lines(a)));
    // a launched one that informs no story says it too, though it has no legs
    const kid = { ...cx, launchedBy: { sessionId: "a", agentId: "main" } };
    ok(feed.taskLines(task([a, kid], "a", [legOf(a, 0, 6)])).some((l) => l.text === "Codex no informa historial"), "a launched one");
    // nothing of a session that left
    feed.forget(["a"]);
    ok(!feed.taskLines(t).some((l) => l.sessionId === "a"), "forgotten");
    eq(asked.sort().join(), "a,c");
  });

  await check("p6-history-copy", () => {
    // a copied session brings the events of its original at the same hours: they are told once
    const a = sess("a", "claude", 0), b = sess("a-copia", "claude", 1);
    const both = [{ kind: "delegated", fromAgentId: "main", toAgentId: null, toRole: "Explore" }, { kind: "delegated", fromAgentId: "main", toAgentId: null, toRole: "Explore" }];
    const feed = new StoryFeed(async () => null);
    feed.push([...both.map((k, i) => told("a", i + 1, 5, k)), told("a", 3, 6)]);
    feed.push([...both.map((k, i) => told("a-copia", i + 1, 5, k)), told("a-copia", 3, 6), told("a-copia", 4, 9)]);
    const lines = feed.taskLines(task([a, b], b.id, [legOf(a, 0, 6), legOf(b, 7, null)]));
    eq(lines.map((l) => l.key).join(), "a:1,a:2,a:3,a-copia:4", "two launches at once are two");
  });

  await check("p6-return", async () => {
    // it closed with 60 events, and the core read it again when it came back: 48, numbered from the first one
    const events = (n, from) => Array.from({ length: n }, (_, i) => told("a", i + 1, from + i / 10));
    const live = sess("a", "claude", 0, { storyRev: 60, status: "working" });
    const t = (s) => task([s, sess("codex:b", "codex", 1)], s.id, []);
    const seqs = (feed, s) => feed.taskLines(t(s), AT).filter((l) => l.sessionId === "a" && !l.key.startsWith("local")).map((l) => Number(l.key.split(":")[1]));
    let entries = events(60, 0);
    const feed = new StoryFeed(async () => entries && { entries, partial: false });
    feed.meet([live]);
    await feed.load(live);
    feed.addLocal("a", { key: "local:kept", sessionId: "a", speakerAgentId: "main", roleKey: "main", speaker: "Claude", text: "Claude: nota", time: "", live: true });
    entries = null; // the core has it no more
    feed.meet([{ ...live, status: "closed" }]);
    entries = events(48, 20);
    const back = { ...live, storyRev: 49 };
    feed.meet([back]);
    eq(feed.push([told("a", 49, 30)]).map((e) => e.seq).join(), "49", "the first thing it does is news");
    eq(await feed.load(back), true);
    eq(seqs(feed, back).join(), Array.from({ length: 48 }, (_, i) => i + 1).concat(49).join());
    ok(feed.taskLines(t(back), AT).some((l) => l.text === "Claude: nota"), "what only this window knows stays");
    // the same when only the count says it, and nothing when it just goes on
    entries = events(48, 40);
    feed.meet([{ ...back, storyRev: 48 }]);
    eq(feed.push([told("a", 49, 50)]).length, 1);
    feed.meet([{ ...back, storyRev: 50 }]);
    eq(feed.push([told("a", 49, 50), told("a", 50, 51)]).map((e) => e.seq).join(), "50");
    // it left and came back with the window hidden, and has more events than before
    entries = events(70, 80);
    const more = { ...back, storyRev: 70 };
    feed.invalidate();
    feed.meet([more]);
    eq(await feed.load(more, true), true);
    eq([seqs(feed, more).length, feed.taskLines(t(more), AT).find((l) => l.key === "a:1").time].join(), "70,11:20");
  });

  await check("p6-lost", async () => {
    // the core answers nothing for a closed one: it is said only if this window did not hear it all
    const shut = (rev) => sess("a", "claude", 0, { storyRev: rev, status: "closed" });
    const other = sess("c", "claude", 30);
    const said = async (heard, rev, o = {}) => {
      const feed = new StoryFeed(async () => null);
      feed.push(heard.map((seq) => told("a", seq, seq)));
      const s = { ...shut(rev), ...o };
      const changed = await feed.load(s);
      eq([changed, await feed.load(s, true)].join(), "true,false", "drawn once");
      return feed.taskLines(task([s, other], "c", [legOf(s, 2, 9), legOf(other, 30, null)]), AT).filter((l) => l.key.startsWith("gap")).map((l) => `${l.time} ${l.text}`).join("|");
    };
    eq(await said([], 3), "10:02 Sin historial de Claude: esa sesión ya se cerró");
    eq(await said([2, 3], 3), "10:02 Historial incompleto de Claude: esa sesión ya se cerró");
    eq(await said([1, 2, 3], 3), "", "all of it was heard live");
    eq(await said([], 0), "", "it never said anything");
    eq(await said([], 3, { status: "working" }), "", "one that goes on may answer later");
    const long = Array.from({ length: 200 }, (_, i) => 51 + i);
    eq(await said(long, 250), "", "the core keeps no more than the last ones either");
    eq(await said(long.slice(1), 250), "10:02 Historial incompleto de Claude: esa sesión ya se cerró");
    // it answers again, and there is nothing to say
    let view = null;
    const feed = new StoryFeed(async () => view);
    await feed.load(shut(1));
    view = { entries: [told("a", 1, 5)], partial: false };
    eq(await feed.load(shut(1), true), true);
    ok(!feed.taskLines(task([shut(1), other], "c", []), AT).some((l) => l.key.startsWith("gap")));
  });

  await check("p6-no-main", () => {
    const s = { ...sess("codex:a", "codex", 0), agents: [] };
    ok(chatLine(told("codex:a", 1, 5), s).text.startsWith("Codex: "), "a session without its Main speaks with its tool");
  });

  // a launch that came without its agent is completed when the history names it, and it is not said twice
  const spawn = (toAgentId, o = {}) => ({ sessionId: "s", seq: 1, atMs: T0, kind: "delegated", fromAgentId: "main", toAgentId, toRole: "general-purpose", ...o });
  let entries = [spawn("a1")];
  const feed = new StoryFeed(async () => ({ entries }));
  const live = feed.push([spawn(null)]).length;
  const again = feed.push([spawn(null)]).length;
  const changed = await feed.load({ id: "s", storyRev: 1 });
  const same = await feed.load({ id: "s", storyRev: 2 });
  entries = [spawn(null)];
  const back = await feed.load({ id: "s", storyRev: 3 });
  await check("feed-completed", () => {
    eq(live, 1, "said once");
    eq(again, 0, "not said again");
    eq(changed, true, "the history changed");
    eq(same, false, "nothing new");
    eq(back, false, "a known agent is not lost");
    eq(feed.push([spawn("a1")]).length, 0, "naming it later is not a new event");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
