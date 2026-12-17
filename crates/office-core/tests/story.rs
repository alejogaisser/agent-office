//! Fase 1 story events: order and numbering, rebuilt after a restart, no text, first look is not live,
//! background acknowledgements, subagents that launch subagents, token milestones. Synthetic data only.
#![allow(dead_code)]
use office_core::story::{milestone_at, StoryEvent, StoryKind, StoryView};
use office_core::{Config, Delta, Office, ProcessProbe, SessionView};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Probe(Arc<Mutex<HashSet<u32>>>);
impl ProcessProbe for Probe {
    fn is_alive(&self, pid: u32, _: Option<u64>) -> bool {
        self.0.lock().unwrap().contains(&pid)
    }
}

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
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
fn tool_use(ts: i64, id: &str, name: &str, input: Value) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":{"id":format!("m_{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
    .to_string()
}
fn result(ts: i64, id: &str, content: Value) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":id,"content":content}]}})
    .to_string()
}
fn end_turn(ts: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":format!("m_end{ts}"),"stop_reason":"end_turn",
        "content":[{"type":"text","text":"ok"}]}})
    .to_string()
}
/// An assistant message that reports `input`+`output` tokens (counted as is).
fn usage_msg(ts: i64, id: &str, input: u64, output: u64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"stop_reason":"tool_use",
        "usage":{"input_tokens":input,"output_tokens":output,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},
        "content":[{"type":"text","text":"x"}]}})
    .to_string()
}
fn stop_hook(ts: i64) -> String {
    json!({"type":"system","subtype":"stop_hook_summary","timestamp":iso(ts)}).to_string()
}
fn ask(ts: i64, id: &str) -> String {
    tool_use(
        ts,
        id,
        "AskUserQuestion",
        json!({"questions":[{"question":"Which?","header":"H","multiSelect":false,"options":[{"label":"a","description":"a"},{"label":"b","description":"b"}]}]}),
    )
}
fn handback_line(ts: i64, id: &str) -> String {
    tool_use(ts, id, "SubagentHandback", json!({"message":"done"}))
}
/// Lines the desktop app appends when it reopens a session: no timestamp at all.
fn metadata_lines() -> Vec<String> {
    let sid = "s1";
    vec![
        json!({"type":"last-prompt","lastPrompt":"x","sessionId":sid}).to_string(),
        json!({"type":"custom-title","customTitle":"Sim","sessionId":sid}).to_string(),
        json!({"type":"relocated","relocatedCwd":CWD,"sessionId":sid}).to_string(),
        json!({"type":"agent-name","agentName":"Sim","sessionId":sid}).to_string(),
        json!({"type":"atis-latch","atis":"","sessionId":sid}).to_string(),
        json!({"type":"bridge-session","sessionId":sid,"lastSequenceNum":0}).to_string(),
        json!({"type":"api-request-route","provider":"anthropic","sessionId":sid}).to_string(),
    ]
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

fn set_mtime(p: &Path, ms: i64) {
    filetime::set_file_mtime(p, filetime::FileTime::from_unix_time(ms.div_euclid(1000), (ms.rem_euclid(1000) * 1_000_000) as u32))
        .unwrap();
}

fn mtime(p: &Path) -> i64 {
    std::fs::metadata(p).unwrap().modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
    probe: Probe,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--q/s1.jsonl");
        Env { _tmp: tmp, root, main, probe: Probe::default() }
    }

    fn registry(&self, pid: u32, status: &str, started_at: i64) {
        std::fs::create_dir_all(self.root.join("sessions")).unwrap();
        std::fs::write(
            self.root.join("sessions").join(format!("{pid}.json")),
            json!({"pid":pid,"sessionId":"s1","cwd":CWD,"status":status,"startedAt":started_at}).to_string(),
        )
        .unwrap();
        self.probe.0.lock().unwrap().insert(pid);
    }

    fn office(&self) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        Office::new(cfg, Box::new(self.probe.clone()))
    }

    fn sub_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"))
    }

    /// Writes a subagent's meta file and transcript lines.
    fn sub(&self, id: &str, agent_type: &str, tool_use_id: &str, depth: u64, extra_meta: Value, lines: &[String]) -> PathBuf {
        let p = self.sub_path(id);
        let mut meta = json!({"agentType":agent_type,"toolUseId":tool_use_id,"spawnDepth":depth});
        if let (Some(m), Some(e)) = (meta.as_object_mut(), extra_meta.as_object()) {
            m.extend(e.clone());
        }
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p.with_file_name(format!("agent-{id}.meta.json")), meta.to_string()).unwrap();
        append(&p, lines);
        p
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

