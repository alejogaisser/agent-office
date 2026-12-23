//! ADR 0042 and 0043: who writes to whom, and whose report a message carries. Every text here is invented.
mod kit;
use kit::*;
use office_core::story::StoryKind;
use office_core::Office;
use serde_json::{json, Value};

/// Three data that only the report of whoever is asked has.
const THREE: &str = "falla en src/lector.rs:42 al llamar a leer_todo";
/// In no other text: it must not come out anywhere.
const SECRET: &str = "FRASE-CENTINELA palabra_secreta_9";

fn send(at: i64, id: &str, to: &str, message: &str) -> String {
    call(at, id, "SendMessage", json!({"to": to, "summary": SECRET, "message": message}))
}

/// The messages of the story: from, to, and whose reports they carry.
fn messages(office: &Office) -> Vec<(String, String, Vec<String>)> {
    let story = office.story("s1").unwrap();
    let told = story.entries.into_iter().filter_map(|e| match e.kind {
        StoryKind::Messaged { from_agent_id, to_agent_id, after_agent_ids } => Some((from_agent_id, to_agent_id, after_agent_ids)),
        _ => None,
    });
    told.collect()
}

/// Main launched `a`, `b` and `c` in the background an hour ago, and it is still in that turn.
fn three_agents(now: i64) -> Env {
    let env = Env::new();
    let start = now - HOUR;
    env.main(&[prompt(start)]);
    for id in ["a", "b", "c"] {
        env.main(&[launch(start + 1, &format!("tu_{id}"), CODER, true)]);
        env.sub(id, CODER, 1, &[prompt(start + 2)], start + 2);
    }
    env
}

/// AC9: one event for each message that arrived, and only to an agent that is proven.
#[test]
fn a_message_that_arrived_to_a_known_agent_is_told() {
    let now = now_ms();
    let none = Value::Null;
    let cases = [
        ("a", false, none.clone(), Some("a")),
        ("Engineer", false, json!({"resumedAgentId": "b"}), Some("b")),
        ("Engineer", false, json!({"revivedAgentId": "c"}), Some("c")),
        ("a", false, json!({"success": true, "resumedAgentId": "b"}), Some("a")),
        ("Engineer", false, none.clone(), None),
        ("Engineer", false, json!({"resumedAgentId": "otro"}), None),
        ("a", true, none.clone(), None),
        ("a", false, json!({"success": false}), None),
        ("main", false, none.clone(), None),
        ("", false, none, None),
    ];
    for (to, error, more, seen) in cases {
        let env = three_agents(now);
        let mut office = env.office(now);
        let case = format!("{to} {error} {more}");
        let delta = env.main_live(&mut office, &[send(now + 1, "tu_m", to, "x")], now + 1);
        assert!(delta.story.is_empty(), "nobody knows yet if it arrived: {case}");
        let delta = env.main_live(&mut office, &[answered(now + 2, "tu_m", "x", error, more)], now + 2);
        let expected: Vec<_> = seen.map(|to| ("main".to_string(), to.to_string(), vec![])).into_iter().collect();
        assert_eq!(messages(&office), expected, "{case}");
        assert_eq!(delta.story.len(), expected.len(), "{case}");
        assert!(delta.story.iter().all(|e| e.at_ms == now + 2), "{case}");
    }
}

#[test]
fn an_agent_writes_to_main() {
    let now = now_ms();
    let env = three_agents(now);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[send(now + 1, "tu_m", "main", "x"), result(now + 2, "tu_m", "x")], now + 2);
    assert_eq!(messages(&office), [("a".to_string(), "main".to_string(), vec![])]);
}

/// AC10: what was already there is history.
#[test]
fn old_messages_are_history_and_not_news() {
    let now = now_ms();
    let env = three_agents(now);
    env.main(&[send(now - 9 * MIN, "tu_1", "a", "x"), result(now - 9 * MIN, "tu_1", "x")]);
    let mut office = env.office(now);
    assert_eq!(messages(&office).len(), 1);
    let delta = env.main_live(&mut office, &[send(now + 1, "tu_2", "a", "x"), result(now + 2, "tu_2", "x")], now + 2);
    assert_eq!(delta.story.len(), 1, "only the new one");
    assert_eq!(messages(&office).len(), 2);
    assert!(office.tick(now + 3).map_or(true, |delta| delta.story.is_empty()), "once");
}

/// What happens before Main writes to `b`, in order: a report of an agent, a request of the user, a notice, or an
/// earlier message to `b`.
enum Step<'a> {
    Report(&'a str, &'a str),
    User,
    Notice,
    Message(&'a str),
}
use Step::*;

