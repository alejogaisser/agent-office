//! The reader of OpenCode 1 over invented bases (docs/plan/mas-ias.md, AC6 to AC15). Nothing here looks at the base of
//! this computer: every path is one of a temporary folder. What a reader finds goes through its `Sieve`, as in the app.
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns};
use office_core::readers::opencode::{OpenCode, TOOL_ID};
use office_core::readers::{Failure, Found, Reader, Sieve};
use office_core::{
    Activity, AgentView, Config, Delta, Dismissals, Informs, SessionStatus, SessionView, Snapshot, ToolView, WaitReason,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::time::{Duration, Instant};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;
const DAY: i64 = 24 * 60 * MIN;
/// What the app gives after the hour of now.
const AHEAD: i64 = MIN;

// ---- an invented base --------------------------------------------------------------

/// The tables the reader looks at, with columns it must not see, and the ones with credentials.
const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table session (
        id text primary key, project_id text not null, parent_id text, slug text not null, directory text not null,
        title text not null, version text not null, share_url text, summary_diffs text, metadata text, permission text,
        agent text, model text, cost real not null default 0, tokens_input integer not null default 0,
        tokens_output integer not null default 0, tokens_reasoning integer not null default 0,
        tokens_cache_read integer not null default 0, tokens_cache_write integer not null default 0,
        time_created integer not null, time_updated integer not null, time_archived integer
    );
    create index session_parent_idx on session (parent_id);
    create table message (
        id text primary key, session_id text not null, time_created integer not null, time_updated integer not null,
        data text not null
    );
    create index message_session_time_created_id_idx on message (session_id, time_created, id);
    create table part (
        id text primary key, message_id text not null, session_id text not null, time_created integer not null,
        time_updated integer not null, data text not null
    );
    create index part_message_id_id_idx on part (message_id, id);
    create table account (id text, email text, access_token text);
    create table account_state (id text, active_account_id text);
    create table control_account (email text, token text);
    create table credential (id text, value text);
    create table session_share (session_id text, secret text);
    create table env_secret (name text, value text);
    create table event (id text, data text);
    create table todo (session_id text, content text);
    insert into account values ('PRIV_account_id', 'PRIV_email', 'PRIV_access_token');
    insert into account_state values ('PRIV_account_state', 'PRIV_active_account');
    insert into control_account values ('PRIV_control_email', 'PRIV_control_token');
    insert into credential values ('PRIV_credential_id', 'PRIV_credential');
    insert into session_share values ('PRIV_share_session', 'PRIV_share_secret');
    insert into env_secret values ('PRIV_env_name', 'PRIV_env_value');
    insert into event values ('PRIV_event_id', 'PRIV_event');
    insert into todo values ('PRIV_todo_session', 'PRIV_todo');
";

struct Base {
    dir: tempfile::TempDir,
    /// The owner, while it has it open.
    conn: Option<Connection>,
}

impl Base {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join("opencode.db")).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        Self { dir, conn: Some(conn) }
    }

    fn path(&self) -> PathBuf {
        self.dir.path().join("opencode.db")
    }

    fn close(&mut self) {
        self.conn.take().unwrap().close().unwrap();
        assert!(!self.dir.path().join("opencode.db-wal").exists());
    }

    fn run(&self, sql: &str) {
        self.conn.as_ref().unwrap().execute_batch(sql).unwrap();
    }

    fn session(&self, id: &str, parent: Option<&str>, created: i64, updated: i64) -> &Self {
        let folder = self.dir.path().join("PRIV_above").join("demo");
        self.session_in(id, parent, folder.to_str().unwrap(), created, updated)
    }

    fn session_in(&self, id: &str, parent: Option<&str>, folder: &str, created: i64, updated: i64) -> &Self {
        let sql = "insert into session (id, project_id, parent_id, slug, directory, title, version, share_url, summary_diffs,
            metadata, permission, agent, model, time_created, time_updated) values (?1, 'PRIV_project', ?2, 'PRIV_slug', ?3,
            'PRIV_title', 'PRIV_version', 'PRIV_share_url', 'PRIV_summary_diffs', 'PRIV_metadata', 'PRIV_permission', ?4,
            '{\"id\":\"PRIV_session_model\"}', ?5, ?6)";
        let agent = if parent.is_some() { "explore" } else { "build" };
        self.conn.as_ref().unwrap().execute(sql, params![id, parent, folder, agent, created, updated]).unwrap();
        self
    }

    fn message(&self, session: &str, id: &str, at: i64, data: Value) -> &Self {
        self.raw(session, id, at, &data.to_string())
    }

    fn raw(&self, session: &str, id: &str, at: i64, data: &str) -> &Self {
        let sql = "insert into message values (?1, ?2, ?3, ?3, ?4)";
        self.conn.as_ref().unwrap().execute(sql, params![id, session, at, data]).unwrap();
        self
    }

    fn user(&self, session: &str, id: &str, at: i64) -> &Self {
        self.message(session, id, at, json!({
            "role": "user", "agent": "build", "time": {"created": at}, "system": "PRIV_system", "summary": {"title": "PRIV_summary"},
            "model": {"modelID": "PRIV_user_model", "providerID": "PRIV_user_provider"},
        }))
    }

    fn part(&self, message: &str, id: &str, at: i64, data: Value) -> &Self {
        let sql = "insert into part values (?1, ?2, 'PRIV_part_session', ?3, ?3, ?4)";
        self.conn.as_ref().unwrap().execute(sql, params![id, message, at, data.to_string()]).unwrap();
        self
    }

    /// Runs a tool now.
    fn tool(&self, message: &str, id: &str, tool: &str, at: i64) -> &Self {
        self.part(message, id, at, json!({
            "type": "tool", "tool": tool, "callID": "PRIV_call",
            "state": {"status": "running", "input": {"command": "PRIV_command"}, "title": "PRIV_tool_title", "metadata": {"output": "PRIV_output"},
                "time": {"start": at}},
        }))
    }

    fn read(&self, now: i64) -> Found {
        read(&self.path(), now).unwrap()
    }

    /// The only session there is, as the app has it.
    fn view(&self, now: i64) -> SessionView {
        let mut found = self.read(now);
        assert_eq!(found.sessions.len(), 1);
        found.sessions.remove(0)
    }
}

/// An answer that ended well, with this model.
fn answer(at: i64, model: &str, via: &str) -> Value {
    json!({
        "role": "assistant", "modelID": model, "providerID": via, "agent": "build", "mode": "PRIV_mode", "parentID": "PRIV_parent",
        "path": {"cwd": "PRIV_cwd", "root": "PRIV_root"}, "finish": "stop", "time": {"created": at, "completed": at + 1_000},
        "tokens": {"input": 10, "output": 5, "reasoning": 2, "cache": {"read": 100, "write": 7}},
    })
}

fn with(mut data: Value, field: &str, value: Value) -> Value {
    data[field] = value;
    data
}

fn open(at: i64) -> Value {
    let mut data = with(answer(at, "gemma4:31b", "ollama"), "time", json!({"created": at}));
    data.as_object_mut().unwrap().remove("finish");
    data
}

fn ask(reader: &mut OpenCode, now: i64) -> Result<Option<Found>, Failure> {
    reader.read(now, Instant::now() + Duration::from_secs(5), now + AHEAD, &Config::default())
}

/// The first read of a new reader, through the filter of the app.
fn read(path: &Path, now: i64) -> Result<Found, Failure> {
    let mut reader = OpenCode::at(Some(path.to_owned()));
    let found = ask(&mut reader, now)?.expect("the first read gives everything");
    Ok(sieve(found, now))
}

fn sieve(found: Found, now: i64) -> Found {
    let (found, left_out) = Sieve::new(TOOL_ID, "OpenCode").pass(found, now + AHEAD);
    assert_eq!(left_out, 0);
    found
}

// ---- its owner, in another process -------------------------------------------------

const OWNED: &str = "AGENT_OFFICE_TEST_OWNED_BASE";

/// Writes as many times as it is told, and says how many were lost. When SQLite looks at a base in the middle of a write it
/// takes the turn to write and lets it go at once: one in a great many finds it taken, and it goes in right after. A read
/// that held the base would stop most of them.
fn writes(conn: &Connection, sql: &str, times: u32) -> String {
    let (mut late, mut failed) = (0, 0);
    for _ in 0..times {
        if conn.execute(sql, []).is_err() {
            late += 1;
            std::thread::sleep(Duration::from_millis(1));
            failed += u32::from(conn.execute(sql, []).is_err());
        }
    }
    if late > 1 { format!("{failed} failed and {late} late") } else { format!("{failed} failed") }
}

/// Not a test: it is the program that has the base open, with the locks of another process. It does what it is told.
#[test]
fn owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let mut conn = Some(Connection::open(path).unwrap());
    // any lock is seen at once
    conn.as_ref().unwrap().busy_timeout(Duration::ZERO).unwrap();
    for line in std::io::stdin().lines() {
        let line = line.unwrap();
        let (order, rest) = line.split_once(' ').unwrap_or((&line, ""));
        let base = || conn.as_ref().unwrap();
        let said = match order {
            "sql" => format!("{:?}", base().execute_batch(rest).map_err(|err| err.sqlite_error_code())),
            "write" => {
                let insert = "insert into message select 'w' || count(*), 'ses_1', 1, 1, '{}' from message";
                writes(base(), insert, 200)
            }
            // busy, and the pages that are left
            "truncate" => base()
                .query_row("pragma wal_checkpoint(truncate)", [], |row| Ok(format!("busy {}", row.get::<_, i64>(0)?)))
                .unwrap(),
            "close" => format!("{:?}", conn.take().unwrap().close().map_err(|_| ())),
            // without closing it
            "crash" => std::process::exit(0),
            _ => panic!("{order}"),
        };
        println!("\n= {said}");
    }
}

