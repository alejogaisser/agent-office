//! What breaks the way of a task when its old sessions of OpenCode and Antigravity come from their readers: edges, hours,
//! order, changes in the middle and data that lies (docs/plan/mas-ias.md, slice 6). Everything here is invented and of a
//! temporary folder. `App::turn` does what the worker does with a read (`src-tauri/src/worker/apart.rs`).
use office_core::line::parse_ts;
use office_core::place::{Book, Folder, History, LocalDisk, Readers, Trace, PAST_AGE_MS};
use office_core::readers::antigravity::Antigravity;
use office_core::readers::opencode::OpenCode;
use office_core::readers::{age, gone_ms, Failure, Found, Offered, Reader, Sieve};
use office_core::{Config, Delta, Dismissals, PlaceView, SessionView, Snapshot, ToolView};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const DAY: i64 = 24 * HOUR;
const AHEAD: i64 = MIN;
/// Only cuts a test that would never end.
const TERM: Duration = Duration::from_secs(120);
const MODEL: &str = "gemma4:12b";

fn now() -> i64 {
    parse_ts("2026-12-08T12:00:00Z")
}

fn gone() -> i64 {
    gone_ms(&Config::default())
}

#[cfg(windows)]
fn iso(at: i64) -> String {
    let (day, ms) = (8 + (at - parse_ts("2026-12-08T00:00:00Z")).div_euclid(DAY), at.rem_euclid(DAY));
    let (month, day) = if day > 0 { (12, day) } else { (11, day + 30) };
    format!("2026-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", ms / HOUR, ms / MIN % 60, ms / 1_000 % 60, ms % 1_000)
}

// ---- the files -------------------------------------------------------------------

/// Nothing says of what type an hour is, so a base can lie.
const OPENCODE: &str = "
    create table session (
        id text primary key, parent_id text, directory text, agent text, tokens_input integer default 0,
        tokens_output integer default 0, tokens_reasoning integer default 0, tokens_cache_read integer default 0,
        tokens_cache_write integer default 0, time_created, time_updated, time_archived
    );
    create table message (id text primary key, session_id text, time_created, time_updated, data text);
    create index message_session_idx on message (session_id, time_created, id);
    create table part (id text primary key, message_id text, time_created, time_updated, data text);
    create index part_message_idx on part (message_id, id);
";

const ANTIGRAVITY: &str = "
    create table conversation_summaries (
        conversation_id text primary key, title text, workspace_uris text, status text, killed integer,
        last_modified_time datetime, last_user_input_time datetime, parent_conversation_id text, nesting_depth integer
    );
";

struct Repo {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    opencode: Connection,
    #[cfg_attr(not(windows), allow(dead_code))]
    antigravity: Connection,
}

impl Repo {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("PRIV-CASA");
        // one worktree is inside another
        for dir in ["una", "otra", "una/dentro"] {
            let dir = root.join("wt").join(dir);
            std::fs::create_dir_all(dir.join("src")).unwrap();
            let name = dir.file_name().unwrap().to_str().unwrap();
            std::fs::write(dir.join(".git"), format!("gitdir: C:/dev/app/.git/worktrees/{name}\n")).unwrap();
        }
        std::fs::create_dir_all(root.join("antigravity")).unwrap();
        let making = |path: PathBuf, schema: &str| {
            let conn = Connection::open(path).unwrap();
            conn.execute_batch(&format!("pragma synchronous = off; {schema}")).unwrap();
            conn
        };
        let opencode = making(root.join("opencode.db"), OPENCODE);
        let antigravity = making(root.join("antigravity/conversation_summaries.db"), ANTIGRAVITY);
        Self { _tmp: tmp, root, opencode, antigravity }
    }

    fn path(&self, dir: &str) -> String {
        dir.split('/').fold(self.root.join("wt"), |path, part| path.join(part)).to_str().unwrap().to_owned()
    }

    fn run(&self, sql: &str) {
        self.opencode.execute_batch(sql).unwrap();
    }

    /// Asked at one hour and answered at the other, in a session whose row may already be there.
    fn talked(&self, id: &str, dir: &str, from: i64, to: i64, model: &str) {
        let sql = "insert into session (id, directory, time_created, time_updated) values (?1, ?2, ?3, ?4)
            on conflict (id) do update set time_updated = excluded.time_updated";
        self.opencode.execute(sql, params![id, self.path(dir), from, to]).unwrap();
        self.message(id, from, json!({"role": "user"}));
        self.message(id, to, json!({
            "role": "assistant", "modelID": model, "finish": "stop", "time": {"completed": to}, "tokens": {"output": 5},
        }));
    }

    fn message(&self, id: &str, at: i64, data: Value) {
        let sql = "insert into message select 'msg_' || printf('%06d', count(*)), ?1, ?2, ?2, ?3 from message";
        self.opencode.execute(sql, params![id, at, data.to_string()]).unwrap();
    }

    /// The same in Antigravity.
    #[cfg(windows)]
    fn talk(&self, n: u32, dir: &str, from: i64, to: i64, model: &str) {
        let folder = self.path(dir).replace('\\', "/").replace(':', "%3A");
        let sql = "insert or replace into conversation_summaries
            values (?1, 'PRIV_title', ?2, 'CASCADE_RUN_STATUS_IDLE', 0, ?3, null, null, 0)";
        self.antigravity.execute(sql, params![talk_id(n), json!([format!("file:///{folder}")]).to_string(), iso(to)]).unwrap();
        let logs = self.root.join("antigravity/brain").join(talk_id(n)).join(".system_generated/logs");
        std::fs::create_dir_all(&logs).unwrap();
        let lines = [("USER_INPUT", from, None), ("PLANNER_RESPONSE", to, Some(model))];
        let lines = lines.map(|(kind, at, model)| {
            format!("{}\n", json!({"type": kind, "created_at": iso(at), "step_index": 1, "content": "PRIV_content", "model": model}))
        });
        std::fs::write(logs.join("transcript.jsonl"), lines.concat()).unwrap();
    }
}

