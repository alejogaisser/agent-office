//! Runs a reader in a thread of its own (docs/decisions/0050). The worker decides when to read, asks for it and goes
//! on; the thread leaves the answer in a slot and wakes the worker up. There is one read at a time, so there is one
//! thread per tool even when it hangs, and the slot never holds more than the last answer. All the time that counts
//! is the one of the worker.
use super::host::Source;
use super::{Hint, WorkerMsg};
use crate::logging::log;
use office_core::place::{Folder, Trace};
use office_core::readers::{age, forget_status, Failure, Found, Reader};
use office_core::{Config, SessionView};
use std::cell::Cell;
use std::panic::{catch_unwind, set_hook, take_hook, AssertUnwindSafe};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, Once, PoisonError};

/// A read without an answer for this long counts as a failure. Its thread stays with it.
const STUCK_MS: i64 = 30_000;
/// Failing for this long, what its sessions were doing is no longer known.
const LOST_MS: i64 = 60_000;
const FIRST_RETRY_MS: i64 = 1_000;
const MAX_PAUSE_MS: i64 = 60_000;
/// However little a reader asks for, so it cannot keep the worker busy.
const MIN_PAUSE_MS: i64 = 250;

enum Answer {
    Read { found: Result<Option<Found>, Failure>, pause: i64 },
    /// The reader is gone. The next read makes another one.
    Panicked,
}

type Slot = Arc<Mutex<Option<Answer>>>;

/// Nothing runs under this lock but taking and leaving an answer.
fn open(slot: &Slot) -> MutexGuard<'_, Option<Answer>> {
    slot.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How the reader is doing, as the log says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Reading,
    Failed(Failure),
    Panicked,
    Stuck,
    /// There is no thread to ask.
    Gone,
}

pub(super) struct Apart {
    tool: &'static str,
    ask: Sender<i64>,
    slot: Slot,
    /// When the read that has no answer yet was asked for.
    asked: Option<i64>,
    /// That read already counted as a failure.
    late: bool,
    next: i64,
    state: State,
    /// Since when it fails, and how many times in a row.
    failing: Option<(i64, u32)>,
    lost: bool,
    /// When time alone changes the sessions.
    ages: i64,
    found: Found,
}

impl Apart {
    /// `make` gives a new reader, also after a panic. The first call is made here, to know the tool, so it must not
    /// touch the disk: that is for `read`. The thread ends when the source is dropped, or with the app if it hangs.
    pub(super) fn start<R: Reader + 'static>(
        make: impl Fn() -> R + Send + 'static,
        cfg: Config,
        wake: Sender<WorkerMsg>,
    ) -> Self {
        let (ask, asks) = channel();
        let slot = Slot::default();
        let first = contained(|| {
            let reader = make();
            (reader.tool(), reader)
        });
        // without a tool it has no sessions: no id begins with nothing
        let tool = first.as_ref().map_or("", |(tool, _)| *tool);
        if let Some((_, reader)) = first {
            let slot = slot.clone();
            let work = move || {
                QUIET.set(true);
                let answered = || {
                    let _ = wake.send(WorkerMsg::Source { tool, hint: Hint::Ready });
                };
                serve(reader, make, &cfg, &asks, &slot, answered);
            };
            // if there is no thread, `asks` goes with the closure and the first read says so
            let _ = std::thread::Builder::new().name(format!("office-{tool}")).spawn(work);
        }
        Self {
            tool,
            ask,
            slot,
            asked: None,
            late: false,
            next: 0,
            state: State::Reading,
            failing: None,
            lost: false,
            ages: i64::MAX,
            found: Found::default(),
        }
    }

    fn say(&mut self, state: State) {
        if self.state != state {
            self.state = state;
            log(&format!("source {} {state:?}", self.tool));
        }
    }

    /// `since` is when the read that failed was asked for: what is on screen is from before.
    fn fail(&mut self, state: State, since: i64, now: i64) {
        let (since, times) = self.failing.unwrap_or((since, 0));
        self.failing = Some((since, times.saturating_add(1)));
        self.next = now + (FIRST_RETRY_MS << times.min(6)).min(MAX_PAUSE_MS);
        self.say(state);
    }

    fn recover(&mut self, state: State, next: i64) {
        self.failing = None;
        self.next = next;
        self.say(state);
    }

    /// Returns whether there is something new to show.
    fn settle(&mut self, answer: Answer, now: i64) -> bool {
        let since = self.asked.take().unwrap_or(now);
        let late = std::mem::take(&mut self.late);
        match answer {
            Answer::Read { found: Err(Failure::Absent), .. } => {
                self.found = Found::default();
                self.recover(State::Failed(Failure::Absent), now + MAX_PAUSE_MS);
                true
            }
            Answer::Read { found: Ok(found), pause } => {
                let news = found.is_some();
                if let Some(found) = found {
                    self.found = found;
                }
                if late {
                    // what it read counts, but it is from a while ago: only one on time says the reader is well
                    self.fail(State::Stuck, since, now);
                } else {
                    self.recover(State::Reading, now + pause.clamp(MIN_PAUSE_MS, MAX_PAUSE_MS));
                }
                news
            }
            Answer::Read { found: Err(failure), .. } => {
                self.fail(State::Failed(failure), since, now);
                false
            }
            Answer::Panicked => {
                self.fail(State::Panicked, since, now);
                false
            }
        }
    }

    fn view(&mut self, now: i64, cfg: &Config) -> Vec<SessionView> {
        let mut sessions = self.found.sessions.clone();
        if self.lost {
            sessions.iter_mut().for_each(forget_status);
        }
        self.ages = age(&mut sessions, now, cfg).unwrap_or(i64::MAX);
        sessions
    }
}

