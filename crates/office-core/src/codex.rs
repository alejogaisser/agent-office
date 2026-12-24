//! Reduce local Codex rollouts to path-free session views.
mod incremental;
mod limits;
mod line;
pub(crate) mod project;

pub use incremental::{IncrementalReader, UpdateStats, UPDATE_BYTES};
pub use limits::{CodexLimits, CodexWindow};

use crate::context::ContextView;
use crate::launch::Mark;
use crate::line::ParseStats;
use crate::model::{
    Activity, AgentView, RoleInfo, RoleTotal, SessionProvider, SessionSource, SessionStatus,
    SessionView, Snapshot, Tokens, WaitInfo, WaitReason,
};
use crate::place::Turns;
use crate::roles::{
    catalog, is_foreign, is_retired, outside_role, role_for, team_order, title_case, unlisted,
};
use crate::tail::MAX_LINE;
use crate::tool::{model_differs, Informs, ToolView};
use crate::Config;
use line::{Event, Identity, Record, SpawnAsk, Tool};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, Metadata, OpenOptions, ReadDir};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Id of the tool, the prefix of its session ids.
pub const TOOL_ID: &str = "codex";

/// Task names a thread remembers to join its subagents with the call that launched them.
const MAX_SPAWN_ASKS: usize = 2048;

fn tool() -> ToolView {
    use Informs::*;
    ToolView::new(TOOL_ID, "Codex", &[Status, Subagents, Tokens, Model])
}

/// Path-free diagnostics for a Codex scan.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ReadStats {
    pub lines: ParseStats,
    pub skipped_io: u64,
    pub linked_root: bool,
}

impl ReadStats {
    fn recover<T>(&mut self, result: io::Result<T>) -> Option<T> {
        match result {
            Ok(value) => Some(value),
            Err(err) => {
                if err.kind() != io::ErrorKind::NotFound {
                    self.skipped_io += 1;
                }
                None
            }
        }
    }
}

/// Reconstruct the current snapshot under an explicit Codex sessions directory.
/// Only the root can fail the scan. Its error carries just the I/O category.
pub fn read_sessions(
    sessions_root: &Path,
    now_ms: i64,
    cfg: &Config,
) -> io::Result<(Snapshot, ReadStats)> {
    let mut stats = ReadStats::default();
    let Some(root) = metadata(sessions_root)? else {
        return Ok((snapshot(now_ms, Vec::new()), stats));
    };
    stats.linked_root = is_link(&root);
    if stats.linked_root || !root.is_dir() {
        return Ok((snapshot(now_ms, Vec::new()), stats));
    }
    let entries = match fs::read_dir(sessions_root) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok((snapshot(now_ms, Vec::new()), stats));
        }
        Err(err) => return Err(err.kind().into()),
    };
    let paths = discover(entries, &mut stats, None)
        .into_iter()
        .map(|(path, id, _)| (path, id))
        .collect();
    let threads = read_threads(paths, now_ms, &mut stats);
    let sessions = assemble(threads.values(), now_ms, cfg);
    Ok((snapshot(now_ms, sessions), stats))
}

fn read_threads(
    mut paths: Vec<(PathBuf, String)>,
    now_ms: i64,
    stats: &mut ReadStats,
) -> HashMap<String, Thread> {
    paths.sort_unstable();
    let mut threads: HashMap<String, Thread> = HashMap::new();
    for (path, id) in paths {
        let result = read_thread(&path, &id, now_ms, &mut stats.lines);
        if let Some(Some(thread)) = stats.recover(result) {
            if threads.get(&id).map_or(true, |old| thread.last > old.last) {
                threads.insert(id, thread);
            }
        }
    }
    threads
}

fn snapshot(now_ms: i64, sessions: Vec<SessionView>) -> Snapshot {
    Snapshot {
        generated_at: now_ms,
        sessions,
        places: Vec::new(),
        error: None,
    }
}