struct Owner {
    child: Child,
    orders: ChildStdin,
    said: Receiver<String>,
}

impl Owner {
    fn of(path: &Path) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["owner", "--exact", "--nocapture"])
            .env(OWNED, path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (tell, said) = channel();
        let out = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || {
            for line in out.lines().map_while(Result::ok) {
                if let Some(said) = line.strip_prefix("= ") {
                    let _ = tell.send(said.to_owned());
                }
            }
        });
        Self { orders: child.stdin.take().unwrap(), child, said }
    }

    fn order(&mut self, order: &str) {
        writeln!(self.orders, "{order}").unwrap();
    }

    fn does(&mut self, order: &str) -> String {
        self.order(order);
        self.said.recv_timeout(Duration::from_secs(60)).unwrap()
    }

    fn crash(&mut self) {
        self.order("crash");
        self.child.wait().unwrap();
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Every file of a folder: its hour, its size and all of its bytes.
fn files(dir: &Path) -> BTreeMap<String, (std::time::SystemTime, u64, Vec<u8>)> {
    let entries = std::fs::read_dir(dir).unwrap().map(Result::unwrap);
    entries
        .map(|entry| {
            let meta = std::fs::metadata(entry.path()).unwrap();
            let bytes = std::fs::read(entry.path()).unwrap();
            (entry.file_name().into_string().unwrap(), (meta.modified().unwrap(), meta.len(), bytes))
        })
        .collect()
}

/// A base with a session, closed.
fn one_session() -> Base {
    let mut base = Base::new();
    base.session("ses_1", None, NOW - 5 * MIN, NOW).user("ses_1", "msg_1", NOW - MIN);
    base.close();
    base
}

const WRITE: &str = "sql insert into message select 'x' || count(*), 'ses_1', 1797978753000, 1, '{\"role\":\"user\"}' from message";

#[test]
fn ac6_reading_leaves_no_trace() {
    let names = |base: &Base| files(base.dir.path()).into_iter().map(|(name, (_, len, _))| (name, len > 0)).collect::<Vec<_>>();
    let file = |end: &str, full: bool| (format!("opencode.db{end}"), full);
    let check = |base: &Base, there: &[(String, bool)], case: &str| {
        assert_eq!(names(base), there, "{case}: the files are not the ones of the case");
        let before = files(base.dir.path());
        let mut reader = OpenCode::at(Some(base.path()));
        for again in 0..3 {
            // far enough to read again each time
            let found = ask(&mut reader, NOW + again * 20_000).unwrap_or_else(|why| panic!("{case}: {why:?}"));
            assert!(again > 0 || found.unwrap().sessions.len() == 1, "{case}");
        }
        assert!(files(base.dir.path()) == before, "{case}: {:?}", names(base));
    };

    let base = one_session();
    check(&base, &[file("", true)], "closed");

    let base = one_session();
    let mut owner = Owner::of(&base.path());
    assert_eq!(owner.does(WRITE), "Ok(())");
    check(&base, &[file("", true), file("-shm", true), file("-wal", true)], "open somewhere else");
    assert_eq!(owner.does("truncate"), "busy 0");
    check(&base, &[file("", true), file("-shm", true), file("-wal", false)], "open, with an empty -wal");
    owner.crash();
    check(&base, &[file("", true), file("-shm", true), file("-wal", false)], "nobody has it, with an empty -wal");

    let base = one_session();
    let mut owner = Owner::of(&base.path());
    assert_eq!(owner.does(WRITE), "Ok(())");
    owner.crash();
    check(&base, &[file("", true), file("-shm", true), file("-wal", true)], "its owner fell");
}

#[test]
fn ac6_what_is_only_in_the_wal_is_read() {
    let base = one_session();
    let mut owner = Owner::of(&base.path());
    assert_eq!(owner.does("sql update session set time_updated = time_updated + 5000, agent = 'plan'"), "Ok(())");
    let last = "sql insert into message values ('msg_2', 'ses_1', 1797978757000, 1797978757000, '{\"role\":\"user\"}')";
    assert_eq!(owner.does(last), "Ok(())");
    let live = read(&base.path(), NOW + 5_000).unwrap().sessions.remove(0);
    assert_eq!((live.last_activity_at, live.status), (NOW + 4_000, SessionStatus::Working));
    owner.crash();
    assert_eq!(read(&base.path(), NOW + 5_000).unwrap().sessions[0].last_activity_at, NOW + 4_000);
}

#[test]
fn ac7_reading_does_not_stop_its_owner() {
    let base = one_session();
    let mut owner = Owner::of(&base.path());
    assert_eq!(owner.does(WRITE), "Ok(())");
    owner.order("write");
    let (mut good, mut busy, mut slow) = (0, 0, 0);
    let start = Instant::now();
    // it does not stop writing until it was read many times
    loop {
        match read(&base.path(), NOW) {
            Ok(found) => good += found.sessions.len(),
            Err(Failure::Busy) => busy += 1,
            // with the computer busy any read can be cut, as in `patient`: it is neither a good one nor a busy one
            Err(Failure::Slow) => slow += 1,
            Err(why) => panic!("{why:?}"),
        }
        // it ends also if every read is cut, or if its owner never answers
        assert!(slow < 20, "too many reads were cut: {good} good, {busy} busy and {slow} slow");
        assert!(start.elapsed() < Duration::from_secs(120), "no end: {good} good, {busy} busy and {slow} slow");
        match owner.said.try_recv() {
            Ok(said) => {
                assert_eq!(said, "0 failed", "{good} good, {busy} busy and {slow} slow");
                if good >= 20 {
                    break;
                }
                assert!(good + busy < 200, "{good} good and {busy} busy");
                owner.order("write");
            }
            Err(TryRecvError::Empty) => {}
            Err(why) => panic!("{why}"),
        }
    }
    println!("{good} good, {busy} busy and {slow} slow");
    assert!(good > 0 && good >= busy, "{good} good and {busy} busy");
    // nothing was left open: it can empty its `-wal`, and take it away when it closes
    assert_eq!(owner.does("truncate"), "busy 0");
    assert_eq!(owner.does("close"), "Ok(())");
    assert_eq!(files(base.dir.path()).into_keys().collect::<Vec<_>>(), ["opencode.db"]);
}

// ---- nothing private ---------------------------------------------------------------

/// What the tasks ask, over what was found.
struct Known<'a>(&'a Found, HashMap<String, Folder>);

impl Readers for Known<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.0.folders.get(id).or_else(|| self.1.get(id)).cloned()
    }

    fn trace(&self, id: &str) -> Trace {
        self.0.traces.get(id).cloned().unwrap_or_default()
    }
}

/// The snapshot and a delta with all of it, with their tasks.
fn published(found: &Found) -> (Snapshot, Delta) {
    let known = Known(found, HashMap::new());
    let mut snapshot = Snapshot { sessions: found.sessions.clone(), ..Snapshot::default() };
    Book::new(Box::new(LocalDisk), None).snapshot(&mut snapshot, &known, &Dismissals::default(), NOW);
    let mut delta = Delta::default();
    for mut view in found.sessions.clone() {
        let agents = std::mem::take(&mut view.agents);
        delta.agents_upserted.extend(agents.into_iter().map(|agent| (view.id.clone(), agent)));
        delta.sessions_upserted.push(view);
    }
    let delta = Book::new(Box::new(LocalDisk), None).apply(delta, &known, &Dismissals::default(), NOW);
    (snapshot, delta.unwrap())
}

#[test]
fn ac9_no_content_leaves_the_reader() {
    let mut base = Base::new();
    let failed = json!({"name": "APIError", "data": {"message": "PRIV_error", "responseBody": "PRIV_body"}});
    base.session("ses_1", None, NOW - 5 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 4 * MIN)
        .message("ses_1", "msg_2", NOW - 3 * MIN, with(answer(NOW - 3 * MIN, "gemma4:31b", "ollama"), "error", failed))
        .message("ses_1", "msg_3", NOW - MIN, open(NOW - MIN))
        .part("msg_3", "prt_1", NOW - MIN, json!({"type": "text", "text": "PRIV_text"}))
        .part("msg_3", "prt_2", NOW - MIN, json!({"type": "reasoning", "text": "PRIV_reasoning"}))
        .tool("msg_3", "prt_3", "bash", NOW - 1_000)
        .session("ses_2", Some("ses_1"), NOW - 2 * MIN, NOW)
        .user("ses_2", "msg_4", NOW - MIN)
        // where a name goes, a text; and where a text goes, an object
        .session("ses_3", None, NOW - 5 * MIN, NOW)
        .user("ses_3", "msg_5", NOW - 4 * MIN)
        .message("ses_3", "msg_6", NOW - MIN, with(with(open(NOW - MIN), "modelID", "PRIV_ a model".into()), "providerID", "PRIV_ a server".into()))
        .tool("msg_6", "prt_4", "PRIV_tool_name", NOW - 1_000)
        .session("ses_4", Some("ses_3"), NOW - 2 * MIN, NOW)
        .message("ses_4", "msg_7", NOW - MIN, with(open(NOW - MIN), "modelID", json!({"id": "PRIV_nested"})));
    base.run("update session set agent = 'PRIV_ an agent' where id = 'ses_4'");
    let live = base.read(NOW);
    base.close();
    let marks = String::from_utf8_lossy(&std::fs::read(base.path()).unwrap()).matches("PRIV_").count();
    assert!(marks > 80, "{marks}: the base has the texts that are looked for");
    for (found, status) in [(live, SessionStatus::Working), (base.read(NOW), SessionStatus::Idle)] {
        let (snapshot, delta) = published(&found);
        assert_eq!((snapshot.sessions.len(), snapshot.sessions[0].status), (2, status));
        let mut sent = format!("{snapshot:?}{delta:?}");
        sent += &serde_json::to_string(&snapshot).unwrap();
        sent += &serde_json::to_string(&delta).unwrap();
        found.traces.values().for_each(|trace| sent += &format!("{:?}{:?}", trace.turns, trace.branch));
        assert!(sent.contains("opencode:ses_1") && sent.contains("gemma4:31b"));
        assert!(!sent.contains("PRIV"), "{sent}");
        // nor the folder: only its name
        assert_eq!(snapshot.sessions[0].project, "demo");
        assert!(!sent.contains("above") && !sent.contains(base.dir.path().file_name().unwrap().to_str().unwrap()), "{sent}");
    }
}

