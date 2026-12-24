//! The first link of the chain of docs/plan/etapa-3-ia-en-islas.md: an invented base goes through the reader of OpenCode
//! and its `Sieve`, step by step as in the app, and what comes out is `fixtures/opencode/steps.json`. The worker makes its
//! deltas out of it (`src-tauri/src/worker/host/contract_tests.rs`), and the screen is tested with those.
//!
//! Neither file is written by hand. When a change in the reader is meant, both are made again, in this order:
//!   AO_WRITE_FIXTURES=1 cargo test -p office-core --test opencode_contract
//!   AO_WRITE_FIXTURES=1 cargo test -p agent-office --lib contract_tests
use office_core::readers::opencode::{OpenCode, TOOL_ID};
use office_core::readers::{Reader, Sieve};
use office_core::Config;
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};

/// Every hour below is in ms since this one, when the first read of each case is.
const START: i64 = 1_797_978_600_000;
const S: i64 = 1_000;
const MIN: i64 = 60 * S;
const FILE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/opencode/steps.json");

/// All of them have something that must not be read.
const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table session (
        id text primary key, parent_id text, directory text, agent text, title text,
        tokens_input integer default 0, tokens_output integer default 0, tokens_reasoning integer default 0,
        tokens_cache_read integer default 0, tokens_cache_write integer default 0,
        time_created integer, time_updated integer, time_archived integer
    );
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
    create table todo (session_id text, content text);
    create table credential (id text, value text);
    insert into todo values ('PRIV_todo_session', 'PRIV_todo');
    insert into credential values ('PRIV_credential_id', 'PRIV_credential');
";

/// A talk that goes on while the same reader looks at it.
struct Talk {
    dir: tempfile::TempDir,
    conn: Connection,
    reader: OpenCode,
    steps: Vec<Value>,
}

impl Talk {
    /// Main, at work since 40 s before the first read.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("opencode.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        let talk = Self { dir, conn, reader: OpenCode::at(Some(path)), steps: Vec::new() };
        talk.chat("main", None, "build", -40 * S);
        talk.says("main", -40 * S, json!({"role": "user", "summary": {"title": "PRIV_summary"}}));
        talk
    }

    fn chat(&self, id: &str, parent: Option<&str>, agent: &str, at: i64) {
        let sql = "insert into session (id, parent_id, directory, agent, title, time_created, time_updated)
            values (?1, ?2, ?3, ?4, 'PRIV_title', ?5, ?5)";
        let folder = self.dir.path().join("demo");
        self.conn.execute(sql, params![id, parent, folder.to_str().unwrap(), agent, START + at]).unwrap();
    }

    /// Writes a message, or changes the one that this session has at that hour.
    fn says(&self, session: &str, at: i64, data: Value) {
        let sql = "insert or replace into message values (?1, ?2, ?3, ?3, ?4)";
        self.conn.execute(sql, params![message(session, at), session, START + at, data.to_string()]).unwrap();
    }

    /// The answer of that hour is using a tool.
    fn uses(&self, session: &str, at: i64, tool: &str) {
        let data = json!({"type": "tool", "tool": tool, "state": {"status": "running", "input": {"command": "PRIV_command"}, "time": {"start": START + at}}});
        let sql = "insert into part values (?1, ?2, ?3, ?4, ?4, ?5)";
        self.conn.execute(sql, params![format!("prt_{session}_{at}"), message(session, at), session, START + at, data.to_string()]).unwrap();
    }

    /// A subagent that works since it began.
    fn launches(&self, id: &str, parent: &str, agent: &str, at: i64, data: Value) {
        self.chat(id, Some(parent), agent, at);
        self.says(id, at, data);
    }

    /// The base stops being the one that the reader knows, or it is again.
    fn breaks(&self, broken: bool) {
        let (from, to) = if broken { ("message", "other") } else { ("other", "message") };
        self.conn.execute_batch(&format!("alter table {from} rename to {to}")).unwrap();
    }

    fn read(&mut self, at: i64) {
        let (now, limit) = (START + at, START + at + MIN);
        let step = match self.reader.read(now, Instant::now() + Duration::from_secs(5), limit, &Config::default()) {
            Ok(found) => {
                let sessions = found.map(|found| {
                    let (found, left_out) = Sieve::new(TOOL_ID, "OpenCode").pass(found, limit);
                    assert_eq!((found.sessions.len(), left_out), (1, 0));
                    found.sessions
                });
                json!({"at": now, "sessions": sessions})
            }
            Err(failure) => json!({"at": now, "failure": format!("{failure:?}")}),
        };
        self.steps.push(step);
    }
}

