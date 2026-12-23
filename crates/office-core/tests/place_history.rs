//! The way of a task after a restart (docs/plan/tarea-unica.md, slice 7): its closed sessions are found on disk.
//! Every folder, name and id here is invented.
use office_core::codex::IncrementalReader;
use office_core::discovery::slug_for;
use office_core::launch::{Claim, Launches, Mark};
use office_core::line::parse_ts;
use office_core::office::ClaudeShelf;
use office_core::place::{
    Book, Disk, Folder, History, LocalDisk, Look, OldFile, Past, Readers, Shelf, Trace, Turns, CYCLE_BYTES,
};
use office_core::{
    Config, Delta, Dismissals, LegView, Office, PlaceView, ProcessProbe, SessionView, Snapshot, ToolView,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const DAY: i64 = 24 * 60 * 60_000;
const CLAUDE_CAP: usize = 80 * 1024;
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
    fn list(&self, roots: &[Folder], since: i64) -> Vec<OldFile> {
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
        write(&path, rows, now() - DAY);
        path
    }

    fn codex(&self, id: &str, rows: &[Value]) -> PathBuf {
        let path = self.root.join(format!("codex/2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl"));
        write(&path, rows, now() - DAY);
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

// ---- AC25 ----------------------------------------------------------------------

#[test]
fn ac25_a_live_task_recovers_its_closed_sessions_as_partial_legs() {
    let mut app = App::new();
    let cx = app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "gpt-6.2-sol");
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "claude-sonnet-5-5-20261201");
    app.start();
    assert_eq!(app.task().legs.len(), 1, "the way begins with what is in the app");
    let deltas = app.search();

    let task = app.task();
    let legs: Vec<_> = task
        .legs
        .iter()
        .map(|leg| (leg.session_id.as_str(), leg.tool.label.as_str(), leg.started_at, leg.ended_at, leg.partial))
        .collect();
    let (codex, t) = (codex_id(CX), at);
    assert_eq!(
        legs,
        [
            (codex.as_str(), "Codex", t("2026-12-07T10:00:00Z"), Some(t("2026-12-07T10:20:00Z")), true),
            (OLD, "Claude", t("2026-12-07T15:00:00Z"), Some(t("2026-12-07T15:30:00Z")), true),
            (LIVE, "Claude", t("2026-12-08T11:00:00Z"), Some(t("2026-12-08T11:30:00Z")), false),
        ]
    );
    assert_eq!(app.leg(&codex).model.as_deref(), Some("gpt-6.2-sol"));
    assert_eq!(app.leg(OLD).model.as_deref(), Some("claude-sonnet-5-5-20261201"));
    assert_eq!(task.started_at, t("2026-12-07T10:00:00Z"), "it does not seem to start with the last one");

    // neither rows nor arrows, and it never has the task
    assert_eq!((task.session_ids.as_slice(), task.holder_id.as_str()), ([LIVE.to_string()].as_slice(), LIVE));
    assert_eq!(task.branch, None, "the branch is the one of whoever has the task");
    assert_eq!(deltas.len(), 1);
    assert_eq!((deltas[0].places_upserted.len(), deltas[0].sessions_upserted.len()), (1, 0));
    assert!(deltas[0].agents_upserted.is_empty() && deltas[0].places_removed.is_empty());
    assert!(cx.exists());

    // and a snapshot says the same
    let mut all = Snapshot { sessions: vec![view(LIVE, t("2026-12-08T11:00:00Z"), t("2026-12-08T11:30:00Z"), "idle")], ..Snapshot::default() };
    app.book.snapshot(&mut all, &app.sessions, &app.dismissals, now());
    assert_eq!((all.places.len(), &all.places[0], all.sessions.len()), (1, app.task(), 1));
    assert!(app.history.deadline(&app.book).is_none(), "it is not looked for again");
}

struct Dead;

