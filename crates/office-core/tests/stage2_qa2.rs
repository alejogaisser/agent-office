//! Adversarial cases of the fixes of stage 2, cycle 1. Every text here is invented.
mod kit;
use kit::*;
use office_core::launch::Mark;
use office_core::notify::{Flush, Notifier};
use office_core::story::StoryKind;
use office_core::{Activity, Config, Dismissals, Office};
use serde_json::{json, Value};

const DONE: Activity = Activity::Done;

fn cut(at: i64) -> String {
    json!({"type": "user", "timestamp": iso(at),
        "message": {"role": "user", "content": [{"type": "text", "text": "[Request interrupted by user for tool use]"}]}})
    .to_string()
}

fn bash(at: i64, id: &str) -> String {
    call(at, id, "Bash", json!({"command": "x"}))
}

fn reports(office: &Office, id: &str) -> Vec<Option<i64>> {
    let story = office.story("s1").unwrap();
    story.entries.iter().filter_map(|e| match &e.kind {
        StoryKind::Handback { from_agent_id, worked_ms, .. } if from_agent_id == id => Some(worked_ms.map(|ms| ms / MIN)),
        _ => None,
    }).collect()
}

/// Feeds the lines of `a` one by one at their hours, with Main at work so that the session stays.
fn live(now: i64, lines: &[(i64, String)]) -> (Env, Office) {
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(now)], now);
    let mut office = env.office(now);
    let mut clock = now;
    for (n, (at, line)) in lines.iter().enumerate() {
        while clock + 10 * MIN < *at {
            clock += 10 * MIN;
            env.main_live(&mut office, &[step(clock, &format!("k{n}_{clock}"))], clock);
            office.tick(clock);
        }
        env.sub_live(&mut office, "a", std::slice::from_ref(line), *at);
    }
    (env, office)
}

/// One tool of 39 minutes with two messages in the middle of it: the agent was at work all the time.
#[test]
fn two_messages_during_a_long_tool_do_not_split_it() {
    let now = now_ms();
    let m = |n: i64| now + n * MIN;
    for first in [1, 6] {
        let (_env, office) = live(now, &[
            (m(1) - 30_000, bash(m(1) - 30_000, "t")),
            (m(first), prompt(m(first))),
            (m(20), prompt(m(20))),
            (m(40), result(m(40), "t", "x")),
            (m(41), step(m(41), "m2")),
            (m(42), handback(m(42), "h", "x")),
        ]);
        let got = (agent(&office, "a").round_started_at.map(|t| (t - now) / MIN), role(&office, CODER).done_worked_ms / MIN, reports(&office, "a"));
        assert_eq!(got, (None, 42, vec![Some(42)]), "first message at minute {first}");
    }
}

/// The user stops it after 40 minutes of one tool, and only the notice of the interruption is written.
#[test]
fn the_work_before_an_interruption_is_counted() {
    let now = now_ms();
    let (env, mut office) = live(now, &[(now + MIN, bash(now + MIN, "t")), (now + 41 * MIN, cut(now + 41 * MIN))]);
    std::fs::write(env.meta_path("a"), json!({"agentType": CODER, "toolUseId": "tu_a", "spawnDepth": 1, "stoppedByUser": true}).to_string()).unwrap();
    set_mtime(&env.meta_path("a"), now + 41 * MIN);
    office.on_paths_changed(&[env.meta_path("a")], now + 41 * MIN);
    assert_eq!(agent(&office, "a").activity, DONE);
    let worked = role(&office, CODER).done_worked_ms / MIN;
    assert!(worked >= 40, "worked {worked} min of 41");
}

/// Stopped in the middle of a tool, then written to, and no answer: live it is finished. The same when the app opens.
#[test]
fn a_stopped_one_with_an_unanswered_message_is_the_same_at_startup() {
    let now = now_ms();
    for wait in [2, 20] {
        let env = Env::with_main(now);
        let (start, stop) = (now - 30 * MIN, now - 29 * MIN);
        env.sub("a", CODER, 1, &[prompt(start), bash(stop, "t"), prompt(stop + wait * MIN)], stop + wait * MIN);
        std::fs::write(env.meta_path("a"), json!({"agentType": CODER, "toolUseId": "tu_a", "spawnDepth": 1, "stoppedByUser": true}).to_string()).unwrap();
        set_mtime(&env.meta_path("a"), stop);
        assert_eq!(agent(&env.office(now), "a").activity, DONE, "message {wait} min after the stop");
    }
}

