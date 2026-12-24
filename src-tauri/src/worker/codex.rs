//! The Codex source: its watcher, when to read and what to read. `host` publishes what it finds.
use super::host::Source;
use crate::watcher::codex::{Change, CodexWatcher};
use office_core::codex::{CodexLimits, CodexWindow, IncrementalReader, TOOL_ID, UPDATE_BYTES};
use office_core::place::{Folder, Readers, Trace};
use office_core::{Config, SessionView};
use std::path::PathBuf;

const FALLBACK_MS: i64 = 15_000;
const PATH_DEBOUNCE_MS: i64 = 100;
const NEXT_BATCH_MS: i64 = 10;
const MIN_RESCAN_MS: i64 = 1_000;
// N4: a newer sample with the same numbers is news only after this long.
const SAME_SAMPLE_MS: i64 = 60_000;

#[derive(PartialEq, Eq)]
enum ScanIssue {
    Skipped { io: u64, linked: bool },
    Root(std::io::ErrorKind),
}

pub(super) struct CodexSource {
    reader: IncrementalReader,
    watcher: Option<CodexWatcher>,
    next_scan: i64,
    last_scan: i64,
    scan_issue: Option<ScanIssue>,
    next_batch: i64,
    next_projection: i64,
    // N4: the limits last published and the next reset among them.
    limits: CodexLimits,
    next_limit: i64,
}

impl CodexSource {
    pub(super) fn new(root: PathBuf, now: i64, send: impl Fn(Change) + Send + 'static) -> Self {
        let watcher = CodexWatcher::start(root.clone(), send).ok();
        Self {
            reader: IncrementalReader::new(root),
            watcher,
            next_scan: now,
            last_scan: now.saturating_sub(MIN_RESCAN_MS),
            scan_issue: None,
            next_batch: i64::MAX,
            next_projection: i64::MAX,
            limits: CodexLimits::default(),
            next_limit: i64::MAX,
        }
    }
}

impl Source for CodexSource {
    fn tool(&self) -> &'static str {
        TOOL_ID
    }

    fn folder(&self, id: &str) -> Option<Folder> {
        self.reader.folder(id)
    }

    fn trace(&self, id: &str) -> Trace {
        self.reader.trace(id)
    }

    /// Off until the user has seen the ones of OpenCode: without this line it has them too.
    fn packets(&self) -> bool { false }

    fn changed(&mut self, change: Change, now: i64) {
        match change {
            Change::Paths(paths) => {
                self.reader.queue_paths(paths);
                if self.reader.has_pending() {
                    self.next_batch = self.next_batch.min(now + PATH_DEBOUNCE_MS);
                }
            }
            Change::Rescan | Change::Root => {
                if let Some(watcher) = &mut self.watcher {
                    watcher.ensure(change == Change::Root);
                }
                if change == Change::Root {
                    self.reader.request_history_scan();
                }
                let floor = self.last_scan.saturating_add(MIN_RESCAN_MS);
                self.next_scan = self.next_scan.min((now + PATH_DEBOUNCE_MS).max(floor));
            }
        }
    }

    fn deadline(&self) -> i64 {
        self.next_scan
            .min(self.next_batch)
            .min(self.next_projection)
            .min(self.next_limit)
    }

    /// N4: the limits to publish, only when they changed, including a window that expired.
    fn take_limits(&mut self, now: i64) -> Option<CodexLimits> {
        let current = self.reader.limits(now);
        self.next_limit = self.reader.limits_deadline(now).unwrap_or(i64::MAX);
        if same_window(self.limits.five_hour, current.five_hour)
            && same_window(self.limits.week, current.week)
        {
            return None;
        }
        self.limits = current;
        Some(current)
    }

    fn advance(&mut self, now: i64, cfg: &Config) -> Option<Vec<SessionView>> {
        let mut refresh = now >= self.next_projection;
        if now >= self.next_scan {
            refresh = true;
            self.last_scan = now;
            self.next_scan = now + FALLBACK_MS;
            if let Some(watcher) = &mut self.watcher {
                watcher.ensure(false);
            }
            let issue = match self.reader.rescan(now, cfg) {
                Ok(stats) if stats.skipped_io > 0 || stats.linked_root => {
                    Some(ScanIssue::Skipped {
                        io: stats.skipped_io,
                        linked: stats.linked_root,
                    })
                }
                Err(err) => Some(ScanIssue::Root(err.kind())),
                _ => None,
            };
            if issue != self.scan_issue {
                self.scan_issue = issue;
                if let Some(issue) = &self.scan_issue {
                    match issue {
                        ScanIssue::Skipped { io, linked } => crate::logging::log(&format!(
                            "codex scan skipped_io={io} linked_root={linked}"
                        )),
                        ScanIssue::Root(kind) => {
                            crate::logging::log(&format!("codex root scan error={kind:?}"))
                        }
                    }
                }
            }
            if self.reader.has_pending() {
                self.next_batch = now;
            }
        }
        if now >= self.next_batch {
            let stats = self.reader.update(now, UPDATE_BYTES, cfg);
            refresh |= stats.projection_changed;
            self.next_batch = if self.reader.has_pending() {
                now + NEXT_BATCH_MS
            } else {
                i64::MAX
            };
            if stats.scan.skipped_io > 0 {
                crate::logging::log(&format!("codex read skipped_io={}", stats.scan.skipped_io));
            }
        }

        if !refresh {
            return None;
        }
        let snapshot = self.reader.snapshot(now, cfg);
        self.reader.prune(now, cfg, &snapshot);
        self.next_projection =
            IncrementalReader::next_deadline(&snapshot, now, cfg).unwrap_or(i64::MAX);
        Some(snapshot.sessions)
    }
}

