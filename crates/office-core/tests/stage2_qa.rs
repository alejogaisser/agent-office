//! Adversarial cases of stage 2 (rounds, messages, relay, many people, launches on disk). Every text here is invented.
mod kit;
use kit::*;
use office_core::story::StoryKind;
use office_core::{Activity, Config, Dismissals, Office, WaitReason};
use serde_json::{json, Value};
use std::io::Write;

const THREE: &str = "falla en src/lector.rs:42 al llamar a leer_todo";
const SECRET: &str = "CENTINELA-zz91";

fn send(at: i64, id: &str, to: &str, message: &str) -> String {
    call(at, id, "SendMessage", json!({"to": to, "summary": "x", "message": message}))
}

fn messages(office: &Office) -> Vec<(String, String, Vec<String>)> {
    let story = office.story("s1").unwrap();
    let told = story.entries.into_iter().filter_map(|e| match e.kind {
        StoryKind::Messaged { from_agent_id, to_agent_id, after_agent_ids } => Some((from_agent_id, to_agent_id, after_agent_ids)),
        _ => None,
    });
    told.collect()
}

fn reports(office: &Office, id: &str) -> usize {
    let story = office.story("s1").unwrap();
    story.entries.iter().filter(|e| matches!(&e.kind, StoryKind::Handback { from_agent_id, .. } if from_agent_id == id)).count()
}

fn agents(now: i64, ids: &[&str]) -> Env {
    let env = Env::new();
    let start = now - HOUR;
    env.main(&[prompt(start)]);
    for id in ids {
        env.main(&[launch(start + 1, &format!("tu_{id}"), CODER, true)]);
        env.sub(id, CODER, 1, &[prompt(start + 2)], start + 2);
    }
    env
}

/// The result as real data brings it at times: no `toolUseResult`, only JSON in the text of the `tool_result`.
fn bare_result(at: i64, id: &str, content: Value) -> String {
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user",
        "content": [{"type": "tool_result", "tool_use_id": id, "content": content}]}})
    .to_string()
}

#[test]
fn a_failed_send_told_only_in_the_text_is_not_delivered() {
    let now = now_ms();
    let body = json!({"success": false, "message": "x"}).to_string();
    for content in [json!(body), json!([{"type": "text", "text": body}])] {
        let env = agents(now, &["a"]);
        let mut office = env.office(now);
        env.main_live(&mut office, &[send(now + 1, "tu_m", "a", "x"), bare_result(now + 2, "tu_m", content.clone())], now + 2);
        assert_eq!(messages(&office), [], "{content}");
    }
}

#[test]
fn a_woken_agent_told_only_in_the_text_is_the_recipient() {
    let now = now_ms();
    let body = json!({"success": true, "resumedAgentId": "a"}).to_string();
    let env = agents(now, &["a"]);
    let mut office = env.office(now);
    env.main_live(&mut office, &[send(now + 1, "tu_m", "Engineer", "x"), bare_result(now + 2, "tu_m", json!(body))], now + 2);
    assert_eq!(messages(&office).len(), 1);
}

/// Cut (interrupted) and left so long that its file is old when the app opens: the hours are not work.
#[test]
fn the_hours_after_a_cut_round_are_not_work() {
    let now = now_ms();
    let start = now - 4 * HOUR;
    let cut = json!({"type": "user", "timestamp": iso(start + 10 * MIN),
        "message": {"role": "user", "content": [{"type": "text", "text": "[Request interrupted by user]"}]}})
    .to_string();
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(start), step(start + MIN, "m1"), cut], start + 10 * MIN);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[prompt(now), step(now + MIN, "m2"), end(now + 5 * MIN, "m3")], now + 5 * MIN);
    let worked = role(&office, CODER).done_worked_ms / MIN;
    assert!(worked <= 20, "worked {worked} min");
}

