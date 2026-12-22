//! Host-side state for Codex. IPC can read the cached projection in constant I/O.
use crate::watcher::codex::{Change, CodexWatcher};
use office_core::codex::{IncrementalReader, UPDATE_BYTES};
use office_core::{Config, Delta, SessionView, Snapshot};
use std::collections::HashMap;
use std::path::PathBuf;

const FALLBACK_MS: i64 = 15_000;
const PATH_DEBOUNCE_MS: i64 = 100;
const NEXT_BATCH_MS: i64 = 10;
const MIN_RESCAN_MS: i64 = 1_000;

#[derive(PartialEq, Eq)]
enum ScanIssue {
    Skipped { io: u64, linked: bool },
    Root(std::io::ErrorKind),
}

pub(super) struct CodexHost {
    reader: IncrementalReader,
    watcher: Option<CodexWatcher>,
    snapshot: Snapshot,
    published: Snapshot,
    next_emit: i64,
    dirty: bool,
    next_scan: i64,
    last_scan: i64,
    scan_issue: Option<ScanIssue>,
    next_batch: i64,
    next_projection: i64,
}

impl CodexHost {
    pub(super) fn new(root: PathBuf, now: i64, send: impl Fn(Change) + Send + 'static) -> Self {
        let watcher = CodexWatcher::start(root.clone(), send).ok();
        Self {
            reader: IncrementalReader::new(root),
            watcher,
            snapshot: Snapshot::default(),
            published: Snapshot::default(),
            next_emit: now,
            dirty: false,
            next_scan: now,
            last_scan: now.saturating_sub(MIN_RESCAN_MS),
            scan_issue: None,
            next_batch: i64::MAX,
            next_projection: i64::MAX,
        }
    }