impl ProcessProbe for Dead {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

#[test]
fn ac25_after_a_restart_of_the_app_the_way_is_there() {
    let repo = Repo::new();
    let time = now();
    repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "gpt-6.2-sol");
    let live = repo.claude(LIVE, &[asked("2026-12-08T11:59:00Z", &repo.path("wt/una")), answered("2026-12-08T11:59:30Z", "claude-opus-5-5")]);
    touch(&live, time);
    let cfg = Config { claude_dir: repo.root.join("claude"), use_session_registry: false, ..Config::default() };
    let mut office = Office::new(cfg, Box::new(Dead));
    office.initial_scan(time);
    let mut book = Book::new(Box::new(LocalDisk), Some(&repo.root));
    let mut all = office.snapshot();
    book.snapshot(&mut all, &office, &Dismissals::default(), time);
    assert_eq!((all.places.len(), all.places[0].legs.len()), (1, 1));

    let mut history = History::default();
    history.add(ClaudeShelf::new(repo.root.join("claude/projects")));
    history.add(IncrementalReader::new(repo.root.join("codex")));
    assert!(history.step(&mut book, &Dismissals::default(), time).is_none(), "the first cycle only lists");
    let delta = history.step(&mut book, &Dismissals::default(), time + 20).unwrap();
    let ids: Vec<&str> = delta.places_upserted[0].legs.iter().map(|leg| leg.session_id.as_str()).collect();
    assert_eq!(ids, [codex_id(CX).as_str(), LIVE], "and the live one is not found a second time");
    assert_eq!(delta.places_upserted[0].holder_id, LIVE);
}

#[test]
fn only_a_linked_worktree_with_a_live_session_is_looked_for() {
    // a main checkout: each session is its own task
    let mut app = App::new();
    let main = app.repo.slug_dir("dev/app").join(format!("{OLD}.jsonl"));
    write(&main, &[asked("2026-12-07T15:00:00Z", &app.repo.path("dev/app")), answered("2026-12-07T15:01:00Z", "m")], now() - DAY);
    app.live(LIVE, "dev/app", "2026-12-08T11:00:00Z", "2026-12-08T11:30:00Z", "idle");
    assert_eq!(app.history.deadline(&app.book), None);
    assert!(app.search().is_empty() && app.reads.lock().unwrap().is_empty());

    // a worktree whose only session says it is closed
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    app.live(LIVE, "wt/una", "2026-12-08T11:00:00Z", "2026-12-08T11:30:00Z", "closed");
    assert_eq!(app.history.deadline(&app.book), None);
    assert!(app.search().is_empty() && app.reads.lock().unwrap().is_empty());
    // it works again: now it is looked for
    app.live(LIVE, "wt/una", "2026-12-08T11:00:00Z", "2026-12-08T11:31:00Z", "working");
    app.search();
    assert_eq!(app.ids(), [OLD, LIVE]);
}

#[test]
fn what_is_found_never_has_the_task() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    // the live one has not been answered yet, and the closed one has the only turn
    app.sessions.traces.insert(LIVE.into(), Trace { turns: Some(Turns::default()), ..Trace::default() });
    app.start();
    app.search();
    assert_eq!(app.ids(), [OLD]);
    assert_eq!((app.task().holder_id.as_str(), app.task().session_ids.len()), (LIVE, 1));
}

#[test]
fn a_session_in_the_app_is_never_there_twice() {
    let mut app = App::new();
    app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "gpt-6.2-sol");
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "claude-old");
    app.start();
    // one of them is already in the app
    app.live(OLD, "wt/una", "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "idle");
    app.search();
    let codex = codex_id(CX);
    assert_eq!(app.ids(), [codex.as_str(), OLD, LIVE]);
    assert!(!app.leg(OLD).partial, "its own turns, not the ones of the disk");

    // the other one comes back afterwards: its reader says more than the disk
    app.live(&codex, "wt/una", "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "idle");
    assert_eq!(app.ids(), [codex.as_str(), OLD, LIVE]);
    assert_eq!((app.leg(&codex).partial, app.leg(&codex).model.as_deref()), (false, Some("claude-live")));
    // and when it leaves again it stays as the closed copy it is, not as what was read before
    app.gone(&codex);
    assert_eq!(app.ids(), [codex.as_str(), OLD, LIVE]);
    assert_eq!(app.leg(&codex).model.as_deref(), Some("claude-live"));
    assert_eq!(app.task().session_ids.len(), 3);
}

#[test]
fn one_that_arrives_in_another_place_stops_being_in_the_way() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    app.start();
    app.search();
    app.live(OLD, "dev/app", "2026-12-07T15:00:00Z", "2026-12-08T11:40:00Z", "idle");
    assert_eq!(app.ids(), [LIVE]);
}

