//! Every finished subagent the snapshot shows was read: it has its model, tokens and time.
//! Synthetic transcripts in temp dirs only.
use office_core::{Config, Office, ProcessProbe, SessionView};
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

    fn scan(&self, real: i64, max_initial: usize, shown: u32) -> SessionView {
        let cfg = Config {
            claude_dir: self.root.clone(),
            max_initial_read_bytes: max_initial as u64,
            max_done_shown: shown,
            ..Config::default()
        };
        let mut office = Office::new(cfg, Box::new(Alive));
        office.initial_scan(real);
        office.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
    }
}

/// The subagents shown without model or tokens: the ones nobody read.
fn unread(s: &SessionView) -> Vec<&str> {
    let subs = s.agents.iter().filter(|a| a.id != "main");
    subs.filter(|a| a.model.is_none() || a.counted_tenths == 0).map(|a| a.id.as_str()).collect()
}

/// Three long transcripts take almost all the startup budget; the short, older ones must still be read.
#[test]
fn short_finished_subs_are_read_after_long_ones() {
    let real = now_ms();
    let env = Env::new(real);
    // newest first; the limit per file is 64 KiB and the budget of the session four times that
    let subs = [
        ("coder2", CODER, 400 * KIB),
        ("coder1", CODER, 170 * KIB),
        ("tester2", TESTER, 54 * KIB),
        ("tester1", TESTER, 100 * KIB),
        ("reviewer2", REVIEWER, 13 * KIB),
        ("reviewer1", REVIEWER, 12 * KIB),
    ];
    for (i, (id, role, size)) in subs.into_iter().enumerate() {
        let end = real - 2 * HOUR - i as i64 * 10 * MIN;
        env.sub(id, role, size, &[(end - 5 * MIN, end)]);
    }
    let s = env.scan(real, 64 * KIB, 8);
    let shown = s.agents.iter().filter(|a| a.id != "main").count();
    assert_eq!(shown, 6, "all of them are shown");
    assert_eq!(unread(&s), Vec::<&str>::new(), "shown, but never read");
    let role = s.role_totals.iter().find(|r| r.key == REVIEWER).expect("role total");
    assert_eq!(role.done_worked_ms, 10 * MIN, "the island of the role has its time");
    assert_eq!(role.counted_tenths, 30_000, "and its tokens");
}

/// The subagents read at startup are the ones shown, also when one finished, was resumed and finished again.
#[test]
fn shown_finished_subs_are_the_ones_read_when_one_was_resumed() {
    let real = now_ms();
    let env = Env::new(real);
    let at = |hours: i64| (real - hours * HOUR - 5 * MIN, real - hours * HOUR);
    env.sub("resumed", CODER, 2 * KIB, &[at(6), at(1)]);
    env.sub("middle", TESTER, 2 * KIB, &[at(2)]);
    env.sub("oldest", REVIEWER, 2 * KIB, &[at(3)]);
    let s = env.scan(real, 64 * KIB, 2);
    assert_eq!(s.archived_done, 1);
    assert_eq!(unread(&s), Vec::<&str>::new(), "shown, but never read");
}