#[cfg(windows)]
fn talk_id(n: u32) -> String {
    format!("{n:08x}-1111-4111-8111-111111111111")
}

// ---- the app -----------------------------------------------------------------------

struct Source {
    reader: Box<dyn Reader>,
    sieve: Sieve,
    found: Found,
    offered: Offered,
    shown: HashSet<String>,
}

impl Source {
    fn new(reader: impl Reader + 'static, history: &mut History) -> Self {
        let sieve = Sieve::new(reader.tool(), reader.label());
        let (found, offered, shown) = (Found::default(), Offered::default(), HashSet::new());
        history.add(offered.clone());
        Self { reader: Box::new(reader), sieve, found, offered, shown }
    }

    /// One read. A failure leaves everything as it was, but for the tool that is gone.
    fn read(&mut self, now: i64) -> Result<(), Failure> {
        match self.reader.read(now, Instant::now() + TERM, now + AHEAD, &Config::default()) {
            Ok(Some(found)) => self.found = self.sieve.pass(found, now + AHEAD).0,
            Ok(None) => {}
            Err(Failure::Absent) => self.found = Found::default(),
            Err(failure) => return Err(failure),
        }
        Ok(())
    }

    /// What is shown now, and what is offered of the rest.
    fn view(&mut self, now: i64) -> Delta {
        let mut sessions = self.found.sessions.clone();
        age(&mut sessions, now, &Config::default());
        let shown: HashSet<String> = sessions.iter().map(|view| view.id.clone()).collect();
        let old = self.found.past.as_ref().map(|past| past.iter().filter(|one| !shown.contains(&one.id)).cloned().collect());
        self.offered.set(old);
        let gone = std::mem::replace(&mut self.shown, shown);
        let sessions_removed = gone.into_iter().filter(|id| !self.shown.contains(id)).collect();
        Delta { sessions_removed, sessions_upserted: sessions, ..Delta::default() }
    }
}

/// What the readers know, and the sessions that a test puts.
struct Known<'a>(&'a HashMap<String, Folder>, [&'a Found; 2]);

impl Readers for Known<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.0.get(id).or_else(|| self.1.iter().find_map(|found| found.folders.get(id))).cloned()
    }

    fn trace(&self, id: &str) -> Trace {
        self.1.iter().find_map(|found| found.traces.get(id)).cloned().unwrap_or_default()
    }
}

struct App {
    repo: Repo,
    book: Book,
    history: History,
    lives: HashMap<String, Folder>,
    /// The ones of `lives` that are open now.
    open: BTreeMap<String, SessionView>,
    dismissals: Dismissals,
    places: BTreeMap<String, PlaceView>,
    sources: [Source; 2],
    now: i64,
}

impl App {
    fn new() -> Self {
        let (repo, mut history) = (Repo::new(), History::default());
        history.set_clock(|| 0);
        let opencode = Source::new(OpenCode::at(Some(repo.root.join("opencode.db"))), &mut history);
        let antigravity = Source::new(Antigravity::at(Some(repo.root.join("antigravity"))), &mut history);
        let book = Book::new(Box::new(LocalDisk), Some(&repo.root));
        let (lives, open, dismissals, places) = (HashMap::new(), BTreeMap::new(), Dismissals::default(), BTreeMap::new());
        Self { repo, book, history, lives, open, dismissals, places, sources: [opencode, antigravity], now: now() }
    }

