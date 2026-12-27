//! A session that closed in the middle of a tool comes back without a process: nothing of it is at work until it shows
//! new activity, or a process has it again. Its agents end only with the process they were in.
mod kit;

use kit::*;
use office_core::{Activity, DismissResult, Office, ProcessProbe, SessionSource, SessionStatus, StaleReason};
use serde_json::json;
use std::path::PathBuf;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn registry(env: &Env, pid: u32, status: &str, started_at: i64) -> PathBuf {
    let dir = env.root.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{pid}.json"));
    let entry = json!({"pid": pid, "sessionId": "s1", "cwd": "C:\\q", "status": status, "startedAt": started_at, "updatedAt": started_at});
    std::fs::write(&path, entry.to_string()).unwrap();
    path
}

/// The pids that are alive.
#[derive(Clone, Default)]
struct Pids(Arc<Mutex<HashSet<u32>>>);

impl Pids {
    fn of(pids: &[u32]) -> Pids {
        Pids(Arc::new(Mutex::new(pids.iter().copied().collect())))
    }

    fn end(&self, pid: u32) {
        self.0.lock().unwrap().remove(&pid);
    }
}

impl ProcessProbe for Pids {
    fn is_alive(&self, pid: u32, _: Option<u64>) -> bool {
        self.0.lock().unwrap().contains(&pid)
    }
}

fn office(env: &Env, pids: &Pids, now: i64) -> Office {
    let cfg = office_core::Config { claude_dir: env.root.clone(), ..Default::default() };
    let mut office = Office::new(cfg, Box::new(pids.clone()));
    office.initial_scan(now);
    office
}

/// A session with those last lines, whose process left: closed, out of the window, and found again in the next scan.
fn closed(env: &Env, last: &[String], now: i64) -> (Office, i64) {
    closed_in(env, last, now, &Pids::of(&[8, 9]))
}

fn closed_in(env: &Env, last: &[String], now: i64, pids: &Pids) -> (Office, i64) {
    env.main(&[prompt(now - 2 * MIN)]);
    env.main(last);
    set_mtime(&env.main_path(), now - MIN);
    let entry = registry(env, 8, "busy", now - HOUR);
    let mut office = office(env, pids, now);
    assert_eq!(session(&office).source, SessionSource::Registry);
    std::fs::remove_file(&entry).unwrap();
    office.on_paths_changed(&[entry], now + 1_000);
    assert_eq!(session(&office).status, SessionStatus::Closed);
    office.tick(now + 32_000);
    assert!(office.snapshot().sessions.is_empty(), "past its grace");
    office.poll(now + 50_000);
    (office, now + 50_000)
}

fn nobody_works(office: &Office, now: i64) {
    let s = session(office);
    assert_eq!((s.status, s.wait, s.stale), (SessionStatus::Idle, None, Some(StaleReason::NoProcess)));
    assert!(s.agents.iter().all(|agent| !agent.activity.is_working()));
    assert_eq!(office.can_dismiss("s1", now), DismissResult::Dismissed);
}

#[test]
fn it_does_not_come_back_at_work() {
    let now = now_ms();
    let question = json!({"questions": [{"question": "x?", "options": [{"label": "a"}, {"label": "b"}]}]});
    for last in [bash(now - MIN, "b"), step(now - MIN, "m1"), call(now - MIN, "q", "AskUserQuestion", question)] {
        let env = Env::new();
        let (mut office, at) = closed(&env, &[last], now);
        nobody_works(&office, at);
        office.poll(at + MIN);
        nobody_works(&office, at + MIN);
        // someone goes on with it, with no registry
        env.main_live(&mut office, &[prompt(at + 2 * MIN), bash(at + 2 * MIN, "b2")], at + 2 * MIN);
        assert_eq!(session(&office).status, SessionStatus::Working);
    }
}

const START: &str = "Async agent launched successfully.";

/// Main has a tool open, and an agent in the background has one of 20 minutes.
fn with_agent(env: &Env, now: i64) -> [String; 3] {
    env.sub("a", CODER, 1, &[prompt(now - 25 * MIN), bash(now - 20 * MIN, "s")], now - 20 * MIN);
    [launch(now - 25 * MIN, "tu_a", CODER, true), result(now - 25 * MIN + 100, "tu_a", START), bash(now - MIN, "b")]
}

/// The process died: its agent too.
#[test]
fn neither_does_its_agent() {
    let now = now_ms();
    let (env, pids) = (Env::new(), Pids::of(&[8]));
    let last = with_agent(&env, now);
    let (mut office, at) = closed_in(&env, &last, now, &pids);
    assert_eq!(agent(&office, "a").activity, Activity::Running, "its process has another session now");
    pids.end(8);
    office.tick(at + 1_000);
    nobody_works(&office, at + 1_000);
    // it was not over: what it does later counts
    env.sub_live(&mut office, "a", &[bash(at + MIN, "s2")], at + MIN);
    assert_eq!(agent(&office, "a").activity, Activity::Running);
}

/// `/clear`: the process goes on with another session, and the agent of this one with its long tool.
#[test]
fn the_agent_of_a_live_process_goes_on() {
    let now = now_ms();
    let (env, pids) = (Env::new(), Pids::of(&[8, 9]));
    let last = with_agent(&env, now);
    let (mut office, at) = closed_in(&env, &last, now, &pids);
    let at_rest = |office: &Office| {
        assert_eq!(agent(office, "main").activity, Activity::Sleeping, "Main ended");
        assert_eq!((agent(office, "a").activity, session(office).status), (Activity::Running, SessionStatus::Working));
    };
    at_rest(&office);
    office.poll(at + 5 * MIN);
    at_rest(&office);
    // another process takes the session, and the first one is still there
    let entry = registry(&env, 9, "idle", at + 5 * MIN);
    office.on_paths_changed(&[entry], at + 5 * MIN + 1_000);
    at_rest(&office);
    pids.end(8);
    office.tick(at + 6 * MIN);
    assert_eq!((agent(&office, "a").activity, session(&office).status), (Activity::Done, SessionStatus::Idle));
}

