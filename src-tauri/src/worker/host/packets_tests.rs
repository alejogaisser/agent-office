//! The table «Estado × suceso» of docs/plan/etapa-3-ia-en-islas.md, and its edges. Each state comes from a reader and goes
//! through its thread, its `Sieve` and its host, as in the app; losing the state is also what `Apart` does with a reader
//! that fails. The clock is a number that the test moves.
use super::super::apart::Apart;
use super::super::{Hint, WorkerMsg};
use super::Host;
use office_core::readers::{agent, role, session, Failure, Found, Reader};
use office_core::roles::role_for;
use office_core::{
    Activity, AgentView, Config, Delta, DismissResult, Dismissals, Handoff, HandoffKind, Informs, SessionStatus, SessionView,
    ToolView,
};
use std::collections::VecDeque;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const NOW: i64 = 1_796_122_800_000;
const MIN: i64 = 60_000;
/// Only cuts a test that would never end.
const HANG: Duration = Duration::from_secs(60);
const ID: &str = "inventada:ses_01";
const ALL: &[Informs] = &[Informs::Status, Informs::Subagents, Informs::Tokens];

pub(super) type Read = Result<Option<Found>, Failure>;
type Reads = Arc<Mutex<VecDeque<Read>>>;
/// Its id and its name on screen.
type ToolName = (&'static str, &'static str);

struct Fake {
    tool: ToolName,
    reads: Reads,
}

impl Reader for Fake {
    fn tool(&self) -> &'static str {
        self.tool.0
    }

    fn label(&self) -> &'static str {
        self.tool.1
    }

    fn read(&mut self, _now: i64, _until: Instant, _limit: i64, _cfg: &Config) -> Read {
        self.reads.lock().unwrap().pop_front().unwrap_or(Ok(None))
    }

    fn pause_ms(&self) -> i64 {
        1_000
    }
}

pub(super) struct Bench {
    reads: Reads,
    host: Host<Apart>,
    inbox: Receiver<WorkerMsg>,
    dismissals: Dismissals,
}

impl Bench {
    fn new() -> Self {
        Self::of(("inventada", "Inventada"), NOW)
    }

    pub(super) fn of(tool: ToolName, now: i64) -> Self {
        let reads = Reads::default();
        let (wake, inbox) = channel();
        let mine = reads.clone();
        let source = Apart::start(move || Fake { tool, reads: mine.clone() }, Config::default(), wake);
        Self { reads, host: Host::new(source, now), inbox, dismissals: Dismissals::default() }
    }

    pub(super) fn advance(&mut self, now: i64) -> Option<Delta> {
        self.host.advance(now, &Config::default(), &mut self.dismissals)
    }

    /// One read, a second or more after the last one: it is asked for, and its answer is published.
    pub(super) fn read(&mut self, now: i64, read: Read) -> Delta {
        self.reads.lock().unwrap().push_back(read);
        assert!(self.advance(now).is_none(), "nothing was waiting");
        assert!(matches!(self.inbox.recv_timeout(HANG), Ok(WorkerMsg::Source { hint: Hint::Ready, .. })), "it was not asked for");
        self.advance(now).unwrap_or_default()
    }

    /// It fails for a minute since a second after `from`. The next read is 64 s after `from`.
    fn lose(&mut self, from: i64) {
        let first = from + 1_000;
        for after in [0, 1_000, 3_000, 7_000, 15_000, 31_000] {
            assert!(self.read(first + after, Err(Failure::Busy)).is_empty());
        }
        let lost = self.advance(first + MIN).expect("nobody knows what it does now");
        assert!(!lost.sessions_upserted[0].tool.informs.contains(&Informs::Status));
        assert!(lost.handoffs.is_empty());
    }

    /// The id on screen of the agent that began at this hour.
    fn id(&self, started: i64) -> String {
        self.host.sessions[0].agents.iter().find(|agent| agent.started_at == started).unwrap().id.clone()
    }
}

fn view(native: &str, informs: &[Informs], agents: Vec<AgentView>) -> SessionView {
    session(ToolView::new("inventada", "Inventada", informs), native, agents)
}

fn list(sessions: Vec<SessionView>) -> Read {
    Ok(Some(Found { sessions, ..Found::default() }))
}

fn found(informs: &[Informs], agents: Vec<AgentView>) -> Read {
    list(vec![view("ses_01", informs, agents)])
}

/// Main at work, whose last sign is of this hour.
fn boss(at: i64) -> AgentView {
    AgentView { activity: Activity::Running, ..agent("main", role_for(None, true), NOW - 10 * MIN, at) }
}

fn child(id: &str, parent: &str, started: i64, activity: Activity, since: i64) -> AgentView {
    AgentView { parent_id: Some(parent.into()), activity, ..agent(id, role(Some("explore")), started, since) }
}