    fn take(&mut self, delta: Option<Delta>) {
        if let Some(delta) = delta {
            delta.places_removed.iter().for_each(|id| drop(self.places.remove(id)));
            self.places.extend(delta.places_upserted.into_iter().map(|place| (place.id.clone(), place)));
        }
    }

    fn send(&mut self, delta: Delta) {
        let known = Known(&self.lives, [&self.sources[0].found, &self.sources[1].found]);
        let delta = self.book.apply(delta, &known, &self.dismissals, self.now);
        self.take(delta);
    }

    /// A session of another tool that keeps the task of a folder alive.
    fn live(&mut self, id: &str, dir: &str) {
        let view: SessionView = serde_json::from_value(json!({
            "id": id, "tool": ToolView::new("claude", "Claude", &[]), "title": "x", "project": "x", "cwd": "", "status": "idle",
            "source": "mtime", "startedAt": self.now - 1, "lastActivityAt": self.now, "agents": [], "archivedDone": 0,
        }))
        .unwrap();
        self.lives.insert(id.into(), Folder::new(&self.repo.path(dir)).unwrap());
        self.open.insert(id.into(), view.clone());
        self.send(Delta { sessions_upserted: vec![view], ..Delta::default() });
    }

    fn close(&mut self, id: &str) {
        self.open.remove(id);
        self.send(Delta { sessions_removed: vec![id.into()], ..Delta::default() });
    }

    /// A read of each one and its news, without looking for anything.
    fn read(&mut self) {
        for at in 0..2 {
            self.sources[at].read(self.now).unwrap();
            let delta = self.sources[at].view(self.now);
            self.send(delta);
        }
    }

    /// Looks for what there is, all of it at the same hour.
    fn search(&mut self) {
        for _ in 0..1_000 {
            if self.history.deadline(&self.book).is_none() {
                return;
            }
            let delta = self.history.step(&mut self.book, &self.dismissals, self.now);
            self.take(delta);
        }
        panic!("it never ends");
    }

    /// Reads until everything old was looked at.
    fn turn(&mut self) {
        for _ in 0..100 {
            self.read();
            if self.sources.iter().all(|source| source.found.past.is_some()) {
                return self.search();
            }
        }
        panic!("it never looks at all of them");
    }

    fn after(&mut self, ms: i64) {
        self.now += ms;
        self.turn();
    }

    /// The legs of the task of a folder that has this live session.
    fn way(&self, live: &str) -> Vec<&str> {
        let place = self.places.values().find(|place| place.session_ids.iter().any(|id| id == live)).unwrap();
        place.legs.iter().map(|leg| leg.session_id.as_str()).collect()
    }

    /// What the window has is what it would have if it began now.
    fn same_as_whole(&mut self) {
        let mut sessions: Vec<SessionView> = self.sources.iter_mut().flat_map(|source| source.view(self.now).sessions_upserted).collect();
        sessions.extend(self.open.values().cloned());
        let mut all = Snapshot { sessions, ..Snapshot::default() };
        let known = Known(&self.lives, [&self.sources[0].found, &self.sources[1].found]);
        self.book.snapshot(&mut all, &known, &self.dismissals, self.now);
        let legs = |places: Vec<PlaceView>| places.into_iter().map(|place| (place.id, place.legs)).collect::<BTreeMap<_, _>>();
        assert_eq!(legs(all.places), legs(self.places.values().cloned().collect()));
    }
}

// ---- the edges -------------------------------------------------------------------------

#[test]
fn seven_days_are_seven_days_to_the_millisecond() {
    let mut app = App::new();
    let edge = now() - PAST_AGE_MS;
    app.repo.talked("ses_in", "una", edge - HOUR, edge, MODEL);
    app.repo.talked("ses_out", "una", edge - HOUR, edge - 1, MODEL);
    // something changed in its row, like its title, and nobody worked
    app.repo.talked("ses_renamed", "una", edge - HOUR, edge - 1, MODEL);
    app.repo.run(&format!("update session set time_updated = {} where id = 'ses_renamed'", now() - DAY));
    app.live("viva", "una");
    app.turn();
    assert_eq!(app.way("viva"), ["opencode:ses_in", "viva"]);
}

