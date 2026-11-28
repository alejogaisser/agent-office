//! Wait edges (S2): visibility beyond the window, "Terminó" expiry, read-only detail, stale discovery.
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

/// A finished turn for `sid`, `ago_ms` before `now`; returns the turn end ts.
fn finished(env: &Env, sid: &str, now: i64, ago_ms: i64) -> i64 {
    let t = now - ago_ms;
    append(&env.path(sid), &[user_prompt(t - 5_000, "go"), end_turn(t), stop_hook(t + 100)]);
    t
}

#[test]
fn finished_kept_beyond_window() {
    let env = Env::new();
    let now = now_ms();
    let t = finished(&env, "s1", now, 30_000);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    o.tick(now + 45 * MIN);
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Finished, since: t }));
    assert_eq!(s.status, SessionStatus::Waiting);
}

#[test]
fn finished_expires_to_idle() {
    let env = Env::new();
    let now = now_ms();
    finished(&env, "s1", now, 30_000);
    let mut o = env.office(120, 60);
    o.initial_scan(now);
    o.tick(now + 59 * MIN);
    assert_eq!(session(&o).wait.map(|w| w.reason), Some(WaitReason::Finished));
    o.tick(now + 61 * MIN);
    let s = session(&o);
    assert_eq!(s.wait, None);
    assert_eq!(s.status, SessionStatus::Idle);
}

#[test]
fn expired_finished_then_window_hides() {
    let env = Env::new();
    let now = now_ms();
    finished(&env, "s1", now, 30_000);
    let mut o = env.office(30, 60);
    o.initial_scan(now);
    let d = o.tick(now + 61 * MIN).expect("delta");
    assert!(d.sessions_removed.contains(&"s1".to_string()));
    assert!(find(&o, "s1").is_none());
}

#[test]
fn question_never_expires_beyond_window() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 20_000;
    append(&env.path("s1"), &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office(30, 60);
    o.initial_scan(now);
    o.tick(now + 300 * MIN);
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Question, since: t }));
    assert!(matches!(s.wait_detail, Some(WaitDetail::Questions { .. })));
}

#[test]
fn permission_kept_with_registry_waiting() {
    let env = Env::new();
    env.registry(8, "s1", "waiting");
    let now = now_ms();
    let t = now - 10_000;
    append(
        &env.path("s1"),
        &[user_prompt(t - 5_000, "go"), tool_use(t, "r1", "Read", "{\"file_path\":\"a.ts\"}")],
    );
    let mut o = env.office(30, 60);
    o.initial_scan(now);
    o.tick(now + 120 * MIN);
    let s = session(&o);
    assert_eq!(s.wait, Some(WaitInfo { reason: WaitReason::Permission, since: t }));
    assert_eq!(
        s.wait_detail,
        Some(WaitDetail::Tool {
            tool: "Read".into(),
            command: None,
            target: Some("a.ts".into()),
            truncated: false
        })
    );
}

#[test]
fn kept_beyond_window_has_no_past_deadline() {
    for registry in [false, true] {
        let env = Env::new();
        if registry {
            env.registry(10, "s1", "idle");
        }
        let now = now_ms();
        finished(&env, "s1", now, 30_000);
        let mut o = env.office(30, 60);
        o.initial_scan(now);
        let later = now + 45 * MIN;
        o.tick(later);
        let s = session(&o);
        let since = s.wait.expect("still waiting").since;
        let d = o.next_deadline_ms().expect("a deadline");
        assert!(d > later, "registry={registry}: deadline {d} <= now {later}");
        assert_eq!(d, since + 60 * MIN, "registry={registry}");
    }
}

#[test]
fn detail_questions_parsed() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 10_000;
    let input = "{\"questions\":[\
        {\"question\":\"Q one?\",\"header\":\"One\",\"multiSelect\":false,\"options\":[{\"label\":\"a\",\"description\":\"da\"},{\"label\":\"b\"}]},\
        {\"question\":\"Q two?\",\"multiSelect\":true,\"options\":[{\"label\":\"x\",\"description\":\"dx\"}]}]}";
    append(&env.path("s1"), &[user_prompt(t - 5_000, "go"), tool_use(t, "q1", "AskUserQuestion", input)]);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    let expected = WaitDetail::Questions {
        questions: vec![
            QuestionView {
                question: "Q one?".into(),
                header: Some("One".into()),
                multi_select: false,
                options: vec![
                    OptionView { label: "a".into(), description: Some("da".into()) },
                    OptionView { label: "b".into(), description: None },
                ],
            },
            QuestionView {
                question: "Q two?".into(),
                header: None,
                multi_select: true,
                options: vec![OptionView { label: "x".into(), description: Some("dx".into()) }],
            },
        ],
    };
    assert_eq!(session(&o).wait_detail, Some(expected));
}

#[test]
fn detail_full_command_and_truncation() {
    for (len, want, trunc) in [(300usize, 300usize, false), (40_000, 32_768, true)] {
        let env = Env::new();
        env.registry(12, "s1", "waiting");
        let now = now_ms();
        let t = now - 10_000;
        let cmd = "x".repeat(len);
        append(
            &env.path("s1"),
            &[user_prompt(t - 5_000, "go"), tool_use(t, "b1", "Bash", &format!("{{\"command\":\"{cmd}\"}}"))],
        );
        let mut o = env.office(30, 240);
        o.initial_scan(now);
        match session(&o).wait_detail {
            Some(WaitDetail::Tool { tool, command: Some(c), target: None, truncated }) => {
                assert_eq!(tool, "Bash");
                assert_eq!(c.chars().count(), want);
                assert_eq!(truncated, trunc);
            }
            other => panic!("unexpected detail {other:?}"),
        }
    }
}

