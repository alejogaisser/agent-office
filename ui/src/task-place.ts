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
import type { ControlStatus, LaunchedBy, LegView, PlaceView, SessionView, StoryEvent } from "./types";
import {
  agentCalled, agentRole, ASKING_TEXT, clock, islandCard, islandIdOf, islandRelay, shortModel, waitDialog, when, worldModel,
  type CardPlace, type HotbarModel, type IslandCardModel, type IslandModel, type Mark, type WaitDialog, type WorldModel,
} from "./view-models";
import type { RelayEvent } from "./world-api";

/**
 * The hub of the sessions that took the task on (ADR 0047). It is the name of no team, so no agent hangs from it; the
 * scene gives it a direction of its own (voxel-layout.ts). No sign says it.
 */
export const RELAY_TEAM = "relevo";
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
  /** The names of the tools of all the sessions at hand, of any task: an agent whose title is one is not called so. */
  toolNames: readonly string[];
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

function taskOf(place: PlaceView, known: boolean, members: SessionView[], centerId: string | null, toolNames: readonly string[]): Task {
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
    toolNames,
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
  const tools = new Set<string>();
  for (const s of sessions) {
    tools.add(toolLabel(s));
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
  return new Map([...members].map(([id, m]) => [id, taskOf(m.place, m.known, m.list, kept?.taskId === id ? kept.sessionId : null, [...tools])]));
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

/** What a session asks, by everything that can name it: its hour alone changes, first the hook dates it and then the core. */
export interface Asked {
  sessionId: string;
  /** The permission that the hook holds, which is what gets the answer. */
  holdId: string | null;
  toolUseId: string | null;
  since: number;
}

export const askedBy = (s: SessionView, holdId: string | null = null): Asked =>
  ({ sessionId: s.id, holdId, toolUseId: s.waitToolUseId ?? null, since: s.wait?.since ?? 0 });

/** Whether it is one request: by the first name that both have. */
export function sameAsked(a: Asked, b: Asked): boolean {
  if (a.sessionId !== b.sessionId) return false;
  if (a.holdId !== null && b.holdId !== null) return a.holdId === b.holdId;
  if (a.toolUseId !== null && b.toolUseId !== null) return a.toolUseId === b.toolUseId;
  return a.since === b.since;
}

/** `asked` with the names that the same request had `before`: a solved hold is still that one. */
export const alsoNamed = (asked: Asked, before: Asked): Asked =>
  ({ ...asked, holdId: asked.holdId ?? before.holdId, toolUseId: asked.toolUseId ?? before.toolUseId });

/** Whether nobody was told of this request yet; `seen` keeps it, with every name it ever had. */
export function isNews(seen: Asked[], asked: Asked): boolean {
  const at = seen.findIndex((x) => sameAsked(x, asked));
  if (at < 0) seen.push(asked);
  else seen[at] = alsoNamed(asked, seen[at]);
  return at < 0;
}

/**
 * The wait to show while looking at a task: `keep` (the one on screen, or the one of a notice that was clicked) until
 * it is solved, so a dialog never turns into another one under the pointer; then the oldest. One that can only be read
 * never covers one that `answers` from here, also when it is `keep`. `waits` comes as `Panel.cards()` gives it, oldest
 * first; `asked` tells what each one asks (`Panel.asked`). What comes back is the session that asked, and the answer
 * goes to its id.
 */
export function waitOf(
  t: Task | null,
  waits: SessionView[],
  keep: Asked | null,
  asked: (s: SessionView) => Asked = askedBy,
  answers: (s: SessionView) => boolean = () => false,
): SessionView | undefined {
  const mine = t ? waits.filter((w) => member(t, w.id) !== undefined) : [];
  const here = mine.filter(answers);
  const list = here.length > 0 ? here : mine;
  return (keep && list.find((w) => sameAsked(asked(w), keep))) ?? list[0];
}

/** «Claude · a la vez», «Claude · lo lanzó Main»: which session it is, with nothing that an AI wrote. */
function whichSession(t: Task, s: SessionView, now: number): string {
  const part = (x: SessionView): string =>
    t.launched.has(x.id) && x.launchedBy ? `lo lanzó ${launcherName(t, x.launchedBy, agentRole)}` : (sessionMark(t, x) ?? when(x.startedAt, now));
  const said = (x: SessionView): string => `${toolLabel(x)} · ${part(x)}`;
  const same = t.sessions.filter((x) => said(x) === said(s));
  if (same.length === 1) return said(s);
  // two launched by the same agent, or two at once: the hour they started, and their order if it is the same one
  const dated = (x: SessionView): string => `${said(x)}, ${when(x.startedAt, now)}`;
  const twins = same.filter((x) => dated(x) === dated(s));
  return twins.length === 1 ? dated(s) : `${dated(s)} (${twins.indexOf(s) + 1})`;
}

/**
 * The dialog of the session `s` of the task, which is the one that gets the answer. Where several sessions share the
 * place it starts by which one asks, and then the agent: its name can be the title that an AI gave it.
 */
export function taskDialog(t: Task, s: SessionView, control: ControlUi, now: number): WaitDialog | null {
  const d = waitDialog(s, control, t.toolNames);
  if (!d) return null;
  const speakerAgentId = speakerRef(s.id, d.speakerAgentId);
  if (t.sessions.length === 1) return { ...d, speakerAgentId };
  // which session it is already says Main, unless it was opened with another agent
  const main = agentCalled(s, "main", t.toolNames) ?? toolLabel(s);
  const agent = d.speakerAgentId !== "main" || d.speaker !== main ? ` · ${d.speaker}` : "";
  return { ...d, speaker: `${whichSession(t, member(t, s.id) ?? s, now)}${agent}`, speakerAgentId, several: true };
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

/** An island of one session of the task: its persons take the prefix of that session, and are dimmed with it. */
const inTask = (t: Task, s: SessionView, island: IslandModel): IslandModel =>
  dimmed(t, s, { ...island, people: island.people.map((p) => dimmed(t, s, { ...p, id: islandId(t, s.id, p.id) })) });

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
  const worlds = new Map(t.sessions.map((s) => [s.id, worldModel(s, clockOf(t, s, now), t.toolNames)]));
  const base = worlds.get(t.center.id)!;
  const islands: IslandModel[] = [];
  // the middle one last: when a world opens whole, the branch of a later session needs the room before its agents do
  for (const s of [...t.sessions.filter((x) => x !== t.center).reverse(), t.center]) {
    const w = worlds.get(s.id)!;
    if (s !== t.center) {
      const launched = t.launched.has(s.id);
      const main = s.agents.find((a) => a.id === "main");
      // on the line of the model: a longer first line would wrap, and a tall sign finds no room next to the corner
      const last = [shortModel(main?.model), sessionTag(t, s, now)].filter(Boolean).join(" · ");
      islands.push(inTask(t, s, {
        ...w.main,
        agentId: islandId(t, s.id, "main"),
        parentId: launched ? launcherIsland(t, s, worlds) : "main",
        roleKey: SESSION_ROLE,
        tokensText: last ? `${w.main.tokensText}\n${last}` : w.main.tokensText,
        team: launched ? "general" : RELAY_TEAM,
      }));
    }
    for (const i of w.islands) {
      islands.push(inTask(t, s, { ...i, agentId: islandId(t, s.id, i.agentId), parentId: islandId(t, s.id, i.parentId ?? "main") }));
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
    main: inTask(t, t.center, base.main),
    islands,
    archived: [...worlds.values()].reduce((n, w) => n + w.archived, 0),
    activeAgentId: working ? islandId(t, working.id, worlds.get(working.id)!.activeAgentId!) : null,
  };
}

/**
 * The agents of a session whose permission the hook holds now (ADR 0044): the only place that says it, for the signs and
 * for the card. A hold of an agent that its session does not have is of nobody.
 */
function askers(s: SessionView, st: ControlStatus | null): ReadonlySet<string> {
  if (!st || st.state === "off" || s.status === "closed") return new Set();
  const ids = st.permHolds.filter((h) => h.sessionId === s.id).map((h) => h.agentId ?? "main");
  return new Set(ids.filter((id) => id === "main" || s.agents.some((a) => a.id === id)));
}

/** The world with the agents that ask marked as such. The core has them at work, and so do their marks. */
export function withHolds(w: WorldModel, t: Task, st: ControlStatus | null): WorldModel {
  const asking = new Set(t.sessions.flatMap((s) => [...askers(s, st)].map((id) => islandId(t, s.id, id))));
  if (asking.size === 0) return w;
  const marked = (island: IslandModel): IslandModel => {
    if (!island.people.some((p) => asking.has(p.id))) return island;
    const people = island.people.map((p) => (asking.has(p.id) ? { ...p, asks: true as const, statusText: ASKING_TEXT } : p));
    return { ...island, people, ...(people.length === 1 && { statusText: ASKING_TEXT }) };
  };
  return { ...w, main: marked(w.main), islands: w.islands.map(marked) };
}

/** The card of any island of the task, or null when the island is not there; it says who asks, as its sign does. */
export function taskCard(t: Task | null, id: string, now: number, st: ControlStatus | null = null): IslandCardModel | null {
  const spot = t && islandSpot(t, id);
  if (!t || !spot) return null;
  const card = islandCard(spot.session, spot.local, clockOf(t, spot.session, now), t.toolNames, askers(spot.session, st));
  if (!card) return null;
  const place = spot.local === "main" ? cardPlace(t, spot.session, now) : undefined;
  const agents = card.agents.map((a) => ({ ...a, id: islandId(t, spot.session.id, a.id) }));
  return { ...dimmed(t, spot.session, card), islandId: id, agents, ...(place && { place }) };
}

/** The part of a session in the task, for its card: the whole way in the middle, its own legs on the others. */
function cardPlace(t: Task, s: SessionView, now: number): CardPlace | undefined {
  if (t.launched.has(s.id)) return { legs: [], moreLegs: 0, launched: launchedText(t, s) };
  if (!changedTool(t)) return undefined;
  // the core counts the legs it left out for the whole task, so only the whole way can say how many
  return s === t.center ? { legs: trailRows(t, now), moreLegs: t.place.moreLegs, launched: null } : { legs: trailRows(t, now, s.id), moreLegs: 0, launched: null };
}

/** A relay between agents of one session of the task, as a relay between islands of its world, and between their persons. */
export function taskRelay(t: Task, sessionId: string, ev: RelayEvent): RelayEvent | null {
  const s = member(t, sessionId);
  const r = s && islandRelay(s, ev);
  if (!r) return null;
  const here = (id: string): string => islandId(t, sessionId, id);
  return {
    ...r, fromAgentId: here(r.fromAgentId), toAgentId: here(r.toAgentId),
    ...(r.fromPersonId !== undefined && { fromPersonId: here(r.fromPersonId) }),
    ...(r.toPersonId !== undefined && { toPersonId: here(r.toPersonId) }),
  };
}

/** What travels for a message of the story: first the reports it carries (ADR 0043, deduced), then the message itself. */
export function messageRelays(ev: StoryEvent): RelayEvent[] {
  if (ev.kind !== "messaged") return [];
  const to = { toAgentId: ev.toAgentId, atMs: ev.atMs, ...(ev.fixtureOnly && { fixtureOnly: true }) };
  return [
    ...ev.afterAgentIds.map((id): RelayEvent => ({ kind: "relay", fromAgentId: id, ...to })),
    { kind: "message", fromAgentId: ev.fromAgentId, ...to },
  ];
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
  return t.launched.has(s.id) && s.launchedBy ? `Lo lanzó ${launcherName(t, s.launchedBy, agentCalled)}` : null;
}

function launcherName(t: Task, by: LaunchedBy, name: typeof agentCalled): string {
  const from = member(t, by.sessionId);
  return (by.agentId === "main" ? "Main" : from && name(from, by.agentId, t.toolNames)) || "un agente que ya no está";
}

// ---- the way of the task ----

export type LegMark = "ahora" | "a la vez";

/** A step of the way as text (the legs in a row of one AI); no id reaches the screen. */
export interface TrailRow {
  tool: string;
  /** Without the date nor the `claude-`, each one it used; «sin dato» without any. */
  model: string;
  /** «19:32 – 19:45», «desde 19:32» while it goes on. */
  hours: string;
  mark: LegMark | null;
  /** Some leg was recovered without its start: it does not show the comings and goings inside it. */
  partial: boolean;
}

const legTool = (l: LegView): string => toolLabel({ tool: { ...l.tool, informs: [] } });

/** As in the core (place.rs): a session without a sign for this long does not have the task any more. */
const QUIET_MS = 10 * 60_000;

/**
 * What each leg is part of: the core cuts a leg when the model changes, also in the middle of the work, and nobody else
 * took the task on then. The same model twice means that it did cut it because another session began in between.
 */
function stretches(legs: readonly LegView[]): LegView[] {
  const last = new Map<string, { leg: LegView; whole: LegView }>();
  return legs.map((leg) => {
    const before = last.get(leg.sessionId);
    const quietFrom = before?.leg.endedAt ?? leg.startedAt;
    const goesOn = before !== undefined && before.leg.model !== leg.model && leg.startedAt - quietFrom < QUIET_MS
      && !legs.some((l) => l.sessionId !== leg.sessionId && l.startedAt > quietFrom && l.startedAt <= leg.startedAt);
    const whole = goesOn ? Object.assign(before.whole, { endedAt: leg.endedAt }) : { ...leg }; // one object for all its legs
    last.set(leg.sessionId, { leg, whole });
    return whole;
  });
}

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
  const whole = stretches(legs);
  return whole.map((leg, i) => (i === now ? "ahora" : whole.some((other) => covers(t, other, leg)) ? "a la vez" : null));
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
function sessionTag(t: Task, s: SessionView, now: number): string | null {
  if (t.launched.has(s.id)) return null;
  return sessionMark(t, s) ?? when(t.place.legs.filter((l) => l.sessionId === s.id).at(-1)?.startedAt ?? s.startedAt, now);
}

/** Whether another AI had part in the task: only then there is a way to tell. Other sessions and models do not count. */
const changedTool = (t: Task): boolean => new Set(t.place.legs.map(legTool)).size > 1;

/** The legs in a row of one AI. `along`: it ran along while another one had the task. */
interface Run {
  tool: string;
  along: boolean;
  legs: LegView[];
}

/** The legs as the steps of the way, oldest first: the ones that ran along do not cut a step of the others. */
function runs(t: Task): Run[] {
  const marks = legMarks(t);
  const out: Run[] = [];
  const along = new Map<string, Run>(); // the ones of the step that goes on
  let step: Run | undefined;
  t.place.legs.forEach((leg, i) => {
    const tool = legTool(leg);
    const aside = marks[i] === "a la vez";
    let run = aside ? along.get(tool) : step?.tool === tool ? step : undefined;
    if (!run) {
      run = { tool, along: aside, legs: [] };
      out.push(run);
      if (aside) along.set(tool, run);
      else {
        step = run;
        along.clear();
      }
    }
    run.legs.push(leg);
  });
  return out;
}

/** The steps, oldest first: all of them, or what one session had of them. An hour that is not of today says its day. */
export function trailRows(t: Task, now: number, sessionId?: string): TrailRow[] {
  const marks = legMarks(t);
  const holds = t.place.legs.filter((_, i) => marks[i] === "ahora");
  const groups = runs(t).flatMap((run) => {
    if (sessionId === undefined) return [{ run, legs: run.legs }];
    // what one session had of a step: apart where another session worked in between, whose hours are not its own
    return run.legs
      .reduce<LegView[][]>((all, l, i) => {
        if (i > 0 && run.legs[i - 1]!.sessionId === l.sessionId) all.at(-1)!.push(l);
        else all.push([l]);
        return all;
      }, [])
      .filter((legs) => legs[0]!.sessionId === sessionId)
      .map((legs) => ({ run, legs }));
  });
  return groups.map(({ run, legs }) => {
    const start = legs[0]!.startedAt;
    const ends = legs.map((l) => l.endedAt);
    const end = ends.includes(null) ? null : Math.max(...(ends as number[]));
    const models = new Set(legs.map((l) => shortModel(l.model)).filter((m): m is string => m !== null));
    return {
      tool: run.tool,
      model: [...models].join(", ") || NO_DATA,
      hours: end === null ? `desde ${when(start, now)}` : `${when(start, now)} – ${when(end, start)}`,
      mark: run.along ? "a la vez" : legs.some((l) => holds.includes(l)) ? "ahora" : null,
      partial: legs.some((l) => l.partial),
    };
  });
}

/**
 * «Codex → Claude», «Codex, con Claude a la vez»: the AIs, each step once. At most the last `max` steps, after a «…»
 * that also stands for the legs the core left out. One AI alone is just its name. «sin dato» without legs.
 */
export function trailText(t: Task, max = Infinity): string {
  const all = runs(t);
  const names = all.filter((r) => !r.along).map((r) => r.tool);
  if (names.length === 0) return NO_DATA;
  // «a la vez» names another AI than the one that had the task then: two chats of one AI are not that
  const along = new Set<string>();
  let had = names[0]!;
  for (const run of all) {
    if (!run.along) had = run.tool;
    else if (run.tool !== had) along.add(run.tool);
  }
  const shown = names.slice(-Math.max(1, max));
  if (shown.length < names.length || (changedTool(t) && t.place.moreLegs > 0)) shown.unshift("…");
  return `${shown.join(" → ")}${along.size > 0 ? `, con ${[...along].join(" y ")} a la vez` : ""}`;
}

/** The line of the corner block; null while the task stayed in one AI. */
export const trailLine = (t: Task, max?: number): string | null => (changedTool(t) ? `Recorrido: ${trailText(t, max)}` : null);

/** What fits in the two lines of the corner block in the narrowest window. */
const CORNER_CHARS = 42;
/** The same line for the corner block: the last steps that fit, because the one that has the task is the last one. */
export function cornerTrail(t: Task): string | null {
  const lines = [3, 2, 1].map((max) => trailLine(t, max));
  return lines.find((line) => line === null || line.length <= CORNER_CHARS) ?? lines.at(-1)!;
}

/** Whether the session is at it: its tool says that it works, or it waits for the user. */
const atIt = (s: SessionView): boolean => isWorking(s) || (s.wait != null && s.wait.reason !== "finished" && s.status !== "closed");

/** Follows who has the task on screen, to say each relay once. */
export class RelayWatch {
  private held: { taskId: string; session: SessionView } | null = null;

  /** What was there when the task came on screen is not news. */
  see(t: Task | null): void {
    this.held = t && { taskId: t.id, session: t.holder };
  }

  /** The relay that just happened on the task on screen, with who had it; null without one. */
  next(t: Task | null): { from: SessionView; text: string } | null {
    if (!t || this.held?.taskId !== t.id) {
      this.see(t);
      return null;
    }
    const from = this.held.session;
    const text = relayText(from, t);
    if (text === null) return null;
    this.see(t);
    return { from, text };
  }
}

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
