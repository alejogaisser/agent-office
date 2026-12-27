//! Odd sequences and inputs around the notices, the lost agents, the cut turns, `config.json` and `settings.json`.
mod kit;

use kit::*;
use office_core::config::NotifyConfig;
use office_core::notify::{Flush, Notifier, WaitEntry, BATCH_MS, SEEN_GRACE_MS};
use office_core::{Activity, Config, SessionStatus, WaitReason};
use serde_json::{json, Value};

const START: &str = "Async agent launched successfully.";
const ALL: NotifyConfig = NotifyConfig { permission: true, question: true, finished: true };

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn agent_in_bg(env: &Env, now: i64) {
    env.main(&[prompt(now - 25 * MIN), launch(now - 25 * MIN, "tu_a", CODER, true), result(now - 25 * MIN + 100, "tu_a", START), end(now - 19 * MIN, "me")]);
    env.sub("a", CODER, 1, &[prompt(now - 25 * MIN), bash(now - 20 * MIN, "s")], now - 20 * MIN);
    set_mtime(&env.main_path(), now - 19 * MIN);
}

/// A notice closes,, a new round, a second notice closes again, live and on open.
#[test]
fn a_notice_then_a_round_then_another_notice() {
    let now = now_ms();
    let env = Env::new();
    agent_in_bg(&env, now);
    let mut o = env.office(now);
    let told = |at: i64| json!({"type":"user","timestamp":iso(at),"origin":{"kind":"task-notification"},"message":{"role":"user","content":"<task-notification>\n<task-id>a</task-id>\n<status>stopped</status>\n</task-notification>"}}).to_string();
    env.main_live(&mut o, &[told(now + 1_000)], now + 1_000);
    assert_eq!(agent(&o, "a").activity, Activity::Done);
    env.sub_live(&mut o, "a", &[prompt(now + 2_000), bash(now + 2_100, "s2")], now + 2_100);
    assert_eq!(agent(&o, "a").activity, Activity::Running);
    env.main_live(&mut o, &[end(now + 2_500, "m3")], now + 2_500);
    assert_eq!(agent(&o, "a").activity, Activity::Running);
    env.main_live(&mut o, &[told(now + 3_000)], now + 3_000);
    assert_eq!(agent(&o, "a").activity, Activity::Done);
    assert_eq!(agent(&env.office(now + 3_000), "a").activity, Activity::Done);
}

/// Esc with agents in the foreground and in the background, and after an error.
#[test]
fn esc_with_agents() {
    let now = now_ms();
    let esc = |at: i64, t: &str| json!({"type":"user","timestamp":iso(at),"message":{"role":"user","content":[{"type":"text","text":t}]}}).to_string();
    // foreground agent
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), launch(now - MIN, "tu_a", CODER, false)]);
    env.sub("a", CODER, 1, &[prompt(now - MIN), bash(now - 50_000, "s")], now - 50_000);
    let mut o = env.office(now - 30_000);
    env.main_live(&mut o, &[answered(now - 10, "tu_a", "rejected", true, Value::Null), esc(now, "[Request interrupted by user for tool use]")], now);
    assert_eq!((session(&o).status, agent(&o, "main").activity, agent(&o, "a").activity), (SessionStatus::Idle, Activity::Sleeping, Activity::Done));
    // background agent finishes after the Esc: no «Terminó»
    let env = Env::new();
    env.main(&[prompt(now - 2 * MIN), launch(now - MIN, "tu_a", CODER, true), result(now - MIN + 100, "tu_a", START), step(now - 40_000, "m")]);
    env.sub("a", CODER, 1, &[prompt(now - MIN), bash(now - 50_000, "s")], now - 50_000);
    let mut o = env.office(now - 30_000);
    env.main_live(&mut o, &[esc(now, "[Request interrupted by user]")], now);
    env.sub_live(&mut o, "a", &[result(now + 1_000, "s", "x"), end(now + 2_000, "se")], now + 2_000);
    o.tick(now + 20_000);
    assert_eq!((session(&o).status, session(&o).wait), (SessionStatus::Idle, None));
    // api error then Esc: does not come back to Thinking
    let env = Env::new();
    env.main(&[prompt(now - MIN)]);
    let mut o = env.office(now - 30_000);
    env.main_live(&mut o, &[json!({"type":"system","subtype":"api_error","timestamp":iso(now-100)}).to_string(), esc(now, "[Request interrupted by user]")], now);
    o.tick(now + 30_000);
    assert_eq!((session(&o).status, agent(&o, "main").activity), (SessionStatus::Idle, Activity::Sleeping));
}

fn w(calls: &[&str]) -> Vec<WaitEntry> {
    vec![WaitEntry { session_id: "s".into(), title: "t".into(), reason: WaitReason::Permission, since: 0, calls: calls.iter().map(|c| c.to_string()).collect(), of_agents: Vec::new() }]
}
fn told(n: &mut Notifier, v: &[WaitEntry], at: i64) -> bool { matches!(n.flush(v, at, false), Flush::Toast(_)) }

