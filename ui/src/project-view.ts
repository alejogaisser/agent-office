// ADR 0038: a project is a repository. This groups the tasks by it, orders them, picks the one a project opens on, and
// builds what its arrow and its list of tasks say. Pure: no state, no DOM, no IPC. What it must remember between two
// calls (the starts seen, the task looked at) is kept by the store and passed in.
//
// The names on screen come from session-name.ts, the branch and the tool; never from the title of a session.
import { STATE_MARK, STATE_TEXT, taskInputs, travelDir, type EdgeInput, type EdgeState } from "./session-edges";
import { projectNames, taskNames } from "./session-name";
import { toolLabel } from "./session-presentation";
import { sessionState, taskState, trailText, type Task } from "./task-place";
import type { ProjectView, SessionView } from "./types";
import { shortModel, when, type TaskListModel, type TaskRowModel } from "./view-models";
import type { TravelDir } from "./world-api";

export interface Project {
  /** `ProjectView.id`; a task without a project is one of its own, under its id: it keeps its arrow. */
  id: string;
  info: ProjectView | null;
  /** By start: the order of the list and of the journeys between them. */
  tasks: Task[];
  /** The oldest start the app saw in it: the arrows keep their order when a session leaves. */
  startedAt: number;
}

export const projectKey = (t: Task): string => t.place.project?.id ?? t.id;

/** The projects of the tasks, oldest first. `seen` has the start the app saw first of each project and task: it stays,
 * also when the core finds an older session later. */
export function groupProjects(tasks: Iterable<Task>, seen: ReadonlyMap<string, number> = new Map()): Project[] {
  const startOf = (t: Task): number => seen.get(t.id) ?? t.place.startedAt;
  const found = new Map<string, Project>();
  for (const t of [...tasks].sort((a, b) => startOf(a) - startOf(b) || a.id.localeCompare(b.id))) {
    const id = projectKey(t);
    const p = found.get(id);
    if (p) p.tasks.push(t);
    else found.set(id, { id, info: t.place.project, tasks: [t], startedAt: seen.get(id) ?? startOf(t) });
  }
  return [...found.values()].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
}

// ---- state and which task opens ----

/** `taskState`, with the permissions and questions of `waits`: a held permission may not have reached the core yet. */
export function stateNow(t: Task, waits: readonly SessionView[]): EdgeState {
  const asked = new Set(waits.filter((w) => t.sessions.some((s) => s.id === w.id)).map((w) => w.wait?.reason));
  const state = taskState(t);
  if (state === "permission" || asked.has("permission")) return "permission";
  return state === "question" || asked.has("question") ? "question" : state;
}

/** The most urgent one of its tasks; paused only when all are. */
function projectState(states: EdgeState[]): { state: EdgeState; keep?: true } {
  const urgent = (["permission", "question", "working"] as const).find((state) => states.includes(state));
  if (urgent) return { state: urgent };
  if (states.every((state) => state === "paused")) return { state: "paused" };
  if (states.includes("unknown")) return { state: "unknown" };
  return states.includes("paused") ? { state: "idle", keep: true } : { state: "idle" };
}

const working = (t: Task): boolean => t.sessions.some((s) => sessionState(s) === "working");
const activity = (t: Task): number => Math.max(...t.sessions.map((s) => s.lastActivityAt));

/**
 * The task to open among `tasks`: the one that waits for the user the longest (`waits` comes oldest first), then
 * `viewed` if it works, then the one that works with the latest activity, then the latest. One whose sessions are all
 * closed is not opened.
 */
export function pickTask(tasks: readonly Task[], waits: readonly SessionView[], viewed?: string): Task | undefined {
  for (const w of waits) {
    const asks = tasks.find((t) => t.sessions.some((s) => s.id === w.id));
    if (asks) return asks;
  }
  const last = tasks.find((t) => t.id === viewed);
  if (last && working(last)) return last;
  const open = tasks
    .filter((t) => t.sessions.some((s) => s.status !== "closed"))
    .sort((a, b) => activity(b) - activity(a) || a.id.localeCompare(b.id));
  return open.find(working) ?? open.find((t) => t.sessions.some((s) => !s.stale && s.status !== "closed")) ?? open[0];
}

// ---- the arrows ----

/**
 * One arrow per project. With one task it says what the task did before there were projects: its name and its tool. With
 * several, the name of the project, the most urgent state and how many.
 */
export function projectInputs(projects: readonly Project[], waits: readonly SessionView[] = []): EdgeInput[] {
  const tasks = projects.flatMap((p) => p.tasks);
  // over all of them: two sessions of one folder are told apart wherever they are
  const own = new Map(taskInputs(tasks).map((i) => [i.id, i]));
  const names = projectNames(projects.flatMap((p) => (p.info ? [{ id: p.id, info: p.info }] : [])));
  const titles = new Map<string, number>();
  for (const p of projects) {
    if (p.tasks.length > 1) continue;
    const title = own.get(p.tasks[0]!.id)!.title.toLocaleLowerCase();
    titles.set(title, (titles.get(title) ?? 0) + 1);
  }
  return projects.map((p): EdgeInput => {
    const name = names.get(p.id);
    const states = p.tasks.map((t) => stateNow(t, waits));
    if (p.tasks.length === 1) {
      const one = own.get(p.tasks[0]!.id)!;
      const title = one.title.toLocaleLowerCase();
      // the repeated name of its project only matters when it is what the arrow says, or two arrows say the same
      const twin = name?.suffix && (title === name.name.toLocaleLowerCase() || titles.get(title)! > 1);
      return { ...one, id: p.id, startedAt: p.startedAt, state: states[0]!, ...(twin && { suffix: name.suffix }) };
    }
    return {
      id: p.id, title: name!.name, detail: "", ...(name!.suffix && { suffix: name!.suffix }), startedAt: p.startedAt,
      ...projectState(states), source: "", toolLabel: `${p.tasks.length} tareas`, tasks: p.tasks.length,
    };
  });
}