impl Source for Apart {
    fn tool(&self) -> &'static str {
        self.tool
    }

    fn deadline(&self) -> i64 {
        if open(&self.slot).is_some() {
            return 0;
        }
        let work = match self.asked {
            Some(at) if !self.late => at + STUCK_MS,
            Some(_) => i64::MAX,
            None => self.next,
        };
        let lost = match self.failing {
            Some((since, _)) if !self.lost => since + LOST_MS,
            _ => i64::MAX,
        };
        work.min(lost).min(self.ages)
    }

    fn advance(&mut self, now: i64, cfg: &Config) -> Option<Vec<SessionView>> {
        let answer = open(&self.slot).take();
        let mut news = answer.is_some_and(|answer| self.settle(answer, now));
        match self.asked {
            Some(at) if !self.late && now >= at + STUCK_MS => {
                self.late = true;
                self.fail(State::Stuck, at, now);
            }
            None if now >= self.next => match self.ask.send(now) {
                Ok(()) => self.asked = Some(now),
                Err(_) => self.fail(State::Gone, now, now),
            },
            _ => {}
        }
        let lost = self.failing.is_some_and(|(since, _)| now >= since + LOST_MS);
        news |= lost != self.lost || now >= self.ages;
        self.lost = lost;
        news.then(|| self.view(now, cfg))
    }

    fn folder(&self, id: &str) -> Option<Folder> {
        self.found.folders.get(id).cloned()
    }

    fn trace(&self, id: &str) -> Trace {
        let mut trace = self.found.traces.get(id).cloned().unwrap_or_default();
        if self.lost {
            // an open turn would keep the task as if the session worked
            if let Some(turns) = &mut trace.turns {
                turns.end();
            }
        }
        trace
    }
}

/// The whole life of the thread: a read for each time that is asked, until nobody can ask.
fn serve<R: Reader>(
    first: R,
    make: impl Fn() -> R,
    cfg: &Config,
    asks: &Receiver<i64>,
    slot: &Slot,
    answered: impl Fn(),
) {
    let mut reader = Some(first);
    while let Ok(now) = asks.recv() {
        let read = contained(|| {
            let reader = reader.get_or_insert_with(&make);
            Answer::Read { found: reader.read(now, cfg), pause: reader.pause_ms() }
        });
        let answer = read.unwrap_or_else(|| {
            let broken = reader.take();
            contained(|| drop(broken));
            Answer::Panicked
        });
        *open(slot) = Some(answer);
        answered();
    }
}

thread_local! {
    /// A panic here is from a reader, and its message may carry what it was reading.
    static QUIET: Cell<bool> = const { Cell::new(false) };
}

/// Runs code of a reader. A panic gives nothing, and its message is neither printed nor kept.
fn contained<T>(work: impl FnOnce() -> T) -> Option<T> {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        let other = take_hook();
        set_hook(Box::new(move |info| {
            if !QUIET.get() {
                other(info);
            }
        }));
    });
    let before = QUIET.replace(true);
    let done = catch_unwind(AssertUnwindSafe(work)).ok();
    QUIET.set(before);
    done
}

