// Mirrors crates/office-core/src/model.rs (serde camelCase).
export type Activity =
  | "thinking"
  | "writing"
  | "reading"
  | "running"
  | "browsing"
  | "delegating"
  | "planning"
  | "tool"
  | "waiting"
  | "sleeping"
  | "done"
  | "error";

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  context: number;
  partial: boolean;
}

export interface RoleInfo {
  key: string;
  label: string;
  color: string;
  team: string | null;
  room: string;
  /** N2: the plugin the agent type came from (`gaisser-agents` in `gaisser-agents:software-architect`); absent for Main and built-ins. */
  plugin?: string | null;
}

export interface AgentView {
  id: string;
  parentId: string | null;
  role: RoleInfo;
  description: string | null;
  activity: Activity;
  toolName: string | null;
  target: string | null;
  activitySince: number;
  startedAt: number;
  /** ADR 0042: start of the round in course or of the last one; absent while it is the first. */
  roundStartedAt?: number;
  /** When it was cut or it failed: it ended without finishing, so its time does not go on. Absent if it is not known. */
  cutAt?: number;
  lastActivityAt: number;
  tokens: Tokens;
  model: string | null;
  /** ADR 0039: who serves the model (`openai`, `ollama`), if the source says it. */
  modelVia?: string;
  /** ADR 0040: the model named by the call that launched the agent; absent if it named none. */
  askedModel?: string;
  /** ADR 0040: present (true) only if `askedModel` and `model` really differ. */
  modelDiffers?: boolean;
  /** ADR 0040: present (false) only if nothing says who launched it; `parentId` is «main» all the same. */
  parentKnown?: boolean;
  spawnDepth: number;
  /** Counted tokens in tenths (5-hour formula): (input + cacheWrite + output) * 10 + cacheRead. */
  countedTenths?: number;
  /** N2: names of the skills it used (the card shows the part after the last `:`); never text. */
  skills?: string[];
}

export type TaskStatus = "pending" | "in_progress" | "completed";
/** Where the step list comes from, in priority order: desktop step list, TodoWrite, Task tools, subagents. */
export type TaskSource = "plan" | "todo" | "tasks" | "subagents";

export interface TaskItemView {
  id: string;
  subject: string | null;
  activeForm: string | null;
  status: TaskStatus;
  /** Fase 1: epoch ms of the transition to in_progress / completed; absent or null when unknown. */
  startedAt?: number | null;
  completedAt?: number | null;
}

export interface TaskListView {
  source: TaskSource;
  /** The first 50 items; `more` counts the rest. */
  items: TaskItemView[];
  total: number;
  completed: number;
  inProgress: number;
  /** Floor of completed * 100 / total. */
  percent: number;
  more: number;
  /** Some creates were not seen (truncated read window or unknown task id). */
  partial: boolean;
  /** epoch ms of the last change to the list. */
  updatedAt: number;
  /** Fase 1: when the list was first seen, and when the turn that owned it ended (null: still open). */
  startedAt?: number | null;
  closedAt?: number | null;
}

export type SessionStatus = "working" | "waiting" | "idle" | "closed";

export type WaitReason = "question" | "permission" | "finished";

export interface WaitInfo {
  reason: WaitReason;
  /** epoch ms */
  since: number;
}

export interface OptionView {
  label: string;
  description: string | null;
}

export interface QuestionView {
  question: string;
  header: string | null;
  multiSelect: boolean;
  options: OptionView[];
}

export type WaitDetail =
  | { kind: "questions"; questions: QuestionView[] }
  | { kind: "tool"; tool: string; command: string | null; target: string | null; truncated: boolean };

export type StaleReason = "quiet" | "noProcess";

/** Fase 1.1: what one role did in a session, summed over every instance (archived ones included). */
export interface RoleTotal {
  key: string;
  calls: number;
  doneWorkedMs: number;
  countedTenths: number;
  tokensPartial: boolean;
  /** N2: union of the skill names of every instance of the role. */
  skills?: string[];
}

/** What a tool can inform (the contract's table); what is missing from `informs` is said or left out, never filled. */
export type Capability =
  | "status"
  | "model"
  | "modelVia"
  | "subagents"
  | "tokens"
  | "contextLimit"
  | "steps"
  | "waits"
  | "story"
  | "skills"
  | "agentDefs"
  | "answers";