#[test]
fn lines_cut_in_half_are_read_once_whole() {
    let now = now_ms();
    let env = agents(now, &["a"]);
    env.sub_live(&mut env.office(now), "a", &[end(now - 30 * MIN, "m1")], now - 30 * MIN);
    let mut office = env.office(now);
    let half = |path: std::path::PathBuf, office: &mut Office, line: String, at: i64| {
        let (a, b) = line.split_at(line.len() / 2);
        for part in [a.to_owned(), format!("{b}\n")] {
            let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
            file.write_all(part.as_bytes()).unwrap();
            drop(file);
            set_mtime(&path, at);
            office.on_paths_changed(&[path.clone()], at);
        }
    };
    half(env.main_path(), &mut office, send(now + 1, "tu_m", "a", "x"), now + 1);
    half(env.main_path(), &mut office, result(now + 2, "tu_m", "x"), now + 2);
    half(env.sub_path("a"), &mut office, prompt(now + 3), now + 3);
    half(env.sub_path("a"), &mut office, step(now + 4, "m2"), now + 4);
    assert_eq!(messages(&office).len(), 1);
    assert_eq!((agent(&office, "a").activity, agent(&office, "a").round_started_at), (Activity::Thinking, Some(now + 3)));
}

#[test]
fn two_messages_in_a_row_are_one_round_and_two_events() {
    let now = now_ms();
    let env = agents(now, &["a"]);
    env.sub_live(&mut env.office(now), "a", &[handback(now - 30 * MIN, "h1", "x")], now - 30 * MIN);
    let mut office = env.office(now);
    env.main_live(&mut office, &[send(now + 1, "t1", "a", "x"), result(now + 2, "t1", "x"), send(now + 3, "t2", "a", "x"), result(now + 4, "t2", "x")], now + 4);
    env.sub_live(&mut office, "a", &[prompt(now + 5), prompt(now + 6), step(now + 7, "m2"), handback(now + 8, "h2", "x")], now + 8);
    assert_eq!(messages(&office).len(), 2);
    assert_eq!(reports(&office, "a"), 2);
    assert_eq!(agent(&office, "a").activity, Activity::Done);
}

#[test]
fn a_message_to_one_at_work_is_not_a_new_round() {
    let now = now_ms();
    let env = agents(now, &["a"]);
    env.sub_live(&mut env.office(now), "a", &[step(now - MIN, "m1")], now - MIN);
    let mut office = env.office(now);
    env.main_live(&mut office, &[send(now + 1, "t1", "a", "x"), result(now + 2, "t1", "x")], now + 2);
    env.sub_live(&mut office, "a", &[prompt(now + 3), step(now + 4, "m2"), handback(now + 5, "h", "x")], now + 5);
    assert_eq!((messages(&office).len(), reports(&office, "a")), (1, 1));
    assert_eq!(agent(&office, "a").round_started_at, None);
}

/// The clock of the PC went back a minute between the end and the message.
#[test]
#[ignore = "límite conocido: con el reloj hacia atrás, el mensaje parece anterior al final (ADR 0042)"]
fn a_clock_set_back_does_not_hide_a_round() {
    let now = now_ms();
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(now - 10 * MIN), end(now - MIN, "m1")], now - MIN);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[prompt(now - 2 * MIN), step(now - 2 * MIN + 1000, "m2")], now);
    assert_eq!(agent(&office, "a").activity, Activity::Thinking);
}

/// Opened in the middle of a second round whose message is before the part that is read: the same reports as live.
#[test]
fn opened_in_the_middle_of_a_round_the_report_is_the_same() {
    let now = now_ms();
    let start = now - 20 * MIN;
    let env = Env::new();
    env.main(&[prompt(start), launch(start, "tu_a", CODER, false), result(start + 5 * MIN, "tu_a", "listo"), end(now - 3 * MIN, "m_main")]);
    let pad = vec![json!({"type": "attachment", "pad": "x".repeat(KIB)}).to_string(); 40];
    env.sub("a", CODER, 1, &[&[prompt(start), end(start + 5 * MIN, "m1"), prompt(now - 2 * MIN)][..], &pad, &[step(now - MIN, "m2")]].concat(), now - MIN);
    let run = |limit: u64| {
        let mut office = env.office_with(now, |cfg| cfg.max_initial_read_bytes = limit);
        let a = agent(&office, "a");
        println!("limit {limit}: {:?} round {:?} started {} min ago", a.activity, a.round_started_at.map(|t| (now - t) / MIN), (now - a.started_at) / MIN);
        let before = std::fs::read(env.sub_path("a")).unwrap();
        let delta = env.sub_live(&mut office, "a", &[handback(now + MIN, "h2", "listo")], now + MIN);
        std::fs::write(env.sub_path("a"), before).unwrap();
        set_mtime(&env.sub_path("a"), now - MIN);
        delta.reports.len()
    };
    let whole = run(1 << 20);
    let cut = run(16 * KIB as u64);
    assert_eq!((whole, cut), (1, 1), "reports of the second round: read whole, read in part");
}

