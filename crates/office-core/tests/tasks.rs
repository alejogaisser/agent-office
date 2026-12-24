//! S20 core: step list (desktop `update_plan`, `TodoWrite`/Task tools, subagent fallback),
//! counted tokens. Synthetic transcripts in temp dirs only; invented step text.
use office_core::reducer::classify;
use office_core::tasks::TaskBoard;
use office_core::{Activity, Config, Delta, Office, ProcessProbe, SessionView, TaskSource, TaskStatus, Tokens};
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
const PLAN: &str = "mcp__ccd_turn__update_plan";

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
fn error_result(ts: i64, id: &str, text: &str) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":id,"is_error":true,"content":text}]}})
    .to_string()
}
/// A result that carries `toolUseResult.task` like a real `TaskCreate` does.
fn created(ts: i64, id: &str, task_id: Value, subject: &str) -> String {
    json!({"type":"user","timestamp":iso(ts),"toolUseResult":{"task":{"id":task_id,"subject":subject}},
        "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":id,"content":"Task created"}]}})
    .to_string()
}
fn usage_msg(ts: i64, id: &str, input: u64, output: u64, cache_read: u64, cache_write: u64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"stop_reason":"end_turn","content":[],
        "usage":{"input_tokens":input,"output_tokens":output,"cache_read_input_tokens":cache_read,
                 "cache_creation_input_tokens":cache_write}}})
    .to_string()
}
fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

fn items(list: &[(&str, &str)]) -> Value {
    Value::Array(list.iter().map(|(c, s)| json!({"content":c,"status":s})).collect())
}
fn plan_call(ts: i64, id: &str, input: Value) -> String {
    tool_use(ts, id, PLAN, input)
}
fn five(first: &str) -> Value {
    json!({"items": items(&[("S-1",first),("S-2","pending"),("S-3","pending"),("S-4","pending"),("S-5","pending")]),
           "intro":"texto de intro","scope":"global"})
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
    max_done: Option<u32>,
}
impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--sim/s1.jsonl");
        Env { _tmp: tmp, root, main, max_done: None }
    }
    fn sub(&self, agent: &str) -> PathBuf {
        self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.jsonl"))
    }
    fn meta(&self, agent: &str, tool_use_id: &str, description: &str) {
        let p = self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.meta.json"));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let m = json!({"agentType":"software-engineer","description":description,"toolUseId":tool_use_id});
        std::fs::write(p, m.to_string()).unwrap();
    }
    fn office(&self) -> Office {
        let mut cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        if let Some(m) = self.max_done {
            cfg.max_done_shown = m;
        }
        let mut o = Office::new(cfg, Box::new(Probe(false)));
        o.initial_scan(now_ms());
        o
    }
    fn changed(&self, o: &mut Office, p: &Path) -> Delta {
        o.on_paths_changed(&[p.to_path_buf()], now_ms()).unwrap_or_default()
    }
    /// Main writes a prompt and `lines`, then the office scans.
    fn main_office(&self, lines: Vec<String>) -> Office {
        let mut all = vec![prompt(now_ms() - 60_000)];
        all.extend(lines);
        append(&self.main, &all);
        self.office()
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

fn spawn(ts: i64, id: &str) -> String {
    tool_use(ts, id, "Agent", json!({"subagent_type":"software-engineer","description":"d"}))
}

/// Main launches `n` subagents `a1..an` (descriptions `SUBJ-i`); the first `returned` come back.
fn with_subagents(env: &Env, n: usize, returned: usize) {
    let t0 = now_ms() - 120_000;
    append(&env.main, &[prompt(t0)]);
    for i in 1..=n {
        append(&env.main, &[spawn(t0 + i as i64 * 1000, &format!("fg{i}"))]);
        env.meta(&format!("a{i}"), &format!("fg{i}"), &format!("SUBJ-{i}"));
        append(&env.sub(&format!("a{i}")), &[prompt(t0 + i as i64 * 1000 + 500)]);
    }
    for i in 1..=returned {
        append(&env.main, &[result(t0 + 20_000 + i as i64, &format!("fg{i}"), "listo")]);
    }
}

fn three_tasks(t: i64) -> Vec<String> {
    let mut lines = Vec::new();
    for i in 1..=3 {
        lines.push(tool_use(t + i * 10, &format!("c{i}"), "TaskCreate", json!({"subject":format!("SUBJ-{i}")})));
        lines.push(created(t + i * 10 + 5, &format!("c{i}"), json!(i.to_string()), "x"));
    }
    lines
}

// ---- TodoWrite ----

#[test]
fn todo_write_counts_and_percent() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let todos = json!([
        {"content":"T-1","status":"completed","activeForm":"Haciendo 1"},
        {"content":"T-2","status":"completed"},
        {"content":"T-3","status":"in_progress","activeForm":"Haciendo 3"},
        {"content":"T-4","status":"pending"},
        {"content":"T-5","status":"weird"}
    ]);
    let o = env.main_office(vec![tool_use(t, "w1", "TodoWrite", json!({"todos":todos}))]);
    let tl = session(&o).tasks.expect("tasks");
    assert_eq!(tl.source, TaskSource::Todo);
    assert_eq!((tl.total, tl.completed, tl.in_progress, tl.percent, tl.more), (5, 2, 1, 40, 0));
    assert_eq!(tl.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["1", "2", "3", "4", "5"]);
    assert_eq!(tl.items[0].subject.as_deref(), Some("T-1"));
    assert_eq!(tl.items[2].active_form.as_deref(), Some("Haciendo 3"));
    assert_eq!(tl.items[2].status, TaskStatus::InProgress);
    assert_eq!(tl.items[4].status, TaskStatus::Pending);
    assert!(!tl.partial);
}

