use super::{
    assemble, dated_dirs, discover, is_link, line, metadata, open_rollout, rollout_id, snapshot,
    CodexLimits, ReadStats, Rollout, Thread,
};
use crate::model::{StaleReason, ToolTag};
use crate::place::{Folder, Listing, OldFile, Past, Readers, Shelf, Trace};
use crate::tail::{CHUNK, MAX_LINE};
use crate::{Config, Snapshot};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

pub const UPDATE_BYTES: usize = 1024 * 1024;
const HISTORY_LIMIT: usize = 100_000;
const MAX_PATHS_PER_UPDATE: usize = 128;
const HISTORY_SCAN_MS: i64 = 5 * 60_000;
// N4: the cold start looks once for a limit sample in the tails of older rollouts.
const COLD_AGE_MS: i64 = 7 * 24 * 60 * 60_000;
const COLD_FILES: usize = 32;
const COLD_TAIL: usize = 256 * 1024;
const FIVE_HOURS_MS: i64 = 5 * 60 * 60_000;
/// Most bytes of an old rollout of a folder that is looked for: the mark of who launched it comes with its first
/// message, which in the real rollouts ends up to 208 KB from the start. Of any other only the first line is read.
const PAST_BYTES: usize = 256 * 1024;
/// Of those, what is kept for its end, where the last work and model are.
const PAST_END: usize = 32 * 1024;
/// Most bytes read to get its first line.
const PAST_HEAD: usize = 64 * 1024;
const PAST_CHUNK: usize = 8 * 1024;

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateStats {
    pub bytes_read: usize,
    pub files_opened: usize,
    pub scan: ReadStats,
    pub projection_changed: bool,
    /// N4: tail reads of the cold start, counted apart from the followed rollouts.
    pub limits_opened: usize,
    pub limits_bytes: usize,
}

/// Incremental, single-owner state for one Codex sessions directory.
/// The host supplies watcher hints and periodically reconciles the metadata.
pub struct IncrementalReader {
    root: PathBuf,
    files: BTreeMap<PathBuf, Tracked>,
    pending: VecDeque<PathBuf>,
    queued: HashSet<PathBuf>,
    indexed: HashMap<String, BTreeSet<PathBuf>>,
    requested_parents: HashSet<PathBuf>,
    next_history_scan: i64,
    history_limit: usize,
    /// N4: the latest sample of each window; it outlives the rollouts it came from.
    limits: CodexLimits,
    /// N4: older rollouts to look into, newest first, with their modification time.
    cold: VecDeque<(PathBuf, i64)>,
    cold_armed: bool,
}