fn metadata(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.kind().into()),
    }
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn decimal(text: &str, width: usize) -> Option<u32> {
    (text.len() == width && text.bytes().all(|b| b.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
}

fn dated_dirs(entries: ReadDir, width: usize, stats: &mut ReadStats) -> Vec<(PathBuf, u32)> {
    let mut result = Vec::new();
    for entry in entries {
        let Some(entry) = stats.recover(entry) else {
            continue;
        };
        let Some(number) = entry.file_name().to_str().and_then(|s| decimal(s, width)) else {
            continue;
        };
        let path = entry.path();
        if stats
            .recover(metadata(&path))
            .flatten()
            .is_some_and(|meta| meta.is_dir() && !is_link(&meta))
        {
            result.push((path, number));
        }
    }
    result
}

fn rollout_id(name: &str) -> Option<&str> {
    let stem = name.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    let split = stem.len().checked_sub(37)?;
    let (stamp, suffix) = stem.split_at_checked(split)?;
    let id = suffix.strip_prefix('-')?;
    // Rollout filenames use hyphens in the time component regardless of platform.
    let bytes = stamp.as_bytes();
    if bytes.len() != 19 || bytes[13] != b'-' || bytes[16] != b'-' {
        return None;
    }
    let timestamp = format!(
        "{}:{}:{}Z",
        &stamp.get(..13)?,
        &stamp.get(14..16)?,
        &stamp.get(17..)?
    );
    (line::uuid(id) && line::utc_timestamp(&timestamp).is_some()).then_some(id)
}

/// Rollouts by name and date, each with the metadata of its only stat.
fn discover(
    root_entries: ReadDir,
    stats: &mut ReadStats,
    cutoff: Option<i64>,
) -> Vec<(PathBuf, String, Metadata)> {
    let mut paths = Vec::new();
    for (year_path, year) in dated_dirs(root_entries, 4, stats) {
        if cutoff.is_some_and(|cutoff| !incremental::recent_day(year, 12, 31, cutoff)) {
            continue;
        }
        let Some(months) = stats.recover(fs::read_dir(year_path)) else {
            continue;
        };
        for (month_path, month) in dated_dirs(months, 2, stats) {
            if cutoff.is_some_and(|cutoff| {
                let last = (28..=31)
                    .rev()
                    .find(|&day| line::valid_date(year, month, day));
                last.map_or(true, |day| {
                    !incremental::recent_day(year, month, day, cutoff)
                })
            }) {
                continue;
            }
            let Some(days) = stats.recover(fs::read_dir(month_path)) else {
                continue;
            };
            for (day_path, day) in dated_dirs(days, 2, stats) {
                if !line::valid_date(year, month, day)
                    || cutoff
                        .is_some_and(|cutoff| !incremental::recent_day(year, month, day, cutoff))
                {
                    continue;
                }
                let Some(entries) = stats.recover(fs::read_dir(day_path)) else {
                    continue;
                };
                for entry in entries {
                    let Some(entry) = stats.recover(entry) else {
                        continue;
                    };
                    let name = entry.file_name();
                    let Some(id) = name.to_str().and_then(rollout_id) else {
                        continue;
                    };
                    let path = entry.path();
                    if let Some(meta) = stats
                        .recover(metadata(&path))
                        .flatten()
                        .filter(|meta| meta.is_file() && !is_link(meta))
                    {
                        paths.push((path, id.to_owned(), meta));
                    }
                }
            }
        }
    }
    paths
}

/// Consume one LF-terminated line, keeping at most MAX_LINE bytes.
fn next_line(
    reader: &mut impl BufRead,
    bytes: &mut Vec<u8>,
    stats: &mut ParseStats,
) -> io::Result<bool> {
    bytes.clear();
    let mut oversized = false;
    loop {
        let available = reader
            .fill_buf()
            .map_err(|err| io::Error::from(err.kind()))?;
        if available.is_empty() {
            return Ok(false);
        }
        let end = available.iter().position(|&byte| byte == b'\n');
        let take = end.unwrap_or(available.len());
        if !oversized && take <= MAX_LINE - bytes.len() {
            bytes.extend_from_slice(&available[..take]);
        } else if !oversized {
            stats.oversized += 1;
            oversized = true;
            bytes.clear();
        }
        reader.consume(take + usize::from(end.is_some()));
        if end.is_some() {
            return Ok(true);
        }
    }
}

fn open_rollout(path: &Path) -> io::Result<Option<(File, Metadata)>> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file()
        || is_link(&opened)
        || !metadata(path)?.is_some_and(|meta| meta.is_file() && !is_link(&meta))
    {
        return Ok(None);
    }
    Ok(Some((file, opened)))
}

fn read_thread(
    path: &Path,
    id: &str,
    now: i64,
    stats: &mut ParseStats,
) -> io::Result<Option<Thread>> {
    let Some((file, _)) = open_rollout(path)? else {
        return Ok(None);
    };
    let mut reader = BufReader::new(file);
    let mut bytes = Vec::new();
    let mut rollout = Rollout::new(usize::MAX);
    while next_line(&mut reader, &mut bytes, stats)? {
        rollout.apply_line(id, &bytes, now, stats);
    }
    Ok(rollout
        .continuation
        .or(rollout.primary)
        .map(|replay| replay.thread))
}

struct Rollout {
    primary: Option<Replay>,
    continuation: Option<Replay>,
    history_limit: usize,
    /// The mark of the first message, once it is known which one is the first.
    first_message: Option<Option<Mark>>,
}

impl Rollout {
    fn new(history_limit: usize) -> Self {
        Self {
            primary: None,
            continuation: None,
            history_limit,
            first_message: None,
        }
    }

    /// A line that could not be read: it may have been the first message, so the next one does not count as such.
    fn lost_line(&mut self) {
        self.first_message.get_or_insert(None);
    }

    /// The mark of the message that began the session. A subagent or a fork has the one of the thread it comes from.
    fn mark(&self) -> Option<Mark> {
        let identity = &self.thread()?.identity;
        let own = identity.parent.is_none() && !identity.forked && !identity.inconsistent;
        self.first_message.flatten().filter(|_| own)
    }

    fn thread(&self) -> Option<&Thread> {
        self.continuation
            .as_ref()
            .or(self.primary.as_ref())
            .map(|replay| &replay.thread)
    }

    /// N4: the samples read since the last call, from the reduction that stands for the file now.
    fn take_limits(&mut self) -> CodexLimits {
        self.continuation
            .as_mut()
            .or(self.primary.as_mut())
            .map(|replay| std::mem::take(&mut replay.limits))
            .unwrap_or_default()
    }

    fn apply_line(&mut self, id: &str, bytes: &[u8], now: i64, stats: &mut ParseStats) {
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return;
        }
        let record = match line::parse(bytes) {
            Ok(Some(record)) => record,
            Ok(None) => return,
            Err(()) => {
                stats.malformed += 1;
                self.lost_line();
                return;
            }
        };
        if let Event::Message(mark) = record.event {
            self.first_message.get_or_insert(mark);
            return;
        }
        if let Event::Identity(identity) = record.event {
            if identity.id == id && self.primary.is_none() {
                let at = record.at.min(now);
                // Keep both bounded reductions until a foreign header disambiguates the fork.
                if identity.forked && identity.history_start.is_none() {
                    let mut continuation = identity.clone();
                    continuation.needs_attribution = false;
                    let mut replay = Replay::new(continuation, at, self.history_limit);
                    replay.unowned_from = Some(record.at);
                    self.continuation = Some(replay);
                }
                self.primary = Some(Replay::new(identity, at, self.history_limit));
            } else if identity.id != id {
                self.continuation = None;
            }
            return;
        }
        if let Some(continuation) = self.continuation.as_mut() {
            continuation.apply(&record, now);
        }
        if let Some(primary) = self.primary.as_mut() {
            primary.apply(&record, now);
        }
    }
}

