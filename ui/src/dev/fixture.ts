// Fase 1 (C0): DEV-only fake backend. ipc.ts loads this module with a dynamic import only when
// `import.meta.env.DEV` and `?fixture=islas` are both present, so it never reaches the production build.
//
// `islas.ndjson` has one message per line: `{"t": ms, "snapshot": ...}` or `{"t": ms, "delta": ...}`.
// Every time field (startedAt, lastActivityAt, activitySince, atMs, since, updatedAt, closedAt, completedAt,
// resetsAt, generatedAt) is an offset in ms from the script start (the same basis as `t`); it becomes epoch ms here.
// Durations (workedMs, elapsedMs, sessionElapsedMs) are not shifted.
//
// `carga=N` makes the first N `get_snapshot` fail, and `vacia=1` answers a core without sessions (`__aoLoads()` counts them);
// `lento=ms` makes the core take that long to give a history.
// Query: `fixture=islas`, `flujo=1|largo` (ADR 0040: models, asked models and agents of other plugins), `loop=1` (repeat), `speed=2` (play faster), `sessions=N` (N7: 2-8, extra static sessions), `codex=1` (N8B-B2: two Codex sessions),
// `tarea=relevo|paralelo|lanzado|lanzados|largo|permisos` (ADR 0038: fx-islas shares its task with other sessions),
// `lectura=1` (with `tarea=permisos`: the other session's permission can only be read), `personas=N` (ADR 0041: N agents
// on the Engineer island), `mensajes=1` (ADR 0042/0043: Main writes again to two agents, one of them with a relay),
// `opencode=recorrido|abierta|sin-padre|proveedores|estados|cortados|sola|solo-tokens|sin-declarar` (docs/plan/etapa-3-ia-en-islas.md:
// only a session of OpenCode, with the deltas of the tests of Rust at their hours; `paso=N` opens at that delta and stays),
// `proyecto=lista|llena` (ADR 0038: fx-islas is one task of a repository with others; `esperan=1` with `lista`: three more
// sessions that wait, ADR 0055), `roles=1` (Fase 1.1: after the first run, each role
// is called a second time: `islas-roles.ndjson`, offsets from the same script start; 6 relays). The script is the one
// `simulate.mjs --scenario islas` plays (phases 1-6; `--repeat` plays the roles tail), plus `fixtureOnly` sibling legs
// the real data never has.
import chain from "../../../crates/office-core/tests/fixtures/opencode/deltas.json";
import raw from "./islas.ndjson?raw";
import rolesRaw from "./islas-roles.ndjson?raw";
import { informs } from "../session-presentation";
import { Store } from "../store";
import type {
  AgentCard, AgentView, CodexLimits, ControlHold, ControlPermHold, ControlStatus, Delta, LegView, PlaceView, ProjectView, QuestionView, QuotaUpdate, SessionView, Snapshot, StoryEvent, StoryView, ToolInfo,
} from "../types";

interface Msg {
  t: number;
  snapshot?: Snapshot;
  delta?: Delta;
}

const TIME_KEYS = new Set([
  "startedAt", "lastActivityAt", "activitySince", "atMs", "since", "updatedAt", "closedAt", "completedAt", "resetsAt", "generatedAt", "roundStartedAt", "cutAt",
]);
/** Quiet time after the last message before a `loop=1` run starts over. */
const LOOP_GAP_MS = 6000;
const SESSION_IDS = ["fx-islas", "fx-pausa"];
// ADR 0039: `tool` as the contract has it. The script is Claude's and its .ndjson stays as it is.
const CLAUDE_TOOL: ToolInfo = {
  id: "claude", label: "Claude",
  informs: ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"],
};
const CODEX_TOOL: ToolInfo = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const ANTIGRAVITY_TOOL: ToolInfo = { id: "antigravity", label: "Antigravity", informs: ["status", "subagents", "tokens", "model", "waits"] };
/** N2: the skill that Architect calls at this offset (ms from the script start); the card shows it live. */
const LIVE_SKILL_AT = 50_000;
const LIVE_SKILL = "fixture-agents:n2-live";

const query = new URLSearchParams(location.search);
const withRoles = query.get("roles") === "1";
const taskCase = query.get("tarea");
const projectCase = query.get("proyecto");
// `&esperas=ya`: the waits are there when the app opens; in `&proyecto=lista`, fx-flechas asks for a permission
const openWaiting = query.get("esperas") === "ya";
// ADR 0055: with `&proyecto=lista`, `&esperan=1` adds three sessions that wait, in two more tasks (see `projectScene`)
const manyWait = query.get("esperan") === "1";
/** Whether the sessions come with their places, as the core sends them. */
const placed = taskCase !== null || projectCase !== null;

const script: Msg[] = (withRoles ? `${raw}\n${rolesRaw}` : raw)
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l) as Msg)
  .sort((a, b) => a.t - b.t);

const loop = query.get("loop") === "1";
const speed = Math.min(20, Math.max(0.1, Number(query.get("speed")) || 1));

function shift<T>(v: T, base: number): T {
  if (Array.isArray(v)) return v.map((x) => shift(x, base)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = TIME_KEYS.has(k) && typeof x === "number" ? x + base : shift(x, base);
    }
    return out as T;
  }
  return v;
}

const listeners = new Set<(d: Delta) => void>();
const state = new Store();
let story: StoryEvent[] = [];
let timers: number[] = [];
let base = 0;
let started = false;

// N2: the script has no plugins or skills (the .ndjson has none). Architect and Engineer come from a made-up plugin;
// Test engineer stays without one, so the card has a built-in to show. Skills are fixed names, never text.
let liveSkill = false;
function decorate(a: AgentView): AgentView {
  if (a.role.key === "software-architect" || a.role.key === "software-engineer") a.role.plugin = "fixture-agents";
  if (a.id === "main") a.skills = ["gaisser-agents:software-team", "claude-api"];
  if (a.role.key === "software-architect") a.skills = ["fixture-agents:diseno", "adr", ...(liveSkill ? [LIVE_SKILL] : [])];
  if (flow !== null || placed) Object.assign(a, FLOW_MODELS[a.id]);
  return a;
}

// ADR 0040: `&flujo=1` gives the script's agents made-up titles and models (one asked alias that resolves, one that does
// not) and adds to fx-islas a second Architect launched by Engineer (a tie), two more Test engineers launched by Main (a
// majority; one titled like its name), agents whose role names nobody (one alone with a title, three General ones, one of
// them untitled, and one «claude» without a title) and agents of other plugins: ten calls of one (one without launcher,
// one whose launcher left, one without title, one with hidden characters and one with a very long title), one without
// model and one named like a retired agent. `&flujo=largo` uses the longest names and titles.
const flow = query.get("flujo");
const LONG_MODEL = `claude-${"opus-muy-largo-".repeat(3)}version-99`.padEnd(64, "9").slice(0, 64);
const LONG_PLUGIN = "un-plugin-con-un-nombre-larguisimo-".padEnd(64, "x");
const LONG_NAME = "revisor-de-todo-lo-que-se-pueda-".padEnd(64, "y");
const LONG_TITLE = "Revisar-uno-por-uno-todos-los-modulos-".padEnd(200, "z");
const FLOW_MODELS: Record<string, Partial<AgentView>> = flow === "largo"
  ? {
    main: { model: LONG_MODEL },
    arch1: { model: LONG_MODEL },
    coder1: { model: LONG_MODEL, askedModel: "opus", modelDiffers: true },
    tester1: { model: LONG_MODEL },
  }
  : {
    main: { model: "claude-opus-5-5-20261201" },
    arch1: { model: "claude-opus-5-5-20261201", askedModel: "opus", description: "Diseñar la ficha de agentes" },
    coder1: { model: "claude-sonnet-5-5-20261201", askedModel: "opus", modelDiffers: true, description: "Arreglar la flecha de los bordes" },
    tester1: { model: "claude-haiku-4-5", description: "Probar la ficha en 900x600" },
  };
