//! The office: owns every tracked session, turns file changes into deltas.
mod launchers;
mod notices;
mod procs;

use self::launchers::{Denied, Launch, Launchers};
use self::notices::Notices;
use self::procs::{Left, Proc, Procs};
use crate::config::{Config, PEOPLE_MAX};
use crate::dismiss::{DismissResult, Dismissals};
use crate::discovery::{
    self, created_ms, find_transcript, first_ts, list_subagents, mtime_ms, old_transcripts, project_name, read_registry,
    scan_recent, RegistryEntry, SessionFiles, SubFiles,
};
use crate::launch::Launches;
use crate::line::{parse_into, truncate, LineEvent, ParseStats, SpawnInfo, ToolDetail, MAX_STR, NO_MODEL};
use crate::metrics::{auto_kind, AutoKind};
use crate::model::*;
use crate::place::{clean_branch, elsewhere, Folder, Listing, Past, Readers, Shelf, Trace, Turns};
use crate::probe::ProcessProbe;
use crate::reducer::{AgentTracker, ASK_TOOL, PENDING_CAP};
use crate::roles::{role_for, team_order};
use crate::story::relay::{Author, People, Relays, Said};
use crate::story::{milestone_at, StoryKind, StoryLog, StoryView};
use crate::tail::{StartAt, TailReader};
use crate::tasks::{SubStep, TaskBoard};
use crate::timeline::{self, Timeline};
use crate::tool::{clean_model, Informs, ToolView, CLAUDE_ID};
use serde::Deserialize;
use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{File, Metadata, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const RESCAN_MS: i64 = 15_000;
const MAX_SPAWNS: usize = 2048;
/// Quiet time after a background subagent finishes before Main's closed turn counts as a wait.
const BG_SETTLE_MS: i64 = 15_000;
/// How long the first line of the answer to a message can take (ADR 0042): it was up to 31 s in 95 % of the real ones.
const ANSWER_MS: i64 = 60_000;
/// ADR 0042: a shorter silence never ends a round, whatever `sleep_after` says.
const MIN_SILENCE_MS: i64 = 60_000;
/// Tolerance between Main's turn end and a subagent's last write.
const BG_EPS_MS: i64 = 1_000;
/// Tail read for stale sessions probed for a wait.
const STALE_PROBE_BYTES: u64 = 1 << 20;
/// Fase 1.1: finished subagents read at startup may add up to this many `max_initial_read_bytes` per session.
const DONE_PARSE_BUDGET_FACTOR: u64 = 4;
/// Fase 1.1: head of a transcript read to find its first timestamp when the file is not parsed.
const HEAD_TS_BYTES: usize = 16 * 1024;
/// ADR 0041: end of a transcript that is not parsed, read for the model that answered last.
const GLANCE_BYTES: u64 = 64 * 1024;
/// Head of a big transcript read once, to find the folder where the session started.
const HEAD_CWD_BYTES: u64 = 1 << 20;
/// How the line that Claude Code writes when the user cuts a turn begins.
const INTERRUPTED: &str = "[Request interrupted by user";
const MAX_DETAILS: usize = 16;
const MAX_PENDING_REPORTS: usize = 256;
/// S14: a registry «waiting» with no pending call is not a wait until this long after `updatedAt`.
const PERM_GRACE_MS: i64 = 1_500;
/// How far after the `now` of its read an hour of the registry is still good: `now` is taken before reading it.
const REG_AHEAD_MS: i64 = 5_000;
/// How long before the hour of its status the call that asked for a permission can have been ready.
const ASK_LAG_MS: i64 = 2_000;
/// Calls that were ready closer than this cannot be told apart.
const ASK_TIE_MS: i64 = 200;
/// Calls that are remembered by session.
const MAX_CALLS: usize = 512;
const MAX_REJECTED: usize = 1024;
/// Sessions that left and are remembered.
const MAX_LEFT: usize = 512;
/// Start of the result Claude Code gives a launch that went to the background.
const ASYNC_ACK: &str = "Async agent launched";

/// Claude reports everything the app can show.
fn claude_tool() -> ToolView {
    use Informs::*;
    ToolView::new(
        CLAUDE_ID,
        "Claude",
        &[Status, Subagents, Tokens, Model, ContextLimit, Steps, Waits, Story, Skills, AgentDefs, Answers],
    )
}

struct SpawnRec {
    owner: String,
    info: SpawnInfo,
    /// Another agent's transcript has a launch with this id too: it says neither who launched nor what was asked.
    ambiguous: bool,
}

struct Sub {
    tracker: AgentTracker,
    tail: TailReader,
    meta_path: Option<PathBuf>,
    tool_use_id: Option<String>,
    announced: bool,
    mtime: i64,
    /// Transcript was cut at the start when first read (timeline «Historia parcial»).
    tl_truncated: bool,
    /// The meta file says `requestShape: "background"`: Claude Code moved it to the background by itself.
    bg_shape: bool,
    /// Not read (old and finished, or no complete line in its part): times come from the file, tokens are unknown.
    skipped: bool,
    /// What it did before this hour was not read (0 when it was read from its start): it is not counted as its time.
    since: i64,
    /// ADR 0042: how many times it was written to and went back to work.
    round: u32,
    /// The time it worked before `round_started_at`, without the gaps and only what was read.
    worked_ms: i64,
    /// Whether its first round and the one in course were seen from their start and without a gap.
    first_whole: bool,
    round_whole: bool,
    /// Finished only because its file is old: nobody saw its end.
    aged: bool,
    /// The last thing that it did itself, 0 before its first line. A message to it is not one.
    sign: i64,
    /// The last message it got since then. Nobody knows yet if it will answer.
    asked: Option<i64>,
    /// The tools of the round in course without a result. A message does not close them.
    open: VecDeque<String>,
    /// The user stopped it: the hour of the file that says so.
    stopped_at: Option<i64>,
    /// When its file was created, read at its first launch.
    born: OnceCell<Option<i64>>,
}

/// How a subagent file is read when it is added.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SubRead {
    /// Recent: parsed, its state follows the transcript.
    Live,
    /// Old but shown: parsed, then ended at its last event.
    Finished,
    /// Old: not read, ended at its file time.
    Skip,
}

/// Order in which finished subagents are read at startup, and stay when there are more than `PEOPLE_MAX`: what was read
/// goes before what was not, then the newest file, then the id. The file time is the only one known before reading.
fn finished_order(a: &Sub, b: &Sub) -> Ordering {
    let read_first = a.skipped.cmp(&b.skipped);
    read_first.then_with(|| b.mtime.cmp(&a.mtime)).then_with(|| a.tracker.id.cmp(&b.tracker.id))
}

/// Splits `total` bytes: the short files take what they need and the long ones share the rest equally.
fn split_bytes(needs: &[u64], total: u64) -> Vec<u64> {
    let mut shortest: Vec<usize> = (0..needs.len()).collect();
    shortest.sort_by_key(|i| needs[*i]);
    let mut parts = vec![0; needs.len()];
    let mut left = total;
    for (served, i) in shortest.into_iter().enumerate() {
        parts[i] = needs[i].min(left / (needs.len() - served) as u64);
        left -= parts[i];
    }
    parts
}

/// The agent does something: not a summary or a result, which can arrive late, nor what Claude Code writes for it.
fn shows_work(ev: &LineEvent) -> bool {
    match ev {
        LineEvent::ToolUse { .. } => true,
        LineEvent::AssistantMsg { model, .. } => model.as_deref() != Some(NO_MODEL),
        _ => false,
    }
}

impl Sub {
    fn new(tracker: AgentTracker, tail: TailReader, mtime: i64, announced: bool) -> Sub {
        let whole = !tail.truncated_start;
        Sub {
            tracker,
            tail,
            meta_path: None,
            tool_use_id: None,
            announced,
            mtime,
            tl_truncated: !whole,
            bg_shape: false,
            skipped: false,
            since: 0,
            round: 0,
            worked_ms: 0,
            first_whole: whole,
            round_whole: true,
            aged: false,
            sign: 0,
            asked: None,
            open: VecDeque::new(),
            stopped_at: None,
            born: OnceCell::new(),
        }
    }

    /// The only rule that begins a round (ADR 0042), whether the agent was read or not: it answers a message that came
    /// after its end, or after `silence_ms` without a sign of it. The result of a tool that was open says that it was at
    /// work until then, however many messages came before. The hours of the lines say it and not the clock, so it is
    /// the same live and when the app opens. The gap before a round is never its time.
    fn hear(&mut self, ev: &LineEvent, line: &[u8], now: i64, silence_ms: i64) {
        let Some(ts) = event_ts(ev).filter(|ts| *ts > 0).map(|ts| ts.min(now)) else { return };
        let done = self.tracker.activity == Activity::Done;
        let over = done && !self.aged;
        if over {
            self.open.clear();
        }
        match ev {
            LineEvent::ToolResult { tool_use_id, .. } if self.close_tool(tool_use_id) => {
                if self.skipped {
                    self.wake(ts, false);
                } else if done {
                    self.tracker.go_on(ts);
                }
                (self.aged, self.sign) = (false, self.sign.max(ts));
                self.asked = self.asked.filter(|asked| ts < *asked);
            }
            _ if ts < self.sign.max(self.asked.unwrap_or(0)) => {} // a late line
            LineEvent::UserPrompt { .. } if self.sign == 0 && !done => self.sign = ts,
            LineEvent::UserPrompt { .. } if prompt_kind(line) == Prompt::Cut => {
                let at_work = !self.open.is_empty() || (self.asked.is_none() && ts - self.sign < silence_ms);
                if at_work && !over {
                    self.sign = ts;
                }
                self.asked = None;
                self.open.clear();
            }
            // the last one: what passed since another that had no answer was not work
            LineEvent::UserPrompt { .. } => self.asked = Some(ts),
            _ if shows_work(ev) => {
                let asked = self.asked.take().filter(|asked| over || asked - self.sign >= silence_ms);
                if over && asked.is_none() {
                    return;
                }
                if asked.is_some() || done {
                    self.wake(asked.unwrap_or(ts), asked.is_some());
                }
                self.sign = ts;
            }
            _ if !done && self.asked.is_none() => self.sign = ts,
            _ => {}
        }
        if let LineEvent::ToolUse { id, .. } = ev {
            self.open.push_back(truncate(id, MAX_STR));
            if self.open.len() > PENDING_CAP {
                self.open.pop_front();
            }
        }
    }

    /// Whether that tool was open.
    fn close_tool(&mut self, id: &str) -> bool {
        let id = truncate(id, MAX_STR);
        let open = self.open.len();
        self.open.retain(|tool| *tool != id);
        self.open.len() < open
    }

    /// Back at work since `at`, in a new round or in the same one after a time that was not seen.
    fn wake(&mut self, at: i64, new: bool) {
        self.worked_ms += self.stretch_ms();
        // of a first round whose end nobody saw, nothing says how long it took
        self.first_whole &= self.round > 0 || (self.tracker.activity == Activity::Done && !self.aged);
        self.round += u32::from(new);
        self.round_whole = new;
        self.tracker.resume(at);
        (self.aged, self.skipped) = (false, false);
        self.open.clear();
    }

    /// Ends it at its last sign.
    fn finish(&mut self) {
        if self.sign == 0 {
            self.sign = self.tracker.last_activity_at;
        }
        self.tracker.finish_at(self.sign);
    }

    /// The time from the last time it went to work until its last sign.
    fn stretch_ms(&self) -> i64 {
        // one that was not read only has the times of its file, which span any gap
        if self.skipped {
            return 0;
        }
        let from = self.tracker.round_started_at.unwrap_or(self.tracker.started_at.max(self.since));
        (self.sign - from).max(0)
    }

    /// The time it worked in the rounds that are over.
    fn done_ms(&self) -> i64 {
        self.worked_ms + if self.tracker.activity == Activity::Done { self.stretch_ms() } else { 0 }
    }

    /// How long the round that ends at `at` took. Nothing if only a part of it was read.
    fn round_ms(&self, at: i64) -> Option<i64> {
        let whole = if self.round == 0 { self.first_whole } else { self.round_whole };
        let from = self.tracker.round_started_at.unwrap_or(self.tracker.started_at);
        whole.then(|| (at - from).max(0))
    }

    /// Ends what it was doing at its last sign.
    fn close(&mut self) {
        self.aged = false;
        if self.tracker.activity != Activity::Done {
            self.finish();
        }
    }

    /// Its process ended: it cannot go on, and nobody saw its end. If it does something later, it was not over.
    fn lose(&mut self) {
        if self.tracker.activity != Activity::Done {
            self.aged = true;
            self.finish();
        }
    }

    /// Whether it did nothing after `at`.
    fn quiet_since(&self, at: i64) -> bool {
        self.sign <= at + BG_EPS_MS
    }
}

impl People for BTreeMap<String, Sub> {
    fn has(&self, agent: &str) -> bool {
        self.contains_key(agent)
    }

    fn of_launch(&self, call: &str) -> Option<&str> {
        self.iter().find(|(_, sub)| sub.tool_use_id.as_deref() == Some(call)).map(|(id, _)| id.as_str())
    }

    fn is_of_main(&self, agent: &str) -> bool {
        self.get(agent).is_some_and(|sub| sub.tracker.parent_known && sub.tracker.parent_id.as_deref() == Some("main"))
    }
}

/// A call of any agent of the session, as its lines say it.
struct Call {
    id: String,
    /// "main" or the id of the agent.
    agent: String,
    start: i64,
    /// The hour of its result.
    end: Option<i64>,
    /// The `now` of the read of its line: it is not shown as later than that.
    read_at: i64,
    /// The same for the line of its result.
    end_read_at: i64,
}

impl Call {
    fn open_at(&self, hour: i64) -> bool {
        self.start <= hour && self.end.is_none_or(|end| end > hour)
    }
}

/// The calls of the session, also the ones that ended: they say which one waits for a permission.
#[derive(Default)]
struct Calls(VecDeque<Call>);

impl Calls {
    /// `hour` is the one of the registry's status: what says who asked then is not forgotten first.
    fn begin(&mut self, call: Call, hour: i64) {
        self.0.push_back(call);
        if self.0.len() <= MAX_CALLS {
            return;
        }
        let around = hour.saturating_sub(ASK_LAG_MS + ASK_TIE_MS);
        let needed = |call: &Call| call.end.is_none_or(|end| call.start <= hour && end > around);
        let oldest = self.0.iter().enumerate().min_by_key(|(_, call)| (needed(call), call.start));
        if let Some(at) = oldest.map(|(at, _)| at) {
            self.0.remove(at);
        }
    }

    /// A file that is written again leaves a call twice: its result ends every copy.
    fn end(&mut self, id: &str, at: i64, read_at: i64) {
        for call in self.0.iter_mut().filter(|call| call.end.is_none() && call.id == id) {
            (call.end, call.end_read_at) = (Some(at), read_at);
        }
    }

    /// When `call` was ready to ask, as far as `until`, and when that was read: when it starts, and again when another
    /// of its agent that was open with it ends (the ones of a message can run one after the other). A result can be
    /// dated a little after the status of the one it let through: up to `ASK_TIE_MS` after `hour`, it is as of `hour`.
    fn ready(&self, call: &Call, until: i64, hour: i64) -> (i64, i64) {
        let others = self.0.iter().filter(|other| other.agent == call.agent && other.id != call.id);
        let ends = others.filter_map(|other| {
            let end = other.end?;
            let end = if end > hour && end - hour <= ASK_TIE_MS { hour } else { end };
            (end > call.start && end <= until).then_some((end, other.end_read_at))
        });
        ends.fold((call.start, call.read_at), std::cmp::max)
    }

