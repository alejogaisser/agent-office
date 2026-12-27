//! An agent asks for a permission while Main goes on: the wait counts from when it asked (ADR 0056). The times of
//! (a), (b) and (c) are the ones of real runs, in ms from their start. Invented content.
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

fn says(env: &Env, status: &str, hour: Option<i64>, updated: i64) -> PathBuf {
    let sessions = env.root.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let mut entry = json!({"pid": 8, "sessionId": "s1", "cwd": "C:\\q", "status": status, "updatedAt": updated});
    if let Some(hour) = hour {
        entry["statusUpdatedAt"] = json!(hour);
    }
    let path = sessions.join("8.json");
    std::fs::write(&path, entry.to_string()).unwrap();
    path
}

fn waiting(env: &Env, hour: i64) -> PathBuf {
    says(env, "waiting", Some(hour), hour)
}

/// Main launched these agents in the background and went on with `main`.
fn launched(start: i64, agents: &[&str], main: &[String]) -> Env {
    let env = Env::new();
    env.main(&[prompt(start)]);
    for (n, id) in agents.iter().enumerate() {
        let tu = format!("tu_{id}");
        let at = start + 100 + n as i64 * 100;
        env.main(&[launch(at, &tu, CODER, true), result(at + 50, &tu, "Async agent launched successfully.")]);
    }
    env.main(main);
    env
}

fn agent_file(env: &Env, start: i64, id: &str, calls: &[(i64, &str)]) {
    let mut lines = vec![prompt(start + 1_000)];
    lines.extend(calls.iter().map(|(at, call)| bash(start + at, call)));
    let last = calls.iter().map(|(at, _)| *at).max().unwrap_or(1_000);
    env.sub(id, CODER, 1, &lines, start + last);
}

fn since(office: &Office) -> i64 {
    let wait = session(office).wait.expect("a wait");
    assert_eq!(wait.reason, WaitReason::Permission);
    wait.since
}

/// What another app, opened now over the same files, says: in ms from `start`.
fn reopened(env: &Env, start: i64, at: i64) -> i64 {
    since(&env.office(at)) - start
}

/// (a): one agent asks and Main goes on with its calls, for a short and a long wait.
#[test]
fn the_calls_of_main_do_not_move_the_permission_of_an_agent() {
    for age in [5 * MIN, 90 * MIN] {
        let start = now_ms() - age;
        let env = launched(start, &["a"], &[bash(start + 5_308, "m0")]);
        agent_file(&env, start, "a", &[(6_209, "s0")]);
        let hour = start + 6_310;
        waiting(&env, hour);
        let mut office = env.office(start + 7_000);
        assert_eq!(since(&office), hour);

        let steps: [(i64, String); 5] = [
            (11_824, result(start + 11_824, "m0", "x")),
            (13_478, bash(start + 13_478, "m1")),
            (13_755, result(start + 13_755, "m1", "x")),
            (15_302, bash(start + 15_302, "m2")),
            (20_710, result(start + 20_710, "m2", "x")),
        ];
        for (at, line) in steps {
            env.main_live(&mut office, &[line], start + at);
            assert_eq!(since(&office), hour, "Main at +{at}");
            office.tick(start + at + 50);
            assert_eq!(since(&office), hour, "tick at +{at}");
        }
        env.main_live(&mut office, &[bash(start + 31_500, "m3")], start + 31_500);
        assert_eq!(since(&office), hour, "with a call of Main pending");
        let entry = waiting(&env, hour);
        office.on_paths_changed(&[entry], start + 33_000);
        office.poll(start + 50_000);
        assert_eq!(since(&office), hour, "read again");
        assert_eq!(office.current_waits()[0].since, hour);
        assert_eq!(reopened(&env, start, now_ms()), 6_310, "age {age}");
    }
}

/// (b): the agent is approved, and the registry goes on with its hour for the permission of Main.
#[test]
fn the_permission_of_main_after_the_one_of_an_agent_does_not_take_its_hour() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[bash(start + 5_525, "m0")]);
    agent_file(&env, start, "a", &[(6_189, "s0")]);
    let hour = start + 6_288;
    waiting(&env, hour);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[result(start + 13_992, "m0", "x"), bash(start + 15_400, "m1")], start + 15_400);
    assert_eq!(since(&office), hour, "the agent still asks");
    env.sub_live(&mut office, "a", &[result(start + 22_732, "s0", "x")], start + 22_732);
    assert_eq!(since(&office), start + 15_400);
    assert_eq!(reopened(&env, start, start + 30_000), 15_400);
}

