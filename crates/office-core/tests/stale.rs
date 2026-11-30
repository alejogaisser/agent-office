//! «Vieja» classification (S4b): quiet, no process, never for question/permission. Synthetic data only.
use office_core::{Config, Office, ProcessProbe, SessionStatus, SessionView, StaleReason};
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
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}


const MIN: i64 = 60_000;

impl Env {
    /// An empty `sessions/` folder: the registry is in use, but nobody has this session open.
    fn sessions_dir(&self) {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
    }

    fn finished(&self, t: i64) {
        append(&self.main, &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    }
}

#[test]
fn stale_quiet_after_threshold() {
    let env = Env::new();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real + 59 * MIN);
    assert_eq!(session(&o).stale, None);
    let mut o = env.office();
    o.initial_scan(real + 61 * MIN);
    let s = session(&o);
    assert_eq!(s.stale, Some(StaleReason::Quiet));
    assert!(s.wait.is_some(), "the wait stays");
}

#[test]
fn stale_no_process_for_mtime_session() {
    let env = Env::new();
    env.sessions_dir();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).stale, Some(StaleReason::NoProcess));

    let env = Env::new();
    env.sessions_dir();
    let t = real - 5_000;
    append(&env.main, &[user_prompt(t - 1_000, "go"), tool_use(t, "b1", "Bash", "{\"command\":\"ls\"}")]);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).stale, None);
}

#[test]
fn stale_never_for_question_or_permission() {
    let env = Env::new();
    env.sessions_dir();
    let real = now_ms();
    append(&env.main, &[user_prompt(real - 5_000, "go"), ask(real - 1_000, "q1")]);
    let mut o = env.office();
    o.initial_scan(real + 3 * 60 * MIN);
    let s = session(&o);
    assert!(s.wait.is_some());
    assert_eq!(s.stale, None);

    let env = Env::new();
    env.registry(8, "waiting");
    append(&env.main, &[user_prompt(real - 5_000, "go"), tool_use(real - 1_000, "r1", "Read", "{\"file_path\":\"a.ts\"}")]);
    let mut o = env.office();
    o.initial_scan(real + 2 * 60 * MIN);
    let s = session(&o);
    assert!(s.wait.is_some());
    assert_eq!(s.stale, None);
}

#[test]
fn stale_registry_off_disables_no_process() {
    let real = now_ms();
    // folder missing
    let env = Env::new();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real + 10 * MIN);
    assert_eq!(session(&o).stale, None);
    // switched off in config
    let env = Env::new();
    env.sessions_dir();
    env.finished(real - 30_000);
    let cfg = Config { claude_dir: env.root.clone(), use_session_registry: false, ..Config::default() };
    let mut o = Office::new(cfg, Box::new(env.probe.clone()));
    o.initial_scan(real + 10 * MIN);
    assert_eq!(session(&o).stale, None);
}

#[test]
fn stale_clears_on_activity() {
    let env = Env::new();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    let now = real + 61 * MIN;
    o.initial_scan(now);
    assert_eq!(session(&o).stale, Some(StaleReason::Quiet));
    append(&env.main, &[user_prompt(now - 1_000, "again")]);
    let d = o.on_paths_changed(&[env.main.clone()], now).expect("delta");
    let h = d.sessions_upserted.iter().find(|h| h.id == "s1").expect("header");
    assert_eq!(h.stale, None);
    assert_eq!(session(&o).stale, None);
}

#[test]
fn stale_reopened_registry_clears() {
    let env = Env::new();
    env.sessions_dir();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).stale, Some(StaleReason::NoProcess));
    env.registry(8, "busy");
    let reg = env.root.join("sessions/8.json");
    o.on_paths_changed(&[reg], real + 1_000);
    assert_eq!(session(&o).stale, None);
}

/// Ticks through the earlier deadlines (sleep, etc.) and returns the one at `target`.
fn walk_to(o: &mut Office, target: i64) {
    for _ in 0..20 {
        let d = o.next_deadline_ms().expect("deadline");
        assert!(d <= target, "no deadline past the stale one: {d} > {target}");
        if d == target {
            return;
        }
        o.tick(d);
    }
    panic!("stale deadline never reached");
}

#[test]
fn stale_flip_emits_delta() {
    let env = Env::new();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).stale, None);
    let target = mtime(&env.main) + 60 * MIN + 1;
    walk_to(&mut o, target);
    assert_eq!(session(&o).stale, None);
    let delta = o.tick(target).expect("delta");
    let h = delta.sessions_upserted.iter().find(|h| h.id == "s1").expect("header");
    assert_eq!(h.stale, Some(StaleReason::Quiet));
}

#[test]
fn stale_deadline_never_past() {
    let env = Env::new();
    let real = now_ms();
    env.finished(real - 30_000);
    let mut o = env.office();
    o.initial_scan(real);
    let target = mtime(&env.main) + 60 * MIN + 1;
    walk_to(&mut o, target);
    o.tick(target);
    assert_eq!(session(&o).stale, Some(StaleReason::Quiet));
    assert!(o.next_deadline_ms().map_or(true, |x| x > target));
}

#[test]
fn stale_closed_is_none() {
    let env = Env::new();
    env.registry(8, "busy");
    let real = now_ms();
    append(&env.main, &[user_prompt(real - 5_000, "go"), tool_use(real - 1_000, "r1", "Read", "{\"file_path\":\"a.ts\"}")]);
    let mut o = env.office();
    o.initial_scan(real + 2 * 60 * MIN);
    env.probe.0.lock().unwrap().clear();
    o.on_paths_changed(&[env.root.join("sessions/8.json")], real + 2 * 60 * MIN);
    let s = session(&o);
    assert_eq!(s.status, SessionStatus::Closed);
    assert_eq!(s.stale, None);
}

#[test]
fn stale_after_ms_clamps() {
    let c = |m| Config { stale_after_minutes: m, ..Config::default() };
    assert_eq!(c(0).stale_after_ms(), 60_000);
    assert_eq!(c(99_999).stale_after_ms(), 604_800_000);
    assert_eq!(Config::default().stale_after_ms(), 3_600_000);
}