function flowAgents(main: AgentView): AgentView[] {
  if (flow === null) return [];
  const long = flow === "largo";
  const agent = (id: string, key: string, label: string, plugin: string | null, n: number, over: Partial<AgentView> = {}): AgentView => ({
    ...structuredClone(main), id, parentId: "main", skills: [], activity: "done", spawnDepth: 1, model: null, description: null,
    startedAt: main.startedAt + n * 60_000, lastActivityAt: main.startedAt + n * 60_000 + 30_000,
    role: plugin === null
      ? { ...main.role, key, label, team: "software", room: key }
      : { ...main.role, key, label, team: "general", room: "general-other", plugin },
    ...over,
  });
  const foreign = (id: string, plugin: string, name: string, n: number, over: Partial<AgentView> = {}): AgentView => {
    const title = name.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
    return agent(id, `${plugin}:${name}`, `${title} (${plugin})`, plugin, n, over);
  };
  /** A role that names nobody: the core's key and label, in the general team. */
  const unnamed = (id: string, key: string, label: string, n: number, description: string | null): AgentView => agent(id, key, label, null, n, {
    role: { ...main.role, key, label, team: "general", room: "general-other", plugin: null }, model: "claude-sonnet-5-5", description,
  });
  if (long) {
    return [
      foreign("fl-long", LONG_PLUGIN, LONG_NAME, 3, { model: LONG_MODEL, askedModel: "haiku", modelDiffers: true, activity: "running", description: LONG_TITLE }),
      unnamed("fl-long-solo", "subagent", "Subagent", 4, LONG_TITLE),
    ];
  }
  const ext = Array.from({ length: 10 }, (_, i) => foreign(`fl-ext-${i}`, "otro-plugin", "tester", i + 1, { model: "deepseek-chat", description: `Revisar el módulo ${i + 1}` }));
  ext[3].description = "Revisar\u202e el\u200b\u0007  módulo\n4";
  ext[4].description = null;
  ext[5].description = "Revisar uno por uno todos los módulos que todavía dependen del formato anterior de eventos";
  ext[9] = { ...ext[9], model: null, askedModel: "haiku", activity: "running", description: "Resumir los cambios del tramo" };
  ext[8] = { ...ext[8], parentKnown: false };
  ext[7] = { ...ext[7], parentId: "fl-gone" };
  ext[6] = { ...ext[6], parentId: "coder1", spawnDepth: 2 };
  return [
    agent("fl-arch-2", "software-architect", "Architect", null, 0, { parentId: "coder1", spawnDepth: 2, model: "claude-opus-5-5", description: "Revisar el contrato de datos" }),
    agent("fl-tester-2", "software-test-engineer", "Test engineer", null, 2, { model: "claude-sonnet-5-5", description: "Romper el recorte de nombres" }),
    agent("fl-tester-3", "software-test-engineer", "Test engineer", null, 1, { model: "claude-haiku-4-5", description: "test engineer" }),
    unnamed("fl-solo", "subagent", "Subagent", 6, "Buscar dónde se arma el cartel"),
    unnamed("fl-gen-1", "general-purpose", "General", 7, "Revisar las dependencias"),
    unnamed("fl-gen-2", "general-purpose", "General", 8, "Medir el arranque de la app"),
    unnamed("fl-gen-3", "general-purpose", "General", 9, null),
    unnamed("fl-claude", "claude", "Claude (agente)", 10, null),
    ...ext,
    foreign("fl-helper", "qa-tools", "helper", 4, { parentKnown: false }),
    foreign("fl-devops", "otro-plugin", "software-devops", 5, { model: "qwen3:8b", modelVia: "ollama" }),
  ];
}
// `&retirados=1|instalados|ajeno` adds to fx-islas one idle agent per role gaisser-agents 5.0.0 retired, plus one it never
// had (`software-nuevo`), all from the plugin `gaisser-agents` (`ajeno`: from another one). With `instalados` the stub
// still finds their definition; otherwise it answers `missing`.
const retiredCase = query.get("retirados");
const RETIRED_KEYS = [
  "software-performance-reviewer", "software-db-engineer", "software-devops", "software-diagrammer", "software-docs-writer",
  "product-spec", "content-brand", "content-writer", "game-designer", "game-network-engineer", "game-programmer",
  "game-technical-artist",
];
function retiredAgents(main: AgentView): AgentView[] {
  if (retiredCase === null) return [];
  const plugin = retiredCase === "ajeno" ? "otro-plugin" : "gaisser-agents";
  return [...RETIRED_KEYS, "software-nuevo"].map((key) => {
    const team = key.split("-")[0];
    return {
      ...structuredClone(main), id: `rt-${key}`, parentId: "main", skills: [], activity: "done", spawnDepth: 1,
      role: { ...main.role, key, label: key, team, room: `${team}-other`, plugin },
    };
  });
}

// ADR 0041: `&personas=N` (up to 200) puts N Engineers on fx-islas, counting the one of the script, which arrives later:
// most are done, some work and some wait. Titles and models are made up.
const personCount = Math.min(200, Math.max(0, Math.floor(Number(query.get("personas"))) || 0));
function crowd(main: AgentView): AgentView[] {
  return Array.from({ length: Math.max(0, personCount - 1) }, (_, i) => decorate({
    ...structuredClone(main), id: `ps-${String(i + 1).padStart(3, "0")}`, parentId: "main", skills: [], spawnDepth: 1,
    role: { ...main.role, key: "software-engineer", label: "Engineer", team: "software", room: "software-engineer" },
    activity: i % 5 === 1 ? "writing" : i % 7 === 3 ? "waiting" : "done",
    model: ["claude-sonnet-5-5", "claude-haiku-4-5", "claude-opus-5-5", null][i % 4], description: `Tarea de prueba ${i + 1}`,
    startedAt: main.startedAt + i + 1, lastActivityAt: main.startedAt + i + 30_000,
  }));
}

