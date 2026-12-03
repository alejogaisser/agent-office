//! S13: the core tells the control which question each session waits on (`wait_tool_use_id`,
//! `Office::pending_questions`) so the host can match a hold with a card.
use office_core::{Config, Office, ProcessProbe, SessionView, WaitReason};
use std::io::Write;
use std::path::{Path, PathBuf};

struct NoProc;
impl ProcessProbe for NoProc {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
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
    format!("{{\"type\":\"user\",\"timestamp\":\"{}\",\"cwd\":\"C:\\\\q\",\"message\":{{\"role\":\"user\",\"content\":\"go\"}}}}", iso(ts))
}

fn ask(ts: i64, id: &str) -> String {
    format!(
        "{{\"type\":\"assistant\",\"timestamp\":\"{}\",\"message\":{{\"id\":\"m_{id}\",\"stop_reason\":\"tool_use\",\"content\":[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"AskUserQuestion\",\"input\":{{\"questions\":[{{\"question\":\"Which?\",\"header\":\"H\",\"multiSelect\":false,\"options\":[{{\"label\":\"a\",\"description\":\"a\"}},{{\"label\":\"b\",\"description\":\"b\"}}]}}]}}}}]}}}}",
        iso(ts)
    )
}

fn result(ts: i64, id: &str) -> String {
    format!(
        "{{\"type\":\"user\",\"timestamp\":\"{}\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":\"ok\"}}]}}}}",
        iso(ts)
    )
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

fn session(o: &Office, sid: &str) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == sid).expect("session")
}

#[test]
fn control_wait_tool_use_id_and_pending_questions() {
    let tmp = tempfile::tempdir().unwrap();
    let root: PathBuf = tmp.path().to_path_buf();
    let now = now_ms();
    let main = root.join("projects/C--q/s1.jsonl");
    append(&main, &[prompt(now - 5_000), ask(now - 2_000, "toolu_q1")]);
    // a second session with nothing pending
    append(&root.join("projects/C--q/s2.jsonl"), &[prompt(now - 4_000)]);
    let cfg = Config { claude_dir: root.clone(), ..Config::default() };
    let mut o = Office::new(cfg, Box::new(NoProc));
    o.initial_scan(now);
    let s = session(&o, "s1");
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Question));
    assert_eq!(s.wait_tool_use_id.as_deref(), Some("toolu_q1"));
    assert_eq!(o.pending_questions(), vec![("s1".to_string(), "toolu_q1".to_string())]);
    assert_eq!(session(&o, "s2").wait_tool_use_id, None);
    // serialized only when present
    let v = serde_json::to_value(session(&o, "s2")).unwrap();
    assert!(v.get("waitToolUseId").is_none());
    assert_eq!(serde_json::to_value(session(&o, "s1")).unwrap()["waitToolUseId"], "toolu_q1");
    // the answer: nothing pending any more
    append(&main, &[result(now - 1_000, "toolu_q1")]);
    o.on_paths_changed(&[main.clone()], now);
    assert_eq!(session(&o, "s1").wait_tool_use_id, None);
    assert!(o.pending_questions().is_empty());
}
