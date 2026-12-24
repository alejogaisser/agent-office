//! QA of the reader of Antigravity: odd files, odd bases and odd orders of events. Only invented data in temporary folders.
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace};
use office_core::readers::antigravity::{Antigravity, TOOL_ID};
use office_core::readers::{Failure, Found, Reader, Sieve};
use office_core::{Config, Dismissals, SessionView, Snapshot};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const NOW: i64 = 1_797_978_753_000; // 2026-12-22T22:32:33Z
const MIN: i64 = 60_000;
const DAY: i64 = 24 * 60 * MIN;
/// What a read has here. The app gives 5 s, and nothing of what is seen here goes by them: a computer that is busy may
/// need more.
const TERM: Duration = Duration::from_secs(60);
const MODEL: &str = "gemini-3-pro";

const COLUMNS: &str = "conversation_id text, title text, preview text, workspace_uris text, last_modified_time datetime,
    parent_conversation_id text, nesting_depth integer, status text default 'CASCADE_RUN_STATUS_IDLE', killed integer default 0,
    last_user_input_time datetime";

fn written(at: i64) -> String {
    let (days, ms) = (at.div_euclid(DAY) + 719_468, at.rem_euclid(DAY));
    let (era, day) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let (day, month) = (day - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    let year = year + era * 400 + i64::from(month <= 2);
    let (h, m, s) = (ms / 3_600_000, ms / MIN % 60, ms / 1_000 % 60);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{:03}Z", ms % 1_000)
}

fn id(n: u32) -> String {
    format!("{n:08x}-1111-4111-8111-111111111111")
}

fn shown(n: u32) -> String {
    format!("{TOOL_ID}:{}", id(n))
}

fn user(at: i64) -> String {
    json!({"type": "USER_INPUT", "created_at": written(at), "content": "PRIV_c"}).to_string()
}

fn answer_value(at: i64) -> Value {
    json!({"type": "PLANNER_RESPONSE", "created_at": written(at), "model": MODEL,
        "input_tokens": 10, "output_tokens": 5, "cache_read_tokens": 100})
}

fn answer(at: i64) -> String {
    answer_value(at).to_string()
}

fn text(lines: &[String]) -> Vec<u8> {
    lines.iter().map(|line| format!("{line}\n")).collect::<String>().into_bytes()
}

/// To make invented data: it does not wait for the disk, which in some computers takes most of the time of a test. The
/// owners that write while somebody reads open their bases as any other program.
fn making(path: impl AsRef<Path>) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch("pragma synchronous = off").unwrap();
    conn
}

struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    fn empty() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("antigravity")).unwrap();
        Self { dir }
    }

    fn new() -> Self {
        let home = Self::empty();
        home.conn().execute_batch(&format!("pragma journal_mode = wal; create table conversation_summaries ({COLUMNS})")).unwrap();
        home
    }

    fn root(&self) -> PathBuf {
        self.dir.path().join("antigravity")
    }

    fn base(&self) -> PathBuf {
        self.root().join("conversation_summaries.db")
    }

    fn conn(&self) -> Connection {
        making(self.base())
    }

    fn row(&self, id: &str, modified: &str) {
        let sql = "insert into conversation_summaries (conversation_id, last_modified_time, workspace_uris) values (?1, ?2, '[]')";
        self.conn().execute(sql, params![id, modified]).unwrap();
    }

    fn path(&self, id: &str) -> PathBuf {
        self.root().join("brain").join(id).join(".system_generated").join("logs").join("transcript.jsonl")
    }

    fn put(&self, id: &str, bytes: &[u8]) {
        let path = self.path(id);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    fn talk(&self, n: u32, lines: &[String]) {
        self.row(&id(n), &written(NOW));
        self.put(&id(n), &text(lines));
    }

    fn reader(&self) -> Antigravity {
        Antigravity::at(Some(self.root()))
    }

    fn read(&self, now: i64) -> Result<Found, Failure> {
        let found = ask(&mut self.reader(), now)?.expect("first read");
        Ok(Sieve::new(TOOL_ID, "Antigravity").pass(found, now + MIN).0)
    }
}

fn ask(reader: &mut Antigravity, now: i64) -> Result<Option<Found>, Failure> {
    reader.read(now, Instant::now() + TERM, now + MIN, &Config::default())
}

fn said(found: &Found) -> String {
    let mut traces: Vec<_> = found.traces.iter().map(|(id, trace)| format!("{id} {:?}", trace.turns)).collect();
    traces.sort_unstable();
    format!("{:?} {traces:?} {}", found.sessions, found.unread)
}

/// Keeps what a reader that follows the files last said.
struct Follower {
    reader: Antigravity,
    last: String,
}

impl Follower {
    fn new(home: &Home) -> Self {
        Self { reader: home.reader(), last: String::new() }
    }

    fn check(&mut self, home: &Home, now: i64, case: &str) {
        if let Some(found) = ask(&mut self.reader, now).unwrap() {
            self.last = said(&found);
        }
        let fresh = said(&ask(&mut home.reader(), now).unwrap().unwrap());
        assert_eq!(self.last, fresh, "{case}");
    }
}

/// Does all of these, some at the same time.
fn at_once<T: Sync, R: Send>(all: &[T], each: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let work = || {
        let mine = std::iter::from_fn(|| all.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        mine.map(&each).collect::<Vec<R>>()
    };
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..6).map(|_| scope.spawn(work)).collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap()).collect()
    })
}

fn of<'a>(found: &'a Found, n: u32) -> &'a SessionView {
    found.sessions.iter().find(|view| view.id == shown(n)).unwrap()
}

struct Known<'a>(&'a Found);

impl Readers for Known<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.0.folders.get(id).cloned()
    }
    fn trace(&self, id: &str) -> Trace {
        self.0.traces.get(id).cloned().unwrap_or_default()
    }
}

fn snapshot(found: &Found) -> Snapshot {
    let mut snapshot = Snapshot { sessions: found.sessions.clone(), ..Snapshot::default() };
    Book::new(Box::new(LocalDisk), None).snapshot(&mut snapshot, &Known(found), &Dismissals::default(), NOW);
    snapshot
}

// ---- a file that changes between reads ----------------------------------------------

#[test]
fn a_follower_says_the_same_after_every_change_of_the_file() {
    let home = Home::new();
    home.talk(1, &[user(NOW - 5 * MIN), answer(NOW - 4 * MIN), answer(NOW - 3 * MIN)]);
    home.talk(2, &[user(NOW - 5 * MIN)]);
    let mut follows = Follower::new(&home);
    follows.check(&home, NOW, "start");
    home.put(&id(1), &text(&[user(NOW - 5 * MIN)]));
    follows.check(&home, NOW, "shrunk");
    home.put(&id(1), b"");
    follows.check(&home, NOW, "emptied");
    home.put(&id(1), &text(&[user(NOW - 2 * MIN), answer(NOW - MIN)]));
    follows.check(&home, NOW, "written again");
    let other = home.dir.path().join("other");
    std::fs::write(&other, text(&[user(NOW - MIN), answer(NOW), answer(NOW), answer(NOW)])).unwrap();
    std::fs::rename(&other, home.path(&id(1))).unwrap();
    follows.check(&home, NOW, "replaced");
    std::fs::remove_file(home.path(&id(1))).unwrap();
    follows.check(&home, NOW, "removed");
    std::fs::create_dir(home.path(&id(1))).unwrap();
    follows.check(&home, NOW, "a folder");
    std::fs::remove_dir(home.path(&id(1))).unwrap();
    home.put(&id(1), &text(&[user(NOW)]));
    follows.check(&home, NOW, "back");
}

