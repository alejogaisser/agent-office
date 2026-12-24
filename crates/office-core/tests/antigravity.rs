//! The reader of Antigravity over invented files (docs/plan/mas-ias-antigravity.md). Nothing here looks at the folder of
//! this user: every path is one of a temporary folder. What the reader finds goes through its `Sieve`, as in the app.
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns};
use office_core::readers::antigravity::{Antigravity, TOOL_ID};
use office_core::readers::{Failure, Found, Reader, Sieve};
use office_core::{
    Activity, AgentView, Config, Delta, Dismissals, Informs, SessionStatus, SessionView, Snapshot, ToolView, WaitReason,
};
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
/// What a read has here. The app gives 5 s, and nothing of what is seen here goes by them: a computer that is busy may
/// need more.
const TERM: Duration = Duration::from_secs(60);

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

const STEPS: &str = "
    pragma journal_mode = wal;
    create table steps (
        idx integer primary key, step_type integer, status integer, tries integer default 0,
        step_payload blob default 'PRIV_step_payload', error_details blob default 'PRIV_error_details'
    );
    create table trajectory_metadata_blob (data blob);
    insert into trajectory_metadata_blob values ('PRIV_trajectory');
";

/// To make invented data: it does not wait for the disk, which in some computers takes most of the time of a test. The
/// owners that write while somebody reads open their bases as any other program.
fn making(path: impl AsRef<Path>) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch("pragma synchronous = off").unwrap();
    conn
}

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
        let conn = making(dir.path().join("antigravity").join("conversation_summaries.db"));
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

    /// Another talk launched it.
    fn child(&self, n: u32, parent: u32, at: i64, lines: &[Value]) -> &Self {
        self.talk(n, at, lines);
        let sql = "update conversation_summaries set parent_conversation_id = ?1, nesting_depth = 1 where conversation_id = ?2";
        self.conn().execute(sql, params![id(parent), id(n)]).unwrap();
        self
    }

    /// What the list says that a talk does, and since when.
    fn says(&self, n: u32, run: &str, at: i64) -> &Self {
        let sql = "update conversation_summaries set status = ?1, last_modified_time = ?2 where conversation_id = ?3";
        self.conn().execute(sql, params![format!("CASCADE_RUN_STATUS_{run}"), in_base(at), id(n)]).unwrap();
        self
    }

    /// The base of the steps of a talk.
    fn base(&self, n: u32) -> PathBuf {
        self.root().join("conversations").join(format!("{}.db", id(n)))
    }

    /// The list, and the steps of the first talk.
    fn bases(&self) -> [PathBuf; 2] {
        [self.root().join("conversation_summaries.db"), self.base(1)]
    }

    /// These are its steps from now on: `idx`, `step_type` and `status`. Its base is left closed.
    fn steps(&self, n: u32, steps: &[[i64; 3]]) -> &Self {
        std::fs::create_dir_all(self.root().join("conversations")).unwrap();
        // it may be one that was broken on purpose
        let _ = std::fs::remove_file(self.base(n));
        let conn = making(self.base(n));
        conn.execute_batch(STEPS).unwrap();
        conn.execute_batch("begin").unwrap();
        for step in steps {
            conn.execute("insert into steps (idx, step_type, status) values (?1, ?2, ?3)", *step).unwrap();
        }
        conn.execute_batch("commit").unwrap();
        conn.close().unwrap();
        self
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

/// Not a test: it is the program that has the base open, with the locks of another process. It writes as many times as
/// it is told.
#[test]
fn owner() {
    let Some(path) = std::env::var_os(OWNED) else { return };
    let of_steps = Path::new(&path).file_name() != Some("conversation_summaries.db".as_ref());
    let conn = Connection::open(path).unwrap();
    // any lock is seen at once
    conn.busy_timeout(Duration::ZERO).unwrap();
    let write = if of_steps { "update steps set tries = tries + 1" } else { "update conversation_summaries set not_fully_idle = not_fully_idle + 1" };
    for times in std::io::stdin().lines() {
        let times: u32 = times.unwrap().parse().unwrap();
        println!("\n= {}", writes(&conn, write, times));
    }
}

struct Owner {
    child: Child,
    said: Receiver<String>,
}

impl Owner {
    fn of(base: &Path) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["owner", "--exact", "--nocapture"])
            .env(OWNED, base)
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

/// A folder with a talk, and its bases closed.
fn one_talk() -> Home {
    let mut home = Home::new();
    home.talk(1, NOW, &[step(0, user(NOW - MIN), &[]), step(1, answer(NOW, MODEL), &[])]).steps(1, &[[0, USER, DONE], [1, ANSWER, DONE]]);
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
            assert!(again > 0 || found.unwrap().sessions[0].wait.is_some(), "{case}");
        }
        assert!(files(home.dir.path()) == before, "{case}");
    };
    // the two bases and the transcript
    check("closed", 3);
    let owners = home.bases().map(|base| {
        let mut owner = Owner::of(&base);
        owner.write(1);
        assert_eq!(owner.said.recv_timeout(Duration::from_secs(60)).unwrap(), "0 failed");
        owner
    });
    // and the `-wal` and the `-shm` of each one
    check("open somewhere else", 7);
    drop(owners);
}

