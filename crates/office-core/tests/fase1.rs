//! Fase 1 core: reopening a session does not revive it, «Dar por terminada», step lists closed by the turn,
//! subagents that go to the background by themselves. Synthetic transcripts in temp dirs only.
#![allow(dead_code)]
use office_core::tasks::TaskBoard;
use office_core::line::TodoRaw;
use office_core::{
    Activity, DismissResult, Dismissals, HandoffKind, StaleReason, TaskItemView, TaskListView, TaskSource, TaskStatus,
    WaitReason,
};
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

fn finished(env: &Env, t: i64) {
    append(&env.main, &[prompt(t - 5_000), end_turn(t), stop_hook(t + 100)]);
}

fn dismissals_path(env: &Env) -> PathBuf {
    env.root.join("usage").join("dismissed.json")
}

fn office_with_dismissals(env: &Env, now: i64) -> Office {
    let mut o = env.office();
    o.set_dismissals(Dismissals::load(&dismissals_path(env), now, true));
    o
}

// ---- reopening a session ----

#[test]
fn resume_metadata_lines_do_not_refresh_activity() {
    let env = Env::new();
    let real = now_ms();
    let t = real - 3 * HOUR;
    finished(&env, t);
    append(&env.main, &metadata_lines());
    let mut o = env.office();
    o.initial_scan(real);
    let s = session(&o);
    assert_eq!(s.last_activity_at, t + 100, "the metadata lines do not move the activity");
    assert_eq!(s.stale, Some(StaleReason::Quiet));
    assert_eq!(s.wait.map(|w| w.reason), Some(WaitReason::Finished));
}

#[test]
fn resume_old_finished_is_stale_quiet() {
    // the desktop app keeps a process alive for the reopened session
    let env = Env::new();
    let real = now_ms();
    let t = real - 3 * HOUR;
    env.registry(7, "idle", t - HOUR);
    finished(&env, t);
    append(&env.main, &metadata_lines());
    let mut o = env.office();
    o.initial_scan(real);
    let s = session(&o);
    assert_eq!(s.stale, Some(StaleReason::Quiet));
    assert!(s.wait.is_some(), "«Terminó» stays, as a quiet one");
    assert_eq!(s.status, office_core::SessionStatus::Waiting);
}

#[test]
fn resume_old_without_wait_dropped_after_read() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 5 * HOUR);
    append(&env.main, &metadata_lines());
    let mut o = env.office();
    o.initial_scan(real);
    assert!(!has_session(&o), "older than «Terminó» can wait, with no real activity: not listed");
}

#[test]
fn rejected_resume_not_reread_on_rescan() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 5 * HOUR);
    append(&env.main, &metadata_lines());
    let mut o = env.office();
    o.initial_scan(real);
    assert!(!has_session(&o));
    // same mtime, different content: only a re-read could notice
    let m = mtime(&env.main);
    std::fs::write(&env.main, format!("{}\n{}\n", prompt(real - 20_000), tool_use(real - 10_000, "b1", "Bash", json!({"command":"ls"})))).unwrap();
    set_mtime(&env.main, m);
    o.poll(real + 20_000);
    assert!(!has_session(&o), "a rejected file is not read again while its mtime stays");
    set_mtime(&env.main, m + 2_000);
    o.poll(real + 40_000);
    assert!(has_session(&o), "when the file changes it is read again");
}

#[test]
fn last_line_timestamped_keeps_mtime() {
    let env = Env::new();
    let real = now_ms();
    // old events, but the last line written carries a time: the file's mtime is the activity
    append(&env.main, &[prompt(real - 3 * HOUR), end_turn(real - 3 * HOUR + 5_000), stop_hook(real - 3 * HOUR + 6_000)]);
    let mut o = env.office();
    o.initial_scan(real);
    let s = session(&o);
    assert_eq!(s.stale, None, "last line with a time: the mtime counts");
}