fn message(session: &str, at: i64) -> String {
    format!("msg_{session}_{:09}", at + 1_000 * S)
}

/// An answer that goes on. Until its step ends it counts nothing.
fn open(at: i64, model: &str, via: &str) -> Value {
    json!({
        "role": "assistant", "modelID": model, "providerID": via, "time": {"created": START + at},
        "tokens": {"input": 0, "output": 0, "reasoning": 0, "cache": {"read": 0, "write": 0}},
        "path": {"cwd": "PRIV_cwd"},
    })
}

/// The same one with its count: what went in, and what of it was in the cache.
fn counted(mut data: Value, input: u64, cache: u64) -> Value {
    data["tokens"] = json!({"input": input, "output": 400, "reasoning": 100, "cache": {"read": cache, "write": 0}});
    data
}

/// It ended to go on after a tool.
fn step(mut data: Value, at: i64) -> Value {
    data["finish"] = "tool-calls".into();
    data["time"]["completed"] = (START + at).into();
    data
}

fn done(data: Value, at: i64) -> Value {
    let mut data = step(data, at);
    data["finish"] = "stop".into();
    data
}

fn broken(data: Value, at: i64, name: &str) -> Value {
    let mut data = done(data, at);
    data["error"] = json!({"name": name, "data": {"message": "PRIV_error"}});
    data
}

const QWEN: (&str, &str) = ("qwen3:8b", "ollama");

fn qwen(at: i64) -> Value {
    open(at, QWEN.0, QWEN.1)
}

// ---- the cases -----------------------------------------------------------------------

/// Main launches two at once and one of them launches another. One comes back, then who launched it; the other one is cut,
/// and Main ends. It is also the demo (`ui/src/dev/fixture.ts`, `opencode=recorrido`).
fn journey() -> Talk {
    let mut talk = Talk::new();
    talk.says("main", -30 * S, qwen(-30 * S));
    talk.read(0);
    talk.says("main", -30 * S, step(counted(qwen(-30 * S), 80_000, 4_000), 3 * S));
    talk.says("main", 3 * S, qwen(3 * S));
    talk.uses("main", 3 * S, "task");
    let deepseek = || open(3_500, "deepseek/deepseek-v3", "openrouter");
    talk.launches("a", "main", "explore", 3_400, qwen(3_400));
    talk.uses("a", 3_400, "read");
    talk.launches("b", "main", "general", 3_500, deepseek());
    talk.read(4 * S);
    talk.says("a", 3_400, step(counted(qwen(3_400), 12_000, 0), 9 * S));
    talk.says("a", 9 * S, qwen(9 * S));
    talk.uses("a", 9 * S, "task");
    talk.launches("c", "a", "revisor", 9_500, open(9_500, "gemma4:31b", "ollama"));
    talk.uses("c", 9_500, "bash");
    talk.says("b", 3_500, counted(deepseek(), 9_000, 0));
    talk.uses("b", 3_500, "webfetch");
    talk.read(10 * S);
    talk.says("c", 9_500, done(counted(open(9_500, "gemma4:31b", "ollama"), 5_000, 0), 17_500));
    talk.read(18 * S);
    talk.read(20 * S);
    talk.says("a", 9 * S, done(counted(qwen(9 * S), 14_000, 0), 23_500));
    talk.read(24 * S);
    talk.says("b", 3_500, broken(counted(deepseek(), 9_000, 0), 29_500, "MessageAbortedError"));
    talk.read(30 * S);
    talk.read(32 * S);
    talk.says("main", 3 * S, done(counted(qwen(3 * S), 60_000, 24_000), 37_500));
    talk.read(38 * S);
    talk
}

