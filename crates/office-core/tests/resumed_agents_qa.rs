//! QA etapa 1: a finished subagent that works again.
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

/// The first line of an answer that goes on.
fn step(ts: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":"m_step","model":MODEL,"stop_reason":null,"content":[]}})
        .to_string()
}

fn activity(s: &SessionView, id: &str) -> Activity {
    s.agents.iter().find(|a| a.id == id).unwrap().activity
}

/// When its last round began, if it went back to work.
fn round(s: &SessionView, id: &str) -> Option<i64> {
    s.agents.iter().find(|a| a.id == id).unwrap().round_started_at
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

/// One finished subagent is read and an older one («old», nine hours ago) is not.
fn one_unread(real: i64) -> (Env, Office) {
    let env = Env::new(real);
    env.sub("recent", CODER, 2 * KIB, &[(real - 6 * HOUR, real - 5 * HOUR)]);
    env.sub("old", REVIEWER, 2 * KIB, &[(real - 10 * HOUR, real - 9 * HOUR)]);
    let office = env.office(real, 64 * KIB, 1);
    (env, office)
}

fn worked(s: &SessionView) -> i64 {
    s.role_totals.iter().find(|r| r.key == REVIEWER).unwrap().done_worked_ms / MIN
}

/// A line with an old hour after it was resumed must not add the gap to its time.
#[test]
fn an_old_line_after_the_resume_does_not_count_the_gap() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    write_live(&env, &mut office, "old", &[prompt(real + MIN)], real + MIN);
    write_live(&env, &mut office, "old", &[prompt(real - 8 * HOUR)], real + 2 * MIN);
    let s = write_live(&env, &mut office, "old", &[answer(real + 3 * MIN, "m_new")], real + 3 * MIN);
    assert_eq!(worked(&s), 2);
}

/// Main writes to it a second time: it is seen working again, and its time grows with its tokens.
#[test]
fn a_sub_resumed_twice_works_twice() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    write_live(&env, &mut office, "old", &[prompt(real + MIN)], real + MIN);
    write_live(&env, &mut office, "old", &[answer(real + 3 * MIN, "m_1")], real + 3 * MIN);
    write_live(&env, &mut office, "old", &[prompt(real + 10 * MIN)], real + 10 * MIN);
    let s = write_live(&env, &mut office, "old", &[step(real + 11 * MIN)], real + 11 * MIN);
    let activity = activity(&s, "old");
    let s = write_live(&env, &mut office, "old", &[answer(real + 20 * MIN, "m_2")], real + 20 * MIN);
    assert_eq!((activity, worked(&s)), (Activity::Thinking, 12));
}

/// The same for one that was read at startup: it must not be told apart from an unread one.
#[test]
fn a_shown_sub_resumed_live_is_shown_working() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    let s = write_live(&env, &mut office, "recent", &[prompt(real + MIN), step(real + 2 * MIN)], real + 2 * MIN);
    assert_eq!(activity(&s, "recent"), Activity::Thinking);
}

/// The summary of a hook that arrives late is not work.
#[test]
fn a_late_hook_summary_does_not_resume_it() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    let hook = json!({"type":"system","subtype":"stop_hook_summary","timestamp":iso(real + MIN)}).to_string();
    let s = write_live(&env, &mut office, "old", &[hook.clone()], real + MIN);
    assert_eq!(activity(&s, "old"), Activity::Done);
    // nor when somebody wrote to it before
    let s = write_live(&env, &mut office, "old", &[prompt(real + MIN), hook], real + MIN);
    assert_eq!((activity(&s, "old"), round(&s, "old")), (Activity::Done, None));
}

/// Nor is the notice that it was interrupted, an answer that Claude Code writes by itself or a late result.
#[test]
fn what_is_not_work_does_not_resume_it() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    let ts = iso(real + MIN);
    let user = |content: serde_json::Value| json!({"type":"user","timestamp":ts,"message":{"role":"user","content":content}});
    let lines = [
        user(json!([{"type":"text","text":"[Request interrupted by user]"}])),
        user(json!([{"type":"tool_result","tool_use_id":"tu_late","content":"x"}])),
        json!({"type":"assistant","timestamp":ts,"message":{"id":"m_s","model":"<synthetic>","stop_reason":"end_turn","content":[]}}),
        json!({"type":"system","subtype":"api_error","timestamp":ts}),
    ];
    let cut = lines[0].to_string();
    for line in lines {
        let s = write_live(&env, &mut office, "old", &[line.to_string()], real + MIN);
        assert_eq!(activity(&s, "old"), Activity::Done, "{line}");
        let s = write_live(&env, &mut office, "old", &[prompt(real + MIN), line.to_string()], real + MIN);
        assert_eq!((activity(&s, "old"), round(&s, "old")), (Activity::Done, None), "a message and {line}");
    }
    // the last line of an answer that was cut, also when the message to it was
    for before in [vec![], vec![prompt(real + MIN)]] {
        let (env, mut office) = one_unread(real);
        let lines = [before, vec![cut.clone(), step(real + 2 * MIN)]].concat();
        let s = write_live(&env, &mut office, "old", &lines, real + 2 * MIN);
        assert_eq!(activity(&s, "old"), Activity::Done, "{} lines", lines.len());
    }
}

/// ADR 0042: a message brings it back when it answers, whatever the message is. Work without a message does not: its
/// end was seen.
#[test]
fn a_real_resume_is_seen() {
    let real = now_ms();
    let at = real + MIN;
    let user = |content: serde_json::Value, meta: bool| {
        json!({"type":"user","isMeta":meta,"timestamp":iso(at),"message":{"role":"user","content":content}}).to_string()
    };
    let work = json!({"type":"assistant","timestamp":iso(at),"message":{"id":"m_w","model":MODEL,"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":"tu_w","name":"Read","input":{}}]}})
    .to_string();
    for (line, seen) in [
        (user(json!("go on"), false), true),
        (user(json!([{"type":"text","text":"go on"}]), false), true),
        (user(json!("it said [Request interrupted by user], go on"), false), true),
        (user(json!("go on"), true), true),
        (work.clone(), false),
    ] {
        let (env, mut office) = one_unread(real);
        let s = write_live(&env, &mut office, "old", &[line.clone()], at);
        assert_eq!(activity(&s, "old"), Activity::Done, "{line}");
        let s = write_live(&env, &mut office, "old", &[work.clone()], at);
        assert_eq!(activity(&s, "old") != Activity::Done, seen, "{line}, and then it works");
    }
}
