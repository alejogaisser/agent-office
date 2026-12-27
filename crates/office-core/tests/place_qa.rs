//! QA of slice 5 (tasks and projects): hostile folders, odd orders of events. Every name and id is invented.
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns};
use office_core::{
    Config, Delta, DismissResult, Dismissals, Informs, Office, PlaceView, ProcessProbe, SessionView, ToolView,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;
const A: &str = "207bc342-2222-4222-8222-222222222222";
const B: &str = "codex:01a29fe2-1111-4111-8111-111111111111";
const C: &str = "otra:ses_01";

#[derive(Default)]
struct Reads {
    folders: HashMap<String, String>,
    traces: HashMap<String, Trace>,
}

impl Readers for Reads {
    fn folder(&self, id: &str) -> Option<Folder> {
        Folder::new(self.folders.get(id)?)
    }
    fn trace(&self, id: &str) -> Trace {
        self.traces.get(id).cloned().unwrap_or_default()
    }
}

fn agent(id: &str, last: i64) -> Value {
    json!({
        "id": id, "parentId": if id == "main" { None } else { Some("main") },
        "role": {"key": "boss", "label": "Main", "color": "#000000", "room": "boss"},
        "activity": "waiting", "activitySince": last, "startedAt": NOW, "lastActivityAt": last, "spawnDepth": 0,
        "tokens": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "context": 0, "partial": true},
    })
}

fn session(id: &str, started: i64, last: i64, status: &str) -> SessionView {
    let tool = ToolView::new("x", "X", &[Informs::Status]);
    serde_json::from_value(json!({
        "id": id, "tool": tool, "title": "x", "project": "x", "cwd": "", "status": status, "source": "mtime",
        "startedAt": started, "lastActivityAt": last, "agents": [agent("main", last)], "archivedDone": 0,
    }))
    .unwrap()
}

fn delta(sessions: Vec<SessionView>) -> Delta {
    let mut d = Delta::default();
    for mut s in sessions {
        let agents = std::mem::take(&mut s.agents);
        d.agents_upserted.extend(agents.into_iter().map(|a| (s.id.clone(), a)));
        d.sessions_upserted.push(s);
    }
    d
}

fn turn(t: &mut Turns, from: i64, to: i64, model: &str) {
    t.ask(from);
    t.answer(from + 1, Some(model));
    t.touch(to);
    t.end();
}

/// `root/repo` with the linked worktree `root/wt/una`.
struct Disk {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Disk {
    fn new() -> Disk {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("qa");
        let d = Disk { _tmp: tmp, root };
        d.dir("repo/.git");
        d.gitfile("wt/una", &format!("gitdir: {}\n", d.path("repo/.git/worktrees/una")));
        d
    }
    fn path(&self, rel: &str) -> String {
        self.root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR)).to_str().unwrap().to_owned()
    }
    fn dir(&self, rel: &str) {
        std::fs::create_dir_all(self.path(rel)).unwrap();
    }
    fn gitfile(&self, rel: &str, text: &str) {
        self.dir(rel);
        std::fs::write(Path::new(&self.path(rel)).join(".git"), text).unwrap();
    }
}

fn locate(folder: &str) -> PlaceView {
    let mut book = Book::new(Box::new(LocalDisk), None);
    let reads = Reads { folders: HashMap::from([(A.into(), folder.into())]), ..Reads::default() };
    let out = book.apply(delta(vec![session(A, NOW, NOW, "idle")]), &reads, &Dismissals::default(), NOW).unwrap();
    out.places_upserted[0].clone()
}

fn is_task(p: &PlaceView) -> bool {
    p.id.starts_with("task:")
}

