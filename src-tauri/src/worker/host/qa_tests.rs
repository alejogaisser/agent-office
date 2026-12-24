//! QA of stage 3: sequences of several steps through the Host that the table «Estado × suceso» does not cover. The source
//! is a list that the test fills and the clock is a number, so what happens between two publications can be told.
use super::{packets, Host, Source};
use office_core::readers::{agent, role, session, Found, Sieve};
use office_core::roles::role_for;
use office_core::{
    Activity, AgentView, Config, Delta, DismissResult, Dismissals, HandoffKind, Informs, SessionView, ToolView,
};
use std::cell::RefCell;
use std::rc::Rc;

const NOW: i64 = 1_796_122_800_000;
const MIN: i64 = 60_000;
const ALL: &[Informs] = &[Informs::Status, Informs::Subagents, Informs::Tokens];

type News = Rc<RefCell<Option<Vec<SessionView>>>>;

struct Fake(News);

impl Source for Fake {
    fn tool(&self) -> &'static str {
        "inventada"
    }

    fn deadline(&self) -> i64 {
        if self.0.borrow().is_some() {
            0
        } else {
            i64::MAX
        }
    }

    fn advance(&mut self, _now: i64, _cfg: &Config) -> Option<Vec<SessionView>> {
        self.0.borrow_mut().take()
    }
}

struct Bench {
    news: News,
    host: Host<Fake>,
    dismissals: Dismissals,
}

impl Bench {
    fn new() -> Self {
        let news = News::default();
        Self { host: Host::new(Fake(news.clone()), NOW), news, dismissals: Dismissals::default() }
    }

    fn read(&mut self, now: i64, sessions: Vec<SessionView>) -> Option<Delta> {
        *self.news.borrow_mut() = Some(sessions);
        self.host.advance(now, &Config::default(), &mut self.dismissals)
    }

    /// Nothing new was read: only what was held back may go out.
    fn tick(&mut self, now: i64) -> Option<Delta> {
        self.host.advance(now, &Config::default(), &mut self.dismissals)
    }
}

fn view(native: &str, informs: &[Informs], agents: Vec<AgentView>) -> SessionView {
    session(ToolView::new("inventada", "Inventada", informs), native, agents)
}

fn one(agents: Vec<AgentView>) -> Vec<SessionView> {
    vec![view("s", ALL, agents)]
}

fn boss(at: i64) -> AgentView {
    AgentView { activity: Activity::Running, ..agent("main", role_for(None, true), NOW - 10 * MIN, at) }
}

fn child(id: &str, parent: &str, started: i64, activity: Activity, since: i64) -> AgentView {
    AgentView { parent_id: Some(parent.into()), activity, ..agent(id, role(Some("explore")), started, since) }
}

fn said(delta: &Delta) -> Vec<(HandoffKind, String, String)> {
    delta.handoffs.iter().map(|one| (one.kind, one.from_agent_id.clone(), one.to_agent_id.clone())).collect()
}

fn spawn(from: &str, to: &str) -> (HandoffKind, String, String) {
    (HandoffKind::Spawn, from.into(), to.into())
}

fn back(from: &str, to: &str) -> (HandoffKind, String, String) {
    (HandoffKind::Return, from.into(), to.into())
}

// ---- between two publications ----------------------------------------------------------

#[test]
fn born_and_finished_while_a_delta_was_held_sends_one_spawn_and_no_return() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    let at = NOW + 10;
    assert!(bench.read(at, one(vec![boss(at), child("a", "main", at, Activity::Running, at)])).is_none(), "held");
    assert!(bench.read(at + 10, one(vec![boss(at), child("a", "main", at, Activity::Done, at + 10)])).is_none(), "held");
    let delta = bench.tick(NOW + 100).unwrap();
    assert_eq!(said(&delta), [spawn("main", "a")]);
    assert!(bench.tick(NOW + 300).is_none());
}

#[test]
fn born_and_gone_while_a_delta_was_held_sends_nothing() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    bench.read(NOW + 10, one(vec![boss(NOW), child("a", "main", NOW, Activity::Running, NOW)]));
    assert!(bench.read(NOW + 20, one(vec![boss(NOW)])).is_none());
    assert!(bench.tick(NOW + 100).map_or(true, |delta| delta.handoffs.is_empty()));
}

// ---- it appears, goes and comes back ---------------------------------------------------

/// The parent is not there yet when the child is first read; the reader says nobody knows who launched it.
#[test]
fn a_child_without_parent_gets_no_spawn_later_but_does_return_to_the_parent_that_arrived() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    let orphan = AgentView { parent_known: false, ..child("c", "main", NOW, Activity::Running, NOW) };
    let delta = bench.read(NOW + 1_000, one(vec![boss(NOW), orphan])).unwrap();
    assert!(delta.handoffs.is_empty());
    let parent = child("p", "main", NOW, Activity::Running, NOW);
    let known = |activity, since| child("c", "p", NOW, activity, since);
    let delta = bench.read(NOW + 2_000, one(vec![boss(NOW), parent.clone(), known(Activity::Running, NOW)])).unwrap();
    assert_eq!(said(&delta), [spawn("main", "p")]);
    let delta = bench.read(NOW + 3_000, one(vec![boss(NOW), parent, known(Activity::Done, NOW + 3_000)])).unwrap();
    assert_eq!(said(&delta), [back("c", "p")]);
}