#[test]
fn a_stopped_one_that_never_answers_a_message_stays_finished() {
    let now = now_ms();
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(now - 9 * MIN), call(now - 8 * MIN, "t", "Bash", json!({"command": "x"}))], now - 8 * MIN);
    std::fs::write(env.meta_path("a"), json!({"agentType": CODER, "toolUseId": "tu_a", "spawnDepth": 1, "stoppedByUser": true}).to_string()).unwrap();
    set_mtime(&env.meta_path("a"), now - 8 * MIN);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[prompt(now + 1000)], now + 1000);
    office.tick(now + 10 * MIN);
    assert_eq!(agent(&office, "a").activity, Activity::Done);
}

#[test]
fn an_answer_after_the_minute_still_brings_it_back() {
    let now = now_ms();
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(now - 3 * HOUR), end(now - 2 * HOUR, "m1")], now - 2 * HOUR);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[prompt(now + 1000)], now + 1000);
    assert_eq!(session(&office).wait, None);
    office.tick(now + 62_000);
    assert_eq!(session(&office).wait.map(|w| w.reason), Some(WaitReason::Finished));
    env.sub_live(&mut office, "a", &[step(now + 80_000, "m2")], now + 80_000);
    assert_eq!((session(&office).wait, agent(&office, "a").activity), (None, Activity::Thinking));
}

/// More than 200: one that was left out gets a message and works, then finishes.
#[test]
fn one_left_out_of_the_200_comes_back_when_it_works() {
    let now = now_ms();
    let env = Env::with_main(now);
    let old = now - 2 * HOUR;
    for n in 0..210 {
        let at = old + n * 1000;
        env.sub(&format!("g{n:03}"), CODER, 1, &[prompt(at - MIN), end(at, "m1")], at);
    }
    let mut office = env.office(now);
    let ids = |office: &Office| session(office).agents.into_iter().map(|a| a.id).collect::<Vec<_>>();
    assert_eq!((ids(&office).len(), session(&office).archived_done), (201, 10));
    let out: Vec<String> = (0..210).map(|n| format!("g{n:03}")).filter(|id| !ids(&office).contains(id)).collect();
    assert_eq!(out.first().map(String::as_str), Some("g000"), "{out:?}");
    env.sub_live(&mut office, "g000", &[prompt(now + 1), step(now + 2, "m2")], now + 2);
    assert_eq!(agent(&office, "g000").activity, Activity::Thinking);
    assert_eq!((ids(&office).len(), session(&office).archived_done), (201, 10));
    env.sub_live(&mut office, "g000", &[end(now + 3, "m3")], now + 3);
    assert!(ids(&office).contains(&"g000".to_string()), "the newest work stays");
}

/// ADR 0043: hostile and near-miss cases of the relay.
fn origins(report: &str, message: &str) -> Vec<String> {
    let now = now_ms();
    let env = agents(now, &["a", "b"]);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[handback(now + 1, "h", report)], now + 1);
    env.main_live(&mut office, &[send(now + 2, "m", "b", message), result(now + 3, "m", "x")], now + 3);
    messages(&office).pop().unwrap().2
}

#[test]
fn another_file_with_the_same_name_and_round_lines_is_no_evidence() {
    assert_eq!(origins("en ui/panel/index.ts, líneas 10 y línea 20", "mirá server/api/index.ts, línea 10 y línea 20"), Vec::<String>::new());
}

