//! QA S13: adversarial inputs for the textual splice (extra cases beyond AC154).
use office_core::optin::*;
use serde_json::Value;
use std::path::Path;

const EXE: &str = "C:\\Apps\\Agent Office\\agent-office.exe";
const PORT: &str = "C:\\Users\\x\\AppData\\Local\\agent-office\\control.port";

fn parsed(b: &[u8]) -> Value {
    let b = b.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(b);
    serde_json::from_slice(b).unwrap()
}

/// Either refuses (Err, nothing to write) or installs exactly: original + 2 groups, and the
/// round trip is byte exact.
fn check(name: &str, orig: &[u8]) -> bool {
    match install(orig, Path::new(EXE), Path::new(PORT)) {
        Err(e) => {
            eprintln!("{name}: refused: {e:?}");
            false
        }
        Ok(new) => {
            let (o, n) = (parsed(orig), parsed(&new));
            for ev in ["PreToolUse", "PermissionRequest"] {
                let user: Vec<Value> = n["hooks"][ev]
                    .as_array()
                    .unwrap_or_else(|| panic!("{name}: {ev} not array"))
                    .iter()
                    .filter(|g| !is_ours(g))
                    .cloned()
                    .collect();
                let before = o["hooks"][ev].as_array().cloned().unwrap_or_default();
                assert_eq!(user, before, "{name}: user groups of {ev} changed");
            }
            let back = remove_ours(&new).unwrap().unwrap_or_else(|| panic!("{name}: nothing removed"));
            assert_eq!(back, orig, "{name}: round trip");
            true
        }
    }
}

#[test]
fn qa_strings_with_structural_characters() {
    let s = br#"{"note": "has \"hooks\": { and ] and } and [ inside \\", "hooks": {"PreToolUse": [ {"matcher":"Bash","hooks":[{"type":"command","command":"echo \"]}\""}] } ], "Stop": []}}"#;
    assert!(check("strings", s));
}

#[test]
fn qa_hooks_name_inside_a_value_before_the_real_one() {
    let s = br#"{"env": {"hooks": "x", "PreToolUse": "y"}, "hooks": {"Stop": []}}"#;
    assert!(check("hooks in env", s));
}

#[test]
fn qa_empty_arrays_with_whitespace() {
    show("empty pre", b"{\n  \"hooks\": {\n    \"PreToolUse\": [\n    ],\n    \"Stop\": [ ]\n  }\n}\n");
    show("empty hooks obj", b"{\n  \"hooks\": {\n  }\n}\n");
    show("spaces root", b"{   }");
    show("newline root", b"{\n}\n");
}

#[test]
fn qa_escaped_key_names_never_lose_user_groups() {
    // "PreTool\u0055se" is PreToolUse for any JSON parser
    let s = br#"{"hooks": {"PreTool\u0055se": [{"matcher":"Bash","hooks":[{"type":"command","command":"x"}]}]}}"#;
    // either refuse or keep the user's group (check() asserts it)
    let _ = check("escaped key", s);
}

