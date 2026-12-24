//! What every tool besides Claude shares: compare, publish and hide its sessions. Each reader only says
//! what it found; ids, deltas and «Dar por terminada» are the same for all of them.
use crate::watcher::codex::Change;
use office_core::codex::CodexLimits;
use office_core::place::{Folder, Readers, Trace};
use office_core::tool::{clean_model, clean_model_via, split_session_id};
use office_core::{
    Activity, AgentView, Config, Delta, DismissResult, Dismissals, Handoff, HandoffKind, Informs, SessionStatus,
    SessionView, Snapshot, WaitReason,
};
use std::collections::{HashMap, HashSet};

/// Least time between two deltas of one source.
const EMIT_MS: i64 = 100;
/// What began or ended longer ago is not news: an agent can come back to the list, or its source after a failure.
const PACKET_MS: u64 = 60_000;

/// A reader of the sessions of one tool. It assumes neither files nor JSONL.
/// `Change` and `CodexLimits` keep the names of Codex, the only one that uses them: they become general
/// when a second source needs them.
pub(super) trait Source {
    /// Id of its tool, the prefix of its session ids. Never `claude`.
    fn tool(&self) -> &'static str;

    /// The hour of each cycle, before anything else is asked. Returns how far the clock went back since the last
    /// one, for its host to follow. Zero for a source that does not look at that.
    fn clock(&mut self, _now: i64) -> i64 {
        0
    }

    /// When it wants to run again (epoch ms).
    fn deadline(&self) -> i64;

    /// Does the work that is due and returns every session it knows when something may have changed.
    /// The host checks ids and models. Any other outside text leaves the reader already checked.
    fn advance(&mut self, now: i64, cfg: &Config) -> Option<Vec<SessionView>>;

    /// A hint from its own watcher.
    fn changed(&mut self, _change: Change, _now: i64) {}

    /// The folder where a session started, if the tool says it. It joins the sessions of a task.
    fn folder(&self, _id: &str) -> Option<Folder> {
        None
    }

    /// The turns of a session and its branch, as far as the tool says them.
    fn trace(&self, _id: &str) -> Trace {
        Trace::default()
    }

    /// Whether its launches and returns are drawn. Its host makes them out of what changed (docs/decisions/0048).
    fn packets(&self) -> bool {
        true
    }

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
    rejected: usize,
    pub(super) source: S,
}

