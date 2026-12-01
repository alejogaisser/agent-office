//! S18 core: `SessionView.displayName` and the `reports` events in the Delta. Synthetic data only.
use office_core::{Config, Delta, Office, ProcessProbe, SessionView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

struct Probe(bool);
impl ProcessProbe for Probe {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        self.0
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

const CWD: &str = "C:\\sim\\proy";

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":"hola"}}).to_string()
}
fn tool_use(ts: i64, id: &str, name: &str, input: Value) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":{"id":format!("m_{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
    .to_string()
}
fn result(ts: i64, id: &str, text: &str) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":id,"content":text}]}})
    .to_string()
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
        let main = root.join("projects/C--sim/s1.jsonl");
        Env { _tmp: tmp, root, main }
    }
    fn sub(&self, agent: &str) -> PathBuf {
        self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.jsonl"))
    }
    fn meta(&self, agent: &str, tool_use_id: &str) {
        let p = self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.meta.json"));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let m = json!({"agentType":"software-engineer","description":"d","toolUseId":tool_use_id});
        std::fs::write(p, m.to_string()).unwrap();
    }
    fn office(&self, alive: bool) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        let mut o = Office::new(cfg, Box::new(Probe(alive)));
        o.initial_scan(now_ms());
        o
    }
    fn changed(&self, o: &mut Office, p: &Path) -> Delta {
        o.on_paths_changed(&[p.to_path_buf()], now_ms()).unwrap_or_default()
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

fn spawn(ts: i64, id: &str, background: bool) -> String {
    let mut input = json!({"subagent_type":"software-engineer","description":"d"});
    if background {
        input["run_in_background"] = json!(true);
    }
    tool_use(ts, id, "Agent", input)
}

// ---- displayName ----

#[test]
fn display_name_from_registry() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0)]);
    std::fs::create_dir_all(env.root.join("sessions")).unwrap();
    std::fs::write(
        env.root.join("sessions/7.json"),
        json!({"pid":7,"sessionId":"s1","cwd":CWD,"name":"Nombre de registro","status":"busy"}).to_string(),
    )
    .unwrap();
    let s = session(&env.office(true));
    assert_eq!(s.display_name.as_deref(), Some("Nombre de registro"));
    assert_eq!(s.title, "Nombre de registro");
    assert_eq!(serde_json::to_value(&s).unwrap()["displayName"], "Nombre de registro");
}

#[test]
fn display_name_from_custom_title_then_agent_name() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[
            prompt(t0),
            json!({"type":"agent-name","agentName":"Agente X"}).to_string(),
            json!({"type":"last-prompt","lastPrompt":"PROMPT SECRETO"}).to_string(),
        ],
    );
    assert_eq!(session(&env.office(false)).display_name.as_deref(), Some("Agente X"));
    append(&env.main, &[json!({"type":"custom-title","customTitle":"Titulo custom"}).to_string()]);
    let s = session(&env.office(false));
    assert_eq!(s.display_name.as_deref(), Some("Titulo custom"));
}

#[test]
fn display_name_none_with_only_prompt_and_never_the_prompt() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[prompt(t0), json!({"type":"last-prompt","lastPrompt":"PROMPT SECRETO"}).to_string()],
    );
    let mut o = env.office(false);
    let s = session(&o);
    assert_eq!(s.display_name, None);
    assert!(s.title.contains("PROMPT SECRETO"), "title keeps its behavior: {}", s.title);
    assert!(serde_json::to_value(&s).unwrap()["displayName"].is_null());

    // a rename emits a delta, like title
    append(&env.main, &[json!({"type":"custom-title","customTitle":"Nuevo"}).to_string()]);
    let d = env.changed(&mut o, &env.main);
    assert_eq!(d.sessions_upserted.len(), 1);
    assert_eq!(d.sessions_upserted[0].display_name.as_deref(), Some("Nuevo"));
}

// ---- reports ----

#[test]
fn live_foreground_report_emits_one_event() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "fg", false)]);
    env.meta("a1", "fg");
    append(&env.sub("a1"), &[prompt(t0 + 1500)]);
    let mut o = env.office(false);

    append(&env.main, &[result(t0 + 4000, "fg", "TEXTO DEL INFORME")]);
    let d = env.changed(&mut o, &env.main);
    assert_eq!(d.reports.len(), 1, "{:?}", d.reports);
    let r = &d.reports[0];
    assert_eq!((r.session_id.as_str(), r.from_agent_id.as_str(), r.to_agent_id.as_str()), ("s1", "a1", "main"));
    assert_eq!(r.seq, 1);
    assert_eq!(r.at_ms, t0 + 4000);
}

