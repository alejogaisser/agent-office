//! QA etapa 1: starts and times of transcripts read in part.
//! Synthetic transcripts in temp dirs only.
#![allow(dead_code)]
use office_core::{Activity, Config, Office, ProcessProbe, SessionView};
use serde_json::json;
use std::path::{Path, PathBuf};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const KIB: usize = 1024;
const MODEL: &str = "claude-opus-5-6";
const REVIEWER: &str = "software-code-reviewer";
const TESTER: &str = "software-test-engineer";
const CODER: &str = "software-engineer";

struct Alive;
impl ProcessProbe for Alive {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        true
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user","content":"hola"}}).to_string()
}

/// An answer that closes the turn, with its model and 1500 tokens.
fn answer(ts: i64, id: &str) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"model":MODEL,"stop_reason":"end_turn",
        "usage":{"input_tokens":1000,"output_tokens":500,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},
        "content":[{"type":"text","text":"ok"}]}})
    .to_string()
}

fn set_mtime(p: &Path, ms: i64) {
    let t = filetime::FileTime::from_unix_time(ms.div_euclid(1000), (ms.rem_euclid(1000) * 1_000_000) as u32);
    filetime::set_file_mtime(p, t).unwrap();
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Env {
    /// A session whose Main has recent life, so it is kept.
    fn new(real: i64) -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        std::fs::create_dir_all(root.join("projects/C--q/s1/subagents")).unwrap();
        std::fs::write(
            root.join("projects/C--q/s1.jsonl"),
            format!("{}\n{}\n", prompt(real - 2 * MIN), answer(real - MIN, "m_main")),
        )
        .unwrap();
        Env { _tmp: tmp, root }
    }

    /// A finished subagent of about `size` bytes. Each `(start, end)` is a turn; the padding goes before the last answer.
    fn sub(&self, id: &str, role: &str, size: usize, turns: &[(i64, i64)]) {
        let dir = self.root.join("projects/C--q/s1/subagents");
        let meta = json!({"agentType":role,"toolUseId":format!("tu_{id}"),"spawnDepth":1}).to_string();
        std::fs::write(dir.join(format!("agent-{id}.meta.json")), meta).unwrap();
        let mut text = String::new();
        for (i, (start, end)) in turns.iter().enumerate() {
            text += &(prompt(*start) + "\n");
            let close = answer(*end, &format!("m_{id}_{i}")) + "\n";
            if i + 1 == turns.len() {
                let pad = json!({"type":"attachment","timestamp":iso(*start),"pad":"x".repeat(200)}).to_string() + "\n";
                while text.len() + pad.len() + close.len() <= size {
                    text += &pad;
                }
            }
            text += &close;
        }
        let path = dir.join(format!("agent-{id}.jsonl"));
        std::fs::write(&path, text).unwrap();
        set_mtime(&path, turns.last().unwrap().1);
    }

    fn sub_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"))
    }

    fn office(&self, real: i64, max_initial: usize, shown: u32) -> Office {
        let cfg = Config {
            claude_dir: self.root.clone(),
            max_initial_read_bytes: max_initial as u64,
            max_done_shown: shown,
            ..Config::default()
        };
        let mut office = Office::new(cfg, Box::new(Alive));
        office.initial_scan(real);
        office
    }

    fn scan(&self, real: i64, max_initial: usize, shown: u32) -> SessionView {
        session(&self.office(real, max_initial, shown))
    }
}

fn session(office: &Office) -> SessionView {
    office.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

/// The ids of the subagents shown, in order of id.
fn shown(s: &SessionView) -> Vec<&str> {
    let mut ids: Vec<&str> = s.agents.iter().map(|a| a.id.as_str()).filter(|id| *id != "main").collect();
    ids.sort_unstable();
    ids
}

/// The subagents shown without model or tokens: the ones nobody read.
fn unread(s: &SessionView) -> Vec<&str> {
    let subs = s.agents.iter().filter(|a| a.id != "main");
    subs.filter(|a| a.model.is_none() || a.counted_tenths == 0).map(|a| a.id.as_str()).collect()
}

/// Adds lines to a transcript, as Claude Code does at the hour `at`, and tells the office.
fn write_live(env: &Env, office: &mut Office, id: &str, lines: &[String], at: i64) -> SessionView {
    use std::io::Write;
    let path = env.sub_path(id);
    let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{}", lines.join("\n")).unwrap();
    drop(file);
    set_mtime(&path, at);
    office.on_paths_changed(&[path], at);
    session(office)
}

/// One finished subagent is shown and an older one («old», nine hours ago) is archived without being read.
fn one_archived(real: i64) -> (Env, Office) {
    let env = Env::new(real);
    env.sub("recent", CODER, 2 * KIB, &[(real - 6 * HOUR, real - 5 * HOUR)]);
    env.sub("old", REVIEWER, 2 * KIB, &[(real - 10 * HOUR, real - 9 * HOUR)]);
    let office = env.office(real, 64 * KIB, 1);
    (env, office)
}

fn worked(s: &SessionView) -> i64 {
    s.role_totals.iter().find(|r| r.key == REVIEWER).unwrap().done_worked_ms / MIN
}

/// A long filler without events, after the first line.
fn cut(first: i64, tail: &str) -> String {
    let pad = json!({"type":"attachment","timestamp":iso(first),"pad":"x".repeat(200)}).to_string() + "\n";
    format!("{}\n{}{tail}", prompt(first), pad.repeat(150))
}

/// Nothing with an hour in the part that was read: its whole span is not time that was read.
#[test]
fn a_part_without_hours_adds_no_time() {
    let real = now_ms();
    let env = Env::new(real);
    env.sub("old", REVIEWER, 0, &[(real - 9 * HOUR, real - 2 * HOUR)]);
    std::fs::write(env.sub_path("old"), cut(real - 9 * HOUR, "")).unwrap();
    set_mtime(&env.sub_path("old"), real - 2 * HOUR);
    assert_eq!(worked(&env.scan(real, 16 * KIB, 8)), 0);
}

/// The same for one read as recent, and for an hour of the future, which says nothing of when it was.
#[test]
fn a_recent_part_without_usable_hours_adds_no_time() {
    let real = now_ms();
    for tail in [String::new(), answer(real + HOUR, "m_future") + "\n"] {
        let env = Env::new(real);
        env.sub("old", REVIEWER, 0, &[(real - 9 * HOUR, real - 5 * MIN)]);
        std::fs::write(env.sub_path("old"), cut(real - 9 * HOUR, &tail)).unwrap();
        set_mtime(&env.sub_path("old"), real - 5 * MIN);
        let mut office = env.office(real, 16 * KIB, 8);
        assert_eq!(worked(&session(&office)), 0);
        // what it does from here on is its time
        if tail.is_empty() {
            let s = write_live(&env, &mut office, "old", &[answer(real + 3 * MIN, "m_end")], real + 3 * MIN);
            assert_eq!(worked(&s), 3);
        }
    }
}
