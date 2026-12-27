//! Windows-notification policy (S3): grouping, no repeats, focus, reasons, safe titles.
//! Synthetic data only.
use office_core::config::NotifyConfig;
use office_core::notify::{Flush, Notifier, ToastText, WaitEntry, BATCH_MS, SEEN_GRACE_MS, TITLE_MAX};
use office_core::{Config, Office, ProcessProbe, WaitReason};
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

fn w(id: &str, reason: WaitReason, since: i64) -> WaitEntry {
    WaitEntry { session_id: id.into(), title: format!("T-{id}"), reason, since, calls: Vec::new(), of_agents: Vec::new() }
}

/// The same with what it waits on.
fn on(call: &str, wait: WaitEntry) -> Vec<WaitEntry> {
    vec![WaitEntry { calls: vec![call.into()], ..wait }]
}

fn perm(id: &str, since: i64) -> WaitEntry {
    w(id, WaitReason::Permission, since)
}

fn toast(f: Flush) -> ToastText {
    match f {
        Flush::Toast(t) => t,
        other => panic!("expected a toast, got {other:?}"),
    }
}

#[test]
fn single_permission_after_batch() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 1_000)];
    n.observe(&waits, 1_000);
    assert_eq!(n.deadline(), Some(1_000 + BATCH_MS));
    assert_eq!(n.flush(&waits, 1_000 + BATCH_MS - 1, false), Flush::NotDue);
    let t = toast(n.flush(&waits, 1_000 + BATCH_MS, false));
    assert_eq!(t.title, "T-b");
    assert_eq!(t.body, "Te espera · Permiso");
    assert_eq!(t.launch_session, "b");
    assert_eq!(t.reason, Some(WaitReason::Permission));
    assert_eq!(n.deadline(), None);
}

#[test]
fn burst_three_one_toast() {
    let mut n = Notifier::new(NotifyConfig::default());
    let mut waits = vec![perm("p1", 0)];
    n.observe(&waits, 0);
    waits.push(perm("p2", 1_250));
    n.observe(&waits, 1_250);
    waits.push(perm("p3", 2_500));
    n.observe(&waits, 2_500);
    assert_eq!(n.deadline(), Some(BATCH_MS));
    let t = toast(n.flush(&waits, BATCH_MS, false));
    assert_eq!(t.title, "Agent Office");
    assert_eq!(t.body, "3 sesiones te esperan");
    assert_eq!(t.launch_session, "p1");
    assert_eq!(t.sessions, vec!["p1", "p2", "p3"]);
    n.observe(&waits, BATCH_MS + 100);
    assert_eq!(n.deadline(), None);
}

#[test]
fn focused_suppresses_and_marks_seen() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 0)];
    n.observe(&waits, 0);
    assert_eq!(n.flush(&waits, BATCH_MS, true), Flush::Suppressed(1));
    n.observe(&waits, BATCH_MS + 10);
    assert_eq!(n.deadline(), None);
}

#[test]
fn no_repeat_while_waiting() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 0)];
    n.observe(&waits, 0);
    toast(n.flush(&waits, BATCH_MS, false));
    for i in 0..200 {
        let now = BATCH_MS + 1_000 + i * 5_000;
        n.observe(&waits, now);
        assert_eq!(n.deadline(), None);
        assert_eq!(n.flush(&waits, now, false), Flush::NotDue);
    }
}

#[test]
fn default_reasons_question_finished_off() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![w("q", WaitReason::Question, 0), w("f", WaitReason::Finished, 0)];
    n.observe(&waits, 0);
    assert_eq!(n.deadline(), None);
}

#[test]
fn question_enabled_notifies_only_question() {
    let mut n = Notifier::new(NotifyConfig { question: true, ..NotifyConfig::default() });
    let waits = vec![w("q", WaitReason::Question, 0), w("f", WaitReason::Finished, 0)];
    n.observe(&waits, 0);
    let t = toast(n.flush(&waits, BATCH_MS, false));
    assert_eq!(t.sessions, vec!["q"]);
    assert_eq!(t.body, "Te espera · Pregunta");
}