#[test]
fn started_at_earliest_of_registry_and_first_event() {
    let real = now_ms();
    // registry started later than the first event: the event wins
    let env = Env::new();
    env.registry(7, "busy", real - 10 * MIN);
    append(&env.main, &[prompt(real - 60 * MIN), tool_use(real - 59 * MIN, "r1", "Read", json!({"file_path":"a"}))]);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).started_at, real - 60 * MIN);
    // registry started earlier than the first event: the registry wins
    let env = Env::new();
    env.registry(7, "busy", real - 90 * MIN);
    append(&env.main, &[prompt(real - 60 * MIN), tool_use(real - 59 * MIN, "r1", "Read", json!({"file_path":"a"}))]);
    let mut o = env.office();
    o.initial_scan(real);
    assert_eq!(session(&o).started_at, real - 90 * MIN);
}

// ---- «Dar por terminada» ----

#[test]
fn dismiss_hides_session_and_waits() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.current_waits().len(), 1);
    let (r, delta) = o.dismiss("s1", real);
    assert_eq!(r, DismissResult::Dismissed);
    assert_eq!(delta.expect("a delta").sessions_removed, vec!["s1".to_string()]);
    assert!(!has_session(&o));
    assert!(o.current_waits().is_empty());
    assert!(o.waiting_for_user().is_empty());
    assert!(o.pending_questions().is_empty());
    assert!(!o.any_working());
    assert!(dismissals_path(&env).exists());
}

#[test]
fn dismiss_refuses_working_question_permission() {
    let real = now_ms();
    // working
    let env = Env::new();
    append(&env.main, &[prompt(real - 5_000), tool_use(real - 2_000, "b1", "Bash", json!({"command":"ls"}))]);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.dismiss("s1", real).0, DismissResult::Busy);
    assert!(has_session(&o));
    assert!(!dismissals_path(&env).exists(), "nothing is written");
    // question
    let env = Env::new();
    append(&env.main, &[prompt(real - 5_000), ask(real - 2_000, "q1")]);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.dismiss("s1", real).0, DismissResult::Busy);
    assert!(!dismissals_path(&env).exists());
    // permission: the registry says «waiting» with a call pending
    let env = Env::new();
    env.registry(9, "waiting", real - HOUR);
    append(&env.main, &[prompt(real - 5_000), tool_use(real - 4_000, "r1", "Edit", json!({"file_path":"a"}))]);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.dismiss("s1", real).0, DismissResult::Busy);
    assert!(!dismissals_path(&env).exists());
}

#[test]
fn dismiss_unknown_id_not_found() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    let (r, delta) = o.dismiss("nope", real);
    assert_eq!(r, DismissResult::NotFound);
    assert!(delta.is_none());
    assert!(!dismissals_path(&env).exists());
}

#[test]
fn dismissed_returns_on_new_activity_entry_removed() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.dismiss("s1", real).0, DismissResult::Dismissed);
    assert!(Dismissals::load(&dismissals_path(&env), real, false).get("s1").is_some());
    // new content with a time, later than the mark
    append(&env.main, &[prompt(real + 10_000), tool_use(real + 11_000, "b1", "Bash", json!({"command":"ls"}))]);
    set_mtime(&env.main, real + 11_000);
    let d = changed(&mut o, &[&env.main], real + 30_000);
    assert!(d.sessions_upserted.iter().any(|s| s.id == "s1"), "it comes back with a full upsert");
    assert!(has_session(&o));
    assert!(Dismissals::load(&dismissals_path(&env), real, false).get("s1").is_none(), "its entry is gone");
}

#[test]
fn dismissed_stays_hidden_after_metadata_only_growth() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    assert_eq!(o.dismiss("s1", real).0, DismissResult::Dismissed);
    append(&env.main, &metadata_lines());
    set_mtime(&env.main, real + 10_000);
    let d = changed(&mut o, &[&env.main], real + 30_000);
    assert!(d.sessions_upserted.is_empty());
    assert!(!has_session(&o), "lines without a time do not bring it back");
    assert!(Dismissals::load(&dismissals_path(&env), real, false).get("s1").is_some());
}

#[test]
fn dismissals_persist_and_reload() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    o.dismiss("s1", real);
    let d = Dismissals::load(&dismissals_path(&env), real, false);
    let e = d.get("s1").expect("saved");
    assert_eq!(e.at, real);
    assert!(e.mark > 0);
    // only ids and numbers on disk
    let v: Value = serde_json::from_slice(&std::fs::read(dismissals_path(&env)).unwrap()).unwrap();
    assert_eq!(v["v"], 1);
    assert_eq!(v["sessions"]["s1"]["at"], real);
    assert_eq!(v["sessions"]["s1"].as_object().unwrap().len(), 2);
    assert_eq!(v.as_object().unwrap().len(), 2);
}

