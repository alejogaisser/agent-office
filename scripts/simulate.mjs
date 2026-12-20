#!/usr/bin/env node
// Writes synthetic Claude Code sessions into a temp "claude dir" so the app can be
// exercised without real sessions. No dependencies.
//
//   node scripts/simulate.mjs --root <dir> --scenario static|basic|spawn|multi|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst|stale|tasks|v4-demo|islas|context
//        [--subs 4] [--sessions 5] [--idle] [--minutes 10] [--rate 20] [--seconds 600]
//        basic:              [--hold <s>]  keep the registry file alive s seconds after end of turn
//        waiting:            [--quiet] [--question-age <s>] [--answer-after 180]   (prints C_PID; C has its own process)
//        waiting-background: [--bg-seconds 60] [--no-resume]
//        waiting-finished:   [--reason finished|question|permission] [--age <s>] [--reply-after <s>]
//                            [--no-registry] [--distractors] [--seconds 4000]
//        waiting-readonly:   [--command-length 320] [--malformed] [--seconds 600]   (prints CMD_LEN)
//        waiting-permission: [--answer-after <s>] [--seconds 600]   (A busy, B waits for permission 3 s in; prints CHECK AC7)
//        waiting-burst:      [--spread 2.5] [--seconds 300]   (A works; P1..P3 wait for permission within --spread s; prints T0 and CHECK AC9b end)
//        timeline:           [--seconds 600]   (session TL: architect launch, Edit, Bash, report, API error, five_hour rejection, compaction;
//                            prints EXPECT report120 / cmd60 / resets and CHECK AC19)
//        timeline-new:       [--step-file <file> | --gap 30] [--seconds 1800]   (session A: phase 0 now, phase 1 and 2 each after <file> exists,
//                            which is deleted when consumed; prints PHASE n done)
//        stale:              [--flip 120] [--stale-minutes 60] [--revive <s>] [--only-stale] [--seconds 1800]
//                            (F works, Q asks 2 h ago, T finished 25 min ago, V turns stale after --flip s, O finished 90 min ago, P busy and quiet
//                            150 min, X finished 10 min ago without registry; prints READY stale, EXPECT listed/stale, CHECK flip and CHECK revive)
//        timeline-big:       [--seconds 600]   (session Big: about 9 MiB transcript with backdated lines; prints EXPECT partial HH:MM and READY)
//        metrics:            --usage-out <dir>   (S8, static, no registry, no hold: M1, M3 and M4 in one project, M2 and its subagent in another, plus
//                            usage.1.log and usage.log in <dir>, all at fixed times at -03:00 on 2026-11-02..04; prints EXPECT metrics, EXPECT metrics-utc and COMMAND)
//
//        usage-climb:        [--threshold 80|60] [--gap <s>] [--at <iso>]   (S6 AC15: one session at threshold-10 %; --gap appends the two increases, +150000 and +50000, gap s apart)
//        usage-ranking, flow-basic, flow-nested, flow-main-only, tokens-causes:   [--at <iso>]   (S6 AC17, S7 AC32 to AC34; static, one scenario per root, times relative to --at)
//
//        control:            --step a|b [--perm] [--then-answer <s>] [--kill-hook] [--kill-after 3] [--no-app] [--settings <file>] [--index 0] [--seconds 120]
//                            (S13: reads the hook installed in <root>/settings.json (or --settings), writes the question (a: 3 options; b: 2 questions,
//                            the second multiSelect) or, with --perm, a Bash permission to the transcript and runs the hook with the stdin Claude Code
//                            would send. Prints WRITE ask|perm <x> <epoch-ms>, HOOK-END <x> exit=<n> ms=<dur> out=<json|"">, EXPECT answers-<x> <json>
//                            and MATCH. When the hook answered, the tool_result follows; when it released, --then-answer <s> writes it after s seconds
//                            (answered in Claude); --kill-hook kills the hook after --kill-after s and writes an interrupted tool_result.
//                            --no-app only runs the hook (no transcript, no registry), to time it. Without a hook installed it prints NO-HOOK,
//                            writes the question anyway and keeps the session alive.)
//        perm:               --tool bash|bash300|write|edit|multiedit|webfetch|mcp|inject|huge|ask|plan [--sub] [--count 2] [--registry-first]
//                            [--decide-in-claude <s>] [--then-answer <s>] [--kill-hook] [--kill-after 3] [--no-app] [--settings <file>] [--index 0] [--seconds 120]
//                            (S14: writes a permission to the transcript (with --sub: the Agent call in Main and the tool in the subagent's transcript) and
//                            the registry as `waiting`, and runs the installed PermissionRequest hook with the stdin of the docs (no tool_use_id; with --sub,
//                            agent_id and agent_type). --registry-first writes the registry 400 ms before the line. Prints WRITE perm <x> <epoch-ms>,
//                            CMD <x> <len>, EXPECT allow-<x> <json>, EXPECT deny-<x> <json>, HOOK-END <x> exit=<n> ms=<dur> out=<json|"">, MATCH <x> allow|deny|none.
//                            Then it writes what Claude would do: the result, the rejection or, with --decide-in-claude <s>, kills the hook after s seconds
//                            and writes the decision. --no-app only runs the hook, to time it.)
//        tasks:              [--kind tasks|todo|plan|subagents|mixed|none] [--phase-seconds 8] [--hold [<s>]] [--seconds 600]
//                            (S20: session «Sim Tasks» whose step list moves through phases, one every --phase-seconds; step text is SUBJ-n.
//                            tasks: TaskCreate x5, then updates (task 4 deleted); todo: TodoWrite lists; plan: update_plan list/advance/done+start/new list;
//                            subagents: 3 launched, 1 returned; mixed: subagents, TodoWrite, update_plan, update_plan with no items; none: Main only.
//                            Prints PHASE <n> <what> (n from 0) and, after each write, EXPECT tasks <c>/<t> <percent> in_progress=<id|none> or
//                            EXPECT source <plan|todo|tasks|subagents>. --hold keeps the session alive after the last phase (default --seconds).)
//        v4-demo:            [--hold [<s>]] [--phase-seconds 8] [--with-hook] [--long | --partial] [--settings <file>] [--seconds 600]
//                            (S21: the state the v4 dashboard is checked with, in 3 phases, one every --phase-seconds. Session «Rediseño legibilidad»
//                            (project agent-office) has an update_plan list «Analizar, Planificar, Ejecutar, Revisar, Finalizar» and 4 subagents on the
//                            Software floor; «Paleta actual» asks a question; «Script de backups» is idle. PHASE 0: list, 1st step in progress, architect
//                            working. PHASE 1: architect returned, step 2. PHASE 2 (final): engineer returned, step 3 (2/5 40), a test engineer works with
//                            a Bash permission pending, a debugger is idle, and the question is asked. --with-hook runs the installed PermissionRequest and
//                            PreToolUse hooks (as perm --sub and control --step a), so both cards stay interactive until the hook timeout.
//                            --long: a 12-step list, 5 completed and the 6th in progress. --partial: Task tools with one update to the unseen id 7.
//                            Prints PHASE <n> <what> (n from 0) and EXPECT tasks <c>/<t> <percent> in_progress=<id|none>.)
//        islas:              [--hold [<s>]] [--speed 1] [--phase-seconds 6] [--with-resume] [--revive <s>] [--revive-meta <s>] [--answer] [--with-history [--history-mb <n>]] [--repeat] [--seconds 600]
//                            (Fase 1: «Sim Islas» (busy, a 4-step list) in 6 phases, one every phase-seconds/speed: P1 Main launches the architect
//                            (foreground); P2 it returns; P3 Main launches the coder WITHOUT run_in_background and the result is «Async agent
//                            launched», the meta says requestShape background; P4 the coder launches the tester (depth 2) and passes 100k counted
//                            tokens; P5 the tester returns to the coder and the coder hands back; P6 Main asks a question. --answer adds the
//                            user's answer and the end of the turn (needed for the AC that read turn-end and session-elapsed). Also «Sim Pausa»,
//                            finished 20 min ago. --with-resume adds «Sim Reanudada» (finished 3 h ago, 7 lines without a time). --revive <s>
//                            writes new timed activity to «Sim Pausa» after s seconds; --revive-meta <s> writes 7 lines without a time.
//                            Prints PHASE n and EXPECT arch-worked, step1..step3, bg-start, milestone, bg-end, question, turn-end, session-elapsed,
//                            resume-first, resume-end, and CHECK revive / CHECK revive-meta.
//                            Fase 1.1: --with-history adds «Sim Historia», with a recent Main and 10 finished subagents (roles alternate architect /
//                            engineer / test-engineer): subagent i starts 2 h ago + i x 5 min, reports (i+1)x1000 in and 500 out, ends 3 min later, and its
//                            file time is its end; --history-mb n pads each file to about n MB with lines without usage. Prints
//                            EXPECT hist <agentId> start=<ms> end=<ms> tokens=<counted> for the 8 newest and EXPECT hist-archived 2.
//                            --repeat (implies --answer) calls each role a second time: P7 a new prompt and Main launches the architect #2; P8 it
//                            returns and Main launches the coder #2 in the foreground, which launches the tester #2; P9 the tester #2 returns to the
//                            coder #2, the coder #2 returns to Main and the turn ends. Prints EXPECT repeat arch2|coder2|tester2 <agentId>.)
//        context:            [--gap 8] [--hold [<s>]] [--seconds 600]   (N3: one session whose Main reports its prompt size in 7 phases, one every gap s:
//                            claude-sonnet-4-5 at 61 %, 75 %, 90 %; a <synthetic> message with usage 0 (still 90 %); compact_boundary (no line); 9 %;
//                            then claude-opus-5-5 with 245002 tokens. Prints PHASE n EXPECT context=<text|none>, then READY.)
//        settings-diff:      --orig <file> --new <file>   (S13: needs no --root; prints SETTINGS-DIFF added= userHooksIntact= outsideIdentical= types=)
//
// Run the app with AGENT_OFFICE_CLAUDE_DIR=<dir>. Prints `WRITE <iso> <what>` per write.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) {
      const next = all[i + 1];
      acc.push([a.slice(2), next && !next.startsWith("--") ? next : true]);
    }
    return acc;
  }, []),
);
const root = args.root;
const scenario = args.scenario ?? "basic";

// ---- S13: settings-diff (no --root, no session) ----------------------------------------
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
const isOurGroup = (g) => Array.isArray(g?.hooks) && g.hooks.some((h) => h?.args?.[0] === "--ao-control-hook");
function settingsDiff() {
  if (typeof args.orig !== "string" || typeof args.new !== "string") {
    console.error("usage: simulate.mjs --scenario settings-diff --orig <file> --new <file>");
    process.exit(2);
  }
  const orig = readJson(args.orig);
  const next = readJson(args.new);
  const events = Object.entries(next.hooks ?? {}).filter(([, a]) => Array.isArray(a));
  const ours = events.flatMap(([, a]) => a.filter(isOurGroup));
  const types = [...new Set(ours.flatMap((g) => g.hooks.map((h) => h.type)))].sort().join(",");
  let userHooksIntact = true;
  for (const [ev, arr] of Object.entries(orig.hooks ?? {})) {
    if (canon((next.hooks?.[ev] ?? []).filter((g) => !isOurGroup(g))) !== canon(arr)) userHooksIntact = false;
  }
  // the rest of the file, once our groups (and the events or `hooks` they created) are out
  const rest = JSON.parse(JSON.stringify(next));
  if (rest.hooks && typeof rest.hooks === "object") {
    for (const [ev, arr] of Object.entries(rest.hooks)) {
      if (!Array.isArray(arr)) continue;
      const kept = arr.filter((g) => !isOurGroup(g));
      if (kept.length === 0 && kept.length !== arr.length && !(ev in (orig.hooks ?? {}))) delete rest.hooks[ev];
      else rest.hooks[ev] = kept;
    }
    if (Object.keys(rest.hooks).length === 0 && !("hooks" in orig)) delete rest.hooks;
  }
  const outsideIdentical = canon(rest) === canon(orig);
  console.log(`SETTINGS-DIFF added=${ours.length} userHooksIntact=${userHooksIntact} outsideIdentical=${outsideIdentical} types=${types}`);
}
if (scenario === "settings-diff") {
  settingsDiff();
  process.exit(0);
}

if (!root || typeof root !== "string") {
  console.error("usage: simulate.mjs --root <dir> --scenario static|basic|spawn|multi|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst|stale|timeline|timeline-new|timeline-big|metrics|usage-climb|usage-ranking|flow-basic|flow-nested|flow-main-only|tokens-causes|control|settings-diff|tasks|v4-demo|islas|context");
  process.exit(2);
}
const projectsDir = path.join(root, "projects");
const sessionsDir = path.join(root, "sessions");
fs.mkdirSync(projectsDir, { recursive: true });
fs.mkdirSync(sessionsDir, { recursive: true });

const registryFiles = [];
const iso = (at) => new Date(at ?? Date.now()).toISOString();
const log = (what) => console.log(`WRITE ${iso()} ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let counter = 0;
const uid = (p) => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}`;

function cleanup() {
  for (const f of registryFiles) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
}
process.on("exit", cleanup);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));

// ---- line builders -------------------------------------------------------
const usage = (o = 5) => ({ input_tokens: 10, output_tokens: o, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 });
const toolUse = (id, name, input, stop = "tool_use", at) =>
  JSON.stringify({
    type: "assistant",
    timestamp: iso(at),
    message: { id: uid("msg"), model: "sim-model", stop_reason: stop, usage: usage(), content: [{ type: "tool_use", id, name, input }] },
  });
const toolResult = (id, text = "ok", at) =>
  JSON.stringify({
    type: "user",
    timestamp: iso(at),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  });
const userPrompt = (cwd, text = "simulated prompt", at) =>
  JSON.stringify({ type: "user", timestamp: iso(at), cwd, gitBranch: "main", message: { role: "user", content: text } });
const endTurn = (at) =>
  JSON.stringify({
    type: "assistant",
    timestamp: iso(at),
    message: { id: uid("msg"), model: "sim-model", stop_reason: "end_turn", usage: usage(), content: [{ type: "text", text: "done" }] },
  });