#[cfg(windows)]
#[test]
fn a_transcript_that_is_held_for_a_moment() {
    use std::os::windows::fs::OpenOptionsExt;
    let home = Home::new();
    home.talk(1, &[user(NOW - MIN), answer(NOW)]);
    home.talk(2, &[user(NOW - MIN), answer(NOW)]);
    let mut reader = home.reader();
    let first = said(&ask(&mut reader, NOW).unwrap().unwrap());
    // it grows, and is held without sharing while it is read
    std::fs::OpenOptions::new().append(true).open(home.path(&id(1))).unwrap().write_all(&text(&[answer(NOW)])).unwrap();
    let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(home.path(&id(1))).unwrap();
    let during = ask(&mut reader, NOW).unwrap();
    if let Some(found) = &during {
        for view in &found.sessions {
            println!("held: {} {:?} {:?}", view.id, view.agents[0].model, view.agents[0].tokens);
        }
        println!("held: unread={}", found.unread);
    }
    drop(held);
    let after = ask(&mut reader, NOW).unwrap().expect("it recovers");
    assert_eq!(said(&after), said(&ask(&mut home.reader(), NOW).unwrap().unwrap()));
    assert_ne!(said(&after), first);
}

// ---- odd lines --------------------------------------------------------------------------

#[test]
fn crlf_bom_repeated_keys_and_other_types() {
    let home = Home::new();
    let crlf = format!("{}\r\n{}\r\n", user(NOW - MIN), answer(NOW));
    home.row(&id(1), &written(NOW));
    home.put(&id(1), crlf.as_bytes());
    home.row(&id(2), &written(NOW));
    home.put(&id(2), format!("\u{feff}{}\n{}\n", user(NOW - MIN), answer(NOW)).as_bytes());
    let twice = answer(NOW).replace("\"input_tokens\":10", "\"input_tokens\":10,\"input_tokens\":999");
    home.talk(3, &[user(NOW - MIN), answer(NOW), twice]);
    let deep = format!("{}{}", "[".repeat(200_000), "]".repeat(200_000));
    let deep_model = answer(NOW).replace(&format!("\"{MODEL}\""), &deep);
    let deep_content = user(NOW - MIN).replace("\"PRIV_c\"", &deep);
    home.talk(4, &[deep_content, answer(NOW), deep_model]);
    let types = ["1", "null", "[]", "{}"].map(|odd| format!("{{\"type\":{odd},\"created_at\":\"{}\"}}", written(NOW)));
    home.talk(5, &[vec![user(NOW - MIN), answer(NOW), "null".into(), "7".into(), "{".into(), "\0\0\0".into()], types.to_vec()].concat());
    let found = home.read(NOW).unwrap();
    for (n, partial) in [(1, false), (2, true), (3, true), (4, true), (5, true)] {
        let main = &of(&found, n).agents[0];
        assert_eq!((main.tokens.input, main.tokens.partial, main.model.as_deref()), (10, partial, Some(MODEL)), "{n}");
    }
}

#[test]
fn odd_counters_do_not_break_anything() {
    let home = Home::new();
    let with = |raw: &str| answer(NOW).replace("\"input_tokens\":10", &format!("\"input_tokens\":{raw}"));
    for (n, raw) in (1..).zip(["-1", "1.5", "10.0", "1e3", "18446744073709551616", "1e999", "true"]) {
        home.talk(n, &[user(NOW - MIN), with(raw), answer(NOW)]);
    }
    let max = u64::MAX.to_string();
    home.talk(20, &[user(NOW - MIN), with(&max), with(&max), answer(NOW)]);
    let found = home.read(NOW).unwrap();
    for n in 1..=7 {
        let tokens = of(&found, n).agents[0].tokens;
        println!("counter {n}: input={} partial={}", tokens.input, tokens.partial);
        assert!(tokens.partial && tokens.input <= 20, "{n}");
    }
    let huge = of(&found, 20);
    assert_eq!((huge.agents[0].tokens.input, huge.counted_tenths), (u64::MAX, u64::MAX));
    println!("huge: partial={}", huge.tokens_partial);
    serde_json::to_string(&snapshot(&found)).unwrap();
}

#[test]
fn hours_ahead_disordered_and_very_old() {
    let home = Home::new();
    home.talk(1, &[answer(NOW), user(NOW - MIN), answer(NOW - 9 * MIN), user(NOW - 2 * MIN), answer(NOW + DAY), user(NOW - 30 * DAY)]);
    home.talk(2, &[user(NOW + DAY), answer(NOW + 2 * DAY)]);
    home.row(&id(3), &written(NOW + DAY));
    home.put(&id(3), &text(&[user(NOW + DAY)]));
    let found = home.read(NOW).unwrap();
    assert!(found.sessions.iter().all(|view| view.started_at <= view.last_activity_at && view.last_activity_at <= NOW + MIN));
    assert_eq!(found.sessions.len(), 2, "one with all of its hours ahead is not shown");
    assert_eq!((of(&found, 2).started_at, of(&found, 2).last_activity_at), (NOW, NOW));
    for place in snapshot(&found).places {
        for leg in place.legs {
            assert!(leg.ended_at.is_some_and(|end| end >= leg.started_at), "{leg:?}");
        }
    }
}

#[test]
fn the_clock_goes_back_and_comes_again() {
    let home = Home::new();
    home.talk(1, &[user(NOW - MIN), answer(NOW)]);
    let mut follows = Follower::new(&home);
    for (now, case) in [(NOW, "now"), (NOW - DAY, "a day back"), (NOW - 30_000, "half a minute back"), (NOW, "again"), (NOW + DAY, "old"), (NOW, "back")] {
        follows.check(&home, now, case);
    }
    assert_eq!(home.read(NOW).unwrap().sessions.len(), 1);
}

/// The plan: transcripts and none with a known line is `Unknown`. That is a single talk whose file has a BOM and one line,
/// and not one that is new, before its first message of the user.
#[test]
fn a_single_talk_without_a_known_line_yet() {
    let other = format!("{{\"type\":\"CONVERSATION_HISTORY\",\"created_at\":\"{}\"}}", written(NOW));
    let cases = [("half a line", user(NOW)[..30].as_bytes().to_vec()), ("only another type", text(&[other])),
        ("bom and one line", format!("\u{feff}{}\n", user(NOW)).into_bytes())];
    for (case, bytes) in cases {
        let home = Home::new();
        home.row(&id(1), &written(NOW));
        home.put(&id(1), &bytes);
        let expected = if case == "bom and one line" { Err(Failure::Unknown) } else { Ok(0) };
        assert_eq!(home.read(NOW).map(|found| found.sessions.len()), expected, "{case}");
    }
}

// ---- the list -------------------------------------------------------------------------