#[test]
fn qa_git_files() {
    let d = Disk::new();
    let target = d.path("repo/.git/worktrees/w");
    let cases: Vec<(&str, String, bool)> = vec![
        ("empty", String::new(), false),
        ("crlf", format!("gitdir: {target}\r\n"), true),
        ("no-newline", format!("gitdir: {target}"), true),
        // git itself refuses a BOM
        ("bom", format!("\u{feff}gitdir: {target}\n"), false),
        ("relative", "gitdir: ../../repo/.git/worktrees/w\n".into(), true),
        ("relative-back", "gitdir: ..\\..\\repo\\.git\\worktrees\\w\r\n".into(), true),
        ("huge-one-line", format!("gitdir: {target}{}", " ".repeat(5_000_000)), false),
        ("huge-tail", format!("gitdir: {target}\n{}", "x".repeat(5_000_000)), true),
        ("blank-target", "gitdir: \n".into(), false),
        ("nul-byte", "gitdir: a\0b/worktrees/w\n".into(), false),
    ];
    for (name, text, task) in cases {
        let rel = format!("cases/{name}");
        d.gitfile(&rel, &text);
        let p = locate(&d.path(&rel));
        assert_eq!(is_task(&p), task, "{name}: {p:?}");
        if task {
            assert_eq!(p.project.expect(name).name, "repo", "{name}");
        }
    }
    // an empty folder called .git: a project for us, nothing for git
    d.dir("falso/.git");
    let p = locate(&d.path("falso"));
    assert_eq!(p.project.map(|p| p.name).as_deref(), Some("falso"));
}

#[test]
fn qa_submodule_bare_nested() {
    let d = Disk::new();
    let repo = locate(&d.path("repo")).project.unwrap();
    d.gitfile("repo/libs/sub", "gitdir: ../../.git/modules/libs/sub\n");
    let sub = locate(&d.path("repo/libs/sub"));
    assert!(!is_task(&sub));
    assert_eq!(sub.project.as_ref().map(|p| (p.name.as_str(), p.hint.as_deref())), Some(("sub", Some("repo"))));
    // the same submodule checked out in a worktree of the repo
    d.gitfile("wt/una/libs/sub", &format!("gitdir: {}\n", d.path("repo/.git/worktrees/una/modules/libs/sub")));
    let in_wt = locate(&d.path("wt/una/libs/sub"));
    assert!(!is_task(&in_wt), "a submodule is not a task: {in_wt:?}");
    // a worktree inside another repo wins over it
    d.gitfile("repo/.worktrees/dentro", &format!("gitdir: {}\n", d.path("repo/.git/worktrees/dentro")));
    let inside = locate(&d.path("repo/.worktrees/dentro"));
    assert!(is_task(&inside));
    assert_eq!(inside.project.as_ref().unwrap().id, repo.id);
    // bare repository: the folder itself has no .git
    d.dir("bares/motor.git/worktrees");
    d.gitfile("wt/m", &format!("gitdir: {}\n", d.path("bares/motor.git/worktrees/m")));
    assert_eq!(locate(&d.path("wt/m")).project.unwrap().name, "motor");
    assert!(locate(&d.path("bares/motor.git")).project.is_none());
}

#[test]
fn qa_submodule_under_a_folder_called_worktrees() {
    let d = Disk::new();
    d.gitfile("repo/libs/worktrees/x", "gitdir: ../../../.git/modules/libs/worktrees/x\n");
    let p = locate(&d.path("repo/libs/worktrees/x"));
    assert!(!is_task(&p), "submodule at libs/worktrees/x read as a linked worktree: {p:?}");
}

#[test]
fn qa_spellings_of_a_folder() {
    let d = Disk::new();
    let tree = "árbol Ñandú/Conexión-con-Orca";
    d.gitfile(tree, &format!("gitdir: {}\n", d.path("repo/.git/worktrees/c")));
    d.dir(&format!("{tree}/src"));
    let base = locate(&d.path(tree));
    assert!(is_task(&base));
    assert_eq!(base.name.as_deref(), Some("Conexión-con-Orca"));
    let plain = d.path(tree);
    for other in [
        plain.to_uppercase(),
        plain.replace('\\', "/"),
        format!("{plain}\\"),
        format!("{}/src\\..//", plain.replace('\\', "/")),
        d.path(&format!("{tree}/src")),
    ] {
        assert_eq!(locate(&other).id, base.id, "{other}");
    }
}

#[test]
fn qa_long_paths() {
    let d = Disk::new();
    let long = format!("hondo/{}/{}/{}", "a".repeat(100), "b".repeat(100), "c".repeat(100));
    d.gitfile(&long, &format!("gitdir: {}\n", d.path("repo/.git/worktrees/l")));
    let folder = d.path(&long);
    assert!(folder.len() > 300);
    let p = locate(&folder);
    assert!(is_task(&p), "over 260 characters: {p:?}");
    assert_eq!(p.name.unwrap().len(), 80);
}