fn has_session(o: &Office) -> bool {
    o.snapshot().sessions.iter().any(|s| s.id == "s1")
}

fn changed(o: &mut Office, paths: &[&Path], now: i64) -> Delta {
    let v: Vec<PathBuf> = paths.iter().map(|p| p.to_path_buf()).collect();
    o.on_paths_changed(&v, now).unwrap_or_default()
}

fn kind_of(e: &StoryEvent) -> String {
    serde_json::to_value(e).unwrap()["kind"].as_str().unwrap().to_string()
}

fn kinds(v: &StoryView) -> Vec<String> {
    v.entries.iter().map(kind_of).collect()
}

fn story(o: &Office) -> StoryView {
    o.story("s1").expect("story of s1")
}

/// Main launches an architect (foreground) that returns, then a coder (no `run_in_background`) that goes to
/// the background by itself and hands back. Returns the main path, and the times used.
struct Script {
    env: Env,
    t0: i64,
}

impl Script {
    fn new() -> Script {
        let env = Env::new();
        let t0 = now_ms() - 10 * MIN;
        Script { env, t0 }
    }
}

#[test]
fn story_order_and_seq() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    append(&env.main, &[prompt(t0)]);
    let mut o = env.office();
    o.initial_scan(real);
    let mut live: Vec<StoryEvent> = Vec::new();
    // Main launches the architect, which returns
    append(&env.main, &[tool_use(t0 + 1_000, "tA", "Agent", json!({"subagent_type":"software-architect","description":"d"}))]);
    let a = env.sub("a1", "software-architect", "tA", 1, json!({}), &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "x", "Read", json!({"file_path":"a"}))]);
    live.extend(changed(&mut o, &[&env.main, &a], real).story);
    append(&env.main, &[result(t0 + 9_000, "tA", json!("plan done"))]);
    live.extend(changed(&mut o, &[&env.main], real).story);
    // Main launches the coder in the background; the ack is not a report
    append(&env.main, &[tool_use(t0 + 10_000, "tC", "Agent", json!({"subagent_type":"software-engineer","description":"c"}))]);
    let c = env.sub("c1", "software-engineer", "tC", 1, json!({"requestShape":"background"}), &[prompt(t0 + 10_500), tool_use(t0 + 11_000, "y", "Read", json!({"file_path":"a"}))]);
    live.extend(changed(&mut o, &[&env.main, &c], real).story);
    append(&env.main, &[result(t0 + 12_000, "tC", json!("Async agent launched successfully."))]);
    live.extend(changed(&mut o, &[&env.main], real).story);
    // the coder hands back, Main asks and ends its turn
    append(&c, &[handback_line(t0 + 20_000, "h1")]);
    live.extend(changed(&mut o, &[&c], real).story);
    append(&env.main, &[ask(t0 + 21_000, "q1"), result(t0 + 22_000, "q1", json!("a")), end_turn(t0 + 23_000), stop_hook(t0 + 23_100)]);
    live.extend(changed(&mut o, &[&env.main], real).story);

    let v = story(&o);
    assert_eq!(
        kinds(&v),
        ["delegated", "handback", "delegated", "handback", "question", "turnEnded"].map(String::from)
    );
    let seqs: Vec<u64> = v.entries.iter().map(|e| e.seq).collect();
    assert_eq!(seqs, vec![1, 2, 3, 4, 5, 6]);
    assert_eq!(live, v.entries, "what went out live is exactly the history, once each");
    match &v.entries[0].kind {
        StoryKind::Delegated { from_agent_id, to_agent_id, to_role } => {
            assert_eq!((from_agent_id.as_str(), to_agent_id.as_deref()), ("main", Some("a1")));
            assert_eq!(to_role, &office_core::roles::role_for(Some("software-architect"), false).key);
        }
        other => panic!("{other:?}"),
    }
    match &v.entries[1].kind {
        StoryKind::Handback { from_agent_id, to_agent_id, worked_ms } => {
            assert_eq!((from_agent_id.as_str(), to_agent_id.as_str()), ("a1", "main"));
            assert_eq!(*worked_ms, Some(9_000 - 1_500));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(session(&o).story_rev, 6);
}

#[test]
fn story_rebuilt_after_restart() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    append(&env.main, &[prompt(t0)]);
    let mut o = env.office();
    o.initial_scan(real);
    append(&env.main, &[tool_use(t0 + 1_000, "tA", "Agent", json!({"subagent_type":"software-architect","description":"d"}))]);
    let a = env.sub("a1", "software-architect", "tA", 1, json!({}), &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "x", "Read", json!({"file_path":"a"}))]);
    changed(&mut o, &[&env.main, &a], real);
    append(&env.main, &[result(t0 + 9_000, "tA", json!("done")), end_turn(t0 + 10_000), stop_hook(t0 + 10_100)]);
    changed(&mut o, &[&env.main], real);
    let live = story(&o);
    assert_eq!(live.entries.len(), 3);
    let mut again = env.office();
    again.initial_scan(real);
    assert_eq!(story(&again), live, "a restart rebuilds the same history");
    // two different processes read the same thing
    let mut third = env.office();
    third.initial_scan(real);
    assert_eq!(serde_json::to_string(&story(&third)).unwrap(), serde_json::to_string(&story(&again)).unwrap());
}