// ---- bases that cannot be read -----------------------------------------------------

/// Reads and says why not. It never waits for its whole term, which is 5 s.
fn why_not(path: &Path) -> Option<Failure> {
    let start = Instant::now();
    let why = read(path, NOW).err();
    assert!(start.elapsed() < Duration::from_secs(3), "{:?}", start.elapsed());
    why
}

#[test]
fn ac10_a_base_that_cannot_be_read_says_why() {
    // locked by its owner, with a `-shm` and without it
    let base = one_session();
    let mut owner = Owner::of(&base.path());
    for order in [WRITE, "sql pragma locking_mode = exclusive", WRITE] {
        assert_eq!(owner.does(order), "Ok(())");
    }
    assert!(base.dir.path().join("opencode.db-shm").exists());
    assert_eq!(why_not(&base.path()), Some(Failure::Busy));
    assert_eq!(owner.does("close"), "Ok(())");
    assert_eq!(why_not(&base.path()), None);
    let mut owner = Owner::of(&base.path());
    for order in ["sql pragma locking_mode = exclusive", WRITE] {
        assert_eq!(owner.does(order), "Ok(())");
    }
    assert!(!base.dir.path().join("opencode.db-shm").exists());
    assert_eq!(why_not(&base.path()), Some(Failure::Busy));

    // absent: it is not made, nor its folder
    let dir = tempfile::tempdir().unwrap();
    for path in ["opencode.db", "opencode/opencode.db"] {
        assert_eq!(why_not(&dir.path().join(path)), Some(Failure::Absent));
    }
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    assert_eq!(ask(&mut OpenCode::at(None), NOW).err(), Some(Failure::Absent));

    // damaged and cut
    let path = dir.path().join("damaged.db");
    std::fs::write(&path, "this is no base".repeat(1_000)).unwrap();
    assert_eq!(why_not(&path), Some(Failure::Damaged));
    let mut long = Base::new();
    long.session("ses_1", None, NOW - 5 * MIN, NOW);
    for n in 0..500 {
        long.message("ses_1", &format!("msg_{n:03}"), NOW - MIN + n, answer(NOW, "gemma4:31b", "ollama"));
    }
    long.close();
    let bytes = std::fs::read(long.path()).unwrap();
    for part in [2, 3, 10] {
        std::fs::write(&path, &bytes[..bytes.len() / part]).unwrap();
        assert_eq!(why_not(&path), Some(Failure::Damaged), "1/{part}");
    }
    // a page in the middle
    let mut spoiled = bytes.clone();
    let half = bytes.len() / 2 / 4096 * 4096;
    spoiled[4096..half].fill(0xa5);
    std::fs::write(&path, &spoiled).unwrap();
    assert_eq!(why_not(&path), Some(Failure::Damaged));

    // empty, of another program, and without a column
    std::fs::write(&path, "").unwrap();
    assert_eq!(why_not(&path), Some(Failure::Unknown));
    for change in ["alter table part rename to parts", "alter table session rename column tokens_input to tokens_in"] {
        let mut other = one_session();
        other.conn = Some(Connection::open(other.path()).unwrap());
        other.run(change);
        assert_eq!(why_not(&other.path()), Some(Failure::Unknown), "{change}");
        other.close();
        assert_eq!(why_not(&other.path()), Some(Failure::Unknown), "{change}");
    }
}

#[test]
fn ac10_a_row_that_cannot_be_read_is_skipped() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 5 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 4 * MIN)
        .raw("ses_1", "msg_2", NOW - 3 * MIN, "{\"role\": \"assistant\", \"modelID\":")
        .message("ses_1", "msg_3", NOW - 2 * MIN, with(answer(NOW - 2 * MIN, "huge", "ollama"), "summary", "x".repeat(5 << 20).into()))
        .raw("ses_1", "msg_4", NOW - 2 * MIN, "[]")
        .message("ses_1", "msg_5", NOW - MIN, answer(NOW - MIN, "gemma4:31b", "ollama"));
    let main = base.view(NOW).agents.remove(0);
    assert_eq!((main.model.as_deref(), main.tokens.input), (Some("gemma4:31b"), 10));
    // what they consumed is not known
    assert!(main.tokens.partial);
    // and the last one does not hide the others
    base.message("ses_1", "msg_6", NOW - 1, with(open(NOW - 1), "summary", "x".repeat(5 << 20).into()));
    assert_eq!(base.view(NOW).agents[0].model.as_deref(), Some("gemma4:31b"));
}

/// A text that would take all the memory is not taken out of the base, and its row does not stop the others.
#[test]
fn a_huge_text_stops_nothing_and_is_not_kept() {
    let base = Base::new();
    for id in ["ses_1", "ses_folder", "ses_agent", "ses_parent"] {
        base.session(id, None, NOW - 5 * MIN, NOW).user(id, &format!("msg_{id}"), NOW - 4 * MIN);
    }
    // over the longest value that SQLite can give here
    let huge = "hex(zeroblob(3000000))";
    base.run(&format!(
        "update session set directory = {huge} where id = 'ses_folder';
         update session set agent = {huge} where id = 'ses_agent';
         update session set parent_id = {huge} where id = 'ses_parent';
         insert into session select {huge}, project_id, null, slug, directory, title, version, share_url, summary_diffs, metadata,
            permission, agent, model, cost, 0, 0, 0, 0, 0, time_created, time_updated, null from session where id = 'ses_1';
         insert into message values ({huge}, 'ses_1', {0}, {0}, '{{\"role\":\"user\"}}')",
        NOW - 1_000,
    ));
    let found = base.read(NOW);
    let mut ids: Vec<_> = found.sessions.iter().map(|view| view.id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["opencode:ses_1", "opencode:ses_agent", "opencode:ses_folder"]);
    assert!(!found.folders.contains_key("opencode:ses_folder") && found.folders.contains_key("opencode:ses_1"));

    // the ones inside `data`, just under the limit of a row
    let base = Base::new();
    let long = "a".repeat(1_000_000);
    base.session("ses_1", None, NOW - 5 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 4 * MIN)
        .session("ses_2", Some("ses_1"), NOW - 3 * MIN, NOW)
        .message("ses_2", "msg_2", NOW - MIN, with(open(NOW - MIN), "agent", long.clone().into()))
        .tool("msg_2", "prt_1", &long, NOW - 1_000)
        .session("ses_3", Some("ses_1"), NOW - 3 * MIN, NOW)
        .message("ses_3", "msg_3", NOW - MIN, with(open(NOW - MIN), "modelID", long.clone().into()));
    base.run("update session set agent = null");
    let mut reader = OpenCode::at(Some(base.path()));
    let raw = ask(&mut reader, NOW).unwrap().unwrap();
    // before the filter of the app
    let said = format!("{:?}", raw.sessions);
    assert!(said.len() < 10_000, "{}", said.len());
    let child = |id: &str| raw.sessions[0].agents.iter().find(|agent| agent.id == id).unwrap();
    assert_eq!((child("ses_2").activity, child("ses_2").tool_name.as_deref()), (Activity::Tool, Some("")));
    assert_eq!((child("ses_3").activity, child("ses_3").model.as_deref()), (Activity::Thinking, None));

    // and one that SQLite would make
    let base = one_session();
    let conn = Connection::open(base.path()).unwrap();
    conn.execute_batch("alter table session add column more text generated always as (hex(zeroblob(400000000)))").unwrap();
    assert_eq!(why_not(&base.path()), Some(Failure::Unknown));
}

