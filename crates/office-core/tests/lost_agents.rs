//! An agent in the background that was cut does not leave its session at work for good: Claude Code says that it stopped,
//! or its process is another one. One that is alive and quiet is never given up.
mod kit;

use kit::*;
use office_core::{Activity, Config, Office, ProcessProbe, SessionStatus};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const START: &str = "Async agent launched successfully.";

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn notice(ids: &[&str], status: &str, more: &str) -> String {
    let ids: String = ids.iter().map(|id| format!("<task-id>{id}</task-id>\n")).collect();
    format!("<task-notification>\n{ids}<tool-use-id>tu</tool-use-id>\n<output-file>o</output-file>\n<status>{status}</status>\n<summary>x</summary>\n{more}</task-notification>")
}

fn user(at: i64, origin: Value, content: Value) -> String {
    json!({"type": "user", "timestamp": iso(at), "origin": origin, "message": {"role": "user", "content": content}}).to_string()
}

fn told(at: i64, ids: &[&str], status: &str) -> String {
    user(at, json!({"kind": "task-notification", "producer": "x"}), json!(notice(ids, status, "")))
}

/// How it comes while Main is at work.
fn attached(at: i64, id: &str, status: &str) -> String {
    let attachment = json!({"type": "queued_command", "commandMode": "task-notification", "prompt": notice(&[id], status, "")});
    json!({"type": "attachment", "timestamp": iso(at), "attachment": attachment}).to_string()
}

fn queued(at: i64, text: &str) -> String {
    json!({"type": "queue-operation", "operation": "enqueue", "timestamp": iso(at), "content": text}).to_string()
}

/// Main finished its turn, and the agents it launched have had a tool open for 20 minutes.
fn quiet(now: i64, ids: &[&str]) -> Env {
    let env = Env::new();
    let began = now - 25 * MIN;
    env.main(&[prompt(began)]);
    for id in ids {
        env.main(&[launch(began, &format!("tu_{id}"), CODER, true), result(began + 100, &format!("tu_{id}"), START)]);
        env.sub(id, CODER, 1, &[prompt(began + 200), bash(now - 20 * MIN, "s")], now - 20 * MIN);
    }
    env.main(&[end(now - 19 * MIN, "m_main")]);
    set_mtime(&env.main_path(), now - 19 * MIN);
    env
}

fn activity(office: &Office, id: &str) -> Activity {
    agent(office, id).activity
}

#[test]
fn a_notice_closes_every_agent_that_it_names() {
    let now = now_ms();
    for line in [told(now, &["a", "c"], "stopped"), told(now, &["a", "c"], "killed"), told(now, &["a", "c"], "failed")] {
        let env = quiet(now, &["a", "b", "c"]);
        let mut office = env.office(now - 1_000);
        assert_eq!(session(&office).status, SessionStatus::Working);
        env.main_live(&mut office, &[line, end(now + 1_000, "m2")], now + 1_000);
        for office in [office, env.office(now + 1_000)] {
            assert_eq!([activity(&office, "a"), activity(&office, "c")], [Activity::Done; 2]);
            assert_eq!(activity(&office, "b"), Activity::Running, "nobody said anything of it");
            assert_eq!(agent(&office, "a").activity_since, now - 20 * MIN, "it ended when it was cut");
        }
    }
}

#[test]
fn a_notice_that_comes_while_main_works_closes_too() {
    let now = now_ms();
    let env = quiet(now, &["a"]);
    let mut office = env.office(now - 1_000);
    env.main_live(&mut office, &[attached(now, "a", "killed")], now);
    assert_eq!(activity(&office, "a"), Activity::Done);
    assert_eq!(session(&office).status, SessionStatus::Waiting, "Main had finished");
}

/// Only Claude Code closes an agent: not a text with the same marks, whoever wrote it.
#[test]
fn a_text_with_the_marks_closes_nothing() {
    let now = now_ms();
    let text = notice(&["a"], "stopped", "");
    let inside = notice(&["other"], "stopped", &format!("<result>{text}</result>\n"));
    let origin = || json!({"kind": "task-notification"});
    let lines = [
        user(now, Value::Null, json!(text)),
        user(now, json!({"kind": "human"}), json!([{"type": "text", "text": text}])),
        user(now, origin(), json!(format!("look: {text}"))),
        user(now, origin(), json!(inside)),
        user(now, origin(), json!([{"type": "tool_result", "tool_use_id": "x", "content": text}])),
        queued(now, &text),
        json!({"type": "attachment", "timestamp": iso(now), "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": text}}).to_string(),
        told(now, &["a"], "running"),
        told(now - 21 * MIN, &["a"], "stopped"),
        user(now, origin(), json!("<task-notification>\n<task-id>a")),
    ];
    for (i, line) in lines.into_iter().enumerate() {
        let env = quiet(now, &["a"]);
        let mut office = env.office(now - 1_000);
        env.main_live(&mut office, &[line], now);
        assert_eq!(activity(&office, "a"), Activity::Running, "{i}");
    }
}

