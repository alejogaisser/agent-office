#!/usr/bin/env node
// Re-records ui/src/dev/islas.ndjson from the real core.
//
//   node scripts/record-fixture.mjs [--out ui/src/dev/islas.ndjson] [--raw <file>] [--speed 0.6] [--keep]
//
// Method: runs `simulate.mjs --scenario islas --answer` in an isolated temp root, reads it with
// `office-dump --once --follow --claude-dir <root>` (never ~/.claude) and stops both when the dump has been
// quiet for a while after the simulator ended. Then it normalizes every message:
//   - ids: the session ids become fx-islas / fx-pausa, agent ids main/arch1/coder1/tester1, temp paths C:/sim/<x>;
//   - t: the message's own latest time field (atMs, lastActivityAt, activitySince...) minus the snapshot's generatedAt,
//     NOT the arrival time, because the core finds subagent files with a 15 s rescan (RESCAN_MS) and arrives late;
//   - time fields become offsets from the script start (the same basis as t, what fixture.ts expects); durations are left alone;
//   - consecutive deltas with the same t are kept in arrival order.
// Then it re-adds the hand-made `fixtureOnly` sibling leg (architect -> coder), which the real data never has.
// Requires target/debug/office-dump(.exe): `cargo build -p office-core --bin office-dump`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d; };
const out = path.resolve(repo, opt("out", "ui/src/dev/islas.ndjson"));
const rawIn = opt("raw", null);
const speed = opt("speed", "0.6");
const keep = argv.includes("--keep");
const TIME_KEYS = new Set(["startedAt", "lastActivityAt", "activitySince", "atMs", "since", "updatedAt", "closedAt", "completedAt", "resetsAt", "generatedAt"]);
const QUIET_MS = 25000; // > RESCAN_MS (15 s) so the last rescan lands
const MAX_MS = 180000;

async function record() {
  const exe = path.join(repo, "target", "debug", process.platform === "win32" ? "office-dump.exe" : "office-dump");
  if (!fs.existsSync(exe)) throw new Error(`falta ${exe}: cargo build -p office-core --bin office-dump`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "islas-rec-"));
  const root = path.join(tmp, "claude");
  const sim = spawn(process.execPath, [path.join(here, "simulate.mjs"), "--root", root, "--scenario", "islas", "--answer", "--speed", speed, "--hold", "3"], { stdio: ["ignore", "pipe", "inherit"] });
  let simDone = false;
  sim.on("exit", () => { simDone = true; });
  await new Promise((res, rej) => {
    let buf = "";
    sim.stdout.on("data", (d) => { buf += d; if (buf.includes("READY islas")) res(); });
    sim.on("exit", () => rej(new Error("el simulador termino antes de READY")));
  });
  sim.stdout.on("data", () => {});
  const dump = spawn(exe, ["--claude-dir", root, "--once", "--follow"], { stdio: ["ignore", "pipe", "inherit"] });
  const lines = [];
  let last = Date.now();
  let buf = "";
  dump.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { lines.push({ arrived: Date.now(), line: l }); last = Date.now(); } }
  });
  const started = Date.now();
  while (!((simDone && Date.now() - last > QUIET_MS) || Date.now() - started > MAX_MS)) await new Promise((r) => setTimeout(r, 500));
  dump.kill(); sim.kill();
  if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
  return { root: root.replace(/\\/g, "/"), lines };
}

/** Largest time-key value anywhere in `v`. */
function latest(v, acc = { max: -Infinity }) {
  if (Array.isArray(v)) v.forEach((x) => latest(x, acc));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (TIME_KEYS.has(k) && typeof x === "number" && x > 0) acc.max = Math.max(acc.max, x); else latest(x, acc); }
  return acc.max;
}
function shift(v, base) {
  if (Array.isArray(v)) return v.map((x) => shift(x, base));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, TIME_KEYS.has(k) && typeof x === "number" ? x - base : shift(x, base)]));
  return v;
}