#[test]
fn only_the_last_7_days_count() {
    let mut app = App::new();
    // the files were touched yesterday: what counts is when a model worked
    app.repo.old_claude(OLD, "2026-11-30T10:00:00Z", "2026-12-01T11:00:00Z", "m");
    app.repo.old_codex(CX, "2026-11-30T10:00:00Z", "2026-12-01T13:00:00Z", "m");
    app.start();
    app.search();
    assert_eq!(app.ids(), [codex_id(CX).as_str(), LIVE]);

    // and a file not touched for 8 days is not even opened
    let mut app = App::new();
    let old = app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    let cx = app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "m");
    touch(&old, now() - 8 * DAY);
    touch(&cx, now() - 8 * DAY);
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
    assert!(app.reads.lock().unwrap().is_empty());
}

#[test]
fn a_session_that_no_model_answered_is_no_leg() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    app.repo.claude(OLD, &[asked("2026-12-07T15:00:00Z", &cwd), answered("2026-12-07T15:00:01Z", "<synthetic>")]);
    let started = json!({"timestamp": "2026-12-07T10:00:00Z", "type": "event_msg", "payload": {"type": "task_started", "turn_id": "t"}});
    app.repo.codex(CX, &[meta(CX, "2026-12-07T10:00:00Z", &cwd, json!({})), started, context("2026-12-07T10:00:00Z", "m")]);
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
}

// ---- AC26 ----------------------------------------------------------------------

#[test]
fn ac26_what_was_dismissed_does_not_come_back() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "m");
    app.repo.old_codex(CX2, "2026-12-07T11:00:00Z", "2026-12-07T14:00:00Z", "m");
    // one up to its last sign; another one worked again after being dismissed
    app.dismissals.insert(OLD, at("2026-12-07T16:00:00Z"), at("2026-12-07T15:30:00Z"));
    app.dismissals.insert(&codex_id(CX), at("2026-12-07T10:30:00Z"), at("2026-12-07T10:20:00Z"));
    app.dismissals.insert(&codex_id(CX2), at("2026-12-07T12:00:00Z"), at("2026-12-07T11:59:00Z"));
    app.start();
    app.search();
    assert_eq!(app.ids(), [codex_id(CX2).as_str(), LIVE]);
    assert_eq!(app.leg(&codex_id(CX2)).started_at, at("2026-12-07T12:00:00Z"), "only what came after");

    // dismissed after it was found
    app.dismissals.insert(&codex_id(CX2), at("2026-12-08T11:40:00Z"), at("2026-12-07T14:00:00Z"));
    app.live(LIVE, "wt/una", "2026-12-08T11:00:00Z", "2026-12-08T11:50:00Z", "idle");
    assert_eq!(app.ids(), [LIVE]);
}

#[test]
fn ac26_a_dismissed_task_does_not_revive() {
    let mut app = App::new();
    app.start();
    let task = app.task().id.clone();
    app.repo.old_claude(OLD, "2026-12-07T09:00:00Z", "2026-12-07T09:30:00Z", "m");
    app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T14:00:00Z", "m");
    let cut = at("2026-12-07T12:00:00Z");
    app.dismissals.insert(&task, cut, cut);
    app.search();
    assert_eq!(app.ids(), [codex_id(CX).as_str(), LIVE]);
    assert_eq!((app.leg(&codex_id(CX)).started_at, app.task().started_at), (cut, cut));
}

#[test]
fn ac26_a_subagent_of_codex_is_no_leg() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let spawned = json!({"source": {"subagent": {"thread_spawn": {"parent_thread_id": CX2, "agent_role": "tester"}}}});
    let guardian = json!({"source": {"subagent": {"other": "guardian"}}});
    for (id, more) in [(CX, spawned), (CX2, guardian)] {
        let ts = "2026-12-07T10:00:00Z";
        app.repo.codex(id, &[meta(id, ts, &cwd, more), context(ts, "m"), used(ts, 5)]);
    }
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
    assert!(app.read_of(CX).iter().all(|read| read.0 == "head"), "only who it is was read");
}

