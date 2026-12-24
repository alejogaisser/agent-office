//! The reader of Antigravity over invented files (docs/plan/mas-ias-antigravity.md). Nothing here looks at the folder of
//! this user: every path is one of a temporary folder. What the reader finds goes through its `Sieve`, as in the app.
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns};
use office_core::readers::antigravity::{Antigravity, TOOL_ID};
use office_core::readers::{Failure, Found, Reader, Sieve};
use office_core::{Activity, Config, Delta, Dismissals, Informs, SessionStatus, SessionView, Snapshot, ToolView};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::time::{Duration, Instant, SystemTime};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;
const DAY: i64 = 24 * 60 * MIN;
/// What the app gives after the hour of now.
const AHEAD: i64 = MIN;
/// What the app gives to a whole read.
const TERM: Duration = Duration::from_secs(5);

// ---- an invented folder ------------------------------------------------------------

const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table conversation_summaries (
        conversation_id text primary key, title text, preview text, workspace_uris text, status text, not_fully_idle integer,
        killed integer, last_modified_time datetime, last_user_input_time datetime, agent_name text,
        parent_conversation_id text, nesting_depth integer, raw_summary blob
    );
    create table conversation_search (content text);
    insert into conversation_search values ('PRIV_search');
";

struct Home {
    dir: tempfile::TempDir,
    /// The owner, while it has the base open.
    conn: Option<Connection>,
}

fn id(n: u32) -> String {
    format!("{n:08x}-1111-4111-8111-111111111111")
}

fn shown_id(n: u32) -> String {
    format!("antigravity:{}", id(n))
}

/// An hour as the base writes it (` `, `7618+00:00`) or as a transcript does (`T`, `Z`).
fn written(at: i64, between: char, end: &str) -> String {
    let (days, ms) = (at.div_euclid(DAY) + 719_468, at.rem_euclid(DAY));
    let (era, day) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let (day, month) = (day - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    let year = year + era * 400 + i64::from(month <= 2);
    let (h, m, s) = (ms / 3_600_000, ms / MIN % 60, ms / 1_000 % 60);
    format!("{year:04}-{month:02}-{day:02}{between}{h:02}:{m:02}:{s:02}.{:03}{end}", ms % 1_000)
}

fn in_base(at: i64) -> String {
    written(at, ' ', "7618+00:00")
}

/// A folder as a URI, with its colon and its spaces encoded.
fn uri(folder: &Path) -> String {
    let path = folder.to_str().unwrap().replace('\\', "/").replace('%', "%25").replace(':', "%3A").replace(' ', "%20");
    format!("file:///{path}")
}

impl Home {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("antigravity")).unwrap();
        let conn = Connection::open(dir.path().join("antigravity").join("conversation_summaries.db")).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        Self { dir, conn: Some(conn) }
    }

    fn root(&self) -> PathBuf {
        self.dir.path().join("antigravity")
    }

    fn conn(&self) -> &Connection {
        self.conn.as_ref().unwrap()
    }

    fn close(&mut self) {
        self.conn.take().unwrap().close().unwrap();
    }

    fn run(&self, sql: &str) {
        self.conn().execute_batch(sql).unwrap();
    }

    fn row(&self, id: &str, modified: &str, folders: &str) -> &Self {
        let sql = "insert into conversation_summaries values (?1, 'PRIV_title', 'PRIV_preview', ?2, 'CASCADE_RUN_STATUS_IDLE', 0, 0, ?3,
            'PRIV_last_user_input', 'PRIV_agent_name', null, 0, cast('PRIV_raw_summary' as blob))";
        self.conn().execute(sql, params![id, folders, modified]).unwrap();
        self
    }

    fn transcript(&self, id: &str) -> PathBuf {
        self.root().join("brain").join(id).join(".system_generated").join("logs").join("transcript.jsonl")
    }

    fn write(&self, id: &str, bytes: &[u8]) -> &Self {
        let path = self.transcript(id);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap().write_all(bytes).unwrap();
        self
    }

    fn lines(&self, id: &str, lines: &[Value]) -> &Self {
        self.write(id, lines.iter().map(|line| format!("{line}\n")).collect::<String>().as_bytes())
    }

    /// A talk in the folder `demo`, whose last sign is at `at`.
    fn talk(&self, n: u32, at: i64, lines: &[Value]) -> &Self {
        let folder = self.dir.path().join("PRIV_above").join("demo");
        self.row(&id(n), &in_base(at), &json!([uri(&folder)]).to_string()).lines(&id(n), lines)
    }

    fn read(&self, now: i64) -> Found {
        read(&self.root(), now).unwrap()
    }

    /// The only session there is, as the app has it.
    fn view(&self, now: i64) -> SessionView {
        let mut found = self.read(now);
        assert_eq!(found.sessions.len(), 1);
        found.sessions.remove(0)
    }
}

fn line(kind: &str, at: i64) -> Value {
    json!({
        "step_index": 7, "source": "PRIV_source", "type": kind, "status": "DONE", "created_at": written(at, 'T', "Z"),
        "content": "PRIV_content", "thinking": "PRIV_thinking", "error": "PRIV_error",
        "tool_calls": [{"name": "PRIV_tool_name", "args": {"command": "PRIV_command"}}],
    })
}

fn user(at: i64) -> Value {
    line("USER_INPUT", at)
}

fn answer(at: i64, model: &str) -> Value {
    let mut data = with(line("PLANNER_RESPONSE", at), "model", model.into());
    for (field, count) in [("input_tokens", 10), ("output_tokens", 5), ("cache_read_tokens", 100)] {
        data[field] = count.into();
    }
    data
}

fn with(mut data: Value, field: &str, value: Value) -> Value {
    data[field] = value;
    data
}

fn without(mut data: Value, fields: &[&str]) -> Value {
    fields.iter().for_each(|field| drop(data.as_object_mut().unwrap().remove(*field)));
    data
}

