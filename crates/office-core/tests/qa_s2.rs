//! QA edge cases for S2 (caps, odd inputs, clamps).
use office_core::{
    Config, Office, OptionView, ProcessProbe, QuestionView, SessionStatus, SessionView, WaitDetail,
    WaitInfo, WaitReason,
};
use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Probe(Arc<Mutex<HashSet<u32>>>);
impl ProcessProbe for Probe {
    fn is_alive(&self, pid: u32, _: Option<u64>) -> bool {
        self.0.lock().unwrap().contains(&pid)
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

/// Epoch ms to `2026-11-17T10:00:00.000Z`.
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
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    )
}

fn user_prompt(ts: i64, text: &str) -> String {
    format!(
        "{{\"type\":\"user\",\"timestamp\":\"{}\",\"cwd\":\"C:\\\\q\",\"message\":{{\"role\":\"user\",\"content\":\"{text}\"}}}}",
        iso(ts)
    )
}

fn tool_use(ts: i64, id: &str, name: &str, input: &str) -> String {
    format!(
        "{{\"type\":\"assistant\",\"timestamp\":\"{}\",\"message\":{{\"id\":\"m_{id}\",\"stop_reason\":\"tool_use\",\"content\":[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"{name}\",\"input\":{input}}}]}}}}",
        iso(ts)
    )
}

fn tool_result(ts: i64, id: &str) -> String {
    format!(
        "{{\"type\":\"user\",\"timestamp\":\"{}\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":\"ok\"}}]}}}}",
        iso(ts)
    )
}

fn end_turn(ts: i64) -> String {
    format!(
        "{{\"type\":\"assistant\",\"timestamp\":\"{}\",\"message\":{{\"id\":\"m_end{ts}\",\"stop_reason\":\"end_turn\",\"content\":[{{\"type\":\"text\",\"text\":\"done\"}}]}}}}",
        iso(ts)
    )
}

fn stop_hook(ts: i64) -> String {
    format!("{{\"type\":\"system\",\"subtype\":\"stop_hook_summary\",\"timestamp\":\"{}\"}}", iso(ts))
}

fn ask(ts: i64, id: &str) -> String {
    tool_use(
        ts,
        id,
        "AskUserQuestion",
        "{\"questions\":[{\"question\":\"Which?\",\"header\":\"H\",\"multiSelect\":false,\"options\":[{\"label\":\"a\",\"description\":\"a\"},{\"label\":\"b\",\"description\":\"b\"},{\"label\":\"c\",\"description\":\"c\"}]}]}",
    )
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

const MIN: i64 = 60_000;

fn set_mtime(p: &Path, ms: i64) {
    filetime::set_file_mtime(
        p,
        filetime::FileTime::from_unix_time(ms / 1000, ((ms % 1000) * 1_000_000) as u32),
    )
    .unwrap();
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    probe: Probe,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        Env { _tmp: tmp, root, probe: Probe::default() }
    }

    fn path(&self, sid: &str) -> PathBuf {
        self.root.join(format!("projects/C--q/{sid}.jsonl"))
    }

    fn registry(&self, pid: u32, sid: &str, status: &str) {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
        std::fs::write(
            self.root.join("sessions").join(format!("{pid}.json")),
            format!("{{\"pid\":{pid},\"sessionId\":\"{sid}\",\"cwd\":\"C:\\\\q\",\"status\":\"{status}\"}}"),
        )
        .unwrap();
        self.probe.0.lock().unwrap().insert(pid);
    }

    fn office(&self, window: u32, finished: u32) -> Office {
        let cfg = Config {
            claude_dir: self.root.clone(),
            active_window_minutes: window,
            finished_max_minutes: finished,
            ..Config::default()
        };
        Office::new(cfg, Box::new(self.probe.clone()))
    }
}

fn find(o: &Office, sid: &str) -> Option<SessionView> {
    o.snapshot().sessions.into_iter().find(|s| s.id == sid)
}

fn session(o: &Office) -> SessionView {
    find(o, "s1").expect("session s1")
}

fn q(n_opts: usize, qlen: usize, hlen: usize, llen: usize, dlen: usize) -> String {
    let opts: Vec<String> = (0..n_opts)
        .map(|i| format!("{{\"label\":\"{}{i}\",\"description\":\"{}\"}}", "l".repeat(llen), "d".repeat(dlen)))
        .collect();
    format!(
        "{{\"question\":\"{}\",\"header\":\"{}\",\"multiSelect\":false,\"options\":[{}]}}",
        "q".repeat(qlen),
        "h".repeat(hlen),
        opts.join(",")
    )
}

fn scan_one(lines: Vec<String>, registry: bool) -> SessionView {
    let env = Env::new();
    if registry {
        env.registry(7, "s1", "waiting");
    }
    append(&env.path("s1"), &lines);
    let mut o = env.office(30, 240);
    o.initial_scan(now_ms());
    session(&o)
}