/// The clock is a number the test moves, and every wait is for a message of the reader. `HANG` only cuts a test that
/// would never end.
#[cfg(test)]
mod tests {
    use super::super::host::{Host, Sources};
    use super::*;
    use office_core::place::Turns;
    use office_core::readers::{agent, role, session};
    use office_core::{Activity, Delta, Dismissals, Informs, SessionStatus, StaleReason, ToolView};
    use std::collections::VecDeque;
    use std::sync::mpsc::TryRecvError;
    use std::thread::ThreadId;
    use std::time::Duration;

    const NOW: i64 = 1_796_122_800_000;
    const HANG: Duration = Duration::from_secs(60);

    type Read = Result<Option<Found>, Failure>;
    type Step = Box<dyn FnOnce() -> Read + Send>;

    /// What the readers of one tool are going to do, and what they did.
    struct Script {
        steps: VecDeque<Step>,
        /// Once there are no more steps.
        rest: fn() -> Read,
        made: usize,
        reads: Vec<ThreadId>,
        /// Told when a reader is dropped.
        gone: Option<Sender<()>>,
    }

    #[derive(Clone)]
    struct Tool(&'static str, Arc<Mutex<Script>>);

    impl Tool {
        fn new(id: &'static str) -> Self {
            let script = Script { steps: VecDeque::new(), rest: || Ok(None), made: 0, reads: Vec::new(), gone: None };
            Self(id, Arc::new(Mutex::new(script)))
        }

        fn script(&self) -> MutexGuard<'_, Script> {
            self.1.lock().unwrap()
        }

        fn then(&self, step: impl FnOnce() -> Read + Send + 'static) -> &Self {
            self.script().steps.push_back(Box::new(step));
            self
        }

        fn finds(&self, last: i64) -> &Self {
            let found = working(self.0, last);
            self.then(move || Ok(Some(found)))
        }

        fn reads(&self) -> usize {
            self.script().reads.len()
        }

        fn make(&self) -> impl Fn() -> Fake + Send + 'static {
            let tool = self.clone();
            move || {
                tool.script().made += 1;
                Fake(tool.clone())
            }
        }

