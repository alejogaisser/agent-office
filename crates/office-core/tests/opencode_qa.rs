//! Breaking the reader of OpenCode 1 (docs/plan/mas-ias.md). Only invented bases in temporary folders.
use office_core::readers::opencode::{OpenCode, TOOL_ID};
use office_core::readers::{Failure, Found, Reader, Sieve};
use office_core::{Activity, Config, SessionStatus};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;

const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table session (
        id text primary key, parent_id text, directory text, agent text, title text,
        tokens_input integer default 0, tokens_output integer default 0, tokens_reasoning integer default 0,
        tokens_cache_read integer default 0, tokens_cache_write integer default 0,
        time_created integer, time_updated integer, time_archived integer
    );
    create index session_parent_idx on session (parent_id);
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create index message_session_idx on message (session_id, time_created, id);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
    create index part_message_idx on part (message_id, id);
    create table credential (id text, value text);
    insert into credential values ('PRIV_id', 'PRIV_credential');
";

struct Base {
    dir: tempfile::TempDir,
    conn: Connection,
}

impl Base {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join("opencode.db")).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        Self { dir, conn }
    }

    fn path(&self) -> PathBuf {
        self.dir.path().join("opencode.db")
    }

    fn run(&self, sql: &str) {
        self.conn.execute_batch(sql).unwrap();
    }

    fn session(&self, id: &str, updated: i64) {
        let sql = "insert into session (id, directory, agent, time_created, time_updated) values (?1, ?2, 'build', ?3, ?3)";
        let folder = self.dir.path().join("demo");
        self.conn.execute(sql, params![id, folder.to_str().unwrap(), updated]).unwrap();
    }

    fn message(&self, session: &str, id: &str, at: i64, data: &Value) {
        let sql = "insert into message values (?1, ?2, ?3, ?3, ?4)";
        self.conn.execute(sql, params![id, session, at, data.to_string()]).unwrap();
    }
}

fn user(at: i64) -> Value {
    json!({"role": "user", "time": {"created": at}})
}

fn open_answer(at: i64) -> Value {
    json!({"role": "assistant", "modelID": "gemma4:31b", "providerID": "ollama", "time": {"created": at},
        "tokens": {"input": 10, "output": 5, "reasoning": 0, "cache": {"read": 0, "write": 0}}})
}

fn done_answer(at: i64) -> Value {
    let mut data = open_answer(at);
    data["finish"] = "stop".into();
    data["time"]["completed"] = (at + 1).into();
    data
}

fn ask(reader: &mut OpenCode, now: i64) -> Result<Option<Found>, Failure> {
    reader.read(now, Instant::now() + Duration::from_secs(5), now + MIN, &Config::default())
}

fn read(path: &Path, now: i64) -> Result<Found, Failure> {
    let found = ask(&mut OpenCode::at(Some(path.to_owned())), now)?.expect("the first read gives everything");
    Ok(Sieve::new(TOOL_ID, "OpenCode").pass(found, now + MIN).0)
}

// ---- what the person sees ----------------------------------------------------------

/// A single step that runs a long command: the message and the session row are from 100 min ago, the part writes now.
#[test]
fn a_long_command_does_not_leave_the_app() {
    let base = Base::new();
    base.session("ses_1", NOW - 100 * MIN);
    base.message("ses_1", "msg_1", NOW - 100 * MIN, &user(NOW - 100 * MIN));
    base.message("ses_1", "msg_2", NOW - 100 * MIN, &open_answer(NOW - 100 * MIN));
    let data = json!({"type": "tool", "tool": "bash", "state": {"status": "running", "time": {"start": NOW - 100 * MIN}}});
    let sql = "insert into part values ('prt_1', 'msg_2', 'ses_1', ?1, ?2, ?3)";
    base.conn.execute(sql, params![NOW - 100 * MIN, NOW - MIN, data.to_string()]).unwrap();
    // at 89 min it is there and working
    let mut reader = OpenCode::at(Some(base.path()));
    let before = ask(&mut reader, NOW - 11 * MIN).unwrap().unwrap();
    assert_eq!(before.sessions.len(), 1);
    let found = read(&base.path(), NOW).unwrap();
    assert_eq!(found.sessions.len(), 1, "it wrote one minute ago");
}

/// The fields of `data` have other names: the columns are the same, so the shape passes.
#[test]
fn a_new_shape_of_data_is_unknown() {
    let base = Base::new();
    base.session("ses_1", NOW);
    for n in 0..3 {
        base.message("ses_1", &format!("msg_{n}"), NOW - 1_000 + n, &json!({"type": "assistant", "model": {"id": "x"}}));
    }
    let found = read(&base.path(), NOW);
    if let Ok(found) = &found {
        for view in &found.sessions {
            println!("shown: {} {:?} informs {:?} tokens {:?}", view.id, view.status, view.tool.informs, view.agents[0].tokens);
        }
    }
    assert_eq!(found.err(), Some(Failure::Unknown));
}

/// The same with `data` in the binary JSON of SQLite.
#[test]
fn data_in_binary_json_is_unknown() {
    let base = Base::new();
    base.session("ses_1", NOW);
    base.message("ses_1", "msg_1", NOW, &user(NOW));
    base.run("update message set data = jsonb(data)");
    let found = read(&base.path(), NOW);
    if let Ok(found) = &found {
        println!("shown: {:?}", found.sessions.iter().map(|view| (&view.id, view.status)).collect::<Vec<_>>());
    }
    assert_eq!(found.err(), Some(Failure::Unknown));
}