/// The app opens with the talk going on. Then an old agent comes back to the list, and the base cannot be read for more
/// than a minute while the one that worked finishes. The failed reads are when the app tries again.
fn under_way() -> Talk {
    let mut talk = Talk::new();
    talk.says("main", -30 * S, counted(qwen(-30 * S), 20_000, 0));
    talk.launches("a", "main", "explore", -20 * S, counted(qwen(-20 * S), 3_000, 0));
    talk.launches("b", "main", "general", -30 * S, done(counted(qwen(-30 * S), 2_000, 0), -10 * S));
    talk.read(0);
    talk.launches("c", "main", "plan", -10 * MIN, done(counted(qwen(-10 * MIN), 1_000, 0), -9 * MIN));
    talk.read(4 * S);
    talk.breaks(true);
    for at in [5, 6, 8, 12, 20, 36] {
        talk.read(at * S);
    }
    talk.breaks(false);
    talk.says("a", -20 * S, done(counted(qwen(-20 * S), 3_000, 0), 7 * S));
    talk.read(75 * S);
    talk
}

/// One whose parent is not in the base, alone; then another one, that finishes.
fn without_parent() -> Talk {
    let mut talk = Talk::new();
    talk.conn.execute_batch("delete from message; delete from session").unwrap();
    talk.launches("a", "gone", "general", -20 * S, counted(qwen(-20 * S), 3_000, 0));
    talk.read(0);
    talk.launches("b", "gone", "explore", 3 * S, qwen(3 * S));
    talk.read(4 * S);
    talk.says("b", 3 * S, done(counted(qwen(3 * S), 3_000, 0), 9 * S));
    talk.read(10 * S);
    talk
}

/// Who serves the model of Main and of one or two agents of the same role, a change in each read.
fn servers() -> Talk {
    let mut talk = Talk::new();
    talk.says("main", -30 * S, qwen(-30 * S));
    talk.launches("a", "main", "general", -20 * S, qwen(-20 * S));
    talk.read(0);
    talk.launches("b", "main", "general", 3 * S, open(3 * S, "gemma4:31b", "ollama"));
    talk.read(4 * S);
    let mut nobody = qwen(0);
    nobody.as_object_mut().unwrap().remove("providerID");
    talk.says("b", 7 * S, open(7 * S, "deepseek/deepseek-v3", "openrouter"));
    talk.says("main", 7 * S, nobody.clone());
    talk.read(8 * S);
    talk.says("b", 11 * S, open(11 * S, "qwen3:8b", "lmstudio"));
    talk.says("main", 11 * S, open(11 * S, "PRIV_ a name", "ollama"));
    talk.read(12 * S);
    talk.says("b", 15 * S, nobody.clone());
    talk.read(16 * S);
    talk.says("b", 19 * S, open(19 * S, "PRIV_ a name", "ollama"));
    talk.read(20 * S);
    talk.says("a", 23 * S, nobody);
    talk.read(24 * S);
    talk.says("a", 27 * S, open(27 * S, "PRIV_ a name", "ollama"));
    talk.read(28 * S);
    talk
}

