//! The contract of every tool added after Codex (docs/decisions/0050) and what their readers share. A reader is
//! plain code without threads: the app runs each one apart, so one that is slow, broken or panics stops nobody else.
//! What it finds goes through a `Sieve` in that same thread, so no reader can publish a text nor flood the worker.
use crate::codex::safe_role;
use crate::launch::Claim;
use crate::model::{
    Activity, AgentView, RoleInfo, SessionSource, SessionStatus, SessionView, StaleReason, Tokens, WaitInfo,
};
use crate::place::{Folder, Trace};
use crate::roles::{role_for, team_order};
use crate::tool::{clean_model, clean_model_via, model_differs, split_session_id, Informs, ToolView};
use crate::Config;
use std::cmp::Reverse;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

/// Everything a reader knows, not only what changed. The maps go by session id, with its prefix.
#[derive(Clone, Default)]
pub struct Found {
    pub sessions: Vec<SessionView>,
    pub folders: HashMap<String, Folder>,
    pub traces: HashMap<String, Trace>,
}

/// Why a read gave nothing. It goes to the log as it is, so it carries no text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The tool is not installed. It is no fault: nothing is shown.
    Absent,
    /// Its owner holds the data now.
    Busy,
    Slow,
    /// The data has a shape this reader does not know.
    Unknown,
    Damaged,
    Io,
}

pub trait Reader: Send {
    /// Id of its tool, the prefix of its session ids. Never `claude`.
    fn tool(&self) -> &'static str;

    /// The name of its tool on screen.
    fn label(&self) -> &'static str;

    /// Nothing when it did not change since the last time. The first read, and the one after any `Failure`, always
    /// give something. Time changes the result too: it is worked out again without reading.
    ///
    /// `until` is the term of the whole read: by then it has to be back, with `Failure::Slow` if it did not finish.
    /// Nobody stops it from outside, so whatever can take long (a query, a big file) has to look at it.
    fn read(&mut self, now: i64, until: Instant, cfg: &Config) -> Result<Option<Found>, Failure>;

    /// How long until the next read, by what it found.
    fn pause_ms(&self) -> i64;
}

// ---- a view with the least ---------------------------------------------------

/// The role of a subagent by the name its tool gives it.
pub fn role(name: Option<&str>) -> RoleInfo {
    name.and_then(safe_role).unwrap_or_else(|| role_for(None, false))
}

/// An agent at rest of which only the times are known. `main` is the session itself; any other hangs from it until
/// the reader says who launched it.
pub fn agent(id: &str, role: RoleInfo, started_at: i64, last_activity_at: i64) -> AgentView {
    AgentView {
        id: id.to_owned(),
        parent_id: (id != "main").then(|| "main".into()),
        role,
        description: None,
        activity: Activity::Waiting,
        tool_name: None,
        target: None,
        activity_since: last_activity_at,
        started_at,
        last_activity_at,
        tokens: Tokens { partial: true, ..Tokens::default() },
        model: None,
        model_via: None,
        asked_model: None,
        model_differs: false,
        parent_known: true,
        spawn_depth: u8::from(id != "main"),
        counted_tenths: 0,
        skills: Vec::new(),
    }
}

/// The session of `agents`. `native` is the id its tool gives it. Its project comes from its folder, in
/// `Found::folders`.
pub fn session(tool: ToolView, native: &str, agents: Vec<AgentView>) -> SessionView {
    let working = tool.informs.contains(&Informs::Status) && agents.iter().any(|agent| agent.activity.is_working());
    SessionView {
        id: format!("{}:{native}", tool.id),
        title: tool.label.clone(),
        display_name: None,
        project: tool.label.clone(),
        cwd: String::new(),
        git_branch: None,
        status: if working { SessionStatus::Working } else { SessionStatus::Idle },
        wait: None,
        wait_detail: None,
        wait_tool_use_id: None,
        source: SessionSource::Mtime,
        started_at: agents.iter().map(|agent| agent.started_at).min().unwrap_or_default(),
        last_activity_at: agents.iter().map(|agent| agent.last_activity_at).max().unwrap_or_default(),
        archived_done: 0,
        active_teams: teams(&agents),
        timeline_rev: 0,
        stale: None,
        counted_tenths: agents.iter().fold(0, |total, agent| total.saturating_add(agent.counted_tenths)),
        tokens_partial: agents.iter().any(|agent| agent.tokens.partial),
        tasks: None,
        story_rev: 0,
        role_totals: Vec::new(),
        context: None,
        tool,
        place_id: None,
        launched_by: None,
        provider: None,
        agents,
    }
}

fn teams(agents: &[AgentView]) -> Vec<String> {
    let mut teams: Vec<_> = agents.iter().filter_map(|agent| agent.role.team.clone()).collect();
    teams.sort_by_key(|team| team_order(team));
    teams.dedup();
    if teams.is_empty() {
        teams.push("general".into());
    }
    teams
}

// ---- what no reader can skip ---------------------------------------------------

const MAX_SESSIONS: usize = 64;
/// `config::PEOPLE_MAX` takes its place when it arrives.
const MAX_AGENTS: usize = 200;
/// As many as `Launches` keeps.
const MAX_CLAIMS: usize = 256;
/// The kinds of tool an agent is seen using, as they are shown. Any other name is no data. A reader adds its own here.
const TOOLS: [&str; 14] = [
    "bash", "edit", "glob", "grep", "list", "patch", "read", "skill", "task", "todoread", "todowrite", "webfetch",
    "websearch", "write",
];

