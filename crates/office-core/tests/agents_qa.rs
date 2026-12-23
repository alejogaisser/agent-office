//! QA of tranche 3 (docs/decisions/0040). Invented data only.
use office_core::agent_def::{card, DefCache};
use office_core::roles::role_for;
use office_core::codex::read_sessions;
use office_core::line::parse_ts;
use office_core::tool::model_differs;
use office_core::{AgentView, Config, Office, ProcessProbe, SessionView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

struct NoProbe;
impl ProcessProbe for NoProbe {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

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

/// A line of an agent that answers with `model` and makes one call.
fn says(ts: i64, model: &str, id: &str, name: &str, input: Value) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":"C:\\sim\\proy","message":{"id":format!("m_{id}"),"model":model,
        "stop_reason":"tool_use","content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
    .to_string()
}

fn launch(agent_type: &str, model: Option<&str>) -> Value {
    let mut input = json!({"subagent_type":agent_type,"description":"PRIV-DESCRIPCION","prompt":"PRIV-PEDIDO"});
    if let Some(model) = model {
        input["model"] = json!(model);
    }
    input
}

fn append(path: &Path, line: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    writeln!(file, "{line}").unwrap();
}

struct Claude {
    dir: tempfile::TempDir,
    now: i64,
}

impl Claude {
    fn new() -> Claude {
        Claude { dir: tempfile::tempdir().unwrap(), now: now_ms() }
    }

    fn main(&self) -> PathBuf {
        self.dir.path().join("projects/C--q/s1.jsonl")
    }

    /// A subagent with its `.meta.json` (none when `meta` is null) and one line of its own.
    fn sub(&self, id: &str, meta: Value, line: String) -> PathBuf {
        let path = self.dir.path().join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"));
        append(&path, &line);
        if !meta.is_null() {
            std::fs::write(path.with_file_name(format!("agent-{id}.meta.json")), meta.to_string()).unwrap();
        }
        path
    }

    fn scan(&self) -> Office {
        let cfg = Config { claude_dir: self.dir.path().to_path_buf(), ..Config::default() };
        let mut office = Office::new(cfg, Box::new(NoProbe));
        office.initial_scan(self.now);
        office
    }
}

fn claude_session(office: &Office) -> SessionView {
    office.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session")
}

fn agent<'a>(session: &'a SessionView, id: &str) -> &'a AgentView {
    session.agents.iter().find(|a| a.id == id).unwrap_or_else(|| panic!("agent {id}"))
}

/// (parent, parent known, asked, used, differs)
fn launched(a: &AgentView) -> (&str, bool, Option<&str>, Option<&str>, bool) {
    (a.parent_id.as_deref().unwrap_or(""), a.parent_known, a.asked_model.as_deref(), a.model.as_deref(), a.model_differs)
}

fn meta(agent_type: &str, tool_use_id: &str, depth: u8) -> Value {
    // `model` of the meta file is the resolved one: it must never read as the one asked for
    json!({"agentType":agent_type,"toolUseId":tool_use_id,"spawnDepth":depth,"model":"claude-haiku-4-5"})
}

const ROOT: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const PLAIN: &str = "55555555-5555-4555-8555-555555555555";
const REPEATED: &str = "66666666-6666-4666-8666-666666666666";
const TWIN_A: &str = "77777777-7777-4777-8777-777777777777";
const LOST: &str = "99999999-9999-4999-8999-999999999999";
const GUARDIAN: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/// The rollouts of one Codex thread tree. Every line carries its ordinal, as a subagent's history start needs.
struct Codex {
    dir: tempfile::TempDir,
}

impl Codex {
    fn new() -> Codex {
        Codex { dir: tempfile::tempdir().unwrap() }
    }

    fn thread(&self, id: &str, parent: Option<(&str, &str)>, model: &str, launches: &[(&str, &str, Option<&str>)]) {
        self.thread_as(id, parent, model, launches, "coder")
    }