impl<S: Source> Host<S> {
    pub(super) fn new(source: S, now: i64) -> Self {
        Self {
            sessions: Vec::new(),
            published: Vec::new(),
            next_emit: now,
            dirty: false,
            rejected: 0,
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
        self.next_emit -= self.source.clock(now);
        if now < self.deadline() {
            return None;
        }
        if let Some(mut sessions) = self.source.advance(now, cfg) {
            self.admit(&mut sessions);
            hide_dismissed(&mut sessions, dismissals);
            self.dirty |= sessions != self.sessions;
            self.sessions = sessions;
        }
        if now < self.next_emit {
            return None;
        }
        self.publish(now)
    }

    /// The delta that was waiting for its turn, if any.
    fn publish(&mut self, now: i64) -> Option<Delta> {
        if !self.dirty {
            return None;
        }
        self.dirty = false;
        let delta = self.changes(now);
        if delta.is_empty() {
            return None;
        }
        self.published = self.sessions.clone();
        self.next_emit = now + EMIT_MS;
        Some(delta)
    }

    /// Everything that is not published yet, with its packets.
    fn changes(&self, now: i64) -> Delta {
        let mut delta = diff(&self.published, &self.sessions);
        if self.source.packets() {
            delta.handoffs = packets(&self.published, &self.sessions, now);
        }
        delta
    }

    /// What no reader can skip. A source speaks only for its own tool, never for Claude nor for another
    /// source. An id goes out once: the session with the latest activity, or the first of the list on a tie.
    /// Models and who serves them follow the rules of `tool`.
    fn admit(&mut self, sessions: &mut Vec<SessionView>) {
        let tool = self.source.tool();
        let before = sessions.len();
        sessions.retain(|session| {
            session.tool.id == tool
                && split_session_id(&session.id).is_some_and(|(prefix, _)| prefix == tool)
        });
        let mut latest: HashMap<&str, usize> = HashMap::new();
        for (index, session) in sessions.iter().enumerate() {
            let best = latest.entry(&session.id).or_insert(index);
            if session.last_activity_at > sessions[*best].last_activity_at {
                *best = index;
            }
        }
        let keep: HashSet<usize> = latest.into_values().collect();
        let mut index = 0..;
        sessions.retain(|_| index.next().is_some_and(|index| keep.contains(&index)));
        for agent in sessions.iter_mut().flat_map(|session| &mut session.agents) {
            agent.model = agent.model.take().and_then(|name| clean_model(&name));
            agent.model_via = agent.model_via.take().and_then(|via| clean_model_via(&via));
        }
        let rejected = before - sessions.len();
        if rejected != self.rejected {
            self.rejected = rejected;
            crate::logging::log(&format!("source {tool} rejected={rejected}"));
        }
    }

    fn can_dismiss(&self, id: &str) -> DismissResult {
        let Some(session) = self.sessions.iter().find(|s| s.id == id) else {
            return DismissResult::NotFound;
        };
        let asks = matches!(&session.wait, Some(w) if w.reason != WaitReason::Finished);
        if asks || session.status == SessionStatus::Working {
            return DismissResult::Busy;
        }
        DismissResult::Dismissed
    }

    /// «Dar por terminada», with the rules of `Office::dismiss`.
    pub(super) fn dismiss(
        &mut self,
        id: &str,
        now: i64,
        dismissals: &mut Dismissals,
    ) -> (DismissResult, Option<Delta>) {
        let answer = self.can_dismiss(id);
        let index = match self.sessions.iter().position(|s| s.id == id) {
            Some(index) if answer == DismissResult::Dismissed => index,
            _ => return (answer, None),
        };
        dismissals.insert(id, now, self.sessions[index].last_activity_at);
        self.sessions.remove(index);
        self.dirty = false;
        let mut delta = self.changes(now);
        // `get_snapshot` may have shown it before its first delta went out: always name it.
        if !delta.sessions_removed.iter().any(|removed| removed == id) {
            delta.sessions_removed.push(id.to_owned());
        }
        self.published = self.sessions.clone();
        self.next_emit = now + EMIT_MS;
        (DismissResult::Dismissed, Some(delta))
    }
}

/// The list of the worker, one source per tool. Order is the one of the snapshot.
#[derive(Default)]
pub(super) struct Sources(Vec<Box<Host<dyn Source>>>);

impl Sources {
    /// The first source of a tool stays: a second one with the same id is refused.
    pub(super) fn add(&mut self, source: impl Source + 'static, now: i64) {
        let tool = source.tool();
        if self.of(tool).is_some() {
            crate::logging::log(&format!("source {tool} repeated"));
            return;
        }
        self.0.push(Box::new(Host::new(source, now)));
    }

    #[cfg(test)]
    pub(super) fn tools(&self) -> Vec<&'static str> {
        self.0.iter().map(|host| host.source.tool()).collect()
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

    /// What every source was holding back, so the snapshot and the next deltas start from the same point.
    pub(super) fn flush(&mut self, now: i64) -> Vec<Delta> {
        self.0.iter_mut().filter_map(|host| host.publish(now)).collect()
    }

    pub(super) fn can_dismiss(&self, id: &str) -> DismissResult {
        self.host(id).map_or(DismissResult::NotFound, |host| host.can_dismiss(id))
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

    fn host(&self, id: &str) -> Option<&Host<dyn Source>> {
        let (tool, _) = split_session_id(id)?;
        self.0.iter().map(|host| &**host).find(|host| host.source.tool() == tool)
    }

    fn of(&mut self, tool: &str) -> Option<&mut Host<dyn Source>> {
        self.0
            .iter_mut()
            .find(|host| host.source.tool() == tool)
            .map(|host| &mut **host)
    }
}

impl Readers for Sources {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.host(id)?.source.folder(id)
    }

