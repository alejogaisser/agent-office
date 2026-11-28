//! Wait derivation (S1): question, finished, permission, background settle. Synthetic data only.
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
fn question_pending_is_wait_and_answer_clears() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Question, since: t }));
    assert_eq!(s.status, SessionStatus::Waiting);
    assert_eq!(s.agents[0].activity, Activity::Waiting);

    append(&env.main, &[tool_result(now_ms(), "q1")]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    let s = session(&o);
    assert_eq!(s.wait, None);
    assert_eq!(s.status, SessionStatus::Working);
}

#[test]
fn finished_after_turn_end() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Finished, since: t }));
    assert_eq!(s.status, SessionStatus::Waiting);
}

#[test]
fn finished_survives_sleeping() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 30_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    let mut o = env.office();
    o.initial_scan(now);
    o.tick(now + 301_000);
    let s = session(&o);
    assert_eq!(s.agents[0].activity, Activity::Sleeping);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Finished, since: t }));
}

#[test]
fn background_subagent_blocks_finished() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(
        &env.main,
        &[
            user_prompt(t - 5_000, "go"),
            tool_use(
                t - 4_000,
                "ag1",
                "Agent",
                "{\"subagent_type\":\"general-purpose\",\"description\":\"d\",\"run_in_background\":true}",
            ),
            tool_result(t - 3_000, "ag1"),
            end_turn(t),
            stop_hook(t + 100),
        ],
    );
    append(&env.sub(), &[tool_use(t - 2_000, "r1", "Read", "{\"file_path\":\"a.ts\"}")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let s = session(&o);
    assert_eq!(s.wait, None);
    assert_eq!(s.status, SessionStatus::Working);

    // subagent finishes: settling, no wait yet
    append(&env.sub(), &[tool_result(now_ms(), "r1"), end_turn(now_ms())]);
    o.on_paths_changed(&[env.sub()], now_ms());
    assert_eq!(session(&o).wait, None);

    // Main gets the notice and closes again
    let close = now_ms();
    append(&env.main, &[user_prompt(close, "<task-notification>"), end_turn(close), stop_hook(close)]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Finished, since: close }));
    assert_eq!(s.status, SessionStatus::Waiting);
}

#[test]
fn background_done_without_resume_settles() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    append(&env.sub(), &[tool_use(t - 2_000, "r1", "Read", "{\"file_path\":\"a.ts\"}")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait, None);

    append(&env.sub(), &[tool_result(now_ms(), "r1"), end_turn(now_ms())]);
    o.on_paths_changed(&[env.sub()], now_ms());
    let m = mtime(&env.sub());
    assert_eq!(session(&o).wait, None);
    assert!(o.next_deadline_ms().expect("deadline") <= m + 15_000);

    o.tick(m + 15_000);
    assert_eq!(session(&o).wait, Some(WaitInfo { reason: WaitReason::Finished, since: m }));
    assert!(o.next_deadline_ms().map_or(true, |d| d > m + 15_000));
}

#[test]
fn registry_waiting_mid_turn_is_permission() {
    let env = Env::new();
    env.registry(8, "waiting");
    let t = now_ms() - 10_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), tool_use(t, "r1", "Read", "{\"file_path\":\"a.ts\"}")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Permission, since: t }));

    append(&env.main, &[tool_result(t + 1_000, "r1"), end_turn(t + 2_000), stop_hook(t + 2_100)]);
    o.on_paths_changed(&[env.main.clone()], now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Finished, since: t + 2_000 }));
}

#[test]
fn stuck_busy_registry_question_still_detected() {
    let env = Env::new();
    env.registry(9, "busy");
    let t = now_ms() - 10_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Question, since: t }));
}

#[test]
fn closed_session_has_no_wait() {
    let env = Env::new();
    env.registry(11, "idle");
    let t = now_ms() - 10_000;
    append(&env.main, &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    assert_eq!(session(&o).wait.map(|w| w.reason), Some(WaitReason::Question));

    env.probe.0.lock().unwrap().remove(&11);
    o.tick(now_ms());
    let s = session(&o);
    assert_eq!(s.status, SessionStatus::Closed);
    assert_eq!(s.wait, None);
}

#[test]
fn wait_serializes_camel_case() {
    let w = WaitInfo { reason: WaitReason::Question, since: 42 };
    assert_eq!(serde_json::to_string(&w).unwrap(), "{\"reason\":\"question\",\"since\":42}");

    let env = Env::new();
    append(&env.main, &[user_prompt(now_ms() - 1_000, "go"), tool_use(now_ms(), "r1", "Read", "{}")]);
    let mut o = env.office();
    o.initial_scan(now_ms());
    let v = serde_json::to_value(session(&o)).unwrap();
    assert!(v.get("wait").expect("wait key present").is_null());
}