    fn thread_as(&self, id: &str, parent: Option<(&str, &str)>, model: &str, launches: &[(&str, &str, Option<&str>)], role: &str) {
        let mut meta = json!({"id":id,"session_id":ROOT,"source":"cli"});
        if let Some((parent, path)) = parent {
            meta["source"] = json!({"subagent":{"thread_spawn":{"parent_thread_id":parent,"agent_role":role,"agent_path":path}}});
            meta["subagent_history_start_ordinal"] = json!(1);
        }
        let mut lines = vec![
            ("session_meta", meta),
            ("event_msg", json!({"type":"task_started","turn_id":"uno"})),
            ("turn_context", json!({"turn_id":"uno","model":model})),
        ];
        for (call, task, asked) in launches {
            let mut arguments = json!({"task_name":task,"message":"PRIV-PEDIDO","agent_type":"coder"});
            if let Some(asked) = asked {
                arguments["model"] = json!(asked);
            }
            lines.push(("response_item", json!({"type":"function_call","name":"spawn_agent","call_id":call,
                "arguments":arguments.to_string()})));
        }
        let body: String = lines
            .into_iter()
            .enumerate()
            .map(|(ordinal, (kind, payload))| {
                json!({"timestamp":format!("2026-12-01T11:00:{ordinal:02}Z"),"type":kind,"ordinal":ordinal,"payload":payload})
                    .to_string() + "\n"
            })
            .collect();
        let day = self.dir.path().join("2026/12/01");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(day.join(format!("rollout-2026-12-01T11-00-00-{id}.jsonl")), body).unwrap();
    }

    fn read(&self) -> (SessionView, String) {
        let now = parse_ts("2026-12-01T11:00:59Z");
        let (snapshot, stats) = read_sessions(self.dir.path(), now, &Config::default()).unwrap();
        let text = format!("{}{stats:?}{snapshot:?}", serde_json::to_string(&snapshot).unwrap());
        assert_eq!(snapshot.sessions.len(), 1);
        (snapshot.sessions[0].clone(), text)
    }
}


const OPUS: &str = "claude-opus-5-5";
const SONNET: &str = "claude-sonnet-5-5";

fn read(ts: i64, model: &str, id: &str) -> String {
    says(ts, model, id, "Read", json!({"file_path":"a"}))
}