/** Who runs and stores a session (ADR 0039). `informs` may bring words this version does not know. */
export interface ToolInfo {
  id: string;
  label: string;
  informs: string[];
}

export interface SessionView {
  id: string;
  title: string;
  /** Registry name, custom title or agent name; never the last prompt. Null: show the project. */
  displayName?: string | null;
  project: string;
  cwd: string;
  gitBranch: string | null;
  status: SessionStatus;
  wait: WaitInfo | null;
  waitDetail: WaitDetail | null;
  /** S13: `tool_use_id` of the oldest pending question (the hook's id); absent otherwise. */
  waitToolUseId?: string;
  source: "registry" | "mtime";
  /** ADR 0039: the only thing the UI asks about the tool (session-presentation.ts). */
  tool?: ToolInfo;
  /** ADR 0038: the task the session belongs to, or its own id; absent from a core without tasks. */
  placeId?: string;
  /** ADR 0038: who launched the session through Orca, only with proof: it is an agent of that one's task. */
  launchedBy?: LaunchedBy;
  startedAt: number;
  lastActivityAt: number;
  agents: AgentView[];
  archivedDone: number;
  activeTeams: string[];
  /** Bumps with every timeline entry; the Sesión tab asks again when it changes. */
  timelineRev?: number;
  /** Fase 1: bumps with every story event; the history asks again when it changes. */
  storyRev?: number;
  /** Fase 1.1: totals per role over all subagents, ordered by key; absent without subagents. */
  roleTotals?: RoleTotal[];
  /** «Vieja» (S4b): hidden from the building list by default. */
  stale?: StaleReason | null;
  /** Counted tokens of Main and every subagent, archived ones included (tenths). */
  countedTenths?: number;
  /** Some agent's tokens miss the start of its transcript. */
  tokensPartial?: boolean;
  /** Step list of the session; absent when it has none. */
  tasks?: TaskListView | null;
  /** N3: context of Main against the default auto-compact point; absent without data. */
  context?: ContextView | null;
}

/** The agent that launched a session: `main` or a subagent of `sessionId`. It may not be on screen any more. */
export interface LaunchedBy {
  sessionId: string;
  agentId: string;
}

/** ADR 0038: a task, that is, the sessions of one linked worktree, or a single session anywhere else. No path in it. */
export interface PlaceView {
  /** `task:` and a hash, or the id of the session. */
  id: string;
  /** The folder of the worktree; null: the session gives the name. */
  name: string | null;
  branch: string | null;
  project: ProjectView | null;
  startedAt: number;
  /** The session that has the task now. It says nothing about who asked for a permission. */
  holderId: string;
  /** The ones in the snapshot: the first of the task first, the launched ones at the end. */
  sessionIds: string[];
  /** The newest ones, oldest first. A leg may name a session that is not in the snapshot; empty: no model answered. */
  legs: LegView[];
  moreLegs: number;
}

/** A git repository; `hint` (the folder above) tells two with the same name apart. */
export interface ProjectView {
  id: string;
  name: string;
  hint: string | null;
}

/** A stretch of a task done by one session with one model. */
export interface LegView {
  sessionId: string;
  tool: { id: string; label: string };
  model: string | null;
  startedAt: number;
  /** Null only while the session works or waits for the user. */
  endedAt: number | null;
  /** Its start was not read. */
  partial: boolean;
}

export type ContextLevel = "ok" | "warn" | "high";

/** N3: numbers and a level only (computed in the core, ADR 0003). */
export interface ContextView {
  usedTokens: number;
  limitTokens: number | null;
  percent: number | null;
  level: ContextLevel | null;
}

export interface Snapshot {
  generatedAt: number;
  sessions: SessionView[];
  /** Absent from a core without tasks: every session is then its own. */
  places?: PlaceView[];
  error: string | null;
}

export interface Spawn {
  sessionId: string;
  agentId: string;
  fromAgentId: string;
}

export interface Delta {
  sessionsUpserted: SessionView[];
  sessionsRemoved: string[];
  agentsUpserted: [string, AgentView][];
  agentsRemoved: [string, string][];
  spawned: Spawn[];
  handoffs: Handoff[];
  /** Reports delivered live (no text); absent when empty. */
  reports?: ReportEvent[];
  /** Fase 1: story events, live only (never in the first look at a session). */
  story?: StoryEvent[];
  /** Whole tasks, in the same delta as the sessions that changed them. */
  placesUpserted?: PlaceView[];
  placesRemoved?: string[];
}

