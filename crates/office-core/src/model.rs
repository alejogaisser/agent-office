use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    Thinking,
    Writing,
    Reading,
    Running,
    Browsing,
    Delegating,
    Planning,
    Tool,
    Waiting,
    Sleeping,
    Done,
    Error,
}

impl Activity {
    /// Activities that count as "the agent is doing something".
    pub fn is_working(self) -> bool {
        !matches!(
            self,
            Activity::Waiting | Activity::Sleeping | Activity::Done | Activity::Error
        )
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub context: u64,
    pub partial: bool,
}

impl Tokens {
    /// Same weighting as the 5-hour quota (`quota::Usage::counted_tenths`):
    /// (input + cacheWrite + output) x 10 + cacheRead, in tenths of a token.
    pub fn counted_tenths(&self) -> u64 {
        self.input
            .saturating_add(self.cache_write)
            .saturating_add(self.output)
            .saturating_mul(10)
            .saturating_add(self.cache_read)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleInfo {
    pub key: String,
    pub label: String,
    pub color: String,
    pub team: Option<String>,
    /// Room key on the team floor (`boss` for main).
    pub room: String,
    /// N2: plugin the agent type came from (`gaisser-agents` in `gaisser-agents:software-architect`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentView {
    pub id: String,
    pub parent_id: Option<String>,
    pub role: RoleInfo,
    pub description: Option<String>,
    pub activity: Activity,
    pub tool_name: Option<String>,
    pub target: Option<String>,
    pub activity_since: i64,
    pub started_at: i64,
    /// ADR 0042: start of the round in course or of the last one; `None` while it is the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub round_started_at: Option<i64>,
    /// When it was cut or it failed, only of a subagent and if its tool says it: it ended without finishing, so its time
    /// does not go on. `None` for one that is only quiet, of which nobody knows whether it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_at: Option<i64>,
    pub last_activity_at: i64,
    pub tokens: Tokens,
    /// The model that answered last, through `tool::clean_model`.
    pub model: Option<String>,
    /// Who serves the model (`openai`, `ollama`), if the source says it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_via: Option<String>,
    /// The model named by the call that launched the agent, through `tool::clean_model`. Nothing else counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_model: Option<String>,
    /// `asked_model` and `model` are really not the same (`tool::model_differs`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub model_differs: bool,
    /// False when nothing says who launched the agent; `parent_id` is «main» all the same.
    #[serde(default = "known", skip_serializing_if = "is_known")]
    pub parent_known: bool,
    pub spawn_depth: u8,
    /// `tokens.counted_tenths()`, so the UI does not repeat the formula.
    #[serde(default)]
    pub counted_tenths: u64,
    /// N2: names of the skills the agent used (names only, never their arguments).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
}

fn known() -> bool {
    true
}

fn is_known(known: &bool) -> bool {
    *known
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Working,
    Waiting,
    Idle,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionSource {
    Registry,
    Mtime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WaitReason {
    Question,
    Permission,
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitInfo {
    pub reason: WaitReason,
    /// epoch ms
    pub since: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptionView {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionView {
    pub question: String,
    pub header: Option<String>,
    pub multi_select: bool,
    pub options: Vec<OptionView>,
}

/// Read-only detail of what the session waits on (shown on screen only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WaitDetail {
    #[serde(rename_all = "camelCase")]
    Questions { questions: Vec<QuestionView> },
    #[serde(rename_all = "camelCase")]
    Tool { tool: String, command: Option<String>, target: Option<String>, truncated: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub id: String,
    pub title: String,
    /// Name from the registry, custom title or agent name; never the last prompt.
    #[serde(default)]
    pub display_name: Option<String>,
    pub project: String,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub status: SessionStatus,
    /// What the user is being waited for, if anything (derived in the core).
    #[serde(default)]
    pub wait: Option<WaitInfo>,
    /// Questions or command behind `wait` (core-extracted, ADR 0003).
    #[serde(default)]
    pub wait_detail: Option<WaitDetail>,
    /// S13: `tool_use_id` of the oldest pending question (matches the hook's id).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_tool_use_id: Option<String>,
    pub source: SessionSource,
    pub started_at: i64,
    pub last_activity_at: i64,
    pub agents: Vec<AgentView>,
    pub archived_done: u32,
    /// Teams with visible subagents, in floor order (`["general"]` when none).
    #[serde(default)]
    pub active_teams: Vec<String>,
    /// Bumps with every timeline entry, so the UI knows when to ask for it again.
    #[serde(default)]
    pub timeline_rev: u64,
    /// «Vieja»: hidden from the building list by default (S4b).
    #[serde(default)]
    pub stale: Option<StaleReason>,
    /// Counted tokens of Main and every subagent, archived ones included (tenths).
    #[serde(default)]
    pub counted_tenths: u64,
    /// Some agent's tokens miss the start of its transcript.
    #[serde(default)]
    pub tokens_partial: bool,
    /// Step list of the session (desktop step list, todo/task tools or subagents).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<TaskListView>,
    /// Fase 1: bumps with every story event, so the history knows when to ask again (0: none yet).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub story_rev: u64,
    /// Fase 1.1: totals per role over every subagent (archived ones included), ordered by key.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub role_totals: Vec<RoleTotal>,
    /// N3: contexto de Main (último mensaje contra el punto de autocompactación por defecto).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<crate::context::ContextView>,
    /// The tool that runs the session and what it reports. Always there, so nobody has to guess it.
    pub tool: crate::tool::ToolView,
    /// The task the session belongs to, or its own id. Set by `place::Book`; without it the session is its own task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place_id: Option<String>,
    /// Who launched the session through Orca, only when it is proven: it is an agent of the task of that one, whose
    /// `place_id` it shares. Set by `place::Book`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched_by: Option<LaunchedBy>,
    /// Older name of `tool`, kept until the UI stops reading it. Claude omits it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<SessionProvider>,
}

/// The agent that launched a session: `main` or a subagent of `session_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchedBy {
    pub session_id: String,
    pub agent_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionProvider {
    Claude,
    Codex,
}

/// Fase 1.1: what one role did in a session, summed over all its instances.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleTotal {
    pub key: String,
    pub calls: u32,
    /// Sum of (last activity - start) over the finished instances that were read; archived unread ones add none.
    pub done_worked_ms: i64,
    pub counted_tenths: u64,
    pub tokens_partial: bool,
    /// N2: sorted union of the skills of every instance of the role.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    InProgress,
    Completed,
}

/// Where the step list comes from, in priority order: plan, todo/tasks, subagents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskSource {
    Plan,
    Todo,
    Tasks,
    Subagents,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItemView {
    pub id: String,
    pub subject: Option<String>,
    pub active_form: Option<String>,
    pub status: TaskStatus,
    /// Fase 1: when the step became «in progress» / «completed», if it was seen (epoch ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListView {
    pub source: TaskSource,
    pub items: Vec<TaskItemView>,
    pub total: u32,
    pub completed: u32,
    pub in_progress: u32,
    pub percent: u8,
    /// Items beyond the ones in `items` (the view keeps 50).
    pub more: u32,
    /// Some creates were not seen (truncated read window or unknown task id).
    pub partial: bool,
    /// epoch ms of the last change to the list.
    pub updated_at: i64,
    /// Fase 1: when the list was first seen, and when the turn that owned it ended (None: still open).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<i64>,
}

/// Why a session counts as «vieja».
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StaleReason {
    /// No activity for `staleAfterMinutes`.
    Quiet,
    /// Claude has no open process for it (closed or archived).
    NoProcess,
}

/// A task: the sessions that started in the same linked worktree, or a single session anywhere else.
/// See docs/decisions/0038. It holds names of folders, never a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceView {
    /// `task:` and a hash, or the id of the session.
    pub id: String,
    /// The folder of the worktree. Without it the session gives the name.
    pub name: Option<String>,
    /// The last branch reported by the session that has the task.
    pub branch: Option<String>,
    pub project: Option<ProjectView>,
    pub started_at: i64,
    /// The session that has the task now, one of `session_ids`.
    pub holder_id: String,
    /// The ones in the snapshot, the first of the task first and the launched ones (`launched_by`) at the end.
    pub session_ids: Vec<String>,
    /// The newest ones, oldest first.
    pub legs: Vec<LegView>,
    pub more_legs: u32,
}

/// A git repository, named after its folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    /// The folder above, to tell two projects with the same name apart. Never the one of the user.
    pub hint: Option<String>,
}

/// A stretch of a task done by one session with one model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegView {
    pub session_id: String,
    pub tool: ToolTag,
    pub model: Option<String>,
    pub started_at: i64,
    /// Nothing while the session works or waits for the user.
    pub ended_at: Option<i64>,
    /// Its start was not read.
    pub partial: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolTag {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub generated_at: i64,
    pub sessions: Vec<SessionView>,
    /// The task of every session. A reader leaves it empty: `place::Book` fills it.
    #[serde(default)]
    pub places: Vec<PlaceView>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawn {
    pub session_id: String,
    pub agent_id: String,
    pub from_agent_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delta {
    /// Session headers only: `agents` is empty here.
    pub sessions_upserted: Vec<SessionView>,
    pub sessions_removed: Vec<String>,
    pub agents_upserted: Vec<(String, AgentView)>,
    pub agents_removed: Vec<(String, String)>,
    pub spawned: Vec<Spawn>,
    #[serde(default)]
    pub handoffs: Vec<Handoff>,
    /// Reports delivered live to the agent that launched the reporter (no text).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reports: Vec<ReportEvent>,
    /// Fase 1: story events seen live (never in the first look at a session).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub story: Vec<crate::story::StoryEvent>,
    /// Whole tasks, in the same delta as the sessions that changed them.
    #[serde(default)]
    pub places_upserted: Vec<PlaceView>,
    #[serde(default)]
    pub places_removed: Vec<String>,
}

impl Delta {
    pub fn is_empty(&self) -> bool {
        self.sessions_upserted.is_empty()
            && self.sessions_removed.is_empty()
            && self.agents_upserted.is_empty()
            && self.agents_removed.is_empty()
            && self.spawned.is_empty()
            && self.handoffs.is_empty()
            && self.reports.is_empty()
            && self.story.is_empty()
            && self.places_upserted.is_empty()
            && self.places_removed.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportEvent {
    pub session_id: String,
    /// The subagent that reports.
    pub from_agent_id: String,
    /// The agent that launched it (`main` or a subagent).
    pub to_agent_id: String,
    /// Per session, starts at 1, never repeats in a run.
    pub seq: u64,
    pub at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HandoffKind {
    Spawn,
    Return,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub session_id: String,
    pub kind: HandoffKind,
    pub from_agent_id: String,
    pub to_agent_id: String,
    pub from_team: Option<String>,
    pub to_team: Option<String>,
    /// Spawn only: the agent of another team that returned shortly before.
    pub relay_from_agent_id: Option<String>,
    pub at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f32,
    pub z: f32,
    pub w: f32,
    pub d: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CellKind {
    Boss,
    Role,
    Other,
    Stairs,
    Lounge,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    pub key: String,
    pub label: String,
    pub kind: CellKind,
    pub rect: Rect,
    pub door: [f32; 2],
    pub door_node: u16,
    /// Desk centers: x, z, rotY (forward points to the door wall).
    pub desks: Vec<[f32; 3]>,
    pub standing: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloorPlan {
    pub width: f32,
    pub depth: f32,
    pub cells: Vec<Cell>,
    pub corridors: Vec<Rect>,
    pub nodes: Vec<[f32; 2]>,
    pub edges: Vec<[u16; 2]>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSpec {
    pub key: String,
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSpec {
    pub key: String,
    pub label: String,
    pub floor: u8,
    pub rooms: Vec<RoomSpec>,
    pub plan: FloorPlan,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub teams: Vec<TeamSpec>,
}

/// What kind of thing happened, for the session timeline («Qué pasó»).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TimelineKind {
    Spawn,
    Report,
    File,
    Command,
    Error,
    Limit,
    Compact,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntry {
    pub ts: i64,
    pub kind: TimelineKind,
    pub agent_id: String,
    pub agent: String,
    pub summary: String,
    /// Limit only: when the limit frees up (epoch ms).
    pub resets_at: Option<i64>,
    pub is_new: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineView {
    pub session_id: String,
    /// Newest first.
    pub entries: Vec<TimelineEntry>,
    /// Set when the history does not reach back to the start (epoch ms).
    pub partial_since: Option<i64>,
    pub new_since: Option<i64>,
}

/// N2: result of looking up an agent definition in an installed plugin.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CardStatus {
    Ok,
    Builtin,
    NotInstalled,
    Missing,
    Outside,
    Unreadable,
}

/// What the island card shows about an agent. Has no paths on purpose.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCard {
    pub status: CardStatus,
    pub description: Option<String>,
    pub model: Option<String>,
    pub prompt: Option<String>,
    pub prompt_bytes: u64,
    pub prompt_truncated: bool,
    pub plugin: Option<String>,
    pub version: Option<String>,
}
