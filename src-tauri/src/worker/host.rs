//! What every tool besides Claude shares: compare, publish and hide its sessions. Each reader only says
//! what it found; ids, deltas and «Dar por terminada» are the same for all of them.
use crate::watcher::codex::Change;
use office_core::codex::CodexLimits;
use office_core::tool::split_session_id;
use office_core::{
    Config, Delta, DismissResult, Dismissals, SessionStatus, SessionView, Snapshot, WaitReason,
};
use std::collections::HashMap;

/// Least time between two deltas of one source.
const EMIT_MS: i64 = 100;

/// A reader of the sessions of one tool. It assumes neither files nor JSONL.
pub(super) trait Source {
    /// Id of its tool, the prefix of its session ids. Never `claude`.
    fn tool(&self) -> &'static str;

    /// When it wants to run again (epoch ms).
    fn deadline(&self) -> i64;

    /// Does the work that is due and returns every session it knows when something may have changed.
    /// Outside texts leave the reader already checked; a model goes through `tool::clean_model`.
    fn advance(&mut self, now: i64, cfg: &Config) -> Option<Vec<SessionView>>;

    /// A hint from its own watcher.
    fn changed(&mut self, _change: Change, _now: i64) {}

    /// Usage limits to publish with the quota, only when they changed.
    fn take_limits(&mut self, _now: i64) -> Option<CodexLimits> {
        None
    }
}

pub(super) struct Host<S: Source + ?Sized> {
    pub(super) sessions: Vec<SessionView>,
    published: Vec<SessionView>,
    pub(super) next_emit: i64,
    dirty: bool,
    /// Sessions left out by the last read, for the log.
    foreign: usize,
    pub(super) source: S,
}

impl<S: Source> Host<S> {
    pub(super) fn new(source: S, now: i64) -> Self {
        Self {
            sessions: Vec::new(),
            published: Vec::new(),
            next_emit: now,
            dirty: false,
            foreign: 0,
            source,
        }
    }
}

impl<S: Source + ?Sized> Host<S> {
    pub(super) fn deadline(&self) -> i64 {
        let work = self.source.deadline();
        if self.dirty {
            work.min(self.next_emit)
        } else {
            work
        }
    }

    pub(super) fn advance(
        &mut self,
        now: i64,
        cfg: &Config,
        dismissals: &mut Dismissals,
    ) -> Option<Delta> {
        if now < self.deadline() {
            return None;
        }
        if let Some(mut sessions) = self.source.advance(now, cfg) {
            self.keep_own(&mut sessions);
            hide_dismissed(&mut sessions, dismissals);
            self.dirty |= sessions != self.sessions;
            self.sessions = sessions;
        }
        if !self.dirty || now < self.next_emit {
            return None;
        }
        self.dirty = false;
        let delta = diff(&self.published, &self.sessions);
        if delta.is_empty() {
            return None;
        }
        self.published = self.sessions.clone();
        self.next_emit = now + EMIT_MS;
        Some(delta)
    }

    /// A source speaks only for its own tool: never for Claude nor for another source.
    fn keep_own(&mut self, sessions: &mut Vec<SessionView>) {
        let tool = self.source.tool();
        let before = sessions.len();
        sessions.retain(|session| {
            session.tool.id == tool
                && split_session_id(&session.id).is_some_and(|(prefix, _)| prefix == tool)
        });
        let foreign = before - sessions.len();
        if foreign != self.foreign {
            self.foreign = foreign;
            crate::logging::log(&format!("source {tool} rejected={foreign}"));
        }
    }