#[test]
fn ac25_reading_does_not_stop_its_owner() {
    for which in 0..2 {
        let home = one_talk();
        let mut owner = Owner::of(&home.bases()[which]);
        owner.write(1);
        owner.said.recv_timeout(Duration::from_secs(60)).unwrap();
        owner.write(200);
        let (mut good, mut busy) = (0, 0);
        // it does not stop writing until it was read many times
        loop {
            // a new reader has nothing from before. Without the steps, which fail by themselves, nobody is waited for
            match ask(&mut Antigravity::at(Some(home.root())), NOW) {
                Ok(found) if found.as_ref().unwrap().sessions[0].wait.is_some() => good += 1,
                Ok(_) | Err(Failure::Busy) => busy += 1,
                Err(why) => panic!("{why:?}"),
            }
            match owner.said.try_recv() {
                Ok(said) => {
                    assert_eq!(said, "0 failed", "{good} good and {busy} busy");
                    if good >= 20 {
                        break;
                    }
                    assert!(good + busy < 200, "{good} good and {busy} busy");
                    owner.write(200);
                }
                Err(TryRecvError::Empty) => {}
                Err(why) => panic!("{why}"),
            }
        }
        assert_eq!(home.read(NOW).sessions[0].wait.map(|wait| wait.since), Some(NOW), "{busy} busy");
    }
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
    // one that runs a tool with a private name, one that asks something, and a subagent
    home.talk(3, NOW, &[step(0, user(NOW), &[]), step(1, answer(NOW, MODEL), &["PRIV_tool_name"])]).says(3, "RUNNING", NOW);
    home.talk(4, NOW, &[step(0, user(NOW), &[]), step(1, answer(NOW, MODEL), &["ask_question"])]).says(4, "RUNNING", NOW);
    home.child(5, 4, NOW, &[step(0, answer(NOW, MODEL), &["PRIV_tool_name"])]);
    for n in 1..=5 {
        home.steps(n, &[[0, USER, DONE], [1, ANSWER, DONE], [2, TOOL, WAITING]]);
    }
    let found = home.read(NOW);
    assert_eq!((seen(of(&found, 3)).2, seen(of(&found, 4))), (Activity::Tool, ASKING));
    assert_eq!(ids(&found), [1, 2, 3, 4].map(shown_id));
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
    // what a talk does is said with another word: of one, only that is not known
    for change in ["status = 'PRIV_status'", "status = null", "status = ''", "status = 7"] {
        let home = two();
        home.run(&format!("update conversation_summaries set {change}"));
        assert_eq!(why(&home), Some(Failure::Unknown), "{change}");
        home.says(2, "RUNNING", NOW);
        let found = home.read(NOW);
        assert_eq!([1, 2].map(|n| seen(of(&found, n))), [AT_REST, THINKING], "{change}");
    }
    // one that was just made says nothing yet
    let home = Home::new();
    home.row(&id(1), "0001-01-01 00:00:00+00:00", "[]");
    for status in ["''", "null", "'CASCADE_RUN_STATUS_RUNNING'", "'CASCADE_RUN_STATUS_IDLE'"] {
        home.run(&format!("update conversation_summaries set status = {status}"));
        assert!(home.read(NOW).sessions.is_empty(), "{status}");
    }
    home.talk(2, NOW, &[user(NOW)]);
    assert_eq!(ids(&home.read(NOW)), [shown_id(2)]);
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
    for change in [
        "rename to summaries", "rename column workspace_uris to folders", "rename column nesting_depth to depth",
        "rename column status to state", "rename column killed to dead", "rename column last_user_input_time to asked",
    ] {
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
    for n in 1..=7 {
        home.talk(n, NOW, &[user(NOW)]);
    }
    home.run(&format!("update conversation_summaries set parent_conversation_id = '{}' where conversation_id = '{}'", id(1), id(7)));
    for (n, column) in [
        (1, "conversation_id"), (2, "last_modified_time"), (3, "workspace_uris"), (4, "title"), (6, "killed"), (7, "nesting_depth"),
    ] {
        home.run(&format!("update conversation_summaries set {column} = 'x' || hex(zeroblob(3000000)) where conversation_id = '{}'", id(n)));
    }
    let found = home.read(NOW);
    assert_eq!(ids(&found), [3, 4, 5, 6, 7].map(shown_id));
    assert!(!found.folders.contains_key(&shown_id(3)) && found.folders.contains_key(&shown_id(4)));
    // of a base of steps, the ones before it count
    let lines = [step(0, user(NOW - MIN), &[]), step(1, answer(NOW - MIN, MODEL), &[])];
    for column in ["step_type", "status"] {
        let home = scene("IDLE", NOW, &lines, &[[0, USER, DONE], [1, ANSWER, DONE], [2, 98, DONE]]);
        let conn = making(home.base(1));
        conn.execute_batch(&format!("update steps set {column} = 'x' || hex(zeroblob(3000000)) where idx = 2")).unwrap();
        conn.close().unwrap();
        assert_eq!(seen(&home.view(NOW)), FINISHED, "{column}");
    }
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
    // the folder of its steps too
    home.lines(&id(1), &[step(8, answer(NOW, MODEL), &[])]).steps(1, &[[8, ANSWER, DONE]]);
    assert_eq!(seen(of(&home.read(NOW), 1)), FINISHED);
    let away = home.dir.path().join("away");
    std::fs::rename(home.root().join("conversations"), &away).unwrap();
    link_dir(&away, &home.root().join("conversations"));
    assert!(home.base(1).exists());
    assert_eq!(seen(of(&home.read(NOW), 1)), AT_REST);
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
    let steps: Vec<_> = (0..500).map(|n| [n, TOOL, RUNNING]).collect();
    home.steps(0, &steps);
    home.run("begin");
    for n in 0..64 {
        if n > 0 {
            std::fs::copy(home.base(0), home.base(n)).unwrap();
        }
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
        // the one of the app. What one read does is not done again in the next one
        match reader.read(NOW, Instant::now() + Duration::from_secs(5), NOW + AHEAD, &Config::default()) {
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
    // a part of what it needs is not enough, and it knows
    let start = Instant::now();
    ask(&mut Antigravity::at(Some(home.root())), NOW).unwrap();
    for term in [Duration::ZERO, start.elapsed() / 8] {
        let late = Antigravity::at(Some(home.root())).read(NOW, Instant::now() + term, NOW + AHEAD, &Config::default());
        assert_eq!(late.err(), Some(Failure::Slow), "{term:?}");
    }
}

// ---- what it does now ------------------------------------------------------------------------

/// The types of a step, and how it is.
const USER: i64 = 14;
const ANSWER: i64 = 15;
const ERROR: i64 = 17;
const TOOL: i64 = 132;
const RUNNING: i64 = 2;
const DONE: i64 = 3;
const CANCELED: i64 = 6;
const GENERATING: i64 = 8;
const WAITING: i64 = 9;

/// The status of the session, what it waits for, and what its main does and with which tool.
type Seen<'a> = (SessionStatus, Option<WaitReason>, Activity, Option<&'a str>);
const THINKING: Seen = (SessionStatus::Working, None, Activity::Thinking, None);
const ASKING: Seen = (SessionStatus::Waiting, Some(WaitReason::Question), Activity::Waiting, None);
const FINISHED: Seen = (SessionStatus::Waiting, Some(WaitReason::Finished), Activity::Waiting, None);
/// It was cut, or nobody knows.
const AT_REST: Seen = (SessionStatus::Idle, None, Activity::Sleeping, None);

fn using(tool: &str, activity: Activity) -> Seen<'_> {
    (SessionStatus::Working, None, activity, Some(tool))
}

fn seen(view: &SessionView) -> Seen<'_> {
    let main = &view.agents[0];
    assert!(view.wait.is_none_or(|wait| wait.reason != WaitReason::Permission));
    assert_eq!((view.wait_detail.is_none(), main.target.as_deref(), main.cut_at), (true, None, None));
    (view.status, view.wait.map(|wait| wait.reason), main.activity, main.tool_name.as_deref())
}