/// The verbatim form is refused like any device path: no real rollout uses it.
#[cfg(windows)]
#[test]
fn qa_a_verbatim_cwd_is_refused() {
    let d = Disk::new();
    let folder = d.path("wt/una");
    assert!(is_task(&locate(&folder)));
    assert_eq!(locate(&format!(r"\\?\{folder}")).id, A);
}

#[test]
fn qa_two_clones_same_name_and_parent() {
    let d = Disk::new();
    for side in ["uno", "dos"] {
        d.dir(&format!("{side}/dev/app/.git"));
    }
    let [one, two] = ["uno", "dos"].map(|s| locate(&d.path(&format!("{s}/dev/app"))).project.unwrap());
    assert_ne!(one.id, two.id);
    assert_eq!((one.name, one.hint), (two.name, two.hint));
}

struct Bench {
    book: Book,
    reads: Reads,
    dismissals: Dismissals,
    disk: Disk,
    places: HashMap<String, PlaceView>,
}

impl Bench {
    fn new() -> Bench {
        Bench {
            book: Book::new(Box::new(LocalDisk), None),
            reads: Reads::default(),
            dismissals: Dismissals::default(),
            disk: Disk::new(),
            places: HashMap::new(),
        }
    }
    fn joins(&mut self, id: &str) -> &mut Turns {
        let folder = self.disk.path("wt/una");
        self.reads.folders.insert(id.into(), folder);
        self.reads.traces.entry(id.into()).or_default().turns.get_or_insert_with(Turns::default)
    }
    fn send(&mut self, d: Delta, now: i64) -> Delta {
        let out = self.book.apply(d, &self.reads, &self.dismissals, now).unwrap_or_default();
        for id in &out.places_removed {
            self.places.remove(id);
        }
        for p in &out.places_upserted {
            self.places.insert(p.id.clone(), p.clone());
        }
        out
    }
    fn gone(&mut self, id: &str, now: i64) -> Delta {
        self.send(Delta { sessions_removed: vec![id.into()], ..Delta::default() }, now)
    }
    fn task(&self) -> &PlaceView {
        let tasks: Vec<_> = self.places.values().filter(|p| is_task(p)).collect();
        assert_eq!(tasks.len(), 1, "{:?}", self.places);
        tasks[0]
    }
    fn way(&self) -> Vec<&str> {
        self.task().legs.iter().map(|l| l.session_id.as_str()).collect()
    }
}

#[test]
fn qa_deleted_worktree_with_a_live_session_reopened() {
    let mut b = Bench::new();
    turn(b.joins(A), NOW, NOW + 5, "m");
    b.send(delta(vec![session(A, NOW, NOW + 5, "idle")]), NOW + 10);
    let before = b.task().clone();
    std::fs::remove_dir_all(b.disk.path("wt/una")).unwrap();
    b.send(delta(vec![session(A, NOW, NOW + 20, "idle")]), NOW + 20);
    assert_eq!((b.task().id.clone(), b.task().project.clone()), (before.id.clone(), before.project.clone()));
    // it leaves (task gone) and comes back
    b.gone(A, NOW + 30);
    assert!(b.places.is_empty());
    b.send(delta(vec![session(A, NOW, NOW + 40, "idle")]), NOW + 40);
    assert_eq!(b.task().id, before.id);
}

#[test]
fn qa_same_millisecond() {
    let ways: Vec<_> = [[A, B], [B, A]]
        .into_iter()
        .map(|order| {
            let mut b = Bench::new();
            for id in order {
                turn(b.joins(id), NOW, NOW + 100, "m");
                b.send(delta(vec![session(id, NOW, NOW + 100, "idle")]), NOW + 200);
            }
            (b.task().session_ids.clone(), b.task().holder_id.clone(), b.task().legs.len())
        })
        .collect();
    assert_eq!(ways[0], ways[1], "the order of arrival changes the result");
    assert_eq!(ways[0].2, 2);
}

