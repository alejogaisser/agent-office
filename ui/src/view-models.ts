// v4 (S21): the cross-lane contract. Plain models and the pure functions that build them from the
// session, the quota and the timeline. Formatting (elapsed, HH:MM, «N k», Spanish status words) lives here
// and nowhere else; the card renderers (ui/src/cards) only draw these models. No state, no DOM, no parsing.
import { floorCounts } from "./scene/floor-occupancy";
import { sessionName } from "./session-name";
import { entrySentence, KIND_LABEL } from "./timeline";
import {
  WORKING,
  type Activity,
  type QuotaUpdate,
  type SessionStatus,
  type SessionView,
  type TaskListView,
  type TeamSpec,
  type TimelineEntry,
} from "./types";

export type Mark = "work" | "wait" | "done";

export interface WorkflowModel {
  sessionId: string;
  title: string;
  project: string;
  status: SessionStatus;
  statusText: string;
  description: string | null;
  stepsLabel: string | null;
  steps: { completed: number; total: number } | null;
  agents: number;
  start: string;
  elapsed: string;
  sessions: { id: string; label: string }[];
}

export interface AgentRowModel {
  id: string;
  name: string;
  mark: Mark;
  statusText: string;
  /** 0..1 share of the session's counted tokens (the bar). */
  share: number;
  percentText: string;
  tokensText: string;
}

export interface StepModel {
  label: string;
  title: string;
  n: number | null;
  state: "done" | "current" | "pending" | "more";
}

export interface FlowModel {
  title: string;
  steps: StepModel[];
  empty: string | null;
  aria: string;
}

export interface ProgressModel {
  percentText: string | null;
  countText: string | null;
  filled: number;
  meta: string | null;
  metaTitle: string | null;
  aria: string;
  empty: string | null;
}

export interface RingModel {
  key: "window" | "session" | "cache";
  label: string;
  percent: number | null;
  text: string;
  aria: string;
}

export interface SummaryModel {
  lines: { mark: Mark; text: string }[];
  elapsed: string;
  empty: string | null;
}

export interface TraceModel {
  items: { time: string; mark: Mark | "alert"; agent: string; title: string; detail: string }[];
  more: boolean;
}

const NO_STEPS = "Esta sesión no tiene lista de etapas";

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

const SESSION_STATUS: Record<SessionStatus, string> = {
  working: "En ejecución",
  waiting: "Te espera",
  idle: "Inactiva",
  closed: "Cerrada",
};

const ACTIVITY_DESC: Record<Activity, string> = {
  thinking: "Pensando",
  writing: "Escribiendo",
  reading: "Leyendo",
  running: "Ejecutando comandos",
  browsing: "Navegando",
  delegating: "Delegando en subagentes",
  planning: "Planificando",
  tool: "Usando una herramienta",
  waiting: "Esperando tu respuesta",
  sleeping: "Sin actividad",
  done: "Terminó",
  error: "Con un error",
};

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

function basename(path: string): string {
  const t = path.replace(/[/\\]+$/, "");
  return t.split(/[/\\]/).pop() ?? "";
}

function stepLabel(tasks: TaskListView): string {
  return tasks.source === "subagents" ? "Etapas (subagentes)" : "Etapas";
}

export function workflowModel(s: SessionView, listed: SessionView[], teams: TeamSpec[], now: number): WorkflowModel {
  const name = sessionName(s);
  const tasks = s.tasks ?? null;
  const current = tasks?.items.find((i) => i.status === "in_progress");
  const main = s.agents.find((a) => a.id === "main");
  const description = current?.activeForm ?? current?.subject ?? (main ? ACTIVITY_DESC[main.activity] : null);
  let agents = 0;
  for (const team of teams) agents += floorCounts(s, team).present;
  return {
    sessionId: s.id,
    title: name.title,
    project: basename(s.project) || name.detail || name.title,
    status: s.status,
    statusText: SESSION_STATUS[s.status],
    description,
    stepsLabel: tasks ? stepLabel(tasks) : null,
    steps: tasks ? { completed: tasks.completed, total: tasks.total } : null,
    agents,
    start: hhmm(s.startedAt),
    elapsed: elapsed(now - s.startedAt),
    sessions: listed.map((x) => ({ id: x.id, label: sessionName(x).title })),
  };
}

function tokensK(tenths: number): string {
  return `${(tenths / 10_000).toFixed(1).replace(".", ",")} k`;
}

export function agentRows(s: SessionView, max = 6): { rows: AgentRowModel[]; more: number; archived: number } {
  const total = s.countedTenths ?? 0;
  const main = s.agents.filter((a) => a.id === "main");
  const subs = s.agents.filter((a) => a.id !== "main").sort((a, b) => a.startedAt - b.startedAt);
  const all = [...main, ...subs];
  const rows = all.slice(0, max).map((a): AgentRowModel => {
    const own = a.countedTenths ?? 0;
    const share = total > 0 ? Math.min(1, own / total) : 0;
    return {
      id: a.id,
      name: a.id === "main" ? "Claude" : a.role.label,
      mark: markOf(a.activity),
      statusText: agentStatus(a.activity),
      share,
      percentText: `${Math.round(share * 100)} %`,
      tokensText: tokensK(own),
    };
  });
  return { rows, more: Math.max(0, all.length - rows.length), archived: s.archivedDone };
}