#[test]
fn the_exact_end_of_the_grace() {
    for gap in [SEEN_GRACE_MS - 1, SEEN_GRACE_MS, SEEN_GRACE_MS + 1] {
        for (next, same) in [("a", true), ("b", false)] {
            let mut n = Notifier::new(ALL);
            n.observe(&w(&["a"]), 0);
            assert!(told(&mut n, &w(&["a"]), BATCH_MS));
            n.observe(&[], 5_000);
            let at = 5_000 + gap;
            n.observe(&w(&[next]), at);
            let again = told(&mut n, &w(&[next]), at + SEEN_GRACE_MS);
            assert_eq!(again, !(same && gap < SEEN_GRACE_MS), "gap {gap} next {next}");
        }
    }
}

/// Whatever cannot be understood leaves the usage log off, and a warning never brings a value.
#[test]
fn odd_config_files() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("config.json");
    let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain("{\"usageLog\":false}".encode_utf16().flat_map(u16::to_le_bytes)).collect();
    let utf16be: Vec<u8> = [0xFE, 0xFF].into_iter().chain("{\"usageLog\":false}".encode_utf16().flat_map(u16::to_be_bytes)).collect();
    let deep = format!("{{\"x\":{}{}}}", "[".repeat(100_000), "]".repeat(100_000));
    let off: Vec<Vec<u8>> = vec![b"".to_vec(), b"  \n".to_vec(), b"[]".to_vec(), b"null".to_vec(), b"false".to_vec(), utf16, utf16be, deep.into_bytes(),
        b"\xEF\xBB\xBF\xEF\xBB\xBF{}".to_vec(), b"{\"usageLog\":null}".to_vec(), b"{\"usageLog\":\"false\"}".to_vec(), b"{\"usageLog\":0}".to_vec(),
        b"{\"usageLog\":[]}".to_vec(), b"{\"usageLog\":{}}".to_vec(), b"{\"usageLog\":false,}".to_vec(), b"{\"usageLog\":false}x".to_vec(), b"{\"usageLog\":true,\"usageLog\":false}".to_vec()];
    for b in off {
        std::fs::write(&p, &b).unwrap();
        assert!(!Config::load(&p).0.usage_log, "{:?}", String::from_utf8_lossy(&b[..b.len().min(60)]));
    }
    std::fs::remove_file(&p).unwrap();
    std::fs::create_dir(&p).unwrap();
    assert!(!Config::load(&p).0.usage_log, "a folder");
    std::fs::remove_dir(&p).unwrap();
    assert!(Config::load(&p).0.usage_log, "missing");
    for b in [&b"{\"notify\":[]}"[..], b"{\"notify\":null}", b"{\"notify\":\"SECRETVALUE\"}", b"{\"notify\":{\"permission\":\"SECRETVALUE\",\"question\":true}}", b"{\"ambientFps\":1e3,\"claudeDir\":\"SECRETVALUE\",\"maxDoneShown\":-1}"] {
        std::fs::write(&p, b).unwrap();
        let (c, warn) = Config::load(&p);
        assert!(c.usage_log);
        let warn = warn.unwrap_or_default();
        assert!(!warn.contains("SECRETVALUE"));
    }
}

/// A `settings.json` that cannot be understood, or a state that cannot be saved: nothing changes.
#[test]
fn activation_over_odd_files_changes_nothing() {
    use office_core::optin::{self, OptinPaths};
    let mk = |content: Option<&[u8]>| {
        let d = tempfile::tempdir().unwrap();
        let p = OptinPaths::resolve(d.path(), None, Some(&d.path().join("local")), std::path::Path::new("C:\\ao.exe"));
        if let Some(c) = content { std::fs::write(&p.settings, c).unwrap(); }
        (d, p)
    };
    let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain("{}".encode_utf16().flat_map(u16::to_le_bytes)).collect();
    for c in [Some(&b""[..]), Some(&utf16[..]), Some(b"[]"), Some(b"{\"hooks\":")] {
        let (_d, p) = mk(c);
        let e = optin::enable(&p, 1);
        assert!(e.is_err());
        assert_eq!(std::fs::read(&p.settings).unwrap(), c.unwrap());
        assert!(!p.backup.exists() && !p.state.exists(), "{e:?}");
    }
    // the state cannot be saved: nothing changes, whatever was there
    for (content, old_backup) in [(None, false), (Some(&b"{\r\n}"[..]), false), (Some(&b"\xEF\xBB\xBF{}"[..]), true)] {
        let (_d, p) = mk(content);
        if old_backup { std::fs::write(&p.backup, b"old").unwrap(); }
        std::fs::create_dir_all(&p.state).unwrap();
        assert!(optin::enable(&p, 1).is_err());
        assert_eq!(std::fs::read(&p.settings).ok().as_deref(), content);
        assert_eq!(std::fs::read(&p.backup).ok(), old_backup.then(|| b"old".to_vec()));
    }
}