/// These lines after a message of the user.
fn begun(lines: &[Value]) -> Vec<Value> {
    std::iter::once(user(NOW - 9 * MIN)).chain(lines.iter().cloned()).collect()
}

const COUNTS: [&str; 3] = ["input_tokens", "output_tokens", "cache_read_tokens"];
const MODEL: &str = "gemini-3-pro";

fn ask(reader: &mut Antigravity, now: i64) -> Result<Option<Found>, Failure> {
    reader.read(now, Instant::now() + TERM, now + AHEAD, &Config::default())
}

/// The first read of a new reader, through the filter of the app.
fn read(root: &Path, now: i64) -> Result<Found, Failure> {
    let found = ask(&mut Antigravity::at(Some(root.to_owned())), now)?.expect("the first read gives everything");
    let (found, left_out) = Sieve::new(TOOL_ID, "Antigravity").pass(found, now + AHEAD);
    assert_eq!(left_out, 0);
    Ok(found)
}

fn ids(found: &Found) -> Vec<String> {
    let mut ids: Vec<_> = found.sessions.iter().map(|view| view.id.clone()).collect();
    ids.sort_unstable();
    ids
}

fn of(found: &Found, n: u32) -> &SessionView {
    found.sessions.iter().find(|view| view.id == shown_id(n)).unwrap()
}

/// All that a read says, to compare it whole.
fn said(found: &Found) -> String {
    let mut traces: Vec<_> = found.traces.iter().map(|(id, trace)| format!("{id} {:?}", trace.turns)).collect();
    traces.sort_unstable();
    let mut folders: Vec<_> = found.folders.keys().collect();
    folders.sort_unstable();
    format!("{:?} {traces:?} {folders:?}", found.sessions)
}

/// What the tasks ask, over what was found.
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

// ---- it only looks -------------------------------------------------------------------

/// Every file under a folder: its hour, its size and all of its bytes.
fn files(dir: &Path) -> BTreeMap<PathBuf, (SystemTime, u64, Vec<u8>)> {
    let mut all = BTreeMap::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            all.extend(files(&path));
        } else {
            let meta = std::fs::metadata(&path).unwrap();
            let bytes = std::fs::read(&path).unwrap();
            all.insert(path, (meta.modified().unwrap(), meta.len(), bytes));
        }
    }
    all
}

const OWNED: &str = "AGENT_OFFICE_TEST_OWNED_BASE";

/// Not a test: it is the program that has the base open, with the locks of another process. It writes as many times as
/// it is told.
#[test]
fn owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let conn = Connection::open(path).unwrap();
    // any lock is seen at once
    conn.busy_timeout(Duration::ZERO).unwrap();
    let write = "update conversation_summaries set not_fully_idle = not_fully_idle + 1";
    for times in std::io::stdin().lines() {
        let times: u32 = times.unwrap().parse().unwrap();
        let failed = (0..times).filter(|_| conn.execute(write, []).is_err()).count();
        println!("\n= {failed} failed");
    }
}

struct Owner {
    child: Child,
    said: Receiver<String>,
}

impl Owner {
    fn of(home: &Home) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["owner", "--exact", "--nocapture"])
            .env(OWNED, home.root().join("conversation_summaries.db"))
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
        Self { child, said }
    }

    fn write(&mut self, times: u32) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{times}").unwrap();
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A folder with a talk, and its base closed.
fn one_talk() -> Home {
    let mut home = Home::new();
    home.talk(1, NOW, &[user(NOW - MIN), answer(NOW, MODEL)]);
    home.close();
    home
}

#[test]
fn ac25_reading_leaves_no_trace() {
    let home = one_talk();
    let check = |case: &str, count: usize| {
        let before = files(home.dir.path());
        assert_eq!(before.len(), count, "{case}");
        let mut reader = Antigravity::at(Some(home.root()));
        for again in 0..3 {
            // far enough to read again each time
            let found = ask(&mut reader, NOW + again * 20_000).unwrap();
            assert!(again > 0 || found.unwrap().sessions.len() == 1, "{case}");
        }
        assert!(files(home.dir.path()) == before, "{case}");
    };
    // the base and the transcript
    check("closed", 2);
    let mut owner = Owner::of(&home);
    owner.write(1);
    assert_eq!(owner.said.recv_timeout(Duration::from_secs(60)).unwrap(), "0 failed");
    // and the `-wal` and the `-shm`
    check("open somewhere else", 4);
}

#[test]
fn ac25_reading_does_not_stop_its_owner() {
    let home = one_talk();
    let mut owner = Owner::of(&home);
    owner.write(1);
    owner.said.recv_timeout(Duration::from_secs(60)).unwrap();
    owner.write(200);
    let (mut good, mut busy) = (0, 0);
    let said = loop {
        match read(&home.root(), NOW) {
            Ok(found) => good += found.sessions.len(),
            Err(Failure::Busy) => busy += 1,
            Err(why) => panic!("{why:?}"),
        }
        match owner.said.try_recv() {
            Ok(said) => break said,
            Err(TryRecvError::Empty) => {}
            Err(why) => panic!("{why}"),
        }
    };
    assert_eq!(said, "0 failed");
    assert!(good > 0, "{good} good and {busy} busy");
}

// ---- nothing private -----------------------------------------------------------------

