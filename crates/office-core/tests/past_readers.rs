//! The sessions of OpenCode and Antigravity that were closed before the app began, in the way of their task
//! (docs/plan/mas-ias.md, slice 6). Every base, folder, name and id here is invented and of a temporary folder. What a
//! reader finds goes through its `Sieve` and is offered from memory, as the app does.
use office_core::codex::IncrementalReader;
use office_core::discovery::slug_for;
use office_core::line::parse_ts;
use office_core::office::ClaudeShelf;
use office_core::place::{Book, Folder, History, Listing, LocalDisk, Past, Readers, Shelf, Trace, Turns, PAST_AGE_MS};
use office_core::readers::antigravity::Antigravity;
use office_core::readers::opencode::OpenCode;
use office_core::readers::{Found, Offered, Reader, Sieve};
use office_core::{Config, Delta, Dismissals, PlaceView, SessionView, ToolView};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const DAY: i64 = 24 * HOUR;
/// What the app gives after the hour of now.
const AHEAD: i64 = MIN;
/// Far more than what a read needs, also in a computer that is busy.
const TERM: Duration = Duration::from_secs(60);
const LIVE: &str = "11111111-aaaa-4aaa-8aaa-111111111111";
const OLD: &str = "22222222-bbbb-4bbb-8bbb-222222222222";
const CX: &str = "01a29fe2-1111-4111-8111-111111111111";

fn now() -> i64 {
    parse_ts("2026-12-08T12:00:00Z")
}

/// `2026-12-08T12:00:00.000Z` for an hour of the last days.
fn iso(at: i64) -> String {
    let (day, ms) = (8 + (at - parse_ts("2026-12-08T00:00:00Z")).div_euclid(DAY), at.rem_euclid(DAY));
    let (month, day) = if day > 0 { (12, day) } else { (11, day + 30) };
    format!("2026-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", ms / HOUR, ms / MIN % 60, ms / 1_000 % 60, ms % 1_000)
}

// ---- the files -------------------------------------------------------------------

const OPENCODE: &str = "
    create table session (
        id text primary key, parent_id text, directory text, title text, agent text, tokens_input integer default 0,
        tokens_output integer default 0, tokens_reasoning integer default 0, tokens_cache_read integer default 0,
        tokens_cache_write integer default 0, time_created integer, time_updated integer, time_archived integer
    );
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create index message_session_idx on message (session_id, time_created, id);
    create table part (id text primary key, message_id text, time_created integer, time_updated integer, data text);
    create index part_message_idx on part (message_id, id);
";

const ANTIGRAVITY: &str = "
    create table conversation_summaries (
        conversation_id text primary key, title text, workspace_uris text, status text, killed integer,
        last_modified_time datetime, last_user_input_time datetime, parent_conversation_id text, nesting_depth integer
    );
";

/// `PRIV-CASA/wt/una` and `PRIV-CASA/wt/otra` are worktrees of the same project.
struct Repo {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    opencode: Connection,
    antigravity: Connection,
}

fn making(path: PathBuf, schema: &str) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(&format!("pragma synchronous = off; {schema}")).unwrap();
    conn
}

fn talk_id(n: u32) -> String {
    format!("{n:08x}-1111-4111-8111-111111111111")
}

fn opencode(id: &str) -> String {
    format!("opencode:{id}")
}

#[cfg(windows)]
fn antigravity(n: u32) -> String {
    format!("antigravity:{}", talk_id(n))
}

impl Repo {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("PRIV-CASA");
        for dir in ["claude/projects", "codex/2026/12/01", "antigravity", "wt/una", "wt/otra"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        for name in ["una", "otra"] {
            std::fs::write(root.join("wt").join(name).join(".git"), format!("gitdir: ../../dev/app/.git/worktrees/{name}\n")).unwrap();
        }
        let opencode = making(root.join("opencode.db"), OPENCODE);
        let antigravity = making(root.join("antigravity/conversation_summaries.db"), ANTIGRAVITY);
        Self { _tmp: tmp, root, opencode, antigravity }
    }

    fn path(&self, dir: &str) -> String {
        dir.split('/').fold(self.root.clone(), |path, part| path.join(part)).to_str().unwrap().to_owned()
    }

