//! `config.json` as people and editors leave it: one bad field is only that field, and what cannot be read never turns
//! on a log that the user may have turned off.
use office_core::config::NotifyConfig;
use office_core::Config;

fn load(bytes: &[u8]) -> (Config, Option<String>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    std::fs::write(&path, bytes).unwrap();
    Config::load(&path)
}

#[test]
fn a_utf8_mark_does_not_hide_the_file() {
    let (cfg, warning) = load(b"\xEF\xBB\xBF{\"usageLog\":false,\"ambientFps\":0}");
    assert_eq!((cfg.usage_log, cfg.ambient_fps, warning), (false, 0, None));
}

#[test]
fn a_bad_field_uses_its_default_and_only_that_one() {
    let (cfg, warning) = load(
        br#"{"usageLog":false,"ambientFps":"77secret","maxDoneShown":-1,"sleepAfterSeconds":90,"other":["x"],
            "notify":{"permission":"77secret","question":true,"finished":true}}"#,
    );
    let usual = Config::default();
    assert!(!cfg.usage_log);
    assert_eq!((cfg.ambient_fps, cfg.max_done_shown), (usual.ambient_fps, usual.max_done_shown));
    assert_eq!(cfg.sleep_after_seconds, 90);
    assert_eq!(cfg.notify, NotifyConfig { permission: true, question: true, finished: true });
    let warning = warning.expect("a warning");
    for name in ["ambientFps", "maxDoneShown", "notify.permission"] {
        assert!(warning.contains(name), "{warning}");
    }
    for no in ["77secret", "-1", "sleepAfterSeconds", "other", "usageLog"] {
        assert!(!warning.contains(no), "{warning}");
    }
}

#[test]
fn a_bad_notify_keeps_the_rest() {
    let (cfg, warning) = load(br#"{"usageLog":false,"notify":false,"ambientFps":7}"#);
    assert_eq!((cfg.usage_log, cfg.ambient_fps, cfg.notify), (false, 7, NotifyConfig::default()));
    assert!(warning.unwrap().contains("notify"));
}

/// When in doubt, nothing is written down.
#[test]
fn the_usage_log_is_off_when_nobody_knows_what_the_user_said() {
    let utf16: Vec<u8> = "\u{FEFF}{\"usageLog\":false}".encode_utf16().flat_map(u16::to_le_bytes).collect();
    let whole: [&[u8]; 6] = [b"{\"usageLog\":false,", b"", b"[]", b"null", b"\"x\"", &utf16];
    for bad in whole {
        let (cfg, warning) = load(bad);
        assert_eq!(cfg, Config { usage_log: false, claude_dir: cfg.claude_dir.clone(), ..Config::default() });
        assert!(warning.is_some());
    }
    for bad in ["\"false\"", "0", "null", "{}"] {
        let (cfg, warning) = load(format!("{{\"usageLog\":{bad},\"ambientFps\":7}}").as_bytes());
        assert_eq!((cfg.usage_log, cfg.ambient_fps), (false, 7), "{bad}");
        assert!(warning.unwrap().contains("usageLog"));
    }
    // a folder in its place: it is there, and it cannot be read
    let dir = tempfile::tempdir().unwrap();
    assert!(!Config::load(dir.path()).0.usage_log);
}

#[test]
fn without_a_file_or_without_the_field_it_is_on() {
    let dir = tempfile::tempdir().unwrap();
    assert!(Config::load(&dir.path().join("config.json")).0.usage_log);
    let (cfg, warning) = load(b"{\"ambientFps\":\"x\"}");
    assert!(cfg.usage_log && warning.is_some());
    assert!(load(b"{}").0.usage_log);
}