    /// The calls that can have asked at `hour`: of the ones that were open then, the last one to be ready and the ones
    /// that cannot be told apart from it.
    fn askers(&self, hour: i64, skip: impl Fn(&Call) -> bool) -> Vec<&Call> {
        let open = self.0.iter().filter(|call| call.open_at(hour) && !skip(call));
        let open: Vec<(i64, &Call)> = open.map(|call| (self.ready(call, hour, hour).0, call)).collect();
        let last = open.iter().map(|(at, _)| *at).max().filter(|last| hour - last <= ASK_LAG_MS);
        let Some(last) = last else { return Vec::new() };
        open.into_iter().filter(|(at, _)| *at > last - ASK_TIE_MS).map(|(_, call)| call).collect()
    }
}

/// The first read of the hour of a status.
struct StatusRead {
    proc_start: Option<u64>,
    session_id: String,
    hour: i64,
    at: i64,
}

struct Emitted {
    header: SessionView,
    agents: HashMap<String, AgentView>,
}

struct Session {
    id: String,
    session_dir: PathBuf,
    main_path: PathBuf,
    slug: String,
    main: AgentTracker,
    main_tail: TailReader,
    subs: BTreeMap<String, Sub>,
    cwd: String,
    git_branch: Option<String>,
    source: SessionSource,
    reg: Option<RegistryEntry>,
    custom_title: Option<String>,
    agent_name: Option<String>,
    last_prompt: Option<String>,
    first_ts: Option<i64>,
    newest_mtime: i64,
    closed_at: Option<i64>,
    /// What it had written when it closed: anything later is new activity.
    closed_mark: i64,
    /// The last time its process was seen alive.
    held_at: i64,
    /// The processes it was seen in: an agent can go on in one that has another session now.
    procs: Procs,
    spawns: HashMap<String, SpawnRec>,
    /// What Claude Code says of the tasks that stopped without finishing.
    notices: Notices,
    /// The launches in the foreground that gave their result, and when.
    results: HashMap<String, i64>,
    emitted: Option<Emitted>,
    /// Last subagent return: (agent id, team, at_ms). Drives the relay rule.
    last_return: Option<(String, String, i64)>,
    stats: ParseStats,
    /// Main's read-only tool details, keyed by pending tool id.
    details: HashMap<String, ToolDetail>,
    calls: Calls,
    /// What happened, newest last (bounded, in memory only).
    timeline: Timeline,
    tl_truncated: bool,
    /// Reports seen since the last diff: (from agent, to agent, at_ms). In memory only.
    pending_reports: Vec<(String, String, i64)>,
    /// Last `ReportEvent.seq` handed out (starts at 1, never repeats).
    report_seq: u64,
    /// Step list: desktop plan, todo/task tools (subagent fallback is computed in `views`).
    tasks: TaskBoard,
    /// Newest moment with real content: the timestamp of the newest event, or the file's mtime when the last
    /// line written carried a timestamp. 0 until a timed event is seen. Lines without a time (the desktop app
    /// appends some when it reopens a session) never move it.
    content_at: i64,
    /// What happened, as ids and numbers (the chat turns it into template lines).
    story: StoryLog,
    /// The messages between its agents and what is needed to tell whose report one carries.
    relays: Relays,
    /// Main's turns, for the way of its task.
    turns: Turns,
    /// The message of the last answer of Main: it takes several lines.
    answered: Option<String>,
    /// A usage limit rejected Main's last request.
    blocked: bool,
    /// First folder of a transcript read only from its end. `cwd` can be a later one.
    head_cwd: Option<String>,
    /// The agents that Main or a subagent launched through Orca.
    launches: Launches,
    /// By agent, the other one that launched it, as another run saved it. For the ones whose call is not read.
    recalled_parents: BTreeMap<String, String>,
    /// The launches through Orca that another run saved.
    recalled: Vec<Launch>,
    /// A launch was proven, or denied, since the last time they were saved.
    launch_news: bool,
    /// When the file of Main was created, read at its first launch.
    born: OnceCell<Option<i64>>,
    /// Without a sign for this long, a message to an agent begins another round.
    silence_ms: i64,
}

/// First `cwd` of a transcript, within its first `max` bytes.
fn first_cwd(path: &Path, max: u64) -> Option<String> {
    use std::io::{BufRead, Read};
    #[derive(Deserialize)]
    struct Line {
        cwd: Option<String>,
    }
    let head = std::fs::File::open(path).ok()?.take(max);
    let lines = std::io::BufReader::new(head).split(b'\n').map_while(Result::ok);
    lines.filter_map(|line| serde_json::from_slice::<Line>(&line).ok()?.cwd).find(|cwd| !cwd.is_empty())
}

/// Who wrote a line that looks like a request of the user.
#[derive(PartialEq)]
enum Prompt {
    User,
    /// Claude Code, for the model: the text of a skill, a notice, the summary of a compaction.
    Tool,
    /// Nobody: it says that the user cut the turn.
    Cut,
}

/// Leaves a place for `id`: when there are `max`, the oldest one goes.
fn make_room<T>(kept: &mut HashMap<String, T>, id: &str, max: usize, at: impl Fn(&T) -> i64) {
    if kept.len() < max || kept.contains_key(id) {
        return;
    }
    if let Some(oldest) = kept.iter().min_by_key(|(_, one)| at(one)).map(|(id, _)| id.clone()) {
        kept.remove(&oldest);
    }
}

fn has(line: &[u8], mark: &str) -> bool {
    line.windows(mark.len()).any(|part| part == mark.as_bytes())
}

/// The user wrote it: it is not the notice that an agent finished, which comes in the middle of the work.
fn is_typed(line: &[u8]) -> bool {
    let notice = has(line, "<task-notification>") && auto_kind(line) == AutoKind::TaskNotification;
    !notice && prompt_kind(line) == Prompt::User
}

