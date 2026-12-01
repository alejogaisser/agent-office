//! The quota scan owns a separate set of cursors, independent of scene discovery.
use crate::flow::{Call, CostSummary};
use crate::line::{parse_quota_line, QuotaEvent};
use crate::quota::{self, Activity, Calibration, QuotaSnapshot, QuotaStatus, RateHit};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, DirEntry, File, Metadata};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_FILES: usize = 4096;
const MAX_RECORDS: usize = 50_000;
const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;
const CLOCK_SKEW_MS: i64 = 60_000;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Stamp {
    created: Option<SystemTime>,
    modified: Option<SystemTime>,
    len: u64,
}

impl Stamp {
    fn of(meta: &Metadata) -> Self {
        Self {
            created: meta.created().ok(),
            modified: meta.modified().ok(),
            len: meta.len(),
        }
    }

    fn eligible(self, since: i64) -> bool {
        self.modified
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(true, |age| age.as_millis() >= since.max(0) as u128)
    }
}

#[derive(Default)]
struct Transcript {
    stamp: Option<Stamp>,
    cursor: u64,
    by_id: HashMap<String, Call>,
    without_id: Vec<Call>,
    launches: HashMap<String, i64>,
    first_usage_at: Option<i64>,
    hits: Vec<RateHit>,
    skipped: bool,
    title: Option<String>,
    role: Option<String>,
}

impl Transcript {
    fn records(&self) -> usize {
        self.by_id.len() + self.without_id.len() + self.hits.len() + self.launches.len()
    }

    fn retain_since(&mut self, bound: i64) {
        self.by_id.retain(|_, row| row.activity.at >= bound);
        self.without_id.retain(|row| row.activity.at >= bound);
        self.hits.retain(|hit| hit.at >= bound);
        self.launches.retain(|_, at| *at >= bound);
    }

    fn insert(&mut self, event: QuotaEvent) {
        match event {
            QuotaEvent::Activity {
                id,
                sample,
                model,
                launches,
            } => {
                for tool in launches {
                    let at = self.launches.entry(tool).or_insert(sample.at);
                    *at = (*at).min(sample.at);
                }
                let call = Call {
                    activity: sample,
                    model,
                };
                if let Some(id) = id {
                    if let Some(existing) = self.by_id.get_mut(&id) {
                        existing.merge(call);
                    } else {
                        self.by_id.insert(id, call);
                    }
                } else {
                    self.without_id.push(call);
                }
            }
            QuotaEvent::Hit(hit) => self.hits.push(hit),
            QuotaEvent::Title(title) => self.title = Some(title),
        }
    }

    fn sync(
        &mut self,
        path: &Path,
        stamp: Stamp,
        bound: i64,
        now: i64,
        records: &mut usize,
    ) -> io::Result<()> {
        if self.stamp == Some(stamp) {
            return Ok(());
        }
        if self.stamp.is_some_and(|old| {
            old.created != stamp.created
                || old.len > stamp.len
                || (old.len == stamp.len && old.modified != stamp.modified)
        }) {
            *records -= self.records();
            *self = Self::default();
        }
        if self.stamp.is_none() {
            self.role = subagent_role(path);
        }
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(self.cursor))?;
        let mut reader =
            BufReader::with_capacity(64 * 1024, file.take(stamp.len.saturating_sub(self.cursor)));
        let mut line = Vec::new();
        let mut offset = self.cursor;
        let mut oversize = false;
        loop {
            line.clear();
            let size = (&mut reader)
                .take(MAX_LINE_BYTES + 1)
                .read_until(b'\n', &mut line)?;
            if size == 0 {
                break;
            }
            offset += size as u64;
            oversize |= size as u64 > MAX_LINE_BYTES;
            if !line.ends_with(b"\n") {
                continue;
            }
            if oversize {
                self.skipped = true;
            } else if let Some(event) = parse_quota_line(&line) {
                let at = match &event {
                    QuotaEvent::Activity { sample, .. } => {
                        if sample.usage.is_some() && sample.at <= now.saturating_add(CLOCK_SKEW_MS)
                        {
                            let first = self.first_usage_at.get_or_insert(sample.at);
                            *first = (*first).min(sample.at);
                        }
                        sample.at
                    }
                    QuotaEvent::Hit(hit) => hit.at,
                    QuotaEvent::Title(_) => now,
                };
                if at >= bound && at <= now.saturating_add(CLOCK_SKEW_MS) {
                    let old_total = self.records();
                    self.insert(event);
                    *records += self.records() - old_total;
                    if *records > MAX_RECORDS {
                        return Err(limit_error());
                    }
                }
            }
            self.cursor = offset;
            oversize = false;
        }
        self.stamp = Some(stamp);
        Ok(())
    }
}

