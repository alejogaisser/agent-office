//! Tool and model as two facts (docs/decisions/0039). Every transcript here is invented.
use office_core::codex::read_sessions;
use office_core::line::parse_ts;
use office_core::tool::{clean_model, clean_model_via, split_session_id, valid_session_id};
use office_core::{Config, Office, ProcessProbe};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

const UUID: &str = "11111111-1111-4111-8111-111111111111";
const AT: &str = "2026-12-01T11:00:00Z";

struct NoProcess;

impl ProcessProbe for NoProcess {
    fn is_alive(&self, _pid: u32, _start: Option<u64>) -> bool {
        false
    }
}

/// The JSON of the only session of a Claude folder whose Main answered with these models.
fn claude(models: &[&str]) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("projects/C--inventado");
    fs::create_dir_all(&project).unwrap();
    let mut lines = vec![
        json!({"type":"user","timestamp":AT,"cwd":r"C:\inventado","message":{"role":"user","content":"hola"}}),
    ];
    for (index, model) in models.iter().enumerate() {
        lines.push(json!({"type":"assistant","timestamp":AT,"message":{"id":format!("m{index}"),"model":model,
            "stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":1},"content":[]}}));
    }
    write(&project.join(format!("{UUID}.jsonl")), &lines);
    let cfg = Config {
        claude_dir: dir.path().to_path_buf(),
        use_session_registry: false,
        active_window_minutes: 60 * 24 * 365 * 100,
        ..Config::default()
    };
    let mut office = Office::new(cfg, Box::new(NoProcess));
    only(serde_json::to_value(office.initial_scan(parse_ts(AT) + 1_000)).unwrap())
}

/// The same for a Codex rollout, with the header fields and the models of its turns.
fn codex(header: Value, models: &[Value]) -> Value {
    let turns: Vec<_> = models
        .iter()
        .map(|model| json!({"timestamp":AT,"type":"turn_context","payload":{"model":model}}))
        .collect();
    codex_lines(header, &turns)
}

fn codex_lines(header: Value, events: &[Value]) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let day = dir.path().join("2026/12/01");
    fs::create_dir_all(&day).unwrap();
    let mut meta = json!({"id": UUID, "source": "cli"});
    meta.as_object_mut().unwrap().extend(header.as_object().unwrap().clone());
    let mut lines = vec![json!({"timestamp":AT,"type":"session_meta","payload":meta})];
    lines.extend_from_slice(events);
    write(&day.join(format!("rollout-2026-12-01T11-00-00-{UUID}.jsonl")), &lines);
    let now = parse_ts(AT) + 1_000;
    let (snapshot, stats) = read_sessions(dir.path(), now, &Config::default()).unwrap();
    assert!(!format!("{stats:?}").contains("PRIV-"));
    only(serde_json::to_value(snapshot).unwrap())
}

fn write(path: &Path, lines: &[Value]) {
    fs::write(path, lines.iter().map(|line| format!("{line}\n")).collect::<String>()).unwrap();
}