// ---- the list of tasks ----

/** How many rows the list shows before «+N» is pressed. */
export const TASK_ROWS = 4;

interface RowName {
  name: string;
  suffix: string;
  hint: string;
}

/**
 * A row says the branch, without what is before its last «/»; without a branch, the name of the task. Rows that would
 * read the same say after it only what differs between them: the whole branch in place of its end, their names, and
 * when each one started, which goes first. Nothing says that they are one task.
 */
function rowNames(tasks: readonly Task[], now: number): RowName[] {
  const names = taskNames(tasks);
  const rows = tasks.map((t) => {
    const branch = t.place.branch?.trim() || null;
    const { title } = names.get(t.id)!;
    return { name: branch?.split("/").pop() || title, suffix: "", branch, title, start: when(t.place.startedAt, now) };
  });
  type Row = (typeof rows)[number];
  const said = (r: Row): string => `${r.name}\n${r.suffix}`.toLocaleLowerCase();
  /** The rows that read the same, by what they read. */
  const twins = (): Row[][] => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(said(r), [...(groups.get(said(r)) ?? []), r]);
    return [...groups.values()].filter((group) => group.length > 1);
  };
  const differ = (group: Row[], what: (r: Row) => string): boolean => new Set(group.map((r) => what(r).toLocaleLowerCase())).size > 1;
  for (const group of twins()) if (differ(group, (r) => r.branch ?? r.name)) for (const r of group) r.name = r.branch ?? r.name;
  for (const group of twins()) {
    if (differ(group, (r) => r.title)) for (const r of group) if (r.title.toLocaleLowerCase() !== r.name.toLocaleLowerCase()) r.suffix = r.title;
  }
  for (const group of twins()) if (differ(group, (r) => r.start)) for (const r of group) r.suffix = [r.start, r.suffix].filter(Boolean).join(" · ");
  // the same minute too: the first keeps what it has
  for (const group of twins()) group.forEach((r, i) => { if (i > 0) r.suffix = [r.suffix, String(i + 1)].filter(Boolean).join(" · "); });
  return rows.map(({ name, suffix, branch, title }) => ({ name, suffix, hint: [branch ?? title, suffix].filter(Boolean).join(" · ") }));
}

/** «Codex → Claude · opus-5-5 · 4 agentes»: the way, the model of who has it and the agents at hand. */
function rowMeta(t: Task): string {
  const trail = t.place.legs.length > 0 ? trailText(t, 3) : toolLabel(t.holder);
  const model = shortModel(t.holder.agents.find((a) => a.id === "main")?.model)
    ?? shortModel(t.place.legs.filter((l) => l.sessionId === t.holder.id).at(-1)?.model);
  // one launched through Orca is an agent, and so are its own
  const agents = t.sessions.reduce((n, s) => n + s.agents.filter((a) => a.id !== "main").length + Number(t.launched.has(s.id)), 0);
  return [trail, model && !trail.endsWith(model) ? model : null, agents > 0 ? `${agents} ${agents === 1 ? "agente" : "agentes"}` : null]
    .filter(Boolean).join(" · ");
}

/** The list of the tasks of a project; null with one task, or without a project. */
export function taskList(p: Project | undefined, selectedTaskId: string | null, waits: readonly SessionView[], now: number): TaskListModel | null {
  if (!p || p.tasks.length < 2) return null;
  const names = rowNames(p.tasks, now);
  const rows = p.tasks.map((t, i): TaskRowModel => {
    const state = stateNow(t, waits);
    const { name, suffix, hint } = names[i]!;
    const meta = rowMeta(t);
    const selected = t.id === selectedTaskId;
    return {
      taskId: t.id, state, mark: STATE_MARK[state], name, suffix, meta, hint, selected,
      blink: state === "permission" && !selected,
      aria: `${suffix ? `${name} · ${suffix}` : name}: ${STATE_TEXT[state]}, ${meta}`,
    };
  });
  const at = rows.findIndex((r) => r.selected);
  const shown = at < TASK_ROWS ? rows.slice(0, TASK_ROWS) : [...rows.slice(0, TASK_ROWS - 1), rows[at]!];
  const hidden = rows.filter((r) => !shown.includes(r));
  const more = hidden.length > 0 ? { count: hidden.length, blink: hidden.some((r) => r.blink), all: rows } : null;
  const others = rows.filter((r) => !r.selected).map((r) => r.state);
  const asks = (["permission", "question"] as const).find((state) => others.includes(state)) ?? null;
  return { projectId: p.id, count: rows.length, rows: shown, more, asks };
}

// ---- journeys ----

/** What was on screen: its task, its project and the tasks of that project in the order of the list. */
export interface Shown {
  taskId: string;
  projectId: string;
  list: string[];
}

/**
 * The side of a journey: between tasks of one project, by the order of its list; between projects, toward the arrow.
 * `now` and `before` are the orders of the projects: the second one still has the one that just left.
 */
export function journey(from: Shown, to: Shown, now: string[], before: string[]): TravelDir {
  if (from.projectId === to.projectId) {
    return travelDir(to.list.includes(from.taskId) ? to.list : from.list, from.taskId, to.taskId);
  }
  return travelDir(now.includes(from.projectId) ? now : before, from.projectId, to.projectId);
}