#[test]
fn qa_codex_claude_codex_with_pauses_and_permission_on_who_has_not_the_task() {
    let mut b = Bench::new();
    turn(b.joins(B), NOW, NOW + MIN, "gpt");
    b.send(delta(vec![session(B, NOW, NOW + MIN, "idle")]), NOW + MIN);
    turn(b.joins(A), NOW + 30 * MIN, NOW + 31 * MIN, "opus");
    b.send(delta(vec![session(A, NOW + 30 * MIN, NOW + 31 * MIN, "idle")]), NOW + 31 * MIN);
    let t = b.joins(B);
    t.ask(NOW + 90 * MIN);
    t.answer(NOW + 90 * MIN + 1, Some("gpt"));
    b.send(delta(vec![session(B, NOW, NOW + 90 * MIN + 1, "working")]), NOW + 90 * MIN + 2);
    assert_eq!(b.way(), [B, A, B]);
    assert_eq!(b.task().holder_id, B);
    // Claude now asks a permission while Codex works: it does not take the task, and keeps its wait
    let t = b.joins(A);
    t.ask(NOW + 91 * MIN);
    t.answer(NOW + 91 * MIN + 1, Some("opus"));
    let mut waits = session(A, NOW + 30 * MIN, NOW + 91 * MIN + 1, "waiting");
    waits.wait = serde_json::from_value(json!({"reason": "permission", "since": NOW + 91 * MIN + 1})).unwrap();
    let out = b.send(delta(vec![waits]), NOW + 91 * MIN + 2);
    assert!(out.sessions_upserted.iter().any(|s| s.id == A && s.wait.is_some()));
    assert_eq!(b.task().holder_id, B);
}

#[test]
fn qa_a_copy_comes_back_with_other_agents_and_the_first_session_leaves_and_returns() {
    let mut b = Bench::new();
    turn(b.joins(A), NOW, NOW + 5, "m");
    turn(b.joins(B), NOW + 10, NOW + 15, "m");
    let mut first = session(A, NOW, NOW + 5, "idle");
    first.agents.push(serde_json::from_value(agent("uno", NOW + 5)).unwrap());
    first.agents.push(serde_json::from_value(agent("dos", NOW + 5)).unwrap());
    b.send(delta(vec![first, session(B, NOW + 10, NOW + 15, "idle")]), NOW + 20);
    let closed = b.gone(A, NOW + 30);
    assert_eq!(closed.sessions_upserted[0].id, A);
    let mut back = session(A, NOW, NOW + 40, "idle");
    back.agents.push(serde_json::from_value(agent("tres", NOW + 40)).unwrap());
    let out = b.send(delta(vec![back]), NOW + 40);
    let mut gone: Vec<_> = out.agents_removed.iter().map(|(_, a)| a.as_str()).collect();
    gone.sort();
    assert_eq!(gone, ["dos", "uno"]);
    assert_eq!(b.task().session_ids, [A, B]);
    // the last live one leaves after the first: nothing stays
    b.gone(A, NOW + 50);
    let out = b.gone(B, NOW + 60);
    assert_eq!(out.sessions_removed.len(), 2);
    assert!(b.places.is_empty());
}

#[test]
fn qa_third_tool_without_turns_and_clock_going_back() {
    let mut b = Bench::new();
    turn(b.joins(A), NOW, NOW + 5, "m");
    b.reads.folders.insert(C.into(), b.disk.path("wt/una"));
    b.send(delta(vec![session(A, NOW, NOW + 5, "idle"), session(C, NOW + 10, NOW + 20, "idle")]), NOW + 30);
    assert_eq!(b.way(), [A, C]);
    // the clock goes back one hour
    let t = b.joins(A);
    t.ask(NOW - 60 * MIN);
    t.answer(NOW - 60 * MIN + 1, Some("m"));
    b.send(delta(vec![session(A, NOW, NOW - 60 * MIN, "working")]), NOW - 60 * MIN + 2);
    assert_eq!(b.task().holder_id, A);
    for leg in &b.task().legs {
        assert!(leg.ended_at.map_or(true, |end| end >= leg.started_at), "{leg:?}");
    }
    assert!(b.book.deadline().map_or(true, |due| due > NOW - 60 * MIN));
}