    fn trace(&self, id: &str) -> Trace {
        self.host(id).map_or_else(Trace::default, |host| host.source.trace(id))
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

/// The launches and returns between two lists of sessions (docs/decisions/0048). One leaves when an agent that was not
/// there appears, and one comes back when one that was there finishes. Without knowing who launched it, or what it does,
/// there is none; and what was not on screen yet is history, not news.
pub(super) fn packets(previous: &[SessionView], current: &[SessionView], now: i64) -> Vec<Handoff> {
    let old: HashMap<_, _> = previous.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut found = Vec::new();
    for session in current {
        let informs = |what| session.tool.informs.contains(&what);
        let Some(prior) = old.get(session.id.as_str()) else { continue };
        if !informs(Informs::Status) || !informs(Informs::Subagents) {
            continue;
        }
        let known: HashMap<_, _> = prior.agents.iter().map(|agent| (agent.id.as_str(), agent.activity)).collect();
        for agent in &session.agents {
            let (kind, at_ms) = match known.get(agent.id.as_str()) {
                None => (HandoffKind::Spawn, agent.started_at),
                Some(before) if *before != Activity::Done && agent.activity == Activity::Done => {
                    (HandoffKind::Return, agent.activity_since)
                }
                Some(_) => continue,
            };
            // an hour that is far ahead is wrong, so it proves nothing either
            if now.abs_diff(at_ms) > PACKET_MS {
                continue;
            }
            let Some(launcher) = launcher(session, agent) else { continue };
            let (from, to) = match kind {
                HandoffKind::Spawn => (launcher, agent),
                HandoffKind::Return => (agent, launcher),
            };
            found.push(Handoff {
                session_id: session.id.clone(),
                kind,
                from_agent_id: from.id.clone(),
                to_agent_id: to.id.clone(),
                from_team: from.role.team.clone(),
                to_team: to.role.team.clone(),
                relay_from_agent_id: None,
                at_ms,
            });
        }
    }
    found
}

/// Who launched an agent, if it is known and it is there. Nobody launched Main.
fn launcher<'a>(session: &'a SessionView, agent: &AgentView) -> Option<&'a AgentView> {
    let parent = agent.parent_id.as_ref().filter(|parent| agent.parent_known && **parent != agent.id)?;
    session.agents.iter().find(|one| one.id == *parent)
}

fn header(session: &SessionView) -> SessionView {
    SessionView {
        agents: Vec::new(),
        ..session.clone()
    }
}

#[cfg(test)]
mod contract_tests;
#[cfg(test)]
mod packets_tests;
#[cfg(test)]
mod qa_tests;

/// A third tool that lives only here: neither `Office` nor the Codex reader know it.
#[cfg(test)]
mod tests {
    use super::super::{dismiss, dismiss_copy, dismiss_task, flush, placed, whole};
    use super::*;
    use office_core::place::Book;
    use office_core::{Informs, Office, SystemProbe, ToolView};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::rc::Rc;

    const NOW: i64 = 1_796_122_800_000;
    const ID: &str = "inventada:ses_01";
    const CLAUDE: &str = "33333333-3333-4333-8333-333333333333";
    const CODEX_ID: &str = "codex:11111111-1111-4111-8111-111111111111";

    #[derive(Default)]
    struct Store {
        news: Option<Vec<SessionView>>,
        hints: usize,
        /// Where every session of the tool started, if it says it.
        folder: Option<String>,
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

        fn folder(&self, _id: &str) -> Option<Folder> {
            Folder::new(self.store.borrow().folder.as_deref()?)
        }
    }

