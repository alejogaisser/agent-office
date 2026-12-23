//! The contract of every tool added after Codex (docs/decisions/0050) and what their readers share. A reader is
//! plain code without threads: the app runs each one apart, so one that is slow, broken or panics stops nobody else.
use crate::codex::project::project_leaf;
use crate::codex::safe_role;
use crate::model::{
    Activity, AgentView, RoleInfo, SessionSource, SessionStatus, SessionView, StaleReason, Tokens,
};
use crate::place::{Folder, Trace};
use crate::roles::{role_for, team_order};
use crate::tool::{Informs, ToolView};
use crate::Config;
use std::collections::HashMap;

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

    /// Nothing when it did not change since the last time. The first read, and the one after any `Failure`, always
    /// give something. Time changes the result too: it is worked out again without reading. Any outside text leaves
    /// already checked, agent ids included.
    fn read(&mut self, now: i64, cfg: &Config) -> Result<Option<Found>, Failure>;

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

/// The session of `agents`, main first. `native` is the id its tool gives it and `cwd` the folder where it runs, of
/// which only the name goes on. The totals by role stay empty.
pub fn session(tool: ToolView, native: &str, cwd: Option<&str>, agents: Vec<AgentView>) -> SessionView {
    let working = tool.informs.contains(&Informs::Status) && agents.iter().any(|agent| agent.activity.is_working());
    let mut active_teams: Vec<_> = agents.iter().filter_map(|agent| agent.role.team.clone()).collect();
    active_teams.sort_by_key(|team| team_order(team));
    active_teams.dedup();
    if active_teams.is_empty() {
        active_teams.push("general".into());
    }
    SessionView {
        id: format!("{}:{native}", tool.id),
        title: tool.label.clone(),
        display_name: None,
        project: cwd.and_then(project_leaf).unwrap_or_else(|| tool.label.clone()),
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
        active_teams,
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
    use crate::model::{WaitInfo, WaitReason};

    const NOW: i64 = 1_796_122_800_000;

    fn view(informs: &[Informs], activity: Activity) -> SessionView {
        let mut main = agent("main", role_for(None, true), NOW - 5_000, NOW);
        main.activity = activity;
        main.tool_name = Some("bash".into());
        let mut child = agent("hijo", role(Some("explore")), NOW - 9_000, NOW + 7);
        child.activity = Activity::Done;
        session(ToolView::new("inventada", "Inventada", informs), "ses_01", Some(r"C:\PRIV-U\demo"), vec![main, child])
    }

    #[test]
    fn a_session_keeps_the_name_of_its_folder_and_no_path() {
        let view = view(&[Informs::Status], Activity::Running);
        assert_eq!((view.id.as_str(), view.title.as_str(), view.project.as_str()), ("inventada:ses_01", "Inventada", "demo"));
        assert_eq!((view.started_at, view.last_activity_at, view.status), (NOW - 9_000, NOW + 7, SessionStatus::Working));
        assert_eq!(view.agents[1].parent_id.as_deref(), Some("main"));
        assert!(!serde_json::to_string(&view).unwrap().contains("PRIV-U"));
        let nameless = session(ToolView::new("inventada", "Inventada", &[]), "x", None, Vec::new());
        assert_eq!((nameless.project.as_str(), nameless.active_teams.as_slice()), ("Inventada", ["general".to_owned()].as_slice()));
    }

    #[test]
    fn a_tool_that_does_not_inform_its_status_never_works() {
        assert_eq!(view(&[Informs::Model], Activity::Running).status, SessionStatus::Idle);
    }

    #[test]
    fn a_role_that_is_no_plain_name_is_nobody_in_particular() {
        let unnamed = role(None);
        assert_eq!(role(Some(r"C:\PRIV-U\rol")), unnamed);
        assert_ne!(role(Some("explore")), unnamed);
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

    #[test]
    fn sessions_get_old_and_leave_with_the_terms_of_codex() {
        let cfg = Config { stale_after_minutes: 60, active_window_minutes: 30, ..Config::default() };
        let (old, gone) = (NOW + 7 + 60 * 60_000, NOW + 7 + 90 * 60_000);
        let after = |now: i64| {
            let mut list = vec![view(&[], Activity::Waiting)];
            let next = age(&mut list, now, &cfg);
            (list.first().map(|view| view.stale), next)
        };
        assert_eq!(after(old - 1), (Some(None), Some(old)));
        assert_eq!(after(old), (Some(Some(StaleReason::Quiet)), Some(gone)));
        assert_eq!(after(gone - 1), (Some(Some(StaleReason::Quiet)), Some(gone)));
        assert_eq!(after(gone), (None, None));
    }

    #[test]
    fn what_a_reader_finds_can_change_threads() {
        fn sent<T: Send>() {}
        sent::<Result<Option<Found>, Failure>>();
    }
}