#[test]
fn todo_write_replaces_list() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("A","pending"),("B","pending"),("C","pending")])})),
        tool_use(t + 1000, "w2", "TodoWrite", json!({"todos": items(&[("X","completed"),("Y","pending")])})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.total, tl.completed, tl.percent), (2, 1, 50));
    assert_eq!(tl.items[0].subject.as_deref(), Some("X"));
}

#[test]
fn todo_write_empty_is_none() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![tool_use(t, "w1", "TodoWrite", json!({"todos": []}))]);
    assert!(session(&o).tasks.is_none());
}

#[test]
fn todo_write_from_subagent_ignored() {
    let env = Env::new();
    with_subagents(&env, 1, 0);
    let t = now_ms() - 30_000;
    append(&env.sub("a1"), &[tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("N-1","completed"),("N-2","pending")])}))]);
    let tl = session(&env.office()).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Subagents);
    assert_eq!(tl.total, 1);
}

// ---- Task tools ----

#[test]
fn task_create_with_tool_use_result() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        tool_use(t, "c1", "TaskCreate", json!({"subject":"SUBJ-A","activeForm":"Haciendo A"})),
        created(t + 100, "c1", json!("7"), "SUBJ-A"),
        tool_use(t + 200, "c2", "TaskCreate", json!({"subject":"SUBJ-B"})),
        created(t + 300, "c2", json!(8), "SUBJ-B"),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Tasks);
    assert_eq!(tl.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["7", "8"]);
    assert_eq!(tl.items[0].subject.as_deref(), Some("SUBJ-A"));
    assert_eq!(tl.items[0].active_form.as_deref(), Some("Haciendo A"));
    assert_eq!((tl.total, tl.completed, tl.percent), (2, 0, 0));
    assert!(!tl.partial);
}

#[test]
fn task_create_text_fallback() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        tool_use(t, "c1", "TaskCreate", json!({"subject":"SUBJ-A"})),
        result(t + 100, "c1", "Task #12 created successfully: SUBJ-A"),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items.len(), 1);
    assert_eq!(tl.items[0].id, "12");
    assert_eq!(tl.items[0].subject.as_deref(), Some("SUBJ-A"));
}