/// The text is only compared with the mark of an interruption, and not kept.
fn prompt_kind(line: &[u8]) -> Prompt {
    use serde_json::Value;
    // most lines have none of these, and a prompt can bring whole images
    if !["\"isMeta\"", "\"isCompactSummary\"", INTERRUPTED].into_iter().any(|mark| has(line, mark)) {
        return Prompt::User;
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Line {
        #[serde(default)]
        is_meta: Value,
        #[serde(default)]
        is_compact_summary: Value,
        #[serde(default)]
        message: Value,
    }
    let Ok(line) = serde_json::from_slice::<Line>(line) else { return Prompt::User };
    if line.is_meta == true || line.is_compact_summary == true {
        return Prompt::Tool;
    }
    let content = &line.message["content"];
    let text = content.as_str().or_else(|| content.as_array()?.iter().find_map(|block| block["text"].as_str()));
    if text.is_some_and(|text| text.starts_with(INTERRUPTED)) { Prompt::Cut } else { Prompt::User }
}

#[derive(Deserialize)]
struct Meta {
    #[serde(rename = "agentType")]
    agent_type: Option<String>,
    description: Option<String>,
    #[serde(rename = "toolUseId")]
    tool_use_id: Option<String>,
    #[serde(rename = "spawnDepth")]
    spawn_depth: Option<u64>,
    #[serde(rename = "requestShape")]
    request_shape: Option<String>,
    #[serde(rename = "stoppedByUser", default)]
    stopped_by_user: serde_json::Value,
}

#[derive(Deserialize)]
struct TitleJson {
    #[serde(rename = "customTitle")]
    custom_title: Option<String>,
}

fn apply_meta(sub: &mut Sub, path: &Path) {
    let Ok(bytes) = std::fs::read(path) else { return };
    let Ok(m) = serde_json::from_slice::<Meta>(&bytes) else { return };
    if let Some(t) = m.agent_type.as_deref().filter(|t| !t.is_empty()) {
        sub.tracker.role = role_for(Some(t), false);
        sub.tracker.role_final = true;
    }
    if let Some(d) = m.description {
        sub.tracker.description = Some(truncate(&d, 200));
    }
    if let Some(t) = m.tool_use_id {
        sub.tool_use_id = Some(truncate(&t, 200));
    }
    if let Some(d) = m.spawn_depth {
        sub.tracker.spawn_depth = d.min(255) as u8;
        // only Main launches at depth 1; deeper ones need the call that launched them
        sub.tracker.parent_known |= d == 1;
    }
    if m.request_shape.as_deref() == Some("background") {
        sub.bg_shape = true;
    }
    sub.stopped_at = if m.stopped_by_user == true { mtime_ms(path) } else { None };
    sub.meta_path = Some(path.to_path_buf());
}

/// The user interrupted the turn, or a usage limit rejected its call: nothing goes on until the next request.
fn cuts_turn(ev: &LineEvent, line: &[u8]) -> bool {
    match ev {
        LineEvent::LimitStop { .. } => true,
        LineEvent::UserPrompt { .. } => prompt_kind(line) == Prompt::Cut,
        _ => false,
    }
}

fn event_ts(ev: &LineEvent) -> Option<i64> {
    match ev {
        LineEvent::ToolUse { ts, .. }
        | LineEvent::AssistantMsg { ts, .. }
        | LineEvent::ToolResult { ts, .. }
        | LineEvent::UserPrompt { ts }
        | LineEvent::TurnEnd { ts }
        | LineEvent::ApiError { ts } => Some(*ts),
        _ => None,
    }
}

impl Session {
    fn ingest(&mut self, agent: &str, lines: Vec<Vec<u8>>, now: i64, file_mtime: i64) {
        let mut last_timed = false;
        let mut newest_ev = 0i64;
        let any = !lines.is_empty();
        for l in lines {
            let mut timed = false;
            let mut said = Said::new(&l);
            self.notices.read(&l, now);
            for ev in parse_into(&l, &mut self.stats) {
                if event_ts(&ev).map_or(false, |t| t > 0) {
                    timed = true;
                }
                if let Some(s) = self.subs.get_mut(agent) {
                    s.hear(&ev, &l, now, self.silence_ms);
                }
                if let Some(ts) = event_ts(&ev).filter(|t| *t > 0 && *t <= now) {
                    self.first_ts = Some(self.first_ts.map_or(ts, |f| f.min(ts)));
                    newest_ev = newest_ev.max(ts);
                    if agent == "main" {
                        self.main.started_at = self.main.started_at.min(ts);
                    } else if let Some(s) = self.subs.get_mut(agent) {
                        if s.tl_truncated && s.since == 0 {
                            s.since = ts;
                        }
                        // it goes back only while its first lines are read
                        if s.tracker.round_started_at.is_none() && !s.skipped {
                            s.tracker.started_at = s.tracker.started_at.min(ts.max(s.since));
                        }
                    }
                }
                match &ev {
                    LineEvent::ToolUse { id, ts, .. } if *ts > 0 => {
                        let hour = self.reg.as_ref().map_or(0, |reg| reg.status_updated_at);
                        let (id, agent) = (truncate(id, MAX_STR), agent.to_string());
                        let call = Call { id, agent, start: *ts, end: None, read_at: now, end_read_at: 0 };
                        self.calls.begin(call, hour);
                    }
                    LineEvent::ToolResult { tool_use_id, ts, .. } if *ts > 0 => {
                        self.calls.end(&truncate(tool_use_id, MAX_STR), *ts, now);
                    }
                    _ => {}
                }
                let before_tokens = self.counted_tokens(agent);
                let before_end = self.main.turn_ended_at;
                if agent == "main" {
                    self.main.apply(&ev, now);
                    if cuts_turn(&ev, &l) {
                        self.main.rest(self.main.last_activity_at);
                    }
                } else if let Some(s) = self.subs.get_mut(agent) {
                    s.tracker.apply(&ev, now);
                }
                if let LineEvent::AssistantMsg { ts, .. } = &ev {
                    let at = if *ts <= 0 || *ts > now { now } else { *ts };
                    self.milestone(agent, before_tokens, at);
                }
                if agent == "main" {
                    if let (None, Some(te)) = (before_end, self.main.turn_ended_at) {
                        self.turn_ended(te);
                    }
                }
                self.on_event(agent, &ev, now);
                self.note_message(agent, &ev, &l, &mut said, now);
                self.note_turn(agent, &ev, &l, now);
            }
            last_timed = timed;
        }
        // Real content only: the newest event, or the file's mtime when the last line written had a time.
        if any {
            let stamp = if last_timed && file_mtime > 0 { file_mtime } else { newest_ev };
            if stamp > 0 {
                self.content_at = self.content_at.max(stamp);
            }
        }
        if agent == "main" {
            let Session { main, details, .. } = self;
            details.retain(|id, _| main.pending.iter().any(|p| p.id == *id));
            if details.len() > MAX_DETAILS {
                // keep what the card reads (oldest ask, oldest call), then the oldest next in line
                let mut keep: Vec<&str> = Vec::new();
                let oldest_ask = main.pending.iter().filter(|p| p.name == ASK_TOOL).min_by_key(|p| p.ts);
                let oldest = main.pending.iter().min_by_key(|p| p.ts);
                for p in [oldest_ask, oldest].into_iter().flatten() {
                    if details.contains_key(&p.id) && !keep.contains(&p.id.as_str()) {
                        keep.push(p.id.as_str());
                    }
                }
                for p in main.pending.iter() {
                    if keep.len() >= MAX_DETAILS {
                        break;
                    }
                    if details.contains_key(&p.id) && !keep.contains(&p.id.as_str()) {
                        keep.push(p.id.as_str());
                    }
                }
                let keep: HashSet<String> = keep.into_iter().map(str::to_string).collect();
                details.retain(|id, _| keep.contains(id));
            }
        }
        self.resolve(now);
    }

    /// The messages between agents, and the reports they may carry. The texts are looked at here, in the line.
    fn note_message(&mut self, agent: &str, ev: &LineEvent, line: &[u8], said: &mut Said, now: i64) {
        let clamp = |ts: i64| if ts <= 0 || ts > now { now } else { ts };
        let main = agent == "main";
        if let Some(ts) = event_ts(ev).filter(|ts| main && *ts > 0) {
            self.relays.seen(clamp(ts));
        }
        match ev {
            LineEvent::UserPrompt { ts } if main && *ts > 0 && is_typed(line) => self.relays.turn(clamp(*ts)),
            LineEvent::MessageCall { tool_use_id, to, ts } => {
                self.relays.call(agent, tool_use_id, to, clamp(*ts), said.message(tool_use_id));
            }
            LineEvent::MessageAnswer { tool_use_id, delivered, agent_id } => {
                self.relays.answer(agent, tool_use_id, *delivered, agent_id.as_deref())
            }
            LineEvent::ToolResult { tool_use_id, is_error, ts } => {
                self.relays.result(agent, tool_use_id, *is_error, clamp(*ts), said)
            }
            LineEvent::Handback { ts, .. } if !main => {
                self.relays.report(Author::Agent(agent.to_string()), clamp(*ts), said.handback());
            }
            LineEvent::ResultText { tool_use_id, ts, .. }
                if self.spawns.get(tool_use_id.as_str()).is_some_and(|rec| rec.owner == agent)
                    && !self.is_background(tool_use_id) =>
            {
                let by = Author::Launch(truncate(tool_use_id, 200));
                self.relays.report(by, clamp(*ts), said.result(tool_use_id));
            }
            _ => {}
        }
    }

    /// The turns of the session: a request of the user that a model answered.
    fn note_turn(&mut self, agent: &str, ev: &LineEvent, line: &[u8], now: i64) {
        let main = agent == "main";
        if main && matches!(ev, LineEvent::QuotaRejected { .. }) {
            self.blocked = true;
        }
        let Some(at) = event_ts(ev).filter(|ts| *ts > 0).map(|ts| ts.min(now)) else { return };
        match ev {
            LineEvent::UserPrompt { .. } if main => match prompt_kind(line) {
                Prompt::User => self.turns.ask(at),
                Prompt::Tool => self.turns.note(at),
                Prompt::Cut => self.turns.interrupt(at),
            },
            // a limit or an error of the service, in place of an answer
            LineEvent::AssistantMsg { model, .. } if main && model.as_deref() == Some(NO_MODEL) => self.turns.cut(),
            LineEvent::AssistantMsg { model, msg_id, .. } if main => {
                if msg_id.is_some() && self.answered == *msg_id {
                    self.turns.work(at);
                } else {
                    self.answered.clone_from(msg_id);
                    self.turns.answer(at, model.as_deref().and_then(clean_model).as_deref());
                }
                self.blocked = false;
            }
            _ if main => self.turns.touch(at),
            _ => self.turns.work(at),
        }
        if main && self.main.turn_ended_at.is_some() {
            self.turns.end();
        }
    }

    /// Where the session started: what the registry says, or else the first folder of its transcript.
    fn folder(&self) -> Option<Folder> {
        let registry = self.reg.as_ref().map(|r| r.cwd.as_str()).filter(|cwd| !cwd.is_empty());
        let read = if self.tl_truncated { self.head_cwd.as_deref() } else { Some(self.cwd.as_str()) };
        Folder::new(registry.or(read)?)
    }

    /// Counted tokens (whole units) of one agent so far.
    fn counted_tokens(&self, agent: &str) -> u64 {
        let t = if agent == "main" { Some(&self.main) } else { self.subs.get(agent).map(|s| &s.tracker) };
        t.map_or(0, |t| t.tokens.counted_tenths() / 10)
    }

    /// Story: the agent crossed a counted-token threshold with the message at `at`.
    fn milestone(&mut self, agent: &str, before: u64, at: i64) {
        let after = self.counted_tokens(agent);
        let top = milestone_at(after);
        if top > 0 && top > milestone_at(before) {
            let elapsed = match self.subs.get(agent) {
                Some(s) => s.worked_ms + (at - s.tracker.round_started_at.unwrap_or(s.tracker.started_at)),
                None if agent == "main" => at - self.main.started_at,
                None => 0,
            };
            self.story.push(
                StoryKind::Milestone { agent_id: agent.to_string(), counted_tokens: top, elapsed_ms: elapsed.max(0) },
                at,
            );
        }
    }

    /// Main's turn closed at `te`: the step list closes with it and the story says so.
    fn turn_ended(&mut self, te: i64) {
        self.tasks.turn_ended(te);
        let elapsed = (te - self.started()).max(0);
        self.story.push(StoryKind::TurnEnded { session_elapsed_ms: elapsed }, te);
    }

    /// The session's start: the earlier of the registry's and the first event's.
    fn started(&self) -> i64 {
        let first = self.first_ts.unwrap_or(self.main.started_at);
        match self.reg.as_ref().map(|r| r.started_at) {
            Some(s) if s > 0 => s.min(first),
            _ => first,
        }
    }

    /// True when the launch `tool_use_id` runs in the background (declared, acknowledged or seen in the meta).
    fn is_background(&self, tool_use_id: &str) -> bool {
        if self.spawns.get(tool_use_id).map_or(false, |r| r.info.background) {
            return true;
        }
        let key = truncate(tool_use_id, 200);
        self.subs.values().any(|s| s.bg_shape && s.tool_use_id.as_deref() == Some(key.as_str()))
    }

    /// Id and label of the agent that owns a transcript.
    fn agent_label(&self, agent: &str) -> (String, String) {
        if agent == "main" {
            return ("main".to_string(), "Main".to_string());
        }
        let label = self.subs.get(agent).map(|s| s.tracker.role.label.clone()).unwrap_or_default();
        (agent.to_string(), label)
    }

    /// Feeds the timeline ring from one event (spec: «Qué pasó»).
    fn timeline_event(&mut self, agent: &str, ev: &LineEvent, now: i64) {
        let clamp = |ts: i64| if ts <= 0 || ts > now { now } else { ts };
        match ev {
            LineEvent::ToolUse { name, target, ts, spawn, .. } => {
                let (aid, label) = self.agent_label(agent);
                let ts = clamp(*ts);
                if let Some(info) = spawn {
                    // the validated name; another plugin's agent is named whole, so it does not read as one of ours
                    let ty = match info.subagent_type.as_str() {
                        "" => "agent".to_string(),
                        raw => role_for(Some(raw), false).key,
                    };
                    let sum = if info.description.is_empty() {
                        ty
                    } else {
                        format!("{ty} · {}", info.description)
                    };
                    self.timeline.push(ts, TimelineKind::Spawn, &aid, &label, &sum, None);
                    return;
                }
                let Some(target) = target.as_deref().filter(|t| !t.is_empty()) else { return };
                match name.as_str() {
                    "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
                        self.timeline.push(ts, TimelineKind::File, &aid, &label, target, None)
                    }
                    "Bash" | "PowerShell" => {
                        let sum = timeline::command_summary(target);
                        self.timeline.push(ts, TimelineKind::Command, &aid, &label, &sum, None)
                    }
                    _ => {}
                }
            }
            LineEvent::ResultText { tool_use_id, first_line, ts } => {
                // Only the result of a foreground launch is a report, and of the first round.
                let Some(rec) = self.spawns.get(tool_use_id.as_str()) else { return };
                if self.is_background(tool_use_id) || !self.timeline.mark_reported(tool_use_id, 0) {
                    return;
                }
                let key = truncate(tool_use_id, 200);
                let owner = self
                    .subs
                    .iter()
                    .find(|(_, s)| s.tool_use_id.as_deref() == Some(key.as_str()))
                    .map(|(id, s)| (id.clone(), s.tracker.role.label.clone()));
                let (aid, label) = owner.unwrap_or_else(|| {
                    let ty = if rec.info.subagent_type.is_empty() { None } else { Some(rec.info.subagent_type.as_str()) };
                    (format!("spawn:{tool_use_id}"), role_for(ty, false).label)
                });
                self.timeline.push(clamp(*ts), TimelineKind::Report, &aid, &label, first_line, None);
                let to = rec.owner.clone();
                let started = self.subs.get(&aid).filter(|s| s.first_whole).map(|s| s.tracker.started_at);
                let worked = started.map(|started| (clamp(*ts) - started).max(0));
                self.queue_report(aid, to, clamp(*ts), worked, Some(truncate(tool_use_id, 200)));
            }
            LineEvent::Handback { first_line, ts } if agent != "main" => {
                let launch = self.subs.get(agent).and_then(|s| s.tool_use_id.clone());
                let foreground = launch.as_deref().filter(|t| self.spawns.contains_key(*t) && !self.is_background(t));
                let result = foreground.map(|t| self.results.get(t).copied());
                // while it waits for the launch, Main cannot write: that launch will give no result
                let left = result == Some(None) && self.relays.main_wrote_to(agent);
                let Some(sub) = self.subs.get_mut(agent) else { return };
                if let Some(result) = result {
                    // the result of the launch reports the round it was given in
                    let told = result.map_or(!left || (sub.round == 0 && sub.first_whole), |at| match sub.tracker.round_started_at {
                        Some(began) if sub.round > 0 => began < at,
                        _ => sub.round == 0 && (sub.first_whole || clamp(*ts) <= at + BG_EPS_MS),
                    });
                    if told {
                        return;
                    }
                    if sub.round == 0 {
                        // that round is over, so the start of this one is before the part that was read
                        (sub.round, sub.round_whole) = (1, false);
                    }
                }
                let sub = &*sub;
                let key = launch.unwrap_or_else(|| format!("agent:{agent}"));
                if !self.timeline.mark_reported(&key, sub.round) {
                    return;
                }
                let label = sub.tracker.role.label.clone();
                let to = sub
                    .tool_use_id
                    .as_deref()
                    .and_then(|t| self.spawns.get(t))
                    .map(|r| r.owner.clone())
                    .or_else(|| sub.tracker.parent_id.clone())
                    .unwrap_or_else(|| "main".to_string());
                let worked = sub.round_ms(clamp(*ts));
                self.timeline.push(clamp(*ts), TimelineKind::Report, agent, &label, first_line, None);
                self.queue_report(agent.to_string(), to, clamp(*ts), worked, None);
            }
            LineEvent::ApiError { ts } => {
                let (aid, label) = self.agent_label(agent);
                self.timeline.push(clamp(*ts), TimelineKind::Error, &aid, &label, "Error de API", None);
            }
            LineEvent::QuotaRejected { limit_type, resets_at, ts } => {
                let (aid, label) = self.agent_label(agent);
                let sum = timeline::limit_summary(limit_type);
                self.timeline.push(clamp(*ts), TimelineKind::Limit, &aid, &label, &sum, *resets_at);
            }
            LineEvent::Compact { ts } => {
                let (aid, label) = self.agent_label(agent);
                self.timeline.push(clamp(*ts), TimelineKind::Compact, &aid, &label, "Compactó el contexto", None);
            }
            _ => {}
        }
    }

    /// Remembers a delivered report until the next diff (the diff drops it for a first look). `worked`: how long its
    /// round took, when it is known.
    fn queue_report(&mut self, from: String, to: String, at_ms: i64, worked: Option<i64>, tool: Option<String>) {
        self.story.push_tool(
            StoryKind::Handback { from_agent_id: from.clone(), to_agent_id: to.clone(), worked_ms: worked },
            at_ms,
            tool,
        );
        if self.pending_reports.len() < MAX_PENDING_REPORTS {
            self.pending_reports.push((from, to, at_ms));
        }
    }

    fn timeline_view(&self, new_since: Option<i64>) -> TimelineView {
        let cwd = if self.cwd.is_empty() {
            self.reg.as_ref().map(|r| r.cwd.clone()).unwrap_or_default()
        } else {
            self.cwd.clone()
        };
        let mut from: Option<i64> = None;
        if self.tl_truncated {
            from = Some(self.main.started_at);
        }
        for s in self.subs.values().filter(|s| s.tl_truncated) {
            let start = s.tracker.started_at.max(s.since);
            from = Some(from.map_or(start, |f| f.max(start)));
        }
        let label_of = |id: &str| -> Option<String> {
            if id == "main" {
                Some("Main".to_string())
            } else {
                self.subs.get(id).map(|s| s.tracker.role.label.clone())
            }
        };
        self.timeline.view(&self.id, &cwd, &label_of, from, new_since)
    }

    /// Whether a line of that hour was written by this agent. A session made as a copy of another one brings its lines
    /// with their hours, which are older than its file. Without the hour of the file nothing is known.
    fn wrote(&self, agent: &str, ts: i64) -> bool {
        let (born, path) = match self.subs.get(agent) {
            Some(sub) => (&sub.born, &sub.tail.path),
            None if agent == "main" => (&self.born, &self.main_tail.path),
            None => return false,
        };
        born.get_or_init(|| created_ms(path)).is_some_and(|born| born <= ts)
    }

    fn on_event(&mut self, agent: &str, ev: &LineEvent, now: i64) {
        // «Async agent launched…» is the acknowledgement of a launch that went to the background, not a report:
        // settle that before the timeline and the story look at the result.
        if let LineEvent::ResultText { tool_use_id, first_line, .. } = ev {
            if first_line.starts_with(ASYNC_ACK) {
                if let Some(rec) = self.spawns.get_mut(tool_use_id.as_str()) {
                    rec.info.background = true;
                }
                self.results.remove(tool_use_id.as_str());
            }
        }
        self.timeline_event(agent, ev, now);
        let main = agent == "main";
        let clamp = |ts: i64| if ts <= 0 || ts > now { now } else { ts };
        match ev {
            LineEvent::Context { cwd, git_branch } => {
                if self.cwd.is_empty() {
                    if let Some(c) = cwd {
                        self.cwd = c.clone();
                    }
                }
                if main {
                    if let Some(b) = git_branch {
                        self.git_branch = clean_branch(b);
                    }
                }
            }
            LineEvent::ToolDetail { id, detail } if main => {
                self.details.insert(truncate(id, MAX_STR), detail.clone());
            }
            LineEvent::Title(t) if main => self.custom_title = Some(t.clone()),
            LineEvent::AgentName(t) if main => self.agent_name = Some(t.clone()),
            LineEvent::LastPrompt(t) if main => self.last_prompt = Some(t.clone()),
            LineEvent::ToolUse { id, spawn: Some(info), ts, .. } => {
                let key = truncate(id, 200);
                let room = self.spawns.len() < MAX_SPAWNS;
                match self.spawns.get_mut(&key) {
                    // the same line read again
                    Some(rec) if rec.owner == agent => rec.info = info.clone(),
                    Some(rec) => rec.ambiguous = true,
                    None if room => {
                        let rec = SpawnRec { owner: agent.to_string(), info: info.clone(), ambiguous: false };
                        self.spawns.insert(key, rec);
                    }
                    None => {}
                }
                let ty = if info.subagent_type.is_empty() { None } else { Some(info.subagent_type.as_str()) };
                self.story.push_tool(
                    StoryKind::Delegated {
                        from_agent_id: agent.to_string(),
                        to_agent_id: None,
                        to_role: role_for(ty, false).key,
                    },
                    clamp(*ts),
                    Some(truncate(id, 200)),
                );
            }
            LineEvent::ToolUse { name, ts, .. } if name == ASK_TOOL => {
                self.story.push(StoryKind::Question { agent_id: agent.to_string() }, clamp(*ts));
            }
            LineEvent::ApiError { ts } => {
                self.story.push(StoryKind::Error { agent_id: agent.to_string() }, clamp(*ts));
            }
            LineEvent::QuotaRejected { resets_at, ts, .. } => {
                self.story.push(StoryKind::Limit { agent_id: agent.to_string(), resets_at: *resets_at }, clamp(*ts));
            }
            LineEvent::Compact { ts } => {
                self.story.push(StoryKind::Compact { agent_id: agent.to_string() }, clamp(*ts));
            }
            LineEvent::PlanList { items, ts } if main => self.tasks.plan_list(items, clamp(*ts)),
            LineEvent::PlanAdvance { ts } if main => self.tasks.plan_advance(clamp(*ts)),
            LineEvent::PlanMark { done, start, ts } if main => self.tasks.plan_mark(done, *start, clamp(*ts)),
            LineEvent::TodoList { items, ts } if main => self.tasks.todo_write(items, clamp(*ts)),
            LineEvent::TaskCreate { tool_use_id, subject, active_form, ts } => {
                self.tasks.create_pending(tool_use_id, subject.as_deref(), active_form.as_deref(), clamp(*ts))
            }
            LineEvent::TaskUpdate { task_id, status, subject, active_form, ts } => self.tasks.update(
                task_id,
                status.as_deref(),
                subject.as_deref(),
                active_form.as_deref(),
                clamp(*ts),
            ),
            LineEvent::TaskCreated { tool_use_id, task_id } => self.tasks.created(tool_use_id, task_id, now),
            LineEvent::LaunchCall { tool_use_id, ts } => {
                self.launches.reread(agent, tool_use_id);
                self.launch_news |= self.recalled.iter().any(|(_, who, call)| who == agent && call == tool_use_id);
                if self.wrote(agent, *ts) {
                    self.launches.call(agent, tool_use_id, *ts);
                }
            }
            LineEvent::LaunchMarks { tool_use_id, marks, ts } => {
                self.launches.answer(agent, tool_use_id, *ts, marks);
                self.launch_news = true;
            }
            LineEvent::ResultText { tool_use_id, first_line, .. } => {
                self.tasks.result_text(tool_use_id, first_line, now)
            }
            LineEvent::ToolResult { tool_use_id, is_error, ts } => {
                if *is_error {
                    self.tasks.create_failed(tool_use_id);
                }
                if let Some(rec) = self.spawns.get(tool_use_id.as_str()) {
                    if !rec.info.background {
                        self.results.insert(tool_use_id.clone(), clamp(*ts));
                    }
                }
            }
            _ => {}
        }
    }

    /// ADR 0045: who launched the agents whose call is not in what was read. Both have to be here, and their
    /// `.meta.json` has to agree that one is below the other. The call goes first when it is read (`resolve`).
    fn recall_parents(&mut self) {
        for (agent, by) in &self.recalled_parents {
            let Some(depth) = self.subs.get(by).map(|sub| sub.tracker.spawn_depth) else { continue };
            let unknown = |sub: &&mut Sub| sub.meta_path.is_some() && !sub.tracker.parent_known && sub.tracker.spawn_depth > depth;
            if let Some(sub) = self.subs.get_mut(agent).filter(unknown) {
                sub.tracker.parent_id = Some(by.clone());
                sub.tracker.parent_known = true;
            }
        }
    }

    /// The launches that were proven: the ones of Orca, and who launched each agent that Main did not.
    fn save_launches(&mut self, launchers: &mut Launchers, now: i64) {
        if !std::mem::take(&mut self.launch_news) {
            return;
        }
        let nested = |sub: &&Sub| sub.tracker.parent_known && sub.tracker.parent_id.as_deref().is_some_and(|by| by != "main");
        let mut subs: Vec<&Sub> = self.subs.values().filter(nested).collect();
        subs.sort_by_key(|sub| std::cmp::Reverse(sub.tracker.started_at));
        let pair = |sub: &Sub| Some((sub.tracker.id.clone(), sub.tracker.parent_id.clone()?));
        let parents = subs.into_iter().take(launchers::MAX_PARENTS).filter_map(pair).collect();
        // what was saved and the transcripts say in another way
        let claims = self.launches.claims();
        let said = |(mark, who, call): &Launch| claims.iter().any(|c| c.mark == *mark && c.agent == *who && c.call() == call);
        let other = |(agent, by): &(&String, &String)| {
            self.subs.get(*agent).is_some_and(|sub| sub.tracker.parent_known && sub.tracker.parent_id.as_ref() != Some(*by))
        };
        let denied = Denied {
            orca: self.recalled.iter().filter(|launch| !said(launch)).cloned().collect(),
            parents: self.recalled_parents.iter().filter(other).map(|(agent, by)| (agent.clone(), by.clone())).collect(),
        };
        launchers.note(&self.id, &claims, parents, denied, now);
    }

    /// Parents, descriptions and foreground completion from the spawn table.
    fn resolve(&mut self, now: i64) {
        self.recall_parents();
        self.rest_of_another_process();
        let closed = self.closed_at.is_some();
        let Session { subs, spawns, results, story, launch_news, notices, procs, .. } = self;
        for (id, sub) in subs.iter_mut() {
            // a mark of before does not stop what it did afterwards
            if sub.stopped_at.is_some_and(|at| sub.quiet_since(at)) {
                sub.close();
            }
            // one that is alive and quiet has neither: silence says nothing by itself
            let ended = notices.ended_at(id).is_some_and(|at| sub.sign > 0 && sub.sign <= at);
            if ended && (sub.tracker.activity == Activity::Done || !sub.tail.has_new_data()) {
                sub.close();
            }
            let last = if sub.sign > 0 { sub.sign } else { sub.mtime };
            if !closed && sub.tracker.activity != Activity::Done && procs.lost(last) && !sub.tail.has_new_data() {
                sub.lose();
            }
            let Some(t) = sub.tool_use_id.as_ref() else { continue };
            story.resolve_target(t, id);
            let Some(rec) = spawns.get(t) else { continue };
            if rec.ambiguous {
                sub.tracker.parent_id = Some("main".to_string());
                sub.tracker.parent_known = false;
                sub.tracker.asked_model = None;
            } else if rec.owner != *id {
                if sub.tracker.parent_id.as_deref() != Some(rec.owner.as_str()) {
                    sub.tracker.parent_id = Some(rec.owner.clone());
                    *launch_news = true;
                }
                sub.tracker.parent_known = true;
                sub.tracker.asked_model.clone_from(&rec.info.model);
            }
            if sub.tracker.description.is_none() && !rec.info.description.is_empty() {
                sub.tracker.description = Some(rec.info.description.clone());
            }
            // it ends the round it was given in and no later one, also when the start of the one in course was not read
            let ended = results.get(t).is_some_and(|at| match sub.tracker.round_started_at {
                Some(began) if sub.round > 0 => began < *at && sub.quiet_since(*at),
                _ => sub.round == 0 && (sub.first_whole || sub.quiet_since(*at)),
            });
            if ended && !sub.bg_shape {
                sub.aged = false;
                sub.tracker.mark_done(now);
            }
        }
    }

    fn add_sub(&mut self, sf: SubFiles, mode: SubRead, now: i64, max_initial: u64, announced: bool) {
        let id = sf.agent_id.clone();
        let mut tracker = AgentTracker::new(&id, false, now);
        let live = mode == SubRead::Live;
        let parse = mode != SubRead::Skip;
        let tail = TailReader::new(
            &sf.path,
            if parse { StartAt::LastBytes(max_initial) } else { StartAt::End },
        );
        tracker.tokens.partial = tail.truncated_start || !parse;
        let tl_truncated = tail.truncated_start;
        if tl_truncated {
            self.tasks.set_partial();
            self.story.set_partial();
        }
        if !live {
            // old: its times are the file's, never «now»
            tracker.started_at = sf.mtime_ms;
            tracker.last_activity_at = sf.mtime_ms;
            tracker.activity_since = sf.mtime_ms;
        }
        let mut sub = Sub::new(tracker, tail, sf.mtime_ms, announced);
        if let Some(mp) = &sf.meta_path {
            apply_meta(&mut sub, mp);
        }
        if mode == SubRead::Skip {
            (sub.skipped, sub.first_whole) = (true, false);
            sub.finish();
        }
        self.subs.insert(id.clone(), sub);
        if parse {
            if tl_truncated {
                // its first line is not in the part that is read
                self.cheap_start(&id);
            }
            let any = self.read_agent(&id, now);
            if let Some(s) = self.subs.get_mut(&id).filter(|s| s.tl_truncated && s.since == 0) {
                // no line of the part has a usable hour: none of its time was read
                s.since = s.tracker.last_activity_at;
            }
            if mode == SubRead::Finished {
                if let Some(s) = self.subs.get_mut(&id) {
                    // bytes without a complete line (one longer than its part): as if it had not been read
                    s.skipped = !any && s.tail.offset > 0;
                    s.tracker.tokens.partial |= s.skipped;
                    s.aged = s.tracker.activity != Activity::Done;
                    s.finish();
                }
            }
        } else {
            self.resolve(now);
        }
    }

    /// Start of a file that was not parsed from its first line: the later of its first timestamp and its creation time
    /// (the head can carry context hours older than the real start), each only if in `(0, mtime]`;
    /// else its mtime. Never later than the mtime, never «now».
    fn cheap_start(&mut self, id: &str) {
        let Some(s) = self.subs.get_mut(id) else { return };
        let m = s.mtime;
        let ok = |t: &i64| *t > 0 && *t <= m;
        let start = first_ts(&s.tail.path, HEAD_TS_BYTES)
            .filter(ok)
            .into_iter()
            .chain(created_ms(&s.tail.path).filter(ok))
            .max()
            .unwrap_or(m);
        s.tracker.started_at = start;
    }

    /// ADR 0041: what a finished subagent that is not parsed can say for little: its start, its model, and whether it
    /// ended or has a message to answer. Its tokens stay unknown.
    fn glance(&mut self, id: &str) {
        self.cheap_start(id);
        let Some(s) = self.subs.get_mut(id) else { return };
        let mut tail = TailReader::new(&s.tail.path, StartAt::LastBytes(GLANCE_BYTES));
        let lines = tail.read_new().unwrap_or_default();
        let mut end = Sub::new(AgentTracker::new(id, false, s.mtime), tail, s.mtime, true);
        for line in lines {
            for ev in parse_into(&line, &mut ParseStats::default()) {
                end.hear(&ev, &line, s.mtime, self.silence_ms);
                end.tracker.apply(&ev, s.mtime);
            }
        }
        (s.asked, s.open) = (end.asked, end.open);
        if end.sign > 0 {
            s.sign = end.sign;
        }
        s.aged = end.tracker.activity != Activity::Done;
        s.tracker.model = end.tracker.model;
    }

    /// Parses the newest finished subagents that were skipped (up to `keep`), splitting a byte budget among them, and
    /// takes a glance at the rest of the ones that are shown. Called only once the session is kept.
    fn hydrate_finished(&mut self, keep: usize, max_initial: u64, now: i64) {
        let mut skipped: Vec<&Sub> = self.subs.values().filter(|s| s.skipped).collect();
        skipped.sort_by(|a, b| finished_order(a, b));
        // one that cannot be opened leaves its place, and its bytes, to the next
        let (needs, chosen): (Vec<u64>, Vec<String>) = skipped
            .into_iter()
            .filter_map(|s| {
                let len = File::open(&s.tail.path).and_then(|f| f.metadata()).ok()?.len();
                Some((len.min(max_initial), s.tracker.id.clone()))
            })
            .take(keep)
            .unzip();
        // the newest ones go first: recent ones, already read, take places too
        let read = self.subs.values().filter(|s| s.tracker.activity == Activity::Done && !s.skipped).count();
        let (seen, archived) = needs.split_at(keep.saturating_sub(read).min(needs.len()));
        let total = max_initial.saturating_mul(DONE_PARSE_BUDGET_FACTOR);
        let mut parts = split_bytes(seen, total);
        parts.extend(split_bytes(archived, total - parts.iter().sum::<u64>()));
        for ((id, part), need) in chosen.into_iter().zip(parts).zip(needs) {
            if part == 0 && need > 0 {
                continue;
            }
            let Some(sub) = self.subs.remove(&id) else { continue };
            let sf = SubFiles { agent_id: id, path: sub.tail.path, meta_path: sub.meta_path, mtime_ms: sub.mtime };
            self.add_sub(sf, SubRead::Finished, now, part, sub.announced);
        }
        let mut rest: Vec<&Sub> = self.subs.values().filter(|s| s.skipped).collect();
        rest.sort_by(|a, b| finished_order(a, b));
        let rest: Vec<String> = rest.into_iter().map(|s| s.tracker.id.clone()).collect();
        for (n, id) in rest.iter().enumerate() {
            if n < PEOPLE_MAX {
                self.glance(id);
            } else {
                self.cheap_start(id);
            }
        }
        self.resolve(now);
    }

    fn read_agent(&mut self, agent: &str, now: i64) -> bool {
        let lines = if agent == "main" {
            self.main_tail.read_new().unwrap_or_default()
        } else {
            match self.subs.get_mut(agent) {
                Some(s) => s.tail.read_new().unwrap_or_default(),
                None => return false,
            }
        };
        let path = if agent == "main" {
            Some(self.main_path.clone())
        } else {
            self.subs.get(agent).map(|s| s.tail.path.clone())
        };
        let mtime = path.as_deref().and_then(mtime_ms);
        if let Some(m) = mtime {
            self.newest_mtime = self.newest_mtime.max(m);
            if let Some(s) = self.subs.get_mut(agent) {
                s.mtime = m;
            }
        }
        let any = !lines.is_empty();
        self.ingest(agent, lines, now, mtime.unwrap_or(0));
        any
    }

    fn load_title_json(&mut self) {
        let p = self.session_dir.join("custom-title.json");
        if let Ok(b) = std::fs::read(&p) {
            if let Ok(t) = serde_json::from_slice::<TitleJson>(&b) {
                if let Some(t) = t.custom_title.filter(|t| !t.is_empty()) {
                    self.custom_title = Some(truncate(&t, 200));
                }
            }
        }
    }

    fn refresh_mtime(&mut self) {
        let mut newest = self.newest_mtime;
        if let Some(m) = mtime_ms(&self.main_path) {
            newest = newest.max(m);
        }
        for s in self.subs.values() {
            if let Some(m) = mtime_ms(&s.tail.path) {
                newest = newest.max(m);
            }
        }
        self.newest_mtime = newest;
    }

    /// Name the user gave the session: never the last prompt. `None` when there is none.
    fn display_name(&self) -> Option<String> {
        if let Some(n) = self.reg.as_ref().and_then(|r| r.name.clone()) {
            return Some(n);
        }
        if let Some(t) = self.custom_title.as_ref().filter(|t| !t.is_empty()) {
            return Some(t.clone());
        }
        self.agent_name.as_ref().filter(|t| !t.is_empty()).cloned()
    }

    fn title(&self) -> String {
        if let Some(n) = self.reg.as_ref().and_then(|r| r.name.clone()) {
            return n;
        }
        if let Some(t) = self.custom_title.as_ref().filter(|t| !t.is_empty()) {
            return t.clone();
        }
        if let Some(t) = self.agent_name.as_ref().filter(|t| !t.is_empty()) {
            return t.clone();
        }
        if let Some(t) = self.last_prompt.as_ref().filter(|t| !t.is_empty()) {
            return truncate(t, 40);
        }
        self.project()
    }

    /// Title safe to leave the window (notifications, logs): never the last prompt.
    fn notify_title(&self) -> String {
        self.display_name().unwrap_or_else(|| self.project())
    }

    fn project(&self) -> String {
        let cwd = if self.cwd.is_empty() {
            self.reg.as_ref().map(|r| r.cwd.as_str()).unwrap_or("")
        } else {
            self.cwd.as_str()
        };
        project_name(cwd, &self.slug)
    }

    /// Highest mtime among finished subagents that wrote after Main closed its turn.
    fn last_bg_done(&self) -> Option<i64> {
        let te = self.main.turn_ended_at?;
        self.subs
            .values()
            .filter(|s| s.tracker.activity == Activity::Done && s.mtime > te + BG_EPS_MS)
            .map(|s| s.mtime)
            .max()
    }

    /// A subagent still working (or erroring) keeps Main's closed turn from counting.
    fn subs_blocking(&self) -> bool {
        self.subs
            .values()
            .any(|s| s.tracker.activity.is_working() || s.tracker.activity == Activity::Error)
    }

    /// A message to a finished subagent holds Main's closed turn for a moment: until then its answer may be on its way.
    fn unanswered_until(&self) -> Option<i64> {
        self.subs.values().filter_map(|s| s.asked).max().map(|asked| asked + ANSWER_MS)
    }

    /// What the session is waiting on the user for, in precedence order.
    fn wait(&self, now: i64, finished_max_ms: i64) -> Option<WaitInfo> {
        if self.closed_at.is_some() {
            return None;
        }
        if let Some(since) = self
            .main
            .pending
            .iter()
            .filter(|p| p.name == ASK_TOOL)
            .map(|p| p.ts)
            .min()
        {
            return Some(WaitInfo { reason: WaitReason::Question, since });
        }
        if let Some(te) = self.main.turn_ended_at {
            if self.subs_blocking() || self.unanswered_until().is_some_and(|until| now < until) {
                return None;
            }
            let since = match self.last_bg_done() {
                Some(m) if now >= m + BG_SETTLE_MS => m,
                Some(_) => return None,
                None => te,
            };
            if now - since >= finished_max_ms {
                return None;
            }
            return Some(WaitInfo { reason: WaitReason::Finished, since });
        }
        let reg_waiting = self.reg.as_ref().and_then(|r| r.status.as_deref()) == Some("waiting");
        if reg_waiting {
            // S14: the registry can say «waiting» a moment before the `AskUserQuestion` line is
            // read. Without a pending call, give the transcript a short grace (no flash of «Permiso»).
            if let Some(end) = self.perm_grace_end() {
                if now < end && now >= end - PERM_GRACE_MS {
                    return None;
                }
            }
            let since = self.permission_since().unwrap_or(self.main.last_activity_at);
            return Some(WaitInfo { reason: WaitReason::Permission, since });
        }
        None
    }

    /// Since when Main asks for a permission: the hour of the registry's status, since a call can be pending for long
    /// before it asks (an agent in the foreground). Without a good one, the oldest pending call. A call of Main that
    /// started after that hour wins over it, unless the calls say who waits.
    fn permission_since(&self) -> Option<i64> {
        let call = self.main.pending.iter().map(|p| p.ts).min();
        let Some(reg) = self.reg.as_ref() else { return call };
        let good = |at: i64, read: i64| at > 0 && at <= read + REG_AHEAD_MS;
        // judged and capped by its first read: a later one must not give another `since` to the same wait
        let asked = Some(reg.status_updated_at).filter(|at| good(*at, reg.status_read_at));
        let capped = |at: i64| at.min(reg.status_read_at);
        // an agent can ask while Main goes on with its calls, and the registry keeps the hour for the next one in line
        if let Some(since) = asked.and_then(|at| self.waited_since(at, capped(at))) {
            return Some(since);
        }
        let hour = match call {
            Some(call) => asked.filter(|at| *at >= call).map(capped),
            None => {
                // nothing that the process says is older than it
                let began = if reg.began_at > 0 { reg.began_at } else { self.started() };
                let updated = || Some(reg.updated_at).filter(|at| good(*at, reg.read_at));
                asked.filter(|at| *at >= began).map(capped).or_else(|| updated().map(|at| at.min(reg.read_at)))
            }
        };
        hour.or(call)
    }

    /// Since when the permission under the status of `hour` is waited for, when the calls say it: `shown` while the
    /// agent that asked then goes on waiting. If that call ended and the status did not move, the one that waits was
    /// already open: the only one there was, since it was ready.
    fn waited_since(&self, hour: i64, shown: i64) -> Option<i64> {
        // a launch is not asking: its agent is
        let launch = |call: &Call| self.subs.values().any(|sub| sub.tool_use_id.as_deref() == Some(call.id.as_str()));
        let askers = self.calls.askers(hour, launch);
        let first = *askers.first()?;
        // of the calls of one message, approving one does not say that another was not the one that asked
        if askers.iter().all(|call| call.agent == first.agent) && askers.iter().any(|call| self.goes_on(call)) {
            // for one of Main, what there is without this holds
            return (first.agent != "main").then_some(shown);
        }
        if askers.iter().any(|call| call.id != first.id) {
            return None;
        }
        let mut done = first;
        loop {
            let end = done.end?;
            let mut open = self.calls.0.iter().filter(|call| {
                call.open_at(end) && !launch(call) && (call.end.is_some() || self.goes_on(call))
            });
            let next = open.next()?;
            if open.any(|other| other.id != next.id) {
                return None;
            }
            if self.goes_on(next) {
                // nobody who still waits under this status asked before it
                let (ready, read_at) = self.calls.ready(next, end, hour);
                return Some(if ready <= hour { shown } else { ready.min(read_at) });
            }
            done = next;
        }
    }

    /// Whether that call still waits for its result.
    fn goes_on(&self, call: &Call) -> bool {
        if call.agent == "main" {
            return self.main.pending.iter().any(|p| p.id == call.id);
        }
        // one that is Done only because its file is old can still be waiting
        self.subs.get(&call.agent).is_some_and(|sub| {
            (sub.tracker.activity != Activity::Done || sub.aged) && sub.open.contains(&call.id)
        })
    }

    /// S14: when the grace of a registry «waiting» without a pending call ends
    /// (`updatedAt + PERM_GRACE_MS`). None with a pending call or without a usable `updatedAt`.
    fn perm_grace_end(&self) -> Option<i64> {
        let reg = self.reg.as_ref()?;
        if reg.status.as_deref() != Some("waiting") || !self.main.pending.is_empty() || reg.updated_at <= 0 {
            return None;
        }
        Some(reg.updated_at.saturating_add(PERM_GRACE_MS))
    }

    /// S14: the instant the grace ends while it is still running (for `next_deadline_ms`).
    fn perm_grace_deadline(&self, now: i64) -> Option<i64> {
        if self.closed_at.is_some() || self.main.turn_ended_at.is_some() {
            return None;
        }
        self.perm_grace_end().filter(|end| now < *end && now >= *end - PERM_GRACE_MS)
    }

    /// The registry says that its process is gone.
    fn process_gone(&mut self, now: i64) {
        if self.closed_at.is_none() {
            self.refresh_mtime();
            self.closed_mark = self.last_seen().max(self.newest_mtime);
            self.closed_at = Some(now);
        }
    }

    /// Main is in the middle of a turn. An error passes, and then it goes on.
    fn main_at_work(&self) -> bool {
        let error = self.main.activity == Activity::Error && self.main.turn_ended_at.is_none();
        self.main.activity.is_working() || error || !self.main.pending.is_empty()
    }

    /// What Main was doing ended with its process.
    fn rest(&mut self) {
        if self.main_at_work() {
            self.main.rest(self.main.last_activity_at);
        }
    }

    /// The process that has the session began after the last thing Main did: it did it in another one, which left it.
    /// With two live processes in the registry, `began_at` is the one of the older.
    fn rest_of_another_process(&mut self) {
        let began_at = self.reg.as_ref().map_or(0, |reg| reg.began_at);
        let of_another = self.closed_at.is_none() && began_at > self.main.last_activity_at + BG_EPS_MS;
        if of_another && self.main_at_work() && !self.main_tail.has_new_data() {
            self.rest();
        }
    }

    /// When a finished wait expires (None when not applicable).
    fn finished_deadline(&self, now: i64, fm: i64) -> Option<i64> {
        match self.wait(now, i64::MAX) {
            Some(WaitInfo { reason: WaitReason::Finished, since }) => Some(since + fm),
            _ => None,
        }
    }

    /// Read-only detail behind a wait: the questions or the pending tool call.
    fn wait_detail(&self, wait: &Option<WaitInfo>) -> Option<WaitDetail> {
        let w = wait.as_ref()?;
        match w.reason {
            WaitReason::Question => {
                let p = self.main.pending.iter().filter(|p| p.name == ASK_TOOL).min_by_key(|p| p.ts)?;
                match self.details.get(&p.id) {
                    Some(ToolDetail::Questions(q)) => Some(WaitDetail::Questions { questions: q.clone() }),
                    _ => None,
                }
            }
            WaitReason::Permission => {
                let p = self.main.pending.iter().min_by_key(|p| p.ts)?;
                match self.details.get(&p.id) {
                    Some(ToolDetail::Command { text, truncated }) => Some(WaitDetail::Tool {
                        tool: p.name.clone(),
                        command: Some(text.clone()),
                        target: None,
                        truncated: *truncated,
                    }),
                    _ => Some(WaitDetail::Tool {
                        tool: p.name.clone(),
                        command: None,
                        truncated: p.target.as_ref().map_or(false, |t| t.chars().count() >= MAX_STR),
                        target: p.target.clone(),
                    }),
                }
            }
            WaitReason::Finished => None,
        }
    }

    /// S13: id of the oldest pending question while the wait is a question.
    fn wait_tool_use_id(&self, wait: &Option<WaitInfo>) -> Option<String> {
        match wait {
            Some(WaitInfo { reason: WaitReason::Question, .. }) => self
                .main
                .pending
                .iter()
                .filter(|p| p.name == ASK_TOOL)
                .min_by_key(|p| p.ts)
                .map(|p| p.id.clone()),
            _ => None,
        }
    }

    /// What tells this wait from the next one with the same reason. Empty while it is not known: the registry can say
    /// «waiting» before the call is read.
    fn wait_calls(&self, reason: WaitReason) -> Vec<String> {
        match reason {
            WaitReason::Question => {
                self.main.pending.iter().filter(|p| p.name == ASK_TOOL).map(|p| p.id.clone()).collect()
            }
            WaitReason::Finished => self.main.turn_ended_at.map(|at| format!("turn:{at}")).into_iter().collect(),
            WaitReason::Permission => self.permission_calls(),
        }
    }

    /// Every pending call that can be asking for the permission: the ones of Main and, in the place of a launch, the ones
    /// of the agent it waits for.
    fn permission_calls(&self) -> Vec<String> {
        let mut calls = Vec::new();
        let mut entered: HashSet<&str> = HashSet::new();
        let mut left: Vec<_> = self.main.pending.iter().collect();
        while let Some(p) = left.pop() {
            match self.subs.iter().find(|(_, sub)| sub.tool_use_id.as_deref() == Some(p.id.as_str())) {
                Some((id, sub)) if entered.insert(id) => left.extend(&sub.tracker.pending),
                Some(_) => {}
                None => calls.push(p.id.clone()),
            }
        }
        calls
    }

    fn calls_of_agents(&self, reason: WaitReason) -> Vec<String> {
        let agents = self.subs.values().filter(|sub| reason == WaitReason::Permission && sub.tracker.activity != Activity::Done);
        agents.flat_map(|sub| &sub.tracker.pending).map(|p| p.id.clone()).collect()
    }

    /// When a pending background-settle turns into «Finished» (None when not applicable).
    fn settle_deadline(&self) -> Option<i64> {
        if self.closed_at.is_some() || self.main.turn_ended_at.is_none() || self.subs_blocking() {
            return None;
        }
        self.last_bg_done().map(|m| m + BG_SETTLE_MS).max(self.unanswered_until())
    }

    fn status(&self, wait: &Option<WaitInfo>) -> SessionStatus {
        if self.closed_at.is_some() {
            return SessionStatus::Closed;
        }
        if wait.is_some() {
            return SessionStatus::Waiting;
        }
        if self.main.activity.is_working() || self.subs.values().any(|s| s.tracker.activity.is_working()) {
            return SessionStatus::Working;
        }
        SessionStatus::Idle
    }

    /// Latest sign of life. The file's mtime says nothing by itself: the desktop app appends lines without a
    /// time when it reopens a session. So it counts only while no timed event has been seen; after that, the
    /// newest real content (`content_at`) and any agent's last activity.
    fn last_seen(&self) -> i64 {
        if self.content_at <= 0 {
            return self.newest_mtime;
        }
        std::iter::once(self.content_at)
            .chain(std::iter::once(self.main.last_activity_at))
            .chain(self.subs.values().map(|s| s.tracker.last_activity_at))
            .max()
            .unwrap_or(0)
    }

    /// After reading a session found in use: keep it only if it really shows life (real activity inside the
    /// window), waits on the user, or the registry says it is busy.
    fn keep_after_read(&self, now: i64, window: i64, fm: i64) -> bool {
        self.last_seen() >= now - window
            || self.wait(now, fm).is_some()
            || self.reg.as_ref().map_or(false, registry_busy)
    }

    /// «Vieja» (S4b): closed and question/permission waits never are; otherwise
    /// no process (Mtime source with the registry in use) or quiet for `stale_ms`.
    fn stale(
        &self,
        now: i64,
        wait: &Option<WaitInfo>,
        status: SessionStatus,
        stale_ms: i64,
        registry_ok: bool,
    ) -> Option<StaleReason> {
        if self.closed_at.is_some() {
            return None;
        }
        if matches!(wait, Some(w) if w.reason != WaitReason::Finished) {
            return None;
        }
        if registry_ok && self.source == SessionSource::Mtime && status != SessionStatus::Working {
            return Some(StaleReason::NoProcess);
        }
        if now - self.last_seen() >= stale_ms {
            return Some(StaleReason::Quiet);
        }
        None
    }

    /// Header (agents empty) plus the agents shown on the floor.
    /// Every agent goes, and past `PEOPLE_MAX` the finished ones that matter least stay (ADR 0041).
    fn views(&self, cfg: &Config, now: i64, registry_ok: bool) -> (SessionView, Vec<AgentView>) {
        let mut agents = vec![self.main.view()];
        let mut active: Vec<AgentView> = Vec::new();
        let mut done: Vec<&Sub> = Vec::new();
        for s in self.subs.values() {
            if s.tracker.activity == Activity::Done {
                done.push(s);
            } else {
                active.push(s.tracker.view());
            }
        }
        done.sort_by(|a, b| finished_order(a, b));
        let keep = PEOPLE_MAX.saturating_sub(active.len());
        let archived = done.len().saturating_sub(keep) as u32;
        done.truncate(keep);
        active.extend(done.into_iter().map(|s| s.tracker.view()));
        active.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
        agents.extend(active);
        let last = std::iter::once(self.main.last_activity_at)
            .chain(self.subs.values().map(|s| s.tracker.last_activity_at))
            .max()
            .unwrap_or(0);
        let started = self.started();
        let cwd = if self.cwd.is_empty() {
            self.reg.as_ref().map(|r| r.cwd.clone()).unwrap_or_default()
        } else {
            self.cwd.clone()
        };
        let mut active_teams: Vec<String> = Vec::new();
        for a in agents.iter().skip(1) {
            if let Some(t) = a.role.team.as_ref() {
                if !active_teams.contains(t) {
                    active_teams.push(t.clone());
                }
            }
        }
        active_teams.sort_by_key(|t| team_order(t));
        if active_teams.is_empty() {
            active_teams.push("general".into());
        }
        let wait = self.wait(now, cfg.finished_max_ms());
        let wait_detail = self.wait_detail(&wait);
        let wait_tool_use_id = self.wait_tool_use_id(&wait);
        let status = self.status(&wait);
        let stale = self.stale(now, &wait, status, cfg.stale_after_ms(), registry_ok);
        let mut by_start: Vec<&Sub> = self.subs.values().collect();
        by_start.sort_by(|a, b| {
            a.tracker.started_at.cmp(&b.tracker.started_at).then_with(|| a.tracker.id.cmp(&b.tracker.id))
        });
        let steps: Vec<SubStep> = by_start
            .iter()
            .map(|s| {
                let done = s.tracker.activity == Activity::Done;
                SubStep {
                    id: s.tracker.id.clone(),
                    label: s.tracker.description.clone().or_else(|| Some(s.tracker.role.label.clone())),
                    done,
                    started_at: Some(s.tracker.started_at),
                    done_at: if done { Some(s.tracker.activity_since) } else { None },
                }
            })
            .collect();
        let mut tasks = self.tasks.view(&steps);
        if let Some(t) = tasks.as_mut() {
            if t.source == TaskSource::Subagents {
                t.updated_at = last;
                t.closed_at = self.main.turn_ended_at;
            }
            // background work keeps the list open even if Main closed its turn
            if self.subs_blocking() {
                t.closed_at = None;
            }
        }
        let mut totals: BTreeMap<String, RoleTotal> = BTreeMap::new();
        let mut skill_sets: BTreeMap<String, std::collections::BTreeSet<String>> = BTreeMap::new();
        for s in self.subs.values() {
            let key = s.tracker.role.key.clone();
            let t = totals.entry(key.clone()).or_insert_with(|| RoleTotal {
                key,
                calls: 0,
                done_worked_ms: 0,
                counted_tenths: 0,
                tokens_partial: false,
                skills: Vec::new(),
            });
            t.calls += 1;
            skill_sets.entry(t.key.clone()).or_default().extend(s.tracker.skills.iter().cloned());
            t.counted_tenths = t.counted_tenths.saturating_add(s.tracker.tokens.counted_tenths());
            t.tokens_partial |= s.tracker.tokens.partial;
            // the rounds that are over, also of one that works again: only what was read, and never a gap
            t.done_worked_ms += s.done_ms();
        }
        for (key, set) in skill_sets {
            if let Some(t) = totals.get_mut(&key) {
                t.skills = set.into_iter().take(crate::reducer::SKILLS_CAP).collect();
            }
        }
        let counted_tenths = self
            .subs
            .values()
            .fold(self.main.tokens.counted_tenths(), |acc, s| acc.saturating_add(s.tracker.tokens.counted_tenths()));
        let tokens_partial = self.main.tokens.partial || self.subs.values().any(|s| s.tracker.tokens.partial);
        let header = SessionView {
            id: self.id.clone(),
            title: self.title(),
            display_name: self.display_name(),
            project: self.project(),
            cwd,
            git_branch: self.git_branch.clone(),
            status,
            wait,
            wait_detail,
            wait_tool_use_id,
            source: self.source,
            started_at: started,
            last_activity_at: last,
            agents: Vec::new(),
            archived_done: archived,
            active_teams,
            timeline_rev: self.timeline.rev,
            stale,
            counted_tenths,
            tokens_partial,
            tasks,
            story_rev: self.story.rev(),
            role_totals: totals.into_values().collect(),
            context: crate::context::context_view(self.main.tokens.context, self.main.model.as_deref()),
            tool: claude_tool(),
            place_id: None,
            launched_by: None,
            provider: None,
        };
        (header, agents)
    }

    /// Turns the events staged while reading into numbered story entries.
    fn commit_story(&mut self) {
        let Session { story, subs, relays, .. } = self;
        for (message, at) in relays.settle(subs) {
            story.push(message, at);
        }
        story.commit(&|tool| {
            subs.iter()
                .find(|(_, s)| s.tool_use_id.as_deref() == Some(tool))
                .map(|(id, s)| (id.clone(), (!s.tl_truncated && (s.first_whole || s.skipped)).then_some(s.tracker.started_at)))
        });
    }

    fn diff(&mut self, cfg: &Config, now: i64, registry_ok: bool, hidden: bool, delta: &mut Delta) {
        self.commit_story();
        if hidden {
            // dismissed by hand: out of the UI until it shows new activity
            self.pending_reports.clear();
            self.story.skip_emitted();
            if self.emitted.take().is_some() {
                delta.sessions_removed.push(self.id.clone());
            }
            return;
        }
        let (header, visible) = self.views(cfg, now, registry_ok);
        let prev = self.emitted.take();
        let mut agents = HashMap::new();
        match prev {
            None => {
                // first look at the session: old reports and story are history, not news
                self.pending_reports.clear();
                self.story.skip_emitted();
                delta.sessions_upserted.push(header.clone());
                for a in &visible {
                    delta.agents_upserted.push((self.id.clone(), a.clone()));
                    agents.insert(a.id.clone(), a.clone());
                }
                for s in self.subs.values_mut() {
                    s.announced = true;
                }
            }
            Some(p) => {
                if p.header != header {
                    delta.sessions_upserted.push(header.clone());
                }
                for a in &visible {
                    let known = p.agents.get(&a.id);
                    if known != Some(a) {
                        delta.agents_upserted.push((self.id.clone(), a.clone()));
                    }
                    let team_of = |id: &str| -> Option<String> {
                        visible.iter().find(|v| v.id == id).and_then(|v| v.role.team.clone())
                    };
                    if let Some(k) = known {
                        // a round can begin and end between two looks
                        let ended = k.activity != Activity::Done || k.round_started_at != a.round_started_at;
                        if a.id != "main" && ended && a.activity == Activity::Done {
                            let to = a.parent_id.clone().unwrap_or_else(|| "main".into());
                            let team = a.role.team.clone();
                            delta.handoffs.push(Handoff {
                                session_id: self.id.clone(),
                                kind: HandoffKind::Return,
                                from_agent_id: a.id.clone(),
                                to_team: if to == "main" { None } else { team_of(&to) },
                                to_agent_id: to,
                                from_team: team.clone(),
                                relay_from_agent_id: None,
                                at_ms: a.activity_since,
                            });
                            if let Some(t) = team {
                                self.last_return = Some((a.id.clone(), t, a.activity_since));
                            }
                        }
                    }
                    if known.is_none() {
                        if let Some(s) = self.subs.get_mut(&a.id) {
                            if !s.announced {
                                let from = a.parent_id.clone().unwrap_or_else(|| "main".into());
                                delta.spawned.push(Spawn {
                                    session_id: self.id.clone(),
                                    agent_id: a.id.clone(),
                                    from_agent_id: from.clone(),
                                });
                                let to_team = a.role.team.clone();
                                let window = cfg.relay_window_seconds as i64 * 1000;
                                let relay = match (&self.last_return, &to_team) {
                                    (Some((rid, rteam, rat)), Some(tt))
                                        if from == "main"
                                            && rteam != tt
                                            && a.started_at >= *rat
                                            && a.started_at - *rat <= window =>
                                    {
                                        Some(rid.clone())
                                    }
                                    _ => None,
                                };
                                delta.handoffs.push(Handoff {
                                    session_id: self.id.clone(),
                                    kind: HandoffKind::Spawn,
                                    from_team: if from == "main" { None } else { team_of(&from) },
                                    from_agent_id: from,
                                    to_agent_id: a.id.clone(),
                                    to_team,
                                    relay_from_agent_id: relay,
                                    at_ms: a.started_at,
                                });
                            }
                            s.announced = true;
                        }
                    }
                    agents.insert(a.id.clone(), a.clone());
                }
                for id in p.agents.keys() {
                    if !agents.contains_key(id) {
                        delta.agents_removed.push((self.id.clone(), id.clone()));
                    }
                }
            }
        }
        delta.story.extend(self.story.take_new());
        for (from, to, at_ms) in std::mem::take(&mut self.pending_reports) {
            self.report_seq += 1;
            delta.reports.push(ReportEvent {
                session_id: self.id.clone(),
                from_agent_id: from,
                to_agent_id: to,
                seq: self.report_seq,
                at_ms,
            });
        }
        self.emitted = Some(Emitted { header, agents });
    }
}