#[test]
fn ac26_no_content_leaves_the_reader() {
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW - 5 * MIN), answer(NOW - 4 * MIN, MODEL), line("RUN_COMMAND", NOW - MIN)]);
    // where a name goes, a text or an object; and a type and a state that are texts
    home.talk(2, NOW, &[
        user(NOW - 5 * MIN),
        answer(NOW - 4 * MIN, "PRIV_ a model"),
        with(answer(NOW - 3 * MIN, ""), "model", json!({"id": "PRIV_nested"})),
        with(line("PRIV_type", NOW - MIN), "status", "PRIV_line_status".into()),
    ]);
    home.run(&format!("update conversation_summaries set status = 'PRIV_status', parent_conversation_id = 'PRIV_parent' where conversation_id = '{}'", id(2)));
    home.write(&id(2), b"{\"PRIV_broken\": \n\"PRIV_text\"\n[\"PRIV_list\"]\n");
    let found = home.read(NOW);
    assert_eq!(ids(&found), [shown_id(1), shown_id(2)]);
    let snapshot = snapshot(&found);
    let mut delta = Delta::default();
    for mut view in found.sessions.clone() {
        let agents = std::mem::take(&mut view.agents);
        delta.agents_upserted.extend(agents.into_iter().map(|agent| (view.id.clone(), agent)));
        delta.sessions_upserted.push(view);
    }
    let delta = Book::new(Box::new(LocalDisk), None).apply(delta, &Known(&found), &Dismissals::default(), NOW).unwrap();
    let mut sent = format!("{snapshot:?}{delta:?}{}", said(&found));
    sent += &serde_json::to_string(&snapshot).unwrap();
    sent += &serde_json::to_string(&delta).unwrap();
    assert!(sent.contains(&shown_id(1)) && sent.contains(MODEL));
    assert!(!sent.contains("PRIV"), "{sent}");
    // nor the folder: only its name
    assert_eq!(of(&found, 1).project, "demo");
    assert!(!sent.contains("above") && !sent.contains(home.dir.path().file_name().unwrap().to_str().unwrap()), "{sent}");
}

// ---- tokens and model ------------------------------------------------------------------

#[test]
fn ac31_the_tokens_are_the_ones_of_its_answers() {
    let of = |lines: &[Value]| {
        let home = Home::new();
        home.talk(1, NOW, &begun(lines));
        let view = home.view(NOW);
        let tokens = view.agents[0].tokens;
        assert_eq!((view.counted_tenths, view.tokens_partial), (tokens.counted_tenths(), tokens.partial));
        assert_eq!(tokens.cache_write, 0);
        ([tokens.input, tokens.output, tokens.cache_read, tokens.context], tokens.partial)
    };
    let last = with(with(with(answer(NOW, MODEL), "input_tokens", 7.into()), "output_tokens", 300.into()), "cache_read_tokens", 5_000.into());
    let (one, bare) = (answer(NOW - MIN, MODEL), without(answer(NOW - MIN, MODEL), &COUNTS));
    assert_eq!(of(&[one.clone(), last.clone()]), ([17, 305, 5_100, 5_007], false), "all of them");
    // the steps that are not answers never have them
    assert_eq!(of(&[one.clone(), line("RUN_COMMAND", NOW), last.clone()]), ([17, 305, 5_100, 5_007], false));
    assert_eq!(of(&[bare.clone(), bare.clone()]), ([0, 0, 0, 0], true), "none: no data");
    assert_eq!(of(&[]), ([0, 0, 0, 0], true), "without an answer");
    assert_eq!(of(&[bare, last]), ([7, 300, 5_000, 5_007], true), "a part: at least");
    // one that misses a count, or has something else in its place
    for odd in [without(one.clone(), &COUNTS[1..2]), with(one.clone(), "output_tokens", "5".into()), with(one, "output_tokens", (-5).into())] {
        assert_eq!(of(&[odd]), ([10, 0, 100, 110], true));
    }
}

#[test]
fn ac32_the_model_is_the_one_of_the_last_answer() {
    let of = |lines: &[Value]| {
        let home = Home::new();
        home.talk(1, NOW, &begun(lines));
        home.view(NOW).agents.remove(0).model
    };
    let (first, last) = (answer(NOW - 8 * MIN, "claude-opus-5-5"), answer(NOW - 7 * MIN, MODEL));
    assert_eq!(of(&[first.clone(), last.clone()]).as_deref(), Some(MODEL));
    // one that says no model is not the last that says it
    assert_eq!(of(&[first.clone(), last, without(answer(NOW, ""), &["model"])]).as_deref(), Some(MODEL));
    assert_eq!(of(&[without(first.clone(), &["model"])]), None);
    // one that is not kept is no data, and not the one of before
    for odd in [json!("a name with spaces"), json!("C:/PRIV/model"), json!({"id": "x"}), json!(7), json!("")] {
        assert_eq!(of(&[first.clone(), with(answer(NOW, ""), "model", odd.clone())]), None, "{odd}");
    }
}

// ---- the same files say the same -------------------------------------------------------

#[test]
fn ac33_the_same_files_always_say_the_same() {
    let home = Home::new();
    home.talk(1, NOW - 9 * MIN, &[user(NOW - 9 * MIN)]).talk(2, NOW - 8 * MIN, &[user(NOW - 8 * MIN)]);
    let mut follows = Antigravity::at(Some(home.root()));
    let mut last = said(&ask(&mut follows, NOW).unwrap().unwrap());
    // it grows over what is read of it, with lines that are seen in half
    let mut text = String::new();
    for n in 0..120 {
        let at = NOW - 7 * MIN + n * 1_000;
        let model = if n % 7 < 4 { MODEL } else { "claude-opus-5-5" };
        text += &format!("{}\n", if n % 5 == 0 { user(at) } else { with(answer(at, model), "content", "x".repeat(50_000).into()) });
    }
    assert!(text.len() > 4 << 20);
    for part in text.as_bytes().chunks(700_001) {
        home.write(&id(1), part);
        if let Some(found) = ask(&mut follows, NOW).unwrap() {
            last = said(&found);
        }
        assert!(last == said(&ask(&mut Antigravity::at(Some(home.root())), NOW).unwrap().unwrap()));
    }
    assert!(last.matches("Turn {").count() > 10);
    assert!(of(&home.read(NOW), 1).tokens_partial, "its beginning was not read");
    // nothing new, also when it reads again
    for later in [0, 2_000, 20_000] {
        assert!(ask(&mut follows, NOW + later).unwrap().is_none(), "{later}");
    }
    // one that was written again from its beginning
    std::fs::remove_file(home.transcript(&id(1))).unwrap();
    home.lines(&id(1), &[user(NOW - MIN), answer(NOW - MIN, MODEL)]);
    let again = said(&ask(&mut follows, NOW).unwrap().unwrap());
    assert!(again == said(&ask(&mut Antigravity::at(Some(home.root())), NOW).unwrap().unwrap()));
}

