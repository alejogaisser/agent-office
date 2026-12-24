//! The second link of the chain of docs/plan/etapa-3-ia-en-islas.md: what the reader of OpenCode gave
//! (`crates/office-core/tests/opencode_contract.rs`) goes through its thread and its host, and the deltas that come out
//! are `deltas.json`, which the scripts of the screen and its demo read. It is made again as that file says.
use super::packets_tests::{Bench, Read};
use office_core::place::Folder;
use office_core::readers::{Failure, Found};
use office_core::{Informs, SessionView};
use serde_json::{json, Map, Value};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../crates/office-core/tests/fixtures/opencode/");
/// Failing for this long, the app no longer knows what the sessions do.
const LOST_MS: i64 = 60_000;

fn fixture(name: &str) -> Value {
    let text = std::fs::read_to_string(format!("{FIXTURES}{name}")).expect("it has to be made first");
    serde_json::from_str(&text).unwrap()
}

/// What the reader left in a step. The folder is only for the name of its project, which the thread takes out again.
fn read(step: &Value) -> Read {
    if let Some(failure) = step.get("failure") {
        assert_eq!(failure, "Unknown");
        return Err(Failure::Unknown);
    }
    let sessions: Option<Vec<SessionView>> = serde_json::from_value(step["sessions"].clone()).unwrap();
    Ok(sessions.map(|sessions| {
        let folder = |one: &SessionView| Some((one.id.clone(), Folder::new(&format!("C:/{}", one.project))?));
        Found { folders: sessions.iter().filter_map(folder).collect(), sessions, ..Found::default() }
    }))
}

/// The deltas that the screen gets, each one with its hour.
fn deltas(mut bench: Bench, steps: impl Iterator<Item = (i64, Read)>) -> Value {
    let mut sent = Vec::new();
    let mut failing = None;
    for (at, read) in steps {
        if let Some(lost) = failing.map(|since| since + LOST_MS).filter(|lost| *lost < at) {
            sent.extend(bench.advance(lost).map(|delta| (lost, delta)));
        }
        failing = read.is_err().then(|| failing.unwrap_or(at));
        sent.push((at, bench.read(at, read)));
    }
    sent.into_iter().filter(|(_, delta)| !delta.is_empty()).map(|(at, delta)| json!({"at": at, "delta": delta})).collect()
}

fn steps(case: &Value) -> impl Iterator<Item = (i64, Read)> + '_ {
    case.as_array().unwrap().iter().map(|step| (step["at"].as_i64().unwrap(), read(step)))
}

/// A step as another tool would give it, which informs less.
fn as_another(step: &Value, informs: &[Informs]) -> Value {
    let at = step["at"].as_i64().unwrap();
    let mut found = read(step).unwrap().unwrap();
    for one in &mut found.sessions {
        one.id = one.id.replace("opencode:", "inventada:");
        one.tool.informs = informs.to_vec();
    }
    found.folders.clear();
    deltas(Bench::of(("inventada", "Inventada"), at), [(at, Ok(Some(found)))].into_iter())
}

#[test]
fn the_host_makes_the_deltas_of_the_chain() {
    let given = fixture("steps.json");
    let mut made = Map::new();
    for (name, case) in given.as_object().unwrap() {
        let first = case[0]["at"].as_i64().unwrap();
        made.insert(name.clone(), deltas(Bench::of(("opencode", "OpenCode"), first), steps(case)));
    }
    // what OpenCode cannot give. AC18: only tokens and model
    made.insert("tokensAndModel".into(), as_another(&given["alone"][0], &[Informs::Tokens, Informs::Model]));
    // AC7: it sends who serves the model, and does not say that it informs it
    let silent = [Informs::Status, Informs::Subagents, Informs::Tokens, Informs::Model];
    made.insert("serverNotInformed".into(), as_another(&given["servers"][2], &silent));
    let made = Value::Object(made);
    let text = serde_json::to_string_pretty(&made).unwrap();
    assert!(!text.contains("PRIV"));
    if std::env::var_os("AO_WRITE_FIXTURES").is_some() {
        std::fs::write(format!("{FIXTURES}deltas.json"), text + "\n").unwrap();
        return;
    }
    let kept = fixture("deltas.json");
    for (name, sent) in made.as_object().unwrap() {
        for (n, one) in sent.as_array().unwrap().iter().enumerate() {
            assert_eq!(*one, kept[name][n], "{name}, delta {n}");
        }
    }
    assert!(made == kept, "a case or a delta that is not made any more");
}