/// Whether its last turn is open: that keeps the task from another session.
fn goes_on(found: &Found) -> bool {
    snapshot(found).places[0].legs.last().unwrap().ended_at.is_none()
}

/// A line in its place, with the tools it asks for.
fn step(index: i64, data: Value, tools: &[&str]) -> Value {
    let calls: Vec<Value> = tools.iter().map(|name| json!({"name": name, "args": {"command": "PRIV_command"}})).collect();
    let data = with(data, "step_index", index.into());
    if calls.is_empty() { without(data, &["tool_calls"]) } else { with(data, "tool_calls", calls.into()) }
}

/// A single talk: what the list says that it does and its hour there, its lines and its steps.
fn scene(run: &str, at: i64, lines: &[Value], steps: &[[i64; 3]]) -> Home {
    let home = Home::new();
    home.talk(1, at, lines).says(1, run, at).steps(1, steps);
    home
}

/// Lets a session be shown for a week, so that only the state goes by the time.
fn patient(home: &Home, now: i64) -> Found {
    let cfg = Config { active_window_minutes: 10_080, ..Config::default() };
    let mut reader = Antigravity::at(Some(home.root()));
    let found = reader.read(now, Instant::now() + TERM, now + AHEAD, &cfg).unwrap().unwrap();
    Sieve::new(TOOL_ID, "Antigravity").pass(found, now + AHEAD).0
}

#[test]
fn ac24_it_informs_only_what_was_seen() {
    let view = scene("IDLE", NOW, &[user(NOW)], &[]).view(NOW);
    assert_eq!(view.tool.informs, [Informs::Status, Informs::Subagents, Informs::Tokens, Informs::Model, Informs::Waits]);
}

#[test]
fn ac27_an_old_running_is_not_work() {
    let ago = |at: i64| [step(0, user(at - MIN), &[]), with(step(1, answer(at, MODEL), &["run_command"]), "status", "RUNNING".into())];
    let steps = |status: i64| [[0, USER, DONE], [1, ANSWER, DONE], [2, TOOL, status]];
    let of = |home: Home| {
        let found = home.read(NOW);
        assert!(!goes_on(&found) || found.sessions[0].status == SessionStatus::Working);
        (seen(&found.sessions[0]) == AT_REST, goes_on(&found))
    };
    // in the transcript, where it stays forever
    assert_eq!(of(scene("IDLE", NOW, &ago(NOW), &steps(CANCELED))), (true, false));
    // in its steps, while the list says that it is at rest
    assert_eq!(of(scene("IDLE", NOW - MIN, &ago(NOW - MIN), &steps(RUNNING))), (true, false));
    // and in the list
    for (minutes, old) in [(9, false), (11, true)] {
        for run in ["RUNNING", "BUSY"] {
            let at = NOW - minutes * MIN;
            assert_eq!(of(scene(run, at, &ago(at), &steps(RUNNING))), (old, !old), "{run} {minutes}");
        }
    }
    // any sign counts: the list has the hour of the last message too
    let home = scene("RUNNING", NOW - 11 * MIN, &ago(NOW - 11 * MIN), &steps(RUNNING));
    home.run(&format!("update conversation_summaries set last_user_input_time = '{}'", in_base(NOW - MIN)));
    assert_eq!(of(home), (false, true));
}

#[test]
fn ac28_what_was_cut_did_not_finish() {
    let lines = [step(0, user(NOW - 2 * MIN), &[]), step(1, answer(NOW - 1_000, MODEL), &["run_command"])];
    // the last one has no line: an error, a tool or an answer that were canceled, that failed or that were interrupted, a
    // tool that nobody went on with, and one that is not valid
    for last in [[2, ERROR, DONE], [2, TOOL, CANCELED], [2, ANSWER, CANCELED], [2, TOOL, 7], [2, TOOL, 12], [2, TOOL, DONE], [2, TOOL, 4]] {
        for inner in [23, 90, 98, 101] {
            let found = scene("IDLE", NOW, &lines, &[[0, USER, DONE], [1, ANSWER, DONE], last, [3, inner, DONE]]).read(NOW);
            assert_eq!((seen(&found.sessions[0]), goes_on(&found)), (AT_REST, false), "{last:?}");
        }
    }
    // in the middle it cuts nothing
    let end = [lines.to_vec(), vec![step(4, answer(NOW, MODEL), &[])]].concat();
    let found = scene("IDLE", NOW, &end, &[[0, USER, DONE], [1, ANSWER, DONE], [2, TOOL, 7], [3, ERROR, DONE], [4, ANSWER, DONE]]).read(NOW);
    assert_eq!(seen(&found.sessions[0]), FINISHED);
}

/// What the list says goes first. In a subagent it is seen that it was cut: a main only sleeps.
#[test]
fn one_that_is_killed_or_canceling_was_cut() {
    let lines = [step(0, answer(NOW - MIN, MODEL), &[])];
    for (run, killed, cut) in [("IDLE", 0, false), ("IDLE", 1, true), ("RUNNING", 1, true), ("CANCELING", 0, true), ("OTHER", 0, false)] {
        let home = scene("RUNNING", NOW, &[step(0, user(NOW - 9 * MIN), &[])], &[[0, USER, DONE]]);
        home.child(2, 1, NOW, &lines).says(2, run, NOW).steps(2, &[[0, ANSWER, DONE]]);
        home.run(&format!("update conversation_summaries set killed = {killed} where conversation_id = '{}'", id(2)));
        let child = &home.view(NOW).agents[1];
        // when it ended is in the list only once it is at rest
        assert_eq!(child.cut_at, cut.then_some(if run == "IDLE" { NOW } else { NOW - MIN }), "{run} {killed}");
        assert_eq!(child.activity == Activity::Sleeping, cut || run == "OTHER", "{run} {killed}");
    }
    let home = scene("IDLE", NOW, &[step(0, user(NOW), &[]), step(1, answer(NOW, MODEL), &[])], &[[0, USER, DONE], [1, ANSWER, DONE]]);
    assert_eq!(seen(&home.view(NOW)), FINISHED);
    home.run("update conversation_summaries set killed = 1");
    assert_eq!(seen(&home.view(NOW)), AT_REST);
}