// ---- shapes that it does not know --------------------------------------------------------

#[test]
fn ac34_the_shape_is_judged_by_all_of_it() {
    let why = |home: &Home| read(&home.root(), NOW).err();
    let two = || {
        let home = Home::new();
        home.talk(1, NOW, &[user(NOW)]).talk(2, NOW, &[user(NOW)]);
        home
    };
    // the rows: all of them, and one
    for change in ["last_modified_time = '1797978753'", "last_modified_time = 1797978753000", "last_modified_time = null", "conversation_id = 'x' || rowid"] {
        let home = two();
        home.run(&format!("update conversation_summaries set {change}"));
        assert_eq!(why(&home), Some(Failure::Unknown), "{change}");
        let home = two();
        home.run(&format!("update conversation_summaries set {change} where conversation_id = '{}'", id(1)));
        assert_eq!(ids(&home.read(NOW)), [shown_id(2)], "{change}");
    }
    // the lines
    let other_type = [with(user(NOW), "type", "user_message".into())];
    let other_hour = [with(user(NOW), "created_at", NOW.into())];
    for lines in [&other_type, &other_hour] {
        let home = Home::new();
        home.talk(1, NOW, lines).talk(2, NOW, lines);
        assert_eq!(why(&home), Some(Failure::Unknown), "{lines:?}");
        home.talk(3, NOW, &[user(NOW)]);
        assert_eq!(ids(&home.read(NOW)), [shown_id(3)]);
    }
    // what Antigravity writes for itself says nothing of the shape: a new talk may have only that
    let inner = ["CONVERSATION_HISTORY", "CHECKPOINT", "SYSTEM_MESSAGE", "EPHEMERAL_MESSAGE"].map(|kind| line(kind, NOW));
    for one in &inner {
        let home = Home::new();
        home.talk(1, NOW, std::slice::from_ref(one));
        assert!(home.read(NOW).sessions.is_empty(), "{one}");
        // and it does not hide that the message of the user has another name
        home.lines(&id(1), &other_type);
        assert_eq!(why(&home), Some(Failure::Unknown), "{one}");
    }
    // a table or a column that is looked at
    for change in ["rename to summaries", "rename column workspace_uris to folders", "rename column nesting_depth to depth"] {
        let home = two();
        home.run(&format!("alter table conversation_summaries {change}"));
        assert_eq!(why(&home), Some(Failure::Unknown), "{change}");
    }
    // something new, and something that nobody asks for, are no failure
    let home = two();
    home.run("alter table conversation_summaries add column more text; alter table conversation_summaries drop column title");
    home.lines(&id(1), &[with(line("SOMETHING_NEW", NOW), "more", json!([1]))]);
    let found = home.read(NOW);
    assert_eq!(ids(&found), [shown_id(1), shown_id(2)]);
    // nor is that nobody used it yet
    assert!(Home::new().read(NOW).sessions.is_empty());
}

#[test]
fn a_base_that_cannot_be_read_says_why() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(ask(&mut Antigravity::at(None), NOW).err(), Some(Failure::Absent));
    assert_eq!(read(&dir.path().join("antigravity"), NOW).err(), Some(Failure::Absent));
    assert_eq!(read(dir.path(), NOW).err(), Some(Failure::Absent));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "nothing is made");
    for (base, why) in [("this is no base".repeat(1_000), Failure::Damaged), (String::new(), Failure::Unknown)] {
        std::fs::write(dir.path().join("conversation_summaries.db"), base).unwrap();
        assert_eq!(read(dir.path(), NOW).err(), Some(why));
    }
}

#[test]
fn everything_is_given_again_after_a_failure() {
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW)]);
    let mut reader = Antigravity::at(Some(home.root()));
    let first = said(&ask(&mut reader, NOW).unwrap().unwrap());
    assert!(ask(&mut reader, NOW).unwrap().is_none());
    let late = reader.read(NOW, Instant::now(), NOW + AHEAD, &Config::default());
    assert_eq!(late.err(), Some(Failure::Slow));
    assert!(said(&ask(&mut reader, NOW).unwrap().unwrap()) == first);
}

// ---- files that are wrong ------------------------------------------------------------------

#[test]
fn ac35_a_bad_file_does_not_spoil_the_others() {
    let home = Home::new();
    let good = [user(NOW - 2 * MIN), answer(NOW - MIN, MODEL)];
    for n in 1..=8 {
        home.talk(n, NOW, &good);
    }
    // 1 is as it should be; 2 has no transcript
    std::fs::remove_file(home.transcript(&id(2))).unwrap();
    // 3 is being written
    home.write(&id(3), &answer(NOW, "claude-opus-5-5").to_string().as_bytes()[..60]);
    // 4 has bytes that are no text where one is looked at, and a line that is no JSON
    home.write(&id(4), b"{\"type\": \"PLANNER_RESPONSE\", \"created_at\": \"\xff\xfe\"}\n\xff\n");
    // 5 has a line that is too long, and goes on
    home.lines(&id(5), &[with(answer(NOW, "claude-opus-5-5"), "content", "x".repeat(2 << 20).into()), line("RUN_COMMAND", NOW)]);
    // 6 is too long: its first model and its message of the user are left behind
    std::fs::remove_file(home.transcript(&id(6))).unwrap();
    let long = |n: i64| with(answer(NOW - 9 * MIN + n, if n < 10 { "claude-opus-5-5" } else { MODEL }), "content", "x".repeat(60_000).into());
    home.lines(&id(6), &(0..101).map(long).collect::<Vec<_>>());
    assert!(std::fs::metadata(home.transcript(&id(6))).unwrap().len() > 6_000_000);
    // 7 is empty, and 8 is a folder
    std::fs::write(home.transcript(&id(7)), "").unwrap();
    std::fs::remove_file(home.transcript(&id(8))).unwrap();
    std::fs::create_dir(home.transcript(&id(8))).unwrap();

    let found = home.read(NOW);
    assert_eq!((ids(&found), found.unread), ([1, 3, 4, 5, 6].map(shown_id).to_vec(), 2), "2 and 8 have no file");
    for (n, partial) in [(1, false), (3, true), (4, true), (5, true)] {
        let view = of(&found, n);
        let main = &view.agents[0];
        assert_eq!((main.model.as_deref(), main.tokens.input, view.tokens_partial), (Some(MODEL), 10, partial), "{n}");
        assert_eq!((view.started_at, view.last_activity_at), (NOW - 2 * MIN, NOW), "{n}");
    }
    let long = of(&found, 6);
    let answers = long.agents[0].tokens.input / 10;
    assert!(long.tokens_partial && (60..=70).contains(&answers), "{answers}");
    assert_eq!(long.agents[0].model.as_deref(), Some(MODEL));
    // the rest of the line arrives
    home.write(&id(3), &[&answer(NOW, "claude-opus-5-5").to_string().as_bytes()[60..], b"\n"].concat());
    let found = home.read(NOW);
    let main = &of(&found, 3).agents[0];
    assert_eq!((main.model.as_deref(), main.tokens.input, main.tokens.partial), (Some("claude-opus-5-5"), 20, false));
}

