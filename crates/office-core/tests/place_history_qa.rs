//! QA of slice 7: cases that try to break it. The harness is the one of place_history.rs; all data is invented.
#![allow(dead_code, unused_imports)]
use office_core::codex::IncrementalReader;
use office_core::discovery::slug_for;
use office_core::launch::{Claim, Launches, Mark};
use office_core::line::parse_ts;
use office_core::office::ClaudeShelf;
use office_core::place::{
    Book, Disk, Folder, History, Listing, LocalDisk, Look, OldFile, Past, Readers, Shelf, Trace, Turns, CYCLE_BYTES,
};
use office_core::{
    Config, Delta, Dismissals, LegView, Office, PlaceView, ProcessProbe, SessionView, Snapshot, ToolView,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const DAY: i64 = 24 * 60 * 60_000;
const CLAUDE_CAP: usize = (256 + 64) * 1024;
const CODEX_CAP: usize = 256 * 1024;
/// The live session of the task.
const LIVE: &str = "11111111-aaaa-4aaa-8aaa-111111111111";
const OLD: &str = "22222222-bbbb-4bbb-8bbb-222222222222";
const CX: &str = "01a29fe2-1111-4111-8111-111111111111";
const CX2: &str = "01a29fe2-2222-4222-8222-222222222222";

fn now() -> i64 {
    parse_ts("2026-12-08T12:00:00Z")
}

fn at(time: &str) -> i64 {
    parse_ts(time)
}

fn codex_id(id: &str) -> String {
    format!("codex:{id}")
}

// ---- what counts -----------------------------------------------------------

/// Bytes read of each file, and by which half.
type Reads = Arc<Mutex<Vec<(PathBuf, &'static str, usize)>>>;

struct Counted<S>(S, Reads);

impl<S: Shelf> Shelf for Counted<S> {
    fn list(&self, roots: &[Folder], since: i64) -> Listing {
        self.0.list(roots, since)
    }

    fn file_bytes(&self) -> usize {
        self.0.file_bytes()
    }

    fn head(&self, file: &Path) -> (Option<Past>, usize) {
        let (past, bytes) = self.0.head(file);
        self.1.lock().unwrap().push((file.to_owned(), "head", bytes));
        (past, bytes)
    }

    fn rest(&self, file: &Path, past: &mut Past) -> usize {
        let bytes = self.0.rest(file, past);
        self.1.lock().unwrap().push((file.to_owned(), "rest", bytes));
        bytes
    }
}

/// The real disk, writing down what is looked at.
#[derive(Clone, Default)]
struct Watched(Arc<Mutex<Vec<PathBuf>>>);

impl Disk for Watched {
    fn is_fixed(&self, drive: char) -> bool {
        LocalDisk.is_fixed(drive)
    }

    fn look(&self, path: &Path) -> Look {
        self.0.lock().unwrap().push(path.to_owned());
        LocalDisk.look(path)
    }

    fn head(&self, path: &Path, max: usize) -> Option<Vec<u8>> {
        LocalDisk.head(path, max)
    }
}

// ---- the files -------------------------------------------------------------

/// `PRIV-CASA/dev/app` with its worktree `PRIV-CASA/wt/una`, and the folders of Claude and Codex.
struct Repo {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Repo {
    fn new() -> Repo {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("PRIV-CASA");
        let repo = Repo { _tmp: tmp, root };
        std::fs::create_dir_all(repo.root.join("dev/app/.git")).unwrap();
        std::fs::create_dir_all(repo.root.join("claude/projects")).unwrap();
        std::fs::create_dir_all(repo.root.join("codex")).unwrap();
        repo.worktree("wt/una");
        repo
    }

    fn path(&self, dir: &str) -> String {
        dir.split('/').fold(self.root.clone(), |path, part| path.join(part)).to_str().unwrap().to_owned()
    }

    fn worktree(&self, dir: &str) {
        let name = dir.rsplit('/').next().unwrap();
        std::fs::create_dir_all(self.path(dir)).unwrap();
        let git = self.path(&format!("dev/app/.git/worktrees/{name}"));
        std::fs::write(Path::new(&self.path(dir)).join(".git"), format!("gitdir: {git}\n")).unwrap();
    }

    fn slug_dir(&self, dir: &str) -> PathBuf {
        self.root.join("claude").join("projects").join(slug_for(&self.path(dir)))
    }

    /// A transcript in the folder of `projects/` of the worktree.
    fn claude(&self, id: &str, rows: &[Value]) -> PathBuf {
        let path = self.slug_dir("wt/una").join(format!("{id}.jsonl"));
        write(&path, rows, now());
        path
    }

    fn codex(&self, id: &str, rows: &[Value]) -> PathBuf {
        let path = self.root.join(format!("codex/2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl"));
        write(&path, rows, now());
        path
    }

    /// The usual closed Claude session: asked and answered.
    fn old_claude(&self, id: &str, from: &str, to: &str, model: &str) -> PathBuf {
        self.claude(id, &[asked(from, &self.path("wt/una")), answered(to, model)])
    }

    fn old_codex(&self, id: &str, from: &str, to: &str, model: &str) -> PathBuf {
        let rows = [meta(id, from, &self.path("wt/una"), json!({})), context(from, model), used(to, 7)];
        self.codex(id, &rows)
    }
}

fn write(path: &Path, rows: &[Value], modified: i64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = rows.iter().map(|row| format!("{row}\n")).collect();
    std::fs::write(path, text).unwrap();
    touch(path, modified);
}

fn touch(path: &Path, modified: i64) {
    filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(modified / 1000, 0)).unwrap();
}

fn asked(ts: &str, cwd: &str) -> Value {
    json!({"type": "user", "timestamp": ts, "cwd": cwd, "message": {"role": "user", "content": "PRIV-PEDIDO"}})
}

fn answered(ts: &str, model: &str) -> Value {
    json!({"type": "assistant", "timestamp": ts,
        "message": {"id": ts, "model": model, "stop_reason": "end_turn", "content": [{"type": "text", "text": "PRIV-FIN"}]}})
}

fn meta(id: &str, ts: &str, cwd: &str, more: Value) -> Value {
    let mut payload = json!({"id": id, "cwd": cwd, "git": {"branch": "alejo/una", "repository_url": "https://PRIV-CLAVE@x/y"}});
    payload.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    json!({"timestamp": ts, "type": "session_meta", "payload": payload})
}

fn context(ts: &str, model: &str) -> Value {
    json!({"timestamp": ts, "type": "turn_context", "payload": {"model": model}})
}

fn used(ts: &str, output: u64) -> Value {
    let total = json!({"input_tokens": 10, "cached_input_tokens": 0, "output_tokens": output, "total_tokens": 10 + output});
    json!({"timestamp": ts, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": total}}})
}

fn message(ts: &str, mark: &str) -> Value {
    json!({"timestamp": ts, "type": "event_msg", "payload": {"type": "item_completed", "turn_id": "t",
        "item": {"type": "UserMessage", "client_id": mark, "content": "PRIV-PEDIDO"}}})
}

/// A line that says nothing, of about `bytes`.
fn filler(ts: &str, bytes: usize) -> Value {
    json!({"timestamp": ts, "type": "response_item", "payload": {"type": "message", "content": "x".repeat(bytes)}})
}

// ---- the app -----------------------------------------------------------------

#[derive(Default)]
struct Sessions {
    folders: HashMap<String, String>,
    traces: HashMap<String, Trace>,
}

impl Readers for Sessions {
    fn folder(&self, id: &str) -> Option<Folder> {
        Folder::new(self.folders.get(id)?)
    }

    fn trace(&self, id: &str) -> Trace {
        self.traces.get(id).cloned().unwrap_or_default()
    }
}

fn view(id: &str, started: i64, last: i64, status: &str) -> SessionView {
    let codex = id.starts_with("codex:");
    let tool = if codex { ToolView::new("codex", "Codex", &[]) } else { ToolView::new("claude", "Claude", &[]) };
    serde_json::from_value(json!({
        "id": id, "tool": tool, "title": "x", "project": "x", "cwd": "", "status": status, "source": "mtime",
        "startedAt": started, "lastActivityAt": last, "agents": [], "archivedDone": 0,
    }))
    .unwrap()
}

/// A turn that ended.
fn turns(from: i64, to: i64, model: &str) -> Turns {
    let mut turns = Turns::default();
    turns.ask(from);
    turns.answer(from, Some(model));
    turns.touch(to);
    turns.end();
    turns
}

struct App {
    repo: Repo,
    book: Book,
    history: History,
    sessions: Sessions,
    dismissals: Dismissals,
    places: HashMap<String, PlaceView>,
    reads: Reads,
    disk: Watched,
    /// Bytes read in each cycle.
    cycles: Vec<usize>,
}

impl App {
    fn new() -> App {
        let repo = Repo::new();
        let disk = Watched::default();
        let reads = Reads::default();
        let mut history = History::default();
        history.add(Counted(ClaudeShelf::new(repo.root.join("claude/projects")), reads.clone()));
        history.add(Counted(IncrementalReader::new(repo.root.join("codex")), reads.clone()));
        history.set_clock(|| 0);
        App {
            book: Book::new(Box::new(disk.clone()), Some(&repo.root)),
            repo,
            history,
            sessions: Sessions::default(),
            dismissals: Dismissals::default(),
            places: HashMap::new(),
            reads,
            disk,
            cycles: Vec::new(),
        }
    }

    fn apply(&mut self, delta: &Delta) {
        for id in &delta.places_removed {
            self.places.remove(id);
        }
        self.places.extend(delta.places_upserted.iter().map(|place| (place.id.clone(), place.clone())));
    }

    fn send(&mut self, delta: Delta) -> Option<Delta> {
        let out = self.book.apply(delta, &self.sessions, &self.dismissals, now());
        if let Some(delta) = &out {
            self.apply(delta);
        }
        out
    }

    /// A session in the app, in a folder of the repo, with one turn of its own.
    fn live(&mut self, id: &str, dir: &str, from: &str, to: &str, status: &str) {
        self.sessions.folders.insert(id.into(), self.repo.path(dir));
        let trace = Trace { turns: Some(turns(at(from), at(to), "claude-live")), ..Trace::default() };
        self.sessions.traces.entry(id.into()).or_insert(trace);
        self.send(Delta { sessions_upserted: vec![view(id, at(from), at(to), status)], ..Delta::default() });
    }

    /// The usual one: a Claude that started today in the worktree.
    fn start(&mut self) {
        self.live(LIVE, "wt/una", "2026-12-08T11:00:00Z", "2026-12-08T11:30:00Z", "idle");
    }

    fn gone(&mut self, id: &str) {
        self.send(Delta { sessions_removed: vec![id.into()], ..Delta::default() });
    }

    /// Runs the search to its end, as the worker does.
    fn search(&mut self) -> Vec<Delta> {
        let mut deltas = Vec::new();
        let mut time = now();
        while self.history.deadline(&self.book).is_some() {
            let before = self.reads.lock().unwrap().len();
            let delta = self.history.step(&mut self.book, &self.dismissals, time);
            if let Some(delta) = delta {
                self.apply(&delta);
                deltas.push(delta);
            }
            self.cycles.push(self.reads.lock().unwrap()[before..].iter().map(|read| read.2).sum());
            time += 20;
            assert!(self.cycles.len() < 1_000, "it never ends");
        }
        deltas
    }

    fn task(&self) -> &PlaceView {
        let mut tasks = self.places.values().filter(|place| place.id.starts_with("task:"));
        let task = tasks.next().expect("a task");
        assert!(tasks.next().is_none());
        task
    }

    fn legs(&self) -> Vec<(String, Option<String>)> {
        self.task().legs.iter().map(|leg| (leg.session_id.clone(), leg.model.clone())).collect()
    }

    fn ids(&self) -> Vec<&str> {
        self.task().legs.iter().map(|leg| leg.session_id.as_str()).collect()
    }

    fn leg(&self, id: &str) -> &LegView {
        self.task().legs.iter().find(|leg| leg.session_id == id).expect("its leg")
    }

    fn read_of(&self, id: &str) -> Vec<(&'static str, usize)> {
        let reads = self.reads.lock().unwrap();
        let of = reads.iter().filter(|read| read.0.to_str().unwrap().contains(id));
        of.map(|read| (read.1, read.2)).collect()
    }
}

fn id_c(n: u32) -> String {
    format!("33333333-cccc-4ccc-8ccc-{n:012}")
}

fn id_x(n: u32) -> String {
    format!("01a29fe2-cccc-4ccc-8ccc-{n:012}")
}

fn stamp(ms_after: u32) -> String {
    format!("2026-12-07T{:02}:{:02}:00Z", 10 + ms_after / 60, ms_after % 60)
}

// ---- nested worktrees --------------------------------------------------------

/// A worktree inside another one (`.claude/worktrees/x` of an agent), both alive: each gets its own sessions.
#[test]
fn qa_nested_worktrees_each_recover_their_own() {
    for n in 0..64 {
        let mut app = App::new();
        let inner = format!("wt/una/.claude/worktrees/dentro{n}");
        app.repo.worktree(&inner);
        app.start();
        app.live(&id_c(1), &inner, "2026-12-08T11:00:00Z", "2026-12-08T11:30:00Z", "idle");
        let outer_id = app.places.values().find(|p| p.holder_id == LIVE).unwrap().id.clone();
        let inner_id = app.places.values().find(|p| p.holder_id == id_c(1)).unwrap().id.clone();
        // the order of the two roots is the one of their ids: take the case where the outer one goes first
        if outer_id > inner_id {
            continue;
        }
        let cwd = app.repo.path(&inner);
        app.repo.codex(CX, &[meta(CX, &stamp(0), &cwd, json!({})), context(&stamp(0), "m"), used(&stamp(1), 5)]);
        app.search();
        let legs: Vec<&str> = app.places[&inner_id].legs.iter().map(|l| l.session_id.as_str()).collect();
        assert_eq!(legs, [codex_id(CX).as_str(), id_c(1).as_str()], "the inner task lost its closed session");
        return;
    }
    panic!("no order found");
}

// ---- Claude: a long first line ------------------------------------------------

fn long_prompt(bytes: usize) {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let mut first = asked("2026-12-07T15:00:00Z", &cwd);
    first["message"]["content"] = json!("p".repeat(bytes));
    app.repo.claude(OLD, &[first, answered("2026-12-07T15:30:00Z", "m")]);
    app.start();
    app.search();
    assert_eq!(app.ids(), [OLD, LIVE], "first prompt of {bytes} bytes; read {:?}", app.read_of(OLD));
}

#[test]
fn qa_claude_with_a_15_kib_first_prompt() {
    long_prompt(15 * 1024);
}

#[test]
fn qa_claude_with_a_17_kib_first_prompt() {
    long_prompt(17 * 1024);
}

#[test]
fn qa_claude_with_a_pasted_image_in_the_first_prompt() {
    long_prompt(200 * 1024);
}

/// Past the 256 KiB of AC27 the session is left out.
#[test]
fn qa_claude_with_a_first_line_past_the_cap() {
    let mut app = App::new();
    let mut first = asked("2026-12-07T15:00:00Z", &app.repo.path("wt/una"));
    first["message"]["content"] = json!("p".repeat(300 * 1024));
    app.repo.claude(OLD, &[first, answered("2026-12-07T15:30:00Z", "m")]);
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
    assert_eq!(app.read_of(OLD), [("head", 256 * 1024)]);
}

// ---- the cap of 32 ------------------------------------------------------------

#[test]
fn qa_32_newer_dismissed_sessions_do_not_hide_an_older_one() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-06T10:00:00Z", "2026-12-06T10:30:00Z", "the-old-one");
    for n in 0..32 {
        app.repo.old_claude(&id_c(n), &stamp(n), &stamp(n + 1), "m");
        app.dismissals.insert(&id_c(n), at("2026-12-07T20:00:00Z"), at(&stamp(n + 1)));
    }
    app.start();
    app.search();
    assert_eq!(app.ids(), [OLD, LIVE]);
}

#[test]
fn qa_more_than_32_sessions_are_counted() {
    let mut app = App::new();
    for n in 0..50 {
        app.repo.old_claude(&id_c(n), &stamp(n * 2), &stamp(n * 2 + 1), "m");
    }
    app.start();
    app.search();
    assert_eq!(app.task().legs.len(), 12);
    assert_eq!(app.task().legs.len() + app.task().more_legs as usize, 51, "more_legs says how many are left out");
}

// ---- order ----------------------------------------------------------------------

#[test]
fn qa_equal_hours_and_mixed_order_are_stable() {
    let run = || {
        let mut app = App::new();
        for n in 0..14 {
            app.repo.old_claude(&id_c(n), "2026-12-07T10:00:00Z", "2026-12-07T10:05:00Z", "m");
        }
        app.repo.old_codex(CX, "2026-12-08T11:00:00Z", "2026-12-08T11:30:00Z", "claude-live");
        app.start();
        app.search();
        assert_eq!(app.task().holder_id, LIVE);
        assert_eq!(app.task().session_ids, [LIVE.to_string()]);
        (app.legs(), app.task().more_legs)
    };
    let first = run();
    assert_eq!(first.1, 4);
    for _ in 0..5 {
        assert_eq!(run(), first);
    }
}

// ---- in the middle of the search ------------------------------------------------

fn many(app: &App) {
    let cwd = app.repo.path("wt/una");
    let ts = "2026-12-07T10:00:00Z";
    for n in 0..30 {
        app.repo.codex(&id_x(n), &[meta(&id_x(n), ts, &cwd, json!({})), used(ts, 3), filler(ts, 100 * 1024)]);
    }
}

fn some_cycles(app: &mut App, cycles: usize) {
    for _ in 0..cycles {
        let delta = app.history.step(&mut app.book, &app.dismissals, now());
        assert!(delta.is_none(), "it ended before time");
    }
}

#[test]
fn qa_task_dismissed_in_the_middle_and_a_new_session_starts() {
    let mut app = App::new();
    many(&app);
    app.start();
    some_cycles(&mut app, 2);
    let task = app.task().id.clone();
    app.dismissals.insert(LIVE, now() - 1000, at("2026-12-08T11:30:00Z"));
    app.dismissals.insert(&task, now() - 1000, now() - 1000);
    app.gone(LIVE);
    assert!(app.places.is_empty());
    app.live(&id_c(9), "wt/una", "2026-12-08T11:59:59Z", "2026-12-08T11:59:59Z", "working");
    app.search();
    assert_eq!(app.ids(), [id_c(9).as_str()]);
}

#[test]
fn qa_task_that_dies_in_the_middle_and_comes_back_is_looked_for_again() {
    let mut app = App::new();
    many(&app);
    app.start();
    some_cycles(&mut app, 2);
    app.gone(LIVE);
    app.search();
    assert!(app.places.is_empty(), "nothing revives a task that is gone");
    app.start();
    app.search();
    assert_eq!(app.task().legs.len() + app.task().more_legs as usize, 31);
}

#[test]
fn qa_one_that_arrives_and_closes_during_the_search_is_there_once() {
    let mut app = App::new();
    many(&app);
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "disk");
    app.start();
    some_cycles(&mut app, 2);
    app.live(OLD, "wt/una", "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "working");
    app.gone(OLD);
    let other = codex_id(&id_x(3));
    app.live(&other, "wt/una", "2026-12-07T10:00:00Z", "2026-12-07T10:00:00Z", "idle");
    app.gone(&other);
    app.search();
    let all = app.task().legs.clone();
    assert_eq!(all.iter().filter(|l| l.session_id == OLD).count(), 1);
    assert_eq!(app.leg(OLD).model.as_deref(), Some("claude-live"));
    assert!(all.iter().filter(|l| l.session_id == other).count() <= 1);
    assert_eq!(app.task().session_ids.len(), 3);
}

#[test]
fn qa_recovered_then_live_closed_dismissed_and_back() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "disk");
    app.start();
    app.search();
    for round in 0..3 {
        app.live(OLD, "wt/una", "2026-12-07T15:00:00Z", "2026-12-08T11:40:00Z", "working");
        assert_eq!(app.ids(), [OLD, LIVE], "round {round}");
        app.gone(OLD);
        assert_eq!(app.ids(), [OLD, LIVE], "round {round}");
        assert_eq!(app.task().holder_id, LIVE);
    }
    app.live(OLD, "wt/una", "2026-12-07T15:00:00Z", "2026-12-08T11:40:00Z", "idle");
    app.dismissals.insert(OLD, at("2026-12-08T11:45:00Z"), at("2026-12-08T11:40:00Z"));
    app.gone(OLD);
    assert_eq!(app.ids(), [LIVE]);
    assert_eq!(app.task().session_ids, [LIVE.to_string()]);
}

// ---- deltas against a snapshot -----------------------------------------------

/// The launcher of a recovered session shows up later, in another worktree: deltas and snapshot must agree.
#[test]
fn qa_a_late_launcher_in_another_worktree_deltas_match_the_snapshot() {
    let mut app = App::new();
    app.repo.worktree("wt/otra");
    launched(&app, CX, &mark(1));
    app.start();
    app.search();
    assert_eq!(app.ids().len(), 2);
    let trace = Trace { turns: Some(turns(at("2026-12-08T11:00:00Z"), at("2026-12-08T11:30:00Z"), "m")), launches: claims(&mark(1)), ..Trace::default() };
    app.sessions.traces.insert(id_c(1), trace);
    app.live(&id_c(1), "wt/otra", "2026-12-07T09:00:00Z", "2026-12-08T11:30:00Z", "idle");
    let by_deltas = app.places.clone();
    let mut all = Snapshot {
        sessions: vec![
            view(LIVE, at("2026-12-08T11:00:00Z"), at("2026-12-08T11:30:00Z"), "idle"),
            view(&id_c(1), at("2026-12-07T09:00:00Z"), at("2026-12-08T11:30:00Z"), "idle"),
        ],
        ..Snapshot::default()
    };
    app.book.snapshot(&mut all, &app.sessions, &app.dismissals, now());
    for place in &all.places {
        assert_eq!(by_deltas.get(&place.id), Some(place));
    }
}

const LAUNCH: &str = "2026-12-07T10:00:00Z";

fn mark(n: u8) -> String {
    format!("{}-{:032x}", at(LAUNCH), n)
}

fn claims(mark: &str) -> Arc<Vec<Claim>> {
    let mut launches = Launches::default();
    launches.call("main", "toolu_1", at(LAUNCH));
    launches.answer("main", "toolu_1", at(LAUNCH), &[Mark::parse(mark).unwrap()]);
    launches.claims()
}

fn launched(app: &App, id: &str, mark: &str) {
    let cwd = app.repo.path("wt/una");
    app.repo.codex(id, &[meta(id, LAUNCH, &cwd, json!({})), message(LAUNCH, mark), context(LAUNCH, "m"), used("2026-12-07T10:05:00Z", 5)]);
}

// ---- forks of Claude -----------------------------------------------------------

#[test]
fn qa_a_claude_fork_that_copies_history() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let copied = [asked("2026-12-07T10:00:00Z", &cwd), answered("2026-12-07T10:30:00Z", "original")];
    app.repo.claude(OLD, &copied);
    let mut fork = copied.to_vec();
    fork.extend([asked("2026-12-07T16:00:00Z", &cwd), answered("2026-12-07T16:10:00Z", "bifurcada")]);
    app.repo.claude(&id_c(1), &fork);
    app.start();
    app.search();
    for leg in &app.task().legs {
        println!("FORK {} {:?} {} .. {:?}", leg.session_id, leg.model, leg.started_at - at("2026-12-07T10:00:00Z"), leg.ended_at.map(|e| e - at("2026-12-07T10:00:00Z")));
    }
}