#[test]
fn dismissed_hidden_after_new_office() {
    let env = Env::new();
    let real = now_ms();
    finished(&env, real - 20 * MIN);
    let mut o = office_with_dismissals(&env, real);
    o.initial_scan(real);
    o.dismiss("s1", real);
    // «restart»: a new office, the list loaded before the first scan
    let mut o2 = office_with_dismissals(&env, real + 1_000);
    o2.initial_scan(real + 1_000);
    assert!(!has_session(&o2));
    assert!(o2.current_waits().is_empty());
}

#[test]
fn dismissals_prune_and_cap() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dismissed.json");
    let now = 100 * 24 * HOUR;
    let old = now - 31 * 24 * HOUR;
    std::fs::write(
        &path,
        json!({"v":1,"sessions":{"old":{"at":old,"mark":old},"new":{"at":now - HOUR,"mark":now - HOUR}}}).to_string(),
    )
    .unwrap();
    let mut d = Dismissals::load(&path, now, true);
    assert!(d.get("old").is_none(), "older than 30 days is pruned");
    assert!(d.get("new").is_some());
    for i in 0..520 {
        d.insert(&format!("x{i}"), now + i, now + i);
    }
    assert_eq!(d.len(), 500, "capped at 500");
    assert!(d.get("x519").is_some() && d.get("x0").is_none(), "the oldest go first");
    let back = Dismissals::load(&path, now + 1_000, false);
    assert_eq!(back.len(), 500);
}

#[test]
fn dismissals_corrupt_file_empty() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dismissed.json");
    std::fs::write(&path, "{ not json").unwrap();
    assert!(Dismissals::load(&path, now_ms(), true).is_empty());
    std::fs::write(&path, json!({"v":2,"sessions":{"a":{"at":1,"mark":1}}}).to_string()).unwrap();
    assert!(Dismissals::load(&path, 2, true).is_empty(), "an unknown version reads as empty");
    let missing = dir.path().join("nope.json");
    let mut d = Dismissals::load(&missing, 2, false);
    d.insert("a", 1, 1);
    assert!(!missing.exists(), "read-only: never written");
}

// ---- step lists and the turn ----

fn raw(items: &[(&str, &str)]) -> Vec<TodoRaw> {
    items
        .iter()
        .map(|(c, s)| TodoRaw { content: c.to_string(), status: s.to_string(), active_form: None })
        .collect()
}

fn four(first: &str) -> Vec<TodoRaw> {
    raw(&[("Uno", first), ("Dos", "pending"), ("Tres", "pending"), ("Cuatro", "pending")])
}

fn item(v: &TaskListView, i: usize) -> &TaskItemView {
    &v.items[i]
}

#[test]
fn plan_closes_at_turn_end() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    b.plan_mark(&[1], Some(2), 2_000);
    b.plan_mark(&[2], Some(3), 3_000);
    b.plan_mark(&[3], Some(4), 4_000);
    assert_eq!(b.view(&[]).unwrap().closed_at, None);
    b.turn_ended(5_000);
    let v = b.view(&[]).unwrap();
    assert_eq!(v.closed_at, Some(5_000));
    assert_eq!(v.completed, 3);
    assert_eq!(item(&v, 3).status, TaskStatus::InProgress, "the open step stays open: nothing is invented");
    assert_eq!(v.started_at, Some(1_000));
}

#[test]
fn plan_reopens_on_new_update() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    b.turn_ended(2_000);
    assert_eq!(b.view(&[]).unwrap().closed_at, Some(2_000));
    b.plan_mark(&[1], Some(2), 3_000);
    let v = b.view(&[]).unwrap();
    assert_eq!(v.closed_at, None, "a new update in a later turn reopens it");
    assert_eq!(v.started_at, Some(1_000), "same epoch");
    b.turn_ended(4_000);
    assert_eq!(b.view(&[]).unwrap().closed_at, Some(4_000));
}

#[test]
fn plan_closed_stays_closed_next_turn() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    b.turn_ended(2_000);
    b.turn_ended(9_000); // another turn that never touched the list
    assert_eq!(b.view(&[]).unwrap().closed_at, Some(2_000));
}