#[test]
fn qa_hostile_agent_types_never_pass_as_ours_nor_show_junk() {
    let mut bad = Vec::new();
    for raw in [
        "gaisser-agents:", ":", "::", ":::tester", ":tester", "tester:", "otro::tester", "otro:tester:",
        "gaisser-agents:no-existe", "gaisser-agents:otro:tester", "otro:gaisser-agents:tester",
        "Gaisser-Agents:tester", "GAISSER-AGENTS:TESTER", "otro\u{202e}:tester", "otro:te\u{200b}ster",
        "gaisser-agents:te\u{202e}ster", "otro:software-devops", "dev-team:software-devops",
        "gaisser-agents:software-devops", "software-devops", "_", "-", "___", " . ", "otro:_", "a_", "otro:a_", "main", "boss",
    ] {
        let r = role_for(Some(raw), false);
        println!("{raw:?} -> key={:?} label={:?} room={} plugin={:?}", r.key, r.label, r.room, r.plugin);
        if r.label.trim().is_empty() || r.label.starts_with(" (") {
            bad.push(format!("{raw:?}: empty label {:?}", r.label));
        }
        if r.key == "main" {
            bad.push(format!("{raw:?}: a subagent takes the key of Main"));
        }
        if r.key.chars().chain(r.label.chars()).any(|c| matches!(c, '\u{202e}' | '\u{200b}')) {
            bad.push(format!("{raw:?}: invisible chars"));
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
}

/// What finds the definition of a foreign agent: its plugin and its key without the prefix (the UI strips it, AC38).
#[test]
fn qa_definition_of_a_foreign_agent_is_still_found() {
    let dir = tempfile::tempdir().unwrap();
    let plugins = dir.path().join("plugins");
    let install = plugins.join("cache/mk/otro-plugin/1.0.0");
    std::fs::create_dir_all(install.join("agents")).unwrap();
    std::fs::create_dir_all(install.join(".claude-plugin")).unwrap();
    std::fs::write(install.join(".claude-plugin/plugin.json"), r#"{"name":"otro-plugin","version":"1.0.0"}"#).unwrap();
    std::fs::write(install.join("agents/tester.md"), "---\nname: tester\ndescription: inventado\n---\ncuerpo\n").unwrap();
    std::fs::write(
        plugins.join("installed_plugins.json"),
        json!({"version":2,"plugins":{"otro-plugin@mk":[{"scope":"user","installPath":install,"version":"1.0.0"}]}}).to_string(),
    )
    .unwrap();
    let mut cache = DefCache::default();
    let control = card(dir.path(), Some("otro-plugin"), "tester", &mut cache);
    let role = role_for(Some("otro-plugin:tester"), false);
    let name = role.key.rsplit(':').next().unwrap();
    let got = card(dir.path(), role.plugin.as_deref(), name, &mut cache);
    println!("control={:?} with plugin and name={:?}", control.status, got.status);
    assert_eq!(format!("{:?}", got.status), format!("{:?}", control.status));
}

#[test]
fn qa_model_rule() {
    let cases: &[(&str, &str, bool)] = &[
        ("inherit", OPUS, false),
        ("sonnet", "claude-sonnet-4-5-20250929", false),
        ("claude-sonnet-4-5-20250929", "claude-sonnet-4-5", false),
        ("claude-opus-5-5@20261201", OPUS, false),
        ("gpt-5", "gpt-5-2025-08-07", false),
        ("o3-mini", "o3-mini-2025-01-31", false),
        ("claude-opus-5-5", "us.anthropic.claude-opus-5-5-v1:0", false),
        ("us.anthropic.claude-opus-5-5-v1:0", OPUS, false),
        ("claude-opus-5-5", "anthropic/claude-opus-5-5", false),
        ("gpt-4o", "gpt-4o-2024-08-06", false),
        ("claude-sonnet-4-0", "claude-sonnet-4-20250514", false),
        ("claude-sonnet-4-20250514", "claude-sonnet-4-0", false),
        ("opus", "claude-sonnet-4-5-20250929", true),
        ("gpt-5", "gpt-5-mini", true),
    ];
    let bad: Vec<_> = cases.iter().filter(|(a, u, d)| model_differs(a, u) != *d).collect();
    for raw in ["opus[1m]", "claude-opus-5-5[1m]", "sonnet[1m]"] {
        println!("clean_model({raw:?}) = {:?}", office_core::tool::clean_model(raw));
    }
    assert!(bad.is_empty(), "false differences: {bad:#?}");
}

#[test]
fn qa_suffix_1m_on_either_side_is_no_model_name() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &says(t, OPUS, "tA", "Agent", launch("coder", Some("opus[1m]"))));
    append(&env.main(), &says(t + 1, OPUS, "tB", "Agent", launch("coder", Some("haiku"))));
    env.sub("a1", meta("coder", "tA", 1), read(t + 10, SONNET, "r1"));
    env.sub("b1", meta("coder", "tB", 1), read(t + 11, "claude-sonnet-5-5[1m]", "r2"));
    let s = claude_session(&env.scan());
    println!("a1={:?}\nb1={:?}", launched(agent(&s, "a1")), launched(agent(&s, "b1")));
    // `[1m]` stays outside what a model name can be: nothing to compare, so no notice
    assert_eq!(launched(agent(&s, "a1")), ("main", true, None, Some(SONNET), false), "asked opus[1m]");
    assert_eq!(launched(agent(&s, "b1")), ("main", true, Some("haiku"), None, false), "used sonnet[1m]");
}

#[test]
fn qa_parallel_launches_in_one_message() {
    let env = Claude::new();
    let t = env.now - 60_000;
    let call = |id: &str, ty: &str, model: Option<&str>| json!({"type":"tool_use","id":id,"name":"Agent","input":launch(ty, model)});
    append(&env.main(), &json!({"type":"assistant","timestamp":iso(t),"message":{"id":"m","model":OPUS,"stop_reason":"tool_use",
        "content":[call("p1","coder",Some("sonnet")), call("p2","coder",None), call("p3","otro:coder",Some("haiku"))]}}).to_string());
    for (id, tu) in [("x1", "p1"), ("x2", "p2"), ("x3", "p3")] {
        env.sub(id, meta("coder", tu, 1), read(t + 10, SONNET, id));
    }
    let s = claude_session(&env.scan());
    assert_eq!(launched(agent(&s, "x1")), ("main", true, Some("sonnet"), Some(SONNET), false));
    assert_eq!(launched(agent(&s, "x2")), ("main", true, None, Some(SONNET), false));
    assert_eq!(launched(agent(&s, "x3")), ("main", true, Some("haiku"), Some(SONNET), true));
}

#[test]
fn qa_result_first_then_child_then_meta() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &says(t, OPUS, "tA", "Agent", launch("coder", Some("haiku"))));
    let mut office = env.scan();
    append(&env.main(), &json!({"type":"user","timestamp":iso(t + 5),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":"tA","content":"Async agent launched successfully."}]}}).to_string());
    office.on_paths_changed(&[env.main()], env.now);
    // transcript first, meta later
    let path = env.sub("a1", Value::Null, read(t + 10, SONNET, "r1"));
    office.on_paths_changed(&[path.clone()], env.now);
    assert!(!agent(&claude_session(&office), "a1").parent_known);
    let m = path.with_file_name("agent-a1.meta.json");
    std::fs::write(&m, meta("coder", "tA", 2).to_string()).unwrap();
    let delta = office.on_paths_changed(&[m], env.now).expect("delta");
    let a = &delta.agents_upserted.iter().find(|(_, a)| a.id == "a1").expect("a1").1;
    assert_eq!(launched(a), ("main", true, Some("haiku"), Some(SONNET), true));
}

/// A finished agent that is resumed with another model: «the used one is the last that answered».
#[test]
fn qa_resumed_agent_reports_the_last_model() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &says(t, OPUS, "tA", "Agent", launch("coder", Some("sonnet"))));
    let end = |ts: i64, model: &str, id: &str| json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"model":model,
        "stop_reason":"end_turn","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":1,"output_tokens":1}}}).to_string();
    let path = env.sub("a1", meta("coder", "tA", 1), end(t + 10, SONNET, "e1"));
    let mut office = env.scan();
    append(&path, &json!({"type":"user","timestamp":iso(t + 20),"message":{"role":"user","content":"segui"}}).to_string());
    append(&path, &end(t + 30, OPUS, "e2"));
    office.on_paths_changed(&[path], env.now);
    let live = claude_session(&office);
    let cold = claude_session(&env.scan());
    println!("live={:?}\ncold={:?}", launched(agent(&live, "a1")), launched(agent(&cold, "a1")));
    for s in [&live, &cold] {
        let a = agent(s, "a1");
        assert_eq!(a.model.as_deref(), Some(OPUS));
        assert!(a.model_differs);
        // the model alone changes: it stays finished and its tokens are the ones of its two answers
        assert_eq!(a.activity, office_core::Activity::Done);
        assert_eq!((a.tokens.input, a.tokens.output), (2, 2));
    }
}