enum Class {
    Registry,
    Title { sid: String },
    Main { slug: String, sid: String },
    Meta { sid: String, agent: String, path: PathBuf },
    Sub { slug: String, sid: String },
}

fn unify(p: &Path) -> String {
    let s = p.to_string_lossy().replace('/', "\\");
    s.strip_prefix("\\\\?\\").map(str::to_string).unwrap_or(s)
}

fn strip_dir<'a>(file: &'a str, dir: &str) -> Option<&'a str> {
    let dir = dir.trim_end_matches('\\');
    if file.len() > dir.len() + 1
        && file.is_char_boundary(dir.len())
        && file[..dir.len()].eq_ignore_ascii_case(dir)
        && file.as_bytes()[dir.len()] == b'\\'
    {
        Some(&file[dir.len() + 1..])
    } else {
        None
    }
}

pub struct Office {
    cfg: Config,
    probe: Box<dyn ProcessProbe>,
    sessions: BTreeMap<String, Session>,
    registry: HashMap<String, RegistryEntry>,
    removed: Vec<String>,
    error: Option<String>,
    last_scan_ms: i64,
    last_now: i64,
    /// Stale candidates read and dropped: id -> newest mtime seen.
    rejected: HashMap<String, i64>,
    /// The live processes of each session in the registry.
    holders: HashMap<String, Vec<Proc>>,
    /// By pid of the live processes, the hour of status each one has and when it was first read.
    status_reads: HashMap<u32, StatusRead>,
    /// What is remembered of the sessions that are not here, or that came back by their file.
    left: HashMap<String, Left>,
    /// The session registry is on and its folder exists (enables «sin proceso»).
    registry_ok: bool,
    /// Sessions the user dismissed by hand (Fase 1).
    dismissals: Dismissals,
    /// Who launched each agent, saved beside them.
    launchers: Launchers,
}