/// A line says when its answer began, and the list when it ended.
#[test]
fn ac29_one_that_finished_follows_the_rule_of_main() {
    for (began, listed, ended, activity) in [
        (NOW - MIN, NOW - MIN, NOW - MIN, Activity::Waiting),
        // a long one that has just ended
        (NOW - 6 * MIN, NOW - MIN, NOW - MIN, Activity::Waiting),
        (NOW - 9 * MIN, NOW - 6 * MIN, NOW - 6 * MIN, Activity::Sleeping),
        // nothing ends before it begins, and an hour that is wrong is none
        (NOW - MIN, NOW - 6 * MIN, NOW - MIN, Activity::Waiting),
        (NOW - 6 * MIN, NOW + DAY, NOW - 6 * MIN, Activity::Sleeping),
    ] {
        let lines = [step(0, user(NOW - 10 * MIN), &[]), step(1, answer(began, MODEL), &[])];
        // Antigravity adds something of its own after it, with its line
        let lines = [&lines[..], &[step(2, line("SYSTEM_MESSAGE", NOW), &[])]].concat();
        let home = scene("IDLE", listed, &lines, &[[0, USER, DONE], [1, ANSWER, DONE], [2, 98, DONE]]);
        // so the one with a wrong hour is still a recent one
        home.run(&format!("update conversation_summaries set last_user_input_time = '{}'", in_base(NOW - 10 * MIN)));
        let found = home.read(NOW);
        let view = &found.sessions[0];
        assert_eq!(seen(view), (SessionStatus::Waiting, Some(WaitReason::Finished), activity, None), "{began} {listed}");
        assert_eq!((view.wait.unwrap().since, view.agents[0].activity_since), (ended, ended), "{began} {listed}");
        assert_eq!(snapshot(&found).places[0].legs.last().unwrap().ended_at, Some(ended), "{began} {listed}");
        if listed > NOW {
            continue;
        }
        // time does not move it, and it is not said forever
        assert_eq!(patient(&home, ended + 239 * MIN).sessions[0].wait.map(|wait| wait.since), Some(ended));
        assert_eq!(seen(&patient(&home, ended + 241 * MIN).sessions[0]), AT_REST);
    }
}

#[test]
fn ac30_a_question_is_told_from_any_other_wait() {
    let all = ["view_file", "ask_question", "run_command"];
    let scene_of = |tools: &[&str], waits: usize, at: i64| {
        let mut steps = vec![[4, USER, DONE], [5, ANSWER, DONE]];
        steps.extend((0..tools.len()).map(|n| [6 + n as i64, TOOL, if n == waits { WAITING } else { DONE }]));
        scene("RUNNING", at, &[step(4, user(at - MIN), &[]), step(5, answer(at, MODEL), tools)], &steps)
    };
    // alone and among others, by its place
    for (tools, waits) in [(&all[1..2], 0), (&all[..], 1), (&["ask_question", "ask_question"][..], 1)] {
        for minutes in [0, 30, 239] {
            let at = NOW - minutes * MIN;
            let found = patient(&scene_of(tools, waits, at), NOW);
            let view = &found.sessions[0];
            assert_eq!((seen(view), view.wait.unwrap().since, view.agents[0].activity_since), (ASKING, at, at), "{tools:?} {minutes}");
            assert!(goes_on(&found));
        }
        let found = patient(&scene_of(tools, waits, NOW - 5 * 60 * MIN), NOW);
        assert_eq!((seen(&found.sessions[0]), goes_on(&found)), (AT_REST, false), "{tools:?}");
    }
    // with the usual settings any session without a sign leaves before those 4 h
    assert_eq!(seen(&scene_of(&all, 1, NOW - 89 * MIN).view(NOW)), ASKING);
    assert!(scene_of(&all, 1, NOW - 91 * MIN).read(NOW).sessions.is_empty());
    // the one that waits is another
    for (tools, waits, tool, activity) in [
        (&all[2..], 0, Some("run_command"), Activity::Running),
        (&all[..], 0, Some("view_file"), Activity::Reading),
        (&all[..], 2, Some("run_command"), Activity::Running),
        (&["PRIV_ask", "ask_question"][..], 0, None, Activity::Tool),
    ] {
        assert_eq!(seen(&scene_of(tools, waits, NOW - MIN).view(NOW)), (SessionStatus::Working, None, activity, tool));
        assert_eq!(seen(&scene_of(tools, waits, NOW - 30 * MIN).view(NOW)), AT_REST);
    }
    // nobody can tell which tool it is: the line that asked for it is not there, or says it in another way
    let steps = [[4, USER, DONE], [5, ANSWER, DONE], [6, TOOL, WAITING]];
    let asks = step(5, answer(NOW - MIN, MODEL), &["ask_question"]);
    for odd in [None, Some(without(asks.clone(), &["step_index"])), Some(with(asks.clone(), "tool_calls", json!({"name": "ask_question"})))] {
        let lines: Vec<_> = [step(4, user(NOW - 2 * MIN), &[])].into_iter().chain(odd).collect();
        assert_eq!(seen(&scene("RUNNING", NOW, &lines, &steps).view(NOW)), (SessionStatus::Working, None, Activity::Tool, None));
    }
    // one from before: the user wrote again, or an answer went on
    for next in [step(7, user(NOW), &[]), step(7, answer(NOW, MODEL), &[])] {
        let kind = if next["type"] == "USER_INPUT" { USER } else { ANSWER };
        let lines = [step(4, user(NOW - 2 * MIN), &[]), asks.clone(), next];
        let steps = [&steps[..], &[[7, kind, DONE]]].concat();
        assert_eq!(seen(&scene("RUNNING", NOW, &lines, &steps).view(NOW)), THINKING);
    }
    // the list says that it is at rest
    let lines = [step(4, user(NOW - 2 * MIN), &[]), asks];
    assert_eq!(seen(&scene("IDLE", NOW - MIN, &lines, &steps).view(NOW)), AT_REST);
}