export interface ReportEvent {
  sessionId: string;
  fromAgentId: string;
  toAgentId: string;
  seq: number;
  atMs: number;
}

export interface Handoff {
  sessionId: string;
  kind: "spawn" | "return";
  fromAgentId: string;
  toAgentId: string;
  fromTeam: string | null;
  toTeam: string | null;
  relayFromAgentId: string | null;
  atMs: number;
  /** Fase 1: a sibling-to-sibling leg that exists only in the dev fixture; the core never sets it. */
  fixtureOnly?: boolean;
}

// Fase 1 (mirrors crates/office-core/src/story.rs): events without text; the chat lines are templates.
export type StoryKind =
  | { kind: "delegated"; fromAgentId: string; toAgentId: string | null; toRole: string }
  | { kind: "handback"; fromAgentId: string; toAgentId: string; workedMs: number | null }
  /** ADR 0042/0043: a message to an agent already launched; `afterAgentIds` (0 to 3) are deduced. */
  | { kind: "messaged"; fromAgentId: string; toAgentId: string; afterAgentIds: string[] }
  | { kind: "milestone"; agentId: string; countedTokens: number; elapsedMs: number }
  | { kind: "turnEnded"; sessionElapsedMs: number }
  | { kind: "question"; agentId: string }
  | { kind: "limit"; agentId: string; resetsAt: number | null }
  | { kind: "error"; agentId: string }
  | { kind: "compact"; agentId: string };

export type StoryEvent = { sessionId: string; seq: number; atMs: number; fixtureOnly?: boolean } & StoryKind;

export interface StoryView {
  entries: StoryEvent[];
  partial: boolean;
}

export const WORKING: ReadonlySet<Activity> = new Set<Activity>([
  "thinking",
  "writing",
  "reading",
  "running",
  "browsing",
  "delegating",
  "planning",
  "tool",
]);

export interface UsageStatus {
  enabled: boolean;
  newSince: number | null;
  path: string | null;
}

// N5: CPU and private RAM of Agent Office, Claude and Codex (numbers only).
export interface GroupUsage {
  cpuPercent: number;
  privateBytes: number;
  processes: number;
}

export interface ResourceUsage {
  app: GroupUsage;
  claude: GroupUsage;
  codex: GroupUsage;
}

// codex: compact consumption state, independent of office deltas.
export type QuotaStatus = "scanning" | "unavailable" | "noHits" | "noActivity" | "estimated" | "reached";

export interface QuotaSnapshot {
  status: QuotaStatus;
  start: number | null;
  resetsAt: number | null;
  usage: { input: number; cacheWrite: number; cacheRead: number; output: number };
  countedTenths: number;
  estimatedPercent: number | null;
  calibrationSamples: number;
}

export interface QuotaUpdate {
  revision: number;
  snapshot: QuotaSnapshot;
  rankings: QuotaRankings;
  threshold: number;
  // codex: window costs match the snapshot revision.
  costs: FlowCosts | null;
  // N4: Codex's observed limits; absent without any window.
  codex?: CodexLimits | null;
}

// N4: what Codex wrote about its own limits (crates/office-core/src/codex/limits.rs). Times in ms.
export interface CodexWindow {
  usedTenths: number;
  sampledAt: number;
  resetsAt: number;
}

export interface CodexLimits {
  fiveHour?: CodexWindow;
  week?: CodexWindow;
}

// codex: bounded ranking of the current consumption window.
export interface QuotaRankingRow {
  sessionId: string;
  sessionTitle: string;
  role: string | null;
  countedTenths: number;
  percentTenths: number;
}

export interface QuotaRankings {
  sessions: QuotaRankingRow[];
  agents: QuotaRankingRow[];
  moreSessions: number;
  moreAgents: number;
}

// codex: flow payload includes numeric sizes and role names.
export interface FlowCosts {
  launched: number;
  startupTenths: number;
  byModel: Record<string, number>;
}

