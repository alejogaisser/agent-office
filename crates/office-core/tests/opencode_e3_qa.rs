//! QA of stage 3, the reader: the moments of a subagent that the chain does not stop at. A state «Done» at any of them
//! would send a return before its time.
use office_core::readers::opencode::{OpenCode, TOOL_ID};
use office_core::readers::{Reader, Sieve};
use office_core::{Activity, Config};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;

const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table session (
        id text primary key, parent_id text, directory text, agent text, title text,
        tokens_input integer default 0, tokens_output integer default 0, tokens_reasoning integer default 0,
        tokens_cache_read integer default 0, tokens_cache_write integer default 0,
        time_created integer, time_updated integer, time_archived integer
    );
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
    create table todo (session_id text, content text);
    create table credential (id text, value text);
";

/// What is read of the only subagent of a Main at work, whose messages are these.
fn child(messages: &[Value]) -> Activity {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("opencode.db");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(SCHEMA).unwrap();
    let folder = dir.path().join("demo");
    let chat = |id: &str, parent: Option<&str>| {
        let sql = "insert into session (id, parent_id, directory, agent, title, time_created, time_updated)
            values (?1, ?2, ?3, 'explore', 'x', ?4, ?4)";
        conn.execute(sql, params![id, parent, folder.to_str().unwrap(), NOW - MIN]).unwrap();
    };
    let says = |session: &str, n: i64, data: &Value| {
        let sql = "insert into message values (?1, ?2, ?3, ?3, ?4)";
        conn.execute(sql, params![format!("msg_{session}_{n}"), session, NOW - MIN + n, data.to_string()]).unwrap();
    };
    chat("ses_main", None);
    says("ses_main", 0, &json!({"role": "user"}));
    says("ses_main", 1, &answer(None, None));
    chat("ses_child", Some("ses_main"));
    for (n, data) in messages.iter().enumerate() {
        says("ses_child", n as i64 + 2, data);
    }
    let mut reader = OpenCode::at(Some(path));
    let until = Instant::now() + Duration::from_secs(5);
    let found = reader.read(NOW, until, NOW + MIN, &Config::default()).unwrap().unwrap();
    let (found, _) = Sieve::new(TOOL_ID, "OpenCode").pass(found, NOW + MIN);
    found.sessions[0].agents.iter().find(|agent| agent.id != "main").unwrap().activity
}

fn answer(finish: Option<&str>, completed: Option<i64>) -> Value {
    let mut data = json!({"role": "assistant", "modelID": "qwen3:8b", "providerID": "ollama", "time": {"created": NOW - MIN},
        "tokens": {"input": 10, "output": 1, "reasoning": 0, "cache": {"read": 0, "write": 0}}});
    if let Some(finish) = finish {
        data["finish"] = finish.into();
    }
    if let Some(completed) = completed {
        data["time"]["completed"] = completed.into();
    }
    data
}

#[test]
fn a_subagent_that_just_began_is_not_done() {
    assert_ne!(child(&[]), Activity::Done, "nothing written yet");
    assert_ne!(child(&[json!({"role": "user"})]), Activity::Done, "only what it was asked");
}

#[test]
fn between_two_steps_it_is_not_done() {
    assert_ne!(child(&[answer(Some("tool-calls"), Some(NOW - 1_000))]), Activity::Done);
    assert_ne!(child(&[answer(Some("stop"), Some(NOW - 2_000)), json!({"role": "user"})]), Activity::Done, "asked again");
}

#[test]
fn an_error_without_its_end_is_not_done() {
    let mut data = answer(None, None);
    data["error"] = json!({"name": "APIError"});
    assert_ne!(child(&[data]), Activity::Done);
}