// ---- hostile files -------------------------------------------------------------

#[test]
fn qa_hostile_files_do_not_break_or_overread() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let ts = "2026-12-07T10:00:00Z";
    let good_c = format!("{}\n{}\n", asked(ts, &cwd), answered(ts, "m"));
    let good_x = format!("{}\n{}\n{}\n", meta(&id_x(0), ts, &cwd, json!({})), context(ts, "m"), used(ts, 5));
    let mut bodies: Vec<Vec<u8>> = vec![
        Vec::new(),
        b"\n\n\n".to_vec(),
        b"{".to_vec(),
        vec![0xff; 200 * 1024],
        vec![b'\n'; 200 * 1024],
        vec![b'a'; 5 * 1024 * 1024],
        "é".repeat(100 * 1024).into_bytes(),
        b"[1,2,3]\nnull\ntrue\n\"x\"\n{}\n".to_vec(),
        "[".repeat(60_000).into_bytes(),
    ];
    // cut at every few bytes, also in the middle of a character
    let tail = format!("{}\n", asked(ts, "C:\\\u{e9}\u{1F600}"));
    for cut in (1..good_c.len()).step_by(7) {
        bodies.push(good_c.as_bytes()[..cut].to_vec());
    }
    for cut in 1..tail.len() {
        bodies.push(tail.as_bytes()[..cut].to_vec());
    }
    for (n, body) in bodies.iter().enumerate() {
        let path = app.repo.slug_dir("wt/una").join(format!("{}.jsonl", id_c(n as u32)));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, body).unwrap();
        touch(&path, now() - DAY);
    }
    let mut x = 100;
    for body in bodies.iter().take(9).cloned().chain((1..good_x.len()).step_by(5).map(|c| good_x.as_bytes()[..c].to_vec())) {
        for prefix in [Vec::new(), format!("{}\n", meta(&id_x(x), ts, &cwd, json!({}))).into_bytes()] {
            let path = app.repo.root.join(format!("codex/2026/12/01/rollout-2026-12-01T11-00-00-{}.jsonl", id_x(x)));
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, [prefix, body.clone()].concat()).unwrap();
            touch(&path, now() - DAY);
            x += 1;
        }
    }
    // a folder with the name of a session
    std::fs::create_dir_all(app.repo.slug_dir("wt/una").join(format!("{OLD}.jsonl"))).unwrap();
    app.start();
    app.search();
    for read in app.reads.lock().unwrap().iter() {
        let cap = if read.0.to_string_lossy().contains("rollout-") { CODEX_CAP } else { CLAUDE_CAP };
        assert!(read.2 <= cap, "{read:?}");
    }
    let mut per = HashMap::new();
    for read in app.reads.lock().unwrap().iter() {
        *per.entry(read.0.clone()).or_insert(0) += read.2;
    }
    for (path, bytes) in per {
        let cap = if path.to_string_lossy().contains("rollout-") { CODEX_CAP } else { CLAUDE_CAP };
        assert!(bytes <= cap, "{path:?} {bytes}");
    }
    assert!(app.cycles.iter().all(|&b| b <= CYCLE_BYTES), "{:?}", app.cycles);
}