/// With the same hour, the one that waits is followed while each time only one call was open.
#[test]
fn the_next_in_line_is_followed_only_while_it_was_the_only_one_open() {
    let three = |start: i64, c: &[(i64, &str)]| {
        let env = launched(start, &["a", "b", "c"], &[]);
        agent_file(&env, start, "a", &[(6_114, "a0")]);
        agent_file(&env, start, "b", &[(7_872, "b0")]);
        agent_file(&env, start, "c", c);
        waiting(&env, start + 6_211);
        env
    };
    // the third one begins after the first is approved
    let start = now_ms() - 5 * MIN;
    let env = three(start, &[]);
    let mut office = env.office(start + 9_000);
    assert_eq!(since(&office), start + 6_211);
    env.sub_live(&mut office, "a", &[result(start + 18_768, "a0", "x")], start + 18_768);
    assert_eq!(since(&office), start + 7_872);
    env.sub_live(&mut office, "c", &[bash(start + 20_000, "c0")], start + 20_000);
    assert_eq!(since(&office), start + 7_872);
    env.sub_live(&mut office, "b", &[result(start + 25_000, "b0", "x")], start + 25_000);
    assert_eq!(since(&office), start + 20_000);
    assert_eq!(reopened(&env, start, start + 30_000), 20_000);

    // two were in line: nothing says which one
    let start = now_ms() - 5 * MIN;
    let env = three(start, &[(8_000, "c0")]);
    let mut office = env.office(start + 9_000);
    env.sub_live(&mut office, "a", &[result(start + 18_768, "a0", "x")], start + 18_768);
    assert_eq!(since(&office), start + 6_211);
    env.sub_live(&mut office, "b", &[result(start + 25_000, "b0", "x")], start + 25_000);
    assert_eq!(since(&office), start + 6_211);
    assert_eq!(reopened(&env, start, start + 30_000), 6_211);
}

#[test]
fn two_calls_of_one_message_are_one_agent_asking() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[]);
    agent_file(&env, start, "a", &[(6_000, "a0"), (6_050, "a1")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[bash(start + 8_000, "m0")], start + 8_000);
    assert_eq!(since(&office), start + 6_100);
    // one of them is approved under the same hour: the agent goes on asking
    env.sub_live(&mut office, "a", &[result(start + 9_000, "a0", "x")], start + 9_000);
    assert_eq!(since(&office), start + 6_100);
    assert_eq!(reopened(&env, start, start + 9_500), 6_100);
    env.sub_live(&mut office, "a", &[result(start + 10_000, "a1", "x")], start + 10_000);
    assert_eq!(since(&office), start + 8_000);
}

#[test]
fn a_line_ahead_of_its_read_does_not_tie_with_the_one_that_asked() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a", "b"], &[]);
    agent_file(&env, start, "a", &[(9_000, "a0")]);
    agent_file(&env, start, "b", &[(60_000, "b0")]);
    waiting(&env, start + 9_100);
    let mut office = env.office(start + 9_050);
    env.main_live(&mut office, &[bash(start + 9_500, "m0")], start + 9_500);
    assert_eq!(since(&office), start + 9_050, "the hour of the status, as of its read");
}

#[test]
fn the_hour_of_an_agent_is_never_after_its_read() {
    let now = now_ms();
    let env = launched(now - 5 * MIN, &["a"], &[]);
    agent_file(&env, now - 5 * MIN, "a", &[(5 * MIN - 500, "a0")]);
    waiting(&env, now + 1_000);
    let mut office = env.office(now);
    env.main_live(&mut office, &[bash(now + 2_000, "m0")], now + 2_000);
    assert_eq!(since(&office), now);
}

#[test]
fn a_new_permission_of_the_same_agent_takes_its_own_hour() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[]);
    agent_file(&env, start, "a", &[(6_000, "s0")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[bash(start + 8_000, "m0")], start + 8_000);
    assert_eq!(since(&office), start + 6_100);
    // approved, and another one right after
    let entry = says(&env, "busy", Some(start + 9_000), start + 9_000);
    office.on_paths_changed(&[entry], start + 9_000);
    env.sub_live(&mut office, "a", &[result(start + 9_100, "s0", "x"), bash(start + 9_500, "s1")], start + 9_500);
    let entry = waiting(&env, start + 9_600);
    office.on_paths_changed(&[entry], start + 9_600);
    assert_eq!(since(&office), start + 9_600);
}

