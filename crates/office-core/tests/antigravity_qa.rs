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
const TERM: Duration = Duration::from_secs(5);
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
        Connection::open(self.base()).unwrap()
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

/// Not a test: another process that writes, empties its `-wal`, closes and opens again.
#[test]
fn busy_owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let mut failed = 0;
    let start = Instant::now();
    let mut rounds = 0;
    while start.elapsed() < Duration::from_secs(6) {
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
    while start.elapsed() < Duration::from_secs(6) {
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