struct Replay {
    thread: Thread,
    ordinals: HashSet<u64>,
    unowned_from: Option<i64>,
    limits: CodexLimits,
}

impl Replay {
    fn new(identity: Identity, at: i64, history_limit: usize) -> Self {
        Self {
            thread: Thread::new(identity, at, history_limit),
            ordinals: HashSet::new(),
            unowned_from: None,
            limits: CodexLimits::default(),
        }
    }

    fn apply(&mut self, record: &Record, now: i64) {
        if record.owner.is_none() && self.unowned_from.is_some_and(|start| record.at < start) {
            return;
        }
        if !self.thread.accepts(record) {
            return;
        }
        // N4: a sample counts when the usage of its line would: never inherited or repeated.
        if let Some(limits) = record.limits {
            let repeated = record
                .ordinal
                .is_some_and(|ordinal| self.ordinals.contains(&ordinal));
            if !self.thread.history_partial && !repeated {
                self.limits.merge(limits, now);
            }
        }
        // A line with limits alone takes no room in the structural history.
        if matches!(record.event, Event::Limits) {
            return;
        }
        if self.thread.history_partial {
            if record.owner.as_deref() == Some(&self.thread.identity.id)
                && matches!(record.event, Event::Usage { typed: true, .. })
            {
                self.thread.apply(record, now, self.ordinals.len());
            }
            return;
        }
        if let Some(ordinal) = record.ordinal {
            if self.ordinals.contains(&ordinal) {
                return;
            }
            if self.ordinals.len() + self.thread.history_count() >= self.thread.history_limit {
                self.thread.history_partial = true;
                self.apply(record, now);
                return;
            }
            self.ordinals.insert(ordinal);
        }
        self.thread.apply(record, now, self.ordinals.len());
    }
}

#[derive(Default)]
struct Ledger {
    total: Option<Tokens>,
    partial: bool,
}

impl Ledger {
    fn update(&mut self, totals: Option<Tokens>, invalid: bool) -> UsageUpdate {
        if invalid {
            self.partial = true;
            return UsageUpdate::Invalid;
        }
        let Some(totals) = totals else {
            return UsageUpdate::Missing;
        };
        let counter = |t: Tokens| (t.input + t.cache_read, t.output);
        if let Some(previous) = self.total {
            let (input, output) = counter(totals);
            let (previous_input, previous_output) = counter(previous);
            if input < previous_input || output < previous_output {
                self.partial = true;
                return UsageUpdate::Invalid;
            }
        }
        self.total = Some(totals);
        self.partial = false;
        UsageUpdate::Valid
    }
}

enum UsageUpdate {
    Missing,
    Invalid,
    Valid,
}

#[derive(Clone)]
struct ChildNotice {
    at: i64,
    started_at: Option<i64>,
    parent_turn: Option<String>,
    working: bool,
}