#[test]
fn many_talks() {
    let home = Home::new();
    let conn = home.conn();
    conn.execute_batch("begin").unwrap();
    for n in 0..700 {
        let sql = "insert into conversation_summaries (conversation_id, last_modified_time, workspace_uris) values (?1, ?2, '[]')";
        conn.execute(sql, params![id(n), written(NOW - i64::from(n) * 1_000)]).unwrap();
    }
    conn.execute_batch("commit").unwrap();
    for n in [0, 63, 64, 600] {
        home.put(&id(n), &text(&[user(NOW - 700_000)]));
    }
    let found = home.read(NOW).unwrap();
    let mut ids: Vec<_> = found.sessions.iter().map(|view| view.id.clone()).collect();
    ids.sort();
    assert_eq!((ids, found.unread), (vec![shown(0), shown(63)], 62));
}

#[test]
fn parents_and_depths_of_every_type() {
    let home = Home::new();
    let cases = [("null", "'1'", true), ("x''", "5", true), ("''", "'x'", true), ("0", "1", false), ("'x'", "'abc'", false),
        ("'x'", "-1", true), ("'x'", "0.5", false), ("x'00'", "1", false), ("'x'", "x''", false)];
    for (n, (parent, depth, _)) in (1..).zip(cases) {
        home.talk(n, &[user(NOW)]);
        home.conn().execute_batch(&format!("update conversation_summaries set parent_conversation_id = {parent}, nesting_depth = {depth} where conversation_id = '{}'", id(n))).unwrap();
    }
    let found = home.read(NOW).unwrap();
    for (n, (parent, depth, is_shown)) in (1..).zip(cases) {
        assert_eq!(found.sessions.iter().any(|view| view.id == shown(n)), is_shown, "{parent} {depth}");
    }
}