impl Office {
    pub fn new(cfg: Config, probe: Box<dyn ProcessProbe>) -> Office {
        Office {
            cfg,
            probe,
            sessions: BTreeMap::new(),
            registry: HashMap::new(),
            removed: Vec::new(),
            error: None,
            last_scan_ms: 0,
            last_now: 0,
            rejected: HashMap::new(),
            holders: HashMap::new(),
            status_reads: HashMap::new(),
            left: HashMap::new(),
            registry_ok: false,
            dismissals: Dismissals::default(),
            launchers: Launchers::default(),
        }
    }

    /// Installs the list of dismissed sessions (load it before `initial_scan`). The launches are saved beside it, if
    /// that folder is written.
    pub fn set_dismissals(&mut self, d: Dismissals) {
        let beside = |(file, writable): (&Path, bool)| Launchers::load(file.with_file_name(launchers::FILE_NAME), writable);
        self.launchers = d.file().map(beside).unwrap_or_default();
        self.dismissals = d;
    }

    /// A dismissed session stays out of the UI while it shows no activity newer than the one it had.
    fn is_hidden(&self, s: &Session) -> bool {
        self.dismissals.get(&s.id).map_or(false, |d| s.last_seen() <= d.mark)
    }

    /// Makes the next `poll` rescan the claude dir (used when watched dirs appear late).
    pub fn request_rescan(&mut self) {
        self.last_scan_ms = i64::MIN / 2;
    }

