//! Runs a reader in a thread of its own (docs/decisions/0050). The worker decides when to read, asks for it and goes
//! on; the thread leaves the answer in a slot and wakes the worker up. There is one read at a time, so there is one
//! thread per tool even when it hangs, and the slot never holds more than the last answer. All the time that counts
//! is the one of the worker, and it follows the jumps of the clock.
use super::host::Source;
use super::{Hint, WorkerMsg};
use crate::logging::log;
use office_core::place::{Folder, Past, Trace};
use office_core::readers::{age, forget_status, Failure, Found, Offered, Reader, Sieve};
use office_core::{Config, SessionView};
use std::cell::Cell;
use std::collections::HashSet;
use std::panic::{catch_unwind, set_hook, take_hook, AssertUnwindSafe};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, Instant};

/// A read without an answer for this long counts as a failure. Its thread stays with it.
const STUCK_MS: i64 = 30_000;
/// Failing for this long, what its sessions were doing is no longer known.
const LOST_MS: i64 = 60_000;
/// The worker never comes this late unless the computer was suspended: that time is not one of failures.
const SLEPT_MS: i64 = 15_000;
/// What a reader has for a whole read. It is far from `STUCK_MS`, so one that respects it never looks stuck.
const READ: Duration = Duration::from_secs(5);
/// An hour this much after the latest one the thread has seen is wrong: a clock that is behind for a while makes no
/// hour wrong. Two limits, both known: a session comes back when its wrong hour arrives, and what happened while the
/// clock was ahead lasts as much longer once it is set right.
const AHEAD_MS: i64 = 60_000;
const _: () = assert!(READ.as_millis() as i64 * 3 <= STUCK_MS);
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
    /// When it will have been failing for too long, if nothing changes.
    lost_at: Option<i64>,
    /// Only a good read, and on time, takes it away.
    lost: bool,
    /// The hour of the last cycle.
    last: Option<i64>,
    /// When time alone changes the sessions.
    ages: i64,
    found: Found,
    /// The ones of before that are not shown now.
    offered: Offered,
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
        // without a tool it has no sessions: no id begins with nothing
        let mut tool = "";
        if let Some(reader) = contained(&make) {
            if let Some((id, label)) = contained(|| (reader.tool(), reader.label())) {
                tool = id;
                let slot = slot.clone();
                let work = move || {
                    let answered = || {
                        let _ = wake.send(WorkerMsg::Source { tool, hint: Hint::Ready });
                    };
                    let (sieve, mut left_out, mut unread) = (Sieve::new(tool, label), 0, 0);
                    let clean = |found, limit| {
                        let (found, out) = sieve.pass(found, limit);
                        if left_out != out {
                            left_out = out;
                            log(&format!("source {tool} rejected={out}"));
                        }
                        if unread != found.unread {
                            unread = found.unread;
                            log(&format!("source {tool} unread={unread}"));
                        }
                        found
                    };
                    serve(reader, make, &cfg, &asks, &slot, clean, answered);
                };
                // if there is no thread, `asks` goes with the closure and the first read says so
                let _ = std::thread::Builder::new().name(format!("office-{tool}")).spawn(work);
            } else {
                contained(|| drop(reader));
            }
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
            lost_at: None,
            lost: false,
            last: None,
            ages: i64::MAX,
            found: Found::default(),
            offered: Offered::default(),
        }
    }

    /// Where the tasks look for its sessions of before. It is ready while the reader says which ones they are.
    pub(super) fn shelf(&self) -> Offered {
        self.offered.clone()
    }

    fn say(&mut self, state: State) {
        if self.state != state {
            self.state = state;
            log(&format!("source {} {state:?}", self.tool));
        }
    }

    /// `since` is when the read that failed was asked for: what is on screen is from before. `again` is the same read
    /// that already counted, so it proves nothing new.
    fn fail(&mut self, state: State, since: i64, now: i64, again: bool) {
        let (since, times) = self.failing.unwrap_or((since, 0));
        if times == 0 {
            self.lost_at = Some(since + LOST_MS);
        } else if !again && now >= since + LOST_MS {
            // it failed then and it fails now, even if the computer slept in between
            self.lost = true;
        }
        self.failing = Some((since, times.saturating_add(1)));
        self.next = now + (FIRST_RETRY_MS << times.min(6)).min(MAX_PAUSE_MS);
        self.say(state);
    }

    fn recover(&mut self, state: State, next: i64) {
        self.failing = None;
        self.lost_at = None;
        self.lost = false;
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
                    self.fail(State::Stuck, since, now, true);
                } else {
                    self.recover(State::Reading, now + pause.clamp(MIN_PAUSE_MS, MAX_PAUSE_MS));
                }
                news
            }
            Answer::Read { found: Err(failure), .. } => {
                self.fail(State::Failed(failure), since, now, late);
                false
            }
            Answer::Panicked => {
                self.fail(State::Panicked, since, now, late);
                false
            }
        }
    }

    /// When a term of its own ends, whatever the thread and the sessions do.
    fn due(&self) -> i64 {
        let work = match self.asked {
            Some(at) if !self.late => at + STUCK_MS,
            Some(_) => i64::MAX,
            None => self.next,
        };
        work.min(self.lost_at.filter(|_| !self.lost).unwrap_or(i64::MAX))
    }

    fn view(&mut self, now: i64, cfg: &Config) -> Vec<SessionView> {
        let mut sessions = self.found.sessions.clone();
        if self.lost {
            sessions.iter_mut().for_each(forget_status);
        }
        self.ages = age(&mut sessions, now, cfg).unwrap_or(i64::MAX);
        let shown: HashSet<&str> = sessions.iter().map(|session| session.id.as_str()).collect();
        let old = |past: &Vec<_>| past.iter().filter(|one: &&Past| !shown.contains(one.id.as_str())).cloned().collect();
        self.offered.set(self.found.past.as_ref().map(old));
        sessions
    }
}

