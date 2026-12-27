//! S13 (AC154, AC155): the textual, minimal write of `settings.json` and its undo.
//! Everything runs inside temporary folders: never the real `~/.claude`.
use office_core::optin::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const EXE: &str = "C:\\Apps\\Agent Office\\agent-office.exe";
const PORT: &str = "C:\\Users\\x\\AppData\\Local\\agent-office\\control.port";

fn install_x(b: &[u8]) -> Result<Vec<u8>, OptinError> {
    install(b, Path::new(EXE), Path::new(PORT))
}

fn user_group() -> &'static str {
    r#"{
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "echo hola ñ" }]
      }"#
}

fn fixtures() -> Vec<(&'static str, Vec<u8>)> {
    let f_no_hooks = "{\n  \"model\": \"opus\",\n  \"env\": { \"A\": \"1\" }\n}\n".to_string();
    let f_hooks_no_pre = "{\n  \"hooks\": {\n    \"Stop\": [\n      {\n        \"hooks\": [{ \"type\": \"command\", \"command\": \"echo stop\" }]\n      }\n    ]\n  },\n  \"x\": 1\n}\n".to_string();
    let f_pre_user = format!(
        "{{\n  \"hooks\": {{\n    \"PreToolUse\": [\n      {}\n    ]\n  }}\n}}\n",
        user_group()
    );
    let f_empty = "{}".to_string();
    let f_crlf4 = "{\r\n    \"model\": \"opus\",\r\n    \"env\": {\r\n        \"NOMBRE\": \"ñandú\"\r\n    },\r\n    \"hooks\": {\r\n        \"PreToolUse\": [\r\n            {\r\n                \"matcher\": \"Bash\",\r\n                \"hooks\": [{ \"type\": \"command\", \"command\": \"echo\" }]\r\n            }\r\n        ]\r\n    }\r\n}\r\n".to_string();
    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice(f_no_hooks.as_bytes());
    vec![
        ("sin hooks", f_no_hooks.into_bytes()),
        ("hooks sin PreToolUse", f_hooks_no_pre.into_bytes()),
        ("PreToolUse con grupo del usuario", f_pre_user.into_bytes()),
        ("{}", f_empty.into_bytes()),
        ("CRLF y sangria de 4", f_crlf4.into_bytes()),
        ("BOM", bom),
        ("una sola linea", b"{\"a\":1}".to_vec()),
        ("tabuladores", b"{\n\t\"a\": 1,\n\t\"hooks\": {\n\t\t\"Stop\": []\n\t}\n}\n".to_vec()),
    ]
}

fn strip_bom(b: &[u8]) -> &[u8] {
    b.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(b)
}

fn parsed(b: &[u8]) -> Value {
    serde_json::from_slice(strip_bom(b)).unwrap()
}

fn groups(v: &Value, ev: &str) -> Vec<Value> {
    v["hooks"][ev].as_array().cloned().unwrap_or_default()
}

fn ours(v: &Value, ev: &str) -> usize {
    groups(v, ev).iter().filter(|g| is_ours(g)).count()
}