/// ADR 0042: a message and its answer begin another round, and the notice of the one before does not end it, also when
/// Claude Code gives it late.
#[test]
fn it_goes_back_to_work_as_always() {
    let now = now_ms();
    let env = quiet(now, &["a"]);
    let mut office = env.office(now - 1_000);
    env.main_live(&mut office, &[told(now, &["a"], "stopped")], now);
    env.sub_live(&mut office, "a", &[prompt(now + MIN), bash(now + MIN + 5_000, "s2")], now + MIN + 5_000);
    assert_eq!(activity(&office, "a"), Activity::Running);
    env.main_live(&mut office, &[prompt(now + 2 * MIN)], now + 2 * MIN);
    assert_eq!(activity(&office, "a"), Activity::Running);
    assert_eq!(activity(&env.office(now + 2 * MIN), "a"), Activity::Running);

    let env = quiet(now, &["a"]);
    let mut office = env.office(now - 1_000);
    env.main_live(&mut office, &[queued(now, &notice(&["a"], "killed", ""))], now);
    env.sub_live(&mut office, "a", &[prompt(now + 1_000), bash(now + 6_000, "s2")], now + 6_000);
    env.main_live(&mut office, &[told(now + 20_000, &["a"], "killed")], now + 20_000);
    assert_eq!(activity(&office, "a"), Activity::Running);
    assert_eq!(activity(&env.office(now + 20_000), "a"), Activity::Running);
}

fn registry(env: &Env, pid: u32, started_at: i64, more: Value) -> std::path::PathBuf {
    let dir = env.root.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let mut entry = json!({"pid": pid, "sessionId": "s1", "cwd": "C:\\q", "status": "busy", "startedAt": started_at, "updatedAt": started_at});
    entry.as_object_mut().unwrap().extend(more.as_object().cloned().unwrap_or_default());
    let path = dir.join(format!("{pid}.json"));
    std::fs::write(&path, entry.to_string()).unwrap();
    path
}

/// The first process has the pid 8.
struct First(Arc<AtomicBool>);
impl ProcessProbe for First {
    fn is_alive(&self, pid: u32, _: Option<u64>) -> bool {
        pid != 8 || self.0.load(Ordering::SeqCst)
    }
}

#[test]
fn an_agent_of_another_process_is_not_alive() {
    let now = now_ms();
    let env = quiet(now, &["a"]);
    let old = registry(&env, 8, now - HOUR, Value::Null);
    let alive = Arc::new(AtomicBool::new(true));
    let cfg = Config { claude_dir: env.root.clone(), ..Default::default() };
    let mut office = Office::new(cfg, Box::new(First(alive.clone())));
    office.initial_scan(now);
    assert_eq!(activity(&office, "a"), Activity::Running);
    std::fs::remove_file(&old).unwrap();
    let new = registry(&env, 9, now + 1_000, Value::Null);
    office.on_paths_changed(&[old, new], now + 2_000);
    assert_eq!(activity(&office, "a"), Activity::Running, "its process is still there, with another session");
    alive.store(false, Ordering::SeqCst);
    office.tick(now + 2_500);
    assert_eq!(activity(&office, "a"), Activity::Done);
    assert_eq!(session(&office).status, SessionStatus::Waiting, "Main had finished");
    assert_eq!(activity(&env.office(now + 2_000), "a"), Activity::Done, "when the app opens");
    // it was not over: if it writes, it is at work
    env.sub_live(&mut office, "a", &[bash(now + 5_000, "s2")], now + 5_000);
    assert_eq!(activity(&office, "a"), Activity::Running);
}

/// The hard limit: nothing is given up for its silence alone.
#[test]
fn a_quiet_agent_that_may_be_alive_goes_on() {
    let now = now_ms();
    let filetime = |ms: i64| json!({"procStart": ((ms + 11_644_473_600_000) * 10_000).to_string()});
    for (i, (started_at, more)) in [
        (now - HOUR, Value::Null),
        (0, Value::Null),
        // the process is older than what Claude wrote of it
        (now, filetime(now - HOUR)),
        (0, filetime(now - HOUR)),
    ]
    .into_iter()
    .enumerate()
    {
        let env = quiet(now, &["a"]);
        registry(&env, 8, started_at, more);
        let mut office = env.office(now);
        for at in [now + 1_000, now + 20 * MIN, now + 3 * HOUR] {
            office.poll(at);
            assert_eq!(activity(&office, "a"), Activity::Running, "{i}");
        }
    }
    // two live processes have the session: it may be of the older one
    let env = quiet(now, &["a"]);
    registry(&env, 8, now - HOUR, Value::Null);
    registry(&env, 9, now - MIN, Value::Null);
    assert_eq!(activity(&env.office(now), "a"), Activity::Running);
}