#[test]
fn plan_new_list_after_close_new_epoch() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    b.plan_mark(&[1], Some(2), 2_000);
    b.turn_ended(3_000);
    // a whole new list after the close: a new epoch, nothing carries over
    b.plan_list(&four("pending"), 10_000);
    let v = b.view(&[]).unwrap();
    assert_eq!(v.started_at, Some(10_000));
    assert_eq!(v.closed_at, None);
    assert_eq!(item(&v, 0).started_at, None);
    assert_eq!(item(&v, 0).completed_at, None);
}

#[test]
fn plan_step_times_advance_and_mark() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    b.plan_advance(2_000);
    b.plan_mark(&[2], Some(3), 3_000);
    let v = b.view(&[]).unwrap();
    assert_eq!((item(&v, 0).started_at, item(&v, 0).completed_at), (Some(1_000), Some(2_000)));
    assert_eq!((item(&v, 1).started_at, item(&v, 1).completed_at), (Some(2_000), Some(3_000)));
    assert_eq!((item(&v, 2).started_at, item(&v, 2).completed_at), (Some(3_000), None));
    assert_eq!((item(&v, 3).started_at, item(&v, 3).completed_at), (None, None));
}

#[test]
fn plan_replace_carries_times_by_subject() {
    let mut b = TaskBoard::new();
    b.plan_list(&four("in_progress"), 1_000);
    // the whole list again, one step further, in the same epoch
    b.plan_list(&raw(&[("Uno", "completed"), ("Dos", "in_progress"), ("Tres", "pending"), ("Cuatro", "pending")]), 2_000);
    let v = b.view(&[]).unwrap();
    assert_eq!((item(&v, 0).started_at, item(&v, 0).completed_at), (Some(1_000), Some(2_000)));
    assert_eq!((item(&v, 1).started_at, item(&v, 1).completed_at), (Some(2_000), None));
    // the same list again changes nothing
    b.plan_list(&raw(&[("Uno", "completed"), ("Dos", "in_progress"), ("Tres", "pending"), ("Cuatro", "pending")]), 5_000);
    let v = b.view(&[]).unwrap();
    assert_eq!((item(&v, 0).started_at, item(&v, 0).completed_at), (Some(1_000), Some(2_000)));
    assert_eq!(item(&v, 1).started_at, Some(2_000));
}

#[test]
fn todo_closes_at_turn_end() {
    let mut b = TaskBoard::new();
    b.todo_write(&four("in_progress"), 1_000);
    b.turn_ended(2_000);
    let v = b.view(&[]).unwrap();
    assert_eq!(v.source, TaskSource::Todo);
    assert_eq!(v.closed_at, Some(2_000));
    assert_eq!(item(&v, 0).started_at, Some(1_000));
    b.todo_write(&four("pending"), 3_000);
    let v = b.view(&[]).unwrap();
    assert_eq!((v.closed_at, v.started_at), (None, Some(3_000)), "a new list after the close is a new epoch");
}

#[test]
fn subagents_times_and_closure() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 10 * MIN;
    append(
        &env.main,
        &[
            prompt(t0),
            tool_use(t0 + 1_000, "tA", "Agent", json!({"subagent_type":"software-architect","description":"a"})),
            tool_use(t0 + 2_000, "tB", "Agent", json!({"subagent_type":"software-engineer","description":"b","run_in_background":true})),
        ],
    );
    let a = env.sub("a1", "software-architect", "tA", 1, json!({}), &[prompt(t0 + 1_500), tool_use(t0 + 2_500, "x", "Read", json!({"file_path":"a"}))]);
    let b = env.sub("b1", "software-engineer", "tB", 1, json!({}), &[prompt(t0 + 2_500), tool_use(t0 + 3_000, "y", "Read", json!({"file_path":"a"}))]);
    let mut o = env.office();
    o.initial_scan(real);
    // Main ends its turn while b1 still works in the background
    append(&env.main, &[result(t0 + 4_000, "tA", json!("report")), end_turn(t0 + 5_000), stop_hook(t0 + 5_100)]);
    append(&a, &[handback_line(t0 + 3_500, "h1")]);
    let d = changed(&mut o, &[&env.main, &a], real);
    let _ = d;
    let s = session(&o);
    let t = s.tasks.expect("subagents as steps");
    assert_eq!(t.source, TaskSource::Subagents);
    assert_eq!(t.closed_at, None, "a subagent still works: the list is open");
    let ia = t.items.iter().find(|i| i.id == "a1").unwrap();
    assert_eq!(ia.status, TaskStatus::Completed);
    assert_eq!(ia.started_at, Some(t0 + 1_500));
    assert!(ia.completed_at.is_some());
    // b1 returns: the list closes at the turn's end
    append(&b, &[handback_line(t0 + 6_000, "h2")]);
    changed(&mut o, &[&b], real);
    let t = session(&o).tasks.unwrap();
    assert_eq!(t.closed_at, Some(t0 + 5_100), "closed at the stop hook of Main's turn once nothing blocks");
    assert!(t.items.iter().all(|i| i.status == TaskStatus::Completed && i.completed_at.is_some()));
}