fn same_window(published: Option<CodexWindow>, current: Option<CodexWindow>) -> bool {
    match (published, current) {
        (Some(a), Some(b)) => {
            a.used_tenths == b.used_tenths
                && a.resets_at == b.resets_at
                && a.sampled_at.abs_diff(b.sampled_at) < SAME_SAMPLE_MS as u64
        }
        (a, b) => a == b,
    }
}

#[cfg(test)]
use super::host::Host;

#[cfg(test)]
fn test_host(root: PathBuf, now: i64) -> Host<CodexSource> {
    Host::new(CodexSource::new(root, now, |_| {}), now)
}

#[cfg(test)]
mod tests {
    use super::super::host::{diff, Sources};
    use super::*;
    use office_core::{Activity, Dismissals, SessionStatus, Snapshot};
    use std::fs;
    use std::io::Write;

    #[test]
    fn watcher_host_emits_header_and_agent_deltas_from_cached_snapshot() {
        let tmp = std::env::temp_dir().join(format!(
            "agent-office-codex-host-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cfg = Config::default();
        let id = "11111111-1111-4111-8111-111111111111";
        let relative = format!("2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl");
        let path = tmp.join(&relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            format!("{{\"timestamp\":\"2026-12-01T11:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\"}}}}\n"),
        ).unwrap();
        let private = "PRIV_B1_DONT_PROJECT";
        let mut synthetic = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(
            synthetic,
            "{{\"timestamp\":\"2026-12-01T11:00:01Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"content\":\"{private}\"}}}}"
        ).unwrap();
        drop(synthetic);
        let time = office_core::line::parse_ts("2026-12-01T11:00:10Z");
        let mut host = test_host(tmp.clone(), time);
        let initial = host
            .advance(time, &cfg, &mut Dismissals::default())
            .unwrap();
        assert_eq!(initial.sessions_upserted.len(), 1);
        assert!(initial.sessions_upserted[0].agents.is_empty());
        assert_eq!(initial.agents_upserted.len(), 1);
        let json = serde_json::to_string(&initial).unwrap();
        assert!(!json.contains(private) && !json.contains("rollout-"));
        let json = serde_json::to_string(&host.sessions).unwrap();
        assert!(!json.contains(private) && !json.contains("rollout-"));
        assert_eq!(host.sessions[0].status, SessionStatus::Idle);

        let mut legacy = host.sessions[0].clone();
        legacy.id = id.into();
        legacy.title = "Claude".into();
        legacy.provider = None;
        legacy.tool.id = "claude".into();
        let legacy_snapshot = Snapshot {
            sessions: vec![legacy.clone()],
            ..Snapshot::default()
        };
        let (reply, result) = std::sync::mpsc::channel();
        let (requests, inbox) = std::sync::mpsc::channel();
        assert!(requests
            .send(super::super::WorkerMsg::Snapshot(reply))
            .is_ok());
        let super::super::WorkerMsg::Snapshot(reply) = inbox.recv().unwrap() else {
            panic!("expected snapshot request");
        };
        let mut sources = Sources::default();
        sources.add(CodexSource::new(tmp.clone(), time, |_| {}), time);
        sources.advance(time, &cfg, &mut Dismissals::default());
        let mut joined = legacy_snapshot;
        sources.append_to(&mut joined);
        reply.send(joined).unwrap();
        drop(sources);
        let joined = result.recv().unwrap();
        assert_eq!(joined.sessions.len(), 2);
        assert_eq!(joined.sessions[0], legacy);
        assert_eq!(joined.sessions[1].id, format!("codex:{id}"));
        let json = serde_json::to_value(&joined).unwrap();
        assert!(json["sessions"][0].get("provider").is_none());
        assert_eq!(json["sessions"][1]["provider"], "codex");
        assert_eq!(json["sessions"][1]["tool"]["id"], "codex");
        let serialized = serde_json::to_vec(&json).unwrap();
        assert_eq!(
            serde_json::from_slice::<Snapshot>(&serialized).unwrap(),
            joined
        );

        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b"{\"timestamp\":\"2026-12-01T11:00:11Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"fresh\"}}\n").unwrap();
        drop(file);
        host.source.changed(Change::Paths(vec![path.clone()]), time + 1000);
        assert!(host
            .advance(time + 1000, &cfg, &mut Dismissals::default())
            .is_none());
        let delta = host
            .advance(time + 1100, &cfg, &mut Dismissals::default())
            .unwrap();
        assert_eq!(delta.sessions_upserted[0].status, SessionStatus::Working);
        assert_eq!(delta.agents_upserted[0].1.activity, Activity::Thinking);

        let before = host.sessions.clone();
        let mut after = before.clone();
        let agent = &mut after[0].agents[0];
        agent.id = "replacement-agent".to_owned();
        after[0].title = "Synthetic update".to_owned();
        let patch = diff(&before, &after);
        assert_eq!(patch.agents_removed.len(), 1);
        assert!(patch.sessions_upserted[0].agents.is_empty());
        let mut reconstructed = patch.sessions_upserted[0].clone();
        reconstructed.agents = before[0].agents.clone();
        for (_, id) in patch.agents_removed {
            reconstructed.agents.retain(|agent| agent.id != id);
        }
        for (_, agent) in patch.agents_upserted {
            reconstructed.agents.push(agent);
        }
        assert_eq!(reconstructed, after[0]);

        fs::remove_file(&path).unwrap();
        host.source.changed(Change::Paths(vec![path]), time + 1200);
        let removed = host
            .advance(time + 1300, &cfg, &mut Dismissals::default())
            .unwrap();
        assert_eq!(removed.sessions_removed, vec![format!("codex:{id}")]);
        assert!(host.sessions.is_empty());
        drop(host);
        for dir in tmp.join(relative).ancestors().skip(1).take(4) {
            fs::remove_dir(dir).unwrap();
        }
    }
}

#[cfg(test)]
mod packets_tests {
    use super::super::host::packets;
    use super::*;
    use office_core::line::parse_ts;
    use office_core::{Activity, Delta, Dismissals, HandoffKind};
    use serde_json::{json, Value};
    use std::io::Write;
    use std::path::Path;