    /// A session of OpenCode without messages.
    fn session(&self, id: &str, parent: Option<&str>, dir: &str, from: i64, to: i64) {
        let sql = "insert into session (id, parent_id, directory, title, agent, time_created, time_updated)
            values (?1, ?2, ?3, 'PRIV_title', 'build', ?4, ?5)";
        self.opencode.execute(sql, params![id, parent, self.path(dir), from, to]).unwrap();
    }

    fn message(&self, session: &str, at: i64, data: Value) {
        let sql = "insert into message select 'msg_' || printf('%06d', count(*)), ?1, ?2, ?2, ?3 from message";
        self.opencode.execute(sql, params![session, at, data.to_string()]).unwrap();
    }

    fn asked(&self, session: &str, at: i64) {
        self.message(session, at, json!({"role": "user", "system": "PRIV_system"}));
    }

    fn answered(&self, session: &str, at: i64, model: &str) {
        self.message(session, at - 1_000, json!({
            "role": "assistant", "modelID": model, "providerID": "ollama", "finish": "stop", "text": "PRIV_text",
            "time": {"created": at - 1_000, "completed": at}, "tokens": {"input": 10, "output": 5},
        }));
    }

    /// The usual closed session of OpenCode: asked and answered.
    fn talked(&self, id: &str, dir: &str, from: i64, to: i64, model: &str) {
        self.session(id, None, dir, from, to);
        self.asked(id, from);
        self.answered(id, to, model);
    }

    /// A conversation of Antigravity with these lines.
    fn talk(&self, n: u32, dir: &str, last: i64, lines: &[Value]) {
        let folder = self.path(dir).replace('\\', "/").replace(':', "%3A");
        let sql = "insert into conversation_summaries values (?1, 'PRIV_title', ?2, 'CASCADE_RUN_STATUS_IDLE', 0, ?3, null, null, 0)";
        self.antigravity.execute(sql, params![talk_id(n), json!([format!("file:///{folder}")]).to_string(), iso(last)]).unwrap();
        let path = self.root.join("antigravity/brain").join(talk_id(n)).join(".system_generated/logs/transcript.jsonl");
        write(&path, lines, now());
    }

    fn claude(&self, id: &str, from: i64, to: i64, model: &str) {
        let path = self.root.join("claude/projects").join(slug_for(&self.path("wt/una"))).join(format!("{id}.jsonl"));
        let rows = [
            json!({"type": "user", "timestamp": iso(from), "cwd": self.path("wt/una"), "message": {"role": "user", "content": "x"}}),
            json!({"type": "assistant", "timestamp": iso(to), "message": {"id": "m", "model": model, "stop_reason": "end_turn", "content": []}}),
        ];
        write(&path, &rows, to);
    }

    fn codex(&self, id: &str, from: i64, to: i64, model: &str) {
        let path = self.root.join(format!("codex/2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl"));
        let used = json!({"input_tokens": 10, "cached_input_tokens": 0, "output_tokens": 7, "total_tokens": 17});
        let rows = [
            json!({"timestamp": iso(from), "type": "session_meta", "payload": {"id": id, "cwd": self.path("wt/una")}}),
            json!({"timestamp": iso(from), "type": "turn_context", "payload": {"model": model}}),
            json!({"timestamp": iso(to), "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": used}}}),
        ];
        write(&path, &rows, to);
    }
}

fn write(path: &Path, rows: &[Value], modified: i64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, rows.iter().map(|row| format!("{row}\n")).collect::<String>()).unwrap();
    filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(modified / 1_000, 0)).unwrap();
}

fn line(kind: &str, at: i64, model: Option<&str>) -> Value {
    json!({"type": kind, "created_at": iso(at), "step_index": 1, "content": "PRIV_content", "model": model})
}

// ---- the app -----------------------------------------------------------------------

/// How many times its files were listed, and how many were opened.
#[derive(Clone, Default)]
struct Uses(Arc<[AtomicUsize; 2]>);

impl Uses {
    fn get(&self) -> [usize; 2] {
        [0, 1].map(|at| self.0[at].load(Ordering::Relaxed))
    }
}

struct Counted<S>(S, Uses);

impl<S: Shelf> Shelf for Counted<S> {
    fn list(&self, roots: &[Folder], since: i64) -> Listing {
        self.1 .0[0].fetch_add(1, Ordering::Relaxed);
        self.0.list(roots, since)
    }

    fn file_bytes(&self) -> usize {
        self.0.file_bytes()
    }

