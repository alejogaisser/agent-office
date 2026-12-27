//! Sequences around the second round of fixes: a wait with an agent in the background, the processes of the same folder
//! and a new request that is read late.
mod kit;

use kit::*;
use office_core::config::NotifyConfig;
use office_core::notify::{Flush, Notifier};
use office_core::{Activity, Config, Office, ProcessProbe};
use serde_json::json;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const START: &str = "Async agent launched successfully.";

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn registry(env: &Env, pid: u32, sid: &str, status: &str, started: i64, updated: i64) -> PathBuf {
    let dir = env.root.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{pid}.json"));
    let entry = json!({"pid": pid, "sessionId": sid, "cwd": "C:\\q", "status": status, "startedAt": started, "updatedAt": updated});
    std::fs::write(&path, entry.to_string()).unwrap();
    path
}

#[derive(Clone)]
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
    let mut office = Office::new(Config { claude_dir: env.root.clone(), ..Default::default() }, Box::new(pids.clone()));
    office.initial_scan(now);
    office
}

fn toasted(office: &Office, notifier: &mut Notifier, at: i64) -> bool {
    let waits = office.current_waits();
    notifier.observe(&waits, at);
    matches!(notifier.flush(&waits, at, false), Flush::Toast(_))
}

/// Main at work and an agent in the background with a tool open, while the registry says «waiting».
fn waiting(start: i64) -> Env {
    let env = Env::new();
    env.main(&[prompt(start - MIN), launch(start - 50_000, "tu_a", CODER, true), result(start - 49_900, "tu_a", START), bash(start - 1_000, "m0")]);
    env.sub("a", CODER, 1, &[prompt(start - 49_000), bash(start - 2_000, "s")], start - 2_000);
    registry(&env, 8, "s1", "waiting", start - HOUR, start - 2_000);
    env
}

/// The permission of the agent is answered and it asks for the next one, without a break in the waiting.
#[test]
fn the_next_permission_of_the_agent_without_a_break_is_told() {
    let start = now_ms() - MIN;
    let env = waiting(start);
    let mut office = env.office(start);
    let mut notifier = Notifier::new(NotifyConfig::default());
    assert!(!toasted(&office, &mut notifier, start));
    assert!(toasted(&office, &mut notifier, start + 4_000));
    env.main_live(&mut office, &[result(start + 20_000, "m0", "x")], start + 20_000);
    env.sub_live(&mut office, "a", &[result(start + 20_000, "s", "x"), bash(start + 20_500, "s2")], start + 20_500);
    assert!(!toasted(&office, &mut notifier, start + 20_500));
    assert!(toasted(&office, &mut notifier, start + 30_500));
}

/// After a break the call of the agent does not hide a permission of Main, and the same call of Main is not told again.
#[test]
fn a_wait_that_breaks_and_comes_back() {
    let start = now_ms() - MIN;
    let env = waiting(start);
    let mut office = env.office(start);
    let mut notifier = Notifier::new(NotifyConfig::default());
    toasted(&office, &mut notifier, start);
    assert!(toasted(&office, &mut notifier, start + 4_000));
    // the same calls after a flicker
    notifier.observe(&[], start + 5_000);
    assert!(!toasted(&office, &mut notifier, start + 6_000));
    assert!(!toasted(&office, &mut notifier, start + 30_000));
    // answered, and Main asks again
    notifier.observe(&[], start + 31_000);
    env.main_live(&mut office, &[result(start + 31_500, "m0", "x"), bash(start + 32_000, "m1")], start + 32_000);
    assert!(!toasted(&office, &mut notifier, start + 33_000));
    assert!(toasted(&office, &mut notifier, start + 41_000));
}

/// The app opens after `/clear` and a resume. The agent ends when every process of the folder that was there is gone,
/// whatever the order, and one that began after its last sign never counts.
#[test]
fn old_processes_of_the_folder_die_later() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 25 * MIN), launch(now - 25 * MIN, "tu_a", CODER, true), result(now - 25 * MIN + 100, "tu_a", START), end(now - 19 * MIN, "me")]);
    env.sub("a", CODER, 1, &[prompt(now - 25 * MIN), bash(now - 20 * MIN, "s")], now - 20 * MIN);
    set_mtime(&env.main_path(), now - 19 * MIN);
    registry(&env, 8, "s2", "idle", now - HOUR, now);
    registry(&env, 7, "s3", "idle", now - 2 * HOUR, now);
    registry(&env, 9, "s1", "idle", now - MIN, now - MIN);
    let pids = Pids::of(&[7, 8, 9, 10]);
    let mut office = office(&env, &pids, now);
    pids.end(8);
    office.tick(now + 1_000);
    assert_eq!(agent(&office, "a").activity, Activity::Running, "7 may be the one that had it");
    let late = registry(&env, 10, "s4", "idle", now + 2_000, now + 2_000);
    office.on_paths_changed(&[late], now + 3_000);
    pids.end(7);
    office.tick(now + 4_000);
    assert_eq!(agent(&office, "a").activity, Activity::Done);
}

/// The registry says the new process before the lines of its request are read.
#[test]
fn a_request_read_after_the_new_process_is_work() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), bash(now - MIN, "b")]);
    let first = registry(&env, 8, "s1", "busy", now - HOUR, now - MIN);
    let pids = Pids::of(&[8]);
    let mut office = office(&env, &pids, now);
    pids.end(8);
    office.tick(now + 1_000);
    std::fs::remove_file(&first).unwrap();
    pids.0.lock().unwrap().insert(9);
    let second = registry(&env, 9, "s1", "busy", now + 2_000, now + 3_000);
    office.on_paths_changed(&[first, second], now + 5_000);
    assert_eq!(agent(&office, "main").activity, Activity::Sleeping, "nothing of it is known yet");
    env.main_live(&mut office, &[prompt(now + 3_000), bash(now + 4_000, "b2")], now + 6_000);
    assert_eq!(agent(&office, "main").activity, Activity::Running);
}