    /// The least a source can say, with an agent for its own island.
    fn session(tool: &'static str, id: &str, last: i64) -> SessionView {
        let main = json!({
            "id": "main", "role": {"key": "boss", "label": "Main", "color": "#000000", "room": "boss"},
            "activity": "waiting", "activitySince": last, "startedAt": NOW, "lastActivityAt": last,
            "spawnDepth": 0, "model": "qwen3:8b", "modelVia": "ollama",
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
        book: Book,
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
            Self { dir, office, sources, store, book: Book::local() }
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
            serde_json::to_value(whole(&mut Book::local(), &self.office, &self.sources, NOW)).unwrap()
        }

        fn listed(&self) -> usize {
            self.snapshot()["sessions"].as_array().unwrap().len()
        }

        /// A worktree with a Claude session that finished its turn; the other tool says it started there too.
        fn relay(name: &str) -> Self {
            let mut env = Self::new(name);
            let tree = env.dir.join("relevo");
            std::fs::create_dir_all(&tree).unwrap();
            std::fs::write(tree.join(".git"), "gitdir: ../agent-office/.git/worktrees/relevo\n").unwrap();
            env.store.borrow_mut().folder = tree.to_str().map(str::to_owned);
            let ts = "2026-12-01T11:00:00Z";
            assert_eq!(office_core::line::parse_ts(ts), NOW);
            let rows = [
                json!({"type": "user", "timestamp": ts, "cwd": tree, "message": {"role": "user", "content": "x"}}),
                json!({"type": "assistant", "timestamp": ts,
                    "message": {"id": "m", "model": "claude-opus-5-5", "stop_reason": "end_turn", "content": []}}),
            ];
            let project = env.dir.join("claude/projects/C--inventado");
            std::fs::create_dir_all(&project).unwrap();
            std::fs::write(project.join(format!("{CLAUDE}.jsonl")), rows.map(|row| format!("{row}\n")).concat()).unwrap();
            env.restart();
            env
        }

        /// The app again, over the same files.
        fn restart(&mut self) {
            let cfg = Config { claude_dir: self.dir.join("claude"), use_session_registry: false, ..Config::default() };
            self.office = Office::new(cfg, Box::new(SystemProbe));
            self.office.set_dismissals(Dismissals::load(&self.dir.join("dismissed.json"), NOW, true));
            self.office.initial_scan(NOW + 1_000);
            self.sources = Sources::default();
            self.sources.add(Fake { tool: "inventada", store: self.store.clone() }, NOW);
            self.book = Book::local();
            self.shown(NOW + 1_000);
        }

        fn show(&mut self, sessions: Vec<SessionView>, now: i64) -> Vec<Delta> {
            let found = self.found(sessions, now);
            found.into_iter().filter_map(|d| placed(&mut self.book, &self.office, &self.sources, Some(d), now)).collect()
        }

        /// What the window gets when it asks for everything.
        fn shown(&mut self, now: i64) -> Snapshot {
            flush(&mut self.book, &self.office, &mut self.sources, now);
            whole(&mut self.book, &self.office, &self.sources, now)
        }

        fn dismiss_task(&mut self, place: &str, now: i64) -> (DismissResult, Option<Delta>) {
            flush(&mut self.book, &self.office, &mut self.sources, now);
            dismiss_task(&mut self.office, &mut self.sources, &mut self.book, place, now)
        }

        fn hidden(&self) -> Vec<String> {
            Dismissals::load(&self.dir.join("dismissed.json"), NOW, false).ids()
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
        assert_eq!(env.sources.deadline(), Some(i64::MAX), "nothing left to publish");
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

    #[test]
    fn the_host_cleans_the_models_of_every_agent() {
        let mut env = Env::new("models");
        let mut raw = session("inventada", ID, NOW);
        let mut child = raw.agents[0].clone();
        child.id = "hijo".into();
        child.model = Some("qwen/qwen3-coder".into());
        child.model_via = Some("http://127.0.0.1".into());
        raw.agents[0].model = Some(r"C:\PRIV-U\x.gguf".into());
        raw.agents.push(child);
        let deltas = env.found(vec![raw], NOW);
        let sent = serde_json::to_value(&deltas[0].agents_upserted).unwrap();
        for agents in [json!([sent[0][1], sent[1][1]]), env.snapshot()["sessions"][0]["agents"].clone()] {
            assert_eq!((&agents[0]["model"], &agents[0]["modelVia"]), (&Value::Null, &json!("ollama")));
            assert_eq!(agents[1]["model"], "qwen/qwen3-coder");
            assert!(agents[1].get("modelVia").is_none());
        }
    }

    #[test]
    fn a_repeated_id_goes_out_once_with_the_latest_activity() {
        let mut env = Env::new("repeated");
        let named = |title: &str, last: i64| SessionView { title: title.into(), ..session("inventada", ID, last) };
        let list = vec![named("vieja", NOW), named("nueva", NOW + 5), named("empate", NOW + 5)];
        let deltas = env.found(list.clone(), NOW);
        assert_eq!(deltas[0].sessions_upserted.len(), 1);
        assert_eq!(deltas[0].sessions_upserted[0].title, "nueva");
        assert_eq!(deltas[0].agents_upserted.len(), 1);
        assert_eq!(env.listed(), 1);
        assert!(env.found(list, NOW + 200).is_empty());
        assert_eq!(env.sources.deadline(), Some(i64::MAX), "the same repeated list is no news");
    }

    #[test]
    fn the_first_source_of_a_tool_stays() {
        let mut env = Env::new("same-tool");
        let second = Rc::new(RefCell::new(Store::default()));
        second.borrow_mut().news = Some(vec![session("inventada", "inventada:ses_02", NOW)]);
        env.sources.add(Fake { tool: "inventada", store: second.clone() }, NOW);
        assert_eq!(env.found(vec![session("inventada", ID, NOW)], NOW).len(), 1);
        assert_eq!(env.snapshot()["sessions"][0]["id"], ID);
        assert_eq!(env.listed(), 1);
        assert!(second.borrow().news.is_some(), "nobody reads the second one");
    }

    fn apply(view: &mut Vec<SessionView>, delta: &Delta) {
        view.retain(|s| !delta.sessions_removed.contains(&s.id));
        for header in &delta.sessions_upserted {
            match view.iter_mut().find(|s| s.id == header.id) {
                Some(s) => *s = SessionView { agents: std::mem::take(&mut s.agents), ..header.clone() },
                None => view.push(header.clone()),
            }
        }
        for (id, agent_id) in &delta.agents_removed {
            if let Some(s) = view.iter_mut().find(|s| &s.id == id) {
                s.agents.retain(|a| &a.id != agent_id);
            }
        }
        for (id, agent) in &delta.agents_upserted {
            let s = view.iter_mut().find(|s| &s.id == id).expect("agent of an unknown session");
            match s.agents.iter_mut().find(|a| a.id == agent.id) {
                Some(a) => *a = agent.clone(),
                None => s.agents.push(agent.clone()),
            }
        }
    }

    /// Whoever only follows the deltas ends with what the host holds, whatever the order of events.
    #[test]
    fn following_the_deltas_loses_and_repeats_nothing() {
        let mut env = Env::new("replay");
        let mut seen: Vec<SessionView> = Vec::new();
        let mut seed = 0x2545_f491_4f6c_dd1du64;
        let mut roll = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        let ids = ["inventada:a", "inventada:b", "inventada:c"];
        let mut now = NOW;
        for step in 0..3_000 {
            now += roll(150) as i64;
            let deltas = match roll(4) {
                0 => {
                    let (_, delta) = env.dismiss(ids[roll(3) as usize], now);
                    delta.into_iter().collect()
                }
                1 => {
                    let (cfg, dismissals) = env.office.config_and_dismissals();
                    env.sources.advance(now, cfg, dismissals)
                }
                _ => {
                    let mut list = Vec::new();
                    for id in ids {
                        if roll(3) == 0 {
                            continue;
                        }
                        let mut s = session("inventada", id, now - roll(2) as i64 * 100_000);
                        if roll(3) == 0 {
                            s.status = SessionStatus::Working;
                        }
                        if roll(2) == 0 {
                            let mut extra = s.agents[0].clone();
                            extra.id = format!("hijo-{}", roll(3));
                            s.agents.push(extra);
                        }
                        list.push(s);
                    }
                    env.found(list, now)
                }
            };
            for delta in &deltas {
                apply(&mut seen, delta);
            }
            // Flush what the 100 ms held back, then compare.
            if step % 7 == 0 {
                now += EMIT_MS;
                let (cfg, dismissals) = env.office.config_and_dismissals();
                for delta in env.sources.advance(now, cfg, dismissals) {
                    apply(&mut seen, &delta);
                }
                let norm = |mut v: Vec<SessionView>| {
                    v.sort_by(|a, b| a.id.cmp(&b.id));
                    v.iter_mut().for_each(|s| s.agents.sort_by(|a, b| a.id.cmp(&b.id)));
                    v
                };
                let mut held = Snapshot::default();
                env.sources.append_to(&mut held);
                assert_eq!(norm(seen.clone()), norm(held.sessions), "step {step}");
            }
        }
    }

    #[test]
    fn a_task_joins_a_third_tool_that_only_says_its_folder() {
        let mut env = Env::relay("joined");
        let deltas = env.show(vec![session("inventada", ID, NOW + 500)], NOW + 2_000);
        let place = &deltas[0].places_upserted[0];
        assert_eq!((place.name.as_deref(), place.session_ids.len(), place.legs.len()), (Some("relevo"), 2, 2));
        assert_eq!(deltas[0].sessions_upserted[0].place_id.as_ref(), Some(&place.id));
        // and one that says nothing is its own task
        env.store.borrow_mut().folder = None;
        let alone = env.show(vec![session("inventada", ID, NOW), session("inventada", "inventada:sola", NOW)], NOW + 4_000);
        let place = &alone[0].places_upserted.iter().find(|place| place.id == "inventada:sola").unwrap();
        assert_eq!((&place.name, &place.project, place.legs.len()), (&None, &None, 1));
    }

    #[test]
    fn a_task_is_dismissed_whole_or_not_at_all() {
        let mut env = Env::relay("whole");
        env.office.config_and_dismissals().1.insert("ajena", NOW - 9, 7);
        let mut other = session("inventada", "inventada:cerrada", NOW + 100);
        other.started_at = NOW + 50;
        env.show(vec![session("inventada", ID, NOW), other], NOW + 2_000);
        env.show(vec![session("inventada", ID, NOW)], NOW + 3_000);
        assert_eq!(env.book.copy_left_at("inventada:cerrada"), Some(NOW + 100));
        let task = env.shown(NOW + 3_000).places[0].id.clone();
        assert!(office_core::place::is_task_id(&task));

        // the busy one is not the first that is looked at, and its news may still be on hold
        let file = std::fs::read(env.dir.join("dismissed.json")).unwrap();
        let mut now = NOW + 3_000;
        for reason in [None, Some("question"), Some("permission")] {
            now += 10;
            let mut busy = session("inventada", ID, NOW + 200);
            match reason {
                None => busy.status = SessionStatus::Working,
                Some(reason) => busy.wait = serde_json::from_value(json!({"reason": reason, "since": NOW})).unwrap(),
            }
            env.show(vec![busy], now);
            assert_eq!(env.dismiss_task(&task, now), (DismissResult::Busy, None), "{reason:?}");
            assert_eq!(env.shown(now).sessions.len(), 3);
            assert_eq!(std::fs::read(env.dir.join("dismissed.json")).unwrap(), file);
        }

        env.show(vec![session("inventada", ID, NOW + 300)], NOW + 5_000);
        // The first write goes to the file this link names, and the rename makes it `dismissed.json`. A second write
        // would leave the link behind, with half of the task.
        let first_write = env.dir.join("primera.json");
        std::fs::write(env.dir.join("dismissed.json.tmp"), "").unwrap();
        std::fs::hard_link(env.dir.join("dismissed.json.tmp"), &first_write).unwrap();
        let (result, delta) = env.dismiss_task(&task, NOW + 5_000);
        assert_eq!(std::fs::read(&first_write).unwrap(), std::fs::read(env.dir.join("dismissed.json")).unwrap());
        assert_eq!(Dismissals::load(&first_write, NOW, false).len(), 5);
        let mut delta = delta.unwrap();
        assert_eq!((result, &delta.places_removed), (DismissResult::Dismissed, &vec![task.clone()]));
        delta.sessions_removed.sort();
        assert_eq!(delta.sessions_removed, [CLAUDE, "inventada:cerrada", ID]);
        assert!(delta.places_upserted.is_empty() && delta.sessions_upserted.is_empty());
        let mut hidden = [CLAUDE, "ajena", "inventada:cerrada", ID, task.as_str()];
        hidden.sort_unstable();
        assert_eq!(env.hidden(), hidden);
        assert_eq!(env.shown(NOW + 5_000).places.len(), 0);
        assert_eq!(env.dismiss_task(&task, NOW + 5_000).0, DismissResult::NotFound);

        // after a restart they stay hidden, and a new one in that folder starts from zero
        env.restart();
        let old = vec![session("inventada", ID, NOW + 300), session("inventada", "inventada:cerrada", NOW + 100)];
        assert!(env.show(old, NOW + 6_000).is_empty());
        let mut new = session("inventada", "inventada:nueva", NOW + 7_000);
        new.started_at = NOW + 6_500;
        env.show(vec![new], NOW + 7_000);
        let shown = env.shown(NOW + 7_000);
        assert_eq!((shown.places.len(), shown.places[0].id.as_str()), (1, task.as_str()));
        assert_eq!((shown.places[0].session_ids.len(), shown.places[0].legs.len()), (1, 1));
        assert_eq!(shown.places[0].started_at, NOW + 6_500);
    }

    /// The copy was resumed and nobody read it yet when the user dismissed it.
    #[test]
    fn work_that_was_not_read_yet_brings_a_dismissed_copy_back() {
        for whole_task in [false, true] {
            let mut env = Env::relay("unread");
            env.show(vec![session("inventada", ID, NOW + 100)], NOW + 2_000);
            env.show(Vec::new(), NOW + 3_000);
            let task = env.shown(NOW + 3_000).places[0].id.clone();
            if whole_task {
                assert_eq!(env.dismiss_task(&task, NOW + 5_000).0, DismissResult::Dismissed);
            } else {
                dismiss_copy(&mut env.office, &env.sources, &mut env.book, ID, NOW + 5_000).unwrap();
            }
            assert!(env.show(vec![session("inventada", ID, NOW + 100)], NOW + 6_000).is_empty(), "nothing new");
            env.show(vec![session("inventada", ID, NOW + 4_000)], NOW + 7_000);
            let shown = env.shown(NOW + 7_000);
            assert!(shown.places[0].session_ids.iter().any(|id| id == ID), "whole task: {whole_task}");
            assert!(shown.places[0].legs.iter().any(|leg| leg.session_id == ID), "whole task: {whole_task}");
        }
    }

    #[test]
    fn dismissing_one_session_leaves_the_rest_of_its_task() {
        let mut env = Env::relay("one");
        env.show(vec![session("inventada", ID, NOW + 100)], NOW + 2_000);
        env.show(Vec::new(), NOW + 3_000);
        assert!(env.book.copy_left_at(ID).is_some());
        // no reader knows a copy
        assert_eq!(env.dismiss(ID, NOW + 3_000), (DismissResult::NotFound, None));
        let gone = dismiss_copy(&mut env.office, &env.sources, &mut env.book, ID, NOW + 3_000).unwrap();
        assert_eq!((gone.sessions_removed.as_slice(), gone.places_upserted.len()), ([ID.to_string()].as_slice(), 1));
        assert_eq!(gone.places_upserted[0].session_ids, [CLAUDE]);
        assert_eq!(env.hidden(), [ID]);
        assert_eq!(dismiss_copy(&mut env.office, &env.sources, &mut env.book, CLAUDE, NOW), None, "a live one is not a copy");

        // a live one leaves no copy either
        env.show(vec![session("inventada", ID, NOW + 4_000)], NOW + 4_000);
        let (_, delta) = env.dismiss(ID, NOW + 5_000);
        let delta = placed(&mut env.book, &env.office, &env.sources, delta, NOW + 5_000).unwrap();
        assert_eq!((delta.sessions_removed.as_slice(), delta.places_removed.len()), ([ID.to_string()].as_slice(), 0));
        assert_eq!(env.book.copy_left_at(ID), None);
    }

    #[test]
    fn a_session_on_its_own_is_dismissed_as_a_task_like_today() {
        let mut env = Env::new("alone");
        env.show(vec![session("inventada", ID, NOW)], NOW);
        assert_eq!(env.dismiss_task("inventada:otra", NOW).0, DismissResult::NotFound);
        assert_eq!(env.dismiss_task("task:0123456789abcdef", NOW).0, DismissResult::NotFound);
        let (result, delta) = env.dismiss_task(ID, NOW + 10);
        assert_eq!(result, DismissResult::Dismissed);
        assert_eq!(delta.unwrap().places_removed, [ID]);
        assert_eq!(env.hidden(), [ID]);
    }

    /// `dismissed.json` written before this change: same ids, same file, both tools stay hidden.
    #[test]
    fn an_older_dismissed_file_still_hides_claude_and_codex() {
        let mut env = Env::new("older");
        let claude_id = "22222222-2222-4222-8222-222222222222";
        let file = env.dir.join("dismissed.json");
        std::fs::create_dir_all(env.dir.join("claude/projects/C--inventado")).unwrap();
        std::fs::write(
            env.dir.join(format!("claude/projects/C--inventado/{claude_id}.jsonl")),
            "{\"type\":\"assistant\",\"timestamp\":\"2026-12-01T11:00:00Z\",\"message\":{\"id\":\"m\",\"model\":\"claude-opus-5-5\",\"stop_reason\":\"end_turn\",\"content\":[]}}\n",
        )
        .unwrap();
        let at = office_core::line::parse_ts("2026-12-01T11:00:05Z");
        let cfg = Config {
            claude_dir: env.dir.join("claude"),
            use_session_registry: false,
            ..Config::default()
        };
        env.office = Office::new(cfg.clone(), Box::new(SystemProbe));
        env.office.initial_scan(at);
        assert_eq!(env.listed(), 1, "without the file the Claude session shows");
        let entry = json!({"at": at, "mark": at});
        std::fs::write(
            &file,
            serde_json::to_vec(&json!({"v":1,"sessions":{claude_id: {"at": at, "mark": 4_000_000_000_000_i64}, CODEX_ID: entry}})).unwrap(),
        )
        .unwrap();
        env.office = Office::new(cfg, Box::new(SystemProbe));
        env.office.set_dismissals(Dismissals::load(&file, at, true));
        env.office.initial_scan(at);
        env.sources = Sources::default();
        env.sources.add(Fake { tool: "codex", store: env.store.clone() }, at);
        assert!(env.found(vec![session("codex", CODEX_ID, at)], at).is_empty());
        assert_eq!(env.listed(), 0, "{}", env.snapshot());
        // New activity of Codex brings back only Codex and keeps the entry of Claude.
        assert_eq!(env.found(vec![session("codex", CODEX_ID, at + 1)], at + 500).len(), 1);
        assert_eq!(Dismissals::load(&file, at, false).ids(), [claude_id]);
        // The hidden Claude one is not there to dismiss, and the two entries live together.
        assert_eq!(env.dismiss(claude_id, at + 600).0, DismissResult::NotFound);
        assert_eq!(env.dismiss(CODEX_ID, at + 600).0, DismissResult::Dismissed);
        assert_eq!(Dismissals::load(&file, at, false).ids().len(), 2);
    }
}