    pub fn config(&self) -> &Config {
        &self.cfg
    }

    /// Lends both at once to the Codex host: this `Office` stays the only owner of `dismissed.json`.
    pub fn config_and_dismissals(&mut self) -> (&Config, &mut Dismissals) {
        (&self.cfg, &mut self.dismissals)
    }

    pub fn dismissals(&self) -> &Dismissals {
        &self.dismissals
    }

    pub fn parse_stats(&self) -> ParseStats {
        let mut t = ParseStats::default();
        for s in self.sessions.values() {
            t.malformed += s.stats.malformed;
            t.oversized += s.stats.oversized + s.main_tail.stats.oversized;
        }
        t
    }

    fn projects_dir(&self) -> PathBuf {
        self.cfg.claude_dir.join("projects")
    }

    fn sessions_dir(&self) -> PathBuf {
        self.cfg.claude_dir.join("sessions")
    }

    fn window_ms(&self) -> i64 {
        self.cfg.active_window_minutes as i64 * 60_000
    }

    fn alive(&self, e: &RegistryEntry) -> bool {
        self.probe.is_alive(e.pid, e.proc_start)
    }

    /// A live process alone is not enough: the desktop app keeps recent sessions
    /// warm in the background. Busy/waiting, or transcript activity within the
    /// active window, is required.
    fn reg_in_use(&self, e: &RegistryEntry, files: &SessionFiles, now: i64) -> bool {
        if registry_busy(e) {
            return true;
        }
        let newest = files.subagents.iter().map(|s| s.mtime_ms).fold(files.mtime_ms, i64::max);
        newest >= now - self.window_ms()
    }

    fn reload_registry(&mut self, now: i64) {
        self.registry.clear();
        self.holders.clear();
        // not the ones missing from this read: a file can be read while it is being written
        self.status_reads.retain(|pid, read| self.probe.is_alive(*pid, read.proc_start));
        self.registry_ok = self.cfg.use_session_registry && self.sessions_dir().is_dir();
        if !self.cfg.use_session_registry {
            return;
        }
        for mut e in read_registry(&self.sessions_dir()) {
            e.read_at = now;
            e.status_read_at = self.status_read_at(&e, now);
            let alive = self.alive(&e);
            if alive {
                self.holders.entry(e.session_id.clone()).or_default().push(Proc::of(&e));
            }
            if let Some(old) = self.registry.get(&e.session_id) {
                let old_alive = self.alive(old);
                // two processes have it: what it does may be of the older one
                let began_at = if alive && old_alive { e.began_at.min(old.began_at) } else { e.began_at };
                if !((alive && !old_alive) || (alive == old_alive && e.updated_at > old.updated_at)) {
                    if alive && old_alive {
                        self.registry.entry(e.session_id).and_modify(|old| old.began_at = began_at);
                    }
                    continue;
                }
                e.began_at = began_at;
            }
            self.registry.insert(e.session_id.clone(), e);
        }
    }

    /// When the hour of status of `e` was first read, `now` if it is new.
    fn status_read_at(&mut self, e: &RegistryEntry, now: i64) -> i64 {
        let same = |read: &&StatusRead| {
            read.hour == e.status_updated_at && read.proc_start == e.proc_start && read.session_id == e.session_id
        };
        if let Some(read) = self.status_reads.get(&e.pid).filter(same) {
            return read.at;
        }
        let read = StatusRead {
            proc_start: e.proc_start,
            session_id: e.session_id.clone(),
            hour: e.status_updated_at,
            at: now,
        };
        self.status_reads.insert(e.pid, read);
        now
    }

    /// Every live process of the registry.
    fn live_procs(&self) -> Vec<Proc> {
        self.holders.values().flatten().cloned().collect()
    }