impl IncrementalReader {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            files: BTreeMap::new(),
            pending: VecDeque::new(),
            queued: HashSet::new(),
            indexed: HashMap::new(),
            requested_parents: HashSet::new(),
            next_history_scan: i64::MIN,
            history_limit: HISTORY_LIMIT,
            limits: CodexLimits::default(),
            cold: VecDeque::new(),
            cold_armed: false,
        }
    }

    /// Queue valid-looking rollout paths. Validation against links and file types
    /// is repeated when opening each candidate.
    pub fn queue_paths(&mut self, paths: impl IntoIterator<Item = PathBuf>) {
        for path in paths {
            let Some(id) = path_id(&self.root, &path) else {
                continue;
            };
            self.indexed
                .entry(id.to_owned())
                .or_default()
                .insert(path.clone());
            if self.queued.insert(path.clone()) {
                self.pending.push_back(path);
            }
        }
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty() || !self.cold.is_empty()
    }

    /// N4: the limit windows that hold at `now`, without filesystem I/O.
    pub fn limits(&self, now: i64) -> CodexLimits {
        self.limits.valid_at(now)
    }

    /// N4: the next reset after `now`.
    pub fn limits_deadline(&self, now: i64) -> Option<i64> {
        self.limits.next_expiry(now)
    }

    pub fn request_history_scan(&mut self) {
        self.next_history_scan = i64::MIN;
    }

    /// Reconcile new candidates and changes to observed files without reading rollout data.
    pub fn rescan(&mut self, now: i64, cfg: &Config) -> io::Result<ReadStats> {
        let mut stats = ReadStats::default();
        let Some(root) = metadata(&self.root)? else {
            self.clear();
            return Ok(stats);
        };
        stats.linked_root = is_link(&root);
        if stats.linked_root || !root.is_dir() {
            self.clear();
            return Ok(stats);
        }
        let entries = fs::read_dir(&self.root).map_err(|err| io::Error::from(err.kind()))?;
        let cutoff = now.saturating_sub(retention_ms(cfg));
        let history_scan = now >= self.next_history_scan;
        let found = discover(entries, &mut stats, (!history_scan).then_some(cutoff));
        if history_scan {
            if stats.skipped_io == 0 {
                self.indexed.clear();
            }
            self.next_history_scan = now.saturating_add(HISTORY_SCAN_MS);
        }
        // An old rollout nobody follows only needs its place in the index. The stat of
        // `discover` already says so; checking its four directories again made a full scan
        // of thousands of files hold the worker for seconds.
        let mut paths: BTreeSet<PathBuf> = self.files.keys().cloned().collect();
        let mut older = Vec::new();
        let oldest = now.saturating_sub(COLD_AGE_MS);
        for (path, id, meta) in found {
            self.indexed.entry(id).or_default().insert(path.clone());
            let stamp = Stamp::new(&meta);
            if !stamp.older_than(cutoff) {
                paths.insert(path);
            } else if !self.cold_armed && !stamp.older_than(oldest) {
                older.push((stamp.modified_ms(), path));
            }
        }
        // Armed here: with no recent rollout the host would never call `update`.
        if !self.cold_armed {
            self.cold_armed = true;
            older.sort_unstable_by(|a, b| b.cmp(a));
            older.truncate(COLD_FILES);
            self.cold = older.into_iter().map(|(at, path)| (path, at)).collect();
        }
        self.requested_parents.clear();
        let mut changed = Vec::new();
        for path in paths {
            match candidate_metadata(&self.root, &path) {
                Ok(Some(meta)) => {
                    let stamp = Stamp::new(&meta);
                    if !self.files.contains_key(&path) && stamp.older_than(cutoff) {
                        continue;
                    }
                    if self.files.get(&path).map_or(true, |tracked| {
                        tracked.stamp != stamp
                            || tracked
                                .cursor
                                .as_ref()
                                .is_some_and(|cursor| cursor.offset < stamp.len)
                    }) {
                        changed.push(path);
                    }
                }
                Ok(None) => {
                    self.files.remove(&path);
                }
                Err(_) => stats.skipped_io += 1,
            }
        }
        self.queue_paths(changed);
        self.queue_missing_ancestors(cutoff);
        Ok(stats)
    }

    /// An active child can refer to an older parent whose mtime is outside
    /// the retention window. Follow only validated IDs in the discovered index.
    fn queue_missing_ancestors(&mut self, cutoff: i64) {
        let threads = self.threads();
        let mut missing = BTreeSet::new();
        let mut visited = HashSet::new();
        for thread in threads
            .values()
            .filter(|thread| !thread.identity.inconsistent && thread.last > cutoff)
        {
            let mut parent = thread.identity.parent.as_deref();
            while let Some(id) = parent.filter(|id| visited.insert(*id)) {
                let Some(thread) = threads.get(id) else {
                    missing.insert(id.to_owned());
                    break;
                };
                parent = thread.identity.parent.as_deref();
            }
        }
        let paths: Vec<_> = missing
            .into_iter()
            .flat_map(|id| self.indexed.get(&id).into_iter().flatten())
            .filter(|path| self.requested_parents.insert((*path).clone()))
            .cloned()
            .collect();
        self.queue_paths(paths);
    }

    fn clear(&mut self) {
        self.files.clear();
        self.pending.clear();
        self.queued.clear();
        self.indexed.clear();
        self.requested_parents.clear();
        self.next_history_scan = i64::MIN;
        self.limits = CodexLimits::default();
        self.cold.clear();
    }

    /// Consume up to a byte budget. Errors leave other files and the last good
    /// generation intact. A later watcher event or rescan can retry the path.
    pub fn update(&mut self, now: i64, byte_budget: usize, cfg: &Config) -> UpdateStats {
        let cutoff = now.saturating_sub(retention_ms(cfg));
        let mut stats = UpdateStats::default();
        for _ in 0..self.pending.len().min(MAX_PATHS_PER_UPDATE) {
            let remaining = byte_budget.saturating_sub(stats.bytes_read);
            if remaining == 0 {
                break;
            }
            let Some(path) = self.pending.pop_front() else {
                break;
            };
            self.queued.remove(&path);
            match self.update_file(&path, now, cutoff, remaining, &mut stats) {
                Ok(true) => self.queue_paths([path]),
                Ok(false) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    stats.projection_changed |= self.forget(&path);
                }
                Err(_) => stats.scan.skipped_io += 1,
            }
        }
        if stats.projection_changed {
            self.queue_missing_ancestors(cutoff);
        }
        if self.pending.is_empty() {
            self.read_cold(now, byte_budget, &mut stats);
        }
        stats
    }

    /// N4: spend what is left of the budget on the tails of older rollouts. It stops when both
    /// windows have data, or when the next file is older than the newest sample found.
    fn read_cold(&mut self, now: i64, byte_budget: usize, stats: &mut UpdateStats) {
        while let Some((path, modified)) = self.cold.pop_front() {
            let valid = self.limits.valid_at(now);
            if (valid.five_hour.is_some() && valid.week.is_some())
                || self.limits.latest_sample().is_some_and(|at| modified < at)
            {
                self.cold.clear();
                return;
            }
            let meta = match candidate_metadata(&self.root, &path) {
                Ok(Some(meta)) => meta,
                Ok(None) => continue,
                Err(_) => {
                    stats.scan.skipped_io += 1;
                    continue;
                }
            };
            let want = usize::try_from(meta.len())
                .unwrap_or(usize::MAX)
                .min(COLD_TAIL)
                .min(byte_budget);
            let remaining = byte_budget.saturating_sub(stats.bytes_read + stats.limits_bytes);
            if remaining == 0 || want > remaining {
                self.cold.push_front((path, modified));
                return;
            }
            match read_tail(&path, want, now, stats) {
                Ok(mut found) => {
                    if modified < now.saturating_sub(FIVE_HOURS_MS) {
                        found.five_hour = None;
                    }
                    self.limits.merge(found, now);
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(_) => stats.scan.skipped_io += 1,
            }
        }
    }

    fn forget(&mut self, path: &Path) -> bool {
        self.files
            .remove(path)
            .is_some_and(|tracked| tracked.rollout().is_some())
    }

    fn update_file(
        &mut self,
        path: &Path,
        now: i64,
        cutoff: i64,
        budget: usize,
        stats: &mut UpdateStats,
    ) -> io::Result<bool> {
        let Some(id) = path_id(&self.root, path) else {
            return Ok(false);
        };
        let Some(candidate) = candidate_metadata(&self.root, path)? else {
            stats.projection_changed |= self.forget(path);
            return Ok(false);
        };
        let forced_parent = self.requested_parents.contains(path);
        if !forced_parent
            && !self.files.contains_key(path)
            && Stamp::new(&candidate).older_than(cutoff)
        {
            return Ok(false);
        }
        let Some((mut file, meta)) = open_rollout(path)? else {
            stats.projection_changed |= self.forget(path);
            return Ok(false);
        };
        stats.files_opened += 1;
        let stamp = Stamp::new(&meta);
        let identity = file_identity(&file, &meta)?;
        let limit = self.history_limit;
        let tracked = self
            .files
            .entry(path.to_owned())
            .or_insert_with(|| Tracked {
                stamp,
                identity,
                cursor: Some(Cursor::new(limit)),
                previous: None,
                complete: false,
            });
        // Writers can update mtime when they close a file already read to EOF.
        // A change of mtime alone is a hint to re-stat, not a new generation.
        let reset = identity != tracked.identity
            || stamp.created != tracked.stamp.created
            || stamp.len < tracked.stamp.len;
        if reset {
            let previous = tracked
                .cursor
                .take()
                .filter(|_| tracked.complete)
                .map(|cursor| cursor.rollout);
            tracked.previous = tracked.previous.take().or(previous);
            tracked.complete = false;
        }
        if tracked.cursor.is_none() && !reset && !forced_parent && stamp.len == tracked.stamp.len {
            tracked.stamp = stamp;
            return Ok(false);
        }
        let cursor = tracked.cursor.get_or_insert_with(|| Cursor::new(limit));
        tracked.identity = identity;
        tracked.stamp = stamp;
        let offset_before = cursor.offset;
        let read = cursor.read(&mut file, id, stamp.len, now, budget, stats);
        let advanced = cursor.offset > offset_before;
        // N4: like the projection, a new generation gives its samples only from its first EOF.
        if tracked.complete || cursor.offset == stamp.len {
            self.limits.merge(cursor.rollout.take_limits(), now);
        }
        if cursor.offset == stamp.len {
            stats.projection_changed |= !tracked.complete || advanced;
            tracked.complete = true;
            tracked.previous = None;
            return read.map(|()| false);
        }
        // A completed generation can continue to publish appended whole lines.
        // A new or replaced file publishes only after reaching its initial EOF.
        stats.projection_changed |= tracked.complete && advanced;
        read.map(|()| advanced)
    }

    fn threads(&self) -> HashMap<&str, &Thread> {
        let mut threads: HashMap<&str, &Thread> = HashMap::new();
        for tracked in self.files.values() {
            let Some(thread) = tracked.rollout().and_then(Rollout::thread) else {
                continue;
            };
            let id = thread.identity.id.as_str();
            if threads.get(id).map_or(true, |old| stands_over(thread, old)) {
                threads.insert(id, thread);
            }
        }
        threads
    }

    /// The rollout that stands for a session id (`codex:…`), and its thread.
    fn rollout(&self, session: &str) -> Option<(&Rollout, &Thread)> {
        let id = session.strip_prefix("codex:")?;
        let rollouts = self.files.values().filter_map(Tracked::rollout);
        let same = rollouts.filter_map(|rollout| Some((rollout, rollout.thread().filter(|thread| thread.identity.id == id)?)));
        same.reduce(|old, next| if stands_over(next.1, old.1) { next } else { old })
    }

    /// Serve the reduced state without filesystem I/O.
    pub fn snapshot(&self, now: i64, cfg: &Config) -> Snapshot {
        let threads = self.threads();
        let mut sessions = assemble(threads.values().copied(), now, cfg);
        sessions.retain_mut(|session| {
            let age = now.saturating_sub(session.last_activity_at);
            if age >= cfg.stale_after_ms() {
                session.stale = Some(StaleReason::Quiet);
            }
            age < retention_ms(cfg)
        });
        snapshot(now, sessions)
    }

    /// The next time-only change possible in the current projection.
    pub fn next_deadline(snapshot: &Snapshot, now: i64, cfg: &Config) -> Option<i64> {
        snapshot
            .sessions
            .iter()
            .flat_map(|session| {
                [
                    Some(
                        session
                            .last_activity_at
                            .saturating_add(cfg.stale_after_ms()),
                    ),
                    Some(session.last_activity_at.saturating_add(retention_ms(cfg))),
                    session
                        .wait
                        .as_ref()
                        .map(|wait| wait.since.saturating_add(cfg.finished_max_ms())),
                ]
            })
            .flatten()
            .filter(|&deadline| deadline > now)
            .min()
    }

    /// Drop old reductions while keeping the last observed file stamp. A later
    /// append rehydrates just the resumed rollout.
    pub fn prune(&mut self, now: i64, cfg: &Config, snapshot: &Snapshot) {
        let cutoff = now.saturating_sub(retention_ms(cfg));
        let visible = snapshot
            .sessions
            .iter()
            .filter_map(|session| session.id.strip_prefix("codex:"))
            .collect::<HashSet<_>>();
        let threads = self.threads();
        let mut retain = HashMap::new();
        for (&id, thread) in &threads {
            if thread.last > cutoff {
                retain.insert(id, true);
                continue;
            }
            let mut visiting = HashSet::new();
            let mut ancestor = id;
            let keep = loop {
                if let Some(&keep) = retain.get(ancestor) {
                    break keep;
                }
                if !visiting.insert(ancestor) {
                    break false;
                }
                let Some(parent) = threads
                    .get(ancestor)
                    .and_then(|thread| thread.identity.parent.as_deref())
                else {
                    break visible.contains(ancestor);
                };
                ancestor = parent;
            };
            retain.extend(visiting.into_iter().map(|id| (id, keep)));
        }
        let evict: Vec<_> = self
            .files
            .iter()
            .filter(|(path, tracked)| {
                !self.queued.contains(*path)
                    && !tracked.has_unread()
                    && tracked
                        .rollout()
                        .and_then(Rollout::thread)
                        .is_some_and(|thread| {
                            !retain
                                .get(thread.identity.id.as_str())
                                .copied()
                                .unwrap_or(false)
                        })
            })
            .map(|(path, _)| path.clone())
            .collect();
        for path in evict {
            self.requested_parents.remove(&path);
            if let Some(tracked) = self.files.get_mut(&path) {
                tracked.cursor = None;
                tracked.previous = None;
                tracked.complete = false;
            }
        }
        self.files.retain(|path, tracked| {
            tracked.rollout().and_then(Rollout::thread).is_some()
                || self.queued.contains(path)
                || tracked.has_unread()
                || !tracked.stamp.older_than(cutoff)
        });
    }
}