#[test]
fn qa_dismissed_file_old_corrupt_and_full() {
    let d = Disk::new();
    let path = PathBuf::from(d.path("dismissed.json"));
    for bad in ["", "{", "[]", "{\"v\":2,\"sessions\":{}}", "{\"v\":1,\"sessions\":{\"x\":{\"at\":\"a\"}}}"] {
        std::fs::write(&path, bad).unwrap();
        assert!(Dismissals::load(&path, NOW, true).is_empty(), "{bad}");
    }
    let mut all = Dismissals::load(&path, NOW, true);
    for n in 0..500 {
        all.insert(&format!("vieja-{n}"), NOW - 1000 + n, NOW);
    }
    for id in [A, B, "task:0123456789abcdef"] {
        all.insert(id, NOW, NOW);
    }
    let read = Dismissals::load(&path, NOW, false);
    assert_eq!(read.len(), 500);
    assert!([A, B, "task:0123456789abcdef"].iter().all(|id| read.get(id).is_some()));
    // full of entries dated after now (the clock went back): the new one must stay
    let mut all = Dismissals::default();
    for n in 0..500 {
        all.insert(&format!("futura-{n}"), NOW + 1000 + n, NOW);
    }
    all.insert(A, NOW, NOW);
    assert!(all.get(A).is_some(), "a dismissal made at the cap is thrown away at once");
    // nor is it thrown away by the next ones
    all.insert(B, NOW + 1, NOW);
    assert!(all.get(A).is_some() && all.get(B).is_some());
    assert_eq!(all.len(), 500);
}

// ---- real Claude transcripts -------------------------------------------------

struct Dead;
impl ProcessProbe for Dead {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

struct Pair<'a>(&'a Office, &'a Reads);
impl Readers for Pair<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        if id == A { self.0.folder(id) } else { self.1.folder(id) }
    }
    fn trace(&self, id: &str) -> Trace {
        if id == A { self.0.trace(id) } else { self.1.trace(id) }
    }
}

const T0: &str = "2026-12-01T11:00:00Z";

fn ts(seconds: i64) -> String {
    format!("2026-12-01T11:00:{seconds:02}Z")
}

fn user(s: i64, content: Value) -> Value {
    json!({"type": "user", "timestamp": ts(s), "message": {"role": "user", "content": content}})
}

fn said(s: i64, stop: &str, content: Value) -> Value {
    json!({"type": "assistant", "timestamp": ts(s),
        "message": {"id": format!("m{s}"), "model": "claude-opus-5-5", "stop_reason": stop, "content": content}})
}

fn claude(d: &Disk, rows: &[Value], now: i64) -> (Office, PathBuf) {
    let file = PathBuf::from(d.path("claude/projects/C--x")).join(format!("{A}.jsonl"));
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let mut rows = rows.to_vec();
    rows[0]["cwd"] = json!(d.path("wt/una"));
    std::fs::write(&file, rows.iter().map(|r| format!("{r}\n")).collect::<String>()).unwrap();
    filetime::set_file_mtime(&file, filetime::FileTime::from_unix_time(now / 1000, 0)).unwrap();
    let cfg = Config { claude_dir: d.path("claude").into(), use_session_registry: false, ..Config::default() };
    let mut office = Office::new(cfg, Box::new(Dead));
    office.initial_scan(now);
    (office, file)
}

/// Who has the task and whether the leg of Claude goes on, with `rows` of Claude and Codex at work since 11:00:10.
fn with_codex(d: &Disk, rows: &[Value], now: i64, status: &str) -> (String, bool) {
    let t0 = office_core::line::parse_ts(T0);
    let (mut office, _) = claude(d, rows, now);
    office.tick(now);
    let mut reads = Reads::default();
    reads.folders.insert(B.into(), d.path("wt/una"));
    let t = reads.traces.entry(B.into()).or_default().turns.get_or_insert_with(Turns::default);
    t.ask(t0 + 10_000);
    t.answer(t0 + 11_000, Some("gpt"));
    let mut all = office.snapshot();
    assert_eq!(serde_json::to_value(all.sessions[0].status).unwrap(), status, "{rows:?}");
    all.sessions.push(session(B, t0 + 10_000, now - 5_000, "working"));
    let mut book = Book::new(Box::new(LocalDisk), None);
    book.snapshot(&mut all, &Pair(&office, &reads), &Dismissals::default(), now);
    let mut legs = all.places[0].legs.iter().rev();
    let live = legs.find(|leg| leg.session_id == A).is_some_and(|leg| leg.ended_at.is_none());
    (all.places[0].holder_id.clone(), live)
}

fn calls() -> Vec<Value> {
    let call = json!([{"type": "tool_use", "id": "t1", "name": "Skill", "input": {"skill": "inventada"}}]);
    vec![user(0, json!("x")), said(2, "tool_use", call)]
}

