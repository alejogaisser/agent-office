//! Agents of any origin: who launched each one and with which model (docs/decisions/0040). Every transcript is
//! invented, with three levels in each tool; no real data has an agent that launches another one.
use office_core::codex::read_sessions;
use office_core::line::{parse_line, parse_ts};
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

#[test]
fn claude_says_who_launched_each_agent_and_which_model_it_asked_for() {
    let env = Claude::new();
    let t = env.now - 60_000;
    let opus = "claude-opus-5-5";
    for (i, (id, agent_type, model)) in [
        ("tA", "gaisser-agents:software-engineer", Some("sonnet")),
        ("tB", "otro-plugin:tester", None),
        ("tP", "Explore", Some("C:\\modelos\\x.gguf")),
        ("tH", "x/../crudo", None),
    ]
    .into_iter()
    .enumerate()
    {
        append(&env.main(), &says(t + i as i64, opus, id, "Agent", launch(agent_type, model)));
    }
    env.sub("a1", meta("gaisser-agents:software-engineer", "tA", 1), says(t + 10, opus, "tC", "Agent", launch("coder", Some("opus"))));
    env.sub("a2", meta("coder", "tC", 2), says(t + 20, "claude-opus-5-5-20261201", "tD", "Task", launch("Explore", None)));
    env.sub("a3", meta("Explore", "tD", 3), says(t + 30, opus, "r3", "Read", json!({"file_path":"a"})));
    env.sub("b", meta("otro-plugin:tester", "tB", 1), says(t + 40, opus, "rb", "Read", json!({"file_path":"a"})));
    env.sub("p", meta("Explore", "tP", 1), says(t + 41, opus, "rp", "Read", json!({"file_path":"a"})));
    // nothing about who launched these two: no meta at all, and a deep one whose call is not there
    env.sub("sin", Value::Null, says(t + 50, opus, "rs", "Read", json!({"file_path":"a"})));
    env.sub("hondo", meta("Explore", "perdida", 2), says(t + 51, opus, "rh", "Read", json!({"file_path":"a"})));
    // depth 1 alone is enough: Main is the only one that launches there
    env.sub("uno", json!({"agentType":"Explore","spawnDepth":1}), says(t + 52, opus, "ru", "Read", json!({"file_path":"a"})));

    let s = claude_session(&env.scan());
    assert_eq!(launched(agent(&s, "a1")), ("main", true, Some("sonnet"), Some(opus), true));
    assert_eq!(launched(agent(&s, "a2")), ("a1", true, Some("opus"), Some("claude-opus-5-5-20261201"), false));
    assert_eq!(launched(agent(&s, "a3")), ("a2", true, None, Some(opus), false));
    assert_eq!(launched(agent(&s, "b")), ("main", true, None, Some(opus), false));
    assert_eq!(launched(agent(&s, "p")), ("main", true, None, Some(opus), false), "a path is no model");
    assert_eq!(launched(agent(&s, "sin")), ("main", false, None, Some(opus), false));
    assert_eq!(launched(agent(&s, "hondo")), ("main", false, None, Some(opus), false));
    assert_eq!(launched(agent(&s, "uno")), ("main", true, None, Some(opus), false));

    let theirs = agent(&s, "b");
    assert_eq!(theirs.role.key, "otro-plugin:tester");
    assert!(s.role_totals.iter().any(|r| r.key == "otro-plugin:tester"));
    assert!(!s.role_totals.iter().any(|r| r.key == "tester"), "it never shares the Tester's island");
    // «Qué pasó» names it whole too
    let happened = env.scan().timeline("s1", None).unwrap();
    assert!(happened.entries.iter().any(|e| e.summary.starts_with("otro-plugin:tester · ")));
    assert!(happened.entries.iter().any(|e| e.summary.starts_with("software-engineer · ")));
    // a type that is no name never gets there as written
    assert!(happened.entries.iter().any(|e| e.summary.starts_with("subagent · ")));
    assert!(!happened.entries.iter().any(|e| e.summary.contains("crudo")));

    // the new fields are only there when they say something
    let json = serde_json::to_value(&s).unwrap();
    let of = |id: &str| json["agents"].as_array().unwrap().iter().find(|a| a["id"] == id).unwrap().clone();
    assert_eq!(of("a1")["askedModel"], "sonnet");
    assert_eq!(of("a1")["modelDiffers"], true);
    assert!(of("a1").get("parentKnown").is_none());
    assert_eq!(of("sin")["parentKnown"], false);
    for key in ["askedModel", "modelDiffers", "parentKnown"] {
        assert!(of("main").get(key).is_none() && of("a3").get(key).is_none(), "{key}");
    }
}