#[cfg(windows)]
#[test]
fn seven_days_are_the_same_in_antigravity() {
    let mut app = App::new();
    let edge = now() - PAST_AGE_MS;
    app.repo.talk(1, "una", edge - HOUR, edge, "gemini-3-pro");
    app.repo.talk(2, "una", edge - HOUR, edge - 1, "gemini-3-pro");
    app.live("viva", "una");
    app.turn();
    assert_eq!(app.way("viva"), [format!("antigravity:{}", talk_id(1)).as_str(), "viva"]);
}

/// Around the moment when it leaves it is either shown or offered: never both, and never neither of them.
#[test]
fn a_session_is_always_in_one_place_when_it_leaves_the_app() {
    let mut app = App::new();
    let worked = now() - gone();
    app.repo.talked("ses_1", "una", worked - HOUR, worked, MODEL);
    #[cfg(windows)]
    app.repo.talk(1, "una", worked - HOUR, worked, "gemini-3-pro");
    let tools = if cfg!(windows) { 2 } else { 1 };
    for at in [-20_000, -2, -1, 0, 1, 2, 20_000, 40_000] {
        app.now = now() + at;
        app.turn();
        for source in &app.sources[..tools] {
            let shown = source.shown.len();
            let offered = office_core::place::Shelf::list(&source.offered, &[], 0).flatten().count();
            assert_eq!((shown, offered), if at < 0 { (1, 0) } else { (0, 1) }, "{} at {at}", source.reader.tool());
        }
    }
}

// ---- with the app open --------------------------------------------------------------------

/// It is in the way while it is shown, after it leaves, and when its task ends and begins again.
#[test]
fn a_session_has_one_leg_whatever_happens_to_it_and_to_its_task() {
    let mut app = App::new();
    let t = now();
    app.repo.talked("ses_1", "una", t - HOUR, t - MIN, "uno");
    #[cfg(windows)]
    app.repo.talk(1, "una", t - 3 * HOUR, t - 2 * MIN, "gemini-3-pro");
    let ids: Vec<String> = if cfg!(windows) {
        vec!["antigravity:00000001-1111-4111-8111-111111111111".into(), "opencode:ses_1".into(), "viva".into()]
    } else {
        vec!["opencode:ses_1".into(), "viva".into()]
    };
    let right = |app: &mut App, what: &str| {
        let mut way: Vec<String> = app.way("viva").into_iter().map(str::to_owned).collect();
        way.dedup();
        assert_eq!(way, ids, "{what}");
        app.same_as_whole();
    };
    app.live("viva", "una");
    app.turn();
    right(&mut app, "shown");
    app.after(gone());
    assert!(app.sources.iter().all(|source| source.shown.is_empty()));
    right(&mut app, "it left by time");
    app.close("viva");
    assert!(app.places.is_empty());
    app.after(HOUR);
    app.live("viva", "una");
    app.turn();
    right(&mut app, "its task began again");
    app.after(DAY);
    right(&mut app, "a day later");
}

#[test]
fn an_old_session_that_goes_on_and_closes_again_has_what_it_did_last() {
    let mut app = App::new();
    let t = now();
    app.repo.talked("ses_1", "una", t - 2 * DAY, t - 2 * DAY + HOUR, "uno");
    app.live("viva", "una");
    app.turn();
    let legs = |app: &App| {
        let legs = &app.places.values().next().unwrap().legs;
        legs.iter().filter(|leg| leg.session_id == "opencode:ses_1").map(|leg| (leg.model.clone().unwrap(), leg.ended_at)).collect::<Vec<_>>()
    };
    assert_eq!(legs(&app), [("uno".to_owned(), Some(t - 2 * DAY + HOUR))]);
    // it goes on with another model: now the app says it
    app.now = t + HOUR;
    app.repo.talked("ses_1", "una", t + HOUR - MIN, t + HOUR, "dos");
    app.turn();
    assert_eq!(app.sources[0].shown.len(), 1);
    assert_eq!(legs(&app).last().unwrap().0, "dos");
    app.same_as_whole();
    let count = legs(&app).len();
    // it leaves again, and stays the same
    app.after(gone() + MIN);
    assert_eq!((app.sources[0].shown.len(), legs(&app).len()), (0, count));
    app.close("viva");
    app.live("viva", "una");
    app.turn();
    assert_eq!(legs(&app), [("dos".to_owned(), Some(t + HOUR))]);
    // and dismissed, it is not there, until it works again
    app.dismissals.insert("opencode:ses_1", app.now, t + HOUR);
    app.close("viva");
    app.live("viva", "una");
    app.turn();
    assert_eq!(app.way("viva"), ["viva"]);
}

// ---- whose they are -------------------------------------------------------------------------

