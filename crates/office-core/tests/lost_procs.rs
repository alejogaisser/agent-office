//! What was going on in a session that more than one live process had: nothing of a process that is alive is given up.
mod kit;
use kit::*;
use office_core::{Activity, Config, Office, ProcessProbe};
use serde_json::json;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const START: &str = "Async agent launched successfully.";

fn bash(at: i64, id: &str) -> String { call(at, id, "Bash", json!({"command": "x"})) }

fn registry(env: &Env, pid: u32, sid: &str, status: &str, started: i64, updated: i64) -> PathBuf {
    registry_in(env, "C:\\q", pid, sid, status, started, updated)
}

fn registry_in(env: &Env, cwd: &str, pid: u32, sid: &str, status: &str, started: i64, updated: i64) -> PathBuf {
    let dir = env.root.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{pid}.json"));
    std::fs::write(&path, json!({"pid": pid, "sessionId": sid, "cwd": cwd, "status": status, "startedAt": started, "updatedAt": updated}).to_string()).unwrap();
    path
}

#[derive(Clone)]
struct Pids(Arc<Mutex<HashSet<u32>>>);
impl Pids {
    fn of(p: &[u32]) -> Pids { Pids(Arc::new(Mutex::new(p.iter().copied().collect()))) }
    fn end(&self, p: u32) { self.0.lock().unwrap().remove(&p); }
}
impl ProcessProbe for Pids {
    fn is_alive(&self, pid: u32, _: Option<u64>) -> bool { self.0.lock().unwrap().contains(&pid) }
}
fn office(env: &Env, pids: &Pids, now: i64) -> Office {
    let mut o = Office::new(Config { claude_dir: env.root.clone(), ..Default::default() }, Box::new(pids.clone()));
    o.initial_scan(now);
    o
}

fn agent_in_bg(env: &Env, now: i64) {
    env.main(&[prompt(now - 25 * MIN), launch(now - 25 * MIN, "tu_a", CODER, true), result(now - 25 * MIN + 100, "tu_a", START), end(now - 19 * MIN, "me")]);
    env.sub("a", CODER, 1, &[prompt(now - 25 * MIN), bash(now - 20 * MIN, "s")], now - 20 * MIN);
    set_mtime(&env.main_path(), now - 19 * MIN);
}

/// `/clear` in pid 8, and the agent goes on there; pid 9 resumes the session, and the app opens later.
#[test]
fn a_resume_after_clear_does_not_lose_the_agent_of_a_live_process() {
    let now = now_ms();
    let env = Env::new();
    agent_in_bg(&env, now);
    registry(&env, 8, "s2", "idle", now - HOUR, now);
    registry(&env, 9, "s1", "idle", now - MIN, now - MIN);
    let o = office(&env, &Pids::of(&[8, 9]), now);
    assert_eq!(agent(&o, "a").activity, Activity::Running, "pid 8 is alive with it");
}

/// The one of before cannot be known, so any that was there in the same folder may be it. When it dies, or with none, the
/// agent ended. A notice of Claude Code ends it all the same.
#[test]
fn an_agent_ends_when_no_process_of_its_folder_was_there() {
    let now = now_ms();
    let told = |at: i64| json!({"type": "user", "timestamp": iso(at), "origin": {"kind": "task-notification"}, "message": {"role": "user", "content": "<task-notification>\n<task-id>a</task-id>\n<status>stopped</status>\n</task-notification>"}}).to_string();
    for (cwd, started, expected) in [
        ("c:/Q/", now - HOUR, Activity::Running),
        ("C:\\other", now - HOUR, Activity::Done),
        ("C:\\q", now - 10 * MIN, Activity::Done),
    ] {
        let env = Env::new();
        agent_in_bg(&env, now);
        let beside = registry_in(&env, cwd, 8, "s2", "idle", started, now);
        registry(&env, 9, "s1", "idle", now - MIN, now - MIN);
        let pids = Pids::of(&[8, 9]);
        let mut o = office(&env, &pids, now);
        assert_eq!(agent(&o, "a").activity, expected, "{cwd} {started}");
        if expected == Activity::Running {
            // its file is being written
            std::fs::write(&beside, "{").unwrap();
            o.on_paths_changed(std::slice::from_ref(&beside), now + 1_000);
            assert_eq!(agent(&o, "a").activity, Activity::Running);
            pids.end(8);
            o.tick(now + 2_000);
            assert_eq!(agent(&o, "a").activity, Activity::Done);
        }
    }
    let env = Env::new();
    agent_in_bg(&env, now);
    registry(&env, 8, "s2", "idle", now - HOUR, now);
    registry(&env, 9, "s1", "idle", now - MIN, now - MIN);
    let mut o = office(&env, &Pids::of(&[8, 9]), now);
    env.main_live(&mut o, &[told(now + 1_000)], now + 1_000);
    assert_eq!(agent(&o, "a").activity, Activity::Done);
}