struct Thread {
    identity: Identity,
    started: i64,
    last: i64,
    changed: i64,
    activity: Activity,
    tool_name: Option<&'static str>,
    model: Option<String>,
    model_at: i64,
    context: Option<(i64, u64)>,
    compacted_at: Option<i64>,
    typed: Ledger,
    legacy: Ledger,
    pending: BTreeMap<u64, Tool>,
    pending_by_id: HashMap<String, u64>,
    call_sequence: u64,
    history_limit: usize,
    history_partial: bool,
    calls_seen: HashSet<String>,
    turn: Option<String>,
    turns_seen: HashSet<String>,
    work_started: Option<i64>,
    last_ended: Option<i64>,
    finished: Option<i64>,
    notices: HashMap<String, ChildNotice>,
    /// By task name, the call of `spawn_agent` that used it and the model it asked for; nothing once two calls used
    /// the name. The model writes task names: they join threads in memory and are never shown nor logged.
    spawn_asks: HashMap<String, Option<(String, Option<String>)>>,
    turns: Turns,
}

impl Thread {
    fn new(identity: Identity, at: i64, history_limit: usize) -> Self {
        Self {
            identity,
            started: at,
            last: at,
            changed: at,
            activity: Activity::Waiting,
            tool_name: None,
            model: None,
            model_at: at,
            context: None,
            compacted_at: None,
            typed: Ledger::default(),
            legacy: Ledger::default(),
            pending: BTreeMap::new(),
            pending_by_id: HashMap::new(),
            call_sequence: 0,
            history_limit,
            history_partial: false,
            calls_seen: HashSet::new(),
            turn: None,
            turns_seen: HashSet::new(),
            work_started: None,
            last_ended: None,
            finished: None,
            notices: HashMap::new(),
            spawn_asks: HashMap::new(),
            turns: Turns::default(),
        }
    }

    fn record_spawn(&mut self, call: &str, ask: &SpawnAsk) {
        let room = self.spawn_asks.len() < MAX_SPAWN_ASKS;
        match self.spawn_asks.get_mut(&ask.task) {
            Some(seen) => {
                if seen.as_ref().is_some_and(|(first, _)| first != call) {
                    *seen = None;
                }
            }
            None if room => {
                let asked = Some((call.to_owned(), ask.model.clone()));
                self.spawn_asks.insert(ask.task.clone(), asked);
            }
            None => {}
        }
    }

    /// The model this thread asked for when it launched `child`: only when the task name of the child names one
    /// call and one child. `named` counts the children of this thread by task name.
    fn asked_model(&self, child: &Thread, named: &HashMap<&str, usize>) -> Option<String> {
        let task = child.identity.task.as_deref()?;
        // with a partial history there may be a second call that was never seen
        if self.history_partial || named.get(task) != Some(&1) {
            return None;
        }
        self.spawn_asks.get(task)?.as_ref()?.1.clone()
    }

    fn accepts(&self, record: &Record) -> bool {
        if record
            .owner
            .as_ref()
            .is_some_and(|owner| owner != &self.identity.id)
        {
            return false;
        }
        if let Some(start) = self.identity.history_start {
            return record.ordinal.is_some_and(|ordinal| ordinal >= start);
        }
        if self.identity.needs_attribution && record.owner.is_none() {
            // A typed, local start establishes its turn for later scoped events.
            let turn = match &record.event {
                Event::End { turn, .. } => Some(turn),
                Event::Model { turn, .. }
                | Event::Compacted { turn }
                | Event::Call { turn, .. }
                | Event::Output { turn, .. }
                | Event::Child { turn, .. } => turn.as_ref(),
                _ => None,
            };
            return turn.is_some() && turn == self.turn.as_ref();
        }
        true
    }

    /// Something only a model produces arrived inside a turn.
    fn answered(&mut self, at: i64) {
        self.turns.answer(at, self.model.as_deref());
    }

    fn set_activity(&mut self, activity: Activity, tool_name: Option<&'static str>, at: i64) {
        self.last = self.last.max(at);
        self.turns.touch(at);
        if self.activity != activity || self.tool_name != tool_name {
            self.changed = self.changed.max(at);
            self.activity = activity;
            self.tool_name = tool_name;
        }
    }

    fn pending_activity(&mut self, at: i64) {
        if let Some((_, tool)) = self.pending.last_key_value() {
            self.set_activity(tool.activity, tool.name, at);
        } else {
            self.set_activity(Activity::Thinking, None, at);
        }
    }

    fn is_turn(&self, turn: Option<&str>, at: i64) -> bool {
        self.turn
            .as_deref()
            .is_some_and(|current| turn.map_or(true, |id| id == current))
            && self.work_started.is_some_and(|start| at >= start)
    }

    fn history_count(&self) -> usize {
        self.calls_seen.len() + self.turns_seen.len() + self.notices.len()
    }

