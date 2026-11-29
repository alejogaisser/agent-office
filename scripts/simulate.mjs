#!/usr/bin/env node
// Writes synthetic Claude Code sessions into a temp "claude dir" so the app can be
// exercised without real sessions. No dependencies.
//
//   node scripts/simulate.mjs --root <dir> --scenario static|basic|spawn|multi|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst
//        [--subs 4] [--sessions 5] [--idle] [--minutes 10] [--rate 20] [--seconds 600]
//        basic:              [--hold <s>]  keep the registry file alive s seconds after end of turn
//        waiting:            [--quiet] [--question-age <s>] [--answer-after 180]   (prints C_PID; C has its own process)
//        waiting-background: [--bg-seconds 60] [--no-resume]
//        waiting-finished:   [--reason finished|question|permission] [--age <s>] [--reply-after <s>]
//                            [--no-registry] [--distractors] [--seconds 4000]
//        waiting-readonly:   [--command-length 320] [--malformed] [--seconds 600]   (prints CMD_LEN)
//        waiting-permission: [--answer-after <s>] [--seconds 600]   (A busy, B waits for permission 3 s in; prints CHECK AC7)
//        waiting-burst:      [--spread 2.5] [--seconds 300]   (A works; P1..P3 wait for permission within --spread s; prints T0 and CHECK AC9b end)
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
if (!root || typeof root !== "string") {
  console.error("usage: simulate.mjs --root <dir> --scenario static|basic|spawn|multi|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst");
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
function makeSession(index, name, { pid = process.pid, registry = "busy" } = {}) {
  const cwd = `C:\\sim\\${name}`;
  const slug = cwd.replace(/[^A-Za-z0-9]/g, "-");
  const sid = `00000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`;
  const dir = path.join(projectsDir, slug);
  fs.mkdirSync(path.join(dir, sid, "subagents"), { recursive: true });
  const main = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(main, userPrompt(cwd) + "\n");
  const regFile = path.join(sessionsDir, `${process.pid}${index === 0 ? "" : String(index).padStart(3, "0")}.json`);
  const s = { sid, cwd, name, index, pid, regFile, main, subDir: path.join(dir, sid, "subagents"), subs: [] };
  if (registry) {
    fs.writeFileSync(
      regFile,
      JSON.stringify({ pid, sessionId: sid, cwd, name: `Sim ${name}`, status: registry, startedAt: Date.now() - index * 60000, updatedAt: Date.now() }),
    );
    registryFiles.push(regFile);
  }
  return s;
}

/** Rewrites the registry file of a session with a new status and updatedAt. */
function setRegistry(s, status) {
  fs.writeFileSync(
    s.regFile,
    JSON.stringify({ pid: s.pid, sessionId: s.sid, cwd: s.cwd, name: `Sim ${s.name}`, status, startedAt: Date.now() - s.index * 60000, updatedAt: Date.now() }),
  );
  if (!registryFiles.includes(s.regFile)) registryFiles.push(s.regFile);
  log(`registry ${s.name} ${status}`);
}

/** Spawns a foreground (or background) subagent: parent tool_use + subagent files. */
function spawnSub(s, i, { idle = false, background = false, role } = {}) {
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
  const body = [userPrompt(s.cwd, "simulated sub prompt")];
  const readId = uid("toolu");
  body.push(idle ? endTurn() : toolUse(readId, "Read", { file_path: `src/file${i}.ts` }));
  append(file, body, `subagent ${agentId} (${type})`);
  s.subs.push({ agentId, file, toolUseId, readId: idle ? null : readId });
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

switch (scenario) {
  case "waiting":
    await waitingScenario();
    break;
  case "waiting-background":
    await waitingBackgroundScenario();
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
