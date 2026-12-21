use super::{
    assemble, discover, is_link, line, metadata, open_rollout, rollout_id, snapshot, ReadStats,
    Rollout, Thread,
};
use crate::model::StaleReason;
use crate::tail::{CHUNK, MAX_LINE};
use crate::{Config, Snapshot};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

pub const UPDATE_BYTES: usize = 1024 * 1024;
const HISTORY_LIMIT: usize = 100_000;
const MAX_PATHS_PER_UPDATE: usize = 128;

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateStats {
    pub bytes_read: usize,
    pub files_opened: usize,
    pub scan: ReadStats,
}

/// Incremental, single-owner state for one Codex sessions directory.
/// The host supplies watcher hints and periodically reconciles the metadata.
pub struct IncrementalReader {
    root: PathBuf,
    files: BTreeMap<PathBuf, Tracked>,
    pending: VecDeque<PathBuf>,
    queued: HashSet<PathBuf>,
    history_limit: usize,
}

impl IncrementalReader {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            files: BTreeMap::new(),
            pending: VecDeque::new(),
            queued: HashSet::new(),
            history_limit: HISTORY_LIMIT,
        }
    }

    /// Queue valid-looking rollout paths. Validation against links and file types
    /// is repeated when opening each candidate.
    pub fn queue_paths(&mut self, paths: impl IntoIterator<Item = PathBuf>) {
        for path in paths {
            if path_id(&self.root, &path).is_some() && self.queued.insert(path.clone()) {
                self.pending.push_back(path);
            }
        }
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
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
        let mut paths = discover(entries, &mut stats, Some(cutoff));
        paths.extend(self.files.keys().map(|path| (path.clone(), String::new())));
        paths.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        paths.dedup_by(|a, b| a.0 == b.0);
        let mut changed = Vec::new();
        for (path, _) in paths {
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
        Ok(stats)
    }

    fn clear(&mut self) {
        self.files.clear();
        self.pending.clear();
        self.queued.clear();
    }

    /// Consume up to a byte budget. Errors leave other files and the last good
    /// generation intact. A later watcher event or rescan can retry the path.
    pub fn update(&mut self, now: i64, byte_budget: usize) -> UpdateStats {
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
            match self.update_file(&path, now, remaining, &mut stats) {
                Ok(true) => self.queue_paths([path]),
                Ok(false) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    self.files.remove(&path);
                }
                Err(_) => stats.scan.skipped_io += 1,
            }
        }
        stats
    }

    fn update_file(
        &mut self,
        path: &Path,
        now: i64,
        budget: usize,
        stats: &mut UpdateStats,
    ) -> io::Result<bool> {
        let Some(id) = path_id(&self.root, path) else {
            return Ok(false);
        };
        if candidate_metadata(&self.root, path)?.is_none() {
            self.files.remove(path);
            return Ok(false);
        }
        let Some((mut file, meta)) = open_rollout(path)? else {
            self.files.remove(path);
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
            });
        // Writers can update mtime when they close a file already read to EOF.
        // A change of mtime alone is a hint to re-stat, not a new generation.
        let reset = identity != tracked.identity
            || stamp.created != tracked.stamp.created
            || stamp.len < tracked.stamp.len;
        if reset {
            let previous = tracked.cursor.take().map(|cursor| cursor.rollout);
            tracked.previous = tracked.previous.take().or(previous);
        }
        if tracked.cursor.is_none() && !reset && stamp == tracked.stamp {
            return Ok(false);
        }
        let cursor = tracked.cursor.get_or_insert_with(|| Cursor::new(limit));
        tracked.identity = identity;
        tracked.stamp = stamp;
        let offset_before = cursor.offset;
        let read = cursor.read(&mut file, id, stamp.len, now, budget, stats);
        if cursor.offset == stamp.len {
            tracked.previous = None;
            return read.map(|()| false);
        }
        read.map(|()| cursor.offset > offset_before)
    }

    fn threads(&self) -> HashMap<&str, &Thread> {
        let mut threads: HashMap<&str, &Thread> = HashMap::new();
        for tracked in self.files.values() {
            let Some(thread) = tracked.rollout().and_then(Rollout::thread) else {
                continue;
            };
            let id = thread.identity.id.as_str();
            if threads.get(id).map_or(true, |old| thread.last > old.last) {
                threads.insert(id, thread);
            }
        }
        threads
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
            if let Some(tracked) = self.files.get_mut(&path) {
                tracked.cursor = None;
                tracked.previous = None;
            }
        }
        self.files.retain(|path, tracked| {
            tracked.rollout().and_then(Rollout::thread).is_some()
                || self.queued.contains(path)
                || !tracked.stamp.older_than(cutoff)
        });
    }
}