    pub fn initial_scan(&mut self, now_ms: i64) -> Snapshot {
        self.last_now = now_ms;
        self.sessions.clear();
        self.rejected.clear();
        self.left.clear();
        self.removed.clear();
        self.last_scan_ms = now_ms;
        self.error = None;
        self.launchers.clean(now_ms);
        self.launchers.expire(now_ms);
        self.launchers.save(now_ms);
        if !self.cfg.claude_dir.is_dir() {
            self.error = Some(format!("claude dir not found: {}", self.cfg.claude_dir.display()));
            return self.snapshot_at(now_ms);
        }
        self.scan(now_ms);
        let mut sink = Delta::default();
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            if let Some(s) = self.sessions.get_mut(&id) {
                let hidden = self.dismissals.get(&id).map_or(false, |d| s.last_seen() <= d.mark);
                s.diff(&self.cfg, now_ms, self.registry_ok, hidden, &mut sink);
                s.save_launches(&mut self.launchers, now_ms);
            }
        }
        self.launchers.save(now_ms);
        self.snapshot_at(now_ms)
    }

    /// Registry sessions first, then recent transcripts. Adds only new sessions.
    fn scan(&mut self, now: i64) {
        self.reload_registry(now);
        self.add_registry_candidates(now);
        let fm = self.cfg.finished_max_ms();
        let cutoff = now - self.window_ms().max(fm);
        for f in scan_recent(&self.projects_dir(), cutoff) {
            if self.sessions.contains_key(&f.session_id) {
                continue;
            }
            if f.mtime_ms >= now - self.window_ms() {
                self.add_if_alive(f, now);
            } else {
                self.try_add_waiting(f, now);
            }
        }
    }

    /// Live registry sessions: in use -> added; stale -> added only if waiting.
    fn add_registry_candidates(&mut self, now: i64) {
        let fm = self.cfg.finished_max_ms();
        let entries: Vec<RegistryEntry> = self.registry.values().cloned().collect();
        for e in entries {
            if self.sessions.contains_key(&e.session_id) || !self.alive(&e) {
                continue;
            }
            if let Some(f) = find_transcript(&self.projects_dir(), &e.cwd, &e.session_id) {
                if self.reg_in_use(&e, &f, now) {
                    self.add_if_alive(f, now);
                } else if newest(&f) >= now - fm {
                    self.try_add_waiting(f, now);
                }
            }
        }
    }

    /// A session whose file changed recently: read it, and keep it only if it shows real life (the desktop app
    /// touches the files of sessions it reopens). The ones dropped are remembered by their newest mtime so a
    /// rescan does not read them again until the file changes.
    fn add_if_alive(&mut self, files: SessionFiles, now: i64) -> bool {
        let id = files.session_id.clone();
        let newest_m = newest(&files);
        if self.rejected.get(&id).map_or(false, |m| *m >= newest_m) {
            return false;
        }
        if !self.add_session(files, now, self.cfg.max_initial_read_bytes) {
            return false;
        }
        let (window, fm) = (self.window_ms(), self.cfg.finished_max_ms());
        let keep = self.sessions.get(&id).map_or(false, |s| s.keep_after_read(now, window, fm));
        if keep {
            self.hydrate(&id, now);
        } else {
            if let Some(s) = self.sessions.remove(&id) {
                self.remember(s);
            }
            if self.rejected.len() >= MAX_REJECTED {
                self.rejected.clear();
            }
            self.rejected.insert(id, newest_m);
        }
        keep
    }

    /// A session that stays: its newest finished subagents get real times and tokens.
    fn hydrate(&mut self, id: &str, now: i64) {
        let (keep, max_initial) = (self.cfg.max_done_shown as usize, self.cfg.max_initial_read_bytes);
        if let Some(s) = self.sessions.get_mut(id) {
            s.hydrate_finished(keep, max_initial, now);
            if s.tl_truncated && s.reg.as_ref().map_or(true, |r| r.cwd.is_empty()) {
                s.head_cwd = first_cwd(&s.main_path, HEAD_CWD_BYTES);
            }
        }
    }

    /// Reads a stale session once (1 MiB tail) and keeps it only if it waits on the user.
    fn try_add_waiting(&mut self, files: SessionFiles, now: i64) {
        let id = files.session_id.clone();
        let newest_m = newest(&files);
        if self.rejected.get(&id).map_or(false, |m| *m >= newest_m) {
            return;
        }
        if !self.add_session(files, now, STALE_PROBE_BYTES) {
            return;
        }
        let fm = self.cfg.finished_max_ms();
        let keep = self.sessions.get(&id).map_or(false, |s| s.wait(now, fm).is_some());
        if keep {
            self.hydrate(&id, now);
        } else {
            if let Some(s) = self.sessions.remove(&id) {
                self.remember(s);
            }
            if self.rejected.len() >= MAX_REJECTED {
                self.rejected.clear();
            }
            self.rejected.insert(id, newest_m);
        }
    }

    /// Adds a session unless its registry entry says the process is gone.
    fn add_session(&mut self, files: SessionFiles, now: i64, initial_bytes: u64) -> bool {
        let reg = self.registry.get(&files.session_id).cloned();
        let source = match &reg {
            Some(e) if self.alive(e) => SessionSource::Registry,
            Some(e) => {
                make_room(&mut self.left, &files.session_id, MAX_LEFT, Left::at);
                let left = self.left.entry(files.session_id.clone()).or_default();
                left.procs.meet(&Proc::dead(e, now));
                // the first time says it
                left.closed.get_or_insert(newest(&files));
                return false;
            }
            None => SessionSource::Mtime,
        };
        let left = self.left.get(&files.session_id).cloned().unwrap_or_default();
        let mut procs = left.procs;
        // the registry can lose a process for a while
        let same = self.holders.get(&files.session_id).is_some_and(|live| procs.knows(live));
        self.holders.get(&files.session_id).into_iter().flatten().for_each(|proc| procs.meet(proc));
        procs.meet_beside(&self.live_procs());
        procs.look(self.probe.as_ref(), now);
        let cutoff = now - self.window_ms();
        let main_tail = TailReader::new(&files.main_path, StartAt::LastBytes(initial_bytes));
        let mut main = AgentTracker::new("main", true, now);
        main.tokens.partial = main_tail.truncated_start;
        let tl_truncated = main_tail.truncated_start;
        let mut s = Session {
            id: files.session_id.clone(),
            session_dir: files.main_path.with_extension(""),
            main_path: files.main_path.clone(),
            slug: files.slug.clone(),
            main,
            main_tail,
            subs: BTreeMap::new(),
            cwd: String::new(),
            git_branch: None,
            source,
            reg,
            custom_title: None,
            agent_name: None,
            last_prompt: None,
            first_ts: None,
            newest_mtime: files.mtime_ms,
            closed_at: None,
            closed_mark: 0,
            held_at: now,
            procs,
            spawns: HashMap::new(),
            notices: Notices::default(),
            results: HashMap::new(),
            emitted: None,
            last_return: None,
            stats: ParseStats::default(),
            details: HashMap::new(),
            calls: Calls::default(),
            timeline: Timeline::new(),
            tl_truncated,
            pending_reports: Vec::new(),
            report_seq: 0,
            tasks: TaskBoard::new(),
            content_at: 0,
            story: StoryLog::new(&files.session_id),
            relays: Relays::default(),
            turns: Turns::default(),
            answered: None,
            blocked: false,
            head_cwd: None,
            launches: Launches::default(),
            recalled_parents: BTreeMap::new(),
            recalled: Vec::new(),
            launch_news: false,
            born: OnceCell::new(),
            silence_ms: (self.cfg.sleep_after_seconds as i64 * 1000).max(MIN_SILENCE_MS),
        };
        if let Some(known) = self.launchers.recall(&files.session_id) {
            let is_here = |agent: &str| agent == "main" || files.subagents.iter().any(|sub| sub.agent_id == agent);
            s.recalled = known.orca.iter().filter(|(_, agent, _)| is_here(agent)).cloned().collect();
            for (mark, agent, call) in &s.recalled {
                s.launches.recall(*mark, agent, call);
            }
            s.recalled_parents.clone_from(&known.parents);
        }
        if s.tl_truncated {
            s.turns.set_partial();
            s.tasks.set_partial();
            s.story.set_partial();
        }
        s.load_title_json();
        s.read_agent("main", now);
        for sf in files.subagents {
            s.newest_mtime = s.newest_mtime.max(sf.mtime_ms);
            let mode = if sf.mtime_ms >= cutoff { SubRead::Live } else { SubRead::Skip };
            s.add_sub(sf, mode, now, self.cfg.max_initial_read_bytes, true);
        }
        if let Some(mark) = left.closed {
            let quiet = s.main.last_activity_at <= mark;
            if quiet && !same {
                s.rest();
            }
            if !quiet || s.reg.is_some() {
                if let Some(left) = self.left.get_mut(&files.session_id) {
                    left.closed = None;
                }
            }
        }
        self.sessions.insert(files.session_id, s);
        true
    }

    fn remove_session(&mut self, id: &str) {
        if let Some(s) = self.sessions.remove(id) {
            if s.emitted.is_some() {
                self.removed.push(id.to_string());
            }
            self.remember(s);
        }
    }

    /// What a session that leaves knows of its processes, and what it had written if they closed it.
    fn remember(&mut self, s: Session) {
        if s.procs.is_empty() {
            return;
        }
        make_room(&mut self.left, &s.id, MAX_LEFT, Left::at);
        let left = self.left.entry(s.id).or_default();
        left.procs = s.procs;
        if s.closed_at.is_some() {
            left.closed = Some(s.closed_mark);
        }
    }

    fn classify(&self, p: &Path) -> Option<Class> {
        let name = p.file_name()?.to_str()?;
        if name.ends_with(".key") {
            return None;
        }
        let full = unify(p);
        if let Some(rest) = strip_dir(&full, &unify(&self.sessions_dir())) {
            return if !rest.contains('\\') && discovery::is_registry_file(rest) {
                Some(Class::Registry)
            } else {
                None
            };
        }
        let rest = strip_dir(&full, &unify(&self.projects_dir()))?;
        let comps: Vec<&str> = rest.split('\\').collect();
        match comps.as_slice() {
            [slug, f] => {
                let sid = f.strip_suffix(".jsonl")?;
                Some(Class::Main { slug: slug.to_string(), sid: sid.to_string() })
            }
            [_, sid, "custom-title.json"] => Some(Class::Title { sid: sid.to_string() }),
            [slug, sid, "subagents", f] => {
                if f.starts_with("agent-") && f.ends_with(".jsonl") {
                    Some(Class::Sub { slug: slug.to_string(), sid: sid.to_string() })
                } else if let Some(a) = f.strip_prefix("agent-").and_then(|f| f.strip_suffix(".meta.json")) {
                    Some(Class::Meta { sid: sid.to_string(), agent: a.to_string(), path: p.to_path_buf() })
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    /// Adds the session for a changed file when it is fresh and not hidden.
    fn ensure_session(&mut self, slug: &str, sid: &str, now: i64) {
        if self.sessions.contains_key(sid) {
            return;
        }
        let main_path = self.projects_dir().join(slug).join(format!("{sid}.jsonl"));
        let Some(m) = mtime_ms(&main_path) else { return };
        let live_registry = self.registry.get(sid).map(|e| self.alive(e)).unwrap_or(false);
        if m < now - self.window_ms() && !live_registry {
            return;
        }
        let session_dir = main_path.with_extension("");
        let files = SessionFiles {
            session_id: sid.to_string(),
            slug: slug.to_string(),
            subagents: list_subagents(&session_dir),
            main_path,
            mtime_ms: m,
        };
        self.add_if_alive(files, now);
    }

    pub fn on_paths_changed(&mut self, paths: &[PathBuf], now_ms: i64) -> Option<Delta> {
        self.last_now = now_ms;
        if self.error.is_some() {
            if self.cfg.claude_dir.is_dir() {
                self.error = None;
            } else {
                return None;
            }
        }
        let mut classes: Vec<(u8, Class, PathBuf)> = Vec::new();
        for p in paths {
            let Some(c) = self.classify(p) else { continue };
            let pri = match c {
                Class::Registry => 0,
                Class::Title { .. } => 1,
                Class::Main { .. } => 2,
                Class::Meta { .. } => 3,
                Class::Sub { .. } => 4,
            };
            classes.push((pri, c, p.clone()));
        }
        if classes.is_empty() {
            return None;
        }
        classes.sort_by_key(|c| c.0);
        let mut touched: HashSet<String> = HashSet::new();
        let mut registry_done = false;
        for (_, class, path) in classes {
            match class {
                Class::Registry => {
                    if !registry_done {
                        registry_done = true;
                        self.apply_registry(now_ms);
                        touched.extend(self.sessions.keys().cloned());
                    }
                }
                Class::Title { sid } => {
                    if let Some(s) = self.sessions.get_mut(&sid) {
                        s.load_title_json();
                        touched.insert(sid);
                    }
                }
                Class::Main { slug, sid } => {
                    self.ensure_session(&slug, &sid, now_ms);
                    if let Some(s) = self.sessions.get_mut(&sid) {
                        s.read_agent("main", now_ms);
                        touched.insert(sid);
                    }
                }
                Class::Meta { sid, agent, path } => {
                    if let Some(s) = self.sessions.get_mut(&sid) {
                        if let Some(sub) = s.subs.get_mut(&agent) {
                            apply_meta(sub, &path);
                            s.resolve(now_ms);
                            touched.insert(sid);
                        }
                    }
                }
                Class::Sub { slug, sid } => {
                    self.ensure_session(&slug, &sid, now_ms);
                    let Some(agent) = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .and_then(|n| n.strip_prefix("agent-"))
                        .and_then(|n| n.strip_suffix(".jsonl"))
                        .map(str::to_string)
                    else {
                        continue;
                    };
                    let max_initial = self.cfg.max_initial_read_bytes;
                    if let Some(s) = self.sessions.get_mut(&sid) {
                        if s.subs.contains_key(&agent) {
                            s.read_agent(&agent, now_ms);
                        } else {
                            let meta = path
                                .with_file_name(format!("agent-{agent}.meta.json"));
                            s.add_sub(
                                SubFiles {
                                    agent_id: agent.clone(),
                                    mtime_ms: mtime_ms(&path).unwrap_or(now_ms),
                                    meta_path: if meta.is_file() { Some(meta) } else { None },
                                    path: path.clone(),
                                },
                                SubRead::Live,
                                now_ms,
                                max_initial,
                                false,
                            );
                        }
                        touched.insert(sid);
                    }
                }
            }
        }
        self.finish(now_ms, Some(&touched))
    }

    /// Re-reads the registry, updates liveness and adds newly alive sessions.
    fn apply_registry(&mut self, now: i64) {
        self.reload_registry(now);
        let live = self.live_procs();
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            let entry = self.registry.get(&id).cloned();
            let alive = entry.as_ref().map(|e| self.alive(e));
            let Some(s) = self.sessions.get_mut(&id) else { continue };
            s.procs.meet_beside(&live);
            match (entry, alive) {
                (Some(e), Some(true)) => {
                    // closed, and now only with processes that did not have it: what Main was doing ended with the ones
                    // before, unless it began in this one, which the registry says late
                    let last = s.main.last_activity_at;
                    let of_this_one = last > s.held_at && e.began_at <= last;
                    let same = self.holders.get(&id).is_some_and(|live| s.procs.knows(live));
                    if s.closed_at.take().is_some() && !same && !of_this_one && last <= s.closed_mark {
                        s.rest();
                    }
                    s.held_at = now;
                    s.reg = Some(e);
                    s.source = SessionSource::Registry;
                    self.holders.get(&id).into_iter().flatten().for_each(|proc| s.procs.meet(proc));
                    s.procs.meet_beside(&live);
                    s.procs.look(self.probe.as_ref(), now);
                    s.resolve(now);
                    self.left.remove(&id);
                }
                (Some(e), Some(false)) => {
                    if s.source == SessionSource::Registry {
                        s.process_gone(now);
                        s.reg = Some(e);
                    } else {
                        self.remove_session(&id);
                    }
                }
                _ => {
                    if s.source == SessionSource::Registry {
                        s.process_gone(now);
                    }
                }
            }
        }
        self.add_registry_candidates(now);
    }

    /// Process death, closed grace and mtime expiry. No file reads.
    fn lifecycle(&mut self, now: i64) {
        let window = self.window_ms();
        let grace = self.cfg.closed_grace_seconds as i64 * 1000;
        let fm = self.cfg.finished_max_ms();
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            let Some(s) = self.sessions.get_mut(&id) else { continue };
            // an agent that goes on may be in a process that has another session now
            let at_work = s.subs.values().any(|sub| sub.tracker.activity != Activity::Done);
            let one_died = at_work && s.procs.look(self.probe.as_ref(), now);
            match s.source {
                SessionSource::Registry => {
                    if s.closed_at.is_none() {
                        let dead = match &s.reg {
                            Some(e) => !self.probe.is_alive(e.pid, e.proc_start),
                            None => true,
                        };
                        if dead {
                            s.process_gone(now);
                        } else {
                            s.held_at = now;
                        }
                    }
                    if one_died {
                        s.resolve(now);
                    }
                    if let Some(c) = s.closed_at {
                        if now - c >= grace {
                            self.remove_session(&id);
                            continue;
                        }
                    }
                    // Alive but parked in the background: hide once quiet for the window.
                    let busy = s.reg.as_ref().map(registry_busy).unwrap_or(false);
                    if s.closed_at.is_none() && !busy {
                        s.refresh_mtime();
                        if now - s.last_seen() > window && s.wait(now, fm).is_none() {
                            self.remove_session(&id);
                        }
                    }
                }
                SessionSource::Mtime => {
                    if one_died {
                        s.resolve(now);
                    }
                    s.refresh_mtime();
                    if now - s.last_seen() > window && s.wait(now, fm).is_none() {
                        self.remove_session(&id);
                    }
                }
            }
        }
    }

    fn tick_trackers(&mut self, now: i64) {
        let cfg = self.cfg.clone();
        for s in self.sessions.values_mut() {
            s.main.tick(now, &cfg);
            for sub in s.subs.values_mut() {
                sub.tracker.tick(now, &cfg);
            }
        }
    }

    pub fn tick(&mut self, now_ms: i64) -> Option<Delta> {
        self.last_now = now_ms;
        self.lifecycle(now_ms);
        self.tick_trackers(now_ms);
        self.finish(now_ms, None)
    }

    /// Fallback poll: reads files that grew, drops vanished ones, rescans now and then.
    pub fn poll(&mut self, now_ms: i64) -> Option<Delta> {
        self.last_now = now_ms;
        if self.error.is_some() {
            if self.cfg.claude_dir.is_dir() {
                self.error = None;
                self.last_scan_ms = now_ms;
                self.scan(now_ms);
            }
            return self.finish(now_ms, None);
        }
        let window_cutoff = now_ms - self.window_ms();
        let max_initial = self.cfg.max_initial_read_bytes;
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            let Some(s) = self.sessions.get_mut(&id) else { continue };
            if s.main_tail.has_new_data() {
                s.read_agent("main", now_ms);
            }
            if s.main_tail.gone {
                self.remove_session(&id);
                continue;
            }
            let agents: Vec<String> = s.subs.keys().cloned().collect();
            for a in agents {
                let (grew, gone) = match s.subs.get(&a) {
                    Some(sub) => (sub.tail.has_new_data(), sub.tail.gone),
                    None => continue,
                };
                if grew {
                    s.read_agent(&a, now_ms);
                }
                if s.subs.get(&a).map(|x| x.tail.gone).unwrap_or(gone) {
                    s.subs.remove(&a);
                }
            }
            // pick up subagent files whose notifications were missed
            if now_ms - self.last_scan_ms >= RESCAN_MS {
                for sf in list_subagents(&s.session_dir) {
                    if !s.subs.contains_key(&sf.agent_id) {
                        let skip = sf.mtime_ms < window_cutoff;
                        let id = sf.agent_id.clone();
                        let mode = if skip { SubRead::Skip } else { SubRead::Live };
                        s.add_sub(sf, mode, now_ms, max_initial, false);
                        if skip {
                            s.glance(&id);
                            s.resolve(now_ms);
                        }
                    }
                }
            }
        }
        if now_ms - self.last_scan_ms >= RESCAN_MS {
            self.last_scan_ms = now_ms;
            self.apply_registry(now_ms);
            self.scan(now_ms);
        }
        self.lifecycle(now_ms);
        self.tick_trackers(now_ms);
        self.finish(now_ms, None)
    }

    pub fn next_deadline_ms(&self) -> Option<i64> {
        let window = self.window_ms();
        let grace = self.cfg.closed_grace_seconds as i64 * 1000;
        let fm = self.cfg.finished_max_ms();
        let stale_ms = self.cfg.stale_after_ms();
        let mut best: Option<i64> = None;
        let mut upd = |v: Option<i64>| {
            if let Some(v) = v {
                best = Some(best.map_or(v, |b| b.min(v)));
            }
        };
        for s in self.sessions.values() {
            upd(s.main.next_deadline_ms(&self.cfg));
            for sub in s.subs.values() {
                upd(sub.tracker.next_deadline_ms(&self.cfg));
            }
            upd(s.settle_deadline().filter(|d| *d > self.last_now));
            upd(s.finished_deadline(self.last_now, fm).filter(|d| *d > self.last_now));
            upd(s.perm_grace_deadline(self.last_now).filter(|d| *d > self.last_now));
            if s.closed_at.is_none() {
                let wait = s.wait(self.last_now, fm);
                let status = s.status(&wait);
                let ask = matches!(&wait, Some(w) if w.reason != WaitReason::Finished);
                if !ask && s.stale(self.last_now, &wait, status, stale_ms, self.registry_ok).is_none() {
                    upd(Some(s.last_seen() + stale_ms + 1).filter(|d| *d > self.last_now));
                }
            }
            match s.source {
                SessionSource::Registry => upd(s.closed_at.map(|c| c + grace)),
                SessionSource::Mtime => {
                    if s.wait(self.last_now, fm).is_none() {
                        upd(Some(s.last_seen() + window + 1));
                    }
                }
            }
        }
        best
    }

    fn finish(&mut self, now: i64, touched: Option<&HashSet<String>>) -> Option<Delta> {
        let mut delta = Delta::default();
        for id in self.removed.drain(..) {
            delta.sessions_removed.push(id);
        }
        // a dismissed session that shows new activity is back: forget the dismissal
        let revived: Vec<String> = self
            .dismissals
            .ids()
            .into_iter()
            .filter(|id| match (self.dismissals.get(id), self.sessions.get(id)) {
                (Some(d), Some(s)) => s.last_seen() > d.mark,
                _ => false,
            })
            .collect();
        for id in revived {
            self.dismissals.remove(&id);
        }
        for (id, s) in self.sessions.iter_mut() {
            if touched.map_or(true, |t| t.contains(id)) {
                let hidden = self.dismissals.get(id).map_or(false, |d| s.last_seen() <= d.mark);
                s.diff(&self.cfg, now, self.registry_ok, hidden, &mut delta);
                s.save_launches(&mut self.launchers, now);
            }
        }
        self.launchers.save(now);
        if delta.is_empty() {
            None
        } else {
            Some(delta)
        }
    }

    /// Current waits with a title that is safe to show outside the window.
    pub fn current_waits(&self) -> Vec<crate::notify::WaitEntry> {
        let fm = self.cfg.finished_max_ms();
        self.sessions
            .values()
            .filter(|s| !self.is_hidden(s))
            .filter_map(|s| {
                s.wait(self.last_now, fm).map(|w| crate::notify::WaitEntry {
                    session_id: s.id.clone(),
                    title: s.notify_title(),
                    reason: w.reason,
                    since: w.since,
                    calls: s.wait_calls(w.reason),
                    of_agents: s.calls_of_agents(w.reason),
                })
            })
            .collect()
    }

    /// S13: (session id, tool_use_id) of every pending question of the sessions not closed.
    pub fn pending_questions(&self) -> Vec<(String, String)> {
        let mut v = Vec::new();
        for s in self.sessions.values() {
            if s.closed_at.is_some() || self.is_hidden(s) {
                continue;
            }
            for p in s.main.pending.iter().filter(|p| p.name == ASK_TOOL) {
                v.push((s.id.clone(), p.id.clone()));
            }
        }
        v.sort();
        v
    }

    /// S14: ids of the sessions not closed that wait on the user with a question or a permission,
    /// sorted. The control host uses it to know which held permissions Claude still waits on.
    pub fn waiting_for_user(&self) -> Vec<String> {
        let fm = self.cfg.finished_max_ms();
        let mut v: Vec<String> = self
            .sessions
            .values()
            .filter(|s| !self.is_hidden(s))
            .filter(|s| matches!(s.wait(self.last_now, fm), Some(w) if w.reason != WaitReason::Finished))
            .map(|s| s.id.clone())
            .collect();
        v.sort();
        v
    }

    /// «Qué pasó» of one session, built from memory. `new_since` marks newer entries.
    pub fn timeline(&self, id: &str, new_since: Option<i64>) -> Option<TimelineView> {
        self.sessions.get(id).map(|s| s.timeline_view(new_since))
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snapshot_at(self.last_now)
    }

    fn snapshot_at(&self, generated_at: i64) -> Snapshot {
        let mut sessions: Vec<SessionView> = self
            .sessions
            .values()
            .filter(|s| !self.is_hidden(s))
            .map(|s| {
                let (mut h, agents) = s.views(&self.cfg, generated_at, self.registry_ok);
                h.agents = agents;
                h
            })
            .collect();
        sessions.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
        Snapshot { generated_at, sessions, places: Vec::new(), error: self.error.clone() }
    }

    pub fn tracked_paths(&self) -> Vec<PathBuf> {
        let mut v = Vec::new();
        for s in self.sessions.values() {
            v.push(s.main_path.clone());
            for sub in s.subs.values() {
                v.push(sub.tail.path.clone());
            }
        }
        v
    }

    /// True when any tracked agent is in a working activity.
    pub fn any_working(&self) -> bool {
        self.sessions.values().filter(|s| !self.is_hidden(s)).any(|s| {
            s.main.activity.is_working() || s.subs.values().any(|x| x.tracker.activity.is_working())
        })
    }

    /// What `dismiss` would answer now, without hiding anything.
    pub fn can_dismiss(&self, id: &str, now_ms: i64) -> DismissResult {
        let Some(s) = self.sessions.get(id).filter(|s| !self.is_hidden(s)) else { return DismissResult::NotFound };
        let wait = s.wait(now_ms, self.cfg.finished_max_ms());
        let asks = matches!(&wait, Some(w) if w.reason != WaitReason::Finished);
        if asks || s.status(&wait) == SessionStatus::Working {
            return DismissResult::Busy;
        }
        DismissResult::Dismissed
    }

    /// «Dar por terminada»: hides a session that is not working and waits on no question or permission.
    /// It stays hidden until it shows new activity; the list is written to `dismissed.json` by the host.
    pub fn dismiss(&mut self, id: &str, now_ms: i64) -> (DismissResult, Option<Delta>) {
        let answer = self.can_dismiss(id, now_ms);
        let mark = match self.sessions.get(id) {
            Some(s) if answer == DismissResult::Dismissed => s.last_seen(),
            _ => return (answer, None),
        };
        self.dismissals.insert(id, now_ms, mark);
        let touched: HashSet<String> = std::iter::once(id.to_string()).collect();
        (DismissResult::Dismissed, self.finish(now_ms, Some(&touched)))
    }

    /// The story of one session (ids and numbers, oldest first), rebuilt from the transcripts after a restart.
    pub fn story(&self, id: &str) -> Option<StoryView> {
        self.sessions.get(id).filter(|s| !self.is_hidden(s)).map(|s| s.story.view())
    }
}

