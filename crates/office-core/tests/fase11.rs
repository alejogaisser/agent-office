//! Fase 1.1 core: finished subagents shown with real times and tokens, and the totals per role.
//! Synthetic transcripts in temp dirs only.
#![allow(dead_code)]
use office_core::{Activity, AgentView, Config, Office, ProcessProbe, SessionView};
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



const ARCH: &str = "software-architect";
const TESTER: &str = "software-test-engineer";
const CODER: &str = "software-engineer";

/// Main with recent life, so the session is kept.
fn live_main(env: &Env, real: i64) {
    append(&env.main, &[prompt(real - 60_000), tool_use(real - 10_000, "b0", "Bash", json!({"command":"ls"}))]);
}

/// An old, finished subagent: starts at `start`, reports `(in, out)` tokens, ends 3 minutes later.
/// The file time is set to its end. Returns (path, end).
fn old_sub(env: &Env, id: &str, ty: &str, start: i64, tokens: (u64, u64)) -> (PathBuf, i64) {
    let end = start + 3 * MIN;
    let p = env.sub(
        id,
        ty,
        &format!("tu_{id}"),
        1,
        json!({}),
        &[prompt(start), usage_msg(start + MIN, &format!("m_{id}"), tokens.0, tokens.1), end_turn(end)],
    );
    set_mtime(&p, end);
    (p, end)
}

fn agent<'a>(s: &'a SessionView, id: &str) -> &'a AgentView {
    s.agents.iter().find(|a| a.id == id).unwrap_or_else(|| panic!("agent {id} not shown"))
}

fn scan(env: &Env, cfg: impl FnOnce(&mut Config)) -> (Office, i64) {
    let real = now_ms();
    let mut c = Config { claude_dir: env.root.clone(), ..Config::default() };
    cfg(&mut c);
    let mut o = Office::new(c, Box::new(env.probe.clone()));
    o.initial_scan(real);
    (o, real)
}

#[test]
fn finished_sub_shown_gets_real_times_and_tokens() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    let start = real - 2 * HOUR;
    let (_, end) = old_sub(&env, "a1", ARCH, start, (1_000, 500));
    let (o, _) = scan(&env, |_| {});
    let s = session(&o);
    let a = agent(&s, "a1");
    assert_eq!(a.activity, Activity::Done);
    assert_eq!(a.started_at, start, "real start, not the scan time");
    assert_eq!(a.last_activity_at, end);
    assert_eq!(a.counted_tenths, 15_000, "1500 tokens");
}

#[test]
fn finished_sub_done_at_last_event() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    let (_, end) = old_sub(&env, "a1", ARCH, real - 2 * HOUR, (100, 50));
    let (o, _) = scan(&env, |_| {});
    let s = session(&o);
    let a = agent(&s, "a1");
    assert_eq!(a.activity_since, a.last_activity_at);
    assert_eq!(a.activity_since, end);
}

#[test]
fn finished_subs_parse_capped_by_max_done_shown() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    for i in 0..10i64 {
        old_sub(&env, &format!("a{i:02}"), ARCH, real - 3 * HOUR + i * 5 * MIN, (1_000 * (i as u64 + 1), 500));
    }
    let (o, _) = scan(&env, |_| {});
    let s = session(&o);
    assert_eq!(s.archived_done, 2);
    let shown: Vec<&AgentView> = s.agents.iter().filter(|a| a.id != "main").collect();
    assert_eq!(shown.len(), 8);
    assert!(shown.iter().all(|a| a.counted_tenths > 0 && !a.tokens.partial), "the 8 newest are parsed");
    let rt = s.role_totals.iter().find(|r| r.key == ARCH).expect("role total");
    assert_eq!(rt.calls, 10);
    assert!(rt.tokens_partial, "the 2 archived ones were not read");
}

#[test]
fn unparsed_start_is_first_timestamp() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    for i in 0..3i64 {
        old_sub(&env, &format!("a{i}"), ARCH, real - 3 * HOUR + i * 10 * MIN, (1_000, 500));
    }
    let (o, _) = scan(&env, |c| c.max_done_shown = 1);
    let s = session(&o);
    let rt = s.role_totals.iter().find(|r| r.key == ARCH).expect("role total");
    assert_eq!(rt.calls, 3);
    // Only the parsed one adds its 3 minutes: unread archived instances count as calls, not time (plan rev. 14)
    assert_eq!(rt.done_worked_ms, 3 * MIN);
    assert_eq!(s.archived_done, 2);
}