/// One task is inside the folder of another, and a third one begins when the reader answers.
#[test]
fn each_task_has_only_its_own() {
    let mut app = App::new();
    let t = now();
    for (n, dir) in ["una", "una/src", "una/dentro", "una/dentro/src", "otra"].into_iter().enumerate() {
        let from = t - 2 * DAY + n as i64 * HOUR;
        app.repo.talked(&format!("ses_{n}"), dir, from, from + MIN, MODEL);
    }
    app.live("viva-una", "una");
    app.live("viva-dentro", "una/dentro");
    app.search();
    assert_eq!((app.way("viva-una"), app.way("viva-dentro")), (vec!["viva-una"], vec!["viva-dentro"]));
    app.live("viva-otra", "otra");
    app.turn();
    assert_eq!(app.way("viva-una"), ["opencode:ses_0", "opencode:ses_1", "viva-una"]);
    assert_eq!(app.way("viva-dentro"), ["opencode:ses_2", "opencode:ses_3", "viva-dentro"]);
    assert_eq!(app.way("viva-otra"), ["opencode:ses_4", "viva-otra"]);
    app.same_as_whole();
}

/// With the same hours, the order is the same whoever is found first.
#[cfg(windows)]
#[test]
fn the_order_does_not_go_by_who_answered_first() {
    let ways: Vec<Vec<String>> = [[0, 1], [1, 0]].into_iter().map(|order| {
        let mut app = App::new();
        let t = now();
        for n in 0..3 {
            app.repo.talked(&format!("ses_{n}"), "una", t - 2 * DAY, t - DAY, MODEL);
            app.repo.talk(n + 1, "una", t - 2 * DAY, t - DAY, "gemini-3-pro");
        }
        app.live("viva", "una");
        for at in order {
            while app.sources[at].found.past.is_none() {
                app.sources[at].read(t).unwrap();
            }
            let delta = app.sources[at].view(t);
            app.send(delta);
            app.search();
        }
        app.same_as_whole();
        app.way("viva").into_iter().map(str::to_owned).collect()
    }).collect();
    assert_eq!(ways[0].len(), 7);
    assert_eq!(ways[0], ways[1]);
}

// ---- readers that change in the middle ---------------------------------------------------------

/// Starts a search for a task that begins now, up to when it has listed what is offered and read nothing of it, and then
/// `change` makes the reader say for a moment that it does not know the old ones. A read later it knows them again.
fn unsaid_during_a_search(change: impl FnOnce(&mut App)) {
    let mut app = App::new();
    let t = now();
    app.repo.talked("ses_1", "una", t - 2 * DAY, t - DAY, MODEL);
    // it leaves the app in a moment
    app.repo.talked("ses_2", "otra", t - DAY, t - gone() + MIN, MODEL);
    app.turn();
    // a later read has news of any session, so what the last search kept of that offer does not count
    app.read();
    app.live("viva", "una");
    assert!(app.history.step(&mut app.book, &app.dismissals, app.now).is_none());
    change(&mut app);
    app.read();
    assert!(app.sources[0].found.past.is_none(), "it does not say them now");
    // the search goes on meanwhile, whether it waits for the reader or not
    for _ in 0..20 {
        let delta = app.history.step(&mut app.book, &app.dismissals, app.now);
        app.take(delta);
    }
    app.turn();
    assert!(app.sources[0].found.past.as_ref().unwrap().iter().any(|one| one.id == "opencode:ses_1"));
    assert_eq!(app.way("viva"), ["opencode:ses_1", "viva"]);
}

/// The app makes another reader after a panic, and when the clock jumps ahead.
#[test]
fn a_new_reader_during_a_search_does_not_lose_its_sessions() {
    unsaid_during_a_search(|app| app.sources[0].reader = Box::new(OpenCode::at(Some(app.repo.root.join("opencode.db")))));
}

/// One read fails while another session gets old.
#[test]
fn a_read_that_fails_during_a_search_does_not_lose_its_sessions() {
    unsaid_during_a_search(|app| {
        app.now += 2 * MIN;
        app.repo.run("alter table message rename to other");
        assert!(app.sources[0].read(app.now).is_err());
        app.repo.run("alter table other rename to message");
        app.now += 1_000;
    });
}

/// The same with a good reader, whose list is another one by then.
#[test]
fn a_list_that_changes_during_a_search_changes_nothing_of_the_others() {
    let mut app = App::new();
    let t = now();
    for n in 0..100 {
        app.repo.talked(&format!("ses_{n:03}"), if n < 5 { "una" } else { "otra" }, t - 2 * DAY, t - DAY + n, MODEL);
    }
    app.turn();
    app.live("viva", "una");
    for n in 0..8 {
        app.repo.talked(&format!("ses_new_{n}"), "otra", t - 2 * DAY, t - DAY + 500 + n, MODEL);
        app.now += 20_000;
        app.read();
        let delta = app.history.step(&mut app.book, &app.dismissals, app.now);
        app.take(delta);
    }
    app.search();
    assert_eq!(app.way("viva").len(), 6);
}