#[test]
fn a_grandchild_listed_before_its_parent_still_leaves_from_it() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    let agents = vec![child("g", "p", NOW, Activity::Running, NOW), boss(NOW), child("p", "main", NOW, Activity::Running, NOW)];
    let delta = bench.read(NOW + 1_000, one(agents)).unwrap();
    assert_eq!(said(&delta), [spawn("p", "g"), spawn("main", "p")]);
}

/// As the table says («El agente no estaba, empezó hace 60 s o menos: Ave»): a second bird for the same agent. It is
/// written down so that a change is seen.
#[test]
fn one_that_leaves_the_list_and_comes_back_within_a_minute_is_launched_again() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    let a = |activity, since| child("a", "main", NOW + 500, activity, since);
    let first = bench.read(NOW + 1_000, one(vec![boss(NOW), a(Activity::Running, NOW)])).unwrap();
    assert_eq!(said(&first), [spawn("main", "a")]);
    bench.read(NOW + 2_000, one(vec![boss(NOW)]));
    let again = bench.read(NOW + 3_000, one(vec![boss(NOW), a(Activity::Done, NOW + 3_000)])).unwrap();
    assert_eq!(said(&again), [spawn("main", "a")], "and its return is never drawn");
}

#[test]
fn finished_taken_up_again_and_finished_returns_twice_and_is_launched_once() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    let mut all = Vec::new();
    let steps = [Activity::Running, Activity::Done, Activity::Running, Activity::Done, Activity::Sleeping, Activity::Done];
    for (n, activity) in steps.into_iter().enumerate() {
        let at = NOW + 1_000 * (n as i64 + 1);
        let delta = bench.read(at, one(vec![boss(NOW), child("a", "main", NOW + 1_000, activity, at)])).unwrap();
        all.extend(said(&delta));
    }
    // the last one is Sleeping and then Done: the rule draws it too
    assert_eq!(all, [spawn("main", "a"), back("a", "main"), back("a", "main"), back("a", "main")]);
}

#[test]
fn a_session_that_leaves_and_comes_back_is_history() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    bench.read(NOW + 1_000, Vec::new());
    let delta = bench.read(NOW + 2_000, one(vec![boss(NOW), child("a", "main", NOW + 1_500, Activity::Running, NOW)])).unwrap();
    assert!(delta.handoffs.is_empty());
}

// ---- «Dar por terminada» ---------------------------------------------------------------

#[test]
fn dismissing_with_a_newborn_still_held_sends_no_packet_of_what_leaves() {
    let mut bench = Bench::new();
    let idle = || AgentView { activity: Activity::Sleeping, ..boss(NOW) };
    bench.read(NOW, one(vec![idle()]));
    // born with nothing written yet: it is not at work, so the session can be dismissed
    assert!(bench.read(NOW + 10, one(vec![idle(), child("a", "main", NOW, Activity::Sleeping, NOW)])).is_none());
    let (answer, delta) = bench.host.dismiss("inventada:s", NOW + 20, &mut bench.dismissals);
    let delta = delta.unwrap();
    assert_eq!((answer, delta.handoffs.len(), delta.agents_upserted.len()), (DismissResult::Dismissed, 0, 0));
    // it comes back with more: all of it is history
    let at = NOW + 5_000;
    let delta = bench.read(at, one(vec![boss(at), child("a", "main", NOW, Activity::Running, at)])).unwrap();
    assert_eq!((delta.agents_upserted.len(), delta.handoffs.len()), (2, 0));
}

#[test]
fn a_newborn_at_work_keeps_its_session_from_being_dismissed() {
    let mut bench = Bench::new();
    bench.read(NOW, one(vec![boss(NOW)]));
    bench.read(NOW + 10, one(vec![boss(NOW), child("a", "main", NOW, Activity::Running, NOW)]));
    let (answer, delta) = bench.host.dismiss("inventada:s", NOW + 20, &mut bench.dismissals);
    assert_eq!((answer, delta), (DismissResult::Busy, None));
    assert_eq!(said(&bench.tick(NOW + 100).unwrap()), [spawn("main", "a")], "and nothing was lost");
}

// ---- the 60 s and the hours that are wrong ---------------------------------------------

#[test]
fn sixty_seconds_on_both_sides_and_extreme_hours() {
    let at = NOW;
    let cases = [
        (at - MIN, true), (at - MIN - 1, false), (at + MIN, true), (at + MIN + 1, false), (0, false), (i64::MAX, false), (i64::MIN, false),
    ];
    for (hour, news) in cases {
        let before = one(vec![boss(NOW)]);
        let after = one(vec![boss(NOW), child("a", "main", hour, Activity::Running, hour)]);
        assert_eq!(packets(&before, &after, at).len(), usize::from(news), "spawn at {hour}");
        let after_done = one(vec![boss(NOW), child("a", "main", NOW, Activity::Done, hour)]);
        assert_eq!(packets(&after, &after_done, at).len(), usize::from(news), "return at {hour}");
    }
}