/// A second session that starts while Claude works; then something that looks like a request arrives mid-turn.
#[test]
fn qa_what_arrives_mid_turn_does_not_give_the_task_away() {
    let now = office_core::line::parse_ts(T0) + 30_000;
    let d = Disk::new();
    let result = user(20, json!([{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]));
    let flagged = |flag: &str, content: Value| {
        let mut line = user(21, content);
        line[flag] = json!(true);
        line
    };
    for extra in [
        None,
        Some(flagged("isMeta", json!([{"type": "text", "text": "Base directory for this skill: x"}]))),
        Some(flagged("isCompactSummary", json!("This session is being continued"))),
        Some(user(21, json!("<task-notification>x</task-notification>"))),
        Some(user(21, json!("un mensaje en cola"))),
    ] {
        // with the result of the tool just before, and with nothing since Codex began
        for result in [Some(&result), None] {
            let rows: Vec<Value> = calls().into_iter().chain(result.cloned()).chain(extra.clone()).collect();
            assert_eq!(with_codex(&d, &rows, now, "working"), (A.to_string(), true), "{extra:?}");
        }
    }
}

#[test]
fn qa_what_arrives_at_rest_does_not_take_the_task() {
    let now = office_core::line::parse_ts(T0) + 30_000;
    let d = Disk::new();
    let mut caveat = user(20, json!("<local-command-caveat>x"));
    caveat["isMeta"] = json!(true);
    let model = user(21, json!("<command-name>/model</command-name>"));
    let rest = vec![user(0, json!("x")), said(2, "end_turn", json!([]))];
    for extra in [vec![caveat.clone()], vec![model.clone()], vec![caveat, model]] {
        let rows: Vec<Value> = rest.iter().cloned().chain(extra).collect();
        assert_eq!(with_codex(&d, &rows, now, "working"), (B.to_string(), false), "{rows:?}");
    }
}

/// Cut by a limit or by the user, and asked to go on while Codex works: Codex keeps the task.
#[test]
fn qa_a_cut_turn_comes_back_as_a_new_one() {
    let now = office_core::line::parse_ts(T0) + 30_000;
    let d = Disk::new();
    let mut limit = said(5, "stop_sequence", json!([]));
    limit["message"]["model"] = json!("<synthetic>");
    limit["isApiErrorMessage"] = json!(true);
    limit["error"] = json!("rate_limit");
    limit["quotaLimits"] = json!({"status": "rejected", "rateLimitType": "five_hour", "resetsAt": 1_796_130_000});
    let by_user = |text: &str| user(5, json!([{"type": "text", "text": text}]));
    for cut in [limit, by_user("[Request interrupted by user]"), by_user("[Request interrupted by user for tool use]")] {
        let mut rows = calls();
        rows.push(cut);
        assert_eq!(with_codex(&d, &rows, now, "idle").0, B, "{rows:?}");
        rows.push(user(20, json!("seguí")));
        assert_eq!(with_codex(&d, &rows, now, "working"), (B.to_string(), false), "{rows:?}");
        rows.push(said(22, "tool_use", json!([])));
        assert_eq!(with_codex(&d, &rows, now, "working"), (B.to_string(), true), "{rows:?}");
    }
}

/// Claude says idle after five minutes without signs; the task waits for ten.
#[test]
fn qa_idle_before_ten_quiet_minutes_keeps_the_task() {
    let t0 = office_core::line::parse_ts(T0);
    let d = Disk::new();
    let rows = vec![user(0, json!("x")), said(2, "tool_use", json!([]))];
    for (minutes, holder) in [(6, A), (9, A), (11, B)] {
        let (who, live) = with_codex(&d, &rows, t0 + minutes * MIN, "idle");
        assert_eq!((who.as_str(), live), (holder, false), "{minutes} minutes");
    }
}

/// Dismissed, and then Claude writes again without a new request of the user.
#[test]
fn qa_work_after_dismissal_without_a_new_prompt_has_a_way() {
    let t0 = office_core::line::parse_ts(T0);
    let d = Disk::new();
    let rows = vec![user(0, json!("x")), said(2, "end_turn", json!([]))];
    let (mut office, file) = claude(&d, &rows, t0 + 5_000);
    let reads = Reads::default();
    let mut book = Book::new(Box::new(LocalDisk), None);
    let mut all = office.snapshot();
    book.snapshot(&mut all, &Pair(&office, &reads), office.dismissals(), t0 + 5_000);
    let task = all.places[0].id.clone();
    let (result, gone) = office.dismiss(A, t0 + 10_000);
    assert_eq!(result, DismissResult::Dismissed);
    office.config_and_dismissals().1.insert(&task, t0 + 10_000, t0 + 10_000);
    book.apply(gone.unwrap(), &Pair(&office, &reads), office.dismissals(), t0 + 10_000);

    let mut text = std::fs::read_to_string(&file).unwrap();
    text.push_str(&format!("{}\n", said(30, "end_turn", json!([{"type": "text", "text": "x"}]))));
    std::fs::write(&file, text).unwrap();
    let back = office.on_paths_changed(&[file], t0 + 31_000).expect("it comes back");
    let out = book.apply(back, &Pair(&office, &reads), office.dismissals(), t0 + 31_000).unwrap();
    let place = &out.places_upserted[0];
    assert!(!place.legs.is_empty(), "a task on screen with no way at all: {place:?}");
}

/// Past six closed copies, one that lost its island comes back and another first one never does.
#[test]
fn qa_more_than_six_copies_and_one_of_the_trimmed_returns() {
    let mut b = Bench::new();
    let ids: Vec<String> = (0..10).map(|n| format!("otra:ses_{n:02}")).collect();
    let mut live: HashMap<String, SessionView> = HashMap::new();
    for (n, id) in ids.iter().enumerate() {
        let at = NOW + n as i64 * 1000;
        turn(b.joins(id), at, at + 5, "m");
        live.insert(id.clone(), session(id, at, at + 5, "idle"));
        b.send(delta(vec![live[id].clone()]), at + 10);
    }
    for id in &ids[..9] {
        b.gone(id, NOW + 20_000);
    }
    let shown = b.task().session_ids.clone();
    assert_eq!(shown.len(), 7, "{shown:?}");
    assert_eq!(shown[0], ids[0], "the first one stays");
    assert!(!shown.contains(&ids[1]));
    assert_eq!((b.task().legs.len(), b.task().more_legs), (10, 0));
    let out = b.send(delta(vec![live[&ids[1]].clone()]), NOW + 30_000);
    assert!(out.sessions_upserted.iter().any(|s| s.id == ids[1]));
    assert_eq!((b.task().session_ids.len(), b.task().legs.len()), (8, 10));
}

/// Claude Code with its process, that can end.
struct Process(std::sync::Arc<std::sync::atomic::AtomicBool>);
impl ProcessProbe for Process {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        self.0.load(std::sync::atomic::Ordering::Relaxed)
    }
}