const DEFAULT_QUESTION = {
  question: "Which option do you prefer?",
  header: "Option",
  multiSelect: false,
  options: [
    { label: "Option A", description: "The first one" },
    { label: "Option B", description: "The second one" },
    { label: "Option C", description: "The third one" },
  ],
};
/** AskUserQuestion tool_use with the given `questions` (any JSON). `ageSec` backdates the timestamp. */
const askQuestions = (id, questions, ageSec = 0) =>
  JSON.stringify({
    type: "assistant",
    timestamp: new Date(Date.now() - ageSec * 1000).toISOString(),
    message: {
      id: uid("msg"),
      model: "sim-model",
      stop_reason: "tool_use",
      usage: usage(),
      content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions } }],
    },
  });
/** AskUserQuestion tool_use (3 options). */
const askQuestion = (id, ageSec = 0) => askQuestions(id, [DEFAULT_QUESTION], ageSec);
/** The user's answer: the tool_result of the question. */
const answer = (id) => toolResult(id, "User has answered your questions: Option A");
const stopHook = (at) => JSON.stringify({ type: "system", subtype: "stop_hook_summary", timestamp: iso(at) });

const ROLES = [
  ["gaisser-agents:software-architect", "Plan the change"],
  ["gaisser-agents:software-engineer", "Implement the plan"],
  ["gaisser-agents:software-test-engineer", "Verify the build"],
  ["gaisser-agents:software-debugger", "Find the bug"],
  ["Explore", "Look around"],
  ["gaisser-agents:software-docs-writer", "Write the docs"],
];

function append(file, lines, what) {
  fs.appendFileSync(file, lines.join("\n") + "\n");
  log(what);
}

/** `pid` is the process the registry file points at; `registry: false` writes no registry file. */
function makeSession(index, name, { pid = process.pid, registry = "busy", display, project, startedAgo } = {}) {
  const cwd = `C:\\sim\\${project ?? name}`;
  const slug = cwd.replace(/[^A-Za-z0-9]/g, "-");
  const sid = `00000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`;
  const dir = path.join(projectsDir, slug);
  fs.mkdirSync(path.join(dir, sid, "subagents"), { recursive: true });
  const main = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(main, userPrompt(cwd) + "\n");
  const regFile = path.join(sessionsDir, `${process.pid}${index === 0 ? "" : String(index).padStart(3, "0")}.json`);
  const s = { sid, cwd, name, index, pid, regFile, main, subDir: path.join(dir, sid, "subagents"), subs: [], display: display ?? `Sim ${name}`, startedAgo: startedAgo ?? index * 60000 };
  if (registry) {
    fs.writeFileSync(
      regFile,
      JSON.stringify({ pid, sessionId: sid, cwd, name: s.display, status: registry, startedAt: Date.now() - s.startedAgo, updatedAt: Date.now() }),
    );
    registryFiles.push(regFile);
  }
  return s;
}

/** Rewrites the registry file of a session with a new status and updatedAt. */
function setRegistry(s, status) {
  fs.writeFileSync(
    s.regFile,
    JSON.stringify({ pid: s.pid, sessionId: s.sid, cwd: s.cwd, name: s.display, status, startedAt: Date.now() - s.startedAgo, updatedAt: Date.now() }),
  );
  if (!registryFiles.includes(s.regFile)) registryFiles.push(s.regFile);
  log(`registry ${s.name} ${status}`);
}

/** Spawns a foreground (or background) subagent: parent tool_use + subagent files. */
function spawnSub(s, i, { idle = false, background = false, role, sleepy = false } = {}) {
  const [type, desc] = role ?? ROLES[i % ROLES.length];
  const agentId = `a${String(i).padStart(3, "0")}${Math.random().toString(16).slice(2, 8)}`;
  const toolUseId = uid("toolu");
  append(
    s.main,
    [toolUse(toolUseId, "Agent", { subagent_type: type, description: desc, prompt: "simulated", run_in_background: background })],
    `parent spawn ${agentId}`,
  );
  fs.writeFileSync(
    path.join(s.subDir, `agent-${agentId}.meta.json`),
    JSON.stringify({ agentType: type, description: desc, toolUseId, spawnDepth: 1 }),
  );
  const file = path.join(s.subDir, `agent-${agentId}.jsonl`);
  // sleepy: present but quiet, its only line is old, so the core shows it as sleeping (not done, not working)
  const body = [userPrompt(s.cwd, "simulated sub prompt", sleepy ? Date.now() - 10 * 60000 : undefined)];
  const readId = uid("toolu");
  if (!sleepy) body.push(idle ? endTurn() : toolUse(readId, "Read", { file_path: `src/file${i}.ts` }));
  append(file, body, `subagent ${agentId} (${type})`);
  s.subs.push({ agentId, file, toolUseId, readId: idle || sleepy ? null : readId });
  return s.subs[s.subs.length - 1];
}

async function staticScenario() {
  const sessions = Number(args.sessions ?? 5);
  const subs = Number(args.subs ?? 4);
  const idle = args.idle === true;
  for (let n = 0; n < sessions; n++) {
    const s = makeSession(n, `static${n}`);
    for (let i = 0; i < subs; i++) spawnSub(s, i, { idle: idle || !(n === 0 && i === 0) });
    // main: working only in session 0 unless --idle
    if (idle || n > 0) append(s.main, [endTurn(), stopHook()], `main ${n} idle`);
    else append(s.main, [toolUse(uid("toolu"), "Bash", { command: "npm test" })], `main ${n} running`);
  }
  console.log("READY static");
  setInterval(() => {}, 1 << 30); // keep the process (and its registry files) alive
  await new Promise(() => {});
}

async function basicScenario(s, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const id = uid("toolu");
    append(s.main, [toolUse(id, "Edit", { file_path: "src/app.ts", old_string: "a", new_string: "b" })], "main edit");
    await sleep(1500);
    append(s.main, [toolResult(id)], "main edit result");
    await sleep(1500);
  }
  append(s.main, [endTurn(), stopHook()], "main end of turn");
}

async function spawnScenario() {
  const s = makeSession(0, "spawn");
  console.log("READY spawn");
  await sleep(3000);
  for (let i = 0; i < 4; i++) {
    const sub = spawnSub(s, i);
    await sleep(3000);
    append(s.main, [toolResult(sub.toolUseId)], `parent result for ${sub.agentId}`);
    await sleep(1500);
  }
  append(s.main, [endTurn(), stopHook()], "main end of turn");
  await sleep(2000);
}

async function multiScenario() {
  const ss = [0, 1, 2].map((n) => makeSession(n, `multi${n}`));
  ss.forEach((s, n) => {
    for (let i = 0; i < n; i++) spawnSub(s, i);
  });
  console.log("READY multi");
  for (let k = 0; k < 20; k++) {
    for (const s of ss) {
      const id = uid("toolu");
      append(s.main, [toolUse(id, "Grep", { pattern: "TODO", path: "src" })], `${s.sid} grep`);
      await sleep(700);
      append(s.main, [toolResult(id)], `${s.sid} grep result`);
    }
    await sleep(1000);
  }
}

async function soakScenario() {
  const minutes = Number(args.minutes ?? 10);
  const rate = Number(args.rate ?? 20);
  const s = makeSession(0, "soak");
  const sub = spawnSub(s, 0);
  console.log("READY soak");
  const end = Date.now() + minutes * 60000;
  const big = "x".repeat(50 * 1024);
  let n = 0;
  while (Date.now() < end) {
    const tickStart = Date.now();
    const batch = [];
    for (let i = 0; i < Math.ceil(rate / 2); i++) {
      const id = uid("toolu");
      batch.push(toolUse(id, n % 2 ? "Read" : "Bash", n % 2 ? { file_path: `src/f${n}.ts` } : { command: `echo ${n}` }));
      batch.push(toolResult(id, Math.random() < 0.05 ? big : "ok"));
      n++;
    }
    // `rate` lines per second: each iteration above writes 2 lines, so halve the pairs
    fs.appendFileSync(n % 3 === 0 ? sub.file : s.main, batch.slice(0, rate).join("\n") + "\n");
    if (n % (rate * 5) < rate) log(`soak batch n=${n}`);
    await sleep(Math.max(0, 1000 - (Date.now() - tickStart)));
  }
  append(s.main, [endTurn(), stopHook()], "soak end");
}

const hold = async (seconds) => {
  // keep the process (and its registry files) alive
  await sleep(seconds * 1000);
};

/** Session A: software architect, 2 coders, product spec, content writer; B and C are main-only. */
async function multiTeamScenario() {
  const [a, b, c] = [0, 1, 2].map((n) => makeSession(n, `team${n}`));
  const arch = ["gaisser-agents:software-architect", "Plan the change"];
  const coder = ["gaisser-agents:software-engineer", "Implement the plan"];
  spawnSub(a, 0, { role: arch });
  spawnSub(a, 1, { role: coder });
  spawnSub(a, 2, { role: coder });
  spawnSub(a, 3, { role: ["gaisser-agents:product-spec", "Write the spec"] });
  spawnSub(a, 4, { role: ["gaisser-agents:content-writer", "Draft the post"] });
  append(a.main, [toolUse(uid("toolu"), "Bash", { command: "npm test" })], "A main running");
  append(b.main, [endTurn(), stopHook()], "B main idle");
  append(c.main, [toolUse(uid("toolu"), "Grep", { pattern: "TODO" })], "C main grep");
  console.log("READY multi-team");
  await hold(Number(args.seconds ?? 600));
}

/** Main spawns an architect, which later returns to main (spawn walk, then handback walk). */
async function walkScenario() {
  const s = makeSession(0, "walk");
  append(s.main, [toolUse(uid("toolu"), "Bash", { command: "npm test" })], "main running");
  console.log("READY walk");
  await sleep(10000);
  for (let k = 0; k < 3; k++) {
    const sub = spawnSub(s, 0, { role: ["gaisser-agents:software-architect", "Plan the change"] });
    await sleep(10000);
    append(s.main, [toolResult(sub.toolUseId)], `parent result for ${sub.agentId}`);
    await sleep(10000);
  }
  await hold(Number(args.seconds ?? 60));
}

/** Product spec returns, then main spawns a software architect within 60 s (cross-floor relay). */
async function relayScenario() {
  const s = makeSession(0, "relay");
  append(s.main, [toolUse(uid("toolu"), "Bash", { command: "npm test" })], "main running");
  console.log("READY relay");
  await sleep(10000);
  for (let k = 0; k < 2; k++) {
    const p = spawnSub(s, 0, { role: ["gaisser-agents:product-spec", "Write the spec"] });
    await sleep(8000);
    append(s.main, [toolResult(p.toolUseId)], `product returned ${p.agentId}`);
    await sleep(6000);
    const a = spawnSub(s, 1, { role: ["gaisser-agents:software-architect", "Plan the change"] });
    await sleep(10000);
    append(s.main, [toolResult(a.toolUseId)], `architect returned ${a.agentId}`);
    await sleep(12000);
  }
  await hold(Number(args.seconds ?? 60));
}

/** 12 people on the Software floor: 4 coders plus one of each of 8 other roles. */
async function overflowScenario() {
  const s = makeSession(0, "overflow");
  append(s.main, [toolUse(uid("toolu"), "Bash", { command: "npm test" })], "main running");
  const roles = ["software-engineer", "software-engineer", "software-engineer", "software-engineer", "software-architect", "software-test-engineer", "software-debugger", "software-code-reviewer", "software-security-reviewer", "software-performance-reviewer", "software-db-engineer", "software-devops"];
  roles.forEach((r, i) => spawnSub(s, i, { role: [`gaisser-agents:${r}`, `Task ${i}`] }));
  console.log("READY overflow");
  await hold(Number(args.seconds ?? 600));
}

/** A, B and C: A keeps working, B asks a question, C ends its turn at t0+60 s. */
async function waitingScenario() {
  // C runs under its own process so the check can stop it (AC6): its registry file points at the child.
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1<<30)"], { stdio: "ignore" });
  process.on("exit", () => child.kill());
  const [a, b] = ["A", "B"].map((n, i) => makeSession(i, n));
  const c = makeSession(2, "C", { pid: child.pid });
  console.log(`C_PID ${child.pid}`);
  const quiet = args.quiet === true;
  const questionAge = Number(args["question-age"] ?? 0);
  const answerAfter = Number(args["answer-after"] ?? 180);
  const seconds = Number(args.seconds ?? 600);
  const cPending = uid("toolu");
  append(c.main, [toolUse(cPending, "Bash", { command: "npm test" })], "C main running");
  const t0 = Date.now();
  console.log(`READY waiting`);
  console.log(`T0 ${new Date(t0).toISOString()}`);
  const qid = uid("toolu");
  append(b.main, [askQuestion(qid, questionAge)], "B asked a question");
  setRegistry(b, "waiting");
  const runA = async () => {
    if (quiet) {
      append(a.main, [toolUse(uid("toolu"), "Bash", { command: "npm run dev" })], "A main running");
      return;
    }
    while (Date.now() < t0 + seconds * 1000) {
      const id = uid("toolu");
      append(a.main, [toolUse(id, "Edit", { file_path: "src/app.ts", old_string: "a", new_string: "b" })], "A edit");
      await sleep(1500);
      append(a.main, [toolResult(id)], "A edit result");
      await sleep(1500);
    }
  };
  const runC = async () => {
    await sleep(Math.max(0, t0 + 60000 - Date.now()));
    append(c.main, [toolResult(cPending), endTurn(), stopHook()], "C main end of turn");
    setRegistry(c, "idle");
  };
  const runB = async () => {
    await sleep(Math.max(0, t0 + 90000 - Date.now()));
    console.log(`CHECK AC1 ${iso()}`);
    if (quiet) return;
    await sleep(Math.max(0, t0 + answerAfter * 1000 - Date.now()));
    append(b.main, [answer(qid)], "B answered");
    setRegistry(b, "busy");
    console.log(`CHECK AC6 Stop-Process -Id ${child.pid}`);
  };
  await Promise.all([runA(), runB(), runC(), sleep(seconds * 1000)]);
}