#[test]
fn task_create_two_results_use_text_fallback() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let two = json!({"type":"user","timestamp":iso(t + 100),"toolUseResult":{"task":{"id":"99","subject":"x"}},
        "message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"c1","content":"Task #4 created"},
            {"type":"tool_result","tool_use_id":"zz","content":"otro"}]}})
    .to_string();
    let o = env.main_office(vec![tool_use(t, "c1", "TaskCreate", json!({"subject":"SUBJ-A"})), two]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items[0].id, "4");
}

#[test]
fn task_create_error_ignored() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        tool_use(t, "c1", "TaskCreate", json!({"subject":"SUBJ-A"})),
        error_result(t + 100, "c1", "Failed to create task #5"),
    ]);
    assert!(session(&o).tasks.is_none());
}

#[test]
fn task_update_aliases() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let mut lines = three_tasks(t);
    lines.push(tool_use(t + 100, "u1", "TaskUpdate", json!({"taskId":"1","status":"completed"})));
    lines.push(tool_use(t + 110, "u2", "TaskUpdate", json!({"id":2,"status":"in_progress","activeForm":"Haciendo 2"})));
    lines.push(tool_use(t + 120, "u3", "TaskUpdate", json!({"task_id":"3","active_form":"Haciendo 3","subject":"SUBJ-3b"})));
    let tl = session(&env.main_office(lines)).tasks.unwrap();
    assert_eq!(tl.items[0].status, TaskStatus::Completed);
    assert_eq!(tl.items[1].status, TaskStatus::InProgress);
    assert_eq!(tl.items[1].active_form.as_deref(), Some("Haciendo 2"));
    assert_eq!(tl.items[2].active_form.as_deref(), Some("Haciendo 3"));
    assert_eq!(tl.items[2].subject.as_deref(), Some("SUBJ-3b"));
    assert_eq!((tl.completed, tl.in_progress, tl.percent), (1, 1, 33));
}

#[test]
fn task_update_deleted_removes() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let mut lines = three_tasks(t);
    lines.push(tool_use(t + 100, "u1", "TaskUpdate", json!({"taskId":"2","status":"deleted"})));
    let tl = session(&env.main_office(lines)).tasks.unwrap();
    assert_eq!(tl.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["1", "3"]);
    assert_eq!(tl.total, 2);
}

#[test]
fn task_update_unknown_status_ignored() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let mut lines = three_tasks(t);
    lines.push(tool_use(t + 100, "u1", "TaskUpdate", json!({"taskId":"1","status":"blocked"})));
    let tl = session(&env.main_office(lines)).tasks.unwrap();
    assert_eq!(tl.items[0].status, TaskStatus::Pending);
    assert_eq!(tl.total, 3);
}

#[test]
fn task_update_unknown_id_placeholder_partial() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![tool_use(t, "u1", "TaskUpdate", json!({"taskId":"9","status":"completed"}))]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items.len(), 1);
    assert_eq!(tl.items[0].id, "9");
    assert!(tl.items[0].subject.is_none());
    assert_eq!(tl.items[0].status, TaskStatus::Completed);
    assert!(tl.partial);
    assert_eq!(tl.percent, 100);
}

#[test]
fn task_update_from_subagent_applies() {
    let env = Env::new();
    let t = now_ms() - 60_000;
    let mut lines = vec![spawn(t - 5000, "fg1")];
    lines.extend(three_tasks(t));
    append(&env.main, &[prompt(t - 10_000)]);
    append(&env.main, &lines);
    env.meta("a1", "fg1", "SUBJ-W");
    append(
        &env.sub("a1"),
        &[prompt(t - 4000), tool_use(t + 200, "u1", "TaskUpdate", json!({"taskId":"2","status":"completed"}))],
    );
    let tl = session(&env.office()).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Tasks);
    assert_eq!(tl.items[1].status, TaskStatus::Completed);
    assert_eq!(tl.completed, 1);
}