#[test]
fn a_fork_brings_only_its_own_work() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    // the lines it copies are older than itself
    app.repo.codex(
        CX,
        &[
            meta(CX, "2026-12-07T10:00:00Z", &cwd, json!({"forked_from_id": CX2})),
            context("2026-12-05T10:00:00Z", "heredado"),
            used("2026-12-05T10:01:00Z", 5),
        ],
    );
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
}

// ---- an agent that another session launched -------------------------------------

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

/// A Codex rollout whose first message has that mark.
fn launched(app: &App, id: &str, mark: &str, before: usize) -> PathBuf {
    let cwd = app.repo.path("wt/una");
    let mut rows = vec![meta(id, LAUNCH, &cwd, json!({}))];
    if before > 0 {
        rows.push(filler(LAUNCH, before));
    }
    rows.extend([message(LAUNCH, mark), context(LAUNCH, "gpt-6.2-sol"), used("2026-12-07T10:05:00Z", 5)]);
    app.repo.codex(id, &rows)
}

#[test]
fn a_codex_that_a_session_in_the_app_launched_is_no_leg() {
    let mut app = App::new();
    launched(&app, CX, &mark(1), 0);
    launched(&app, CX2, &mark(2), 0);
    let trace = Trace { turns: Some(turns(at("2026-12-08T11:00:00Z"), at("2026-12-08T11:30:00Z"), "m")), launches: claims(&mark(1)), ..Trace::default() };
    app.sessions.traces.insert(LIVE.into(), trace);
    app.start();
    app.search();
    // the one nobody claims is a leg: without proof nothing is said
    assert_eq!(app.ids(), [codex_id(CX2).as_str(), LIVE]);
}

/// As in the real rollouts: a long first line, and a first message far from it.
#[test]
fn a_launched_codex_is_read_up_to_its_first_message() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let long = json!({"base_instructions": {"text": "x".repeat(30 * 1024)}});
    let rows = [
        meta(CX, LAUNCH, &cwd, long.clone()),
        filler(LAUNCH, 180 * 1024),
        message(LAUNCH, &mark(1)),
        context(LAUNCH, "gpt-6.2-sol"),
        filler(LAUNCH, 500 * 1024),
        used("2026-12-07T10:05:00Z", 5),
    ];
    app.repo.codex(CX, &rows);
    // an earlier message stops the reading there
    let rows = [
        meta(CX2, LAUNCH, &cwd, long.clone()),
        filler(LAUNCH, 40 * 1024),
        message(LAUNCH, &mark(2)),
        context(LAUNCH, "gpt-6.2-sol"),
        filler(LAUNCH, 500 * 1024),
        used("2026-12-07T10:05:00Z", 5),
    ];
    app.repo.codex(CX2, &rows);
    // one of another folder says who it is and nothing else is read
    let other = "01a29fe2-3333-4333-8333-333333333333";
    let rows = [meta(other, LAUNCH, &app.repo.path("otra"), long), message(LAUNCH, &mark(3)), filler(LAUNCH, 500 * 1024)];
    app.repo.codex(other, &rows);
    let mut all = (*claims(&mark(1))).clone();
    all.extend(claims(&mark(2)).iter().cloned());
    let trace = Trace { turns: Some(turns(at("2026-12-08T11:00:00Z"), at("2026-12-08T11:30:00Z"), "m")), launches: Arc::new(all), ..Trace::default() };
    app.sessions.traces.insert(LIVE.into(), trace);
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
    let total = |id: &str| app.read_of(id).iter().map(|read| read.1).sum::<usize>();
    assert!(total(CX) > 210 * 1024 && total(CX) <= CODEX_CAP, "{}", total(CX));
    // the message at 70 KiB and the 32 KiB of the end, not the whole allowance
    assert!(total(CX2) < 120 * 1024, "{}", total(CX2));
    assert!(total(other) <= 40 * 1024, "{}", total(other));
    assert_eq!(app.read_of(other).len(), 1);
}