        fn start(&self, wake: &Sender<WorkerMsg>) -> Apart {
            Apart::start(self.make(), Config::default(), wake.clone())
        }
    }

    struct Fake(Tool);

    impl Reader for Fake {
        fn tool(&self) -> &'static str {
            self.0 .0
        }

        fn read(&mut self, _now: i64, _cfg: &Config) -> Read {
            // the lock is not held while the step runs: it may panic or hang
            let step = {
                let mut script = self.0.script();
                script.reads.push(std::thread::current().id());
                let rest = script.rest;
                script.steps.pop_front().unwrap_or_else(|| Box::new(rest))
            };
            step()
        }

        fn pause_ms(&self) -> i64 {
            1_000
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            if let Some(gone) = &self.0.script().gone {
                let _ = gone.send(());
            }
        }
    }

    /// One session at work, in the middle of a turn, with a subagent.
    fn working(tool: &'static str, last: i64) -> Found {
        let informs = [Informs::Status, Informs::Subagents, Informs::Model];
        let mut main = agent("main", role(None), NOW - 5_000, last);
        main.activity = Activity::Running;
        let mut child = agent("hijo", role(Some("explore")), NOW - 4_000, last);
        child.activity = Activity::Thinking;
        let view = session(ToolView::new(tool, "Inventada", &informs), "ses_01", None, vec![main, child]);
        let mut turns = Turns::default();
        turns.ask(NOW - 5_000);
        turns.answer(last, None);
        let mut found = Found::default();
        found.traces.insert(view.id.clone(), Trace { turns: Some(turns), ..Trace::default() });
        found.sessions.push(view);
        found
    }

    /// Waits for the answers of `count` reads and says of which tools.
    fn answers(inbox: &Receiver<WorkerMsg>, count: usize) -> Vec<&'static str> {
        let mut tools: Vec<_> = (0..count)
            .map(|_| match inbox.recv_timeout(HANG) {
                Ok(WorkerMsg::Source { tool, hint: Hint::Ready }) => tool,
                _ => panic!("no answer"),
            })
            .collect();
        tools.sort_unstable();
        tools
    }

    fn ids(deltas: &[Delta]) -> Vec<&str> {
        deltas.iter().flat_map(|delta| &delta.sessions_upserted).map(|view| view.id.as_str()).collect()
    }

    /// A single tool, with everything its host sends.
    struct Bench {
        tool: Tool,
        host: Host<Apart>,
        inbox: Receiver<WorkerMsg>,
        now: i64,
    }

    impl Bench {
        fn new() -> Self {
            let tool = Tool::new("inventada");
            let (wake, inbox) = channel();
            let host = Host::new(tool.start(&wake), NOW);
            Self { tool, host, inbox, now: NOW }
        }

        fn advance(&mut self) -> Option<Delta> {
            self.host.advance(self.now, &Config::default(), &mut Dismissals::default())
        }

        /// Everything the worker would do up to `until`, waking up only when it would. Every read answers at once.
        fn run(&mut self, until: i64) -> Vec<Delta> {
            let mut deltas = Vec::new();
            for _ in 0..10_000 {
                let at = self.host.deadline().max(self.now);
                if at > until {
                    self.now = until;
                    return deltas;
                }
                self.now = at;
                deltas.extend(self.advance());
                if self.host.source.asked.is_some() && !self.host.source.late {
                    answers(&self.inbox, 1);
                    deltas.extend(self.advance());
                }
            }
            panic!("the source never rests");
        }

        fn status(&self) -> (bool, SessionStatus, bool) {
            let view = &self.host.sessions[0];
            let busy = view.agents.iter().any(|agent| agent.activity.is_working());
            (view.tool.informs.contains(&Informs::Status), view.status, busy)
        }
    }

    const WORKS: (bool, SessionStatus, bool) = (true, SessionStatus::Working, true);
    const UNKNOWN: (bool, SessionStatus, bool) = (false, SessionStatus::Idle, false);

    // AC2
    #[test]
    fn a_reader_that_fails_and_one_that_panics_stop_nobody() {
        let (wake, inbox) = channel();
        let [broken, panics, sound] = ["rota", "panico", "sana"].map(Tool::new);
        broken.then(|| Err(Failure::Damaged)).then(|| Err(Failure::Damaged)).finds(NOW);
        panics.then(|| panic!("PRIV_")).then(|| panic!("PRIV_")).finds(NOW);
        sound.finds(NOW).finds(NOW + 1_000).finds(NOW + 2_000);
        let mut sources = Sources::default();
        for tool in [&broken, &panics, &sound] {
            sources.add(tool.start(&wake), NOW);
        }
        let (cfg, mut dismissals) = (Config::default(), Dismissals::default());
        let mut turn = |now: i64, tools: &[&str]| {
            assert!(sources.advance(now, &cfg, &mut dismissals).is_empty());
            assert_eq!(answers(&inbox, tools.len()), tools);
            sources.advance(now, &cfg, &mut dismissals)
        };
        assert_eq!(ids(&turn(NOW, &["panico", "rota", "sana"])), ["sana:ses_01"]);
        // each one is tried again, after 1 s and then after 2 more
        assert_eq!(ids(&turn(NOW + 1_000, &["panico", "rota", "sana"])), ["sana:ses_01"]);
        assert_eq!(ids(&turn(NOW + 2_000, &["sana"])), ["sana:ses_01"]);
        assert_eq!((broken.reads(), panics.reads(), sound.reads()), (2, 2, 3));
        let back = turn(NOW + 3_000, &["panico", "rota", "sana"]);
        assert_eq!(ids(&back), ["rota:ses_01", "panico:ses_01"], "both are back, and the sound one had no news");
        // a panic leaves its reader behind, a failure does not
        assert_eq!((broken.script().made, panics.script().made, sound.script().made), (1, 3, 1));
    }

    // AC3
    #[test]
    fn a_stuck_reader_holds_its_own_thread_and_nothing_else() {
        let (wake, inbox) = channel();
        let [stuck, sound] = ["trabada", "sana"].map(Tool::new);
        let (enter, entered) = channel();
        let (release, gate) = channel::<()>();
        stuck.then(move || {
            enter.send(()).unwrap();
            let _ = gate.recv_timeout(HANG);
            Ok(Some(working("trabada", NOW)))
        });
        let mut sources = Sources::default();
        sources.add(stuck.start(&wake), NOW);
        sources.add(sound.start(&wake), NOW);
        let (cfg, mut dismissals) = (Config::default(), Dismissals::default());
        // up to 80 s: past the 30 s of a read and the 60 s of failures
        for step in 0..5 {
            let now = NOW + step * 20_000;
            sound.finds(now);
            sources.advance(now, &cfg, &mut dismissals);
            if step == 0 {
                entered.recv_timeout(HANG).unwrap();
            }
            assert_eq!(answers(&inbox, 1), ["sana"]);
            assert_eq!(ids(&sources.advance(now, &cfg, &mut dismissals)), ["sana:ses_01"], "step {step}");
            assert_eq!(stuck.reads(), 1, "one read, however long it takes");
        }
        // the gate was closed all along: nobody waited for it
        release.send(()).unwrap();
        assert_eq!(answers(&inbox, 1), ["trabada"]);
        let now = NOW + 80_500;
        let late = sources.advance(now, &cfg, &mut dismissals);
        assert_eq!(ids(&late), ["trabada:ses_01"]);
        assert!(!late[0].sessions_upserted[0].tool.informs.contains(&Informs::Status), "what it read is old");
        // the next try, two seconds later, is on time
        stuck.finds(NOW + 1);
        let now = now + 2_000;
        assert!(sources.advance(now, &cfg, &mut dismissals).is_empty());
        assert_eq!(answers(&inbox, 2), ["sana", "trabada"]);
        let back = sources.advance(now, &cfg, &mut dismissals);
        assert_eq!((ids(&back), back[0].sessions_upserted[0].status), (vec!["trabada:ses_01"], SessionStatus::Working));
        let script = stuck.script();
        assert_eq!((script.made, script.reads.len()), (1, 2));
        assert_eq!(script.reads[0], script.reads[1], "always the same thread");
    }

    // AC4
    #[test]
    fn after_a_minute_of_failures_nobody_works_until_it_reads_again() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).script().rest = || Err(Failure::Busy);
        assert_eq!(bench.run(NOW).len(), 1);
        assert_eq!(bench.status(), WORKS);
        // the first failure is one second later
        let failed = NOW + 1_000;
        assert!(bench.run(failed + 59_000).is_empty());
        assert_eq!(bench.status(), WORKS);
        assert_eq!(bench.tool.reads(), 1 + 6, "at 0, 1, 3, 7, 15 and 31 s");

        let deltas = bench.run(failed + 61_000);
        assert_eq!((deltas.len(), deltas[0].sessions_upserted.len(), deltas[0].agents_upserted.len()), (1, 1, 2));
        assert_eq!(bench.status(), UNKNOWN);
        let quiet = bench.host.source.trace("inventada:ses_01").turns.unwrap();
        let mut ended = working("inventada", NOW).traces.remove("inventada:ses_01").unwrap().turns.unwrap();
        assert_ne!(quiet, ended);
        ended.end();
        assert_eq!(quiet, ended, "its turn does not go on either");

        // the next try is at 63 s
        bench.tool.finds(NOW);
        assert_eq!(bench.run(failed + 63_000).len(), 1);
        assert_eq!(bench.status(), WORKS);
    }

    // AC4, with a read that never answers
    #[test]
    fn a_read_without_an_answer_counts_from_when_it_was_asked() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW);
        bench.run(NOW);
        let (release, gate) = channel::<()>();
        bench.tool.then(move || {
            let _ = gate.recv_timeout(HANG);
            Ok(None)
        });
        let asked = NOW + 1_000;
        let mut seen = Vec::new();
        for (after, state) in [(0, State::Reading), (29_999, State::Reading), (30_000, State::Stuck), (59_000, State::Stuck)] {
            bench.now = asked + after;
            seen.extend(bench.advance());
            assert_eq!((bench.host.source.state, bench.status()), (state, WORKS), "{after}");
        }
        assert!(seen.is_empty());
        assert_eq!(bench.host.deadline(), asked + 60_000);
        bench.now = asked + 61_000;
        assert!(bench.advance().is_some());
        assert_eq!(bench.status(), UNKNOWN);

        // it answers at last, and only the next read, which is on time, says it is well
        release.send(()).unwrap();
        answers(&bench.inbox, 1);
        bench.now += 1_000;
        assert!(bench.advance().is_none());
        assert_eq!(bench.status(), UNKNOWN);
        let deltas = bench.run(bench.now + 2_000);
        assert_eq!((deltas.len(), bench.status()), (1, WORKS), "nothing changed, so what it had is good again");
        assert_eq!(bench.host.source.state, State::Reading);
    }

    // AC5
    #[test]
    fn if_it_never_recovers_its_sessions_leave_with_the_terms_of_codex() {
        let cfg = Config::default();
        let old = NOW + cfg.stale_after_ms();
        let gone = old + i64::from(cfg.active_window_minutes) * 60_000;
        let mut bench = Bench::new();
        bench.tool.finds(NOW).script().rest = || Err(Failure::Unknown);
        bench.run(old - 1);
        assert_eq!((bench.status(), bench.host.sessions[0].stale), (UNKNOWN, None));
        assert_eq!(bench.run(old).len(), 1);
        assert_eq!(bench.host.sessions[0].stale, Some(StaleReason::Quiet));
        assert!(bench.run(gone - 1).iter().all(|delta| delta.sessions_removed.is_empty()));
        let deltas = bench.run(gone);
        assert_eq!(deltas[0].sessions_removed, ["inventada:ses_01"]);
        assert!(bench.host.sessions.is_empty());
        assert!(bench.run(gone + 600_000).is_empty());
    }

    #[test]
    fn a_tool_that_is_not_there_is_no_failure() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).then(|| Err(Failure::Absent)).then(|| Err(Failure::Absent));
        bench.run(NOW);
        let deltas = bench.run(NOW + 1_000);
        assert_eq!(deltas[0].sessions_removed, ["inventada:ses_01"], "it was uninstalled");
        assert_eq!((bench.host.source.failing, bench.host.deadline()), (None, NOW + 61_000));
        assert!(bench.run(NOW + 61_000).is_empty());
        bench.tool.finds(NOW + 121_000);
        assert_eq!(bench.run(NOW + 121_000).len(), 1);
        assert_eq!(bench.status(), WORKS);
    }

    #[test]
    fn the_thread_ends_with_its_source_and_survives_a_closed_worker() {
        let tool = Tool::new("inventada");
        let (tell, gone) = channel();
        tool.script().gone = Some(tell);
        let (wake, inbox) = channel();
        let mut source = tool.start(&wake);
        source.advance(NOW, &Config::default());
        answers(&inbox, 1);
        drop(inbox);
        source.advance(NOW, &Config::default());
        // nobody hears this one, and the thread goes on: it takes the next
        let (enter, entered) = channel();
        for _ in 0..2 {
            let enter = enter.clone();
            tool.then(move || {
                enter.send(()).unwrap();
                Ok(None)
            });
            source.ask.send(NOW).unwrap();
            entered.recv_timeout(HANG).unwrap();
        }
        assert_eq!(gone.try_recv(), Err(TryRecvError::Empty));
        drop(source);
        gone.recv_timeout(HANG).unwrap();
    }

    const CHILD: &str = "AGENT_OFFICE_TEST_PANIC";

    /// The default hook prints the message of a panic, so this test runs itself again and reads what that prints.
    #[test]
    fn a_panic_leaves_no_text_anywhere() {
        if std::env::var_os(CHILD).is_some() {
            let mut bench = Bench::new();
            let private = String::from("PRIV_");
            bench.tool.then(move || panic!("{private}")).finds(NOW);
            bench.run(NOW + 1_000);
            assert_eq!(bench.status(), WORKS);
            // one that cannot even be made has no tool nor sessions
            let mut nobody = Apart::start(|| -> Fake { panic!("PRIV_") }, Config::default(), channel().0);
            assert!(nobody.advance(NOW, &Config::default()).is_none());
            assert_eq!((nobody.tool(), nobody.state), ("", State::Gone));
            // any other thread is heard as always
            assert!(std::thread::spawn(|| panic!("AJENO")).join().is_err());
            return;
        }
        let logs = std::env::temp_dir().join(format!("agent-office-apart-{}", std::process::id()));
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["worker::apart::tests::a_panic_leaves_no_text_anywhere", "--exact", "--nocapture"])
            .envs([(CHILD, "1"), ("AGENT_OFFICE_LOG", "debug"), ("RUST_BACKTRACE", "0")])
            .env("LOCALAPPDATA", &logs)
            .output()
            .unwrap();
        let file = std::fs::read_to_string(logs.join("agent-office/agent-office.log")).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&logs);
        let printed = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{printed}");
        assert!(printed.contains("AJENO"));
        for text in [&*printed, &file] {
            assert!(text.contains("source inventada Panicked") && text.contains("source inventada Reading"), "{text}");
            assert!(!text.contains("PRIV_"), "{text}");
        }
    }
}
