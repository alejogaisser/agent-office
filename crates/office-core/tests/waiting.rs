//! Wait derivation (S1): question, finished, permission, background settle. Synthetic data only.
use office_core::config::NotifyConfig;
use office_core::notify::{Flush, Notifier};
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
        self.entry(pid, "s1", status, "");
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

// ---- since of a permission --------------------------------------------------------------------

const MIN: i64 = 60_000;

fn agent_call(ts: i64, id: &str) -> String {
    tool_use(ts, id, "Agent", "{\"subagent_type\":\"general-purpose\",\"description\":\"d\"}")
}

fn status_at(at: impl std::fmt::Display) -> String {
    format!(",\"statusUpdatedAt\":{at}")
}

fn updated_at(at: impl std::fmt::Display) -> String {
    format!(",\"updatedAt\":{at}")
}

/// A session that asks for a permission, read at `now`: a prompt at `start` and then `calls`.
fn asking(now: i64, start: i64, calls: &[String], more: &str) -> (Env, Office) {
    let env = Env::new();
    env.entry(8, "s1", "waiting", more);
    append(&env.main, &[user_prompt(start, "go")]);
    append(&env.main, calls);
    let mut o = env.office();
    o.initial_scan(now);
    (env, o)
}

fn permission_since(o: &Office) -> i64 {
    let wait = session(o).wait.expect("a wait");
    assert_eq!(wait.reason, WaitReason::Permission);
    wait.since
}

#[test]
fn a_permission_counts_from_the_hour_of_its_status_and_not_from_a_long_call() {
    let now = now_ms();
    let t = now - 41 * MIN;
    let (_env, o) = asking(now, t - 5_000, &[agent_call(t, "ag1")], &status_at(t + 40 * MIN));
    assert_eq!(permission_since(&o), t + 40 * MIN);
    assert_eq!(o.current_waits()[0].since, t + 40 * MIN);
}

#[test]
fn without_a_later_hour_of_the_status_it_counts_from_the_oldest_call() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let calls = [agent_call(t, "ag1"), tool_use(t + MIN, "r1", "Read", "{}")];
    for more in [String::new(), status_at(t - 1), status_at(5), status_at(t - 10 * MIN) + &updated_at(now - MIN)] {
        let (_env, o) = asking(now, t - 5_000, &calls, &more);
        assert_eq!(permission_since(&o), t, "{more}");
    }
    let (_env, o) = asking(now, t - 5_000, &calls, &status_at(t));
    assert_eq!(permission_since(&o), t);
}

#[test]
fn without_a_pending_call_the_hour_of_the_status_counts() {
    let now = now_ms();
    let asked = now - 10 * MIN;
    // `updatedAt` can move on its own
    let more = status_at(asked) + &updated_at(now - MIN);
    let (_env, o) = asking(now, asked - 5_000, &[], &more);
    assert_eq!(permission_since(&o), asked);
    // the field as text, as the other numbers of the registry can be
    let (_env, o) = asking(now, asked - 5_000, &[], &status_at(format!("\"{asked}\"")));
    assert_eq!(permission_since(&o), asked);
}

#[test]
fn an_hour_older_than_the_session_or_its_process_is_not_taken() {
    let now = now_ms();
    let start = now - 10 * MIN;
    let updated = now - MIN;
    let started = |at: i64| format!(",\"startedAt\":{at}");
    // older than the session
    for old in [5, start - MIN] {
        let (_env, o) = asking(now, start, &[], &(status_at(old) + &updated_at(updated)));
        assert_eq!(permission_since(&o), updated, "{old}");
        let (_env, o) = asking(now, start, &[], &status_at(old));
        assert_eq!(permission_since(&o), start, "{old}, without updatedAt");
    }
    // a session resumed in a process that began later
    let more = status_at(start + MIN) + &updated_at(updated) + &started(start + 5 * MIN);
    let (_env, o) = asking(now, start, &[], &more);
    assert_eq!(permission_since(&o), updated);
}