// ADR 0042/0043: `&mensajes=1` weaves into the script, once both are done, a message of Main to Engineer that carries the
// report of Test engineer; Engineer works again and reports; then Main writes to Architect, which stays at work. The
// later events of fx-islas are renumbered, so the history keeps one number per event.
const withMessages = query.get("mensajes") === "1";
function messaging(msgs: Msg[]): Msg[] {
  const at = 52_000;
  const before = msgs.filter((m) => m.t < at);
  const agentOf = (id: string): AgentView => before.flatMap((m) => m.delta?.agentsUpserted ?? []).filter(([, a]) => a.id === id).at(-1)![1];
  const session = before.flatMap((m) => m.delta?.sessionsUpserted ?? []).filter((x) => x.id === "fx-islas").at(-1)!;
  const seq = session.storyRev!;
  const change = (t: number, n: number, agent: AgentView, ev: object, more: Partial<Delta> = {}): Msg => ({
    t,
    delta: {
      sessionsUpserted: [{ ...session, storyRev: seq + n }], sessionsRemoved: [], agentsUpserted: [["fx-islas", agent]],
      agentsRemoved: [], spawned: [], handoffs: [], story: [{ sessionId: "fx-islas", seq: seq + n, atMs: t, ...ev } as StoryEvent], ...more,
    },
  });
  const woken = (id: string, t: number): AgentView => ({
    ...agentOf(id), activity: "thinking", activitySince: t, lastActivityAt: t, roundStartedAt: t,
  });
  const messaged = (to: string, after: string[]) => ({ kind: "messaged", fromAgentId: "main", toAgentId: to, afterAgentIds: after });
  const ends = at + 3000;
  const added = [
    change(at, 1, woken("coder1", at), messaged("coder1", ["tester1"])),
    change(ends, 2, { ...woken("coder1", at), activity: "done", activitySince: ends, lastActivityAt: ends },
      { kind: "handback", fromAgentId: "coder1", toAgentId: "main", workedMs: ends - at }, {
        reports: [{ sessionId: "fx-islas", fromAgentId: "coder1", toAgentId: "main", seq: seq + 2, atMs: ends }],
        handoffs: [{ sessionId: "fx-islas", kind: "return", fromAgentId: "coder1", toAgentId: "main", fromTeam: "software", toTeam: null, relayFromAgentId: null, atMs: ends }],
      }),
    change(at + 5000, 3, woken("arch1", at + 5000), messaged("arch1", [])),
  ];
  const renumbered = msgs.filter((m) => m.t >= at).map((m): Msg => (!m.delta ? m : {
    t: m.t,
    delta: {
      ...m.delta,
      sessionsUpserted: m.delta.sessionsUpserted.map((x) => (x.id === "fx-islas" && (x.storyRev ?? 0) >= seq ? { ...x, storyRev: x.storyRev! + added.length } : x)),
      story: m.delta.story?.map((e) => (e.sessionId === "fx-islas" ? { ...e, seq: e.seq + added.length } : e)),
    },
  }));
  return [...before, ...added, ...renumbered].sort((a, b) => a.t - b.t);
}
const played = withMessages ? messaging(script) : script;

function decorated(d: Delta): Delta {
  for (const s of d.sessionsUpserted) {
    s.tool ??= CLAUDE_TOOL;
    if (taskCase !== null) s.placeId = TASK_IDS.includes(s.id) ? TASK_ID : s.id;
    if (projectCase !== null) s.placeId = projectPlaces.get(s.id) ?? s.id;
  }
  for (const [, a] of d.agentsUpserted) decorate(a);
  return d;
}

const CARD_BYTES = 32 * 1024;
function cardPrompt(head: string, bytes: number): string {
  let text = `${head}\n`;
  while (text.length < bytes) text += "Linea de prueba de la definicion del agente del plugin de prueba.\n";
  return text.slice(0, bytes);
}
let cardCalls = 0;
/** N2: the definition of an agent in a made-up plugin. Counts the calls (`__aoFixture.cardCalls`). */
function agentCard(plugin: unknown, name: unknown): AgentCard {
  cardCalls++;
  (window as unknown as { __aoFixture?: unknown }).__aoFixture = { cardCalls, lastCard: [plugin, name] };
  const empty = { description: null, model: null, prompt: null, promptBytes: 0, promptTruncated: false, plugin: null, version: null };
  if (plugin == null) return { ...empty, status: "builtin" };
  if (plugin === "otro-plugin" && name === "tester") {
    return { ...empty, status: "ok", description: "Definicion de prueba del tester de otro plugin.", plugin: "otro-plugin", version: "0.1.0" };
  }
  if (retiredCase === "instalados" && RETIRED_KEYS.includes(String(name))) {
    return { ...empty, status: "ok", description: "Definicion de prueba de un agente retirado.", plugin: "gaisser-agents", version: "4.0.0" };
  }
  if (name === "software-architect") {
    return {
      status: "ok", description: "Definicion de prueba del arquitecto del plugin de prueba.", model: "opus",
      prompt: cardPrompt("N2-PLUGIN-SENTINEL arquitecto", CARD_BYTES), promptBytes: CARD_BYTES, promptTruncated: true,
      plugin: "fixture-agents", version: "1.0.0",
    };
  }
  if (name === "software-engineer") {
    const prompt = cardPrompt("N2-PLUGIN-SENTINEL engineer", 5300);
    return {
      status: "ok", description: "Definicion de prueba del engineer del plugin de prueba.", model: "sonnet",
      prompt, promptBytes: prompt.length, promptTruncated: false, plugin: "fixture-agents", version: "1.0.0",
    };
  }
  return { ...empty, status: "missing" };
}

function emit(d: Delta): void {
  state.apply(d);
  for (const id of d.placesRemoved ?? []) places.delete(id);
  for (const p of d.placesUpserted ?? []) places.set(p.id, p);
  if (d.story?.length) story.push(...d.story);
  for (const cb of [...listeners]) cb(d);
}

function snapshotAsDelta(s: Snapshot): Delta {
  return {
    sessionsUpserted: s.sessions.map((x) => ({ ...x, agents: [] })),
    sessionsRemoved: [],
    agentsUpserted: s.sessions.flatMap((x) => x.agents.map((a): [string, typeof a] => [x.id, a])),
    agentsRemoved: [],
    spawned: [],
    handoffs: [],
  };
}

// N7: `&sessions=N` (2-8) adds N-2 static sessions cloned from fx-islas, so the edge arrows have company: ids fx-extra-<k>,
// names «Proyecto <k>» (made up, never a prompt). k=1 and k=5 start before fx-islas, the others after; k=2 asks for a
// permission, k=3 asks a question and the rest work. Without the parameter nothing changes.
const extraCount = Math.min(8, Math.max(2, Math.floor(Number(query.get("sessions"))) || 2)) - 2;
function extraSessions(sessions: Snapshot["sessions"]): Snapshot["sessions"] {
  const from = sessions.find((x) => x.id === "fx-islas");
  if (!from || extraCount === 0) return [];
  return Array.from({ length: extraCount }, (_, i) => {
    const k = i + 1;
    const x = structuredClone(from);
    const before = k % 4 === 1;
    const steps = before ? Math.ceil(k / 4) : k - Math.ceil(k / 4);
    x.id = `fx-extra-${k}`;
    x.displayName = `Proyecto ${k}`;
    x.title = `SECRET-TITLE ${k}`; // like a prompt: the arrows must never show it (test:edges)
    x.project = `C:/sim/proyecto-${k}`;
    x.cwd = x.project;
    x.startedAt = from.startedAt + (before ? -1 : 1) * steps * 10 * 60_000;
    x.lastActivityAt = from.lastActivityAt - 1000 * k;
    x.status = k === 2 || k === 3 ? "waiting" : "working";
    x.wait = k === 2 ? { reason: "permission", since: from.startedAt } : k === 3 ? { reason: "question", since: from.startedAt } : null;
    x.waitDetail = k === 2
      ? { kind: "tool", tool: "SECRET-DETAIL", command: null, target: null, truncated: false }
      : k === 3
        ? { kind: "questions", questions: [{ question: "Which option do you prefer?", header: "Option", multiSelect: false, options: [{ label: "Option A", description: null }] }] }
        : null;
    return x;
  });
}