#[test]
fn qa_files_that_change_or_vanish_during_the_search() {
    let mut app = App::new();
    many(&app);
    app.start();
    some_cycles(&mut app, 1);
    let day = app.repo.root.join("codex/2026/12/01");
    for (n, entry) in std::fs::read_dir(&day).unwrap().flatten().enumerate() {
        match n % 3 {
            0 => std::fs::remove_file(entry.path()).unwrap(),
            1 => std::fs::write(entry.path(), b"").unwrap(),
            _ => {
                use std::io::Write;
                std::fs::OpenOptions::new().append(true).open(entry.path()).unwrap().write_all(&vec![b'z'; 500_000]).unwrap();
            }
        }
    }
    app.search();
    assert!(app.task().legs.len() > 1);
    assert!(app.cycles.iter().all(|&b| b <= CYCLE_BYTES));
}

#[test]
fn qa_a_claude_session_whose_end_is_one_huge_line() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let mut last = answered("2026-12-07T15:30:00Z", "final");
    last["message"]["content"][0]["text"] = json!("z".repeat(100 * 1024));
    app.repo.claude(OLD, &[asked("2026-12-07T15:00:00Z", &cwd), answered("2026-12-07T15:01:00Z", "first"), asked("2026-12-07T15:02:00Z", &"q".repeat(20 * 1024)), last]);
    app.start();
    app.search();
    println!("HUGE-END model={:?} ended_min={:?}", app.leg(OLD).model, app.leg(OLD).ended_at.map(|e| (e - at("2026-12-07T15:00:00Z")) / 60_000));
}