/// It counts as soon as it is whole. Until then only the tokens say that something is missing.
#[test]
fn a_last_line_without_its_end() {
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW - 2 * MIN), answer(NOW - MIN, MODEL)]);
    let mut reader = Antigravity::at(Some(home.root()));
    let mut after = |part: &[u8]| {
        home.write(&id(1), part);
        let found = ask(&mut reader, NOW).unwrap()?;
        let tokens = found.sessions[0].agents[0].tokens;
        Some((tokens.input, tokens.partial, format!("{:?}", found.traces[&shown_id(1)].turns)))
    };
    let first = after(b"").unwrap();
    assert_eq!((first.0, first.1), (10, false));
    let last = answer(NOW, MODEL).to_string();
    let (one, other) = last.as_bytes().split_at(last.len() - 1);
    assert_eq!(after(one), Some((10, true, first.2)));
    let whole = after(other).unwrap();
    assert_eq!((whole.0, whole.1), (20, false));
    assert_eq!(after(b"\n"), None, "its end says nothing new");
}

/// The newest ones stay. All of them are tiny, so even the longest of these files is read whole.
#[test]
fn a_transcript_with_too_many_steps_is_cut() {
    let small = format!(
        "{{\"type\":\"PLANNER_RESPONSE\",\"created_at\":\"{}\",\"input_tokens\":1,\"output_tokens\":1,\"cache_read_tokens\":1}}\n",
        written(NOW - MIN, 'T', "Z")
    );
    for (answers, input, partial) in [(8_191, 8_191 + 9, false), (8_192, 8_191 + 10, true), (20_000, 8_191 + 10, true)] {
        let home = Home::new();
        // the user, all of the small ones but the last, and one of 10
        home.talk(1, NOW, &[user(NOW - 2 * MIN)]).write(&id(1), small.repeat(answers - 1).as_bytes()).lines(&id(1), &[answer(NOW, MODEL)]);
        let main = home.view(NOW).agents.remove(0);
        assert_eq!((main.tokens.input, main.tokens.partial, main.model.as_deref()), (input, partial, Some(MODEL)), "{answers}");
    }
}

/// Another program may have it for a moment. What it said is kept for a minute, and then it is one more without data.
#[cfg(windows)]
#[test]
fn a_transcript_that_somebody_has_is_kept_for_a_while() {
    use std::os::windows::fs::OpenOptionsExt;
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW - MIN), answer(NOW, MODEL)]).talk(2, NOW, &[user(NOW)]);
    // it has something new, and nobody else can open it
    let hold = || {
        home.lines(&id(1), &[answer(NOW, MODEL)]);
        std::fs::OpenOptions::new().read(true).share_mode(0).open(home.transcript(&id(1))).unwrap()
    };
    let mut reader = Antigravity::at(Some(home.root()));
    let mut after = |ms: i64| {
        let found = ask(&mut reader, NOW + ms).unwrap()?;
        let input = found.sessions.iter().find(|view| view.id == shown_id(1)).map(|view| view.agents[0].tokens.input);
        Some((input, found.sessions.len(), found.unread))
    };
    assert_eq!(after(0), Some((Some(10), 2, 0)));
    let held = hold();
    assert_eq!([2_000, 30_000, 61_000].map(&mut after), [None, None, None], "nothing is lost");
    assert_eq!([62_000, 64_000].map(&mut after), [Some((None, 1, 1)), None]);
    // one that never read it has nothing to keep
    let new = home.read(NOW);
    assert_eq!((ids(&new), new.unread), (vec![shown_id(2)], 1));
    drop(held);
    assert_eq!(after(66_000), Some((Some(20), 2, 0)));
    // the next time has a minute of its own
    let held = hold();
    assert_eq!([100_000, 159_000].map(&mut after), [None, None]);
    drop(held);
    assert_eq!(after(161_000), Some((Some(30), 2, 0)));
}

/// The `-wal` that a fallen owner left is gone over whole each time, so without changes it is read less often.
#[test]
fn a_big_wal_that_does_not_change_is_not_read_so_often() {
    // without talks, only reading the base takes from its term
    let home = Home::new();
    let reads = |after: i64| {
        let mut reader = Antigravity::at(Some(home.root()));
        ask(&mut reader, NOW).unwrap();
        let then = reader.read(NOW + after, Instant::now(), NOW + after + AHEAD, &Config::default());
        then.err() == Some(Failure::Slow)
    };
    home.run("pragma wal_autocheckpoint = 0");
    assert_eq!([14_000, 16_000].map(reads), [false, true]);
    home.run("insert into conversation_search values (hex(zeroblob(10000000)))");
    assert_eq!([16_000, 119_000, 121_000].map(reads), [false, false, true]);
}