// N8B-B2: `&codex=1` adds two static, invented Codex sessions shaped like the core's (no displayName, cwd, skills or
// story; context without a limit): one working, in a folder named like the Claude one, and one paused. With it, the tests
// get `__aoDelta(delta)`, `__aoCalls()` (invocations by command) and `__aoRefuse` (ids `dismiss_session` refuses).
// `&tarea=` and `&proyecto=` give the same three.
const withCodex = query.get("codex") === "1";
const CODEX_TITLES: Record<string, string> = { "cx-coder": "Revisar el importador", "cx-writer": "Escribir la guía", "cx-unknown": "Buscar la fuga de memoria" };
const CODEX_IDS = ["codex:00000000-0000-4000-8000-000000000001", "codex:00000000-0000-4000-8000-000000000002"];
const calls: Record<string, number> = {};
if (withCodex || placed) {
  Object.assign(window as unknown as Record<string, unknown>, {
    __aoDelta: (d: Delta): void => emit(structuredClone(d)),
    __aoCalls: (): Record<string, number> => ({ ...calls }),
    __aoRefuse: [] as string[],
  });
}

function codexSessions(sessions: Snapshot["sessions"]): Snapshot["sessions"] {
  const from = sessions.find((x) => x.id === "fx-islas");
  const main = from?.agents.find((a) => a.id === "main");
  if (!from || !main || !withCodex) return [];
  const agent = (id: string, key: string, label: string, team: string | null, activity: AgentView["activity"], model: string | null): AgentView => ({
    ...structuredClone(main),
    id,
    parentId: id === "main" ? null : "main",
    role: { ...main.role, key, label, team, room: key },
    // a subagent's description is its title (signs, chat and card only); Main has none that may be shown
    description: CODEX_TITLES[id] ?? "SECRET-CODEX-AGENT",
    target: "SECRET-CODEX-TARGET",
    activity,
    model,
    skills: [],
    spawnDepth: id === "main" ? 0 : 1,
  });
  const session = (id: string, project: string, startedAt: number, agents: AgentView[]): Snapshot["sessions"][number] => ({
    id,
    title: "SECRET-CODEX-TITLE",
    displayName: null,
    project,
    cwd: "",
    gitBranch: null,
    status: "working",
    wait: null,
    waitDetail: null,
    source: "mtime",
    tool: CODEX_TOOL,
    startedAt,
    lastActivityAt: from.lastActivityAt - 5000,
    agents,
    archivedDone: 0,
    activeTeams: [],
    storyRev: 0,
    countedTenths: 420_000,
    context: { usedTokens: 84_000, limitTokens: null, percent: null, level: null },
  });
  const working = session(CODEX_IDS[0], "islas", from.startedAt + 60_000, [
    agent("main", "main", "Main", null, "delegating", "gpt-5.1-codex"),
    agent("cx-coder", "software-engineer", "Engineer", "software", "writing", "gpt-5.1-codex-mini"),
    agent("cx-writer", "content-writer", "Writer", "content", "reading", "o4-mini"),
    agent("cx-unknown", "subagent", "Subagent", null, "thinking", null),
  ]);
  const paused = session(CODEX_IDS[1], "taller-demo", from.startedAt - 30 * 60_000, [agent("main", "main", "Main", null, "waiting", "gpt-5.1-codex")]);
  paused.status = "waiting";
  paused.wait = { reason: "finished", since: from.startedAt };
  return [working, paused];
}

// ADR 0038: `&tarea=` puts fx-islas (Claude, with the script) in the worktree «quota-relevo» with other sessions, and every
// session gets its place as the core sends it. `relevo`: Codex works alone and a few seconds later Claude goes on. `paralelo`: Claude
// arrives the same way, but Codex goes on too. `lanzado`: Claude launched Codex through Orca; `lanzados`, two of them. `largo`: a closed Claude,
// a closed Codex that changed its model, then Claude, with older legs left out and one of a session that is gone.
// `permisos`: two Claude sessions with a permission held each, the older one asked by an Engineer. With it, the tests get
// `__aoTask()` (its sessions), `__aoSent()` (the commands with their arguments) and `__aoHolds(holds)` (what the hook holds
// now, as if it had been solved outside).
const TASK_ID = "task:00000000000000aa";
const TASK_CX = "codex:00000000-0000-4000-8000-0000000000a1";
const TASK_CLAUDE = "fx-islas";
const TASK_CX2 = "codex:00000000-0000-4000-8000-0000000000a2";
const TASK_BEFORE = "fx-antes";
const TASK_OTHER = "fx-otra";
const TASK_IDS = [TASK_CX, TASK_CX2, TASK_CLAUDE, TASK_BEFORE, TASK_OTHER];
const JOIN_AT = 9500; // before the first change of the script
const places = new Map<string, PlaceView>();
const sent: [string, unknown][] = [];
let permHolds: ControlPermHold[] = [];
let permRead: ControlStatus["permReadOnly"] = [];
let askHolds: ControlHold[] = [];
let controlRev = 1;
let minimize: ((minimized: boolean) => void) | null = null;
let notifyClick: ((payload: { sessionId: string }) => void) | null = null;
const controlListeners = new Set<(s: ControlStatus) => void>();
const permHold = (sessionId: string, holdId: string, agentId: string | null, command: string, ago: number): ControlPermHold => ({
  sessionId, holdId, agentId, agentType: agentId && "software-engineer", toolName: "Bash", toolInput: { command }, createdAt: base - ago, deadline: base + 10 * 60_000, sending: false,
});
if (placed) {
  Object.assign(window as unknown as Record<string, unknown>, {
    __aoSessions: () => structuredClone([...state.sessions.values()]),
    /** The hook holds one more permission; `over` changes what it asks. */
    __aoHold: (sessionId: string, holdId: string, command: string, over?: Partial<ControlPermHold>): void =>
      setHolds([...permHolds, { ...permHold(sessionId, holdId, null, command, base - Date.now()), ...over }]),
    /** The questions that the hook holds. */
    __aoAsks: (holds: ControlHold[]): void => { askHolds = holds; setHolds(permHolds); },
    /** The host says that the window is minimized, or back. */
    __aoMinimize: (minimized: boolean): void => minimize?.(minimized),
    /** A click on the system's notice of that session. */
    __aoNotify: (sessionId: string): void => notifyClick?.({ sessionId }),
    __aoTask: () => structuredClone([...state.sessions.values()].filter((s) => s.placeId === TASK_ID)),
    __aoSent: () => sent.map(([cmd, args]) => [cmd, args]),
    __aoHolds: (ids: string[]): void => setHolds(permHolds.filter((h) => ids.includes(h.holdId))),
  });
}