/// With nothing that it knows in the messages it is another shape; with something, only what is wrong is skipped.
#[test]
fn messages_that_nobody_knows_are_a_new_shape() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 5 * MIN, NOW).raw("ses_1", "msg_1", NOW - 3 * MIN, "{\"type\": \"user\"}");
    assert_eq!(why_not(&base.path()), Some(Failure::Unknown));
    base.session("ses_2", None, NOW - 5 * MIN, NOW).user("ses_2", "msg_2", NOW - MIN);
    // the first one has messages and none could be read: it does not say that it rests
    assert_eq!(base.view(NOW).id, "opencode:ses_2");
    // the ones that are too big say nothing of the shape, nor of what the session does
    let base = Base::new();
    base.session("ses_1", None, NOW - 5 * MIN, NOW)
        .message("ses_1", "msg_1", NOW - MIN, with(open(NOW - MIN), "summary", "x".repeat(2 << 20).into()));
    assert!(base.read(NOW).sessions.is_empty());
}

#[test]
fn hours_that_are_not_milliseconds_are_a_new_shape() {
    let with_hours = |created: &str, updated: &str| {
        let base = Base::new();
        base.session("ses_1", None, NOW - MIN, NOW).user("ses_1", "msg_1", NOW);
        base.run(&format!("update session set time_created = {created}, time_updated = {updated}"));
        why_not(&base.path())
    };
    assert_eq!(with_hours("1797978693000", "1797978753000"), None);
    assert_eq!(with_hours("1797978693", "1797978753"), Some(Failure::Unknown));
    assert_eq!(with_hours("1797978693000000", "1797978753000000"), Some(Failure::Unknown));
    assert_eq!(with_hours("1797978693", "1797978753000"), Some(Failure::Unknown));
    assert_eq!(with_hours("1797978693000", "'2026-12-22'"), Some(Failure::Unknown));
    assert_eq!(with_hours("'2026-12-22'", "1797978753000"), Some(Failure::Unknown));
    assert_eq!(with_hours("1797978693000", "1797978753000.5"), Some(Failure::Unknown));
    // while one is right, the others are only skipped, and they do not take its place
    let base = Base::new();
    base.run("begin");
    for n in 0..600 {
        base.session(&format!("ses_{n}"), None, NOW - MIN, NOW).user(&format!("ses_{n}"), &format!("msg_{n}"), NOW);
    }
    base.run(
        "update session set time_updated = 'x' || id; update session set time_updated = 1797978753000.5 where id = 'ses_1';
         update session set time_updated = 1797978753 where id = 'ses_2'; update session set time_created = 'x' where id = 'ses_3';
         update session set time_updated = 1797978753000 where id in ('ses_3', 'ses_599'); commit",
    );
    assert_eq!(base.view(NOW).id, "opencode:ses_599");
    // nobody used it yet
    assert!(Base::new().read(NOW).sessions.is_empty());
}

#[test]
fn of_opencode_2_nothing_is_shown_and_the_log_says_it() {
    let base = one_session();
    let conn = Connection::open(base.path()).unwrap();
    conn.execute_batch("create table session_v2 (id text, title text); insert into session_v2 values ('ses_9', 'PRIV_v2')").unwrap();
    // it left the tables of before with sessions that nobody uses now
    assert_eq!(read(&base.path(), NOW).unwrap().sessions.len(), 1);
    assert_eq!(read(&base.path(), NOW + DAY).err(), Some(Failure::Unknown));
    conn.execute_batch("drop table session; drop table message; drop table part").unwrap();
    assert_eq!(why_not(&base.path()), Some(Failure::Unknown));
    // without it, no sessions is not a failure
    assert!(read(&one_session().path(), NOW + DAY).unwrap().sessions.is_empty());
}

// ---- what it says --------------------------------------------------------------------

#[test]
fn ac12_a_session_goes_in_its_task_with_a_leg_for_each_model() {
    let claude = "207bc342-2222-4222-8222-222222222222";
    let tree = tempfile::tempdir().unwrap();
    std::fs::write(tree.path().join(".git"), "gitdir: ../repo/.git/worktrees/relevo\n").unwrap();
    let folder = tree.path().to_str().unwrap();
    let base = Base::new();
    base.session_in("ses_1", None, folder, NOW - 9 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 9 * MIN)
        .message("ses_1", "msg_2", NOW - 8 * MIN, answer(NOW - 8 * MIN, "gemma4:31b", "ollama"))
        .user("ses_1", "msg_3", NOW - 7 * MIN)
        // two answers of the same turn
        .message("ses_1", "msg_4", NOW - 6 * MIN, with(answer(NOW - 6 * MIN, "deepseek/deepseek-v3", "openrouter"), "finish", "tool-calls".into()))
        .message("ses_1", "msg_5", NOW - 5 * MIN, answer(NOW - 5 * MIN, "deepseek/deepseek-v3", "openrouter"));
    let found = base.read(NOW);
    let mine = &found.sessions[0];
    let main = &mine.agents[0];
    assert_eq!((mine.tool.id.as_str(), mine.tool.label.as_str(), mine.title.as_str()), ("opencode", "OpenCode", "OpenCode"));
    assert_eq!(mine.tool.informs, [Informs::Status, Informs::Subagents, Informs::Tokens, Informs::Model, Informs::ModelVia]);
    assert_eq!((main.model.as_deref(), main.model_via.as_deref()), (Some("deepseek/deepseek-v3"), Some("openrouter")));

    let mut other = mine.clone();
    (other.id, other.tool) = (claude.into(), ToolView::new("claude", "Claude", &[Informs::Status]));
    (other.started_at, other.last_activity_at) = (NOW - 20 * MIN, NOW - 15 * MIN);
    let mut turns = Turns::default();
    turns.ask(NOW - 20 * MIN);
    turns.answer(NOW - 15 * MIN, Some("claude-opus-5-5"));
    turns.end();
    let mut both = Found { sessions: vec![other, mine.clone()], ..found.clone() };
    both.traces.insert(claude.into(), Trace { turns: Some(turns), ..Trace::default() });
    let known = Known(&both, HashMap::from([(claude.to_owned(), Folder::new(folder).unwrap())]));
    let mut snapshot = Snapshot { sessions: both.sessions.clone(), ..Snapshot::default() };
    Book::new(Box::new(LocalDisk), None).snapshot(&mut snapshot, &known, &Dismissals::default(), NOW);
    assert_eq!(snapshot.places.len(), 1, "a single task");
    let places: HashSet<_> = snapshot.sessions.iter().map(|view| view.place_id.clone().unwrap()).collect();
    assert_eq!(places, HashSet::from([snapshot.places[0].id.clone()]));
    let legs: Vec<_> =
        snapshot.places[0].legs.iter().map(|leg| (leg.session_id.as_str(), leg.model.as_deref().unwrap(), leg.started_at)).collect();
    assert_eq!(legs, [
        (claude, "claude-opus-5-5", NOW - 20 * MIN),
        ("opencode:ses_1", "gemma4:31b", NOW - 9 * MIN),
        ("opencode:ses_1", "deepseek/deepseek-v3", NOW - 7 * MIN),
    ]);
}

/// An open turn that nobody goes on with is not work: whoever works now in the same folder has the task.
#[test]
fn a_base_that_is_closed_does_not_keep_the_task() {
    let claude = "207bc342-2222-4222-8222-222222222222";
    let tree = tempfile::tempdir().unwrap();
    std::fs::write(tree.path().join(".git"), "gitdir: ../repo/.git/worktrees/relevo\n").unwrap();
    let folder = tree.path().to_str().unwrap();
    let mut base = Base::new();
    base.session_in("ses_1", None, folder, NOW - 5 * MIN, NOW - 3 * MIN)
        .user("ses_1", "msg_1", NOW - 4 * MIN)
        .message("ses_1", "msg_2", NOW - 3 * MIN, open(NOW - 3 * MIN));
    let holder = |found: Found| {
        let mut other = found.sessions[0].clone();
        (other.id, other.tool) = (claude.into(), ToolView::new("claude", "Claude", &[Informs::Status]));
        (other.started_at, other.last_activity_at, other.status) = (NOW - 2 * MIN, NOW, SessionStatus::Working);
        other.agents[0].activity = Activity::Running;
        let mut turns = Turns::default();
        turns.ask(NOW - 2 * MIN);
        turns.answer(NOW - MIN, Some("claude-opus-5-5"));
        let mut both = found;
        both.sessions.push(other);
        both.traces.insert(claude.into(), Trace { turns: Some(turns), ..Trace::default() });
        let known = Known(&both, HashMap::from([(claude.to_owned(), Folder::new(folder).unwrap())]));
        let mut snapshot = Snapshot { sessions: both.sessions.clone(), ..Snapshot::default() };
        Book::new(Box::new(LocalDisk), None).snapshot(&mut snapshot, &known, &Dismissals::default(), NOW);
        assert_eq!(snapshot.places.len(), 1);
        snapshot.places[0].holder_id.clone()
    };
    assert_eq!(holder(base.read(NOW)), "opencode:ses_1", "it is at work and began first");
    base.close();
    assert_eq!(holder(base.read(NOW)), claude);
}

/// The last answer says the model: a name that is not kept is no data, and not the one of before.
#[test]
fn a_model_that_is_not_kept_does_not_leave_the_one_before() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 9 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 9 * MIN)
        .message("ses_1", "msg_2", NOW - 8 * MIN, answer(NOW - 8 * MIN, "gemma4:31b", "ollama"));
    let of = || {
        let main = base.view(NOW).agents.remove(0);
        (main.model, main.model_via)
    };
    let good = (Some("gemma4:31b".to_owned()), Some("ollama".to_owned()));
    assert_eq!(of(), good);
    // one that says no model is not the last that says it
    let mut without = answer(NOW - 7 * MIN, "", "");
    without.as_object_mut().unwrap().remove("modelID");
    base.message("ses_1", "msg_3", NOW - 7 * MIN, without);
    assert_eq!(of(), good);
    base.message("ses_1", "msg_4", NOW - 6 * MIN, answer(NOW - 6 * MIN, "a name with spaces", " no server "));
    assert_eq!(of(), (None, None));
    base.message("ses_1", "msg_5", NOW - 5 * MIN, with(answer(NOW - 5 * MIN, "", "ollama"), "modelID", json!({"id": "x"})));
    assert_eq!(of().0, None);
}