/// It is no failure, and it is counted: if Antigravity moves them, the log says it.
#[test]
fn talks_without_a_transcript_are_counted() {
    let home = Home::new();
    for n in 1..=3 {
        home.row(&id(n), &in_base(NOW), "[]");
    }
    // an old one would not be shown either way, and of a wrong hour nobody knows
    home.row(&id(4), &in_base(NOW - DAY), "[]").row(&id(5), &in_base(NOW + DAY), "[]");
    let mut reader = Antigravity::at(Some(home.root()));
    let mut next = || ask(&mut reader, NOW).unwrap().map(|found| (ids(&found), found.unread));
    assert_eq!(next(), Some((vec![], 3)), "none of them has it");
    assert_eq!(next(), None);
    // they appear
    home.lines(&id(1), &[user(NOW)]).lines(&id(2), &[user(NOW)]);
    let both = vec![shown_id(1), shown_id(2)];
    assert_eq!(next(), Some((both.clone(), 1)), "one among good ones");
    // it has nothing to show, so only the count changes
    home.lines(&id(3), &[line("CHECKPOINT", NOW)]);
    assert_eq!(next(), Some((both.clone(), 0)));
    home.row(&id(6), &in_base(NOW), "[]");
    assert_eq!(next(), Some((both, 1)));
    assert_eq!(home.read(NOW).unread, 1, "it goes through the filter of the app");
}

/// A text that is too long stops neither the query nor the others.
#[test]
fn huge_values_in_the_base_are_skipped() {
    let home = Home::new();
    for n in 1..=5 {
        home.talk(n, NOW, &[user(NOW)]);
    }
    for (n, column) in [(1, "conversation_id"), (2, "last_modified_time"), (3, "workspace_uris"), (4, "title")] {
        home.run(&format!("update conversation_summaries set {column} = hex(zeroblob(3000000)) where conversation_id = '{}'", id(n)));
    }
    let found = home.read(NOW);
    assert_eq!(ids(&found), [3, 4, 5].map(shown_id));
    assert!(!found.folders.contains_key(&shown_id(3)) && found.folders.contains_key(&shown_id(4)));
}

/// Windows would lead both to the same file.
#[test]
fn two_ids_that_differ_in_their_case_are_not_two_talks() {
    let home = Home::new();
    home.talk(0xab, NOW, &[user(NOW - MIN), answer(NOW, MODEL)]).row(&id(0xab).to_uppercase(), &in_base(NOW), "[]");
    let found = home.read(NOW);
    assert_eq!((ids(&found), found.unread), (vec![shown_id(0xab)], 0));
}

/// The latest ones are chosen by an hour that is right.
#[test]
fn a_wrong_hour_takes_the_room_of_nobody() {
    let home = Home::new();
    home.run("begin");
    home.talk(1, NOW, &[user(NOW)]);
    for n in 2..700 {
        home.row(&id(n), if n < 600 { "zzz" } else { "2026-13-41 99:99:99Z" }, "[]");
    }
    // these are read, and what is wrong is only their hour in the list
    for n in 700..800 {
        home.talk(n, NOW + DAY, &[user(NOW - MIN)]);
    }
    home.run("commit");
    let found = home.read(NOW);
    assert_eq!((found.sessions.len(), of(&found, 1).last_activity_at), (64, NOW));
    assert!(found.sessions.iter().all(|view| view.last_activity_at <= NOW));
}

// ---- nothing out of its folder -----------------------------------------------------------

fn link_dir(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        // a junction needs no privilege
        let done = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/j"]).arg(link).arg(target).output().unwrap();
        assert!(done.status.success());
    }
}

#[test]
fn ac36_nothing_out_of_its_folder_is_opened() {
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW)]);
    // a transcript that would be shown, where each id would lead to
    let outside = |folder: &Path| {
        let logs = folder.join(".system_generated").join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("transcript.jsonl"), format!("{}\n", user(NOW))).unwrap();
    };
    // as long as a right one
    let name = format!("{:a<30}", "outside-");
    outside(&home.dir.path().join(&name));
    for up in [format!("../../{name}"), format!("..\\..\\{name}")] {
        assert_eq!(up.len(), 36);
        home.row(&up, &in_base(NOW), "[]");
    }
    let full = home.dir.path().join("full");
    outside(&full);
    home.row(full.to_str().unwrap(), &in_base(NOW), "[]");
    for odd in ["11111111-1111-4111-8111-11111111:111", "11111111-1111-4111-8111-11111111111", "11111111111141118111111111111111", "", "."] {
        home.row(odd, &in_base(NOW), "[]");
    }
    // the folder of a talk is a link
    home.row(&id(2), &in_base(NOW), "[]");
    link_dir(&full, &home.root().join("brain").join(id(2)));
    assert!(home.transcript(&id(2)).exists());
    let found = home.read(NOW);
    assert_eq!((ids(&found), found.unread), (vec![shown_id(1)], 1));
}

#[test]
fn ac36_a_folder_that_is_not_of_a_drive_is_none() {
    let home = Home::new();
    let folders = [
        (json!(["file:///C:/inventado/mi%20demo", "file:///D:/otra"]), Some("mi demo")),
        (json!(["file:///c%3A/inventado/a%C3%B1o"]), Some("año")),
        (json!(["file://server/share/demo"]), None),
        (json!(["file:////server/share/demo"]), None),
        (json!(["file:///C:/inventado/%2e%2e/demo"]), None),
        (json!(["file:///C:/inventado/%ff"]), None),
        (json!(["file:///C:/inventado/%0ademo"]), None),
        (json!(["file:///home/demo", "file:///C:/inventado/demo"]), None),
        (json!([]), None),
        (json!("PRIV_ a text"), None),
    ];
    for (n, (uris, _)) in (1..).zip(&folders) {
        home.row(&id(n), &in_base(NOW), &uris.to_string()).lines(&id(n), &[user(NOW)]);
    }
    let found = home.read(NOW);
    assert_eq!(found.sessions.len(), folders.len());
    for (n, (uris, name)) in (1..).zip(&folders) {
        assert_eq!(found.folders.contains_key(&shown_id(n)), name.is_some(), "{uris}");
        assert_eq!(of(&found, n).project, name.unwrap_or("Antigravity"), "{uris}");
    }
}

