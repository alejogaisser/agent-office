//! An agent in the background asks for a permission while Main goes on with its own calls: one permission, one notice.
mod kit;

use kit::*;
use office_core::config::NotifyConfig;
use office_core::notify::{Flush, Notifier};
use office_core::{Office, WaitReason};
use serde_json::json;
use std::path::PathBuf;

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn look(office: &Office, notifier: &mut Notifier, at: i64, toasts: &mut Vec<i64>) {
    let waits = office.current_waits();
    assert!(waits.iter().any(|w| w.reason == WaitReason::Permission), "it is still asking at {at}: {waits:?}");
    notifier.observe(&waits, at);
    if matches!(notifier.flush(&waits, at, false), Flush::Toast(_)) {
        toasts.push(at);
    }
}

/// An agent in the background with a tool open, Main with another, and a registry that says «waiting».
fn both_at_work(start: i64) -> Env {
    let env = Env::new();
    env.main(&[
        prompt(start - MIN),
        launch(start - 50_000, "tu_a", CODER, true),
        result(start - 49_900, "tu_a", "Async agent launched successfully."),
        bash(start - 1_000, "m0"),
    ]);
    env.sub("a", CODER, 1, &[prompt(start - 49_000), bash(start - 2_000, "s")], start - 2_000);
    says(&env, "waiting", start - 2_000);
    env
}

fn says(env: &Env, status: &str, at: i64) -> PathBuf {
    let sessions = env.root.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let entry = json!({"pid": 8, "sessionId": "s1", "cwd": "C:\\q", "status": status, "updatedAt": at});
    std::fs::write(sessions.join("8.json"), entry.to_string()).unwrap();
    sessions.join("8.json")
}

/// The agent has a long tool and asks for nothing: each permission is of Main, and the user answers in between.
#[test]
fn a_second_permission_of_main_is_told_with_an_agent_in_the_background() {
    let start = now_ms() - MIN;
    let env = both_at_work(start);
    let mut office = env.office(start);
    let mut notifier = Notifier::new(NotifyConfig::default());
    let mut toasts = Vec::new();
    look(&office, &mut notifier, start, &mut toasts);
    look(&office, &mut notifier, start + 4_000, &mut toasts);
    // approved
    let entry = says(&env, "busy", start + 5_000);
    office.on_paths_changed(&[entry], start + 5_000);
    assert!(office.current_waits().is_empty());
    notifier.observe(&[], start + 5_000);
    env.main_live(&mut office, &[result(start + 6_000, "m0", "x"), bash(start + 6_500, "m1")], start + 6_500);
    let entry = says(&env, "waiting", start + 7_000);
    office.on_paths_changed(&[entry], start + 7_000);
    look(&office, &mut notifier, start + 7_000, &mut toasts);
    look(&office, &mut notifier, start + 14_999, &mut toasts);
    assert_eq!(toasts.len(), 1, "not before its time");
    look(&office, &mut notifier, start + 15_000, &mut toasts);
    assert_eq!(toasts.len(), 2);
}

#[test]
fn a_permission_of_a_background_agent_is_told_once_while_main_goes_on() {
    let start = now_ms() - MIN;
    let env = both_at_work(start);
    let mut office = env.office(start);

    let mut notifier = Notifier::new(NotifyConfig::default());
    let mut toasts = Vec::new();
    look(&office, &mut notifier, start, &mut toasts);
    look(&office, &mut notifier, start + 4_000, &mut toasts);
    assert_eq!(toasts.len(), 1, "told");
    // one call of Main after the other, for 40 s, with a moment without any between them
    for i in 1..=8i64 {
        let at = start + 4_000 + i * 5_000;
        env.main_live(&mut office, &[result(at, &format!("m{}", i - 1), "x")], at);
        look(&office, &mut notifier, at, &mut toasts);
        env.main_live(&mut office, &[bash(at + 1_000, &format!("m{i}"))], at + 1_000);
        look(&office, &mut notifier, at + 1_000, &mut toasts);
    }
    for later in [60_000, 75_000] {
        look(&office, &mut notifier, start + later, &mut toasts);
    }
    assert_eq!(toasts.len(), 1, "the same permission again: {:?}", toasts.iter().map(|at| at - start).collect::<Vec<_>>());
}
