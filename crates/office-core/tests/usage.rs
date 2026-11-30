//! Usage log (S4): format, rotation bound, reference time and directory guard.
use office_core::usage::{
    decode, dir_allowed, encode, is_look_away, last_look_away, safe_id, Action, UsageEvent, UsageLog,
    MAX_TOTAL_BYTES, ROTATE_BYTES, USAGE_FILE, USAGE_ROTATED,
};
use office_core::WaitReason;
use std::path::Path;

const SID: &str = "00000000-0000-4000-8000-000000001001";

#[test]
fn usage_encode_decode_roundtrip() {
    let evs = vec![
        UsageEvent::Focus { startup: true },
        UsageEvent::Focus { startup: false },
        UsageEvent::Blur,
        UsageEvent::Minimize,
        UsageEvent::Close,
        UsageEvent::Notify { reason: Some(WaitReason::Permission), sessions: vec![SID.into()] },
        UsageEvent::Notify { reason: None, sessions: vec!["a".into(), "b-2".into()] },
        UsageEvent::NotifyClick { session: Some(SID.into()) },
        UsageEvent::NotifyClick { session: None },
        UsageEvent::Action { what: Action::Card, session: Some(SID.into()), tab: None },
        UsageEvent::Action { what: Action::Tab, session: None, tab: Some("sesion".into()) },
        UsageEvent::Action { what: Action::GotoClaude, session: Some("s_1".into()), tab: None },
    ];
    for ev in evs {
        let line = encode(1_700_000_000_123, &ev);
        assert!(line.is_ascii() && !line.contains('\n'), "{line}");
        assert_eq!(decode(&line), Some((1_700_000_000_123, ev.clone())), "{line}");
    }
    assert_eq!(
        encode(1_700_000_000_123, &UsageEvent::Notify { reason: Some(WaitReason::Permission), sessions: vec![SID.into()] }),
        format!("1700000000123 notify reason=permission n=1 s={SID}")
    );
    // unknown kinds and broken lines are ignored when reading
    assert_eq!(decode("1700000000123 alert level=1"), None);
    assert_eq!(decode("garbage"), None);
    assert_eq!(decode("12 act rm"), None);
    assert!(is_look_away(&UsageEvent::Close) && !is_look_away(&UsageEvent::Focus { startup: false }));
    for a in ["card", "pill", "marker", "tab", "goto-claude", "answer", "approve", "reject"] {
        assert_eq!(Action::parse(a).unwrap().as_str(), a);
    }
}

#[test]
fn usage_rejects_unsafe_ids_and_actions() {
    assert!(safe_id(SID) && safe_id("a_B-9"));
    assert!(!safe_id("") && !safe_id("..\\x") && !safe_id("a b") && !safe_id("a,b") && !safe_id(&"x".repeat(129)));
    assert!(Action::parse("rm -rf").is_none() && Action::parse("").is_none() && Action::parse("Card").is_none());
    // unsafe ids and tabs are omitted from the line
    let ev = UsageEvent::Action { what: Action::Card, session: Some("..\\x".into()), tab: Some("x y".into()) };
    assert_eq!(encode(5, &ev), "5 act card");
    let ev = UsageEvent::NotifyClick { session: Some("a b".into()) };
    assert_eq!(encode(5, &ev), "5 notify-click");
    let ev = UsageEvent::Notify { reason: Some(WaitReason::Finished), sessions: vec!["C:\\x".into(), "ok".into()] };
    assert_eq!(encode(5, &ev), "5 notify reason=finished n=2 s=ok");
    // at most 8 ids
    let ids: Vec<String> = (0..20).map(|i| format!("s{i}")).collect();
    let line = encode(5, &UsageEvent::Notify { reason: None, sessions: ids });
    assert_eq!(line.split("s=").nth(1).unwrap().split(',').count(), 8);
    // the whole line matches the closed vocabulary (no content leaks)
    let ok = |l: &str| {
        let mut p = l.split(' ');
        p.next().map_or(false, |t| t.len() == 13 && t.bytes().all(|b| b.is_ascii_digit()))
            && matches!(p.next(), Some("focus" | "blur" | "minimize" | "close" | "notify" | "notify-click" | "act"))
    };
    assert!(ok(&encode(1_700_000_000_123, &UsageEvent::Blur)));
}

#[test]
fn usage_log_rotates_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = UsageLog::new(dir.path());
    let big = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    let cur = dir.path().join(USAGE_FILE);
    let old = dir.path().join(USAGE_ROTATED);
    let mut rotated = false;
    for i in 0..100_000i64 {
        let ev = match i % 3 {
            0 => UsageEvent::Blur,
            1 => UsageEvent::Focus { startup: false },
            _ => UsageEvent::Notify { reason: Some(WaitReason::Permission), sessions: vec![SID.into()] },
        };
        log.append(1_700_000_000_000 + i, &ev).unwrap();
        if i % 997 == 0 {
            let (a, b) = (big(&cur), big(&old));
            assert!(a <= ROTATE_BYTES && b <= ROTATE_BYTES && a + b <= MAX_TOTAL_BYTES, "{a} {b}");
        }
        rotated |= old.exists();
    }
    let (a, b) = (big(&cur), big(&old));
    assert!(rotated && a > 0 && b > 0);
    assert!(a <= ROTATE_BYTES && b <= ROTATE_BYTES && a + b <= MAX_TOTAL_BYTES, "{a} {b}");
    // the newest line is in usage.log, and only the two files exist
    let text = std::fs::read_to_string(&cur).unwrap();
    assert!(text.lines().last().unwrap().starts_with("1700000099999 "));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn usage_last_look_away_max_ts_across_files() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(last_look_away(dir.path()), None);
    std::fs::write(dir.path().join(USAGE_ROTATED), "100 blur\n250 close\n").unwrap();
    assert_eq!(last_look_away(dir.path()), Some(250), "falls back to usage.1.log");
    std::fs::write(
        dir.path().join(USAGE_FILE),
        "300 focus\nbroken line\n400 minimize\n350 blur\n999 alert x=1\n500 focus\n",
    )
    .unwrap();
    assert_eq!(last_look_away(dir.path()), Some(400), "max ts, even with a late older blur");
    // no look-away in usage.log: the rotated file answers
    std::fs::write(dir.path().join(USAGE_FILE), "300 focus\n").unwrap();
    assert_eq!(last_look_away(dir.path()), Some(250));
    // only the last 64 KiB are read: an early blur far back is not seen
    let mut big = String::from("900 blur\n");
    for i in 0..10_000 {
        big.push_str(&format!("{} focus\n", 1000 + i));
    }
    std::fs::write(dir.path().join(USAGE_FILE), big).unwrap();
    assert_eq!(last_look_away(dir.path()), Some(250));
}

#[test]
fn usage_dir_inside_claude_rejected() {
    let claude = Path::new("C:\\Users\\x\\claude-test");
    assert!(!dir_allowed(&claude.join("projects").join("u"), claude));
    assert!(!dir_allowed(&Path::new("c:/users/X/CLAUDE-TEST/projects/u"), claude));
    assert!(!dir_allowed(claude, claude));
    assert!(dir_allowed(Path::new("C:\\Users\\x\\claude-test-usage"), claude), "sibling with same prefix");
    assert!(dir_allowed(Path::new("C:\\Temp\\usage"), claude));
    assert!(!dir_allowed(Path::new(""), claude));
}