#[test]
fn answered_before_flush_drops() {
    let mut n = Notifier::new(NotifyConfig::default());
    n.observe(&[perm("b", 0)], 0);
    n.observe(&[], 1_000);
    assert_eq!(n.deadline(), None);
    assert_eq!(n.flush(&[], BATCH_MS, false), Flush::NotDue);

    // Resolves between the last observe and the flush.
    n.observe(&[perm("c", 5_000)], 5_000);
    assert_eq!(n.flush(&[], 5_000 + BATCH_MS, false), Flush::Empty);
}

#[test]
fn flicker_within_grace_no_repeat() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 0)];
    n.observe(&waits, 0);
    toast(n.flush(&waits, BATCH_MS, false));
    n.observe(&[], 5_000);
    n.observe(&waits, 5_000 + SEEN_GRACE_MS - 1);
    assert_eq!(n.deadline(), None);
}

#[test]
fn rewait_after_grace_notifies() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 0)];
    n.observe(&waits, 0);
    toast(n.flush(&waits, BATCH_MS, false));
    n.observe(&[], 5_000);
    n.observe(&waits, 5_000 + SEEN_GRACE_MS);
    assert!(n.deadline().is_some());
    toast(n.flush(&waits, 5_000 + SEEN_GRACE_MS + BATCH_MS, false));
    // Also when the absence was pruned in between.
    n.observe(&[], 30_000);
    n.observe(&[], 45_000);
    n.observe(&waits, 50_000);
    assert!(n.deadline().is_some());
}

#[test]
fn reason_change_notifies() {
    let mut n = Notifier::new(NotifyConfig { question: true, ..NotifyConfig::default() });
    let p = vec![perm("b", 0)];
    n.observe(&p, 0);
    toast(n.flush(&p, BATCH_MS, false));
    let q = vec![w("b", WaitReason::Question, 5_000)];
    n.observe(&q, 5_000);
    let t = toast(n.flush(&q, 5_000 + BATCH_MS, false));
    assert_eq!(t.body, "Te espera · Pregunta");
}

#[test]
fn seed_suppresses_startup() {
    let mut n = Notifier::new(NotifyConfig::default());
    let waits = vec![perm("b", 0)];
    n.seed(&waits);
    n.observe(&waits, 100);
    assert_eq!(n.deadline(), None);
    // A new wait after the seed still notifies.
    let more = vec![perm("b", 0), perm("c", 200)];
    n.observe(&more, 200);
    assert_eq!(toast(n.flush(&more, 200 + BATCH_MS, false)).sessions, vec!["c"]);
}

#[test]
fn deadline_none_when_idle() {
    let mut n = Notifier::new(NotifyConfig::default());
    assert_eq!(n.deadline(), None);
    let waits = vec![perm("b", 0)];
    for now in [10, 20, 30] {
        n.observe(&[], now);
        assert_eq!(n.deadline(), None);
    }
    n.observe(&waits, 40);
    assert!(n.deadline().unwrap() > 40);
    toast(n.flush(&waits, 40 + BATCH_MS, false));
    n.observe(&waits, 40 + BATCH_MS + 1);
    assert_eq!(n.deadline(), None);
}

const ALL: NotifyConfig = NotifyConfig { permission: true, question: true, finished: true };

/// Another wait within the 10 s of the one before is told when they pass, by itself: nothing else has to happen.
#[test]
fn another_wait_within_the_grace_is_told_when_it_ends() {
    for reason in [WaitReason::Permission, WaitReason::Question, WaitReason::Finished] {
        let mut n = Notifier::new(ALL);
        let first = on("a", w("s", reason, 0));
        n.observe(&first, 0);
        toast(n.flush(&first, BATCH_MS, false));
        n.observe(&[], 5_000);
        let second = on("b", w("s", reason, 6_000));
        n.observe(&second, 6_000);
        let due = 5_000 + SEEN_GRACE_MS;
        assert_eq!(n.deadline(), Some(due), "{reason:?}");
        assert_eq!(n.flush(&second, due - 1, false), Flush::NotDue, "not at once");
        toast(n.flush(&second, due, false));
        assert_eq!(n.deadline(), None);
        n.observe(&second, due + 1_000);
        n.observe(&[], due + 2_000);
        n.observe(&second, due + 3_000);
        assert_eq!(n.deadline(), None, "a flicker of the second does not tell it again");
    }
}

