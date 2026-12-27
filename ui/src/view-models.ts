// Fase 1: the models of the voxel world, the selector, the corner block and the chat. Plain models and the pure
// functions that build them from the session and the quota. Formatting (elapsed, HH:MM, «N k», Spanish status
// words) lives here and nowhere else; the scene, the HUD and the chat only draw these models. No state, no DOM,
// no parsing. (The card models of the old dashboard went away with the cards.)
import type { ControlUi } from "./control";
import { sessionName } from "./session-name";
import { informs, toolLabel } from "./session-presentation";
import type { TrailRow } from "./task-place";
import type { RelayEvent } from "./world-api";
import {
  WORKING,
  type Activity,
  type AgentView,
  type CodexLimits,
  type CodexWindow,
  type ContextLevel,
  type ContextView,
  type GroupUsage,
  type QuotaSnapshot,
  type ResourceUsage,
  type RoleInfo,
  type RoleTotal,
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

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** The hour, after the day and the month when it is not of the same day as `near` («22/12 19:32»). */
export function when(ms: number, near: number): string {
  const hour = hhmm(ms);
  if (hour === "-" || sameDay(ms, near)) return hour;
  const at = new Date(ms);
  return `${[at.getDate(), at.getMonth() + 1].map((n) => String(n).padStart(2, "0")).join("/")} ${hour}`;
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

/** What an agent says when its tool does not tell what it does. */
export const NO_STATUS = "Sin dato de estado";

/** What an agent says while its last error is the news. */
export const FAILED_TEXT = "Con error";

/** What an agent with a held permission says instead of «En ejecución»: the core does not know that it is stopped. */
export const ASKING_TEXT = "Pide permiso";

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
      return a === "sleeping" ? "Inactivo" : a === "error" ? FAILED_TEXT : "En espera";
  }
}

// ---------------------------------------------------------------------------------------------
// Fase 1 (C0): the contract of the voxel world. The scene, the HUD and the chat only draw these models.
// Every text here is a template filled with real numbers; nothing is copied from a transcript.
// ---------------------------------------------------------------------------------------------

/** ADR 0041: one agent of an island. */
export interface PersonModel {
  /** The agent's id, with the session prefix of task-place.ts; never shown. */
  id: string;
  mark: Mark;
  statusText: string;
  /** What the agent is called (`calledName`), ready to be drawn. */
  name: string;
  /** What tells it from the others of its role: the title its session gave it. Null without one, or when `name` says it. */
  title: string | null;
  /** Null: «sin dato de modelo». */
  model: string | null;
  startedAt: number;
  /** The hook holds a permission of this agent (`withHolds` in task-place.ts); its `mark` stays the one of the core. */
  asks?: true;
}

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
  /** N1: team from the core (`role.team`); null on Main. */
  team: string | null;
  /** One per agent, by (startedAt, id). Main's island has one and a team hub none. */
  people: PersonModel[];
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
  /** ADR 0038: the tasks of the project on screen; absent with one, or without a project. */
  tasks?: TaskListModel;
  /** ADR 0055: the sessions of every project that wait for the user; absent when none does. */
  waiting?: WaitListModel;
}

/** One session that waits, as a row of «Esperan»: `selected` is the one whose request is on screen. */
export type WaitRowModel = Omit<TaskRowModel, "taskId" | "blink"> & { sessionId: string };

export interface WaitListModel {
  /** Oldest first. */
  rows: WaitRowModel[];
  /** One of them is not the one on screen. */
  blink: boolean;
  /** «Codex no avisa si espera.»: the foot of the list. */
  silent: string | null;
}

/** One task of the project on screen, as a row of «Tareas». */
export interface TaskRowModel {
  taskId: string;
  /** `EdgeState` (session-edges.ts) as text, for the color of the mark. */
  state: string;
  /** «●», «!», «?», «○» or nothing. */
  mark: string;
  name: string;
  /** What tells it apart from another row with the same name; `""` when none has it. */
  suffix: string;
  /** «Codex → Claude · opus-5-5 · 4 agentes». */
  meta: string;
  /** The whole name, for the tooltip. */
  hint: string;
  aria: string;
  selected: boolean;
  blink: boolean;
}

export interface TaskListModel {
  /** Whose tasks they are: «+N» opens the list of that project only. */
  projectId: string;
  /** All the tasks of the project, also the ones behind «+N». */
  count: number;
  rows: TaskRowModel[];
  /** The ones that do not fit: `all` are every row, in order, for when «+N» is pressed. */
  more: { count: number; blink: boolean; all: TaskRowModel[] } | null;
  /** What another task of the project asks for: «Tareas» blinks and says it, with the list open or closed. */
  asks: "permission" | "question" | null;
}

/** «Sesión 1 h 12 m» · «Engineer 17 m» · «412k tokens» · «Claude 5 h: ~38 % estimado · se libera ~18:40» (null if the quota is unknown). */
export interface CornerModel {
  sessionText: string;
  activeText: string | null;
  /** ADR 0038: «Recorrido: Codex → Claude»; null while the task stayed in one AI. */
  trailText: string | null;
  /** Null when the session's tool does not inform tokens: the line is left out. */
  tokensText: string | null;
  windowText: string | null;
  /** N4: «Codex 5 h: 41 % observado» and «Codex 7 d: …»; `[]` without any Codex data. */
  codexLines: string[];
  /** N5: «Agent Office 1,2 % · 690 MB», then Claude and Codex when they have processes. */
  resourceLines: string[];
  /** N3: «Contexto 61 % · 245k de 400k» with its level and bar fill; null without data. */
  context: CornerContext | null;
}

export interface CornerContext {
  text: string;
  level: ContextLevel | null;
  /** Bar fill, 0 to 100. */
  fill: number;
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
  /** A reply to something the user just did (e.g. a refused «Dar por terminada»): `say` shows it now, ahead of the queue, cutting the box on screen. Absent on story lines. */
  urgent?: boolean;
  /** It tells of a permission or of a question: the queue of the chat never drops it. */
  asks?: true;
}

export interface WaitDialog {
  sessionId: string;
  speakerAgentId: string;
  roleKey: string;
  speaker: string;
  kind: "question" | "permission";
  text: string;
  /** Several sessions share the task: `speaker` starts by which one asks, and stays on one line so the buttons do not move. */
  several?: boolean;
  /** ADR 0046: the first line of the dialog, before who asks; main.ts sets it. */
  notice?: string;
}

/** `17 m`, `1 h 12 m`, `2 d 3 h`; `recién` under a minute. Compact form for the corner, the island signs and the hotbar. */
export function clock(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes === 0) return "recién";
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

function windowShort(n: number): string {
  return n % 1_000_000 === 0 ? `${n / 1_000_000}M` : tokensShort(n);
}

/** N3: the corner line for Main's context. No percent (unknown model): just the used tokens, no bar. */
export function contextLine(c: ContextView | null | undefined): CornerContext | null {
  if (!c || c.usedTokens <= 0) return null;
  if (c.percent == null || c.limitTokens == null) {
    return { text: `Contexto ${tokensShort(c.usedTokens)}`, level: null, fill: 0 };
  }
  const p = Math.min(100, Math.max(0, c.percent));
  return { text: `Contexto ${p} % · ${tokensShort(c.usedTokens)} de ${windowShort(c.limitTokens)}`, level: c.level, fill: p };
}

export const contextTitle = "Contra el punto de autocompactación por defecto";

/** The general name of an agent: its role's. Main is named after the session's tool. */
function agentName(a: AgentView | undefined, tool: string): string {
  if (!a) return "Agente";
  return a.id === "main" ? tool : a.role.label;
}

// ADR 0040: agents of any origin. Signs and the corner block are small plates over the world, so what comes from
// outside is cut to a fixed length there; the card has room and shows it whole.
/** The plugins whose agents are ours (`OWN_PLUGINS` in the core's roles): any other prefix is somebody else's. */
const OWN_PLUGINS = ["gaisser-agents", "dev-team"];
const NAME_MAX = 40;
const CORNER_NAME_MAX = 28; // the narrowest plate: at 900x600 a taller block would reach the open card
const PLUGIN_MAX = 16; // what a long plugin keeps when the name needs the rest
const MODEL_MAX = 24;