    /// «Dar por terminada», with the rules of `Office::dismiss`.
    pub(super) fn dismiss(
        &mut self,
        id: &str,
        now: i64,
        dismissals: &mut Dismissals,
    ) -> (DismissResult, Option<Delta>) {
        let Some(index) = self.sessions.iter().position(|s| s.id == id) else {
            return (DismissResult::NotFound, None);
        };
        let session = &self.sessions[index];
        let asks = matches!(&session.wait, Some(w) if w.reason != WaitReason::Finished);
        if asks || session.status == SessionStatus::Working {
            return (DismissResult::Busy, None);
        }
        dismissals.insert(id, now, session.last_activity_at);
        self.sessions.remove(index);
        self.dirty = false;
        let mut delta = diff(&self.published, &self.sessions);
        // `get_snapshot` may have shown it before its first delta went out: always name it.
        if !delta.sessions_removed.iter().any(|removed| removed == id) {
            delta.sessions_removed.push(id.to_owned());
        }
        self.published = self.sessions.clone();
        self.next_emit = now + EMIT_MS;
        (DismissResult::Dismissed, Some(delta))
    }
}

/// The list of the worker. Order is the one of the snapshot.
#[derive(Default)]
pub(super) struct Sources(Vec<Box<Host<dyn Source>>>);

impl Sources {
    pub(super) fn add(&mut self, source: impl Source + 'static, now: i64) {
        self.0.push(Box::new(Host::new(source, now)));
    }

    pub(super) fn deadline(&self) -> Option<i64> {
        self.0.iter().map(|host| host.deadline()).min()
    }

    pub(super) fn changed(&mut self, tool: &str, change: Change, now: i64) {
        if let Some(host) = self.of(tool) {
            host.source.changed(change, now);
        }
    }

    /// One delta for each source that has news.
    pub(super) fn advance(
        &mut self,
        now: i64,
        cfg: &Config,
        dismissals: &mut Dismissals,
    ) -> Vec<Delta> {
        self.0
            .iter_mut()
            .filter_map(|host| host.advance(now, cfg, dismissals))
            .collect()
    }

    pub(super) fn take_limits(&mut self, now: i64) -> impl Iterator<Item = CodexLimits> + '_ {
        self.0
            .iter_mut()
            .filter_map(move |host| host.source.take_limits(now))
    }

    pub(super) fn append_to(&self, snapshot: &mut Snapshot) {
        for host in &self.0 {
            snapshot.sessions.extend(host.sessions.iter().cloned());
        }
    }

    pub(super) fn dismiss(
        &mut self,
        id: &str,
        now: i64,
        dismissals: &mut Dismissals,
    ) -> (DismissResult, Option<Delta>) {
        match split_session_id(id).and_then(|(tool, _)| self.of(tool)) {
            Some(host) => host.dismiss(id, now, dismissals),
            None => (DismissResult::NotFound, None),
        }
    }

    fn of(&mut self, tool: &str) -> Option<&mut Host<dyn Source>> {
        self.0
            .iter_mut()
            .find(|host| host.source.tool() == tool)
            .map(|host| &mut **host)
    }
}

/// Keeps dismissed sessions out until they show newer activity, which forgets the dismissal.
fn hide_dismissed(sessions: &mut Vec<SessionView>, dismissals: &mut Dismissals) {
    sessions.retain(|session| {
        let Some(entry) = dismissals.get(&session.id) else {
            return true;
        };
        let back = session.last_activity_at > entry.mark;
        if back {
            dismissals.remove(&session.id);
        }
        back
    });
}

