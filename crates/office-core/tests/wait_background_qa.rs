//! QA of ADR 0056: a permission of an agent in the background while Main goes on. Synthetic data only.
mod kit;

use kit::*;
use office_core::{Office, WaitReason};
use serde_json::json;
use std::io::Write;
use std::path::PathBuf;

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn registry(env: &Env, status: &str, hour: i64) -> PathBuf {
    let sessions = env.root.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let path = sessions.join("8.json");
    let entry = json!({"pid": 8, "sessionId": "s1", "cwd": "C:\\q", "status": status,
        "statusUpdatedAt": hour, "updatedAt": hour});
    std::fs::write(&path, entry.to_string()).unwrap();
    path
}

/// Main launched `b` in the background.
fn launched(start: i64) -> Env {
    let env = Env::new();
    let answer = "Async agent launched successfully.";
    env.main(&[prompt(start), launch(start + 100, "tu_b", CODER, true), result(start + 150, "tu_b", answer)]);
    env
}

fn since(office: &Office) -> i64 {
    let wait = session(office).wait.expect("a wait");
    assert_eq!(wait.reason, WaitReason::Permission);
    wait.since
}

/// `b1` and `b2` come in one message. `b2` asks only when `b1` ends, so its line is much older than the status.
#[test]
fn the_second_call_of_a_message_that_asks_when_the_first_ends_keeps_its_hour() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start);
    env.sub("b", CODER, 1, &[prompt(start + 1_000), bash(start + 5_000, "b1"), bash(start + 5_010, "b2")], start + 5_010);
    registry(&env, "busy", start + 50);
    let mut office = env.office(start + 6_000);
    env.sub_live(&mut office, "b", &[result(start + 15_000, "b1", "x")], start + 15_000);
    let hour = start + 15_060;
    let entry = registry(&env, "waiting", hour);
    office.on_paths_changed(&[entry], hour + 20);
    env.main_live(&mut office, &[bash(start + 17_000, "m0")], start + 17_000);
    assert_eq!(since(&office), hour, "with a call of Main");
    env.main_live(&mut office, &[result(start + 18_000, "m0", "x")], start + 18_000);
    assert_eq!(since(&office), hour, "between calls of Main");
    env.main_live(&mut office, &[bash(start + 20_000, "m1")], start + 20_000);
    assert_eq!(since(&office), hour, "with another call of Main");
    assert_eq!(since(&env.office(start + 21_000)), hour, "opened again");
}

/// The status is read first, then the line of the agent in two parts, and only then Main goes on.
#[test]
fn a_call_of_the_agent_read_late_and_in_two_parts_keeps_the_hour() {
    let start = now_ms() - 5 * MIN;
    let env = launched(start);
    env.sub("b", CODER, 1, &[prompt(start + 1_000)], start + 1_000);
    env.main(&[bash(start + 5_000, "m0")]);
    let hour = start + 6_100;
    registry(&env, "waiting", hour);
    let mut office = env.office(hour + 50);
    assert_eq!(since(&office), hour, "before the line of the agent");
    let line = bash(start + 6_000, "b0") + "\n";
    let (first, rest) = line.split_at(line.len() / 2);
    let path = env.sub_path("b");
    for (n, part) in [first, rest].into_iter().enumerate() {
        std::fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(part.as_bytes()).unwrap();
        let at = hour + 100 + n as i64 * 100;
        set_mtime(&path, at);
        office.on_paths_changed(std::slice::from_ref(&path), at);
        assert_eq!(since(&office), hour, "part {n}");
    }
    env.main_live(&mut office, &[result(start + 8_000, "m0", "x"), bash(start + 9_000, "m1")], start + 9_000);
    assert_eq!(since(&office), hour, "with a call of Main");
}