/** Main ends its turn while a background subagent works; the subagent ends; Main closes again. */
async function waitingBackgroundScenario() {
  const s = makeSession(0, "bg");
  const bgSeconds = Number(args["bg-seconds"] ?? 60);
  const resume = args["no-resume"] !== true;
  const seconds = Number(args.seconds ?? 600);
  const sub = spawnSub(s, 0, { background: true, role: ["gaisser-agents:software-engineer", "Background work"] });
  append(s.main, [toolResult(sub.toolUseId, "Async agent launched")], "parent got async launch");
  const t0 = Date.now();
  console.log("READY waiting-background");
  append(s.main, [endTurn(), stopHook()], "main end of turn (background sub working)");
  let pending = sub.readId;
  while (Date.now() < t0 + bgSeconds * 1000) {
    if (pending) append(sub.file, [toolResult(pending)], "sub result");
    pending = uid("toolu");
    append(sub.file, [toolUse(pending, "Read", { file_path: "src/bg.ts" })], "sub read");
    await sleep(Math.min(5000, Math.max(0, t0 + bgSeconds * 1000 - Date.now())));
  }
  append(sub.file, [...(pending ? [toolResult(pending)] : []), endTurn()], "subagent done");
  if (resume) {
    await sleep(2000);
    append(s.main, [userPrompt(s.cwd, "<task-notification>background agent finished</task-notification>")], "main task notice");
    await sleep(1000);
    append(s.main, [endTurn(), stopHook()], "main final close");
    setRegistry(s, "idle");
  }
  await hold(seconds);
}

const MIN_MS = 60000;

/** One session whose wait is written at once with a backdated clock: finished, question or permission. */
async function waitingFinishedScenario() {
  const reason = String(args.reason ?? "finished");
  if (!["finished", "question", "permission"].includes(reason)) {
    console.error("--reason must be finished|question|permission");
    process.exit(2);
  }
  const age = Number(args.age ?? 0);
  const replyAfter = args["reply-after"] === undefined ? null : Number(args["reply-after"]);
  const withRegistry = args["no-registry"] !== true;
  const seconds = Number(args.seconds ?? 4000);
  const startedAt = Date.now();
  const base = startedAt - age * 1000;
  const c = makeSession(0, "C", { registry: false });
  const id = uid("toolu");
  const lines = [userPrompt(c.cwd, "simulated prompt", base - 5000)];
  if (reason === "finished") lines.push(endTurn(base), stopHook(base + 100));
  else if (reason === "question") lines.push(askQuestions(id, [DEFAULT_QUESTION], age));
  else lines.push(toolUse(id, "Bash", { command: "npm test" }, "tool_use", base));
  fs.writeFileSync(c.main, lines.join("\n") + "\n");
  if (age > 0) fs.utimesSync(c.main, new Date(base), new Date(base));
  log(`C ${reason} (age ${age}s)`);
  if (withRegistry) setRegistry(c, reason === "permission" ? "waiting" : "idle");
  if (args.distractors === true) {
    const d = makeSession(1, "D", { registry: false });
    fs.writeFileSync(d.main, [userPrompt(d.cwd, "simulated prompt", startedAt - 301 * MIN_MS), endTurn(startedAt - 300 * MIN_MS), stopHook(startedAt - 300 * MIN_MS + 100)].join("\n") + "\n");
    fs.utimesSync(d.main, new Date(startedAt - 300 * MIN_MS), new Date(startedAt - 300 * MIN_MS));
    setRegistry(d, "idle");
    const e = makeSession(2, "E", { registry: false });
    fs.writeFileSync(e.main, userPrompt(e.cwd, "simulated prompt", startedAt - 45 * MIN_MS) + "\n");
    fs.utimesSync(e.main, new Date(startedAt - 45 * MIN_MS), new Date(startedAt - 45 * MIN_MS));
    setRegistry(e, "idle");
  }
  console.log("READY waiting-finished");
  console.log(`T0 ${iso(base)}`);
  for (const [label, sec] of [["45min", 2700], ["61min", 3660]]) {
    setTimeout(() => console.log(`CHECK AC54 ${label} ${iso()}`), Math.max(0, base + sec * 1000 - Date.now()));
  }
  if (replyAfter !== null) {
    await sleep(replyAfter * 1000);
    const reply = reason === "finished" ? userPrompt(c.cwd, "reply from the user") : reason === "question" ? answer(id) : toolResult(id);
    append(c.main, [reply], "C replied");
    if (withRegistry) setRegistry(c, "busy");
  }
  await hold(seconds);
}

/** Read-only cards: Q1 (3 options), Q2 (2 questions, one multi-select), P (Bash command), optional Q3 (malformed). */
async function waitingReadonlyScenario() {
  const want = Math.max(1, Number(args["command-length"] ?? 320));
  const seconds = Number(args.seconds ?? 600);
  const q1 = makeSession(0, "Q1");
  const q2 = makeSession(1, "Q2");
  const p = makeSession(2, "P");
  append(q1.main, [askQuestion(uid("toolu"))], "Q1 asked a question (3 options)");
  setRegistry(q1, "waiting");
  const second = {
    question: "Which extras do you want?",
    header: "Extras",
    multiSelect: true,
    options: ["Docs", "Tests", "Benchmarks", "Changelog"].map((label) => ({ label, description: `Include ${label}` })),
  };
  append(q2.main, [askQuestions(uid("toolu"), [DEFAULT_QUESTION, second])], "Q2 asked 2 questions");
  setRegistry(q2, "waiting");
  const head = "echo START ";
  const tail = ` && echo END-${want}`;
  const command = head + "x".repeat(Math.max(0, want - head.length - tail.length)) + tail;
  append(p.main, [toolUse(uid("toolu"), "Bash", { command, description: "long command" })], `P asked permission (${command.length} chars)`);
  setRegistry(p, "waiting");
  if (args.malformed === true) {
    const q3 = makeSession(3, "Q3");
    append(q3.main, [askQuestions(uid("toolu"), "oops")], "Q3 asked a malformed question");
    setRegistry(q3, "waiting");
  }
  console.log(`CMD_LEN ${command.length}`);
  console.log("READY waiting-readonly");
  await hold(seconds);
}

/** A is busy with a pending Read (something to select); B then waits for permission on a Bash command. */
async function waitingPermissionScenario() {
  const seconds = Number(args.seconds ?? 600);
  const answerAfter = args["answer-after"] === undefined ? null : Number(args["answer-after"]);
  const a = makeSession(0, "A");
  const b = makeSession(1, "B");
  append(a.main, [toolUse(uid("toolu"), "Read", { file_path: "src/a.ts" })], "A main running");
  console.log("READY waiting-permission");
  await sleep(3000);
  const id = uid("toolu");
  append(b.main, [toolUse(id, "Bash", { command: "echo SECRET-CMD-AC7 > C:\sim\secret\out.txt" })], "B asked permission");
  setRegistry(b, "waiting");
  console.log(`CHECK AC7 ${iso()}`);
  if (answerAfter !== null) {
    await sleep(answerAfter * 1000);
    append(b.main, [toolResult(id)], "B permission answered");
    setRegistry(b, "busy");
  }
  await hold(seconds);
}

/** A works with a delta every 1.5 s; P1..P3 enter permission waits at t0, t0+spread/2, t0+spread. */
async function waitingBurstScenario() {
  const seconds = Number(args.seconds ?? 300);
  const spread = Number(args.spread ?? 2.5) * 1000;
  const a = makeSession(0, "A");
  const ps = [1, 2, 3].map((i) => makeSession(i, `P${i}`));
  console.log("READY waiting-burst");
  const t0 = Date.now();
  console.log(`T0 ${new Date(t0).toISOString()}`);
  const runA = async () => {
    while (Date.now() < t0 + seconds * 1000) {
      const id = uid("toolu");
      append(a.main, [toolUse(id, "Edit", { file_path: "src/app.ts", old_string: "a", new_string: "b" })], "A edit");
      await sleep(1500);
      append(a.main, [toolResult(id)], "A edit result");
      await sleep(1500);
    }
  };
  const runP = async (p, k) => {
    await sleep(Math.max(0, t0 + (k * spread) / 2 - Date.now()));
    append(p.main, [toolUse(uid("toolu"), "Bash", { command: "echo burst" })], `P${k + 1} asked permission`);
    setRegistry(p, "waiting");
  };
  await Promise.all([runA(), ...ps.map(runP), sleep(seconds * 1000)]);
  console.log(`CHECK AC9b end ${iso()}`);
}

const hm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const compactBoundary = (at) => JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: iso(at) });
const apiError = (at) => JSON.stringify({ type: "system", subtype: "api_error", timestamp: iso(at) });
/** The API rejected the call because of the five-hour limit (assistant line with quotaLimits one level up). */
const quotaRejected = (resetsAtSec, at) =>
  JSON.stringify({
    type: "assistant",
    timestamp: iso(at),
    error: "rate_limit",
    isApiErrorMessage: true,
    quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetsAtSec },
    message: { id: uid("msg"), model: "sim-model", stop_reason: "stop_sequence", usage: usage(), content: [{ type: "text", text: "limit reached" }] },
  });
const toolResultBlocks = (id, text, at) =>
  JSON.stringify({
    type: "user",
    timestamp: iso(at),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] },
  });

/** Session TL: the 7 kinds of the timeline, about 1.2 s apart (AC19, AC22, AC119, AC123). */
async function timelineScenario() {
  const seconds = Number(args.seconds ?? 600);
  const step = 1200;
  const s = makeSession(0, "TL");
  const sub = spawnSub(s, 0, { role: ["gaisser-agents:software-architect", "Plan the change"] });
  await sleep(step);
  append(sub.file, [toolUse(uid("toolu"), "Edit", { file_path: "C:\\sim\\TL\\src\\app.ts", old_string: "a", new_string: "b" })], "TL architect edit");
  await sleep(step);
  const cmd = "echo SECRET-TL-CMD && npm --prefix ui run build -- --mode production --emptyOutDir";
  append(sub.file, [toolUse(uid("toolu"), "Bash", { command: cmd })], "TL architect command");
  await sleep(step);
  const report = ("SECRET-TL-REPORT " + "r".repeat(200)).slice(0, 150);
  append(s.main, [toolResultBlocks(sub.toolUseId, report + "\nsegunda")], "TL architect report");
  await sleep(step);
  append(s.main, [apiError()], "TL api error");
  await sleep(step);
  const resetsMs = Date.now() + 2 * 3600 * 1000;
  append(s.main, [quotaRejected(Math.floor(resetsMs / 1000))], "TL limit rejected");
  await sleep(step);
  append(s.main, [compactBoundary()], "TL compaction");
  console.log(`EXPECT report120 ${report.slice(0, 120)}`);
  console.log(`EXPECT cmd60 ${cmd.slice(0, 60)}`);
  console.log(`EXPECT resets ${hm(Math.floor(resetsMs / 1000) * 1000)}`);
  console.log(`CHECK AC19 ${iso()}`);
  console.log("READY timeline");
  await hold(seconds);
}

/** Session A: phase 0 now; phase 1 (an event plus a compaction) and phase 2 each after the step file exists. */
async function timelineNewScenario() {
  const seconds = Number(args.seconds ?? 1800);
  const stepFile = typeof args["step-file"] === "string" ? args["step-file"] : null;
  const gap = Number(args.gap ?? 30) * 1000;
  const s = makeSession(0, "A");
  const echo = (n) => toolUse(uid("toolu"), "Bash", { command: `echo ${n}` });
  const next = async () => {
    if (!stepFile) return sleep(gap);
    while (!fs.existsSync(stepFile)) await sleep(250);
    try {
      fs.unlinkSync(stepFile);
    } catch {}
  };
  append(s.main, [echo("fase0-1")], "A phase 0 event 1");
  await sleep(300);
  append(s.main, [echo("fase0-2")], "A phase 0 event 2");
  await sleep(300);
  append(s.main, [echo("fase0-3")], "A phase 0 event 3");
  console.log("PHASE 0 done");
  console.log("READY timeline-new");
  await next();
  append(s.main, [echo("fase1-1")], "A phase 1 event");
  await sleep(300);
  append(s.main, [compactBoundary()], "A phase 1 compaction");
  console.log("PHASE 1 done");
  await next();
  append(s.main, [echo("fase2-1")], "A phase 2 event");
  console.log("PHASE 2 done");
  await hold(seconds);
}

/** Session Big: a transcript over 8 MiB, so the first read is cut and the timeline says «Historia parcial» (AC21). */
async function timelineBigScenario() {
  const seconds = Number(args.seconds ?? 600);
  const s = makeSession(0, "Big");
  const t0 = Date.now() - 400 * 1000;
  const lines = [toolUse(uid("toolu"), "Bash", { command: "echo antes-del-corte" }, "tool_use", t0 - 1000)];
  const filler = "x".repeat(60 * 1024);
  // backdated one second apart (instead of waiting 150 s); the file still gets its mtime now
  for (let i = 0; i < 150; i++) lines.push(userPrompt(s.cwd, filler, t0 + i * 1000));
  const t1 = t0 + 150 * 1000;
  lines.push(toolUse(uid("toolu"), "Bash", { command: "echo despues-1" }, "tool_use", t1));
  lines.push(JSON.stringify({ type: "mystery", timestamp: iso(t1 + 100) }));
  lines.push("{this is not json");
  lines.push(toolUse(uid("toolu"), "Bash", { command: "echo despues-2" }, "tool_use", t1 + 200));
  lines.push(toolUse(uid("toolu"), "Edit", { file_path: "C:\\sim\\Big\\src\\big.ts", old_string: "a", new_string: "b" }, "tool_use", t1 + 300));
  append(s.main, lines, `Big transcript ${lines.length} lines`);
  // the reader starts 8 MiB from the end and drops the line it lands in: the first line after that offset is the first one read
  const buf = fs.readFileSync(s.main);
  const cut = buf.length - 8 * 1024 * 1024;
  let start = 0;
  let expect = null;
  while (start < buf.length) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    if (start > cut) {
      try {
        const ts = JSON.parse(buf.subarray(start, end).toString("utf8")).timestamp;
        if (ts) {
          expect = new Date(ts).getTime();
          break;
        }
      } catch {}
    }
    start = end + 1;
  }
  console.log(`SIZE ${buf.length}`);
  console.log(`EXPECT partial ${expect === null ? "none" : hm(expect)}`);
  console.log("READY timeline-big");
  await hold(seconds);
}

