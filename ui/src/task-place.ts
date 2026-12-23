// ADR 0038: a task (a linked worktree) seen as one place. It joins what `view-models.ts` builds for each of its
// sessions into one world: the first session in the middle, each later one as an island on a hub of their own, and the
// ones launched through Orca as agents of whoever launched them. Pure: no state, no DOM, no IPC.
//
// The joined view is only for drawing. A permission or a question belongs to the session that asked, so `waitOf` gives
// back that real session: never answer with `Task.id`, `PlaceView.holderId` or `launchedBy.sessionId`.
import type { ControlUi } from "./control";
import type { EdgeState } from "./session-edges";
import { taskNames } from "./session-name";
import { informs, isWorking, toolLabel } from "./session-presentation";
import type { LegView, PlaceView, SessionView } from "./types";
import {
  agentCalled, clock, hhmm, islandCard, islandIdOf, islandRelay, shortModel, waitDialog, worldModel,
  type CardPlace, type HotbarModel, type IslandCardModel, type IslandModel, type Mark, type WaitDialog, type WorldModel,
} from "./view-models";
import type { RelayEvent } from "./world-api";

/**
 * The hub of the sessions that took the task on. The scene places a hub by its team, and a team it does not know goes to
 * the front left, under the corner block: the island that a relay has to show was never seen. This is the direction at
 * the back right, where no panel is and no bridge crosses. No sign says the team; if the middle session also has agents
 * of it, they share the hub.
 */
export const RELAY_TEAM = "game";
/** What the scene draws as the generic shelter with its generic figure. */
const SESSION_ROLE = "session";
const NO_DATA = "sin dato";

export interface Task {
  /** `PlaceView.id`: `task:…`, or the id of a session that shares none. */
  id: string;
  /** As the core sent it, or made up for a session that came without one. */
  place: PlaceView;
  /** False when `place` is made up: that core has no tasks to dismiss. */
  known: boolean;
  /** In the core's order, the launched ones at the end. */
  sessions: SessionView[];
  /** The island in the middle: the first session of the task. */
  center: SessionView;
  /** Who has the task now; it may be closed. */
  holder: SessionView;
  /** Ids of the sessions that are agents of another one of this task. */
  launched: ReadonlySet<string>;
}

// ---- which sessions make a task ----

const placeOfOne = (s: SessionView): PlaceView => ({
  id: s.id, name: null, branch: s.gitBranch, project: null, startedAt: s.startedAt, holderId: s.id, sessionIds: [s.id], legs: [], moreLegs: 0,
});

/** Whether the launches that lead to `s` come back to it: bad data, so it counts as launched by nobody. */
function inCircle(s: SessionView, byId: ReadonlyMap<string, SessionView>): boolean {
  const seen = new Set<string>();
  for (let id = s.launchedBy?.sessionId; id !== undefined && !seen.has(id); id = byId.get(id)?.launchedBy?.sessionId) {
    if (id === s.id) return true;
    seen.add(id);
  }
  return false;
}

function taskOf(place: PlaceView, known: boolean, members: SessionView[], centerId: string | null): Task {
  const at = new Map(place.sessionIds.map((id, i) => [id, i]));
  const sessions = [...members].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const free = sessions.filter((s) => !s.launchedBy || inCircle(s, byId));
  const own = free.length > 0 ? free : sessions; // somebody has to be in the middle
  const latest = [...own].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || b.lastActivityAt - a.lastActivityAt)[0]!;
  return {
    id: place.id, place, known, sessions,
    center: own.find((s) => s.id === centerId) ?? own[0]!,
    holder: own.find((s) => s.id === place.holderId) ?? latest,
    launched: new Set(sessions.filter((s) => !own.includes(s)).map((s) => s.id)),
  };
}

/**
 * The tasks of the sessions, by id. A session whose place did not come, or does not list it, is a task of its own.
 * `kept` holds the middle of the world on screen: an older session that comes back does not take it.
 */
export function groupTasks(
  sessions: Iterable<SessionView>,
  places: ReadonlyMap<string, PlaceView> = new Map(),
  kept: { taskId: string; sessionId: string } | null = null,
): Map<string, Task> {
  const members = new Map<string, { place: PlaceView; known: boolean; list: SessionView[] }>();
  for (const s of sessions) {
    const sent = places.get(s.placeId ?? "");
    const known = sent?.sessionIds.includes(s.id) ?? false;
    const place = known ? sent! : placeOfOne(s);
    const group = members.get(place.id);
    if (!group) members.set(place.id, { place, known, list: [s] });
    else {
      group.list.push(s);
      if (known && !group.known) Object.assign(group, { place, known });
    }
  }
  return new Map([...members].map(([id, m]) => [id, taskOf(m.place, m.known, m.list, kept?.taskId === id ? kept.sessionId : null)]));
}