/// One role for each thing that can be read of an agent, and two of the same one: a cut one and one that finished.
fn states() -> Talk {
    let mut talk = Talk::new();
    let at = -20 * S;
    let (count, end) = (|data| counted(data, 2_000, 0), -5 * S);
    talk.says("main", -30 * S, count(qwen(-30 * S)));
    let mut unnamed = count(qwen(at));
    unnamed.as_object_mut().unwrap().remove("modelID");
    for (id, name, data) in [
        ("a", "trabaja", count(qwen(at))),
        ("b", "trabaja-sin-cuenta", qwen(at)),
        ("c", "trabaja-sin-modelo", unnamed),
        ("d", "termino", done(count(qwen(at)), end)),
        ("e", "termino-sin-cuenta", done(qwen(at), end)),
        ("f", "termino-en-parte", done(count(qwen(at)), end)),
        ("g", "cortado", broken(count(qwen(at)), end, "MessageAbortedError")),
        ("h", "fallo-sin-cuenta", broken(qwen(at), end, "APIError")),
        ("i", "general", broken(count(qwen(at)), end, "MessageAbortedError")),
        ("j", "general", done(count(qwen(at)), end)),
    ] {
        talk.launches(id, "main", name, at, data);
    }
    // one too big to look at it: it is read in part
    let mut big = count(qwen(at - S));
    big["text"] = "PRIV_".repeat(250_000).into();
    talk.says("f", at - S, big);
    talk.read(0);
    talk
}

/// How long each one worked: a cut one 3 min, one that failed 4, and two of the same role, 2 min until it was cut and 5
/// until it finished. The last one is open and quiet for 12 min, so nobody knows whether it ended. Then the first one is
/// taken up again, and it finishes.
fn cut() -> Talk {
    let mut talk = Talk::new();
    let count = |at| counted(qwen(at), 2_000, 0);
    talk.says("main", -30 * S, count(-30 * S));
    for (id, name, from, minutes, error) in [
        ("a", "cortado", -15 * MIN, 3, Some("MessageAbortedError")),
        ("b", "fallo", -15 * MIN, 4, Some("APIError")),
        ("c", "general", -15 * MIN, 2, Some("MessageAbortedError")),
        ("d", "general", -10 * MIN, 5, None),
    ] {
        let end = from + minutes * MIN;
        let data = match error {
            Some(error) => broken(count(from), end, error),
            None => done(count(from), end),
        };
        talk.launches(id, "main", name, from, data);
    }
    talk.launches("e", "main", "callado", -12 * MIN, count(-12 * MIN));
    talk.read(0);
    talk.says("a", 3 * S, qwen(3 * S));
    talk.read(4 * S);
    talk.says("a", 3 * S, done(count(3 * S), 9 * S));
    talk.read(10 * S);
    talk
}

/// Main without anybody: at work, just ended, and a while later.
fn alone() -> Talk {
    let mut talk = Talk::new();
    talk.says("main", -30 * S, counted(qwen(-30 * S), 2_000, 0));
    talk.read(0);
    talk.says("main", -30 * S, done(counted(qwen(-30 * S), 2_000, 0), 3 * S));
    talk.read(4 * S);
    talk.read(4 * S + 6 * MIN);
    talk
}

#[test]
fn the_reader_gives_the_steps_of_the_chain() {
    let cases = [
        ("journey", journey()),
        ("underWay", under_way()),
        ("withoutParent", without_parent()),
        ("servers", servers()),
        ("states", states()),
        ("cut", cut()),
        ("alone", alone()),
    ];
    let made = Value::Object(cases.into_iter().map(|(name, talk)| (name.to_owned(), talk.steps.into())).collect::<Map<_, _>>());
    let text = serde_json::to_string_pretty(&made).unwrap();
    // AC17: neither what the base has of private nor where it is
    let folder = std::env::temp_dir();
    for private in ["PRIV", "\\\\", "opencode.db", folder.file_name().unwrap().to_str().unwrap()] {
        assert!(!text.contains(private), "{private}");
    }
    if std::env::var_os("AO_WRITE_FIXTURES").is_some() {
        std::fs::write(FILE, text + "\n").unwrap();
        return;
    }
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(FILE).expect("make it first, as said above")).unwrap();
    for (name, steps) in made.as_object().unwrap() {
        for (n, step) in steps.as_array().unwrap().iter().enumerate() {
            assert_eq!(*step, kept[name][n], "{name}, step {n}");
        }
    }
    assert!(made == kept, "a case or a step that is not made any more");
}
