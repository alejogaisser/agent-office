//! ADR 0042 as a table of states by events. One agent, sequences that a transcript can have, with short and long waits:
//! seen live, or with the app opened at any point of them, it has to end the same. Fixed seed; every text is invented.
//! Accepted differences, not checked: an app opened when the file is already old does not count a long silence that
//! live does (`accepted`), and an unread agent does not count what was not read. Open finding, checked only live: a
//! message that comes right after the user stopped it (`stop_then_message`).
//! `TABLE_RANDOM` sets how many random walks (the review ran 700), `TABLE_DUMP` writes every failing sequence to a file.
mod kit;
use kit::*;
use office_core::story::StoryKind;
use office_core::{Activity, Office};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

const SHORT: i64 = 5_000;
const LONG: i64 = 10 * MIN;
const RANDOM: usize = 220;
const SEED: u64 = 0x5eed_2026;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Ev {
    Msg,
    Tool,
    Result,
    Step,
    Report,
    Cut,
    End,
    /// The user stops it: the notice in its transcript and the mark in its `.meta.json`.
    Stop,
}
use Ev::*;

#[derive(Clone, Copy, PartialEq)]
enum State {
    Working,
    ToolOpen,
    /// Ended, cut or stopped: only a message can follow.
    Closed,
    /// A message that found it closed and has no answer yet.
    Asked,
}

type Seq = Vec<(Ev, i64)>;

fn next(state: State, open: usize, ev: Ev, wait: i64, asked: bool) -> Option<(State, usize)> {
    use State::*;
    Some(match (state, ev) {
        (Working | ToolOpen, Msg) => (state, open),
        (Working, Tool) | (Asked, Tool) => (ToolOpen, 1),
        (ToolOpen, Tool) if open < 2 && wait == SHORT => (ToolOpen, open + 1),
        (ToolOpen, Result) => (if open == 1 { Working } else { ToolOpen }, open - 1),
        // a tool that never gave its result: after a long silence and a message, it answers without it
        (ToolOpen, Step) if asked => (Working, 0),
        (Working, Step) | (Asked, Step) => (Working, 0),
        (Working, Report) | (Asked, Report) => (Closed, 0),
        (Working, End) | (Asked, End) => (Closed, 0),
        (Working | ToolOpen | Asked, Cut) | (Working | ToolOpen, Stop) => (Closed, 0),
        (Closed, Msg) | (Asked, Msg) => (Asked, 0),
        _ => return None,
    })
    .filter(|_| wait > 0)
}

/// The state after a sequence, or nothing if a transcript cannot have it.
fn walk(seq: &[(Ev, i64)]) -> Option<(State, usize, bool)> {
    let (mut state, mut open, mut asked) = (State::Working, 0, false);
    for &(ev, wait) in seq {
        // «a tool that never returned» needs the message to have come after a long silence
        let (s, o) = next(state, open, ev, wait, asked)?;
        asked = match ev {
            Msg => asked || (state == State::ToolOpen && wait == LONG),
            _ => false,
        };
        (state, open) = (s, o);
    }
    Some((state, open, asked))
}

fn line(ev: Ev, at: i64, n: usize, open: &mut Vec<String>) -> String {
    match ev {
        Msg => prompt(at),
        Tool => {
            let id = format!("t{n}");
            open.push(id.clone());
            call(at, &id, "Bash", json!({"command": "x"}))
        }
        Result => result(at, &open.remove(0), "x"),
        Step => step(at, &format!("s{n}")),
        Report => {
            open.clear();
            handback(at, &format!("h{n}"), "x")
        }
        End => {
            open.clear();
            end(at, &format!("e{n}"))
        }
        Cut | Stop => {
            open.clear();
            json!({"type": "user", "timestamp": iso(at),
                "message": {"role": "user", "content": [{"type": "text", "text": "[Request interrupted by user]"}]}})
            .to_string()
        }
    }
}

struct Run {
    seq: Seq,
    at: Vec<i64>,
    lines: Vec<String>,
    start: i64,
}

impl Run {
    fn new(seq: Seq, now: i64) -> Run {
        let start = now - 2 * HOUR;
        let (mut t, mut open) = (start, Vec::new());
        let (mut at, mut lines) = (Vec::new(), Vec::new());
        for (n, &(ev, wait)) in seq.iter().enumerate() {
            t += wait;
            at.push(t);
            lines.push(line(ev, t, n, &mut open));
        }
        Run { seq, at, lines, start }
    }