    const ROOT: &str = "11111111-1111-4111-8111-111111111111";
    const CHILD: &str = "22222222-2222-4222-8222-222222222222";

    fn write(path: &Path, sec: u8, ordinal: u32, kind: &str, payload: Value) {
        let row = json!({"timestamp": format!("2026-12-01T11:00:{sec:02}Z"), "type": kind, "ordinal": ordinal, "payload": payload});
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(file, "{row}").unwrap();
    }

    /// AC6 of docs/plan/etapa-3-ia-en-islas.md: a subagent is born and ends, with all that the rule asks for, and Codex
    /// is as before.
    #[test]
    fn a_subagent_of_codex_sends_no_packet() {
        let nanos = std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("agent-office-codex-packets-{}-{nanos}", std::process::id()));
        let day = dir.join("2026/12/01");
        std::fs::create_dir_all(&day).unwrap();
        let file = |id: &str| day.join(format!("rollout-2026-12-01T11-00-00-{id}.jsonl"));
        let turn = |kind: &str, id: &str| json!({"type": kind, "turn_id": id});
        write(&file(ROOT), 0, 1, "session_meta", json!({"id": ROOT, "session_id": ROOT, "source": "cli"}));
        write(&file(ROOT), 1, 2, "event_msg", turn("task_started", "raiz"));

