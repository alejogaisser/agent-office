//! A turn that the user cut, or that a usage limit rejected, leaves Main at rest: it is not work, and it did not finish.
mod kit;

use kit::*;
use office_core::config::NotifyConfig;
use office_core::notify::Notifier;
use office_core::{Activity, DismissResult, Office, SessionStatus};
use serde_json::{json, Value};

const ESC: &str = "[Request interrupted by user]";
const ESC_TOOL: &str = "[Request interrupted by user for tool use]";

fn said(at: i64, text: &str) -> String {
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": [{"type": "text", "text": text}]}}).to_string()
}

/// What Claude Code writes in place of an answer when the service rejects the call.
fn rejected(at: i64, error: &str) -> String {
    json!({"type": "assistant", "timestamp": iso(at), "isApiErrorMessage": true, "error": error, "message": {"id": "r",
        "model": "<synthetic>", "stop_reason": "stop_sequence", "content": [{"type": "text", "text": "x"}]}})
    .to_string()
}

fn system(at: i64, subtype: &str) -> String {
    json!({"type": "system", "subtype": subtype, "timestamp": iso(at)}).to_string()
}

/// The three ways a turn is cut, each with what is before it.
fn cuts(at: i64) -> [Vec<String>; 3] {
    let bash = || call(at - 5_000, "b", "Bash", json!({"command": "x"}));
    [
        vec![step(at - 5_000, "m1"), said(at, ESC)],
        vec![bash(), answered(at - 10, "b", "x", true, Value::Null), said(at, ESC_TOOL)],
        vec![rejected(at, "rate_limit")],
    ]
}

fn at_rest(office: &mut Office, now: i64, what: &str) {
    let s = session(office);
    assert_eq!((s.status, s.wait), (SessionStatus::Idle, None), "{what}");
    assert_eq!(s.agents[0].activity, Activity::Sleeping, "{what}");
    let mut notifier = Notifier::new(NotifyConfig { permission: true, question: true, finished: true });
    notifier.observe(&office.current_waits(), now);
    assert_eq!(notifier.deadline(), None, "{what}");
    assert_eq!(office.can_dismiss("s1", now), DismissResult::Dismissed, "{what}");
}

#[test]
fn a_cut_turn_is_at_rest_live_and_when_the_app_opens() {
    let now = now_ms();
    for (i, lines) in cuts(now).into_iter().enumerate() {
        let env = Env::new();
        env.main(&[prompt(now - MIN)]);
        let mut office = env.office(now - 30_000);
        assert_eq!(session(&office).status, SessionStatus::Working);
        env.main_live(&mut office, &lines, now);
        at_rest(&mut office, now, &format!("live {i}"));
        at_rest(&mut env.office(now), now, &format!("opened {i}"));
        // the hooks of the end of a turn do not say that it finished
        env.main_live(&mut office, &[system(now + 1_000, "stop_hook_summary")], now + 1_000);
        at_rest(&mut office, now + 1_000, &format!("hooks {i}"));
        // and it goes on with the next request
        env.main_live(&mut office, &[prompt(now + 2_000)], now + 2_000);
        assert_eq!(session(&office).status, SessionStatus::Working, "{i}");
        env.main_live(&mut office, &[end(now + 3_000, "m9")], now + 3_000);
        assert_eq!(session(&office).status, SessionStatus::Waiting, "{i}");
    }
}

#[test]
fn an_agent_in_the_background_is_still_work() {
    let now = now_ms();
    for (i, lines) in cuts(now).into_iter().enumerate() {
        let env = Env::new();
        env.main(&[prompt(now - 2 * MIN), launch(now - MIN, "tu_a", CODER, true)]);
        env.main(&[result(now - MIN + 100, "tu_a", "Async agent launched successfully.")]);
        env.sub("a", CODER, 1, &[prompt(now - MIN), call(now - 50_000, "s", "Bash", json!({"command": "x"}))], now - 50_000);
        let mut office = env.office(now - 30_000);
        env.main_live(&mut office, &lines, now);
        let s = session(&office);
        assert_eq!((s.status, s.agents[0].activity), (SessionStatus::Working, Activity::Sleeping), "{i}");
        assert_eq!(office.can_dismiss("s1", now), DismissResult::Busy, "{i}");
    }
}

/// Claude goes on by itself after these, or nobody cut anything.
#[test]
fn what_is_not_a_cut_is_still_work() {
    let now = now_ms();
    let retried = [
        system(now, "api_error"),
        rejected(now, "server_error"),
        said(now, "the log says [Request interrupted by user], why?"),
    ];
    for (i, line) in retried.into_iter().enumerate() {
        let env = Env::new();
        env.main(&[prompt(now - MIN), step(now - 30_000, "m1")]);
        let mut office = env.office(now - 20_000);
        env.main_live(&mut office, &[line], now);
        office.tick(now + 11_000);
        assert_eq!(session(&office).status, SessionStatus::Working, "{i}");
    }
}