// ---- its term ------------------------------------------------------------------------------

/// The most that it can find. What does not fit is of the oldest ones, and they say that something is missing.
#[test]
fn ac37_it_is_back_by_its_term() {
    let home = Home::new();
    let one = format!("{}\n", with(answer(NOW - 5 * MIN, MODEL), "content", "x".repeat(6_000).into()));
    let full = home.dir.path().join("full.jsonl");
    std::fs::write(&full, format!("{}\n{}", user(NOW - 6 * MIN), one.repeat((4 << 20) / one.len() - 1))).unwrap();
    let size = std::fs::metadata(&full).unwrap().len();
    assert!(size <= 4 << 20 && size * 17 > 64 << 20);
    home.run("begin");
    for n in 0..64 {
        home.row(&id(n), &in_base(NOW - i64::from(n) * 1_000), "[]");
        std::fs::create_dir_all(home.transcript(&id(n)).parent().unwrap()).unwrap();
        // the same bytes, without 256 MB of disk
        std::fs::hard_link(&full, home.transcript(&id(n))).unwrap();
    }
    home.run("commit");
    let mut reader = Antigravity::at(Some(home.root()));
    let mut reads = 0;
    let found = loop {
        reads += 1;
        assert!(reads < 100, "it always begins again");
        let start = Instant::now();
        let read = ask(&mut reader, NOW);
        let took = start.elapsed();
        println!("read {reads}: {took:?}");
        // it ends on its own, or as soon as its term does
        assert!(took < TERM + Duration::from_millis(500), "{took:?}");
        match read {
            Ok(found) => break found.unwrap(),
            Err(why) => assert_eq!(why, Failure::Slow),
        }
    };
    // the ones that did not fit have their file
    assert_eq!((found.sessions.len(), found.unread), (64, 0));
    for n in 0..64 {
        let main = &of(&found, n).agents[0];
        assert_eq!((main.model.is_some(), main.tokens.partial), (n < 16, n >= 16), "{n}");
    }
    let late = Antigravity::at(Some(home.root())).read(NOW, Instant::now(), NOW + AHEAD, &Config::default());
    assert_eq!(late.err(), Some(Failure::Slow));
}

// ---- what it does is not known ---------------------------------------------------------------

/// Whatever Antigravity writes, nobody works, waits, asks nor finished.
#[test]
fn no_data_gives_a_status() {
    let tool = |name: &str, status: &str| {
        let calls = json!([{"name": name, "args": {}}]);
        with(with(answer(NOW - 1_000, MODEL), "tool_calls", calls), "status", status.into())
    };
    let lasts = [
        user(NOW - 1_000),
        answer(NOW - 1_000, MODEL),
        with(line("RUN_COMMAND", NOW - 1_000), "status", "RUNNING".into()),
        with(line("ERROR_MESSAGE", NOW - 1_000), "status", "ERROR".into()),
        with(line("ASK_QUESTION", NOW - 1_000), "status", "WAITING".into()),
        tool("run_command", "RUNNING"),
        // the name of a tool that the app does show
        tool("bash", "RUNNING"),
        tool("ask_question", "WAITING"),
    ];
    for last in &lasts {
        for status in ["RUNNING", "BUSY", "CANCELING", "IDLE"] {
            for (not_fully_idle, killed) in [(0, 0), (1, 0), (0, 1)] {
                let home = Home::new();
                home.talk(1, NOW, &[user(NOW - 3 * MIN), answer(NOW - 2 * MIN, MODEL), last.clone()]);
                home.run(&format!(
                    "update conversation_summaries set status = 'CASCADE_RUN_STATUS_{status}', not_fully_idle = {not_fully_idle}, killed = {killed}"
                ));
                let case = format!("{status} {not_fully_idle} {killed} {last}");
                let raw = ask(&mut Antigravity::at(Some(home.root())), NOW).unwrap().unwrap();
                for found in [raw, home.read(NOW), home.read(NOW + 20 * MIN)] {
                    let snapshot = snapshot(&found);
                    let view = &snapshot.sessions[0];
                    assert_eq!(view.tool.informs, [Informs::Tokens, Informs::Model]);
                    assert_eq!((view.status, view.wait, view.wait_detail.is_none()), (SessionStatus::Idle, None, true), "{case}");
                    assert_eq!(view.agents.len(), 1);
                    let main = &view.agents[0];
                    assert_eq!((main.activity, main.tool_name.as_deref(), main.target.as_deref()), (Activity::Sleeping, None, None), "{case}");
                    // a leg that goes on would say that it works
                    let legs = &snapshot.places[0].legs;
                    assert!(!legs.is_empty() && legs.iter().all(|leg| leg.ended_at.is_some()), "{case}");
                }
            }
        }
    }
}

/// Another session, of Claude, in the same folder: it works since two minutes ago.
#[cfg(windows)]
fn with_claude(mut found: Found, folder: &Path) -> Found {
    let claude = "207bc342-2222-4222-8222-222222222222";
    let mut other = found.sessions[0].clone();
    (other.id, other.tool) = (claude.into(), ToolView::new("claude", "Claude", &[Informs::Status]));
    (other.started_at, other.last_activity_at, other.status) = (NOW - 2 * MIN, NOW, SessionStatus::Working);
    other.agents[0].activity = Activity::Running;
    let mut turns = Turns::default();
    turns.ask(NOW - 2 * MIN);
    turns.answer(NOW - MIN, Some("claude-opus-5-5"));
    found.sessions.push(other);
    found.folders.insert(claude.into(), Folder::new(folder.to_str().unwrap()).unwrap());
    found.traces.insert(claude.into(), Trace { turns: Some(turns), ..Trace::default() });
    found
}