        let mut now = parse_ts("2026-12-01T11:00:10Z");
        let mut host = test_host(dir.clone(), now);
        let mut dismissals = Dismissals::default();
        // what changed, and every delta until there is nothing else to read
        let mut settle = |host: &mut Host<CodexSource>, path: PathBuf| -> Vec<Delta> {
            now += 2_000;
            host.source.changed(Change::Paths(vec![path]), now);
            let until = now + 1_000;
            let mut deltas = Vec::new();
            while now < until {
                now += PATH_DEBOUNCE_MS;
                deltas.extend(host.advance(now, &Config::default(), &mut dismissals));
            }
            deltas
        };
        settle(&mut host, file(ROOT));
        let alone = host.sessions.clone();
        assert_eq!((alone.len(), alone[0].agents.len()), (1, 1));

        let source = json!({"subagent": {"thread_spawn": {"parent_thread_id": ROOT, "agent_role": "explorer"}}});
        let meta = json!({"id": CHILD, "session_id": ROOT, "subagent_history_start_ordinal": 2, "source": source});
        write(&file(CHILD), 12, 1, "session_meta", meta);
        write(&file(CHILD), 12, 2, "event_msg", turn("task_started", "hijo"));
        let mut deltas = settle(&mut host, file(CHILD));
        let born = host.sessions.clone();
        assert_eq!((born[0].agents.len(), born[0].agents[1].activity), (2, Activity::Thinking));

        write(&file(CHILD), 14, 3, "event_msg", turn("task_complete", "hijo"));
        deltas.extend(settle(&mut host, file(CHILD)));
        let ended = host.sessions.clone();
        assert_eq!(ended[0].agents[1].activity, Activity::Done);
        assert!(deltas.len() >= 2 && deltas.iter().all(|delta| delta.handoffs.is_empty()));