/// As in the app: the reader, then its `Sieve`, then the host.
fn sieved(agents: Vec<AgentView>, now: i64) -> Vec<SessionView> {
    let found = Found { sessions: one(agents), ..Found::default() };
    Sieve::new("inventada", "Inventada").pass(found, now + MIN).0.sessions
}

/// The `Sieve` turns an hour far ahead into the last activity of the session. The agent did appear between two reads, so
/// it is launched, at that hour and never at one that has not come.
#[test]
fn an_agent_whose_start_is_far_ahead_is_launched_at_the_last_right_hour() {
    let mut bench = Bench::new();
    bench.read(NOW, sieved(vec![boss(NOW)], NOW));
    let odd = child("a", "main", NOW + 60 * MIN, Activity::Sleeping, NOW - 30 * MIN);
    let delta = bench.read(NOW + 1_000, sieved(vec![boss(NOW), odd], NOW + 1_000)).unwrap();
    let hours: Vec<_> = delta.handoffs.iter().map(|one| (one.kind, one.from_agent_id.as_str(), one.at_ms)).collect();
    assert_eq!(hours, [(HandoffKind::Spawn, "main", NOW)]);
}

/// The same for the hour when it finished.
#[test]
fn an_end_far_ahead_returns_at_the_last_right_hour() {
    let mut bench = Bench::new();
    let a = |activity, since| child("a", "main", NOW - 30 * MIN, activity, since);
    bench.read(NOW, sieved(vec![boss(NOW), a(Activity::Running, NOW)], NOW));
    let agents = vec![boss(NOW), a(Activity::Done, NOW + 60 * MIN)];
    let delta = bench.read(NOW + 1_000, sieved(agents, NOW + 1_000)).unwrap();
    let hours: Vec<_> = delta.handoffs.iter().map(|one| (one.kind, one.to_agent_id.as_str(), one.at_ms)).collect();
    assert_eq!(hours, [(HandoffKind::Return, "main", NOW)]);
}

// ---- many, and odd ids -----------------------------------------------------------------

#[test]
fn hundreds_born_at_once_with_odd_and_repeated_ids_have_both_ends_on_screen() {
    let mut bench = Bench::new();
    bench.read(NOW, sieved(vec![boss(NOW)], NOW));
    let odd = |n: usize| format!("{n} ../\\\"<x>\u{1F600}{}", "z".repeat(300));
    let mut agents = vec![boss(NOW)];
    agents.extend((0..300).map(|n| child(&odd(n), "main", NOW, Activity::Running, NOW)));
    agents.push(child(&odd(299), "main", NOW, Activity::Running, NOW));
    let delta = bench.read(NOW + 1_000, sieved(agents, NOW + 1_000)).unwrap();
    let here: Vec<&str> = bench.host.sessions[0].agents.iter().map(|one| one.id.as_str()).collect();
    assert_eq!(delta.handoffs.len(), here.len() - 1);
    let mut to: Vec<&str> = delta.handoffs.iter().map(|one| one.to_agent_id.as_str()).collect();
    to.sort_unstable();
    to.dedup();
    assert_eq!(to.len(), delta.handoffs.len(), "one each");
    assert!(delta.handoffs.iter().all(|one| one.from_agent_id == "main" && here.contains(&one.to_agent_id.as_str())));
}

#[test]
fn two_sessions_with_the_same_agent_ids_do_not_cross() {
    let mut bench = Bench::new();
    let both = |a: Vec<AgentView>, b: Vec<AgentView>| vec![view("a", ALL, a), view("b", ALL, b)];
    let x = |activity, since| child("x", "main", NOW - 5 * MIN, activity, since);
    bench.read(NOW, both(vec![boss(NOW), x(Activity::Running, NOW)], vec![boss(NOW)]));
    let at = NOW + 1_000;
    let delta = bench.read(at, both(vec![boss(NOW), x(Activity::Done, at)], vec![boss(NOW), x(Activity::Running, NOW)])).unwrap();
    assert_eq!(delta.handoffs.len(), 1, "the one of «b» began long ago");
    assert_eq!((delta.handoffs[0].session_id.as_str(), delta.handoffs[0].kind), ("inventada:a", HandoffKind::Return));
}

// ---- what it informs changes -----------------------------------------------------------

#[test]
fn a_capability_that_arrives_does_not_launch_what_was_already_old() {
    let mut bench = Bench::new();
    bench.read(NOW, vec![view("s", &[Informs::Tokens], vec![boss(NOW)])]);
    let agents = vec![
        boss(NOW),
        child("viejo", "main", NOW - 2 * MIN, Activity::Running, NOW),
        child("nuevo", "main", NOW, Activity::Running, NOW),
    ];
    let delta = bench.read(NOW + 1_000, one(agents.clone())).unwrap();
    assert_eq!(said(&delta), [spawn("main", "nuevo")]);
    let delta = bench.read(NOW + 2_000, vec![view("s", &[Informs::Status], agents)]).unwrap();
    assert!(delta.handoffs.is_empty());
}
