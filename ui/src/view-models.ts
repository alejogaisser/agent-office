// Fase 1: the models of the voxel world, the selector, the corner block and the chat. Plain models and the pure
// functions that build them from the session and the quota. Formatting (elapsed, HH:MM, «N k», Spanish status
// words) lives here and nowhere else; the scene, the HUD and the chat only draw these models. No state, no DOM,
// no parsing. (The card models of the old dashboard went away with the cards.)
import type { ControlUi } from "./control";
import { sessionName } from "./session-name";
import {
  WORKING,
  type Activity,
  type AgentView,
  type QuotaSnapshot,
  type SessionView,
  type StoryEvent,
  type TaskListView,
} from "./types";

export type Mark = "work" | "wait" | "done";

const startTime = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Local HH:MM (the same shape as the F3 «sel inicio» line), or «-» for a bad timestamp. */
export function hhmm(ms: number): string {
  if (!Number.isFinite(new Date(ms).getTime())) return "-";
  return startTime.format(ms);
}

/** `<1 min`, `N min`, `H h MM min` or `D d H h`; the same strings as the F3 «transcurrido» line. */
export function elapsed(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes === 0) return "<1 min";
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  if (hours >= 24) return `${Math.floor(hours / 24)} d ${hours % 24} h`;
  return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** Red dot = working, grey ring = waiting or idle, white check = done. */
export function markOf(a: Activity): Mark {
  if (WORKING.has(a)) return "work";
  return a === "done" ? "done" : "wait";
}

function agentStatus(a: Activity): string {
  switch (markOf(a)) {
    case "work":
      return "En ejecución";
    case "done":
      return "Terminó";
    default:
      return a === "sleeping" ? "Inactivo" : a === "error" ? "Con error" : "En espera";
  }
}

// ---------------------------------------------------------------------------------------------
// Fase 1 (C0): the contract of the voxel world. The scene, the HUD and the chat only draw these models.
// Every text here is a template filled with real numbers; nothing is copied from a transcript.
// ---------------------------------------------------------------------------------------------

export interface IslandModel {
  agentId: string;
  parentId: string | null;
  roleKey: string;
  name: string;
  mark: Mark;
  statusText: string;
  timeText: string;
  tokensText: string;
  startedAt: number;
}

export interface WorldModel {
  sessionId: string;
  title: string;
  elapsedText: string;
  stage: string | null;
  main: IslandModel;
  islands: IslandModel[];
  archived: number;
  activeAgentId: string | null;
}

export interface HotbarSlot {
  sessionId: string;
  title: string;
  working: boolean;
  waiting: boolean;
  elapsedText: string;
  selected: boolean;
}

/** `visible` = more than one active session, or any paused one. */
export interface HotbarModel {
  visible: boolean;
  active: HotbarSlot[];
  paused: { sessionId: string; title: string; meta: string }[];
}

/** «Sesión 1 h 12 m» · «Coder 17 m» · «412k tokens» · «5 h: 38 % · se libera 18:40» (null if the quota is unknown). */
export interface CornerModel {
  sessionText: string;
  activeText: string | null;
  tokensText: string;
  windowText: string | null;
}

export interface ChatLine {
  key: string;
  sessionId: string;
  speakerAgentId: string;
  roleKey: string;
  speaker: string;
  text: string;
  time: string;
  live: boolean;
}

export interface WaitDialog {
  sessionId: string;
  speakerAgentId: string;
  roleKey: string;
  speaker: string;
  kind: "question" | "permission";
  text: string;
}

/** `17 m`, `1 h 12 m`, `2 d 3 h`; `<1 m` under a minute. Compact form for the corner, the islands and the chat. */
export function clock(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes === 0) return "<1 m";
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} m`;
  if (hours >= 24) return `${Math.floor(hours / 24)} d ${hours % 24} h`;
  return `${hours} h ${minutes % 60} m`;
}

/** `850`, `412k`, `1,2M` (counted tokens). */
export function tokensShort(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${Math.round(v / 1000)}k`;
  return `${(v / 1_000_000).toFixed(1).replace(".", ",")}M`;
}