/// What a delta says of its packets: which, from whom, to whom and when.
fn said(delta: &Delta) -> Vec<(HandoffKind, &str, &str, i64)> {
    delta.handoffs.iter().map(|one| (one.kind, one.from_agent_id.as_str(), one.to_agent_id.as_str(), one.at_ms)).collect()
}

// ---- the table -------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
enum Before {
    NotPublished,
    NotThere,
    Works,
    Sleeps,
    Finished,
    LostAtWork,
    LostFinished,
}

/// What is read then.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Then {
    Works,
    Finished,
    Cut,
    NoStatus,
}

#[test]
fn the_table_of_states_and_events() {
    use HandoffKind::{Return, Spawn};
    let events = [Then::Works, Then::Finished, Then::Cut, Then::NoStatus];
    let table = [
        (Before::NotPublished, [None, None, None, None]),
        (Before::NotThere, [Some(Spawn), Some(Spawn), Some(Spawn), None]),
        (Before::Works, [None, Some(Return), None, None]),
        (Before::Sleeps, [None, Some(Return), None, None]),
        (Before::Finished, [None, None, None, None]),
        (Before::LostAtWork, [None, Some(Return), None, None]),
        (Before::LostFinished, [None, None, None, None]),
    ];
    for (before, row) in table {
        for (then, packet) in events.into_iter().zip(row) {
            one_case(before, then, "main", packet);
            // whatever happens to one that nobody knows who launched
            one_case(before, then, "nadie", None);
        }
    }
}

fn one_case(before: Before, then: Then, parent: &str, packet: Option<HandoffKind>) {
    let case = format!("{before:?} and then {then:?}, launched by {parent}");
    let lost = matches!(before, Before::LostAtWork | Before::LostFinished);
    let at = if lost { NOW + 64_000 } else { NOW + 100_000 };
    let started = if before == Before::NotThere { at - 20_000 } else { NOW - 5 * MIN };
    let one = |activity: Activity, since: i64| child("hijo", parent, started, activity, since);
    let mut bench = Bench::new();
    if before != Before::NotPublished {
        let mut agents = vec![boss(NOW)];
        match before {
            Before::Works | Before::LostAtWork => agents.push(one(Activity::Running, NOW - 1_000)),
            Before::Sleeps => agents.push(one(Activity::Sleeping, NOW - 1_000)),
            Before::Finished | Before::LostFinished => agents.push(one(Activity::Done, NOW - 1_000)),
            Before::NotPublished | Before::NotThere => {}
        }
        let first = bench.read(NOW, found(ALL, agents));
        assert!(first.sessions_upserted.len() == 1 && first.handoffs.is_empty(), "{case}: what was there is history");
    }
    if lost {
        bench.lose(NOW);
    }
    let ended = at - 10_000;
    let (informs, activity) = match then {
        Then::Works => (ALL, Activity::Running),
        Then::Finished => (ALL, Activity::Done),
        Then::Cut => (ALL, Activity::Sleeping),
        Then::NoStatus => (&ALL[1..], Activity::Done),
    };
    let agents = |last: i64| vec![boss(last), one(activity, ended)];
    let delta = bench.read(at, found(informs, agents(at)));
    let (main, mine) = ("main".to_owned(), bench.id(started));
    let team = || Some("general".to_owned());
    let expected = packet.map(|kind| {
        let spawn = kind == HandoffKind::Spawn;
        let (from_agent_id, to_agent_id) = if spawn { (main, mine) } else { (mine, main) };
        Handoff {
            session_id: ID.into(),
            kind,
            from_agent_id,
            to_agent_id,
            from_team: if spawn { None } else { team() },
            to_team: if spawn { team() } else { None },
            relay_from_agent_id: None,
            at_ms: if spawn { started } else { ended },
        }
    });
    assert_eq!(delta.handoffs, Vec::from_iter(expected), "{case}");
    assert!(delta.spawned.is_empty() && delta.reports.is_empty() && delta.story.is_empty(), "{case}");
    // only once, though there is something else to say
    let again = bench.read(at + 2_000, found(informs, agents(at + 2_000)));
    assert!(!again.agents_upserted.is_empty() && again.handoffs.is_empty(), "{case}: again");
}

// ---- its edges -------------------------------------------------------------------------