/** «Vieja» list (S4b): F works, Q asks, T and V finish recently, O/P/X are old or without a process. */
async function staleScenario() {
  const flip = Number(args.flip ?? 120);
  const staleMin = Number(args["stale-minutes"] ?? 60);
  const revive = args.revive === undefined ? null : Number(args.revive);
  const onlyStale = args["only-stale"] === true;
  const seconds = Number(args.seconds ?? 1800);
  const t0 = Date.now();
  /** Writes the lines as if written `ageSec` ago (the file mtime too). */
  const aged = (s, ageSec, build) => {
    const base = t0 - ageSec * 1000;
    fs.writeFileSync(s.main, build(base).join("\n") + "\n");
    if (ageSec > 0) fs.utimesSync(s.main, new Date(base), new Date(base));
    log(`${s.name} written ${ageSec}s ago`);
  };
  const finished = (s, ageSec) =>
    aged(s, ageSec, (base) => [userPrompt(s.cwd, "simulated prompt", base - 5000), endTurn(base), stopHook(base + 100)]);
  const sessions = {};
  if (!onlyStale) {
    sessions.F = makeSession(0, "F", { registry: "busy" });
    sessions.Q = makeSession(1, "Q", { registry: "waiting" });
    aged(sessions.Q, 7200, (base) => [userPrompt(sessions.Q.cwd, "simulated prompt", base - 5000), askQuestions(uid("toolu"), [DEFAULT_QUESTION], 7200)]);
    sessions.T = makeSession(2, "T", { registry: "idle" });
    finished(sessions.T, 25 * 60);
    sessions.V = makeSession(3, "V", { registry: "idle" });
    finished(sessions.V, Math.max(1, staleMin * 60 - flip));
  }
  sessions.O = makeSession(4, "O", { registry: "idle" });
  finished(sessions.O, 90 * 60);
  sessions.P = makeSession(5, "P", { registry: "busy" });
  aged(sessions.P, 150 * 60, (base) => {
    const id = uid("toolu");
    return [userPrompt(sessions.P.cwd, "simulated prompt", base - 5000), toolUse(id, "Read", { file_path: "src/a.ts" }, "tool_use", base - 1000), toolResult(id, "ok", base)];
  });
  sessions.X = makeSession(6, "X", { registry: false });
  finished(sessions.X, 10 * 60);
  console.log("READY stale");
  console.log(onlyStale ? "EXPECT listed Sim O" : "EXPECT listed Sim F, Sim Q, Sim T, Sim V (hidden: Sim O, Sim P, X)");
  console.log("EXPECT stale O=quiet P=quiet X=noProcess");
  if (!onlyStale) setTimeout(() => console.log(`CHECK flip ${iso()}`), flip * 1000);
  const jobs = [sleep(seconds * 1000)];
  if (!onlyStale) jobs.push(basicScenario(sessions.F, seconds));
  if (revive !== null) {
    jobs.push(
      (async () => {
        await sleep(revive * 1000);
        append(sessions.O.main, [userPrompt(sessions.O.cwd, "back again")], "O wrote");
        setRegistry(sessions.O, "busy");
        append(sessions.X.main, [userPrompt(sessions.X.cwd, "back again")], "X wrote");
        setRegistry(sessions.X, "busy");
        console.log(`CHECK revive ${iso()}`);
      })(),
    );
  }
  await Promise.all(jobs);
}

/**
 * S8 metrics fixture: fixed transcripts and usage log with known results, written for
 * `office-dump --metrics --from 2026-11-02 --to 2026-11-04 --utc-offset -03:00` (and the same with +00:00).
 * Nothing runs afterwards: the files stay and the script exits.
 */
async function metricsScenario() {
  const usageOut = args["usage-out"];
  if (!usageOut || typeof usageOut !== "string") {
    console.error("metrics needs --usage-out <dir>");
    process.exit(2);
  }
  fs.mkdirSync(usageOut, { recursive: true });
  const Z = (s) => Date.parse(s);
  const sec = (n) => n * 1000;
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const mkProject = (name, sid) => {
    const cwd = `C:\\sim\\${name}`;
    const dir = path.join(projectsDir, cwd.replace(/[^A-Za-z0-9]/g, "-"));
    fs.mkdirSync(path.join(dir, sid, "subagents"), { recursive: true });
    return { cwd, main: path.join(dir, `${sid}.jsonl`), subDir: path.join(dir, sid, "subagents") };
  };
  const ask = (id, at) =>
    JSON.stringify({
      type: "assistant",
      timestamp: iso(at),
      message: { id: uid("msg"), model: "sim-model", stop_reason: "tool_use", content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions: [DEFAULT_QUESTION] } }] },
    });
  const meta = (cwd, at) =>
    JSON.stringify({ type: "user", timestamp: iso(at), cwd, isMeta: true, message: { role: "user", content: "Caveat: simulated meta" } });
  const notification = (cwd, at) => userPrompt(cwd, "<task-notification>simulated task finished</task-notification>", at);
  const hit = (at, kind, resetsMs) =>
    JSON.stringify({
      type: "assistant",
      timestamp: iso(at),
      quotaLimits: { status: "rejected", rateLimitType: kind, resetsAt: Math.floor(resetsMs / 1000) },
      message: { id: uid("msg"), model: "sim-model", stop_reason: "stop_sequence", content: [{ type: "text", text: "limit" }] },
    });
  const touch = (file) => {
    const t = new Date(Z("2026-11-04T15:00:00Z"));
    fs.utimesSync(file, t, t);
  };

  // M1: questions. Local day = UTC-3. Answered in 120, 600, 30 and 360 s; one open; one on 2026-11-01.
  const m1 = mkProject("metrics-p1", "00000000-0000-4000-8000-000000002001");
  const q = (id, askAt, answerAfter) => [ask(id, askAt), ...(answerAfter == null ? [] : [toolResult(id, "User has answered your questions: Option A", askAt + answerAfter)])];
  fs.writeFileSync(
    m1.main,
    [
      userPrompt(m1.cwd, "simulated prompt", Z("2026-11-01T14:50:00Z")),
      ...q("toolu_q_old", Z("2026-11-01T15:00:00Z"), sec(100)),
      userPrompt(m1.cwd, "simulated prompt", Z("2026-11-02T14:50:00Z")),
      ...q("toolu_q_a", Z("2026-11-02T15:00:00Z"), sec(120)),
      ...q("toolu_q_b", Z("2026-11-03T15:00:00Z"), sec(600)),
      ...q("toolu_q_c", Z("2026-11-03T16:00:00Z"), sec(30)),
      ...q("toolu_q_open", Z("2026-11-04T15:00:00Z"), null),
      // 22:00 on 2026-11-04 at -03:00 is 01:00Z on the 5th: inside the range only with -03:00.
      // A real prompt first closes the open question above, so the open one is the one of 15:00 only when nothing follows it:
      // the late question comes from a second file below instead.
    ].join("\n") + "\n",
  );
  touch(m1.main);
  log("M1 questions written");

  // M4: the late question (22:00 local on the 4th) in its own session, so it cannot close the open one of M1.
  const m4 = mkProject("metrics-p1", "00000000-0000-4000-8000-000000002004");
  fs.writeFileSync(
    m4.main,
    [userPrompt(m4.cwd, "simulated prompt", Z("2026-11-04T15:30:00Z")), ...q("toolu_q_late", Z("2026-11-05T01:00:00Z"), sec(360))].join("\n") + "\n",
  );
  touch(m4.main);
  log("M4 late question written");

  // M3: end of turn. Waits of 400, 600 (after a task notification), 240 and 480 s (after an isMeta), and one of 5 h.
  const m3 = mkProject("metrics-p1", "00000000-0000-4000-8000-000000002003");
  const t3 = Z("2026-11-03T12:00:00Z");
  fs.writeFileSync(
    m3.main,
    [
      userPrompt(m3.cwd, "simulated prompt", t3 - 10 * MIN),
      endTurn(t3),
      userPrompt(m3.cwd, "simulated prompt", t3 + sec(400)),
      endTurn(t3 + 30 * MIN),
      notification(m3.cwd, t3 + 30 * MIN + sec(100)),
      endTurn(t3 + 30 * MIN + sec(200)),
      userPrompt(m3.cwd, "simulated prompt", t3 + 30 * MIN + sec(800)),
      endTurn(t3 + HOUR),
      userPrompt(m3.cwd, "simulated prompt", t3 + HOUR + sec(240)),
      endTurn(t3 + 90 * MIN),
      meta(m3.cwd, t3 + 90 * MIN + sec(60)),
      userPrompt(m3.cwd, "simulated prompt", t3 + 90 * MIN + sec(480)),
      endTurn(t3 + 2 * HOUR),
      userPrompt(m3.cwd, "simulated prompt", t3 + 7 * HOUR),
    ].join("\n") + "\n",
  );
  touch(m3.main);
  log("M3 end of turn written");

  // M2 and its subagent: three five_hour hits (one repeated in the subagent), one seven_day, one before the range.
  const m2 = mkProject("metrics-p2", "00000000-0000-4000-8000-000000002002");
  const h1 = Z("2026-11-02T17:00:00Z");
  const h2 = Z("2026-11-03T17:00:00Z");
  const h3 = Z("2026-11-04T17:00:00Z");
  fs.writeFileSync(
    m2.main,
    [
      userPrompt(m2.cwd, "simulated prompt", Z("2026-10-31T14:00:00Z")),
      hit(Z("2026-10-31T15:00:00Z"), "five_hour", Z("2026-10-31T17:00:00Z")),
      userPrompt(m2.cwd, "simulated prompt", h1 - 10 * MIN),
      hit(h1, "five_hour", h1 + 2 * HOUR),
      userPrompt(m2.cwd, "simulated prompt", h2 - 10 * MIN),
      hit(h2, "five_hour", h2 + 2 * HOUR),
      hit(h2 + HOUR, "seven_day", h2 + 48 * HOUR),
      userPrompt(m2.cwd, "simulated prompt", h3 - 10 * MIN),
      hit(h3, "five_hour", h3 + 2 * HOUR),
    ].join("\n") + "\n",
  );
  touch(m2.main);
  const subFile = path.join(m2.subDir, "agent-a001metrics.jsonl");
  fs.writeFileSync(subFile, [userPrompt(m2.cwd, "simulated sub prompt", h1 - 5 * MIN), hit(h1 + sec(1), "five_hour", h1 + 2 * HOUR)].join("\n") + "\n");
  touch(subFile);
  log("M2 hits written");

  // Usage log. Alerts: H1 30 min before, H2 10 min before (too late), H3 before its 5-hour block started.
  // Actions: 3 on 02/11, 3 on 03/11 (one at 23:30 local, 02:30Z on the 4th), 1 on 04/11, and a `focus start` each day.
  const old = [
    `${Z("2026-11-01T11:00:00Z")} focus start`,
    `${Z("2026-11-02T12:59:00Z")} focus start`,
    `${Z("2026-11-02T13:00:00Z")} act card s=b`,
    `${Z("2026-11-02T13:01:00Z")} act pill s=c`,
    `${Z("2026-11-02T13:02:00Z")} act tab tab=sesion`,
  ];
  const cur = [
    `${h1 - 30 * MIN} alert via=toast`,
    `${Z("2026-11-03T12:59:00Z")} focus start`,
    `${Z("2026-11-03T15:00:00Z")} act card s=b`,
    `${Z("2026-11-03T15:05:00Z")} notify-click s=b`,
    `${h2 - 10 * MIN} alert via=panel`,
    `${Z("2026-11-04T02:30:00Z")} act marker s=c`,
    `${Z("2026-11-04T13:00:00Z")} alert via=toast`,
    `${Z("2026-11-04T14:59:00Z")} focus start`,
    `${Z("2026-11-04T15:10:00Z")} act goto-claude s=b`,
  ];
  fs.writeFileSync(path.join(usageOut, "usage.1.log"), old.join("\n") + "\n");
  fs.writeFileSync(path.join(usageOut, "usage.log"), cur.join("\n") + "\n");
  log("usage logs written");

  // office-dump prints percentages with one decimal (50.0), so the expected JSON does too.
  const f1 = (n) => `__F${n.toFixed(1)}__`;
  const dump = (o) => JSON.stringify(o).replace(/"__F([0-9.]+)__"/g, "$1");
  const expect = (utc) => ({
    from: "2026-11-02",
    to: "2026-11-04",
    utcOffset: utc ? "+00:00" : "-03:00",
    waits: {
      question: utc
        ? { count: 3, p75Ms: 600000, over5MinPct: f1(33.3), open: 1 }
        : { count: 4, p75Ms: 360000, over5MinPct: f1(50), open: 1 },
      finished: { count: 4, p75Ms: 480000, over5MinPct: f1(75), expired: 1 },
    },
    hits: { total: 3, withoutAlert: 2, uncovered: 0 },
    dailyUse: utc ? { activeDays: 3, daysWith3Actions: 1, pct: f1(33.3) } : { activeDays: 3, daysWith3Actions: 2, pct: f1(66.7) },
    usageLogFrom: Z("2026-11-01T11:00:00Z"),
  });
  console.log(`EXPECT metrics ${dump(expect(false))}`);
  console.log(`EXPECT metrics-utc ${dump(expect(true))}`);
  console.log(
    `COMMAND cargo run -q -p office-core --bin office-dump -- --metrics --claude-dir ${root} --usage-dir ${usageOut} --from 2026-11-02 --to 2026-11-04 --utc-offset -03:00`,
  );
  console.log("READY metrics");
}