    fn apply(&mut self, record: &Record, now: i64, ordinal_count: usize) {
        let can_remember = self.history_count() + ordinal_count < self.history_limit;
        let at = record.at.min(now);
        match &record.event {
            Event::Identity(_) => {}
            Event::Start(turn) => {
                if self.work_started.is_some_and(|start| at < start)
                    || self.turns_seen.contains(turn)
                {
                    return;
                }
                if !can_remember {
                    self.history_partial = true;
                    return;
                }
                self.turns_seen.insert(turn.clone());
                self.turn = Some(turn.clone());
                self.work_started = Some(at);
                self.finished = None;
                // the previous one is over even if nothing said so
                self.turns.end();
                self.turns.ask(at);
                self.pending.clear();
                self.pending_by_id.clear();
                self.set_activity(Activity::Thinking, None, at);
            }
            Event::End { turn, finished, answered } if self.is_turn(Some(turn), at) => {
                self.turn = None;
                self.pending.clear();
                self.pending_by_id.clear();
                self.last_ended = Some(at);
                self.finished = finished.then_some(at);
                if *answered {
                    self.answered(at);
                }
                self.turns.touch(at);
                self.turns.end();
                let activity = if self.identity.parent.is_some() {
                    Activity::Done
                } else {
                    Activity::Waiting
                };
                self.set_activity(activity, None, at);
            }
            Event::Call { id, turn, tool, spawn } => {
                // a launch counts even outside a turn: missing it would make a repeated task name look unique
                if let Some(ask) = spawn {
                    self.record_spawn(id, ask);
                }
                if !self.is_turn(turn.as_deref(), at) || self.calls_seen.contains(id) {
                    return;
                }
                if !can_remember {
                    self.history_partial = true;
                    return;
                }
                self.answered(at);
                self.calls_seen.insert(id.clone());
                self.call_sequence += 1;
                self.pending_by_id.insert(id.clone(), self.call_sequence);
                self.pending.insert(self.call_sequence, *tool);
                self.pending_activity(at);
            }
            Event::Output { id, turn } if self.is_turn(turn.as_deref(), at) => {
                if let Some(sequence) = self.pending_by_id.remove(id) {
                    self.pending.remove(&sequence);
                    self.pending_activity(at);
                }
            }
            Event::Child { id, turn, started } => {
                if !can_remember && !self.notices.contains_key(id) {
                    self.history_partial = true;
                    return;
                }
                self.record_child_notice(id.clone(), turn.clone(), *started, at);
            }
            Event::Model { name, .. } => self.set_model(name, at),
            Event::Usage {
                typed,
                total,
                invalid_total,
                context,
                model,
            } => {
                let ledger = if *typed {
                    &mut self.typed
                } else {
                    &mut self.legacy
                };
                let before = ledger.total.map(|total| total.output);
                let update = ledger.update(*total, *invalid_total);
                let output = ledger.total.map(|total| total.output);
                if matches!(update, UsageUpdate::Invalid) {
                    return;
                }
                if let (true, Some(name)) = (*typed, model) {
                    self.set_model(name, at);
                }
                // Codex repeats its counters without having asked a model. Without earlier ones to compare, they count
                // only from the start of the thread.
                let from_start = !self.history_partial && !self.identity.needs_attribution;
                let before = before.or(from_start.then_some(0));
                if self.is_turn(None, at) && before.is_some_and(|before| output > Some(before)) {
                    self.answered(at);
                }
                if let Some(value) = context {
                    if self.compacted_at.map_or(true, |boundary| at >= boundary)
                        && self.context.map_or(true, |(previous, _)| at >= previous)
                    {
                        self.context = Some((at, *value));
                    }
                }
            }
            Event::Compacted { turn }
                if turn
                    .as_deref()
                    .map_or(true, |id| self.is_turn(Some(id), at)) =>
            {
                self.compacted_at = Some(self.compacted_at.map_or(at, |previous| previous.max(at)));
                if self.context.is_some_and(|(previous, _)| previous <= at) {
                    self.context = None;
                }
            }
            _ => {}
        }
    }

    fn record_child_notice(&mut self, id: String, turn: Option<String>, started: bool, at: i64) {
        if let Some(previous) = self.notices.get(&id) {
            if at < previous.at {
                return;
            }
            if started {
                // A repeated announcement of current work preserves its original start.
                if previous.started_at.is_some()
                    && previous.parent_turn == turn
                    && (previous.working || turn.is_some())
                {
                    return;
                }
            } else {
                if matches!((&previous.parent_turn, &turn), (Some(a), Some(b)) if a != b) {
                    return;
                }
                if !previous.working {
                    return;
                }
            }
        }
        if started
            && turn.as_deref().is_some_and(|id| {
                self.turns_seen.contains(id) && self.work_started.is_some_and(|start| at < start)
            })
        {
            return;
        }
        let previous = self.notices.remove(&id);
        let started_at = if started {
            Some(at)
        } else {
            previous.as_ref().and_then(|notice| notice.started_at)
        };
        let parent_turn = turn.or_else(|| previous.and_then(|notice| notice.parent_turn));
        self.notices.insert(
            id,
            ChildNotice {
                at,
                started_at,
                parent_turn,
                working: started,
            },
        );
    }

    /// `None` is a reported model that cannot be shown: the previous one is no longer true.
    fn set_model(&mut self, model: &Option<String>, at: i64) {
        if at >= self.model_at {
            self.model.clone_from(model);
            self.model_at = at;
        }
    }