function normalize({ root, lines }) {
  const msgs = lines.map((l, n) => ({ n, o: JSON.parse(l.line) }));
  let text = JSON.stringify(msgs.map((m) => m.o));
  const slug = { "Sim Islas": "islas", "Sim Pausa": "pausa" };
  // ids and paths
  const sessions = new Map();
  for (const m of msgs) for (const s of m.o.sessions ?? m.o.sessionsUpserted ?? []) sessions.set(s.id, s);
  const ids = { "Sim Islas": "fx-islas", "Sim Pausa": "fx-pausa" };
  for (const s of sessions.values()) {
    const fx = ids[s.title];
    if (!fx) throw new Error(`sesion inesperada: ${s.title}`);
    text = text.split(s.id).join(fx);
  }
  const roleId = { "software-architect": "arch1", "software-engineer": "coder1", "software-test-engineer": "tester1" };
  const agentMap = new Map();
  for (const m of msgs) for (const a of [...(m.o.agentsUpserted ?? []).map((x) => x[1]), ...(m.o.sessions ?? []).flatMap((s) => s.agents)]) {
    if (a.parentId === null) agentMap.set(a.id, "main");
    else if (roleId[a.role?.key]) agentMap.set(a.id, roleId[a.role.key]);
  }
  for (const [real, fx] of agentMap) if (real !== fx) text = text.split(`"${real}"`).join(`"${fx}"`);
  const arr = JSON.parse(text);
  // the simulator already uses C:\\sim\\<x> as cwd; make cwd and project the same forward-slash path
  const fixPaths = (v) => {
    if (Array.isArray(v)) v.forEach(fixPaths);
    else if (v && typeof v === "object") {
      if (typeof v.cwd === "string" && typeof v.title === "string" && slug[v.title]) { v.cwd = v.project = `C:/sim/${slug[v.title]}`; }
      Object.values(v).forEach(fixPaths);
    }
  };
  fixPaths(arr);
  // the core marks sessions closed once the simulator removes its registry file at the end; the fixture keeps the last live state
  for (const d of arr.slice(1)) if (d.sessionsUpserted) d.sessionsUpserted = d.sessionsUpserted.filter((x) => x.status !== "closed");
  for (let i = arr.length - 1; i > 0; i--) {
    const d = arr[i];
    if (!Object.values(d).some((x) => Array.isArray(x) && x.length)) arr.splice(i, 1);
  }
  if (JSON.stringify(arr).includes(root.replace(/\\/g, "/")) && root) throw new Error("quedo la ruta temporal en la salida");
  const first = arr[0];
  if (!first.sessions) throw new Error("el primer mensaje no es un snapshot");
  const t0 = first.generatedAt;
  const res = [{ t: 0, base: t0, snapshot: first }];
  let prev = 0;
  for (const d of arr.slice(1)) {
    const mx = latest(d);
    let t = Number.isFinite(mx) ? Math.max(0, mx - t0) : prev;
    t = Math.max(t, prev);
    prev = t;
    res.push({ t, base: t0, delta: d });
  }
  return res.map(({ t, base, snapshot, delta }) => (snapshot ? { t, snapshot: shift(snapshot, base) } : { t, delta: shift(delta, base) }));
}

const recorded = rawIn
  ? { root: "", lines: fs.readFileSync(rawIn, "utf8").split("\n").filter(Boolean).map((line) => ({ line })) }
  : await record();
if (!rawIn && opt("save-raw", null)) fs.writeFileSync(opt("save-raw"), recorded.lines.map((l) => l.line).join("\n") + "\n");
const msgs = normalize(recorded);
// hand-made leg: architect -> coder as siblings, right after the coder is launched
const coderIdx = msgs.findIndex((m) => m.delta?.story?.some((e) => e.kind === "delegated" && e.toRole === "software-engineer"));
if (coderIdx < 0) throw new Error("no encontre el delegado al coder");
const tLeg = msgs[coderIdx].t + 3000;
const leg = { t: tLeg, delta: { sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [{ sessionId: "fx-islas", kind: "spawn", fromAgentId: "arch1", toAgentId: "coder1", fromTeam: null, toTeam: null, relayFromAgentId: null, atMs: tLeg, fixtureOnly: true }] } };
msgs.push(leg);
msgs.sort((a, b) => a.t - b.t);
fs.writeFileSync(out, msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
console.log(`escrito ${out}: ${msgs.length} mensajes, ${msgs[msgs.length - 1].t} ms`);