    fn head(&self, file: &Path) -> (Option<Past>, usize) {
        self.1 .0[1].fetch_add(1, Ordering::Relaxed);
        self.0.head(file)
    }

    fn rest(&self, file: &Path, past: &mut Past) -> usize {
        self.0.rest(file, past)
    }
}

/// One of the readers and what the app keeps of it.
struct Source {
    reader: Box<dyn Reader>,
    sieve: Sieve,
    offered: Offered,
}

impl Source {
    fn new(reader: impl Reader + 'static, history: &mut History) -> Self {
        let source = Self { sieve: Sieve::new(reader.tool(), reader.label()), reader: Box::new(reader), offered: Offered::default() };
        history.add(source.offered.clone());
        source
    }

    /// Reads until it has looked at the ones of before too: in a slow computer that can take more than one read.
    fn read(&mut self, now: i64) -> Option<Found> {
        let mut last: Option<Found> = None;
        for again in 0..100 {
            let found = self.reader.read(now + again, Instant::now() + TERM, now + AHEAD, &Config::default()).unwrap();
            if let Some(found) = found {
                let (found, left_out) = self.sieve.pass(found, now + AHEAD);
                assert_eq!(left_out, 0);
                self.offered.set(found.past.clone());
                last = Some(found);
            }
            if last.as_ref().is_none_or(|found| found.past.is_some()) {
                return last;
            }
        }
        panic!("it never looks at all of them");
    }
}

#[derive(Default)]
struct Sessions(HashMap<String, (Folder, Trace)>);

impl Readers for Sessions {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.0.get(id).map(|one| one.0.clone())
    }

    fn trace(&self, id: &str) -> Trace {
        self.0.get(id).map(|one| one.1.clone()).unwrap_or_default()
    }
}

struct App {
    repo: Repo,
    book: Book,
    history: History,
    sessions: Sessions,
    dismissals: Dismissals,
    places: HashMap<String, PlaceView>,
    /// Of Claude and of Codex.
    uses: [Uses; 2],
    opencode: Source,
    antigravity: Source,
}

impl App {
    fn new() -> Self {
        let (repo, mut history, uses) = (Repo::new(), History::default(), [Uses::default(), Uses::default()]);
        history.add(Counted(ClaudeShelf::new(repo.root.join("claude/projects")), uses[0].clone()));
        history.add(Counted(IncrementalReader::new(repo.root.join("codex")), uses[1].clone()));
        history.set_clock(|| 0);
        Self {
            opencode: Source::new(OpenCode::at(Some(repo.root.join("opencode.db"))), &mut history),
            antigravity: Source::new(Antigravity::at(Some(repo.root.join("antigravity"))), &mut history),
            book: Book::new(Box::new(LocalDisk), Some(&repo.root)),
            repo,
            history,
            sessions: Sessions::default(),
            dismissals: Dismissals::default(),
            places: HashMap::new(),
            uses,
        }
    }

    fn apply(&mut self, delta: &Delta) {
        for id in &delta.places_removed {
            self.places.remove(id);
        }
        self.places.extend(delta.places_upserted.iter().map(|place| (place.id.clone(), place.clone())));
    }

    fn send(&mut self, delta: Delta) {
        if let Some(delta) = self.book.apply(delta, &self.sessions, &self.dismissals, now()) {
            self.apply(&delta);
        }
    }

    /// A session in the app with one turn, in the worktree `una`.
    fn live(&mut self, id: &str, from: i64, to: i64) {
        let tool = if id == LIVE { ToolView::new("claude", "Claude", &[]) } else { ToolView::new("opencode", "OpenCode", &[]) };
        let view: SessionView = serde_json::from_value(json!({
            "id": id, "tool": tool, "title": "x", "project": "x", "cwd": "", "status": "idle", "source": "mtime",
            "startedAt": from, "lastActivityAt": to, "agents": [], "archivedDone": 0,
        }))
        .unwrap();
        let mut turns = Turns::default();
        turns.ask(from);
        turns.answer(to, Some("modelo-vivo"));
        turns.end();
        let trace = Trace { turns: Some(turns), ..Trace::default() };
        self.sessions.0.insert(id.into(), (Folder::new(&self.repo.path("wt/una")).unwrap(), trace));
        self.send(Delta { sessions_upserted: vec![view], ..Delta::default() });
    }

    fn start(&mut self) {
        self.live(LIVE, now() - HOUR, now() - 30 * MIN);
    }