// ---- S6/S7 usage and flow scenarios -------------------------------------
// Ported from the temporary QA generators. They write under <root>/projects, one scenario per root,
// with timestamps relative to --at <iso> (default: now). Nothing runs afterwards except `usage-climb --gap`.
const QA_REF = args.at ? Date.parse(String(args.at)) : Date.now();
if (!Number.isFinite(QA_REF)) {
  console.error("--at must be an ISO date");
  process.exit(2);
}
const qaMinute = 60_000;
const qaHour = 3_600_000;
const qaAt = (offsetMin) => new Date(QA_REF + offsetMin * qaMinute).toISOString();
const qaSession = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const qaCwd = "C:\\sim\\shared";
let qaNextId = 0;
const qaUsage = (input = 0, write = 0, read = 0, output = 0) => ({
  input_tokens: input,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
  output_tokens: output,
});
function qaAssistant(offset, counts, content = [], model = "model-a") {
  return {
    type: "assistant",
    timestamp: qaAt(offset),
    message: {
      id: `msg_qa_${++qaNextId}`,
      model,
      stop_reason: content.some((v) => v.type === "tool_use") ? "tool_use" : "end_turn",
      usage: counts,
      content,
    },
  };
}
const qaTool = (id, name, input) => ({ type: "tool_use", id, name, input });
/** Writes a session transcript, or the transcript of subagent `agent` (with its meta file), and sets its mtime to the last row. */
function qaStore(index, rows, agent, role) {
  const project = path.join(projectsDir, "C--sim-shared");
  const subdir = path.join(project, qaSession(index), "subagents");
  const file = agent ? path.join(subdir, `agent-${agent}.jsonl`) : path.join(project, `${qaSession(index)}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const start = {
    type: "user",
    cwd: qaCwd,
    timestamp: new Date(Date.parse(rows[0].timestamp) - 1).toISOString(),
    message: { role: "user", content: "Prueba" },
  };
  const title = { type: "custom-title", customTitle: `Sesión ${index}`, timestamp: start.timestamp };
  const records = agent ? [start, ...rows] : [start, title, ...rows];
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  if (agent) {
    fs.writeFileSync(
      path.join(subdir, `agent-${agent}.meta.json`),
      JSON.stringify({ agentType: role ?? "coder", toolUseId: `toolu_spawn_${agent}`, description: `Agente ${agent}` }),
    );
  }
  const mtime = new Date(rows.at(-1).timestamp);
  fs.utimesSync(file, mtime, mtime);
  log(`${agent ? `agent ${agent} of ` : ""}session ${index} written`);
}
const qaLaunch = (agent, size, role) =>
  qaTool(`toolu_spawn_${agent}`, "Agent", { subagent_type: role, prompt: "P".repeat(size), description: agent });
const qaResult = (agent, offset) => ({
  type: "user",
  timestamp: qaAt(offset),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_spawn_${agent}`, content: [{ type: "text", text: `agentId: ${agent}` }] }] },
  toolUseResult: { agentId: agent },
});
const qaSend = (id, agent, size) => qaTool(id, "SendMessage", { recipient: agent, content: "M".repeat(size) });
function qaAssertEqual(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: ${actual} != ${expected}`);
}

/** S6 AC15: one session, ceiling 1,000,000 from a five_hour rejection 48 h ago; starts at threshold-10 %. */
async function usageClimbScenario() {
  const threshold = Number(args.threshold ?? 80);
  if (!Number.isInteger(threshold) || threshold < 11 || threshold > 95) {
    console.error("--threshold must be an integer from 11 to 95 (room for two increases)");
    process.exit(2);
  }
  const ceiling = 1_000_000;
  const hit = QA_REF - 48 * qaHour;
  const row = (id, at, input) => ({
    type: "assistant",
    timestamp: iso(at),
    message: { id, model: "sim-model", stop_reason: "end_turn", usage: { input_tokens: input }, content: [] },
  });
  const dir = path.join(projectsDir, "C--sim-climb");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "00000000-0000-4000-8000-000000000081.jsonl");
  const lines = [
    { type: "custom-title", customTitle: "Prueba de umbral", timestamp: iso(hit - 3 * qaHour) },
    row("msg_climb_ceiling", hit - 2 * qaHour, ceiling),
    {
      ...row("msg_climb_rejected", hit, 0),
      error: "rate_limit",
      isApiErrorMessage: true,
      quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor((hit + qaHour) / 1000) },
    },
    row("msg_climb_initial", QA_REF - 60_000, (ceiling * (threshold - 10)) / 100),
  ];
  fs.writeFileSync(file, lines.map((r) => JSON.stringify(r)).join("\n") + "\n");
  log("climb session written");
  const additions = [150_000, 50_000];
  console.log(
    `EXPECT usage-climb ${JSON.stringify({ threshold, before: threshold - 10, after: threshold + 5, final: threshold + 10, ceiling, additions, windowReset: iso(QA_REF + 5 * qaHour - 60_000) })}`,
  );
  console.log(`CHECK AC15 one notification when the estimate crosses ${threshold} %; none while it stays above`);
  console.log("READY usage-climb");
  if (args.gap !== undefined) {
    // --gap <s>: append the two increases (to threshold+5 %, then threshold+10 %) gap seconds apart.
    const gap = Number(args.gap);
    for (const [i, input] of additions.entries()) {
      await sleep(gap * 1000);
      append(file, [JSON.stringify(row(`msg_climb_add${i + 1}`, Date.now(), input))], `climb +${input}`);
    }
  }
}

/** S6 AC17: 7 sessions and 9 agents with known tokens. */
function usageRankingScenario() {
  const rank = [
    { session: 1, counts: [70, 60] },
    { session: 2, counts: [55, 50] },
    { session: 3, counts: [42] },
    { session: 4, counts: [32] },
    { session: 5, counts: [24] },
    { session: 6, counts: [16] },
    { session: 7, counts: [8] },
  ];
  for (const { session: index, counts } of rank) {
    qaStore(index, [...(index === 1 ? [qaAssistant(-360, qaUsage(200))] : []), qaAssistant(-30 + index, qaUsage(counts[0]))]);
    if (counts[1]) qaStore(index, [qaAssistant(-20 + index, qaUsage(counts[1]))], "rank");
  }
  qaStore(3, [qaAssistant(-360, qaUsage(900))], "old-only");
  const total = rank.flatMap((v) => v.counts).reduce((a, b) => a + b, 0);
  qaAssertEqual(total, 357, "ranking total");
  qaAssertEqual(rank.flatMap((v) => v.counts).length, 9, "ranking agents");
  const expected = { total, sessions: [130, 105, 42, 32, 24], agents: [70, 60, 55, 50, 42], omittedSessions: 2, omittedAgents: 4 };
  console.log(`EXPECT usage-ranking ${JSON.stringify(expected)}`);
  console.log("CHECK AC17 top 5 sessions and top 5 agents in descending order, then +2 sessions and +4 agents");
  console.log("READY usage-ranking");
}

/** S7 AC32 and AC33: Main launches a1..a3 and messages a2; a2 messages a3; each returns a report. */
function flowBasicScenario() {
  qaStore(11, [
    qaAssistant(-30, qaUsage(30_000), [qaLaunch("a1", 4_000, "architect"), qaLaunch("a2", 8_000, "coder"), qaLaunch("a3", 2_000, "tester")]),
    qaAssistant(-28, qaUsage(1000), [qaSend("toolu_main_a2_a", "a2", 800), qaSend("toolu_main_a2_b", "a2", 400)]),
    qaResult("a1", -17),
    qaResult("a2", -15),
    qaResult("a3", -13),
  ]);
  qaStore(11, [qaAssistant(-29, qaUsage(1000)), qaAssistant(-18, qaUsage(0, 0, 0, 1500))], "a1", "architect");
  qaStore(
    11,
    [qaAssistant(-29, qaUsage(2000)), qaAssistant(-27, qaUsage(500), [qaSend("toolu_a2_a3", "a3", 1000)]), qaAssistant(-16, qaUsage(0, 0, 0, 1500))],
    "a2",
    "coder",
  );
  qaStore(11, [qaAssistant(-29, qaUsage(1000)), qaAssistant(-14, qaUsage(0, 0, 0, 1500))], "a3", "tester");
  const expected = { estimatedMessageTokens: 8550, countedSessionTokens: 40_000, percent: 21.375 };
  qaAssertEqual(expected.estimatedMessageTokens, (4000 + 8000 + 2000 + 800 + 400 + 1000) / 4 + 3 * 1500, "flow message tokens");
  qaAssertEqual(expected.countedSessionTokens, 30_000 + 1000 + 1000 + 2000 + 500 + 1000 + 3 * 1500, "flow session tokens");
  console.log(`EXPECT flow-basic ${JSON.stringify(expected)}`);
  console.log("CHECK AC32 Main launches a1, a2, a3; two Main to a2 messages; a2 to a3 message; three reports");
  console.log("READY flow-basic");
}

/** S7: a launch made by a subagent (b1 launches b2). */
function flowNestedScenario() {
  qaStore(12, [qaAssistant(-30, qaUsage(100), [qaLaunch("b1", 400, "architect")]), qaResult("b1", -12)]);
  qaStore(12, [qaAssistant(-20, qaUsage(100), [qaLaunch("b2", 800, "coder")])], "b1", "architect");
  qaStore(12, [qaAssistant(-15, undefined, [qaTool("toolu_edit", "Edit", { file_path: "code.rs" })])], "b2");
  console.log("EXPECT flow-nested main launches b1; b1 launches b2");
  console.log("READY flow-nested");
}

/** S7: a session with no subagents. */
function flowMainOnlyScenario() {
  qaStore(14, [qaAssistant(-30, qaUsage(100))]);
  console.log("EXPECT flow-main-only no launches and no messages");
  console.log("READY flow-main-only");
}

/** S7 AC34: one session, four subagents; c1 has the call-by-call usage for the causes breakdown. */
function tokensCausesScenario() {
  qaStore(13, [
    qaAssistant(-238, qaUsage(10, 0, 0, 1), [qaLaunch("c1", 400, "coder"), qaLaunch("c2", 400, "tester"), qaLaunch("c3", 400, "tester"), qaLaunch("c4", 400, "architect")]),
    qaAssistant(-188, qaUsage(10, 0, 80, 1)),
    qaResult("c1", -3),
    qaResult("c2", -2.5),
    qaResult("c3", -2),
    qaResult("c4", -1.5),
  ]);
  qaStore(
    13,
    [qaAssistant(-235, qaUsage(0, 12_000)), qaAssistant(-231, qaUsage(302_000, 0, 12_000)), qaAssistant(-51, qaUsage(0, 313_639, 0)), qaAssistant(-47, qaUsage(0, 0, 313_639, 1480))],
    "c1",
  );
  qaStore(13, [qaAssistant(-230, qaUsage(1000), [], "model-b")], "c2", "tester");
  qaStore(13, [qaAssistant(-227, qaUsage(2000))], "c3", "tester");
  qaStore(13, [qaAssistant(-224, qaUsage(3000), [], "model-b")], "c4", "architect");
  const expected = {
    startup: 12_000, rewrite: 313_639, growth: 302_000, weightedRead: 32_563.9, output: 1_480, returned: 1480, total: 661_682.9, startupFourSubagents: 18_000,
  };
  console.log(`EXPECT tokens-causes ${JSON.stringify(expected)}`);
  console.log("CHECK AC34 c1 breakdown: startup, growth, rewrite after 3 h, weighted read, output");
  console.log("READY tokens-causes");
}

/** S13: a question (a, b) or a permission (--perm) with the control's hook run as Claude Code would. */
async function controlScenario() {
  const step = args.step === "b" ? "b" : "a";
  const perm = args.perm === true;
  const x = perm ? "perm" : step;
  const settingsFile = typeof args.settings === "string" ? args.settings : path.join(root, "settings.json");
  let hookGroup = null;
  try {
    const st = readJson(settingsFile);
    const event = perm ? "PermissionRequest" : "PreToolUse";
    hookGroup = (st.hooks?.[event] ?? []).find(isOurGroup)?.hooks?.find((h) => h?.args?.[0] === "--ao-control-hook") ?? null;
  } catch {}
  const questions =
    step === "b"
      ? [
          { question: "¿Qué color preferís?", header: "Color", multiSelect: false, options: ["Rojo", "Verde", "Azul"].map((label) => ({ label, description: `Elegir ${label}` })) },
          { question: "¿Qué frutas querés?", header: "Frutas", multiSelect: true, options: ["Manzana", "Pera", "Uva"].map((label) => ({ label, description: `Incluir ${label}` })) },
        ]
      : [DEFAULT_QUESTION];
  const toolUseId = uid("toolu");
  const command = "echo control-s13";
  const index = Number(args.index ?? 0);
  const s = args["no-app"] === true ? null : makeSession(index, `Ctl${index}`);
  const sessionId = s ? s.sid : `00000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`;
  const cwd = s ? s.cwd : `C:\\sim\\Ctl${index}`;
  const toolInput = perm ? { command, description: "control test" } : { questions };
  const toolName = perm ? "Bash" : "AskUserQuestion";
  // what the hook prints when the user picks the second option of a, or Verde and Pera+Uva in b
  const answers = step === "b" ? { "¿Qué color preferís?": "Verde", "¿Qué frutas querés?": "Pera, Uva" } : { [DEFAULT_QUESTION.question]: DEFAULT_QUESTION.options[1].label };
  const expect = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...toolInput, answers } } };
  if (!perm) console.log(`EXPECT answers-${x} ${canon(expect)}`);
  console.log("READY control");
  if (s) {
    append(s.main, [perm ? toolUse(toolUseId, "Bash", toolInput) : askQuestions(toolUseId, questions)], `${perm ? "perm" : "ask"} ${x} ${Date.now()}`);
    setRegistry(s, "waiting");
  }
  if (!hookGroup) {
    console.log("NO-HOOK");
    if (s && typeof args["then-answer"] === "string") {
      await sleep(Number(args["then-answer"]) * 1000);
      append(s.main, [perm ? toolResult(toolUseId) : answer(toolUseId)], `answered in Claude ${x}`);
      setRegistry(s, "busy");
    }
    await hold(Number(args.seconds ?? 120));
    return;
  }
  const stdin = JSON.stringify({
    session_id: sessionId,
    transcript_path: s ? s.main : "",
    cwd,
    permission_mode: "default",
    hook_event_name: perm ? "PermissionRequest" : "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    ...(perm ? {} : { tool_use_id: toolUseId }),
  });
  const t0 = Date.now();
  const child = spawn(hookGroup.command, hookGroup.args ?? [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.on("error", () => {});
  child.stdin.end(stdin);
  if (args["kill-hook"] === true) setTimeout(() => child.kill(), Number(args["kill-after"] ?? 3) * 1000);
  const [code, signal] = await new Promise((resolve) => {
    child.on("error", () => resolve([-1, null]));
    child.on("close", (c, sg) => resolve([c, sg]));
  });
  const text = out.trim();
  console.log(`HOOK-END ${x} exit=${code ?? (signal ? "killed" : "none")} ms=${Date.now() - t0} out=${text === "" ? '""' : text}`);
  if (!perm) {
    let match = false;
    try {
      match = text !== "" && canon(JSON.parse(text)) === canon(expect);
    } catch {}
    console.log(`MATCH answers-${x} ${text === "" ? "no-output" : match}`);
  }
  if (s) {
    if (text !== "") {
      await sleep(300);
      append(s.main, [perm ? toolResult(toolUseId) : answer(toolUseId)], `result ${x} (answered through the hook)`);
      setRegistry(s, "busy");
    } else if (args["kill-hook"] === true) {
      append(s.main, [toolResult(toolUseId, "[Request interrupted by user for tool use]")], `result ${x} (interrupted)`);
      setRegistry(s, "busy");
    } else if (typeof args["then-answer"] === "string") {
      await sleep(Number(args["then-answer"]) * 1000);
      append(s.main, [perm ? toolResult(toolUseId) : answer(toolUseId)], `answered in Claude ${x}`);
      setRegistry(s, "busy");
    }
  }
  await hold(Number(args.seconds ?? 120));
}

/** S14: a command of exactly 300 characters whose end differs from its start. */
function bash300(n) {
  const head = "echo INICIO-AO-S14; echo ";
  const tail = `; echo FINAL-DISTINTO-${n}`;
  const cmd = head + "r".repeat(300 - head.length - tail.length) + tail;
  if (cmd.length !== 300) throw new Error(`bash300 has ${cmd.length} characters`);
  return cmd;
}

/** S14: the tool and input of a permission scenario. */
function permCall(tool, n) {
  const dir = "C:\\sim\\proyecto";
  switch (tool) {
    case "bash":
      return { name: "Bash", input: { command: `echo control-s14-${n}`, description: "Dice hola desde S14" } };
    case "bash300":
      return { name: "Bash", input: { command: bash300(n), description: "Comando largo de S14" } };
    case "write":
      return { name: "Write", input: { file_path: `${dir}\\nota.txt`, content: Array.from({ length: 2000 }, (_, i) => `linea ${i + 1}`).join("\n") } };
    case "edit":
      return { name: "Edit", input: { file_path: `${dir}\\nota.txt`, old_string: "dos", new_string: "DOS", replace_all: true } };
    case "multiedit":
      return {
        name: "MultiEdit",
        input: { file_path: `${dir}\\nota.txt`, edits: [{ old_string: "uno", new_string: "UNO" }, { old_string: "tres", new_string: "TRES" }] },
      };
    case "webfetch":
      return { name: "WebFetch", input: { url: "https://example.com", prompt: "Resumí la página" } };
    case "mcp":
      return { name: "mcp__demo__lookup", input: { query: "agent office", limit: 3, filters: { kind: ["a", "b"] } }, mcp_server: "demo" };
    case "inject":
      return { name: "Bash", input: { command: "<img src=x onerror=alert(1)></pre><script>alert(2)</script> echo \u202Eevil", description: "<b>no es html</b>" } };
    case "huge":
      return { name: "Write", input: { file_path: `${dir}\\grande.txt`, content: "x".repeat(300 * 1024) } };
    case "ask":
      return { name: "AskUserQuestion", input: { questions: [DEFAULT_QUESTION] } };
    case "plan":
      return { name: "ExitPlanMode", input: { plan: "1. Hacer algo\n2. Hacer otra cosa" } };
    default:
      console.error(`unknown --tool: ${tool}`);
      process.exit(2);
  }
}

const PERM_REJECTED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

/** S14: one or more permissions with the control's PermissionRequest hook run as Claude Code would. */
async function permScenario() {
  const tool = typeof args.tool === "string" ? args.tool : "bash";
  const count = Math.max(1, Number(args.count ?? 1));
  const sub = args.sub === true;
  const noApp = args["no-app"] === true;
  const settingsFile = typeof args.settings === "string" ? args.settings : path.join(root, "settings.json");
  let hookGroup = null;
  try {
    const st = readJson(settingsFile);
    hookGroup = (st.hooks?.PermissionRequest ?? []).find(isOurGroup)?.hooks?.find((h) => h?.args?.[0] === "--ao-control-hook") ?? null;
  } catch {}
  const index = Number(args.index ?? 0);
  const s = noApp ? null : makeSession(index, `Perm${index}`);
  const sessionId = s ? s.sid : `00000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`;
  const cwd = s ? s.cwd : `C:\\sim\\Perm${index}`;
  const subInfo = s && sub ? spawnSub(s, 1, { role: ROLES[1] }) : null;
  const target = subInfo ? subInfo.file : s?.main;
  const decision = (behavior) =>
    behavior === "allow"
      ? { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }
      : { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "El usuario lo rechazó desde Agent Office." } } };
  const calls = Array.from({ length: count }, (_, i) => {
    const x = count > 1 ? `${tool}-${i + 1}` : tool;
    return { x, toolUseId: uid("toolu"), ...permCall(tool, i + 1) };
  });
  for (const c of calls) {
    const cmd = typeof c.input.command === "string" ? c.input.command : null;
    if (cmd !== null) console.log(`CMD ${c.x} ${cmd.length}`);
    console.log(`EXPECT allow-${c.x} ${canon(decision("allow"))}`);
    console.log(`EXPECT deny-${c.x} ${canon(decision("deny"))}`);
  }
  console.log("READY perm");
  if (s) {
    if (args["registry-first"] === true) {
      setRegistry(s, "waiting");
      await sleep(400);
    }
    for (const c of calls) {
      const line = c.name === "AskUserQuestion" ? askQuestions(c.toolUseId, c.input.questions) : toolUse(c.toolUseId, c.name, c.input);
      append(target, [line], `perm ${c.x} ${Date.now()}`);
    }
    if (args["registry-first"] !== true) setRegistry(s, "waiting");
  }
  const claudeResult = (c, text) => append(target, [toolResult(c.toolUseId, text)], `result ${c.x}`);
  if (!hookGroup) {
    console.log("NO-HOOK");
    if (s && typeof args["then-answer"] === "string") {
      await sleep(Number(args["then-answer"]) * 1000);
      for (const c of calls) claudeResult(c, "ok");
      setRegistry(s, "busy");
    }
    await hold(Number(args.seconds ?? 120));
    return;
  }
  const run = (c) =>
    new Promise((resolve) => {
      const stdin = JSON.stringify({
        session_id: sessionId,
        transcript_path: target ?? "",
        cwd,
        permission_mode: "default",
        hook_event_name: "PermissionRequest",
        tool_name: c.name,
        tool_input: c.input,
        permission_suggestions: [],
        ...(c.mcp_server ? { mcp_server: c.mcp_server } : {}),
        ...(subInfo ? { agent_id: subInfo.agentId, agent_type: ROLES[1][0] } : {}),
      });
      const t0 = Date.now();
      const child = spawn(hookGroup.command, hookGroup.args ?? [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
      if (args["kill-hook"] === true) setTimeout(() => child.kill(), Number(args["kill-after"] ?? 3) * 1000);
      else if (typeof args["decide-in-claude"] === "string") {
        setTimeout(() => {
          child.kill();
          claudeResult(c, "ok");
        }, Number(args["decide-in-claude"]) * 1000);
      }
      child.on("error", () => resolve({ c, code: -1, signal: null, out: "", ms: Date.now() - t0 }));
      child.on("close", (code, signal) => resolve({ c, code, signal, out: out.trim(), ms: Date.now() - t0 }));
    });
  const ends = await Promise.all(
    calls.map(async (c) => {
      const r = await run(c);
      console.log(`HOOK-END ${c.x} exit=${r.code ?? (r.signal ? "killed" : "none")} ms=${r.ms} out=${r.out === "" ? '""' : r.out}`);
      let match = "none";
      try {
        if (r.out !== "") {
          const got = canon(JSON.parse(r.out));
          match = got === canon(decision("allow")) ? "allow" : got === canon(decision("deny")) ? "deny" : "none";
        }
      } catch {}
      console.log(`MATCH ${c.x} ${match}`);
      if (s) {
        if (match === "allow") {
          await sleep(300);
          claudeResult(c, "ok");
        } else if (match === "deny") {
          await sleep(300);
          claudeResult(c, PERM_REJECTED);
        } else if (args["kill-hook"] === true) {
          claudeResult(c, "[Request interrupted by user for tool use]");
        } else if (typeof args["then-answer"] === "string") {
          await sleep(Number(args["then-answer"]) * 1000);
          claudeResult(c, "ok");
        }
      }
      return r;
    }),
  );
  if (s && ends.length > 0) setRegistry(s, "busy");
  await hold(Number(args.seconds ?? 120));
}

/** S20: «Sim Tasks». The step list of a session through its sources (see the header). Step text is `SUBJ-n`. */
const PLAN_TOOL = "mcp__ccd_turn__update_plan";
const planItems = (rows) => rows.map(([content, status]) => ({ content, status }));
const taskCreatedResult = (id, taskId, subject) =>
  JSON.stringify({
    type: "user",
    timestamp: iso(),
    toolUseResult: { task: { id: String(taskId), subject } },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `Task #${taskId} created successfully: ${subject}` }] },
  });