    fn reconciled_activity(&self, notice: &ChildNotice) -> Option<Activity> {
        if self.last > notice.at || self.identity.parent.is_none() {
            return None;
        }
        let superseded = notice
            .started_at
            .is_some_and(|announced| self.last_ended.is_some_and(|ended| ended >= announced));
        if superseded {
            return None;
        }
        if notice.working {
            return (!self.activity.is_working()).then_some(Activity::Thinking);
        }
        (self.activity.is_working()
            || (self.activity != Activity::Done && notice.started_at.is_some()))
        .then_some(Activity::Done)
    }

    fn view(&self, depth: u8, root: &str) -> AgentView {
        let ledger = if self.typed.total.is_some() {
            &self.typed
        } else {
            &self.legacy
        };
        let tokens = Tokens {
            partial: ledger.total.is_none()
                || ledger.partial
                || self.typed.partial
                || self.history_partial,
            context: self.context.map_or(0, |(_, used)| used),
            ..ledger.total.unwrap_or_default()
        };
        let main = depth == 0;
        let role = match &self.identity.role {
            Some(role) if !main => role.clone(),
            _ => role_for(None, main),
        };
        AgentView {
            id: if main {
                "main".into()
            } else {
                self.identity.id.clone()
            },
            parent_id: self
                .identity
                .parent
                .as_deref()
                .map(|parent| if parent == root { "main" } else { parent }.to_owned()),
            role,
            description: self.identity.task.as_deref().filter(|_| !main).and_then(task_title),
            activity: self.activity,
            tool_name: self.tool_name.map(str::to_owned),
            target: None,
            activity_since: self.changed,
            started_at: self.started,
            round_started_at: None,
            cut_at: None,
            last_activity_at: self.last,
            tokens,
            model: self.model.clone(),
            model_via: self.identity.model_via.clone(),
            // set by `session`, which has the thread that launched it
            asked_model: None,
            model_differs: false,
            parent_known: true,
            spawn_depth: depth,
            counted_tenths: tokens.counted_tenths(),
            skills: Vec::new(),
        }
    }
}

/// The name the session gave to the work of a subagent, to be read: `fix_tests` is «Fix tests». The model wrote it, so
/// only a plain name counts: not an id, nor a path written with dashes (`C--Users-…`).
fn task_title(task: &str) -> Option<String> {
    let plain = task.len() <= 40
        && !task.contains("--")
        && task.split(['_', '-']).all(|word| word.len() <= 20)
        && !line::uuid(task)
        && task.bytes().any(|b| b.is_ascii_alphabetic())
        && task.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
    let text = task.replace(['_', '-'], " ");
    let text = text.trim();
    let first = text.chars().next().filter(|_| plain)?;
    Some(first.to_ascii_uppercase().to_string() + &text[1..])
}

/// The role a subagent reports: one of ours when the catalog knows it, and otherwise its own name if it is a plain
/// one. Another plugin's name is never read as ours.
pub(crate) fn safe_role(role: &str) -> Option<RoleInfo> {
    static ROOMS: OnceLock<HashSet<String>> = OnceLock::new();
    let rooms = ROOMS.get_or_init(|| {
        catalog()
            .teams
            .into_iter()
            .flat_map(|team| team.rooms.into_iter().map(|room| room.key))
            .filter(|key| !key.ends_with("-other"))
            .collect()
    });
    let plain = |name: &str| {
        (1..=64).contains(&name.len())
            && name.bytes().any(|b| b.is_ascii_alphanumeric())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    let name = role.rsplit(':').next()?;
    if !plain(name) {
        return None;
    }
    if is_foreign(role) {
        let found = role_for(Some(role), false);
        return found.plugin.is_some().then_some(found);
    }
    let ours = name.replace('_', "-");
    let known_alias = matches!(
        ours.as_str(),
        "architect" | "coder" | "engineer" | "tester" | "Explore" | "Plan"
    );
    // a retired agent has no room, but old installs still run it
    Some(if known_alias || rooms.contains(&ours) || is_retired(&ours) {
        role_for(Some(&ours), false)
    } else {
        unlisted(outside_role(name, title_case(name), None), role.contains(':'))
    })
}

fn assemble<'a>(
    threads: impl Iterator<Item = &'a Thread>,
    now: i64,
    cfg: &Config,
) -> Vec<SessionView> {
    let mut children: HashMap<&str, Vec<&Thread>> = HashMap::new();
    let mut roots = Vec::new();
    for thread in threads.filter(|thread| !thread.identity.inconsistent) {
        if let Some(parent) = thread.identity.parent.as_deref() {
            children.entry(parent).or_default().push(thread);
        } else {
            roots.push(thread);
        }
    }
    let mut sessions: Vec<_> = roots
        .into_iter()
        .map(|root| session(root, &children, now, cfg))
        .collect();
    sessions.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    sessions
}

