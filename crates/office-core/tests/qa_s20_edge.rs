//! QA edge cases (tester). Based on S20 core: step list (desktop `update_plan`, `TodoWrite`/Task tools, subagent fallback),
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


fn tl_of(lines: Vec<String>) -> Option<office_core::TaskListView> {
    let env = Env::new();
    let o = env.main_office(lines);
    session(&o).tasks
}

fn filler(t: i64) -> Vec<String> {
    let mut lines = vec![prompt(t)];
    for i in 0..3000 {
        lines.push(usage_msg(t + i, &format!("u{i}"), 1, 1, 1, 1) + &" ".repeat(100));
    }
    lines
}

fn small_office(env: &Env) -> Office {
    let mut cfg = Config { claude_dir: env.root.clone(), ..Config::default() };
    cfg.max_initial_read_bytes = 20_000;
    let mut o = Office::new(cfg, Box::new(Probe(false)));
    o.initial_scan(now_ms());
    o
}

#[test]
fn qa_truncated_main_marks_before_list() {
    let env = Env::new();
    let t = now_ms() - 60_000;
    let mut lines = filler(t);
    lines.push(plan_call(t + 5000, "p1", json!({"advance":true})));
    lines.push(plan_call(t + 5100, "p2", json!({"done":[1,2],"start":3})));
    append(&env.main, &lines);
    let o = small_office(&env);
    assert!(session(&o).tasks.is_none(), "marks before any list must leave tasks absent");
}

#[test]
fn qa_truncated_main_with_task_update_is_partial() {
    let env = Env::new();
    let t = now_ms() - 60_000;
    let mut lines = filler(t);
    lines.push(tool_use(t + 5000, "u1", "TaskUpdate", json!({"taskId":"7","status":"completed"})));
    append(&env.main, &lines);
    let o = small_office(&env);
    let tl = session(&o).tasks.expect("placeholder task from update");
    assert!(tl.partial);
}

#[test]
fn qa_truncated_main_todo_not_partial_or_partial_documented() {
    let env = Env::new();
    let t = now_ms() - 60_000;
    let mut lines = filler(t);
    lines.push(tool_use(t + 5000, "w1", "TodoWrite", json!({"todos": items(&[("A","completed"),("B","pending")])})));
    append(&env.main, &lines);
    let o = small_office(&env);
    let tl = session(&o).tasks.expect("todo");
    eprintln!("todo truncated partial={}", tl.partial);
    assert_eq!(tl.total, 2);
}

#[test]
fn qa_plan_malformed_without_list_invents_nothing() {
    let bad = vec![
        json!({"items":"SUBJ-str"}),
        json!({"items":{"content":"SUBJ-x","status":"pending"}}),
        json!({"items":[1,2,"SUBJ-s",null]}),
        json!({"done":"1,2","start":"3"}),
        json!({"done":[0,0],"start":0}),
        json!({"done":[1.5, 1e30, -3],"start":-1}),
        json!({"advance":"yes"}),
        json!({"advance":false}),
        json!({}),
        json!("SUBJ-just-a-string"),
        json!(null),
    ];
    let mut lines = Vec::new();
    for (i, b) in bad.iter().enumerate() {
        lines.push(plan_call(now_ms() - 50_000 + i as i64, &format!("b{i}"), b.clone()));
    }
    let tl = tl_of(lines);
    assert!(tl.is_none(), "invented: {:?}", tl.map(|t| (t.total, t.source)));
}

#[test]
fn qa_plan_marks_after_list_with_bad_input_change_nothing() {
    let t = now_ms() - 50_000;
    let tl = tl_of(vec![
        plan_call(t, "p1", five("in_progress")),
        plan_call(t + 10, "p2", json!({"done":"1,2","start":"3"})),
        plan_call(t + 20, "p3", json!({"done":[0,0],"start":0})),
        plan_call(t + 30, "p4", json!({"done":[1.5,-3,4294967296u64],"start":-1})),
        plan_call(t + 40, "p5", json!({"advance":"yes"})),
        plan_call(t + 50, "p6", json!({"advance":false})),
        plan_call(t + 60, "p7", json!({"items":"x"})),
    ])
    .unwrap();
    assert_eq!((tl.total, tl.completed, tl.in_progress), (5, 0, 1));
    assert_eq!(tl.items[0].status, TaskStatus::InProgress);
}