#[test]
fn a_broken_or_future_hour_keeps_the_entry_and_what_was_shown_before() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let updated = now - MIN;
    let future = (now + 60 * MIN).to_string();
    let values = [
        "\"abc\"",
        "\"\"",
        "null",
        "true",
        "{}",
        "{\"at\":1}",
        "[1]",
        "0",
        "-7",
        "1.5",
        "99999999999999999999999",
        "9223372036854775807",
        "1e400",
        future.as_str(),
    ];
    for value in values {
        let more = status_at(value) + &updated_at(updated);
        let (_env, o) = asking(now, t - 5_000, &[agent_call(t, "ag1")], &more);
        assert_eq!(permission_since(&o), t, "{value} with a call");
        let (_env, o) = asking(now, t - 5_000, &[], &more);
        assert_eq!(permission_since(&o), updated, "{value} without a call");
    }
    // the same field twice
    let more = status_at(1) + &status_at(2) + &updated_at(updated);
    let (_env, o) = asking(now, t - 5_000, &[], &more);
    assert_eq!(permission_since(&o), updated);
}

#[test]
fn an_updated_at_of_the_future_never_gives_a_since_after_now() {
    let now = now_ms();
    let start = now - 10 * MIN;
    let future = now + 60 * MIN;
    for more in [updated_at(future), status_at(future) + &updated_at(future), updated_at(i64::MAX)] {
        let (_env, mut o) = asking(now, start, &[], &more);
        for at in [now, now + 1, now + 2_000] {
            o.tick(at);
            assert_eq!(permission_since(&o), start, "{more} at +{}", at - now);
        }
    }
}

/// The worker takes `now` before it reads the registry.
#[test]
fn an_hour_a_little_after_now_is_good_and_stays_put() {
    let now = now_ms();
    let t = now - 40 * MIN;
    let more = status_at(now + 30) + &updated_at(now + 30);
    let (env, mut o) = asking(now - MIN, t - 5_000, &[agent_call(t, "ag1")], "");
    let registry = env.entry(8, "s1", "waiting", &more);
    o.on_paths_changed(&[registry], now);
    assert_eq!(permission_since(&o), now);
    for at in [now + 1, now + 29, now + 31, now + 5_000] {
        o.tick(at);
        assert_eq!(permission_since(&o), now, "at +{}", at - now);
    }

    // without a call, where the grace of `updatedAt` still applies
    let (_env, mut o) = asking(now, t, &[], &more);
    assert_eq!(permission_since(&o), now);
    for at in [now + 2_000, now + 5_000] {
        o.tick(at);
        assert_eq!(permission_since(&o), now, "at +{}", at - now);
    }
    let (_env, o) = asking(now, t, &[], &updated_at(now + 30));
    assert_eq!(permission_since(&o), now, "only updatedAt");
}

#[test]
fn a_call_read_a_little_after_now_does_not_give_a_since_after_now() {
    let now = now_ms();
    let (_env, o) = asking(now, now - MIN, &[tool_use(now + 10, "r1", "Read", "{}")], &status_at(now + 40));
    assert_eq!(permission_since(&o), now);
}

#[test]
fn the_waits_of_other_sessions_keep_their_order() {
    let now = now_ms();
    let t = now - 40 * MIN;
    for bad in ["\"abc\"".to_string(), "-1".to_string(), "{}".to_string(), (now + 60 * MIN).to_string()] {
        let env = Env::new();
        // s1 has a bad hour, s2 a good one after the call of s1, and s3 none: it does not borrow the one of s2
        env.entry(8, "s1", "waiting", &status_at(&bad));
        env.entry(9, "s2", "waiting", &status_at(now - 5 * MIN));
        env.entry(10, "s3", "waiting", "");
        for (id, at) in [("s1", t), ("s2", t - MIN), ("s3", t + MIN)] {
            let file = env.root.join(format!("projects/C--q/{id}.jsonl"));
            append(&file, &[user_prompt(at - 5_000, "go"), agent_call(at, "ag1")]);
        }
        let mut o = env.office();
        o.initial_scan(now);
        let mut waits: Vec<(i64, String)> = o.current_waits().into_iter().map(|w| (w.since, w.session_id)).collect();
        waits.sort();
        let expected = [(t, "s1"), (t + MIN, "s3"), (now - 5 * MIN, "s2")].map(|(at, id)| (at, id.to_string()));
        assert_eq!(waits, expected, "{bad}");
    }
}