pub(super) fn diff(previous: &[SessionView], current: &[SessionView]) -> Delta {
    let mut delta = Delta::default();
    let old: HashMap<_, _> = previous.iter().map(|s| (s.id.as_str(), s)).collect();
    let new: HashMap<_, _> = current.iter().map(|s| (s.id.as_str(), s)).collect();
    for session in previous {
        if !new.contains_key(session.id.as_str()) {
            delta.sessions_removed.push(session.id.clone());
        }
    }
    for session in current {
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

/// A third tool that lives only here: neither `Office` nor the Codex reader know it.
#[cfg(test)]
mod tests {
    use super::super::{dismiss, reply_snapshot};
    use super::*;
    use office_core::{Informs, Office, SystemProbe, ToolView};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::rc::Rc;

    const NOW: i64 = 1_796_122_800_000;
    const ID: &str = "inventada:ses_01";
    const CODEX_ID: &str = "codex:11111111-1111-4111-8111-111111111111";

    #[derive(Default)]
    struct Store {
        news: Option<Vec<SessionView>>,
        hints: usize,
    }

    struct Fake {
        tool: &'static str,
        store: Rc<RefCell<Store>>,
    }

    impl Source for Fake {
        fn tool(&self) -> &'static str {
            self.tool
        }

        fn deadline(&self) -> i64 {
            if self.store.borrow().news.is_some() {
                0
            } else {
                i64::MAX
            }
        }

        fn advance(&mut self, _now: i64, _cfg: &Config) -> Option<Vec<SessionView>> {
            self.store.borrow_mut().news.take()
        }

        fn changed(&mut self, _change: Change, _now: i64) {
            self.store.borrow_mut().hints += 1;
        }
    }

    /// The least a source can say, with an agent for its own island.
    fn session(tool: &'static str, id: &str, last: i64) -> SessionView {
        let main = json!({
            "id": "main", "role": {"key": "boss", "label": "Main", "color": "#000000", "room": "boss"},
            "activity": "waiting", "activitySince": last, "startedAt": NOW, "lastActivityAt": last,
            "spawnDepth": 0, "model": office_core::tool::clean_model("qwen3:8b"), "modelVia": "ollama",
            "tokens": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "context": 0, "partial": true},
        });
        serde_json::from_value(json!({
            "id": id, "tool": ToolView::new(tool, "Inventada", &[Informs::Model]),
            "title": "Inventada", "project": "Inventada", "cwd": "", "status": "idle", "source": "mtime",
            "startedAt": NOW, "lastActivityAt": last, "agents": [main], "archivedDone": 0,
        }))
        .unwrap()
    }

    struct Env {
        dir: PathBuf,
        office: Office,
        sources: Sources,
        store: Rc<RefCell<Store>>,
    }

    impl Env {
        fn new(name: &str) -> Self {
            let nanos = std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "agent-office-host-{name}-{}-{nanos}",
                std::process::id()
            ));
            let cfg = Config {
                claude_dir: dir.join("claude"),
                use_session_registry: false,
                ..Config::default()
            };
            let mut office = Office::new(cfg, Box::new(SystemProbe));
            office.set_dismissals(Dismissals::load(&dir.join("dismissed.json"), NOW, true));
            office.initial_scan(NOW);
            let store = Rc::new(RefCell::new(Store::default()));
            let mut sources = Sources::default();
            let tool = "inventada";
            sources.add(Fake { tool, store: store.clone() }, NOW);
            Self { dir, office, sources, store }
        }

        fn found(&mut self, sessions: Vec<SessionView>, now: i64) -> Vec<Delta> {
            self.store.borrow_mut().news = Some(sessions);
            let (cfg, dismissals) = self.office.config_and_dismissals();
            self.sources.advance(now, cfg, dismissals)
        }

        fn dismiss(&mut self, id: &str, now: i64) -> (DismissResult, Option<Delta>) {
            dismiss(&mut self.office, &mut self.sources, id, now)
        }

        fn snapshot(&self) -> Value {
            let (tx, rx) = std::sync::mpsc::channel();
            reply_snapshot(self.office.snapshot(), &self.sources, tx);
            serde_json::to_value(rx.recv().unwrap()).unwrap()
        }

        fn listed(&self) -> usize {
            self.snapshot()["sessions"].as_array().unwrap().len()
        }
    }

    impl Drop for Env {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn a_third_source_reaches_the_snapshot_and_emits_deltas() {
        let mut env = Env::new("third");
        assert_eq!(env.sources.deadline(), Some(i64::MAX));
        let first = env.found(vec![session("inventada", ID, NOW)], NOW);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].sessions_upserted[0].id, ID);
        assert!(first[0].sessions_upserted[0].agents.is_empty());
        assert_eq!(first[0].agents_upserted[0].0, ID);

        let shown = &env.snapshot()["sessions"][0];
        assert_eq!(
            shown["tool"],
            json!({"id": "inventada", "label": "Inventada", "informs": ["model"]})
        );
        assert!(shown.get("provider").is_none());
        assert_eq!(shown["agents"][0]["model"], "qwen3:8b");
        assert_eq!(shown["agents"][0]["modelVia"], "ollama");

        // The same again is no news; a change is, and it waits for its turn.
        assert!(env.found(vec![session("inventada", ID, NOW)], NOW + 10).is_empty());
        let mut busy = session("inventada", ID, NOW + 20);
        busy.agents[0].activity = office_core::Activity::Thinking;
        assert!(env.found(vec![busy], NOW + 20).is_empty());
        assert_eq!(env.sources.deadline(), Some(NOW + EMIT_MS));
        let (cfg, dismissals) = env.office.config_and_dismissals();
        let later = env.sources.advance(NOW + EMIT_MS, cfg, dismissals);
        assert_eq!(later[0].agents_upserted.len(), 1);

        let gone = env.found(Vec::new(), NOW + 300);
        assert_eq!(gone[0].sessions_removed, [ID]);
        assert_eq!(env.listed(), 0);
    }

    #[test]
    fn a_third_source_can_be_dismissed_and_returns_with_new_activity() {
        let mut env = Env::new("dismiss");
        let mut asks = session("inventada", ID, NOW);
        asks.status = SessionStatus::Working;
        env.found(vec![asks], NOW);
        assert_eq!(env.dismiss(ID, NOW), (DismissResult::Busy, None));

        env.found(vec![session("inventada", ID, NOW)], NOW + 200);
        for other in ["ses_01", "otra:ses_01", "codex:ses_01", "inventada:ses_02"] {
            assert_eq!(env.dismiss(other, NOW).0, DismissResult::NotFound, "{other}");
        }
        assert_eq!(env.listed(), 1);
        let (result, delta) = env.dismiss(ID, NOW + 300);
        assert_eq!(result, DismissResult::Dismissed);
        assert_eq!(delta.unwrap().sessions_removed, [ID]);
        assert_eq!(env.listed(), 0);
        let saved = Dismissals::load(&env.dir.join("dismissed.json"), NOW, false);
        assert_eq!(saved.ids(), [ID]);

        assert!(env.found(vec![session("inventada", ID, NOW)], NOW + 1_000).is_empty());
        assert_eq!(env.listed(), 0);
        let back = env.found(vec![session("inventada", ID, NOW + 1_500)], NOW + 2_000);
        assert_eq!(back[0].sessions_upserted[0].id, ID);
        assert_eq!(env.listed(), 1);
    }

    #[test]
    fn a_source_cannot_speak_for_claude_nor_for_another_tool() {
        let mut env = Env::new("foreign");
        let found = env.found(
            vec![
                session("inventada", "ses_01", NOW),
                session("inventada", CODEX_ID, NOW),
                session("inventada", "inventada:../x", NOW),
                session("claude", "inventada:ses_02", NOW),
                session("inventada", ID, NOW),
            ],
            NOW,
        );
        assert_eq!(found[0].sessions_upserted.len(), 1);
        assert_eq!(env.listed(), 1);
    }

    #[test]
    fn a_hint_and_a_deadline_belong_to_their_own_source() {
        let mut env = Env::new("two");
        let other = Rc::new(RefCell::new(Store::default()));
        env.sources.add(Fake { tool: "otra", store: other.clone() }, NOW);
        env.sources.changed("otra", Change::Rescan, NOW);
        env.sources.changed("nadie", Change::Rescan, NOW);
        assert_eq!((env.store.borrow().hints, other.borrow().hints), (0, 1));

        other.borrow_mut().news = Some(vec![session("otra", "otra:ses_01", NOW)]);
        assert_eq!(env.sources.deadline(), Some(0));
        assert_eq!(env.found(vec![session("inventada", ID, NOW)], NOW).len(), 2);
        assert_eq!(env.dismiss("otra:ses_01", NOW).0, DismissResult::Dismissed);
        assert_eq!(env.snapshot()["sessions"][0]["id"], ID);
        assert_eq!(env.listed(), 1);
    }
}