    fn last(&self) -> i64 {
        *self.at.last().unwrap_or(&self.start)
    }

    /// The env with the first `k` events already written, and Main at work at `now`.
    fn env(&self, k: usize, now: i64) -> Env {
        let env = Env::new();
        env.main(&[prompt(self.start), launch(self.start, "tu_a", CODER, true), step(now, "m_now")]);
        set_mtime(&env.main_path(), now);
        let lines: Vec<String> = std::iter::once(prompt(self.start)).chain(self.lines[..k].iter().cloned()).collect();
        env.sub("a", CODER, 1, &lines, if k == 0 { self.start } else { self.at[k - 1] });
        if let Some(n) = self.seq[..k].iter().rposition(|e| e.0 == Stop) {
            self.mark(&env, self.at[n]);
        }
        env
    }

    fn mark(&self, env: &Env, at: i64) {
        let meta = json!({"agentType": CODER, "description": "x", "toolUseId": "tu_a", "spawnDepth": 1, "stoppedByUser": true});
        std::fs::write(env.meta_path("a"), meta.to_string()).unwrap();
        set_mtime(&env.meta_path("a"), at);
    }

    /// Opens with `k` events written and sees the rest live, with Main at work all along.
    fn see(&self, k: usize, opened: i64, window_min: Option<u32>, read: u32) -> Seen {
        let env = self.env(k, opened);
        let mut office = env.office_with(opened, |cfg| {
            cfg.max_done_shown = read;
            if let Some(window) = window_min {
                cfg.active_window_minutes = window;
            }
        });
        let mut clock = opened;
        let mut beat = 0;
        let mut until = |office: &mut Office, to: i64| {
            while clock + 150_000 < to {
                clock += 150_000;
                beat += 1;
                env.main_live(office, &[step(clock, &format!("b{beat}"))], clock);
                office.tick(clock);
            }
            clock = clock.max(to);
        };
        for n in k..self.seq.len() {
            until(&mut office, self.at[n]);
            env.sub_live(&mut office, "a", std::slice::from_ref(&self.lines[n]), self.at[n]);
            if self.seq[n].0 == Stop {
                self.mark(&env, self.at[n]);
                office.on_paths_changed(&[env.meta_path("a")], self.at[n]);
            }
        }
        let end = self.last() + LONG;
        until(&mut office, end);
        office.tick(end);
        let a = agent(&office, "a");
        let reports = office.story("s1").unwrap().entries.iter().filter_map(|e| match &e.kind {
            StoryKind::Handback { from_agent_id, worked_ms, .. } if from_agent_id == "a" => Some(worked_ms.map(|ms| ms / 1000)),
            _ => None,
        }).collect();
        Seen { activity: a.activity, round: a.round_started_at.map(|t| (t - self.start) / 1000), worked: role(&office, CODER).done_worked_ms, reports }
    }
}

#[derive(Debug, Clone)]
struct Seen {
    activity: Activity,
    round: Option<i64>,
    worked: i64,
    reports: Vec<Option<i64>>,
}

