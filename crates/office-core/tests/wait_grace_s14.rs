//! S14 (AC178): the registry can say «waiting» a moment before the `AskUserQuestion` line is
//! read. Without a pending call there is a grace (1.5 s from `updatedAt`) so «Permiso» does not
//! flash; with a pending call it is a Permission at once; without a usable `updatedAt`, no grace.
use office_core::{Config, Delta, Office, ProcessProbe, SessionView, WaitReason};
use std::io::Write;
use std::path::{Path, PathBuf};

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
    format!("{{\"type\":\"user\",\"timestamp\":\"{}\",\"cwd\":\"C:\\\\q\",\"message\":{{\"role\":\"user\",\"content\":\"go\"}}}}", iso(ts))
}

fn tool_use(ts: i64, id: &str, name: &str, input: &str) -> String {
    format!(
        "{{\"type\":\"assistant\",\"timestamp\":\"{}\",\"message\":{{\"id\":\"m_{id}\",\"stop_reason\":\"tool_use\",\"content\":[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"{name}\",\"input\":{input}}}]}}}}",
        iso(ts)
    )
}

fn ask(ts: i64, id: &str) -> String {
    tool_use(
        ts,
        id,
        "AskUserQuestion",
        "{\"questions\":[{\"question\":\"Which?\",\"header\":\"H\",\"multiSelect\":false,\"options\":[{\"label\":\"a\",\"description\":\"a\"},{\"label\":\"b\",\"description\":\"b\"}]}]}",
    )
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        Env { root: tmp.path().to_path_buf(), _tmp: tmp }
    }
    fn path(&self) -> PathBuf {
        self.root.join("projects/C--q/s1.jsonl")
    }
    fn registry(&self, status: &str, updated_at: i64) {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
        std::fs::write(
            self.root.join("sessions/8.json"),
            format!("{{\"pid\":8,\"sessionId\":\"s1\",\"cwd\":\"C:\\\\q\",\"status\":\"{status}\",\"updatedAt\":{updated_at}}}"),
        )
        .unwrap();
    }
    fn office(&self) -> Office {
        Office::new(Config { claude_dir: self.root.clone(), ..Config::default() }, Box::new(Alive))
    }
}

fn reason(o: &Office) -> Option<WaitReason> {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").and_then(|s| s.wait).map(|w| w.reason)
}

fn has_permission(d: &Delta) -> bool {
    d.sessions_upserted.iter().any(|s: &SessionView| s.wait.as_ref().map(|w| w.reason) == Some(WaitReason::Permission))
}

#[test]
fn grace_holds_the_permission_until_updated_at_plus_1500() {
    let env = Env::new();
    let now = now_ms();
    let upd = now - 200;
    append(&env.path(), &[prompt(now - 5_000)]);
    env.registry("waiting", upd);
    let mut o = env.office();
    o.initial_scan(now);
    assert_eq!(reason(&o), None, "no wait during the grace");
    let d = o.next_deadline_ms().expect("a deadline");
    assert!(d <= upd + 1500, "the grace end is a deadline: {d}");
    assert!(d > now);
    let delta = o.tick(upd + 1499);
    assert_eq!(reason(&o), None);
    assert!(delta.map_or(true, |d| !has_permission(&d)));
    let delta = o.tick(upd + 1500).expect("the Permission appears");
    assert!(has_permission(&delta));
    assert_eq!(reason(&o), Some(WaitReason::Permission));
}

#[test]
fn the_question_line_inside_the_grace_never_shows_a_permission() {
    let env = Env::new();
    let now = now_ms();
    append(&env.path(), &[prompt(now - 5_000)]);
    env.registry("waiting", now - 100);
    let mut o = env.office();
    let mut deltas: Vec<Delta> = Vec::new();
    o.initial_scan(now);
    assert_eq!(reason(&o), None);
    append(&env.path(), &[ask(now + 300, "toolu_q")]);
    deltas.extend(o.on_paths_changed(&[env.path()], now + 400));
    assert_eq!(reason(&o), Some(WaitReason::Question));
    for t in [now + 500, now + 1_450, now + 1_600, now + 5_000] {
        deltas.extend(o.tick(t));
        assert_eq!(reason(&o), Some(WaitReason::Question), "at +{}", t - now);
    }
    assert!(deltas.iter().all(|d| !has_permission(d)), "no delta ever carries a Permission");
}

#[test]
fn a_pending_call_is_a_permission_at_once() {
    let env = Env::new();
    let now = now_ms();
    append(&env.path(), &[prompt(now - 5_000), tool_use(now - 300, "toolu_b", "Bash", "{\"command\":\"ls\"}")]);
    env.registry("waiting", now - 100);
    let mut o = env.office();
    o.initial_scan(now);
    assert_eq!(reason(&o), Some(WaitReason::Permission));
}

#[test]
fn without_a_usable_updated_at_there_is_no_grace() {
    for upd in [0, now_ms() + 60_000] {
        let env = Env::new();
        let now = now_ms();
        append(&env.path(), &[prompt(now - 5_000)]);
        env.registry("waiting", upd);
        let mut o = env.office();
        o.initial_scan(now);
        assert_eq!(reason(&o), Some(WaitReason::Permission), "updatedAt {upd}");
    }
}

#[test]
fn waiting_for_user_lists_questions_and_permissions_sorted() {
    let env = Env::new();
    let now = now_ms();
    append(&env.path(), &[prompt(now - 5_000), tool_use(now - 300, "toolu_b", "Bash", "{\"command\":\"ls\"}")]);
    env.registry("waiting", now - 100);
    append(&env.root.join("projects/C--q/s0.jsonl"), &[prompt(now - 4_000), ask(now - 2_000, "toolu_q")]);
    append(&env.root.join("projects/C--q/s2.jsonl"), &[prompt(now - 4_000)]);
    let mut o = env.office();
    o.initial_scan(now);
    assert_eq!(o.waiting_for_user(), vec!["s0".to_string(), "s1".to_string()]);
}