#[test]
fn optin_install_is_original_plus_two_groups() {
    for (name, orig) in fixtures() {
        let new = install_x(&orig).unwrap_or_else(|e| panic!("{name}: {e}"));
        let (o, n) = (parsed(&orig), parsed(&new));
        for ev in ["PreToolUse", "PermissionRequest"] {
            assert_eq!(ours(&n, ev), 1, "{name} {ev}");
            // the user's groups come first and unchanged
            let user: Vec<Value> = groups(&n, ev).into_iter().filter(|g| !is_ours(g)).collect();
            assert_eq!(user, groups(&o, ev), "{name} {ev}");
        }
        // nothing else changed
        let mut no = n.clone();
        let mut oo = o.clone();
        for v in [&mut no, &mut oo] {
            if let Some(h) = v.get_mut("hooks").and_then(Value::as_object_mut) {
                h.remove("PreToolUse");
                h.remove("PermissionRequest");
            }
            if v["hooks"].as_object().map_or(false, |h| h.is_empty()) {
                v.as_object_mut().unwrap().remove("hooks");
            }
        }
        assert_eq!(no, oo, "{name}: outside our events");
        // the groups are `command` with the exec form
        let g = groups(&n, "PreToolUse").into_iter().find(is_ours).unwrap();
        assert_eq!(g["matcher"], "AskUserQuestion");
        assert_eq!(g["hooks"][0]["type"], "command");
        assert_eq!(g["hooks"][0]["command"], EXE);
        assert_eq!(g["hooks"][0]["args"], json!(["--ao-control-hook", "ask", "--port-file", PORT]));
        let p = groups(&n, "PermissionRequest").into_iter().find(is_ours).unwrap();
        assert_eq!(p["matcher"], "*");
        assert_eq!(p["hooks"][0]["args"][1], "perm");
        // BOM and line break survive
        assert_eq!(orig.starts_with(&[0xEF, 0xBB, 0xBF]), new.starts_with(&[0xEF, 0xBB, 0xBF]), "{name}");
        let text = String::from_utf8_lossy(&new).to_string();
        if orig.windows(2).any(|w| w == b"\r\n") {
            assert_eq!(text.matches('\n').count(), text.matches("\r\n").count(), "{name}: mixed line breaks");
        } else {
            assert!(!text.contains('\r'), "{name}");
        }
        // the user's text is still there, in order, byte by byte
        let mut at = 0;
        for byte in &orig {
            at += new[at..].iter().position(|b| b == byte).expect("original bytes kept in order") + 1;
        }
    }
}

#[test]
fn optin_round_trip_is_byte_exact() {
    for (name, orig) in fixtures() {
        let new = install_x(&orig).unwrap();
        assert_ne!(new, orig);
        let back = remove_ours(&new).unwrap().unwrap_or_else(|| panic!("{name}: nothing removed"));
        assert_eq!(back, orig, "{name}: {}", String::from_utf8_lossy(&back));
    }
}

#[test]
fn optin_empty_event_left_by_us_goes_away() {
    // A user's empty `PreToolUse: []` is indistinguishable from one we created: both go.
    let orig = b"{
  \"hooks\": {
    \"PreToolUse\": []
  }
}
";
    let back = remove_ours(&install_x(orig).unwrap()).unwrap().unwrap();
    assert_eq!(parsed(&back), json!({}));
}

#[test]
fn optin_indent_of_four_is_kept() {
    let orig = fixtures().into_iter().find(|f| f.0.starts_with("CRLF")).unwrap().1;
    let text = String::from_utf8(install_x(&orig).unwrap()).unwrap();
    assert!(text.contains("\r\n        \"PermissionRequest\": [\r\n            {\r\n                \"matcher\": \"*\""), "{text}");
}

#[test]
fn optin_wrong_shapes_do_not_write() {
    for (what, body) in [
        ("root", "[1]"),
        ("hooks", r#"{"hooks": "x"}"#),
        ("PreToolUse", r#"{"hooks": {"PreToolUse": {}}}"#),
        ("PermissionRequest", r#"{"hooks": {"PermissionRequest": 3}}"#),
    ] {
        match install_x(body.as_bytes()) {
            Err(OptinError::Shape { what: w }) => assert_eq!(w, what),
            other => panic!("{body}: {other:?}"),
        }
    }
    match install_x(b"{\"a\": 1,}") {
        Err(OptinError::Broken { line, column }) => assert_eq!((line, column), (1, 9)),
        other => panic!("{other:?}"),
    }
    let once = install_x(b"{}").unwrap();
    assert!(matches!(install_x(&once), Err(OptinError::Shape { .. })), "twice");
}

#[test]
fn optin_remove_ours_keeps_the_user_groups_and_other_keys() {
    let orig = fixtures().into_iter().find(|f| f.0.starts_with("CRLF")).unwrap().1;
    let mut new = String::from_utf8(install_x(&orig).unwrap()).unwrap();
    new = new.replacen("\"model\": \"opus\"", "\"model\": \"sonnet\",\r\n    \"x\": 1", 1);
    let back = remove_ours(new.as_bytes()).unwrap().unwrap();
    let v = parsed(&back);
    assert_eq!(v["x"], 1);
    assert_eq!(v["model"], "sonnet");
    assert_eq!(groups(&v, "PreToolUse").len(), 1);
    assert_eq!(v["hooks"].as_object().unwrap().len(), 1, "PermissionRequest went away");
    // no groups of ours: nothing to do
    assert_eq!(remove_ours(&orig).unwrap(), None);
    assert_eq!(remove_ours(b"{}").unwrap(), None);
}

// ---- enable / undo on real (temporary) files --------------------------------------------

struct Env {
    _dir: tempfile::TempDir,
    paths: OptinPaths,
}

fn env(content: Option<&[u8]>) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let claude = dir.path().join("claude");
    std::fs::create_dir_all(&claude).unwrap();
    let la = dir.path().join("local");
    let paths = OptinPaths::resolve(&claude, None, Some(&la), Path::new(EXE));
    if let Some(c) = content {
        std::fs::write(&paths.settings, c).unwrap();
    }
    Env { _dir: dir, paths }
}

fn f1() -> Vec<u8> {
    fixtures().into_iter().find(|f| f.0.starts_with("CRLF")).unwrap().1
}

fn read(p: &Path) -> Vec<u8> {
    std::fs::read(p).unwrap()
}

fn leftovers(paths: &OptinPaths) -> Vec<PathBuf> {
    let mut v = Vec::new();
    for d in [paths.settings.parent().unwrap(), paths.state.parent().unwrap()] {
        if let Ok(rd) = std::fs::read_dir(d) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if n.ends_with(".tmp") {
                    v.push(e.path());
                }
            }
        }
    }
    v
}