    fn gone(&mut self, id: &str) {
        self.send(Delta { sessions_removed: vec![id.into()], ..Delta::default() });
    }

    fn read(&mut self) {
        self.opencode.read(now());
        self.antigravity.read(now());
    }

    /// Runs what there is to look for to its end, as the worker does. It says how many deltas came out.
    fn search(&mut self) -> usize {
        let mut deltas = 0;
        for cycle in 0..1_000 {
            if self.history.deadline(&self.book).is_none() {
                return deltas;
            }
            if let Some(delta) = self.history.step(&mut self.book, &self.dismissals, now() + cycle * 20) {
                self.apply(&delta);
                deltas += 1;
            }
        }
        panic!("it never ends");
    }

    fn legs(&self) -> Vec<(&str, &str, Option<&str>, bool)> {
        assert_eq!(self.places.len(), 1);
        let legs = self.places.values().flat_map(|place| &place.legs);
        legs.map(|leg| (leg.session_id.as_str(), leg.tool.label.as_str(), leg.model.as_deref(), leg.partial)).collect()
    }

    fn ids(&self) -> Vec<&str> {
        self.legs().into_iter().map(|leg| leg.0).collect()
    }
}

// ---- where they appear ---------------------------------------------------------------

#[test]
fn a_closed_session_of_opencode_goes_in_the_way_next_to_the_ones_of_claude_and_codex() {
    let mut app = App::new();
    let t = now();
    app.repo.codex(CX, t - 3 * DAY, t - 3 * DAY + HOUR, "gpt-6.2-sol");
    app.repo.talked("ses_mid", "wt/una", t - 2 * DAY, t - 2 * DAY + HOUR, "gemma4:12b");
    app.repo.claude(OLD, t - DAY, t - DAY + HOUR, "claude-sonnet-5-5");
    app.repo.talked("ses_edge", "wt/una", t - 8 * DAY, t - PAST_AGE_MS + HOUR, "qwen3:8b");
    app.repo.talked("ses_late", "wt/una", t - 8 * DAY, t - PAST_AGE_MS - HOUR, "qwen3:8b");
    app.repo.talked("ses_other", "wt/otra", t - DAY, t - DAY + MIN, "qwen3:8b");
    app.read();
    app.start();
    assert_eq!(app.search(), 1);
    assert_eq!(app.legs(), [
        ("opencode:ses_edge", "OpenCode", Some("qwen3:8b"), true),
        (&format!("codex:{CX}"), "Codex", Some("gpt-6.2-sol"), true),
        ("opencode:ses_mid", "OpenCode", Some("gemma4:12b"), true),
        (OLD, "Claude", Some("claude-sonnet-5-5"), true),
        (LIVE, "Claude", Some("modelo-vivo"), false),
    ]);
    let place = app.places.values().next().unwrap();
    let hours: Vec<_> = place.legs.iter().map(|leg| (leg.started_at, leg.ended_at.unwrap())).collect();
    assert_eq!((hours[0], hours[2]), ((t - 8 * DAY, t - PAST_AGE_MS + HOUR), (t - 2 * DAY, t - 2 * DAY + HOUR)));
    // it is no session of the app
    assert_eq!((place.holder_id.as_str(), place.session_ids.as_slice()), (LIVE, [LIVE.to_owned()].as_slice()));
    let sent = format!("{place:?}{}", serde_json::to_string(place).unwrap());
    assert!(!sent.contains("PRIV") && !sent.contains("ollama"), "{sent}");
}