#[test]
fn ac13_its_status_is_the_one_of_its_last_turn() {
    const WORKS: (SessionStatus, bool, Option<WaitReason>) = (SessionStatus::Working, true, None);
    const FINISHED: (SessionStatus, bool, Option<WaitReason>) = (SessionStatus::Waiting, false, Some(WaitReason::Finished));
    const RESTS: (SessionStatus, bool, Option<WaitReason>) = (SessionStatus::Idle, false, None);
    let of = |last: Option<Value>, silent: i64, closed: bool| {
        let mut base = Base::new();
        let at = NOW - silent;
        base.session("ses_1", None, at - MIN, at).user("ses_1", "msg_1", at);
        if let Some(last) = last {
            base.message("ses_1", "msg_2", at, last);
        }
        if closed {
            base.close();
        }
        let view = base.view(NOW);
        (view.status, view.agents[0].activity.is_working(), view.wait.map(|wait| wait.reason))
    };
    let done = || answer(NOW - 2_000, "gemma4:31b", "ollama");
    let error = |name: &str| with(with(done(), "finish", "tool-calls".into()), "error", json!({"name": name, "data": {}}));
    assert_eq!(of(None, 1_000, false), WORKS, "the last message is of the user");
    assert_eq!(of(Some(open(NOW)), 1_000, false), WORKS, "an open answer");
    assert_eq!(of(Some(with(done(), "finish", "tool-calls".into())), 1_000, false), WORKS, "it goes on with a tool");
    assert_eq!(of(Some(with(done(), "finish", "unknown".into())), 1_000, false), WORKS, "it goes on");
    assert_eq!(of(Some(done()), 1_000, false), FINISHED);
    assert_eq!(of(Some(done()), 1_000, true), FINISHED, "also once it is closed");
    assert_eq!(of(Some(error("APIError")), 1_000, false), FINISHED, "cut by an error");
    assert_eq!(of(Some(error("MessageAbortedError")), 1_000, false), FINISHED, "cut by the user");
    // open, and without signs
    assert_eq!(of(None, 10 * MIN - 1, false), WORKS);
    assert_eq!(of(None, 10 * MIN, false), RESTS);
    assert_eq!(of(Some(with(open(NOW), "time", json!({}))), 10 * MIN, false), RESTS);
    // nobody has the base open
    assert_eq!(of(None, 1_000, true), RESTS);
    assert_eq!(of(Some(open(NOW)), 1_000, true), RESTS);
}

/// «En espera» is said of who waits for the person. One that was cut waits for nobody, whatever it was doing.
#[test]
fn one_that_was_cut_sleeps() {
    let build = |silent: i64, tool: bool| {
        let (base, at) = (Base::new(), NOW - silent);
        base.session("ses_1", None, at - 2 * MIN, at)
            .user("ses_1", "msg_1", at)
            .message("ses_1", "msg_2", at, open(at))
            .session("ses_2", Some("ses_1"), at - MIN, at)
            .message("ses_2", "msg_3", at, open(at));
        if tool {
            base.tool("msg_2", "prt_1", "task", at).tool("msg_3", "prt_2", "bash", at);
        }
        base
    };
    let cut = |base: &Base, at: i64, case: &str| {
        let view = base.view(NOW);
        assert_eq!((view.status, view.wait.is_none(), view.agents.len()), (SessionStatus::Idle, true, 2), "{case}");
        for agent in &view.agents {
            let said = (agent.activity, agent.tool_name.as_deref(), agent.activity_since);
            assert_eq!(said, (Activity::Sleeping, None, at), "{case}: {}", agent.id);
        }
    };
    for tool in [false, true] {
        assert!(build(1_000, tool).view(NOW).agents.iter().all(|agent| agent.activity.is_working()), "{tool}");
        // nobody has the base open
        let mut base = build(1_000, tool);
        base.close();
        cut(&base, NOW - 1_000, "closed");
        // it is open, without a sign for long
        cut(&build(10 * MIN, tool), NOW - 10 * MIN, "quiet");
    }
}

/// Like the one of Claude. The wait and the hour of its end do not change, and only the time does it.
#[test]
fn a_main_that_finished_sleeps_after_a_while() {
    let cfg = Config::default();
    let after = i64::from(cfg.sleep_after_seconds) * 1_000;
    assert_eq!(after, 5 * MIN);
    let base = Base::new();
    let end = NOW + 1_000;
    base.session("ses_1", None, NOW - 9 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 9 * MIN)
        .message("ses_1", "msg_2", NOW, answer(NOW, "gemma4:31b", "ollama"))
        .session("ses_2", Some("ses_1"), NOW - 8 * MIN, NOW - 2 * MIN)
        .message("ses_2", "msg_3", NOW - 2 * MIN, answer(NOW - 2 * MIN, "gemma4:31b", "ollama"));
    let said = |found: Found, now: i64| {
        let view = sieve(found, now).sessions.remove(0);
        assert_eq!((view.status, view.agents.len()), (SessionStatus::Waiting, 2));
        let wait = view.wait.unwrap();
        assert_eq!((wait.reason, wait.since), (WaitReason::Finished, end));
        let child = began(&view, NOW - 8 * MIN);
        assert_eq!((child.activity, child.activity_since), (Activity::Done, NOW - 2 * MIN + 1_000), "it stays as finished");
        (view.agents[0].activity, view.agents[0].activity_since)
    };
    let mut reader = OpenCode::at(Some(base.path()));
    let before = end + after - 1;
    assert_eq!(said(ask(&mut reader, before).unwrap().unwrap(), before), (Activity::Waiting, end));
    // without time to read, so it did not look at the base again
    let mut later = |now: i64, cfg: &Config| reader.read(now, Instant::now(), now + AHEAD, cfg).unwrap();
    assert_eq!(said(later(before + 1, &cfg).expect("time alone changes it"), before + 1), (Activity::Sleeping, end));
    assert!(later(before + 2, &cfg).is_none(), "and only once");
    // the term is the one of the settings
    let longer = Config { sleep_after_seconds: cfg.sleep_after_seconds + 60, ..Config::default() };
    assert_eq!(said(later(before + 3, &longer).unwrap(), before + 3), (Activity::Waiting, end));
    // much later, with a new reader and without anybody in the base
    let mut base = base;
    base.close();
    assert_eq!(said(ask(&mut OpenCode::at(Some(base.path())), NOW + 30 * MIN).unwrap().unwrap(), NOW + 30 * MIN), (Activity::Sleeping, end));
}

#[test]
fn what_it_does_is_the_tool_that_runs_and_its_sign_counts() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 60 * MIN, NOW - 40 * MIN)
        .user("ses_1", "msg_1", NOW - 40 * MIN)
        .message("ses_1", "msg_2", NOW - 40 * MIN, open(NOW - 40 * MIN))
        .part("msg_2", "prt_1", NOW - 40 * MIN, json!({"type": "tool", "tool": "read", "state": {"status": "completed", "time": {"start": 1, "end": 2}}}));
    assert_eq!(base.view(NOW).status, SessionStatus::Idle);
    // a long command that writes something now and then
    base.tool("msg_2", "prt_2", "bash", NOW - 39 * MIN);
    base.run("update part set time_updated = 1797978693000 where id = 'prt_2'");
    let main = base.view(NOW).agents.remove(0);
    assert_eq!((main.activity, main.tool_name.as_deref()), (Activity::Running, Some("bash")));
    assert_eq!((main.activity_since, main.last_activity_at), (NOW - 39 * MIN, NOW - MIN));
    for (tool, activity, name) in [
        ("edit", Activity::Writing, Some("edit")),
        ("grep", Activity::Reading, Some("grep")),
        ("webfetch", Activity::Browsing, Some("webfetch")),
        ("task", Activity::Delegating, Some("task")),
        ("todowrite", Activity::Planning, Some("todowrite")),
        ("someone_else_tool", Activity::Tool, None),
    ] {
        base.run(&format!("update part set data = json_set(data, '$.tool', '{tool}') where id = 'prt_2'"));
        let main = base.view(NOW).agents.remove(0);
        assert_eq!((main.activity, main.tool_name.as_deref()), (activity, name), "{tool}");
    }
    base.run("update part set data = json_set(data, '$.state.status', 'completed') where id = 'prt_2'");
    assert_eq!(base.view(NOW).agents[0].activity, Activity::Thinking);
}

/// The subagent that began at this hour. The app gives each one another id than its tool.
fn began(view: &SessionView, at: i64) -> &AgentView {
    view.agents[1..].iter().find(|agent| agent.started_at == at).unwrap()
}