function controlStatus(): ControlStatus {
  return {
    state: permHolds.length + askHolds.length > 0 || taskCase === "permisos" ? "active" : "off", timeoutSec: 60, timeoutInvalid: false, activatedAt: 0, appStartedAt: 0,
    settingsPath: "", backupPath: "", portFile: "", hookExe: null, hookExeMissing: false, holds: askHolds, readOnly: [], permHolds, permReadOnly: permRead, note: null, rev: controlRev,
  };
}

function setHolds(holds: ControlPermHold[]): void {
  permHolds = holds;
  controlRev++;
  for (const cb of [...controlListeners]) cb(controlStatus());
}

/** Turns the snapshot into the one of the case, and leaves for later what arrives on its own. */
function shareTask(snap: Snapshot): void {
  const MIN = 60_000;
  const claude = snap.sessions.find((s) => s.id === TASK_CLAUDE)!;
  const main = claude.agents.find((a) => a.id === "main")!;
  const agent = (id: string, role: Partial<AgentView["role"]>, from: number, to: number | null, over: Partial<AgentView> = {}): AgentView => ({
    ...structuredClone(main), id, parentId: id === "main" ? null : "main", role: { ...main.role, ...role }, skills: [], description: null,
    activity: to === null ? "running" : "done", activitySince: base + from * MIN, startedAt: base + from * MIN,
    lastActivityAt: to === null ? base : base + to * MIN, spawnDepth: id === "main" ? 0 : 1, ...over,
  });
  const soft = (key: string, label: string) => ({ key, label, team: "software", room: key });
  const session = (id: string, tool: ToolInfo, from: number, agents: AgentView[], over: Partial<SessionView> = {}): SessionView => ({
    ...structuredClone(claude), id, title: "SECRET-TASK-TITLE", displayName: null, project: "quota-relevo", cwd: "", tool, startedAt: base + from * MIN,
    lastActivityAt: base, agents, placeId: TASK_ID, tasks: null, context: null, roleTotals: undefined, storyRev: 0, countedTenths: 2_400_000, ...over,
  });
  const leg = (s: SessionView, from: number, to: number | null, model: string | null, over: Partial<LegView> = {}): LegView => ({
    sessionId: s.id, tool: { id: s.tool!.id, label: s.tool!.label }, model, startedAt: base + from * MIN, endedAt: to === null ? null : base + to * MIN, partial: false, ...over,
  });
  const place = (sessions: SessionView[], holder: SessionView, legs: LegView[], moreLegs = 0): PlaceView => ({
    id: TASK_ID, name: "quota-relevo", branch: "alejo/quota", project: { id: "proj:00000000000000bb", name: "agent-office", hint: null },
    startedAt: Math.min(...sessions.map((s) => s.startedAt)), holderId: holder.id, sessionIds: sessions.map((s) => s.id), legs, moreLegs,
  });
  const later = (sessions: SessionView[], p: PlaceView): void => {
    timers.push(window.setTimeout(() => emit({
      ...snapshotAsDelta({ generatedAt: Date.now(), sessions, error: null }), placesUpserted: [p],
    }), JOIN_AT / speed));
  };
  claude.placeId = TASK_ID;
  claude.project = "quota-relevo";
  const opus = "claude-opus-5-5", sol = "gpt-6.2-sol";
  const codex = (status: SessionView["status"], from: number, to: number | null, over: Partial<SessionView> = {}): SessionView => session(TASK_CX, CODEX_TOOL, from, [
    agent("main", {}, from, null, { activity: status === "working" ? "delegating" : "sleeping", model: sol, countedTenths: 1_400_000 }),
    agent("tk-arch", soft("software-architect", "Architect"), from + 2, to === null ? null : to - 1, { model: sol, countedTenths: 700_000 }),
    agent("tk-exp", { key: "Explore", label: "Explorer", team: "general", room: "Explore" }, from + 1, from + 4, { model: "gpt-6.1-mini", countedTenths: 300_000 }),
  ], { status, lastActivityAt: base + (to ?? 0) * MIN, ...over });
  let here: SessionView[] = [claude];
  let shared = place([claude], claude, [leg(claude, 0, null, opus)]);
  switch (taskCase) {
    case "relevo":
    case "paralelo": {
      const goes = codex("working", -29, null);
      here = [goes];
      shared = place(here, goes, [leg(goes, -29, null, sol)]);
      if (taskCase === "paralelo") later([claude], place([goes, claude], goes, [leg(goes, -29, null, sol), leg(claude, 0, null, opus)]));
      else {
        const ends = codex("idle", -29, 0);
        later([ends, claude], place([ends, claude], claude, [leg(ends, -29, 0, sol), leg(claude, 0, null, opus)]));
      }
      break;
    }
    case "lanzado": {
      const kid = codex("working", 0, null, { launchedBy: { sessionId: TASK_CLAUDE, agentId: "main" } });
      later([kid], { ...shared, sessionIds: [claude.id, kid.id] });
      break;
    }
    case "lanzados": {
      const launched = (id: string, from: number): SessionView => {
        const kid = codex("working", from, null, { id, launchedBy: { sessionId: TASK_CLAUDE, agentId: "main" } });
        return { ...kid, agents: kid.agents.filter((a) => a.id === "main") };
      };
      const kids = [launched(TASK_CX, 0), launched(TASK_CX2, 0)];
      later(kids, { ...shared, sessionIds: [claude.id, ...kids.map((k) => k.id)] });
      break;
    }
    case "largo": {
      const before = session(TASK_BEFORE, CLAUDE_TOOL, -190, [
        agent("main", {}, -190, -120, { activity: "sleeping", model: "claude-sonnet-5-5", countedTenths: 900_000 }),
        agent("tk-rev", soft("software-code-reviewer", "Code reviewer"), -150, -130, { model: "claude-sonnet-5-5", countedTenths: 200_000 }),
      ], { status: "closed", lastActivityAt: base - 120 * MIN, storyRev: 3 });
      const cx = codex("closed", -110, -20);
      here = [before, cx, claude];
      const gone = leg(before, -300, -240, opus, { sessionId: "00000000-0000-4000-8000-0000000000ff", partial: true });
      shared = place(here, claude, [gone, leg(before, -190, -120, "claude-sonnet-5-5"), leg(cx, -110, -60, sol), leg(cx, -59, -20, null), leg(claude, 0, null, opus)], 3);
      const said = (seq: number, at: number, ev: object): StoryEvent => ({ sessionId: TASK_BEFORE, seq, atMs: base + at * MIN, ...ev }) as StoryEvent;
      story.push(
        said(1, -150, { kind: "delegated", fromAgentId: "main", toAgentId: "tk-rev", toRole: "software-code-reviewer" }),
        said(2, -130, { kind: "handback", fromAgentId: "tk-rev", toAgentId: "main", workedMs: 20 * MIN }),
        said(3, -120, { kind: "turnEnded", sessionElapsedMs: 70 * MIN }),
      );
      break;
    }
    case "permisos": {
      const other = session(TASK_OTHER, CLAUDE_TOOL, -40, [
        agent("main", {}, -40, null, { activity: "delegating", model: "claude-sonnet-5-5" }),
        agent("tk-eng", soft("software-engineer", "Engineer"), -30, null, { model: "claude-sonnet-5-5" }),
      ]);
      here = [other, claude];
      shared = place(here, other, [leg(other, -40, null, "claude-sonnet-5-5"), leg(claude, 0, null, opus)]);
      permHolds = [
        permHold(TASK_CLAUDE, "perm-1", null, "git push origin alejo/quota", 20_000), permHold(TASK_OTHER, "perm-2", "tk-eng", "npm run build", 40_000),
        permHold(TASK_OTHER, "perm-3", null, "npm test", 10_000),
      ];
      if (query.get("lectura") === "1") {
        // the other session asked first, and the app can no longer answer it: it is read here and decided in Claude
        permHolds = permHolds.filter((h) => h.sessionId === TASK_CLAUDE);
        permRead = [{ sessionId: TASK_OTHER, holdId: "perm-2", reason: "timeout", at: base - 30_000 }];
        Object.assign(other, {
          status: "waiting", wait: { reason: "permission", since: base - 40_000 },
          waitDetail: { kind: "tool", tool: "Bash", command: "npm run build", target: null, truncated: false },
        });
      }
      break;
    }
    default: throw new Error(`fixture: tarea desconocida: ${taskCase}`);
  }
  snap.sessions = [...snap.sessions.filter((s) => s.id !== TASK_CLAUDE), ...here];
  places.set(TASK_ID, shared);
  for (const s of snap.sessions) {
    if (s.placeId === TASK_ID) continue;
    s.placeId = s.id;
    places.set(s.id, {
      id: s.id, name: null, branch: s.gitBranch, project: null, startedAt: s.startedAt, holderId: s.id, sessionIds: [s.id], legs: [leg(s, 0, s.status === "working" ? null : 0, null)], moreLegs: 0,
    });
  }
}