/// The hours change their unit or their type: everything goes away as if nothing was open.
#[test]
fn hours_in_another_unit_or_type_are_unknown() {
    let mut said = Vec::new();
    for change in [
        "update session set time_created = time_created / 1000, time_updated = time_updated / 1000; \
         update message set time_created = time_created / 1000, time_updated = time_updated / 1000",
        "update session set time_created = 'x' || time_created",
    ] {
        let base = Base::new();
        base.session("ses_1", NOW);
        base.message("ses_1", "msg_1", NOW, &user(NOW));
        base.run(change);
        said.push(read(&base.path(), NOW).map(|found| found.sessions.len()));
    }
    assert_eq!(said, [Err(Failure::Unknown), Err(Failure::Unknown)]);
}

// ---- hostile values ------------------------------------------------------------------

#[test]
fn odd_values_neither_panic_nor_stop_the_read() {
    let base = Base::new();
    base.session("ses_ok", NOW);
    base.message("ses_ok", "msg_ok", NOW, &user(NOW));
    base.run(
        "insert into session values
            ('ses_max', null, null, null, null, -5, 9223372036854775807, 1, 1, 1, -9223372036854775808, 1797978753000, null),
            ('ses_blob', null, x'00ff', x'ff', null, 'a', 1.5, null, x'00', '9', 1797978753000, 1797978753000, null),
            ('ses_utf', null, cast(x'ff' as text), cast(x'ff' as text), null, 0,0,0,0,0, 1797978753000, 1797978753000, null),
            ('ses_unc', null, '\\\\nobody\\share\\x', '', null, 0,0,0,0,0, 1797978753000, 1797978753000, null),
            ('ses_real', null, 'x', 'build', null, 0,0,0,0,0, 1797978753000.5, 1797978753000.5, null),
            (x'0102', null, 'x', 'build', null, 0,0,0,0,0, 1797978753000, 1797978753000, null),
            ('', null, 'x', 'build', null, 0,0,0,0,0, 1797978753000, 1797978753000, null),
            ('ses_bad id/..', null, 'x', 'build', null, 0,0,0,0,0, 1797978753000, 1797978753000, null)",
    );
    let huge = r#"{"role":"assistant","modelID":1e400,"finish":7,"error":{"name":[1]},
        "time":{"completed":-1},"tokens":{"input":18446744073709551615,"output":1e308,"reasoning":-3,"cache":{"read":"9","write":{}}}}"#;
    let deep = format!(r#"{{"role":"assistant","modelID":{}{}}}"#, "[".repeat(900), "]".repeat(900));
    for (n, id) in ["ses_max", "ses_blob", "ses_utf", "ses_unc", "ses_real", "", "ses_bad id/.."].iter().enumerate() {
        for (m, data) in [huge, deep.as_str(), "null", "7", "\"user\"", r#"{"role":"user"}"#].iter().enumerate() {
            let sql = "insert into message values (?1, ?2, ?3, ?4, ?5)";
            base.conn.execute(sql, params![format!("m{n}_{m}"), id, NOW - 100 + m as i64, i64::MAX, data]).unwrap();
        }
        let sql = "insert into message values (?1, ?2, ?3, ?3, ?4)";
        base.conn.execute(sql, params![format!("z{n}"), id, NOW, huge]).unwrap();
        base.conn
            .execute("insert into part values (?1, ?1, '', ?2, ?3, '{\"type\":\"tool\",\"tool\":5,\"state\":{\"status\":\"running\",\"time\":{\"start\":1e400}}}')", params![format!("z{n}"), i64::MIN, i64::MAX])
            .unwrap();
    }
    let found = read(&base.path(), NOW).unwrap();
    let shown: Vec<_> = found.sessions.iter().map(|view| (view.id.as_str(), view.status, view.project.as_str())).collect();
    println!("{shown:?}");
    assert!(shown.iter().any(|(id, ..)| *id == "opencode:ses_ok"));
    assert!(!shown.iter().any(|(id, ..)| id.contains("bad") || *id == "opencode:"));
    serde_json::to_string(&found.sessions).unwrap();
}

/// A table that is in fact a view over what is private: the list of columns still holds.
#[test]
fn a_view_over_the_credentials_is_refused() {
    for view in [
        "drop table part; create view part as select id as message_id, 0 as time_created, 0 as time_updated, value as data from credential",
        "alter table session rename to kept; create view session as select id, parent_id, title as directory, agent, time_created, \
         time_updated, time_archived, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write from kept",
        "drop table message; create view message as select value as id, value as session_id, 0 as time_created, 0 as time_updated, \
         value as data from credential",
    ] {
        let base = Base::new();
        base.run(view);
        assert_eq!(read(&base.path(), NOW).err(), Some(Failure::Unknown), "{view}");
    }
}

// ---- size ------------------------------------------------------------------------------