/// AC4: 60 s and not one more, also after a clock that is a little behind.
#[test]
fn only_what_is_recent_is_news() {
    let at = NOW + 100_000;
    for (ago, news) in [(0, true), (MIN, true), (MIN + 1, false), (10 * MIN, false), (-1_000, true)] {
        let mut bench = Bench::new();
        let old = |activity: Activity, since: i64| child("viejo", "main", NOW - 5 * MIN, activity, since);
        bench.read(NOW, found(ALL, vec![boss(NOW), old(Activity::Running, NOW)]));
        let new = child("nuevo", "main", at - ago, Activity::Running, at - ago);
        let delta = bench.read(at, found(ALL, vec![boss(at), old(Activity::Done, at - ago), new]));
        let (old, new) = (bench.id(NOW - 5 * MIN), bench.id(at - ago));
        let expected = [
            (HandoffKind::Return, old.as_str(), "main", at - ago),
            (HandoffKind::Spawn, "main", new.as_str(), at - ago),
        ];
        assert_eq!(said(&delta), if news { &expected[..] } else { &[] }, "{ago} ms ago");
    }
}

/// AC4: the source fails and comes back with what happened meanwhile.
#[test]
fn what_happened_long_before_a_source_came_back_is_not_news() {
    let mut bench = Bench::new();
    let one = |id: &str, n: i64, activity: Activity, since: i64| child(id, "main", NOW - n * MIN, activity, since);
    let both = vec![boss(NOW), one("pronto", 5, Activity::Running, NOW), one("tarde", 4, Activity::Running, NOW)];
    bench.read(NOW, found(ALL, both));
    bench.lose(NOW);
    let at = NOW + 64_000;
    let agents = vec![
        boss(at),
        one("pronto", 5, Activity::Done, at - 61_000),
        one("tarde", 4, Activity::Done, at - 30_000),
        child("de entonces", "main", at - 61_000, Activity::Running, at),
    ];
    let delta = bench.read(at, found(ALL, agents));
    assert_eq!(delta.agents_upserted.len(), 4);
    assert_eq!(said(&delta), [(HandoffKind::Return, bench.id(NOW - 4 * MIN).as_str(), "main", at - 30_000)]);
}

/// The limits of what is read can take one out and bring it back.
#[test]
fn an_agent_that_comes_back_to_the_list_was_not_launched_again() {
    for activity in [Activity::Running, Activity::Done] {
        let mut bench = Bench::new();
        let one = || child("hijo", "main", NOW - 5 * MIN, activity, NOW);
        bench.read(NOW, found(ALL, vec![boss(NOW), one()]));
        assert_eq!(bench.read(NOW + 2_000, found(ALL, vec![boss(NOW)])).agents_removed.len(), 1);
        let back = bench.read(NOW + 4_000, found(ALL, vec![boss(NOW), one()]));
        assert!(back.agents_upserted.len() == 1 && back.handoffs.is_empty(), "{activity:?}");
    }
}

/// AC1 to AC3: each one leaves whoever launched it, and goes back there.
#[test]
fn two_at_once_and_one_of_theirs_go_from_and_to_who_launched_them() {
    let (a, b, c) = (NOW + 10_000, NOW + 11_000, NOW + 12_000);
    let at = NOW + 20_000;
    let agents = |doing: [Activity; 3], since: i64| {
        let [of_a, of_b, of_c] = doing;
        vec![boss(since), child("a", "main", a, of_a, since), child("b", "main", b, of_b, since), child("c", "a", c, of_c, since)]
    };
    let mut bench = Bench::new();
    bench.read(NOW, found(ALL, vec![boss(NOW)]));
    let works = Activity::Thinking;
    let born = bench.read(at, found(ALL, agents([works; 3], at)));
    let [ia, ib, ic] = [a, b, c].map(|started| bench.id(started));
    let spawns = [
        (HandoffKind::Spawn, "main", ia.as_str(), a),
        (HandoffKind::Spawn, "main", ib.as_str(), b),
        (HandoffKind::Spawn, ia.as_str(), ic.as_str(), c),
    ];
    assert_eq!(said(&born), spawns);
    assert_eq!(born.handoffs[2].from_team.as_deref(), Some("general"));
    // the grandchild first, then the two at once
    let ended = bench.read(at + 5_000, found(ALL, agents([works, works, Activity::Done], at + 5_000)));
    assert_eq!(said(&ended), [(HandoffKind::Return, ic.as_str(), ia.as_str(), at + 5_000)]);
    let ended = bench.read(at + 9_000, found(ALL, agents([Activity::Done; 3], at + 9_000)));
    let returns = [
        (HandoffKind::Return, ia.as_str(), "main", at + 9_000),
        (HandoffKind::Return, ib.as_str(), "main", at + 9_000),
    ];
    assert_eq!(said(&ended), returns);
}