// ADR 0038: `&proyecto=` makes fx-islas one task, «quota-relevo», of the repository «agent-office». `lista`: two more
// worktrees (Codex working in «Test-Orca», Claude paused in «arreglo-flechas») and a twin repository, «agent-office» of
// another folder, with one session in its main checkout. `llena`: besides, four tasks with the longest names (two paused,
// one that asks for a permission) and a permission held on fx-islas. The others (fx-pausa, `&sessions=`) have no project.
const REPO: ProjectView = { id: "proj:00000000000000cc", name: "agent-office", hint: "dev" };
const REPO_TWIN: ProjectView = { id: "proj:00000000000000dd", name: "agent-office", hint: "orca-prueba" };
const REPO_OTHER: ProjectView = { id: "proj:00000000000000ee", name: "contenido", hint: "dev" };
/** What the hook holds once the added sessions wait. */
let holdAdded = (): void => {};
const projectPlaces = new Map<string, string>();

function projectScene(snap: Snapshot): void {
  const MIN = 60_000;
  const claude = snap.sessions.find((s) => s.id === TASK_CLAUDE)!;
  const main = claude.agents.find((a) => a.id === "main")!;
  const opus = "claude-opus-5-5", sol = "gpt-6.2-sol";
  const leg = (s: SessionView, model: string, over: Partial<LegView> = {}): LegView => ({
    sessionId: s.id, tool: { id: s.tool!.id, label: s.tool!.label }, model, startedAt: s.startedAt, endedAt: null, partial: false, ...over,
  });
  /** A leg of a session that already left, before the ones of `s`. */
  const gone = (s: SessionView, tool: ToolInfo, model: string, ago: number): LegView => leg(s, model, {
    sessionId: `${s.id}-antes-${ago}`, tool: { id: tool.id, label: tool.label }, startedAt: s.startedAt - ago * MIN, endedAt: s.startedAt - (ago - 1) * MIN, partial: true,
  });
  const put = (s: SessionView, place: string, name: string | null, branch: string, project: ProjectView, legs: LegView[]): void => {
    Object.assign(s, { placeId: place, gitBranch: branch });
    projectPlaces.set(s.id, place);
    places.set(place, { id: place, name, branch, project, startedAt: s.startedAt, holderId: s.id, sessionIds: [s.id], legs, moreLegs: 0 });
  };
  let nth = 0;
  /** A still session of its own that started after fx-islas, so the project keeps its place among the arrows. */
  const session = (id: string, tool: ToolInfo, folder: string, agents: number, over: Partial<SessionView> = {}): SessionView => {
    const startedAt = claude.startedAt + ++nth * 1000;
    const agent = (n: number): AgentView => ({
      ...structuredClone(main), id: n === 0 ? "main" : `${id}-${n}`, parentId: n === 0 ? null : "main", skills: [], description: null, startedAt,
      model: tool === CODEX_TOOL ? sol : opus, activity: n === 0 ? "sleeping" : "done", spawnDepth: n === 0 ? 0 : 1,
      role: n === 0 ? main.role : { ...main.role, key: "software-engineer", label: "Engineer", team: "software", room: "software-engineer" },
    });
    const s: SessionView = {
      ...structuredClone(claude), id, title: "SECRET-PROJECT-TITLE", displayName: null, project: folder, cwd: "", tool, startedAt, lastActivityAt: base - MIN,
      status: "working", wait: null, waitDetail: null, agents: Array.from({ length: agents + 1 }, (_, n) => agent(n)), tasks: null, context: null,
      roleTotals: undefined, storyRev: 0, countedTenths: 2_400_000, ...over,
    };
    snap.sessions.push(s);
    return s;
  };
  const paused = (ago: number): Partial<SessionView> => ({ status: "waiting", wait: { reason: "finished", since: base - ago * MIN } });
  claude.project = "quota-relevo";
  put(claude, "task:00000000000000c0", "quota-relevo", "alejo/quota", REPO, [gone(claude, CODEX_TOOL, sol, 30), leg(claude, opus)]);
  const orca = session("fx-orca", CODEX_TOOL, "Test-Orca", 2);
  put(orca, "task:00000000000000c1", "Test-Orca", "alejogaisser/Test-Orca", REPO, [leg(orca, sol)]);
  const fix = session("fx-flechas", CLAUDE_TOOL, "arreglo-flechas", 0, paused(5));
  put(fix, "task:00000000000000c2", "arreglo-flechas", "alejo/arreglo-flechas", REPO, [leg(fix, opus, { endedAt: base - 5 * MIN })]);
  const twin = session("fx-gemela", CLAUDE_TOOL, "agent-office", 1);
  put(twin, "task:00000000000000d0", null, "main", REPO_TWIN, [leg(twin, opus)]);
  if (openWaiting) {
    Object.assign(fix, { status: "waiting", wait: { reason: "permission", since: base - MIN }, waitDetail: { kind: "tool", tool: "Bash", command: "npm run deploy", target: null, truncated: false } });
    permHolds = [permHold(fix.id, "perm-ya", null, "npm run deploy", MIN)];
  }
  if (projectCase === "llena") {
    const long = (k: number): string => `${k}-una-rama-con-un-nombre-larguisimo-para-probar-el-recorte-de-la-lista`;
    const four: [ToolInfo, Partial<SessionView>][] = [
      [CODEX_TOOL, {}], [CLAUDE_TOOL, paused(12)], [CLAUDE_TOOL, paused(40)],
      [CLAUDE_TOOL, { status: "waiting", wait: { reason: "permission", since: base - 2 * MIN }, waitDetail: { kind: "tool", tool: "Bash", command: "npm test", target: null, truncated: false } }],
    ];
    four.forEach(([tool, over], k) => {
      const s = session(`fx-larga-${k}`, tool, long(k), 8, over);
      put(s, `task:00000000000000e${k}`, long(k), `alejo/${long(k)}`, REPO, [gone(s, CLAUDE_TOOL, opus, 90), gone(s, CODEX_TOOL, sol, 60), leg(s, tool === CODEX_TOOL ? sol : opus)]);
    });
    permHolds = [permHold(TASK_CLAUDE, "perm-p", null, "git push origin alejo/quota", 20_000)];
  }
  // `&esperan=1`: in «llms», a question held (the oldest) and a permission that only the hook knows of; in «guion», of
  // another repository, a question of Antigravity, which is read here and answered there. fx-orca (Codex) goes on working.
  if (manyWait) {
    const since = (from: number): Partial<SessionView> => ({ title: "SECRET-WAIT-TITLE", startedAt: base - from * MIN });
    const asks = (question: string): QuestionView[] =>
      [{ question, header: null, multiSelect: false, options: [{ label: "La corta", description: null }, { label: "La larga", description: null }] }];
    const which = asks("¿Qué versión dejo?");
    const first = session("fx-espera-1", CLAUDE_TOOL, "llms", 1, {
      ...since(40), status: "waiting", wait: { reason: "question", since: base - 12 * MIN }, waitToolUseId: "ask-espera", waitDetail: { kind: "questions", questions: which },
    });
    put(first, "task:00000000000000f0", "llms", "alejogaisser/llms", REPO, [leg(first, opus)]);
    const second = session("fx-espera-2", CLAUDE_TOOL, "llms", 0, since(25));
    put(second, "task:00000000000000f0", "llms", "alejogaisser/llms", REPO, [leg(first, opus), leg(second, opus)]);
    Object.assign(places.get("task:00000000000000f0")!, { startedAt: first.startedAt, holderId: first.id, sessionIds: [first.id, second.id] });
    const third = session("fx-espera-3", ANTIGRAVITY_TOOL, "guion", 0, {
      ...since(15), status: "waiting", wait: { reason: "question", since: base - 4 * MIN }, waitDetail: { kind: "questions", questions: asks("¿Sumo el segundo ejemplo?") },
    });
    put(third, "task:00000000000000f1", "guion", "alejo/guion", REPO_OTHER, [leg(third, "gemini-3-pro")]);
    holdAdded = () => {
      askHolds = [{ sessionId: first.id, toolUseId: "ask-espera", questions: which, deadline: base + 10 * MIN, sending: false }];
      setHolds([...permHolds, permHold(second.id, "perm-espera", null, "npm run release -- --dir C:/demo/llms", 7 * MIN)]);
    };
  }
  for (const s of snap.sessions) {
    if (projectPlaces.has(s.id)) continue;
    s.placeId = s.id;
    places.set(s.id, { id: s.id, name: null, branch: s.gitBranch, project: null, startedAt: s.startedAt, holderId: s.id, sessionIds: [s.id], legs: [], moreLegs: 0 });
  }
}

