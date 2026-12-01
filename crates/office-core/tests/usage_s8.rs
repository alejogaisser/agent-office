//! Usage log (S8): the `alert` line, `read_all`, `recent`, `first_at` and `default_dir`.
use office_core::usage::{
    decode, default_dir, encode, first_at, is_intentional, read_all, recent, Action, AlertVia, UsageEvent, ROTATE_BYTES,
    USAGE_FILE, USAGE_ROTATED,
};
use office_core::WaitReason;
use std::ffi::OsString;
use std::path::PathBuf;

fn write(dir: &std::path::Path, name: &str, text: &str) {
    std::fs::write(dir.join(name), text).unwrap();
}

#[test]
fn usage_alert_roundtrip() {
    for (via, text) in [(AlertVia::Toast, "toast"), (AlertVia::Panel, "panel")] {
        let ev = UsageEvent::Alert { via };
        let line = encode(1_700_000_000_123, &ev);
        assert_eq!(line, format!("1700000000123 alert via={text}"));
        assert_eq!(decode(&line), Some((1_700_000_000_123, ev)));
        assert_eq!(AlertVia::parse(text), Some(via));
        assert_eq!(via.as_str(), text);
    }
    // unknown keys are ignored, like in the other lines
    assert_eq!(decode("5 alert via=toast x=1"), Some((5, UsageEvent::Alert { via: AlertVia::Toast })));
}

#[test]
fn usage_alert_rejects_bad_via() {
    assert_eq!(decode("5 alert via=sms"), None);
    assert_eq!(decode("5 alert"), None);
    assert_eq!(decode("5 alert via="), None);
    assert_eq!(decode("5 alert via=Toast"), None);
    assert_eq!(decode("5 alert level=1"), None);
}

#[test]
fn usage_s4_lines_unchanged() {
    let sid = "00000000-0000-4000-8000-000000001001";
    let cases = [
        (UsageEvent::Focus { startup: true }, "9 focus start".to_string()),
        (UsageEvent::Focus { startup: false }, "9 focus".to_string()),
        (UsageEvent::Blur, "9 blur".to_string()),
        (UsageEvent::Minimize, "9 minimize".to_string()),
        (UsageEvent::Close, "9 close".to_string()),
        (
            UsageEvent::Notify { reason: Some(WaitReason::Permission), sessions: vec![sid.into()] },
            format!("9 notify reason=permission n=1 s={sid}"),
        ),
        (UsageEvent::Notify { reason: None, sessions: vec![] }, "9 notify reason=mixed n=0 s=-".to_string()),
        (UsageEvent::NotifyClick { session: Some("b".into()) }, "9 notify-click s=b".to_string()),
        (UsageEvent::NotifyClick { session: None }, "9 notify-click".to_string()),
        (
            UsageEvent::Action { what: Action::Card, session: Some("b".into()), tab: None },
            "9 act card s=b".to_string(),
        ),
        (
            UsageEvent::Action { what: Action::Tab, session: None, tab: Some("opciones".into()) },
            "9 act tab tab=opciones".to_string(),
        ),
    ];
    for (ev, line) in cases {
        assert_eq!(encode(9, &ev), line);
        assert_eq!(decode(&line), Some((9, ev)));
    }
}

#[test]
fn usage_intentional_events() {
    assert!(is_intentional(&UsageEvent::Action { what: Action::Pill, session: None, tab: None }));
    assert!(is_intentional(&UsageEvent::NotifyClick { session: None }));
    assert!(!is_intentional(&UsageEvent::Focus { startup: true }));
    assert!(!is_intentional(&UsageEvent::Focus { startup: false }));
    assert!(!is_intentional(&UsageEvent::Blur));
    assert!(!is_intentional(&UsageEvent::Alert { via: AlertVia::Toast }));
    assert!(!is_intentional(&UsageEvent::Notify { reason: None, sessions: vec![] }));
}

#[test]
fn usage_read_all_order() {
    let d = tempfile::tempdir().unwrap();
    assert!(read_all(d.path()).is_empty());
    write(d.path(), USAGE_ROTATED, "10 focus start\nbroken line\n20 blur\n");
    write(d.path(), USAGE_FILE, "30 focus\n40 alert via=panel\n50 alert via=sms\n");
    let all = read_all(d.path());
    let times: Vec<i64> = all.iter().map(|(t, _)| *t).collect();
    assert_eq!(times, vec![10, 20, 30, 40]);
    assert_eq!(all[3].1, UsageEvent::Alert { via: AlertVia::Panel });
    // a file bigger than the rotation bound is only read up to the bound
    let mut big = String::new();
    while (big.len() as u64) < ROTATE_BYTES + 4096 {
        big.push_str("1 blur\n");
    }
    write(d.path(), USAGE_FILE, &big);
    std::fs::remove_file(d.path().join(USAGE_ROTATED)).unwrap();
    assert!(read_all(d.path()).len() as u64 <= ROTATE_BYTES / 7 + 1);
}

#[test]
fn usage_recent_newest_first() {
    let d = tempfile::tempdir().unwrap();
    assert!(recent(d.path(), 10).is_empty());
    write(d.path(), USAGE_ROTATED, "1 focus\n2 blur\n3 focus\n");
    write(d.path(), USAGE_FILE, "4 minimize\nbad\n5 focus\n");
    let times = |n| recent(d.path(), n).iter().map(|(t, _)| *t).collect::<Vec<_>>();
    assert_eq!(times(10), vec![5, 4, 3, 2, 1]);
    assert_eq!(times(2), vec![5, 4]);
    assert_eq!(times(0), Vec::<i64>::new());
    // enough lines in the current file: the rotated one is not needed
    assert_eq!(times(3).len(), 3);
}

#[test]
fn usage_first_at() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(first_at(d.path()), None);
    write(d.path(), USAGE_FILE, "garbage\n300 focus start\n400 blur\n");
    assert_eq!(first_at(d.path()), Some(300));
    // the rotated file is older, so it wins
    write(d.path(), USAGE_ROTATED, "100 focus start\n200 blur\n");
    assert_eq!(first_at(d.path()), Some(100));
    assert_eq!(first_at(&d.path().join("missing")), None);
}

#[test]
fn usage_default_dir() {
    let some = |s: &str| Some(OsString::from(s));
    assert_eq!(default_dir(some("C:\\u"), some("C:\\L")), Some(PathBuf::from("C:\\u")));
    assert_eq!(default_dir(some(""), some("C:\\L")), Some(PathBuf::from("C:\\L").join("agent-office")));
    assert_eq!(default_dir(None, some("C:\\L")), Some(PathBuf::from("C:\\L").join("agent-office")));
    assert_eq!(default_dir(None, some("")), None);
    assert_eq!(default_dir(None, None), None);
}