/// Makes every view again with what can be shown, whatever the reader wrote: numbers, hours, ids, and texts that are
/// ours or follow a rule (tool, model, role, name of a folder). The rest does not go on. It also keeps the newest of
/// what is too much, and no hour later than when it was first seen.
///
/// It lives as long as the source, and has to see every `Found` of it.
pub struct Sieve {
    tool: &'static str,
    label: &'static str,
    home: Option<PathBuf>,
    /// When each session was first seen with the hours it has, and each hour of a turn that was ahead of time, so they
    /// get old like the others.
    seen: HashMap<u64, i64>,
}

impl Sieve {
    pub fn new(tool: &'static str, label: &'static str) -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Self { tool, label, home, seen: HashMap::new() }
    }

    /// With how many sessions it left out because their id is not one of this tool or is repeated.
    pub fn pass(&mut self, found: Found, now: i64) -> (Found, usize) {
        let Found { sessions, folders, mut traces } = found;
        let before = std::mem::take(&mut self.seen);
        let total = sessions.len();
        let mut list = Vec::new();
        for view in sessions {
            if !split_session_id(&view.id).is_some_and(|(tool, _)| tool == self.tool) {
                continue;
            }
            let print = hours_print(&view);
            let latest = before.get(&print).map_or(now, |first| now.min(*first)).max(0);
            self.seen.insert(print, latest);
            list.push((view, latest));
        }
        // the first of the list on a tie, like the host
        list.sort_by_key(|(view, latest)| Reverse(view.last_activity_at.min(*latest)));
        let mut ids = HashSet::new();
        list.retain(|(view, _)| ids.insert(view.id.clone()));
        let left_out = total - list.len();
        list.truncate(MAX_SESSIONS);

        let mut clean = Found::default();
        for (view, latest) in list {
            let id = view.id.clone();
            if let Some(trace) = traces.remove(&id) {
                clean.traces.insert(id.clone(), self.trace(&id, trace, latest, now, &before));
            }
            let folder = folders.get(&id);
            clean.sessions.push(self.view(view, folder, latest));
            if let Some(folder) = folder {
                clean.folders.insert(id, folder.clone());
            }
        }
        (clean, left_out)
    }

    fn view(&self, raw: SessionView, folder: Option<&Folder>, latest: i64) -> SessionView {
        let hour = |at: i64| at.clamp(0, latest);
        let mut informs = Vec::new();
        for what in raw.tool.informs {
            if !informs.contains(&what) {
                informs.push(what);
            }
        }
        let (started_at, last_activity_at) = (hour(raw.started_at), hour(raw.last_activity_at));
        let (agents, gone) = clean_agents(raw.agents, started_at, last_activity_at, latest);
        SessionView {
            title: self.label.into(),
            display_name: None,
            project: folder.and_then(|folder| folder.name(self.home.as_deref())).unwrap_or_else(|| self.label.into()),
            cwd: String::new(),
            git_branch: None,
            status: if informs.contains(&Informs::Status) { raw.status } else { SessionStatus::Idle },
            wait: raw.wait.map(|wait| WaitInfo { since: hour(wait.since), ..wait }),
            wait_detail: None,
            wait_tool_use_id: None,
            source: raw.source,
            started_at,
            last_activity_at,
            archived_done: raw.archived_done.saturating_add(gone),
            active_teams: teams(&agents),
            timeline_rev: 0,
            stale: None,
            counted_tenths: raw.counted_tenths,
            tokens_partial: raw.tokens_partial,
            tasks: None,
            story_rev: 0,
            role_totals: Vec::new(),
            context: raw.context,
            tool: ToolView::new(self.tool, self.label, &informs),
            place_id: None,
            launched_by: None,
            provider: None,
            agents,
            id: raw.id,
        }
    }

    /// Its texts are the ids of agents, and a branch, which no tool of these gives yet. The turns keep no more than
    /// `Turns` lets, with models that are models.
    fn trace(&mut self, id: &str, raw: Trace, latest: i64, now: i64, before: &HashMap<u64, i64>) -> Trace {
        let mut turns = raw.turns;
        if let Some(turns) = &mut turns {
            // After a wrong hour the next turns get that same one, so each time it appears counts on its own: a turn
            // that arrives later goes later.
            let mut times: HashMap<(u8, i64), u32> = HashMap::new();
            turns.map_hours(|which, at| {
                let nth = times.entry((which, at)).or_default();
                *nth += 1;
                let mut hasher = DefaultHasher::new();
                (id, "turn", which, at, *nth).hash(&mut hasher);
                let print = hasher.finish();
                let first = match before.get(&print) {
                    Some(first) => now.min(*first),
                    None if at > now => now,
                    None => return at.max(0),
                };
                self.seen.insert(print, first);
                first.max(0)
            });
        }
        let mut launches: Vec<Claim> = raw.launches.iter().take(MAX_CLAIMS).cloned().collect();
        launches.iter_mut().for_each(|claim| claim.agent = agent_id(&claim.agent));
        Trace {
            turns,
            branch: None,
            blocked: raw.blocked,
            seen: raw.seen.map(|at| at.clamp(0, latest)),
            launches: Arc::new(launches),
            mark: raw.mark,
        }
    }
}

/// The same while nothing happens in the session.
fn hours_print(view: &SessionView) -> u64 {
    let mut hasher = DefaultHasher::new();
    view.id.hash(&mut hasher);
    view.last_activity_at.hash(&mut hasher);
    view.agents.iter().for_each(|agent| agent.last_activity_at.hash(&mut hasher));
    hasher.finish()
}