#[test]
fn another_call_under_the_same_hour_does_not_take_it() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[]);
    agent_file(&env, start, "a", &[(6_000, "s0")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 7_000);
    env.sub_live(&mut office, "a", &[result(start + 8_000, "s0", "x"), bash(start + 8_100, "s1")], start + 8_100);
    env.main_live(&mut office, &[bash(start + 8_500, "m0")], start + 8_500);
    assert_eq!(since(&office), start + 8_500);
}

/// The call of `b` is open and the one that asked has ended: `b` waits under that hour only if it was alone then, and
/// it did not ask before it.
#[test]
fn an_older_call_left_in_line_is_not_waited_from_before_the_status() {
    // long before, and right before the one that asked
    for (long, main_open) in [(1_000, false), (5_200, false), (1_000, true), (5_200, true)] {
        let start = now_ms() - 5 * MIN;
        let env = launched(start, &["a", "b"], &[]);
        agent_file(&env, start, "a", &[(6_000, "a0")]);
        agent_file(&env, start, "b", &[(long, "b0")]);
        waiting(&env, start + 6_100);
        let mut office = env.office(start + 7_700);
        assert_eq!(since(&office), start + 6_100);
        if main_open {
            env.main_live(&mut office, &[bash(start + 7_800, "m0")], start + 7_800);
        }
        env.sub_live(&mut office, "a", &[result(start + 8_000, "a0", "x")], start + 8_000);
        if main_open {
            env.main_live(&mut office, &[result(start + 8_500, "m0", "x")], start + 8_500);
        }
        env.main_live(&mut office, &[bash(start + 9_000, "m1")], start + 9_000);
        let expected = if main_open { 9_000 } else { 6_100 };
        assert_eq!(since(&office), start + expected, "b began at +{long}, {main_open}");
        assert_eq!(reopened(&env, start, start + 10_000), expected, "b began at +{long}, {main_open}");
    }
}

/// The hour that is shown when the last call before the status is of `b` and Main has a call after it.
fn shown(main_before: &[(i64, &str)], agent: i64) -> i64 {
    let start = now_ms() - 5 * MIN;
    let main: Vec<String> = main_before.iter().map(|(at, id)| bash(start + at, id)).collect();
    let env = launched(start, &["b"], &main);
    agent_file(&env, start, "b", &[(agent, "b0")]);
    waiting(&env, start + 10_000);
    let mut office = env.office(start + 10_500);
    env.main_live(&mut office, &[result(start + 11_000, "m0", "x"), bash(start + 12_000, "m9")], start + 12_000);
    since(&office) - start
}

#[test]
fn only_a_call_ready_right_before_the_status_can_have_asked() {
    assert_eq!(shown(&[], 8_000), 10_000);
    assert_eq!(shown(&[], 10_000), 10_000);
    assert_eq!(shown(&[], 7_999), 12_000, "too long before");
    assert_eq!(shown(&[], 10_001), 12_000, "after it");
    assert_eq!(shown(&[(9_700, "m0")], 9_900), 10_000, "apart");
    assert_eq!(shown(&[(9_701, "m0")], 9_900), 10_000, "tied");
    assert_eq!(shown(&[(9_900, "m0")], 9_900), 10_000, "at the same time");
    assert_eq!(shown(&[(9_950, "m0")], 9_900), 10_000, "Main was the last one");
}

/// Seen in the running app: Main called 166 ms before the agent that asked, and went on with its calls.
#[test]
fn a_call_of_main_right_before_the_one_that_asked_does_not_move_the_hour() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[bash(start + 9_750, "m0")]);
    agent_file(&env, start, "a", &[(9_916, "s0")]);
    let hour = start + 10_000;
    waiting(&env, hour);
    let mut office = env.office(start + 10_500);
    assert_eq!(since(&office), hour);
    let steps = [
        (35_016, result(start + 35_016, "m0", "x")),
        (37_314, bash(start + 37_314, "m1")),
        (37_472, result(start + 37_472, "m1", "x")),
        (39_423, bash(start + 39_423, "m2")),
    ];
    for (at, line) in steps {
        env.main_live(&mut office, &[line], start + at);
        assert_eq!(since(&office), hour, "Main at +{at}");
        assert_eq!(reopened(&env, start, start + at), 10_000, "opened at +{at}");
    }
    // approved, with only that call of Main open: a request left behind it is of that call
    env.sub_live(&mut office, "a", &[result(start + 50_000, "s0", "x")], start + 50_000);
    assert_eq!(since(&office), start + 39_423);
}