/// The process of Claude ends in the middle of a command while Codex goes on, and comes back within the grace.
#[test]
fn qa_a_closed_session_does_not_look_busy_during_its_grace() {
    use office_core::{Activity, SessionStatus};
    use std::sync::atomic::{AtomicBool, Ordering};
    let now = office_core::line::parse_ts(T0) + 30_000;
    let d = Disk::new();
    let call = json!([{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "PRIV-COMANDO"}}]);
    claude(&d, &[user(0, json!("x")), said(2, "tool_use", call)], now);
    let registry = json!({"pid": 7, "sessionId": A, "cwd": d.path("wt/una"), "startedAt": now - 30_000, "updatedAt": now - 1_000,
        "status": "busy", "kind": "interactive"});
    d.dir("claude/sessions");
    std::fs::write(d.path("claude/sessions/7.json"), registry.to_string()).unwrap();
    let alive = std::sync::Arc::new(AtomicBool::new(true));
    let cfg = Config { claude_dir: d.path("claude").into(), ..Config::default() };
    let grace = i64::from(cfg.closed_grace_seconds) * 1000;
    let mut office = Office::new(cfg, Box::new(Process(alive.clone())));
    office.initial_scan(now);
    let mut b = Bench::new();
    b.reads.folders.insert(B.into(), d.path("wt/una"));
    let t = b.reads.traces.entry(B.into()).or_default().turns.get_or_insert_with(Turns::default);
    t.ask(now - 10_000);
    t.answer(now - 9_000, Some("gpt"));
    let mut all = office.snapshot();
    all.sessions.push(session(B, now - 10_000, now, "working"));
    b.book.snapshot(&mut all, &Pair(&office, &b.reads), &b.dismissals, now);
    assert_eq!((all.places.len(), all.sessions.len()), (1, 2));
    let mut main = all.sessions.iter().find(|s| s.id == A).unwrap().agents[0].clone();
    let busy = main.clone();
    assert!(busy.activity == Activity::Running && busy.tool_name.is_some());
    let mut status = SessionStatus::Working;
    let mut step = |up: bool, at: i64| {
        alive.store(up, Ordering::Relaxed);
        office.request_rescan();
        if let Some(out) = office.poll(at).and_then(|d| b.book.apply(d, &Pair(&office, &b.reads), &b.dismissals, at)) {
            assert!(out.sessions_removed.is_empty());
            for s in out.sessions_upserted.iter().filter(|s| s.id == A) {
                status = s.status;
            }
            for (_, agent) in out.agents_upserted.iter().filter(|(id, agent)| id == A && agent.id == "main") {
                main = agent.clone();
            }
        }
        (status, main.clone())
    };
    let (status, main) = step(false, now + 5_000);
    assert_eq!((status, main.activity, main.tool_name, main.target), (SessionStatus::Closed, Activity::Sleeping, None, None));
    assert_eq!(step(true, now + 6_000), (SessionStatus::Working, busy));
    step(false, now + 7_000);
    let (status, main) = step(false, now + 8_000 + grace);
    assert_eq!((status, main.activity), (SessionStatus::Closed, Activity::Sleeping), "as a copy it is the same");
}