/// The id of an agent on screen: always the same for the same one, and it does not say the one its tool gave it.
fn agent_id(raw: &str) -> String {
    if raw == "main" {
        return raw.to_owned();
    }
    let mut hasher = DefaultHasher::new();
    raw.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// A role is one of `role` or it is nobody in particular.
fn clean_role(raw: &RoleInfo) -> RoleInfo {
    let name = raw.key.strip_suffix("/externo").unwrap_or(&raw.key);
    let ours = [name.to_owned(), format!("gaisser-agents:{name}")];
    ours.iter().map(|name| role(Some(name))).find(|role| role == raw).unwrap_or_else(|| role(None))
}

/// Main first and the newest of the others, by when they began. Whoever has a parent that is not here, or is in a
/// loop, hangs from main without saying who launched it. Also says how many finished ones were left out.
fn clean_agents(mut raw: Vec<AgentView>, started_at: i64, last_activity_at: i64, latest: i64) -> (Vec<AgentView>, u32) {
    let hour = |at: i64| at.clamp(0, latest);
    raw.sort_by_key(|agent| (agent.id != "main", Reverse(hour(agent.last_activity_at))));
    let (mut ids, mut parents) = (HashSet::new(), HashMap::new());
    let mut agents: Vec<AgentView> = Vec::new();
    let mut gone = 0u32;
    if raw.first().map_or(true, |agent| agent.id != "main") {
        ids.insert("main".to_owned());
        agents.push(agent("main", role_for(None, true), started_at, last_activity_at));
    }
    for one in raw {
        if agents.len() == MAX_AGENTS {
            gone = gone.saturating_add(u32::from(one.activity == Activity::Done));
            continue;
        }
        let id = agent_id(&one.id);
        if !ids.insert(id.clone()) {
            continue;
        }
        let main = id == "main";
        if let Some(parent) = one.parent_id.filter(|_| !main) {
            parents.insert(id.clone(), agent_id(&parent));
        }
        let model = one.model.and_then(|name| clean_model(&name));
        let asked_model = one.asked_model.and_then(|name| clean_model(&name));
        agents.push(AgentView {
            id,
            parent_id: None,
            role: if main { role_for(None, true) } else { clean_role(&one.role) },
            description: None,
            activity: one.activity,
            tool_name: one.tool_name.and_then(|name| TOOLS.iter().find(|tool| **tool == name)).map(|tool| (*tool).into()),
            target: None,
            activity_since: hour(one.activity_since),
            started_at: hour(one.started_at),
            last_activity_at: hour(one.last_activity_at),
            tokens: one.tokens,
            model_differs: asked_model.as_deref().zip(model.as_deref()).is_some_and(|(asked, used)| model_differs(asked, used)),
            model,
            model_via: one.model_via.and_then(|via| clean_model_via(&via)),
            asked_model,
            parent_known: main || one.parent_known,
            spawn_depth: 0,
            counted_tenths: one.tokens.counted_tenths(),
            skills: Vec::new(),
        });
    }
    let here: HashSet<&str> = agents.iter().map(|agent| agent.id.as_str()).collect();
    let mut nobody: HashSet<String> = HashSet::new();
    for agent in &agents[1..] {
        if !parents.get(&agent.id).is_some_and(|parent| here.contains(parent.as_str())) {
            nobody.insert(agent.id.clone());
            parents.insert(agent.id.clone(), "main".into());
        }
    }
    // steps up to main; nothing in a loop
    let depth = |parents: &HashMap<String, String>, id: &str| {
        let mut at = id;
        for steps in 0..=parents.len() {
            if at == "main" {
                return Some(steps);
            }
            at = parents.get(at)?;
        }
        None
    };
    let looped: Vec<String> =
        agents.iter().map(|agent| &agent.id).filter(|id| depth(&parents, id).is_none()).cloned().collect();
    for id in looped {
        parents.insert(id.clone(), "main".into());
        nobody.insert(id);
    }
    for agent in &mut agents {
        agent.parent_known &= !nobody.contains(&agent.id);
        agent.spawn_depth = depth(&parents, &agent.id).map_or(1, |steps| u8::try_from(steps).unwrap_or(u8::MAX));
        agent.parent_id = parents.get(&agent.id).cloned();
    }
    agents[1..].sort_by(|a, b| (a.started_at, &a.id).cmp(&(b.started_at, &b.id)));
    (agents, gone)
}

// ---- what time does to it ------------------------------------------------------

/// The clock is at `now`: nothing that was found is from later.
pub fn not_after(found: &mut Found, now: i64) {
    for session in &mut found.sessions {
        let cap = |at: &mut i64| *at = now.min(*at);
        cap(&mut session.started_at);
        cap(&mut session.last_activity_at);
        session.wait.iter_mut().for_each(|wait| cap(&mut wait.since));
        for agent in &mut session.agents {
            cap(&mut agent.started_at);
            cap(&mut agent.activity_since);
            cap(&mut agent.last_activity_at);
        }
    }
    for trace in found.traces.values_mut() {
        trace.seen.iter_mut().for_each(|at| *at = now.min(*at));
        if let Some(turns) = &mut trace.turns {
            turns.map_hours(|_, at| now.min(at));
        }
    }
}

/// Its reader has not been able to read for a while, so nobody knows what it does now: neither working nor waiting
/// for the user. What was already done stays.
pub fn forget_status(session: &mut SessionView) {
    session.tool.informs.retain(|what| !matches!(what, Informs::Status | Informs::Waits | Informs::Answers));
    session.status = SessionStatus::Idle;
    session.wait = None;
    session.wait_detail = None;
    session.wait_tool_use_id = None;
    for agent in session.agents.iter_mut().filter(|agent| agent.activity.is_working()) {
        agent.activity = Activity::Waiting;
        agent.activity_since = agent.last_activity_at;
        agent.tool_name = None;
        agent.target = None;
    }
}

/// Marks the sessions that got old and takes out the ones past their time, with the terms of Codex. Returns when
/// time alone will change something again.
pub fn age(sessions: &mut Vec<SessionView>, now: i64, cfg: &Config) -> Option<i64> {
    let old = cfg.stale_after_ms();
    let gone = old + i64::from(cfg.active_window_minutes.clamp(1, 10_080)) * 60_000;
    sessions.retain_mut(|session| {
        let age = now.saturating_sub(session.last_activity_at);
        if age >= old {
            session.stale = Some(StaleReason::Quiet);
        }
        age < gone
    });
    let terms = sessions.iter().flat_map(|session| [old, gone].map(|term| session.last_activity_at.saturating_add(term)));
    terms.filter(|at| *at > now).min()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex::IncrementalReader;
    use crate::launch::{Launches, Mark};
    use crate::model::{
        LaunchedBy, QuestionView, RoleTotal, SessionProvider, Snapshot, TaskItemView, TaskListView, TaskSource, TaskStatus,
        WaitDetail, WaitReason,
    };
    use crate::place::{Book, LocalDisk, Readers, Turns};
    use crate::Dismissals;
    use std::path::Path;

    const NOW: i64 = 1_796_122_800_000;
    const ID: &str = "inventada:ses_01";
    /// Not a name of anything, whatever the rule.
    const PRIV: &str = "PRIV_ texto de la charla";

    fn sieve() -> Sieve {
        Sieve { home: Some(r"D:\gente\PRIV-U".into()), ..Sieve::new("inventada", "Inventada") }
    }

    fn view(informs: &[Informs], activity: Activity) -> SessionView {
        let mut main = agent("main", role_for(None, true), NOW - 5_000, NOW);
        main.activity = activity;
        main.tool_name = Some("bash".into());
        let mut child = agent("hijo", role(Some("explore")), NOW - 9_000, NOW + 7);
        child.activity = Activity::Done;
        session(ToolView::new("inventada", "Inventada", informs), "ses_01", vec![main, child])
    }

    fn one(view: SessionView) -> Found {
        Found { sessions: vec![view], ..Found::default() }
    }

    /// Every text a reader could fill by mistake.
    fn talkative() -> Found {
        let text = || Some(PRIV.to_owned());
        let mut view = view(&[Informs::Status, Informs::Waits, Informs::Status], Activity::Running);
        view.title = PRIV.into();
        view.display_name = text();
        view.project = PRIV.into();
        view.cwd = PRIV.into();
        view.git_branch = text();
        view.wait = Some(WaitInfo { reason: WaitReason::Question, since: NOW });
        let question = QuestionView { question: PRIV.into(), header: text(), multi_select: false, options: Vec::new() };
        view.wait_detail = Some(WaitDetail::Questions { questions: vec![question] });
        view.wait_tool_use_id = text();
        view.active_teams = vec![PRIV.into()];
        let step = TaskItemView {
            id: PRIV.into(), subject: text(), active_form: text(), status: TaskStatus::Pending, started_at: None, completed_at: None,
        };
        view.tasks = Some(TaskListView {
            source: TaskSource::Todo, items: vec![step], total: 1, completed: 0, in_progress: 0, percent: 0, more: 0,
            partial: false, updated_at: NOW, started_at: None, closed_at: None,
        });
        view.role_totals = vec![RoleTotal {
            key: PRIV.into(), calls: 1, done_worked_ms: 0, counted_tenths: 0, tokens_partial: false, skills: vec![PRIV.into()],
        }];
        view.tool.label = PRIV.into();
        view.place_id = text();
        view.launched_by = Some(LaunchedBy { session_id: PRIV.into(), agent_id: PRIV.into() });
        view.provider = Some(SessionProvider::Claude);
        for agent in &mut view.agents {
            agent.description = text();
            agent.tool_name = text();
            agent.target = text();
            agent.model = text();
            agent.model_via = text();
            agent.asked_model = text();
            agent.skills = vec![PRIV.into()];
            // the right key and a label of its own
            agent.role.label = PRIV.into();
            agent.role.plugin = text();
        }
        view.agents[1].id = PRIV.into();
        view.agents[1].parent_id = Some("PRIV_otro".into());
        let mut child = view.agents[1].clone();
        child.id = "PRIV_otro".into();
        child.role = RoleInfo { key: PRIV.into(), label: PRIV.into(), color: PRIV.into(), team: text(), room: PRIV.into(), plugin: text() };
        view.agents.push(child);
        let mut turns = Turns::default();
        turns.ask(NOW - 10);
        turns.answer(NOW, Some(PRIV));
        let mark = format!("{NOW}-{:032x}", 1);
        let mut launches = Launches::default();
        launches.call(PRIV, PRIV, NOW);
        launches.answer(PRIV, PRIV, NOW, &[Mark::parse(&mark).unwrap()]);
        let trace = Trace { turns: Some(turns), branch: text(), launches: launches.claims(), ..Trace::default() };
        let mut found = one(view);
        found.folders.insert(ID.into(), Folder::new(PRIV).unwrap());
        found.traces.insert(ID.into(), trace);
        // and a session that is not one, with all of its own
        let mut stray = found.sessions[0].clone();
        stray.id = format!("inventada:{PRIV}");
        found.folders.insert(stray.id.clone(), Folder::new(PRIV).unwrap());
        found.traces.insert(stray.id.clone(), found.traces[ID].clone());
        found.sessions.push(stray);
        found
    }

    #[test]
    fn no_text_of_a_reader_goes_through() {
        let (clean, left_out) = sieve().pass(talkative(), NOW);
        assert_eq!((clean.sessions.len(), clean.folders.len(), clean.traces.len(), left_out), (1, 1, 1, 1));
        let view = &clean.sessions[0];
        let shown = format!("{view:?}{}{:?}", serde_json::to_string(view).unwrap(), clean.traces[ID].turns);
        assert!(!shown.contains("PRIV"), "{shown}");
        let trace = &clean.traces[ID];
        assert_eq!(trace.branch, None);
        // whoever launched something is still the same agent
        assert_eq!(trace.launches[0].agent, agent_id(PRIV));
        assert!(view.agents.iter().any(|agent| agent.id == trace.launches[0].agent));
        assert_eq!((view.title.as_str(), view.project.as_str(), view.tool.informs.len()), ("Inventada", "Inventada", 2));
        assert_eq!((view.status, view.wait.unwrap().reason), (SessionStatus::Working, WaitReason::Question));
    }

    #[test]
    fn what_can_be_shown_goes_through() {
        let mut found = one(view(&[Informs::Status], Activity::Running));
        found.folders.insert(ID.into(), Folder::new(r"C:\PRIV-U\demo").unwrap());
        let view = &sieve().pass(found, NOW + 10).0.sessions[0];
        assert_eq!((view.id.as_str(), view.title.as_str(), view.project.as_str()), (ID, "Inventada", "demo"));
        assert_eq!((view.started_at, view.last_activity_at, view.status), (NOW - 9_000, NOW + 7, SessionStatus::Working));
        assert_eq!((view.agents[0].tool_name.as_deref(), view.agents[1].parent_id.as_deref()), (Some("bash"), Some("main")));
        assert!(view.agents[1].parent_known);
        assert!(!serde_json::to_string(view).unwrap().contains("PRIV-U"));
    }

    #[test]
    fn a_validated_role_stays_as_it_was() {
        let names = [
            "tester", "gaisser-agents:tester", "explore", "Explore", "main", "ux", "gaisser-agents:ux", "fix_tests", "otro:tester",
            "otro:revision:Code Reviewer", "software-foo", "content-engineer", "code_reviewer", "claude", "Codex",
        ];
        for name in names {
            let role = role(Some(name));
            assert_eq!(clean_role(&role), role, "{name}");
            let other = RoleInfo { label: "otra cosa".into(), ..role };
            assert_eq!(clean_role(&other), self::role(None), "{name}");
        }
        assert_eq!(clean_role(&role(None)), role(None));
        assert_eq!(role(Some(r"C:\PRIV-U\rol")), role(None));
    }

    #[test]
    fn a_project_never_has_the_name_of_the_user() {
        let project = |folder: &str| {
            let mut found = one(view(&[], Activity::Waiting));
            found.folders.insert(ID.into(), Folder::new(folder).unwrap());
            sieve().pass(found, NOW).0.sessions.remove(0).project
        };
        // the last one is the home of this sieve
        for home in [r"C:\Users\PRIV-U", "c:/users/PRIV-U/", r"\\?\C:\Users\PRIV-U", "/home/PRIV-U", "/mnt/c/Users/PRIV-U", r"d:\Gente\priv-u"] {
            assert_eq!(project(home), "Inventada", "{home}");
        }
        for (folder, name) in [(r"C:\Users\PRIV-U\demo", "demo"), ("/home/PRIV-U/demo/", "demo"), (r"D:\gente", "gente")] {
            assert_eq!(project(folder), name);
        }
        for folder in ["una charla", r"C:\", "..", "C:demo"] {
            assert_eq!(project(folder), "Inventada", "{folder}");
        }
    }

    #[test]
    fn models_are_models_and_their_difference_is_told_from_what_is_left() {
        let path = r"C:\PRIV-U\x.gguf";
        let after = |asked: &str, used: &str| {
            let mut view = view(&[Informs::Model], Activity::Waiting);
            (view.agents[1].asked_model, view.agents[1].model) = (Some(asked.into()), Some(used.into()));
            // whatever it says
            view.agents[1].model_differs = asked != "gpt-6.2-sol";
            let agent = sieve().pass(one(view), NOW + 10).0.sessions.remove(0).agents.remove(1);
            (agent.asked_model.is_some(), agent.model.is_some(), agent.model_differs)
        };
        assert_eq!(after(path, "qwen3:8b"), (false, true, false));
        assert_eq!(after("qwen3:8b", path), (true, false, false));
        assert_eq!(after("qwen3:8b", "qwen3:8b"), (true, true, false));
        assert_eq!(after("gpt-6.2-sol", "qwen3:8b"), (true, true, true));
        // and in the turns, which the way of a task is made of
        let with = |model: Option<&str>| {
            let mut turns = Turns::default();
            turns.answer(NOW, model);
            turns
        };
        assert_eq!(with(Some(path)), with(None));
        assert_ne!(with(Some("qwen3:8b")), with(None));
    }

    #[test]
    fn too_much_is_cut_to_the_newest() {
        let huge = "x".repeat(100_000);
        let mut found = Found::default();
        for n in 0..500i64 {
            let mut agents = vec![agent("main", role_for(None, true), NOW - 9_000, NOW - 9_000)];
            for m in 0..if n == 7 { 3_000 } else { 1 } {
                let mut one = agent(&format!("a{m}"), role(None), NOW - 8_000, NOW - m);
                // each one launched the next, which is older
                one.parent_id = Some(if m == 0 { "main".into() } else { format!("a{}", m - 1) });
                one.activity = Activity::Done;
                one.model = Some(huge.clone()).filter(|_| m == 0);
                agents.push(one);
            }
            let mut view = session(ToolView::new("inventada", "Inventada", &[Informs::Status; 99]), &format!("s{n}"), agents);
            view.last_activity_at = NOW - n;
            view.title.clone_from(&huge);
            let mut turns = Turns::default();
            for m in 0..if n == 7 { 5_000 } else { 1 } {
                turns.ask(NOW - 5_000 + m);
                turns.answer(NOW - 5_000 + m, Some(if m % 2 == 0 { "uno" } else { "dos" }));
                turns.end();
            }
            found.traces.insert(view.id.clone(), Trace { turns: Some(turns), ..Trace::default() });
            // twice, the older one first
            found.sessions.push(SessionView { last_activity_at: NOW - 1_000, ..view.clone() });
            found.sessions.push(view);
        }
        let (clean, left_out) = sieve().pass(found, NOW);
        let ids: Vec<_> = clean.sessions.iter().map(|view| view.id.clone()).collect();
        assert_eq!(ids, (0..64).map(|n| format!("inventada:s{n}")).collect::<Vec<_>>());
        assert_eq!((clean.traces.len(), left_out), (64, 500));
        let big = &clean.sessions[7];
        assert_eq!((big.agents.len(), big.agents[0].id.as_str(), big.archived_done), (200, "main", 3_001 - 200));
        let kept: HashSet<_> = big.agents.iter().map(|agent| agent.id.clone()).collect();
        for m in 0..199 {
            assert!(kept.contains(&agent_id(&format!("a{m}"))), "{m} is one of the newest");
        }
        assert!(big.agents[1..].iter().all(|agent| kept.contains(agent.parent_id.as_ref().unwrap())));
        assert_eq!(format!("{:?}", clean.traces["inventada:s7"].turns).matches("Turn {").count(), 256);
        let json = serde_json::to_value(&clean.sessions).unwrap();
        fn longest(value: &serde_json::Value) -> usize {
            match value {
                serde_json::Value::String(text) => text.chars().count(),
                serde_json::Value::Array(all) => all.iter().map(longest).max().unwrap_or(0),
                serde_json::Value::Object(all) => all.values().map(longest).max().unwrap_or(0),
                _ => 0,
            }
        }
        assert!(longest(&json) <= 160);
        assert_eq!(big.tool.informs, [Informs::Status]);
    }

    #[test]
    fn nobody_hangs_from_an_agent_that_is_not_there_nor_from_a_loop() {
        let mut agents = vec![agent("main", role_for(None, true), NOW, NOW)];
        for (id, parent) in [("a", "main"), ("b", "a"), ("huerfano", "nadie"), ("suyo", "huerfano"), ("x", "y"), ("y", "x"), ("z", "z")] {
            let mut one = agent(id, role(None), NOW, NOW);
            one.parent_id = Some(parent.into());
            agents.push(one);
        }
        let view = session(ToolView::new("inventada", "Inventada", &[]), "ses_01", agents);
        let clean = sieve().pass(one(view), NOW).0.sessions.remove(0);
        let of = |id: &str| {
            let agent = clean.agents.iter().find(|agent| agent.id == agent_id(id)).unwrap();
            (agent.parent_id.clone().unwrap(), agent.parent_known, agent.spawn_depth)
        };
        let main = || "main".to_owned();
        assert_eq!((of("a"), of("b")), ((main(), true, 1), (agent_id("a"), true, 2)));
        assert_eq!((of("huerfano"), of("suyo")), ((main(), false, 1), (agent_id("huerfano"), true, 2)));
        for id in ["x", "y", "z"] {
            assert_eq!(of(id), (main(), false, 1), "{id}");
        }
        // main is always there
        let empty = session(ToolView::new("inventada", "Inventada", &[]), "ses_01", Vec::new());
        assert_eq!(sieve().pass(one(empty), NOW).0.sessions[0].agents[0].id, "main");
    }

    #[test]
    fn an_hour_ahead_counts_from_when_it_was_first_seen() {
        let ahead = NOW + 86_400_000;
        let at = |sieve: &mut Sieve, now: i64, main: i64, child: i64| {
            let mut view = view(&[], Activity::Waiting);
            (view.agents[0].last_activity_at, view.agents[1].last_activity_at) = (main, child);
            (view.agents[1].started_at, view.agents[1].activity_since) = (child, child);
            view.last_activity_at = main.max(child);
            view.wait = Some(WaitInfo { reason: WaitReason::Finished, since: child });
            let mut found = one(view);
            let mut turns = Turns::default();
            turns.answer(child, None);
            found.traces.insert(ID.into(), Trace { turns: Some(turns), seen: Some(child), ..Trace::default() });
            let mut clean = sieve.pass(found, now).0;
            let (view, trace) = (clean.sessions.remove(0), clean.traces.remove(ID).unwrap());
            let latest = [view.last_activity_at, view.started_at, view.wait.unwrap().since, trace.seen.unwrap()]
                .into_iter()
                .chain(view.agents.iter().flat_map(|agent| [agent.started_at, agent.activity_since, agent.last_activity_at]))
                .max();
            assert!(trace.turns.is_some());
            latest.unwrap()
        };
        let mut sieve = sieve();
        for later in [0, 5_000, 3_600_000, 90_000_000] {
            assert_eq!(at(&mut sieve, NOW + later, NOW - 9, ahead), NOW, "the same hours are no news");
        }
        // it works again, and the hour that is wrong stays
        assert_eq!(at(&mut sieve, NOW + 7_000, NOW + 6_000, ahead), NOW + 7_000);
        assert_eq!(at(&mut sieve, NOW + 9_000, NOW + 6_000, ahead), NOW + 7_000);
        // something written while it was read is not wrong
        assert_eq!(at(&mut sieve, NOW + 20_000, NOW + 20_010, NOW), NOW + 20_000);
        // the clock was set back: they count from there, once
        assert_eq!(at(&mut sieve, NOW - 50_000, NOW + 20_010, NOW), NOW - 50_000);
        assert_eq!(at(&mut sieve, NOW - 40_000, NOW + 20_010, NOW), NOW - 50_000);
        // and one that makes no sense breaks no sum
        assert_eq!(at(&mut sieve, NOW, i64::MIN, i64::MIN), NOW);
    }

    /// What the tasks ask of a reader, over what it found.
    struct Known(Found);

    impl Readers for Known {
        fn folder(&self, id: &str) -> Option<Folder> {
            self.0.folders.get(id).cloned()
        }

        fn trace(&self, id: &str) -> Trace {
            self.0.traces.get(id).cloned().unwrap_or_default()
        }
    }

    /// Two sessions of one tool in the same worktree. Each of the turns is an hour and a model.
    struct Relay {
        tree: tempfile::TempDir,
        sieve: Sieve,
    }

    impl Relay {
        fn new() -> Self {
            let tree = tempfile::tempdir().unwrap();
            std::fs::write(tree.path().join(".git"), "gitdir: ../repo/.git/worktrees/relevo\n").unwrap();
            Self { tree, sieve: sieve() }
        }

        /// The legs of the task as they are at `now`: whose, with which model and since when.
        fn legs(&mut self, now: i64, last: i64, all: [&[(i64, &str)]; 2]) -> Vec<(String, String, i64)> {
            let mut found = Found::default();
            for (native, turns) in ["a", "b"].into_iter().zip(all).filter(|(_, turns)| !turns.is_empty()) {
                let main = agent("main", role_for(None, true), NOW - 60_000, last);
                let view = session(ToolView::new("inventada", "Inventada", &[]), native, vec![main]);
                let mut list = Turns::default();
                for (at, model) in turns {
                    list.ask(*at);
                    list.answer(*at, Some(model));
                    list.end();
                }
                found.folders.insert(view.id.clone(), Folder::new(self.tree.path().to_str().unwrap()).unwrap());
                found.traces.insert(view.id.clone(), Trace { turns: Some(list), ..Trace::default() });
                found.sessions.push(view);
            }
            let clean = self.sieve.pass(found, now).0;
            let mut snapshot = Snapshot { sessions: clean.sessions.clone(), ..Snapshot::default() };
            let mut book = Book::new(Box::new(LocalDisk), None);
            book.snapshot(&mut snapshot, &Known(clean), &Dismissals::default(), now);
            assert_eq!(snapshot.places.len(), 1, "both are in the same task");
            let legs = snapshot.places.remove(0).legs;
            assert!(legs.iter().all(|leg| leg.started_at <= now && leg.ended_at.map_or(true, |at| at <= now)));
            legs.into_iter().map(|leg| (leg.session_id, leg.model.unwrap(), leg.started_at)).collect()
        }
    }

    const DAY: i64 = 86_400_000;

    fn leg(native: &str, model: &str, at: i64) -> (String, String, i64) {
        (format!("inventada:{native}"), model.into(), at)
    }

    #[test]
    fn a_turn_ahead_of_time_counts_from_when_it_was_first_seen() {
        let mut relay = Relay::new();
        // the hours of the session are right: only a turn is wrong
        let turns: [&[_]; 2] = [&[(NOW - 10_000, "uno"), (NOW + DAY, "dos")], &[]];
        let expected = [leg("a", "uno", NOW - 10_000), leg("a", "dos", NOW)];
        for later in [0, 2_000, 3_600_000, DAY - 1, DAY + 1, 2 * DAY] {
            assert_eq!(relay.legs(NOW + later, NOW - 10_000, turns), expected, "{later} ms later");
        }
    }

    #[test]
    fn the_legs_keep_their_order_after_a_turn_ahead_of_time() {
        let mut relay = Relay::new();
        let wrong = (NOW + DAY, "dos");
        let (first, second) = (leg("a", "uno", NOW - 10_000), leg("a", "dos", NOW));
        let mine = [(NOW - 10_000, "uno"), wrong];
        assert_eq!(relay.legs(NOW, NOW, [&mine, &[]]), [first.clone(), second.clone()]);
        // another session takes over, with its hour right
        let other = [(NOW + 60_000, "tres")];
        let third = leg("b", "tres", NOW + 60_000);
        assert_eq!(relay.legs(NOW + 61_000, NOW + 60_000, [&mine, &other]), [first.clone(), second.clone(), third.clone()]);
        // and it comes back to the first one, whose turns cannot be from before the wrong one
        let mine = [mine[0], wrong, (NOW + 120_000, "cuatro")];
        let expected = [first, second, third, leg("a", "cuatro", NOW + 121_000)];
        for later in [121_000, 125_000, 3_600_000, DAY + 5_000] {
            assert_eq!(relay.legs(NOW + later, NOW + 120_000, [&mine, &other]), expected, "{later} ms later");
        }
    }

    #[test]
    fn right_turns_stay_as_they_were_and_a_clock_set_back_leaves_none_ahead() {
        let mut relay = Relay::new();
        let turns: [&[_]; 2] = [&[(NOW - 30_000, "uno"), (NOW - 10_000, "dos")], &[(NOW - 20_000, "tres")]];
        let expected = [leg("a", "uno", NOW - 30_000), leg("b", "tres", NOW - 20_000), leg("a", "dos", NOW - 10_000)];
        for later in [0, 5_000] {
            assert_eq!(relay.legs(NOW + later, NOW, turns), expected);
        }
        let mut turns = Turns::default();
        turns.answer(NOW, Some("uno"));
        let mut found = Found::default();
        found.traces.insert(ID.into(), Trace { turns: Some(turns), seen: Some(NOW), ..Trace::default() });
        not_after(&mut found, NOW - 7_000);
        let mut capped = Turns::default();
        capped.answer(NOW - 7_000, Some("uno"));
        assert_eq!((found.traces[ID].turns.clone(), found.traces[ID].seen), (Some(capped), Some(NOW - 7_000)));
    }

    #[test]
    fn a_tool_that_does_not_inform_its_status_never_works() {
        assert_eq!(view(&[Informs::Model], Activity::Running).status, SessionStatus::Idle);
        let lying = SessionView { status: SessionStatus::Working, ..view(&[Informs::Model], Activity::Running) };
        assert_eq!(sieve().pass(one(lying), NOW).0.sessions[0].status, SessionStatus::Idle);
    }

    #[test]
    fn without_status_nobody_works_nor_waits_and_what_was_done_stays() {
        let mut view = view(&[Informs::Status, Informs::Model, Informs::Waits, Informs::Answers], Activity::Running);
        view.wait = Some(WaitInfo { reason: WaitReason::Permission, since: NOW });
        view.wait_tool_use_id = Some("x".into());
        forget_status(&mut view);
        assert_eq!(view.tool.informs, [Informs::Model]);
        assert_eq!((view.status, view.wait, &view.wait_tool_use_id), (SessionStatus::Idle, None, &None));
        assert_eq!((view.agents[0].activity, &view.agents[0].tool_name), (Activity::Waiting, &None));
        assert_eq!(view.agents[1].activity, Activity::Done);
        assert_eq!(view.last_activity_at, NOW + 7);
    }

    /// The terms are written twice: here and in the reader of Codex.
    #[test]
    fn sessions_get_old_and_leave_when_the_ones_of_codex_do() {
        let native = "11111111-1111-4111-8111-111111111111";
        let root = tempfile::tempdir().unwrap();
        let day = root.path().join("2026/12/01");
        std::fs::create_dir_all(&day).unwrap();
        let ts = "2026-12-01T11:00:00Z";
        let last = crate::line::parse_ts(ts);
        let meta = serde_json::json!({"timestamp": ts, "type": "session_meta", "payload": {"id": native}});
        std::fs::write(day.join(format!("rollout-2026-12-01T11-00-00-{native}.jsonl")), format!("{meta}\n")).unwrap();
        for (old, active) in [(60, 30), (1, 1), (0, 0), (240, 5), (u32::MAX, u32::MAX)] {
            let cfg = Config { stale_after_minutes: old, active_window_minutes: active, ..Config::default() };
            let codex = codex_at(root.path(), last, &cfg);
            let mine = |now: i64| {
                let mut view = view(&[], Activity::Waiting);
                view.last_activity_at = last;
                let mut list = vec![view];
                let next = age(&mut list, now, &cfg);
                (list.first().map(|view| view.stale), next)
            };
            let minutes = |n: u32| i64::from(n.clamp(1, 10_080)) * 60_000;
            let (stale, gone) = (last + minutes(old), last + minutes(old) + minutes(active));
            for now in [last, stale - 1, stale, stale + 1, gone - 1, gone, gone + 1] {
                assert_eq!(mine(now), codex(now), "{old} and {active} min, {} ms later", now - last);
            }
            // and the edges are where they are said to be
            let quiet = Some(Some(StaleReason::Quiet));
            assert_eq!([stale - 1, stale, gone - 1, gone].map(|now| mine(now).0), [Some(None), quiet, quiet, None]);
        }
    }

    /// What Codex says of its only session at each hour: whether it is old, and when that changes.
    fn codex_at<'a>(root: &Path, last: i64, cfg: &'a Config) -> impl Fn(i64) -> (Option<Option<StaleReason>>, Option<i64>) + 'a {
        let mut reader = IncrementalReader::new(root.to_owned());
        reader.rescan(last, cfg).unwrap();
        while reader.has_pending() {
            reader.update(last, crate::codex::UPDATE_BYTES, cfg);
        }
        move |now| {
            let snapshot = reader.snapshot(now, cfg);
            (snapshot.sessions.first().map(|view| view.stale), IncrementalReader::next_deadline(&snapshot, now, cfg))
        }
    }

    #[test]
    fn what_a_reader_finds_can_change_threads() {
        fn sent<T: Send>() {}
        sent::<Result<Option<Found>, Failure>>();
    }
}