#[test]
fn ac14_a_subagent_hangs_from_who_launched_it() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 9 * MIN, NOW - 9 * MIN)
        .user("ses_1", "msg_1", NOW - 60 * MIN)
        .message("ses_1", "msg_2", NOW - 50 * MIN, open(NOW - 50 * MIN))
        .tool("msg_2", "prt_1", "task", NOW - 50 * MIN)
        .session("ses_2", Some("ses_1"), NOW - 8 * MIN, NOW - 50 * MIN)
        .message("ses_2", "msg_3", NOW - 50 * MIN, open(NOW - 50 * MIN))
        .session("ses_3", Some("ses_2"), NOW - 7 * MIN, NOW)
        .message("ses_3", "msg_4", NOW - 1_000, open(NOW - 1_000))
        .session("ses_4", Some("ses_2"), NOW - 6 * MIN, NOW)
        .message("ses_4", "msg_5", NOW - 2_000, answer(NOW - 2_000, "gemma4:31b", "ollama"));
    let view = base.view(NOW);
    let (child, grandchild, done) = (began(&view, NOW - 8 * MIN), began(&view, NOW - 7 * MIN), began(&view, NOW - 6 * MIN));
    assert_eq!((child.parent_id.as_deref(), child.parent_known, child.spawn_depth), (Some("main"), true, 1));
    assert_eq!((grandchild.parent_id.as_ref(), grandchild.parent_known, grandchild.spawn_depth), (Some(&child.id), true, 2));
    assert_eq!((done.parent_id.as_ref(), done.activity, done.role.key.as_str()), (Some(&child.id), Activity::Done, "explore"));
    // whoever waits for one that works is at work too, however long it has been
    assert_eq!((view.status, view.agents[0].activity), (SessionStatus::Working, Activity::Delegating));
    assert!(child.activity.is_working() && grandchild.activity.is_working());

    // the parents that did nothing lately are found too, and one of another session is not
    base.run("update session set time_updated = 1 where id in ('ses_1', 'ses_2'); update message set time_created = 1 where session_id in ('ses_1', 'ses_2')");
    base.session("ses_5", None, NOW, NOW).user("ses_5", "msg_6", NOW);
    let found = base.read(NOW);
    let sizes: Vec<_> = found.sessions.iter().map(|view| (view.id.as_str(), view.agents.len())).collect();
    assert_eq!(sizes.into_iter().collect::<HashMap<_, _>>(), HashMap::from([("opencode:ses_1", 4), ("opencode:ses_5", 1)]));
}

#[test]
fn ac14_a_parent_that_is_not_there_and_a_loop_are_not_made_up() {
    let base = Base::new();
    // two of the same parent, one with a child of its own
    for (id, parent, n) in [("ses_a", "ses_gone", 1), ("ses_b", "ses_gone", 2), ("ses_c", "ses_b", 3)] {
        base.session(id, Some(parent), NOW - n, NOW).user(id, &format!("msg_{id}"), NOW);
    }
    let view = base.view(NOW);
    assert_eq!((view.id.as_str(), view.agents.len(), view.agents[0].id.as_str()), ("opencode:ses_gone", 4, "main"));
    assert_eq!(view.agents[0].activity, Activity::Sleeping, "nobody knows what it does");
    let of = |n: i64| {
        let agent = began(&view, NOW - n);
        (agent.parent_id.clone().unwrap(), agent.parent_known)
    };
    assert_eq!((of(1), of(2)), (("main".into(), false), ("main".into(), false)));
    assert_eq!(of(3), (began(&view, NOW - 2).id.clone(), true));

    let base = Base::new();
    for (id, parent, n) in [("ses_x", "ses_y", 1), ("ses_y", "ses_z", 2), ("ses_z", "ses_x", 3), ("ses_w", "ses_x", 4), ("ses_s", "ses_s", 5)] {
        base.session(id, Some(parent), NOW - n, NOW).user(id, &format!("msg_{id}"), NOW);
    }
    let start = Instant::now();
    let found = base.read(NOW);
    assert!(start.elapsed() < Duration::from_secs(4));
    let mut ids: Vec<_> = found.sessions.iter().map(|view| (view.id.as_str(), view.agents.len())).collect();
    ids.sort_unstable();
    assert_eq!(ids, [("opencode:ses_s", 2), ("opencode:ses_x", 5)]);
    let looped = found.sessions.iter().find(|view| view.agents.len() == 5).unwrap();
    for n in 1..=3 {
        assert!(!began(looped, NOW - n).parent_known, "{n}");
    }
}

/// The plan asks for it with more than 200, which is what a session can show.
#[test]
fn ac14_of_many_subagents_the_ones_above_who_works_stay() {
    let base = Base::new();
    base.run("begin");
    base.session("ses_1", None, NOW - 60 * MIN, NOW).user("ses_1", "msg_1", NOW - 60 * MIN);
    base.message("ses_1", "msg_2", NOW - 50 * MIN, open(NOW - 50 * MIN));
    // the oldest of all launched the one that works, and finished
    let at = NOW - 55 * MIN;
    base.session("ses_old", Some("ses_1"), at, at).message("ses_old", "msg_3", at, answer(at, "gemma4:31b", "ollama"));
    for n in 0..230 {
        let (id, at) = (format!("ses_n{n}"), NOW - 40 * MIN + n);
        base.session(&id, Some("ses_1"), at, at).message(&id, &format!("msg_n{n}"), at, answer(at, "gemma4:31b", "ollama"));
    }
    base.session("ses_new", Some("ses_old"), NOW - 5 * MIN, NOW).message("ses_new", "msg_4", NOW, open(NOW));
    base.run("commit");
    let view = base.view(NOW);
    assert_eq!((view.agents.len(), view.archived_done), (200, 233 - 200));
    let (works, above) = (began(&view, NOW - 5 * MIN), began(&view, NOW - 55 * MIN));
    assert_eq!((works.activity.is_working(), above.activity), (true, Activity::Done));
    assert_eq!((works.parent_id.as_ref(), works.parent_known, above.parent_known), (Some(&above.id), true, true));
}

#[test]
fn ac15_the_tokens_are_the_ones_of_the_session() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 9 * MIN, NOW).user("ses_1", "msg_0", NOW - 9 * MIN);
    let counts = [(10, 5, 2, 100, 7), (3, 40, 0, 0, 0), (1_000, 1, 1, 5_000, 0)];
    for (n, (input, output, reasoning, cache_read, cache_write)) in counts.into_iter().enumerate() {
        let tokens = json!({"input": input, "output": output, "reasoning": reasoning, "cache": {"read": cache_read, "write": cache_write}});
        let at = NOW - 8 * MIN + n as i64;
        base.message("ses_1", &format!("msg_{}", n + 1), at, with(answer(at, "gemma4:31b", "ollama"), "tokens", tokens));
    }
    let of = || {
        let view = base.view(NOW);
        let tokens = view.agents[0].tokens;
        assert_eq!(view.counted_tenths, tokens.counted_tenths());
        assert_eq!(view.tokens_partial, tokens.partial);
        ([tokens.input, tokens.output, tokens.cache_read, tokens.cache_write, tokens.context], tokens.partial)
    };
    let total = [1_013, 46 + 3, 5_100, 7, 6_000];
    // the columns of an older OpenCode are zero: this is the sum
    assert_eq!(of(), (total, false));
    let columns = "tokens_input = 1013, tokens_output = 46, tokens_reasoning = 3, tokens_cache_read = 5100, tokens_cache_write = 7";
    base.run(&format!("update session set {columns}"));
    assert_eq!(of(), (total, false), "the same with both");
    // what is not among the messages is in the columns, and without them it is known to be short
    base.run("delete from message where id = 'msg_1'; insert into message values ('msg_1', 'ses_1', 1, 1, 'broken')");
    assert_eq!(of(), (total, false));
    base.run("update session set tokens_input = 0, tokens_output = 0, tokens_reasoning = 0, tokens_cache_read = 0, tokens_cache_write = 0");
    assert_eq!(of(), ([1_003, 42, 5_000, 0, 6_000], true));
}

/// OpenCode writes zeros, or nothing, until a step ends: that is no count, and not a whole zero.
#[test]
fn without_a_count_the_tokens_are_not_a_zero() {
    let zeros = json!({"input": 0, "output": 0, "reasoning": 0, "cache": {"read": 0, "write": 0}});
    for tokens in [Some(zeros), None] {
        let begun = |at: i64| {
            let mut data = with(open(at), "tokens", tokens.clone().unwrap_or_default());
            if tokens.is_none() {
                data.as_object_mut().unwrap().remove("tokens");
            }
            data
        };
        let mut base = Base::new();
        base.session("ses_1", None, NOW - 5 * MIN, NOW)
            .user("ses_1", "msg_1", NOW - MIN)
            .message("ses_1", "msg_2", NOW - MIN, begun(NOW - MIN))
            .session("ses_2", Some("ses_1"), NOW - 4 * MIN, NOW)
            .message("ses_2", "msg_3", NOW - MIN, begun(NOW - MIN));
        let of = |base: &Base, works: bool| {
            let view = base.view(NOW);
            assert!(view.agents.len() == 2 && view.agents.iter().all(|agent| agent.activity.is_working() == works));
            view.agents.iter().map(|agent| (agent.counted_tenths, agent.tokens.partial)).collect::<Vec<_>>()
        };
        assert_eq!(of(&base, true), [(0, true), (0, true)], "at work");
        // the count of a step before is one, and it stays as it was
        base.message("ses_1", "msg_0", NOW - 2 * MIN, answer(NOW - 2 * MIN, "gemma4:31b", "ollama"));
        let counted = (10 + 5 + 2 + 7) * 10 + 100;
        assert_eq!(of(&base, true), [(counted, false), (0, true)], "at work, with a count");
        base.close();
        assert_eq!(of(&base, false), [(counted, false), (0, true)], "cut");
    }
}

