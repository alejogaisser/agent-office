//! A session that closed in the middle of a tool comes back without a process: nothing of it is at work until it shows
//! new activity, or a process has it again.
mod kit;

use kit::*;
use office_core::{Activity, DismissResult, Office, ProcessProbe, SessionSource, SessionStatus, StaleReason};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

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

/// A session with those last lines, whose process left: closed, out of the window, and found again in the next scan.
fn closed(env: &Env, last: &[String], now: i64) -> (Office, i64) {
    env.main(&[prompt(now - 2 * MIN)]);
    env.main(last);
    set_mtime(&env.main_path(), now - MIN);
    let entry = registry(env, 8, "busy", now - HOUR);
    let mut office = env.office(now);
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

#[test]
fn neither_does_its_agent() {
    let now = now_ms();
    let env = Env::new();
    env.sub("a", CODER, 1, &[prompt(now - 2 * MIN), bash(now - MIN, "s")], now - MIN);
    let (mut office, at) = closed(&env, &[launch(now - 2 * MIN, "tu_a", CODER, true)], now);
    nobody_works(&office, at);
    // it was not over: what it does later counts
    env.sub_live(&mut office, "a", &[bash(at + MIN, "s2")], at + MIN);
    assert_eq!(agent(&office, "a").activity, Activity::Running);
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

struct Switch(Arc<AtomicBool>);
impl ProcessProbe for Switch {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// The app opens after the process died, and the next Claude cleans its `<pid>.json`.
#[test]
fn a_process_that_died_before_the_app_opened() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    set_mtime(&env.main_path(), now - MIN);
    let entry = registry(&env, 8, "busy", now - HOUR);
    let cfg = office_core::Config { claude_dir: env.root.clone(), ..Default::default() };
    let mut office = Office::new(cfg, Box::new(Switch(Arc::new(AtomicBool::new(false)))));
    office.initial_scan(now);
    assert!(office.snapshot().sessions.is_empty());
    std::fs::remove_file(&entry).unwrap();
    office.on_paths_changed(&[entry], now + 1_000);
    office.poll(now + 20_000);
    nobody_works(&office, now + 20_000);
}