fn only(snapshot: Value) -> Value {
    let sessions = snapshot["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    sessions[0].clone()
}

#[test]
fn every_session_says_its_tool_and_what_it_informs() {
    let view = claude(&["claude-opus-5-5"]);
    assert_eq!(view["id"], UUID);
    assert_eq!(
        view["tool"],
        json!({"id":"claude","label":"Claude","informs":["status","subagents","tokens","model","contextLimit",
            "steps","waits","story","skills","agentDefs","answers"]})
    );
    assert!(view.get("provider").is_none(), "Claude keeps omitting the old field");

    let view = codex(json!({}), &[]);
    assert_eq!(view["id"], format!("codex:{UUID}"));
    assert_eq!(
        view["tool"],
        json!({"id":"codex","label":"Codex","informs":["status","subagents","tokens","model"]})
    );
    assert_eq!(view["provider"], "codex");
}

#[test]
fn one_rule_cleans_the_model_of_every_tool() {
    let long = "a".repeat(200);
    let cases = [
        ("claude-opus-5-5-20261201", true),
        ("gpt-6.2-sol", true),
        ("deepseek-chat", true),
        ("qwen3:8b", true),
        ("qwen/qwen3-coder", true),
        ("<synthetic>", false),
        (r"C:\m\x.gguf", false),
        ("/m/x.gguf", false),
        ("un modelo inventado", false),
        (long.as_str(), false),
    ];
    for (raw, ok) in cases {
        let want = if ok { json!(raw) } else { Value::Null };
        assert_eq!(json!(clean_model(raw)), want, "{raw}");
        assert_eq!(claude(&[raw])["agents"][0]["model"], want, "claude {raw}");
        assert_eq!(codex(json!({}), &[json!(raw)])["agents"][0]["model"], want, "codex {raw}");
    }
}

#[test]
fn the_edges_of_the_model_rule() {
    let limit = "a".repeat(64);
    for ok in [limit.as_str(), "a", "org/modelo:free", "claude-x@20260101", "a+b_c", "qwen3:8b",
        "qwen/qwen3-coder", "deepseek/deepseek-chat", "x.gguf", "Users/nombre"] {
        assert_eq!(clean_model(ok).as_deref(), Some(ok));
    }
    let over = "a".repeat(65);
    for bad in [
        "", "/", "/x", "x/", "a/b/c", "C:/x.gguf", "c:m/x.gguf", "./x.gguf", "../x.gguf", "~/x.gguf",
        "C:x.gguf", "c:x", "x/.", "x/..", "..", ".", "http:/x", "file:/x", "carpeta/x.gguf", "carpeta/X.GGUF",
        "carpeta/x.safetensors",
        "modelo\n", "ñandú", "a\u{200b}b", "claude-opus-5-5[1m]", over.as_str(),
    ] {
        assert_eq!(clean_model(bad), None, "{bad:?}");
    }
    let limit = "a".repeat(32);
    for ok in ["ollama", "openai", "mi_proveedor-2.x", limit.as_str()] {
        assert_eq!(clean_model_via(ok).as_deref(), Some(ok));
    }
    let over = "a".repeat(33);
    for bad in [
        "", ".", "a/b", "a:b", "a@b", "a+b", "con espacios", "http://127.0.0.1", "127.0.0.1", "10.1", "::1",
        "localhost:11434", over.as_str(),
    ] {
        assert_eq!(clean_model_via(bad), None, "{bad:?}");
    }
}

#[test]
fn a_model_that_cannot_be_shown_does_not_leave_the_previous_one() {
    let path = r"C:\PRIV-U\x.gguf";
    let view = claude(&["claude-opus-5-5", path]);
    assert_eq!(view["agents"][0]["model"], Value::Null);
    assert!(!view.to_string().contains("PRIV-"));
    let view = codex(json!({}), &[json!("gpt-6.2-sol"), json!(path)]);
    assert_eq!(view["agents"][0]["model"], Value::Null);
    assert!(!view.to_string().contains("PRIV-"));

    // The same in the usage record of an answer, which may also name no model.
    let usage = |model: Value| {
        json!({"timestamp":AT,"type":"token_usage_record","payload":{"thread_id":UUID,"model":model,
            "thread_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":1},
            "usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":1}}})
    };
    let model = |lines: &[Value]| codex_lines(json!({}), lines)["agents"][0]["model"].clone();
    assert_eq!(model(&[usage(json!("gpt-6.2-sol"))]), "gpt-6.2-sol");
    assert_eq!(model(&[usage(json!("gpt-6.2-sol")), usage(json!(path))]), Value::Null);
    assert_eq!(model(&[usage(json!("gpt-6.2-sol")), usage(Value::Null)]), "gpt-6.2-sol");

    // No answer of the model, or no name, is not a change of model.
    assert_eq!(claude(&["qwen3:8b", "<synthetic>"])["agents"][0]["model"], "qwen3:8b");
    assert_eq!(codex(json!({}), &[json!("gpt-6.2-sol"), Value::Null])["agents"][0]["model"], "gpt-6.2-sol");
}

#[test]
fn the_window_of_the_context_still_reads_the_name_of_the_transcript() {
    let view = claude(&["claude-opus-4-1[1m]"]);
    assert_eq!(view["agents"][0]["model"], Value::Null);
    assert_eq!(view["context"]["limitTokens"], 1_000_000);
    assert_ne!(claude(&["claude-opus-4-1"])["context"]["limitTokens"], 1_000_000);
}

#[test]
fn codex_says_who_serves_the_model_only_when_the_header_does() {
    let via = |header: Value| codex(header, &[json!("qwen3:8b")])["agents"][0].get("modelVia").cloned();
    assert_eq!(via(json!({"model_provider":"ollama"})), Some(json!("ollama")));
    for header in [
        json!({}),
        json!({"model_provider":null}),
        json!({"model_provider":7}),
        json!({"model_provider":"https://PRIV-SRV/v1"}),
        json!({"model_provider":"x".repeat(200)}),
    ] {
        assert_eq!(via(header.clone()), None, "{header}");
    }
    // An odd shape in one field does not lose the other.
    let view = codex(json!({"model_provider":"openai","cwd":[1]}), &[]);
    assert_eq!((&view["agents"][0]["modelVia"], &view["project"]), (&json!("openai"), &json!("Codex")));
}

#[test]
fn session_ids_have_one_shape() {
    assert_eq!(split_session_id("otra-ia2:Ses_01-x"), Some(("otra-ia2", "Ses_01-x")));
    let longest = format!("{}:{}", "a".repeat(32), "b".repeat(96));
    assert!(valid_session_id(UUID) && valid_session_id(&longest));
    for id in [
        "", ":", "codex:", ":x", "../x", "a b:1", "a:b:c", "A:x", "a_b:x", "codex:a b", "codex:../x", "codex:x\n",
        "claude:x",
    ] {
        assert!(!valid_session_id(id), "{id:?}");
        assert_eq!(split_session_id(id), None, "{id:?}");
    }
    for id in [format!("{}:x", "a".repeat(33)), format!("a:{}", "b".repeat(97)), "c".repeat(300)] {
        assert!(!valid_session_id(&id), "{id}");
    }
    // Claude ids go without a prefix.
    assert_eq!(split_session_id(UUID), None);
}