/// Main launched `a` and `b` in the background.
fn two(start: i64) -> Env {
    let env = Env::new();
    let answer = "Async agent launched successfully.";
    env.main(&[
        prompt(start),
        launch(start + 100, "tu_a", CODER, true),
        result(start + 150, "tu_a", answer),
        launch(start + 200, "tu_b", CODER, true),
        result(start + 250, "tu_b", answer),
    ]);
    env
}

/// (c), in the order of the real run: `a` asks, `b` asks behind it under the same status, and `a` is approved.
#[test]
fn the_second_agent_in_line_is_waited_from_its_own_call() {
    for main_works in [true, false] {
        let start = now_ms() - 5 * MIN;
        let env = two(start);
        env.sub("a", CODER, 1, &[prompt(start + 1_000), bash(start + 6_114, "a0")], start + 6_114);
        env.sub("b", CODER, 1, &[prompt(start + 1_000)], start + 1_000);
        registry(&env, "busy", start + 50);
        let mut office = env.office(start + 6_200);
        let hour = start + 6_211;
        let entry = registry(&env, "waiting", hour);
        office.on_paths_changed(&[entry], start + 6_250);
        if main_works {
            env.main_live(&mut office, &[bash(start + 6_459, "m0")], start + 6_459);
        }
        env.sub_live(&mut office, "b", &[bash(start + 7_872, "b0")], start + 7_872);
        assert_eq!(since(&office), hour, "the first one");
        if main_works {
            env.main_live(&mut office, &[result(start + 12_500, "m0", "x")], start + 12_500);
            assert_eq!(since(&office), hour, "the first one, without a call of Main");
        }
        env.sub_live(&mut office, "a", &[result(start + 18_768, "a0", "x")], start + 18_768);
        let second = start + 7_872;
        assert_eq!(since(&office), second, "the second one, main works: {main_works}");
        if main_works {
            let steps = [
                (19_253, bash(start + 19_253, "m1")),
                (25_000, result(start + 25_000, "m1", "x")),
                (26_000, bash(start + 26_000, "m2")),
            ];
            for (at, line) in steps {
                env.main_live(&mut office, &[line], start + at);
                assert_eq!(since(&office), second, "Main at +{at}");
                office.tick(start + at + 50);
                assert_eq!(since(&office), second, "tick at +{at}");
            }
        }
        let entry = registry(&env, "waiting", hour);
        office.on_paths_changed(&[entry], start + 27_000);
        assert_eq!(since(&office), second, "read again");
        assert_eq!(since(&env.office(start + 28_000)), second, "opened again, main works: {main_works}");
    }
}

#[test]
fn with_a_call_of_main_open_when_the_first_is_approved_it_is_left_as_before() {
    let start = now_ms() - 5 * MIN;
    let env = two(start);
    env.main(&[bash(start + 15_000, "m0")]);
    env.sub("a", CODER, 1, &[prompt(start + 1_000), bash(start + 6_114, "a0")], start + 6_114);
    env.sub("b", CODER, 1, &[prompt(start + 1_000), bash(start + 7_872, "b0")], start + 7_872);
    let hour = start + 6_211;
    registry(&env, "waiting", hour);
    let mut office = env.office(start + 16_000);
    assert_eq!(since(&office), hour);
    env.sub_live(&mut office, "a", &[result(start + 18_768, "a0", "x")], start + 18_768);
    assert_eq!(since(&office), start + 15_000, "the call of Main");
    env.main_live(&mut office, &[result(start + 22_000, "m0", "x")], start + 22_000);
    assert_eq!(since(&office), hour, "without one");
}

fn cut(at: i64) -> String {
    let content = json!([{"type": "text", "text": "[Request interrupted by user]"}]);
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": content}}).to_string()
}

fn sub_with(env: &Env, start: i64, id: &str, depth: u32, calls: &[(i64, &str)]) {
    let mut lines = vec![prompt(start + 1_000)];
    lines.extend(calls.iter().map(|(at, call)| bash(start + at, call)));
    env.sub(id, CODER, depth, &lines, start + calls.last().map_or(1_000, |(at, _)| *at));
}