impl Readers for IncrementalReader {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.rollout(id)?.1.identity.folder.clone()
    }

    /// A Codex that stops for its limits says nothing about it: it ends its turn or goes quiet.
    fn trace(&self, id: &str) -> Trace {
        let Some((rollout, thread)) = self.rollout(id) else { return Trace::default() };
        let mut turns = thread.turns.clone();
        if thread.history_partial {
            turns.set_partial();
        }
        let (branch, mark) = (thread.identity.branch.clone(), rollout.mark());
        Trace { turns: Some(turns), branch, mark, ..Trace::default() }
    }
}

/// What the complete lines of a part of a rollout add to what is known of its session.
fn note_past(past: &mut Past, bytes: &[u8]) {
    for chunk in bytes.split_inclusive(|&byte| byte == b'\n') {
        let Some(body) = chunk.strip_suffix(b"\n").filter(|body| !body.is_empty()) else { continue };
        let Ok(record) = line::parse(body) else {
            // it may have been the first message
            past.first_message.get_or_insert(None);
            continue;
        };
        let Some(record) = record else { continue };
        // a fork brings the lines of the thread it comes from, and a line can name another one
        let other = record.owner.as_ref().is_some_and(|owner| Some(owner.as_str()) != past.id.strip_prefix("codex:"));
        if other || record.at < past.started_at {
            continue;
        }
        let worked = match record.event {
            line::Event::Message(mark) => {
                past.first_message.get_or_insert(mark);
                false
            }
            line::Event::Model { name, .. } => {
                past.model = name.or(past.model.take());
                false
            }
            line::Event::Usage { total, model, .. } => {
                if let Some(Some(name)) = model {
                    past.model = Some(name);
                }
                total.is_some_and(|total| total.output > 0)
            }
            line::Event::Call { .. } | line::Event::Output { .. } => true,
            // once a model worked, the end of its turn is part of that work
            line::Event::End { answered, .. } => answered || past.worked_at.is_some(),
            _ => false,
        };
        if worked {
            past.worked_at = past.worked_at.max(Some(record.at));
        }
    }
}