/// What is read of an old transcript: the start, up to its first line with a folder, and the end, for the rest.
const PAST_HEAD: u64 = 256 * 1024;
const PAST_TAIL: u64 = 64 * 1024;
const PAST_CHUNK: u64 = 16 * 1024;

/// The old sessions of Claude: the ones of the folder of `projects/` of the root of a task.
pub struct ClaudeShelf {
    projects: PathBuf,
}

impl ClaudeShelf {
    pub fn new(projects: PathBuf) -> Self {
        Self { projects }
    }
}

/// Opens an old transcript without following a link, and checks what was opened.
fn open_past(path: &Path) -> Option<(File, Metadata)> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    let link = std::fs::symlink_metadata(path).ok()?.file_type().is_symlink();
    (meta.is_file() && !link && !elsewhere(&meta)).then_some((file, meta))
}

fn since_epoch_ms(time: std::io::Result<SystemTime>) -> Option<i64> {
    i64::try_from(time.ok()?.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis()).ok()
}

/// What the lines of a part of a transcript add to what is known of its session.
fn note_past<'a>(past: &mut Past, meta: &Metadata, lines: impl Iterator<Item = &'a [u8]>) {
    let created = since_epoch_ms(meta.created());
    // a file created after its last change was copied there as it is: its creation says nothing of its lines
    let born = created.filter(|born| since_epoch_ms(meta.modified()).is_some_and(|modified| *born <= modified));
    // a copy brings the lines of the original with their hours: they are not its own
    let own = |ts: i64| born.into_iter().all(|born| ts >= born);
    let mut launches = Launches::default();
    let mut stats = ParseStats::default();
    for line in lines {
        for ev in parse_into(line, &mut stats) {
            if let Some(ts) = event_ts(&ev).filter(|ts| *ts > 0) {
                if past.started_at == 0 {
                    past.started_at = born.map_or(ts, |born| ts.max(born));
                }
            }
            // only what a model did is work: a request with no answer, or a line of the app, is not
            let worked = match &ev {
                LineEvent::AssistantMsg { model, ts, .. } if model.as_deref() != Some(NO_MODEL) => {
                    if let Some(model) = model.as_deref().and_then(clean_model).filter(|_| own(*ts)) {
                        past.model = Some(model);
                    }
                    *ts
                }
                LineEvent::ToolUse { ts, .. } | LineEvent::ToolResult { ts, .. } => *ts,
                LineEvent::LaunchCall { tool_use_id, ts } => {
                    // the calls of a copy are older than its file, and without its creation none counts
                    if created.is_some_and(|created| created <= *ts) {
                        launches.call("main", tool_use_id, *ts);
                    }
                    0
                }
                LineEvent::LaunchMarks { tool_use_id, marks, ts } => {
                    launches.answer("main", tool_use_id, *ts, marks);
                    0
                }
                _ => 0,
            };
            if worked > 0 && own(worked) {
                past.worked_at = past.worked_at.max(Some(worked));
            }
        }
    }
    past.launched.extend(launches.claims().iter().map(|claim| claim.mark));
}

impl Shelf for ClaudeShelf {
    fn list(&self, roots: &[Folder], since: i64) -> Listing {
        let dirs: Vec<PathBuf> = roots.iter().map(|root| self.projects.join(root.slug())).collect();
        Box::new(dirs.into_iter().flat_map(move |dir| old_transcripts(&dir, since)))
    }

    fn file_bytes(&self) -> usize {
        (PAST_HEAD + PAST_TAIL) as usize
    }

    fn head(&self, path: &Path) -> (Option<Past>, usize) {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Line {
            cwd: Option<String>,
            #[serde(default)]
            is_sidechain: bool,
        }
        let Some((file, meta)) = open_past(path) else { return (None, 0) };
        let mut file = file.take(PAST_HEAD);
        let (mut bytes, mut seen, mut first) = (Vec::new(), 0, None);
        // a first request can be long, with what was pasted in it: it reads until it has the line with the folder
        let end = loop {
            let count = Read::by_ref(&mut file).take(PAST_CHUNK).read_to_end(&mut bytes).unwrap_or(0);
            // without the end of its last line, which the tail reads whole
            let end = if bytes.len() as u64 >= meta.len() {
                bytes.len()
            } else {
                bytes.iter().rposition(|b| *b == b'\n').map_or(0, |at| at + 1)
            };
            if end > seen {
                let lines = bytes[seen..end].split(|b| *b == b'\n');
                first = lines
                    .filter_map(|line| serde_json::from_slice::<Line>(line).ok())
                    .find(|line| line.cwd.as_ref().is_some_and(|cwd| !cwd.is_empty()));
                seen = end;
            }
            if first.is_some() || count == 0 {
                break end;
            }
        };
        let past = first.filter(|line| !line.is_sidechain).and_then(|line| {
            let mut past = Past {
                id: path.file_stem()?.to_str()?.to_owned(),
                tool: ToolTag { id: CLAUDE_ID.into(), label: claude_tool().label },
                folder: Folder::new(line.cwd.as_deref()?)?,
                started_at: 0,
                worked_at: None,
                model: None,
                first_message: None,
                launched: Vec::new(),
                bytes: bytes.len(),
                offset: end as u64,
            };
            note_past(&mut past, &meta, bytes[..end].split(|b| *b == b'\n').filter(|line| !line.is_empty()));
            Some(past)
        });
        (past, bytes.len())
    }

    fn rest(&self, path: &Path, past: &mut Past) -> usize {
        let Some((mut file, meta)) = open_past(path) else { return 0 };
        let start = past.offset.max(meta.len().saturating_sub(PAST_TAIL));
        let mut bytes = Vec::new();
        if file.seek(SeekFrom::Start(start)).is_err() || file.take(PAST_TAIL).read_to_end(&mut bytes).is_err() {
            return 0;
        }
        // after a gap the first line is a piece of one
        let cut = usize::from(start > past.offset);
        note_past(past, &meta, bytes.split(|b| *b == b'\n').skip(cut).filter(|line| !line.is_empty()));
        bytes.len()
    }
}

impl Readers for Office {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.sessions.get(id)?.folder()
    }

    fn trace(&self, id: &str) -> Trace {
        self.sessions.get(id).map_or_else(Trace::default, |s| Trace {
            turns: Some(s.turns.clone()),
            branch: s.git_branch.clone(),
            blocked: s.blocked,
            seen: Some(s.last_seen()),
            launches: s.launches.claims(),
            mark: None,
        })
    }
}

fn newest(f: &SessionFiles) -> i64 {
    f.subagents.iter().map(|s| s.mtime_ms).fold(f.mtime_ms, i64::max)
}

/// Registry says the session is doing something (not just parked).
fn registry_busy(e: &RegistryEntry) -> bool {
    matches!(e.status.as_deref(), Some("busy") | Some("waiting"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: String, start: i64, end: Option<i64>) -> Call {
        Call { id, agent: "main".to_string(), start, end, read_at: start, end_read_at: end.unwrap_or(0) }
    }

    #[test]
    fn the_calls_of_a_long_session_are_bounded_and_forgotten_by_their_hour() {
        let hour = 1_000_000;
        let mut calls = Calls::default();
        // open since long ago, and ended right before the status
        calls.begin(call("open".into(), 5, None), hour);
        calls.begin(call("just".into(), hour - 500, Some(hour - 100)), hour);
        // read with the newest first
        for n in 0..MAX_CALLS as i64 {
            calls.begin(call(format!("late{n}"), hour + 10_000 - n, Some(hour + 20_000)), hour);
        }
        assert_eq!(calls.0.len(), MAX_CALLS);
        let has = |id: &str| calls.0.iter().any(|call| call.id == id);
        let oldest_late = format!("late{}", MAX_CALLS - 1);
        assert!(has("open") && has("just") && has("late0") && !has(&oldest_late));
        // also when all of them are needed
        for n in 0..2 * MAX_CALLS {
            calls.begin(call(format!("more{n}"), hour, None), hour);
        }
        assert_eq!(calls.0.len(), MAX_CALLS);
    }
}