/// Main was the last one before the status and it ended: the agent tied with it is still one that can have asked.
#[test]
fn the_one_tied_with_the_last_call_keeps_the_hour_with_another_open() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a", "c"], &[bash(start + 9_950, "m0")]);
    agent_file(&env, start, "a", &[(9_900, "s0")]);
    agent_file(&env, start, "c", &[(1_000, "c0")]);
    waiting(&env, start + 10_000);
    let mut office = env.office(start + 10_500);
    env.main_live(&mut office, &[result(start + 11_000, "m0", "x"), bash(start + 12_000, "m1")], start + 12_000);
    assert_eq!(since(&office), start + 10_000);
}

/// Both were ready at about the hour of the status: while one goes on, it has waited since then.
#[test]
fn two_agents_that_asked_together_keep_the_hour_while_one_is_pending() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a", "b"], &[]);
    agent_file(&env, start, "a", &[(6_000, "a0")]);
    agent_file(&env, start, "b", &[(6_050, "b0")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[bash(start + 8_000, "m0")], start + 8_000);
    assert_eq!(since(&office), start + 6_100);
    env.sub_live(&mut office, "a", &[result(start + 9_000, "a0", "x")], start + 9_000);
    assert_eq!(since(&office), start + 6_100, "b goes on");
    env.sub_live(&mut office, "b", &[result(start + 10_000, "b0", "x")], start + 10_000);
    assert_eq!(since(&office), start + 8_000, "none of them goes on");
    assert_eq!(reopened(&env, start, start + 11_000), 8_000);
}

#[test]
fn an_agent_that_ended_is_not_the_one_that_asks() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[]);
    agent_file(&env, start, "a", &[(6_000, "s0")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 7_000);
    env.sub_live(&mut office, "a", &[handback(start + 7_500, "h", "x")], start + 7_500);
    env.main_live(&mut office, &[bash(start + 8_000, "m0")], start + 8_000);
    assert_eq!(since(&office), start + 8_000);
}

#[test]
fn a_long_transcript_after_the_permission_does_not_lose_who_asked() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a"], &[]);
    agent_file(&env, start, "a", &[(6_000, "s0")]);
    let hour = start + 6_100;
    waiting(&env, hour);
    let mut office = env.office(start + 7_000);
    let lines: Vec<String> = (0..1_500)
        .flat_map(|n| {
            let (at, id) = (start + 8_000 + n * 10, format!("m{n}"));
            [bash(at, &id), result(at + 5, &id, "x")]
        })
        .collect();
    env.main_live(&mut office, &lines, start + 30_000);
    assert_eq!(since(&office), hour);
    assert_eq!(reopened(&env, start, start + 31_000), 6_100);
}

/// What a wait does but its `since`, and the notices, along (b) and a second permission.
fn trace(start: i64, with_hour: bool) -> Vec<String> {
    let env = launched(start, &["a"], &[bash(start + 5_525, "m0")]);
    agent_file(&env, start, "a", &[(6_189, "s0")]);
    let tells = |status: &str, at: i64| says(&env, status, with_hour.then_some(start + at), start + at);
    tells("waiting", 6_288);
    let mut office = env.office(start + 7_000);
    let mut notifier = Notifier::new(NotifyConfig::default());
    let mut seen = Vec::new();
    let mut look = |office: &Office, at: i64| {
        let waits = office.current_waits();
        notifier.observe(&waits, start + at);
        let told = matches!(notifier.flush(&waits, start + at, false), Flush::Toast(_));
        let waits: Vec<_> = waits.iter().map(|w| (w.reason, w.calls.clone(), w.of_agents.clone())).collect();
        let deadline = office.next_deadline_ms().map(|d| d - start);
        seen.push(format!("+{at} {waits:?} {deadline:?} {told}"));
    };
    look(&office, 7_000);
    look(&office, 11_000);
    env.main_live(&mut office, &[result(start + 13_992, "m0", "x"), bash(start + 15_400, "m1")], start + 15_400);
    look(&office, 15_400);
    env.sub_live(&mut office, "a", &[result(start + 22_732, "s0", "x")], start + 22_732);
    look(&office, 22_732);
    look(&office, 40_000);
    let entry = tells("busy", 41_000);
    office.on_paths_changed(&[entry], start + 41_000);
    look(&office, 41_000);
    env.sub_live(&mut office, "a", &[bash(start + 50_000, "s1")], start + 50_000);
    let entry = tells("waiting", 50_100);
    office.on_paths_changed(&[entry], start + 50_100);
    for at in [50_100, 55_000, 70_000] {
        office.tick(start + at);
        look(&office, at);
    }
    seen
}