#[test]
fn story_no_text_fields() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    append(
        &env.main,
        &[
            prompt(t0),
            tool_use(t0 + 1_000, "tA", "Agent", json!({"subagent_type":"software-architect","description":"SUBJ-secret description","prompt":"SUBJ-secret prompt"})),
        ],
    );
    env.sub("a1", "software-architect", "tA", 1, json!({"description":"SUBJ-meta"}), &[prompt(t0 + 1_500)]);
    append(&env.main, &[result(t0 + 9_000, "tA", json!("SUBJ-secret report text")), ask(t0 + 9_500, "q1"), end_turn(t0 + 10_000)]);
    let mut o = env.office();
    o.initial_scan(real);
    let v = story(&o);
    assert!(v.entries.len() >= 3);
    let json = serde_json::to_string(&v).unwrap();
    assert!(!json.contains("SUBJ"), "{json}");
    // keys: only ids, kinds and numbers
    let allowed: HashSet<&str> = [
        "entries", "partial", "sessionId", "seq", "atMs", "kind", "fromAgentId", "toAgentId", "toRole", "workedMs",
        "agentId", "countedTokens", "elapsedMs", "sessionElapsedMs", "resetsAt",
    ]
    .into_iter()
    .collect();
    fn walk(v: &Value, allowed: &HashSet<&str>) {
        match v {
            Value::Object(m) => {
                for (k, x) in m {
                    assert!(allowed.contains(k.as_str()), "unexpected key {k}");
                    walk(x, allowed);
                }
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, allowed)),
            _ => {}
        }
    }
    walk(&serde_json::to_value(&v).unwrap(), &allowed);
}

#[test]
fn story_first_look_not_live() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    std::fs::create_dir_all(env.root.join("projects")).unwrap();
    let mut o = env.office();
    o.initial_scan(real);
    // the session appears while the app runs: its history is not news
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "tA", "Agent", json!({"subagent_type":"software-architect","description":"d"})), ask(t0 + 2_000, "q1")]);
    let d = changed(&mut o, &[&env.main], real);
    assert!(d.sessions_upserted.iter().any(|x| x.id == "s1"));
    assert!(d.story.is_empty(), "first look: no live story");
    assert_eq!(story(&o).entries.len(), 2, "but the history is there");
    assert_eq!(session(&o).story_rev, 2);
    // the next event is live
    append(&env.main, &[result(t0 + 2_500, "tA", json!("ok")), result(t0 + 3_000, "q1", json!("a")), end_turn(t0 + 4_000)]);
    let d = changed(&mut o, &[&env.main], real);
    assert_eq!(d.story.iter().map(kind_of).collect::<Vec<_>>(), ["handback".to_string(), "turnEnded".to_string()]);
    // and it is not repeated
    assert!(changed(&mut o, &[&env.main], real).story.is_empty());
}

#[test]
fn story_bg_ack_not_handback() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "tC", "Agent", json!({"subagent_type":"software-engineer","description":"c"}))]);
    let c = env.sub("c1", "software-engineer", "tC", 1, json!({"requestShape":"background"}), &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "x", "Read", json!({"file_path":"a"}))]);
    let mut o = env.office();
    o.initial_scan(real);
    append(&env.main, &[result(t0 + 3_000, "tC", json!([{"type":"text","text":"Async agent launched successfully."}]))]);
    changed(&mut o, &[&env.main], real);
    assert_eq!(kinds(&story(&o)), ["delegated".to_string()], "the ack is not a handback");
    append(&c, &[handback_line(t0 + 8_000, "h1")]);
    changed(&mut o, &[&c], real);
    let v = story(&o);
    assert_eq!(kinds(&v).iter().filter(|k| *k == "handback").count(), 1);
    // a restart sees the same
    let mut again = env.office();
    again.initial_scan(real);
    assert_eq!(kinds(&story(&again)), kinds(&v));
}