/// AC2: its launcher asked it again. Nobody knows who did, and it does finish again.
#[test]
fn one_that_goes_on_after_it_finished_comes_back_again_without_leaving() {
    const NOTHING: [HandoffKind; 0] = [];
    let mut bench = Bench::new();
    let mut step = |at: i64, activity: Activity| {
        let one = child("hijo", "main", NOW - 5 * MIN, activity, at);
        bench.read(at, found(ALL, vec![boss(at), one])).handoffs.iter().map(|one| one.kind).collect::<Vec<_>>()
    };
    assert_eq!(step(NOW, Activity::Running), NOTHING);
    assert_eq!(step(NOW + 2_000, Activity::Done), [HandoffKind::Return]);
    assert_eq!(step(NOW + 4_000, Activity::Running), NOTHING);
    assert_eq!(step(NOW + 6_000, Activity::Sleeping), NOTHING, "cut");
    assert_eq!(step(NOW + 8_000, Activity::Running), NOTHING);
    assert_eq!(step(NOW + 10_000, Activity::Done), [HandoffKind::Return]);
}

/// AC5: a loop says nothing of who launched whom, and neither does a tool that does not inform its subagents.
#[test]
fn without_evidence_there_is_no_packet() {
    let at = NOW + 10_000;
    for (informs, x, y) in [(ALL, "y", "x"), (ALL, "x", "nadie"), (&ALL[..1], "main", "main"), (&ALL[..0], "main", "main")] {
        let mut bench = Bench::new();
        bench.read(NOW, found(informs, vec![boss(NOW)]));
        let agents = |activity: Activity, at: i64| {
            vec![boss(at), child("x", x, NOW + 1_000, activity, at), child("y", y, NOW + 2_000, activity, at)]
        };
        let born = bench.read(at, found(informs, agents(Activity::Running, at)));
        assert!(born.agents_upserted.len() >= 2 && born.handoffs.is_empty(), "{informs:?} {x} {y}");
        let ended = bench.read(at + 2_000, found(informs, agents(Activity::Done, at + 2_000)));
        assert!(ended.agents_upserted.len() >= 2 && ended.handoffs.is_empty(), "{informs:?} {x} {y}");
    }
}

/// AC18: a tool that does not say what its agents do.
#[test]
fn a_tool_that_only_informs_tokens_and_model_is_published_without_packets() {
    let informs = [Informs::Tokens, Informs::Model];
    let main = |at: i64, input: u64| {
        let mut main = agent("main", role_for(None, true), NOW - 10 * MIN, at);
        main.tokens = office_core::Tokens { input, ..Default::default() };
        main.model = Some("gemini-3-pro".into());
        main
    };
    let mut bench = Bench::new();
    bench.read(NOW, found(&informs, vec![main(NOW, 10)]));
    let delta = bench.read(NOW + 2_000, found(&informs, vec![main(NOW + 2_000, 20)]));
    let (header, main) = (&delta.sessions_upserted[0], &delta.agents_upserted[0].1);
    assert_eq!((header.status, header.tool.informs.as_slice(), header.counted_tenths), (SessionStatus::Idle, &informs[..], 200));
    assert_eq!((main.model.as_deref(), main.tokens.input, delta.handoffs.len()), (Some("gemini-3-pro"), 20, 0));
}

/// «Dar por terminada» publishes at once what the others were holding back, with its packets.
#[test]
fn dismissing_one_session_does_not_lose_the_packets_of_another() {
    let idle = |native: &str, at: i64| view(native, ALL, vec![AgentView { activity: Activity::Sleeping, ..boss(at) }]);
    let started = NOW + 500;
    let busy = |with: bool| {
        let one = child("hijo", "main", started, Activity::Running, started);
        view("b", ALL, Vec::from_iter([Some(boss(NOW)), with.then_some(one)].into_iter().flatten()))
    };
    let mut bench = Bench::new();
    bench.read(NOW, list(vec![idle("a", NOW), busy(false), idle("c", NOW)]));
    let (answer, _) = bench.host.dismiss("inventada:a", NOW + 1_000, &mut bench.dismissals);
    assert_eq!(answer, DismissResult::Dismissed);
    // too soon after the last delta
    let held = bench.read(NOW + 1_000, list(vec![idle("a", NOW), busy(true), idle("c", NOW)]));
    assert!(held.is_empty());
    let (answer, delta) = bench.host.dismiss("inventada:c", NOW + 1_050, &mut bench.dismissals);
    let delta = delta.unwrap();
    assert_eq!((answer, delta.sessions_removed.as_slice()), (DismissResult::Dismissed, ["inventada:c".to_owned()].as_slice()));
    assert_eq!((delta.handoffs.len(), delta.handoffs[0].session_id.as_str(), delta.handoffs[0].at_ms), (1, "inventada:b", started));
    assert!(bench.advance(NOW + 1_200).is_none(), "and only once");
    // one that comes back with something new brings its agents, and they are not launched now
    let at = NOW + 3_000;
    let back = view("a", ALL, vec![boss(at), child("suyo", "main", at - 1_000, Activity::Running, at)]);
    let delta = bench.read(at, list(vec![back, busy(true)]));
    assert_eq!((delta.agents_upserted.len(), delta.handoffs.len()), (2, 0));
}
