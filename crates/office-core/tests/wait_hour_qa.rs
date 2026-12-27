//! QA of the hour of a permission wait (`statusUpdatedAt`): orders of events. Synthetic data only.
use office_core::{Config, Office, ProcessProbe, WaitInfo, WaitReason};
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

    /// A registry entry with more fields, as JSON text so that they can be broken.
    fn entry(&self, pid: u32, session: &str, status: &str, more: &str) -> PathBuf {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
        let path = self.root.join("sessions").join(format!("{pid}.json"));
        std::fs::write(
            &path,
            format!("{{\"pid\":{pid},\"sessionId\":\"{session}\",\"cwd\":\"C:\\\\q\",\"status\":\"{status}\"{more}}}"),
        )
        .unwrap();
        self.probe.0.lock().unwrap().insert(pid);
        path
    }

    fn office(&self) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        Office::new(cfg, Box::new(self.probe.clone()))
    }
}

const MIN: i64 = 60_000;

fn hours(status_hour: i64, updated: i64) -> String {
    format!(",\"statusUpdatedAt\":{status_hour},\"updatedAt\":{updated}")
}

fn call(ts: i64, id: &str) -> String {
    tool_use(ts, id, "Agent", "{\"subagent_type\":\"general-purpose\",\"description\":\"d\"}")
}

fn wait_of(o: &Office, id: &str) -> Option<WaitInfo> {
    o.snapshot().sessions.into_iter().find(|s| s.id == id).and_then(|s| s.wait)
}

fn since(o: &Office) -> i64 {
    let wait = wait_of(o, "s1").expect("a wait");
    assert_eq!(wait.reason, WaitReason::Permission);
    wait.since
}

fn open(now: i64, lines: &[String], more: &str) -> (Env, Office) {
    let env = Env::new();
    env.entry(8, "s1", "waiting", more);
    append(&env.main, lines);
    let mut o = env.office();
    o.initial_scan(now);
    (env, o)
}

#[test]
fn waiting_busy_waiting_takes_the_new_hour() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(t + MIN, t + MIN));
    assert_eq!(since(&o), t + MIN);
    let p = env.entry(8, "s1", "busy", &hours(now + 1_000, now + 1_000));
    o.on_paths_changed(&[p], now + 1_000);
    assert_eq!(wait_of(&o, "s1"), None);
    let p = env.entry(8, "s1", "waiting", &hours(now + 2_000, now + 2_000));
    o.on_paths_changed(&[p], now + 2_000);
    assert_eq!(since(&o), now + 2_000);
    for at in [3_000, 20_000, 40_000] {
        o.poll(now + at);
        assert_eq!(since(&o), now + 2_000, "+{at}");
    }
}

#[test]
fn a_dead_process_of_the_session_does_not_give_its_hour() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let env = Env::new();
    env.entry(7, "s1", "waiting", &hours(t + MIN, now - 1_000)); // newer `updatedAt`, dead
    env.probe.0.lock().unwrap().remove(&7);
    env.entry(8, "s1", "waiting", &hours(t + 30 * MIN, t + 30 * MIN));
    append(&env.main, &[user_prompt(t - 5_000, "go"), call(t, "ag1")]);
    let mut o = env.office();
    o.initial_scan(now);
    assert_eq!(since(&o), t + 30 * MIN);
}

#[test]
fn after_a_clear_the_new_session_does_not_take_the_hour_of_the_old_one() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(t + MIN, t + MIN));
    let second = env.root.join("projects/C--q/s2.jsonl");
    append(&second, &[user_prompt(now + 500, "again")]);
    let p = env.entry(8, "s2", "waiting", &hours(now + 1_000, now + 1_000));
    o.on_paths_changed(&[p, second], now + 1_000);
    o.tick(now + 3_000);
    assert_eq!(wait_of(&o, "s1"), None);
    assert_eq!(wait_of(&o, "s2").expect("s2 waits").since, now + 1_000);
}

#[test]
fn a_session_resumed_in_another_process_takes_the_hour_of_that_one() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(t + MIN, t + MIN));
    env.probe.0.lock().unwrap().remove(&8);
    o.tick(now + 500);
    let p = env.entry(9, "s1", "waiting", &(hours(now + 1_000, now + 1_000) + &format!(",\"startedAt\":{}", now + 600)));
    o.on_paths_changed(&[p], now + 1_000);
    o.tick(now + 3_000);
    assert_eq!(since(&o), now + 1_000);
}