#[test]
fn optin_paths_use_their_own_backup_name() {
    let e = env(None);
    assert_eq!(e.paths.backup.file_name().unwrap(), "settings.json.agent-office-control.bak");
    assert_eq!(e.paths.backup.parent(), e.paths.settings.parent());
    assert!(e.paths.state.ends_with("agent-office/control-state.json") || e.paths.state.ends_with("agent-office\\control-state.json"));
    let ov = OptinPaths::resolve(Path::new("C:\\c"), Some(Path::new("D:\\p\\.claude\\settings.json")), Some(Path::new("C:\\l")), Path::new(EXE));
    assert_eq!(ov.settings, Path::new("D:\\p\\.claude\\settings.json"));
    assert_eq!(ov.backup, Path::new("D:\\p\\.claude\\settings.json.agent-office-control.bak"));
}

#[test]
fn optin_preview_writes_nothing() {
    let orig = f1();
    let e = env(Some(&orig));
    let p = preview(&e.paths, 120).unwrap();
    assert!(p.exists);
    assert_eq!(p.timeout_s, 120);
    assert_eq!(p.user_hooks, vec![UserHook { event: "PreToolUse".into(), matcher: Some("Bash".into()) }]);
    let v: Value = serde_json::from_str(&p.snippet).unwrap();
    assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "AskUserQuestion");
    assert_eq!(v["hooks"]["PermissionRequest"][0]["matcher"], "*");
    assert_eq!(read(&e.paths.settings), orig);
    assert!(!e.paths.backup.exists() && !e.paths.state.exists());
}

#[test]
fn optin_enable_backs_up_and_undo_exact() {
    let orig = f1();
    let e = env(Some(&orig));
    let st = enable(&e.paths, 1234).unwrap();
    assert_eq!(read(&e.paths.backup), orig, "backup is identical to the file before");
    assert_ne!(read(&e.paths.settings), orig);
    assert!(!st.original_absent && st.activated_at == 1234);
    assert!(leftovers(&e.paths).is_empty());
    let inst = installed(&e.paths);
    assert!(inst.active && inst.state.is_some() && inst.note.is_none());
    assert_eq!(inst.hook_exe.as_deref(), Some(EXE));
    assert!(matches!(enable(&e.paths, 1), Err(OptinError::Shape { .. })), "already active");
    // (a) unchanged -> Exact
    assert_eq!(undo_preview(&e.paths).unwrap(), UndoVariant::Exact);
    let o = undo(&e.paths).unwrap();
    assert_eq!(o, UndoOutcome { variant: UndoVariant::Exact, wrote: true });
    assert_eq!(read(&e.paths.settings), orig);
    assert!(read(&e.paths.backup) == orig, "the backup stays");
    assert!(!e.paths.state.exists());
    assert!(!installed(&e.paths).active);
}