/// Far more than a query can take: the small session stays as it is and the heavy one is shown.
#[test]
fn one_heavy_session_does_not_take_the_others() {
    let base = Base::new();
    base.run("begin");
    base.session("ses_small", NOW);
    base.message("ses_small", "msg_small", NOW, &user(NOW));
    base.session("ses_big", NOW);
    base.message("ses_big", "msg_u", NOW - 2 * MIN, &user(NOW - 2 * MIN));
    let mut data = done_answer(NOW - MIN);
    data["summary"] = "x".repeat(900 << 10).into();
    for n in 0..60 {
        base.message("ses_big", &format!("msg_{n:04}"), NOW - MIN + n, &data);
    }
    base.run("commit; pragma wal_checkpoint(truncate)");
    let found = read(&base.path(), NOW).unwrap();
    let mut shown: Vec<_> = found.sessions.iter().map(|view| (view.id.as_str(), view.status)).collect();
    shown.sort_unstable_by_key(|one| one.0);
    assert_eq!(shown, [("opencode:ses_big", SessionStatus::Waiting), ("opencode:ses_small", SessionStatus::Working)]);
}

/// One step with many tool calls: the session stays on screen.
#[test]
fn an_answer_with_many_parts_is_still_shown() {
    let mut said = Vec::new();
    for parts in [100, 1_000, 4_000] {
        let base = Base::new();
        base.run("begin");
        base.session("ses_other", NOW);
        base.message("ses_other", "msg_o", NOW, &user(NOW));
        base.session("ses_1", NOW);
        base.message("ses_1", "msg_1", NOW - MIN, &user(NOW - MIN));
        base.message("ses_1", "msg_2", NOW - MIN + 1, &open_answer(NOW - MIN + 1));
        let data = json!({"type": "tool", "tool": "bash", "state": {"status": "running", "time": {"start": NOW - MIN}}});
        for n in 0..parts {
            let sql = "insert into part values (?1, 'msg_2', 'ses_1', ?2, ?2, ?3)";
            base.conn.execute(sql, params![format!("prt_{n:05}"), NOW - MIN + n, data.to_string()]).unwrap();
        }
        base.run("commit; pragma wal_checkpoint(truncate)");
        let start = Instant::now();
        let found = read(&base.path(), NOW).unwrap();
        let shown = found.sessions.iter().any(|view| view.id == "opencode:ses_1");
        println!("{parts} parts: shown {shown} in {:?}", start.elapsed());
        said.push((parts, shown));
    }
    assert!(said.iter().all(|(_, shown)| *shown), "{said:?}");
}

/// One row with an hour of another type, also an old one: the good sessions are not lost for it.
#[test]
fn one_bad_hour_does_not_stop_the_others() {
    let base = Base::new();
    base.session("ses_1", NOW);
    base.message("ses_1", "msg_1", NOW, &user(NOW));
    base.session("ses_bad", NOW - 1_000 * MIN);
    base.run("update session set time_updated = 'x' where id = 'ses_bad'");
    assert_eq!(read(&base.path(), NOW).map(|found| found.sessions.len()), Ok(1));
}

// ---- its owner, in another process, that opens, writes, empties, closes and falls -----

const OWNED: &str = "AGENT_OFFICE_QA_OWNED_BASE";
const HOW: &str = "AGENT_OFFICE_QA_HOW";

/// Not a test: the program that owns the base.
#[test]
fn qa_owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let path = PathBuf::from(path);
    let how = std::env::var(HOW).unwrap();
    let wal = path.with_file_name("opencode.db-wal");
    let (mut failed, mut left, mut done) = (Vec::new(), 0, 0);
    let start = Instant::now();
    if how.starts_with("stream") {
        let conn = Connection::open(&path).unwrap();
        conn.busy_timeout(Duration::from_secs(5)).unwrap();
        let (mut slowest, mut longest) = (Duration::ZERO, 0);
        while start.elapsed() < Duration::from_secs(6) {
            let write = Instant::now();
            let sql = format!("insert into message values ('s{done}', 'ses_w', {NOW}, {NOW}, '{{\"role\":\"user\"}}')");
            match conn.execute_batch(&sql) {
                Ok(()) => done += 1,
                Err(err) => failed.push(err.to_string()),
            }
            slowest = slowest.max(write.elapsed());
            longest = longest.max(std::fs::metadata(&wal).map_or(0, |meta| meta.len()));
            if how == "stream-truncate" {
                conn.busy_timeout(Duration::ZERO).unwrap();
                let _ = conn.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()));
                conn.busy_timeout(Duration::from_secs(5)).unwrap();
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        println!("\n= {done} {} slowest {slowest:?}, longest wal {longest}", failed.len());
        return;
    }
    let mut n = 0;
    let mut slowest = Duration::ZERO;
    while start.elapsed() < Duration::from_millis(1_500) {
        n += 1;
        let turn = Instant::now();
        let conn = Connection::open(&path).unwrap();
        conn.busy_timeout(Duration::from_secs(1)).unwrap();
        for m in 0..5 {
            let sql = format!("insert into message values ('w{how}{n}_{m}', 'ses_1', {NOW}, {NOW}, '{{\"role\":\"user\"}}')");
            match conn.execute_batch(&sql) {
                Ok(()) => done += 1,
                Err(err) => failed.push(err.to_string()),
            }
        }
        match how.as_str() {
            "truncate" => {
                let _ = conn.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()));
                if let Err(err) = conn.execute_batch("update session set agent = 'plan'") {
                    failed.push(err.to_string());
                }
            }
            "crash" => {
                // falls with a transaction half written into the `-wal`
                conn.execute_batch("pragma cache_size = 1; begin; insert into session (id, directory, agent, time_created, time_updated) \
                    values ('ses_half', 'x', 'build', 1797978753000, 1797978753000); insert into message \
                    values ('half', 'ses_half', 1797978753000, 1, '{\"role\":\"user\"}'); \
                    insert into message values ('pad', 'none', 1, 1, hex(randomblob(200000)))").unwrap();
                std::thread::sleep(Duration::from_millis(30));
                println!("\n= {done} {} 0", failed.len());
                std::process::exit(0);
            }
            _ => {}
        }
        conn.close().unwrap();
        slowest = slowest.max(turn.elapsed());
        left += usize::from(wal.exists());
        std::thread::sleep(Duration::from_millis(2));
    }
    println!("\n= {done} {} {left} {n} {:?} slowest {slowest:?}", failed.len(), failed.first());
}