#[test]
fn qa_cycle_self_and_long_chain_of_parents() {
    let env = Claude::new();
    let t = env.now - 60_000;
    env.sub("c1", meta("coder", "k2", 2), says(t, OPUS, "k1", "Agent", launch("coder", None)));
    env.sub("c2", meta("coder", "k1", 2), says(t + 1, OPUS, "k2", "Agent", launch("coder", None)));
    env.sub("yo", meta("coder", "ky", 2), says(t + 2, OPUS, "ky", "Agent", launch("coder", Some("haiku"))));
    append(&env.main(), &says(t, OPUS, "h0", "Agent", launch("coder", None)));
    for i in 0..60 {
        env.sub(&format!("n{i}"), meta("coder", &format!("h{i}"), (i + 1).min(255) as u8),
            says(t + 10 + i as i64, OPUS, &format!("h{}", i + 1), "Agent", launch("coder", None)));
    }
    let mut office = env.scan();
    office.tick(env.now + 1000);
    let s = claude_session(&office);
    for a in s.agents.iter().filter(|a| a.id != "main" && !a.id.starts_with('n')) {
        println!("{} parent={:?} known={}", a.id, a.parent_id, a.parent_known);
    }
    assert_eq!(agent(&s, "yo").parent_id.as_deref(), Some("main"));
    assert!(!agent(&s, "yo").parent_known);
}

#[test]
fn qa_big_main_read_partially_does_not_invent_the_launcher() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &says(t, OPUS, "tA", "Agent", launch("coder", Some("haiku"))));
    for i in 0..400 {
        append(&env.main(), &read(t + 1 + i, OPUS, &format!("pad{i}")));
    }
    env.sub("d1", meta("coder", "tA", 1), read(t + 500, SONNET, "r1"));
    env.sub("d2", meta("coder", "tA", 2), read(t + 501, SONNET, "r2"));
    let cfg = Config { claude_dir: env.dir.path().to_path_buf(), max_initial_read_bytes: 8_000, ..Config::default() };
    let mut office = Office::new(cfg, Box::new(NoProbe));
    office.initial_scan(env.now);
    let s = claude_session(&office);
    assert_eq!(launched(agent(&s, "d1")), ("main", true, None, Some(SONNET), false));
    assert_eq!(launched(agent(&s, "d2")), ("main", false, None, Some(SONNET), false));
}

