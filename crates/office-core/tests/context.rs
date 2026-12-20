//! N3 core: context of Main against the default auto-compact point. Synthetic transcripts in temp dirs only.
#![allow(dead_code)]
use office_core::context::{compact_limit, context_view, model_window, ContextLevel};
use office_core::{Config, Office, ProcessProbe, SessionView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

struct NoProbe;
impl ProcessProbe for NoProbe {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

const CWD: &str = "C:\\sim\\proy";

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":"hola"}}).to_string()
}

/// An assistant message with usage; `model` None leaves the key out.
fn msg(ts: i64, id: &str, model: Option<&str>, input: u64, cc: u64, cr: u64, out: u64) -> String {
    let mut m = json!({"id":id,"stop_reason":"tool_use",
        "usage":{"input_tokens":input,"cache_creation_input_tokens":cc,"cache_read_input_tokens":cr,"output_tokens":out},
        "content":[{"type":"text","text":"x"}]});
    if let Some(model) = model {
        m["model"] = json!(model);
    }
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":m}).to_string()
}

fn msg_no_usage(ts: i64, id: &str, model: &str) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":{"id":id,"model":model,"stop_reason":"tool_use",
        "content":[{"type":"text","text":"x"}]}})
    .to_string()
}

fn compact(ts: i64) -> String {
    json!({"type":"system","subtype":"compact_boundary","timestamp":iso(ts),"cwd":CWD}).to_string()
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--q/s1.jsonl");
        Env { _tmp: tmp, root, main }
    }
    fn office(&self) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        let mut o = Office::new(cfg, Box::new(NoProbe));
        o.initial_scan(now_ms());
        o
    }
    /// Appends lines to Main and reads them.
    fn feed(&self, o: &mut Office, lines: &[String]) {
        append(&self.main, lines);
        o.on_paths_changed(&[self.main.clone()], now_ms());
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

/// A Main whose last message uses `used` prompt tokens on `model`.
fn ctx_of(model: &str, input: u64, cc: u64, cr: u64) -> Option<office_core::ContextView> {
    let env = Env::new();
    let t = now_ms();
    append(&env.main, &[prompt(t - 5000), msg(t - 1000, "m1", Some(model), input, cc, cr, 500)]);
    let o = env.office();
    session(&o).context
}

#[test]
fn compact_limits() {
    for m in ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"] {
        assert_eq!(compact_limit(m, 100_000), Some(400_000), "{m}");
    }
    assert_eq!(compact_limit("claude-opus-5-5", 450_000), Some(1_000_000));
    assert_eq!(compact_limit("claude-opus-4-6[1m]", 100_000), Some(1_000_000));
    assert_eq!(compact_limit("claude-sonnet-4-5", 100_000), Some(200_000));
    assert_eq!(compact_limit("claude-sonnet-4-5", 250_000), Some(1_000_000));
    assert_eq!(compact_limit("sim-model", 100_000), None);
}

#[test]
fn window_table() {
    for m in [
        "claude-opus-5-5",
        "claude-opus-5",
        "claude-opus-4-7",
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "claude-fable-5-2",
        "us.anthropic.claude-opus-4-8",
        "claude-opus-4-6[1m]",
    ] {
        assert_eq!(model_window(m), Some(1_000_000), "{m}");
    }
    for m in [
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "claude-sonnet-4-5-20250929",
        "claude-sonnet-4-5@20250929",
        "claude-haiku-4-5",
        "claude-3-5-sonnet-20241022",
    ] {
        assert_eq!(model_window(m), Some(200_000), "{m}");
    }
    for m in ["<synthetic>", "sim-model", "", "claude-"] {
        assert_eq!(model_window(m), None, "{m:?}");
    }
}

#[test]
fn levels() {
    let cases: [(&str, u64, u32, ContextLevel); 10] = [
        ("claude-opus-5-5", 279_999, 69, ContextLevel::Ok),
        ("claude-opus-5-5", 280_000, 70, ContextLevel::Warn),
        ("claude-opus-5-5", 359_999, 89, ContextLevel::Warn),
        ("claude-opus-5-5", 360_000, 90, ContextLevel::High),
        ("claude-opus-5-5", 367_000, 91, ContextLevel::High),
        ("claude-opus-5-5", 400_000, 100, ContextLevel::High),
        ("claude-opus-5-5", 450_000, 45, ContextLevel::Ok),
        ("claude-sonnet-4-5", 139_999, 69, ContextLevel::Ok),
        ("claude-sonnet-4-5", 140_000, 70, ContextLevel::Warn),
        ("claude-sonnet-4-5", 180_000, 90, ContextLevel::High),
    ];
    for (m, used, pct, lvl) in cases {
        let v = context_view(used, Some(m)).unwrap();
        assert_eq!((v.percent, v.level), (Some(pct), Some(lvl)), "{m} {used}");
        assert_eq!(v.used_tokens, used);
    }
    assert_eq!(context_view(450_000, Some("claude-opus-5-5")).unwrap().limit_tokens, Some(1_000_000));
    assert_eq!(context_view(0, Some("claude-opus-5-5")), None);
}