#[cfg(windows)]
#[test]
fn a_closed_talk_of_antigravity_goes_in_the_way() {
    let mut app = App::new();
    let t = now();
    let talked = |from: i64, to: i64, model: &str| [line("USER_INPUT", from, None), line("PLANNER_RESPONSE", to - MIN, Some(model))];
    app.repo.codex(CX, t - 3 * DAY, t - 3 * DAY + HOUR, "gpt-6.2-sol");
    app.repo.claude(OLD, t - DAY, t - DAY + HOUR, "claude-sonnet-5-5");
    app.repo.talk(1, "wt/una", t - 2 * DAY + HOUR, &talked(t - 2 * DAY, t - 2 * DAY + HOUR, "gemini-3-pro"));
    app.repo.talk(2, "wt/una", t - PAST_AGE_MS - HOUR, &talked(t - 8 * DAY, t - PAST_AGE_MS - HOUR, "gemini-3-pro"));
    app.repo.talk(3, "wt/otra", t - DAY, &talked(t - DAY - HOUR, t - DAY, "gemini-3-pro"));
    // nobody answered the first, another one launched the second, and the last question of the third has no answer
    app.repo.talk(4, "wt/una", t - DAY, &[line("USER_INPUT", t - DAY, None)]);
    app.repo.talk(5, "wt/una", t - DAY, &talked(t - DAY - HOUR, t - DAY, "gemini-3-pro"));
    let sql = "update conversation_summaries set parent_conversation_id = ?1, nesting_depth = 1 where conversation_id = ?2";
    app.repo.antigravity.execute(sql, params![talk_id(1), talk_id(5)]).unwrap();
    let mut lines = talked(t - 5 * HOUR, t - 4 * HOUR, "gemini-3-flash").to_vec();
    lines.push(line("USER_INPUT", t - 3 * HOUR, None));
    app.repo.talk(6, "wt/una", t - 3 * HOUR, &lines);
    app.read();
    app.start();
    app.search();
    assert_eq!(app.legs(), [
        (format!("codex:{CX}").as_str(), "Codex", Some("gpt-6.2-sol"), true),
        (&antigravity(1), "Antigravity", Some("gemini-3-pro"), true),
        (OLD, "Claude", Some("claude-sonnet-5-5"), true),
        (&antigravity(6), "Antigravity", Some("gemini-3-flash"), true),
        (LIVE, "Claude", Some("modelo-vivo"), false),
    ]);
    // it ended when the list says, and the one without an answer with the last that it had
    let legs = &app.places.values().next().unwrap().legs;
    assert_eq!((legs[1].ended_at, legs[3].ended_at), (Some(t - 2 * DAY + HOUR), Some(t - 4 * HOUR - MIN)));
}

// ---- when they are looked for ----------------------------------------------------------

#[test]
fn what_a_reader_knows_later_is_looked_for_once_and_only_there() {
    let mut app = App::new();
    let t = now();
    app.repo.claude(OLD, t - DAY, t - DAY + HOUR, "claude-sonnet-5-5");
    app.repo.talked("ses_1", "wt/una", t - 2 * DAY, t - 2 * DAY + HOUR, "gemma4:12b");
    app.start();
    app.search();
    // the readers did not say anything yet, and nobody waits awake for them
    assert_eq!((app.ids(), app.history.deadline(&app.book)), (vec![OLD, LIVE], None));
    let before = app.uses.clone().map(|uses| uses.get());
    assert_eq!(before.map(|uses| uses[0]), [1, 1]);

    app.opencode.read(t);
    assert_eq!(app.search(), 1);
    assert_eq!(app.ids(), ["opencode:ses_1", OLD, LIVE], "and what was found before stays");
    // the other one comes with nothing: no news
    app.antigravity.read(t);
    assert_eq!(app.search(), 0);

    // it goes on reading, with news of others
    for n in 0..3 {
        app.repo.talked(&format!("ses_other_{n}"), "wt/otra", t - DAY, t - DAY + n, "qwen3:8b");
        assert!(app.opencode.read(t + 20_000 * (n + 1)).is_some());
        assert_eq!(app.history.deadline(&app.book), None, "it is not looked for again");
    }
    assert_eq!(app.uses.clone().map(|uses| uses.get()), before, "the files of Claude and Codex were left alone");

    // a task that is new is looked for everywhere, and one that comes back finds what is known by then
    app.repo.talked("ses_2", "wt/una", t - 3 * HOUR, t - 2 * HOUR, "qwen3:8b");
    app.opencode.read(t + 100_000);
    app.gone(LIVE);
    assert!(app.places.is_empty());
    app.start();
    assert_eq!(app.search(), 1);
    assert_eq!(app.ids(), ["opencode:ses_1", OLD, "opencode:ses_2", LIVE]);
    assert_eq!(app.uses.clone().map(|uses| uses.get()[0]), [2, 2]);
}

/// It was in the app, its task went on elsewhere, and its reader sees it leave by time alone.
#[test]
fn a_session_that_gets_old_with_the_app_open_is_offered() {
    let mut app = App::new();
    let t = now();
    app.repo.talked("ses_1", "wt/una", t - 2 * HOUR, t - HOUR, "gemma4:12b");
    let found = app.opencode.read(t).unwrap();
    assert_eq!(found.sessions.len(), 1);
    // the same base an hour later: its row did not change
    let later = app.opencode.read(t + HOUR).unwrap();
    assert!(later.sessions.is_empty());
    app.start();
    app.search();
    assert_eq!(app.ids(), ["opencode:ses_1", LIVE]);
}