fn session(
    root: &Thread,
    children: &HashMap<&str, Vec<&Thread>>,
    now: i64,
    cfg: &Config,
) -> SessionView {
    let mut agents = vec![root.view(0, &root.identity.id)];
    let mut queue = vec![(root, 0u8)];
    while let Some((parent, depth)) = queue.pop() {
        let siblings = children
            .get(parent.identity.id.as_str())
            .map_or(&[][..], Vec::as_slice);
        let mut named = HashMap::new();
        for task in siblings.iter().filter_map(|s| s.identity.task.as_deref()) {
            *named.entry(task).or_insert(0usize) += 1;
        }
        for &thread in siblings {
            let depth = depth.saturating_add(1);
            let mut agent = thread.view(depth, &root.identity.id);
            agent.asked_model = parent.asked_model(thread, &named);
            agent.model_differs = agent
                .asked_model
                .as_deref()
                .zip(agent.model.as_deref())
                .is_some_and(|(asked, used)| model_differs(asked, used));
            if let Some(notice) = parent.notices.get(&thread.identity.id) {
                if let Some(activity) = thread.reconciled_activity(notice) {
                    agent.activity = activity;
                    agent.activity_since = agent.activity_since.max(notice.at);
                    agent.last_activity_at = agent.last_activity_at.max(notice.at);
                    agent.tool_name = None;
                }
            }
            agents.push(agent);
            queue.push((thread, depth));
        }
    }
    let last_activity_at = agents
        .iter()
        .map(|agent| agent.last_activity_at)
        .max()
        .unwrap_or(root.last);
    let working = agents.iter().any(|agent| agent.activity.is_working());
    let wait = root.finished.filter(|_| !working).and_then(|finished| {
        let since = agents
            .iter()
            .skip(1)
            .filter(|agent| agent.activity == Activity::Done)
            .map(|agent| agent.activity_since)
            .fold(finished, i64::max);
        (now.saturating_sub(since) < cfg.finished_max_ms()).then_some(WaitInfo {
            reason: WaitReason::Finished,
            since,
        })
    });
    let status = if working {
        SessionStatus::Working
    } else if wait.is_some() {
        SessionStatus::Waiting
    } else {
        SessionStatus::Idle
    };
    let counted_tenths = agents.iter().fold(0u64, |total, agent| {
        total.saturating_add(agent.counted_tenths)
    });
    let tokens_partial = agents.iter().any(|agent| agent.tokens.partial);
    let role_totals = role_totals(&agents[1..]);
    let archived_done = retain_agents(&mut agents, crate::config::PEOPLE_MAX);
    agents[1..].sort_by(|a, b| {
        a.started_at
            .cmp(&b.started_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut active_teams: Vec<_> = agents
        .iter()
        .filter_map(|agent| agent.role.team.clone())
        .collect();
    active_teams.sort_by_key(|team| team_order(team));
    active_teams.dedup();
    if active_teams.is_empty() {
        active_teams.push("general".into());
    }
    SessionView {
        id: format!("{TOOL_ID}:{}", root.identity.id),
        title: "Codex".into(),
        display_name: None,
        project: root
            .identity
            .project
            .clone()
            .unwrap_or_else(|| "Codex".into()),
        cwd: String::new(),
        git_branch: None,
        status,
        wait,
        wait_detail: None,
        wait_tool_use_id: None,
        source: SessionSource::Mtime,
        tool: tool(),
        place_id: None,
        launched_by: None,
        provider: Some(SessionProvider::Codex),
        started_at: root.started,
        last_activity_at,
        agents,
        archived_done,
        active_teams,
        timeline_rev: 0,
        stale: None,
        counted_tenths,
        tokens_partial,
        tasks: None,
        story_rev: 0,
        role_totals,
        context: root.context.map(|(_, used_tokens)| ContextView {
            used_tokens,
            limit_tokens: None,
            percent: None,
            level: None,
        }),
    }
}

fn role_totals(agents: &[AgentView]) -> Vec<RoleTotal> {
    let mut totals = BTreeMap::new();
    for agent in agents {
        let total = totals.entry(&agent.role.key).or_insert_with(|| RoleTotal {
            key: agent.role.key.clone(),
            calls: 0,
            done_worked_ms: 0,
            counted_tenths: 0,
            tokens_partial: false,
            skills: Vec::new(),
        });
        total.calls = total.calls.saturating_add(1);
        total.counted_tenths = total.counted_tenths.saturating_add(agent.counted_tenths);
        total.tokens_partial |= agent.tokens.partial;
        if agent.activity == Activity::Done {
            total.done_worked_ms = total
                .done_worked_ms
                .saturating_add(agent.activity_since.saturating_sub(agent.started_at));
        }
    }
    totals.into_values().collect()
}

fn retain_agents(agents: &mut Vec<AgentView>, limit: usize) -> u32 {
    let before = agents.len();
    let mut done: Vec<_> = agents
        .iter()
        .filter(|agent| agent.activity == Activity::Done)
        .collect();
    done.sort_by(|a, b| {
        b.activity_since
            .cmp(&a.activity_since)
            .then_with(|| a.id.cmp(&b.id))
    });
    let parents: HashMap<_, _> = agents
        .iter()
        .filter_map(|agent| {
            agent
                .parent_id
                .as_deref()
                .map(|parent| (agent.id.as_str(), parent))
        })
        .collect();
    let mut keep = HashSet::new();
    for agent in agents
        .iter()
        .filter(|agent| agent.activity != Activity::Done)
        .chain(done.into_iter().take(limit))
    {
        let mut id = agent.id.as_str();
        while keep.insert(id.to_owned()) {
            let Some(parent) = parents.get(id) else {
                break;
            };
            id = parent;
        }
    }
    agents.retain(|agent| keep.contains(&agent.id));
    u32::try_from(before - agents.len()).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, day: &str, id: &str) -> PathBuf {
        let dir = root.join("2026/12").join(day);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-12-{day}T11-00-00-{id}.jsonl"));
        fs::write(
            &path,
            format!(
                "{{\"timestamp\":\"2026-12-{day}T11:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\"}}}}\n"
            ),
        )
        .unwrap();
        path
    }

    #[test]
    fn archived_day_after_discovery_does_not_drop_the_other_session() {
        let root = tempfile::tempdir().unwrap();
        let archived = "11111111-1111-4111-8111-111111111111";
        let survivor = "22222222-2222-4222-8222-222222222222";
        let source = put(root.path(), "01", archived);
        put(root.path(), "02", survivor);

        let mut stats = ReadStats::default();
        let paths: Vec<_> = discover(fs::read_dir(root.path()).unwrap(), &mut stats, None)
            .into_iter()
            .map(|(path, id, _)| (path, id))
            .collect();
        assert_eq!(paths.len(), 2);
        fs::rename(source.parent().unwrap(), root.path().join("archived")).unwrap();
        let threads = read_threads(paths, i64::MAX, &mut stats);
        assert_eq!(threads.len(), 1);
        assert!(threads.contains_key(survivor));
        assert_eq!(stats, ReadStats::default());
    }

    #[test]
    fn a_partial_history_names_no_asked_model() {
        let parent = "11111111-1111-4111-8111-111111111111";
        let child = "22222222-2222-4222-8222-222222222222";
        let spawn = serde_json::json!({"subagent":{"thread_spawn":{"parent_thread_id":parent,"agent_path":"/root/uno"}}});
        let line = |kind: &str, payload: serde_json::Value| {
            serde_json::json!({"timestamp":"2026-12-01T11:00:00Z","type":kind,"payload":payload}).to_string()
        };
        let read = |id: &str, limit: usize, lines: &[String]| {
            let mut rollout = Rollout::new(limit);
            for l in lines {
                rollout.apply_line(id, l.as_bytes(), i64::MAX, &mut ParseStats::default());
            }
            rollout.primary.unwrap().thread
        };
        let call = |call: &str, task: &str| {
            let arguments = serde_json::json!({"task_name":task,"model":"gpt-6.2-sol"}).to_string();
            line("response_item", serde_json::json!({"type":"function_call","name":"spawn_agent","call_id":call,"arguments":arguments}))
        };
        let lines = [
            line("session_meta", serde_json::json!({"id":parent})),
            line("event_msg", serde_json::json!({"type":"task_started","turn_id":"t"})),
            call("c1", "uno"),
            call("c2", "dos"),
            // the one that no longer fits: it could have been a second «uno»
            call("c3", "tres"),
        ];
        let one = read(child, usize::MAX, &[line("session_meta", serde_json::json!({"id":child,"source":spawn}))]);
        let named = HashMap::from([("uno", 1)]);
        let asked = |limit| read(parent, limit, &lines).asked_model(&one, &named);
        assert_eq!(asked(usize::MAX).as_deref(), Some("gpt-6.2-sol"));
        assert_eq!(asked(3), None);
    }

    #[test]
    fn a_subagent_says_the_name_of_its_work_only_if_it_is_a_plain_one() {
        let shown = [("arreglar_tests", "Arreglar tests"), ("fase-2b", "Fase 2b"), ("_x_", "X")];
        for (task, title) in shown {
            assert_eq!(task_title(task).as_deref(), Some(title), "{task}");
        }
        let long = "arreglar_".repeat(5);
        let id = "a2222222-2222-4222-8222-222222222222";
        let key = "k".repeat(21);
        for task in ["", "___", "123", "con espacio", "C:\\Users", "a.b", "ñandú", "a\nb", "C--Users-x-dev", id, &key, &long] {
            assert_eq!(task_title(task), None, "{task}");
        }
    }

    #[test]
    fn listing_errors_count_categories_without_paths() {
        let mut stats = ReadStats::default();
        assert!(stats
            .recover::<ReadDir>(Err(io::ErrorKind::NotFound.into()))
            .is_none());
        assert!(stats
            .recover::<ReadDir>(Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "synthetic path"
            )))
            .is_none());
        assert_eq!(stats.skipped_io, 1);
        assert!(!format!("{stats:?}").contains("synthetic path"));
    }
}