#[test]
fn latest_source_wins() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    append(&env.main, &[prompt(t - 1000)]);
    append(&env.main, &[tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("A","pending")])}))]);
    let mut o = env.office();
    assert_eq!(session(&o).tasks.unwrap().source, TaskSource::Todo);
    append(
        &env.main,
        &[tool_use(t + 100, "c1", "TaskCreate", json!({"subject":"SUBJ-1"})), created(t + 200, "c1", json!("1"), "x")],
    );
    env.changed(&mut o, &env.main);
    assert_eq!(session(&o).tasks.unwrap().source, TaskSource::Tasks);
    append(&env.main, &[tool_use(t + 300, "w2", "TodoWrite", json!({"todos": items(&[("B","completed")])}))]);
    env.changed(&mut o, &env.main);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Todo);
    assert_eq!(tl.percent, 100);
}

#[test]
fn caps_items_and_more() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let list: Vec<Value> = (1..=60)
        .map(|i| json!({"content":format!("S-{i}"),"status":if i <= 30 { "completed" } else { "pending" }}))
        .collect();
    let o = env.main_office(vec![tool_use(t, "w1", "TodoWrite", json!({"todos":list}))]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items.len(), 50);
    assert_eq!(tl.more, 10);
    assert_eq!((tl.total, tl.completed, tl.percent), (60, 30, 50));
}

#[test]
fn subject_truncated_120() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        tool_use(t, "c1", "TaskCreate", json!({"subject":"x".repeat(300),"activeForm":"y".repeat(300)})),
        created(t + 100, "c1", json!("1"), "z"),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items[0].subject.as_ref().unwrap().chars().count(), 120);
    assert_eq!(tl.items[0].active_form.as_ref().unwrap().chars().count(), 120);
}

#[test]
fn no_tasks_key_absent_in_json() {
    let env = Env::new();
    let o = env.main_office(vec![tool_use(now_ms() - 30_000, "r1", "Read", json!({"file_path":"a.txt"}))]);
    let s = session(&o);
    assert!(s.tasks.is_none());
    let v = serde_json::to_value(&s).unwrap();
    assert!(v.get("tasks").is_none());
    assert!(v.get("countedTenths").is_some());
    // an old payload without the new fields still reads
    let mut old = v.clone();
    for k in ["countedTenths", "tokensPartial"] {
        old.as_object_mut().unwrap().remove(k);
    }
    let back: SessionView = serde_json::from_value(old).unwrap();
    assert_eq!(back.counted_tenths, 0);
}

#[test]
fn tasks_change_emits_session_upsert() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    append(&env.main, &[prompt(t - 1000)]);
    let mut o = env.office();
    append(&env.main, &[tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("A","pending"),("B","pending")])}))]);
    let d = env.changed(&mut o, &env.main);
    let up = d.sessions_upserted.iter().find(|s| s.id == "s1").expect("session upsert");
    assert_eq!(up.tasks.as_ref().map(|t| t.total), Some(2));
    append(&env.main, &[tool_use(t + 1000, "w2", "TodoWrite", json!({"todos": items(&[("A","completed"),("B","pending")])}))]);
    let d = env.changed(&mut o, &env.main);
    let up = d.sessions_upserted.iter().find(|s| s.id == "s1").expect("upsert on change");
    assert_eq!(up.tasks.as_ref().map(|t| t.percent), Some(50));
}

#[test]
fn task_tools_classified_planning() {
    for n in ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"] {
        assert_eq!(classify(n), Activity::Planning, "{n}");
    }
    assert_eq!(classify("Task"), Activity::Delegating);
}