    pub(super) fn changed(&mut self, change: Change, now: i64) {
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

    pub(super) fn deadline(&self) -> i64 {
        let work = self
            .next_scan
            .min(self.next_batch)
            .min(self.next_projection);
        if self.dirty {
            work.min(self.next_emit)
        } else {
            work
        }
    }

    pub(super) fn append_to(&self, snapshot: &mut Snapshot) {
        snapshot
            .sessions
            .extend(self.snapshot.sessions.iter().cloned());
    }

    #[cfg(test)]
    fn snapshot(&self) -> &Snapshot {
        &self.snapshot
    }

    pub(super) fn advance(&mut self, now: i64, cfg: &Config) -> Option<Delta> {
        if now < self.deadline() {
            return None;
        }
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

        if refresh {
            let snapshot = self.reader.snapshot(now, cfg);
            self.reader.prune(now, cfg, &snapshot);
            self.next_projection =
                IncrementalReader::next_deadline(&snapshot, now, cfg).unwrap_or(i64::MAX);
            self.dirty |= snapshot.sessions != self.snapshot.sessions;
            self.snapshot = snapshot;
        }
        if !self.dirty || now < self.next_emit {
            return None;
        }
        self.dirty = false;
        let delta = diff(&self.published, &self.snapshot);
        if delta.is_empty() {
            return None;
        }
        self.published = self.snapshot.clone();
        self.next_emit = now + PATH_DEBOUNCE_MS;
        Some(delta)
    }
}

fn diff(previous: &Snapshot, current: &Snapshot) -> Delta {
    let mut delta = Delta::default();
    let old: HashMap<_, _> = previous
        .sessions
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    let new: HashMap<_, _> = current
        .sessions
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    for session in &previous.sessions {
        if !new.contains_key(session.id.as_str()) {
            delta.sessions_removed.push(session.id.clone());
        }
    }
    for session in &current.sessions {
        let next_header = header(session);
        let prior = old.get(session.id.as_str()).copied();
        if prior.map_or(true, |session| header(session) != next_header) {
            delta.sessions_upserted.push(next_header);
        }
        let old_agents: HashMap<_, _> = prior
            .into_iter()
            .flat_map(|session| &session.agents)
            .map(|agent| (agent.id.as_str(), agent))
            .collect();
        let new_agents: HashMap<_, _> = session
            .agents
            .iter()
            .map(|agent| (agent.id.as_str(), agent))
            .collect();
        for agent in &session.agents {
            if old_agents.get(agent.id.as_str()).copied() != Some(agent) {
                delta
                    .agents_upserted
                    .push((session.id.clone(), agent.clone()));
            }
        }
        for agent in prior.into_iter().flat_map(|s| &s.agents) {
            if !new_agents.contains_key(agent.id.as_str()) {
                delta
                    .agents_removed
                    .push((session.id.clone(), agent.id.clone()));
            }
        }
    }
    delta
}

fn header(session: &SessionView) -> SessionView {
    SessionView {
        agents: Vec::new(),
        ..session.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_core::{Activity, SessionStatus};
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
        let mut host = CodexHost::new(tmp.clone(), time, |_| {});
        let initial = host.advance(time, &cfg).unwrap();
        assert_eq!(initial.sessions_upserted.len(), 1);
        assert!(initial.sessions_upserted[0].agents.is_empty());
        assert_eq!(initial.agents_upserted.len(), 1);
        let json = serde_json::to_string(&initial).unwrap();
        assert!(!json.contains(private) && !json.contains("rollout-"));
        let json = serde_json::to_string(host.snapshot()).unwrap();
        assert!(!json.contains(private) && !json.contains("rollout-"));
        assert_eq!(host.snapshot().sessions[0].status, SessionStatus::Idle);

        let mut legacy = host.snapshot().sessions[0].clone();
        legacy.id = id.into();
        legacy.title = "Claude".into();
        legacy.provider = None;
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
        super::super::reply_snapshot(legacy_snapshot, Some(&host), reply);
        let joined = result.recv().unwrap();
        assert_eq!(joined.sessions.len(), 2);
        assert_eq!(joined.sessions[0], legacy);
        assert_eq!(joined.sessions[1].id, format!("codex:{id}"));
        let json = serde_json::to_value(&joined).unwrap();
        assert!(json["sessions"][0].get("provider").is_none());
        assert_eq!(json["sessions"][1]["provider"], "codex");
        let serialized = serde_json::to_vec(&json).unwrap();
        assert_eq!(
            serde_json::from_slice::<Snapshot>(&serialized).unwrap(),
            joined
        );

        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b"{\"timestamp\":\"2026-12-01T11:00:11Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"fresh\"}}\n").unwrap();
        drop(file);
        host.changed(Change::Paths(vec![path.clone()]), time + 1000);
        assert!(host.advance(time + 1000, &cfg).is_none());
        let delta = host.advance(time + 1100, &cfg).unwrap();
        assert_eq!(delta.sessions_upserted[0].status, SessionStatus::Working);
        assert_eq!(delta.agents_upserted[0].1.activity, Activity::Thinking);

        let before = host.snapshot().clone();
        let mut after = before.clone();
        let agent = &mut after.sessions[0].agents[0];
        agent.id = "replacement-agent".to_owned();
        after.sessions[0].title = "Synthetic update".to_owned();
        let patch = diff(&before, &after);
        assert_eq!(patch.agents_removed.len(), 1);
        assert!(patch.sessions_upserted[0].agents.is_empty());
        let mut reconstructed = patch.sessions_upserted[0].clone();
        reconstructed.agents = before.sessions[0].agents.clone();
        for (_, id) in patch.agents_removed {
            reconstructed.agents.retain(|agent| agent.id != id);
        }
        for (_, agent) in patch.agents_upserted {
            reconstructed.agents.push(agent);
        }
        assert_eq!(reconstructed, after.sessions[0]);

        fs::remove_file(&path).unwrap();
        host.changed(Change::Paths(vec![path]), time + 1200);
        let removed = host.advance(time + 1300, &cfg).unwrap();
        assert_eq!(removed.sessions_removed, vec![format!("codex:{id}")]);
        assert!(host.snapshot().sessions.is_empty());
        drop(host);
        for dir in tmp.join(relative).ancestors().skip(1).take(4) {
            fs::remove_dir(dir).unwrap();
        }
    }
}