// The app opens on whatever waits for the user. So the waits of the added sessions arrive right after it opened, and it
// stays on fx-islas, as these scenes expect (not with `&esperas=ya`).
function laterWaits(snap: Snapshot): () => void {
  const added = snap.sessions.filter((s) => s.id !== TASK_CLAUDE && (s.wait?.reason === "permission" || s.wait?.reason === "question") && (/^fx-extra-/.test(s.id) || projectPlaces.has(s.id)));
  const asked = structuredClone(added);
  for (const s of added) Object.assign(s, { status: "working", wait: null, waitDetail: null });
  return () => {
    if (asked.length > 0) emit(snapshotAsDelta({ generatedAt: Date.now(), sessions: asked, error: null }));
    holdAdded();
  };
}

// Stage 3: `&opencode=` shows one case of the chain of tests, as the reader and the worker gave it. Nothing here is invented.
const CHAIN_CASES: Record<string, keyof typeof chain> = {
  recorrido: "journey", abierta: "underWay", "sin-padre": "withoutParent", proveedores: "servers", estados: "states", cortados: "cut", sola: "alone",
  "solo-tokens": "tokensAndModel", "sin-declarar": "serverNotInformed",
};
const chainCase = query.get("opencode");
const chainStep = query.get("paso");

function playChain(name: string, first: boolean): void {
  const steps = chain[CHAIN_CASES[name]] as unknown as { at: number; delta: Delta }[] | undefined;
  if (!steps) throw new Error(`fixture: opencode desconocido: ${name}`);
  const stays = chainStep === null ? null : Number(chainStep);
  if (stays !== null && !steps[stays]) throw new Error(`fixture: paso fuera de 0-${steps.length - 1}: ${chainStep}`);
  // what is already there when the app opens, and its hour is now
  const open = stays ?? 0;
  const from = steps[open].at;
  base = Date.now();
  const at = (n: number): Delta => shift(steps[n].delta, base - from);
  // the page gets it with its snapshot, and nothing of it is news
  for (let n = 0; n <= open; n++) if (first) state.apply(at(n)); else emit(at(n));
  if (stays !== null) return;
  for (let n = 1; n < steps.length; n++) timers.push(window.setTimeout(() => emit(at(n)), (steps[n].at - from) / speed));
  if (loop) {
    timers.push(window.setTimeout(() => {
      emit({ sessionsUpserted: [], sessionsRemoved: [...state.sessions.keys()], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      playChain(name, false);
    }, (steps[steps.length - 1].at - from + LOOP_GAP_MS) / speed));
  }
}

function play(first: boolean): void {
  if (chainCase !== null) {
    playChain(chainCase, first);
    return;
  }
  base = Date.now();
  story = [];
  const [head, ...rest] = played;
  liveSkill = false;
  const snap = shift(head.snapshot!, base);
  for (const s of snap.sessions) {
    s.tool ??= CLAUDE_TOOL;
    for (const a of s.agents) decorate(a);
  }
  if (first) {
    const islas = snap.sessions.find((x) => x.id === "fx-islas");
    const main = islas?.agents.find((a) => a.id === "main");
    if (islas && main) islas.agents.push(...retiredAgents(main), ...flowAgents(main), ...crowd(main));
    snap.sessions.push(...extraSessions(snap.sessions), ...codexSessions(snap.sessions));
    if (taskCase !== null) shareTask(snap);
    if (projectCase !== null) projectScene(snap);
    const waits = openWaiting ? holdAdded : laterWaits(snap);
    state.load(snap);
    timers.push(window.setTimeout(waits, 0));
  } else emit(snapshotAsDelta(snap));
  for (const m of rest) {
    timers.push(window.setTimeout(() => {
      if (m.snapshot) emit(decorated(snapshotAsDelta(shift(m.snapshot, base))));
      else if (m.delta) emit(decorated(shift(m.delta, base)));
    }, m.t / speed));
  }
  timers.push(window.setTimeout(() => {
    liveSkill = true;
    for (const s of state.sessions.values()) {
      if (!informs(s, "skills")) continue;
      const a = s.agents.find((x) => x.role.key === "software-architect");
      if (a) emit(decorated({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [[s.id, structuredClone(a)]], agentsRemoved: [], spawned: [], handoffs: [] }));
    }
  }, LIVE_SKILL_AT / speed));
  if (loop) {
    const end = (played[played.length - 1].t + LOOP_GAP_MS) / speed;
    timers.push(window.setTimeout(() => {
      emit({ sessionsUpserted: [], sessionsRemoved: [...SESSION_IDS], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      play(false);
    }, end));
  }
}

const empty = query.get("vacia") === "1";
function ensureStarted(): void {
  if (started) return;
  started = true;
  if (!empty) play(true);
}

function snapshotNow(): Snapshot {
  ensureStarted();
  return { generatedAt: Date.now(), sessions: structuredClone([...state.sessions.values()]), ...(placed && { places: structuredClone([...places.values()]) }), error: null };
}

const failLoads = Number(query.get("carga")) || 0;
const loads = { asked: 0, at: [] as number[] };
if (query.has("carga")) (window as unknown as { __aoLoads: unknown }).__aoLoads = () => structuredClone(loads);
function loadNow(): Snapshot {
  loads.asked++;
  loads.at.push(Date.now());
  if (loads.asked <= failLoads) throw new Error("timed out waiting on channel");
  return snapshotNow();
}
const slowStory = Number(query.get("lento")) || 0;

// N4: `&limites=ok|parcial|vencido|sin|over` adds invented Codex limits; without it, the update is the one of before.
const limitsCase = query.get("limites");
const quotaListeners = new Set<(u: QuotaUpdate) => void>();
if (limitsCase !== null) {
  (window as unknown as { __aoQuota: unknown }).__aoQuota = (u: QuotaUpdate): void => {
    for (const cb of [...quotaListeners]) cb(u);
  };
}

function codexLimits(now: number): CodexLimits | undefined {
  const minute = 60_000;
  const hour = 60 * minute;
  const sampledAt = now - 10 * minute;
  const fiveHour = { usedTenths: 410, sampledAt, resetsAt: now + 2 * hour };
  const week = { usedTenths: 125, sampledAt, resetsAt: now + 72 * hour };
  switch (limitsCase) {
    case "ok": return { fiveHour, week };
    case "parcial": return { fiveHour };
    case "over": return { fiveHour: { ...fiveHour, usedTenths: 1045 }, week };
    case "vencido": return {
      fiveHour: { ...fiveHour, sampledAt: now - 6 * hour, resetsAt: now - hour },
      week: { ...week, sampledAt: now - 6 * hour, resetsAt: now - minute },
    };
    default: return undefined;
  }
}

function quota(): QuotaUpdate {
  const now = Date.now();
  const codex = codexLimits(now);
  return {
    ...(codex ? { codex } : {}),
    revision: 1,
    snapshot: {
      status: "estimated", start: now - 3 * 3_600_000, resetsAt: now + 2 * 3_600_000,
      usage: { input: 380_000, cacheWrite: 120_000, cacheRead: 2_400_000, output: 90_000 },
      countedTenths: 6_000_000, estimatedPercent: 38, calibrationSamples: 3,
    },
    rankings: { sessions: [], agents: [], moreSessions: 0, moreAgents: 0 },
    threshold: 90,
    costs: null,
  };
}

/** Stands in for Tauri's `invoke`. Unknown commands reject so a missing stub is loud. */
export async function fixtureInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  if (withCodex || placed) calls[cmd] = (calls[cmd] ?? 0) + 1;
  if (placed) sent.push([cmd, structuredClone(args ?? null)]);
  switch (cmd) {
    case "get_snapshot": return loadNow();
    case "get_ambient_fps": return 12;
    case "get_agent_card": return agentCard(args?.plugin, args?.name);
    case "get_quota": return quota();
    case "get_story": {
      if (slowStory > 0) await new Promise((resolve) => window.setTimeout(resolve, slowStory));
      ensureStarted();
      const id = String(args?.sessionId ?? "");
      if (state.sessions.get(id)?.status === "closed") return null; // the core keeps no story of one that left
      return { entries: story.filter((e) => e.sessionId === id), partial: false } satisfies StoryView;
    }
    case "get_options_status":
      return {
        notify: { permission: false, question: false, finished: false }, alertThresholdPct: null, lastDelivery: null,
        usage: { enabled: false, newSince: null, path: null }, usageFirstAt: null, usageRecent: [], ambientFps: 12,
      };
    case "get_control_status":
      ensureStarted();
      return controlStatus();
    case "control_check":
      return controlStatus();
    case "control_decide":
      setHolds(permHolds.filter((h) => h.sessionId !== args?.sessionId || h.holdId !== args?.holdId));
      return undefined;
    case "control_answer":
      askHolds = askHolds.filter((h) => h.sessionId !== args?.sessionId || h.toolUseId !== args?.toolUseId);
      setHolds(permHolds);
      return undefined;
    case "dismiss_task": {
      const id = String(args?.placeId ?? "");
      if ((window as unknown as { __aoRefuse: string[] }).__aoRefuse.includes(id)) return false;
      const gone = [...state.sessions.values()].filter((s) => s.placeId === id).map((s) => s.id);
      emit({ sessionsUpserted: [], sessionsRemoved: gone, agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], placesRemoved: [id] });
      return true;
    }
    case "dismiss_session": {
      const id = String(args?.sessionId ?? "");
      if (withCodex && (window as unknown as { __aoRefuse: string[] }).__aoRefuse.includes(id)) return false;
      emit({ sessionsUpserted: [], sessionsRemoved: [id], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      return true;
    }
    case "focus_claude": return "refused";
    case "usage_mark":
    case "set_visible":
    case "sync_window_state":
      return undefined;
    default:
      throw new Error(`fixture: comando sin stub: ${cmd}`);
  }
}

/** Stands in for Tauri's `listen`: deltas, and the quota updates a test emits; every other event stays silent. */
export function fixtureListen(event: string, cb: (payload: unknown) => void): () => void {
  if (event === "office://quota") {
    const quotaFn = (u: QuotaUpdate): void => cb(u);
    quotaListeners.add(quotaFn);
    return () => { quotaListeners.delete(quotaFn); };
  }
  if (event === "office://control") {
    const controlFn = (s: ControlStatus): void => cb(s);
    controlListeners.add(controlFn);
    return () => { controlListeners.delete(controlFn); };
  }
  if (event === "office://notify-click") {
    notifyClick = cb;
    return () => { notifyClick = null; };
  }
  if (event === "office://minimized") {
    minimize = cb;
    return () => { minimize = null; };
  }
  if (event !== "office://delta") return () => {};
  const fn = (d: Delta): void => cb(d);
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