#[test]
fn a_long_tool_with_one_message_opened_in_the_middle_is_one_round() {
    let now = now_ms();
    let start = now - 40 * MIN;
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(start), bash(start + MIN, "t"), prompt(start + 30 * MIN)], start + 30 * MIN);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[result(now + MIN, "t", "x"), handback(now + 2 * MIN, "h", "x")], now + 2 * MIN);
    assert_eq!((agent(&office, "a").round_started_at, reports(&office, "a")), (None, vec![Some(42)]));
}

// ---- the result of a message --------------------------------------------------------------------

fn send(at: i64, id: &str, to: &str, message: &str) -> String {
    call(at, id, "SendMessage", json!({"to": to, "summary": "x", "message": message}))
}

fn messages(office: &Office) -> Vec<(String, Vec<String>)> {
    let story = office.story("s1").unwrap();
    story.entries.into_iter().filter_map(|e| match e.kind {
        StoryKind::Messaged { to_agent_id, after_agent_ids, .. } => Some((to_agent_id, after_agent_ids)),
        _ => None,
    }).collect()
}

fn agents(now: i64) -> Env {
    let env = Env::new();
    let start = now - HOUR;
    env.main(&[prompt(start)]);
    for id in ["a", "b"] {
        env.main(&[launch(start + 1, &format!("tu_{id}"), CODER, true)]);
        env.sub(id, CODER, 1, &[prompt(start + 2)], start + 2);
    }
    env
}

fn block(id: &str, content: Value) -> Value {
    json!({"type": "tool_result", "tool_use_id": id, "content": content})
}

fn results(at: i64, blocks: Vec<Value>) -> String {
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": blocks}}).to_string()
}

#[test]
fn odd_texts_in_the_result_of_a_message() {
    let now = now_ms();
    let no = json!({"success": false}).to_string();
    let woke = json!({"success": true, "resumedAgentId": "b"}).to_string();
    let told = |lines: Vec<String>| {
        let env = agents(now);
        let mut office = env.office(now);
        env.main_live(&mut office, &lines, now + 9);
        messages(&office).into_iter().map(|m| m.0).collect::<Vec<_>>()
    };
    let one = |to: &str, content: Value| told(vec![send(now + 1, "m", to, "x"), results(now + 2, vec![block("m", content)])]);
    let none: [&str; 0] = [];
    for text in ["{\"success\":false", "{", "no es JSON", "", "[1]", "{}"] {
        assert_eq!(one("a", json!(text)), ["a"], "{text}");
        assert_eq!(one("Engineer", json!(text)), none, "{text}");
    }
    assert_eq!(one("a", json!([{"type": "text", "text": "aviso"}, {"type": "text", "text": no}])), none);
    // the result of another tool with that shape, before and beside the one of the message
    let other = told(vec![send(now + 1, "m", "Engineer", "x"), bash(now + 2, "o"), results(now + 3, vec![block("o", json!(woke))])]);
    assert_eq!(other, none);
    // two results in a line, each one its own
    let lines = vec![
        send(now + 1, "m1", "a", "x"),
        send(now + 2, "m2", "Engineer", "x"),
        results(now + 3, vec![block("m1", json!(no)), block("m2", json!(woke))]),
    ];
    assert_eq!(told(lines), ["b"]);
}

// ---- relay ----------------------------------------------------------------------------------

fn origins(report: &str, message: &str) -> Vec<String> {
    let now = now_ms();
    let env = agents(now);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[handback(now + 1, "h", report)], now + 1);
    env.main_live(&mut office, &[send(now + 2, "m", "b", message), result(now + 3, "m", "x")], now + 3);
    messages(&office).pop().unwrap().1
}