/// Everything a wait does but its `since`, along one session, with the field and without it.
fn trace(now: i64, with_field: bool) -> Vec<String> {
    let env = Env::new();
    let says = |status: &str, at: i64| {
        // well before `updatedAt`, so that a grace counted from it would end at another time
        let more = updated_at(at) + &if with_field { status_at(at - 1_400) } else { String::new() };
        env.entry(8, "s1", status, &more)
    };
    let mut seen = Vec::new();
    let mut notifier = Notifier::new(NotifyConfig { question: true, finished: true, ..NotifyConfig::default() });
    let mut look = |o: &Office, at: i64| {
        let waits = o.current_waits();
        notifier.observe(&waits, at);
        let told = match notifier.flush(&waits, at, false) {
            Flush::Toast(toast) => format!("{toast:?}"),
            Flush::NotDue => "not due".to_string(),
            Flush::Empty => "empty".to_string(),
            Flush::Suppressed(n) => format!("suppressed {n}"),
        };
        let waits: Vec<_> = waits.iter().map(|w| (w.reason, w.calls.clone(), w.of_agents.clone())).collect();
        let deadline = o.next_deadline_ms().map(|d| d - now);
        seen.push(format!("+{} {waits:?} {deadline:?} {:?} {told}", at - now, notifier.deadline().map(|d| d - now)));
    };
    append(&env.main, &[user_prompt(now - MIN, "go")]);
    says("waiting", now - 100);
    let mut o = env.office();
    o.initial_scan(now);
    look(&o, now);
    for at in [1_399, 1_400, 6_000, 20_000] {
        o.tick(now + at);
        look(&o, now + at);
    }
    // a call, approved, and another permission
    append(&env.main, &[agent_call(now + 21_000, "ag1")]);
    o.on_paths_changed(std::slice::from_ref(&env.main), now + 21_000);
    look(&o, now + 21_000);
    let entry = says("busy", now + 22_000);
    o.on_paths_changed(&[entry], now + 22_000);
    look(&o, now + 22_000);
    let entry = says("waiting", now + 40_000);
    o.on_paths_changed(&[entry], now + 40_000);
    look(&o, now + 40_000);
    for at in [44_000, 60_000] {
        o.tick(now + at);
        look(&o, now + at);
    }
    // a question, and the end of the turn
    append(&env.main, &[tool_result(now + 61_000, "ag1"), ask(now + 62_000, "q1")]);
    o.on_paths_changed(std::slice::from_ref(&env.main), now + 62_000);
    look(&o, now + 62_000);
    o.tick(now + 80_000);
    look(&o, now + 80_000);
    let entry = says("idle", now + 81_000);
    append(&env.main, &[tool_result(now + 81_000, "q1"), end_turn(now + 82_000), stop_hook(now + 82_100)]);
    o.on_paths_changed(&[entry, env.main.clone()], now + 83_000);
    look(&o, now + 83_000);
    o.tick(now + 90_000);
    look(&o, now + 90_000);
    seen
}

#[test]
fn the_field_changes_no_wait_no_deadline_and_no_notice() {
    let now = now_ms();
    let (with, without) = (trace(now, true), trace(now, false));
    assert_eq!(with, without);
    for part in ["Permission", "Question", "Finished", "Te espera"] {
        assert!(with.iter().any(|step| step.contains(part)), "the sequence reaches {part}: {with:#?}");
    }
}