/// A launch line read after the subagent was already shown completes it.
#[test]
fn claude_launch_read_late_updates_the_agent() {
    let env = Claude::new();
    let t = env.now - 60_000;
    append(&env.main(), &says(t, "claude-opus-5-5", "r0", "Read", json!({"file_path":"a"})));
    env.sub("a1", meta("coder", "tZ", 2), says(t + 10, "claude-opus-5-5", "r1", "Read", json!({"file_path":"a"})));
    let mut office = env.scan();
    assert!(!agent(&claude_session(&office), "a1").parent_known);

    append(&env.main(), &says(t + 20, "claude-opus-5-5", "tZ", "Agent", launch("coder", Some("haiku"))));
    let delta = office.on_paths_changed(&[env.main()], env.now).expect("delta");
    let (_, a) = delta.agents_upserted.iter().find(|(_, a)| a.id == "a1").expect("a1 again");
    assert_eq!(launched(a), ("main", true, Some("haiku"), Some("claude-opus-5-5"), true));
}

#[test]
fn claude_never_puts_the_prompt_or_the_description_in_the_new_fields() {
    let line = says(1_800_000_000_000, "claude-opus-5-5", "tA", "Agent", launch("coder", Some("opus")));
    let events = parse_line(line.as_bytes()).unwrap();
    assert!(!format!("{events:?}").contains("PRIV-PEDIDO"));

    let env = Claude::new();
    append(&env.main(), &says(env.now - 60_000, "claude-opus-5-5", "tA", "Agent", launch("coder", Some("opus"))));
    env.sub("a1", meta("coder", "tA", 1), says(env.now - 50_000, "claude-opus-5-5", "r", "Read", json!({"file_path":"a"})));
    let json = serde_json::to_value(claude_session(&env.scan())).unwrap();
    // the prompt is never read; the description stays in the fields that already had it (target, steps)
    assert!(!json.to_string().contains("PRIV-PEDIDO"), "{json}");
    for a in json["agents"].as_array().unwrap() {
        for key in ["askedModel", "modelDiffers", "parentKnown", "role", "model"] {
            assert!(!a[key].to_string().contains("PRIV-"), "{key}: {json}");
        }
    }
}

/// The same launch id in two transcripts proves nothing; the same line twice is one launch.
#[test]
fn claude_two_owners_of_one_call_are_ambiguous() {
    let env = Claude::new();
    let t = env.now - 60_000;
    let twice = says(t, "claude-opus-5-5", "tB", "Agent", launch("coder", Some("haiku")));
    append(&env.main(), &says(t, "claude-opus-5-5", "tA", "Agent", launch("coder", Some("haiku"))));
    append(&env.main(), &twice);
    env.sub("a1", meta("coder", "tA", 1), says(t + 10, "claude-opus-5-5", "r1", "Read", json!({"file_path":"a"})));
    env.sub("b1", meta("coder", "tB", 1), says(t + 11, "claude-opus-5-5", "r2", "Read", json!({"file_path":"a"})));
    let mut office = env.scan();
    assert_eq!(launched(agent(&claude_session(&office), "a1")), ("main", true, Some("haiku"), Some("claude-opus-5-5"), true));

    append(&env.main(), &twice);
    let other = env.sub("x1", meta("coder", "nada", 1), says(t + 20, "claude-opus-5-5", "tA", "Agent", launch("coder", Some("opus"))));
    office.on_paths_changed(&[env.main(), other], env.now);
    // the running office and a fresh one agree
    for s in [claude_session(&office), claude_session(&env.scan())] {
        assert_eq!(launched(agent(&s, "a1")), ("main", false, None, Some("claude-opus-5-5"), false));
        assert_eq!(launched(agent(&s, "b1")), ("main", true, Some("haiku"), Some("claude-opus-5-5"), true));
    }
}