#[test]
fn another_folder_is_no_evidence() {
    for (a, b) in [
        ("ui/Lector.rs:10 y línea 20", "core/lector.rs:10, línea 20"),
        (r"C:\dev\uno\src\lector.rs, líneas 10 y línea 20", "/dev/dos/src/lector.rs:10 y línea 20"),
        ("/app/ui/index.ts:10, línea 20", "api/index.ts:10, línea 20"),
        ("index.ts:10 y línea 20", "index.ts:10 y línea 20"),
    ] {
        assert!(origins(a, b).is_empty(), "{a} | {b}");
    }
}

#[test]
fn the_same_file_written_in_another_way_is_evidence() {
    for (a, b) in [
        (r"C:\dev\app\src\Lector.rs:42, `leer_todo`", "src/lector.rs:42 en leer_todo"),
        (r"C:\dev\app\src\lector.rs:42, leer_todo", "C:/dev/app/src/lector.rs:42 leer_todo"),
        ("en la línea 42 de `src/lector.rs` (`leer_todo`)", "src/lector.rs:42 leer_todo"),
        ("[lector.rs:42](src/lector.rs#L42) leer_todo", "lector.rs línea 42, leer_todo"),
    ] {
        assert_eq!(origins(a, b), ["a"], "{a} | {b}");
    }
}

/// Git Bash writes `/c/dev/…` for `C:\dev\…`: both are in the reports of a PC with Windows.
#[test]
fn a_git_bash_path_is_the_same_file() {
    assert_eq!(origins("/c/dev/app/src/lector.rs:42, leer_todo", r"C:\dev\app\src\lector.rs:42 leer_todo"), ["a"]);
}

// ---- «Terminó» ------------------------------------------------------------------------------

fn notices(office: &mut Office, notifier: &mut Notifier, from: i64, until: i64) -> usize {
    let mut n = 0;
    for at in (from..until).step_by(500) {
        office.tick(at);
        notifier.observe(&office.current_waits(), at);
        n += usize::from(matches!(notifier.flush(&office.current_waits(), at, false), Flush::Toast(_)));
    }
    n
}

#[test]
fn unanswered_messages_give_one_notice_a_minute_after_the_last() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 5 * MIN), end(now - 4 * MIN, "m0")]);
    env.sub("a", CODER, 1, &[prompt(now - 3 * HOUR), end(now - 2 * HOUR, "m1")], now - 2 * HOUR);
    let mut office = env.office(now);
    let mut cfg = Config::default().notify;
    cfg.finished = true;
    let mut notifier = Notifier::new(cfg);
    notifier.seed(&office.current_waits());
    env.main_live(&mut office, &[prompt(now + 1_000)], now + 1_000);
    env.sub_live(&mut office, "a", &[prompt(now + 2_000)], now + 2_000);
    env.main_live(&mut office, &[end(now + 3_000, "m2")], now + 3_000);
    assert_eq!(notices(&mut office, &mut notifier, now + 3_000, now + 40_000), 0);
    env.sub_live(&mut office, "a", &[prompt(now + 40_000)], now + 40_000);
    assert_eq!(notices(&mut office, &mut notifier, now + 40_000, now + 99_000), 0);
    assert_eq!(notices(&mut office, &mut notifier, now + 99_000, now + 20 * MIN), 1);
}

// ---- launches.json ----------------------------------------------------------------------------

fn open_in(env: &Env, dir: &std::path::Path, now: i64) -> Office {
    let mut office = Office::new(Config { claude_dir: env.root.clone(), ..Config::default() }, Box::new(Alive));
    office.set_dismissals(Dismissals::load(&dir.join("dismissed.json"), now, true));
    office.initial_scan(now);
    office
}

fn orca(env: &Env, office: &mut Office, call_id: &str, n: u32, at: i64) {
    let mark = format!("{}-{n:032x}", at + 500);
    assert!(Mark::parse(&mark).is_some());
    let answer = json!({"ok": true, "result": {"prompt": {"messageId": mark}}}).to_string();
    env.main_live(office, &[call(at, call_id, "Bash", json!({"command": "orca agent launch"})), result(at + 1_000, call_id, &answer)], at + 1_000);
}

