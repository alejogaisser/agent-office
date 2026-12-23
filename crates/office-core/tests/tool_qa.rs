//! Hostile and odd input for the tool/model split. Every transcript here is invented.
use office_core::codex::read_sessions;
use office_core::line::parse_ts;
use office_core::tool::{clean_model, clean_model_via, split_session_id, valid_session_id};
use office_core::Config;
use serde_json::{json, Value};
use std::fs;

const UUID: &str = "11111111-1111-4111-8111-111111111111";
const AT: &str = "2026-12-01T11:00:00Z";

fn codex(header: Value, lines: &[Value]) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let day = dir.path().join("2026/12/01");
    fs::create_dir_all(&day).unwrap();
    let mut meta = json!({"id": UUID, "source": "cli"});
    meta.as_object_mut().unwrap().extend(header.as_object().unwrap().clone());
    let mut all = vec![json!({"timestamp":AT,"type":"session_meta","payload":meta})];
    all.extend_from_slice(lines);
    fs::write(
        day.join(format!("rollout-2026-12-01T11-00-00-{UUID}.jsonl")),
        all.iter().map(|l| format!("{l}\n")).collect::<String>(),
    )
    .unwrap();
    let (snapshot, _) = read_sessions(dir.path(), parse_ts(AT) + 60_000, &Config::default()).unwrap();
    serde_json::to_value(snapshot).unwrap()["sessions"][0].clone()
}

fn turn(second: u8, model: Value) -> Value {
    json!({"timestamp":format!("2026-12-01T11:00:{second:02}Z"),"type":"turn_context","payload":{"model":model}})
}

#[test]
fn hostile_model_names_are_no_data() {
    for bad in [
        "a\0b", "a\tb", "a\rb", "a\x1bb", "a\x7fb", "gpt\u{202e}los", "gpt\u{2066}x", "\u{feff}gpt",
        "gpt\u{ff0d}5", "ｇｐｔ", "a\\b", r"\\servidor\x\y.gguf", r"\\?\C:\x", "//servidor/x",
        "http://127.0.0.1/x", "https://h/m", "file:///x", "~", "~/x", "a b", " gpt", "gpt ", "%2e%2e/x y",
        "<b>", "a\"b", "a'b", "a;b", "a$b", "a`b", "claude-opus-5-5[1m]",
    ] {
        assert_eq!(clean_model(bad), None, "{bad:?}");
        assert_eq!(clean_model_via(bad), None, "via {bad:?}");
    }
    for tool_id in ["ｃodex:x", "c\u{202e}:x", "codex:x\0", "codex:ñ", "codex:x\u{200b}", "CODEX:x", "codex :x"] {
        assert!(!valid_session_id(tool_id), "{tool_id:?}");
        assert_eq!(split_session_id(tool_id), None, "{tool_id:?}");
    }
}

#[test]
fn a_codex_model_follows_the_latest_turn() {
    let main = |lines: &[Value]| codex(json!({}), lines)["agents"][0]["model"].clone();
    let good = turn(1, json!("gpt-6.2-sol"));
    assert_eq!(main(&[good.clone(), turn(2, json!("gpt-6.1-sol"))]), "gpt-6.1-sol");
    assert_eq!(main(&[good.clone(), turn(2, json!("a b"))]), Value::Null);
    assert_eq!(main(&[good.clone(), turn(2, json!("a b")), turn(3, json!("qwen3:8b"))]), "qwen3:8b");
    assert_eq!(main(&[good.clone(), turn(2, json!(""))]), Value::Null);
    // A shape that is not a name is a malformed line: the last known model stays.
    for odd in [json!(7), json!({"a":1}), json!([1]), Value::Null] {
        assert_eq!(main(&[good.clone(), turn(2, odd.clone())]), "gpt-6.2-sol", "{odd}");
    }
    // An older invalid line does not erase a newer valid one.
    assert_eq!(main(&[turn(5, json!("gpt-6.2-sol")), turn(2, json!("a b"))]), "gpt-6.2-sol");
}

#[test]
fn an_odd_provider_never_hides_the_session() {
    for provider in [json!(true), json!([]), json!({}), json!(""), json!("a\u{202e}"), json!(r"C:\x")] {
        let view = codex(json!({"model_provider": provider}), &[turn(1, json!("gpt-6.2-sol"))]);
        assert_eq!(view["id"], format!("codex:{UUID}"));
        assert_eq!(view["agents"][0]["model"], "gpt-6.2-sol");
        assert!(view["agents"][0].get("modelVia").is_none(), "{view}");
    }
}