#[test]
fn qa_duplicate_keys() {
    show("dup hooks", br#"{"hooks": {"Stop": []}, "hooks": {"Stop": [], "Other": []}}"#);
    show("dup pre", br#"{"hooks": {"PreToolUse": [], "PreToolUse": [{"matcher":"Bash","hooks":[]}]}}"#);
}

#[test]
fn qa_trailing_garbage_and_comments_are_broken() {
    for (n, s) in [
        ("comment", &b"{\"a\":1 // c\n}"[..]),
        ("trailing comma", &b"{\"a\":1,}"[..]),
        ("two roots", &b"{} {}"[..]),
        ("empty", &b""[..]),
        ("spaces only", &b"   \n"[..]),
        ("array root", &b"[]"[..]),
        ("string root", &b"\"x\""[..]),
        ("null root", &b"null"[..]),
    ] {
        let r = install(s, Path::new(EXE), Path::new(PORT));
        assert!(r.is_err(), "{n}: should refuse, got {:?}", r.map(|v| String::from_utf8_lossy(&v).to_string()));
    }
}

#[test]
fn qa_install_twice_is_refused() {
    let once = install(b"{}", Path::new(EXE), Path::new(PORT)).unwrap();
    assert!(install(&once, Path::new(EXE), Path::new(PORT)).is_err());
}

#[test]
fn qa_remove_ours_without_ours_is_none_and_never_rewrites() {
    assert_eq!(remove_ours(b"{\"a\":1}").unwrap(), None);
    assert!(remove_ours(b"{\"a\":1,}").is_err());
}

#[test]
fn qa_bom_crlf_tabs_and_user_trailing_content() {
    let mut b = vec![0xEF, 0xBB, 0xBF];
    b.extend_from_slice(b"{\r\n\t\"hooks\": {\r\n\t\t\"PreToolUse\": [\r\n\t\t\t{ \"matcher\": \"Bash\", \"hooks\": [] }\r\n\t\t],\r\n\t\t\"Stop\": []\r\n\t},\r\n\t\"z\": [1, 2, {\"hooks\": 1}]\r\n}");
    assert!(check("bom crlf tabs no final newline", &b));
}

#[test]
fn qa_unicode_and_surrogates() {
    show("unicode", "{\n  \"nombre\": \"ñandú 😀\",\n  \"hooks\": {\"Stop\": []}\n}\n".as_bytes());
}

#[test]
fn qa_deep_nesting_and_big() {
    let mut s = String::from("{\"a\": ");
    for _ in 0..40 {
        s.push('[');
    }
    for _ in 0..40 {
        s.push(']');
    }
    s.push_str(", \"hooks\": {\"Stop\": []}}");
    assert!(check("deep", s.as_bytes()));
    let mut big = String::from("{\"big\": [");
    for i in 0..20000 {
        if i > 0 {
            big.push(',');
        }
        big.push_str(&format!("{{\"k{i}\": \"v\"}}"));
    }
    big.push_str("]}");
    assert!(check("big", big.as_bytes()));
}

#[test]
fn qa_hand_made_group_with_our_marker_is_not_duplicated() {
    let s = br#"{"hooks": {"PreToolUse": [{"matcher":"AskUserQuestion","hooks":[{"type":"command","command":"x","args":["--ao-control-hook","ask"]}]}]}}"#;
    let r = install(s, Path::new(EXE), Path::new(PORT));
    assert!(r.is_err(), "already installed must refuse");
}

fn show(name: &str, orig: &[u8]) {
    match install(orig, Path::new(EXE), Path::new(PORT)) {
        Err(e) => eprintln!("SHOW {name}: install refused {e:?}"),
        Ok(new) => match remove_ours(&new) {
            Err(e) => eprintln!("SHOW {name}: INSTALLED but remove_ours failed {e:?}"),
            Ok(None) => eprintln!("SHOW {name}: remove_ours found nothing"),
            Ok(Some(back)) => eprintln!("SHOW {name}: back==orig {} | back={:?}", back == orig, String::from_utf8_lossy(&back)),
        },
    }
}

#[test]
fn qa_show_cases() {
    show("empty pre+Stop", b"{\n  \"hooks\": {\n    \"PreToolUse\": [\n    ],\n    \"Stop\": [ ]\n  }\n}\n");
    show("unicode", "{
  \"nombre\": \"ñandú 😀\",
  \"hooks\": {\"PreToolUse\": []}
}
".as_bytes());
    show("dup hooks A", br#"{"hooks": {"Stop": []}, "hooks": {"PreToolUse": []}}"#);
    show("dup pre", br#"{"hooks": {"PreToolUse": [], "PreToolUse": [{"matcher":"Bash","hooks":[]}]}}"#);
    show("pre empty only", b"{\"hooks\": {\"PreToolUse\": []}}");
    show("hooks null", b"{\"hooks\": null}");
    show("pre null", b"{\"hooks\": {\"PreToolUse\": null}}");
}

#[test]
fn qa_install_refuses_duplicate_hooks_or_event_keys() {
    let exe = Path::new(r"C:\x\agent-office.exe");
    let port = Path::new(r"C:\x\control.port");
    for orig in [
        &br#"{"hooks": {"Stop": []}, "hooks": {"PreToolUse": []}}"#[..],
        &br#"{"hooks": {"PreToolUse": [], "PreToolUse": [{"matcher":"Bash","hooks":[]}]}}"#[..],
        &br#"{"hooks": {"PermissionRequest": [], "PermissionRequest": []}}"#[..],
    ] {
        assert!(matches!(install(orig, exe, port), Err(OptinError::Shape { .. })), "{}", String::from_utf8_lossy(orig));
    }
    // A repeated key elsewhere is not ours to judge.
    assert!(install(br#"{"a": 1, "a": 2}"#, exe, port).is_ok());
}