const member = (t: Task, id: string): SessionView | undefined => t.sessions.find((s) => s.id === id);

/** More than one session worked on it, also when only its legs say so. Launched ones do not count: they are agents. */
export function isShared(t: Task): boolean {
  const ids = new Set(t.place.legs.map((l) => l.sessionId));
  for (const s of t.sessions) if (!t.launched.has(s.id)) ids.add(s.id);
  return ids.size > 1;
}

// ---- state, «Pausa» and waits ----

export function sessionState(s: SessionView): EdgeState {
  if (s.stale || s.status === "closed") return "idle";
  if (s.wait?.reason === "finished") return "paused";
  if (s.wait?.reason === "permission") return "permission";
  if (s.wait) return "question";
  if (!informs(s, "status")) return "unknown"; // whatever `status` says: it is not this tool's to say
  return s.status === "working" ? "working" : "idle";
}

/**
 * The most urgent one of all its sessions; when nobody asks or works, the one of who has the task. If that one is gone,
 * the others speak for it, so a task with a paused session can always be reached. A launched one never pauses the task.
 */
export function taskState(t: Task): EdgeState {
  const states = t.sessions.map(sessionState);
  const urgent = (["permission", "question", "working"] as const).find((state) => states.includes(state));
  if (urgent) return urgent;
  const own = [t.holder, ...t.sessions.filter((s) => !t.launched.has(s.id))].map(sessionState);
  if (own[0] !== "idle") return own[0]!;
  return (["paused", "unknown"] as const).find((state) => own.includes(state)) ?? "idle";
}

/** The selector's bar with one entry per task (`sessionId` is the id of the task). */
export function taskBar(tasks: Iterable<Task>, selectedTaskId: string | null, now: number): HotbarModel {
  const active: HotbarModel["active"] = [];
  const paused: HotbarModel["paused"] = [];
  const all = [...tasks].sort((a, b) => a.place.startedAt - b.place.startedAt || a.id.localeCompare(b.id));
  const names = taskNames(all);
  for (const t of all) {
    const state = taskState(t);
    const name = names.get(t.id)!;
    if (state === "paused") {
      const s = [t.holder, ...t.sessions].find((x) => !t.launched.has(x.id) && sessionState(x) === "paused")!;
      const twin = name.detail.startsWith("Inicio ") ? ` · ${name.detail.toLowerCase()}` : ""; // two sessions of one folder
      const rest = now - s.wait!.since;
      const since = rest < 60_000 ? "en pausa recién" : `en pausa hace ${clock(rest)}`;
      paused.push({ sessionId: t.id, title: name.title, meta: `${toolLabel(s)} · ${since}${twin}` });
    } else if (state === "permission" || state === "question" || state === "working") {
      const live = t.sessions.filter((s) => sessionState(s) !== "idle");
      active.push({
        sessionId: t.id,
        title: name.title,
        working: live.some(isWorking),
        waiting: live.some((s) => s.wait != null && s.wait.reason !== "finished"),
        elapsedText: clock(now - t.place.startedAt),
        selected: t.id === selectedTaskId,
      });
    }
  }
  return { visible: active.length > 1 || paused.length > 0, active, paused };
}

/** One wait of one session: a new question of the same session is another one. */
export const waitKey = (s: SessionView): string => `${s.id}:${s.wait?.since ?? 0}`;

/**
 * The wait to show while looking at a task: `keep` (the one on screen, or the one of a notice that was clicked) until
 * it is solved, so a dialog never turns into another one under the pointer; then the oldest. `waits` comes as
 * `Panel.cards()` gives it, oldest first. What comes back is the session that asked, and the answer goes to its id.
 */
export function waitOf(t: Task | null, waits: SessionView[], keep: string | null): SessionView | undefined {
  const mine = t ? waits.filter((w) => member(t, w.id) !== undefined) : [];
  return mine.find((w) => waitKey(w) === keep) ?? mine[0];
}

/**
 * The dialog of the session `s` of the task, which is the one that gets the answer. Where several sessions share the
 * place, an agent says with which tool it runs: two of them may have an Engineer.
 */