// S8: read-only «Opciones» (mirrors src-tauri/src/options.rs, serde camelCase).
export interface OptionsStatus {
  notify: { permission: boolean; question: boolean; finished: boolean };
  /** Effective limit-alert threshold; null until S6 exposes it. */
  alertThresholdPct: number | null;
  /** The last Windows notice (in memory only), or null if none went out yet. */
  lastDelivery: { ok: boolean; at: number } | null;
  usage: UsageStatus;
  /** First moment the usage log has data (epoch ms). */
  usageFirstAt: number | null;
  /** Up to 10 log lines, newest first: `<epoch_ms> <kind> [key=value ...]`, no content. */
  usageRecent: string[];
  /** Clamped to 0..30, the same rule `setAmbient` applies. */
  ambientFps: number;
}

// S13: opt-in control (mirrors src-tauri/src/control.rs and office_core::{control, optin}, serde camelCase).
export interface AskOptionView {
  label: string;
  description?: string | null;
}

export interface AskQuestionView {
  question: string;
  header?: string | null;
  multiSelect: boolean;
  options: AskOptionView[];
}

export type ControlRunState = "off" | "active" | "down";

/** A question the hook is holding right now. */
export interface ControlHold {
  sessionId: string;
  toolUseId: string;
  /** epoch ms when the hold expires and the hook is freed without deciding */
  deadline: number;
  questions: AskQuestionView[];
  sending: boolean;
}

/** Why a card is read-only. The first four come from the host, the rest from `cardMode`. */
export type RoReason =
  | "off"
  | "timeout"
  | "released"
  | "format"
  | "gone"
  | "down"
  | "before"
  | "closed"
  | "pending"
  | "nohook"
  | "retried";

export interface ControlReadOnly {
  sessionId: string;
  toolUseId: string;
  reason: "timeout" | "released" | "format" | "gone";
}

/** S14: a permission the hook is holding right now (what the hook sent: the detail that is decided). */
export interface ControlPermHold {
  sessionId: string;
  /** `perm-<n>`: the buttons carry it and a decision only acts on that hold */
  holdId: string;
  agentId: string | null;
  agentType: string | null;
  toolName: string;
  toolInput: unknown;
  createdAt: number;
  /** epoch ms when the hold expires and the hook is freed without deciding */
  deadline: number;
  sending: boolean;
}

/** S14: why the card of a permission is read-only. */
export type PermRoReason =
  | "off"
  | "before"
  | "closed"
  | "timeout"
  | "released"
  | "down"
  | "retried"
  | "gone"
  | "nohook"
  | "toolong"
  | "plan"
  | "pending";

export interface ControlPermReadOnly {
  sessionId: string;
  holdId: string;
  reason: "timeout" | "released" | "gone" | "toolong";
  at: number;
}

export interface ControlStatus {
  state: ControlRunState;
  /** Effective timeout in seconds (clamped 15..600): the same value the hook is told. */
  timeoutSec: number;
  timeoutInvalid: boolean;
  activatedAt: number;
  appStartedAt: number;
  settingsPath: string;
  backupPath: string;
  portFile: string;
  hookExe: string | null;
  hookExeMissing: boolean;
  holds: ControlHold[];
  readOnly: ControlReadOnly[];
  /** S14 */
  permHolds: ControlPermHold[];
  permReadOnly: ControlPermReadOnly[];
  /** `state-without-hooks` or `hooks-without-state`. */
  note: string | null;
  rev: number;
}

export interface OptinPreview {
  settingsPath: string;
  backupPath: string;
  portFile: string;
  /** The JSON that will be inserted, as text. */
  snippet: string;
  userHooks: { event: string; matcher: string | null }[];
  timeoutS: number;
  exists: boolean;
}

export type OptinError =
  | { kind: "broken"; line: number; column: number }
  | { kind: "locked" }
  | { kind: "shape"; what: string }
  | { kind: "io"; what: string };

export type UndoVariant = "exact" | "edited" | "equivalent" | "missing";

export interface UndoOutcome {
  variant: UndoVariant;
  wrote: boolean;
}

/** N2: how the plugin lookup of an agent definition ended (mirror of `agent_def::CardStatus`, camelCase). */
export type CardStatus = "ok" | "builtin" | "notInstalled" | "missing" | "outside" | "unreadable";

/** N2: the definition of an agent in the installed plugin (mirror of `agent_def::AgentCard`). Never has a path. */
export interface AgentCard {
  status: CardStatus;
  description: string | null;
  model: string | null;
  prompt: string | null;
  promptBytes: number;
  promptTruncated: boolean;
  plugin: string | null;
  version: string | null;
}