/// The registry can go from one to the other without a look in between.
#[test]
fn another_wait_without_a_gap_is_told_too() {
    let mut n = Notifier::new(ALL);
    let first = on("a", perm("s", 0));
    n.observe(&first, 0);
    toast(n.flush(&first, BATCH_MS, false));
    let second = on("b", perm("s", 60_000));
    n.observe(&second, 60_000);
    assert_eq!(n.deadline(), Some(60_000 + SEEN_GRACE_MS));
    toast(n.flush(&second, 60_000 + SEEN_GRACE_MS, false));
}

/// Permissions approved one after the other in the terminal: only the one that is left waiting is told.
#[test]
fn waits_answered_in_a_row_are_not_told() {
    let mut n = Notifier::new(ALL);
    let first = on("p0", perm("s", 0));
    n.observe(&first, 0);
    toast(n.flush(&first, BATCH_MS, false));
    for i in 1..10 {
        let at = BATCH_MS + i * 4_000;
        n.observe(&[], at);
        let next = on(&format!("p{i}"), perm("s", at));
        n.observe(&next, at + 500);
        assert_eq!(n.flush(&next, at + 3_999, false), Flush::NotDue);
    }
    let gone = BATCH_MS + 36_000;
    let last = on("p9", perm("s", gone));
    assert_eq!(n.deadline(), Some(gone + SEEN_GRACE_MS));
    toast(n.flush(&last, gone + SEEN_GRACE_MS, false));
}

/// The registry says «waiting» before the call is read: its id is not another wait. The one that comes when a known one
/// is over is, also while nobody knows its call.
#[test]
fn an_id_that_comes_later_is_the_same_wait() {
    let mut n = Notifier::new(ALL);
    n.observe(&[perm("s", 0)], 0);
    toast(n.flush(&[perm("s", 0)], BATCH_MS, false));
    n.observe(&on("a", perm("s", 0)), 4_000);
    assert_eq!(n.deadline(), None);
    n.observe(&[perm("s", 20_000)], 20_000);
    assert_eq!(n.deadline(), Some(20_000 + SEEN_GRACE_MS));
    n.observe(&on("b", perm("s", 20_100)), 20_100);
    assert_eq!(n.deadline(), Some(20_000 + SEEN_GRACE_MS), "its call does not begin it again");
    toast(n.flush(&on("b", perm("s", 20_100)), 20_000 + SEEN_GRACE_MS, false));
}

/// Nobody was told yet, so a flicker does not lose the notice.
#[test]
fn a_flicker_before_the_notice_does_not_lose_it() {
    let mut n = Notifier::new(ALL);
    let first = on("a", perm("s", 0));
    n.observe(&first, 0);
    n.observe(&[], 1_000);
    assert_eq!(n.deadline(), None);
    n.observe(&first, 1_200);
    toast(n.flush(&first, BATCH_MS, false));
    n.observe(&[], 5_000);
    let second = on("b", perm("s", 5_100));
    n.observe(&second, 5_100);
    n.observe(&[], 9_000);
    n.observe(&second, 9_100);
    toast(n.flush(&second, 5_000 + SEEN_GRACE_MS, false));
}