async function tasksScenario() {
  const kind = typeof args.kind === "string" ? args.kind : "tasks";
  if (!["tasks", "todo", "plan", "subagents", "mixed", "none"].includes(kind)) {
    console.error(`unknown --kind ${kind}: use tasks|todo|plan|subagents|mixed|none`);
    process.exit(2);
  }
  const phaseMs = Number(args["phase-seconds"] ?? 8) * 1000;
  const s = makeSession(0, "tasks");
  console.log(`READY tasks ${kind}`);
  let phase = 0;
  const expectTasks = (counts, inProgress) => console.log(`EXPECT tasks ${counts} in_progress=${inProgress ?? "none"}`);
  const step = async (what, lines, expect) => {
    if (phase > 0) await sleep(phaseMs);
    const out = typeof lines === "function" ? lines() : lines;
    if (Array.isArray(out) && out.length > 0) append(s.main, out, what);
    console.log(`PHASE ${phase++} ${what}`);
    expect();
  };
  const call = (name, input) => {
    const id = uid("toolu");
    return [toolUse(id, name, input), toolResult(id, "ok")];
  };
  const plan = (input) => call(PLAN_TOOL, input);
  const update = (taskId, input) => call("TaskUpdate", { taskId: String(taskId), ...input });
  const todo = (rows) => call("TodoWrite", { todos: rows.map(([content, status]) => ({ content, status, activeForm: `${content} (en curso)` })) });
  const subLaunches = (n, returned) => {
    for (let i = 0; i < n; i++) spawnSub(s, i, { role: ["gaisser-agents:software-engineer", `SUBJ-${i + 1}`] });
    for (let i = 0; i < returned; i++) append(s.main, [toolResult(s.subs[i].toolUseId, "listo")], `subagent ${i + 1} returned`);
  };
  const firstWorking = () => s.subs.find((x, i) => i >= 1)?.agentId ?? "none";

  switch (kind) {
    case "tasks": {
      const subj = (n) => `SUBJ-${n}`;
      const creates = [];
      for (let n = 1; n <= 5; n++) {
        const id = uid("toolu");
        creates.push(toolUse(id, "TaskCreate", { subject: subj(n), description: "simulated", activeForm: `${subj(n)} (en curso)` }), taskCreatedResult(id, n, subj(n)));
      }
      await step("TaskCreate x5", creates, () => expectTasks("0/5 0"));
      await step("task 1 done, 2 in progress", [...update(1, { status: "completed" }), ...update(2, { status: "in_progress" })], () => expectTasks("1/5 20", "2"));
      await step("task 2 done, 3 in progress", [...update(2, { status: "completed" }), ...update(3, { status: "in_progress" })], () => expectTasks("2/5 40", "3"));
      await step(
        "task 3 and 5 done, task 4 deleted",
        [...update(3, { status: "completed" }), ...update(5, { status: "completed" }), ...update(4, { status: "deleted" })],
        () => expectTasks("4/4 100"),
      );
      break;
    }
    case "todo": {
      const rows = (st) => [1, 2, 3, 4, 5].map((n, i) => [`SUBJ-${n}`, st[i]]);
      await step("TodoWrite 0/5", todo(rows(["pending", "pending", "pending", "pending", "pending"])), () => expectTasks("0/5 0"));
      await step("TodoWrite 1/5", todo(rows(["completed", "in_progress", "pending", "pending", "pending"])), () => expectTasks("1/5 20", "2"));
      await step("TodoWrite 2/5", todo(rows(["completed", "completed", "in_progress", "pending", "pending"])), () => expectTasks("2/5 40", "3"));
      await step("TodoWrite 4/4", todo([1, 2, 3, 5].map((n) => [`SUBJ-${n}`, "completed"])), () => expectTasks("4/4 100"));
      break;
    }
    case "plan": {
      const list = (rows) => ({ items: planItems(rows), intro: "SUBJ-intro", scope: "global" });
      await step(
        "update_plan list of 5",
        plan(list([["SUBJ-1", "in_progress"], ["SUBJ-2", "pending"], ["SUBJ-3", "pending"], ["SUBJ-4", "pending"], ["SUBJ-5", "pending"]])),
        () => expectTasks("0/5 0", "1"),
      );
      await step("update_plan advance", plan({ advance: true }), () => expectTasks("1/5 20", "2"));
      await step("update_plan done [2,3] start 4", plan({ done: [2, 3], start: 4 }), () => expectTasks("3/5 60", "4"));
      await step(
        "update_plan new list of 4",
        plan(list([["SUBJ-1", "completed"], ["SUBJ-2", "completed"], ["SUBJ-3", "in_progress"], ["SUBJ-4", "pending"]])),
        () => expectTasks("2/4 50", "3"),
      );
      await step("update_plan advance", plan({ advance: true }), () => expectTasks("3/4 75", "4"));
      break;
    }
    case "subagents": {
      await step("3 subagents, 1 returned", () => subLaunches(3, 1), () => {
        expectTasks("1/3 33", firstWorking());
        console.log("EXPECT source subagents");
      });
      break;
    }
    case "mixed": {
      await step("2 subagents, 1 returned", () => subLaunches(2, 1), () => console.log("EXPECT source subagents"));
      await step(
        "TodoWrite list",
        todo([["SUBJ-1", "completed"], ["SUBJ-2", "pending"]]),
        () => console.log("EXPECT source todo"),
      );
      await step(
        "update_plan list",
        plan({ items: planItems([["SUBJ-1", "in_progress"], ["SUBJ-2", "pending"], ["SUBJ-3", "pending"]]), intro: "SUBJ-intro", scope: "global" }),
        () => console.log("EXPECT source plan"),
      );
      await step("update_plan with no items", plan({ items: [] }), () => console.log("EXPECT source todo"));
      break;
    }
    case "none": {
      await step("main only, no step list", [toolUse(uid("toolu"), "Read", { file_path: "src/file.ts" })], () => console.log("EXPECT tasks none"));
      break;
    }
  }
  console.log(`DONE tasks ${kind}`);
  if (args.hold) await hold(args.hold === true ? Number(args.seconds ?? 600) : Number(args.hold));
}