#[test]
fn qa_many_advances_stay_bounded() {
    let t = now_ms() - 50_000;
    let mut lines = vec![plan_call(t, "p1", five("in_progress")), plan_call(t + 10, "p2", json!({"done":[1,1,1,2,2],"start":2}))];
    for i in 0..8 {
        lines.push(plan_call(t + 20 + i, &format!("a{i}"), json!({"advance":true})));
    }
    let tl = tl_of(lines).unwrap();
    assert!(tl.percent <= 100 && tl.completed <= tl.total && tl.completed + tl.in_progress <= tl.total);
    assert_eq!((tl.completed, tl.percent), (5, 100));
}

#[test]
fn qa_task_update_unknown_status_and_aliases() {
    let t = now_ms() - 50_000;
    let mut lines = three_tasks(t);
    lines.push(tool_use(t + 100, "u1", "TaskUpdate", json!({"taskId":"1","status":"BOGUS"})));
    lines.push(tool_use(t + 110, "u2", "TaskUpdate", json!({"id":2,"status":"in_progress","active_form":"Haciendo"})));
    lines.push(tool_use(t + 120, "u3", "TaskUpdate", json!({"task_id":"3","status":"completed"})));
    lines.push(tool_use(t + 130, "u5", "TaskUpdate", json!({"taskId":["x"],"status":"completed"})));
    lines.push(tool_use(t + 140, "u6", "TaskUpdate", json!({"status":"completed"})));
    let tl = tl_of(lines).unwrap();
    let get = |id: &str| tl.items.iter().find(|i| i.id == id).map(|i| i.status);
    assert_eq!(get("1"), Some(TaskStatus::Pending));
    assert_eq!(get("2"), Some(TaskStatus::InProgress));
    assert_eq!(get("3"), Some(TaskStatus::Completed));
    assert_eq!(tl.total, 3, "malformed ids must not add placeholder tasks");
}

#[test]
fn qa_task_update_status_case_and_aliases_of_status() {
    let t = now_ms() - 50_000;
    let mut lines = three_tasks(t);
    lines.push(tool_use(t + 100, "u1", "TaskUpdate", json!({"taskId":"1","status":"Completed"})));
    lines.push(tool_use(t + 110, "u2", "TaskUpdate", json!({"taskId":"2","status":"in-progress"})));
    lines.push(tool_use(t + 120, "u3", "TaskUpdate", json!({"taskId":"3","status":"done"})));
    let tl = tl_of(lines).unwrap();
    for i in &tl.items {
        eprintln!("QA status id={} {:?}", i.id, i.status);
    }
}

#[test]
fn qa_long_subjects_and_more_than_50() {
    let t = now_ms() - 50_000;
    let long = "SUBJ-".to_string() + &"x".repeat(5000);
    let todos: Vec<Value> = (0..120)
        .map(|i| json!({"content": long.clone(), "status": if i < 30 {"completed"} else {"pending"}, "activeForm": long.clone()}))
        .collect();
    let tl = tl_of(vec![tool_use(t, "w1", "TodoWrite", json!({"todos":todos}))]).unwrap();
    assert_eq!((tl.total, tl.completed, tl.percent, tl.items.len(), tl.more), (120, 30, 25, 50, 70));
    for it in &tl.items {
        assert!(it.subject.as_ref().unwrap().chars().count() <= 121);
        assert!(it.active_form.as_ref().unwrap().chars().count() <= 121);
    }
}

#[test]
fn qa_plan_over_50_marks_hit_hidden_items() {
    let t = now_ms() - 50_000;
    let arr = |_: ()| {
        Value::Array((0..60).map(|i| json!({"content":format!("SUBJ-{i}"),"status": if i < 6 {"completed"} else {"pending"}})).collect::<Vec<_>>())
    };
    let tl = tl_of(vec![plan_call(t, "p1", json!({"items":arr(())}))]).unwrap();
    assert_eq!((tl.total, tl.completed, tl.percent, tl.items.len(), tl.more), (60, 6, 10, 50, 10));
    let tl = tl_of(vec![plan_call(t, "p1", json!({"items":arr(())})), plan_call(t + 5, "p2", json!({"done":[58,59,60]}))]).unwrap();
    assert_eq!(tl.completed, 9);
}


/// Observation, not an invariant: an object without content still counts as a step (subject None).
#[test]
fn qa_plan_item_object_without_content_counts_as_blank_step() {
    let tl = tl_of(vec![plan_call(now_ms() - 50_000, "b", json!({"items":[{"nope":1}]}))]).unwrap();
    assert_eq!((tl.total, tl.items[0].subject.clone()), (1, None));
}