export function flowModel(tasks: TaskListView | null | undefined, max = 7): FlowModel {
  if (!tasks || tasks.items.length === 0) {
    return { title: "Flujo del workflow", steps: [], empty: NO_STEPS, aria: "Sin lista de etapas" };
  }
  const items = tasks.items;
  const n = items.length;
  const extra = tasks.more;
  const all: StepModel[] = items.map((it, i) => {
    const label = it.subject?.trim() || `Etapa ${it.id}`;
    return {
      label,
      title: label,
      n: i + 1,
      state: it.status === "completed" ? "done" : it.status === "in_progress" ? "current" : "pending",
    };
  });
  const title = tasks.source === "subagents" ? "Etapas (subagentes)" : "Flujo del workflow";
  const unit = tasks.source === "subagents" ? "subagentes terminados" : "etapas completadas";
  const aria = `${title}: ${tasks.completed} de ${tasks.total} ${unit}`;
  if (n + extra <= max) return { title, steps: all, empty: null, aria };

  let c = items.findIndex((i) => i.status === "in_progress");
  if (c < 0) c = items.findIndex((i) => i.status !== "completed");
  if (c < 0) c = n - 1;
  const w = max - 2;
  let start = Math.min(Math.max(0, c - Math.floor(w / 2)), Math.max(0, n - w));
  let end = Math.min(n, start + w);
  if (start === 0) end = Math.min(n, max - 1);
  else if (end === n && extra === 0) {
    start = Math.max(0, n - (max - 1));
    end = n;
  }
  const steps: StepModel[] = [];
  if (start > 0) {
    const hidden = items.slice(0, start);
    const allDone = hidden.every((i) => i.status === "completed");
    steps.push({
      label: allDone ? `✓ ${start}` : String(start),
      title: allDone ? `${start} etapas anteriores, completadas` : `${start} etapas anteriores`,
      n: null,
      state: "more",
    });
  }
  steps.push(...all.slice(start, end));
  const after = n - end + extra;
  if (after > 0) {
    steps.push({ label: `+${after}`, title: `${after} etapas más`, n: null, state: "more" });
  }
  return { title, steps, empty: null, aria };
}

export function progressModel(tasks: TaskListView | null | undefined, now: number): ProgressModel {
  if (!tasks || tasks.total === 0) {
    return { percentText: null, countText: null, filled: 0, meta: null, metaTitle: null, aria: "Sin lista de etapas", empty: NO_STEPS };
  }
  const subs = tasks.source === "subagents";
  let meta: string | null = null;
  let metaTitle: string | null = null;
  if (tasks.partial) {
    meta = "lista parcial";
    metaTitle = "Falta el principio de la lista: algunas etapas se crearon antes de lo que la app alcanza a leer.";
  } else if (!subs && tasks.updatedAt > 0 && now - tasks.updatedAt > 3_600_000) {
    meta = `actualizada hace ${Math.floor((now - tasks.updatedAt) / 3_600_000)} h`;
    metaTitle = `Última novedad de la lista a las ${hhmm(tasks.updatedAt)}`;
  }
  return {
    percentText: `${tasks.percent}%`,
    countText: `${tasks.completed} / ${tasks.total} ${subs ? "subagentes" : "etapas"}`,
    filled: Math.min(20, Math.floor(tasks.percent / 5)),
    meta,
    metaTitle,
    aria: subs
      ? `${tasks.completed} de ${tasks.total} subagentes terminados`
      : `${tasks.completed} de ${tasks.total} etapas completadas`,
    empty: null,
  };
}

function ring(key: RingModel["key"], label: string, percent: number | null, none: string): RingModel {
  const text = percent === null ? none : `${percent} %`;
  return { key, label, percent, text, aria: `${label}: ${text}` };
}

export function ringsModel(q: QuotaUpdate | null, sessionId: string | null): RingModel[] {
  const est = q?.snapshot.estimatedPercent;
  const win = est == null ? null : Math.round(est);
  let ses: number | null = null;
  if (q && sessionId) {
    const row = q.rankings.sessions.find((r) => r.sessionId === sessionId);
    if (row) ses = Math.round(row.percentTenths / 10);
  }
  let cache: number | null = null;
  if (q) {
    const u = q.snapshot.usage;
    const den = u.input + u.cacheWrite + u.cacheRead;
    if (den > 0) cache = Math.round((u.cacheRead / den) * 100);
  }
  return [
    ring("window", "Ventana 5 h", win, "sin estimación"),
    ring("session", "Esta sesión", ses, q ? "fuera del ranking" : "sin dato"),
    ring("cache", "Caché", cache, "sin uso"),
  ];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function summaryModel(tasks: TaskListView | null | undefined, startedAt: number, now: number): SummaryModel {
  const time = elapsed(now - startedAt);
  if (!tasks || tasks.total === 0) return { lines: [], elapsed: time, empty: null };
  const working = tasks.inProgress;
  if (tasks.source === "subagents") {
    return {
      lines: [
        { mark: "done", text: plural(tasks.completed, "subagente terminado", "subagentes terminados") },
        { mark: "work", text: plural(working, "subagente trabajando", "subagentes trabajando") },
      ],
      elapsed: time,
      empty: null,
    };
  }
  const pending = Math.max(0, tasks.total - tasks.completed - working);
  return {
    lines: [
      { mark: "done", text: plural(tasks.completed, "etapa completada", "etapas completadas") },
      { mark: "work", text: plural(working, "etapa en ejecución", "etapas en ejecución") },
      { mark: "wait", text: plural(pending, "etapa pendiente", "etapas pendientes") },
    ],
    elapsed: time,
    empty: null,
  };
}

/** `entries` come newest first (the core's order). */
export function traceModel(entries: TimelineEntry[] | null, max: number, working: boolean): TraceModel {
  if (!entries) return { items: [], more: false };
  return {
    items: entries.slice(0, max).map((e, i) => ({
      time: hhmm(e.ts),
      mark: e.kind === "error" || e.kind === "limit" ? "alert" : i === 0 && working ? "work" : "done",
      agent: e.agent,
      title: KIND_LABEL[e.kind],
      detail: entrySentence(e),
    })),
    more: entries.length > max,
  };
}