/// Two permissions in the same session, read from the registry and the transcript: by Main, and by the agent it waits for.
#[test]
fn the_call_of_a_second_permission_reaches_the_notice() {
    let env = Env::new();
    env.registry(8, "waiting");
    let t = now_ms() - 60_000;
    let result = |at: i64, id: &str| {
        format!(
            "{{\"type\":\"user\",\"timestamp\":\"{}\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":\"x\"}}]}}}}",
            iso(at)
        )
    };
    append(&env.main, &[user_prompt(t, "go"), tool_use(t + 1_000, "r1", "Bash", "{\"command\":\"a\"}")]);
    let mut o = env.office();
    o.initial_scan(t + 2_000);
    let call = |o: &Office| o.current_waits()[0].calls.join(" ");
    assert_eq!(call(&o), "r1");
    append(&env.main, &[result(t + 3_000, "r1"), tool_use(t + 4_000, "r2", "Bash", "{\"command\":\"b\"}")]);
    o.on_paths_changed(std::slice::from_ref(&env.main), t + 4_000);
    assert_eq!(call(&o), "r2");
    append(&env.main, &[result(t + 5_000, "r2"), tool_use(t + 6_000, "ag", "Agent", "{\"description\":\"x\",\"prompt\":\"x\"}")]);
    o.on_paths_changed(std::slice::from_ref(&env.main), t + 6_000);
    assert_eq!(call(&o), "ag");
    let sub = env.root.join("projects/C--q/s1/subagents/agent-a1.jsonl");
    append(&sub, &[user_prompt(t + 7_000, "go")]);
    std::fs::write(sub.with_file_name("agent-a1.meta.json"), "{\"toolUseId\":\"ag\",\"spawnDepth\":1}").unwrap();
    o.on_paths_changed(std::slice::from_ref(&sub), t + 7_000);
    assert_eq!(call(&o), "", "the agent has not asked for anything yet");
    append(&sub, &[tool_use(t + 8_000, "s1", "Bash", "{\"command\":\"a\"}")]);
    o.on_paths_changed(std::slice::from_ref(&sub), t + 8_000);
    assert_eq!(call(&o), "s1");
}

fn tool_result(at: i64, id: &str) -> String {
    let block = serde_json::json!([{"type": "tool_result", "tool_use_id": id, "content": "x"}]);
    serde_json::json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": block}}).to_string()
}

/// Told, and then `lines` are written, 5 s after the waiting stopped for a moment.
fn told_again(o: &mut Office, file: &std::path::Path, lines: &[String], t: i64) -> bool {
    let mut n = Notifier::new(ALL);
    n.observe(&o.current_waits(), t);
    toast(n.flush(&o.current_waits(), t + BATCH_MS, false));
    append(file, lines);
    o.on_paths_changed(&[file.to_path_buf()], t + 5_000);
    // seen with no gap, and after one
    n.observe(&o.current_waits(), t + 5_000);
    let without_gap = n.deadline().is_some();
    n.observe(&[], t + 6_000);
    n.observe(&o.current_waits(), t + 7_000);
    assert_eq!(n.deadline().is_some(), without_gap);
    without_gap
}

/// Main waits for two agents and the second one asks. The first one ends: it is the same permission.
#[test]
fn an_agent_that_ends_does_not_tell_the_permission_of_the_other_again() {
    let t = now_ms() - 60_000;
    for (ends, again) in [("ag1", false), ("ag2", false), ("both", true)] {
        let env = Env::new();
        env.registry(8, "waiting");
        let launch = |at: i64, id: &str| tool_use(at, id, "Agent", "{\"description\":\"x\",\"prompt\":\"x\"}");
        append(&env.main, &[user_prompt(t, "go"), launch(t + 1_000, "ag1"), launch(t + 1_001, "ag2")]);
        for (agent, id) in [("a1", "ag1"), ("a2", "ag2")] {
            let sub = env.root.join(format!("projects/C--q/s1/subagents/agent-{agent}.jsonl"));
            append(&sub, &[user_prompt(t + 1_500, "go"), tool_use(t + 2_000, &format!("bash-{id}"), "Bash", "{\"command\":\"a\"}")]);
            std::fs::write(sub.with_file_name(format!("agent-{agent}.meta.json")), format!("{{\"toolUseId\":\"{id}\",\"spawnDepth\":1}}")).unwrap();
        }
        let mut o = env.office();
        o.initial_scan(t + 3_000);
        let lines = match ends {
            "both" => vec![tool_result(t + 7_000, "ag1"), tool_result(t + 7_000, "ag2"), tool_use(t + 7_500, "next", "Bash", "{\"command\":\"a\"}")],
            id => vec![tool_result(t + 7_000, id)],
        };
        assert_eq!(told_again(&mut o, &env.main, &lines, t + 3_000), again, "{ends}");
    }
}

