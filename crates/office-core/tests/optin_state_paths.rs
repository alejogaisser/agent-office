//! S13 R1 (AC166): undo works on the paths saved in the state, not on the ones it is given.
//! Everything runs inside temporary folders: never the real `~/.claude`.
use office_core::optin::*;
use std::path::{Path, PathBuf};

const ORIG: &str = "{\n  \"model\": \"opus\"\n}\n";

struct Env {
    _dir: tempfile::TempDir,
    dir_a: PathBuf,
    settings_b: PathBuf,
    la: PathBuf,
    exe: PathBuf,
}

fn env() -> Env {
    let dir = tempfile::tempdir().unwrap();
    let dir_a = dir.path().join("a");
    let dir_b = dir.path().join("b");
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();
    let la = dir.path().join("local");
    std::fs::create_dir_all(&la).unwrap();
    let settings_b = dir_b.join("settings.json");
    std::fs::write(&settings_b, ORIG).unwrap();
    Env { dir_a, settings_b, la, exe: dir.path().join("agent-office.exe"), _dir: dir }
}

fn with(e: &Env, ov: Option<&Path>) -> OptinPaths {
    OptinPaths::resolve(&e.dir_a, ov, Some(&e.la), &e.exe)
}

#[test]
fn undo_without_override_uses_the_settings_path_of_the_state() {
    let e = env();
    let enabled = with(&e, Some(&e.settings_b));
    enable(&enabled, 1).unwrap();
    assert_ne!(std::fs::read(&e.settings_b).unwrap(), ORIG.as_bytes());

    let plain = with(&e, None);
    assert_eq!(undo_preview(&plain).unwrap(), UndoVariant::Exact);
    let out = undo(&plain).unwrap();
    assert_eq!(out.variant, UndoVariant::Exact);
    assert!(out.wrote);
    assert_eq!(std::fs::read(&e.settings_b).unwrap(), ORIG.as_bytes());
    assert!(!e.dir_a.join("settings.json").exists());
    assert!(!plain.state.exists());
}

#[test]
fn undo_without_override_keeps_user_edits_in_the_state_file() {
    let e = env();
    enable(&with(&e, Some(&e.settings_b)), 1).unwrap();
    let cur = std::fs::read_to_string(&e.settings_b).unwrap();
    let edited = cur.replacen("{\n", "{\n  \"x\": 1,\n", 1);
    assert_ne!(cur, edited);
    std::fs::write(&e.settings_b, &edited).unwrap();

    let plain = with(&e, None);
    assert_eq!(undo_preview(&plain).unwrap(), UndoVariant::Edited);
    let out = undo(&plain).unwrap();
    assert_eq!(out.variant, UndoVariant::Edited);
    let after = std::fs::read_to_string(&e.settings_b).unwrap();
    assert!(after.contains("\"x\": 1"));
    assert!(!after.contains("--ao-control-hook"));
    assert!(!e.dir_a.join("settings.json").exists());
    assert!(!plain.state.exists());
}

#[test]
fn without_state_and_without_override_nothing_changes() {
    let e = env();
    let plain = with(&e, None);
    assert_eq!(plain.effective(), plain);
    // no state, no file in dir_a: Missing, nothing written
    assert_eq!(undo_preview(&plain).unwrap(), UndoVariant::Missing);
    let out = undo(&plain).unwrap();
    assert_eq!(out.variant, UndoVariant::Missing);
    assert!(!out.wrote);
    assert!(!e.dir_a.join("settings.json").exists());
    assert_eq!(std::fs::read(&e.settings_b).unwrap(), ORIG.as_bytes());

    // enabled on dir_a without override: undo works on dir_a/settings.json as before
    std::fs::write(e.dir_a.join("settings.json"), ORIG).unwrap();
    enable(&plain, 1).unwrap();
    let out = undo(&plain).unwrap();
    assert_eq!(out.variant, UndoVariant::Exact);
    assert_eq!(std::fs::read(e.dir_a.join("settings.json")).unwrap(), ORIG.as_bytes());
    assert!(!plain.state.exists());
}