/// A Claude request that nobody answered, or a late line of the tool, does not stretch the turn that ended.
#[test]
fn qa_signs_at_rest_do_not_stretch_an_ended_turn() {
    let now = office_core::line::parse_ts(T0) + 50_000;
    let d = Disk::new();
    let done = vec![user(0, json!("x")), said(2, "end_turn", json!([]))];
    let hook = |s: i64| json!({"type": "system", "subtype": "stop_hook_summary", "timestamp": ts(s)});
    let result = user(20, json!([{"type": "tool_result", "tool_use_id": "viejo", "content": "ok"}]));
    for late in [vec![user(20, json!("/model")), hook(21), hook(22)], vec![hook(20)], vec![result]] {
        // Codex began at 11:00:10; Claude answers again at 11:00:40
        let again = [user(40, json!("x")), said(42, "end_turn", json!([]))];
        let rows: Vec<Value> = done.iter().cloned().chain(late.clone()).chain(again).collect();
        let (office, _) = claude(&d, &rows, now);
        let mut b = Bench::new();
        b.reads.folders.insert(B.into(), d.path("wt/una"));
        let t0 = now - 50_000;
        turn(b.reads.traces.entry(B.into()).or_default().turns.get_or_insert_with(Turns::default), t0 + 10_000, t0 + 15_000, "gpt");
        let mut all = office.snapshot();
        all.sessions.push(session(B, t0 + 10_000, t0 + 15_000, "idle"));
        b.book.snapshot(&mut all, &Pair(&office, &b.reads), &b.dismissals, now);
        let legs: Vec<_> = all.places[0].legs.iter().map(|leg| (leg.session_id.as_str(), leg.ended_at.unwrap() - t0)).collect();
        assert_eq!(legs, [(A, 2_000), (B, 15_000), (A, 42_000)], "{late:?}");
    }
}

/// `SessionView.gitBranch` of Claude follows the same rule as the one of the task.
#[test]
fn qa_a_branch_that_is_a_path_is_not_shown() {
    let now = office_core::line::parse_ts(T0) + 30_000;
    let d = Disk::new();
    let shown = |branch: &str| {
        let mut rows = vec![user(0, json!("x")), said(2, "end_turn", json!([]))];
        rows[0]["gitBranch"] = json!(branch);
        claude(&d, &rows, now).0.snapshot().sessions[0].git_branch.clone()
    };
    assert_eq!(shown("alejogaisser/Conexión-con-Orca").as_deref(), Some("alejogaisser/Conexión-con-Orca"));
    for path in [r"C:\Users\PRIV-x\proyecto", "/home/PRIV-x/proyecto", "C:/Users/PRIV-x", "HEAD"] {
        assert_eq!(shown(path), None, "{path}");
    }
}
