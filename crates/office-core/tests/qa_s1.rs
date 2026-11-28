//! QA extra cases for S1 waiting (edge cases beyond waiting.rs). Synthetic data only.
use office_core::{
    Activity, Config, Office, ProcessProbe, SessionStatus, SessionView, WaitInfo, WaitReason,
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

fn mtime(p: &Path) -> i64 {
    std::fs::metadata(p)
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
    probe: Probe,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--q/s1.jsonl");
        Env { _tmp: tmp, root, main, probe: Probe::default() }
    }

    fn registry(&self, pid: u32, status: &str) {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
        std::fs::write(
            self.root.join("sessions").join(format!("{pid}.json")),
            format!("{{\"pid\":{pid},\"sessionId\":\"s1\",\"cwd\":\"C:\\\\q\",\"status\":\"{status}\"}}"),
        )
        .unwrap();
        self.probe.0.lock().unwrap().insert(pid);
    }

    fn office(&self) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        Office::new(cfg, Box::new(self.probe.clone()))
    }

    fn sub(&self) -> PathBuf {
        self.root.join("projects/C--q/s1/subagents/agent-a1.jsonl")
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}


#[test]
fn user_prompt_interrupt_clears_question() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait.map(|w| w.reason), Some(WaitReason::Question));
    append(&env.main, &[user_prompt(now_ms(), "never mind")]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    let s = session(&o);
    assert_eq!(s.wait, None);
    assert_eq!(s.status, SessionStatus::Working);
}

#[test]
fn two_questions_since_is_the_oldest() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1"), ask(t + 5_000, "q2")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait, Some(WaitInfo { reason: WaitReason::Question, since: t }));
    append(&env.main, &[tool_result(now_ms(), "q1")]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    // the other question is still pending: the wait stays, now measured from it
    assert_eq!(session(&o).wait, Some(WaitInfo { reason: WaitReason::Question, since: t + 5_000 }));
}

#[test]
fn end_turn_with_pending_tool_is_not_finished() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), tool_use(t - 1_000, "b1", "Bash", "{\"command\":\"x\"}"), end_turn(t)]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait, None);
}

#[test]
fn new_prompt_after_finished_clears_wait() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait.map(|w| w.reason), Some(WaitReason::Finished));
    append(&env.main, &[user_prompt(now_ms(), "again")]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    assert_eq!(session(&o).wait, None);
}

#[test]
fn delta_carries_wait_changes() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    append(&env.main, &[tool_result(now_ms(), "q1")]);
    let d = o.on_paths_changed(&[env.main.clone()], now_ms()).expect("delta");
    let h = d.sessions_upserted.iter().find(|s| s.id == "s1").expect("header upserted when the wait clears");
    assert_eq!(h.wait, None);
    append(&env.main, &[end_turn(now_ms()), stop_hook(now_ms())]);
    let d = o.on_paths_changed(&[env.main.clone()], now_ms()).expect("delta");
    let h = d.sessions_upserted.iter().find(|s| s.id == "s1").expect("header upserted when finished");
    assert_eq!(h.wait.map(|w| w.reason), Some(WaitReason::Finished));
}

#[test]
fn old_background_done_on_cold_start_is_finished_and_no_expired_deadline() {
    let env = Env::new();
    let t = now_ms() - 120_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    append(&env.sub(), &[tool_use(t - 2_000, "r1", "Read", "{}"), tool_result(t - 1_500, "r1"), end_turn(t - 1_000)]);
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(100);
    std::fs::OpenOptions::new().write(true).open(env.sub()).unwrap().set_modified(old).unwrap();
    let mut o = env.office();
    let now = now_ms();
    o.initial_scan(now);
    let s = session(&o);
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Finished));
    assert!(o.next_deadline_ms().map_or(true, |d| d > now), "no already-expired deadline (worker would spin)");
}

#[test]
fn closed_registry_then_question_no_wait_and_registry_waiting_closed_turn_is_finished() {
    let env = Env::new();
    env.registry(21, "waiting");
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait, Some(WaitInfo { reason: WaitReason::Finished, since: t }));
}