#[test]
fn live_background_handback_reports_to_main() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "bg", true)]);
    env.meta("a1", "bg");
    append(&env.sub("a1"), &[prompt(t0 + 1500)]);
    let mut o = env.office(false);

    append(&env.sub("a1"), &[tool_use(t0 + 3000, "h1", "SubagentHandback", json!({"message":"TEXTO DEL INFORME"}))]);
    let d = env.changed(&mut o, &env.sub("a1"));
    assert_eq!(d.reports.len(), 1, "{:?}", d.reports);
    assert_eq!((d.reports[0].from_agent_id.as_str(), d.reports[0].to_agent_id.as_str()), ("a1", "main"));
}

#[test]
fn depth_two_report_goes_to_the_parent_subagent() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "fg1", false)]);
    env.meta("a1", "fg1");
    append(&env.sub("a1"), &[prompt(t0 + 1500), spawn(t0 + 2000, "fg2", false)]);
    env.meta("a2", "fg2");
    append(&env.sub("a2"), &[prompt(t0 + 2500)]);
    let mut o = env.office(false);

    append(&env.sub("a1"), &[result(t0 + 5000, "fg2", "informe profundo")]);
    let d = env.changed(&mut o, &env.sub("a1"));
    assert_eq!(d.reports.len(), 1, "{:?}", d.reports);
    assert_eq!((d.reports[0].from_agent_id.as_str(), d.reports[0].to_agent_id.as_str()), ("a2", "a1"));
}

#[test]
fn report_seq_rises_per_session() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "fg1", false), spawn(t0 + 1100, "fg2", false)]);
    env.meta("a1", "fg1");
    env.meta("a2", "fg2");
    append(&env.sub("a1"), &[prompt(t0 + 1500)]);
    append(&env.sub("a2"), &[prompt(t0 + 1500)]);
    let mut o = env.office(false);

    append(&env.main, &[result(t0 + 4000, "fg1", "uno")]);
    let d1 = env.changed(&mut o, &env.main);
    append(&env.main, &[result(t0 + 5000, "fg2", "dos")]);
    let d2 = env.changed(&mut o, &env.main);
    assert_eq!((d1.reports.len(), d2.reports.len()), (1, 1));
    assert_eq!((d1.reports[0].seq, d2.reports[0].seq), (1, 2));
}

#[test]
fn initial_scan_does_not_emit_old_reports() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "fg", false), result(t0 + 4000, "fg", "viejo")]);
    env.meta("a1", "fg");
    append(&env.sub("a1"), &[prompt(t0 + 1500)]);
    let mut o = env.office(false);
    let d = o.tick(now_ms() + 1000).unwrap_or_default();
    assert!(d.reports.is_empty(), "{:?}", d.reports);
    let d = o.poll(now_ms() + 2000).unwrap_or_default();
    assert!(d.reports.is_empty(), "{:?}", d.reports);

    // the first live report after the start is still seq 1
    append(&env.main, &[spawn(t0 + 5000, "fg2", false)]);
    env.meta("a2", "fg2");
    append(&env.sub("a2"), &[prompt(t0 + 5100)]);
    env.changed(&mut o, &env.sub("a2"));
    append(&env.main, &[result(t0 + 6000, "fg2", "nuevo")]);
    let d = env.changed(&mut o, &env.main);
    assert_eq!(d.reports.len(), 1, "{:?}", d.reports);
    assert_eq!(d.reports[0].seq, 1);
}

#[test]
fn report_json_has_ids_and_no_text() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0), spawn(t0 + 1000, "fg", false)]);
    env.meta("a1", "fg");
    append(&env.sub("a1"), &[prompt(t0 + 1500)]);
    let mut o = env.office(false);

    append(&env.main, &[result(t0 + 4000, "fg", "TEXTO-SECRETO-DEL-INFORME")]);
    let d = env.changed(&mut o, &env.main);
    let v = serde_json::to_value(&d.reports[0]).unwrap();
    let mut keys: Vec<&String> = v.as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["atMs", "fromAgentId", "seq", "sessionId", "toAgentId"]);
    assert!(!serde_json::to_string(&d).unwrap().contains("TEXTO-SECRETO"));

    // empty reports are omitted from the Delta JSON
    let empty = serde_json::to_value(Delta::default()).unwrap();
    assert!(empty.get("reports").is_none());
}
