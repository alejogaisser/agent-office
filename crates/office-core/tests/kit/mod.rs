//! An invented session in a temp dir, for the tests of stage 2 (people, rounds, messages and launches on disk).
#![allow(dead_code)]
use office_core::{AgentView, Config, Delta, Office, ProcessProbe, RoleTotal, SessionView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const MIN: i64 = 60_000;
pub const HOUR: i64 = 60 * MIN;
pub const KIB: usize = 1024;
pub const MODEL: &str = "claude-opus-5-6";
pub const CODER: &str = "software-engineer";
pub const TESTER: &str = "software-test-engineer";
pub const REVIEWER: &str = "software-code-reviewer";

pub struct Alive;
impl ProcessProbe for Alive {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        true
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

pub fn iso(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

pub fn set_mtime(path: &Path, ms: i64) {
    let time = filetime::FileTime::from_unix_time(ms.div_euclid(1000), (ms.rem_euclid(1000) * 1_000_000) as u32);
    filetime::set_file_mtime(path, time).unwrap();
}

// ---- lines ------------------------------------------------------------------------------------

/// What the user, or whoever launched it, writes to an agent.
pub fn prompt(at: i64) -> String {
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": "x"}}).to_string()
}

fn assistant(at: i64, id: &str, stop: &str, content: Value) -> String {
    json!({"type": "assistant", "timestamp": iso(at), "message": {"id": id, "model": MODEL, "stop_reason": stop,
        "usage": {"input_tokens": 1000, "output_tokens": 500}, "content": content}})
    .to_string()
}

/// 1500 tokens in every answer. This one goes on.
pub fn step(at: i64, id: &str) -> String {
    assistant(at, id, "", json!([{"type": "text", "text": "x"}]))
}

pub fn end(at: i64, id: &str) -> String {
    assistant(at, id, "end_turn", json!([{"type": "text", "text": "x"}]))
}

pub fn call(at: i64, id: &str, tool: &str, input: Value) -> String {
    assistant(at, &format!("m_{id}"), "tool_use", json!([{"type": "tool_use", "id": id, "name": tool, "input": input}]))
}

pub fn launch(at: i64, id: &str, role: &str, background: bool) -> String {
    call(at, id, "Agent", json!({"subagent_type": role, "description": "x", "prompt": "x", "run_in_background": background}))
}

/// What a subagent gives back.
pub fn handback(at: i64, id: &str, message: &str) -> String {
    call(at, id, "SubagentHandback", json!({"message": message}))
}

pub fn result(at: i64, id: &str, content: &str) -> String {
    answered(at, id, content, false, Value::Null)
}

/// A result with what Claude Code adds to its line.
pub fn answered(at: i64, id: &str, content: &str, error: bool, more: Value) -> String {
    json!({"type": "user", "timestamp": iso(at), "toolUseResult": more, "message": {"role": "user",
        "content": [{"type": "tool_result", "tool_use_id": id, "is_error": error, "content": content}]}})
    .to_string()
}

// ---- the session ------------------------------------------------------------------------------

pub struct Env {
    _tmp: tempfile::TempDir,
    pub root: PathBuf,
}

impl Env {
    /// Without lines yet.
    pub fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        std::fs::create_dir_all(root.join("projects/C--q/s1/subagents")).unwrap();
        Env { _tmp: tmp, root }
    }

    /// Main was at work a minute ago, so the session is kept.
    pub fn with_main(now: i64) -> Env {
        let env = Env::new();
        env.main(&[prompt(now - 2 * MIN), end(now - MIN, "m_main")]);
        env
    }

    pub fn main_path(&self) -> PathBuf {
        self.root.join("projects/C--q/s1.jsonl")
    }

    pub fn sub_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"))
    }

    pub fn meta_path(&self, id: &str) -> PathBuf {
        self.sub_path(id).with_file_name(format!("agent-{id}.meta.json"))
    }

    pub fn main(&self, lines: &[String]) {
        append(&self.main_path(), lines);
    }

    /// An agent launched by the call `tu_<id>`, and its file as it was left at `at`.
    pub fn sub(&self, id: &str, role: &str, depth: u32, lines: &[String], at: i64) {
        let meta = json!({"agentType": role, "description": format!("tarea {id}"), "toolUseId": format!("tu_{id}"), "spawnDepth": depth});
        std::fs::write(self.meta_path(id), meta.to_string()).unwrap();
        append(&self.sub_path(id), lines);
        set_mtime(&self.sub_path(id), at);
    }

    pub fn office_with(&self, now: i64, change: impl FnOnce(&mut Config)) -> Office {
        let mut cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        change(&mut cfg);
        let mut office = Office::new(cfg, Box::new(Alive));
        office.initial_scan(now);
        office
    }

    pub fn office(&self, now: i64) -> Office {
        self.office_with(now, |_| {})
    }

    /// Lines that Claude Code adds to Main at that hour, seen by the office.
    pub fn main_live(&self, office: &mut Office, lines: &[String], at: i64) -> Delta {
        self.main(lines);
        set_mtime(&self.main_path(), at);
        office.on_paths_changed(&[self.main_path()], at).unwrap_or_default()
    }

    pub fn sub_live(&self, office: &mut Office, id: &str, lines: &[String], at: i64) -> Delta {
        append(&self.sub_path(id), lines);
        set_mtime(&self.sub_path(id), at);
        office.on_paths_changed(&[self.sub_path(id)], at).unwrap_or_default()
    }
}

pub fn append(path: &Path, lines: &[String]) {
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    for line in lines {
        writeln!(file, "{line}").unwrap();
    }
}

pub fn session(office: &Office) -> SessionView {
    office.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

pub fn agent(office: &Office, id: &str) -> AgentView {
    session(office).agents.into_iter().find(|a| a.id == id).unwrap_or_else(|| panic!("agent {id}"))
}

pub fn role(office: &Office, key: &str) -> RoleTotal {
    session(office).role_totals.into_iter().find(|r| r.key == key).unwrap_or_else(|| panic!("role {key}"))
}