/// Two calls of Main at once: nothing says which one asked, so the permission is told again when none is left.
#[test]
fn a_call_that_ends_does_not_tell_the_permission_of_the_other_again() {
    let t = now_ms() - 60_000;
    let bash = |at: i64, id: &str| tool_use(at, id, "Bash", "{\"command\":\"a\"}");
    for (lines, again) in [
        (vec![tool_result(t + 7_000, "b1")], false),
        (vec![tool_result(t + 7_000, "b2")], false),
        (vec![tool_result(t + 7_000, "b1"), bash(t + 7_100, "b3")], false),
        (vec![tool_result(t + 7_000, "b1"), tool_result(t + 7_000, "b2"), bash(t + 7_100, "b3")], true),
    ] {
        let env = Env::new();
        env.registry(8, "waiting");
        append(&env.main, &[user_prompt(t, "go"), bash(t + 1_000, "b1"), bash(t + 1_001, "b2")]);
        let mut o = env.office();
        o.initial_scan(t + 3_000);
        assert_eq!(told_again(&mut o, &env.main, &lines, t + 3_000), again, "{lines:?}");
    }
}

#[test]
fn title_truncated_80() {
    let mut n = Notifier::new(NotifyConfig::default());
    let mut e = perm("b", 0);
    e.title = "x".repeat(200);
    let waits = vec![e];
    n.observe(&waits, 0);
    let t = toast(n.flush(&waits, BATCH_MS, false));
    assert_eq!(t.title.chars().count(), TITLE_MAX);
    assert!(t.title.ends_with('…'));
}

#[test]
fn title_never_from_prompt() {
    let env = Env::new();
    let t = now_ms() - 20_000;
    append(
        &env.main,
        &[
            user_prompt(t - 5_000, "go"),
            "{\"type\":\"last-prompt\",\"lastPrompt\":\"SECRET PROMPT XYZ\"}".to_string(),
            ask(t, "q1"),
        ],
    );
    let mut o = env.office();
    o.initial_scan(now_ms());
    let snap = o.snapshot();
    let s = snap.sessions.iter().find(|s| s.id == "s1").unwrap();
    assert!(s.title.contains("SECRET"), "the on-screen title still uses the prompt");
    let waits = o.current_waits();
    assert_eq!(waits.len(), 1);
    assert_eq!(waits[0].title, s.project);
    assert!(!waits[0].title.contains("SECRET"));
}

#[test]
fn current_waits_matches_snapshot() {
    let env = Env::new();
    env.registry(8, "waiting");
    let t = now_ms() - 10_000;
    append(
        &env.main,
        &[user_prompt(t - 5_000, "go"), tool_use(t, "r1", "Read", "{\"file_path\":\"a.ts\"}")],
    );
    let mut o = env.office();
    o.initial_scan(now_ms());
    let mut from_snap: Vec<(String, WaitReason)> = o
        .snapshot()
        .sessions
        .iter()
        .filter_map(|s| s.wait.map(|x| (s.id.clone(), x.reason)))
        .collect();
    let mut cur: Vec<(String, WaitReason)> =
        o.current_waits().into_iter().map(|e| (e.session_id, e.reason)).collect();
    from_snap.sort_by(|a, b| a.0.cmp(&b.0));
    cur.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(cur, from_snap);
    assert_eq!(cur, vec![("s1".to_string(), WaitReason::Permission)]);
}

#[test]
fn notify_config_defaults_and_partial() {
    let c: Config = serde_json::from_str("{\"notify\":{\"question\":true}}").unwrap();
    assert_eq!(c.notify, NotifyConfig { permission: true, question: true, finished: false });
    let c: Config = serde_json::from_str("{}").unwrap();
    assert_eq!(c.notify, NotifyConfig { permission: true, question: false, finished: false });
    assert!(c.notify.allows(WaitReason::Permission));
    assert!(!c.notify.allows(WaitReason::Question));
}