fn subagent_role(path: &Path) -> Option<String> {
    if !path
        .parent()?
        .file_name()
        .is_some_and(|name| name == "subagents")
    {
        return None;
    }
    let meta = path.with_extension("meta.json");
    let mut bytes = Vec::new();
    let agent_type = File::open(meta).ok().and_then(|file| {
        file.take(8193).read_to_end(&mut bytes).ok()?;
        serde_json::from_slice::<serde_json::Value>(&bytes).ok()
    });
    let kind = agent_type
        .as_ref()
        .and_then(|meta| meta.get("agentType"))
        .and_then(|value| value.as_str());
    Some(crate::roles::role_for(kind, false).label)
}

fn limit_error() -> io::Error {
    io::Error::other("quota scan memory limit")
}

fn dir_entries(path: &Path) -> io::Result<Option<fs::ReadDir>> {
    match fs::read_dir(path) {
        Ok(entries) => Ok(Some(entries)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn is_transcript(entry: &DirEntry, subagent: bool) -> bool {
    let name = entry.file_name();
    name.to_str()
        .is_some_and(|name| name.ends_with(".jsonl") && (!subagent || name.starts_with("agent-")))
}

fn list_files(root: &Path, bound: i64) -> io::Result<BTreeMap<PathBuf, Stamp>> {
    let mut found = BTreeMap::new();
    let mut add = |entry: DirEntry| -> io::Result<()> {
        let metadata = fs::metadata(entry.path())?;
        let stamp = Stamp::of(&metadata);
        if stamp.eligible(bound) {
            if found.len() >= MAX_FILES {
                return Err(limit_error());
            }
            found.insert(entry.path(), stamp);
        }
        Ok(())
    };
    for folder in dir_entries(root)?.into_iter().flatten() {
        let folder = folder?;
        if !folder.file_type()?.is_dir() {
            continue;
        }
        for entry in dir_entries(&folder.path())?.into_iter().flatten() {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_file() && is_transcript(&entry, false) {
                add(entry)?;
            } else if kind.is_dir() {
                let subdir = entry.path().join("subagents");
                if !fs::symlink_metadata(&subdir).is_ok_and(|m| m.file_type().is_dir()) {
                    continue;
                }
                for sub in dir_entries(&subdir)?.into_iter().flatten() {
                    let sub = sub?;
                    if sub.file_type()?.is_file() && is_transcript(&sub, true) {
                        add(sub)?;
                    }
                }
            }
        }
    }
    Ok(found)
}

pub struct Scanner {
    projects: PathBuf,
    files: BTreeMap<PathBuf, Transcript>,
    retention: i64,
    calibration: Calibration,
    samples: BTreeMap<i64, u128>,
    calibrated: bool,
}

impl Scanner {
    pub fn new(projects: PathBuf) -> Self {
        Self {
            projects,
            files: BTreeMap::new(),
            retention: 0,
            calibration: Calibration::default(),
            samples: BTreeMap::new(),
            calibrated: false,
        }
    }

    fn sync_files(&mut self, bound: i64, now: i64) -> io::Result<()> {
        let files = list_files(&self.projects, bound)?;
        let found: BTreeSet<_> = files.keys().collect();
        self.files.retain(|path, _| found.contains(path));
        let mut records = self.files.values().map(Transcript::records).sum();
        for (path, stamp) in files {
            let stream = self.files.entry(path.clone()).or_default();
            if let Err(error) = stream.sync(&path, stamp, bound, now, &mut records) {
                if error.kind() == io::ErrorKind::NotFound {
                    self.files.remove(&path);
                    records = self.files.values().map(Transcript::records).sum();
                    continue;
                }
                return Err(error);
            }
        }
        Ok(())
    }

    fn sorted(&self) -> (Vec<Activity>, Vec<RateHit>) {
        let mut events = Vec::new();
        let mut hits = Vec::new();
        for file in self.files.values() {
            events.extend(
                file.by_id
                    .values()
                    .chain(&file.without_id)
                    .map(|call| call.activity),
            );
            hits.extend(file.hits.iter().copied());
        }
        events.sort_unstable_by_key(|sample| sample.at);
        hits.sort_unstable_by_key(|hit| (hit.at, hit.resets_at));
        (events, hits)
    }

    pub fn provisional(&mut self, now: i64) -> QuotaSnapshot {
        let cutoff = now.saturating_sub(quota::WINDOW_MS);
        if self.sync_files(cutoff, now).is_err() {
            self.files.clear();
        }
        let (events, hits) = self.sorted();
        quota::snapshot(
            &events,
            &hits,
            cutoff,
            now,
            Calibration::default(),
            Some(QuotaStatus::Scanning),
        )
    }

    pub fn initialize(&mut self, now: i64) -> QuotaSnapshot {
        self.files.clear();
        self.retention = now.saturating_sub(quota::HISTORY_MS);
        self.calibrated = self.sync_files(self.retention, now).is_ok()
            && self.files.values().all(|stream| !stream.skipped);
        let (events, hits) = self.sorted();
        if self.calibrated {
            self.samples.clear();
            self.update_calibration(&events, &hits, now);
        }
        let view = self.view(&events, &hits, now, self.calibrated);
        self.prune(&events, &hits, now);
        self.files.retain(|_, stream| {
            stream
                .stamp
                .is_some_and(|stamp| stamp.eligible(self.retention))
        });
        for stream in self.files.values_mut() {
            stream.by_id.shrink_to_fit();
            stream.without_id.shrink_to_fit();
            stream.launches.shrink_to_fit();
            stream.hits.shrink_to_fit();
        }
        view
    }

    pub fn poll(&mut self, now: i64) -> QuotaSnapshot {
        let healthy = self.sync_files(self.retention, now).is_ok();
        self.finish_poll(now, healthy)
    }

    fn finish_poll(&mut self, now: i64, healthy: bool) -> QuotaSnapshot {
        let healthy = healthy && self.files.values().all(|stream| !stream.skipped);
        let (events, hits) = self.sorted();
        if healthy && self.calibrated {
            self.update_calibration(&events, &hits, now);
        }
        let view = self.view(&events, &hits, now, healthy && self.calibrated);
        self.prune(&events, &hits, now);
        view
    }

    /// Refresh active files and the specific paths reported by the office watcher.
    pub fn poll_paths(
        &mut self,
        now: i64,
        changed: impl IntoIterator<Item = PathBuf>,
    ) -> QuotaSnapshot {
        let mut paths: BTreeSet<_> = self.files.keys().cloned().collect();
        paths.extend(changed.into_iter().filter(|path| self.accepts_path(path)));
        let result = self.sync_paths(paths, now);
        self.finish_poll(now, result.is_ok())
    }

    fn accepts_path(&self, path: &Path) -> bool {
        let Ok(relative) = path.strip_prefix(&self.projects) else {
            return false;
        };
        let parts: Vec<_> = relative.components().collect();
        use std::path::Component::Normal;
        match parts.as_slice() {
            [Normal(_), Normal(file)] => file.to_str().is_some_and(|s| s.ends_with(".jsonl")),
            [Normal(_), Normal(_), Normal(folder), Normal(file)] if *folder == "subagents" => file
                .to_str()
                .is_some_and(|s| s.starts_with("agent-") && s.ends_with(".jsonl")),
            _ => false,
        }
    }

    fn sync_paths(&mut self, paths: BTreeSet<PathBuf>, now: i64) -> io::Result<()> {
        let mut records = self.files.values().map(Transcript::records).sum::<usize>();
        for path in paths {
            let stamp = match fs::symlink_metadata(&path) {
                Ok(meta) if meta.file_type().is_file() => Some(Stamp::of(&meta)),
                Ok(_) => None,
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(e) => return Err(e),
            };
            if let Some(stamp) = stamp.filter(|stamp| stamp.eligible(self.retention)) {
                if self.files.len() >= MAX_FILES && !self.files.contains_key(&path) {
                    return Err(limit_error());
                }
                let stream = self.files.entry(path.clone()).or_default();
                match stream.sync(&path, stamp, self.retention, now, &mut records) {
                    Ok(()) => continue,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
            if let Some(previous) = self.files.remove(&path) {
                records -= previous.records();
            }
        }
        Ok(())
    }

    pub fn rankings(&self, view: QuotaSnapshot, now: i64) -> crate::quota::Rankings {
        use crate::quota::{Rankings, Usage};
        let Some(start) = view.start else {
            return Rankings::default();
        };
        let total = u128::from(view.counted_tenths);
        if total == 0
            || matches!(
                view.status,
                QuotaStatus::Scanning | QuotaStatus::Unavailable
            )
        {
            return Rankings::default();
        }

        let mut by_session = BTreeMap::<PathBuf, u128>::new();
        let mut agents = Vec::new();
        for (path, transcript) in &self.files {
            let counted: u128 = transcript
                .by_id
                .values()
                .chain(&transcript.without_id)
                .map(|call| call.activity)
                .filter(|sample| sample.at >= start && sample.at <= now)
                .filter_map(|sample| sample.usage)
                .map(Usage::counted_tenths)
                .sum();
            if counted == 0 {
                continue;
            }
            let is_sub = path
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name == "subagents");
            let main = if is_sub {
                let Some(session_dir) = path.parent().and_then(Path::parent) else {
                    continue;
                };
                session_dir.with_extension("jsonl")
            } else {
                path.clone()
            };
            *by_session.entry(main.clone()).or_default() += counted;
            agents.push(self.ranking_row(
                &main,
                transcript.role.as_deref().or(Some("Main")),
                counted,
                total,
            ));
        }
        let sessions = by_session
            .into_iter()
            .map(|(path, counted)| self.ranking_row(&path, None, counted, total))
            .collect();
        Rankings::take_top(sessions, agents)
    }

    /// Project the same deduplicated calls and live block used by the quota gauge.
    pub fn costs(&self, view: QuotaSnapshot, now: i64) -> Option<CostSummary> {
        let start = view.start.filter(|_| {
            !matches!(
                view.status,
                QuotaStatus::Scanning | QuotaStatus::Unavailable
            )
        })?;
        let mut summary = CostSummary::default();
        for (path, transcript) in &self.files {
            summary.launched += transcript
                .launches
                .values()
                .filter(|&&at| at >= start && at <= now)
                .count();
            let is_subagent = path
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name == "subagents");
            let anonymous = transcript.without_id.iter().map(|call| ("", call));
            let named = transcript
                .by_id
                .iter()
                .map(|(id, call)| (id.as_str(), call));
            let mut first = None;
            for (id, call) in named.chain(anonymous) {
                let at = call.activity.at;
                let Some(usage) = call.activity.usage.filter(|_| at >= start && at <= now) else {
                    continue;
                };
                summary.add_call(call.model.as_deref(), usage);
                if is_subagent
                    && transcript.first_usage_at.is_none_or(|time| at <= time)
                    && first.is_none_or(|(previous, key, _)| (at, id) < (previous, key))
                {
                    first = Some((at, id, usage));
                }
            }
            if let Some((_, _, usage)) = first {
                summary.startup_tenths +=
                    (u128::from(usage.input) + u128::from(usage.cache_write)) * 10;
            }
        }
        Some(summary)
    }

    fn ranking_row(
        &self,
        main: &Path,
        role: Option<&str>,
        counted: u128,
        total: u128,
    ) -> crate::quota::RankingRow {
        let session_id = main
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        let title = self
            .files
            .get(main)
            .and_then(|transcript| transcript.title.clone())
            .unwrap_or_else(|| {
                let project = main
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|name| name.to_str())
                    .unwrap_or_default();
                crate::discovery::project_name("", project)
            });
        crate::quota::RankingRow {
            session_id: session_id.to_string(),
            session_title: title,
            role: role.map(str::to_string),
            counted_tenths: counted.min(u128::from(u64::MAX)) as u64,
            percent_tenths: ((counted * 1000 + total / 2) / total).min(1000) as u16,
        }
    }

    fn update_calibration(&mut self, events: &[Activity], hits: &[RateHit], now: i64) {
        let oldest = now.saturating_sub(quota::HISTORY_MS);
        self.samples
            .retain(|reset, _| reset.saturating_sub(quota::WINDOW_MS) >= oldest);
        for (reset, total) in quota::calibration_samples(events, hits, self.retention.max(oldest)) {
            self.samples.insert(reset, total);
        }
        self.calibration = quota::median(self.samples.values().copied().collect());
    }

    fn view(
        &self,
        events: &[Activity],
        hits: &[RateHit],
        now: i64,
        healthy: bool,
    ) -> QuotaSnapshot {
        quota::snapshot(
            events,
            hits,
            self.retention,
            now,
            self.calibration,
            (!healthy).then_some(QuotaStatus::Unavailable),
        )
    }

    fn prune(&mut self, events: &[Activity], hits: &[RateHit], now: i64) {
        self.retention = quota::next_retention_bound(events, hits, self.retention, now);
        for stream in self.files.values_mut() {
            stream.retain_since(self.retention);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    const AT: &str = "2026-11-30T17:10:00.000Z";
    const NOW: i64 = 1_795_450_800_000;

    fn message(id: &str, timestamp: &str, tokens: u64) -> String {
        serde_json::json!({"type":"assistant","timestamp":timestamp,
            "message":{"id":id,"usage":{"input_tokens":tokens},"content":[{"text":"synthetic"}]}})
        .to_string()
    }

    #[test]
    fn usage_estimate_reads_closed_projects_and_incremental_complete_lines() {
        let temp = tempdir().unwrap();
        let a = temp.path().join("a");
        let b = temp.path().join("b");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        let one = a.join("one.jsonl");
        let two = b.join("two.jsonl");
        let sample = message("call-a", AT, 100);
        fs::write(&one, format!("{sample}\n")).unwrap();
        fs::write(&two, format!("{}\n", message("call-b", AT, 200))).unwrap();
        let now = crate::line::parse_ts(AT) + 60_000;
        assert!(now > NOW - quota::HISTORY_MS);
        let mut scan = Scanner::new(temp.path().into());
        assert_eq!(scan.initialize(now).usage.input, 300);
        let mut append = fs::OpenOptions::new().append(true).open(&one).unwrap();
        let more = message("call-c", AT, 25);
        write!(append, "{}\n{}", message("call-a", AT, 110), &more[..24]).unwrap();
        assert_eq!(scan.poll_paths(now, []).usage.input, 310);
        writeln!(append, "{}", &more[24..]).unwrap();
        assert_eq!(scan.poll_paths(now, []).usage.input, 335);
        let nested = b.join("two/subagents");
        fs::create_dir_all(&nested).unwrap();
        fs::write(
            nested.join("agent-sub.jsonl"),
            format!("{}\n", message("call-d", AT, 50)),
        )
        .unwrap();
        assert_eq!(
            scan.poll_paths(now, [nested.join("agent-sub.jsonl")])
                .usage
                .input,
            385
        );
        fs::write(&two, "").unwrap();
        assert_eq!(scan.poll(now).usage.input, 185);
        fs::remove_file(&two).unwrap();
        fs::write(&two, format!("{}\n", message("replacement", AT, 180))).unwrap();
        assert_eq!(scan.poll(now).usage.input, 365);
    }

    #[test]
    fn usage_estimate_five_hour_hit_beats_loading_and_other_errors() {
        let temp = tempdir().unwrap();
        let project = temp.path().join("a");
        fs::create_dir(&project).unwrap();
        let path = project.join("main.jsonl");
        let now = crate::line::parse_ts(AT) + 30_000;
        let reset = now + quota::WINDOW_MS / 2;
        let limit = |kind: &str, at: i64| {
            serde_json::json!({"type":"assistant","timestamp":AT,
                "quotaLimits":{"rateLimitType":kind,"status":"rejected","resetsAt":at / 1000}})
        };
        fs::write(
            &path,
            format!(
                "{}\n{}\n{}\n",
                message("a", AT, 10),
                limit("seven_day", reset),
                limit("five_hour", now - 90_000)
            ),
        )
        .unwrap();
        let mut scan = Scanner::new(temp.path().into());
        assert_eq!(scan.initialize(now).status, QuotaStatus::NoHits);
        let mut append = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(append, "{}", limit("five_hour", reset)).unwrap();
        let view = scan.poll_paths(now, [path.clone()]);
        assert_eq!(view.status, QuotaStatus::Reached);
        assert_eq!(view.resets_at, Some(reset));
        assert_eq!(view.usage.input, 10);
        assert_eq!(view.calibration_samples, 1);
        let next = "2026-11-30T20:30:00.000Z";
        writeln!(append, "{}", message("next-window", next, 5)).unwrap();
        let view = scan.poll(crate::line::parse_ts(next) + 1000);
        assert_eq!(view.status, QuotaStatus::Estimated);
        assert_eq!(view.estimated_percent, Some(50));
    }

    #[test]
    fn usage_estimate_fixtures_match_the_literal_acceptance_cases() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let now = crate::line::parse_ts("2026-11-30T18:00:00.000Z");
        let mut basic = Scanner::new(root.join("usage-basic/projects"));
        let result = basic.initialize(now);
        assert_eq!(result.counted_tenths, 6_000_000);
        assert_eq!(result.calibration_samples, 3);
        assert_eq!(result.estimated_percent, Some(50));
        assert_eq!(
            result.resets_at,
            Some(crate::line::parse_ts("2026-11-30T22:00:00.000Z"))
        );

        let mut old_hit = Scanner::new(root.join("usage-old-hit/projects"));
        let result = old_hit.initialize(now);
        assert_eq!(result.counted_tenths, 4_000_000);
        assert_eq!(
            result.start,
            Some(crate::line::parse_ts("2026-11-30T17:30:00.000Z"))
        );
        assert_eq!(
            result.resets_at,
            Some(crate::line::parse_ts("2026-11-30T22:30:00.000Z"))
        );

        let mut no_hits = Scanner::new(root.join("usage-no-hits/projects"));
        let result = no_hits.initialize(now);
        assert_eq!(result.counted_tenths, 6_000_000);
        assert_eq!(result.status, QuotaStatus::NoHits);
        assert!(result.estimated_percent.is_none());
    }

    #[test]
    fn usage_ranking_takes_five_and_excludes_activity_from_the_previous_block() {
        let root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/usage-ranking/projects");
        let now = crate::line::parse_ts("2026-11-30T18:00:00.000Z");
        let mut scanner = Scanner::new(root);
        let snapshot = scanner.initialize(now);
        assert_eq!(snapshot.counted_tenths, 3570);
        let ranking = scanner.rankings(snapshot, now);
        let tokens = |rows: &[crate::quota::RankingRow]| {
            rows.iter()
                .map(|r| r.counted_tenths / 10)
                .collect::<Vec<_>>()
        };
        assert_eq!(tokens(&ranking.sessions), [130, 105, 42, 32, 24]);
        assert_eq!(tokens(&ranking.agents), [70, 60, 55, 50, 42]);
        assert_eq!(ranking.sessions[0].session_title, "Sesión 1");
        assert_eq!(ranking.sessions[0].percent_tenths, 364);
        assert_eq!(ranking.agents[0].role.as_deref(), Some("Main"));
        assert_eq!((ranking.more_sessions, ranking.more_agents), (2, 4));
    }
}