fn calls(dir: &std::path::Path) -> Vec<String> {
    let saved: Value = serde_json::from_slice(&std::fs::read(dir.join("launches.json")).unwrap()).unwrap();
    let mut calls: Vec<String> = saved["sessions"]["s1"]["orca"].as_array().unwrap().iter().map(|r| r[2].as_str().unwrap().into()).collect();
    calls.sort();
    calls
}

/// The coder's case of two instances, with one more save of the first one.
#[test]
fn two_instances_keep_the_launches_of_both_after_several_saves() {
    let now = now_ms();
    let (one_env, two_env) = (Env::with_main(now), Env::with_main(now));
    let dir = one_env.root.join("datos");
    let (mut one, mut two) = (open_in(&one_env, &dir, now), open_in(&two_env, &dir, now));
    orca(&one_env, &mut one, "toolu_1", 1, now + 5_000);
    orca(&two_env, &mut two, "toolu_2", 2, now + 6_000);
    orca(&one_env, &mut one, "toolu_3", 3, now + 7_000);
    orca(&one_env, &mut one, "toolu_4", 4, now + 9_000);
    assert_eq!(calls(&dir), ["toolu_1", "toolu_2", "toolu_3", "toolu_4"]);
}

#[test]
fn a_file_that_cannot_be_written_for_long_is_retried_and_leaves_nothing() {
    let now = now_ms();
    let env = Env::with_main(now);
    let dir = env.root.join("datos");
    let mut office = open_in(&env, &dir, now);
    // a newer version for a while: not touched, and the launch waits
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("launches.json"), "{\"v\":2}").unwrap();
    orca(&env, &mut office, "toolu_1", 1, now + 5_000);
    for n in 1..10 {
        office.tick(now + 5_000 + n * 61_000);
    }
    assert_eq!(std::fs::read_to_string(dir.join("launches.json")).unwrap(), "{\"v\":2}");
    std::fs::remove_file(dir.join("launches.json")).unwrap();
    office.tick(now + 20 * MIN);
    assert_eq!(calls(&dir), ["toolu_1"]);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
}

#[test]
fn a_drive_of_git_bash_is_only_that_drive() {
    for (a, b) in [("/d/dev/app/lector.rs:42, leer_todo", r"C:\dev\app\lector.rs:42"), ("/dev/app/lector.rs:42, leer_todo", r"C:\dev\app\lector.rs:42")] {
        assert!(origins(a, b).is_empty(), "{a} | {b}");
    }
}

/// Only the temporary files of `launches.json`, plain and more than a day old, are deleted.
#[test]
fn the_cleaning_deletes_nothing_else() {
    let now = now_ms();
    let env = Env::with_main(now);
    let dir = env.root.join("datos");
    std::fs::create_dir_all(dir.join("launches.7-7.tmp")).unwrap();
    std::fs::create_dir(dir.join("sub")).unwrap();
    let kept = [
        "launches.json", "launches.json.tmp", "launches.tmp", "launches.1-.tmp", "launches.a-1.tmp", "launches.1-2-3.tmp",
        "launches.1-2.tmp.bak", "dismissed.1-2.tmp", "xlaunches.1-2.tmp", "sub/launches.1-2.tmp",
    ];
    let two_days = now - 48 * HOUR;
    for name in kept.iter().chain(["launches.12-3.tmp", "launches.12-4.tmp"].iter()) {
        std::fs::write(dir.join(name), "{}").unwrap();
        set_mtime(&dir.join(name), two_days);
    }
    set_mtime(&dir.join("launches.12-4.tmp"), now - HOUR);
    open_in(&env, &dir, now);
    for name in kept.iter().chain(["launches.12-4.tmp", "launches.7-7.tmp"].iter()) {
        assert!(dir.join(name).exists(), "{name}");
    }
    assert!(!dir.join("launches.12-3.tmp").exists(), "the old one of a cut write");
}