/// A subagent that finished long ago is not read, so what the session consumed is short, and it says so.
#[test]
fn a_subagent_of_before_makes_the_total_partial() {
    let base = Base::new();
    base.session("ses_1", None, NOW - DAY, NOW).user("ses_1", "msg_1", NOW - 1);
    base.message("ses_1", "msg_3", NOW, open(NOW));
    assert!(!base.view(NOW).tokens_partial);
    base.session("ses_2", Some("ses_1"), NOW - DAY, NOW - DAY).user("ses_2", "msg_2", NOW - DAY);
    let view = base.view(NOW);
    assert_eq!((view.agents.len(), view.tokens_partial, view.agents[0].tokens.partial), (1, true, false));
}

#[test]
fn only_talks_with_something_new_are_shown() {
    let base = Base::new();
    // the terms of Codex: an hour until it is old, and half more
    for (id, last) in [("ses_in", NOW - 89 * MIN), ("ses_out", NOW - 91 * MIN), ("ses_archived", NOW)] {
        base.session(id, None, NOW - DAY, last).user(id, &format!("msg_{id}"), last);
    }
    base.run("update session set time_archived = 1 where id = 'ses_archived'");
    base.session("ses_child", Some("ses_archived"), NOW, NOW).user("ses_child", "msg_child", NOW);
    // nobody said anything in it
    base.session("ses_empty", None, NOW, NOW);
    // its own hour is old, or wrong, and it has a message of now
    base.session("ses_late", None, NOW - DAY, NOW - DAY).user("ses_late", "msg_late", NOW);
    base.session("ses_ahead", None, NOW - MIN, NOW + DAY).user("ses_ahead", "msg_ahead", NOW - MIN);
    let found = base.read(NOW);
    let mut ids: Vec<_> = found.sessions.iter().map(|view| (view.id.as_str(), view.last_activity_at)).collect();
    ids.sort_unstable();
    assert_eq!(ids, [("opencode:ses_ahead", NOW - MIN), ("opencode:ses_in", NOW - 89 * MIN), ("opencode:ses_late", NOW)]);
}

/// The hours of a session and of its messages can be old while its last answer goes on.
#[test]
fn a_long_turn_does_not_leave() {
    let long_ago = NOW - 100 * MIN;
    let base = Base::new();
    for id in ["ses_message", "ses_part", "ses_before"] {
        let last = format!("msg_{id}_2");
        base.session(id, None, long_ago, long_ago).user(id, &format!("msg_{id}_1"), long_ago);
        base.message(id, &last, long_ago + 1, open(long_ago)).tool(&last, &format!("prt_{id}"), "bash", long_ago);
    }
    // the one of the part stays alone, or its subagent would bring it
    base.session("ses_child", Some("ses_message"), long_ago, long_ago).message("ses_child", "msg_child", long_ago, open(long_ago));
    let now = "set time_updated = 1797978693000 where id";
    base.run(&format!("update message {now} in ('msg_ses_message_2', 'msg_child'); update part {now} = 'prt_ses_part'"));
    // a part that is not one of the latest says nothing either: it is not read
    base.session("ses_many", None, long_ago, long_ago).user("ses_many", "msg_many_1", long_ago);
    base.message("ses_many", "msg_many", long_ago + 1, open(long_ago));
    for n in 0..65 {
        base.tool("msg_many", &format!("prt_many_{n:02}"), "bash", long_ago);
    }
    base.run(&format!("update part {now} = 'prt_many_00'"));
    // a message that is not the last one says nothing
    base.run(&format!("update message {now} = 'msg_ses_before_1'"));
    let found = base.read(NOW);
    let mut shown: Vec<_> =
        found.sessions.iter().map(|view| (view.id.as_str(), view.status, view.agents.len(), view.tokens_partial)).collect();
    shown.sort_unstable_by_key(|one| one.0);
    // and the subagent that was read is not one that is missing
    assert_eq!(shown, [
        ("opencode:ses_message", SessionStatus::Working, 2, false),
        ("opencode:ses_part", SessionStatus::Working, 1, false),
    ]);
}

/// Of a long talk only the latest messages are read.
#[test]
fn a_talk_that_is_cut_is_shown_and_says_so() {
    let base = Base::new();
    base.run("begin");
    base.session("ses_1", None, NOW - 9 * MIN, NOW).user("ses_1", "msg_000", NOW - 9 * MIN);
    for n in 1..=300 {
        let at = NOW - 8 * MIN + n;
        let data = if n == 300 { open(at) } else { with(answer(at, "gemma4:31b", "ollama"), "finish", "tool-calls".into()) };
        base.message("ses_1", &format!("msg_{n:03}"), at, data);
    }
    base.run("commit");
    let view = base.view(NOW);
    let main = &view.agents[0];
    assert_eq!((view.status, main.activity, main.model.as_deref()), (SessionStatus::Working, Activity::Thinking, Some("gemma4:31b")));
    assert_eq!((main.tokens.input, main.tokens.partial, view.tokens_partial), (256 * 10, true, true));
}

/// Of a session with far too much only the latest part is read, and only that one is short.
#[test]
fn a_heavy_session_leaves_the_others_alone() {
    let base = Base::new();
    base.run("begin");
    let heavy = with(answer(NOW - 5 * MIN, "gemma4:31b", "ollama"), "summary", "x".repeat(1_000_000).into()).to_string();
    for id in ["ses_1", "ses_2"] {
        base.session(id, None, NOW - 9 * MIN, NOW).user(id, &format!("msg_{id}"), NOW - 9 * MIN);
        for n in 0..10 {
            base.raw(id, &format!("msg_{id}_{n:02}"), NOW - 5 * MIN + n, &heavy);
        }
    }
    base.session("ses_3", None, NOW - 9 * MIN, NOW).user("ses_3", "msg_3", NOW - 9 * MIN);
    base.message("ses_3", "msg_4", NOW - MIN, open(NOW - MIN));
    base.run("commit");
    let found = base.read(NOW);
    let shown: HashMap<_, _> = found
        .sessions
        .iter()
        .map(|view| (view.id.as_str(), (view.status, view.agents[0].tokens.input, view.tokens_partial)))
        .collect();
    // the latest one, and 4 MB more
    assert_eq!(shown, HashMap::from([
        ("opencode:ses_1", (SessionStatus::Waiting, 50, true)),
        ("opencode:ses_2", (SessionStatus::Waiting, 50, true)),
        ("opencode:ses_3", (SessionStatus::Working, 10, false)),
    ]));
}

/// All that a read says, to compare it whole.
fn said(found: &Found) -> String {
    let mut traces: Vec<_> = found.traces.iter().map(|(id, trace)| format!("{id} {:?}", trace.turns)).collect();
    traces.sort_unstable();
    format!("{:?} {traces:?}", found.sessions)
}

/// Reads until it is not cut, as the app does: with the computer busy any read can be. Also says whether one was.
fn patient(reader: &mut OpenCode, now: i64) -> (Option<Found>, bool) {
    for tries in 0..100 {
        match ask(reader, now) {
            Err(Failure::Slow) => {}
            read => return (read.unwrap(), tries > 0),
        }
    }
    panic!("it is always cut");
}

/// The clock can stop a read, and never change what it says: with any term it says all of it or that it could not.
#[test]
fn a_base_that_does_not_change_always_says_the_same() {
    let base = Base::new();
    base.run("begin");
    base.session("ses_1", None, NOW - 60 * MIN, NOW);
    for n in 0..128 {
        let at = NOW - 50 * MIN + n * 1_000;
        let long = with(answer(at + 1, &format!("model-{}", n % 2), "ollama"), "summary", "x".repeat(50_000).into());
        base.user("ses_1", &format!("msg_{n:03}u"), at).message("ses_1", &format!("msg_{n:03}v"), at + 1, long);
    }
    for n in 0..255 {
        let id = format!("ses_n{n:03}");
        base.session(&id, Some("ses_1"), NOW - 40 * MIN + n, NOW - n).message(&id, &format!("msg_n{n}"), NOW - 1_000, open(NOW - 1_000));
        base.tool(&format!("msg_n{n}"), &format!("prt_n{n}"), "bash", NOW - 1_000);
    }
    base.run("commit");
    let mut reader = OpenCode::at(Some(base.path()));
    let first = patient(&mut reader, NOW).0.unwrap();
    let all = said(&first);
    // it is a talk that does not fit whole, with many turns
    let main = first.sessions[0].agents.iter().find(|agent| agent.id == "main").unwrap();
    assert!(main.tokens.partial && (500..1_280).contains(&main.tokens.input), "{}", main.tokens.input);
    assert!(all.matches("Turn {").count() > 50);
    // the same reader, that reads again and has nothing new
    for n in 1..4 {
        // after one that was cut it gives everything, and it is the same
        let (found, was_cut) = patient(&mut reader, NOW + n * 20_000);
        assert!(found.map_or(!was_cut, |found| was_cut && said(&found) == all), "{n}");
    }
    let (mut whole, mut cut) = (0, 0);
    for term in [0, 5, 10, 20, 40, 80, 160, 320, 640, 1_280, 2_560] {
        let mut new = OpenCode::at(Some(base.path()));
        match new.read(NOW, Instant::now() + Duration::from_millis(term), NOW + AHEAD, &Config::default()) {
            Ok(found) => {
                assert!(said(&found.unwrap()) == all, "{term} ms gave something else");
                whole += 1;
            }
            Err(why) => {
                assert_eq!(why, Failure::Slow);
                cut += 1;
            }
        }
    }
    println!("{whole} whole and {cut} cut");
    assert!(cut >= 1);
    assert!(said(&patient(&mut OpenCode::at(Some(base.path())), NOW).0.unwrap()) == all);
    // one that was cut gives nothing, so the app keeps what it had; the next one gives everything
    let late = reader.read(NOW + 80_000, Instant::now(), NOW + 80_000 + AHEAD, &Config::default());
    assert_eq!(late.err(), Some(Failure::Slow));
    assert!(said(&patient(&mut reader, NOW).0.unwrap()) == all);
}

