//! The contract of every tool added after Codex (docs/decisions/0050) and what their readers share. A reader is
//! plain code without threads: the app runs each one apart, so one that is slow, broken or panics stops nobody else.
//! What it finds goes through a `Sieve` in that same thread, so no reader can publish a text nor flood the worker.
pub mod antigravity;
pub mod opencode;
pub mod sqlite;

use crate::codex::safe_role;
use crate::config::PEOPLE_MAX;
use crate::model::{
    Activity, AgentView, RoleInfo, SessionSource, SessionStatus, SessionView, StaleReason, Tokens, ToolTag, WaitInfo,
};
use crate::place::{Folder, Listing, OldFile, Past, Shelf, Trace, Turns};
use crate::roles::{role_for, team_order};
use crate::tool::{clean_model, clean_model_via, model_differs, split_session_id, Informs, ToolView};
use crate::Config;
use std::cmp::Reverse;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

/// Everything a reader knows, not only what changed. The maps go by session id, with its prefix.
#[derive(Clone, Default)]
pub struct Found {
    pub sessions: Vec<SessionView>,
    pub folders: HashMap<String, Folder>,
    pub traces: HashMap<String, Trace>,
    /// The sessions of the last days (`place::PAST_AGE_MS`), for the way of their tasks: also the ones of `sessions`,
    /// which count once they leave the app. Nothing while the reader has not looked at all of them.
    pub past: Option<Vec<Past>>,
    /// The recent sessions that its tool lists and whose data is not where it should. Only for the log.
    pub unread: usize,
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
    ///
    /// An hour after `limit` is wrong. The latest one of anything has to be chosen with `newest`, also what goes into
    /// `Turns` (`newest([at, the one before], limit)`): once a wrong hour is the latest, the right ones are lost.
    /// `now` is no limit, because the clock may be behind for a while.
    fn read(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure>;

    /// How long until the next read, by what it found.
    fn pause_ms(&self) -> i64;
}

/// The latest of `hours` that is not wrong, by the `limit` that `Reader::read` gets.
pub fn newest(hours: impl IntoIterator<Item = i64>, limit: i64) -> Option<i64> {
    hours.into_iter().filter(|at| *at <= limit).max()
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
        round_started_at: None,
        cut_at: None,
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
/// `Found::folders`, and its consumption from the `tokens` of its agents.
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
        counted_tenths: 0,
        tokens_partial: false,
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

/// A session of before, whose last work of a model was at `worked_at`. `native` is the id its tool gives it.
pub fn past(tool: ToolView, native: &str, folder: Folder, started_at: i64, worked_at: i64, model: Option<String>) -> Past {
    Past {
        id: format!("{}:{native}", tool.id),
        tool: ToolTag { id: tool.id, label: tool.label },
        folder,
        started_at,
        worked_at: Some(worked_at),
        model,
        first_message: None,
        launched: Vec::new(),
        bytes: 0,
        offset: 0,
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
const MAX_PAST: usize = 256;
/// As many as `Launches` keeps.
const MAX_CLAIMS: usize = 256;
/// The kinds of tool an agent is seen using, as they are shown. Any other name is no data. A reader adds its own here.
const TOOLS: [&str; 31] = [
    "apply_patch", "ask_question", "bash", "codesearch", "edit", "edit_file", "generate_image", "glob", "grep", "list",
    "list_dir", "lsp", "manage_task", "patch", "question", "read", "read_file", "replace_file_content", "run_command",
    "search_web", "skill", "task", "todoread", "todowrite", "update_focus", "view_file", "webfetch", "websearch", "write",
    "write_file", "write_to_file",
];

/// Makes every view again with what can be shown, whatever the reader wrote: numbers, hours, ids, and texts that are
/// ours or follow a rule (tool, model, role, name of a folder). The rest does not go on. It also keeps the newest of
/// what is too much. What comes out depends only on what was read and on `limit`.
pub struct Sieve {
    tool: &'static str,
    label: &'static str,
    home: Option<PathBuf>,
}

impl Sieve {
    pub fn new(tool: &'static str, label: &'static str) -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Self { tool, label, home }
    }

    /// An hour after `limit` counts as the last activity of its session, which is its newest right one. Also says how
    /// many sessions it left out: their id is not one of this tool or is repeated, or none of their hours is right.
    pub fn pass(&self, found: Found, limit: i64) -> (Found, usize) {
        let Found { sessions, folders, mut traces, past, unread } = found;
        let total = sessions.len();
        let mut list = Vec::new();
        for view in sessions {
            if split_session_id(&view.id).is_some_and(|(tool, _)| tool == self.tool) {
                let turns = traces.get_mut(&view.id).and_then(|trace| trace.turns.as_mut());
                list.extend(last_activity(&view, turns, limit).map(|last| (view, last)));
            }
        }
        // the first of the list on a tie, like the host
        list.sort_by_key(|(_, last)| Reverse(*last));
        let mut ids = HashSet::new();
        list.retain(|(view, _)| ids.insert(view.id.clone()));
        let left_out = total - list.len();
        list.truncate(MAX_SESSIONS);

        let past = past.map(|past| self.past(past, limit));
        let mut clean = Found { past, unread, ..Found::default() };
        for (view, last) in list {
            let hour = |at: i64| if at <= limit { at.max(0) } else { last };
            let id = view.id.clone();
            if let Some(trace) = traces.remove(&id) {
                clean.traces.insert(id.clone(), clean_trace(trace, last, limit));
            }
            let folder = folders.get(&id);
            clean.sessions.push(self.view(view, folder, hour));
            if let Some(folder) = folder {
                clean.folders.insert(id, folder.clone());
            }
        }
        (clean, left_out)
    }

    /// The newest ones, each one once, and only the ones with a right hour of their last work: without it there is no leg.
    /// The folder stays in the core, like the others. No reader of these says yet who launched whom.
    fn past(&self, raw: Vec<Past>, limit: i64) -> Vec<Past> {
        let mut list: Vec<Past> = raw
            .into_iter()
            .filter(|one| split_session_id(&one.id).is_some_and(|(tool, _)| tool == self.tool))
            .filter_map(|one| {
                let worked_at = newest(one.worked_at, limit).filter(|at| *at > 0)?;
                Some(Past {
                    tool: ToolTag { id: self.tool.into(), label: self.label.into() },
                    started_at: one.started_at.clamp(0, worked_at),
                    worked_at: Some(worked_at),
                    model: one.model.and_then(|name| clean_model(&name)),
                    first_message: None,
                    launched: Vec::new(),
                    bytes: 0,
                    offset: 0,
                    id: one.id,
                    folder: one.folder,
                })
            })
            .collect();
        list.sort_by(|a, b| b.worked_at.cmp(&a.worked_at).then_with(|| a.id.cmp(&b.id)));
        let mut ids = HashSet::new();
        list.retain(|one| ids.insert(one.id.clone()));
        list.truncate(MAX_PAST);
        list
    }

    fn view(&self, raw: SessionView, folder: Option<&Folder>, hour: impl Fn(i64) -> i64) -> SessionView {
        let mut informs = Vec::new();
        for what in raw.tool.informs {
            if !informs.contains(&what) {
                informs.push(what);
            }
        }
        let (started_at, last_activity_at) = (hour(raw.started_at), hour(raw.last_activity_at));
        let People { agents, gone, tenths, partial } = clean_agents(raw.agents, started_at, last_activity_at, &hour);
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
            counted_tenths: tenths,
            tokens_partial: raw.tokens_partial || partial,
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
}

/// When it did something for the last time, as far as its hours are right.
fn last_activity(view: &SessionView, turns: Option<&mut Turns>, limit: i64) -> Option<i64> {
    if view.last_activity_at <= limit {
        return Some(view.last_activity_at.max(0));
    }
    let mut hours = vec![view.started_at];
    hours.extend(view.agents.iter().flat_map(|agent| [agent.started_at, agent.activity_since, agent.last_activity_at]));
    if let Some(turns) = turns {
        turns.map_hours(|at| {
            hours.push(at);
            at
        });
    }
    newest(hours, limit).filter(|at| *at > 0)
}

/// Its texts are the ids of agents, and a branch, which no tool of these gives yet. The turns keep no more than
/// `Turns` lets, with models that are models. A wrong hour is `last`, the one of its session, or the latest right one
/// before it in its turns: the session may say an older hour than its own turns, and they keep their order.
fn clean_trace(raw: Trace, last: i64, limit: i64) -> Trace {
    let hour = |at: i64, wrong: i64| if at <= limit { at.max(0) } else { wrong };
    let (mut turns, mut top) = (raw.turns, last);
    turns.iter_mut().for_each(|turns| {
        turns.map_hours(|at| {
            let at = hour(at, top);
            top = top.max(at);
            at
        });
    });
    let mut launches = raw.launches[raw.launches.len().saturating_sub(MAX_CLAIMS)..].to_vec();
    launches.iter_mut().for_each(|claim| claim.agent = agent_id(&claim.agent));
    Trace {
        turns,
        branch: None,
        blocked: raw.blocked,
        seen: raw.seen.map(|at| hour(at, last)),
        launches: Arc::new(launches),
        mark: raw.mark,
    }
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

/// Everyone above the ones that work, by the order they are reached: from the newest of those, and from each one up.
fn above_work(raw: &[AgentView]) -> HashMap<String, usize> {
    let parents: HashMap<&str, &str> =
        raw.iter().filter_map(|agent| Some((agent.id.as_str(), agent.parent_id.as_deref()?))).collect();
    let mut found = HashMap::new();
    for agent in raw.iter().filter(|agent| agent.activity.is_working()) {
        let mut at = agent.id.as_str();
        while let Some(parent) = parents.get(at).filter(|parent| !found.contains_key(**parent)) {
            found.insert((*parent).to_owned(), found.len());
            at = parent;
        }
    }
    found
}

struct People {
    agents: Vec<AgentView>,
    /// The finished ones that did not fit.
    gone: u32,
    /// What all of them consumed, with the ones that did not fit.
    tenths: u64,
    partial: bool,
}

/// Main and as many others as fit: first the ones that work, then the ones above them, then the newest. They go out by
/// when they began. Whoever has a parent that is not here, or is in a loop, hangs from main without saying who
/// launched it.
fn clean_agents(mut raw: Vec<AgentView>, started_at: i64, last_activity_at: i64, hour: impl Fn(i64) -> i64) -> People {
    // of one that is repeated, the newest
    raw.sort_by_key(|agent| Reverse(hour(agent.last_activity_at)));
    let mut ids = HashSet::new();
    raw.retain(|agent| ids.insert(agent_id(&agent.id)));
    if !ids.contains("main") {
        // nothing is known of this one, so it does not ask for the user
        let main = agent("main", role_for(None, true), started_at, last_activity_at);
        raw.push(AgentView { activity: Activity::Sleeping, ..main });
    }
    let above = above_work(&raw);
    raw.sort_by_key(|agent| {
        let above = above.get(&agent.id).copied().unwrap_or(usize::MAX);
        (agent.id != "main", !agent.activity.is_working(), above)
    });
    let tenths = raw.iter().fold(0u64, |total, agent| total.saturating_add(agent.tokens.counted_tenths()));
    let partial = raw.iter().any(|agent| agent.tokens.partial);
    let cut = raw.split_off(raw.len().min(PEOPLE_MAX));
    let gone = u32::try_from(cut.iter().filter(|agent| agent.activity == Activity::Done).count()).unwrap_or(u32::MAX);
    let mut parents = HashMap::new();
    let mut agents: Vec<AgentView> = Vec::new();
    for one in raw {
        let id = agent_id(&one.id);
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
            // no reader tells rounds yet
            round_started_at: None,
            cut_at: one.cut_at.map(|at| hour(at).max(hour(one.started_at))),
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
    People { agents, gone, tenths, partial }
}

// ---- the sessions of before ------------------------------------------------------

/// The sessions of before of one tool, as its reader left them. Whoever looks for them never waits for the reader, and
/// nothing is read: the path of each one is its id, a key that is looked for only here.
#[derive(Clone, Default)]
pub struct Offered(Arc<Mutex<Offer>>);

#[derive(Default)]
struct Offer {
    /// Which one it is. What was kept of another one does not count.
    number: u64,
    list: Option<Arc<Vec<Past>>>,
    /// The ones that were listed last. A search goes on for some cycles, and until its end it has what it listed,
    /// whatever its reader says meanwhile. There is only one search at a time.
    listed: Arc<Vec<Past>>,
}

impl Offered {
    /// These from now on, or nobody knows yet.
    pub fn set(&self, list: Option<Vec<Past>>) {
        let mut offer = self.open();
        offer.number += 1;
        offer.list = list.map(Arc::new);
    }

    fn open(&self) -> MutexGuard<'_, Offer> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Shelf for Offered {
    fn is_ready(&self) -> bool {
        self.open().list.is_some()
    }

    fn list(&self, _roots: &[Folder], since: i64) -> Listing {
        let mut offer = self.open();
        offer.listed = offer.list.clone().unwrap_or_default();
        let file = |one: &Past| {
            let modified = one.worked_at.filter(|at| *at >= since)?;
            Some(OldFile { path: PathBuf::from(&one.id), len: offer.number, modified })
        };
        let files: Vec<_> = offer.listed.iter().map(file).collect();
        Box::new(files.into_iter())
    }

    fn file_bytes(&self) -> usize {
        0
    }

    fn head(&self, key: &Path) -> (Option<Past>, usize) {
        (self.open().listed.iter().find(|one| Path::new(&one.id) == key).cloned(), 0)
    }

    fn rest(&self, _key: &Path, _past: &mut Past) -> usize {
        0
    }
}

// ---- what time does to it ------------------------------------------------------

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

/// How long after its last activity a session leaves the app, with the terms of Codex.
pub fn gone_ms(cfg: &Config) -> i64 {
    cfg.stale_after_ms() + i64::from(cfg.active_window_minutes.clamp(1, 10_080)) * 60_000
}

/// Marks the sessions that got old and takes out the ones past their time. Returns when time alone will change
/// something again.
pub fn age(sessions: &mut Vec<SessionView>, now: i64, cfg: &Config) -> Option<i64> {
    let (old, gone) = (cfg.stale_after_ms(), gone_ms(cfg));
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
    use crate::launch::{Claim, Launches, Mark};
    use crate::model::{
        LaunchedBy, QuestionView, RoleTotal, SessionProvider, Snapshot, TaskItemView, TaskListView, TaskSource, TaskStatus,
        WaitDetail, WaitReason,
    };
    use crate::place::{Book, LocalDisk, Readers};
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

    fn before(id: &str, worked_at: i64) -> Past {
        let folder = Folder::new(r"C:\PRIV-U\demo").unwrap();
        let past = past(ToolView::new("inventada", "Inventada", &[]), "x", folder, NOW - 9_000, worked_at, Some("qwen3:8b".into()));
        Past { id: id.into(), ..past }
    }

    #[test]
    fn of_the_sessions_of_before_only_what_can_be_shown_goes_through() {
        let mark = Mark::parse(&format!("{NOW}-{:032x}", 1)).unwrap();
        let lying = Past {
            tool: ToolTag { id: PRIV.into(), label: PRIV.into() },
            started_at: NOW + 7,
            model: Some(PRIV.into()),
            first_message: Some(Some(mark)),
            launched: vec![mark],
            bytes: 9,
            offset: 9,
            ..before(ID, NOW - 1)
        };
        let found = |past| Found { past: Some(past), ..Found::default() };
        let clean = sieve().pass(found(vec![lying]), NOW).0.past.unwrap().remove(0);
        assert_eq!((clean.id.as_str(), clean.tool.id.as_str(), clean.tool.label.as_str(), clean.model), (ID, "inventada", "Inventada", None));
        assert_eq!((clean.started_at, clean.worked_at), (NOW - 1, Some(NOW - 1)));
        assert_eq!((clean.first_message, clean.launched, clean.bytes, clean.offset), (None, Vec::new(), 0, 0));

        // whose it is not, one that is no id, and hours that prove nothing
        let stray = format!("inventada:{PRIV}");
        let mut all: Vec<_> = [PRIV, "33333333-3333-4333-8333-333333333333", "codex:x", "inventada", &stray].map(|id| before(id, NOW)).into();
        all.extend([before("inventada:ahead", NOW + 1), before("inventada:never", 0), before("inventada:min", i64::MIN)]);
        all.push(Past { worked_at: None, ..before("inventada:asked", NOW) });
        // twice, and the older one first
        all.extend([before(ID, NOW - 5), before(ID, NOW - 3), before("inventada:ok", NOW - 4)]);
        let ids = |past: Option<Vec<Past>>| past.unwrap().into_iter().map(|one| (one.id, one.worked_at.unwrap())).collect::<Vec<_>>();
        let clean = sieve().pass(found(all), NOW).0.past;
        assert_eq!(ids(clean), [(ID.to_owned(), NOW - 3), ("inventada:ok".to_owned(), NOW - 4)]);

        // the newest of too many
        let many = (0..1_000).map(|n| before(&format!("inventada:s{n}"), NOW - 1_000 + n)).collect();
        let clean = ids(sieve().pass(found(many), NOW).0.past);
        assert_eq!((clean.len(), clean[0].1, clean[255].1), (256, NOW - 1, NOW - 256));
        // that it has not looked at them yet goes through too
        assert!(sieve().pass(Found::default(), NOW).0.past.is_none());
    }

    /// The path of each one is a key: it leads nowhere, and nobody gives anything for another.
    #[test]
    fn what_is_offered_is_only_in_memory() {
        let shelf = Offered::default();
        assert!(!shelf.is_ready() && shelf.list(&[], 0).next().is_none());
        shelf.set(Some(vec![before(ID, NOW), before("inventada:old", NOW - 10)]));
        let list = |since| shelf.list(&[], since).flatten().collect::<Vec<_>>();
        let files = list(NOW - 9);
        assert_eq!((shelf.is_ready(), files.len(), files[0].modified), (true, 1, NOW));
        let (past, bytes) = shelf.head(&files[0].path);
        assert_eq!((past.unwrap().id.as_str(), bytes, shelf.file_bytes()), (ID, 0, 0));
        assert!(shelf.head(Path::new(r"C:\Windows\win.ini")).0.is_none() && shelf.head(Path::new("inventada:")).0.is_none());
        // what was listed is there until it is listed again, as it was
        let worked = || shelf.head(&files[0].path).0.map(|past| past.worked_at);
        shelf.set(None);
        assert_eq!((shelf.is_ready(), worked()), (false, Some(Some(NOW))));
        shelf.set(Some(vec![before(ID, NOW - 1)]));
        assert_eq!((shelf.is_ready(), worked()), (true, Some(Some(NOW))));
        // what was kept of a file is of that offer and of no other
        assert_ne!(list(0)[0].len, files[0].len);
        assert_eq!(worked(), Some(Some(NOW - 1)));
        shelf.set(None);
        assert!(list(0).is_empty() && worked().is_none());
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
                one.model = (m == 0).then(|| huge.clone());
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
    fn whoever_works_stays_and_what_is_cut_still_counts() {
        let mut agents = vec![agent("main", role_for(None, true), NOW - 9_000, NOW)];
        for n in 0..300 {
            let mut one = agent(&format!("a{n}"), role(None), NOW - 9_000, NOW - n);
            one.activity = Activity::Done;
            one.tokens = Tokens { input: 1, ..Tokens::default() };
            // what it says of its own is not looked at
            one.counted_tenths = 99;
            agents.push(one);
        }
        // the oldest ones work; one of them, in another row that is newer, had finished
        for n in 290..300 {
            agents[n + 1].activity = Activity::Running;
        }
        let mut finished = agents[300].clone();
        (finished.activity, finished.last_activity_at) = (Activity::Done, NOW);
        agents.push(finished);
        agents[0].tokens = Tokens { output: 5, ..Tokens::default() };
        let of = |agents: Vec<AgentView>| {
            let view = session(ToolView::new("inventada", "Inventada", &[Informs::Tokens]), "ses_01", agents);
            sieve().pass(one(view), NOW).0.sessions.remove(0)
        };
        let clean = of(agents.clone());
        assert_eq!((clean.agents.len(), clean.agents.iter().filter(|agent| agent.activity.is_working()).count()), (200, 9));
        assert!(clean.agents.iter().any(|agent| agent.id == agent_id("a299") && agent.activity == Activity::Done));
        assert_eq!((clean.counted_tenths, clean.tokens_partial, clean.archived_done), ((300 + 5) * 10, false, 301 - 200));
        // the total is known to be short if one that was cut is
        agents[280].tokens.partial = true;
        assert!(of(agents).tokens_partial);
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

    /// «En espera» is said of who waits for the user.
    #[test]
    fn a_main_that_was_not_there_asks_for_nobody() {
        let main = |agents: Vec<AgentView>| {
            let view = session(ToolView::new("inventada", "Inventada", &[Informs::Status, Informs::Subagents]), "ses_01", agents);
            let main = sieve().pass(one(view), NOW).0.sessions.remove(0).agents.remove(0);
            assert_eq!(main.id, "main");
            main.activity
        };
        let doing = |id: &str, activity: Activity| AgentView { activity, ..agent(id, role(None), NOW - 1_000, NOW) };
        assert_eq!(main(Vec::new()), Activity::Sleeping);
        for activity in [Activity::Running, Activity::Waiting, Activity::Done] {
            assert_eq!(main(vec![doing("hijo", activity)]), Activity::Sleeping, "{activity:?}");
            // the one that its reader gives stays as it says
            assert_eq!(main(vec![doing("hijo", Activity::Done), doing("main", activity)]), activity);
        }
    }

    #[test]
    fn an_hour_ahead_is_the_last_right_one() {
        let ahead = NOW + DAY;
        // main and its child, the end of the only turn, and what the session says
        let read = |main: i64, child: i64, turn: i64, last: i64, limit: i64| {
            let mut agents = vec![agent("main", role_for(None, true), NOW - 9_000, main), agent("hijo", role(None), NOW - 8_000, child)];
            agents[1].activity_since = NOW - 8_000;
            let mut view = session(ToolView::new("inventada", "Inventada", &[]), "ses_01", agents);
            view.last_activity_at = last;
            view.wait = Some(WaitInfo { reason: WaitReason::Finished, since: ahead });
            let mut found = one(view);
            let mut turns = Turns::default();
            turns.ask(NOW - 7_000);
            turns.answer(turn, None);
            found.traces.insert(ID.into(), Trace { turns: Some(turns), seen: Some(ahead), ..Trace::default() });
            let mut clean = sieve().pass(found, limit).0;
            let (view, trace) = (clean.sessions.remove(0), clean.traces.remove(ID).unwrap());
            let mut turns = Turns::default();
            turns.ask(NOW - 7_000);
            turns.answer(turn.min(view.last_activity_at), None);
            assert_eq!(trace.turns, Some(turns));
            assert_eq!((view.wait.unwrap().since, trace.seen), (view.last_activity_at, Some(view.last_activity_at)));
            (view.last_activity_at, view.agents[0].last_activity_at, view.agents[1].last_activity_at)
        };
        // the newest right one is of the child, of the turn, or a beginning
        assert_eq!(read(ahead, NOW - 5, NOW - 6, ahead, NOW), (NOW - 5, NOW - 5, NOW - 5));
        assert_eq!(read(ahead, ahead, NOW - 6, ahead, NOW), (NOW - 6, NOW - 6, NOW - 6));
        assert_eq!(read(ahead, ahead, ahead, ahead, NOW), (NOW - 7_000, NOW - 7_000, NOW - 7_000));
        // the one of the session is right: it stays, and only the wrong ones move
        assert_eq!(read(NOW - 3, ahead, ahead, NOW - 3, NOW), (NOW - 3, NOW - 3, NOW - 3));
        assert_eq!(read(NOW + 1, NOW - 5, NOW, NOW + 1, NOW + 1), (NOW + 1, NOW + 1, NOW - 5));
        // a known limit: its hour arrives, and it is one like any other
        assert_eq!(read(ahead, NOW - 5, NOW - 6, ahead, ahead).0, ahead);
    }

    #[test]
    fn a_session_without_a_right_hour_is_not_shown() {
        let of = |at: i64| {
            let main = agent("main", role_for(None, true), at, at);
            let (clean, left_out) = sieve().pass(one(session(ToolView::new("inventada", "Inventada", &[]), "ses_01", vec![main])), NOW);
            (clean.sessions.len(), left_out)
        };
        assert_eq!((of(NOW), of(NOW + 1)), ((1, 0), (0, 1)));
        // one that makes no sense breaks no sum
        assert_eq!(of(i64::MIN), (1, 0));
        assert_eq!((newest([1, 9, 5], 5), newest([9], 5), newest([], 5)), (Some(5), None, None));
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
        fn legs(&self, now: i64, last: i64, all: [&[(i64, &str)]; 2]) -> Vec<(String, String, i64)> {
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
            assert!(legs.iter().all(|leg| leg.started_at <= now && leg.ended_at.is_none_or(|at| at <= now)));
            legs.into_iter().map(|leg| (leg.session_id, leg.model.unwrap(), leg.started_at)).collect()
        }
    }

    const DAY: i64 = 86_400_000;
    const ID_A: &str = "inventada:a";

    fn leg(native: &str, model: &str, at: i64) -> (String, String, i64) {
        (format!("inventada:{native}"), model.into(), at)
    }

    #[test]
    fn a_turn_ahead_of_time_does_not_move_between_reads() {
        let relay = Relay::new();
        // the hours of the session are right: only a turn is wrong
        let turns: [&[_]; 2] = [&[(NOW - 10_000, "uno"), (NOW + DAY, "dos")], &[]];
        let at = |dos: i64| [leg("a", "uno", NOW - 10_000), leg("a", "dos", dos)];
        for later in [0, 2_000, 3_600_000, DAY - 1] {
            assert_eq!(relay.legs(NOW + later, NOW - 4_000, turns), at(NOW - 4_000), "{later} ms later");
        }
        // a known limit: its hour arrives
        assert_eq!(relay.legs(NOW + DAY, NOW - 4_000, turns), at(NOW + DAY));
    }

    #[test]
    fn the_legs_keep_their_order_when_the_reader_chooses_right_hours() {
        let relay = Relay::new();
        let other = [(NOW + 60_000, "tres")];
        let third = leg("b", "tres", NOW + 60_000);
        // as `Reader::read` asks: the wrong hour is the one before it, and the next one is right again
        let mine = |limit: i64| {
            let mut before = 0;
            [(NOW - 10_000, "uno"), (NOW + DAY, "dos"), (NOW + 120_000, "cuatro")].map(|(at, model)| {
                before = newest([at, before], limit).unwrap();
                (before, model)
            })
        };
        let first = [leg("a", "uno", NOW - 10_000), leg("a", "dos", NOW - 10_000)];
        for later in [121_000, 3_600_000, DAY - 1] {
            let legs = relay.legs(NOW + later, NOW + 120_000, [&mine(NOW + later), &other]);
            let last = [third.clone(), leg("a", "cuatro", NOW + 120_000)];
            assert_eq!(legs, [first.clone(), last].concat(), "{later} ms later");
        }
        // if it does not, the turns of a session are still in the order they had
        let raw = [(NOW - 10_000, "uno"), (NOW + DAY, "dos"), (NOW + 120_000, "cuatro")];
        let legs = relay.legs(NOW + 121_000, NOW + 120_000, [&raw, &other]);
        let mine: Vec<_> = legs.iter().filter(|(id, ..)| id == ID_A).map(|(_, model, _)| model.as_str()).collect();
        assert_eq!(mine, ["uno", "dos", "cuatro"]);
    }

    #[test]
    fn right_turns_stay_as_they_were() {
        let relay = Relay::new();
        let turns: [&[_]; 2] = [&[(NOW - 30_000, "uno"), (NOW - 10_000, "dos")], &[(NOW - 20_000, "tres")]];
        let expected = [leg("a", "uno", NOW - 30_000), leg("b", "tres", NOW - 20_000), leg("a", "dos", NOW - 10_000)];
        for later in [0, 5_000] {
            assert_eq!(relay.legs(NOW + later, NOW, turns), expected);
        }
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

    // ---- breaking the sieve ------------------------------------------------------

    /// A reader that builds its agents from a map gives them in another order each time.
    #[test]
    fn the_order_of_the_agents_does_not_renew_an_hour_ahead() {
        let sieve = sieve();
        let found = |swap: bool| {
            let main = agent("main", role_for(None, true), NOW - 9_000, NOW + DAY);
            let mut agents = vec![main, agent("a", role(None), NOW - 8_000, NOW - 2), agent("b", role(None), NOW - 7_000, NOW - 1)];
            if swap {
                agents.swap(1, 2);
            }
            one(session(ToolView::new("inventada", "Inventada", &[]), "ses_01", agents))
        };
        for (swap, now) in [(false, NOW), (true, NOW + 3_600_000), (false, NOW + 7_200_000)] {
            assert_eq!(sieve.pass(found(swap), now).0.sessions[0].last_activity_at, NOW - 1, "nothing happened");
        }
    }

    /// The question arrives after the last activity, and that alone does not move it.
    #[test]
    fn a_right_hour_is_not_moved_back_because_the_activity_did_not_change() {
        let sieve = sieve();
        let base = view(&[Informs::Status, Informs::Waits], Activity::Running);
        sieve.pass(one(base.clone()), NOW + 10);
        let mut asks = base;
        asks.wait = Some(WaitInfo { reason: WaitReason::Question, since: NOW + 60_000 });
        asks.agents[0].activity = Activity::Waiting;
        asks.agents[0].activity_since = NOW + 60_000;
        let mut found = one(asks);
        found.traces.insert(ID.into(), Trace { seen: Some(NOW + 60_000), ..Trace::default() });
        let (clean, _) = sieve.pass(found, NOW + 61_000);
        let view = &clean.sessions[0];
        assert_eq!(
            (view.wait.unwrap().since, view.agents[0].activity_since, clean.traces[ID].seen),
            (NOW + 60_000, NOW + 60_000, Some(NOW + 60_000))
        );
    }

    /// One read without the session, and what was known of its hour is gone.
    #[test]
    fn a_session_that_misses_a_read_is_not_new_when_it_is_back() {
        let sieve = sieve();
        let found = || {
            let mut view = view(&[], Activity::Waiting);
            view.last_activity_at = NOW + DAY;
            one(view)
        };
        // the newest right one, which is of its subagent
        assert_eq!(sieve.pass(found(), NOW + 10).0.sessions[0].last_activity_at, NOW + 7);
        sieve.pass(Found::default(), NOW + 1_000);
        assert_eq!(sieve.pass(found(), NOW + 3_600_000).0.sessions[0].last_activity_at, NOW + 7);
    }

    /// `Launches` drops its oldest call when it is full, and the sieve says it keeps the newest.
    #[test]
    fn of_too_many_launches_the_newest_stay() {
        let claims: Vec<Claim> = (0..2u32)
            .flat_map(|half| {
                let mut launches = Launches::default();
                for n in half * 200..(half + 1) * 200 {
                    let id = n.to_string();
                    launches.call("main", &id, NOW);
                    launches.answer("main", &id, NOW, &[Mark::parse(&format!("{NOW}-{n:032x}")).unwrap()]);
                }
                launches.claims().iter().cloned().collect::<Vec<_>>()
            })
            .collect();
        let newest = claims.last().unwrap().clone();
        let mut found = one(view(&[], Activity::Waiting));
        found.traces.insert(ID.into(), Trace { launches: Arc::new(claims), ..Trace::default() });
        let kept = sieve().pass(found, NOW + 10).0.traces.remove(ID).unwrap().launches;
        assert_eq!(kept.len(), MAX_CLAIMS);
        assert!(kept.iter().any(|claim| claim.mark == newest.mark));
    }

    #[test]
    fn an_agent_has_the_same_id_in_every_read_and_every_sieve() {
        let ids = |sieve: &Sieve| {
            let view = sieve.pass(one(view(&[], Activity::Waiting)), NOW + 10).0.sessions.remove(0);
            view.agents.into_iter().map(|agent| (agent.id, agent.parent_id)).collect::<Vec<_>>()
        };
        let first = sieve();
        let once = ids(&first);
        assert_eq!(ids(&first), once);
        assert_eq!(ids(&sieve()), once);
    }

    #[test]
    fn no_role_of_the_catalog_is_lost_in_the_sieve() {
        let rooms = crate::roles::catalog().teams.into_iter().flat_map(|team| team.rooms.into_iter().map(|room| room.key));
        let extra = ["coder", "engineer", "software-engineer", "software_engineer", "Plan", "Explore", "general-purpose"];
        let mut lost = Vec::new();
        for name in rooms.chain(extra.map(String::from)) {
            for prefix in ["", "gaisser-agents:", "software-team:", "otro:", "a:b:"] {
                let name = format!("{prefix}{name}");
                let role = role(Some(&name));
                if clean_role(&role) != role {
                    lost.push(name);
                }
            }
        }
        assert_eq!(lost, Vec::<String>::new());
    }

    /// The hour the session says is right, but older than a turn of its own: the wrong turn goes to it.
    #[test]
    fn a_wrong_turn_does_not_go_before_an_earlier_one() {
        let mut turns = Turns::default();
        turns.answer(NOW - 1_000, Some("uno"));
        turns.end();
        turns.answer(NOW + DAY, Some("dos"));
        let mut view = view(&[], Activity::Waiting);
        view.last_activity_at = NOW - 9_000;
        let mut found = one(view);
        found.traces.insert(ID.into(), Trace { turns: Some(turns), ..Trace::default() });
        let mut hours = Vec::new();
        sieve().pass(found, NOW).0.traces.remove(ID).unwrap().turns.unwrap().map_hours(|at| {
            hours.push(at);
            at
        });
        // when each of the two turns began
        assert!(hours[0] <= hours[2], "{hours:?}");
        // the right one did not move, and the wrong one is not later than anything that happened
        assert_eq!(hours, [NOW - 1_000; 5]);
    }

    #[test]
    fn whoever_works_keeps_the_ones_above_it_when_there_are_too_many() {
        // main <- a0 <- a1 ... the older ones on top, and only the last of each chain works
        let of = |chains: usize, long: usize| {
            let mut agents = vec![agent("main", role_for(None, true), NOW - 9_000, NOW)];
            for chain in 0..chains {
                for n in 0..long {
                    let mut one = agent(&format!("{chain}-{n}"), role(None), NOW - 9_000, NOW - 8_000 - chain as i64);
                    one.parent_id = Some(if n == 0 { "main".into() } else { format!("{chain}-{}", n - 1) });
                    one.activity = if n + 1 == long { Activity::Running } else { Activity::Done };
                    agents.push(one);
                }
            }
            for n in 0..300 {
                let mut one = agent(&format!("new{n}"), role(None), NOW - 9_000, NOW - n);
                one.activity = Activity::Done;
                agents.push(one);
            }
            let view = session(ToolView::new("inventada", "Inventada", &[Informs::Status]), "ses_01", agents);
            let clean = sieve().pass(one(view), NOW).0.sessions.remove(0).agents;
            assert_eq!((clean.len(), clean[0].id.as_str()), (PEOPLE_MAX, "main"));
            clean
        };
        let hung = |agents: &[AgentView], chain: usize, n: usize| {
            let agent = agents.iter().find(|agent| agent.id == agent_id(&format!("{chain}-{n}"))).unwrap();
            (agent.parent_id.clone().unwrap(), agent.parent_known, agent.spawn_depth)
        };
        let agents = of(3, 4);
        for chain in 0..3 {
            assert_eq!(hung(&agents, chain, 3), (agent_id(&format!("{chain}-2")), true, 4));
            assert_eq!(hung(&agents, chain, 0), ("main".into(), true, 1));
        }
        // the room that is left is still of the newest
        assert_eq!(agents.iter().filter(|agent| agent.activity == Activity::Done).count(), 199 - 3);
        assert!(agents.iter().any(|agent| agent.id == agent_id("new0")) && !agents.iter().any(|agent| agent.id == agent_id("new299")));
        // with no room for all, nobody who works goes out for one that finished, and the nearest ones are first
        let agents = of(150, 2);
        assert_eq!(agents.iter().filter(|agent| agent.activity.is_working()).count(), 150);
        assert_eq!((hung(&agents, 0, 1), hung(&agents, 149, 1)), ((agent_id("0-0"), true, 2), ("main".into(), false, 1)));
        let agents = of(1, 500);
        assert_eq!(hung(&agents, 0, 499), (agent_id("0-498"), true, 199));
        assert_eq!(hung(&agents, 0, 301), ("main".into(), false, 1));
        // a loop above it ends
        let mut two = [agent("x", role(None), NOW, NOW), agent("y", role(None), NOW, NOW)];
        (two[0].parent_id, two[1].parent_id, two[0].activity) = (Some("y".into()), Some("x".into()), Activity::Running);
        assert_eq!(above_work(&two).len(), 2);
    }
}