#[test]
fn what_it_does_is_the_tool_that_runs() {
    let of = |tools: &[&str], last: &[[i64; 3]]| {
        let lines = [step(0, user(NOW - 2 * MIN), &[]), step(1, answer(NOW - MIN, MODEL), tools)];
        let steps = [&[[0, USER, DONE], [1, ANSWER, DONE]][..], last].concat();
        scene("RUNNING", NOW, &lines, &steps).view(NOW)
    };
    for (tool, activity) in [
        ("ask_question", Activity::Tool),
        ("edit_file", Activity::Writing),
        ("generate_image", Activity::Tool),
        ("list_dir", Activity::Reading),
        ("manage_task", Activity::Tool),
        ("read_file", Activity::Reading),
        ("replace_file_content", Activity::Writing),
        ("run_command", Activity::Running),
        ("search_web", Activity::Browsing),
        ("update_focus", Activity::Tool),
        ("view_file", Activity::Reading),
        ("write_file", Activity::Writing),
        ("write_to_file", Activity::Writing),
    ] {
        let view = of(&[tool], &[[2, TOOL, RUNNING]]);
        assert_eq!((seen(&view), view.agents[0].activity_since), (using(tool, activity), NOW - MIN));
    }
    let two = ["run_command", "view_file"];
    // the last one of the ones that run, and in an old version by another type
    assert_eq!(seen(&of(&two, &[[2, TOOL, RUNNING], [3, 8, RUNNING]])), using("view_file", Activity::Reading));
    assert_eq!(seen(&of(&two, &[[2, TOOL, RUNNING], [3, TOOL, DONE]])), using("run_command", Activity::Running));
    assert_eq!(seen(&of(&two, &[[2, TOOL, RUNNING], [3, TOOL, 11], [4, 101, DONE]])), using("run_command", Activity::Running));
    // one without a name of ours
    assert_eq!(seen(&of(&["PRIV_tool"], &[[2, TOOL, RUNNING]])), (SessionStatus::Working, None, Activity::Tool, None));
    // it writes its next answer, or it is about to begin
    for last in [&[[2, TOOL, DONE], [3, TOOL, DONE], [4, ANSWER, GENERATING]][..], &[[2, TOOL, DONE], [3, TOOL, DONE]], &[[2, TOOL, 1]], &[]] {
        assert_eq!(seen(&of(&two, last)), THINKING, "{last:?}");
    }
}

/// A message is written before its talk is said to run.
#[test]
fn ac40_a_new_message_is_not_a_cut() {
    let before = [step(0, user(NOW - 9 * MIN), &[]), step(1, answer(NOW - 8 * MIN, MODEL), &[])];
    for (ago, starts) in [(3_000, true), (9_000, true), (11_000, false), (MIN, false)] {
        let lines = [&before[..], &[step(2, user(NOW - ago), &[])]].concat();
        for last in [&[[2, USER, DONE]][..], &[[2, USER, DONE], [3, ANSWER, GENERATING]], &[[2, USER, DONE], [3, TOOL, RUNNING]]] {
            let found = scene("IDLE", NOW - ago, &lines, &[&[[0, USER, DONE], [1, ANSWER, DONE]][..], last].concat()).read(NOW);
            assert_eq!(seen(&found.sessions[0]), if starts { THINKING } else { AT_REST }, "{ago} {last:?}");
        }
    }
}

/// The three sources are read one after the other, and a source may be ahead for a moment. That is not an end nor a cut.
#[test]
fn sources_that_do_not_agree_say_neither_an_end_nor_a_cut() {
    let user = |index: i64, at: i64| step(index, user(at), &[]);
    let done = |index: i64, at: i64| step(index, answer(at, MODEL), &[]);
    let tool = |at: i64| step(1, answer(at, MODEL), &["run_command"]);
    let begins = [[0, USER, DONE], [1, ANSWER, DONE]];
    for (case, lines, steps) in [
        ("the line of its answer is not there", vec![user(0, NOW - 3_000)], begins.to_vec()),
        ("nor the tool it asked for", vec![user(0, NOW - 3_000), tool(NOW)], begins.to_vec()),
        ("the message is not in its steps", vec![user(0, NOW - MIN), done(1, NOW - MIN), user(2, NOW)], begins.to_vec()),
        ("the message has no line", vec![user(0, NOW - MIN), done(1, NOW - MIN)], [&begins[..], &[[2, USER, DONE]]].concat()),
        ("nor what went on after a cut", vec![user(0, NOW - MIN), tool(NOW - MIN), user(3, NOW)], [&begins[..], &[[2, TOOL, CANCELED]]].concat()),
    ] {
        let home = scene("IDLE", NOW, &lines, &steps);
        assert_eq!(seen(&home.view(NOW)), THINKING, "{case}");
        // it goes on like that: it is not known, and that is no end
        assert_eq!(seen(&home.view(NOW + 20_000)), AT_REST, "{case}");
        // and of a subagent, only one that is known to miss its tool was cut
        let child = Home::new();
        child.talk(9, NOW, &[user(0, NOW - 9 * MIN)]).child(1, 9, NOW, &lines).steps(1, &steps);
        let view = child.view(NOW + 20_000);
        assert_eq!(view.agents[1].cut_at.is_some(), case == "nor the tool it asked for", "{case}");
    }
}

/// A whole talk, moment by moment. Whoever follows it says the same as whoever comes now.
#[test]
fn ac33_a_talk_that_is_followed_says_the_same_at_each_moment() {
    let home = Home::new();
    let base = std::cell::RefCell::new(Vec::<[i64; 3]>::new());
    // each step is new or changes in its place
    let put = |new: &[[i64; 3]]| {
        let mut all = base.borrow_mut();
        for one in new {
            all.retain(|old| old[0] != one[0]);
            all.push(*one);
        }
        home.steps(1, &all);
    };
    let write = |data: Value| {
        home.lines(&id(1), &[data]);
    };
    let says = |run: &str, at: i64| {
        home.says(1, run, at);
    };
    let at = |seconds: i64| NOW + seconds * 1_000;
    let mut follows = Antigravity::at(Some(home.root()));
    let mut last = String::new();
    let mut check = |seconds: i64, expected: Seen| {
        if let Some(found) = ask(&mut follows, at(seconds)).unwrap() {
            last = said(&found);
        }
        let fresh = ask(&mut Antigravity::at(Some(home.root())), at(seconds)).unwrap().unwrap();
        assert!(last == said(&fresh), "{seconds}");
        assert_eq!(seen(&home.view(at(seconds))), expected, "{seconds}");
        assert!(ask(&mut follows, at(seconds)).unwrap().is_none(), "{seconds}");
    };
    home.row(&id(1), &in_base(NOW), "[]");
    write(step(0, user(NOW), &[]));
    put(&[[0, USER, DONE]]);
    check(0, THINKING);
    says("RUNNING", at(1));
    put(&[[1, ANSWER, GENERATING]]);
    check(2, THINKING);
    write(step(1, answer(at(1), MODEL), &["run_command"]));
    put(&[[1, ANSWER, DONE], [2, TOOL, RUNNING]]);
    check(5, using("run_command", Activity::Running));
    write(step(2, line("RUN_COMMAND", at(5)), &[]));
    put(&[[2, TOOL, DONE], [3, ANSWER, GENERATING]]);
    check(7, THINKING);
    write(step(3, answer(at(7), MODEL), &["ask_question"]));
    put(&[[3, ANSWER, DONE], [4, TOOL, WAITING]]);
    check(9, ASKING);
    check(900, ASKING);
    put(&[[4, TOOL, DONE], [5, ANSWER, GENERATING]]);
    says("RUNNING", at(901));
    check(902, THINKING);
    // its line is not there yet, the list does not know it yet, and then all of them agree
    put(&[[5, ANSWER, DONE]]);
    check(910, THINKING);
    write(step(5, answer(at(902), MODEL), &[]));
    check(911, THINKING);
    says("IDLE", at(912));
    check(912, FINISHED);
    check(1_190, FINISHED);
    // another message, that is canceled
    write(step(6, user(at(1_191)), &[]));
    check(1_192, THINKING);
    put(&[[6, USER, DONE]]);
    check(1_193, THINKING);
    says("RUNNING", at(1_193));
    put(&[[7, ANSWER, GENERATING]]);
    check(1_194, THINKING);
    put(&[[7, ANSWER, CANCELED]]);
    says("IDLE", at(1_200));
    check(1_200, AT_REST);
}