#[test]
fn without_the_first_message_in_the_256_kib_there_is_no_proof() {
    let mut app = App::new();
    // the first message is far from both ends
    let far = launched(&app, CX, &mark(1), 240 * 1024);
    let mut rows = std::fs::read_to_string(&far).unwrap();
    rows.push_str(&format!("{}\n{}\n", filler(LAUNCH, 100 * 1024), used("2026-12-07T10:06:00Z", 9)));
    std::fs::write(&far, rows).unwrap();
    touch(&far, now() - DAY);
    // and a later message, inside the end that is read, is not the first one
    let cwd = app.repo.path("wt/una");
    app.repo.codex(
        CX2,
        &[meta(CX2, LAUNCH, &cwd, json!({})), filler(LAUNCH, 400 * 1024), message(LAUNCH, &mark(2)), used("2026-12-07T10:05:00Z", 5)],
    );
    let mut both = (*claims(&mark(1))).clone();
    both.extend(claims(&mark(2)).iter().cloned());
    let trace = Trace { turns: Some(turns(at("2026-12-08T11:00:00Z"), at("2026-12-08T11:30:00Z"), "m")), launches: Arc::new(both), ..Trace::default() };
    app.sessions.traces.insert(LIVE.into(), trace);
    app.start();
    app.search();
    assert_eq!(app.ids().len(), 3);
}

/// The launcher is closed too: its own transcript proves it, unless it is a copy.
#[cfg(windows)]
#[test]
fn a_codex_that_a_closed_claude_launched_is_no_leg() {
    use std::os::windows::fs::FileTimesExt;
    for (born, leg) in [("2026-12-07T09:00:00Z", false), ("2026-12-07T11:00:00Z", true)] {
        let mut app = App::new();
        launched(&app, CX, &mark(1), 0);
        let call = json!({"type": "assistant", "timestamp": LAUNCH, "message": {"id": "m1", "model": "claude-opus-5-5",
            "stop_reason": "tool_use", "content": [{"type": "tool_use", "id": "toolu_1", "name": "Bash",
            "input": {"command": "orca agent launch"}}]}});
        let answer = json!({"ok": true, "result": {"prompt": {"messageId": mark(1)}}}).to_string();
        let result = json!({"type": "user", "timestamp": LAUNCH, "message": {"role": "user",
            "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": answer}]}});
        let path = app.repo.claude(OLD, &[asked(LAUNCH, &app.repo.path("wt/una")), call, result]);
        let created = std::time::UNIX_EPOCH + std::time::Duration::from_millis(at(born) as u64);
        let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_times(std::fs::FileTimes::new().set_created(created)).unwrap();
        drop(file);
        touch(&path, now() - DAY);
        app.start();
        app.search();
        assert_eq!(app.ids().contains(&codex_id(CX).as_str()), leg, "born {born}");
        assert!(app.ids().contains(&OLD));
    }
}

// ---- only what is of this task ---------------------------------------------------

#[test]
fn only_the_sessions_of_this_worktree_and_only_its_folders_are_looked_at() {
    let mut app = App::new();
    app.repo.worktree("wt/una-2");
    app.repo.worktree("wt/una/dentro");
    for dir in ["wt/una/src", "otra/PRIV-X"] {
        std::fs::create_dir_all(app.repo.path(dir)).unwrap();
    }
    let ts = "2026-12-07T10:00:00Z";
    let ids: Vec<String> = (1..=5).map(|n| format!("01a29fe2-{n:04}-4111-8111-111111111111")).collect();
    let folders = [
        app.repo.path("wt/una/src"),
        app.repo.path("wt/una-2"),
        app.repo.path("wt/una/dentro"),
        app.repo.path("otra/PRIV-X"),
        r"\\PRIV-SRV\x\una".to_owned(),
    ];
    for (id, cwd) in ids.iter().zip(&folders) {
        app.repo.codex(id, &[meta(id, ts, cwd, json!({})), context(ts, "m"), used(ts, 5)]);
    }
    // two folders can have the same name in `projects/`: what the transcript says counts
    let other = app.repo.path("otra/PRIV-X");
    app.repo.claude(OLD, &[asked(ts, &other), answered(ts, "m")]);
    app.start();
    app.disk.0.lock().unwrap().clear();
    app.search();
    assert_eq!(app.ids(), [codex_id(&ids[0]).as_str(), LIVE], "a subfolder is the same worktree");
    for id in &ids[1..] {
        let read = app.read_of(id);
        assert!(read.len() == 1 && read[0].0 == "head", "{read:?}");
    }
    assert_eq!(app.read_of(OLD).len(), 1);
    let own = PathBuf::from(app.repo.path("wt/una"));
    let looked = app.disk.0.lock().unwrap().clone();
    let inside = |path: &PathBuf| {
        let dir = if path.ends_with(".git") { path.parent().unwrap() } else { path };
        own.starts_with(dir) || dir.starts_with(&own)
    };
    assert!(!looked.is_empty() && looked.iter().all(inside), "{looked:?}");
}