#[test]
fn clear_cases_of_relay() {
    assert_eq!(origins(THREE, "`leer_todo` (src\\lector.rs#L42) revienta"), ["a"]);
    assert_eq!(origins("abrir_todo, leer_todo y cerrarTodo", "Mirá **abrir_todo**, `leer_todo()` y cerrarTodo."), ["a"]);
    assert!(origins("El 1, el 2 y el 3 de 10 pasan", "El 1, el 2 y el 3 de 10").is_empty());
    assert!(origins("ver docs/plan.md", "ver docs/plan.md y docs/plan.md y docs/plan.md").is_empty());
}

#[test]
fn hostile_texts_do_not_crash() {
    for text in [":::::", "a:b", "ñ:ñ:12", "C:", "C:\\", "~", "////", "..:..:..", "L99999999999999999999", "línea ٣", "://://", "é.rs:é", "😀/😀/😀.rs:1", "-:-.-", "x\u{0}y"] {
        origins(text, text);
    }
    origins(&"a/".repeat(100_000), &"ñ:1 ".repeat(100_000));
}

/// Nothing of what a message says leaves the core, also in the odd places.
#[test]
fn a_text_in_the_recipient_or_the_answer_does_not_come_out() {
    let now = now_ms();
    let env = agents(now, &["a"]);
    let data = env.root.join("datos");
    std::fs::create_dir(&data).unwrap();
    let mut office = Office::new(Config { claude_dir: env.root.clone(), ..Config::default() }, Box::new(Alive));
    office.set_dismissals(Dismissals::load(&data.join("dismissed.json"), now, true));
    office.initial_scan(now);
    let text = format!("{SECRET} con espacios");
    let body = json!({"success": true, "message": text}).to_string();
    let mut out = String::new();
    for (n, lines) in [
        [send(now + 1, "t1", &text, &text), bare_result(now + 2, "t1", json!(body))],
        [send(now + 3, "t2", "a", &text), answered(now + 4, "t2", &text, false, json!({"success": true, "resumedAgentId": text}))],
        [send(now + 5, "t3", "nadie", &text), answered(now + 6, "t3", &text, true, json!(format!("Error: {text}")))],
    ]
    .into_iter()
    .enumerate()
    {
        out.push_str(&json!(env.main_live(&mut office, &lines, now + 2 * n as i64 + 2)).to_string());
    }
    out.push_str(&json!([office.snapshot(), office.story("s1"), office.timeline("s1", None)]).to_string());
    for file in std::fs::read_dir(&data).unwrap() {
        out.push_str(&std::fs::read_to_string(file.unwrap().path()).unwrap());
    }
    assert!(!out.contains(SECRET));
}

// ---- launches.json ----------------------------------------------------------------------------

fn nested_env(now: i64) -> Env {
    let env = Env::with_main(now);
    let at = now - 3 * MIN;
    env.sub("b", CODER, 1, &[prompt(at), launch(at + 1, "tu_c", TESTER, true)], at + 1);
    env.sub("c", TESTER, 2, &[prompt(at + 2)], at + 2);
    env
}

fn open_in(env: &Env, dir: &std::path::Path, now: i64) -> Office {
    let mut office = Office::new(Config { claude_dir: env.root.clone(), ..Config::default() }, Box::new(Alive));
    office.set_dismissals(Dismissals::load(&dir.join("dismissed.json"), now, true));
    office.initial_scan(now);
    office
}