export function taskDialog(t: Task, s: SessionView, control: ControlUi): WaitDialog | null {
  const d = waitDialog(s, control);
  if (!d) return null;
  const speaker = t.sessions.length > 1 && agentCalled(s, d.speakerAgentId) !== null && d.speakerAgentId !== "main" ? `${d.speaker} · ${toolLabel(s)}` : d.speaker;
  return { ...d, speaker, speakerAgentId: speakerRef(s.id, d.speakerAgentId) };
}

// ---- the islands ----

/** The id of an island in the world of its task: the middle session keeps its own ids, the others go behind theirs. */
export const islandId = (t: Task, sessionId: string, local: string): string =>
  sessionId === t.center.id ? local : `@${sessionId}/${local}`;

/** The session an island belongs to and its id inside it; null when that session is not here. */
export function islandSpot(t: Task, id: string): { session: SessionView; local: string } | null {
  if (!id.startsWith("@")) return { session: t.center, local: id };
  const cut = id.indexOf("/");
  const session = member(t, id.slice(1, cut));
  return cut > 0 && session ? { session, local: id.slice(cut + 1) } : null;
}

/** The clock of a session that closed while its task went on stops at its last sign. */
const clockOf = (t: Task, s: SessionView, now: number): number =>
  s.status === "closed" && t.sessions.length > 1 ? s.lastActivityAt : now;

/** What belongs to a closed session is dimmed; it only says «Terminó» if the source did. */
function dimmed<T extends { mark: Mark; statusText: string }>(t: Task, s: SessionView, x: T): T {
  if (s.status !== "closed" || t.sessions.length === 1 || x.mark === "done") return x;
  return { ...x, mark: "done", statusText: "Sesión cerrada" };
}

/** Where the island of a launched session hangs: its launcher, or the Main of that session once the agent is gone. */
function launcherIsland(t: Task, s: SessionView, worlds: ReadonlyMap<string, WorldModel>): string {
  const by = s.launchedBy;
  const from = by && member(t, by.sessionId);
  if (!from) return "main";
  const local = islandIdOf(from, by.agentId);
  const there = worlds.get(from.id)!.islands.some((i) => i.agentId === local);
  return islandId(t, from.id, there ? local : "main");
}

/** The whole task as one world. A session alone gives exactly its `worldModel`, under the name of the task. */
export function taskWorld(t: Task, now: number): WorldModel {
  const worlds = new Map(t.sessions.map((s) => [s.id, worldModel(s, clockOf(t, s, now))]));
  const base = worlds.get(t.center.id)!;
  const islands: IslandModel[] = [];
  // the middle one last: when a world opens whole, the branch of a later session needs the room before its agents do
  for (const s of [...t.sessions.filter((x) => x !== t.center).reverse(), t.center]) {
    const w = worlds.get(s.id)!;
    if (s !== t.center) {
      const launched = t.launched.has(s.id);
      const main = s.agents.find((a) => a.id === "main");
      // on the line of the model: a longer first line would wrap, and a tall sign finds no room next to the corner
      const last = [shortModel(main?.model), sessionTag(t, s)].filter(Boolean).join(" · ");
      islands.push(dimmed(t, s, {
        ...w.main,
        agentId: islandId(t, s.id, "main"),
        parentId: launched ? launcherIsland(t, s, worlds) : "main",
        roleKey: SESSION_ROLE,
        tokensText: last ? `${w.main.tokensText}\n${last}` : w.main.tokensText,
        team: launched ? "general" : RELAY_TEAM,
      }));
    }
    for (const i of w.islands) {
      islands.push(dimmed(t, s, { ...i, agentId: islandId(t, s.id, i.agentId), parentId: islandId(t, s.id, i.parentId ?? "main") }));
    }
  }
  const [name] = taskNames([t]).values();
  const mark = isShared(t) ? sessionMark(t, t.center) : null;
  const working = [t.holder, ...[...t.sessions].sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id))]
    .find((s) => worlds.get(s.id)!.activeAgentId !== null);
  return {
    ...base,
    sessionId: t.id,
    title: name!.title,
    elapsedText: mark ? `${base.elapsedText} · ${mark}` : base.elapsedText,
    stage: worlds.get(t.holder.id)!.stage,
    main: dimmed(t, t.center, base.main),
    islands,
    archived: [...worlds.values()].reduce((n, w) => n + w.archived, 0),
    activeAgentId: working ? islandId(t, working.id, worlds.get(working.id)!.activeAgentId!) : null,
  };
}