/// The folders of a date level, listed when they are reached.
fn under(dir: PathBuf, width: usize) -> impl Iterator<Item = PathBuf> {
    let found = fs::read_dir(dir).map(|entries| dated_dirs(entries, width, &mut ReadStats::default()));
    found.unwrap_or_default().into_iter().map(|(path, _)| path)
}

/// The old sessions of Codex: their rollouts do not say their folder in their names, so every recent one is listed.
impl Shelf for IncrementalReader {
    fn list(&self, _roots: &[Folder], since: i64) -> Listing {
        let plain = metadata(&self.root).ok().flatten().is_some_and(|meta| meta.is_dir() && !is_link(&meta));
        let years = plain.then(|| under(self.root.clone(), 4)).into_iter().flatten();
        let days = years.flat_map(|year| under(year, 2)).flat_map(|month| under(month, 2));
        let entries = days.flat_map(|day| fs::read_dir(day).into_iter().flatten());
        Box::new(entries.map(move |entry| {
            let entry = entry.ok()?;
            entry.file_name().to_str().and_then(rollout_id)?;
            let path = entry.path();
            let meta = metadata(&path).ok().flatten().filter(|meta| meta.is_file() && !is_link(meta))?;
            let modified = Stamp::new(&meta).modified_ms();
            (modified >= since).then_some(OldFile { path, len: meta.len(), modified })
        }))
    }

    fn file_bytes(&self) -> usize {
        PAST_BYTES
    }

    /// The first line says who it is. A subagent is no session.
    fn head(&self, path: &Path) -> (Option<Past>, usize) {
        let mut bytes = Vec::new();
        let Some(id) = path_id(&self.root, path) else { return (None, 0) };
        let Ok(Some((mut file, _))) = open_rollout(path) else { return (None, 0) };
        let mut chunk = [0; PAST_CHUNK];
        while !bytes.contains(&b'\n') && bytes.len() < PAST_HEAD {
            let want = PAST_CHUNK.min(PAST_HEAD - bytes.len());
            match file.read(&mut chunk[..want]) {
                Ok(0) | Err(_) => break,
                Ok(count) => bytes.extend_from_slice(&chunk[..count]),
            }
        }
        let past = bytes.iter().position(|&byte| byte == b'\n').and_then(|first| {
            let record = line::parse(&bytes[..first]).ok()??;
            let line::Event::Identity(identity) = record.event else { return None };
            if identity.id != id || identity.parent.is_some() || identity.inconsistent {
                return None;
            }
            let end = bytes.iter().rposition(|&byte| byte == b'\n')? + 1;
            let mut past = Past {
                id: format!("{}:{id}", super::TOOL_ID),
                tool: ToolTag { id: super::TOOL_ID.into(), label: super::tool().label },
                folder: identity.folder?,
                started_at: record.at,
                worked_at: None,
                model: None,
                // the first message of a fork is the one of the thread it comes from
                first_message: identity.forked.then_some(None),
                launched: Vec::new(),
                bytes: bytes.len(),
                offset: end as u64,
            };
            note_past(&mut past, &bytes[first + 1..end]);
            Some(past)
        });
        (past, bytes.len())
    }

    /// Only for a folder that is looked for: it reads on until the first message, which says whether Orca sent it,
    /// and then the end.
    fn rest(&self, path: &Path, past: &mut Past) -> usize {
        let Ok(Some((mut file, meta))) = open_rollout(path) else { return 0 };
        if file.seek(SeekFrom::Start(past.offset)).is_err() {
            return 0;
        }
        let room = PAST_BYTES.saturating_sub(past.bytes + PAST_END);
        let (mut pending, mut chunk, mut read) = (Vec::new(), [0; PAST_CHUNK], 0);
        while past.first_message.is_none() && read < room {
            let Ok(count @ 1..) = file.read(&mut chunk[..PAST_CHUNK.min(room - read)]) else { break };
            read += count;
            pending.extend_from_slice(&chunk[..count]);
            if let Some(end) = pending.iter().rposition(|&byte| byte == b'\n') {
                note_past(past, &pending[..=end]);
                past.offset += end as u64 + 1;
                pending.drain(..=end);
            }
        }
        let start = past.offset.max(meta.len().saturating_sub(PAST_END as u64));
        let mut bytes = Vec::new();
        if file.seek(SeekFrom::Start(start)).is_err() || file.take(PAST_END as u64).read_to_end(&mut bytes).is_err() {
            return read;
        }
        // after a gap the first line is a piece of one, and the first message can be in what was not read
        let mut from = 0;
        if start > past.offset {
            past.first_message.get_or_insert(None);
            from = bytes.iter().position(|&byte| byte == b'\n').map_or(bytes.len(), |at| at + 1);
        }
        note_past(past, &bytes[from..]);
        read + bytes.len()
    }
}

/// Which of two rollouts of one thread counts, `next` being the one with the later path: the one with the latest sign
/// and, if they tie, the later path, which begins with its date.
fn stands_over(next: &Thread, old: &Thread) -> bool {
    next.last >= old.last
}

fn retention_ms(cfg: &Config) -> i64 {
    cfg.stale_after_ms() + i64::from(cfg.active_window_minutes.clamp(1, 10_080)) * 60_000
}

/// The samples in the last `want` bytes of a rollout; a line cut at the start is dropped.
fn read_tail(
    path: &Path,
    want: usize,
    now: i64,
    stats: &mut UpdateStats,
) -> io::Result<CodexLimits> {
    let mut found = CodexLimits::default();
    let Some((mut file, meta)) = open_rollout(path)? else {
        return Ok(found);
    };
    stats.limits_opened += 1;
    let start = meta.len().saturating_sub(want as u64);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::with_capacity(want);
    file.take(want as u64).read_to_end(&mut bytes)?;
    stats.limits_bytes += bytes.len();
    let cut = usize::from(start > 0);
    for chunk in bytes.split_inclusive(|&byte| byte == b'\n').skip(cut) {
        let sample = chunk.strip_suffix(b"\n").and_then(line::limits_of);
        if let Some(sample) = sample {
            found.merge(sample, now);
        }
    }
    Ok(found)
}