#[test]
fn counted_tenths_matches_quota_formula() {
    for (i, o, cr, cw) in [(0u64, 0u64, 0u64, 0u64), (100, 50, 1000, 20), (7, 3, 999_999, 12_345), (u32::MAX as u64, 1, 2, 3)] {
        let tk = Tokens { input: i, output: o, cache_read: cr, cache_write: cw, context: 0, partial: false };
        let q = office_core::quota::Usage { input: i, cache_write: cw, cache_read: cr, output: o };
        assert_eq!(u128::from(tk.counted_tenths()), q.counted_tenths());
    }
    let big = Tokens { input: u64::MAX, output: u64::MAX, cache_read: u64::MAX, cache_write: u64::MAX, context: 0, partial: false };
    assert_eq!(big.counted_tenths(), u64::MAX);
    // the view carries it
    let env = Env::new();
    let o = env.main_office(vec![usage_msg(now_ms() - 30_000, "m1", 100, 50, 1000, 20)]);
    let s = session(&o);
    let main = s.agents.iter().find(|a| a.id == "main").unwrap();
    assert_eq!(main.counted_tenths, (100 + 20 + 50) * 10 + 1000);
    assert_eq!(s.counted_tenths, main.counted_tenths);
    assert!(!s.tokens_partial);
}

#[test]
fn session_total_includes_every_agent() {
    let mut env = Env::new();
    env.max_done = Some(1);
    let t0 = now_ms() - 120_000;
    append(&env.main, &[prompt(t0), usage_msg(t0 + 100, "mm", 10, 5, 100, 0)]);
    for i in 1..=3u64 {
        let id = format!("fg{i}");
        let at = t0 + i as i64 * 1000;
        append(&env.main, &[spawn(at, &id)]);
        env.meta(&format!("a{i}"), &id, &format!("SUBJ-{i}"));
        append(&env.sub(&format!("a{i}")), &[prompt(at + 500), usage_msg(at + 600, &format!("ms{i}"), 100 * i, 10, 0, 0)]);
        append(&env.main, &[result(t0 + 30_000 + i as i64, &id, "listo")]);
    }
    let s = session(&env.office());
    assert_eq!((s.agents.len(), s.archived_done), (4, 0));
    let shown: u64 = s.agents.iter().map(|a| a.counted_tenths).sum();
    let all: u64 = (10 + 5) * 10 + 100 + (1..=3u64).map(|i| (100 * i + 10) * 10).sum::<u64>();
    assert_eq!(s.counted_tenths, all);
    assert_eq!(s.counted_tenths, shown);
    for a in &s.agents {
        assert_eq!(a.counted_tenths, (a.tokens.input + a.tokens.cache_write + a.tokens.output) * 10 + a.tokens.cache_read);
    }
}

// ---- desktop step list (`update_plan`) ----

#[test]
fn plan_list_counts_and_percent() {
    let env = Env::new();
    let o = env.main_office(vec![plan_call(now_ms() - 30_000, "p1", five("in_progress"))]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Plan);
    assert_eq!((tl.total, tl.completed, tl.in_progress, tl.percent), (5, 0, 1, 0));
    assert_eq!(tl.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["1", "2", "3", "4", "5"]);
    assert_eq!(tl.items[0].subject.as_deref(), Some("S-1"));
    assert_eq!(tl.items[0].status, TaskStatus::InProgress);
    assert!(!tl.partial);
}

#[test]
fn plan_intro_scope_ignored() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![plan_call(
        t,
        "p1",
        json!({"items": items(&[("S-1","completed"),("S-2","bogus")]), "intro":"INTRO-TEXT", "scope":"first_task"}),
    )]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.total, tl.completed, tl.percent), (2, 1, 50));
    assert_eq!(tl.items[1].status, TaskStatus::Pending);
    let dump = serde_json::to_string(&tl).unwrap();
    assert!(!dump.contains("INTRO-TEXT") && !dump.contains("first_task"));
}