fn retention_ms(cfg: &Config) -> i64 {
    cfg.stale_after_ms() + i64::from(cfg.active_window_minutes.clamp(1, 10_080)) * 60_000
}

struct Tracked {
    stamp: Stamp,
    identity: (u64, u64),
    cursor: Option<Cursor>,
    previous: Option<Rollout>,
}

impl Tracked {
    fn rollout(&self) -> Option<&Rollout> {
        self.previous
            .as_ref()
            .or_else(|| self.cursor.as_ref().map(|cursor| &cursor.rollout))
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
                    self.partial.clear();
                    self.skipping = true;
                    stats.oversized += 1;
                } else {
                    self.partial.extend_from_slice(body);
                }
            }
            if end {
                if !self.skipping {
                    self.rollout.apply_line(id, &self.partial, now, stats);
                }
                self.partial.clear();
                self.skipping = false;
            }
        }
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
        assert_eq!(reader.update(time(9), UPDATE_BYTES).files_opened, 2);
        assert_eq!(reader.snapshot(time(9), &cfg).sessions.len(), 2);

        for _ in 0..10 {
            reader.rescan(time(9), &cfg).unwrap();
            assert_eq!(reader.update(time(9), UPDATE_BYTES), UpdateStats::default());
            assert_eq!(reader.snapshot(time(9), &cfg).sessions.len(), 2);
        }

        let text = event("a", "task_started", 1);
        let mut bytes = vec![b' '; 4096 - text.len()];
        bytes.extend_from_slice(text.as_bytes());
        append(&first, &bytes[..4095]);
        reader.queue_paths([first.clone(), first.clone()]);
        let chunk = reader.update(time(9), 1024);
        assert_eq!(chunk.bytes_read, 1024);
        assert_eq!(chunk.files_opened, 1);
        assert!(reader.has_pending());
        assert_eq!(reader.update(time(9), UPDATE_BYTES).bytes_read, 3071);
        assert!(reader
            .snapshot(time(9), &cfg)
            .sessions
            .iter()
            .all(|s| s.status == SessionStatus::Idle));

        append(&first, &bytes[4095..]);
        reader.queue_paths([first.clone(), first]);
        let completed = reader.update(time(9), UPDATE_BYTES);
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
        assert_eq!(reader.update(time(9), UPDATE_BYTES).bytes_read, 0);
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
        assert_eq!(reader.update(time(9), UPDATE_BYTES).files_opened, 2);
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
        assert_eq!(reader.update(time(9), 1).bytes_read, 1);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].last_activity_at,
            time(1)
        );
        assert_eq!(reader.update(time(9), UPDATE_BYTES).scan.skipped_io, 0);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].last_activity_at,
            time(2)
        );

        fs::write(&first, meta(ROOT, 0)).unwrap();
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES);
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
        reader.update(time(9), UPDATE_BYTES);
        append(&path, event("a", "task_started", 1).as_bytes());
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        reader.queue_paths([path]);
        assert_eq!(reader.update(time(9), UPDATE_BYTES).scan.skipped_io, 1);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Idle
        );
        drop(lock);
        reader.rescan(time(9), &cfg).unwrap();
        reader.update(time(9), UPDATE_BYTES);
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
        reader.update(time(1), UPDATE_BYTES);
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
        reader.update(now, UPDATE_BYTES);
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
        reader.update(time(9), UPDATE_BYTES);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Idle
        );
        append(&file, event("local", "task_started", 5).as_bytes());
        reader.queue_paths([file.clone()]);
        reader.update(time(9), UPDATE_BYTES);
        assert_eq!(
            reader.snapshot(time(9), &cfg).sessions[0].status,
            SessionStatus::Working
        );
        append(&file, meta(ROOT, 0).as_bytes());
        reader.queue_paths([file]);
        reader.update(time(9), UPDATE_BYTES);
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
        reader.update(time(9), UPDATE_BYTES);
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
}