#[test]
fn qa_codex_roles_at_the_edges() {
    let mut bad = Vec::new();
    let long64 = "r".repeat(64);
    let long65 = "r".repeat(65);
    for raw in ["_", "-", "___", "main", "boss", "Tester", "TESTER", "tester", "otro:tester", "otro:software-devops",
        "software_devops", "gaisser-agents:no-existe", "gaisser-agents:", ":tester", "::", "a:b:c", "a\u{202e}b",
        "PRIV ROL", "guardian", long64.as_str(), long65.as_str()] {
        let codex = Codex::new();
        codex.thread(ROOT, None, "gpt-6.2-sol", &[]);
        codex.thread_as(CHILD, Some((ROOT, "/root/uno")), "gpt-6.2-sol", &[], raw);
        let (s, text) = codex.read();
        let r = &agent(&s, CHILD).role;
        println!("{raw:?} -> key={:?} label={:?} room={}", r.key, r.label, r.room);
        if r.label.trim().is_empty() {
            bad.push(format!("{raw:?}: empty label"));
        }
        if r.key == "main" {
            bad.push(format!("{raw:?}: a subagent takes the key of Main"));
        }
        assert!(!text.contains("PRIV"));
    }
    assert!(bad.is_empty(), "{bad:#?}");
}

#[test]
fn qa_codex_task_names_and_missing_parent() {
    let codex = Codex::new();
    let sol = "gpt-6.2-sol";
    let long = format!("PRIV-{}", "x".repeat(300));
    codex.thread(ROOT, None, sol, &[
        ("c1", "PRIV-par", Some("gpt-6.1-sol")),
        ("c2", "PRIV-par", None),
        ("c3", "PRIV-par", Some("gpt-6.1-sol")),
        ("c4", long.as_str(), Some("gpt-6.1-sol")),
        ("c5", "PRIV-mala", Some("PRIV con espacios")),
        ("c6", "PRIV-inherit", Some("inherit")),
    ]);
    codex.thread(TWIN_A, Some((ROOT, "/root/PRIV-par")), sol, &[]);
    codex.thread(CHILD, Some((ROOT, &format!("/root/{long}"))), sol, &[]);
    codex.thread(PLAIN, Some((ROOT, "/root/PRIV-mala")), sol, &[]);
    codex.thread(REPEATED, Some((ROOT, "/root/PRIV-inherit")), sol, &[]);
    codex.thread(LOST, Some((GUARDIAN, "/root/PRIV-huerfano")), sol, &[]);
    let (s, text) = codex.read();
    for a in &s.agents {
        println!("{} {:?}", a.id, launched(a));
    }
    for id in [TWIN_A, CHILD, PLAIN] {
        assert_eq!(agent(&s, id).asked_model, None, "{id}");
    }
    assert!(!agent(&s, REPEATED).model_differs);
    // a plain task name is what the agent is called, and that is the only place where it goes
    assert_eq!(agent(&s, TWIN_A).description.as_deref(), Some("PRIV par"));
    assert_eq!(agent(&s, CHILD).description, None);
    let mut rest = text;
    for name in ["PRIV par", "PRIV mala", "PRIV inherit"] {
        let field = format!("\"description\":\"{name}\"");
        assert_eq!(rest.matches(&field).count(), 1, "{name}");
        // the text has the `Debug` of the view too
        rest = rest.replace(&field, "").replace(&format!("description: Some(\"{name}\")"), "");
    }
    assert!(!rest.contains("PRIV"), "{rest}");
}

#[test]
fn qa_delta_story_and_timeline_carry_no_prompt_nor_hostile_name() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &read(t - 5, OPUS, "r0"));
    let mut office = env.scan();
    append(&env.main(), &says(t, OPUS, "tA", "Agent", launch("otro:PRIV/ROL", Some("PRIV PEDIDO modelo"))));
    let d1 = office.on_paths_changed(&[env.main()], env.now);
    let path = env.sub("a1", meta("otro:PRIV/ROL", "tA", 1), read(t + 10, SONNET, "r1"));
    let d2 = office.on_paths_changed(&[path], env.now);
    // `target` and `description` carried the type and the description before this change: only the new fields count
    for d in [d1.expect("launch"), d2.expect("child")] {
        for (_, a) in &d.agents_upserted {
            let new = format!("{:?}{:?}{:?}{:?}", a.asked_model, a.model, a.role, a.parent_id);
            assert!(!new.contains("PRIV"), "{new}");
        }
        let text = format!("{d:?}");
        assert!(!text.contains("PRIV-PEDIDO") && !text.contains("PRIV PEDIDO"), "{text}");
        assert!(!format!("{:?}", d.story).contains("PRIV"));
    }
    let extra = serde_json::to_string(&office.timeline("s1", None).unwrap()).unwrap();
    assert!(!extra.contains("PRIV-PEDIDO") && !extra.contains("PRIV/ROL"), "{extra}");
}