struct Tracked {
    stamp: Stamp,
    identity: (u64, u64),
    cursor: Option<Cursor>,
    previous: Option<Rollout>,
    complete: bool,
}

impl Tracked {
    fn rollout(&self) -> Option<&Rollout> {
        self.previous.as_ref().or_else(|| {
            self.cursor
                .as_ref()
                .filter(|_| self.complete)
                .map(|cursor| &cursor.rollout)
        })
    }

    fn has_unread(&self) -> bool {
        self.cursor
            .as_ref()
            .is_some_and(|cursor| cursor.offset < self.stamp.len)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    created: Option<SystemTime>,
}

impl Stamp {
    fn older_than(self, cutoff: i64) -> bool {
        self.modified
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .is_some_and(|elapsed| elapsed.as_millis() < cutoff.max(0) as u128)
    }

    fn modified_ms(self) -> i64 {
        self.modified
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |elapsed| {
                i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
            })
    }

    fn new(meta: &Metadata) -> Self {
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            created: meta.created().ok(),
        }
    }
}

#[cfg(windows)]
fn file_identity(file: &File, _: &Metadata) -> io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // The open File owns the handle and the API initializes the output on success.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error().kind().into());
    }
    // The successful call above initialized every field read here.
    let info = unsafe { info.assume_init() };
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Ok((u64::from(info.dwVolumeSerialNumber), index))
}

#[cfg(unix)]
fn file_identity(_: &File, meta: &Metadata) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(any(unix, windows)))]
fn file_identity(_: &File, meta: &Metadata) -> io::Result<(u64, u64)> {
    let created = meta
        .created()?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(io::Error::other)?;
    Ok((created.as_secs(), u64::from(created.subsec_nanos())))
}

/// Extract a checked date and filename without accepting traversal components.
fn path_id<'a>(root: &Path, path: &'a Path) -> Option<&'a str> {
    let mut parts = path.strip_prefix(root).ok()?.components();
    let (year, month, day, name) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let (
        Component::Normal(year),
        Component::Normal(month),
        Component::Normal(day),
        Component::Normal(name),
    ) = (year, month, day, name)
    else {
        return None;
    };
    let (year, month, day) = (
        super::decimal(year.to_str()?, 4)?,
        super::decimal(month.to_str()?, 2)?,
        super::decimal(day.to_str()?, 2)?,
    );
    (parts.next().is_none() && line::valid_date(year, month, day))
        .then(|| rollout_id(name.to_str()?))
        .flatten()
}

fn candidate_metadata(root: &Path, path: &Path) -> io::Result<Option<Metadata>> {
    #[cfg(test)]
    tests::CANDIDATES.with(|count| count.set(count.get() + 1));
    let ancestors: Vec<_> = path.ancestors().skip(1).take(4).collect();
    for dir in ancestors.into_iter().rev() {
        if !dir.starts_with(root)
            || !metadata(dir)?.is_some_and(|meta| meta.is_dir() && !is_link(&meta))
        {
            return Ok(None);
        }
    }
    Ok(metadata(path)?.filter(|meta| meta.is_file() && !is_link(meta)))
}

struct Cursor {
    offset: u64,
    partial: Vec<u8>,
    skipping: bool,
    rollout: Rollout,
}

impl Cursor {
    fn new(history_limit: usize) -> Self {
        Self {
            offset: 0,
            partial: Vec::new(),
            skipping: false,
            rollout: Rollout::new(history_limit),
        }
    }