#[test]
fn the_hour_changes_no_wait_no_deadline_and_no_notice() {
    let start = now_ms() - 5 * MIN;
    let (with, without) = (trace(start, true), trace(start, false));
    assert_eq!(with, without);
    assert!(with.iter().any(|step| step.ends_with("true")), "something is told: {with:#?}");
}

/// `b2` waits for its turn behind `b1`, which runs, while `a` asks: it could only ask when `b1` ended.
#[test]
fn the_next_in_line_is_waited_from_when_it_was_ready() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a", "b"], &[]);
    agent_file(&env, start, "a", &[]);
    agent_file(&env, start, "b", &[(5_000, "b1"), (5_010, "b2")]);
    says(&env, "busy", Some(start + 50), start + 50);
    let mut office = env.office(start + 6_000);
    env.sub_live(&mut office, "a", &[bash(start + 60_000, "a0")], start + 60_000);
    let entry = waiting(&env, start + 60_100);
    office.on_paths_changed(&[entry], start + 60_150);
    env.sub_live(&mut office, "b", &[result(start + 70_000, "b1", "x")], start + 70_000);
    assert_eq!(since(&office), start + 60_100);
    env.sub_live(&mut office, "a", &[result(start + 80_000, "a0", "x")], start + 80_000);
    assert_eq!(since(&office), start + 70_000);
    assert_eq!(reopened(&env, start, start + 90_000), 70_000);
}

/// A call that did not ask is taken for the one that did, and it ends: what is left was not ready before the status.
#[test]
fn the_next_in_line_is_never_waited_from_before_the_status() {
    let start = now_ms() - 10 * MIN;
    let env = launched(start, &["a"], &[bash(start + 6_000, "m1"), bash(start + 6_010, "m2")]);
    agent_file(&env, start, "a", &[]);
    says(&env, "busy", Some(start + 50), start + 50);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[result(start + 300_000, "m1", "x")], start + 300_000);
    let read = call(start + 300_400, "r0", "Read", json!({"file_path": "a.ts"}));
    env.sub_live(&mut office, "a", &[read], start + 300_400);
    let hour = start + 300_500;
    let entry = waiting(&env, hour);
    office.on_paths_changed(&[entry], start + 300_520);
    assert_eq!(since(&office), hour);
    env.sub_live(&mut office, "a", &[result(start + 300_600, "r0", "x")], start + 300_600);
    assert_eq!(since(&office), hour);
    assert_eq!(reopened(&env, start, start + 310_000), 300_500);
}

#[test]
fn a_result_dated_right_after_the_status_leaves_the_next_one_ready() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["b"], &[]);
    agent_file(&env, start, "b", &[(5_000, "b1"), (5_010, "b2")]);
    says(&env, "busy", Some(start + 50), start + 50);
    let mut office = env.office(start + 6_000);
    let entry = waiting(&env, start + 15_060);
    office.on_paths_changed(&[entry], start + 15_080);
    env.sub_live(&mut office, "b", &[result(start + 15_095, "b1", "x")], start + 15_100);
    env.main_live(&mut office, &[bash(start + 17_000, "m0")], start + 17_000);
    assert_eq!(since(&office), start + 15_060);
    assert_eq!(reopened(&env, start, start + 20_000), 15_060);
}

#[test]
fn a_file_that_is_written_again_does_not_leave_a_call_open() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start, &["a", "b"], &[]);
    agent_file(&env, start, "a", &[(6_000, "a0")]);
    agent_file(&env, start, "b", &[(7_872, "b0")]);
    waiting(&env, start + 6_100);
    let mut office = env.office(start + 9_000);
    std::fs::write(env.sub_path("a"), "").unwrap();
    office.on_paths_changed(&[env.sub_path("a")], start + 9_100);
    env.sub_live(&mut office, "a", &[prompt(start + 1_000), bash(start + 6_000, "a0")], start + 9_200);
    assert_eq!(since(&office), start + 6_100);
    env.sub_live(&mut office, "a", &[result(start + 10_000, "a0", "x")], start + 10_000);
    assert_eq!(since(&office), start + 7_872);
}