// ---- which ones count --------------------------------------------------------------------

#[test]
fn only_a_session_of_its_own_with_an_answer_is_a_leg() {
    let mut app = App::new();
    let (t, day) = (now(), now() - DAY);
    app.repo.talked("ses_good", "wt/una", day, day + HOUR, "gemma4:12b");
    app.repo.session("ses_child", Some("ses_good"), "wt/una", day, day + HOUR);
    app.repo.asked("ses_child", day);
    app.repo.answered("ses_child", day + HOUR, "gemma4:12b");
    app.repo.talked("ses_archived", "wt/una", day, day + HOUR, "gemma4:12b");
    app.repo.opencode.execute("update session set time_archived = 1 where id = 'ses_archived'", []).unwrap();
    app.repo.session("ses_empty", None, "wt/una", day, day);
    app.repo.session("ses_asked", None, "wt/una", day, day);
    app.repo.asked("ses_asked", day);
    // it failed at once, so nobody answered
    app.repo.session("ses_failed", None, "wt/una", day, day);
    app.repo.asked("ses_failed", day);
    app.repo.message("ses_failed", day + 1, json!({
        "role": "assistant", "modelID": "gemma4:12b", "error": {"name": "APIError"}, "time": {"completed": day + 2},
        "tokens": {"input": 0, "output": 0},
    }));
    app.repo.talked("ses_dismissed", "wt/una", day, day + HOUR, "gemma4:12b");
    app.dismissals.insert(&opencode("ses_dismissed"), t - HOUR, day + HOUR);
    // the name of its model is not one, and that is all that is wrong with it
    app.repo.talked("ses_odd", "wt/una", day + 2 * HOUR, day + 3 * HOUR, "PRIV_ a model");
    // the app has this one
    app.repo.talked("ses_live", "wt/una", t - 40 * MIN, t - 20 * MIN, "gemma4:12b");
    // and what it launched is read with it
    app.repo.session("ses_live_child", Some("ses_live"), "wt/una", t - 30 * MIN, t - 20 * MIN);
    app.repo.asked("ses_live_child", t - 30 * MIN);
    app.repo.answered("ses_live_child", t - 20 * MIN, "gemma4:12b");
    app.read();
    app.start();
    app.live(&opencode("ses_live"), t - 40 * MIN, t - 20 * MIN);
    app.search();
    assert_eq!(app.legs(), [
        ("opencode:ses_good", "OpenCode", Some("gemma4:12b"), true),
        ("opencode:ses_odd", "OpenCode", None, true),
        (LIVE, "Claude", Some("modelo-vivo"), false),
        ("opencode:ses_live", "OpenCode", Some("modelo-vivo"), false),
    ]);
    // one that was found and comes back is the one of the app
    app.live(&opencode("ses_good"), day, t);
    assert_eq!(app.legs().iter().filter(|leg| leg.0 == "opencode:ses_good").collect::<Vec<_>>(), [
        &("opencode:ses_good", "OpenCode", Some("modelo-vivo"), false),
    ]);
    app.gone(&opencode("ses_good"));
    assert_eq!(app.ids().iter().filter(|id| **id == "opencode:ses_good").count(), 1);
}

/// SQLite fails with it each time: one of its messages has a value over what it takes.
#[test]
fn one_that_cannot_be_read_holds_up_none_of_the_others() {
    let mut app = App::new();
    let day = now() - DAY;
    for n in 0..3 {
        app.repo.talked(&format!("ses_{n}"), "wt/una", day + n * HOUR, day + n * HOUR + MIN, "gemma4:12b");
    }
    let sql = "update message set time_updated = printf('PRIV_%.*c', 5000000, 'x') where session_id = 'ses_1' and time_created = ?1";
    assert_eq!(app.repo.opencode.execute(sql, [day + HOUR]).unwrap(), 1);
    let mut reader = OpenCode::at(Some(app.repo.root.join("opencode.db")));
    let mut reads = 0;
    let past = loop {
        reads += 1;
        let found = reader.read(now() + reads, Instant::now() + TERM, now() + AHEAD, &Config::default());
        if let Some(past) = found.unwrap().and_then(|found| found.past) {
            break past;
        }
        // in a slow computer each of its tries can take more than one read
        assert!(reads < 100, "it is waited for");
    };
    // the first read is not for them, and it is tried three times
    assert!(reads >= 4, "{reads}");
    // it has no answer that is known
    let known = |id: &str| past.iter().find(|one| one.id == opencode(id)).and_then(|one| one.worked_at);
    assert_eq!(["ses_0", "ses_1", "ses_2"].map(known), [Some(day + MIN), None, Some(day + 2 * HOUR + MIN)]);
    app.read();
    app.start();
    app.search();
    assert_eq!(app.ids(), ["opencode:ses_0", "opencode:ses_2", LIVE]);
}