#[test]
fn caps_questions_options_and_strings() {
    let t = now_ms() - 10_000;
    let qs: Vec<String> = (0..10).map(|_| q(14, 1500, 80, 400, 700)).collect();
    let input = format!("{{\"questions\":[{}]}}", qs.join(","));
    let s = scan_one(vec![user_prompt(t - 5_000, "go"), tool_use(t, "q1", "AskUserQuestion", &input)], false);
    match s.wait_detail {
        Some(WaitDetail::Questions { questions }) => {
            assert_eq!(questions.len(), 8, "questions cap");
            let first = &questions[0];
            assert_eq!(first.options.len(), 12, "options cap");
            assert_eq!(first.question.chars().count(), 1000, "question cap");
            assert_eq!(first.header.as_ref().unwrap().chars().count(), 60, "header cap");
            assert!(first.options[0].label.chars().count() <= 300, "label cap");
            assert!(first.options[0].description.as_ref().unwrap().chars().count() <= 600, "description cap");
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn permission_non_bash_uses_target() {
    let t = now_ms() - 10_000;
    let s = scan_one(
        vec![user_prompt(t - 5_000, "go"), tool_use(t, "r1", "Read", "{\"file_path\":\"C:/x/y.txt\"}")],
        true,
    );
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Permission));
    match s.wait_detail {
        Some(WaitDetail::Tool { tool, command: None, target: Some(t), .. }) => {
            assert_eq!(tool, "Read");
            assert!(t.contains("y.txt"));
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn bash_with_non_string_command_does_not_panic() {
    let t = now_ms() - 10_000;
    let s = scan_one(vec![user_prompt(t - 5_000, "go"), tool_use(t, "b1", "Bash", "{\"command\":123}")], true);
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Permission));
    if let Some(WaitDetail::Tool { command, .. }) = s.wait_detail {
        assert_eq!(command, None);
    }
}

#[test]
fn multibyte_command_truncates_on_char_boundary() {
    let t = now_ms() - 10_000;
    let cmd = "\u{00e9}\u{20ac}".repeat(25_000);
    let s = scan_one(
        vec![user_prompt(t - 5_000, "go"), tool_use(t, "b1", "Bash", &format!("{{\"command\":\"{cmd}\"}}"))],
        true,
    );
    match s.wait_detail {
        Some(WaitDetail::Tool { command: Some(c), truncated, .. }) => {
            assert!(truncated);
            assert_eq!(c.chars().count(), 32_768);
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn question_wins_over_older_pending_command_detail() {
    let t = now_ms() - 10_000;
    let s = scan_one(
        vec![
            user_prompt(t - 5_000, "go"),
            tool_use(t, "b1", "Bash", "{\"command\":\"ls\"}"),
            ask(t + 1, "q1"),
        ],
        true,
    );
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Question));
    assert!(matches!(s.wait_detail, Some(WaitDetail::Questions { .. })), "{:?}", s.wait_detail);
}

#[test]
fn finished_has_no_detail() {
    let t = now_ms() - 10_000;
    let s = scan_one(vec![user_prompt(t - 9_000, "go"), end_turn(t), stop_hook(t + 100)], true);
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Finished));
    assert_eq!(s.wait_detail, None);
}

#[test]
fn finished_max_minutes_is_clamped() {
    for (v, ms) in [(0u32, 60_000i64), (20_000, 10_080 * 60_000), (240, 240 * 60_000)] {
        let cfg = Config { finished_max_minutes: v, ..Config::default() };
        assert_eq!(cfg.finished_max_ms(), ms, "value {v}");
    }
}

#[test]
fn many_pending_commands_keep_oldest_detail() {
    let t = now_ms() - 60_000;
    let mut lines = vec![user_prompt(t - 5_000, "go")];
    for i in 0..30 {
        lines.push(tool_use(t + i, &format!("b{i}"), "Bash", &format!("{{\"command\":\"cmd-{i}\"}}")));
    }
    let s = scan_one(lines, true);
    match s.wait_detail {
        // Observation: with >16 pending the oldest's full command is evicted from the detail map and the
        // card falls back to the 200-char `target` (not flagged as truncated).
        Some(WaitDetail::Tool { command, target, .. }) => {
            assert_eq!(command.or(target).as_deref(), Some("cmd-0"));
        }
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn permission_for_each_tool_kind_has_detail() {
    let mut bad: Vec<&str> = vec![];
    let t = now_ms() - 10_000;
    for (tool, input) in [
        ("Read", "{\"file_path\":\"C:/x/y.txt\"}"),
        ("Edit", "{\"file_path\":\"C:/x/y.txt\",\"old_string\":\"a\",\"new_string\":\"b\"}"),
        ("Write", "{\"file_path\":\"C:/x/y.txt\",\"content\":\"a\"}"),
        ("WebFetch", "{\"url\":\"https://example.com/a\"}"),
        ("Bash", "{\"command\":\"ls\"}"),
        ("PowerShell", "{\"command\":\"dir\"}"),
    ] {
        let s = scan_one(vec![user_prompt(t - 5_000, "go"), tool_use(t, "p1", tool, input)], true);
        assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Permission), "{tool}");
        if s.wait_detail.is_none() { bad.push(tool); }
    }
    assert!(bad.is_empty(), "tools with no wait_detail: {bad:?}");
}