impl Source for Apart {
    fn tool(&self) -> &'static str {
        self.tool
    }

    /// Every term is an hour of the clock, so they move with it when it jumps back. After a sleep only the ones that
    /// measure how long something takes do: what had to be read is read now.
    fn clock(&mut self, now: i64) -> i64 {
        let jump = now - self.last.replace(now).unwrap_or(now);
        if jump < 0 {
            self.next += jump;
            self.failing.iter_mut().for_each(|(since, _)| *since += jump);
        }
        if jump < 0 || now > self.due().saturating_add(SLEPT_MS) {
            self.asked.iter_mut().for_each(|at| *at += jump);
            self.lost_at.iter_mut().for_each(|at| *at += jump);
        }
        (-jump).max(0)
    }

    fn deadline(&self) -> i64 {
        if open(&self.slot).is_some() {
            return 0;
        }
        self.due().min(self.ages)
    }

    fn advance(&mut self, now: i64, cfg: &Config) -> Option<Vec<SessionView>> {
        let was_lost = self.lost;
        let answer = open(&self.slot).take();
        let mut news = answer.is_some_and(|answer| self.settle(answer, now));
        match self.asked {
            Some(at) if !self.late && now >= at + STUCK_MS => {
                self.late = true;
                self.fail(State::Stuck, at, now, false);
            }
            None if now >= self.next => match self.ask.send(now) {
                Ok(()) => self.asked = Some(now),
                Err(_) => self.fail(State::Gone, now, now, false),
            },
            _ => {}
        }
        self.lost |= self.lost_at.is_some_and(|at| now >= at);
        news |= self.lost != was_lost || now >= self.ages;
        news.then(|| self.view(now, cfg))
    }

    fn folder(&self, id: &str) -> Option<Folder> {
        self.found.folders.get(id).cloned()
    }

    fn trace(&self, id: &str) -> Trace {
        let mut trace = self.found.traces.get(id).cloned().unwrap_or_default();
        if self.lost {
            // An open turn would keep the task as if the session worked. It is cut, not ended: what nobody answered
            // yet stays that way, or it would count as work of the last model.
            if let Some(turns) = &mut trace.turns {
                turns.cut();
            }
        }
        trace
    }
}

/// The whole life of the thread: a read for each time that is asked, until nobody can ask. Only what is clean, and
/// not too much, gets to the slot.
fn serve<R: Reader>(
    first: R,
    make: impl Fn() -> R,
    cfg: &Config,
    asks: &Receiver<i64>,
    slot: &Slot,
    mut clean: impl FnMut(Found, i64) -> Found,
    answered: impl Fn(),
) {
    let mut reader = Some(first);
    // the latest hour of all, and the last read; they go on whatever happens to the reader
    let mut top = i64::MIN;
    let mut last: Option<(i64, Instant)> = None;
    while let Ok(now) = asks.recv() {
        let began = Instant::now();
        let gap = last.replace((now, began)).map_or(0, |(then, at)| now - then - millis(began - at));
        let done = contained(|| {
            if gap > AHEAD_MS {
                // the clock was behind and what was wrong may be right now: a new reader gives everything again
                reader = None;
            }
            let reader = reader.get_or_insert_with(&make);
            top = top.max(now);
            let found = reader.read(now, began + READ, top + AHEAD_MS, cfg);
            // what it wrote about may have happened while it read
            top = top.max(now + millis(began.elapsed()));
            Answer::Read { found: found.map(|found| found.map(|found| clean(found, top + AHEAD_MS))), pause: reader.pause_ms() }
        });
        let answer = done.unwrap_or_else(|| {
            let broken = reader.take();
            contained(|| drop(broken));
            Answer::Panicked
        });
        *open(slot) = Some(answer);
        answered();
    }
    contained(|| drop(reader));
    contained(|| drop(make));
}

fn millis(time: Duration) -> i64 {
    time.as_millis() as i64
}

thread_local! {
    /// A reader is running here, or what cleans its data: the message of a panic may carry what it was reading.
    static QUIET: Cell<bool> = const { Cell::new(false) };
}

/// Runs code that has the data of a reader. A panic gives nothing, and its message is neither printed nor kept. What it
/// carries can panic too when it is dropped; what that one carries is left alone.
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
    let done = catch_unwind(AssertUnwindSafe(work)).map_err(|carried| {
        if let Err(again) = catch_unwind(AssertUnwindSafe(|| drop(carried))) {
            std::mem::forget(again);
        }
    });
    QUIET.set(before);
    done.ok()
}