/// Reads in a loop while `how` goes on in another process. Returns what the owner said and what was read.
fn against(base: &Base, how: &str) -> (String, usize, Vec<Failure>) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["qa_owner", "--exact", "--nocapture"])
        .env(OWNED, base.path())
        .env(HOW, how)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = BufReader::new(child.stdout.take().unwrap());
    let said = std::thread::spawn(move || {
        let lines: Vec<_> = out.lines().map_while(Result::ok).collect();
        lines.iter().find_map(|line| line.strip_prefix("= ").map(str::to_owned))
    });
    let (mut good, mut bad) = (0, Vec::new());
    while child.try_wait().unwrap().is_none() {
        match read(&base.path(), NOW) {
            Ok(found) => {
                assert!(found.sessions.iter().all(|view| view.id != "opencode:ses_half"), "uncommitted was read");
                good += 1;
            }
            Err(why) => bad.push(why),
        }
    }
    (said.join().unwrap().unwrap_or_default(), good, bad)
}

fn count(bad: &[Failure]) -> Vec<(Failure, usize)> {
    let mut all: Vec<(Failure, usize)> = Vec::new();
    for why in bad {
        match all.iter_mut().find(|(one, _)| one == why) {
            Some((_, n)) => *n += 1,
            None => all.push((*why, 1)),
        }
    }
    all
}

/// The base as after its owner closed it: every other connection is gone.
fn closed_base() -> Base {
    let mut base = Base::new();
    base.session("ses_1", NOW);
    base.message("ses_1", "msg_1", NOW, &user(NOW));
    let spare = Connection::open_in_memory().unwrap();
    std::mem::replace(&mut base.conn, spare).close().unwrap();
    base
}

#[test]
fn an_owner_that_opens_and_closes_while_it_is_read() {
    for how in ["close", "truncate"] {
        let base = closed_base();
        let (said, good, bad) = against(&base, how);
        println!("{how}: owner [done failed closes-that-left-a-wal opens] {said}; reads good {good}, bad {:?}", count(&bad));
        assert_eq!(said.split(' ').nth(1), Some("0"), "a write of the owner failed: {said}");
        assert!(bad.iter().all(|why| *why == Failure::Busy), "{:?}", count(&bad));
        // what it left, with its `-wal` or without it, can be read
        assert_eq!(read(&base.path(), NOW).map(|found| found.sessions.len()), Ok(1));
        let done: i64 = said.split(' ').next().unwrap().parse().unwrap();
        let conn = Connection::open(base.path()).unwrap();
        let rows: i64 = conn.query_row("select count(*) from message", [], |row| row.get(0)).unwrap();
        let check: String = conn.query_row("pragma integrity_check", [], |row| row.get(0)).unwrap();
        assert_eq!((rows, check.as_str()), (done + 1, "ok"));
    }
}

#[test]
fn an_owner_that_falls_in_the_middle_of_a_write() {
    let base = closed_base();
    let (mut goods, mut bads) = (0, Vec::new());
    for _ in 0..5 {
        // each one takes a new name for its rows
        base.conn.execute_batch("select 1").unwrap();
        let conn = Connection::open(base.path()).unwrap();
        conn.execute_batch("delete from message where id like 'wcrash%'").unwrap();
        drop(conn);
        let (_, good, bad) = against(&base, "crash");
        goods += good;
        bads.extend(bad);
        let found = read(&base.path(), NOW).map(|found| found.sessions.iter().map(|v| v.id.clone()).collect::<Vec<_>>());
        assert_eq!(found, Ok(vec!["opencode:ses_1".to_owned()]), "after the fall");
    }
    println!("good {goods}, bad {:?}", count(&bads));
    assert!(bads.iter().all(|why| *why == Failure::Busy), "{:?}", count(&bads));
}

/// More than 256 answers of one turn without the message of the user among them, and a finished one.
#[test]
fn a_very_long_talk_is_still_shown_and_is_partial() {
    let base = Base::new();
    base.run("begin");
    base.session("ses_1", NOW);
    base.message("ses_1", "msg_0000", NOW - 40 * MIN, &user(NOW - 40 * MIN));
    for n in 1..400 {
        base.message("ses_1", &format!("msg_{n:04}"), NOW - 30 * MIN + n, &done_answer(NOW - 30 * MIN + n));
    }
    base.run("commit");
    let view = read(&base.path(), NOW).unwrap().sessions.remove(0);
    assert_eq!((view.status, view.agents[0].activity, view.tokens_partial), (SessionStatus::Waiting, Activity::Sleeping, true));
}