#[test]
fn opened_with_the_wait_already_started_and_the_call_out_of_the_tail() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let env = Env::new();
    env.entry(8, "s1", "waiting", &hours(t + 30 * MIN, now - MIN));
    let filler: Vec<String> = (0..200).map(|i| user_prompt(t + MIN + i, "filler filler filler")).collect();
    append(&env.main, &[user_prompt(t - 5_000, "go"), call(t, "ag1")]);
    append(&env.main, &filler);
    let cfg = Config { claude_dir: env.root.clone(), max_initial_read_bytes: 4_096, ..Config::default() };
    let mut o = Office::new(cfg, Box::new(env.probe.clone()));
    o.initial_scan(now);
    assert_eq!(since(&o), t + 30 * MIN);
}

#[test]
fn a_call_read_after_the_registry_does_not_move_since() {
    let now = now_ms();
    let asked = now - 5_000;
    let (env, mut o) = open(now, &[user_prompt(asked - MIN, "go")], &hours(asked, asked));
    assert_eq!(since(&o), asked);
    append(&env.main, &[call(asked - 200, "ag1")]);
    o.on_paths_changed(std::slice::from_ref(&env.main), now + 100);
    assert_eq!(since(&o), asked);
}

#[test]
fn the_end_of_parallel_calls_while_it_waits() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let lines = [user_prompt(t - 5_000, "go"), call(t, "a"), call(t + MIN, "b")];
    let (env, mut o) = open(now, &lines, &hours(t + 30 * MIN, t + 30 * MIN));
    for (at, done) in [(100, "a"), (200, "b")] {
        append(&env.main, &[tool_result(now + at, done)]);
        o.on_paths_changed(std::slice::from_ref(&env.main), now + at);
        assert_eq!(since(&o), t + 30 * MIN, "after the end of {done}");
    }
}

/// The clock went back a little after the registry was written (a time sync).
#[test]
fn an_hour_a_few_seconds_ahead_does_not_move_on_a_reread() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (_env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(now + 3_000, now + 3_000));
    let first = since(&o);
    o.poll(now + 16_000);
    assert_eq!(since(&o), first, "moved by {} ms", since(&o) - first);
}

#[test]
fn an_hour_far_ahead_does_not_move_on_a_reread_when_the_clock_reaches_it() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (_env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(now + MIN, now + MIN));
    let first = since(&o);
    assert_eq!(first, t);
    o.poll(now + 2 * MIN);
    assert_eq!(since(&o), first, "moved by {} ms", since(&o) - first);
}

/// The worker takes `now` before it reads the registry: the next read must not give another `since`.
#[test]
fn an_hour_a_few_ms_after_now_does_not_move_on_a_reread() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let (_env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &hours(now + 30, now + 30));
    let first = since(&o);
    o.poll(now + 16_000);
    assert_eq!(since(&o), first, "moved by {} ms", since(&o) - first);
}

/// Without a usable hour of status, `updatedAt` counts as of the read that brings it, even when it moves.
#[test]
fn an_updated_at_that_moves_is_judged_by_its_own_read() {
    let now = now_ms();
    let start = now - 10 * MIN;
    for status in ["", ",\"statusUpdatedAt\":5"] {
        let more = |updated: i64| format!("{status},\"updatedAt\":{updated}");
        let (env, mut o) = open(now, &[user_prompt(start, "go")], &more(now - MIN));
        assert_eq!(since(&o), now - MIN, "{status}");
        let p = env.entry(8, "s1", "waiting", &more(now + 20_000));
        o.on_paths_changed(&[p], now + 20_000);
        o.tick(now + 25_000);
        assert_eq!(since(&o), now + 20_000, "{status}");
    }
}

#[test]
fn a_read_in_the_middle_of_a_write_does_not_start_the_hour_again() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let more = hours(now + MIN, now + MIN);
    let (env, mut o) = open(now, &[user_prompt(t - 5_000, "go"), call(t, "ag1")], &more);
    let p = env.root.join("sessions/8.json");
    std::fs::write(&p, "{\"pid\":8,").unwrap();
    o.on_paths_changed(&[p], now + 2 * MIN);
    let p = env.entry(8, "s1", "waiting", &more);
    o.on_paths_changed(&[p], now + 3 * MIN);
    assert_eq!(since(&o), t);
}