const ROOT: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const GRANDCHILD: &str = "33333333-3333-4333-8333-333333333333";
const GREAT: &str = "44444444-4444-4444-8444-444444444444";
const PLAIN: &str = "55555555-5555-4555-8555-555555555555";
const REPEATED: &str = "66666666-6666-4666-8666-666666666666";
const TWIN_A: &str = "77777777-7777-4777-8777-777777777777";
const TWIN_B: &str = "88888888-8888-4888-8888-888888888888";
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
        let mut meta = json!({"id":id,"session_id":ROOT,"source":"cli"});
        if let Some((parent, path)) = parent {
            meta["source"] = json!({"subagent":{"thread_spawn":{"parent_thread_id":parent,"agent_role":"coder","agent_path":path}}});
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

#[test]
fn codex_says_who_launched_each_agent_and_which_model_it_asked_for() {
    let codex = Codex::new();
    let sol = "gpt-6.2-sol";
    codex.thread(ROOT, None, sol, &[
        ("c1", "PRIV-TAREA-uno", Some("gpt-6.1-sol")),
        ("c2", "PRIV-TAREA-sin-modelo", None),
        ("c3", "PRIV-TAREA-repetida", Some("gpt-6.1-sol")),
        ("c4", "PRIV-TAREA-repetida", Some("gpt-6.1-sol")),
        ("c5", "PRIV-TAREA-gemelas", Some("gpt-6.1-sol")),
    ]);
    codex.thread(CHILD, Some((ROOT, "/root/PRIV-TAREA-uno")), sol, &[("n1", "PRIV-TAREA-nieto", Some(sol))]);
    codex.thread(GRANDCHILD, Some((CHILD, "/root/x/PRIV-TAREA-nieto")), sol, &[("b1", "PRIV-TAREA-bis", Some("opus"))]);
    codex.thread(GREAT, Some((GRANDCHILD, "/root/x/y/PRIV-TAREA-bis")), sol, &[]);
    codex.thread(PLAIN, Some((ROOT, "/root/PRIV-TAREA-sin-modelo")), sol, &[]);
    codex.thread(REPEATED, Some((ROOT, "/root/PRIV-TAREA-repetida")), sol, &[]);
    codex.thread(TWIN_A, Some((ROOT, "/root/PRIV-TAREA-gemelas")), sol, &[]);
    codex.thread(TWIN_B, Some((ROOT, "/root/PRIV-TAREA-gemelas")), sol, &[]);
    // the task name of a call of another thread does not count
    codex.thread(LOST, Some((ROOT, "/root/PRIV-TAREA-nieto")), sol, &[]);

    let (s, text) = codex.read();
    assert_eq!(launched(agent(&s, CHILD)), ("main", true, Some("gpt-6.1-sol"), Some(sol), true));
    assert_eq!(launched(agent(&s, GRANDCHILD)), (CHILD, true, Some(sol), Some(sol), false));
    // an alias of another tool's family: the model that answered is of no known one, so it says nothing
    assert_eq!(launched(agent(&s, GREAT)), (GRANDCHILD, true, Some("opus"), Some(sol), false));
    for id in [PLAIN, REPEATED, TWIN_A, TWIN_B, LOST] {
        assert_eq!(launched(agent(&s, id)), ("main", true, None, Some(sol), false), "{id}");
    }
    assert!(!text.contains("PRIV-"), "{text}");
}

/// The same call written twice is one call, and the automatic reviews stay out.
#[test]
fn codex_repeated_call_is_one_and_guardians_stay_hidden() {
    let codex = Codex::new();
    codex.thread(ROOT, None, "gpt-6.2-sol", &[("c1", "uno", Some("gpt-6.2-sol")), ("c1", "uno", Some("gpt-6.2-sol"))]);
    codex.thread(CHILD, Some((ROOT, "/root/uno")), "gpt-6.2-sol", &[]);
    let guardian = json!({"timestamp":"2026-12-01T11:00:00Z","type":"session_meta",
        "payload":{"id":GUARDIAN,"parent_thread_id":ROOT,"source":{"subagent":{"other":"guardian"}}}});
    std::fs::write(
        codex.dir.path().join(format!("2026/12/01/rollout-2026-12-01T11-00-00-{GUARDIAN}.jsonl")),
        format!("{guardian}\n"),
    )
    .unwrap();
    let (s, _) = codex.read();
    assert_eq!(s.agents.len(), 2);
    assert_eq!(agent(&s, CHILD).asked_model.as_deref(), Some("gpt-6.2-sol"));
}

#[test]
fn a_model_differs_only_when_it_is_really_another() {
    let same = [
        ("sonnet", "claude-sonnet-5-5"),
        ("Sonnet", "claude-3-5-sonnet-20241022"),
        ("opus", "us.anthropic.claude-opus-5-5-v1:0"),
        ("claude-opus-5-5", "claude-opus-5-5-20261201"),
        ("claude-opus-5-5-20261201", "claude-opus-5-5"),
        ("claude-3-7-sonnet-latest", "claude-3-7-sonnet-20250219"),
        ("gpt-6.2-sol", "GPT-6.2-sol"),
        // nothing to compare with: not a known family nor a model name
        ("inherit", "claude-sonnet-5-5"),
        ("default", "gpt-6.2-sol"),
        ("best", "claude-opus-5-5"),
        ("opusplan", "claude-sonnet-5-5"),
        // in doubt: whatever answered is of no known family
        ("opus", "deepseek-chat"),
    ];
    for (asked, used) in same {
        assert!(!model_differs(asked, used), "{asked} / {used}");
    }
    // the same model named by another provider or release, whichever side it is on
    let one_model = [
        ("claude-opus-5-5", "us.anthropic.claude-opus-5-5-v1:0"),
        ("claude-opus-5-5", "anthropic/claude-opus-5-5"),
        ("gpt-4o", "gpt-4o-2024-08-06"),
        ("claude-sonnet-4-0", "claude-sonnet-4-20250514"),
    ];
    for (a, b) in one_model {
        assert!(!model_differs(a, b) && !model_differs(b, a), "{a} / {b}");
    }
    let other = [
        ("opus", "claude-sonnet-5-5"),
        ("fable", "claude-haiku-4-5"),
        ("claude-opus-5-5", "claude-sonnet-5-5"),
        ("claude-opus-5", "claude-opus-5-5"),
        ("gpt-6.1-sol", "gpt-6.2-sol"),
        ("gpt-5", "gpt-5-mini"),
        ("deepseek-v3", "deepseek"),
        ("o3", "gpt-6.2-sol"),
    ];
    for (asked, used) in other {
        assert!(model_differs(asked, used), "{asked} / {used}");
    }
}

/// Without the model that answered there is nothing to compare.
#[test]
fn no_used_model_no_difference() {
    let env = Claude::new();
    append(&env.main(), &says(env.now - 60_000, "claude-opus-5-5", "tA", "Agent", launch("coder", Some("haiku"))));
    let line = json!({"type":"user","timestamp":iso(env.now - 50_000),"message":{"role":"user","content":"hola"}});
    env.sub("a1", meta("coder", "tA", 1), line.to_string());
    let s = claude_session(&env.scan());
    assert_eq!(launched(agent(&s, "a1")), ("main", true, Some("haiku"), None, false));
}