#[test]
fn plan_advance_completes_and_starts_next() {
    let t = now_ms() - 30_000;
    let env = Env::new();
    let o = env.main_office(vec![
        plan_call(t, "p1", five("in_progress")),
        plan_call(t + 100, "p2", json!({"advance":true})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.completed, tl.percent), (1, 20));
    assert_eq!(tl.items[0].status, TaskStatus::Completed);
    assert_eq!(tl.items[1].status, TaskStatus::InProgress);
    // nothing in progress: the first pending one starts
    let env2 = Env::new();
    let o = env2.main_office(vec![plan_call(t, "p1", five("pending")), plan_call(t + 100, "p2", json!({"advance":true}))]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items[0].status, TaskStatus::InProgress);
    assert_eq!(tl.completed, 0);
}

#[test]
fn plan_advance_at_end_completes_last() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        plan_call(t, "p1", json!({"items": items(&[("S-1","completed"),("S-2","in_progress")])})),
        plan_call(t + 100, "p2", json!({"advance":true})),
        plan_call(t + 200, "p3", json!({"advance":true})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.completed, tl.in_progress, tl.percent), (2, 0, 100));
}

#[test]
fn plan_done_and_start_one_based() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        plan_call(t, "p1", five("in_progress")),
        plan_call(t + 100, "p2", json!({"done":[1,2],"start":3})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.completed, tl.percent), (2, 40));
    assert_eq!(tl.items[2].status, TaskStatus::InProgress);
    assert_eq!(tl.items[3].status, TaskStatus::Pending);
    // done and start together leave the other steps alone
    let mut o = o;
    append(&env.main, &[plan_call(t + 200, "p3", json!({"done":[3],"start":5}))]);
    env.changed(&mut o, &env.main);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.items[0].status, TaskStatus::Completed);
    assert_eq!(tl.items[2].status, TaskStatus::Completed);
    assert_eq!(tl.items[4].status, TaskStatus::InProgress);
    assert_eq!(tl.items[3].status, TaskStatus::Pending);
}

#[test]
fn plan_out_of_range_ignored() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        plan_call(t, "p1", five("in_progress")),
        plan_call(t + 100, "p2", json!({"done":[0,9,-1,"x"],"start":99})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.completed, tl.in_progress, tl.percent), (0, 1, 0));
    assert_eq!(tl.items[0].status, TaskStatus::InProgress);
}

#[test]
fn plan_list_replaces_previous() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        plan_call(t, "p1", five("in_progress")),
        plan_call(t + 100, "p2", json!({"done":[1,2,3],"start":4})),
        plan_call(
            t + 200,
            "p3",
            json!({"items": items(&[("N-1","completed"),("N-2","completed"),("N-3","in_progress"),("N-4","pending")])}),
        ),
        plan_call(t + 300, "p4", json!({"advance":true})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!((tl.total, tl.completed, tl.percent), (4, 3, 75));
    assert_eq!(tl.items[3].status, TaskStatus::InProgress);
    assert_eq!(tl.items[0].subject.as_deref(), Some("N-1"));
}

#[test]
fn plan_empty_list_falls_back() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    // empty plan, nothing else: no list, never 0 %
    let o = env.main_office(vec![plan_call(t, "p1", json!({"items": []}))]);
    assert!(session(&o).tasks.is_none());
    // empty plan after a TodoWrite: the todo list shows
    let env2 = Env::new();
    let o = env2.main_office(vec![
        tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("A","completed"),("B","pending")])})),
        plan_call(t + 100, "p1", five("in_progress")),
        plan_call(t + 200, "p2", json!({"items": []})),
    ]);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Todo);
    assert_eq!(tl.percent, 50);
}

#[test]
fn plan_marks_without_list_ignored() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let o = env.main_office(vec![
        plan_call(t, "p1", json!({"advance":true})),
        plan_call(t + 100, "p2", json!({"done":[1,2],"start":3})),
    ]);
    assert!(session(&o).tasks.is_none());
}

#[test]
fn plan_from_subagent_ignored() {
    let env = Env::new();
    with_subagents(&env, 1, 0);
    let t = now_ms() - 30_000;
    append(&env.sub("a1"), &[plan_call(t, "p1", five("in_progress"))]);
    let tl = session(&env.office()).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Subagents);
}