#[test]
fn only_session_files_that_are_not_links_are_opened() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let rows = [asked("2026-12-07T15:00:00Z", &cwd), answered("2026-12-07T15:01:00Z", "m")];
    let dir = app.repo.slug_dir("wt/una");
    write(&dir.join("agent-a1b2c3.jsonl"), &rows, now() - DAY);
    write(&dir.join("notas.jsonl"), &rows, now() - DAY);
    let mut side = rows.clone();
    side[0]["isSidechain"] = json!(true);
    write(&dir.join(format!("{OLD}.jsonl")), &side, now() - DAY);
    app.start();
    app.search();
    assert_eq!(app.ids(), [LIVE]);
    assert_eq!(app.reads.lock().unwrap().len(), 1, "only the one with the shape of a session");

    // a `projects/` folder that is a link leads somewhere else
    #[cfg(windows)]
    {
        let mut app = App::new();
        let far = app.repo.root.join("lejos");
        write(&far.join(format!("{OLD}.jsonl")), &rows, now() - DAY);
        let link = app.repo.slug_dir("wt/una");
        let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&far).output().unwrap();
        assert!(made.status.success());
        app.start();
        app.search();
        assert!(app.reads.lock().unwrap().is_empty());
        std::fs::remove_dir(&link).unwrap();
    }
}

#[test]
fn ac15_nothing_of_what_was_read_leaves_the_core() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    app.repo.old_codex(CX, "2026-12-07T10:00:00Z", "2026-12-07T10:20:00Z", "m");
    app.start();
    let deltas = app.search();
    assert_eq!(app.ids().len(), 3);
    let sent = serde_json::to_string(&deltas).unwrap();
    let shown = format!("{deltas:?}");
    // the only name of a folder above that goes out is the one that tells projects apart
    for text in [sent, shown] {
        assert!(!text.replace("\"dev\"", "").contains("PRIV"), "{text}");
        assert!(!text.contains("rollout-") && !text.contains(".jsonl") && !text.contains("projects"), "{text}");
    }
}

// ---- AC27 ----------------------------------------------------------------------