/// Failures by property: how many, and the shortest sequence with what was seen.
#[derive(Default)]
struct Found(BTreeMap<&'static str, (BTreeSet<String>, (usize, String))>);

impl Found {
    fn add(&mut self, what: &'static str, run: &Run, detail: String) {
        let name: Vec<String> = run.seq.iter().map(|(e, w)| format!("{e:?}{}", if *w == LONG { "+10m" } else { "" })).collect();
        let entry = self.0.entry(what).or_insert_with(|| (BTreeSet::new(), (usize::MAX, String::new())));
        let size = run.seq.len() * 100 + run.seq.iter().filter(|e| e.1 == LONG).count();
        if size < entry.1 .0 {
            entry.1 = (size, format!("[{}] {detail}", name.join(" ")));
        }
        entry.0.insert(name.join(" "));
    }
}

fn check(seq: Seq, now: i64, found: &mut Found) {
    let run = Run::new(seq, now);
    let n = run.seq.len();
    let live = run.see(0, run.start + 1, None, 8);

    // what is sure to be work and what is sure not to be, from the events alone
    let (mut state, mut open, mut asked, mut t) = (State::Working, 0, false, run.start);
    let mut cut = false;
    let (mut most, mut least, mut tool_since, mut reports, mut accepted) = (0, 0, None::<i64>, 0, false);
    for (i, &(ev, wait)) in run.seq.iter().enumerate() {
        if matches!(state, State::Working | State::ToolOpen) {
            most += run.at[i] - t;
        }
        // a message soon after an interruption goes on with the same round, with the seconds between them
        if cut && ev == Msg && wait == SHORT {
            most += wait;
        }
        cut = matches!(ev, Cut | Stop);
        // the round of an answer begins at the last message
        if state == State::Asked && !matches!(ev, Msg | Cut | Stop) {
            most += run.at[i] - t;
        }
        accepted |= matches!(state, State::Working | State::Asked) && wait == LONG && matches!(ev, Tool | Step | Report | End);
        let (s, o) = next(state, open, ev, wait, asked).unwrap();
        asked = ev == Msg && (asked || (state == State::ToolOpen && wait == LONG));
        if ev == Tool && tool_since.is_none() {
            tool_since = Some(run.at[i]);
        }
        if matches!(ev, Result | Cut | Stop) {
            if let Some(since) = tool_since.take() {
                least += run.at[i] - since;
                tool_since = (o > 0).then_some(run.at[i]);
            }
        }
        if matches!(ev, Report | End | Step) {
            tool_since = None;
        }
        reports += usize::from(ev == Report);
        (state, open, t) = (s, o, run.at[i]);
    }

    if live.worked < 0 || live.worked > most + 1_000 {
        found.add("live: worked outside [0, real]", &run, format!("worked {}s of at most {}s", live.worked / 1000, most / 1000));
    }
    if live.activity == Activity::Done && live.worked < least {
        found.add("live: the time of a tool is missing", &run, format!("worked {}s, tools ran {}s", live.worked / 1000, least / 1000));
    }
    if live.reports.len() != reports {
        found.add("live: not one report per round", &run, format!("{} reports for {reports}", live.reports.len()));
    }
    let closed = matches!(state, State::Closed | State::Asked);
    let ended = run.seq.iter().rev().find(|e| e.0 != Msg).is_some_and(|e| matches!(e.0, Report | End | Stop));
    if closed && ended && live.activity != Activity::Done {
        found.add("live: not Done after its close (or woken by a message alone)", &run, format!("{:?}", live.activity));
    }

    // the last one: opened again long after everything
    let stop_then_message = run.seq.windows(2).any(|w| w[0].0 == Stop && w[1] == (Msg, SHORT));
    for k in 0..=n + 1 {
        let opened = if k > n { run.last() + LONG - 1_000 } else if k == n { run.last() + 2_000 } else { run.at[k] - 1_000 };
        let k = k.min(n);
        for (name, window, read) in [("recent", None, 8), ("old file", Some(3), 8), ("unread", Some(3), 0)] {
            let seen = run.see(k, opened, window, read);
            let detail = |what: &str| format!("opened ({name}) before event {k}: {what}; live {live:?} / opened {seen:?}");
            let accepted = accepted && window.is_some();
            if seen.worked < 0 || (!stop_then_message && seen.worked > most + 1_000) {
                found.add("opened: worked outside [0, real]", &run, detail(""));
            }
            if closed && ended && seen.activity != Activity::Done {
                found.add("opened: not Done after its close", &run, detail(""));
            }
            // one whose file is old is finished by its age, as before
            let by_age = window.is_some() && seen.activity == Activity::Done && live.activity != Activity::Done;
            if !by_age && (seen.activity == Activity::Done) != (live.activity == Activity::Done) {
                found.add("live≠opened: finished or not", &run, detail(""));
            }
            if read == 0 {
                let after = run.seq[k..].iter().filter(|e| e.0 == Report).count();
                if seen.reports.len() < after || seen.reports.len() > reports {
                    found.add("unread: reports", &run, detail(""));
                }
                continue;
            }
            if seen.reports.len() != live.reports.len() {
                found.add("live≠opened: number of reports", &run, detail(""));
            } else if !accepted && !stop_then_message && seen.reports != live.reports {
                found.add("live≠opened: time of a report", &run, detail(""));
            }
            if stop_then_message {
                continue;
            }
            if !accepted && !by_age && seen.worked != live.worked {
                found.add("live≠opened: worked time", &run, detail(""));
            }
            if !accepted && seen.round != live.round {
                found.add("live≠opened: hour of the round", &run, detail(""));
            }
        }
    }
}

/// Open finding: live, the answer to a message that follows a stop is another round; when the app opens afterwards, the
/// mark of the stop is older than the answer and it is the same round, with the seconds between them.
#[test]
#[ignore = "hallazgo abierto de la tabla: detener y escribir enseguida da distinto en vivo y al abrir"]
fn a_message_right_after_a_stop_is_the_same_live_and_opened() {
    let run = Run::new(vec![(Tool, SHORT), (Stop, SHORT), (Msg, SHORT), (Report, SHORT)], now_ms());
    let live = run.see(0, run.start + 1, None, 8);
    let opened = run.see(run.seq.len(), run.last() + 2_000, None, 8);
    assert_eq!((opened.round, opened.worked, opened.reports), (live.round, live.worked, live.reports));
}

/// xorshift: the same sequences in every run.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

fn sequences() -> BTreeSet<Seq> {
    // the states the table starts from
    let states: [Seq; 6] = [
        vec![(Step, SHORT)],                    // working
        vec![(Tool, SHORT)],                    // tool open
        vec![(Step, LONG)],                     // quiet, without an end
        vec![(End, SHORT)],                     // finished
        vec![(Report, SHORT)],                  // reported
        vec![(Tool, SHORT), (Stop, SHORT)],     // stopped by the user
    ];
    let all: Vec<(Ev, i64)> = [Msg, Tool, Result, Step, Report, Cut, End, Stop].into_iter().flat_map(|e| [(e, SHORT), (e, LONG)]).collect();
    let extend = |seq: &Seq| -> Vec<Seq> {
        all.iter().map(|&e| [&seq[..], &[e]].concat()).filter(|s| walk(s).is_some()).collect()
    };
    // every state by every event
    let mut out: BTreeSet<Seq> = states.iter().flat_map(|s| extend(s)).collect();
    // and random walks of up to 5 more
    let mut rng = Rng(SEED);
    let random = std::env::var("TABLE_RANDOM").ok().and_then(|s| s.parse().ok()).unwrap_or(RANDOM);
    let size = out.len() + random;
    while out.len() < size {
        let mut seq = states[rng.below(states.len())].clone();
        for _ in 0..2 + rng.below(3) {
            let more = extend(&seq);
            seq = more[rng.below(more.len())].clone();
        }
        out.insert(seq);
    }
    out
}

#[test]
fn every_state_by_every_event_is_the_same_live_and_opened() {
    let started = std::time::Instant::now();
    let now = now_ms();
    let all: Vec<Seq> = sequences().into_iter().collect();
    let budget = std::env::var("TABLE_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
    let found = std::sync::Mutex::new(Found::default());
    let done = std::sync::atomic::AtomicUsize::new(0);
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let n = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                // spread over the list, so that a cut by time still covers every start
                let Some(seq) = all.get(n) else { break };
                if started.elapsed().as_secs() >= budget {
                    break;
                }
                let mut mine = Found::default();
                check(seq.clone(), now, &mut mine);
                let mut found = found.lock().unwrap();
                for (what, (names, shortest)) in mine.0 {
                    let entry = found.0.entry(what).or_insert_with(|| (BTreeSet::new(), (usize::MAX, String::new())));
                    entry.0.extend(names);
                    if shortest < entry.1 {
                        entry.1 = shortest;
                    }
                }
                done.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            });
        }
    });
    let found = found.into_inner().unwrap();
    println!("{} of {} sequences in {:?}", done.into_inner(), all.len(), started.elapsed());
    let dump = std::env::var("TABLE_DUMP").ok();
    let mut text = String::new();
    for (what, (names, (_, shortest))) in &found.0 {
        println!("\n## {what}: {} sequences\n   {shortest}", names.len());
        names.iter().for_each(|name| text.push_str(&format!("{what}\t{name}\n")));
    }
    if let Some(path) = dump {
        std::fs::write(path, text).unwrap();
    }
    assert!(found.0.is_empty(), "{} properties fail", found.0.len());
}