#[test]
fn a_view_a_virtual_table_or_a_generated_column_give_nothing() {
    let real = "conversation_id text, last_modified_time text, parent_conversation_id text, nesting_depth integer,
        status text, killed integer, last_user_input_time text, title text";
    let good = format!("('{}', '{}', null, 0, 'CASCADE_RUN_STATUS_IDLE', 0, null, 'file:///C:/PRIV_title')", id(1), written(NOW));
    let cases = [
        format!("create table real ({real}, workspace_uris text); insert into real values {}, null);
            create view conversation_summaries as select conversation_id, last_modified_time, parent_conversation_id, nesting_depth,
            status, killed, last_user_input_time, title as workspace_uris from real", good.trim_end_matches(')')),
        format!("create table conversation_summaries ({real}, workspace_uris text generated always as (title) virtual);
            insert into conversation_summaries values {good}"),
        format!("create table conversation_summaries ({real}, workspace_uris text generated always as (title) stored);
            insert into conversation_summaries values {good}"),
        "create virtual table conversation_summaries using fts5(conversation_id, last_modified_time, workspace_uris, parent_conversation_id, nesting_depth,
            status, killed, last_user_input_time)".into(),
    ];
    for sql in cases {
        let home = Home::empty();
        home.conn().execute_batch(&sql).unwrap();
        home.put(&id(1), &text(&[user(NOW)]));
        assert_eq!(home.read(NOW).err(), Some(Failure::Unknown), "{sql}");
    }
}

#[cfg(windows)]
#[test]
fn a_link_at_any_step_of_the_way() {
    let junction = |target: &Path, link: &Path| {
        let done = Command::new("cmd").args(["/d", "/c", "mklink", "/j"]).arg(link).arg(target).output().unwrap();
        assert!(done.status.success());
    };
    for depth in ["brain", "brain/ID", "brain/ID/.system_generated", "brain/ID/.system_generated/logs"] {
        let home = Home::new();
        home.talk(1, &[user(NOW)]);
        let link = home.root().join(depth.replace("ID", &id(1)).replace('/', "\\"));
        let away = home.dir.path().join("away");
        std::fs::rename(&link, &away).unwrap();
        junction(&away, &link);
        assert!(home.path(&id(1)).exists(), "{depth}");
        let found = home.read(NOW).unwrap();
        assert_eq!((found.sessions.len(), found.unread), (0, 1), "{depth}");
    }
    let home = Home::new();
    home.talk(1, &[user(NOW)]);
    let link = home.dir.path().join("linked");
    junction(&home.root(), &link);
    assert_eq!(ask(&mut Antigravity::at(Some(link)), NOW).err(), Some(Failure::Io));
}

// ---- the owner of the base --------------------------------------------------------------

const OWNED: &str = "AGENT_OFFICE_QA_OWNER";
const OWNER_FOR: Duration = Duration::from_secs(3);

/// Not a test: another process that writes, empties its `-wal`, closes and opens again.
#[test]
fn busy_owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let mut failed = 0;
    let start = Instant::now();
    let mut rounds = 0;
    while start.elapsed() < OWNER_FOR {
        let conn = Connection::open(&path).unwrap();
        conn.busy_timeout(Duration::from_secs(2)).unwrap();
        for n in 0..20 {
            let sql = "update conversation_summaries set title = hex(randomblob(?1))";
            failed += usize::from(conn.execute(sql, [100 + n * 200]).is_err());
            std::thread::sleep(Duration::from_millis(2));
            if n % 7 == 6 {
                let done: rusqlite::Result<i64> = conn.query_row("pragma wal_checkpoint(truncate)", [], |row| row.get(0));
                failed += usize::from(done.is_err());
            }
        }
        failed += usize::from(conn.close().is_err());
        std::thread::sleep(Duration::from_millis(3));
        rounds += 1;
    }
    println!("\n= {failed} {rounds}");
}

#[test]
fn an_owner_that_writes_empties_and_closes_in_the_middle() {
    let home = Home::new();
    for n in 1..=40 {
        home.talk(n, &[user(NOW)]);
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["busy_owner", "--exact", "--nocapture"])
        .env(OWNED, home.base())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = BufReader::new(child.stdout.take().unwrap());
    let (mut good, mut bad) = (0, std::collections::BTreeMap::new());
    let mut follows = home.reader();
    let start = Instant::now();
    let mut now = NOW;
    while start.elapsed() < OWNER_FOR {
        // far enough to read the base each time
        now = if now == NOW { NOW + 20_000 } else { NOW };
        match ask(&mut follows, now) {
            Ok(found) => {
                good += 1;
                assert!(found.map_or(true, |found| found.sessions.len() == 40));
            }
            Err(why) => *bad.entry(format!("{why:?}")).or_insert(0) += 1,
        }
    }
    // all of it is read, so the child can end
    let lines: Vec<String> = out.lines().map_while(Result::ok).collect();
    let said = lines.iter().find(|line| line.starts_with("= ")).unwrap().clone();
    assert!(child.wait().unwrap().success());
    println!("owner (failed rounds) {said}; reader good={good} bad={bad:?}");
    assert!(said.starts_with("= 0 "), "a write of the owner failed: {said}");
    assert!(good > 0 && bad.keys().all(|why| why == "Busy"), "{bad:?}");
}

// ---- the live test, moment by moment ------------------------------------------------

/// 2026-12-24T15:00:00Z, which was 12:00:00 where it was observed.
const NOON: i64 = 1_798_124_400_000;
const BEFORE_ANY: &str = "0001-01-01 00:00:00+00:00";
const RUN: &str = "RUNNING";
const IDLE: &str = "IDLE";

fn t(minutes: i64, ms: i64) -> i64 {
    NOON + minutes * MIN + ms
}

fn status_name(run: &str) -> String {
    format!("CASCADE_RUN_STATUS_{run}")
}

#[derive(Clone)]
enum Event {
    /// A row of the list is made: talk, parent.
    Row(u32, Option<u32>),
    Run(u32, &'static str),
    Modified(u32, i64),
    Asked(u32, i64),
    /// talk, idx, step_type, status.
    Step(u32, i64, i64, i64),
    /// talk, idx, type, when it was made, tools.
    Line(u32, i64, &'static str, i64, &'static [&'static str]),
}

fn line_of(idx: i64, kind: &str, created: i64, tools: &[&str]) -> String {
    let mut data = json!({"step_index": idx, "type": kind, "created_at": written(created), "content": "PRIV_c"});
    if kind == "PLANNER_RESPONSE" {
        data["model"] = MODEL.into();
        data["input_tokens"] = 10.into();
        data["output_tokens"] = 5.into();
        data["cache_read_tokens"] = 100.into();
        data["tool_calls"] = tools.iter().map(|name| json!({"name": name, "args": {"a": "PRIV_a"}})).collect();
    }
    data.to_string()
}

/// C6 (talk 6) and its subagent C7 (talk 7), as `vivo.log` saw them.
fn lived() -> Vec<(i64, Vec<Event>)> {
    use Event::*;
    let s = |min: i64, sec: i64, ms: i64| t(min, sec * 1_000 + ms);
    let user = |n: u32, i: i64, at: i64| Line(n, i, "USER_INPUT", at, &[]);
    let said = |n: u32, i: i64, at: i64, tools: &'static [&'static str]| Line(n, i, "PLANNER_RESPONSE", at, tools);
    let other = |n: u32, i: i64, at: i64, kind: &'static str| Line(n, i, kind, at, &[]);
    const RC: &[&str] = &["run_command"];
    const ASKQ: &[&str] = &["ask_question"];
    vec![
        (s(36, 20, 750), vec![Row(6, None), Asked(6, s(36, 20, 353))]),
        (s(36, 21, 800), vec![Run(6, RUN), Step(6, 0, 14, 3), Step(6, 1, 101, 3), user(6, 0, s(36, 20, 0)), other(6, 1, s(36, 21, 0), "SYSTEM_MESSAGE")]),
        (s(36, 24, 850), vec![Modified(6, s(36, 21, 754)), Asked(6, s(36, 20, 993))]),
        (s(36, 26, 880), vec![Run(6, IDLE), Modified(6, s(36, 26, 188)), Step(6, 2, 15, 3), said(6, 2, s(36, 21, 0), &[])]),
        (s(37, 15, 290), vec![Step(6, 3, 14, 3), user(6, 3, s(37, 14, 0))]),
        (s(37, 16, 306), vec![Run(6, RUN)]),
        (s(37, 19, 364), vec![Step(6, 4, 15, 8)]),
        (s(37, 20, 385), vec![Step(6, 4, 15, 3), Step(6, 5, 132, 2), said(6, 4, s(37, 15, 0), RC)]),
        (s(37, 22, 420), vec![Step(6, 5, 132, 3), other(6, 5, s(37, 19, 0), "GENERIC")]),
        (s(37, 27, 478), vec![Step(6, 6, 15, 3), said(6, 6, s(37, 22, 0), &[])]),
        (s(37, 28, 490), vec![Run(6, IDLE), Modified(6, s(37, 26, 948)), Asked(6, s(37, 14, 954))]),
        (s(38, 53, 120), vec![Run(6, RUN), Step(6, 7, 14, 3), user(6, 7, s(38, 52, 0))]),
        (s(38, 58, 189), vec![Step(6, 8, 15, 3), Step(6, 9, 132, 2), said(6, 8, s(38, 52, 0), RC)]),
        (s(39, 1, 240), vec![Step(6, 9, 132, 3), other(6, 9, s(38, 57, 0), "GENERIC")]),
        (s(39, 2, 275), vec![Modified(6, s(39, 0, 589)), Asked(6, s(38, 52, 467))]),
        (s(39, 4, 309), vec![Step(6, 10, 15, 8)]),
        (s(39, 5, 360), vec![Run(6, IDLE), Modified(6, s(39, 4, 323)), Step(6, 10, 15, 3), said(6, 10, s(39, 0, 0), &[])]),
        (s(39, 51, 900), vec![Run(6, RUN), Step(6, 11, 14, 3), user(6, 11, s(39, 50, 0))]),
        (s(39, 56, 980), vec![Step(6, 12, 15, 3), Step(6, 13, 132, 9), said(6, 12, s(39, 51, 0), ASKQ)]),
        (s(39, 58, 7), vec![Modified(6, s(39, 56, 540)), Asked(6, s(39, 50, 980))]),
        (s(41, 21, 710), vec![Step(6, 13, 132, 3), other(6, 13, s(39, 56, 0), "GENERIC")]),
        (s(41, 24, 760), vec![Step(6, 14, 15, 3), said(6, 14, s(41, 21, 0), &[])]),
        (s(41, 25, 771), vec![Run(6, IDLE), Modified(6, s(41, 24, 690))]),
        (s(41, 57, 150), vec![Run(6, RUN), Step(6, 15, 14, 3), user(6, 15, s(41, 56, 0))]),
        (s(42, 2, 227), vec![Step(6, 16, 15, 8)]),
        (s(42, 3, 250), vec![Step(6, 16, 15, 6), said(6, 16, s(41, 56, 0), &[])]),
        (s(42, 4, 278), vec![Run(6, IDLE), Modified(6, s(42, 3, 10)), Asked(6, s(41, 56, 290))]),
        (s(42, 18, 425), vec![Step(6, 17, 14, 3), user(6, 17, s(42, 17, 0))]),
        (s(42, 19, 447), vec![Run(6, RUN)]),
        (s(42, 22, 487), vec![Step(6, 18, 15, 8)]),
        (s(42, 23, 510), vec![Step(6, 18, 15, 3), Step(6, 19, 132, 3), said(6, 18, s(42, 18, 0), &["invoke_subagent"]), other(6, 19, s(42, 22, 0), "GENERIC")]),
        (s(42, 23, 545), vec![Step(7, 0, 101, 3), Step(7, 1, 101, 3), other(7, 0, s(42, 23, 0), "SYSTEM_MESSAGE"), other(7, 1, s(42, 23, 0), "SYSTEM_MESSAGE")]),
        (s(42, 24, 568), vec![Modified(6, s(42, 23, 17)), Asked(6, s(42, 17, 866)), Row(7, Some(6)), Run(7, RUN), Modified(7, s(42, 23, 476))]),
        (s(42, 27, 610), vec![Step(7, 2, 15, 3), Step(7, 3, 132, 2), said(7, 2, s(42, 23, 0), &["send_message"])]),
        (s(42, 28, 660), vec![Modified(6, s(42, 23, 201)), Step(6, 20, 15, 8), Step(7, 3, 132, 3), other(7, 3, s(42, 27, 0), "GENERIC")]),
        (s(42, 31, 780), vec![Modified(6, s(42, 27, 721)), Run(7, IDLE), Modified(7, s(42, 31, 5)), Step(7, 4, 15, 3), said(7, 4, s(42, 27, 0), &[])]),
        (s(42, 47, 185), vec![Modified(6, s(42, 46, 169)), Step(6, 20, 15, 3), Step(6, 21, 101, 3), said(6, 20, s(42, 23, 0), &[]), other(6, 21, s(42, 46, 0), "SYSTEM_MESSAGE")]),
        (s(42, 51, 245), vec![Step(6, 22, 15, 3), said(6, 22, s(42, 46, 0), &[])]),
        (s(42, 52, 270), vec![Run(6, IDLE), Modified(6, s(42, 50, 855))]),
        (s(43, 21, 528), vec![Step(6, 23, 14, 3), user(6, 23, s(43, 21, 0))]),
        (s(43, 22, 533), vec![Run(6, RUN)]),
        (s(43, 25, 570), vec![Modified(6, s(43, 21, 40)), Asked(6, s(43, 21, 40)), Step(6, 24, 15, 8)]),
        (s(43, 26, 590), vec![Step(6, 24, 15, 3), Step(6, 25, 132, 2), said(6, 24, s(43, 21, 0), RC)]),
        // the app is closed here, and opened again
        (s(44, 3, 607), vec![Run(6, IDLE)]),
        (s(44, 7, 900), vec![Modified(6, s(43, 25, 591)), Step(6, 25, 132, 6)]),
        (s(44, 8, 955), vec![Run(6, RUN), Step(6, 26, 101, 3), other(6, 26, s(44, 8, 0), "SYSTEM_MESSAGE")]),
        (s(44, 13, 60), vec![Step(6, 27, 15, 8)]),
        (s(44, 14, 300), vec![Run(6, IDLE), Modified(6, s(44, 13, 155)), Step(6, 27, 15, 3)]),
        (s(44, 14, 470), vec![said(6, 27, s(44, 8, 0), &[])]),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Shown {
    Nothing,
    Working,
    Finished,
    Asking,
    Rest,
}

/// What C6 really did from each moment on.
fn truth() -> Vec<(i64, Shown)> {
    use Shown::*;
    let s = |min: i64, ms: i64| t(min, ms);
    vec![
        (0, Nothing), (s(36, 20_750), Working), (s(36, 26_880), Finished), (s(37, 15_290), Working), (s(37, 27_478), Finished),
        (s(38, 53_080), Working), (s(39, 5_340), Finished), (s(39, 51_850), Working), (s(39, 56_980), Asking), (s(41, 21_700), Working),
        (s(41, 24_750), Finished), (s(41, 57_100), Working), (s(42, 3_245), Rest), (s(42, 18_420), Working), (s(42, 51_240), Finished),
        (s(43, 21_500), Working), (s(44, 3_600), Rest), (s(44, 8_930), Working), (s(44, 14_220), Finished),
    ]
}

/// It was true at some moment of the last `back` milliseconds.
fn was_true(what: Shown, at: i64, back: i64) -> bool {
    let truth = truth();
    truth.iter().enumerate().any(|(n, (from, real))| {
        let to = truth.get(n + 1).map_or(i64::MAX, |next| next.0);
        *real == what && *from <= at && to > at - back
    })
}

/// The app that is being watched, with its bases open as it has them.
#[derive(Default)]
struct App {
    steps: std::collections::HashMap<u32, Connection>,
    done: usize,
}

impl App {
    /// Applies to one source, `0` the list, `1` the steps and `2` the lines, everything up to `at`.
    fn advance(&mut self, home: &Home, list: &Connection, source: usize, frames: &[(i64, Vec<Event>)], at: i64) {
        while let Some((_, events)) = frames.get(self.done).filter(|frame| frame.0 <= at) {
            self.done += 1;
            for event in events {
                let row = |sql: &str, n: u32, value: String| {
                    list.execute(sql, params![value, id(n)]).unwrap();
                };
                match (source, event.clone()) {
                    (0, Event::Row(n, parent)) => {
                        let sql = "insert into conversation_summaries (conversation_id, last_modified_time, workspace_uris, status,
                            parent_conversation_id, nesting_depth) values (?1, ?2, '[]', null, ?3, ?4)";
                        list.execute(sql, params![id(n), BEFORE_ANY, parent.map(id), i64::from(parent.is_some())]).unwrap();
                    }
                    (0, Event::Run(n, run)) => row("update conversation_summaries set status = ?1 where conversation_id = ?2", n, status_name(run)),
                    (0, Event::Modified(n, at)) => row("update conversation_summaries set last_modified_time = ?1 where conversation_id = ?2", n, written(at)),
                    (0, Event::Asked(n, at)) => row("update conversation_summaries set last_user_input_time = ?1 where conversation_id = ?2", n, written(at)),
                    (1, Event::Step(n, idx, kind, status)) => {
                        let conn = self.steps.entry(n).or_insert_with(|| {
                            std::fs::create_dir_all(home.root().join("conversations")).unwrap();
                            let conn = making(steps_path(home, n));
                            conn.execute_batch("pragma journal_mode = wal; create table steps (idx integer primary key, step_type integer, status integer)").unwrap();
                            conn
                        });
                        conn.execute("insert or replace into steps values (?1, ?2, ?3)", params![idx, kind, status]).unwrap();
                    }
                    (2, Event::Line(n, idx, kind, created, tools)) => {
                        let path = home.path(&id(n));
                        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
                        writeln!(file, "{}", line_of(idx, kind, created, tools)).unwrap();
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Each source is up to 2 s behind the others, in every combination: one of them is always on time, because the three of
/// them late are the same a moment later. A single reader follows, as in the app.
#[test]
fn the_live_test_with_its_sources_behind_each_other() {
    use std::collections::{BTreeMap, BTreeSet};
    let frames = lived();
    let truth = truth();
    let mut moments: BTreeSet<i64> = BTreeSet::new();
    for (at, _) in &frames {
        moments.extend([0, 50, 1_050, 2_050, 3_050, 6_050, 11_050, 16_050, 30_050].map(|later| at + later));
    }
    const LAGS: [i64; 3] = [0, 1_000, 2_000];
    let clock = |at: i64| format!("12:{:02}:{:06.3}", (at - NOON) / MIN, ((at - NOON) % MIN) as f64 / 1_000.0);
    let follow = |lags: [i64; 3]| {
        let mut wrong: Vec<(String, i64)> = Vec::new();
        let mut moved: BTreeSet<String> = BTreeSet::new();
        let home = Home::new();
        let list = home.conn();
        let mut apps = [App::default(), App::default(), App::default()];
        let mut reader = home.reader();
        let mut last: Option<Found> = None;
        let mut ends: BTreeMap<usize, i64> = BTreeMap::new();
        let mut legs: BTreeMap<i64, i64> = BTreeMap::new();
        let mut sub_done: Option<i64> = None;
        for &now in &moments {
            for (source, app) in apps.iter_mut().enumerate() {
                app.advance(&home, &list, source, &frames, now - lags[source]);
            }
            let found = ask(&mut reader, now).unwrap_or_else(|why| panic!("{why:?} at {} {lags:?}", clock(now)));
            let is_new = found.is_some();
            last = found.or(last);
            let Some(found) = &last else { continue };
            let view = found.sessions.iter().find(|view| view.id == shown(6));
            let what = view.map_or(Shown::Nothing, |view| match (view.status, view.wait.map(|wait| wait.reason)) {
                (_, Some(office_core::WaitReason::Finished)) => Shown::Finished,
                (_, Some(office_core::WaitReason::Question)) => Shown::Asking,
                (_, Some(office_core::WaitReason::Permission)) => panic!("a permission at {}", clock(now)),
                (office_core::SessionStatus::Working, None) => Shown::Working,
                _ => Shown::Rest,
            });
            // the first turn is not shown until its sources are there
            let too_soon = what == Shown::Nothing && now < t(36, 25_000);
            if !too_soon && !was_true(what, now, 2_100) {
                let real = truth.iter().rev().find(|(from, _)| *from <= now).unwrap().1;
                wrong.push((format!("{what:?} when it was {real:?}"), now));
            }
            let Some(view) = view else { continue };
            if let Some(wait) = view.wait {
                // the stretch of truth it belongs to
                let turn = truth.iter().rposition(|(from, real)| *from <= now && matches!(real, Shown::Finished | Shown::Asking)).unwrap_or(0);
                if let Some(before) = ends.insert(turn, wait.since).filter(|before| *before != wait.since) {
                    moved.insert(format!("since of {:?}: {} then {}", wait.reason, clock(before), clock(wait.since)));
                }
            }
            for place in is_new.then(|| snapshot(found).places).into_iter().flatten() {
                for leg in place.legs {
                    let Some(end) = leg.ended_at else { continue };
                    if let Some(before) = legs.insert(leg.started_at, end).filter(|before| *before != end) {
                        moved.insert(format!("end of the leg of {}: {} then {}", clock(leg.started_at), clock(before), clock(end)));
                    }
                }
            }
            for sub in &view.agents[1..] {
                if sub.cut_at.is_some() {
                    wrong.push(("the subagent was cut".into(), now));
                }
                if sub.activity == office_core::Activity::Done {
                    if now < t(42, 31_780) - 2_100 {
                        wrong.push(("the subagent is done too soon".into(), now));
                    }
                    if let Some(before) = sub_done.replace(sub.activity_since).filter(|before| *before != sub.activity_since) {
                        moved.insert(format!("end of the subagent: {} then {}", clock(before), clock(sub.activity_since)));
                    }
                }
            }
        }
        (lags, wrong, moved)
    };
    let every = (0..27).map(|combo| [LAGS[combo % 3], LAGS[combo / 3 % 3], LAGS[combo / 9]]);
    let combinations: Vec<_> = every.filter(|lags| lags.contains(&0)).collect();
    let mut wrong: BTreeMap<(String, i64), Vec<[i64; 3]>> = BTreeMap::new();
    let mut moved: BTreeSet<String> = BTreeSet::new();
    for (lags, bad, more) in at_once(&combinations, |lags| follow(*lags)) {
        bad.into_iter().for_each(|key| wrong.entry(key).or_default().push(lags));
        moved.extend(more);
    }
    println!("{} moments x {} combinations", moments.len(), combinations.len());
    let serious: Vec<_> = wrong
        .iter()
        .filter(|((what, _), lags)| !what.starts_with("Nothing") && !what.starts_with("Working when") && lags.iter().any(|[list, steps, lines]| list >= steps && steps >= lines))
        .map(|(key, _)| key.clone())
        .collect();
    assert!(serious.is_empty(), "false in the order of reading: {serious:?}");
    assert!(!moved.iter().any(|line| line.starts_with("since") || line.starts_with("end of the subagent")), "{moved:?}");
    for line in &moved {
        println!("MOVED {line}");
    }
    for ((what, at), lags) in &wrong {
        // the list is read first and the lines last: unless Antigravity writes them in another order, the list is the oldest
        let ordered: Vec<_> = lags.iter().filter(|[list, steps, lines]| list >= steps && steps >= lines).collect();
        println!("WRONG {what} at {}: {} combinations, {} in the order of reading {:?}", clock(*at), lags.len(), ordered.len(), ordered.first());
    }
}

// ---- a base that is really busy or slow ----------------------------------------------

const DONE_TALK: [(i64, i64, i64); 2] = [(0, 14, 3), (1, 15, 3)];

/// A talk at rest that finished, with its two lines and its base of steps, closed.
fn finished(home: &Home, n: u32, at: i64) {
    home.row(&id(n), &written(at));
    home.put(&id(n), &text(&[line_of(0, "USER_INPUT", at - 1_000, &[]), line_of(1, "PLANNER_RESPONSE", at, &[])]));
    steps_of(home, n, &DONE_TALK);
}

fn steps_path(home: &Home, n: u32) -> PathBuf {
    home.root().join("conversations").join(format!("{}.db", id(n)))
}

fn steps_of(home: &Home, n: u32, steps: &[(i64, i64, i64)]) {
    std::fs::create_dir_all(home.root().join("conversations")).unwrap();
    let conn = making(steps_path(home, n));
    conn.execute_batch("pragma journal_mode = wal; create table steps (idx integer primary key, step_type integer, status integer)").unwrap();
    for step in steps {
        conn.execute("insert into steps values (?1, ?2, ?3)", params![step.0, step.1, step.2]).unwrap();
    }
}

/// Holds a base as nobody else can read it. Its first write leaves a `-shm`, so whoever comes finds the lock; without it
/// nobody gets that far.
fn lock(path: &Path) -> Connection {
    let conn = making(path);
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    let write = || conn.execute_batch("create table if not exists held (n); insert into held values (1)").unwrap();
    write();
    let _: String = conn.query_row("pragma locking_mode = exclusive", [], |row| row.get(0)).unwrap();
    write();
    let mut shm = path.as_os_str().to_owned();
    shm.push("-shm");
    assert!(Path::new(&shm).exists());
    conn
}

fn reasons(found: &Found) -> Vec<bool> {
    found.sessions.iter().map(|view| view.wait.is_some()).collect()
}

#[test]
fn a_list_that_is_really_locked_is_busy() {
    let home = Home::new();
    finished(&home, 1, NOW);
    let mut reader = home.reader();
    let held = lock(&home.base());
    assert_eq!(ask(&mut reader, NOW).err(), Some(Failure::Busy));
    drop(held);
    assert_eq!(reasons(&ask(&mut reader, NOW + 2_000).unwrap().unwrap()), [true]);
}

#[test]
fn bases_of_steps_that_are_really_locked_only_take_the_status_after_a_minute() {
    let home = Home::new();
    for n in 1..=64 {
        finished(&home, n, NOW);
    }
    // 1..=32 were never read, and the rest were read once
    let held: Vec<_> = (1..=32).map(|n| lock(&steps_path(&home, n))).collect();
    let mut reader = home.reader();
    let found = ask(&mut reader, NOW).unwrap().unwrap();
    assert_eq!((found.sessions.len(), found.sessions.iter().filter(|view| view.wait.is_some()).count()), (64, 32));
    drop(held);
    let all = ask(&mut reader, NOW + 2_000).unwrap().unwrap();
    assert!(all.sessions.iter().all(|view| view.wait.is_some()));
    // locked after they were read: a write of the owner so that they are looked at again
    let held: Vec<_> = (1..=64).map(|n| lock(&steps_path(&home, n))).collect();
    for later in [4_000, 63_000] {
        assert!(ask(&mut reader, NOW + later).unwrap().is_none(), "{later}");
    }
    assert!(ask(&mut reader, NOW + 64_000).unwrap().unwrap().sessions.iter().all(|view| view.wait.is_none()));
    drop(held);
    assert!(ask(&mut reader, NOW + 66_000).unwrap().unwrap().sessions.iter().all(|view| view.wait.is_some()));
}

/// A table without a key: to take its last rows SQLite goes over all of them, and it is cut.
fn slow_base(path: &Path) {
    let conn = making(path);
    conn.execute_batch(
        "create table steps (idx integer, step_type integer, status integer);
         with recursive n(i) as (select 1 union all select i + 1 from n where i < 4000000)
         insert into steps select i, 15, 3 from n",
    )
    .unwrap();
}

#[test]
fn bases_of_steps_that_are_really_slow() {
    let dir = tempfile::tempdir().unwrap();
    let big = dir.path().join("big.db");
    slow_base(&big);
    // one, some that fit in what a read spends in them, and some that do not
    at_once(&[1u32, 4, 10], |&slow| {
        let home = Home::new();
        std::fs::create_dir_all(home.root().join("conversations")).unwrap();
        // the slow ones are the newest
        for n in 1..=slow {
            home.row(&id(n), &written(NOW));
            home.put(&id(n), &text(&[line_of(0, "USER_INPUT", NOW, &[])]));
            std::fs::hard_link(&big, steps_path(&home, n)).unwrap();
        }
        for n in 100..110 {
            finished(&home, n, NOW - MIN);
        }
        let mut reader = home.reader();
        let mut good = 0;
        let mut said = Vec::new();
        for later in [0, 2_000, 4_000, 33_000, 35_000, 66_000, 68_000] {
            let found = ask(&mut reader, NOW + later);
            said.push(format!("+{}s {}", later / 1_000, match &found {
                Ok(Some(found)) => {
                    good = found.sessions.iter().filter(|view| view.wait.is_some()).count();
                    format!("new, finished {good}")
                }
                Ok(None) => "same".into(),
                Err(why) => format!("{why:?}"),
            }));
        }
        println!("{slow} slow: {said:?}");
        assert_eq!(good, 10, "{slow} slow ones hide the others");
    });
}

// ---- many tools in one answer ----------------------------------------------------------

/// A talk that the list says that runs: one answer with these tools, and these steps after it.
fn running(tools: &[&str], after: &[(i64, i64, i64)]) -> SessionView {
    let home = Home::new();
    home.row(&id(1), &written(NOW));
    home.conn().execute_batch("update conversation_summaries set status = 'CASCADE_RUN_STATUS_RUNNING'").unwrap();
    home.put(&id(1), &text(&[line_of(0, "USER_INPUT", NOW - 2_000, &[]), line_of(1, "PLANNER_RESPONSE", NOW - 1_000, tools)]));
    steps_of(&home, 1, &[&DONE_TALK[..], after].concat());
    home.read(NOW).unwrap().sessions.remove(0)
}

fn asks(view: &SessionView) -> bool {
    view.wait.is_some_and(|wait| wait.reason == office_core::WaitReason::Question)
}

#[test]
fn the_question_among_many_tools() {
    // every place of a few, and the ends and the middle of many
    let few = [1usize, 2, 7].into_iter().flat_map(|count| (0..count).map(move |place| (count, place)));
    let all: Vec<_> = few.chain([0, 19, 39].map(|place| (40, place))).collect();
    at_once(&all, |&(count, place)| {
        let tools: Vec<&str> = (0..count).map(|n| if n == place { "ask_question" } else { "view_file" }).collect();
        // the ones before are done, and the ones after are queued, running or done
        for after in [11, 2, 3] {
            let steps: Vec<_> = (0..count).map(|n| (2 + n as i64, 132, if n < place { 3 } else if n == place { 9 } else { after })).collect();
            assert!(asks(&running(&tools, &steps)), "{count} {place} {after}");
        }
        // the same place waits, and it is another tool that asks for a permission
        let others = vec!["run_command"; count];
        let steps: Vec<_> = (0..count).map(|n| (2 + n as i64, 132, if n == place { 9 } else { 3 })).collect();
        assert!(!asks(&running(&others, &steps)), "{count} {place}");
    });
}

/// Antigravity writes steps of its own anywhere: in the live test there is one between a message and its answer, and
/// another after an answer. Nobody saw one between an answer and its tools, so it is not known which tool goes after it.
#[test]
fn a_step_of_its_own_between_an_answer_and_its_tools() {
    let two = ["run_command", "ask_question"];
    // the four of them, a message, an answer and an error without their lines, and a step that is not there
    for between in [23, 90, 98, 101, 14, 15, 17, 0] {
        let between = |idx: i64| (between > 0).then_some((idx, between, 3));
        for (tools, after) in [
            (&two[..], vec![between(2), Some((3, 132, 9))]),
            (&two[..], vec![between(2), Some((3, 132, 3)), Some((4, 132, 9))]),
            (&two[..], vec![Some((2, 132, 3)), between(3), Some((4, 132, 9))]),
            (&two[1..], vec![between(2), Some((3, 132, 9))]),
            (&two[..], vec![between(2), Some((3, 132, 2))]),
        ] {
            let after: Vec<_> = after.into_iter().flatten().collect();
            let view = running(tools, &after);
            let main = &view.agents[0];
            assert_eq!((view.status, view.wait), (office_core::SessionStatus::Working, None), "{tools:?} {after:?}");
            assert_eq!((main.activity, main.tool_name.as_deref()), (office_core::Activity::Tool, None), "{tools:?} {after:?}");
        }
    }
    // one that comes later moves nothing
    assert!(asks(&running(&two[1..], &[(2, 132, 9), (3, 101, 3)])));
}

// ---- subagents in a chain ------------------------------------------------------------

/// Each one launched by the one before. The first one finished a minute ago.
fn chain(length: u32) -> Home {
    let home = Home::new();
    finished(&home, 1, NOW - MIN);
    for n in 2..=length {
        finished(&home, n, NOW - MIN);
        home.conn().execute("update conversation_summaries set parent_conversation_id = ?1, nesting_depth = ?2 where conversation_id = ?3",
            params![id(n - 1), n - 1, id(n)]).unwrap();
    }
    home
}

#[test]
fn what_the_last_of_a_chain_does_is_seen_in_its_session() {
    for length in [2u32, 3, 5, 12] {
        let home = chain(length);
        let view = home.read(NOW).unwrap().sessions.remove(0);
        assert_eq!((view.agents.len(), view.wait.map(|wait| wait.reason)), (length as usize, Some(office_core::WaitReason::Finished)), "{length}");
        let say = |status: &str| {
            let sql = "update conversation_summaries set status = ?1, last_modified_time = ?2 where conversation_id = ?3";
            home.conn().execute(sql, params![status_name(status), written(NOW), id(length)]).unwrap();
        };
        // the last one runs: nobody finished
        say("RUNNING");
        let view = home.read(NOW).unwrap().sessions.remove(0);
        assert_eq!((view.status, view.wait), (office_core::SessionStatus::Working, None), "{length}");
        // and so it is when the ones above are said to run and they have not written for long
        home.conn().execute("update conversation_summaries set status = 'CASCADE_RUN_STATUS_RUNNING' where conversation_id != ?1", [id(length)]).unwrap();
        let view = home.read(NOW + 9 * MIN).unwrap().sessions.remove(0);
        assert_eq!((view.status, view.wait), (office_core::SessionStatus::Working, None), "{length} later");
        for one in &view.agents[1..] {
            assert!(one.parent_known && one.cut_at.is_none(), "{length}");
        }
    }
}

#[test]
fn chains_that_are_too_long_or_that_turn_around() {
    // more than the ones that are read
    let home = chain(70);
    let found = home.read(NOW).unwrap();
    assert_eq!(found.sessions.len(), 1);
    assert!(found.sessions[0].tokens_partial);
    println!("chain of 70: {} agents", found.sessions[0].agents.len());
    for length in [1u32, 2, 3, 9] {
        let home = chain(length);
        home.conn().execute("update conversation_summaries set parent_conversation_id = ?1, nesting_depth = 1 where conversation_id = ?2",
            params![id(length), id(1)]).unwrap();
        let found = home.read(NOW).unwrap();
        assert_eq!((found.sessions.len(), found.sessions[0].wait), (1, None), "a loop of {length}");
    }
}

// ---- idx with a long text ------------------------------------------------------------

/// SQLite takes no value of more than 4 MB out of a row: without its cap, one of these would take the whole base.
#[test]
fn a_very_long_text_in_a_column_of_the_steps() {
    for (key, column) in [("", "idx"), ("primary key", "idx"), ("", "step_type"), ("", "status")] {
        let home = Home::new();
        home.row(&id(1), &written(NOW));
        home.put(&id(1), &text(&[line_of(0, "USER_INPUT", NOW - 1_000, &[]), line_of(1, "PLANNER_RESPONSE", NOW, &[])]));
        std::fs::create_dir_all(home.root().join("conversations")).unwrap();
        let conn = making(steps_path(&home, 1));
        // the long one is the oldest row
        conn.execute_batch(&format!("create table steps (idx {key}, step_type, status); insert into steps values (-1, 14, 3), (0, 14, 3), (1, 15, 3)")).unwrap();
        conn.execute(&format!("update steps set {column} = hex(zeroblob(3000000)) where rowid = 1"), []).unwrap();
        drop(conn);
        let view = home.read(NOW).unwrap().sessions.remove(0);
        // without a key SQLite takes `idx` whole to put the rows in order: that talk says no status
        let expected = (column != "idx" || !key.is_empty()).then_some(office_core::WaitReason::Finished);
        assert_eq!(view.wait.map(|wait| wait.reason), expected, "{column} {key}");
    }
}

/// A limit that is accepted: the end of a turn is the hour of the list while it is the last one, and Antigravity keeps it
/// nowhere else. Once another begins it goes back to when its last answer began, which is the hour of its line.
#[test]
fn limit_the_end_of_an_earlier_turn_is_when_its_last_answer_began() {
    let home = Home::new();
    home.row(&id(1), &written(NOW - 5 * MIN));
    let first = line_of(1, "PLANNER_RESPONSE", NOW - 8 * MIN, &[]);
    home.put(&id(1), &text(&[line_of(0, "USER_INPUT", NOW - 9 * MIN, &[]), first.clone()]));
    steps_of(&home, 1, &DONE_TALK);
    // it took 3 minutes to answer, and it ended 5 minutes ago
    let legs = |found: &Found| snapshot(found).places.first().map(|place| place.legs.clone()).unwrap_or_default();
    home.conn().execute_batch("update conversation_summaries set workspace_uris = '[\"file:///C:/invented/demo\"]'").unwrap();
    let before = legs(&home.read(NOW).unwrap());
    assert_eq!(before.iter().map(|leg| leg.ended_at).collect::<Vec<_>>(), [Some(NOW - 5 * MIN)]);
    // another message, answered by another model
    let other = line_of(3, "PLANNER_RESPONSE", NOW - MIN, &[]).replace(MODEL, "claude-opus-5-5");
    home.put(&id(1), &text(&[line_of(0, "USER_INPUT", NOW - 9 * MIN, &[]), first, line_of(2, "USER_INPUT", NOW - MIN, &[]), other]));
    home.conn().execute("update conversation_summaries set last_modified_time = ?1", [written(NOW)]).unwrap();
    let after = legs(&home.read(NOW).unwrap());
    assert_eq!(after.len(), 2);
    assert_eq!(after[0].ended_at, Some(NOW - 8 * MIN));
}

// ---- a big `-wal` that a crash left ----------------------------------------------------

const CRASH: &str = "AGENT_OFFICE_QA_CRASH";

/// Not a test: the program that leaves 20 MB in the `-wal` of a base, and waits to be killed without closing it. What
/// says that its answer is done is only there.
#[test]
fn crasher() {
    let Some(path) = std::env::var_os(CRASH) else { return };
    let wal = Path::new(&path).with_extension("db-wal");
    let conn = making(&path);
    conn.execute_batch("pragma journal_mode = wal; pragma wal_autocheckpoint = 0;
        create table steps (idx integer primary key, step_type integer, status integer, filler blob);
        insert into steps values (0, 14, 3, null), (1, 15, 8, null)").unwrap();
    while std::fs::metadata(&wal).unwrap().len() < 20 << 20 {
        conn.execute("update steps set filler = randomblob(1048576) where idx = 0", []).unwrap();
    }
    conn.execute("update steps set status = 3 where idx = 1", []).unwrap();
    println!("\nREADY");
    std::thread::sleep(Duration::from_secs(60));
}

#[test]
fn a_base_of_steps_with_the_big_wal_of_a_crash_is_read_at_once() {
    let home = Home::new();
    home.row(&id(1), &written(NOW));
    home.put(&id(1), &text(&[line_of(0, "USER_INPUT", NOW - 1_000, &[]), line_of(1, "PLANNER_RESPONSE", NOW, &[])]));
    std::fs::create_dir_all(home.root().join("conversations")).unwrap();
    let path = steps_path(&home, 1);
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["crasher", "--exact", "--nocapture"])
        .env(CRASH, &path)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
    let ready = lines.any(|line| line == "READY");
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(ready);
    let bytes = || ["db", "db-wal", "db-shm"].map(|end| std::fs::read(path.with_extension(end)).unwrap());
    let before = bytes();
    assert!(before[1].len() >= 20 << 20 && !before[2].is_empty());
    let view = home.read(NOW).unwrap().sessions.remove(0);
    assert_eq!(view.wait.map(|wait| wait.reason), Some(office_core::WaitReason::Finished));
    assert!(before == bytes(), "it was written");
}