#[test]
fn exact_last_message() {
    let env = Env::new();
    let t = now_ms();
    append(
        &env.main,
        &[
            prompt(t - 9000),
            msg(t - 8000, "m0", Some("claude-sonnet-4-5"), 9, 90_000, 9_000, 7_000),
            msg(t - 3000, "m1", Some("claude-sonnet-4-5"), 2, 3000, 120_000, 500),
            msg(t - 2900, "m1", Some("claude-sonnet-4-5"), 2, 3000, 120_000, 500),
        ],
    );
    let v = session(&env.office()).context.unwrap();
    assert_eq!((v.used_tokens, v.limit_tokens, v.percent, v.level), (123_002, Some(200_000), Some(61), Some(ContextLevel::Ok)));
    let v = ctx_of("claude-opus-5-5", 2, 5000, 240_000).unwrap();
    assert_eq!((v.used_tokens, v.limit_tokens, v.percent, v.level), (245_002, Some(400_000), Some(61), Some(ContextLevel::Ok)));
}

#[test]
fn synthetic_and_missing_usage_keep_value() {
    let env = Env::new();
    let t = now_ms();
    append(&env.main, &[prompt(t - 9000), msg(t - 8000, "m1", Some("claude-opus-5-5"), 2, 5000, 240_000, 500)]);
    let mut o = env.office();
    let before = session(&o);
    env.feed(&mut o, &[msg(t - 5000, "m2", Some("<synthetic>"), 0, 0, 0, 0), msg_no_usage(t - 4000, "m3", "claude-opus-5-5")]);
    let after = session(&o);
    assert_eq!(after.context, before.context);
    let model = |s: &SessionView| s.agents.iter().find(|a| a.id == "main").and_then(|a| a.model.clone());
    assert_eq!(model(&after), Some("claude-opus-5-5".to_string()));
    assert_eq!(after.context.unwrap().used_tokens, 245_002);
}

#[test]
fn compact_resets_then_new_value() {
    let env = Env::new();
    let t = now_ms();
    append(&env.main, &[prompt(t - 9000), msg(t - 8000, "m1", Some("claude-sonnet-4-5"), 1, 1000, 180_000, 500)]);
    let mut o = env.office();
    assert_eq!(session(&o).context.unwrap().percent, Some(90));
    env.feed(&mut o, &[compact(t - 5000)]);
    assert_eq!(session(&o).context, None);
    env.feed(&mut o, &[msg(t - 3000, "m2", Some("claude-sonnet-4-5"), 5, 18_000, 0, 300)]);
    let v = session(&o).context.unwrap();
    assert_eq!((v.used_tokens, v.percent), (18_005, Some(9)));
}

#[test]
fn unknown_model() {
    for m in ["sim-model", "", "my-gateway-alias"] {
        let v = ctx_of(m, 1, 0, 49_999).unwrap();
        assert_eq!((v.used_tokens, v.limit_tokens, v.percent, v.level), (50_000, None, None, None), "{m:?}");
    }
}

#[test]
fn infer_1m() {
    let v = ctx_of("claude-opus-4-6", 0, 0, 250_000).unwrap();
    assert_eq!((v.limit_tokens, v.percent, v.level), (Some(1_000_000), Some(25), Some(ContextLevel::Ok)));
}

#[test]
fn subagent_does_not_move_main() {
    let env = Env::new();
    let t = now_ms();
    append(&env.main, &[prompt(t - 9000), msg(t - 8000, "m1", Some("claude-opus-5-5"), 2, 5000, 240_000, 500)]);
    let mut o = env.office();
    let sub = env.root.join("projects/C--q/s1/subagents/agent-a1.jsonl");
    std::fs::create_dir_all(sub.parent().unwrap()).unwrap();
    std::fs::write(sub.with_file_name("agent-a1.meta.json"), json!({"agentType":"software-engineer","toolUseId":"tu1","spawnDepth":1}).to_string()).unwrap();
    append(&sub, &[prompt(t - 5000), msg(t - 4000, "s1m", Some("claude-opus-5-5"), 1, 0, 399_000, 10)]);
    o.on_paths_changed(&[sub], now_ms());
    assert_eq!(session(&o).context.unwrap().used_tokens, 245_002);
}

#[test]
fn fresh_session_none() {
    let env = Env::new();
    let t = now_ms();
    append(&env.main, &[prompt(t - 1000)]);
    assert_eq!(session(&env.office()).context, None);
}

#[test]
fn context_json_numbers_only() {
    let v = serde_json::to_value(ctx_of("claude-opus-5-5", 2, 5000, 240_000).unwrap()).unwrap();
    let o = v.as_object().unwrap();
    let mut keys: Vec<&str> = o.keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, ["level", "limitTokens", "percent", "usedTokens"]);
    for (k, val) in o {
        match (k.as_str(), val) {
            ("level", Value::String(s)) => assert!(["ok", "warn", "high"].contains(&s.as_str())),
            (_, Value::Number(_)) | (_, Value::Null) => {}
            other => panic!("unexpected {other:?}"),
        }
    }
    let u = serde_json::to_value(ctx_of("sim-model", 1, 0, 100).unwrap()).unwrap();
    assert!(u["percent"].is_null() && u["limitTokens"].is_null() && u["level"].is_null());
    let whole = serde_json::to_string(&serde_json::to_value(ctx_of("claude-opus-5-5", 1, 0, 100).unwrap()).unwrap()).unwrap();
    assert!(!whole.contains("claude") && !whole.contains("opus"));
}