/// A linked worktree of the project `repo`.
#[cfg(windows)]
fn worktree(home: &Home) -> PathBuf {
    let tree = home.dir.path().join("mi relevo");
    std::fs::create_dir(&tree).unwrap();
    std::fs::write(tree.join(".git"), "gitdir: ../repo/.git/worktrees/relevo\n").unwrap();
    tree
}

#[cfg(windows)]
#[test]
fn a_talk_goes_in_its_task_and_its_project() {
    let home = Home::new();
    let tree = worktree(&home);
    let inside = tree.join("src");
    std::fs::create_dir(&inside).unwrap();
    let uris = json!([uri(&inside), "file:///C:/otra"]).to_string();
    home.row(&id(1), &in_base(NOW), &uris).lines(&id(1), &[
        user(NOW - 9 * MIN),
        answer(NOW - 8 * MIN, MODEL),
        user(NOW - 7 * MIN),
        answer(NOW - 6 * MIN, "claude-opus-5-5"),
        answer(NOW - 5 * MIN, "claude-opus-5-5"),
    ]);
    let found = home.read(NOW);
    let view = &found.sessions[0];
    assert_eq!((view.tool.id.as_str(), view.tool.label.as_str(), view.title.as_str()), ("antigravity", "Antigravity", "Antigravity"));
    assert_eq!((view.project.as_str(), view.started_at, view.last_activity_at), ("src", NOW - 9 * MIN, NOW));
    let snapshot = snapshot(&with_claude(found, &tree));
    assert_eq!(snapshot.places.len(), 1, "a single task");
    let place = &snapshot.places[0];
    assert!(place.id.starts_with("task:") && snapshot.sessions.iter().all(|view| view.place_id.as_ref() == Some(&place.id)));
    assert_eq!((place.name.as_deref(), place.project.as_ref().unwrap().name.as_str()), (Some("mi relevo"), "repo"));
    let legs: Vec<_> = place.legs.iter().map(|leg| (leg.tool.label.as_str(), leg.model.as_deref().unwrap(), leg.started_at, leg.ended_at)).collect();
    assert_eq!(legs, [
        ("Antigravity", MODEL, NOW - 9 * MIN, Some(NOW - 8 * MIN)),
        ("Antigravity", "claude-opus-5-5", NOW - 7 * MIN, Some(NOW - 5 * MIN)),
        ("Claude", "claude-opus-5-5", NOW - 2 * MIN, None),
    ]);
}

/// Nobody knows whether a turn goes on, so whoever works now in the same folder has the task.
#[cfg(windows)]
#[test]
fn a_turn_without_an_end_does_not_keep_the_task() {
    for lines in [
        vec![user(NOW - 4 * MIN)],
        vec![user(NOW - 4 * MIN), answer(NOW - 3 * MIN, MODEL)],
        vec![user(NOW - 4 * MIN), answer(NOW - 3 * MIN, MODEL), with(line("RUN_COMMAND", NOW), "status", "RUNNING".into())],
        // it asked for more after the other one began
        vec![user(NOW - 4 * MIN), answer(NOW - 3 * MIN, MODEL), user(NOW - 1_000)],
        vec![user(NOW - 4 * MIN), answer(NOW - 3 * MIN, MODEL), user(NOW - 1_000), answer(NOW, MODEL)],
    ] {
        let home = Home::new();
        let tree = worktree(&home);
        home.row(&id(1), &in_base(NOW), &json!([uri(&tree)]).to_string()).lines(&id(1), &lines);
        home.run("update conversation_summaries set status = 'CASCADE_RUN_STATUS_RUNNING'");
        let snapshot = snapshot(&with_claude(home.read(NOW), &tree));
        assert_eq!(snapshot.places.len(), 1);
        assert_eq!(snapshot.places[0].holder_id, "207bc342-2222-4222-8222-222222222222", "{lines:?}");
    }
}

// ---- which ones are shown ----------------------------------------------------------------------

#[test]
fn a_talk_that_another_one_launched_is_not_shown() {
    let home = Home::new();
    for (n, parent, depth) in [(1, "null", "0"), (2, "'x'", "1"), (3, "'x'", "2"), (4, "''", "1"), (5, "'x'", "0"), (6, "'x'", "null")] {
        home.talk(n, NOW, &[user(NOW)]);
        home.run(&format!("update conversation_summaries set parent_conversation_id = {parent}, nesting_depth = {depth} where conversation_id = '{}'", id(n)));
    }
    assert_eq!(ids(&home.read(NOW)), [1, 4, 5, 6].map(shown_id));
}

#[test]
fn only_talks_with_something_new_are_shown() {
    let home = Home::new();
    // the terms of Codex: an hour until it is old, and half more
    for (n, last) in [(1, NOW - 89 * MIN), (2, NOW - 91 * MIN)] {
        home.talk(n, last, &[user(last)]);
    }
    // the hour of the list is old, and its transcript goes on
    home.talk(3, NOW - DAY, &[user(NOW - DAY), answer(NOW - MIN, MODEL)]);
    // nobody said anything in it
    home.talk(4, NOW, &[line("CHECKPOINT", NOW)]);
    // an hour of a line is wrong
    home.talk(5, NOW - MIN, &[user(NOW - 2 * MIN), answer(NOW + DAY, MODEL)]);
    let mut reader = Antigravity::at(Some(home.root()));
    let found = ask(&mut reader, NOW).unwrap().unwrap();
    let last: HashMap<_, _> = found.sessions.iter().map(|view| (view.id.clone(), view.last_activity_at)).collect();
    assert_eq!(last, HashMap::from([(shown_id(1), NOW - 89 * MIN), (shown_id(3), NOW - MIN), (shown_id(5), NOW - MIN)]));
    // and time alone takes one out
    let later = ask(&mut reader, NOW + 2 * MIN).unwrap().unwrap();
    assert_eq!(ids(&later), [shown_id(3), shown_id(5)]);
}