/** The card of any island of the task, or null when the island is not there. */
export function taskCard(t: Task | null, id: string, now: number): IslandCardModel | null {
  const spot = t && islandSpot(t, id);
  if (!t || !spot) return null;
  const card = islandCard(spot.session, spot.local, clockOf(t, spot.session, now));
  if (!card) return null;
  const place = spot.local === "main" ? cardPlace(t, spot.session) : undefined;
  return { ...dimmed(t, spot.session, card), islandId: id, ...(place && { place }) };
}

/** The part of a session in the task, for its card: the whole way in the middle, its own legs on the others. */
function cardPlace(t: Task, s: SessionView): CardPlace | undefined {
  if (t.launched.has(s.id)) return { legs: [], moreLegs: 0, launched: launchedText(t, s) };
  if (!isShared(t)) return undefined;
  // the core counts the legs it left out for the whole task, so only the whole way can say how many
  return s === t.center ? { legs: trailRows(t), moreLegs: t.place.moreLegs, launched: null } : { legs: trailRows(t, s.id), moreLegs: 0, launched: null };
}

/** A relay between agents of one session of the task, as a relay between islands of its world. */
export function taskRelay(t: Task, sessionId: string, ev: RelayEvent): RelayEvent | null {
  const s = member(t, sessionId);
  const r = s && islandRelay(s, ev);
  return r ? { ...r, fromAgentId: islandId(t, sessionId, r.fromAgentId), toAgentId: islandId(t, sessionId, r.toAgentId) } : null;
}

/** The sessions that just joined the world on screen, as the launch of an agent: their islands build themselves. */
export function arrivals(before: WorldModel | null, after: WorldModel | null, now: number): RelayEvent[] {
  if (!before || !after || before.sessionId !== after.sessionId) return [];
  const known = new Set(before.islands.map((i) => i.agentId));
  return after.islands
    .filter((i) => /^@[^/]+\/main$/.test(i.agentId) && !known.has(i.agentId) && i.mark !== "done")
    .map((i) => ({ kind: "spawn", fromAgentId: i.parentId ?? "main", toAgentId: i.agentId, atMs: now }));
}

/** Who speaks, for the chat: an agent id alone does not say of which session. It is read back when the box shows. */
export const speakerRef = (sessionId: string, agentId: string): string => `${sessionId}/${agentId}`;

export function speakerIsland(t: Task | null, ref: string): string {
  const cut = ref.indexOf("/");
  const s = t && member(t, ref.slice(0, cut));
  return t && s ? islandId(t, s.id, islandIdOf(s, ref.slice(cut + 1))) : "main";
}

/** Who launched a session through Orca, with the words of the card; null for the others. */
export function launchedText(t: Task, s: SessionView): string | null {
  if (!t.launched.has(s.id) || !s.launchedBy) return null;
  const { sessionId, agentId } = s.launchedBy;
  const from = member(t, sessionId);
  const by = agentId === "main" ? "Main" : from && agentCalled(from, agentId);
  return by ? `Lo lanzó ${by}` : "Lo lanzó un agente que ya no está";
}

// ---- the way of the task ----

export type LegMark = "ahora" | "a la vez";

/** One leg as text; no id reaches the screen. */
export interface TrailRow {
  tool: string;
  /** Without the date nor the `claude-`; «sin dato» without one. */
  model: string;
  /** «19:32 – 19:45», «desde 19:32» while it goes on. */
  hours: string;
  mark: LegMark | null;
  /** Recovered without its start: it does not show the comings and goings inside it. */
  partial: boolean;
}

const legTool = (l: LegView): string => toolLabel({ tool: { ...l.tool, informs: [] } });

/** Whether `a`, of another session, was at it during all of `b`: then `b` ran along and the task was not handed over. */
function covers(t: Task, a: LegView, b: LegView): boolean {
  if (a.sessionId === b.sessionId) return false;
  if (b.endedAt === null) return a.endedAt === null && a.sessionId === t.holder.id && (a.partial || a.startedAt <= b.startedAt);
  // a leg read without its start hides who worked in between: it proves nothing about the past
  if (a.partial || a.startedAt > b.startedAt || (a.endedAt !== null && a.endedAt < b.endedAt)) return false;
  return a.startedAt < b.startedAt || a.endedAt !== b.endedAt || a.sessionId < b.sessionId;
}