#[test]
fn a_reader_that_fails_gives_the_same_when_it_is_well_again() {
    let mut app = App::new();
    let t = now();
    app.repo.talked("ses_1", "una", t - 2 * DAY, t - DAY, MODEL);
    app.repo.talked("ses_now", "otra", t - HOUR, t - MIN, MODEL);
    app.turn();
    app.repo.run("alter table message rename to other");
    app.now += 20_000;
    assert!(app.sources[0].read(app.now).is_err());
    // what it said before still counts for a task that begins now
    app.live("viva", "una");
    app.search();
    assert_eq!(app.way("viva"), ["opencode:ses_1", "viva"]);
    app.repo.run("alter table other rename to message");
    app.after(20_000);
    assert_eq!(app.sources[0].found.past.as_ref().unwrap().len(), 2);
    assert_eq!(app.sources[0].shown.len(), 1);
    assert_eq!(app.way("viva"), ["opencode:ses_1", "viva"]);
}

/// Somebody writes all the time. A read that cannot be made may fail, and one that is made has everything of now.
#[test]
fn a_base_that_changes_while_it_is_read_takes_no_session_of_now() {
    let mut app = App::new();
    let t = now();
    // as OpenCode has it, and with its owner there
    app.repo.run("pragma journal_mode = wal; begin");
    for n in 0..150 {
        app.repo.talked(&format!("ses_old_{n:03}"), "una", t - 3 * DAY, t - DAY - n, MODEL);
    }
    for n in 0..10 {
        app.repo.talked(&format!("ses_now_{n}"), "una", t - HOUR, t - MIN, MODEL);
    }
    app.repo.run("commit");
    let path = app.repo.root.join("opencode.db");
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer = std::thread::spawn({
        let stop = stop.clone();
        move || {
            let conn = Connection::open(path).unwrap();
            conn.busy_timeout(TERM).unwrap();
            conn.execute_batch("pragma synchronous = off").unwrap();
            for n in 0i64.. {
                if stop.load(std::sync::atomic::Ordering::Relaxed) {
                    return;
                }
                let sql = "update session set time_updated = time_updated + 1 where id = ?1";
                conn.execute(sql, [format!("ses_old_{:03}", n % 150)]).unwrap();
            }
        }
    });
    let mut good = 0;
    for n in 0..60 {
        if app.sources[0].read(t + n * 20_000).is_ok() && !app.sources[0].found.sessions.is_empty() {
            assert_eq!(app.sources[0].found.sessions.len(), 10);
            good += 1;
        }
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    writer.join().unwrap();
    assert!(good > 0);
    app.now = t + 61 * 20_000;
    app.turn();
    assert_eq!((app.sources[0].found.sessions.len(), app.sources[0].found.past.as_ref().unwrap().len()), (10, 138));
}

// ---- nothing, and hours that jump -----------------------------------------------------------------

#[test]
fn without_old_sessions_nobody_goes_on_looking() {
    let mut app = App::new();
    app.live("viva", "una");
    app.turn();
    assert!(app.sources.iter().all(|source| source.offered.clone().is_empty_and_ready()));
    assert_eq!((app.way("viva"), app.history.deadline(&app.book)), (vec!["viva"], None));
}

trait Ready {
    fn is_empty_and_ready(&self) -> bool;
}

impl Ready for Offered {
    fn is_empty_and_ready(&self) -> bool {
        use office_core::place::Shelf;
        self.is_ready() && self.list(&[], 0).next().is_none()
    }
}

#[test]
fn a_clock_that_goes_and_comes_back_loses_nothing() {
    let mut app = App::new();
    app.repo.talked("ses_1", "una", now() - 2 * DAY, now() - DAY, MODEL);
    #[cfg(windows)]
    app.repo.talk(1, "una", now() - 2 * DAY, now() - DAY - MIN, "gemini-3-pro");
    let count = if cfg!(windows) { 3 } else { 2 };
    for jump in [0, 30 * DAY, -30 * DAY, 0, -HOUR, 0] {
        app.now = now() + jump;
        app.turn();
    }
    app.live("viva", "una");
    app.search();
    assert_eq!(app.way("viva").len(), count);
}

// ---- data that lies ---------------------------------------------------------------------------------

#[test]
fn nothing_that_is_wrong_gets_to_the_way() {
    let mut app = App::new();
    let (t, day) = (now(), now() - DAY);
    app.repo.talked("ses_good", "una", day - HOUR, day, MODEL);
    let cases = [
        // hours: of its row, and of its messages
        "session set time_created = time_created / 1000", "session set time_created = -1", "session set time_created = null",
        "session set time_created = 'PRIV_hour'", "session set time_updated = 9e300", "session set time_updated = null",
        "message set time_created = 0, data = json_remove(data, '$.time')",
        "message set time_created = 'PRIV_hour', data = json_set(data, '$.time.completed', 'PRIV_hour')",
        "message set time_created = 9223372036854775807, data = json_set(data, '$.time.completed', 9223372036854775807)",
        // folders
        "session set directory = null", "session set directory = ''", "session set directory = 'wt/una'",
        "session set directory = '\\\\PRIV\\share\\una'", "session set directory = directory || '/../otra'",
        "session set directory = directory || '/PRIV:stream'", "session set directory = directory || char(0) || 'PRIV'",
        "session set directory = directory || printf('%.*c', 5000, 'x')", "session set directory = x'00ff'",
        // its data
        "message set data = 'PRIV_not_json'", "message set data = '[]'", "message set data = null",
        "message set data = json_set(data, '$.role', 'PRIV_role')",
    ];
    for (n, case) in cases.iter().enumerate() {
        let id = format!("ses_wrong_{n:02}");
        app.repo.talked(&id, "una", day - HOUR, day - MIN, MODEL);
        let key = if case.starts_with("session") { "id" } else { "session_id" };
        app.repo.run(&format!("update {case} where {key} = '{id}'"));
    }
    // ids that are no ids, and names of models that are not names
    for id in ["PRIV id", "../../PRIV", "PRIV\u{202e}", "C:\\PRIV", ""] {
        app.repo.talked(id, "una", day - HOUR, day - MIN, MODEL);
    }
    let models = ["C:\\PRIV\\m.gguf", "PRIV secret text", "<b>PRIV</b>", "PRIV\u{0}", "https://PRIV/x"];
    for (n, model) in models.iter().enumerate() {
        app.repo.talked(&format!("ses_model_{n}"), "una", day - HOUR, day + MIN, model);
    }
    app.live("viva", "una");
    app.turn();
    let place = app.places.values().next().unwrap();
    let ids: Vec<&str> = place.legs.iter().map(|leg| leg.session_id.as_str()).collect();
    let sent = serde_json::to_string(place).unwrap();
    assert!(!sent.contains("PRIV"), "{sent}");
    assert!(!ids.iter().any(|id| id.contains("wrong")), "{ids:?}");
    assert!(ids.contains(&"opencode:ses_good"));
    for leg in &place.legs {
        assert!(!leg.session_id.contains("model") || leg.model.is_none(), "{leg:?}");
        assert!(leg.started_at >= t - 2 * DAY && leg.ended_at.is_none_or(|at| at <= t && at >= leg.started_at), "{leg:?}");
    }
}

/// Many talks of now and of before, and all of them long. What is left out is the old, and never the ones of now.
#[cfg(windows)]
#[test]
fn heavy_talks_of_before_take_nothing_from_the_ones_of_now() {
    let mut app = App::new();
    let t = now();
    for n in 0..40 {
        let to = if n < 4 { t - MIN - n } else { t - DAY - n };
        app.repo.talk(n as u32, "una", to - HOUR, to, "gemini-3-pro");
        // a long line that says nothing goes first: the talk is at the end of a file of more than 4 MB
        let path = app.repo.root.join("antigravity/brain").join(talk_id(n as u32)).join(".system_generated/logs/transcript.jsonl");
        let talk = std::fs::read(&path).unwrap();
        let mut long = vec![b' '; 5 << 20];
        long.push(b'\n');
        long.extend(talk);
        std::fs::write(&path, long).unwrap();
    }
    app.turn();
    let found = &app.sources[1].found;
    assert_eq!(found.sessions.len(), 4);
    assert!(found.sessions.iter().all(|view| view.agents[0].model.is_some()));
}

// ---- a search that goes on with what it listed --------------------------------------------------------

/// Whatever happens to a reader, at each point of a search: the task that is looked for has all of its own, and so has
/// another one that begins right then, which is looked for later.
#[test]
fn at_each_point_of_a_search_what_changes_takes_nothing_from_anybody() {
    type Event = fn(&mut App);
    fn other(app: &App, name: &str) -> Box<dyn Reader> {
        Box::new(OpenCode::at(Some(app.repo.root.join(name))))
    }
    let same: Event = |_| {};
    let events: [(&str, Event); 6] = [
        ("nothing", same),
        ("unknown", |app| {
            app.sources[0].reader = other(app, "opencode.db");
            app.read();
            assert!(app.sources[0].found.past.is_none());
        }),
        ("absent", |app| {
            app.sources[0].reader = other(app, "nobody.db");
            app.read();
            assert!(app.sources[0].found.past.is_none());
            app.sources[0].reader = other(app, "opencode.db");
        }),
        ("others", |app| {
            app.repo.run("update session set time_archived = 1 where directory like '%otra' and id < 'ses_1_050'");
            app.now += 20_000;
            app.read();
        }),
        ("resumed", |app| {
            app.now += 20_000;
            app.repo.talked("ses_0_000", "una", app.now - 2, app.now - 1, "dos");
            app.read();
            assert!(app.sources[0].shown.contains("opencode:ses_0_000"));
        }),
        ("dismissed", |app| app.dismissals.insert("opencode:ses_0_000", app.now, now() - 2 * DAY)),
    ];
    for (what, event) in events {
        let mut points = 0;
        for point in 0.. {
            let mut app = App::new();
            let t = now();
            app.repo.run("begin");
            for n in 0..9 {
                app.repo.talked(&format!("ses_0_{n:03}"), "una", t - 3 * DAY + n, t - 2 * DAY + n, "uno");
            }
            // newer, so they are read before
            for n in 0..100 {
                app.repo.talked(&format!("ses_1_{n:03}"), "otra", t - 2 * DAY + n, t - DAY + n, "uno");
            }
            app.repo.run("commit");
            // both of them say what they have, and nobody has looked yet
            while app.sources.iter().any(|source| source.found.past.is_none()) {
                app.read();
            }
            app.live("viva", "una");
            let mut over = false;
            for _ in 0..point {
                let delta = app.history.step(&mut app.book, &app.dismissals, app.now);
                over |= delta.is_some();
                app.take(delta);
            }
            event(&mut app);
            app.live("otra-viva", "otra");
            // it goes on before the reader says anything else
            for _ in 0..50 {
                let delta = app.history.step(&mut app.book, &app.dismissals, app.now);
                app.take(delta);
            }
            app.turn();
            let way = app.way("viva");
            let ids: HashSet<&str> = way.iter().copied().collect();
            assert_eq!(ids.len(), if what == "dismissed" && !over { 9 } else { 10 }, "{what} at {point}: {way:?}");
            if what == "resumed" {
                let legs = || app.places.values().flat_map(|place| &place.legs).filter(|leg| leg.session_id == "opencode:ses_0_000");
                assert_eq!(legs().last().unwrap().ended_at, Some(app.now - 1), "at {point}");
                assert_eq!(legs().filter(|leg| leg.partial).count(), 0, "at {point}");
            } else {
                assert_eq!(way.len(), ids.len(), "{what} at {point}");
            }
            let place = app.places.values().find(|place| place.session_ids.iter().any(|id| id == "otra-viva")).unwrap();
            let all = place.legs.len() + place.more_legs as usize;
            assert!(if what == "others" { [51, 101].contains(&all) } else { all == 101 }, "{what} at {point}: {all}");
            points = point;
            if over {
                break;
            }
        }
        assert!(points > 3, "{what}: a search of many cycles");
    }
}

/// Tasks that begin one after the other look at the same copy, or at the one that came between them.
#[test]
fn searches_in_a_row_have_each_one_its_own() {
    for changes in [false, true] {
        let mut app = App::new();
        let t = now();
        for (n, dir) in ["una", "una/dentro", "otra"].into_iter().enumerate() {
            app.repo.talked(&format!("ses_{n}"), dir, t - 2 * DAY, t - DAY + n as i64, MODEL);
        }
        app.turn();
        for round in 0..3i64 {
            for (n, dir) in ["una", "una/dentro", "otra"].into_iter().enumerate() {
                let live = format!("viva-{n}");
                app.live(&live, dir);
                app.search();
                assert_eq!(app.way(&live), [format!("opencode:ses_{n}"), live.clone()], "{changes} {round}");
                let legs = &app.places.values().find(|place| place.session_ids.contains(&live)).unwrap().legs;
                assert_eq!(legs[0].ended_at, Some(t - DAY + n as i64 + if changes { round } else { 0 }));
                app.close(&live);
            }
            if changes {
                // each one worked a millisecond more
                app.repo.run("update session set time_updated = time_updated + 1;
                    update message set time_created = time_created + 1, data = json_set(data, '$.time.completed', time_created + 1)
                        where json_extract(data, '$.role') = 'assistant'");
                app.now += 20_000;
                app.turn();
            }
        }
    }
}