#[test]
fn optin_undo_edited_keeps_the_added_key() {
    let orig = f1();
    let e = env(Some(&orig));
    enable(&e.paths, 1).unwrap();
    // (b) a key added by hand
    let text = String::from_utf8(read(&e.paths.settings)).unwrap().replacen("\"model\"", "\"x\": 1,\r\n    \"model\"", 1);
    std::fs::write(&e.paths.settings, &text).unwrap();
    assert_eq!(undo_preview(&e.paths).unwrap(), UndoVariant::Edited);
    let o = undo(&e.paths).unwrap();
    assert_eq!(o.variant, UndoVariant::Edited);
    let after = String::from_utf8(read(&e.paths.settings)).unwrap();
    assert_eq!(after, String::from_utf8(orig.clone()).unwrap().replacen("\"model\"", "\"x\": 1,\r\n    \"model\"", 1));
    assert!(!installed(&e.paths).active);
    assert_eq!(read(&e.paths.backup), orig);
}

#[test]
fn optin_undo_reformatted_is_edited_without_our_groups() {
    let orig = f1();
    let e = env(Some(&orig));
    enable(&e.paths, 1).unwrap();
    // (c) reformatted as JSON.stringify(..., null, 2)
    let v = parsed(&read(&e.paths.settings));
    std::fs::write(&e.paths.settings, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    let o = undo(&e.paths).unwrap();
    assert_eq!(o.variant, UndoVariant::Edited);
    let v = parsed(&read(&e.paths.settings));
    assert_eq!(ours(&v, "PreToolUse") + ours(&v, "PermissionRequest"), 0);
    assert_eq!(groups(&v, "PreToolUse").len(), 1, "the user's Bash group stays");
    assert_eq!(v["env"]["NOMBRE"], "ñandú");
}

#[test]
fn optin_undo_missing_writes_nothing() {
    let orig = f1();
    let e = env(Some(&orig));
    enable(&e.paths, 1).unwrap();
    // (d) the groups were removed by hand
    std::fs::write(&e.paths.settings, b"{\"model\": \"opus\"}").unwrap();
    assert_eq!(undo_preview(&e.paths).unwrap(), UndoVariant::Missing);
    let o = undo(&e.paths).unwrap();
    assert_eq!(o, UndoOutcome { variant: UndoVariant::Missing, wrote: false });
    assert_eq!(read(&e.paths.settings), b"{\"model\": \"opus\"}");
    assert!(!e.paths.state.exists(), "the state is cleared");
    assert!(e.paths.backup.exists());
}

#[test]
fn optin_undo_equivalent_restores_the_backup_bytes() {
    let orig = f1();
    let e = env(Some(&orig));
    enable(&e.paths, 1).unwrap();
    // (e) a trailing change made by hand: not the written file, but once our groups are out
    // the bytes are the backup's
    let mut b = read(&e.paths.settings);
    b.extend_from_slice(b"\r\n");
    std::fs::write(&e.paths.settings, &b).unwrap();
    let mut expected = orig.clone();
    expected.extend_from_slice(b"\r\n");
    // with the original backup the extra line break makes it Edited...
    assert_eq!(undo_preview(&e.paths).unwrap(), UndoVariant::Edited);
    // ...and when the backup is what the file is without our groups, it is Equivalent
    std::fs::write(&e.paths.backup, &expected).unwrap();
    assert_eq!(undo_preview(&e.paths).unwrap(), UndoVariant::Equivalent);
    let o = undo(&e.paths).unwrap();
    assert_eq!(o.variant, UndoVariant::Equivalent);
    assert_eq!(read(&e.paths.settings), expected);
}

#[test]
fn optin_no_previous_file_exact_deletes_it() {
    let e = env(None);
    let st = enable(&e.paths, 1).unwrap();
    assert!(st.original_absent);
    assert!(e.paths.settings.exists());
    assert_eq!(read(&e.paths.backup), b"", "an empty backup: there was nothing");
    assert_eq!(parsed(&read(&e.paths.settings))["hooks"]["PreToolUse"].as_array().unwrap().len(), 1);
    let o = undo(&e.paths).unwrap();
    assert_eq!(o.variant, UndoVariant::Exact);
    assert!(!e.paths.settings.exists());
    assert!(e.paths.backup.exists());
}

/// The last step fails (a folder sits where the state file goes): nothing is left behind.
#[test]
fn optin_failed_state_puts_the_file_back() {
    for orig in [Some(f1()), None] {
        let e = env(orig.as_deref());
        std::fs::create_dir_all(&e.paths.state).unwrap();
        enable(&e.paths, 1).unwrap_err();
        assert_eq!(std::fs::read(&e.paths.settings).ok(), orig);
        assert!(!e.paths.backup.exists(), "no backup of something that did not happen");
        assert!(leftovers(&e.paths).is_empty());
        // and trying again works
        std::fs::remove_dir(&e.paths.state).unwrap();
        let st = enable(&e.paths, 2).unwrap();
        assert_eq!(st.original_absent, orig.is_none());
        assert_eq!(undo(&e.paths).unwrap().variant, UndoVariant::Exact);
        assert_eq!(std::fs::read(&e.paths.settings).ok(), orig);
    }
}

/// A failed activation leaves the backup of another time as it was.
#[test]
fn optin_failed_state_keeps_a_previous_backup() {
    let orig = f1();
    let e = env(Some(&orig));
    let last = b"{ \"of\": \"another time\" }\n";
    std::fs::write(&e.paths.backup, last).unwrap();
    std::fs::create_dir_all(&e.paths.state).unwrap();
    enable(&e.paths, 2).unwrap_err();
    assert_eq!(read(&e.paths.settings), orig);
    assert_eq!(read(&e.paths.backup), last);
    assert!(leftovers(&e.paths).is_empty());
}

#[test]
fn optin_broken_file_is_not_written() {
    let e = env(Some(b"{\"a\": 1,}"));
    match enable(&e.paths, 1) {
        Err(OptinError::Broken { line: 1, column: 9 }) => {}
        other => panic!("{other:?}"),
    }
    assert_eq!(read(&e.paths.settings), b"{\"a\": 1,}");
    assert!(!e.paths.backup.exists() && !e.paths.state.exists());
    assert!(leftovers(&e.paths).is_empty());
    assert!(matches!(preview(&e.paths, 120), Err(OptinError::Broken { .. })));
}

#[cfg(windows)]
#[test]
fn optin_locked_file_is_not_written() {
    use std::os::windows::fs::OpenOptionsExt;
    let orig = f1();
    let e = env(Some(&orig));
    {
        let _hold = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&e.paths.settings).unwrap();
        assert_eq!(enable(&e.paths, 1).unwrap_err(), OptinError::Locked);
        assert_eq!(preview(&e.paths, 120).unwrap_err(), OptinError::Locked);
        assert!(!e.paths.backup.exists() && !e.paths.state.exists());
        assert!(leftovers(&e.paths).is_empty());
    }
    assert_eq!(read(&e.paths.settings), orig);
    // and for undo
    enable(&e.paths, 1).unwrap();
    let written = read(&e.paths.settings);
    {
        let _hold = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&e.paths.settings).unwrap();
        assert_eq!(undo(&e.paths).unwrap_err(), OptinError::Locked);
        assert_eq!(undo_preview(&e.paths).unwrap_err(), OptinError::Locked);
    }
    assert_eq!(read(&e.paths.settings), written);
    assert!(e.paths.state.exists());
}

#[test]
fn optin_installed_notes_inconsistencies() {
    let orig = f1();
    let e = env(Some(&orig));
    enable(&e.paths, 1).unwrap();
    // hooks without state
    let st = std::fs::read(&e.paths.state).unwrap();
    std::fs::remove_file(&e.paths.state).unwrap();
    assert_eq!(installed(&e.paths).note.as_deref(), Some("hooks-without-state"));
    // undo can only remove (and with the backup's bytes, it is Equivalent)
    let v = undo(&e.paths).unwrap().variant;
    assert!(v == UndoVariant::Equivalent || v == UndoVariant::Edited);
    // state without hooks
    std::fs::write(&e.paths.state, st).unwrap();
    let i = installed(&e.paths);
    assert!(!i.active);
    assert_eq!(i.note.as_deref(), Some("state-without-hooks"));
}

#[test]
fn optin_fnv64_known_values() {
    assert_eq!(fnv64(b""), 0xcbf2_9ce4_8422_2325);
    assert_eq!(fnv64(b"a"), 0xaf63_dc4c_8601_ec8c);
}