#[test]
fn odd_files_and_folders_do_not_stop_the_app() {
    let now = now_ms();
    for text in ["", "null", "[]", "{\"v\":1}", "{\"v\":1,\"sessions\":[]}", "{\"v\":\"1\"}", &"[".repeat(100_000), "\u{feff}{}"] {
        let env = nested_env(now);
        std::fs::create_dir(env.root.join("datos")).unwrap();
        std::fs::write(env.root.join("datos/launches.json"), text).unwrap();
        let office = open_in(&env, &env.root.join("datos"), now);
        assert!(agent(&office, "c").parent_known);
        let saved: Value = serde_json::from_slice(&std::fs::read(env.root.join("datos/launches.json")).unwrap()).unwrap();
        assert_eq!(saved["sessions"]["s1"]["parents"]["c"], "b");
    }
    // the folder does not exist yet
    let env = nested_env(now);
    let dir = env.root.join("no/existe");
    open_in(&env, &dir, now);
    assert!(dir.join("launches.json").is_file());
    // the folder is in fact a file, and `launches.json` is a folder
    let env = nested_env(now);
    std::fs::write(env.root.join("archivo"), "x").unwrap();
    open_in(&env, &env.root.join("archivo"), now);
    std::fs::create_dir_all(env.root.join("datos/launches.json")).unwrap();
    open_in(&env, &env.root.join("datos"), now);
}

/// ADR 0045: a newer version is not overwritten, also when it grew past what is read.
#[test]
fn a_newer_and_big_file_is_not_overwritten() {
    let now = now_ms();
    let env = nested_env(now);
    std::fs::create_dir(env.root.join("datos")).unwrap();
    let text = json!({"v": 2, "pad": "x".repeat(1 << 20)}).to_string();
    std::fs::write(env.root.join("datos/launches.json"), &text).unwrap();
    open_in(&env, &env.root.join("datos"), now);
    assert_eq!(std::fs::metadata(env.root.join("datos/launches.json")).unwrap().len(), text.len() as u64);
}

#[test]
fn two_instances_leave_a_readable_file() {
    let now = now_ms();
    let env = nested_env(now);
    let dir = env.root.join("datos");
    let (mut one, mut two) = (open_in(&env, &dir, now), open_in(&env, &dir, now));
    let at = now + 1;
    env.sub("d", TESTER, 2, &[prompt(at)], at);
    env.sub_live(&mut one, "b", &[launch(at, "tu_d", TESTER, true)], at);
    one.on_paths_changed(&[env.meta_path("d"), env.sub_path("d")], at);
    one.tick(at + 1);
    two.on_paths_changed(&[env.sub_path("b"), env.sub_path("d")], at + 2);
    two.tick(at + 3);
    let saved: Value = serde_json::from_slice(&std::fs::read(dir.join("launches.json")).unwrap()).unwrap();
    assert_eq!(saved["sessions"]["s1"]["parents"], json!({"c": "b", "d": "b"}));
}

/// The same, seen live: it went quiet in the middle of a round (no end line), and hours later Main writes again.
#[test]
fn the_hours_after_a_quiet_round_are_not_work_live() {
    let now = now_ms();
    let cut = json!({"type": "user", "timestamp": iso(now + 2),
        "message": {"role": "user", "content": [{"type": "text", "text": "[Request interrupted by user]"}]}})
    .to_string();
    for last in [cut, step(now + 2, "m1"), call(now + 2, "t", "Bash", json!({"command": "x"}))] {
        let env = agents(now, &["a"]);
        env.sub_live(&mut env.office(now), "a", &[end(now - 30 * MIN, "m0")], now - 30 * MIN);
        let mut office = env.office(now);
        env.sub_live(&mut office, "a", &[prompt(now + 1), last], now + 2);
        // Main goes on working, so the session stays
        for h in 0..18 {
            let at = now + (h + 1) * 10 * MIN;
            env.main_live(&mut office, &[step(at, &format!("k{h}"))], at);
            office.tick(at);
        }
        let later = now + 3 * HOUR;
        env.main_live(&mut office, &[prompt(later)], later);
        env.sub_live(&mut office, "a", &[prompt(later), step(later + MIN, "m2"), end(later + 5 * MIN, "m3")], later + 5 * MIN);
        let worked = role(&office, CODER).done_worked_ms / MIN;
        let a = agent(&office, "a");
        println!("worked {worked} min, {:?}, round began +{:?} ms", a.activity, a.round_started_at.map(|t| t - now));
        assert!(worked <= 70, "worked {worked} min (round 1 began 1 h after its launch, round 2 took 5 min)");
    }
}