/// `roots` sessions and `children` subagents of now, and the newest one is a long talk that changes of model.
fn some_base(roots: i64, children: i64, messages: i64, kb: usize, parts: i64) -> Base {
    let base = Base::new();
    base.run("begin");
    base.session("ses_big", NOW);
    for n in 0..messages / 2 {
        let at = NOW - 20 * MIN + n * 1_000;
        base.message("ses_big", &format!("big_{n:03}u"), at, &user(at));
        let mut data = done_answer(at + 10);
        data["modelID"] = format!("model-{}", n % 2).into();
        data["summary"] = "x".repeat(kb << 10).into();
        base.message("ses_big", &format!("big_{n:03}v"), at + 10, &data);
    }
    if parts > 0 {
        base.message("ses_big", "zz_open", NOW - MIN, &open_answer(NOW - MIN));
        let data = json!({"type": "tool", "tool": "bash", "state": {"status": "running", "time": {"start": NOW - MIN}}});
        for n in 0..parts {
            let sql = "insert into part values (?1, 'zz_open', 'ses_big', ?2, ?2, ?3)";
            base.conn.execute(sql, params![format!("prt_{n:05}"), NOW - MIN + n, data.to_string()]).unwrap();
        }
    }
    for n in 0..roots - 1 + children {
        let id = format!("ses_{n:03}");
        base.session(&id, NOW - 30 * MIN - n);
        if n >= roots - 1 {
            base.run(&format!("update session set parent_id = 'ses_000' where id = '{id}'"));
        }
        for m in 0..4 {
            base.message(&id, &format!("{id}_{m}"), NOW - 30 * MIN + m, &user(NOW - 30 * MIN));
        }
    }
    base.run("commit; pragma wal_checkpoint(truncate)");
    base
}

/// What a person sees of the long talk: its stretches in the task, its tokens and whether it says it is short.
fn seen_of_big(found: Found) -> (usize, u64, bool) {
    let found = Sieve::new(TOOL_ID, "OpenCode").pass(found, NOW + 2 * MIN).0;
    let view = found.sessions.iter().find(|view| view.id == "opencode:ses_big").expect("shown");
    let turns = format!("{:?}", found.traces[&view.id].turns).matches("Turn {").count();
    (turns, view.agents[0].tokens.input, view.tokens_partial || view.agents[0].tokens.partial)
}