/// Of a step with many parts the latest ones are read, by their id, and as far as they fit.
#[test]
fn of_many_parts_the_latest_ones_count() {
    let base = Base::new();
    let begin = NOW - 30 * MIN;
    base.run("begin");
    base.session("ses_1", None, begin, begin).user("ses_1", "msg_1", begin).message("ses_1", "msg_2", begin, open(begin));
    for n in 0..100 {
        base.tool("msg_2", &format!("prt_{n:03}"), if n < 36 { "read" } else { "edit" }, begin + 100 - n);
    }
    base.run("commit; update part set time_updated = 1797978693000 where id = 'prt_040'");
    // of the 64 latest, the one that began last
    let main = base.view(NOW).agents.remove(0);
    assert_eq!((main.tool_name.as_deref(), main.activity_since, main.last_activity_at), (Some("edit"), begin + 64, NOW - MIN));
    // two that began at once: always the last part, whatever the order they changed in
    for (id, tool) in [("prt_100", "bash"), ("prt_101", "grep")] {
        base.tool("msg_2", id, tool, NOW - 20 * MIN);
    }
    for changed in ["prt_100", "prt_101"] {
        base.run(&format!("update part set time_updated = time_updated + 1000 where id = '{changed}'"));
        assert_eq!(base.view(NOW).agents[0].tool_name.as_deref(), Some("grep"), "{changed}");
    }
    // the ones that do not fit are not looked into, and their hour still counts
    let done = json!({"type": "tool", "tool": "read", "output": "x".repeat(1_000_000), "state": {"status": "completed"}});
    base.run("delete from part where id >= 'prt_041'");
    for n in 0..6 {
        base.part("msg_2", &format!("prt_2{n}"), begin, done.clone());
    }
    let main = base.view(NOW).agents.remove(0);
    assert_eq!((main.activity, main.last_activity_at), (Activity::Thinking, NOW - MIN));
}

/// However many parents they have.
#[test]
fn no_more_than_512_sessions_are_read() {
    let base = Base::new();
    base.run("begin");
    for n in 0..200 {
        // each one has three above it, from before
        for (level, updated) in [(0, NOW - DAY), (1, NOW - DAY), (2, NOW - DAY), (3, NOW)] {
            let (id, parent) = (format!("ses_{level}_{n}"), format!("ses_{}_{n}", level - 1));
            base.session(&id, (level > 0).then_some(parent.as_str()), NOW - DAY, updated).user(&id, &format!("msg_{id}"), updated);
        }
    }
    base.run("commit");
    let found = ask(&mut OpenCode::at(Some(base.path())), NOW).unwrap().unwrap();
    let read: usize = found.sessions.iter().flat_map(|view| &view.agents).filter(|agent| agent.id != "main").count();
    let mains = found.traces.values().filter(|trace| trace.turns.is_some()).count();
    assert_eq!(read + mains, 512);
}

/// The `-wal` that a fallen owner left is gone over whole each time, so without changes it is read less often.
#[test]
fn a_big_wal_that_does_not_change_is_not_read_so_often() {
    let base = one_session();
    let mut owner = Owner::of(&base.path());
    // without time a read fails, so it says whether there was one
    let reads = |after: i64| {
        let mut reader = OpenCode::at(Some(base.path()));
        ask(&mut reader, NOW).unwrap();
        let then = reader.read(NOW + after, Instant::now(), NOW + after + AHEAD, &Config::default());
        then.err() == Some(Failure::Slow)
    };
    // it stays in the `-wal`, or a fallen owner would leave little to go over
    assert_eq!(owner.does("sql pragma wal_autocheckpoint = 0"), "Ok(())");
    assert_eq!(owner.does(WRITE), "Ok(())");
    assert_eq!([14_000, 16_000].map(reads), [false, true]);
    assert_eq!(owner.does("sql insert into todo values ('big', hex(zeroblob(20000000)))"), "Ok(())");
    let mut reader = OpenCode::at(Some(base.path()));
    ask(&mut reader, NOW).unwrap();
    // what changes is read at once
    assert_eq!(owner.does(WRITE), "Ok(())");
    let then = reader.read(NOW + 2_000, Instant::now(), NOW + 2_000 + AHEAD, &Config::default());
    assert_eq!(then.err(), Some(Failure::Slow));
    owner.crash();
    assert_eq!([16_000, 119_000, 121_000].map(reads), [false, false, true]);
    // 40 MB, and what is in it is read
    assert_eq!(read(&base.path(), NOW).unwrap().sessions[0].last_activity_at, NOW);
}

/// Neither is it opened again so soon for the sessions of before that are left.
#[test]
fn a_big_wal_is_not_read_so_often_for_the_sessions_of_before() {
    let mut base = Base::new();
    base.session("ses_1", None, NOW - MIN, NOW).user("ses_1", "msg_1", NOW - 1_000);
    base.session("ses_old", None, NOW - 2 * DAY, NOW - DAY).user("ses_old", "msg_o1", NOW - 2 * DAY).user("ses_old", "msg_o2", NOW - DAY);
    // it is over what SQLite takes, so this session fails each time
    base.run("update message set time_updated = printf('%.*c', 5000000, 'x') where id = 'msg_o1'");
    base.close();
    let mut owner = Owner::of(&base.path());
    assert_eq!(owner.does("sql pragma wal_autocheckpoint = 0"), "Ok(())");
    let known = |after: &[i64]| {
        let mut reader = OpenCode::at(Some(base.path()));
        let mut past = false;
        after.iter().for_each(|after| past = ask(&mut reader, NOW + after).unwrap().map_or(past, |found| found.past.is_some()));
        past
    };
    // the third time nobody waits for it
    assert_eq!([&[0, 2_000, 4_000][..], &[0, 2_000, 4_000, 6_000]].map(known), [false, true]);
    assert_eq!(owner.does("sql insert into todo values ('big', hex(zeroblob(20000000)))"), "Ok(())");
    assert_eq!([&[0, 2_000, 4_000, 6_000, 121_000][..], &[0, 2_000, 122_000, 242_000]].map(known), [false, true]);
}

#[test]
fn a_wrong_hour_hides_neither_the_right_ones_nor_the_status() {
    let base = Base::new();
    base.session("ses_1", None, NOW - 9 * MIN, NOW)
        .user("ses_1", "msg_1", NOW - 9 * MIN)
        .user("ses_1", "msg_9", NOW + DAY)
        .message("ses_1", "msg_2", NOW - MIN, answer(NOW - MIN, "gemma4:31b", "ollama"));
    let view = base.view(NOW);
    assert_eq!((view.status, view.last_activity_at), (SessionStatus::Waiting, NOW - MIN + 1_000));
}

#[test]
fn it_gives_only_what_is_new_and_everything_after_a_failure() {
    let base = Base::new();
    base.session("ses_1", None, NOW - MIN, NOW).user("ses_1", "msg_1", NOW - 1_000);
    let mut reader = OpenCode::at(Some(base.path()));
    let mut found = |now: i64| ask(&mut reader, now).map(|found| found.map(|found| sieve(found, now).sessions[0].status));
    assert_eq!(found(NOW), Ok(Some(SessionStatus::Working)));
    assert_eq!(found(NOW + 2_000), Ok(None));
    assert_eq!(found(NOW + 30_000), Ok(None));
    base.message("ses_1", "msg_2", NOW + 30_000, answer(NOW + 30_000, "gemma4:31b", "ollama"));
    assert_eq!(found(NOW + 32_000), Ok(Some(SessionStatus::Waiting)));
    // the same content, after one that failed
    base.run("alter table part rename to parts");
    assert_eq!(found(NOW + 34_000), Err(Failure::Unknown));
    base.run("alter table parts rename to part");
    assert_eq!(found(NOW + 36_000), Ok(Some(SessionStatus::Waiting)));
    // and time alone changes it
    base.user("ses_1", "msg_3", NOW + 40_000);
    assert_eq!(found(NOW + 41_000), Ok(Some(SessionStatus::Working)));
    assert_eq!(found(NOW + 40_000 + 10 * MIN), Ok(Some(SessionStatus::Idle)));
}

/// The app gives a term to the whole read, and nobody stops it from outside.
#[test]
fn it_is_back_by_its_term() {
    let base = Base::new();
    base.session("ses_1", None, NOW - MIN, NOW).user("ses_1", "msg_1", NOW);
    let late = OpenCode::at(Some(base.path())).read(NOW, Instant::now(), NOW + AHEAD, &Config::default());
    assert_eq!(late.err(), Some(Failure::Slow));
}