#[cfg(windows)]
#[test]
fn qa_junctions_in_the_folders_of_codex_are_not_followed() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let ts = "2026-12-07T10:00:00Z";
    let far = app.repo.root.join("lejos");
    let path = far.join(format!("rollout-2026-12-02T11-00-00-{CX}.jsonl"));
    write(&path, &[meta(CX, ts, &cwd, json!({})), used(ts, 5)], now() - DAY);
    std::fs::create_dir_all(app.repo.root.join("codex/2026/12")).unwrap();
    let link = app.repo.root.join("codex").join("2026").join("12").join("02");
    let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&far).output().unwrap();
    assert!(made.status.success());
    app.start();
    app.search();
    std::fs::remove_dir(&link).unwrap();
    assert!(app.reads.lock().unwrap().is_empty());
}

/// How long the worst cycle takes with many files that cost few bytes, with the real clock. It only says it.
#[test]
#[ignore = "3,000 files: a measurement"]
fn qa_time_of_a_cycle_with_many_files() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let ts = "2026-12-07T10:00:00Z";
    for n in 0..std::env::var("QA_N").ok().and_then(|n| n.parse().ok()).unwrap_or(3000) {
        app.repo.codex(&id_x(n), &[meta(&id_x(n), ts, &cwd, json!({})), used(ts, 3)]);
    }
    let real = std::time::Instant::now();
    app.history.set_clock(move || real.elapsed().as_millis() as u64);
    app.start();
    for round in 0..2 {
        let mut worst = std::time::Duration::ZERO;
        let mut cycles = 0;
        while app.history.deadline(&app.book).is_some() {
            let start = std::time::Instant::now();
            app.history.step(&mut app.book, &app.dismissals, now());
            worst = worst.max(start.elapsed());
            cycles += 1;
            assert!(cycles < 1000);
        }
        println!("TIME round {round}: {cycles} cycles, worst {worst:?}");
        app.gone(LIVE);
        app.start();
    }
}