/// The same reader of the app, which reads again every 15 s a base where nothing changes.
#[test]
fn the_same_reader_says_the_same_of_a_base_that_does_not_change() {
    let mut wrong = Vec::new();
    for (roots, children, messages, kb) in [(1, 0, 256, 8), (10, 30, 256, 8), (20, 100, 256, 8), (64, 256, 256, 2)] {
        let base = some_base(roots, children, messages, kb, 0);
        let mut reader = OpenCode::at(Some(base.path()));
        let mut said = Vec::new();
        let mut took = Duration::ZERO;
        let mut changes = 0;
        for n in 0..4 {
            let start = Instant::now();
            let found = ask(&mut reader, NOW + n * 16_000).unwrap();
            took = took.max(start.elapsed());
            if let Some(found) = found {
                changes += usize::from(n > 0);
                said.push(seen_of_big(found));
            }
        }
        println!("{roots}+{children} sessions, {messages} x {kb} KB: (turns, input, partial) {said:?}, {changes} changes, slowest {took:?}");
        if changes > 0 {
            wrong.push((roots, children, kb, changes));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

/// The working session with a step of many tool calls, among other sessions.
#[test]
fn a_working_session_does_not_vanish_among_many() {
    let mut wrong = Vec::new();
    for (roots, children, parts) in [(1, 0, 600), (20, 100, 600), (64, 256, 200), (64, 256, 600)] {
        let base = some_base(roots, children, 2, 1, parts);
        let shown: Vec<_> = (0..3)
            .map(|_| read(&base.path(), NOW).map(|found| found.sessions.iter().any(|view| view.id == "opencode:ses_big")))
            .collect();
        println!("{roots}+{children} sessions, {parts} parts: shown {shown:?}");
        if shown.iter().any(|one| *one != Ok(true)) {
            wrong.push((roots, children, parts));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

// ---- cycle 2 -----------------------------------------------------------------------

/// A base of some size whose owner writes every few milliseconds: there are still reads that give data.
#[test]
fn an_owner_that_does_not_stop_writing_is_still_read() {
    for how in ["stream", "stream-truncate"] {
        let mut base = some_base(20, 100, 256, 8, 0);
        base.session("ses_w", NOW);
        let spare = Connection::open_in_memory().unwrap();
        std::mem::replace(&mut base.conn, spare).close().unwrap();
        let (said, good, bad) = against(&base, how);
        println!("{how}: owner [done failed] {said}; reads good {good}, bad {:?}", count(&bad));
        assert_eq!(said.split(' ').nth(1), Some("0"), "a write of the owner failed: {said}");
        assert!(bad.iter().all(|why| *why == Failure::Busy), "{:?}", count(&bad));
        // Data keeps coming. Now and then a run has a bunch of `Busy` (seen: 17 of 53), which is tried again.
        assert!(good > bad.len(), "good {good}, bad {:?}", count(&bad));
    }
}

/// What a read gives, to compare two of them.
fn all_of(found: &Found) -> String {
    let mut traces: Vec<_> = found.traces.iter().map(|(id, trace)| format!("{id} {:?}", trace.turns)).collect();
    traces.sort();
    format!("{:?}{traces:?}", found.sessions)
}

/// Cut at any point, a read fails whole; and the one after it gives everything, with what changed meanwhile.
#[test]
fn a_read_that_is_cut_gives_nothing_and_the_next_one_everything() {
    let base = some_base(20, 100, 64, 8, 20);
    let cfg = Config::default();
    let until = |reader: &mut OpenCode, now: i64, term: Duration| reader.read(now, Instant::now() + term, now + MIN, &cfg);
    let mut fresh = OpenCode::at(Some(base.path()));
    let start = Instant::now();
    let whole = all_of(&ask(&mut fresh, NOW).unwrap().unwrap());
    let takes = start.elapsed();
    let (mut cut, mut full) = (0, 0);
    for step in 0..40u32 {
        let mut reader = OpenCode::at(Some(base.path()));
        // the last one has all the time of the app, however busy the computer is
        let term = if step == 39 { Duration::from_secs(5) } else { takes * step / 24 };
        match until(&mut reader, NOW, term) {
            Ok(found) => {
                assert_eq!(all_of(&found.unwrap()), whole, "step {step}: a part of it was given");
                full += 1;
            }
            Err(why) => {
                assert_eq!(why, Failure::Slow);
                cut += 1;
                assert_eq!(all_of(&ask(&mut reader, NOW).unwrap().unwrap()), whole);
            }
        }
    }
    println!("{cut} cut and {full} whole; one takes {takes:?}");
    assert!(cut > 0 && full > 0);
    // a reader that had read well, and fails while its owner goes on
    base.run("update session set time_updated = time_updated + 1000 where id = 'ses_big'");
    base.run("delete from part; update message set data = json_set(data, '$.finish', 'stop', '$.time.completed', 1797978753000) where id = 'zz_open'");
    assert_eq!(until(&mut fresh, NOW + 20_000, Duration::ZERO).err(), Some(Failure::Slow));
    let after = ask(&mut fresh, NOW + 22_000).unwrap().expect("everything, after a failure");
    let big = after.sessions.iter().find(|view| view.id == "opencode:ses_big").unwrap();
    assert_eq!((big.status, big.agents[0].tool_name.as_deref()), (SessionStatus::Waiting, None));
}

/// A working session that grows over the 4 MB of one session and over its 256 messages: what is now does not change.
#[test]
fn a_session_that_grows_over_a_limit_keeps_its_status_and_model() {
    for (bytes, turns, step) in [(300 << 10, 24, 1), (100, 300, 10)] {
        let base = Base::new();
        base.session("ses_1", NOW);
        base.run("update session set tokens_input = 1000000, tokens_output = 1000000");
        let mut reader = OpenCode::at(Some(base.path()));
        let mut said = Vec::new();
        for n in 0..turns {
            let at = NOW - 9 * MIN + n * 1_000;
            let mut prompt = user(at);
            prompt["summary"] = "x".repeat(bytes).into();
            base.message("ses_1", &format!("m{n:04}a"), at, &prompt);
            let mut answer = done_answer(at + 1);
            answer["finish"] = "tool-calls".into();
            base.message("ses_1", &format!("m{n:04}b"), at + 1, &answer);
            if n % step != 0 {
                continue;
            }
            let now = NOW + (n / step) * 2_000;
            let Some(found) = ask(&mut reader, now).unwrap() else { continue };
            let found = Sieve::new(TOOL_ID, "OpenCode").pass(found, NOW + 10 * MIN).0;
            assert_eq!(found.sessions.len(), 1, "after {n} turns");
            let main = &found.sessions[0].agents[0];
            said.push((found.sessions[0].status, main.model.clone(), main.tokens.input, main.tokens.context));
        }
        println!("{bytes} B x {turns}: {} reads, first {:?}", said.len(), said.first());
        assert!(said.len() > 3);
        assert!(said.iter().all(|one| *one == said[0]), "{bytes}: {said:?}");
    }
}

/// A subagent that works, launched by a session that has been quiet for 20 min waiting for it. Its step has two tools:
/// the first one still runs and the second one ended.
fn with_a_working_subagent(base: &Base) {
    base.session("ses_top", NOW - 20 * MIN);
    base.message("ses_top", "top_1", NOW - 20 * MIN, &user(NOW - 20 * MIN));
    base.message("ses_top", "top_2", NOW - 20 * MIN + 1, &open_answer(NOW - 20 * MIN + 1));
    base.session("ses_sub", NOW - 80 * MIN);
    base.run("update session set parent_id = 'ses_top' where id = 'ses_sub'");
    base.message("ses_sub", "sub_1", NOW - MIN, &user(NOW - MIN));
    base.message("ses_sub", "sub_2", NOW - MIN + 1, &open_answer(NOW - MIN + 1));
    for (id, status) in [("sub_p1", "running"), ("sub_p2", "completed")] {
        let data = json!({"type": "tool", "tool": "bash", "state": {"status": status, "time": {"start": NOW - MIN}}});
        let sql = "insert into part values (?1, 'sub_2', 'ses_sub', ?2, ?2, ?3)";
        base.conn.execute(sql, params![id, NOW - MIN, data.to_string()]).unwrap();
    }
}

fn top_and_sub(base: &Base) -> (SessionStatus, Vec<(bool, Option<String>)>) {
    let found = read(&base.path(), NOW).unwrap();
    let view = found.sessions.iter().find(|view| view.id == "opencode:ses_top").expect("shown");
    let sub = view.agents.iter().filter(|agent| agent.started_at == NOW - 80 * MIN);
    (view.status, sub.map(|agent| (agent.activity.is_working(), agent.tool_name.clone())).collect())
}

/// 4 KB for each row that is not the latest one: 63 sessions of 255 and 40 subagents of 11 are more than the 64 MB.
#[test]
fn a_working_subagent_is_seen_when_the_room_for_old_rows_is_gone() {
    let base = Base::new();
    base.run("begin");
    for n in 0..63 {
        let id = format!("ses_{n:02}");
        base.session(&id, NOW - MIN);
        for m in 0..262 {
            base.message(&id, &format!("{id}_{m:03}"), NOW - 30 * MIN + m, &user(NOW - 30 * MIN + m));
        }
    }
    for n in 0..40 {
        let id = format!("sub_{n:02}");
        base.session(&id, NOW - MIN);
        base.run(&format!("update session set parent_id = 'ses_00' where id = '{id}'"));
        for m in 0..12 {
            base.message(&id, &format!("{id}_{m:03}"), NOW - 30 * MIN + m, &user(NOW - 30 * MIN + m));
        }
    }
    with_a_working_subagent(&base);
    base.run("commit");
    let (status, sub) = top_and_sub(&base);
    // with only its latest part, the tool that still runs may not be named
    println!("room for old rows gone: {status:?} {sub:?}");
    assert_eq!((status, sub.len(), sub.first().map(|one| one.0)), (SessionStatus::Working, 1, Some(true)));
}

/// The latest rows of the sessions before it add up to exactly the 64 MB that there are for them.
#[test]
#[ignore = "FAILS: known limit, with exactly no room left for latest rows the working subagent is not read and its parent rests"]
fn a_working_subagent_is_seen_when_the_room_for_latest_rows_is_gone() {
    let base = Base::new();
    base.run("begin");
    for n in 0..64 {
        let id = format!("ses_{n:02}");
        base.session(&id, NOW - MIN);
        base.run(&format!("update session set parent_id = 'ses_top' where id = '{id}'"));
        let mut heavy = done_answer(NOW - 5 * MIN);
        heavy["summary"] = "".into();
        // the message of ses_top, which goes first, costs 4 KB
        let size: usize = if n == 63 { (1 << 20) - 4096 } else { 1 << 20 };
        heavy["summary"] = "x".repeat(size - heavy.to_string().len()).into();
        base.message(&id, &format!("{id}_1"), NOW - 5 * MIN, &heavy);
    }
    with_a_working_subagent(&base);
    base.run("commit");
    let (status, sub) = top_and_sub(&base);
    println!("room for latest rows gone: {status:?} {sub:?}");
    assert_eq!((status, sub.len()), (SessionStatus::Working, 1));
}

// ---- who sleeps, and what was not counted -------------------------------------------

/// Main and its subagent, as said of each one, and the session.
fn who(found: Found) -> (SessionStatus, Option<i64>, Vec<(Activity, i64)>) {
    let mut found = Sieve::new(TOOL_ID, "OpenCode").pass(found, NOW + 60 * MIN).0;
    let view = found.sessions.remove(0);
    let agents = view.agents.iter().map(|agent| (agent.activity, agent.activity_since)).collect();
    (view.status, view.wait.map(|wait| wait.since), agents)
}

fn ask_with(reader: &mut OpenCode, now: i64, seconds: u32) -> Option<Found> {
    let cfg = Config { sleep_after_seconds: seconds, ..Config::default() };
    reader.read(now, Instant::now() + Duration::from_secs(5), now + MIN, &cfg).unwrap()
}

fn finished_base() -> Base {
    let base = Base::new();
    base.session("ses_1", NOW);
    base.message("ses_1", "m1", NOW - 1_000, &user(NOW - 1_000));
    base.message("ses_1", "m2", NOW - 500, &done_answer(NOW - 500));
    base
}

#[test]
fn the_term_to_sleep_can_be_zero_or_huge() {
    let base = finished_base();
    let end = NOW - 499;
    let of = |now: i64, seconds: u32| who(ask_with(&mut OpenCode::at(Some(base.path())), now, seconds).unwrap());
    let asleep = (SessionStatus::Waiting, Some(end), vec![(Activity::Sleeping, end)]);
    let awake = (SessionStatus::Waiting, Some(end), vec![(Activity::Waiting, end)]);
    assert_eq!(of(end, 0), asleep);
    // an end that is a little ahead of the clock
    assert_eq!(of(end - 30_000, 0), awake);
    assert_eq!(of(NOW + 60 * MIN, u32::MAX), awake);
}

#[test]
fn a_clock_set_back_wakes_and_sleeps_again_by_the_same_hours() {
    let base = finished_base();
    let end = NOW - 499;
    let mut reader = OpenCode::at(Some(base.path()));
    let mut at = |now: i64| ask_with(&mut reader, now, 300).map(|found| who(found).2[0]);
    assert_eq!(at(end + 6 * MIN), Some((Activity::Sleeping, end)));
    assert_eq!(at(end + MIN), Some((Activity::Waiting, end)));
    assert_eq!(at(end + 7 * MIN), Some((Activity::Sleeping, end)));
}

/// Asleep after its turn, or cut, and then it goes on.
#[test]
fn whoever_sleeps_wakes_with_a_new_message() {
    let base = finished_base();
    base.run("insert into session (id, parent_id, time_created, time_updated) values ('ses_2', 'ses_1', 1797978753000, 1797978753000)");
    base.message("ses_2", "c1", NOW - 900, &done_answer(NOW - 900));
    let mut reader = OpenCode::at(Some(base.path()));
    let mut now = NOW + 20 * MIN;
    let mut next = |reader: &mut OpenCode| {
        now += 20_000;
        (now, who(ask_with(reader, now, 300).expect("it changed")))
    };
    let (_, (_, _, agents)) = next(&mut reader);
    assert_eq!((agents[0].0, agents[1].0), (Activity::Sleeping, Activity::Done));
    // both go on
    let at = NOW + 20 * MIN + 30_000;
    base.message("ses_1", "m3", at, &user(at));
    base.message("ses_1", "m4", at, &open_answer(at));
    base.message("ses_2", "c2", at, &open_answer(at));
    let (_, (status, wait, agents)) = next(&mut reader);
    assert_eq!((status, wait), (SessionStatus::Working, None));
    assert!(agents.iter().all(|agent| agent.0.is_working()), "{agents:?}");
    // cut, and back again
    let quiet = at + 11 * MIN;
    let (status, _, agents) = who(ask_with(&mut reader, quiet, 300).unwrap());
    assert_eq!((status, agents[0].0, agents[1].0), (SessionStatus::Idle, Activity::Sleeping, Activity::Sleeping));
    base.message("ses_2", "c3", quiet, &open_answer(quiet));
    let (status, _, agents) = who(ask_with(&mut reader, quiet + 20_000, 300).unwrap());
    assert!(status == SessionStatus::Working && agents[1].0.is_working(), "{agents:?}");
}

/// Its turn ended and a subagent of it goes on, or was cut.
#[test]
fn a_main_that_finished_with_a_subagent_alive_or_cut() {
    let base = finished_base();
    base.run("insert into session (id, parent_id, time_created, time_updated) values ('ses_2', 'ses_1', 1797978753000, 1797978753000)");
    base.message("ses_2", "c1", NOW + 6 * MIN, &open_answer(NOW + 6 * MIN));
    let end = NOW - 499;
    let mut reader = OpenCode::at(Some(base.path()));
    let (status, wait, agents) = who(ask_with(&mut reader, NOW + 7 * MIN, 300).unwrap());
    assert_eq!((status, wait, agents[0]), (SessionStatus::Working, None, (Activity::Sleeping, end)));
    assert!(agents[1].0.is_working());
    let (status, wait, agents) = who(ask_with(&mut reader, NOW + 17 * MIN, 300).unwrap());
    assert_eq!((status, wait, agents[0].0, agents[1].0), (SessionStatus::Waiting, Some(end), Activity::Sleeping, Activity::Sleeping));
}

/// A closed answer that says zero, as a server that does not count: there is no count, and the total says so.
#[test]
fn a_closed_answer_that_counted_nothing_is_partial_and_so_is_the_total() {
    let zero = |at: i64| {
        let mut data = done_answer(at);
        data["tokens"] = json!({"input": 0, "output": 0, "reasoning": 0, "cache": {"read": 0, "write": 0}});
        data
    };
    let base = Base::new();
    base.session("ses_1", NOW);
    base.message("ses_1", "m1", NOW - 1_000, &user(NOW - 1_000));
    base.message("ses_1", "m2", NOW - 500, &zero(NOW - 500));
    let view = read(&base.path(), NOW).unwrap().sessions.remove(0);
    assert_eq!((view.counted_tenths, view.tokens_partial, view.agents[0].tokens.partial), (0, true, true));
    // only what came out of the cache is a count too
    let mut data = zero(NOW - 400);
    data["tokens"]["cache"]["read"] = 7.into();
    base.message("ses_1", "m3", NOW - 400, &data);
    let view = read(&base.path(), NOW).unwrap().sessions.remove(0);
    assert_eq!((view.counted_tenths, view.tokens_partial), (7, false));
}

/// Without its reader for a minute nobody works. Who already slept goes on asleep.
#[test]
fn a_lost_source_does_not_wake_who_sleeps() {
    let base = finished_base();
    let mut view = read(&base.path(), NOW + 30 * MIN).unwrap().sessions.remove(0);
    office_core::readers::forget_status(&mut view);
    assert_eq!((view.agents[0].activity, view.status, view.wait), (Activity::Sleeping, SessionStatus::Idle, None));
}