#[test]
fn plan_beats_todo_and_tasks() {
    let env = Env::new();
    let t = now_ms() - 30_000;
    let mut o = env.main_office(vec![
        tool_use(t, "w1", "TodoWrite", json!({"todos": items(&[("A","pending")])})),
        plan_call(t + 100, "p1", five("in_progress")),
        tool_use(t + 200, "c1", "TaskCreate", json!({"subject":"SUBJ-1"})),
        created(t + 300, "c1", json!("1"), "x"),
    ]);
    assert_eq!(session(&o).tasks.unwrap().source, TaskSource::Plan);
    append(&env.main, &[tool_use(t + 400, "u1", "TaskUpdate", json!({"taskId":"1","status":"completed"}))]);
    env.changed(&mut o, &env.main);
    let tl = session(&o).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Plan);
    assert_eq!(tl.total, 5);
}

#[test]
fn plan_tool_classified_planning() {
    assert_eq!(classify(PLAN), Activity::Planning);
    let env = Env::new();
    let o = env.main_office(vec![plan_call(now_ms() - 5000, "p1", five("in_progress"))]);
    let main = session(&o).agents.into_iter().find(|a| a.id == "main").unwrap();
    assert_eq!(main.activity, Activity::Planning);
}

// ---- subagent fallback ----

#[test]
fn subagents_fallback_counts() {
    let env = Env::new();
    with_subagents(&env, 3, 1);
    let tl = session(&env.office()).tasks.unwrap();
    assert_eq!(tl.source, TaskSource::Subagents);
    assert_eq!((tl.total, tl.completed, tl.in_progress, tl.percent), (3, 1, 2, 33));
    assert_eq!(
        tl.items.iter().map(|i| i.subject.as_deref().unwrap()).collect::<Vec<_>>(),
        ["SUBJ-1", "SUBJ-2", "SUBJ-3"]
    );
    assert_eq!(tl.items[0].status, TaskStatus::Completed);
    assert!(tl.items.iter().all(|i| i.status != TaskStatus::Pending));
    assert!(!tl.partial);
}

#[test]
fn subagents_fallback_includes_every_agent() {
    let mut env = Env::new();
    env.max_done = Some(1);
    with_subagents(&env, 4, 3);
    let s = session(&env.office());
    assert_eq!((s.agents.len(), s.archived_done), (5, 0));
    let tl = s.tasks.unwrap();
    assert_eq!((tl.total, tl.completed, tl.in_progress), (4, 3, 1));
    assert_eq!(tl.items.len(), 4);
}

#[test]
fn subagents_fallback_none_without_subs() {
    let env = Env::new();
    let o = env.main_office(vec![tool_use(now_ms() - 5000, "r1", "Read", json!({"file_path":"a"}))]);
    assert!(session(&o).tasks.is_none());
}

// ---- board, direct ----

#[test]
fn board_partial_flag_and_ordering() {
    let mut b = TaskBoard::new();
    b.update("10", Some("completed"), None, None, 5);
    b.update("2", Some("in_progress"), Some("SUBJ-2"), None, 6);
    b.update("a", None, None, None, 7);
    let v = b.view(&[]).unwrap();
    assert!(v.partial);
    assert_eq!(v.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["2", "10", "a"]);
    assert_eq!(v.updated_at, 7);
    let mut b = TaskBoard::new();
    assert!(b.view(&[]).is_none());
    b.set_partial();
    assert!(b.view(&[]).is_none());
}

#[test]
fn board_task_cap_200() {
    let mut b = TaskBoard::new();
    for i in 1..=230 {
        b.create_pending(&format!("t{i}"), Some("SUBJ"), None, 1);
        b.created(&format!("t{i}"), &i.to_string(), 1);
    }
    let v = b.view(&[]).unwrap();
    assert_eq!(v.total, 200);
    assert_eq!(v.more, 150);
    assert_eq!(v.items.len(), 50);
}