/// The clock is a number the test moves, and every wait is for a message of the reader. `HANG` only cuts a test that
/// would never end.
#[cfg(test)]
mod tests {
    use super::super::host::{Host, Sources};
    use super::super::{add_apart, placed, whole};
    use super::*;
    use office_core::place::{Book, History, Listing, Shelf, Turns};
    use office_core::model::ToolTag;
    use office_core::readers::{agent, past, role, session};
    use office_core::{
        Activity, AgentView, Delta, Dismissals, Informs, Office, SessionStatus, StaleReason, SystemProbe, ToolView,
    };
    use serde_json::json;
    use std::collections::VecDeque;
    use std::sync::mpsc::TryRecvError;
    use std::thread::ThreadId;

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
        /// The one of the last read.
        limit: i64,
        /// Told when a reader is dropped.
        gone: Option<Sender<()>>,
    }

    #[derive(Clone)]
    struct Tool(&'static str, Arc<Mutex<Script>>);

    impl Tool {
        fn new(id: &'static str) -> Self {
            let script = Script { steps: VecDeque::new(), rest: || Ok(None), made: 0, reads: Vec::new(), limit: 0, gone: None };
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

        fn label(&self) -> &'static str {
            "Inventada"
        }

        fn read(&mut self, now: i64, until: Instant, limit: i64, _cfg: &Config) -> Read {
            assert!(limit >= now + AHEAD_MS);
            let left = until.saturating_duration_since(Instant::now());
            assert!(left <= READ && !left.is_zero());
            // the lock is not held while the step runs: it may panic or hang
            let step = {
                let mut script = self.0.script();
                script.reads.push(std::thread::current().id());
                script.limit = limit;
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
        let view = session(ToolView::new(tool, "Inventada", &informs), "ses_01", vec![main, child]);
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

        /// What the worker does now, and what it does with the answer if it asked for a read.
        fn cycle(&mut self) -> Vec<Delta> {
            let mut deltas = Vec::from_iter(self.advance());
            if self.host.source.asked.is_some() && !self.host.source.late {
                answers(&self.inbox, 1);
                deltas.extend(self.advance());
            }
            deltas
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
                deltas.extend(self.cycle());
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
            assert_eq!((stuck.reads(), stuck.script().made), (1, 1), "one read, however long it takes");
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
        assert_eq!(script.reads.len(), 2);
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
        ended.cut();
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

    // ---- breaking it ----------------------------------------------------------

    const ID: &str = "inventada:ses_01";

    /// A clock set back must not bring back a status that was already given up.
    #[test]
    fn a_clock_set_back_does_not_revive_a_lost_source() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).script().rest = || Err(Failure::Busy);
        bench.run(NOW + 62_000);
        assert_eq!(bench.status(), UNKNOWN);
        // the next retry is on its way when the clock goes back, and it fails too
        let (release, gate) = channel::<()>();
        bench.tool.then(move || {
            let _ = gate.recv_timeout(HANG);
            Err(Failure::Busy)
        });
        bench.now = bench.host.source.next;
        bench.advance();
        bench.now = NOW - 3_600_000;
        release.send(()).unwrap();
        answers(&bench.inbox, 1);
        bench.advance();
        assert_eq!(bench.status(), UNKNOWN, "still failing: nothing was read since");
    }

    /// A source has no watcher: only its own pause makes it read again.
    #[test]
    fn a_clock_set_back_does_not_stop_the_reads() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW);
        bench.run(NOW);
        bench.now = NOW - 3_600_000;
        bench.advance();
        let wait = bench.host.deadline() - bench.now;
        assert!(wait <= MAX_PAUSE_MS, "next read in {wait} ms");
    }

    /// The computer sleeps between a failed read and its retry: one failure is not a minute of failures.
    #[test]
    fn one_failure_before_a_long_sleep_is_not_a_minute_of_failures() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).then(|| Err(Failure::Busy)).finds(NOW);
        bench.run(NOW + 1_000);
        assert_eq!(bench.status(), WORKS);
        bench.now = NOW + 600_000;
        bench.advance();
        assert_eq!(bench.status(), WORKS, "a single failed read, and the retry is only now asked for");
    }

    #[test]
    fn a_reader_stuck_forever_leaves_on_time_and_is_dropped_only_when_it_returns() {
        let cfg = Config::default();
        let gone = NOW + cfg.stale_after_ms() + i64::from(cfg.active_window_minutes) * 60_000;
        let mut bench = Bench::new();
        let (tell, dropped) = channel();
        bench.tool.finds(NOW).script().gone = Some(tell);
        bench.run(NOW);
        let (release, held) = channel::<()>();
        let (enter, entered) = channel();
        bench.tool.then(move || {
            enter.send(()).unwrap();
            let _ = held.recv_timeout(HANG);
            Ok(None)
        });
        let mut removed = Vec::new();
        for _ in 0..100 {
            let at = bench.host.deadline().max(bench.now);
            if at > gone {
                break;
            }
            bench.now = at;
            removed.extend(bench.advance().into_iter().flat_map(|delta| delta.sessions_removed));
        }
        assert_eq!(removed, [ID]);
        entered.recv_timeout(HANG).unwrap();
        assert_eq!((bench.tool.reads(), bench.host.deadline()), (2, i64::MAX), "nothing left to wake up for");
        // closing does not wait for the thread
        drop(bench.host);
        assert_eq!(dropped.try_recv(), Err(TryRecvError::Empty));
        release.send(()).unwrap();
        dropped.recv_timeout(HANG).unwrap();
    }

    #[test]
    fn a_first_read_that_fails_shows_nothing_and_later_recovers() {
        let mut bench = Bench::new();
        bench.tool.then(|| Err(Failure::Io)).script().rest = || Err(Failure::Io);
        assert!(bench.run(NOW + 90_000).is_empty());
        assert!(bench.host.sessions.is_empty());
        bench.tool.finds(NOW + 100_000);
        assert_eq!(bench.run(NOW + 150_000).len(), 1);
        assert_eq!(bench.status(), WORKS);
    }

    #[test]
    fn gone_while_lost_then_installed_again() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).script().rest = || Err(Failure::Busy);
        bench.run(NOW + 62_000);
        assert_eq!(bench.status(), UNKNOWN);
        bench.tool.script().rest = || Err(Failure::Absent);
        let removed: Vec<_> =
            bench.run(NOW + 125_000).into_iter().flat_map(|delta| delta.sessions_removed).collect();
        assert_eq!(removed, [ID]);
        assert!(!bench.host.source.lost && bench.host.source.failing.is_none());
        bench.tool.finds(NOW + 200_000).script().rest = || Ok(None);
        bench.run(NOW + 200_000);
        assert_eq!(bench.status(), WORKS);
    }

    #[test]
    fn a_session_dismissed_while_its_reader_fails_stays_out_until_it_moves() {
        let (tool, cfg, mut dismissals) = (Tool::new("inventada"), Config::default(), Dismissals::default());
        let (wake, inbox) = channel();
        let mut sources = Sources::default();
        sources.add(tool.start(&wake), NOW);
        let turn = |sources: &mut Sources, dismissals: &mut Dismissals, now: i64| {
            let mut deltas = sources.advance(now, &cfg, dismissals);
            // a read was asked, however long its thread takes to begin
            answers(&inbox, 1);
            deltas.extend(sources.advance(now + 200, &cfg, dismissals));
            deltas
        };
        tool.finds(NOW).script().rest = || Err(Failure::Damaged);
        turn(&mut sources, &mut dismissals, NOW);
        turn(&mut sources, &mut dismissals, NOW + 2_000);
        // still shown as working: it cannot be dismissed yet
        assert_eq!(sources.dismiss(ID, NOW + 3_000, &mut dismissals).0, office_core::DismissResult::Busy);
        turn(&mut sources, &mut dismissals, NOW + 70_000);
        let (result, delta) = sources.dismiss(ID, NOW + 71_000, &mut dismissals);
        assert_eq!(result, office_core::DismissResult::Dismissed);
        assert_eq!(delta.unwrap().sessions_removed, [ID]);
        // the same data again: it stays out, and nothing is published for it
        tool.finds(NOW);
        assert!(turn(&mut sources, &mut dismissals, NOW + 140_000).is_empty());
        tool.finds(NOW + 150_000);
        assert_eq!(ids(&turn(&mut sources, &mut dismissals, NOW + 210_000)), [ID]);
    }

    #[test]
    fn no_pause_of_a_reader_keeps_the_worker_busy_or_asleep() {
        for (asked, expected) in [(i64::MIN, MIN_PAUSE_MS), (0, MIN_PAUSE_MS), (i64::MAX, MAX_PAUSE_MS)] {
            let mut source = Tool::new("inventada").start(&channel().0);
            source.asked = Some(NOW);
            source.settle(Answer::Read { found: Ok(None), pause: asked }, NOW);
            assert_eq!(source.next, NOW + expected);
        }
    }

    const CHILD_DROP: &str = "AGENT_OFFICE_TEST_PANIC_DROP";

    /// A reader whose `Drop` panics after its `read` did, that panics when made again, and when its source goes away.
    struct Bomb(Arc<Mutex<u32>>, Sender<()>);

    impl Reader for Bomb {
        fn tool(&self) -> &'static str {
            "bomba"
        }

        fn label(&self) -> &'static str {
            "Bomba"
        }

        fn read(&mut self, _now: i64, _until: Instant, _limit: i64, _cfg: &Config) -> Read {
            let reads = {
                let mut reads = self.0.lock().unwrap();
                *reads += 1;
                *reads
            };
            if reads == 1 {
                panic!("PRIV_read");
            }
            Ok(Some(working("bomba", NOW)))
        }

        fn pause_ms(&self) -> i64 {
            1_000
        }
    }

    impl Drop for Bomb {
        fn drop(&mut self) {
            let _ = self.1.send(());
            panic!("PRIV_drop");
        }
    }

    #[test]
    fn panics_when_dropping_and_remaking_a_reader_are_contained_and_silent() {
        if std::env::var_os(CHILD_DROP).is_some() {
            let (reads, made) = (Arc::new(Mutex::new(0)), Arc::new(Mutex::new(0)));
            let (tell, dropped) = channel();
            let make = move || {
                let mut made = made.lock().unwrap();
                *made += 1;
                let nth = *made;
                drop(made);
                if nth == 2 {
                    panic!("PRIV_make");
                }
                Bomb(reads.clone(), tell.clone())
            };
            let (wake, inbox) = channel();
            let mut source = Apart::start(make, Config::default(), wake);
            let cfg = Config::default();
            let mut now = NOW;
            // read panics (and drop), make panics, then it is well
            for state in [State::Panicked, State::Panicked, State::Reading] {
                source.advance(now, &cfg);
                answers(&inbox, 1);
                source.advance(now, &cfg);
                assert_eq!(source.state, state);
                now = source.next;
            }
            drop(source);
            dropped.recv_timeout(HANG).unwrap();
            dropped.recv_timeout(HANG).unwrap();
            // the drop at the end of the thread panics after telling: give it time to print if it were going to
            std::thread::sleep(Duration::from_millis(200));
            // this very thread ran the constructor under `contained`, and is heard again
            assert!(catch_unwind(|| panic!("AJENO")).is_err());
            return;
        }
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["worker::apart::tests::panics_when_dropping_and_remaking_a_reader_are_contained_and_silent"])
            .args(["--exact", "--nocapture"])
            .envs([(CHILD_DROP, "1"), ("RUST_BACKTRACE", "1")])
            .env_remove("AGENT_OFFICE_LOG")
            .output()
            .unwrap();
        let printed = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{printed}");
        assert!(printed.contains("AJENO"), "{printed}");
        assert!(!printed.contains("PRIV_"), "{printed}");
    }

    /// A payload that panics when it is dropped, which `catch_unwind(..).ok()` does outside of its protection.
    struct Nasty;

    impl Drop for Nasty {
        fn drop(&mut self) {
            panic!("again");
        }
    }

    #[test]
    fn a_panic_payload_that_panics_when_dropped_is_contained() {
        assert!(contained(|| std::panic::panic_any(Nasty)).is_none());
    }

    // ---- what no reader can skip, and the clock -----------------------------------

    /// A computer that sleeps in the middle of a read, whether or not it already looked stuck.
    #[test]
    fn a_sleep_is_not_time_that_a_stuck_reader_failed() {
        for before in [5_000, 31_000] {
            let mut bench = Bench::new();
            bench.tool.finds(NOW);
            bench.run(NOW);
            let (release, gate) = channel::<()>();
            bench.tool.then(move || {
                let _ = gate.recv_timeout(HANG);
                Ok(None)
            });
            let asked = NOW + 1_000;
            for at in [asked, asked + before.min(30_000), asked + before] {
                bench.now = at;
                bench.advance();
            }
            let woke = asked + before + 600_000;
            bench.now = woke;
            bench.advance();
            assert_eq!(bench.status(), WORKS, "{before}");
            // awake, its minute goes on from where it was
            let end = woke + 60_000 - before;
            for at in [end.min(woke + 30_000) - 1, end - 1] {
                bench.now = at;
                bench.advance();
                assert_eq!(bench.status(), WORKS, "{before}");
            }
            if before == 5_000 {
                bench.now = end;
                bench.advance();
                assert_eq!(bench.status(), UNKNOWN);
                continue;
            }
            // the same read answering late is no second failure either
            release.send(()).unwrap();
            answers(&bench.inbox, 1);
            bench.advance();
            assert_eq!((bench.status(), bench.host.source.state), (WORKS, State::Stuck));
            bench.run(bench.now + 5_000);
            assert_eq!((bench.status(), bench.host.source.failing), (WORKS, None));
        }
    }

    #[test]
    fn a_read_that_fails_before_and_after_a_sleep_has_lost_its_status() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW).script().rest = || Err(Failure::Busy);
        bench.run(NOW + 3_000);
        bench.now = NOW + 600_000;
        bench.advance();
        assert_eq!(bench.status(), WORKS, "nobody has tried yet");
        answers(&bench.inbox, 1);
        bench.advance();
        assert_eq!(bench.status(), UNKNOWN);
    }

    /// The host has to publish too, and the sessions have to leave when they would have.
    #[test]
    fn a_clock_set_back_leaves_no_term_in_the_future() {
        const HOUR: i64 = 3_600_000;
        let life = life();
        let mut bench = Bench::new();
        bench.tool.finds(NOW);
        bench.run(NOW);
        bench.now = NOW - HOUR;
        // the cycle in which the worker sees it, and the read that was due a second later
        assert!(bench.advance().is_none());
        assert_eq!(bench.host.deadline(), NOW - HOUR + 1_000);
        bench.tool.finds(NOW - HOUR + 900);
        assert_eq!(bench.run(NOW - HOUR + 1_000).len(), 1, "it is published now, not an hour later");
        let removed = |deltas: Vec<Delta>| deltas.into_iter().flat_map(|delta| delta.sessions_removed).count();
        assert_eq!(removed(bench.run(NOW - HOUR + 900 + life - 1)), 0);
        assert_eq!(removed(bench.run(NOW - HOUR + 900 + life)), 1);

        // in the middle of a read, its 30 s and its minute move too
        let mut bench = Bench::new();
        bench.tool.finds(NOW);
        bench.run(NOW);
        let (_release, gate) = channel::<()>();
        bench.tool.then(move || {
            let _ = gate.recv();
            Ok(None)
        });
        bench.run_without_answer(NOW + 1_000);
        bench.now = NOW - HOUR;
        bench.advance();
        assert_eq!(bench.host.source.due(), NOW - HOUR + 30_000);
        for (after, expected) in [(30_000, WORKS), (59_999, WORKS), (60_000, UNKNOWN)] {
            bench.now = NOW - HOUR + after;
            bench.advance();
            assert_eq!(bench.status(), expected, "{after}");
        }
    }

    impl Bench {
        /// One cycle, in which a read is asked for that is not going to answer.
        fn run_without_answer(&mut self, now: i64) {
            self.now = now;
            self.advance();
            assert_eq!(self.host.source.asked, Some(now));
        }
    }

    /// One whose activity is of tomorrow. Its newest right hour is when its subagent began.
    const RIGHT: i64 = NOW - 4_000;
    fn ahead() -> Found {
        working("inventada", NOW + 86_400_000)
    }

    #[test]
    fn a_session_ahead_of_time_leaves_on_time_however_often_it_is_read() {
        static SWAP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let gone = RIGHT + life();
        let mut bench = Bench::new();
        bench.tool.script().rest = || {
            let mut found = ahead();
            // its agents come in another order each time
            if SWAP.fetch_xor(true, std::sync::atomic::Ordering::Relaxed) {
                found.sessions[0].agents.reverse();
            }
            Ok(Some(found))
        };
        bench.run(gone - 1);
        assert_eq!(bench.host.sessions[0].last_activity_at, RIGHT);
        assert!(bench.tool.reads() > 1_000);
        let removed: Vec<_> = bench.run(gone).into_iter().flat_map(|delta| delta.sessions_removed).collect();
        assert_eq!(removed, [ID]);
        assert!(bench.run(gone + 120_000).is_empty(), "nor does it come back");
    }

    fn life() -> i64 {
        let cfg = Config::default();
        cfg.stale_after_ms() + i64::from(cfg.active_window_minutes) * 60_000
    }

    #[test]
    fn a_dismissed_session_does_not_come_back_when_the_app_starts_again() {
        // with its hour a little ahead, as if it was written while it was read, and with one of tomorrow
        for found in [|| working("inventada", NOW + 30_000), ahead] {
            let mut dismissals = Dismissals::default();
            for (started, shown) in [(NOW, 1), (NOW + 5_000, 0), (NOW + 3_600_000, 0)] {
                let mut bench = Bench::new();
                bench.now = started;
                bench.tool.script().rest = || Err(Failure::Busy);
                bench.tool.then(move || {
                    let mut found = found();
                    found.sessions[0].status = SessionStatus::Idle;
                    Ok(Some(found))
                });
                bench.host.advance(started, &Config::default(), &mut dismissals);
                answers(&bench.inbox, 1);
                bench.host.advance(started, &Config::default(), &mut dismissals);
                assert_eq!(bench.host.sessions.len(), shown, "{}", started - NOW);
                if shown == 1 {
                    let (result, _) = bench.host.dismiss(ID, started, &mut dismissals);
                    assert_eq!(result, office_core::DismissResult::Dismissed);
                }
            }
        }
    }

    /// The clock goes back and is set right later, with a session that is active in front of the user. The reader has
    /// nothing new, gives everything again, or panics in the middle and starts over.
    #[test]
    fn a_clock_that_is_behind_takes_no_active_session_away() {
        const HOUR: i64 = 3_600_000;
        fn found(began: i64) -> Found {
            let mut found = working("inventada", NOW);
            found.sessions[0].started_at = began;
            for agent in &mut found.sessions[0].agents {
                (agent.started_at, agent.activity_since) = (began, began);
            }
            found.traces.clear();
            found
        }
        for (back, began) in [(120_000, NOW - 3 * HOUR), (86_400_000, NOW - HOUR)] {
            for case in 0..3 {
                let mut bench = Bench::new();
                bench.tool.then(move || Ok(Some(found(began))));
                bench.run(NOW);
                for step in 0..8 {
                    match case {
                        1 => drop(bench.tool.then(move || Ok(Some(found(began))))),
                        2 if step == 1 => drop(bench.tool.then(|| panic!("PRIV_")).then(move || Ok(Some(found(began))))),
                        _ => {}
                    }
                    // a cycle, and what is due after it
                    bench.now = NOW - back + step * 4_000;
                    bench.cycle();
                    bench.run(bench.now + 3_000);
                    let view = bench.host.sessions.first().expect("it was active a moment ago");
                    assert_eq!((view.last_activity_at, view.started_at), (NOW, began), "case {case}, step {step}");
                    assert_eq!(bench.status(), WORKS);
                    assert!(bench.tool.script().limit >= NOW + AHEAD_MS, "its hours are right for the reader too");
                }
                let made = bench.tool.script().made;
                assert_eq!(made, if case == 2 { 2 } else { 1 }, "a jump back makes no other reader");
                bench.tool.script().steps.clear();
                bench.now = NOW + 40_000;
                bench.tool.then(move || Ok(Some(found(began))));
                bench.cycle();
                assert_eq!((bench.host.sessions[0].last_activity_at, bench.status()), (NOW, WORKS));
                assert_eq!(bench.tool.script().made, made + 1, "the jump forward does");
            }
        }
    }

    /// The app began with the clock behind, so right hours looked wrong, and the reader has nothing new to say.
    #[test]
    fn what_looked_wrong_is_read_again_when_the_clock_is_set_right() {
        let mut bench = Bench::new();
        bench.now = NOW - 86_400_000;
        // a new reader gives everything the first time, like the real ones
        bench.tool.finds(NOW);
        bench.run(NOW - 86_400_000 + 5_000);
        assert!(bench.host.sessions.is_empty());
        bench.tool.finds(NOW);
        bench.now = NOW + 1_000;
        bench.cycle();
        assert_eq!((bench.status(), bench.tool.script().made), (WORKS, 2));
    }

    #[test]
    fn a_payload_that_panics_when_dropped_stops_neither_the_thread_nor_the_worker() {
        let mut bench = Bench::new();
        bench.tool.then(|| std::panic::panic_any(Nasty)).finds(NOW);
        bench.run(NOW);
        assert_eq!(bench.host.source.state, State::Panicked);
        bench.run(NOW + 1_000);
        assert_eq!(bench.status(), WORKS);
        assert_eq!(bench.tool.script().made, 2);
        let start = Apart::start(|| -> Fake { std::panic::panic_any(Nasty) }, Config::default(), channel().0);
        assert_eq!(start.tool(), "");
    }

    /// The filter has the data of the reader in its hands, so a panic of its own says nothing either.
    #[test]
    fn whatever_has_the_data_of_a_reader_is_silent_and_nothing_else_is() {
        let tool = Tool::new("inventada");
        let quiet = Arc::new(Mutex::new(Vec::new()));
        for _ in 0..2 {
            let quiet = quiet.clone();
            tool.then(move || {
                quiet.lock().unwrap().push(QUIET.get());
                Ok(Some(Found::default()))
            });
        }
        let ((ask, asks), slot) = (channel(), Slot::default());
        ask.send(NOW).unwrap();
        ask.send(NOW + 1).unwrap();
        drop(ask);
        let clean = |found: Found, _| {
            let mut quiet = quiet.lock().unwrap();
            quiet.push(QUIET.get());
            let second = quiet.len() == 4;
            drop(quiet);
            assert!(!second, "PRIV_");
            found
        };
        let states = Mutex::new(Vec::new());
        let answered = || states.lock().unwrap().push((QUIET.get(), matches!(*open(&slot), Some(Answer::Panicked))));
        serve(Fake(tool.clone()), tool.make(), &Config::default(), &asks, &slot, clean, answered);
        assert_eq!(*quiet.lock().unwrap(), [true; 4]);
        assert_eq!(*states.lock().unwrap(), [(false, false), (false, true)]);
    }

    #[test]
    fn a_lost_source_does_not_answer_what_nobody_answered() {
        let mut bench = Bench::new();
        let mut asked = Turns::default();
        asked.answer(NOW - 9_000, Some("qwen3:8b"));
        asked.end();
        asked.ask(NOW);
        let turns = asked.clone();
        bench.tool.then(move || {
            let mut found = working("inventada", NOW);
            found.traces.insert(ID.into(), Trace { turns: Some(turns), ..Trace::default() });
            Ok(Some(found))
        });
        bench.tool.script().rest = || Err(Failure::Busy);
        bench.run(NOW + 62_000);
        assert_eq!(bench.status(), UNKNOWN);
        let shown = bench.host.source.trace(ID).turns.unwrap();
        let (mut cut, mut ended) = (asked.clone(), asked);
        cut.cut();
        ended.end();
        assert_eq!(shown, cut);
        assert_ne!(shown, ended, "it would count as work of the model of before");
    }

    #[test]
    fn what_gets_to_the_worker_has_a_top() {
        let mut bench = Bench::new();
        bench.tool.then(|| {
            let mut found = Found::default();
            for n in 0..300 {
                let mut one = working("inventada", NOW - n);
                let mut view = one.sessions.remove(0);
                let agent = view.agents[1].clone();
                view.agents.extend((0..400).map(|m| AgentView { id: format!("a{m}"), description: Some("x".repeat(999)), ..agent.clone() }));
                view.id = format!("inventada:s{n}");
                found.traces.insert(view.id.clone(), one.traces.remove(ID).unwrap());
                found.sessions.push(view);
            }
            Ok(Some(found))
        });
        bench.advance();
        answers(&bench.inbox, 1);
        // before the worker touches it
        match &*open(&bench.host.source.slot) {
            Some(Answer::Read { found: Ok(Some(found)), .. }) => {
                assert_eq!((found.sessions.len(), found.traces.len(), found.sessions[0].id.as_str()), (64, 64, "inventada:s0"));
                assert!(found.sessions.iter().all(|view| view.agents.len() == 200 && view.agents[0].id == "main"));
                assert!(found.sessions.iter().flat_map(|view| &view.agents).all(|agent| agent.description.is_none()));
            }
            _ => panic!("no answer"),
        };
    }

    const CHILD_TEXT: &str = "AGENT_OFFICE_TEST_TEXT";
    const PRIV: &str = "PRIV_ texto de la charla";

    /// All the texts of a view, and of what comes with it. The core has a test for each field.
    fn talkative() -> Found {
        let mut found = working("inventada", NOW);
        let mut view = serde_json::to_value(found.sessions.remove(0)).unwrap();
        for field in ["title", "displayName", "project", "cwd", "gitBranch", "waitToolUseId", "placeId"] {
            view[field] = PRIV.into();
        }
        view["tool"]["label"] = PRIV.into();
        view["activeTeams"] = json!([PRIV]);
        view["wait"] = json!({"reason": "question", "since": NOW});
        view["waitDetail"] = json!({"kind": "tool", "tool": PRIV, "command": PRIV, "target": PRIV, "truncated": false});
        view["roleTotals"] = json!([{"key": PRIV, "calls": 1, "doneWorkedMs": 0, "countedTenths": 0, "tokensPartial": false, "skills": [PRIV]}]);
        view["launchedBy"] = json!({"sessionId": PRIV, "agentId": PRIV});
        view["tasks"] = json!({"source": "todo", "items": [{"id": PRIV, "subject": PRIV, "activeForm": PRIV, "status": "pending"}],
            "total": 1, "completed": 0, "inProgress": 0, "percent": 0, "more": 0, "partial": false, "updatedAt": NOW});
        for at in 0..2 {
            for field in ["description", "toolName", "target", "model", "modelVia", "askedModel"] {
                view["agents"][at][field] = PRIV.into();
            }
            view["agents"][at]["skills"] = json!([PRIV]);
            view["agents"][at]["role"] = json!({"key": PRIV, "label": PRIV, "color": PRIV, "team": PRIV, "room": PRIV, "plugin": PRIV});
        }
        view["agents"][1]["id"] = PRIV.into();
        view["agents"][1]["parentId"] = "PRIV_otro".into();
        let view: SessionView = serde_json::from_value(view).unwrap();
        let mut turns = Turns::default();
        turns.answer(NOW, Some(r"C:\PRIV_\x.gguf"));
        found.traces.insert(ID.into(), Trace { turns: Some(turns), branch: Some("PRIV_rama".into()), ..Trace::default() });
        found.folders.insert(ID.into(), Folder::new(PRIV).unwrap());
        let stray = SessionView { id: format!("inventada:{PRIV}"), ..view.clone() };
        found.sessions.extend([view, stray]);
        found
    }

    #[test]
    fn no_text_of_a_reader_leaves_the_app_nor_its_log() {
        if std::env::var_os(CHILD_TEXT).is_some() {
            let (tool, (wake, inbox)) = (Tool::new("inventada"), channel());
            tool.then(|| Ok(Some(talkative()))).script().rest = || Err(Failure::Unknown);
            let cfg = Config { claude_dir: std::env::temp_dir().join("agent-office-none"), ..Config::default() };
            let office = Office::new(cfg.clone(), Box::new(SystemProbe));
            let (mut book, mut sources) = (Book::local(), Sources::default());
            sources.add(tool.start(&wake), NOW);
            let mut sent = String::new();
            for now in [NOW, NOW + 2_000, NOW + 70_000] {
                let mut deltas = sources.advance(now, &cfg, &mut Dismissals::default());
                answers(&inbox, 1);
                deltas.extend(sources.advance(now + 200, &cfg, &mut Dismissals::default()));
                for delta in deltas {
                    let delta = placed(&mut book, &office, &sources, Some(delta), now).unwrap();
                    sent += &format!("{delta:?}{}", serde_json::to_string(&delta).unwrap());
                }
                let all = whole(&mut book, &office, &sources, now);
                assert_eq!((all.sessions.len(), all.places.len(), all.places[0].legs.len()), (1, 1, 1));
                sent += &format!("{all:?}{}", serde_json::to_string(&all).unwrap());
            }
            assert!(!sent.contains("PRIV"), "{sent}");
            assert!(sent.contains("sessionsUpserted") && sent.contains(ID));
            return;
        }
        let logs = std::env::temp_dir().join(format!("agent-office-apart-text-{}", std::process::id()));
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["worker::apart::tests::no_text_of_a_reader_leaves_the_app_nor_its_log", "--exact", "--nocapture"])
            .envs([(CHILD_TEXT, "1"), ("AGENT_OFFICE_LOG", "debug")])
            .env("LOCALAPPDATA", &logs)
            .output()
            .unwrap();
        let file = std::fs::read_to_string(logs.join("agent-office/agent-office.log")).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&logs);
        let printed = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{printed}");
        assert!(file.contains("source inventada rejected=1") && file.contains("source inventada Failed(Unknown)"), "{file}");
        assert!(!file.contains("PRIV") && !printed.contains("PRIV"), "{printed}");
    }

    /// How many, and only when that changes. The whole line is looked at, so it has nothing else.
    #[test]
    fn the_log_says_how_many_sessions_have_no_data() {
        const CHILD_UNREAD: &str = "AGENT_OFFICE_TEST_UNREAD";
        if std::env::var_os(CHILD_UNREAD).is_some() {
            let mut bench = Bench::new();
            for unread in [0, 2, 2, 0] {
                bench.tool.then(move || Ok(Some(Found { unread, ..working("inventada", NOW) })));
            }
            bench.run(NOW + 4_000);
            assert_eq!((bench.tool.reads(), bench.status()), (5, WORKS), "it is no failure");
            return;
        }
        let logs = std::env::temp_dir().join(format!("agent-office-apart-unread-{}", std::process::id()));
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["worker::apart::tests::the_log_says_how_many_sessions_have_no_data", "--exact", "--nocapture"])
            .envs([(CHILD_UNREAD, "1"), ("AGENT_OFFICE_LOG", "debug")])
            .env("LOCALAPPDATA", &logs)
            .output()
            .unwrap();
        let file = std::fs::read_to_string(logs.join("agent-office/agent-office.log")).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&logs);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stdout));
        // each line begins with its hour
        let said: Vec<_> = file.lines().filter_map(|line| Some(line.split_once(' ')?.1)).collect();
        assert_eq!(said, ["source inventada unread=2", "source inventada unread=0"]);
    }

    // ---- the sessions of before ------------------------------------------------------

    /// A linked worktree in a folder of its own, that goes when this is dropped.
    struct Tree(std::path::PathBuf);

    impl Tree {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("agent-office-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join(".git"), "gitdir: ../repo/.git/worktrees/relevo\n").unwrap();
            Self(path)
        }

        fn folder(&self) -> Folder {
            Folder::new(self.0.to_str().unwrap()).unwrap()
        }

        fn before(&self, native: &str, at: i64) -> Past {
            past(ToolView::new("inventada", "Inventada", &[]), native, self.folder(), at - 1_000, at, Some("qwen3:8b".into()))
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Says how many times it was looked at. It has nothing, like the folders of Claude and Codex here.
    struct Empty(Arc<std::sync::atomic::AtomicUsize>);

    impl Shelf for Empty {
        fn list(&self, _: &[Folder], _: i64) -> Listing {
            self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Box::new(std::iter::empty())
        }

        fn file_bytes(&self) -> usize {
            0
        }

        fn head(&self, _: &std::path::Path) -> (Option<Past>, usize) {
            (None, 0)
        }

        fn rest(&self, _: &std::path::Path, _: &mut Past) -> usize {
            0
        }
    }

    /// The worker with a tool that has a live session in the worktree, and the one that is looked at.
    struct Way {
        tree: Tree,
        tool: Tool,
        inbox: Receiver<WorkerMsg>,
        sources: Sources,
        office: Office,
        book: Book,
        history: History,
        /// How many times the other shelf was looked at.
        listed: Arc<std::sync::atomic::AtomicUsize>,
        now: i64,
    }

    impl Way {
        fn new(name: &str) -> Self {
            let (tree, tool, live) = (Tree::new(name), Tool::new("inventada"), Tool::new("viva"));
            let mut found = working("viva", NOW);
            found.folders.insert("viva:ses_01".into(), tree.folder());
            live.then(move || Ok(Some(found)));
            let (wake, inbox) = channel();
            let (mut sources, mut history, listed) = (Sources::default(), History::default(), Arc::default());
            history.set_clock(|| 0);
            history.add(Empty(Arc::clone(&listed)));
            sources.add(live.start(&wake), NOW);
            add_apart(&mut sources, &mut history, tool.start(&wake), NOW);
            let cfg = Config { claude_dir: std::env::temp_dir().join("agent-office-none"), ..Config::default() };
            let office = Office::new(cfg, Box::new(SystemProbe));
            Self { tree, tool, inbox, sources, office, book: Book::local(), history, listed, now: NOW }
        }

        fn offers(&self, past: Vec<Past>) {
            self.tool.then(move || Ok(Some(Found { past: Some(past), ..Found::default() })));
        }

        /// A read of both, at its hour, and what there is to look for up to its end. It returns every delta that is sent.
        fn turn(&mut self) -> Vec<Delta> {
            let cfg = Config::default();
            let mut sent = Vec::new();
            for step in 0..2 {
                for delta in self.sources.advance(self.now + step * 200, &cfg, &mut Dismissals::default()) {
                    sent.extend(placed(&mut self.book, &self.office, &self.sources, Some(delta), self.now));
                }
                if step == 0 {
                    answers(&self.inbox, 2);
                }
            }
            for n in 0..100 {
                if self.history.deadline(&self.book).is_none() {
                    // the retry after a failure is late by then too
                    self.now += 70_000;
                    return sent;
                }
                sent.extend(self.history.step(&mut self.book, self.office.dismissals(), self.now + 200 + n * 20));
            }
            panic!("it is looked for again and again");
        }

        fn legs(&mut self) -> Vec<String> {
            let mut all = whole(&mut self.book, &self.office, &self.sources, self.now);
            assert_eq!(all.places.len(), 1);
            all.places.remove(0).legs.into_iter().map(|leg| leg.session_id).collect()
        }

        fn listed(&self) -> usize {
            self.listed.load(std::sync::atomic::Ordering::Relaxed)
        }
    }

    /// The first good read comes after a failure, when it is installed, or without them yet.
    #[test]
    fn what_a_reader_offers_late_is_looked_for_once() {
        type First = fn() -> Read;
        let firsts: [(&str, First); 4] = [
            ("damaged", || Err(Failure::Damaged)),
            ("absent", || Err(Failure::Absent)),
            ("panic", || panic!("PRIV_")),
            ("some", || Ok(Some(Found::default()))),
        ];
        for (case, first) in firsts {
            let mut way = Way::new(&format!("late-{case}"));
            way.tool.then(first);
            way.turn();
            assert_eq!((way.legs(), way.listed()), (vec!["viva:ses_01".into()], 1), "{case}");
            assert_eq!(way.history.deadline(&way.book), None, "nobody stays awake for it");
            way.offers(vec![way.tree.before("ses_old", NOW - 86_400_000)]);
            let sent = way.turn();
            assert_eq!((sent.len(), sent[0].places_upserted.len(), sent[0].sessions_upserted.len()), (1, 1, 0), "{case}");
            assert_eq!(way.legs(), ["inventada:ses_old", "viva:ses_01"], "{case}");
            // others that it finds later say nothing to a task that was looked for, nor to the window
            for n in 0..3 {
                way.offers(vec![way.tree.before(&format!("ses_{n}"), NOW - 3_600_000)]);
                assert!(way.turn().is_empty(), "{case}");
            }
            assert_eq!((way.legs().len(), way.listed()), (2, 1), "{case}");
        }
    }

    /// What it says of a session that is shown is for when it leaves, which can be by time alone.
    #[test]
    fn a_session_is_offered_once_it_is_not_shown() {
        let tree = Tree::new("shown");
        let mut bench = Bench::new();
        let past = vec![tree.before("ses_01", NOW), tree.before("ses_02", NOW - 86_400_000)];
        bench.tool.then(move || Ok(Some(Found { past: Some(past), ..working("inventada", NOW) })));
        let shelf = bench.host.source.shelf();
        let keys = || shelf.list(&[], 0).flatten().map(|file| file.path.to_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert!(!shelf.is_ready());
        bench.run(NOW + life() - 1);
        assert_eq!(keys(), ["inventada:ses_02"]);
        bench.run(NOW + life());
        assert_eq!(keys(), ["inventada:ses_01", "inventada:ses_02"]);
        // it fails: what is known stays. It is taken away: nothing does
        bench.tool.script().rest = || Err(Failure::Busy);
        bench.run(NOW + life() + 100_000);
        assert_eq!(keys().len(), 2);
        bench.tool.script().rest = || Err(Failure::Absent);
        bench.run(NOW + life() + 200_000);
        assert!(!shelf.is_ready() && keys().is_empty());
    }

    /// Nothing of what is offered is a text, neither in what is sent nor in the log.
    #[test]
    fn no_text_of_what_is_offered_leaves_the_app() {
        const CHILD_PAST: &str = "AGENT_OFFICE_TEST_PAST";
        if std::env::var_os(CHILD_PAST).is_some() {
            let mut way = Way::new("PRIV_tree");
            let good = way.tree.before("ses_old", NOW - 9_000);
            let tag = ToolTag { id: PRIV.into(), label: PRIV.into() };
            let past = vec![
                Past { model: Some(PRIV.into()), tool: tag, ..good.clone() },
                Past { id: format!("inventada:{PRIV}"), ..good.clone() },
                Past { id: "viva:PRIV_ajena".into(), ..good.clone() },
                Past { id: "inventada:PRIV_ahead".into(), worked_at: Some(NOW + 86_400_000), ..good },
            ];
            way.offers(past);
            let sent = way.turn();
            let all = whole(&mut way.book, &way.office, &way.sources, way.now);
            let legs: Vec<_> = all.places[0].legs.iter().map(|leg| (leg.session_id.as_str(), leg.tool.label.as_str())).collect();
            assert_eq!(legs, [("inventada:ses_old", "Inventada"), ("viva:ses_01", "Inventada")]);
            // the name of the worktree is shown, so it does not count
            let name = way.tree.0.file_name().unwrap().to_str().unwrap();
            let text = format!("{sent:?}{all:?}{}{}", serde_json::to_string(&sent).unwrap(), serde_json::to_string(&all).unwrap());
            assert!(text.contains(name) && !text.replace(name, "").contains("PRIV"), "{text}");
            return;
        }
        let logs = std::env::temp_dir().join(format!("agent-office-apart-past-{}", std::process::id()));
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["worker::apart::tests::no_text_of_what_is_offered_leaves_the_app", "--exact", "--nocapture"])
            .envs([(CHILD_PAST, "1"), ("AGENT_OFFICE_LOG", "debug")])
            .env("LOCALAPPDATA", &logs)
            .output()
            .unwrap();
        let file = std::fs::read_to_string(logs.join("agent-office/agent-office.log")).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&logs);
        let printed = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{printed}");
        assert!(!file.contains("PRIV") && !printed.contains("PRIV"), "{file}{printed}");
    }

    #[test]
    fn a_clock_that_jumps_back_and_forth_leaves_the_reads_going() {
        let mut bench = Bench::new();
        bench.tool.script().rest = || Ok(Some(working("inventada", NOW - 1_000)));
        bench.run(NOW);
        let mut now = NOW;
        for jump in [-5, -3_600_000, 3_600_000, -1, -86_400_000, 86_400_005, -7_200_000, 7_200_000] {
            now += jump;
            let reads = bench.tool.reads();
            bench.now = now;
            bench.advance();
            // a jump forward finds a read that is due, and it is answered at once
            if bench.host.source.asked.is_some() {
                answers(&bench.inbox, 1);
                bench.advance();
            }
            now += 3_000;
            bench.run(now);
            assert!(bench.tool.reads() > reads + 1, "{jump}");
            assert_eq!(bench.host.source.failing, None, "{jump}");
        }
    }

    /// A reader with nothing new gives nothing, so what the clock cut is not found again.
    #[test]
    fn a_clock_behind_for_a_moment_does_not_take_active_sessions_out() {
        let mut bench = Bench::new();
        bench.tool.finds(NOW);
        bench.run(NOW);
        bench.now = NOW - 86_400_000;
        bench.advance();
        bench.run(bench.now + 5_000);
        bench.now = NOW + 10_000;
        bench.advance();
        bench.run(NOW + 12_000);
        assert_eq!(bench.host.sessions.len(), 1, "it was active 12 s ago");
    }
}