function agentName(a: AgentView | undefined): string {
  if (!a) return "Agente";
  return a.id === "main" ? "Claude" : a.role.label;
}

function agentOf(s: SessionView, id: string | null | undefined): AgentView | undefined {
  return id ? s.agents.find((a) => a.id === id) : undefined;
}

function islandOf(a: AgentView, now: number): IslandModel {
  const end = a.activity === "done" ? a.lastActivityAt : now;
  return {
    agentId: a.id,
    parentId: a.id === "main" ? null : (a.parentId ?? "main"),
    roleKey: a.role.key,
    name: agentName(a),
    mark: markOf(a.activity),
    statusText: agentStatus(a.activity),
    timeText: clock(end - a.startedAt),
    tokensText: `${tokensShort((a.countedTenths ?? 0) / 10)} tokens`,
    startedAt: a.startedAt,
  };
}

/** «Etapa 3 de 4», or «Sin cerrar · 3 de 4» when the turn ended with the list still open. Null without a step list. */
function stageText(tasks: TaskListView | null | undefined): string | null {
  if (!tasks || tasks.source === "subagents" || tasks.total === 0) return null;
  if (tasks.closedAt != null && tasks.completed < tasks.total) return `Sin cerrar · ${tasks.completed} de ${tasks.total}`;
  return `Etapa ${Math.min(tasks.completed + 1, tasks.total)} de ${tasks.total}`;
}

/** The agent the corner and the camera follow: the subagent that worked most recently, else Main if it works. */
function activeAgent(s: SessionView): AgentView | undefined {
  const working = s.agents.filter((a) => WORKING.has(a.activity));
  const subs = working.filter((a) => a.id !== "main").sort((a, b) => b.activitySince - a.activitySince);
  return subs[0] ?? working.find((a) => a.id === "main");
}

export function worldModel(s: SessionView, now: number): WorldModel {
  const mainAgent = agentOf(s, "main");
  const main: IslandModel = mainAgent
    ? islandOf(mainAgent, now)
    : {
        agentId: "main", parentId: null, roleKey: "main", name: "Claude", mark: "wait", statusText: agentStatus("sleeping"),
        timeText: clock(now - s.startedAt), tokensText: "0 tokens", startedAt: s.startedAt,
      };
  const islands = s.agents
    .filter((a) => a.id !== "main")
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map((a) => islandOf(a, now));
  return {
    sessionId: s.id,
    title: sessionName(s).title,
    elapsedText: clock(now - s.startedAt),
    stage: stageText(s.tasks),
    main,
    islands,
    archived: s.archivedDone,
    activeAgentId: activeAgent(s)?.id ?? null,
  };
}

export function hotbarModel(all: SessionView[], selectedId: string | null, now: number): HotbarModel {
  const active: HotbarSlot[] = [];
  const paused: HotbarModel["paused"] = [];
  const sorted = [...all].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  for (const s of sorted) {
    if (s.stale || s.status === "closed") continue;
    if (s.wait?.reason === "finished") {
      paused.push({ sessionId: s.id, title: sessionName(s).title, meta: `en pausa hace ${clock(now - s.wait.since)}` });
    } else if (s.status === "working" || s.wait) {
      active.push({
        sessionId: s.id,
        title: sessionName(s).title,
        working: s.status === "working",
        waiting: s.wait != null,
        elapsedText: clock(now - s.startedAt),
        selected: s.id === selectedId,
      });
    }
  }
  return { visible: active.length > 1 || paused.length > 0, active, paused };
}

function dur(ms: number | null): string {
  return ms == null ? "un rato" : clock(ms);
}