// ---- what they cost ------------------------------------------------------------------------

fn models(found: &Found) -> HashMap<&str, Option<&str>> {
    found.past.iter().flatten().map(|one| (one.id.as_str(), one.model.as_deref())).collect()
}

/// While OpenCode writes it is read each two seconds, and that is not for the ones of before.
#[test]
fn an_old_session_is_read_again_only_if_it_changed() {
    let mut app = App::new();
    let t = now();
    for id in ["ses_1", "ses_2"] {
        app.repo.talked(id, "wt/una", t - DAY, t - DAY + HOUR, "uno");
    }
    app.repo.talked("ses_live", "wt/una", t - HOUR, t - MIN, "uno");
    assert_eq!(models(&app.opencode.read(t).unwrap()).len(), 3);
    assert!(app.opencode.read(t + 1_000).is_none());
    // what is in its messages changes, and only one of the rows says it
    app.repo.opencode.execute_batch("update message set data = replace(data, '\"uno\"', '\"dos\"')").unwrap();
    app.repo.opencode.execute("update session set time_updated = time_updated + 1 where id = 'ses_2'", []).unwrap();
    let found = app.opencode.read(t + 20_000).unwrap();
    assert_eq!(models(&found), HashMap::from([
        ("opencode:ses_1", Some("uno")), ("opencode:ses_2", Some("dos")), ("opencode:ses_live", Some("dos")),
    ]));
    // nothing new in any of them
    app.repo.opencode.execute("update session set title = 'PRIV_other'", []).unwrap();
    assert!(app.opencode.read(t + 40_000).is_none());
}

/// However many and however big they are.
#[test]
fn the_sessions_of_before_take_nothing_from_the_ones_of_now() {
    let mut app = App::new();
    let t = now();
    app.repo.opencode.execute_batch("begin").unwrap();
    let heavy = |at: i64| json!({"role": "assistant", "modelID": "grande", "time": {"completed": at}, "text": "x".repeat(900_000)});
    for n in 0..20 {
        let (id, at) = (format!("ses_heavy_{n:02}"), t - DAY - n);
        app.repo.session(&id, None, "wt/una", at - HOUR, at);
        app.repo.asked(&id, at - HOUR);
        for m in 0..4 {
            app.repo.message(&id, at - m, heavy(at));
        }
    }
    for n in 0..200 {
        app.repo.talked(&format!("ses_old_{n:03}"), "wt/una", t - 3 * DAY, t - 2 * DAY - n, "gemma4:12b");
    }
    for n in 0..64 {
        app.repo.talked(&format!("ses_now_{n:02}"), "wt/una", t - HOUR, t - MIN - n, "gemma4:12b");
    }
    app.repo.opencode.execute_batch("commit").unwrap();
    let mut whole = OpenCode::at(Some(app.repo.root.join("opencode.db")));
    let first = whole.read(t, Instant::now() + TERM, t + AHEAD, &Config::default()).unwrap().unwrap();
    // the ones of now do not wait for the others, and nobody says that those are all while some are left
    assert_eq!((first.sessions.len(), first.past.is_none()), (64, true));
    assert!(first.sessions.iter().all(|view| !view.agents[0].tokens.partial));
    let found = app.opencode.read(t).unwrap();
    let past = models(&found);
    assert_eq!((found.sessions.len(), past.len()), (64, 64 + 128));
    // the newest ones, whole or not
    assert_eq!((0..20).filter(|n| past[format!("opencode:ses_heavy_{n:02}").as_str()] == Some("grande")).count(), 20);
    assert!(past.contains_key("opencode:ses_old_107") && !past.contains_key("opencode:ses_old_108"));
}