#[test]
fn story_sub_spawns_sub() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "tC", "Agent", json!({"subagent_type":"software-engineer","description":"c"}))]);
    let c = env.sub(
        "c1",
        "software-engineer",
        "tC",
        1,
        json!({}),
        &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "tT", "Agent", json!({"subagent_type":"software-test-engineer","description":"t"}))],
    );
    let t = env.sub("t1", "software-test-engineer", "tT", 2, json!({}), &[prompt(t0 + 2_500), tool_use(t0 + 3_000, "x", "Read", json!({"file_path":"a"}))]);
    let mut o = env.office();
    o.initial_scan(real);
    append(&c, &[result(t0 + 7_000, "tT", json!("tests pass"))]);
    changed(&mut o, &[&c, &t], real);
    let v = story(&o);
    assert_eq!(kinds(&v), ["delegated", "delegated", "handback"].map(String::from));
    match &v.entries[1].kind {
        StoryKind::Delegated { from_agent_id, to_agent_id, .. } => {
            assert_eq!((from_agent_id.as_str(), to_agent_id.as_deref()), ("c1", Some("t1")));
        }
        other => panic!("{other:?}"),
    }
    match &v.entries[2].kind {
        StoryKind::Handback { from_agent_id, to_agent_id, worked_ms } => {
            assert_eq!((from_agent_id.as_str(), to_agent_id.as_str()), ("t1", "c1"));
            assert_eq!(*worked_ms, Some(7_000 - 2_500));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn story_milestones_thresholds() {
    assert_eq!(milestone_at(49_999), 0);
    assert_eq!(milestone_at(50_000), 50_000);
    assert_eq!(milestone_at(249_999), 100_000);
    assert_eq!(milestone_at(999_999), 500_000);
    assert_eq!(milestone_at(1_000_000), 1_000_000);
    assert_eq!(milestone_at(2_999_999), 2_000_000);
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    // a subagent: 30 k, then 60 k (50 k), then 130 k (100 k), 300 k (250 k), 1.2 M (1 M, skipping 500 k), 2.4 M (2 M)
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "tC", "Agent", json!({"subagent_type":"software-engineer","description":"c"}))]);
    let mut lines = vec![prompt(t0 + 1_500)];
    let steps: [(u64, u64); 6] = [(30_000, 0), (30_000, 0), (70_000, 0), (170_000, 0), (900_000, 0), (1_200_000, 0)];
    for (i, (out, _)) in steps.iter().enumerate() {
        lines.push(usage_msg(t0 + 2_000 + i as i64 * 1_000, &format!("m{i}"), 0, *out));
    }
    env.sub("c1", "software-engineer", "tC", 1, json!({}), &lines);
    let mut o = env.office();
    o.initial_scan(real);
    let marks: Vec<(u64, i64)> = story(&o)
        .entries
        .iter()
        .filter_map(|e| match &e.kind {
            StoryKind::Milestone { agent_id, counted_tokens, elapsed_ms } => {
                assert_eq!(agent_id, "c1");
                Some((*counted_tokens, *elapsed_ms))
            }
            _ => None,
        })
        .collect();
    assert_eq!(marks.iter().map(|m| m.0).collect::<Vec<_>>(), vec![50_000, 100_000, 250_000, 1_000_000, 2_000_000]);
    // elapsed: from the subagent's first event to the message that crossed it
    assert_eq!(marks[0].1, (2_000 + 1_000) - 1_500);
}

#[test]
fn story_turn_ended_elapsed() {
    let s = Script::new();
    let (env, t0) = (&s.env, s.t0);
    let real = now_ms();
    env.registry(7, "idle", t0 - 5 * MIN);
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "r1", "Read", json!({"file_path":"a"})), result(t0 + 2_000, "r1", json!("x")), end_turn(t0 + 90_000)]);
    let mut o = env.office();
    o.initial_scan(real);
    let v = story(&o);
    assert_eq!(kinds(&v), ["turnEnded".to_string()]);
    match &v.entries[0].kind {
        StoryKind::TurnEnded { session_elapsed_ms } => assert_eq!(*session_elapsed_ms, 90_000 + 5 * MIN),
        other => panic!("{other:?}"),
    }
    assert_eq!(v.entries[0].at_ms, t0 + 90_000);
}