/** Cut in the middle: the start (the name) and the end (the plugin, the version) are what tell two apart. */
function clip(text: string, max: number): string {
  const chars = [...text]; // by character: a cut never splits one in two
  if (chars.length <= max) return text;
  const tail = Math.floor((max - 1) / 2);
  return `${chars.slice(0, max - 1 - tail).join("")}…${chars.slice(-tail).join("")}`;
}

/** A label cut to `max`: a foreign «Name (plugin)» keeps both parts and the brackets that say whose it is. */
function clipLabel(label: string, max: number): string {
  if ([...label].length <= max) return label;
  const parts = /^(.+) \((.+)\)$/.exec(label);
  if (!parts) return clip(label, max);
  const [, name, plugin] = parts as unknown as [string, string, string];
  const room = max - 3; // the space and the brackets
  const kept = Math.min(plugin.length, Math.max(Math.min(PLUGIN_MAX, Math.floor(room / 2)), room - name.length));
  return `${clip(name, room - kept)} (${clip(plugin, kept)})`;
}

/** The agent's own name: a foreign key is `<plugin>:<name>` (or `<plugin>:<folder>:<name>`). */
function bareKey(role: RoleInfo): string {
  return role.plugin && role.key.startsWith(`${role.plugin}:`) ? role.key.slice(role.key.lastIndexOf(":") + 1) : role.key;
}

// The title the session gave an agent (`description`). An AI writes it and it can name a project: it goes on signs,
// the chat and the card, as one clean line, and nowhere else (not to the arrows, notices, «Pausa», the corner or logs).
/** Role keys that name nobody: an agent of one of them is called by its title. */
const UNNAMED_KEYS = ["subagent", "general-purpose", "claude", "default", "worker"];
/**
 * A whole path (`C:\x`, `\\server\x`, `$HOME/x`, `~/x`, `/home/x`, `/c/x`): it can name a person or a project, so a title with one is
 * not shown. A Unix one counts by its first folder: `/api/users`, `src/ui` and `/compact` are part of ordinary titles.
 */
const FULL_PATH = new RegExp(
  [
    String.raw`(?<![\p{L}\p{N}])[a-z]:[\\/]+[^\s\\/]`,
    String.raw`\\\\[^\s\\]+\\[^\s\\]`,
    String.raw`(?:\$\{?\w+\}?|%\w+%)[\\/][^\s\\/]`,
    String.raw`(?<![\p{L}\p{N}:/])//[^\s/]+/[^\s/]`,
    String.raw`(?<![\p{L}\p{N}])~[\\/]`,
    String.raw`(?<![\p{L}\p{N}.@])[\\/](?:home|users|root|mnt|media|volumes|srv|opt|var|tmp|private|[a-z])[\\/]+[^\s\\/]`,
  ].join("|"),
  "iu",
);
/**
 * Characters that draw nothing or reorder what is around them: controls, bidi, line separators, fillers, variation
 * selectors. The one list of the app: perm-card.ts uses it too.
 */