#[test]
fn unparsed_start_ignores_stale_head_timestamp() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    env.registry(4242, "busy", real - HOUR);
    // three just-created subagents whose first line carries a timestamp hours old; with a zero window
    // all are outside it, and only the newest is parsed (the other two are archived, unparsed)
    for i in 0..3i64 {
        let old = real - 5 * HOUR;
        env.sub(
            &format!("a{i}"),
            ARCH,
            &format!("tu{i}"),
            1,
            json!({}),
            &[prompt(old), usage_msg(old + MIN, &format!("m{i}"), 1_000, 500), end_turn(old + 3 * MIN)],
        );
    }
    std::thread::sleep(std::time::Duration::from_millis(20));
    let (o, _) = scan(&env, |c| {
        c.max_done_shown = 1;
        c.active_window_minutes = 0;
    });
    let s = session(&o);
    let rt = s.role_totals.iter().find(|r| r.key == ARCH).expect("role total");
    assert_eq!(rt.calls, 3);
    assert_eq!(s.archived_done, 2);
    // the parsed one counts its 3 minutes; each unparsed one starts at its file birth (about now, <= mtime),
    // not at the hours-old head timestamp: a few ms, not 5 hours
    assert!(rt.done_worked_ms >= 3 * MIN && rt.done_worked_ms < 4 * MIN, "done_worked_ms = {}", rt.done_worked_ms);
}

#[test]
fn done_parse_respects_byte_budget() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    let pad = "x".repeat(300);
    let mut firsts = Vec::new();
    for i in 0..6i64 {
        let start = real - 3 * HOUR + i * 10 * MIN;
        firsts.push(start);
        let mut lines = vec![prompt(start)];
        for k in 0..40 {
            lines.push(
                json!({"type":"user","timestamp":iso(start + 1_000 + k),"message":{"role":"user","content":pad}}).to_string(),
            );
        }
        lines.push(usage_msg(start + MIN, &format!("m{i}"), 1_000, 500));
        lines.push(end_turn(start + 3 * MIN));
        let p = env.sub(&format!("a{i}"), ARCH, &format!("tu{i}"), 1, json!({}), &lines);
        set_mtime(&p, start + 3 * MIN);
    }
    let (o, _) = scan(&env, |c| {
        c.max_initial_read_bytes = 4096;
        c.max_done_shown = 6;
    });
    let s = session(&o);
    let parsed: Vec<&AgentView> = s.agents.iter().filter(|a| a.id != "main" && a.counted_tenths > 0).collect();
    assert_eq!(parsed.len(), 4, "16 KiB of budget buys 4 reads of 4 KiB");
    for i in [0usize, 1] {
        let a = agent(&s, &format!("a{i}"));
        assert_eq!(a.counted_tenths, 0);
        assert!(a.tokens.partial);
        assert_eq!(a.started_at, firsts[i], "first timestamp of the file");
        assert_eq!(a.activity, Activity::Done);
    }
}

#[test]
fn unparsed_start_falls_back_never_now() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    let big = "y".repeat(20 * 1024);
    for i in 0..5i64 {
        let end = real - 3 * HOUR + i * 10 * MIN;
        let lines = vec![
            json!({"type":"user","timestamp":iso(end - MIN),"message":{"role":"user","content":big}}).to_string(),
            usage_msg(end - 30_000, &format!("m{i}"), 1_000, 500),
            end_turn(end),
        ];
        let p = env.sub(&format!("a{i}"), ARCH, &format!("tu{i}"), 1, json!({}), &lines);
        set_mtime(&p, end);
    }
    let (o, real) = scan(&env, |c| c.max_initial_read_bytes = 4096);
    let s = session(&o);
    let a = agent(&s, "a0");
    assert_eq!(a.counted_tenths, 0, "the oldest was left out of the budget");
    assert!(a.started_at <= a.last_activity_at, "never after its file time");
    assert!(a.started_at < real - HOUR, "never now");
    assert_eq!(a.started_at, a.last_activity_at, "no complete line in 16 KiB: the file time");
}

#[test]
fn role_totals_count_all_instances() {
    let env = Env::new();
    let real = now_ms();
    live_main(&env, real);
    old_sub(&env, "t1", TESTER, real - 4 * HOUR, (1_000, 500));
    old_sub(&env, "t2", TESTER, real - 3 * HOUR, (2_000, 500));
    old_sub(&env, "c1", CODER, real - 2 * HOUR, (100, 50));
    // a live one, still working
    env.sub("t3", TESTER, "tu_t3", 1, json!({}), &[prompt(real - 20_000), usage_msg(real - 10_000, "m_t3", 100, 50)]);
    let (o, _) = scan(&env, |_| {});
    let s = session(&o);
    let keys: Vec<&str> = s.role_totals.iter().map(|r| r.key.as_str()).collect();
    assert_eq!(keys, vec![CODER, TESTER], "ordered by key");
    let t = s.role_totals.iter().find(|r| r.key == TESTER).unwrap();
    assert_eq!(t.calls, 3);
    assert_eq!(t.done_worked_ms, 6 * MIN, "only the finished ones");
    assert_eq!(t.counted_tenths, 15_000 + 25_000 + 1_500);
    let c = s.role_totals.iter().find(|r| r.key == CODER).unwrap();
    assert_eq!(c.calls, 1);
    let v = serde_json::to_value(&s).unwrap();
    assert!(v.get("roleTotals").is_some());

    // no subagents: the field is not serialized
    let env2 = Env::new();
    live_main(&env2, now_ms());
    let (o2, _) = scan(&env2, |_| {});
    let v2 = serde_json::to_value(session(&o2)).unwrap();
    assert!(v2.get("roleTotals").is_none());
}