#[test]
fn detail_malformed_questions_is_none() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 10_000;
    append(
        &env.path("s1"),
        &[
            user_prompt(t - 5_000, "go"),
            tool_use(t, "q1", "AskUserQuestion", "{\"questions\":\"oops\"}"),
            tool_use(t + 1, "q2", "AskUserQuestion", "{\"questions\":[1,{\"question\":5}]}"),
        ],
    );
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    let s = session(&o);
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Question));
    assert_eq!(s.wait_detail, None);
}

#[test]
fn detail_cleared_on_answer() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 10_000;
    append(&env.path("s1"), &[user_prompt(t - 5_000, "go"), ask(t, "q1")]);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    assert!(session(&o).wait_detail.is_some());
    append(&env.path("s1"), &[tool_result(now_ms(), "q1")]);
    o.on_paths_changed(&[env.path("s1")], now_ms());
    let s = session(&o);
    assert_eq!(s.wait, None);
    assert_eq!(s.wait_detail, None);
}

#[test]
fn stale_waiting_discovered_on_start() {
    for registry in [false, true] {
        let env = Env::new();
        let now = now_ms();
        // s1: finished 45 min ago. s2: quiet for 45 min, no wait. s3: finished 5 h ago.
        finished(&env, "s1", now, 45 * MIN);
        append(&env.path("s2"), &[user_prompt(now - 45 * MIN, "hi")]);
        finished(&env, "s3", now, 300 * MIN);
        for (sid, ago) in [("s1", 45 * MIN), ("s2", 45 * MIN), ("s3", 300 * MIN)] {
            set_mtime(&env.path(sid), now - ago);
        }
        if registry {
            env.registry(21, "s1", "idle");
            env.registry(22, "s2", "idle");
            env.registry(23, "s3", "idle");
        }
        let mut o = env.office(30, 240);
        let snap = o.initial_scan(now);
        let ids: Vec<&str> = snap.sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["s1"], "registry={registry}");
        assert_eq!(snap.sessions[0].wait.map(|w| w.reason), Some(WaitReason::Finished));
        // the first poll settles Main (Waiting -> Sleeping); the next rescan must not re-read rejects
        o.poll(now + 1_000);
        assert!(o.poll(now + 17_000).is_none(), "registry={registry}");
        assert!(find(&o, "s2").is_none() && find(&o, "s3").is_none());
    }
}

fn bash(ts: i64, id: &str, cmd: &str) -> String {
    tool_use(ts, id, "Bash", &format!("{{\"command\":\"{cmd}\"}}"))
}

#[test]
fn detail_retention_ask_behind_many() {
    let env = Env::new();
    let now = now_ms();
    let t = now - 60_000;
    let mut lines = vec![user_prompt(t - 5_000, "go")];
    for i in 0..20 {
        lines.push(bash(t + i, &format!("b{i}"), &format!("cmd-{i}")));
    }
    lines.push(ask(t + 100, "q1"));
    append(&env.path("s1"), &lines);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    let s = session(&o);
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Question));
    match s.wait_detail {
        Some(WaitDetail::Questions { questions }) => assert_eq!(questions[0].options.len(), 3),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn detail_retention_next_oldest() {
    let env = Env::new();
    env.registry(31, "s1", "waiting");
    let now = now_ms();
    let t = now - 60_000;
    let long = "y".repeat(250);
    let mut lines = vec![user_prompt(t - 5_000, "go")];
    for i in 0..30 {
        let c = if i == 1 { long.clone() } else { format!("cmd-{i}") };
        lines.push(bash(t + i, &format!("b{i}"), &c));
    }
    append(&env.path("s1"), &lines);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    append(&env.path("s1"), &[tool_result(now_ms(), "b0")]);
    o.on_paths_changed(&[env.path("s1")], now_ms());
    match session(&o).wait_detail {
        Some(WaitDetail::Tool { command: Some(c), target: None, truncated: false, .. }) => assert_eq!(c, long),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn detail_retention_fallback_flags_truncation() {
    let env = Env::new();
    env.registry(32, "s1", "waiting");
    let now = now_ms();
    let t = now - 60_000;
    let long = "z".repeat(250);
    let mut lines = vec![user_prompt(t - 5_000, "go")];
    for i in 0..16 {
        lines.push(bash(t + i, &format!("b{i}"), &format!("cmd-{i}")));
    }
    lines.push(bash(t + 16, "big", &long));
    for i in 17..22 {
        lines.push(bash(t + i, &format!("b{i}"), &format!("cmd-{i}")));
    }
    append(&env.path("s1"), &lines);
    let mut o = env.office(30, 240);
    o.initial_scan(now);
    let results: Vec<String> = (0..16).map(|i| tool_result(now_ms(), &format!("b{i}"))).collect();
    append(&env.path("s1"), &results);
    o.on_paths_changed(&[env.path("s1")], now_ms());
    match session(&o).wait_detail {
        Some(WaitDetail::Tool { command: None, target: Some(t), truncated: true, .. }) => {
            assert_eq!(t.chars().count(), 200)
        }
        other => panic!("unexpected {other:?}"),
    }
}