/// `a` launches `c` in the foreground and `c` asks right away: the launch is not another one that asks.
#[test]
fn the_launch_of_a_nested_agent_does_not_tie_with_its_permission() {
    let start = now_ms() - 5 * MIN;
    let env = two(start);
    env.sub("a", CODER, 1, &[prompt(start + 1_000), launch(start + 5_950, "tu_c", CODER, false)], start + 5_950);
    sub_with(&env, start, "c", 2, &[(6_100, "c0")]);
    let hour = start + 6_150;
    registry(&env, "waiting", hour);
    let mut office = env.office(start + 7_000);
    env.main_live(&mut office, &[bash(start + 8_000, "m0")], start + 8_000);
    assert_eq!(since(&office), hour);
    assert_eq!(since(&env.office(start + 9_000)), hour, "opened again");
}

/// The same launch, with its agent next in line.
#[test]
fn the_launch_of_a_nested_agent_is_not_one_more_in_line() {
    let start = now_ms() - 5 * MIN;
    let env = two(start);
    sub_with(&env, start, "b", 1, &[(6_000, "b0")]);
    env.sub("a", CODER, 1, &[prompt(start + 1_000), launch(start + 7_000, "tu_c", CODER, false)], start + 7_000);
    sub_with(&env, start, "c", 2, &[(7_500, "c0")]);
    registry(&env, "waiting", start + 6_100);
    let mut office = env.office(start + 8_000);
    env.sub_live(&mut office, "b", &[result(start + 9_000, "b0", "x")], start + 9_000);
    env.main_live(&mut office, &[bash(start + 10_000, "m0")], start + 10_000);
    assert_eq!(since(&office), start + 7_500);
    assert_eq!(since(&env.office(start + 11_000)), start + 7_500, "opened again");
}

/// Calls that were cut have no result, and nobody waits for them: one of an agent and one of Main.
#[test]
fn a_call_that_was_cut_is_not_in_line() {
    for of_main in [false, true] {
        let start = now_ms() - 5 * MIN;
        let env = two(start);
        sub_with(&env, start, "a", 1, &[(6_000, "a0")]);
        sub_with(&env, start, "b", 1, &[(7_000, "b0")]);
        registry(&env, "waiting", start + 6_100);
        let mut office = env.office(start + 7_100);
        if of_main {
            env.main_live(&mut office, &[bash(start + 7_200, "m0")], start + 7_200);
            env.main_live(&mut office, &[cut(start + 7_500), prompt(start + 7_600)], start + 7_600);
        } else {
            sub_with(&env, start, "c", 1, &[(7_200, "c0")]);
            office.on_paths_changed(&[env.sub_path("c")], start + 7_200);
            env.sub_live(&mut office, "c", &[cut(start + 7_500)], start + 7_500);
        }
        env.sub_live(&mut office, "a", &[result(start + 9_000, "a0", "x")], start + 9_000);
        env.main_live(&mut office, &[bash(start + 10_000, "m1")], start + 10_000);
        assert_eq!(since(&office), start + 7_000, "of Main: {of_main}");
        assert_eq!(since(&env.office(start + 11_000)), start + 7_000, "opened again, of Main: {of_main}");
    }
}

/// The clock of the lines is a little ahead of the one of the read.
#[test]
fn the_next_in_line_is_never_after_the_read_of_its_call() {
    let start = now_ms() - 5 * MIN;
    let env = two(start);
    sub_with(&env, start, "a", 1, &[(6_000, "a0")]);
    sub_with(&env, start, "b", 1, &[]);
    registry(&env, "waiting", start + 6_100);
    let mut office = env.office(start + 6_200);
    env.sub_live(&mut office, "b", &[bash(start + 7_500, "b0")], start + 7_000);
    env.sub_live(&mut office, "a", &[result(start + 9_000, "a0", "x")], start + 9_000);
    assert_eq!(since(&office), start + 7_000);
}