#[test]
fn ac27_a_big_file_is_read_only_at_both_ends() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let (from, mid, to) = ("2026-12-07T10:00:00Z", "2026-12-07T11:00:00Z", "2026-12-07T12:00:00Z");
    let mut claude = vec![asked(from, &cwd), answered(from, "claude-principio")];
    let mut codex = vec![meta(CX, from, &cwd, json!({})), context(from, "gpt-principio"), used(from, 1)];
    for _ in 0..40 {
        claude.push(asked(mid, &"y".repeat(50 * 1024)));
        codex.push(filler(mid, 50 * 1024));
    }
    claude.push(answered(mid, "claude-medio"));
    codex.push(context(mid, "gpt-medio"));
    for _ in 0..40 {
        claude.push(asked(mid, &"y".repeat(5 * 1024)));
        codex.push(filler(mid, 5 * 1024));
    }
    claude.push(answered(to, "claude-final"));
    codex.extend([context(to, "gpt-final"), used(to, 2)]);
    let claude = app.repo.claude(OLD, &claude);
    let codex = app.repo.codex(CX, &codex);
    assert!(std::fs::metadata(&claude).unwrap().len() > 2_000_000 && std::fs::metadata(&codex).unwrap().len() > 2_000_000);
    app.start();
    app.search();

    for (id, cap) in [(OLD, CLAUDE_CAP), (CX, CODEX_CAP)] {
        let read = app.read_of(id);
        assert_eq!(read.iter().map(|read| read.0).collect::<Vec<_>>(), ["head", "rest"]);
        let bytes: usize = read.iter().map(|read| read.1).sum();
        assert!(bytes <= cap && bytes > cap / 2, "{id}: {bytes}");
    }
    assert!(app.read_of(OLD)[0].1 <= 16 * 1024);
    assert_eq!(app.leg(OLD).model.as_deref(), Some("claude-final"));
    assert_eq!(app.leg(&codex_id(CX)).model.as_deref(), Some("gpt-final"));
    assert_eq!(app.leg(&codex_id(CX)).started_at, at(from));
    assert_eq!(app.leg(OLD).ended_at, Some(at(to)));
}

#[test]
fn ac27_a_cycle_reads_up_to_1_mib_and_each_file_once() {
    let mut app = App::new();
    let cwd = app.repo.path("wt/una");
    let ts = "2026-12-07T10:00:00Z";
    for n in 0..30 {
        let id = format!("33333333-cccc-4ccc-8ccc-{n:012}");
        let mut rows = vec![asked(ts, &cwd), answered(ts, "m")];
        rows.extend((0..3).map(|_| asked(ts, &"y".repeat(40 * 1024))));
        app.repo.claude(&id, &rows);
        let id = format!("01a29fe2-cccc-4ccc-8ccc-{n:012}");
        app.repo.codex(&id, &[meta(&id, ts, &cwd, json!({})), used(ts, 3), filler(ts, 100 * 1024)]);
    }
    app.start();
    app.search();
    let total: usize = app.cycles.iter().sum();
    assert!(total > 2 * CYCLE_BYTES, "{total}");
    assert!(app.cycles.iter().all(|&bytes| bytes <= CYCLE_BYTES), "{:?}", app.cycles);
    assert!(app.cycles.len() >= 4, "{:?}", app.cycles);
    assert_eq!(app.task().legs.len() + app.task().more_legs as usize, 33, "up to 32 found, and the live one");
    let reads = app.reads.lock().unwrap().clone();
    let mut seen: Vec<_> = reads.iter().map(|read| (read.0.clone(), read.1)).collect();
    seen.sort();
    seen.dedup();
    assert_eq!((seen.len(), reads.len()), (120, 120), "both halves of each file, once");

    // the task goes and comes back: nothing that did not change is read again
    app.gone(LIVE);
    assert!(app.places.is_empty());
    let changed = app.repo.old_claude("33333333-cccc-4ccc-8ccc-000000000000", "2026-12-08T08:00:00Z", "2026-12-08T09:00:00Z", "nuevo");
    app.start();
    app.search();
    let reads = app.reads.lock().unwrap();
    assert_eq!(reads.len(), 122);
    assert!(reads[120..].iter().all(|read| read.0 == changed));
    drop(reads);
    assert!(app.task().legs.iter().any(|leg| leg.model.as_deref() == Some("nuevo")));
}

#[test]
fn a_task_is_looked_for_once_while_it_lives() {
    let mut app = App::new();
    app.repo.old_claude(OLD, "2026-12-07T15:00:00Z", "2026-12-07T15:30:00Z", "m");
    app.start();
    app.search();
    let reads = app.reads.lock().unwrap().len();
    app.live(LIVE, "wt/una", "2026-12-08T11:00:00Z", "2026-12-08T11:40:00Z", "working");
    app.sessions.traces.get_mut(LIVE).unwrap().blocked = true;
    assert_eq!(app.history.deadline(&app.book), None);
    assert_eq!((app.reads.lock().unwrap().len(), app.legs().len()), (reads, 2));
    assert_eq!(app.book.sessions_of(&app.task().id.clone()).unwrap().len(), 1, "what was found is no session");
}