/** The template of each story event (see the table in docs/plan.md). `live` is true: the caller clears it for replayed history. */
export function chatLine(ev: StoryEvent, s: SessionView): ChatLine {
  const name = (id: string | null | undefined, fallback = "Agente"): string => {
    const a = agentOf(s, id);
    return a ? agentName(a) : fallback;
  };
  let speakerAgentId: string;
  let text: string;
  switch (ev.kind) {
    case "delegated":
      speakerAgentId = ev.fromAgentId;
      text = `${name(ev.fromAgentId)}: ${name(ev.toAgentId, ev.toRole)}, te toca.`;
      break;
    case "handback":
      speakerAgentId = ev.fromAgentId;
      text = `${name(ev.fromAgentId)}: Listo, lo entregué. Trabajé ${dur(ev.workedMs)}.`;
      break;
    case "milestone":
      speakerAgentId = ev.agentId;
      text = `${name(ev.agentId)}: Llevo ${tokensShort(ev.countedTokens)} tokens y ${clock(ev.elapsedMs)}.`;
      break;
    case "turnEnded":
      speakerAgentId = "main";
      text = `Claude: Terminé mi turno. La sesión lleva ${clock(ev.sessionElapsedMs)}.`;
      break;
    case "question":
      speakerAgentId = ev.agentId;
      text = "Claude: Tengo una pregunta.";
      break;
    case "limit":
      speakerAgentId = ev.agentId;
      text = `${name(ev.agentId)}: Choqué con el límite de 5 h.${ev.resetsAt != null ? ` Se libera ${hhmm(ev.resetsAt)}.` : ""}`;
      break;
    case "error":
      speakerAgentId = ev.agentId;
      text = `${name(ev.agentId)}: Tuve un error de API.`;
      break;
    case "compact":
      speakerAgentId = ev.agentId;
      text = `${name(ev.agentId)}: Compacté el contexto.`;
      break;
  }
  return {
    key: `${ev.sessionId}:${ev.seq}`,
    sessionId: ev.sessionId,
    speakerAgentId,
    roleKey: agentOf(s, speakerAgentId)?.role.key ?? (speakerAgentId === "main" ? "main" : "subagent"),
    speaker: name(speakerAgentId),
    text,
    time: hhmm(ev.atMs),
    live: true,
  };
}

export function cornerModel(s: SessionView | null, quota: QuotaSnapshot | null, now: number): CornerModel {
  let windowText: string | null = null;
  if (quota && quota.estimatedPercent != null) {
    const tail = quota.resetsAt != null ? ` · se libera ${hhmm(quota.resetsAt)}` : "";
    windowText = `5 h: ${Math.round(quota.estimatedPercent)} %${tail}`;
  }
  if (!s) return { sessionText: "Sin sesión", activeText: null, tokensText: "0 tokens", windowText };
  const active = activeAgent(s);
  return {
    sessionText: `Sesión ${clock(now - s.startedAt)}`,
    activeText: active ? `${agentName(active)} ${clock(now - active.startedAt)}` : null,
    tokensText: `${tokensShort((s.countedTenths ?? 0) / 10)} tokens`,
    windowText,
  };
}

/** The dialog of a question or permission the session waits on; null when it waits on nothing the user decides. */
export function waitDialog(s: SessionView, control: ControlUi): WaitDialog | null {
  const reason = s.wait?.reason;
  if (reason !== "question" && reason !== "permission") return null;
  let speakerAgentId = "main";
  let text: string;
  if (reason === "question") {
    const d = s.waitDetail;
    text = d?.kind === "questions" ? (d.questions[0]?.question ?? "Tengo una pregunta.") : "Tengo una pregunta.";
  } else {
    const m = control.permModeFor(s);
    if (m.kind === "interactive" && m.hold.agentId) speakerAgentId = m.hold.agentId;
    const d = s.waitDetail;
    text = d?.kind === "tool" ? `Necesito permiso para usar ${d.tool}.` : "Necesito permiso para continuar.";
  }
  const a = agentOf(s, speakerAgentId);
  return {
    sessionId: s.id,
    speakerAgentId,
    roleKey: a?.role.key ?? "main",
    speaker: agentName(a ?? agentOf(s, "main")),
    kind: reason,
    text,
  };
}