/// Whose reports the last message carries, live and at startup.
fn origins(steps: &[Step], message: &str) -> Vec<String> {
    let now = now_ms();
    let (env, history) = (three_agents(now), three_agents(now));
    let mut office = env.office(now);
    let mut at = now;
    let mut say = |agent: &str, lines: &[String], at: i64| {
        if agent == "main" {
            env.main_live(&mut office, lines, at);
            history.main(lines);
        } else {
            env.sub_live(&mut office, agent, lines, at);
            append(&history.sub_path(agent), lines);
        }
    };
    for (n, step) in steps.iter().chain([&Message(message)]).enumerate() {
        at += 1_000;
        let id = format!("tu_s{n}");
        match step {
            // each report is of another round
            Report(by, text) => say(by, &[prompt(at - 500), handback(at, &id, text)], at),
            User => say("main", &[prompt(at)], at),
            Notice => {
                let notice = json!({"type": "user", "timestamp": iso(at),
                    "message": {"role": "user", "content": "<task-notification>x</task-notification>"}});
                say("main", &[notice.to_string()], at);
            }
            Message(text) => say("main", &[send(at, &id, "b", text), result(at + 1, &id, "x")], at + 1),
        }
    }
    let live = messages(&office).pop().unwrap();
    assert_eq!((live.0.as_str(), live.1.as_str()), ("main", "b"));
    assert_eq!(messages(&history.office(at + 10)).pop().unwrap(), live, "the same at startup");
    live.2
}

/// AC11: the rule of ADR 0043.
#[test]
fn a_message_carries_a_report_only_with_evidence() {
    let none: [&str; 0] = [];
    let asked = "Arreglá `leer_todo` en lector.rs, línea 42.";
    assert_eq!(origins(&[Report("a", THREE)], asked), ["a"], "three data");
    assert_eq!(origins(&[Report("a", THREE)], "Arreglá `leer_todo` en lector.rs."), none, "two data");
    assert_eq!(origins(&[Report("a", THREE)], "Arreglá lo que falla"), none, "only the hour");
    assert_eq!(origins(&[Report("a", THREE), User], asked), none, "of the turn before");
    assert_eq!(origins(&[Report("a", THREE), Notice], asked), ["a"], "the notice of the report is the same turn");
    assert_eq!(origins(&[Report("a", THREE), Message("x")], asked), none, "before the last message to it");
    assert_eq!(origins(&[Message("x"), Report("a", THREE)], asked), ["a"]);
    assert_eq!(origins(&[Report("b", THREE), Report("a", THREE)], asked), none, "it already knew");
    assert_eq!(origins(&[Report("b", "leer_todo"), Report("a", THREE)], asked), none, "one of them it already knew");
    assert_eq!(origins(&[Report("b", THREE)], asked), none, "its own report");
    let more = "src/lector.rs:42, leer_todo y abrir_todo";
    assert_eq!(origins(&[Report("a", THREE), Report("c", more)], &format!("{asked} Y abrir_todo.")), ["c", "a"], "of two");
    assert_eq!(origins(&[Report("a", "leer_todo"), Report("c", "lector.rs:42")], asked), none, "not among several");
}

/// AC11: the report that Main waited for comes in the result of the launch.
#[test]
fn the_report_of_a_launch_in_the_foreground_counts() {
    let now = now_ms();
    let env = three_agents(now);
    env.main(&[launch(now - 9 * MIN, "tu_d", TESTER, false), result(now - 5 * MIN, "tu_d", THREE)]);
    env.sub("d", TESTER, 1, &[prompt(now - 9 * MIN), end(now - 5 * MIN, "m_d")], now - 5 * MIN);
    // one that another agent launched gave its report to that agent, not to Main
    append(&env.sub_path("a"), &[launch(now - 9 * MIN, "tu_e", TESTER, false), result(now - 5 * MIN, "tu_e", THREE)]);
    env.sub("e", TESTER, 2, &[prompt(now - 9 * MIN), end(now - 5 * MIN, "m_e")], now - 5 * MIN);
    env.main(&[send(now - MIN, "tu_m", "b", THREE), result(now - MIN, "tu_m", "x")]);
    assert_eq!(messages(&env.office(now)), [("main".to_string(), "b".to_string(), vec!["d".to_string()])]);
}

/// AC12: nothing of a text comes out through what is new, and the rest says the same as before.
#[test]
fn no_text_of_a_message_or_a_report_comes_out() {
    let now = now_ms();
    let env = three_agents(now);
    let mut office = env.office(now);
    let first_line = "Reporte sin nada que cuidar";
    let report = format!("{first_line}\n{SECRET} {THREE}");
    let mut out = String::new();
    let mut note = |value: Value| out.push_str(&value.to_string());
    note(json!(env.sub_live(&mut office, "a", &[handback(now + 1, "h", &report)], now + 1)));
    let lines = [send(now + 2, "tu_m", "b", &format!("{SECRET} {THREE}")), answered(now + 3, "tu_m", SECRET, false, json!({"resumedAgentId": SECRET}))];
    note(json!(env.main_live(&mut office, &lines, now + 3)));
    note(json!(env.sub_live(&mut office, "b", &[prompt(now + 4), step(now + 5, "m")], now + 5)));
    assert_eq!(messages(&office), [("main".to_string(), "b".to_string(), vec!["a".to_string()])]);
    for office in [&office, &env.office(now + 10)] {
        note(json!(office.snapshot()));
        note(json!(office.story("s1")));
        note(json!(office.timeline("s1", None)));
    }
    for text in [SECRET, "CENTINELA", "palabra_secreta_9", "leer_todo", "lector.rs"] {
        assert!(!out.contains(text), "{text}");
    }
    assert!(out.contains(first_line), "«Qué pasó» shows the first line of a report, as before");
}