        // the rule has all it needs: only the source says no
        let at = parse_ts("2026-12-01T11:00:16Z");
        let kinds = |before: &[SessionView], after: &[SessionView]| packets(before, after, at).iter().map(|one| one.kind).collect::<Vec<_>>();
        assert_eq!(kinds(&alone, &born), [HandoffKind::Spawn]);
        assert_eq!(kinds(&born, &ended), [HandoffKind::Return]);
        drop(host);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod limits_tests {
    use super::*;
    use office_core::Dismissals;
    use crate::commands::QuotaHost;
    use office_core::line::parse_ts;
    use std::fs;
    use std::io::Write;

    /// An invented sample of the 5-hour window, in a `token_count` without usage.
    fn sample(at: &str, used: f64, resets_at: i64) -> String {
        let resets_at = resets_at / 1000;
        format!("{{\"timestamp\":\"2026-12-01T{at}Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":null,\"rate_limits\":{{\"limit_id\":\"codex\",\"primary\":{{\"used_percent\":{used},\"window_minutes\":300,\"resets_at\":{resets_at}}},\"secondary\":null}}}}}}\n")
    }

    struct Rollout {
        dir: std::path::PathBuf,
        path: std::path::PathBuf,
    }

    impl Rollout {
        fn new(name: &str, body: &str) -> Self {
            let id = "11111111-1111-4111-8111-111111111111";
            let dir = std::env::temp_dir().join(format!(
                "agent-office-codex-{name}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let path = dir.join(format!("2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl"));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let meta = format!("{{\"timestamp\":\"2026-12-01T11:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\"}}}}\n");
            fs::write(&path, meta + body).unwrap();
            Self { dir, path }
        }

        fn append(&self, host: &mut Host<CodexSource>, text: &str, now: i64) -> Option<CodexLimits> {
            let mut file = fs::OpenOptions::new()
                .append(true)
                .open(&self.path)
                .unwrap();
            file.write_all(text.as_bytes()).unwrap();
            drop(file);
            host.source.changed(Change::Paths(vec![self.path.clone()]), now);
            host.advance(now + PATH_DEBOUNCE_MS, &Config::default(), &mut Dismissals::default());
            host.source.take_limits(now + PATH_DEBOUNCE_MS)
        }
    }

    impl Drop for Rollout {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn a_reset_wakes_the_host_once_and_publishes_no_data() {
        let now = parse_ts("2026-12-01T11:00:10Z");
        let reset = parse_ts("2026-12-01T11:00:15Z");
        let rollout = Rollout::new("expiry", &sample("11:00:05", 41.0, reset));
        let mut host = test_host(rollout.dir.clone(), now);
        host.advance(now, &Config::default(), &mut Dismissals::default());
        let limits = host.source.take_limits(now).unwrap();
        assert_eq!(limits.five_hour.map(|w| w.used_tenths), Some(410));
        assert_eq!(host.deadline(), reset);
        assert!(host.source.take_limits(reset - 1).is_none());

        assert!(host.advance(reset, &Config::default(), &mut Dismissals::default()).is_none());
        assert_eq!(host.source.take_limits(reset), Some(CodexLimits::default()));
        assert_eq!(host.source.next_limit, i64::MAX);
        assert!(host.deadline() > reset);
        assert!(host.source.take_limits(reset).is_none());
    }

    #[test]
    fn the_list_of_sources_hands_over_the_limits_of_codex_once() {
        let now = parse_ts("2026-12-01T11:00:10Z");
        let reset = parse_ts("2026-12-01T11:00:15Z");
        let rollout = Rollout::new("list", &sample("11:00:05", 41.0, reset));
        let mut sources = super::super::host::Sources::default();
        sources.add(CodexSource::new(rollout.dir.clone(), now, |_| {}), now);
        sources.advance(now, &Config::default(), &mut Dismissals::default());
        let limits: Vec<_> = sources.take_limits(now).collect();
        assert_eq!(limits.len(), 1);
        assert_eq!(limits[0].five_hour.map(|w| w.used_tenths), Some(410));
        assert_eq!(sources.take_limits(now).count(), 0);
        // The reset of the window reaches the deadline of the list and publishes no data.
        assert_eq!(sources.deadline(), Some(reset));
        assert_eq!(sources.take_limits(reset).collect::<Vec<_>>(), [CodexLimits::default()]);
    }

    #[test]
    fn a_repeated_sample_is_not_published() {
        let now = parse_ts("2026-12-01T11:00:10Z");
        let reset = parse_ts("2026-12-01T13:00:00Z");
        let first = sample("11:00:05", 41.0, reset);
        let rollout = Rollout::new("repeated", &first);
        let mut host = test_host(rollout.dir.clone(), now);
        host.advance(now, &Config::default(), &mut Dismissals::default());
        assert!(host.source.take_limits(now).is_some());

        assert_eq!(rollout.append(&mut host, &first, now + 1_000), None);
        let close = sample("11:01:04", 41.0, reset);
        assert_eq!(rollout.append(&mut host, &close, now + 2_000), None);
        let later = sample("11:01:05", 41.0, reset);
        let published = rollout.append(&mut host, &later, now + 3_000).unwrap();
        assert_eq!(
            published.five_hour.map(|w| w.sampled_at),
            Some(parse_ts("2026-12-01T11:01:05Z"))
        );
        let moved = sample("11:01:06", 42.0, reset);
        let published = rollout.append(&mut host, &moved, now + 4_000).unwrap();
        assert_eq!(published.five_hour.map(|w| w.used_tenths), Some(420));
    }

    #[test]
    fn the_quota_host_keeps_codex_and_claude_apart() {
        use office_core::quota::{QuotaSnapshot, QuotaStatus, Rankings};
        let host = QuotaHost::new(90);
        let empty = QuotaSnapshot::empty(QuotaStatus::NoActivity);
        let first = host.update(empty, Rankings::default(), None).unwrap();
        assert_eq!(first.revision, 1);
        // Without Codex data the update is the one of before: no key at all.
        let json = serde_json::to_value(&first).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            ["costs", "rankings", "revision", "snapshot", "threshold"]
        );
        assert!(host.update_codex(CodexLimits::default()).is_none());

        let limits = CodexLimits {
            five_hour: Some(CodexWindow {
                used_tenths: 410,
                sampled_at: 1,
                resets_at: 2,
            }),
            week: None,
        };
        let second = host.update_codex(limits).unwrap();
        assert_eq!((second.revision, second.codex), (2, Some(limits)));
        assert_eq!(second.snapshot.status, QuotaStatus::NoActivity);
        assert!(host.update_codex(limits).is_none());
        assert_eq!(
            serde_json::to_value(&second).unwrap()["codex"],
            serde_json::json!({"fiveHour":{"usedTenths":410,"sampledAt":1,"resetsAt":2}})
        );

        let scanning = QuotaSnapshot::empty(QuotaStatus::Scanning);
        let third = host.update(scanning, Rankings::default(), None).unwrap();
        assert_eq!((third.revision, third.codex), (3, Some(limits)));
        let fourth = host.update_codex(CodexLimits::default()).unwrap();
        assert_eq!((fourth.revision, fourth.codex), (4, None));
        assert_eq!(fourth.snapshot.status, QuotaStatus::Scanning);
    }
}

#[cfg(test)]
mod dismiss_tests {
    use super::*;
    use office_core::line::parse_ts;
    use office_core::{DismissResult, Dismissals, Office, SystemProbe};
    use std::fs;
    use std::io::Write;
    use std::path::Path;

    const UUID: &str = "abababab-1111-4111-8111-111111111111";
    const OTHER: &str = "cdcdcdcd-2222-4222-8222-222222222222";

    /// Invented folders: the Codex sessions, a Claude dir and `dismissed.json`.
    struct Env {
        dir: PathBuf,
        now: i64,
    }

    impl Env {
        fn new(name: &str) -> Self {
            let nanos = std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "agent-office-codex-{name}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(dir.join("sessions/2026/12/01")).unwrap();
            let env = Self {
                dir,
                now: parse_ts("2026-12-01T11:00:10Z"),
            };
            let meta = format!(
                r#"{{"timestamp":"2026-12-01T11:00:00Z","type":"session_meta","payload":{{"id":"{UUID}"}}}}"#
            );
            fs::write(env.rollout(), meta + "\n").unwrap();
            env
        }

        fn rollout(&self) -> PathBuf {
            self.dir.join(format!(
                "sessions/2026/12/01/rollout-2026-12-01T11-00-00-{UUID}.jsonl"
            ))
        }

        fn dismissed(&self) -> PathBuf {
            self.dir.join("dismissed.json")
        }

        fn dismissals(&self) -> Dismissals {
            Dismissals::load(&self.dismissed(), self.now, true)
        }

        fn host(&self) -> Host<CodexSource> {
            test_host(self.dir.join("sessions"), self.now)
        }

        fn event(&self, sec: u8, kind: &str) {
            append(
                &self.rollout(),
                &format!(
                    r#"{{"timestamp":"2026-12-01T11:00:{sec:02}Z","type":"event_msg","payload":{{"type":"{kind}","turn_id":"turno-{sec}"}}}}"#
                ),
            );
        }

        /// One finished turn: the session waits, paused.
        fn pause(&self) {
            append(
                &self.rollout(),
                r#"{"timestamp":"2026-12-01T11:00:01Z","type":"event_msg","payload":{"type":"task_started","turn_id":"uno"}}"#,
            );
            append(
                &self.rollout(),
                r#"{"timestamp":"2026-12-01T11:00:02Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"uno"}}"#,
            );
        }

        /// A finished Claude session with the same UUID as the Codex one.
        fn claude(&self) -> Office {
            let project = self.dir.join("claude/projects/C--inventado");
            fs::create_dir_all(&project).unwrap();
            let path = project.join(format!("{UUID}.jsonl"));
            fs::write(
                &path,
                concat!(
                    r#"{"type":"user","timestamp":"2026-12-01T11:00:00Z","cwd":"C:\\inventado","message":{"role":"user","content":"hola"}}"#,
                    "\n",
                    r#"{"type":"assistant","timestamp":"2026-12-01T11:00:02Z","message":{"id":"m","stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}}"#,
                    "\n",
                ),
            )
            .unwrap();
            let written = std::time::Duration::from_millis(self.now as u64 - 8_000);
            fs::OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(std::time::UNIX_EPOCH + written)
                .unwrap();
            let cfg = Config {
                claude_dir: self.dir.join("claude"),
                use_session_registry: false,
                ..Config::default()
            };
            let mut office = Office::new(cfg, Box::new(SystemProbe));
            office.set_dismissals(self.dismissals());
            office.initial_scan(self.now);
            assert_eq!(office.snapshot().sessions.len(), 1);
            office
        }
    }

    impl Drop for Env {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn append(path: &Path, line: &str) {
        let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
        writeln!(file, "{line}").unwrap();
    }

    fn listed(host: &Host<CodexSource>) -> Vec<String> {
        host.sessions.iter().map(|s| s.id.clone()).collect()
    }

    #[test]
    fn dismissed_codex_session_returns_only_with_new_activity() {
        let env = Env::new("return");
        env.pause();
        let cfg = Config::default();
        let id = format!("codex:{UUID}");
        let mut dismissals = env.dismissals();
        let mut host = env.host();
        host.advance(env.now, &cfg, &mut dismissals).unwrap();

        let (result, delta) = host.dismiss(&id, env.now, &mut dismissals);
        assert_eq!(result, DismissResult::Dismissed);
        assert_eq!(delta.unwrap().sessions_removed, vec![id.clone()]);
        assert!(listed(&host).is_empty());
        assert!(env.dismissals().get(&id).is_some());

        append(
            &env.rollout(),
            r#"{"timestamp":"2026-12-01T11:00:11Z","type":"future_unknown_format","payload":{}}"#,
        );
        host.source.changed(Change::Paths(vec![env.rollout()]), env.now + 1_000);
        assert!(host
            .advance(env.now + 1_100, &cfg, &mut dismissals)
            .is_none());
        assert!(listed(&host).is_empty());

        env.event(12, "task_started");
        host.source.changed(Change::Paths(vec![env.rollout()]), env.now + 2_000);
        let delta = host
            .advance(env.now + 2_100, &cfg, &mut dismissals)
            .unwrap();
        assert_eq!(delta.sessions_upserted[0].id, id);
        assert_eq!(listed(&host), vec![id.clone()]);
        assert!(env.dismissals().get(&id).is_none());
    }

    #[test]
    fn dismiss_before_the_first_delta_still_removes_the_session() {
        let env = Env::new("unpublished");
        env.pause();
        let cfg = Config::default();
        let id = format!("codex:{UUID}");
        let mut dismissals = env.dismissals();
        let mut host = env.host();
        host.next_emit = env.now + 60_000;
        assert!(host.advance(env.now, &cfg, &mut dismissals).is_none());
        assert_eq!(listed(&host), vec![id.clone()]);

        let (result, delta) = host.dismiss(&id, env.now, &mut dismissals);
        assert_eq!(result, DismissResult::Dismissed);
        assert_eq!(delta.unwrap().sessions_removed, vec![id]);
    }

    #[test]
    fn codex_dismiss_refusals_leave_the_file_alone() {
        let env = Env::new("refusals");
        env.event(1, "task_started");
        let cfg = Config::default();
        let id = format!("codex:{UUID}");
        let mut dismissals = env.dismissals();
        dismissals.insert("inventada", env.now, 0);
        let mut host = env.host();
        host.advance(env.now, &cfg, &mut dismissals).unwrap();

        let saved = fs::read(env.dismissed()).unwrap();
        let (result, delta) = host.dismiss(&id, env.now, &mut dismissals);
        assert_eq!((result, delta), (DismissResult::Busy, None));
        let unknown = format!("codex:{OTHER}");
        let (result, delta) = host.dismiss(&unknown, env.now, &mut dismissals);
        assert_eq!((result, delta), (DismissResult::NotFound, None));
        assert_eq!(fs::read(env.dismissed()).unwrap(), saved);

        append(
            &env.rollout(),
            r#"{"timestamp":"2026-12-01T11:00:02Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"turno-1"}}"#,
        );
        host.source.changed(Change::Paths(vec![env.rollout()]), env.now + 1_000);
        host.advance(env.now + 1_100, &cfg, &mut dismissals)
            .unwrap();
        let (result, _) = host.dismiss(&id, env.now + 1_100, &mut dismissals);
        assert_eq!(result, DismissResult::Dismissed);
        let saved = fs::read(env.dismissed()).unwrap();
        let (result, delta) = host.dismiss(&id, env.now + 1_200, &mut dismissals);
        assert_eq!((result, delta), (DismissResult::NotFound, None));
        assert_eq!(fs::read(env.dismissed()).unwrap(), saved);
    }

    #[test]
    fn codex_and_claude_dismissals_share_the_file_and_survive_a_restart() {
        let env = Env::new("restart");
        env.pause();
        let id = format!("codex:{UUID}");
        {
            let mut office = env.claude();
            let mut host = env.host();
            let (cfg, dismissals) = office.config_and_dismissals();
            host.advance(env.now, cfg, dismissals).unwrap();
            let (result, _) = host.dismiss(&id, env.now, dismissals);
            assert_eq!(result, DismissResult::Dismissed);
            assert_eq!(office.snapshot().sessions[0].id, UUID);
        }
        {
            let mut office = env.claude();
            let mut host = env.host();
            for later in [0, FALLBACK_MS] {
                let (cfg, dismissals) = office.config_and_dismissals();
                assert!(host.advance(env.now + later, cfg, dismissals).is_none());
                assert!(listed(&host).is_empty());
            }
            assert_eq!(office.dismiss(UUID, env.now).0, DismissResult::Dismissed);
            assert_eq!(env.dismissals().ids(), vec![UUID.to_string(), id.clone()]);
        }

        // The other way round: hiding the Claude session keeps the Codex one.
        fs::remove_file(env.dismissed()).unwrap();
        let mut office = env.claude();
        assert_eq!(office.dismiss(UUID, env.now).0, DismissResult::Dismissed);
        let mut host = env.host();
        let (cfg, dismissals) = office.config_and_dismissals();
        host.advance(env.now, cfg, dismissals).unwrap();
        assert_eq!(listed(&host), vec![id]);
        assert!(office.snapshot().sessions.is_empty());
    }
}