// ---- background subagents ----

fn bg_setup(env: &Env, t0: i64, meta: Value) -> (PathBuf, PathBuf) {
    // Main launches the coder WITHOUT run_in_background
    append(&env.main, &[prompt(t0), tool_use(t0 + 1_000, "tC", "Agent", json!({"subagent_type":"software-engineer","description":"c"}))]);
    let sub = env.sub("c1", "software-engineer", "tC", 1, meta, &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "x", "Read", json!({"file_path":"a"}))]);
    (env.main.clone(), sub)
}

fn coder(o: &Office) -> office_core::AgentView {
    session(o).agents.into_iter().find(|a| a.id == "c1").expect("coder")
}

#[test]
fn auto_background_ack_keeps_sub_working() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 5 * MIN;
    let (main, sub) = bg_setup(&env, t0, json!({}));
    let mut o = env.office();
    o.initial_scan(real);
    assert_ne!(coder(&o).activity, Activity::Done);
    // the acknowledgement arrives as an array of text blocks
    append(
        &main,
        &[result(t0 + 3_000, "tC", json!([{"type":"text","text":"Async agent launched successfully.\nagentId: c1"}]))],
    );
    let d = changed(&mut o, &[&main], real);
    assert_ne!(coder(&o).activity, Activity::Done, "the ack is not a result");
    assert!(d.reports.is_empty(), "and not a report: {:?}", d.reports);
    assert!(d.handoffs.iter().all(|h| h.kind != HandoffKind::Return));
    // the plain-string form too
    append(&main, &[tool_use(t0 + 3_500, "tD", "Agent", json!({"subagent_type":"software-engineer","description":"d"})), result(t0 + 3_600, "tD", json!("Async agent launched successfully."))]);
    let d = changed(&mut o, &[&main], real);
    assert!(d.reports.is_empty());
    // the coder hands back by itself later: that is the report
    append(&sub, &[handback_line(t0 + 4_000, "h1")]);
    let d = changed(&mut o, &[&sub], real);
    assert_eq!(coder(&o).activity, Activity::Done);
    assert_eq!(d.reports.len(), 1);
    assert_eq!((d.reports[0].from_agent_id.as_str(), d.reports[0].to_agent_id.as_str()), ("c1", "main"));
}

#[test]
fn meta_request_shape_background_keeps_sub_working() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 5 * MIN;
    let (main, _sub) = bg_setup(&env, t0, json!({"requestShape":"background"}));
    let mut o = env.office();
    o.initial_scan(real);
    // a result whose text says nothing about the background
    append(&main, &[result(t0 + 3_000, "tC", json!("started"))]);
    let d = changed(&mut o, &[&main], real);
    assert_ne!(coder(&o).activity, Activity::Done, "the meta says background");
    assert!(d.reports.is_empty());
}

#[test]
fn foreground_result_still_completes() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 5 * MIN;
    let (main, _sub) = bg_setup(&env, t0, json!({}));
    let mut o = env.office();
    o.initial_scan(real);
    append(&main, &[result(t0 + 3_000, "tC", json!("All done, here is the report."))]);
    let d = changed(&mut o, &[&main], real);
    assert_eq!(coder(&o).activity, Activity::Done);
    assert_eq!(d.reports.len(), 1);
    assert_eq!(d.reports[0].from_agent_id, "c1");
}