/// Of a base that is busy the steps of before count for a minute.
#[test]
fn ac35_a_base_of_steps_that_cannot_be_read_only_takes_its_status() {
    let lines = [step(0, user(NOW - MIN), &[]), step(1, answer(NOW - MIN, MODEL), &[])];
    let done = [[0, USER, DONE], [1, ANSWER, DONE]];
    let home = Home::new();
    for n in 1..=7 {
        home.talk(n, NOW - MIN, &lines).steps(n, &done);
    }
    let change = |sql: &str, n: u32| making(home.base(n)).execute_batch(sql).unwrap();
    std::fs::remove_file(home.base(2)).unwrap();
    std::fs::write(home.base(3), "this is no base".repeat(1_000)).unwrap();
    change("alter table steps rename column status to state", 4);
    change("alter table steps rename to PRIV_steps", 5);
    change("update steps set status = 'PRIV_status'", 6);
    // its owner left it in the middle of a write
    let journal = home.base(7).with_extension("db-journal");
    std::fs::write(&journal, "PRIV_journal").unwrap();
    let found = home.read(NOW);
    assert_eq!((ids(&found), found.unread), ((1..=7).map(shown_id).collect::<Vec<_>>(), 0));
    for n in 1..=7 {
        let view = of(&found, n);
        assert_eq!((view.agents[0].tokens.input, view.agents[0].tokens.partial), (10, false), "{n}");
        assert_eq!(seen(view), if n == 1 { FINISHED } else { AT_REST }, "{n}");
    }
    // the list says that they run, and that is enough to say that they work, not with what nor that they ask
    for n in 1..=7 {
        home.says(n, "RUNNING", NOW);
    }
    let found = home.read(NOW);
    assert!((1..=7).all(|n| seen(of(&found, n)) == THINKING));

    // one that was read before
    let home = scene("IDLE", NOW - MIN, &lines, &done);
    let mut reader = Antigravity::at(Some(home.root()));
    let mut at = |ms: i64| ask(&mut reader, NOW + ms).unwrap().map(|found| found.sessions[0].wait.is_some());
    assert_eq!(at(0), Some(true));
    let journal = home.base(1).with_extension("db-journal");
    std::fs::write(&journal, "PRIV_journal").unwrap();
    assert_eq!([2_000, 61_000, 62_000, 64_000].map(&mut at), [None, None, Some(false), None]);
    std::fs::remove_file(&journal).unwrap();
    assert_eq!(at(66_000), Some(true));
}

/// One that was cut stays so while its base is busy, as one that finished does.
#[test]
fn a_cut_that_was_seen_stays_while_its_steps_cannot_be_read() {
    for last in [[1, ERROR, DONE], [1, TOOL, CANCELED], [1, ANSWER, 7], [1, TOOL, 12]] {
        let home = Home::new();
        home.talk(1, NOW, &[step(0, user(NOW - 9 * MIN), &[])]);
        home.child(2, 1, NOW - MIN, &[step(0, answer(NOW - MIN, MODEL), &["run_command"])]).steps(2, &[[0, ANSWER, DONE], last]);
        let mut reader = Antigravity::at(Some(home.root()));
        let first = ask(&mut reader, NOW).unwrap().unwrap();
        assert_eq!(first.sessions[0].agents.iter().find_map(|agent| agent.cut_at), Some(NOW - MIN), "{last:?}");
        std::fs::write(home.base(2).with_extension("db-journal"), "PRIV_journal").unwrap();
        assert!(ask(&mut reader, NOW + 2_000).unwrap().is_none(), "{last:?}");
    }
}

/// The steps of before do not say that it was cut: it may have gone on since then.
#[test]
fn steps_that_are_old_do_not_cut_a_subagent() {
    let home = Home::new();
    home.talk(1, NOW, &[step(0, user(NOW - 9 * MIN), &[])]);
    home.child(2, 1, NOW - MIN, &[step(0, answer(NOW - MIN, MODEL), &["run_command"])]).steps(2, &[[0, ANSWER, DONE], [1, TOOL, RUNNING]]);
    home.says(2, "RUNNING", NOW - MIN);
    let mut reader = Antigravity::at(Some(home.root()));
    let mut cut = |ms: i64| ask(&mut reader, NOW + ms).unwrap().map(|found| found.sessions[0].agents.iter().any(|agent| agent.cut_at.is_some()));
    assert_eq!(cut(0), Some(false));
    let journal = home.base(2).with_extension("db-journal");
    std::fs::write(&journal, "PRIV_journal").unwrap();
    home.says(2, "IDLE", NOW - MIN);
    assert_eq!(cut(2_000), Some(false));
    std::fs::remove_file(&journal).unwrap();
    home.steps(2, &[[0, ANSWER, DONE], [1, TOOL, RUNNING]]);
    assert_eq!(cut(4_000), Some(true));
}

/// With 64 of them it would take too long.
#[test]
fn a_base_of_steps_that_did_not_change_is_not_read_again() {
    let lines = [step(0, user(NOW - MIN), &[]), step(1, answer(NOW - MIN, MODEL), &[])];
    let home = scene("IDLE", NOW - MIN, &lines, &[[0, USER, DONE], [1, ANSWER, DONE]]);
    let mut reader = Antigravity::at(Some(home.root()));
    assert!(ask(&mut reader, NOW).unwrap().unwrap().sessions[0].wait.is_some());
    // as big and with the same hour, and it is no base
    let meta = std::fs::metadata(home.base(1)).unwrap();
    let file = std::fs::OpenOptions::new().write(true).open(home.base(1)).unwrap();
    (&file).write_all(&vec![b'x'; usize::try_from(meta.len()).unwrap()]).unwrap();
    file.set_modified(meta.modified().unwrap()).unwrap();
    drop(file);
    for later in [2_000, 20_000, 180_000] {
        assert!(ask(&mut reader, NOW + later).unwrap().is_none(), "{later}");
    }
}