/** S21: the state the v4 dashboard is checked with (see the header). Step text is the demo's own Spanish. */
async function v4DemoScenario() {
  const long = args.long === true;
  const partial = args.partial === true;
  if (long && partial) {
    console.error("--long and --partial exclude each other");
    process.exit(2);
  }
  const withHook = args["with-hook"] === true;
  const phaseMs = Number(args["phase-seconds"] ?? 8) * 1000;
  const settingsFile = typeof args.settings === "string" ? args.settings : path.join(root, "settings.json");
  const findHook = (event) => {
    try {
      return (readJson(settingsFile).hooks?.[event] ?? []).find(isOurGroup)?.hooks?.find((h) => h?.args?.[0] === "--ao-control-hook") ?? null;
    } catch {
      return null;
    }
  };
  const MIN = 60000;
  const a = makeSession(0, "agent-office", { display: "Rediseño legibilidad", startedAgo: 47 * MIN });
  const b = makeSession(1, "paleta-actual", { display: "Paleta actual", startedAgo: 12 * MIN });
  const c = makeSession(2, "backups", { display: "Script de backups", startedAgo: 185 * MIN });
  append(b.main, [toolUse(uid("toolu"), "Read", { file_path: "styles.css" })], "Paleta actual working");
  // quiet for 10 minutes: Main shows as idle (not working) once the core ticks
  fs.writeFileSync(c.main, userPrompt(c.cwd, "simulated prompt", Date.now() - 10 * 60000) + "\n");
  setRegistry(c, "idle");
  console.log("READY v4-demo");

  const call = (name, input) => {
    const id = uid("toolu");
    return [toolUse(id, name, input), toolResult(id, "ok")];
  };
  const plan = (input) => call(PLAN_TOOL, input);
  const NAMES = ["Analizar", "Planificar", "Ejecutar", "Revisar", "Finalizar"];
  const LONG = ["Analizar", "Relevar", "Planificar", "Diseñar", "Implementar", "Probar", "Revisar", "Documentar", "Ajustar", "Medir", "Pulir", "Finalizar"];
  const list = (names, done, current) => ({
    items: planItems(names.map((n, i) => [n, i < done ? "completed" : i === current ? "in_progress" : "pending"])),
    intro: "Rediseño de la interfaz",
    scope: "global",
  });
  const update = (taskId, input) => call("TaskUpdate", { taskId: String(taskId), ...input });
  const expectTasks = (counts, inProgress) => console.log(`EXPECT tasks ${counts} in_progress=${inProgress ?? "none"}`);
  const ROLE = {
    architect: ["gaisser-agents:software-architect", "Planificar el rediseño"],
    engineer: ["gaisser-agents:software-engineer", "Implementar el tablero"],
    tester: ["gaisser-agents:software-test-engineer", "Verificar la interfaz"],
    debugger: ["gaisser-agents:software-debugger", "Buscar el defecto de foco"],
  };
  const hooks = [];
  const runHook = (event, stdinObj, onDone) => {
    const group = findHook(event);
    if (!group) {
      console.log(`NO-HOOK ${event}`);
      return;
    }
    const t0 = Date.now();
    hooks.push(
      new Promise((resolve) => {
        const child = spawn(group.command, group.args ?? [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stdin.on("error", () => {});
        child.stdin.end(JSON.stringify(stdinObj));
        child.on("error", () => resolve({ code: -1, signal: null, out: "" }));
        child.on("close", (code, signal) => resolve({ code, signal, out: out.trim() }));
      }).then(async (r) => {
        console.log(`HOOK-END ${event} exit=${r.code ?? (r.signal ? "killed" : "none")} ms=${Date.now() - t0} out=${r.out === "" ? '""' : r.out}`);
        if (r.out !== "") {
          await sleep(300);
          onDone();
        }
      }),
    );
  };

  let phase = 0;
  const step = async (what, run, expect) => {
    if (phase > 0) await sleep(phaseMs);
    await run();
    console.log(`PHASE ${phase++} ${what}`);
    expect();
  };
  let architect;
  let engineer;
  await step(
    "list written, architect working",
    async () => {
      if (partial) {
        const creates = [];
        NAMES.forEach((n, i) => {
          const id = uid("toolu");
          creates.push(toolUse(id, "TaskCreate", { subject: n, description: "demo", activeForm: `${n} en curso` }), taskCreatedResult(id, i + 1, n));
        });
        append(a.main, [...creates, ...update(1, { status: "completed" }), ...update(7, { status: "in_progress" })], "Task tools with an unseen id 7");
      } else {
        append(a.main, plan(long ? list(LONG, 5, 5) : list(NAMES, 0, 0)), long ? "update_plan list of 12" : "update_plan list of 5");
      }
      architect = spawnSub(a, 0, { role: ROLE.architect });
    },
    () => (partial ? expectTasks("1/6 16", "7") : long ? expectTasks("5/12 41", "6") : expectTasks("0/5 0", "1")),
  );
  await step(
    "architect returned, step 2 in progress",
    async () => {
      append(a.main, [toolResult(architect.toolUseId, "listo")], "architect returned");
      if (!long && !partial) append(a.main, plan({ advance: true }), "update_plan advance");
      engineer = spawnSub(a, 1, { role: ROLE.engineer });
    },
    () => (partial ? expectTasks("1/6 16", "7") : long ? expectTasks("5/12 41", "6") : expectTasks("1/5 20", "2")),
  );
  await step(
    "engineer returned, tester waits for a permission, question asked",
    async () => {
      append(a.main, [toolResult(engineer.toolUseId, "listo")], "engineer returned");
      if (!long && !partial) append(a.main, plan({ advance: true }), "update_plan advance");
      const tester = spawnSub(a, 2, { role: ROLE.tester });
      spawnSub(a, 3, { sleepy: true, role: ROLE.debugger });
      const bashId = uid("toolu");
      const command = "npm --prefix ui run build";
      const toolInput = { command, description: "Compila la interfaz" };
      append(tester.file, [toolResult(tester.readId, "ok"), toolUse(bashId, "Bash", toolInput)], `perm Bash ${Date.now()}`);
      setRegistry(a, "waiting");
      const qid = uid("toolu");
      append(b.main, [askQuestions(qid, [DEFAULT_QUESTION])], `ask ${Date.now()}`);
      setRegistry(b, "waiting");
      if (withHook) {
        runHook(
          "PermissionRequest",
          {
            session_id: a.sid,
            transcript_path: tester.file,
            cwd: a.cwd,
            permission_mode: "default",
            hook_event_name: "PermissionRequest",
            tool_name: "Bash",
            tool_input: toolInput,
            permission_suggestions: [],
            agent_id: tester.agentId,
            agent_type: ROLE.tester[0],
          },
          () => {
            append(tester.file, [toolResult(bashId, "ok")], "result perm");
            setRegistry(a, "busy");
          },
        );
        runHook(
          "PreToolUse",
          {
            session_id: b.sid,
            transcript_path: b.main,
            cwd: b.cwd,
            permission_mode: "default",
            hook_event_name: "PreToolUse",
            tool_name: "AskUserQuestion",
            tool_input: { questions: [DEFAULT_QUESTION] },
            tool_use_id: qid,
          },
          () => {
            append(b.main, [answer(qid)], "result ask");
            setRegistry(b, "busy");
          },
        );
      }
    },
    () => (partial ? expectTasks("1/6 16", "7") : long ? expectTasks("5/12 41", "6") : expectTasks("2/5 40", "3")),
  );
  console.log("DONE v4-demo");
  const holding = args.hold ? hold(args.hold === true ? Number(args.seconds ?? 600) : Number(args.hold)) : Promise.resolve();
  await Promise.all([holding, ...hooks]);
}


/**
 * Fase 1: «Sim Islas». The script of the voxel world (docs/plan.md, D1), in 6 phases one every `--phase-seconds / --speed`
 * (default 6 s). Every line is written with the real clock; the EXPECT lines print the instants the AC compare against.
 */
const metadataLines = (sid) =>
  [
    { type: "last-prompt", lastPrompt: "x", sessionId: sid },
    { type: "custom-title", customTitle: "Sim", sessionId: sid },
    { type: "relocated", relocatedCwd: "C:\\sim\\x", sessionId: sid },
    { type: "agent-name", agentName: "Sim", sessionId: sid },
    { type: "atis-latch", atis: "", sessionId: sid },
    { type: "bridge-session", sessionId: sid, lastSequenceNum: 0 },
    { type: "api-request-route", provider: "anthropic", sessionId: sid },
  ].map((o) => JSON.stringify(o));

/** An assistant message that reports `input` + `output` tokens (counted as is). */
const usageLine = (at, input, output) =>
  JSON.stringify({
    type: "assistant",
    timestamp: iso(at),
    message: {
      id: uid("msg"),
      model: "sim-model",
      stop_reason: "tool_use",
      usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      content: [{ type: "text", text: "working" }],
    },
  });

async function islasScenario() {
  const speed = Math.max(0.1, Number(args.speed ?? 1));
  const gapMs = (Number(args["phase-seconds"] ?? 6) * 1000) / speed;
  const now = () => Date.now();
  const s = makeSession(0, "islas", { display: "Sim Islas", startedAgo: 0 });
  const regStart = JSON.parse(fs.readFileSync(s.regFile, "utf8")).startedAt;

  // «Sim Pausa»: finished 20 minutes ago, process alive (the desktop app keeps it warm)
  const p = makeSession(1, "pausa", { display: "Sim Pausa", registry: "idle", startedAgo: 40 * 60000 });
  const pEnd = now() - 20 * 60000;
  fs.writeFileSync(p.main, [userPrompt(p.cwd, "simulated prompt", pEnd - 5000), endTurn(pEnd), stopHook(pEnd + 100)].join("\n") + "\n");
  // «Sim Reanudada»: finished 3 hours ago, reopened by the app: 7 lines without a time, a fresh registry start
  if (args["with-resume"]) {
    const r = makeSession(2, "reanudada", { display: "Sim Reanudada", registry: "idle", startedAgo: 0 });
    const rEnd = now() - 3 * 3600000;
    fs.writeFileSync(r.main, [userPrompt(r.cwd, "simulated prompt", rEnd - 5000), endTurn(rEnd), stopHook(rEnd)].join("\n") + "\n");
    append(r.main, metadataLines(r.sid), "reanudada: 7 lines without a time");
    console.log(`EXPECT resume-first ${rEnd - 5000}`);
    console.log(`EXPECT resume-end ${rEnd}`);
  }
  if (args.revive) {
    setTimeout(() => {
      append(p.main, [userPrompt(p.cwd), toolUse(uid("toolu"), "Bash", { command: "ls" })], "pausa: new activity with a time");
      console.log(`CHECK revive ${now()}`);
    }, Number(args.revive) * 1000);
  }
  if (args["revive-meta"]) {
    setTimeout(() => {
      append(p.main, metadataLines(p.sid), "pausa: 7 lines without a time");
      console.log(`CHECK revive-meta ${now()}`);
    }, Number(args["revive-meta"]) * 1000);
  }

  // «Sim Historia» (Fase 1.1): 10 old finished subagents, each file time = its end
  if (args["with-history"]) {
    const h = makeSession(3, "historia", { display: "Sim Historia", registry: "busy", startedAgo: 3 * 3600000 });
    const types = ["gaisser-agents:software-architect", "gaisser-agents:software-engineer", "gaisser-agents:software-test-engineer"];
    const padMb = Number(args["history-mb"] ?? 0);
    const base = now() - 2 * 3600000;
    const endLine = (at) =>
      JSON.stringify({ type: "assistant", timestamp: iso(at), message: { id: uid("msg"), model: "sim-model", stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } });
    const padLine = (at) => JSON.stringify({ type: "user", timestamp: iso(at), message: { role: "user", content: "p".repeat(4000) } });
    for (let i = 0; i < 10; i++) {
      const start = base + i * 5 * 60000;
      const end = start + 3 * 60000;
      const type = types[i % 3];
      const tu = uid("toolu");
      const agentId = `h${String(i).padStart(3, "0")}${Math.random().toString(16).slice(2, 8)}`;
      fs.writeFileSync(path.join(h.subDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: type, description: `SUBJ-hist-${i}`, toolUseId: tu, spawnDepth: 1 }));
      const file = path.join(h.subDir, `agent-${agentId}.jsonl`);
      const lines = [userPrompt(h.cwd, "simulated sub prompt", start)];
      for (let k = 0; k < Math.floor((padMb * 1024 * 1024) / 4100); k++) lines.push(padLine(start + 1000));
      lines.push(usageLine(start + 60000, (i + 1) * 1000, 500), endLine(end));
      fs.writeFileSync(file, lines.join("\n") + "\n");
      fs.utimesSync(file, new Date(end), new Date(end));
      fs.appendFileSync(h.main, [toolUse(tu, "Agent", { subagent_type: type, description: `SUBJ-hist-${i}`, prompt: "simulated" }, "tool_use", start), toolResult(tu, "ok", end)].join("\n") + "\n");
      if (i >= 2) console.log(`EXPECT hist ${agentId} start=${start} end=${end} tokens=${(i + 1) * 1000 + 500}`);
    }
    console.log("EXPECT hist-archived 2");
    log("historia: 10 finished subagents");
  }

  console.log("READY islas");
  const plan = (input) => {
    const id = uid("toolu");
    return [toolUse(id, PLAN_TOOL, input), toolResult(id, "ok")];
  };
  const stepList = (first) => planItems([["Analizar", first], ["Planificar", "pending"], ["Ejecutar", "pending"], ["Revisar", "pending"]]);
  let phase = 0;
  const next = async (what) => {
    if (phase > 0) await sleep(gapMs);
    console.log(`PHASE ${phase++} ${what}`);
  };
  const launch = (type, desc, owner, depth, toolUseId, meta = {}) => {
    const agentId = `a${String(phase).padStart(3, "0")}${Math.random().toString(16).slice(2, 8)}`;
    fs.writeFileSync(
      path.join(s.subDir, `agent-${agentId}.meta.json`),
      JSON.stringify({ agentType: type, description: desc, toolUseId, spawnDepth: depth, ...meta }),
    );
    return { agentId, file: path.join(s.subDir, `agent-${agentId}.jsonl`), toolUseId };
  };

  // P0: the list, first step in progress
  await next("plan list, step 1 in progress");
  append(s.main, plan({ items: stepList("in_progress") }), "plan list");

  // P1: Main launches the architect in the foreground
  await next("main launches the architect");
  const tA = uid("toolu");
  append(s.main, [toolUse(tA, "Agent", { subagent_type: "gaisser-agents:software-architect", description: "SUBJ-architect", prompt: "simulated" })], "main launches architect");
  const arch = launch("gaisser-agents:software-architect", "SUBJ-architect", "main", 1, tA);
  const archStart = now();
  append(arch.file, [userPrompt(s.cwd, "simulated sub prompt", archStart), toolUse(uid("toolu"), "Read", { file_path: "src/a.ts" })], "architect works");

  // P2: the architect returns; step 1 done, step 2 starts
  await next("the architect returns");
  append(arch.file, [endTurn()], "architect ends");
  const archBack = now();
  append(s.main, [toolResult(tA, "Plan ready: three steps.", archBack)], "result of the architect");
  console.log(`EXPECT arch-worked ${archBack - archStart}`);
  const step1 = now();
  append(s.main, plan({ done: [1], start: 2 }), "plan: 1 done, 2 starts");
  console.log(`EXPECT step1 ${step1}`);

  // P3: Main launches the coder WITHOUT run_in_background; Claude Code moves it to the background by itself
  await next("main launches the coder (goes to the background by itself)");
  const tC = uid("toolu");
  append(s.main, [toolUse(tC, "Agent", { subagent_type: "gaisser-agents:software-engineer", description: "SUBJ-coder", prompt: "simulated" })], "main launches coder");
  const coder = launch("gaisser-agents:software-engineer", "SUBJ-coder", "main", 1, tC, { requestShape: "background" });
  append(coder.file, [userPrompt(s.cwd, "simulated sub prompt"), toolUse(uid("toolu"), "Read", { file_path: "src/b.ts" })], "coder works");
  const bgStart = now();
  append(s.main, [toolResult(tC, "Async agent launched successfully. You will be notified when it completes.", bgStart)], "ack of the coder");
  console.log(`EXPECT bg-start ${bgStart}`);
  const step2 = now();
  append(s.main, plan({ done: [2], start: 3 }), "plan: 2 done, 3 starts");
  console.log(`EXPECT step2 ${step2}`);

  // P4: the coder launches the tester (depth 2) and passes 100k counted tokens
  await next("the coder launches the tester and passes 100k tokens");
  const tT = uid("toolu");
  append(coder.file, [toolUse(tT, "Agent", { subagent_type: "gaisser-agents:software-test-engineer", description: "SUBJ-tester", prompt: "simulated" })], "coder launches tester");
  const tester = launch("gaisser-agents:software-test-engineer", "SUBJ-tester", coder.agentId, 2, tT);
  append(tester.file, [userPrompt(s.cwd, "simulated sub prompt"), toolUse(uid("toolu"), "Read", { file_path: "src/c.ts" })], "tester works");
  const milestone = now();
  append(coder.file, [usageLine(milestone, 80000, 40000)], "coder reaches 120k counted tokens");
  console.log(`EXPECT milestone 100000 ${milestone}`);
  const step3 = now();
  append(s.main, plan({ done: [3], start: 4 }), "plan: 3 done, 4 starts");
  console.log(`EXPECT step3 ${step3}`);

  // P5: the tester returns to the coder, the coder hands back to Main by itself
  await next("the tester returns to the coder; the coder hands back");
  append(tester.file, [endTurn()], "tester ends");
  append(coder.file, [toolResult(tT, "Tests pass.")], "result of the tester");
  const bgEnd = now();
  append(coder.file, [toolUse(uid("toolu"), "SubagentHandback", { message: "Done: SUBJ-handback" })], "coder hands back");
  console.log(`EXPECT bg-end ${bgEnd}`);

  // P6: Main asks; with --answer the user answers and the turn ends (step 4 stays in progress)
  await next("main asks a question");
  const q = uid("toolu");
  append(s.main, [askQuestion(q)], "main asks");
  console.log(`EXPECT question ${now()}`);
  if (args.answer || args.repeat) {
    await sleep(gapMs);
    append(s.main, [answer(q)], "the user answers");
    const end = now();
    append(s.main, [endTurn(end), stopHook(end)], "main ends the turn");
    const first = Date.parse(JSON.parse(fs.readFileSync(s.main, "utf8").split("\n")[0]).timestamp);
    console.log(`EXPECT turn-end ${end}`);
    console.log(`EXPECT session-elapsed ${end - Math.min(regStart, first)}`);
  } else {
    console.log("NOTE turn-end needs --answer (without it the question stays pending)");
  }
  if (args.repeat) {
    // P7: a new prompt; Main launches the architect a second time
    await next("repeat: new prompt, main launches the architect #2");
    append(s.main, [userPrompt(s.cwd, "second request")], "new prompt");
    const tA2 = uid("toolu");
    append(s.main, [toolUse(tA2, "Agent", { subagent_type: "gaisser-agents:software-architect", description: "SUBJ-architect-2", prompt: "simulated" })], "main launches architect #2");
    const arch2 = launch("gaisser-agents:software-architect", "SUBJ-architect-2", "main", 1, tA2);
    append(arch2.file, [userPrompt(s.cwd, "simulated sub prompt"), toolUse(uid("toolu"), "Read", { file_path: "src/a2.ts" })], "architect #2 works");
    console.log(`EXPECT repeat arch2 ${arch2.agentId}`);

    // P8: the architect #2 returns; Main launches the coder #2 (foreground), which launches the tester #2
    await next("repeat: the architect #2 returns; main launches the coder #2, which launches the tester #2");
    append(arch2.file, [endTurn()], "architect #2 ends");
    append(s.main, [toolResult(tA2, "Plan ready again.")], "result of the architect #2");
    const tC2 = uid("toolu");
    append(s.main, [toolUse(tC2, "Agent", { subagent_type: "gaisser-agents:software-engineer", description: "SUBJ-coder-2", prompt: "simulated" })], "main launches coder #2");
    const coder2 = launch("gaisser-agents:software-engineer", "SUBJ-coder-2", "main", 1, tC2);
    append(coder2.file, [userPrompt(s.cwd, "simulated sub prompt"), toolUse(uid("toolu"), "Read", { file_path: "src/b2.ts" })], "coder #2 works");
    console.log(`EXPECT repeat coder2 ${coder2.agentId}`);
    const tT2 = uid("toolu");
    append(coder2.file, [toolUse(tT2, "Agent", { subagent_type: "gaisser-agents:software-test-engineer", description: "SUBJ-tester-2", prompt: "simulated" })], "coder #2 launches tester #2");
    const tester2 = launch("gaisser-agents:software-test-engineer", "SUBJ-tester-2", coder2.agentId, 2, tT2);
    append(tester2.file, [userPrompt(s.cwd, "simulated sub prompt"), toolUse(uid("toolu"), "Read", { file_path: "src/c2.ts" })], "tester #2 works");
    console.log(`EXPECT repeat tester2 ${tester2.agentId}`);

    // P9: the tester #2 returns to the coder #2, the coder #2 returns to Main, the turn ends
    await next("repeat: the tester #2 returns; the coder #2 returns; the turn ends");
    append(tester2.file, [endTurn()], "tester #2 ends");
    append(coder2.file, [toolResult(tT2, "Tests pass again."), endTurn()], "result of the tester #2; coder #2 ends");
    append(s.main, [toolResult(tC2, "Done again.")], "result of the coder #2");
    const end2 = now();
    append(s.main, [endTurn(end2), stopHook(end2)], "main ends the second turn");
  }
  console.log("DONE islas");
  await hold(args.hold === true || args.hold === undefined ? Number(args.seconds ?? 600) : Number(args.hold));
}

async function lodScenario() {
  const s = makeSession(0, "lod", { display: "Sim LOD 12 islas", startedAgo: 0 });
  console.log("READY lod");
  await hold(Number(args["phase-seconds"] ?? 5));
  const roles = [...ROLES, ["general-purpose", "General"],
    ["gaisser-agents:product-spec", "Definir producto"], ["gaisser-agents:game-programmer", "Programar"],
    ["gaisser-agents:software-security-reviewer", "Revisar"], ["gaisser-agents:content-writer", "Escribir"]];
  for (const [index, role] of roles.entries()) {
    spawnSub(s, index, { role, background: true, idle: args.idle === true });
    await sleep(550);
  }
  if (args.idle === true) {
    append(s.main, [endTurn(), stopHook()], "LOD idle");
    setRegistry(s, "idle");
  }
  console.log("EXPECT islands=12");
  await hold(Number(args.seconds ?? 600));
}

/** An assistant line of Main with a given model and prompt split (N3). */
const ctxMsg = (model, input, cacheWrite, cacheRead, out = 500) =>
  JSON.stringify({
    type: "assistant",
    timestamp: iso(),
    message: {
      id: uid("msg"),
      model,
      stop_reason: "tool_use",
      usage: { input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: out },
      content: [{ type: "text", text: "x" }],
    },
  });

async function contextScenario() {
  const gapMs = Number(args.gap ?? 8) * 1000;
  const s = makeSession(0, "context", { display: "Sim Contexto", startedAgo: 0 });
  const sonnet = "claude-sonnet-4-5";
  const phases = [
    ["61 %", () => [ctxMsg(sonnet, 2, 3000, 120000)], "Contexto 61 % · 123k de 200k"],
    ["75 %", () => [ctxMsg(sonnet, 1, 2000, 148000)], "Contexto 75 % · 150k de 200k"],
    ["90 %", () => [ctxMsg(sonnet, 1, 1000, 180000)], "Contexto 90 % · 181k de 200k"],
    ["synthetic with usage 0", () => [ctxMsg("<synthetic>", 0, 0, 0, 0)], "Contexto 90 % · 181k de 200k"],
    ["compact_boundary", () => [compactBoundary()], "none"],
    ["9 %", () => [ctxMsg(sonnet, 5, 18000, 0)], "Contexto 9 % · 18k de 200k"],
    ["model changed to claude-opus-5-5", () => [ctxMsg("claude-opus-5-5", 2, 5000, 240000)], "Contexto 61 % · 245k de 400k"],
  ];
  for (const [i, [what, lines, expect]] of phases.entries()) {
    if (i > 0) await sleep(gapMs);
    append(s.main, lines(), `context ${what}`);
    console.log(`PHASE ${i + 1} ${what}`);
    console.log(`EXPECT context=${expect}`);
  }
  console.log("READY context");
  if (args.hold !== undefined) await hold(args.hold === true ? Number(args.seconds ?? 600) : Number(args.hold));
}

switch (scenario) {
  case "context":
    await contextScenario();
    break;
  case "lod":
    await lodScenario();
    break;
  case "islas":
    await islasScenario();
    break;
  case "v4-demo":
    await v4DemoScenario();
    break;
  case "tasks":
    await tasksScenario();
    break;
  case "perm":
    await permScenario();
    break;
  case "control":
    await controlScenario();
    break;
  case "usage-climb":
    await usageClimbScenario();
    break;
  case "usage-ranking":
    usageRankingScenario();
    break;
  case "flow-basic":
    flowBasicScenario();
    break;
  case "flow-nested":
    flowNestedScenario();
    break;
  case "flow-main-only":
    flowMainOnlyScenario();
    break;
  case "tokens-causes":
    tokensCausesScenario();
    break;
  case "metrics":
    await metricsScenario();
    break;
  case "timeline":
    await timelineScenario();
    break;
  case "timeline-new":
    await timelineNewScenario();
    break;
  case "timeline-big":
    await timelineBigScenario();
    break;
  case "waiting":
    await waitingScenario();
    break;
  case "waiting-background":
    await waitingBackgroundScenario();
    break;
  case "stale":
    await staleScenario();
    break;
  case "waiting-finished":
    await waitingFinishedScenario();
    break;
  case "waiting-permission":
    await waitingPermissionScenario();
    break;
  case "waiting-burst":
    await waitingBurstScenario();
    break;
  case "waiting-readonly":
    await waitingReadonlyScenario();
    break;
  case "multi-team":
    await multiTeamScenario();
    break;
  case "walk":
    await walkScenario();
    break;
  case "relay":
    await relayScenario();
    break;
  case "overflow":
    await overflowScenario();
    break;
  case "static":
    await staticScenario();
    break;
  case "basic": {
    const s = makeSession(0, "basic");
    console.log("READY basic");
    await basicScenario(s, Number(args.seconds ?? 30));
    await hold(Number(args.hold ?? 0));
    break;
  }
  case "spawn":
    await spawnScenario();
    break;
  case "multi":
    await multiScenario();
    break;
  case "soak":
    await soakScenario();
    break;
  default:
    console.error(`unknown scenario: ${scenario}`);
    process.exit(2);
}