function legMarks(t: Task): (LegMark | null)[] {
  const { legs } = t.place;
  const now = t.holder.status === "closed" ? -1 : legs.map((l) => l.sessionId).lastIndexOf(t.holder.id);
  return legs.map((leg, i) => (i === now ? "ahora" : legs.some((other) => covers(t, other, leg)) ? "a la vez" : null));
}

/** What the sign of a session says of its part: from its last leg, or from its state when no leg came. */
function sessionMark(t: Task, s: SessionView): LegMark | null {
  if (t.launched.has(s.id) || s.status === "closed") return null;
  if (s.id === t.holder.id) return "ahora";
  const last = t.place.legs.map((l) => l.sessionId).lastIndexOf(s.id);
  if (last >= 0) return legMarks(t)[last] ?? null;
  return atIt(s) ? "a la vez" : null;
}

/** «ahora», «a la vez» or the hour it took the task; null for a launched one, which is an agent. */
function sessionTag(t: Task, s: SessionView): string | null {
  if (t.launched.has(s.id)) return null;
  return sessionMark(t, s) ?? hhmm(t.place.legs.filter((l) => l.sessionId === s.id).at(-1)?.startedAt ?? s.startedAt);
}

/** The legs, oldest first: all of them, or the ones of one session. */
export function trailRows(t: Task, sessionId?: string): TrailRow[] {
  const marks = legMarks(t);
  return t.place.legs.flatMap((l, i) => sessionId !== undefined && l.sessionId !== sessionId ? [] : [{
    tool: legTool(l),
    model: shortModel(l.model) ?? NO_DATA,
    hours: l.endedAt === null ? `desde ${hhmm(l.startedAt)}` : `${hhmm(l.startedAt)} – ${hhmm(l.endedAt)}`,
    mark: marks[i] ?? null,
    partial: l.partial,
  }]);
}

/**
 * «Codex → Claude», «Codex, con Claude a la vez»; the model only where the tool alone would say the same twice. At most
 * the last `max` steps, after a «…» that also stands for the legs the core left out. «sin dato» without legs.
 */
export function trailText(t: Task, max = Infinity): string {
  const marks = legMarks(t);
  const steps = t.place.legs.filter((_, i) => marks[i] !== "a la vez");
  const along = [...new Set(t.place.legs.filter((_, i) => marks[i] === "a la vez").map(legTool))];
  if (steps.length === 0) return NO_DATA;
  const twin = (a: LegView, b: LegView | undefined): boolean => b !== undefined && legTool(a) === legTool(b) && shortModel(a.model) !== shortModel(b.model);
  const names = steps.map((l, i) => {
    const model = twin(l, steps[i - 1]) || twin(l, steps[i + 1]) ? shortModel(l.model) : null;
    return model ? `${legTool(l)} ${model}` : legTool(l);
  });
  const shown = names.slice(-Math.max(1, max));
  if (shown.length < names.length || t.place.moreLegs > 0) shown.unshift("…");
  return `${shown.join(" → ")}${along.length > 0 ? `, con ${along.join(" y ")} a la vez` : ""}`;
}

/** The line of the corner block; null for a session that shares its task with nobody. */
export const trailLine = (t: Task, max?: number): string | null => (isShared(t) ? `Recorrido: ${trailText(t, max)}` : null);

/** What fits in the two lines of the corner block in the narrowest window. */
const CORNER_CHARS = 42;
/** The same line for the corner block: the last steps that fit, because the one that has the task is the last one. */
export function cornerTrail(t: Task): string | null {
  const lines = [3, 2, 1].map((max) => trailLine(t, max));
  return lines.find((line) => line === null || line.length <= CORNER_CHARS) ?? lines.at(-1)!;
}

/** Whether the session is at it: its tool says that it works, or it waits for the user. */
const atIt = (s: SessionView): boolean => isWorking(s) || (s.wait != null && s.wait.reason !== "finished" && s.status !== "closed");

/**
 * What the chat says when another session took the task on; null while the one that `had` it still has it. The new one
 * must be at it: the task also goes back to an old session when the last one leaves, and nobody follows then.
 */
export function relayText(had: SessionView, t: Task): string | null {
  if (t.holder.id === had.id || !atIt(t.holder)) return null;
  if (!t.holder.tool?.label.trim()) return "Ahora sigue otra sesión.";
  const [before, now] = [had, t.holder].map(toolLabel);
  return before === now ? `Ahora sigue otra sesión de ${now}.` : `Ahora sigue ${now}.`;
}