// ---- subagents ------------------------------------------------------------------------------------

/// The subagent that began at this hour: the app gives each one another id than its tool.
fn began(view: &SessionView, at: i64) -> &AgentView {
    view.agents[1..].iter().find(|agent| agent.started_at == at).unwrap()
}

#[test]
fn ac41_the_subagents_go_under_their_talk() {
    let home = Home::new();
    let at = |n: u32| NOW - i64::from(30 - n) * MIN;
    home.talk(1, NOW, &[step(0, user(at(1)), &[]), step(1, answer(at(2), MODEL), &[])]).says(1, "RUNNING", NOW);
    let other = "claude-opus-5-5";
    let last = |n: u32, tools: &[&str]| [step(0, line("CONVERSATION_HISTORY", at(n)), &[]), step(1, answer(NOW - 2 * MIN, other), tools)];
    let first = [[0, 98, DONE], [1, ANSWER, DONE]];
    // it works, it finished, it was canceled, it has no base of steps, it was launched by another one, it is quiet
    home.child(3, 1, NOW, &last(3, &["view_file"])).says(3, "RUNNING", NOW).steps(3, &[&first[..], &[[2, TOOL, RUNNING]]].concat());
    home.child(4, 1, NOW - MIN, &last(4, &[])).steps(4, &first);
    home.child(5, 1, NOW - MIN, &last(5, &["run_command"])).steps(5, &[&first[..], &[[2, TOOL, CANCELED]]].concat());
    home.child(6, 1, NOW, &last(6, &[]));
    home.child(7, 3, NOW, &last(7, &[])).steps(7, &first);
    let quiet = [step(0, answer(at(8), other), &["run_command"])];
    home.child(8, 1, at(8), &quiet).says(8, "RUNNING", at(8)).steps(8, &[[0, ANSWER, DONE], [1, TOOL, RUNNING]]);
    let view = home.view(NOW);
    assert_eq!((view.status, view.wait, view.agents.len(), view.tokens_partial), (SessionStatus::Working, None, 7, false));
    assert_eq!(view.counted_tenths, 7 * 250);
    for (n, activity, tool, cut) in [
        (3, Activity::Reading, Some("view_file"), None),
        (4, Activity::Done, None, None),
        (5, Activity::Sleeping, None, Some(NOW - MIN)),
        (6, Activity::Sleeping, None, None),
        (7, Activity::Done, None, None),
        (8, Activity::Sleeping, None, None),
    ] {
        let one = began(&view, at(n));
        assert_eq!((one.activity, one.tool_name.as_deref(), one.cut_at), (activity, tool, cut), "{n}");
        assert_eq!((one.model.as_deref(), one.tokens.input, one.tokens.partial), (Some(other), 10, false), "{n}");
        let parent = if n == 7 { began(&view, at(3)).id.as_str() } else { "main" };
        assert_eq!((one.parent_id.as_deref(), one.parent_known), (Some(parent), true), "{n}");
        assert_eq!(one.role.key, office_core::readers::role(None).key);
    }
    assert_eq!((view.agents[0].model.as_deref(), view.agents[0].tokens.input), (Some(MODEL), 10));
    assert_eq!(began(&view, at(4)).activity_since, NOW - MIN);
}

#[test]
fn ac41_without_who_launched_it() {
    let lines = [step(0, answer(NOW - 2 * MIN, MODEL), &[])];
    // it is not in the list
    let home = Home::new();
    home.child(2, 1, NOW, &lines).steps(2, &[[0, ANSWER, DONE]]);
    let found = home.read(NOW);
    let view = &found.sessions[0];
    assert_eq!((ids(&found), view.agents.len(), view.agents[1].activity), (vec![shown_id(1)], 2, Activity::Done));
    // and nothing is said of it
    assert_eq!(seen(view), AT_REST);
    assert_eq!(view.agents[0].model, None);
    snapshot(&found);
    // it is there, and nobody said anything in it
    home.talk(1, NOW, &[line("CHECKPOINT", NOW)]);
    assert!(home.read(NOW).sessions.is_empty());
    // two that launched each other
    let home = Home::new();
    home.child(3, 2, NOW, &lines).child(2, 3, NOW, &lines);
    for n in [2, 3] {
        home.steps(n, &[[0, ANSWER, DONE]]);
    }
    let lost = |found: &Found, n: u32, count: usize| {
        let view = of(found, n);
        assert_eq!((view.agents.len(), view.wait), (count + 1, None));
        for one in &view.agents[1..] {
            assert_eq!((one.parent_id.as_deref(), one.parent_known, one.activity), (Some("main"), false, Activity::Done));
        }
    };
    let found = home.read(NOW);
    assert_eq!((ids(&found), seen(&found.sessions[0])), (vec![shown_id(2)], AT_REST));
    lost(&found, 2, 2);
    // the one in the middle of a chain is not in the list: nobody knows that the first one is above
    let home = Home::new();
    home.talk(1, NOW, &[user(NOW)]).child(3, 2, NOW, &lines).steps(3, &[[0, ANSWER, DONE]]);
    let found = home.read(NOW);
    assert_eq!((ids(&found), of(&found, 1).agents.len()), ([1, 2].map(shown_id).to_vec(), 1));
    lost(&found, 2, 1);
    // it is there, and it has no transcript
    home.row(&id(2), &in_base(NOW), "[]");
    home.run(&format!("update conversation_summaries set parent_conversation_id = '{}', nesting_depth = 1 where conversation_id = '{}'", id(1), id(2)));
    let found = home.read(NOW);
    assert_eq!((ids(&found), found.unread, of(&found, 1).tokens_partial), (vec![shown_id(1)], 1, true));
    lost(&found, 1, 1);
}