    fn read(
        &mut self,
        file: &mut File,
        id: &str,
        len: u64,
        now: i64,
        budget: usize,
        stats: &mut UpdateStats,
    ) -> io::Result<()> {
        let mut remaining = usize::try_from(len.saturating_sub(self.offset))
            .unwrap_or(usize::MAX)
            .min(budget);
        if remaining == 0 {
            return Ok(());
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = vec![0; remaining.min(CHUNK)];
        while remaining > 0 {
            let limit = remaining.min(bytes.len());
            let count = file.read(&mut bytes[..limit])?;
            if count == 0 {
                break;
            }
            self.feed(id, &bytes[..count], now, &mut stats.scan.lines);
            self.offset += count as u64;
            stats.bytes_read += count;
            remaining -= count;
        }
        Ok(())
    }

    fn feed(&mut self, id: &str, bytes: &[u8], now: i64, stats: &mut crate::line::ParseStats) {
        let mut chunks = bytes.split_inclusive(|&byte| byte == b'\n');
        for chunk in &mut chunks {
            let end = chunk.last() == Some(&b'\n');
            let body = &chunk[..chunk.len() - usize::from(end)];
            if !self.skipping {
                if body.len() > MAX_LINE - self.partial.len() {
                    clear_line(&mut self.partial);
                    self.skipping = true;
                    stats.oversized += 1;
                    self.rollout.lost_line();
                } else {
                    self.partial.extend_from_slice(body);
                }
            }
            if end {
                if !self.skipping {
                    self.rollout.apply_line(id, &self.partial, now, stats);
                }
                clear_line(&mut self.partial);
                self.skipping = false;
            }
        }
    }
}

fn clear_line(line: &mut Vec<u8>) {
    line.clear();
    if line.capacity() > UPDATE_BYTES {
        line.shrink_to(CHUNK);
    }
}

pub(super) fn recent_day(year: u32, month: u32, day: u32, cutoff: i64) -> bool {
    const DAY_MS: i64 = 24 * 60 * 60 * 1000;
    line::utc_timestamp(&format!("{year:04}-{month:02}-{day:02}T00:00:00Z"))
        .is_some_and(|at| at >= cutoff.div_euclid(DAY_MS) * DAY_MS - DAY_MS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Activity, SessionStatus};
    use std::io::Write;

    thread_local! {
        pub(super) static CANDIDATES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    }

    const ROOT: &str = "11111111-1111-4111-8111-111111111111";
    const OTHER: &str = "22222222-2222-4222-8222-222222222222";
    const FORK: &str = "44444444-4444-4444-8444-444444444444";

    fn time(sec: u8) -> i64 {
        line::utc_timestamp(&format!("2026-12-01T11:00:{sec:02}Z")).unwrap()
    }

    fn meta(id: &str, sec: u8) -> String {
        format!("{{\"timestamp\":\"2026-12-01T11:00:{sec:02}Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\"}}}}\n")
    }

    fn event(turn: &str, kind: &str, sec: u8) -> String {
        format!("{{\"timestamp\":\"2026-12-01T11:00:{sec:02}Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"{kind}\",\"turn_id\":\"{turn}\"}}}}\n")
    }

    fn put(dir: &Path, day: &str, id: &str, body: impl AsRef<[u8]>) -> PathBuf {
        let date = dir.join("2026/12").join(day);
        fs::create_dir_all(&date).unwrap();
        let file = date.join(format!("rollout-2026-12-{day}T11-00-00-{id}.jsonl"));
        fs::write(&file, body).unwrap();
        file
    }

    fn append(file: &Path, text: &[u8]) {
        let mut appender = fs::OpenOptions::new().append(true).open(file).unwrap();
        appender.write_all(text).unwrap();
    }

    #[test]
    fn reads_only_appended_bytes_and_resumes_at_line_boundaries() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let first = put(tmp.path(), "01", ROOT, meta(ROOT, 0));
        put(tmp.path(), "01", OTHER, meta(OTHER, 0));
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.rescan(time(9), &cfg).unwrap();
        assert_eq!(reader.update(time(9), UPDATE_BYTES, &cfg).files_opened, 2);
        assert_eq!(reader.snapshot(time(9), &cfg).sessions.len(), 2);

        for _ in 0..10 {
            reader.rescan(time(9), &cfg).unwrap();
            assert_eq!(
                reader.update(time(9), UPDATE_BYTES, &cfg),
                UpdateStats::default()
            );
            assert_eq!(reader.snapshot(time(9), &cfg).sessions.len(), 2);
        }

        let text = event("a", "task_started", 1);
        let mut bytes = vec![b' '; 4096 - text.len()];
        bytes.extend_from_slice(text.as_bytes());
        append(&first, &bytes[..4095]);
        reader.queue_paths([first.clone(), first.clone()]);
        let chunk = reader.update(time(9), 1024, &cfg);
        assert_eq!(chunk.bytes_read, 1024);
        assert_eq!(chunk.files_opened, 1);
        assert!(reader.has_pending());
        assert_eq!(reader.update(time(9), UPDATE_BYTES, &cfg).bytes_read, 3071);
        assert!(reader
            .snapshot(time(9), &cfg)
            .sessions
            .iter()
            .all(|s| s.status == SessionStatus::Idle));

        append(&first, &bytes[4095..]);
        reader.queue_paths([first.clone(), first]);
        let completed = reader.update(time(9), UPDATE_BYTES, &cfg);
        assert_eq!(completed.bytes_read, 1);
        assert_eq!(completed.files_opened, 1);
        let expected = super::super::read_sessions(tmp.path(), time(9), &cfg)
            .unwrap()
            .0;
        assert_eq!(reader.snapshot(time(9), &cfg), expected);

        let path = reader
            .files
            .keys()
            .find(|path| path.to_str().unwrap().contains(ROOT))
            .unwrap();
        filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(1_800_000_000, 0))
            .unwrap();
        reader.rescan(time(9), &cfg).unwrap();
        assert_eq!(reader.update(time(9), UPDATE_BYTES, &cfg).bytes_read, 0);
        assert_eq!(reader.snapshot(time(9), &cfg), expected);
    }

    #[test]
    fn recovers_missing_watch_events_and_generations() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let cfg = Config::default();
        let mut reader = IncrementalReader::new(root.clone());
        assert_eq!(reader.rescan(time(9), &cfg).unwrap(), ReadStats::default());

        let first = put(
            &root,
            "01",
            ROOT,
            meta(ROOT, 0) + &event("a", "task_started", 1),
        );
        put(&root, "02", OTHER, meta(OTHER, 0));
        reader.rescan(time(9), &cfg).unwrap();
        assert_eq!(reader.update(time(9), UPDATE_BYTES, &cfg).files_opened, 2);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Working
        );

        let replaced = put(
            &root,
            "03",
            ROOT,
            meta(ROOT, 0) + &event("b", "task_started", 2),
        );
        fs::rename(&first, tmp.path().join("archived")).unwrap();
        fs::rename(replaced, &first).unwrap();
        // Queue a file event to exercise generation identity even if length matches.
        reader.queue_paths([first.clone()]);
        assert_eq!(reader.update(time(9), 1, &cfg).bytes_read, 1);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].last_activity_at,
            time(1)
        );
        assert_eq!(
            reader.update(time(9), UPDATE_BYTES, &cfg).scan.skipped_io,
            0
        );
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].last_activity_at,
            time(2)
        );

        fs::write(&first, meta(ROOT, 0)).unwrap();
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES, &cfg);
        assert!(reader
            .snapshot(time(9), &cfg)
            .sessions
            .iter()
            .all(|s| s.status == SessionStatus::Idle));

        fs::rename(first.parent().unwrap(), tmp.path().join("archived-day")).unwrap();
        reader.rescan(time(9), &cfg).unwrap();
        let view = reader.snapshot(time(9), &cfg);
        assert_eq!(view.sessions.len(), 1);
        assert_eq!(view.sessions[0].id, format!("codex:{OTHER}"));
    }

    #[cfg(windows)]
    #[test]
    fn a_locked_file_keeps_its_last_view_and_recovers() {
        use std::os::windows::fs::OpenOptionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let path = put(tmp.path(), "01", ROOT, meta(ROOT, 0));
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES, &cfg);
        append(&path, event("a", "task_started", 1).as_bytes());
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        reader.queue_paths([path]);
        assert_eq!(
            reader.update(time(9), UPDATE_BYTES, &cfg).scan.skipped_io,
            1
        );
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Idle
        );
        drop(lock);
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES, &cfg);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Working
        );
    }

    #[test]
    fn activity_expires_without_claiming_a_process_closed() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let file = put(
            tmp.path(),
            "01",
            ROOT,
            meta(ROOT, 0) + &event("a", "task_started", 1),
        );
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.rescan(time(1), &cfg).unwrap();
        reader.update(time(1), UPDATE_BYTES, &cfg);
        let stale = time(1) + cfg.stale_after_ms();
        let expired = time(1) + retention_ms(&cfg);
        assert_eq!(reader.snapshot(stale - 1, &cfg).sessions[0].stale, None);
        let view = reader.snapshot(stale, &cfg);
        assert_eq!(view.sessions[0].stale, Some(StaleReason::Quiet));
        assert_eq!(view.sessions[0].status, SessionStatus::Working);
        let view = reader.snapshot(expired, &cfg);
        assert!(view.sessions.is_empty());
        reader.prune(expired, &cfg, &view);
        assert!(reader.files.get(&file).unwrap().cursor.is_none());

        // Set an explicit synthetic time of activity beyond the retention cutoff.
        let resumed = "{\"timestamp\":\"2026-12-01T13:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"b\"}}\n";
        append(&file, resumed.as_bytes());
        reader.queue_paths([file]);
        let now = line::utc_timestamp("2026-12-01T13:00:00Z").unwrap();
        reader.update(now, UPDATE_BYTES, &cfg);
        assert_eq!(
            reader.snapshot(now, &cfg).sessions[0].id,
            format!("codex:{ROOT}")
        );
        assert_eq!(reader.snapshot(now, &cfg).sessions[0].last_activity_at, now);
    }

    #[test]
    fn preserves_safe_fork_reduction_when_the_foreign_header_arrives_later() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let header =
            meta(FORK, 4).replace("\"id\":", &format!("\"forked_from_id\":\"{ROOT}\",\"id\":"));
        let file = put(
            tmp.path(),
            "01",
            FORK,
            header + &event("old", "task_started", 1),
        );
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES, &cfg);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Idle
        );
        append(&file, event("local", "task_started", 5).as_bytes());
        reader.queue_paths([file.clone()]);
        reader.update(time(9), UPDATE_BYTES, &cfg);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Working
        );
        append(&file, meta(ROOT, 0).as_bytes());
        reader.queue_paths([file]);
        reader.update(time(9), UPDATE_BYTES, &cfg);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Idle
        );
    }

    #[test]
    fn caps_structural_history_but_keeps_attributed_usage() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let usage = format!("{{\"timestamp\":\"2026-12-01T11:00:03Z\",\"type\":\"token_usage_record\",\"payload\":{{\"thread_id\":\"{ROOT}\",\"thread_token_usage\":{{\"input_tokens\":10,\"output_tokens\":2,\"total_tokens\":12}}}}}}\n");
        let body = meta(ROOT, 0)
            + &event("a", "task_started", 1)
            + &event("b", "task_started", 2)
            + &usage;
        let file = put(tmp.path(), "01", ROOT, body);
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.history_limit = 1;
        reader.queue_paths([file.clone()]);
        reader.update(time(9), UPDATE_BYTES, &cfg);
        let snapshot = reader.snapshot(time(9), &cfg);
        let main = &snapshot.sessions[0].agents[0];
        assert_eq!(main.activity, Activity::Thinking);
        assert_eq!(main.last_activity_at, time(1));
        assert_eq!(main.counted_tenths, 120);
        assert!(main.tokens.partial);
        let replay = reader.files[&file]
            .rollout()
            .unwrap()
            .primary
            .as_ref()
            .unwrap();
        assert_eq!(replay.thread.turns_seen.len(), 1);
    }
    #[test]
    fn cold_scan_finds_a_recent_append_in_an_old_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let month = tmp.path().join("2026/11/01");
        fs::create_dir_all(&month).unwrap();
        let early = meta(ROOT, 0).replace("2026-12-01", "2026-11-01");
        let path = month.join(format!("rollout-2026-11-01T11-00-00-{ROOT}.jsonl"));
        fs::write(path, early + &event("resumed", "task_started", 1)).unwrap();
        let now = time(9);
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        reader.rescan(now, &cfg).unwrap();
        assert_eq!(reader.update(now, UPDATE_BYTES, &cfg).files_opened, 1);
        let expected = super::super::read_sessions(tmp.path(), now, &cfg)
            .unwrap()
            .0;
        assert_eq!(reader.snapshot(now, &cfg), expected);
        assert_eq!(expected.sessions[0].status, SessionStatus::Working);
    }

    #[test]
    fn full_scan_checks_only_recent_and_followed_rollouts() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let now = time(9);
        let old = filetime::FileTime::from_unix_time(now / 1000 - 30 * 86_400, 0);
        for n in 0..50 {
            let id = format!("55555555-5555-4555-8555-{n:012}");
            let path = put(tmp.path(), "01", &id, meta(&id, 0));
            filetime::set_file_mtime(path, old).unwrap();
        }
        let live = put(tmp.path(), "01", ROOT, meta(ROOT, 0));
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        CANDIDATES.with(|count| count.set(0));
        reader.rescan(now, &cfg).unwrap();
        assert_eq!(CANDIDATES.with(|count| count.get()), 1);
        assert_eq!(reader.indexed.len(), 51);
        assert_eq!(reader.update(now, UPDATE_BYTES, &cfg).files_opened, 1);

        // A followed rollout is still checked after its mtime falls behind the cutoff.
        filetime::set_file_mtime(&live, old).unwrap();
        reader.request_history_scan();
        CANDIDATES.with(|count| count.set(0));
        reader.rescan(now, &cfg).unwrap();
        assert_eq!(CANDIDATES.with(|count| count.get()), 1);
        assert!(reader.files.contains_key(&live));
    }

    /// Cost of the full scan with 5000 old rollouts; run with `--release -- --ignored --nocapture`.
    #[test]
    #[ignore = "measurement"]
    fn full_scan_cost() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let now = time(9);
        let old = filetime::FileTime::from_unix_time(now / 1000 - 30 * 86_400, 0);
        for n in 0..5000 {
            let id = format!("55555555-5555-4555-8555-{n:012}");
            let path = put(tmp.path(), &format!("{:02}", n % 20 + 1), &id, meta(&id, 0));
            filetime::set_file_mtime(path, old).unwrap();
        }
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        for _ in 0..3 {
            reader.request_history_scan();
            let started = std::time::Instant::now();
            reader.rescan(now, &cfg).unwrap();
            println!("full scan of 5000: {} ms", started.elapsed().as_millis());
        }
    }

    #[test]
    fn cold_scan_loads_an_old_parent_and_reloads_it_after_prune() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let early = meta(ROOT, 0).replace("2026-12-01", "2026-11-01");
        let parent = put(tmp.path(), "01", ROOT, early);
        filetime::set_file_mtime(
            &parent,
            filetime::FileTime::from_unix_time(time(0) / 1000 - 86_400, 0),
        )
        .unwrap();
        let child_meta = format!("{{\"timestamp\":\"2026-12-01T11:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{OTHER}\",\"source\":{{\"subagent\":{{\"thread_spawn\":{{\"parent_thread_id\":\"{ROOT}\"}}}}}}}}}}\n");
        let child = put(tmp.path(), "01", OTHER, child_meta);
        let start = format!("{{\"timestamp\":\"2026-12-01T11:00:01Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"task_started\",\"turn_id\":\"first\",\"thread_id\":\"{OTHER}\"}}}}\n");
        append(&child, start.as_bytes());
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        let now = time(9);
        reader.rescan(now, &cfg).unwrap();
        assert_eq!(reader.update(now, UPDATE_BYTES, &cfg).files_opened, 1);
        assert!(reader.snapshot(now, &cfg).sessions.is_empty());
        assert!(reader.has_pending());
        assert_eq!(reader.update(now, UPDATE_BYTES, &cfg).files_opened, 1);
        let visible = reader.snapshot(now, &cfg);
        assert_eq!(visible.sessions.len(), 1);
        assert_eq!(visible.sessions[0].agents[1].id, OTHER);
        reader.prune(now, &cfg, &visible);
        assert!(reader.files[&parent].cursor.is_some());

        let expired = time(1) + retention_ms(&cfg);
        let empty = reader.snapshot(expired, &cfg);
        assert!(empty.sessions.is_empty());
        reader.prune(expired, &cfg, &empty);
        assert!(reader
            .files
            .get(&parent)
            .and_then(|tracked| tracked.cursor.as_ref())
            .is_none());

        let resumed = start
            .replace("11:00:01", "13:00:01")
            .replace("first", "second");
        append(&child, resumed.as_bytes());
        let resumed_at = line::utc_timestamp("2026-12-01T13:00:01Z").unwrap();
        reader.queue_paths([child]);
        reader.update(resumed_at, UPDATE_BYTES, &cfg);
        reader.update(resumed_at, UPDATE_BYTES, &cfg);
        let visible_again = reader.snapshot(resumed_at, &cfg);
        assert_eq!(visible_again.sessions[0].agents[1].id, OTHER);
        assert_eq!(visible_again.sessions[0].last_activity_at, resumed_at);
    }

    #[test]
    fn hides_initial_rollout_until_eof_and_drops_oversized_fragments() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let path = put(tmp.path(), "01", ROOT, meta(ROOT, 0));
        let marker = "PRIVATE_SYNTHETIC_REVIEW_PR33";
        let fake_event = format!("{{\"timestamp\":\"2026-12-01T11:00:01Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"content\":\"{marker}\"}}}}\n");
        append(&path, fake_event.as_bytes());
        let oversized = vec![b'x'; MAX_LINE + 1];
        append(&path, &oversized);
        append(&path, b"\n");
        let start = event("new", "task_started", 2);
        append(&path, start.as_bytes());
        let mut reader = IncrementalReader::new(tmp.path().to_owned());
        let now = time(9);
        reader.rescan(now, &cfg).unwrap();
        let mut skipped = 0;
        let mut prior = reader.update(now, UPDATE_BYTES, &cfg);
        while reader.has_pending() {
            assert!(!prior.projection_changed);
            assert!(reader.snapshot(now, &cfg).sessions.is_empty());
            let empty = reader.snapshot(now, &cfg);
            reader.prune(now, &cfg, &empty);
            assert!(reader.files[&path].has_unread());
            skipped += prior.scan.lines.oversized;
            prior = reader.update(now, UPDATE_BYTES, &cfg);
        }
        skipped += prior.scan.lines.oversized;
        let snapshot = reader.snapshot(now, &cfg);
        assert_eq!(skipped, 1);
        assert_eq!(snapshot.sessions[0].status, SessionStatus::Working);
        assert!(!serde_json::to_string(&snapshot).unwrap().contains(marker));
        assert!(!serde_json::to_string(&snapshot)
            .unwrap()
            .contains("rollout-"));
        assert!(
            reader.files[&path]
                .cursor
                .as_ref()
                .unwrap()
                .partial
                .capacity()
                <= UPDATE_BYTES
        );
    }

    #[test]
    fn bounds_calls_notices_and_ordinals_separately_and_stops_structural_updates() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = Config::default();
        let calls = (0..4).map(|index| format!("{{\"timestamp\":\"2026-12-01T11:00:02Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"function_call\",\"call_id\":\"c{index}\",\"name\":\"exec_command\"}}}}\n")).collect::<String>();
        let notices = [OTHER, FORK, "33333333-3333-4333-8333-333333333333", "55555555-5555-4555-8555-555555555555"].into_iter().map(|id| format!("{{\"timestamp\":\"2026-12-01T11:00:02Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"item_completed\",\"item\":{{\"type\":\"SubAgentActivity\",\"kind\":\"started\",\"agent_thread_id\":\"{id}\"}}}}}}\n")).collect::<String>();
        let ordinals = (0..4).map(|index| format!("{{\"timestamp\":\"2026-12-01T11:00:02Z\",\"ordinal\":{index},\"type\":\"turn_context\",\"payload\":{{\"model\":\"gpt-5\"}}}}\n")).collect::<String>();
        for (body, expected) in [
            (event("start", "task_started", 1) + &calls, (2, 0, 0)),
            (notices, (0, 3, 0)),
            (ordinals, (0, 0, 3)),
        ] {
            let path = put(tmp.path(), "01", ROOT, meta(ROOT, 0) + &body);
            let mut reader = IncrementalReader::new(tmp.path().to_owned());
            reader.history_limit = 3;
            reader.queue_paths([path.clone()]);
            reader.update(time(9), UPDATE_BYTES, &cfg);
            let replay = reader.files[&path]
                .rollout()
                .unwrap()
                .primary
                .as_ref()
                .unwrap();
            assert_eq!(
                (
                    replay.thread.calls_seen.len(),
                    replay.thread.notices.len(),
                    replay.ordinals.len()
                ),
                expected
            );
            assert!(replay.thread.history_partial);
            let meaningful_event = event("fresh", "task_started", 3);
            append(&path, meaningful_event.as_bytes());
            reader.queue_paths([path.clone()]);
            reader.update(time(9), UPDATE_BYTES, &cfg);
            let replay = reader.files[&path]
                .rollout()
                .unwrap()
                .primary
                .as_ref()
                .unwrap();
            assert!(!replay.thread.turns_seen.contains("fresh"));
            assert!(replay.thread.history_count() + replay.ordinals.len() <= 3);
        }
    }
}