/// Two live processes have the session, and the newer one is killed: its file stays.
#[test]
fn main_goes_on_when_the_other_process_of_two_dies() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 10 * MIN), bash(now - 9 * MIN, "long")]);
    set_mtime(&env.main_path(), now - 9 * MIN);
    registry(&env, 8, "s1", "busy", now - HOUR, now - 9 * MIN);
    registry(&env, 9, "s1", "idle", now - 5 * MIN, now - 5 * MIN);
    let pids = Pids::of(&[8, 9]);
    let mut o = office(&env, &pids, now);
    pids.end(9);
    o.tick(now + 1_000);
    o.poll(now + 16_000);
    o.poll(now + 40_000);
    assert_eq!(agent(&o, "main").activity, Activity::Running, "pid 8 is alive and at work");
}

/// Also when the session leaves and comes back before the registry is read. When the first one ends too, so does Main.
#[test]
fn main_ends_when_the_two_are_dead() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 10 * MIN), bash(now - 9 * MIN, "long")]);
    set_mtime(&env.main_path(), now - 9 * MIN);
    registry(&env, 8, "s1", "busy", now - HOUR, now - 9 * MIN);
    let second = registry(&env, 9, "s1", "idle", now - 5 * MIN, now - 5 * MIN);
    let pids = Pids::of(&[8, 9]);
    let mut o = office(&env, &pids, now);
    pids.end(9);
    // no look at the registry in all the grace: it leaves, and comes back with the first one
    o.tick(now + 1_000);
    o.tick(now + 40_000);
    assert!(o.snapshot().sessions.is_empty());
    o.poll(now + 41_000);
    assert_eq!(agent(&o, "main").activity, Activity::Running);
    pids.end(8);
    o.tick(now + 42_000);
    pids.0.lock().unwrap().insert(10);
    let third = registry(&env, 10, "s1", "idle", now + 43_000, now + 43_000);
    std::fs::remove_file(&second).unwrap();
    o.on_paths_changed(&[second, third], now + 44_000);
    assert_eq!(agent(&o, "main").activity, Activity::Sleeping);
}

/// The process died, the user went on in another one, and the registry says it later.
#[test]
fn a_request_in_the_new_process_is_not_put_to_rest() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    let first = registry(&env, 8, "s1", "busy", now - HOUR, now - MIN);
    let pids = Pids::of(&[8]);
    let mut o = office(&env, &pids, now);
    pids.end(8);
    env.main_live(&mut o, &[prompt(now + 3_000), bash(now + 4_000, "b2")], now + 4_000);
    std::fs::remove_file(&first).unwrap();
    o.on_paths_changed(&[first], now + 5_000);
    pids.0.lock().unwrap().insert(9);
    let second = registry(&env, 9, "s1", "busy", now + 1_000, now + 5_500);
    o.on_paths_changed(&[second], now + 6_000);
    assert_eq!(agent(&o, "main").activity, Activity::Running);
}