/// The process of before ends while the app sees the session in another one.
#[test]
fn what_main_was_doing_in_the_process_of_before_is_over() {
    let now = now_ms();
    let question = json!({"questions": [{"question": "x?", "options": [{"label": "a"}, {"label": "b"}]}]});
    for last in [bash(now - MIN, "b"), step(now - MIN, "m1"), call(now - MIN, "q", "AskUserQuestion", question)] {
        // nobody saw the first one: the app opens later
        let env = Env::new();
        env.main(&[prompt(now - 2 * MIN), last]);
        registry(&env, 9, "idle", now);
        let mut later = env.office(now + 1_000);
        assert_eq!((session(&later).status, session(&later).wait), (SessionStatus::Idle, None));
        // or it goes from one to the other with no close in between
        let first = registry(&env, 8, "busy", now - HOUR);
        let second = env.root.join("sessions/9.json");
        std::fs::remove_file(&second).unwrap();
        let mut seen = env.office(now + 1_000);
        assert_ne!(session(&seen).status, SessionStatus::Idle);
        // two live processes have it: it may be of the older one
        registry(&env, 9, "idle", now);
        seen.on_paths_changed(std::slice::from_ref(&second), now + 2_000);
        assert_ne!(session(&seen).status, SessionStatus::Idle);
        std::fs::remove_file(&first).unwrap();
        seen.on_paths_changed(&[first], now + 3_000);
        assert_eq!((session(&seen).status, session(&seen).wait), (SessionStatus::Idle, None));
        for office in [&mut later, &mut seen] {
            env.main_live(office, &[prompt(now + 4_000)], now + 4_000);
            assert_eq!(session(office).status, SessionStatus::Working);
        }
    }
}

/// An error passes to «Pensando» by itself: it does not when its process ended.
#[test]
fn an_error_of_a_closed_session_does_not_go_on() {
    let now = now_ms();
    let env = Env::new();
    let failed = json!({"type": "system", "subtype": "api_error", "timestamp": iso(now - MIN)}).to_string();
    let (mut office, at) = closed(&env, &[failed], now);
    for later in [0, 10_000, MIN] {
        office.tick(at + later);
        nobody_works(&office, at + later);
    }
}

/// `/resume` in a Claude that was opened before the other one closed.
#[test]
fn an_older_process_that_takes_it_is_another_one() {
    let now = now_ms();
    let env = Env::new();
    let (mut office, at) = closed(&env, &[bash(now - MIN, "b")], now);
    let entry = registry(&env, 9, "idle", now - 2 * HOUR);
    office.on_paths_changed(std::slice::from_ref(&entry), at + 1_000);
    assert_eq!((session(&office).source, session(&office).status), (SessionSource::Registry, SessionStatus::Idle));

    // and before the closed one leaves the window
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    let old = registry(&env, 8, "busy", now - HOUR);
    let mut office = env.office(now);
    std::fs::remove_file(&old).unwrap();
    office.on_paths_changed(&[old], now + 1_000);
    let entry = registry(&env, 9, "idle", now - 2 * HOUR);
    office.on_paths_changed(&[entry], now + 2_000);
    assert_eq!(session(&office).status, SessionStatus::Idle);
}

#[test]
fn a_new_process_brings_it_back_as_any_other() {
    let now = now_ms();
    let env = Env::new();
    let (mut office, at) = closed(&env, &[bash(now - MIN, "b")], now);
    let entry = registry(&env, 9, "idle", at + 1_000);
    office.on_paths_changed(&[entry], at + 2_000);
    let s = session(&office);
    assert_eq!((s.source, s.status, s.stale), (SessionSource::Registry, SessionStatus::Idle, None), "nothing is at work yet");
    env.main_live(&mut office, &[prompt(at + 3_000), bash(at + 4_000, "b2")], at + 4_000);
    assert_eq!(session(&office).status, SessionStatus::Working);
}

/// The new process can come before the closed session leaves the window.
#[test]
fn a_new_process_within_the_grace() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    set_mtime(&env.main_path(), now - MIN);
    let old = registry(&env, 8, "busy", now - HOUR);
    let mut office = env.office(now);
    std::fs::remove_file(&old).unwrap();
    office.on_paths_changed(std::slice::from_ref(&old), now + 1_000);
    // the same process again: the registry was only being written
    registry(&env, 8, "busy", now - HOUR);
    office.on_paths_changed(std::slice::from_ref(&old), now + 2_000);
    assert_eq!(session(&office).status, SessionStatus::Working);
    std::fs::remove_file(&old).unwrap();
    office.on_paths_changed(&[old], now + 3_000);
    let new = registry(&env, 9, "idle", now + 4_000);
    office.on_paths_changed(&[new], now + 5_000);
    assert_eq!(session(&office).status, SessionStatus::Idle);
}

/// The app opens after the process died, and the next Claude cleans its `<pid>.json`.
#[test]
fn a_process_that_died_before_the_app_opened() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    set_mtime(&env.main_path(), now - MIN);
    let entry = registry(&env, 8, "busy", now - HOUR);
    let mut office = office(&env, &Pids::default(), now);
    assert!(office.snapshot().sessions.is_empty());
    std::fs::remove_file(&entry).unwrap();
    office.on_paths_changed(&[entry], now + 1_000);
    office.poll(now + 20_000);
    nobody_works(&office, now + 20_000);
}