export const UNSEEN = /[\p{C}\u2028\u2029\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e0fff}]/gu;
/** `s` with those characters spelled out, and how many there were. A tab and a line feed stay, unless it is a `name`. */
export function visible(s: string, name = false): { text: string; hidden: number } {
  let hidden = 0;
  const text = s.replace(UNSEEN, (c) => {
    if (!name && (c === "\t" || c === "\n")) return c;
    hidden++;
    return `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
  });
  return { text, hidden };
}
/** A name that the app did not give, between quotes that it cannot close: a whole sentence in it does not pass for one of the app. */
export const quoted = (name: string): string => `«${visible(name, true).text.replace(/[«»]/g, (c) => (c === "«" ? "⟨U+00AB⟩" : "⟨U+00BB⟩"))}»`;
const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The title ready to be drawn; null on Main, without one, with a path in it, or when it only says the agent's name again. */
function titleOf(a: AgentView): string | null {
  if (a.id === "main" || !a.description) return null;
  const line = a.description
    .replace(/\s+/g, " ")
    .replace(UNSEEN, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1") // piled-up accents would spill over the lines around
    .replace(/ {2,}/g, " ")
    .trim();
  const said = bare(line);
  const names = [a.role.label, a.role.label.replace(/ \([^)]*\)$/, ""), bareKey(a.role)];
  return said && !FULL_PATH.test(line) && !names.some((n) => bare(n) === said) ? clip(line, NAME_MAX) : null;
}

/** What one agent is called: the title when its role names nobody, else the role's name. `others`: see `isTaken`. */
function calledName(a: AgentView | undefined, tool: string, others: readonly string[] = []): string {
  const title = a && UNNAMED_KEYS.includes(a.role.key) ? titleOf(a) : null;
  return title !== null && !isTaken(title, [tool, ...others]) ? title : agentName(a, tool);
}

/**
 * Whether a title is how the screen calls Main, a role of ours or one of `tools` (the one of the session and the ones
 * of the other sessions at hand): as a name it would pass for one of them.
 */
function isTaken(title: string, tools: readonly string[]): boolean {
  const said = bare(title);
  return [...tools, ...Object.keys(VOICE_KEYS), ...Object.values(CORE_LABELS)].some((name) => bare(name) === said);
}

/** The model as a sign says it: no date and no `claude-` (`claude-sonnet-5-5-20261201` -> `sonnet-5-5`). */
export function shortModel(id: string | null | undefined): string | null {
  return modelLabel(id)?.replace(/^claude-/, "") ?? null;
}

/** Whether the card can say «Pidió X, usó Y» of an agent: they differ, both are known and they do not read the same. */
function differs(a: AgentView): boolean {
  const asked = shortModel(a.askedModel);
  const used = shortModel(a.model);
  return a.modelDiffers === true && asked !== null && used !== null && asked !== used;
}

/** What a role's sign adds: its model, «2 modelos», and a mark when one of them is not the one that was asked. */
function signModel(group: AgentView[]): string | null {
  const used = new Set(group.map((a) => shortModel(a.model)).filter((m): m is string => m !== null));
  const [first] = used;
  if (first === undefined) return null;
  const text = used.size > 1 ? `${used.size} modelos` : clip(first, MODEL_MAX);
  return group.some(differs) ? `${text} ≠ pedido` : text;
}

/** Mark and status of an island; a tool that does not inform its state is never shown working, nor done. */
function stateOf(s: SessionView, mark: Mark, activity: Activity): Pick<IslandModel, "mark" | "statusText"> {
  if (!informs(s, "status")) return { mark: "wait", statusText: NO_STATUS };
  return { mark, statusText: agentStatus(activity) };
}

/** The sign joins it after the time, so a tool without tokens says so instead of showing a zero. */
function tokensOf(s: SessionView, tenths: number): string {
  return informs(s, "tokens") ? `${tokensShort(tenths / 10)} tokens` : NO_TOKENS;
}

function agentOf(s: SessionView, id: string | null | undefined): AgentView | undefined {
  return id ? s.agents.find((a) => a.id === id) : undefined;
}

function personOf(s: SessionView, a: AgentView, others: readonly string[]): PersonModel {
  const model = shortModel(a.model);
  const called = calledName(a, toolLabel(s), others);
  const title = titleOf(a);
  return {
    id: a.id,
    ...stateOf(s, markOf(a.activity), a.activity),
    name: clipLabel(called, NAME_MAX),
    title: title !== null && title !== called && !isTaken(title, [toolLabel(s), ...others]) ? title : null,
    model: model && clip(model, MODEL_MAX),
    startedAt: a.startedAt,
  };
}

/** What a sign says instead of the time and the tokens of an agent that the core never read. */
const UNREAD_TIME = "sin leer";
const UNREAD_TOKENS = "sin datos";

/** What it says instead of the tokens of a tool, or of an agent, that does not tell them. */
const NO_TOKENS = "sin dato de tokens";

/**
 * Whether the core can leave agents of this tool unread: only of one that also informs its story, which it takes from
 * the file of each agent. The others (Codex) come read, and what is missing of them is only their count.
 */
const mayBeUnread = (s: SessionView): boolean => informs(s, "story");

/**
 * An agent without a token count: the core marks it partial. Of a tool that takes it from the file of each agent, only
 * a finished one: until then nothing counted is what it has.
 */
const uncounted = (s: SessionView, a: AgentView): boolean =>
  informs(s, "tokens") && a.tokens.partial && !a.countedTenths && (a.activity === "done" || !mayBeUnread(s));

/**
 * An agent the core never read: finished, partial and with nothing counted. Its model may be known all the same, from
 * the end of its file. The core leaves unread only finished ones. One read in part has tokens and keeps them.
 */
const unread = (s: SessionView, a: AgentView): boolean => mayBeUnread(s) && uncounted(s, a);

/** An agent read in part: it has more tokens than the counted ones, also while it works. */
const countsShort = (s: SessionView, a: AgentView): boolean => informs(s, "tokens") && a.tokens.partial && !!a.countedTenths;

/** One read in part and not at work: the span from its start to its end can hold pauses, so it is no time of work. */
const readInPart = (s: SessionView, a: AgentView): boolean => countsShort(s, a) && !WORKING.has(a.activity);

/** What stands for the time of work of one read in part: when it started. */
const startedText = (at: number, now: number): string => `empezó ${when(at, now)}`;

/** ADR 0042: when the round it is in began, or the last one: what it waited between rounds is no time of work. */
const roundStart = (a: AgentView): number => a.roundStartedAt ?? a.startedAt;

/** When its time stops: at its end, also if it was cut or it failed, else now. An hour that has not come is wrong. */
const workEnd = (a: AgentView, now: number): number => (a.activity === "done" ? a.lastActivityAt : Math.min(a.cutAt ?? now, now));

/** How long it has been at it, or was. */
const workedMs = (a: AgentView, now: number): number => Math.max(0, workEnd(a, now) - roundStart(a));

const atLeast = (text: string): string => `al menos ${text}`;

function islandOf(s: SessionView, a: AgentView, now: number): IslandModel {
  const lost = unread(s, a);
  const part = readInPart(s, a);
  const tokens = tokensOf(s, a.countedTenths ?? 0);
  // the core looks for the real start of a subagent; the one of Main is the first line that was read
  const partTime = a.id === "main" ? "leído en parte" : startedText(a.startedAt, now);
  return {
    agentId: a.id,
    parentId: a.id === "main" ? null : (a.parentId ?? "main"),
    roleKey: a.role.key,
    name: agentName(a, toolLabel(s)),
    ...stateOf(s, markOf(a.activity), a.activity),
    timeText: lost ? UNREAD_TIME : part ? partTime : clock(workedMs(a, now)),
    tokensText: lost ? UNREAD_TOKENS : uncounted(s, a) ? NO_TOKENS : countsShort(s, a) ? atLeast(tokens) : tokens,
    startedAt: a.startedAt,
    team: a.id === "main" ? null : (a.role.team ?? "general"),
    people: [personOf(s, a, [])],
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
  if (!informs(s, "status")) return undefined;
  const working = s.agents.filter((a) => WORKING.has(a.activity));
  const subs = working.filter((a) => a.id !== "main").sort((a, b) => b.activitySince - a.activitySince);
  return subs[0] ?? working.find((a) => a.id === "main");
}

/** The island an agent lives on: Main on «main»; a known subagent on `role:<key>`; anything else on its own id. */
export function islandIdOf(s: SessionView | null, agentId: string): string {
  if (agentId === "main") return "main";
  const a = s ? agentOf(s, agentId) : undefined;
  return a ? `role:${a.role.key}` : agentId;
}

/**
 * A relay between agents as a relay between islands; null when both ends are the same island. A message and a deduced
 * relay also go from person to person, so they are told inside of one island too.
 */
export function islandRelay(s: SessionView, ev: RelayEvent): RelayEvent | null {
  const fromAgentId = islandIdOf(s, ev.fromAgentId);
  const toAgentId = islandIdOf(s, ev.toAgentId);
  if (ev.kind !== "message" && ev.kind !== "relay") return fromAgentId === toAgentId ? null : { ...ev, fromAgentId, toAgentId };
  if (ev.fromAgentId === ev.toAgentId) return null;
  const isPerson = (id: string): boolean => id === "main" || agentOf(s, id) !== undefined;
  return {
    ...ev, fromAgentId, toAgentId,
    ...(isPerson(ev.fromAgentId) && { fromPersonId: ev.fromAgentId }),
    ...(isPerson(ev.toAgentId) && { toPersonId: ev.toAgentId }),
  };
}

/** The instance that speaks for its role: the one working (newest), else the newest unfinished, else the newest. */
function representative(group: AgentView[]): AgentView {
  const byId = (a: AgentView, b: AgentView) => a.id.localeCompare(b.id);
  const working = group.filter((a) => WORKING.has(a.activity)).sort((a, b) => b.activitySince - a.activitySince || byId(a, b));
  if (working[0]) return working[0];
  const open = group.filter((a) => a.activity !== "done").sort((a, b) => b.startedAt - a.startedAt || byId(a, b));
  if (open[0]) return open[0];
  return [...group].sort((a, b) => b.startedAt - a.startedAt || byId(a, b))[0];
}

/** How many times a role was called: the total also counts the instances that left the snapshot. */
function callsOf(group: AgentView[], rt: RoleTotal | undefined): number {
  return rt ? Math.max(rt.calls, group.length) : group.length;
}

/** The name on a role's sign and card: one call is that agent; several share the role's general name. */
function roleName(s: SessionView, rep: AgentView, calls: number, others: readonly string[]): string {
  return calls > 1 ? agentName(rep, toolLabel(s)) : calledName(rep, toolLabel(s), others);
}

/** One island per role: the state of its representative, one person per agent, and the time, tokens and model of its calls. */
function roleIsland(s: SessionView, key: string, group: AgentView[], rt: RoleTotal | undefined, now: number, others: readonly string[]): IslandModel {
  const rep = representative(group);
  const visibleTenths = group.reduce((acc, a) => acc + (a.countedTenths ?? 0), 0);
  const tenths = rt ? Math.max(rt.countedTenths, visibleTenths) : visibleTenths;
  // the core's total has only the ones that finished: one that was cut is here
  const open = group.filter((a) => a.activity !== "done").reduce((acc, a) => acc + workedMs(a, now), 0);
  const lost = group.filter((a) => unread(s, a));
  const doneWorked = rt
    ? rt.doneWorkedMs
    : group.filter((a) => a.activity === "done" && !lost.includes(a)).reduce((acc, a) => acc + workedMs(a, now), 0);
  const mark: Mark = group.some((a) => WORKING.has(a.activity)) ? "work" : group.some((a) => a.activity !== "done") ? "wait" : "done";
  const model = signModel(group);
  const calls = callsOf(group, rt);
  const part = group.filter((a) => readInPart(s, a));
  // at work again, and its rounds before this one were read in part
  const again = group.some((a) => countsShort(s, a) && a.activity !== "done" && a.roundStartedAt != null);
  // some of its agents were not read whole, or may not have been (the ones that left the list): the sums fall short
  const short = lost.length > 0 || part.length > 0 || again || (informs(s, "tokens") && rt?.tokensPartial === true && rt.calls > group.length);
  // the spans of the ones read in part may hold pauses: they are no time of work. The core's total has only what it read
  const spans = part.filter((a) => !rt || a.activity !== "done").reduce((acc, a) => acc + workedMs(a, now), 0);
  const worked = Math.max(0, doneWorked + open - spans);
  let timeText = clock(worked);
  let tokensText = tokensOf(s, tenths);
  if (short) {
    if (worked >= 60_000) timeText = atLeast(timeText);
    else if (mark !== "work") {
      if (part.length > 0) timeText = startedText(Math.min(...part.map((a) => a.startedAt)), now);
      else if (worked === 0 && tenths === 0 && mayBeUnread(s)) timeText = UNREAD_TIME; // nothing of the role was read
    }
    tokensText = tenths > 0 ? atLeast(tokensText) : mayBeUnread(s) ? UNREAD_TOKENS : NO_TOKENS;
  } else if (group.some((a) => countsShort(s, a) || uncounted(s, a))) tokensText = tenths > 0 ? atLeast(tokensText) : NO_TOKENS;
  return {
    agentId: `role:${key}`,
    parentId: islandIdOf(s, rep.parentId ?? "main"),
    // the scene picks the island's shape from words in this key: the plugin's name must not be one of them
    roleKey: bareKey(rep.role),
    name: clipLabel(roleName(s, rep, calls, others), NAME_MAX),
    ...stateOf(s, mark, rep.activity),
    timeText,
    tokensText: model ? `${tokensText}\n${model}` : tokensText,
    startedAt: Math.min(...group.map((a) => a.startedAt)),
    team: rep.role.team ?? "general",
    people: group.map((a) => personOf(s, a, others)).sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id)),
  };
}

/** `others`: the names of the other tools at hand, which no agent may take. The same in the card, the chat and the dialog. */
export function worldModel(s: SessionView, now: number, others: readonly string[] = []): WorldModel {
  const mainAgent = agentOf(s, "main");
  const main: IslandModel = mainAgent
    ? islandOf(s, mainAgent, now)
    : {
        agentId: "main", parentId: null, roleKey: "main", name: toolLabel(s), ...stateOf(s, "wait", "sleeping"),
        timeText: clock(now - s.startedAt), tokensText: tokensOf(s, 0), startedAt: s.startedAt, team: null,
        people: [{ id: "main", ...stateOf(s, "wait", "sleeping"), name: toolLabel(s), title: null, model: null, startedAt: s.startedAt }],
      };
  const groups = new Map<string, AgentView[]>();
  for (const a of s.agents) {
    if (a.id === "main") continue;
    const g = groups.get(a.role.key);
    if (g) g.push(a);
    else groups.set(a.role.key, [a]);
  }
  const islands = [...groups.entries()]
    .map(([key, group]) => roleIsland(s, key, group, s.roleTotals?.find((r) => r.key === key), now, others))
    .sort((a, b) => a.startedAt - b.startedAt || a.agentId.localeCompare(b.agentId));
  const ids = new Set(islands.map((i) => i.agentId));
  for (const i of islands) if (i.parentId && i.parentId !== "main" && !ids.has(i.parentId)) i.parentId = "main";
  // a parent chain that comes back to its island is cut: the island hangs from Main
  const byId = new Map(islands.map((i) => [i.agentId, i]));
  for (const i of islands) {
    const seen = new Set<string>();
    let cur = i.parentId;
    while (cur && cur !== "main" && !seen.has(cur)) {
      if (cur === i.agentId) {
        i.parentId = "main";
        break;
      }
      seen.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
  }
  const active = activeAgent(s);
  const mainModel = shortModel(mainAgent?.model);
  return {
    sessionId: s.id,
    title: sessionName(s).title,
    // the central sign draws the session, not `main`: its tool and Main's model go here, on a line of their own
    elapsedText: `${[toolLabel(s), mainModel && clip(mainModel, MODEL_MAX)].filter(Boolean).join(" · ")}\n${clock(now - s.startedAt)}`,
    stage: stageText(s.tasks),
    main,
    islands,
    archived: s.roleTotals ? s.roleTotals.filter((r) => !ids.has(`role:${r.key}`)).length : s.archivedDone,
    activeAgentId: active ? islandIdOf(s, active.id) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// N2: the island card. The texts of the island sign, the model in use, the skill names and, for a role, its agents
// with their titles and who launched each one (ADR 0040); never a prompt, a goal, a target, the tool in use or the
// title of the session.
// ---------------------------------------------------------------------------------------------

/** One agent of a role island. */
export interface CardAgent {
  /** `PersonModel.id`, to mark the one that was picked; it never reaches the screen nor the page. */
  id: string;
  mark: Mark;
  /** The title its session gave it, what tells the line apart; null without one or when the header already says it. */
  task: string | null;
  /** «14:32 · En ejecución». */
  head: string;
  /**
   * The model it used; «Pidió opus, usó sonnet-5-5» when `warnModel`; «sin dato de modelo» without one. With who serves it
   * only when the others of the island do not have the same one: else the section of the model says it.
   */
  model: string;
  warnModel: boolean;
  /** Null when the note above the list already says it; else «Lo lanzó Engineer», or that it is not known. */
  launcher: string | null;
  warnLauncher: boolean;
}

/** ADR 0038: what the card of a session's island says of its part in the task. */
export interface CardPlace {
  /** The way of the task on the island in the middle, the legs of the session on the others; oldest first. */
  legs: TrailRow[];
  /** Older legs that the core left out. */
  moreLegs: number;
  /** «Lo lanzó Main» on a session launched through Orca, which is an agent and has no legs; null on the others. */
  launched: string | null;
}

export interface IslandCardModel {
  islandId: string;
  title: string;
  mark: Mark;
  /** The one of the sign; with several agents, how many there are and what they do. */
  statusText: string;
  timeText: string;
  tokensText: string;
  /** `nodef`: the tool does not inform agent definitions, so there is none to ask for (Main included). */
  kind: "main" | "plugin" | "builtin" | "nodef";
  toolLabel: string;
  /** False when the session brought no `tool`: the card's texts then name no tool. */
  toolDeclared: boolean;
  skillsInformed: boolean;
  /** False when the tool does not tell what its agents write to each other: the card says so, and no message is made up. */
  messagesInformed: boolean;
  /** False when the tool does not tell that it waits for a permission or an answer: it is seen at work, and the card says so. */
  waitsInformed: boolean;
  plugin: string | null;
  agentName: string | null;
  /** Set only for a retired agent of `gaisser-agents`: the card says so when no definition is installed. */
  retired: RetiredInto | null;
  /** What the role's agents used: the model, «2 modelos», or null when none informed it (the sign counts the same). */
  usedModel: string | null;
  /** «lo sirve ollama», when the tool informs it and it is the same for every agent with a model; else null. */
  served: string | null;
  skills: string[];
  skillsPartial: boolean;
  /** All the agents of a role island: the ones that ask, the ones at work, the ones that wait and the finished ones, each newest first; empty on Main. */
  agents: CardAgent[];
  /** Said once above them: the tool and, when most of the listed ones share it, who launched them. */
  agentsNote: string;
  /** The ones that the session called and are not in its list any more. */
  moreAgents: number;
  /** Absent on the island of a role, and on a session that shares its task with nobody. */
  place?: CardPlace;
}

/**
 * The model as it arrives, whoever made it, without its date suffix (`claude-opus-5-5-20261201` -> `claude-opus-5-5`).
 * Null for what the contract calls no model (`<synthetic>`, spaces, paths, more than 64 characters).
 */
export function modelLabel(id: string | null | undefined): string | null {
  if (!id || id.length > 64 || !/^[\w.:@+-]+(?:\/[\w.:@+-]+)?$/.test(id)) return null;
  return id.replace(/-\d{8}$/, "");
}

/** Who serves the model of an agent, if its tool informs it and the model is known. */
const serverOf = (s: SessionView, a: AgentView): string | null =>
  (informs(s, "modelVia") && modelLabel(a.model) !== null && a.modelVia) || null;

/** The only one that serves the models of these agents; null when they differ, or when it is not known of one of them. */
function commonServer(s: SessionView, group: AgentView[]): string | null {
  const servers = new Set(group.filter((a) => modelLabel(a.model) !== null).map((a) => serverOf(s, a)));
  return servers.size === 1 ? [...servers][0]! : null;
}

const servedText = (server: string | null, models = 1): string | null => server && `${models > 1 ? "los" : "lo"} sirve ${server}`;

/** The short name of a skill: the part after the last `:` (`gaisser-agents:software-team` -> `software-team`). */
export function skillLabel(full: string): string {
  return full.slice(full.lastIndexOf(":") + 1);
}

/** What took over the job of an agent that gaisser-agents 5.0.0 retired (`RETIRED` in the core's roles). */
export type RetiredInto = "skill" | "codeReviewer" | "gameTeam";

const RETIRED = new Map<string, RetiredInto>([
  ["software-performance-reviewer", "codeReviewer"],
  ["software-db-engineer", "skill"],
  ["software-devops", "skill"],
  ["software-diagrammer", "skill"],
  ["software-docs-writer", "skill"],
  ["product-spec", "skill"],
  ["content-brand", "skill"],
  ["content-writer", "skill"],
  ["game-designer", "gameTeam"],
  ["game-network-engineer", "gameTeam"],
  ["game-programmer", "gameTeam"],
  ["game-technical-artist", "gameTeam"],
]);

function skillNames(...lists: (readonly string[] | undefined)[]): string[] {
  const out = new Set<string>();
  for (const list of lists) for (const full of list ?? []) {
    const name = skillLabel(full);
    if (name) out.add(name);
  }
  return [...out].sort();
}

/** Whether the chain of parents comes back to the agent: bad data, so none of those links is trusted. */
function inLoop(s: SessionView, a: AgentView): boolean {
  const seen = new Set<string>();
  for (let id = a.parentId; id && !seen.has(id); id = agentOf(s, id)?.parentId ?? null) {
    if (id === a.id) return true;
    seen.add(id);
  }
  return false;
}

/** Who launched an agent, as far as the data says: `by` is null when it does not, and it is never turned into Main. */
function launcherOf(s: SessionView, a: AgentView, others: readonly string[]): { by: string | null; text: string } {
  if (a.parentKnown === false || !a.parentId || inLoop(s, a)) return { by: null, text: "No sé quién lo lanzó" };
  const parent = agentOf(s, a.parentId);
  const by = a.parentId === "main" ? "Main" : parent ? calledName(parent, toolLabel(s), others) : null;
  return { by, text: by === null ? "Lo lanzó un agente que ya no está" : `Lo lanzó ${by}` };
}

/** What an agent of the session is called on its card and in the chat; null when it is not there. */
export function agentCalled(s: SessionView, agentId: string, others: readonly string[] = []): string | null {
  const a = agentOf(s, agentId);
  return a ? calledName(a, toolLabel(s), others) : null;
}

/** The general name of an agent of the session, never its title, as the dialogs say it. */
export function agentRole(s: SessionView, agentId: string): string | null {
  const a = agentOf(s, agentId);
  return a ? signed(a, agentName(a, toolLabel(s))) : null;
}

/** The roles that the core names by itself (its catalog, the retired ones and the ones without a name, in roles.rs). */
const CATALOG: ReadonlySet<string> = new Set([
  "main", "main/externo", "subagent", "claude", "explorer", "Explore", "Plan", "general-purpose", "architect", "engineer", "coder", "tester",
  ...["architect", "engineer", "test-engineer", "debugger", "code-reviewer", "security-reviewer"].map((x) => `software-${x}`),
  "product-discovery", "product-reviewer", "product-ux", "content-designer", "content-qa", "content-scout", "game-qa", ...RETIRED.keys(),
]);

/**
 * `name`, which is what `a` is called, for the head of a dialog: between quotes unless it is one of the catalog. A
 * title, or the name of an agent of anybody, can be a sentence that passes for one of the app.
 */
const signed = (a: AgentView, name: string): string => (a.id === "main" || (CATALOG.has(a.role.key) && name === a.role.label) ? name : quoted(name));

/**
 * The lines of a role's agents and the note above them. Who launched most of the listed ones is said once, and only
 * of them: the others say their own, and the ones left out of the list are not spoken for.
 */
function cardAgents(s: SessionView, listed: AgentView[], more: number, header: string, now: number, others: readonly string[], asks: ReadonlySet<string>): { agentsNote: string; agents: CardAgent[] } {
  const launchers = listed.map((a) => launcherOf(s, a, others));
  const count = (by: string): number => launchers.filter((l) => l.by === by).length;
  const common = launchers.find((l) => l.by !== null && count(l.by) * 2 > listed.length)?.by ?? null;
  let agentsNote = toolLabel(s);
  if (common !== null) {
    const one = listed.length === 1;
    const who = more > 0 ? (one ? "A este lo lanzó" : "A estos los lanzó") : one ? "Lo lanzó" : "Los lanzó";
    agentsNote += ` · ${who} ${common}${count(common) < listed.length ? ", salvo donde se aclara" : ""}`;
  }
  const together = commonServer(s, listed) !== null;
  const agents = listed.map((a, i): CardAgent => {
    const { mark, statusText } = stateOf(s, markOf(a.activity), a.activity);
    const used = shortModel(a.model);
    const asked = shortModel(a.askedModel);
    const warnModel = differs(a);
    const unused = asked === null ? "sin dato de modelo" : `sin dato de modelo (pidió ${asked})`;
    const { by, text } = launchers[i]!;
    const title = titleOf(a);
    const served = together ? null : servedText(serverOf(s, a));
    return {
      id: a.id,
      mark,
      task: title === header ? null : title,
      // without having read it, its start may be the date of its file
      head: `${unread(s, a) ? UNREAD_TIME : when(a.startedAt, now)} · ${asks.has(a.id) ? ASKING_TEXT : statusText}`,
      model: `${warnModel ? `Pidió ${asked}, usó ${used}` : (used ?? unused)}${served ? ` · ${served}` : ""}`,
      warnModel,
      launcher: common !== null && by === common ? null : text,
      warnLauncher: by === null,
    };
  });
  return { agentsNote, agents };
}

const CARD_ORDER: readonly Mark[] = ["work", "wait", "done"];

/**
 * ADR 0041: how many agents and what they do, in words: «12 agentes: 2 trabajan, 10 terminaron». The ones that left the
 * list had finished. The ones that ask are counted apart. Null with one, whose state is said as on the sign.
 */
function countText(s: SessionView, group: AgentView[], calls: number, asks: ReadonlySet<string>): string | null {
  if (calls < 2) return null;
  const ask = group.filter((a) => asks.has(a.id)).length;
  if (!informs(s, "status") && ask === 0) return `${calls} agentes: sin dato de estado`;
  const [work, wait] = CARD_ORDER.map((m) => group.filter((a) => !asks.has(a.id) && markOf(a.activity) === m).length) as [number, number];
  // only «waiting» waits for something; an idle one does not, and its row says so (`agentStatus`)
  const [idle, failed] = (["sleeping", "error"] as const).map((x) => group.filter((a) => !asks.has(a.id) && a.activity === x).length) as [number, number];
  const waiting = wait - idle - failed;
  const done = calls - ask - work - wait;
  const parts = [
    ask > 0 && `${ask} ${ask === 1 ? "pide" : "piden"} permiso`,
    work > 0 && `${work} ${work === 1 ? "trabaja" : "trabajan"}`,
    waiting > 0 && `${waiting} en espera`,
    failed > 0 && `${failed} con error`,
    idle > 0 && `${idle} ${idle === 1 ? "inactivo" : "inactivos"}`,
    done > 0 && `${done} ${done === 1 ? "terminó" : "terminaron"}`,
  ];
  return `${calls} agentes: ${parts.filter(Boolean).join(", ")}`;
}

/**
 * What the card of an island shows, or null when the island is not in the session (Main always is). Hubs have no card.
 * `asks`: the agents with a held permission (`askers` in task-place.ts).
 */
export function islandCard(s: SessionView | null, islandId: string, now: number, others: readonly string[] = [], asks: ReadonlySet<string> = new Set()): IslandCardModel | null {
  if (!s) return null;
  const w = worldModel(s, now, others);
  const defs = informs(s, "agentDefs");
  const skillsInformed = informs(s, "skills");
  const tool = { toolLabel: toolLabel(s), toolDeclared: !!s.tool, skillsInformed, messagesInformed: informs(s, "story"), waitsInformed: informs(s, "waits") };
  if (islandId === "main") {
    const a = agentOf(s, "main");
    const m = w.main;
    return {
      islandId, title: m.name, mark: m.mark, statusText: asks.has("main") ? ASKING_TEXT : m.statusText, timeText: m.timeText, tokensText: m.tokensText,
      kind: defs ? "main" : "nodef", plugin: null, agentName: null, retired: null, usedModel: modelLabel(a?.model), served: a ? servedText(serverOf(s, a)) : null, skills: skillNames(a?.skills),
      skillsPartial: skillsInformed && (a?.tokens.partial ?? false), agents: [], agentsNote: "", moreAgents: 0, ...tool,
    };
  }
  const m = w.islands.find((i) => i.agentId === islandId);
  if (!m || !islandId.startsWith("role:")) return null;
  const key = islandId.slice("role:".length);
  const group = s.agents.filter((a) => a.id !== "main" && a.role.key === key);
  if (group.length === 0) return null;
  const rep = representative(group);
  const rt = s.roleTotals?.find((r) => r.key === key);
  const plugin = defs ? (rep.role.plugin ?? null) : null;
  // the plugin goes apart: the core takes no name with a `:`
  const name = bareKey(rep.role);
  const rank = (a: AgentView): number => asks.has(a.id) ? -1 : CARD_ORDER.indexOf(stateOf(s, markOf(a.activity), a.activity).mark);
  const listed = [...group].sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt || a.id.localeCompare(b.id));
  const calls = callsOf(group, rt);
  const header = roleName(s, rep, calls, others);
  // one of each model as the sign tells them apart, so the card never says other than its own header
  const models = [...new Map(group.flatMap((a) => (a.model && modelLabel(a.model) ? [[shortModel(a.model), modelLabel(a.model)!] as const] : []))).values()];
  return {
    islandId, title: header, mark: m.mark, statusText: countText(s, group, calls, asks) ?? (group.some((a) => asks.has(a.id)) ? ASKING_TEXT : m.statusText),
    timeText: m.timeText, tokensText: m.tokensText,
    kind: !defs ? "nodef" : plugin ? "plugin" : "builtin", plugin, agentName: name, usedModel: models.length > 1 ? `${models.length} modelos` : (models[0] ?? null),
    served: servedText(commonServer(s, group), models.length),
    retired: plugin === "gaisser-agents" ? (RETIRED.get(name) ?? null) : null,
    skills: skillNames(rt?.skills, ...group.map((a) => a.skills)), skillsPartial: skillsInformed && (rt?.tokensPartial ?? false),
    ...cardAgents(s, listed, calls - listed.length, header, now, others, asks), moreAgents: calls - listed.length, ...tool,
  };
}

// ---------------------------------------------------------------------------------------------
// Fase 1 (C6): the game voice of the chat. Fixed texts per role, filled with real numbers; nothing the agents
// said is ever copied. The variant is picked from the session id and `seq`, so the same story gives the same lines.
// ---------------------------------------------------------------------------------------------

/** Readable span without a preposition: «menos de un minuto», «17 minutos», «1 h 12 min», «1 d 1 h». Apart from `clock`. */
export function humanDur(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 60_000) return "menos de un minuto";
  const minutes = Math.floor(ms / 60_000);
  if (minutes === 1) return "1 minuto";
  if (minutes < 60) return `${minutes} minutos`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) {
    const d = Math.floor(hours / 24);
    return hours % 24 === 0 ? `${d} d` : `${d} d ${hours % 24} h`;
  }
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

/** The same hash as `roles.rs` (FNV-1a, 32 bit). */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic variant: no random, no clock. Two events in a row of one session never repeat a variant. */
export function pick<T>(variants: readonly T[], ev: { sessionId: string; seq: number }): T {
  return variants[(fnv1a(ev.sessionId) + ev.seq) % variants.length]!;
}

export type VoiceKey =
  | "main" | "architect" | "forge" | "lab" | "debugger" | "review"
  | "docs" | "explore" | "devops" | "db" | "diagrammer" | "general";

const VOICE_KEYS: Record<string, VoiceKey> = {
  main: "main",
  architect: "architect", plan: "architect", "product-spec": "architect",
  coder: "forge", engineer: "forge", "game-programmer": "forge", "game-network-engineer": "forge", "game-technical-artist": "forge",
  tester: "lab", "test-engineer": "lab", qa: "lab", "content-qa": "lab", "game-qa": "lab",
  debugger: "debugger",
  "code-reviewer": "review", "security-reviewer": "review", "performance-reviewer": "review", "product-reviewer": "review",
  "docs-writer": "docs", "content-writer": "docs", "content-brand": "docs",
  explore: "explore", "product-discovery": "explore", "content-scout": "explore",
  devops: "devops",
  "db-engineer": "db",
  diagrammer: "diagrammer",
};

/** The core's labels that a key does not spell by itself (the catalog and `unlisted` in its roles). */
const CORE_LABELS: Readonly<Record<string, string>> = {
  "main/externo": "Main (rol externo)", // a subagent called «main»: it never takes Main's key
  claude: "Claude (agente)",
  "general-purpose": "General",
  Explore: "Explorer",
  Plan: "Planner",
  coder: "Engineer",
  tester: "Test engineer",
  "software-test-engineer": "Test engineer",
  "software-code-reviewer": "Code reviewer",
  "software-security-reviewer": "Security reviewer",
  "software-performance-reviewer": "Performance",
  "software-db-engineer": "DB engineer",
  "software-devops": "DevOps",
  "software-docs-writer": "Docs",
};

/**
 * A readable name from a raw role key, for a destination not yet resolved to an agent: `software-test-engineer` →
 * `Test engineer`, as the core calls it. Another plugin's one says whose it is: `otro:tester` → `Tester (otro)`.
 */
export function roleKeyLabel(roleKey: string): string {
  if (Object.hasOwn(CORE_LABELS, roleKey)) return CORE_LABELS[roleKey]!;
  const parts = roleKey.split(":");
  const plugin = parts.length > 1 && !OWN_PLUGINS.includes(parts[0]!) ? parts[0] : null;
  const last = parts[parts.length - 1]!;
  if (!plugin && Object.hasOwn(CORE_LABELS, last)) return CORE_LABELS[last]!;
  const k = plugin ? last : last.replace(/^software-/, "");
  const label = k.split(/[-_\s]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") || "Agente";
  return plugin ? `${label} (${plugin})` : label;
}

/** The voice of a role key: lowercase, without the `software-` prefix; anything unknown is `general`. */
export function voiceOf(roleKey: string): VoiceKey {
  const k = roleKey.toLowerCase().replace(/^software-/, "");
  return Object.hasOwn(VOICE_KEYS, k) ? VOICE_KEYS[k]! : "general";
}

/** `ask` is what the one who receives is asked; `inst` the plural, with article, of what lights up for the speaker. */
const VOICES: Record<VoiceKey, { ask: string; inst: string }> = {
  main: { ask: "te toca", inst: "los lentes del observatorio" },
  architect: { ask: "traeme los planos", inst: "las lámparas de dibujo" },
  forge: { ask: "la forja es tuya", inst: "las brasas de la forja" },
  lab: { ask: "encendé los faroles", inst: "los faroles del laboratorio" },
  debugger: { ask: "rastreá el bicho", inst: "las lupas" },
  review: { ask: "la mesa de revisión te espera", inst: "las velas del escritorio" },
  docs: { ask: "ponelo por escrito", inst: "las velas de la biblioteca" },
  explore: { ask: "salí a explorar", inst: "las antorchas de la expedición" },
  devops: { ask: "preparame el puerto", inst: "las luces del puerto" },
  db: { ask: "abrí el archivo", inst: "las luces del archivo" },
  diagrammer: { ask: "trazame el diagrama", inst: "las lámparas del mapa" },
  general: { ask: "te toca", inst: "las antorchas" },
};

/** `[head, tail]`: the tail carries `{d}` and is left out when the time is unknown. Heads never claim the work went well. */
const HANDBACK: Record<VoiceKey, readonly (readonly [string, string])[]> = {
  main: [],
  architect: [
    ["Planos sellados.", "Los tracé en {d}."],
    ["El plano quedó firmado.", "Me llevó {d}."],
    ["Dejo el mapa trazado sobre la mesa.", "Fueron {d} de dibujo."],
  ],
  forge: [
    ["Pieza forjada y enfriada.", "La batí en {d}."],
    ["Salió del yunque.", "Fueron {d} de forja."],
    ["El horno quedó apagado y la pieza lista.", "Tardé {d}."],
  ],
  lab: [
    ["Ronda de pruebas cerrada.", "Recorrí los faroles en {d}."],
    ["Faroles encendidos, informe listo.", "Tomó {d}."],
    ["Muestra analizada y archivada.", "Fueron {d} de laboratorio."],
  ],
  debugger: [
    ["Vuelvo de la cacería con mi informe.", "Fueron {d} de rastreo."],
    ["Dejo el rastro anotado en la bitácora.", "Seguí la pista durante {d}."],
    ["Informe del bicho entregado.", "Cacería de {d}."],
  ],
  review: [
    ["Revisión sellada.", "La mesa me llevó {d}."],
    ["Dejé mis notas en el tablero.", "Revisé durante {d}."],
    ["Mi ronda de revisión terminó.", "Fueron {d} de mesa."],
  ],
  docs: [
    ["Capítulo cerrado en el libro.", "Escribí durante {d}."],
    ["Tinta seca y página entregada.", "Fueron {d} de pluma."],
    ["Dejé todo anotado en la biblioteca.", "Me llevó {d}."],
  ],
  explore: [
    ["Vuelvo de la expedición con el mapa.", "La expedición duró {d}."],
    ["Regreso con el cuaderno de campo.", "Exploré durante {d}."],
    ["Terreno recorrido y brújula guardada.", "Fueron {d} de camino."],
  ],
  devops: [
    ["Muelle despejado y carga entregada.", "Fueron {d} de puerto."],
    ["Terminé mi guardia en el puerto.", "Duró {d}."],
    ["Dejo el reporte en la baliza.", "Tardé {d}."],
  ],
  db: [
    ["Cofre del archivo cerrado.", "Fueron {d} entre estantes."],
    ["Dejo mi informe en el archivo.", "Tardé {d}."],
    ["Terminé de recorrer los estantes.", "Duró {d}."],
  ],
  diagrammer: [
    ["Diagrama trazado, bloque por bloque.", "Tardé {d}."],
    ["Dejo el mapa colgado en la pared.", "Fueron {d} de trazo."],
    ["Líneas tendidas y mapa entregado.", "Me llevó {d}."],
  ],
  general: [
    ["Listo, entregado.", "Me llevó {d}."],
    ["Dejo el paquete en el puente.", "Fueron {d} de viaje."],
    ["Misión entregada, vuelvo a la isla.", "Tardé {d}."],
  ],
};

const MILESTONE: Record<VoiceKey, readonly string[]> = {
  main: ["La torre registra {t} tokens y {d} de guardia.", "Desde el observatorio: {t} tokens, {d} de sesión."],
  architect: ["Ya gasté {t} tokens en estos planos; {d} sobre la mesa.", "{t} tokens de tinta y {d} de trazo."],
  forge: ["Ya fundí {t} tokens en esta pieza; {d} de forja.", "El horno marca {t} tokens y {d} de fuego."],
  lab: ["{t} tokens de reactivo y {d} de ensayo.", "El laboratorio lleva {t} tokens y {d} de pruebas."],
  debugger: ["{t} tokens de rastreo y {d} siguiendo la pista.", "Sigo la cacería: {t} tokens, {d}."],
  review: ["Revisión en marcha: {t} tokens y {d} de ronda.", "Llevo {t} tokens leyendo con atención; {d} de mesa."],
  docs: ["El libro lleva {t} tokens y {d} de escritura.", "Pluma en mano: {t} tokens, {d}."],
  explore: ["{t} tokens de camino y {d} de expedición.", "Sigo explorando: {t} tokens, {d} a pie."],
  devops: ["{t} tokens de carga y {d} de guardia.", "El puerto lleva {t} tokens y {d} de turno."],
  db: ["{t} tokens entre estantes y {d} de archivo.", "El archivo lleva {t} tokens y {d} de consulta."],
  diagrammer: ["El diagrama lleva {t} tokens y {d} de dibujo.", "Tendiendo líneas: {t} tokens, {d}."],
  general: ["Llevo {t} tokens y {d} en esta isla.", "{t} tokens gastados; {d} de camino."],
};

const DELEGATED = [
  "{To}, te paso el mapa: {ask}.",
  "{To}, cruzá el puente: {ask}.",
  "Va un paquete para {To}: {ask}.",
] as const;
const TURN_ENDED = [
  "Cierro la torre por ahora: {d} de sesión.",
  "Fin del turno. El observatorio acumula {d} de sesión.",
  "Apago los lentes por ahora: {d} de guardia.",
] as const;
const QUESTION = [
  "Antes de seguir necesito tu palabra.",
  "Subí a la torre: te dejé una pregunta.",
  "Hay una decisión que es tuya.",
] as const;
const LIMIT_AT = [
  "Se apagaron {inst}: límite de 5 h. Vuelven a las {hh}.",
  "Sin luz: llegué al límite de 5 h. Reanudo a las {hh}.",
  "Límite de 5 h alcanzado. Descanso hasta las {hh}.",
] as const;
const LIMIT_NO_AT = [
  "Se apagaron {inst}: límite de 5 h. Espero que se libere.",
  "Sin luz: llegué al límite de 5 h.",
  "Límite de 5 h alcanzado. Descanso hasta que se libere.",
] as const;
const ERROR_BODY = [
  "Parpadearon {inst}: error de API.",
  "Se cortó el puente un instante: error de API.",
  "Tropecé con un bloque suelto: error de API.",
] as const;
const COMPACT = [
  "Ordené la mochila: compacté el contexto.",
  "Guardé lo que pesa en el cofre: contexto compactado.",
  "Limpié el inventario: contexto compactado.",
] as const;
const PERM_TOOL = [
  "Necesito tu sello para usar {tool}.",
  "{tool} está tras la puerta: ¿me das la llave?",
  "Pido paso para usar {tool}.",
] as const;
const PERM_NONE = ["Necesito tu sello para continuar.", "¿Me das la llave para seguir?", "Pido paso para continuar."] as const;

/** Fills `{name}` slots; an unknown slot stays as it is (the test looks for leftovers). */
function fill(tpl: string, v: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
}

/** The permission request, in the voice of the game. `key` is stable per wait (`${sessionId}:${since}`). */
export function permissionText(key: string, tool: string | null): string {
  const list = tool ? PERM_TOOL : PERM_NONE;
  const tpl = pick(list, { sessionId: key, seq: 0 });
  return tool ? fill(tpl, { tool }) : tpl;
}

const QUESTION_FALLBACK = "Antes de seguir necesito tu palabra.";

/** The template of each story event (see the table in docs/plan.md). `live` is true: the caller clears it for replayed history. */
export function chatLine(ev: StoryEvent, s: SessionView, others: readonly string[] = []): ChatLine {
  const name = (id: string | null | undefined, fallback = "Agente"): string => {
    const a = agentOf(s, id);
    return a ? calledName(a, toolLabel(s), others) : id === "main" ? toolLabel(s) : fallback; // a session may come without its Main
  };
  const voiceFor = (id: string): VoiceKey => voiceOf(agentOf(s, id)?.role.key ?? (id === "main" ? "main" : "subagent"));
  let speakerAgentId: string;
  let body: string;
  /** The line already names who did it: the speaker is not put before it. */
  let whole = false;
  switch (ev.kind) {
    case "delegated": {
      speakerAgentId = ev.fromAgentId;
      // The core may emit the spawn before the subagent's file exists (toAgentId null): match it by role,
      // taking the first agent of that role that started from the spawn on.
      const spawned = s.agents
        .filter((a) => a.id !== "main" && a.role.key === ev.toRole && a.startedAt >= ev.atMs - 5_000)
        .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
      const named = ev.toAgentId ? agentOf(s, ev.toAgentId) : undefined;
      const dest = named ?? spawned[0];
      const ask = VOICES[voiceOf(dest?.role.key ?? ev.toRole)].ask;
      // not there yet: an earlier agent of the same role already carries the core's label for it
      // a title belongs to one agent: it is said only when the event names it (a lone candidate can be a later one)
      const label = dest ? (named ? calledName(dest, toolLabel(s), others) : agentName(dest, toolLabel(s))) : s.agents.find((a) => a.id !== "main" && a.role.key === ev.toRole)?.role.label;
      body = fill(pick(DELEGATED, ev), { To: label ?? roleKeyLabel(ev.toRole), ask });
      break;
    }
    case "handback": {
      speakerAgentId = ev.fromAgentId;
      const v = voiceFor(speakerAgentId);
      const [head, tail] = pick(HANDBACK[v === "main" ? "general" : v], ev);
      // null when the core does not know it, as with one that it did not read whole
      body = ev.workedMs != null ? `${head} ${fill(tail, { d: humanDur(ev.workedMs) })}` : head;
      break;
    }
    case "messaged": {
      speakerAgentId = ev.fromAgentId;
      // ADR 0042: the event has ids only. What is said are the names of the screen, never anything that was written.
      const called = (id: string): string => (id === "main" ? "Main" : name(id, "un agente que ya no está"));
      const to = agentOf(s, ev.toAgentId);
      const title = to ? titleOf(to) : null;
      const whom = called(ev.toAgentId) + (title !== null && title !== called(ev.toAgentId) ? ` (${title})` : "");
      const from = called(ev.fromAgentId);
      body = `${from[0]!.toUpperCase()}${from.slice(1)} ${ev.fromAgentId === "main" ? "le volvió a escribir a" : "le escribió a"} ${whom}.`;
      // ADR 0043: a guess, and it says so
      if (ev.afterAgentIds.length > 0) {
        const sources = [...new Set(ev.afterAgentIds.map(called))];
        const list = sources.length > 1 ? `${sources.slice(0, -1).join(", ")} y ${sources.at(-1)}` : sources[0];
        body += ` ${ev.afterAgentIds.length > 1 ? "Le llegaron los reportes de" : "Le llegó el reporte de"} ${list} (deducido).`;
      }
      whole = true;
      break;
    }
    case "milestone": {
      speakerAgentId = ev.agentId;
      const from = agentOf(s, ev.agentId);
      body = from && countsShort(s, from)
        ? `Llevo ${atLeast(tokensShort(ev.countedTokens))} tokens.`
        : fill(pick(MILESTONE[voiceFor(ev.agentId)], ev), { t: tokensShort(ev.countedTokens), d: humanDur(ev.elapsedMs) });
      break;
    }
    case "turnEnded":
      speakerAgentId = "main";
      body = fill(pick(TURN_ENDED, ev), { d: humanDur(ev.sessionElapsedMs) });
      break;
    case "question":
      speakerAgentId = ev.agentId;
      body = pick(QUESTION, ev);
      break;
    case "limit":
      speakerAgentId = ev.agentId;
      body = fill(pick(ev.resetsAt != null ? LIMIT_AT : LIMIT_NO_AT, ev), {
        inst: VOICES[voiceFor(ev.agentId)].inst,
        hh: ev.resetsAt != null ? hhmm(ev.resetsAt) : "",
      });
      break;
    case "error":
      speakerAgentId = ev.agentId;
      body = fill(pick(ERROR_BODY, ev), { inst: VOICES[voiceFor(ev.agentId)].inst });
      break;
    case "compact":
      speakerAgentId = ev.agentId;
      body = pick(COMPACT, ev);
      break;
  }
  return {
    key: `${ev.sessionId}:${ev.seq}`,
    sessionId: ev.sessionId,
    speakerAgentId,
    roleKey: agentOf(s, speakerAgentId)?.role.key ?? (speakerAgentId === "main" ? "main" : "subagent"),
    speaker: name(speakerAgentId),
    text: whole ? body : `${name(speakerAgentId)}: ${body}`,
    time: hhmm(ev.atMs),
    live: true,
    ...(ev.kind === "question" && { asks: true as const }),
  };
}

function cpuText(v: number): string {
  const c = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0;
  return c < 9.95 ? `${c.toFixed(1).replace(".", ",")} %` : `${Math.round(c)} %`;
}

function ramText(bytes: number): string {
  const mb = (Number.isFinite(bytes) ? Math.max(0, bytes) : 0) / 1048576;
  return mb < 999.5 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1).replace(".", ",")} GB`;
}

/** N5: the corner lines for a sample; `[]` before the first one. */
export function resourceLines(r: ResourceUsage | null): string[] {
  if (!r) return [];
  const line = (name: string, g: GroupUsage): string => `${name} ${cpuText(g.cpuPercent)} · ${ramText(g.privateBytes)}`;
  const out = [line("Agent Office", r.app)];
  if (r.claude.processes > 0) out.push(line("Claude", r.claude));
  if (r.codex.processes > 0) out.push(line("Codex", r.codex));
  return out;
}

/** N4: a Codex window that still holds at `now`; the corner and Consumo share the rule. */
export function codexWindow(limits: CodexLimits | null, key: keyof CodexLimits, now: number): CodexWindow | null {
  const window = limits?.[key];
  return window && window.resetsAt > now ? window : null;
}

/** N4: Codex's numbers as it left them; never added to Claude's estimate. */
function codexLines(limits: CodexLimits | null, now: number): string[] {
  const windows = [["5 h", codexWindow(limits, "fiveHour", now)], ["7 d", codexWindow(limits, "week", now)]] as const;
  if (windows.every(([, window]) => !window)) return [];
  return windows.map(([name, window]) =>
    window ? `Codex ${name}: ${String(window.usedTenths / 10).replace(".", ",")} % observado` : `Codex ${name}: sin dato`);
}

/** The tokens of all of a session. Null of a tool that does not tell them. One of Claude that just began does have zero. */
function sessionTokens(s: SessionView): string | null {
  if (!informs(s, "tokens")) return null;
  const total = `${tokensShort((s.countedTenths ?? 0) / 10)} tokens`;
  if (!s.tokensPartial) return total;
  return s.countedTenths ? atLeast(total) : mayBeUnread(s) ? total : NO_TOKENS;
}

export function cornerModel(s: SessionView | null, quota: QuotaSnapshot | null, now: number, res: ResourceUsage | null = null, codex: CodexLimits | null = null, trailText: string | null = null): CornerModel {
  let windowText: string | null = null;
  if (quota && quota.estimatedPercent != null) {
    const tail = quota.resetsAt != null ? ` · se libera ~${hhmm(quota.resetsAt)}` : "";
    windowText = `Claude 5 h: ~${Math.round(quota.estimatedPercent)} % estimado${tail}`;
  }
  if (!s) return { sessionText: "Sin sesión", activeText: null, trailText: null, tokensText: "0 tokens", windowText, codexLines: codexLines(codex, now), resourceLines: resourceLines(res), context: null };
  const active = activeAgent(s);
  const tool = toolLabel(s);
  const age = now - s.startedAt < 60_000 ? "Sesión recién iniciada" : `Sesión ${clock(now - s.startedAt)}`;
  return {
    sessionText: `${tool} · ${age}`,
    activeText: active ? `${clipLabel(agentName(active, tool), CORNER_NAME_MAX)} ${clock(now - roundStart(active))}` : null,
    trailText,
    tokensText: sessionTokens(s),
    windowText,
    codexLines: codexLines(codex, now),
    resourceLines: resourceLines(res),
    context: contextLine(s.context),
  };
}

/** The dialog of a question or permission the session waits on; null when it waits on nothing the user decides. */
export function waitDialog(s: SessionView, control: ControlUi, others: readonly string[] = []): WaitDialog | null {
  const reason = s.wait?.reason;
  if (reason !== "question" && reason !== "permission") return null;
  let speakerAgentId = "main";
  let unknown: string | null = null; // one that is not in the session, or Main with the name of `--agent`
  let text: string;
  if (reason === "question") {
    const d = s.waitDetail;
    text = d?.kind === "questions" ? (d.questions[0]?.question ?? QUESTION_FALLBACK) : QUESTION_FALLBACK;
  } else {
    const m = control.permModeFor(s);
    const hold = m.kind === "interactive" ? m.hold : null;
    if (hold?.agentId || hold?.agentType) {
      // a type alone is what the main thread of a session opened with `--agent` sends: it is Main, with another name
      speakerAgentId = hold.agentId ?? "main";
      if (!hold.agentId || !agentOf(s, hold.agentId)) unknown = `${hold.agentId ? "Subagente" : "Agente"}${hold.agentType ? ` ${quoted(hold.agentType)}` : ""}`;
    }
    const d = s.waitDetail;
    // what gets the answer is the permission held, and the core may still tell of another one
    const tool = hold?.toolName ?? (d?.kind === "tool" ? d.tool : null);
    text = permissionText(`${s.id}:${s.wait?.since ?? 0}`, tool && visible(tool, true).text);
  }
  const a = agentOf(s, speakerAgentId);
  const who = a ?? agentOf(s, "main");
  return {
    sessionId: s.id,
    speakerAgentId,
    roleKey: a?.role.key ?? (speakerAgentId === "main" ? "main" : "subagent"),
    speaker: unknown ?? (who ? signed(who, calledName(who, toolLabel(s), others)) : toolLabel(s)), // a session may come without its Main
    kind: reason,
    text,
  };
}