/// One that waits for its subagents writes nothing meanwhile.
#[test]
fn a_talk_goes_on_while_its_subagents_do() {
    let old = NOW - 20 * MIN;
    let home = scene("RUNNING", old, &[step(0, user(old), &[]), step(1, answer(old, MODEL), &[])], &[[0, USER, DONE], [1, ANSWER, DONE], [2, 127, RUNNING]]);
    assert_eq!(seen(&home.view(NOW)), AT_REST);
    home.child(2, 1, NOW, &[step(0, answer(NOW - MIN, MODEL), &[])]).says(2, "RUNNING", NOW).steps(2, &[[0, ANSWER, DONE]]);
    assert_eq!(seen(&home.view(NOW)), (SessionStatus::Working, None, Activity::Tool, None));
    // it finished, and one of them did not: nobody waits for the user yet
    home.says(1, "IDLE", old).steps(1, &[[0, USER, DONE], [1, ANSWER, DONE]]);
    let view = home.view(NOW);
    assert_eq!((view.status, view.wait), (SessionStatus::Working, None));
    // the last one that ends says since when
    home.says(2, "IDLE", NOW);
    let view = home.view(NOW);
    assert_eq!((view.status, view.wait.unwrap().since), (SessionStatus::Waiting, NOW));
    // and a line that Antigravity writes for itself later does not
    home.says(2, "IDLE", NOW - 1_000).steps(1, &[[0, USER, DONE], [1, ANSWER, DONE]]);
    home.lines(&id(2), &[step(1, line("SYSTEM_MESSAGE", NOW), &[])]);
    let found = home.read(NOW);
    assert_eq!(found.sessions[0].wait.unwrap().since, NOW - 1_000);
    assert_eq!(snapshot(&found).places[0].legs.last().unwrap().ended_at, Some(NOW - 1_000));
}

/// Its question is not told, but the talk did not finish either.
#[test]
fn a_talk_did_not_finish_while_a_subagent_asks() {
    let home = scene("IDLE", NOW - MIN, &[step(0, user(NOW - 2 * MIN), &[]), step(1, answer(NOW - MIN, MODEL), &[])], &[[0, USER, DONE], [1, ANSWER, DONE]]);
    home.child(2, 1, NOW, &[step(0, answer(NOW - MIN, MODEL), &["ask_question"])]).says(2, "RUNNING", NOW);
    home.steps(2, &[[0, ANSWER, DONE], [1, TOOL, WAITING]]);
    let view = home.view(NOW);
    assert_eq!((view.status, view.wait, view.agents[1].activity), (SessionStatus::Idle, None, Activity::Waiting));
    // it was answered, and it ended
    home.says(2, "IDLE", NOW).lines(&id(2), &[step(2, answer(NOW, MODEL), &[])]).steps(2, &[[0, ANSWER, DONE], [1, TOOL, DONE], [2, ANSWER, DONE]]);
    assert_eq!(home.view(NOW).wait.map(|wait| wait.reason), Some(WaitReason::Finished));
}

/// What is not read is known to be missing.
#[test]
fn a_subagent_that_is_not_read_makes_the_total_partial() {
    let whole = |n: u32, at: i64| [step(0, user(at), &[]), step(1, answer(NOW - i64::from(n), MODEL), &[])];
    let home = Home::new();
    home.talk(1, NOW, &whole(1, NOW - MIN)).talk(2, NOW, &whole(2, NOW - MIN)).talk(3, NOW - 80 * MIN, &whole(3, NOW - 80 * MIN));
    assert!(home.read(NOW).sessions.iter().all(|view| !view.tokens_partial));
    // it has no lines yet
    home.child(4, 1, NOW, &[]);
    // its talk is older than all the ones that are read
    home.child(5, 3, NOW, &[step(0, answer(NOW, MODEL), &[])]);
    // and this one is older itself
    home.child(6, 2, NOW - DAY, &[step(0, answer(NOW - DAY, MODEL), &[])]);
    let partial = || {
        let found = home.read(NOW);
        [1, 2, 3].map(|n| of(&found, n).tokens_partial)
    };
    std::fs::remove_file(home.transcript(&id(4))).unwrap();
    assert_eq!(partial(), [true, false, false]);
    home.run("begin");
    for n in 100..200 {
        home.row(&id(n), &in_base(NOW - 2 * MIN), "[]");
    }
    home.run("commit");
    assert_eq!(partial(), [true, true, false]);
    assert_eq!(of(&home.read(NOW), 3).agents.len(), 2, "with who launched it");
    // the list has no room for all of them: there may be some of whoever began before the last one
    home.run("begin");
    for n in 200..800 {
        home.row(&id(n), &in_base(NOW - 5 * MIN), "[]");
    }
    home.run("commit");
    home.talk(7, NOW, &whole(7, NOW - 4 * MIN)).talk(8, NOW, &whole(8, NOW - 6 * MIN));
    let found = home.read(NOW);
    assert_eq!([7, 8].map(|n| of(&found, n).tokens_partial), [false, true]);
}

// ---- its task ---------------------------------------------------------------------------------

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

/// Whoever works now in the same folder has the task, and not one that finished, was cut, or of which nobody knows.
#[cfg(windows)]
#[test]
fn a_turn_that_does_not_go_on_does_not_keep_the_task() {
    let lines = |last: i64, tools: &[&str]| [step(0, user(last - MIN), &[]), step(1, answer(last, MODEL), tools)];
    let begins = [[0, USER, DONE], [1, ANSWER, DONE]];
    for (case, run, at, lines, last) in [
        ("finished", "IDLE", NOW - 1_000, lines(NOW - 1_000, &[]), None),
        ("cut", "IDLE", NOW - 1_000, lines(NOW - 1_000, &["run_command"]), Some([2, TOOL, CANCELED])),
        ("at rest", "IDLE", NOW - MIN, lines(NOW - MIN, &["run_command"]), Some([2, TOOL, RUNNING])),
        ("quiet", "RUNNING", NOW - 11 * MIN, lines(NOW - 11 * MIN, &["run_command"]), Some([2, TOOL, RUNNING])),
    ] {
        let home = Home::new();
        let tree = worktree(&home);
        home.row(&id(1), &in_base(at), &json!([uri(&tree)]).to_string()).says(1, run, at).lines(&id(1), &lines);
        home.steps(1, &begins.into_iter().chain(last).collect::<Vec<_>>());
        let snapshot = snapshot(&with_claude(home.read(NOW), &tree));
        assert_eq!(snapshot.places.len(), 1);
        assert_eq!(snapshot.places[0].holder_id, "207bc342-2222-4222-8222-222222222222", "{case}");
        let legs = snapshot.places[0].legs.iter().filter(|leg| leg.tool.id == TOOL_ID);
        assert!(legs.map(|leg| leg.ended_at).eq([Some(at)]), "{case}");
    }
}

// ---- which ones are shown ----------------------------------------------------------------------

#[test]
fn one_that_an_unknown_talk_launched_is_not_shown() {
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
