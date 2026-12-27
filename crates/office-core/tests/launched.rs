//! Agents launched through Orca (docs/plan/tarea-unica.md, slice 8). Every id, folder and text here is invented; only
//! the shape of the answer of Orca and of the rollout is the one seen in P1.
use office_core::codex::{IncrementalReader, UPDATE_BYTES};
use office_core::launch::{is_launch, marks, Launches, Mark, MAX_MARKS, MAX_OUTPUT};
use office_core::notify::WaitEntry;
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns, MAX_COPIES};
use office_core::{
    Activity, Config, Delta, Dismissals, Informs, LaunchedBy, Office, PlaceView, ProcessProbe, SessionStatus, SessionView,
    Snapshot, ToolView, WaitReason,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;

const CLAUDE: &str = "207bc342-2222-4222-8222-222222222222";
const OTHER: &str = "307bc342-3333-4333-8333-333333333333";
const SAME: &str = "codex:01a29fe2-1111-4111-8111-111111111111";
const CHILD: &str = "codex:01a29fe2-2222-4222-8222-222222222222";
const TWO: &str = include_str!("fixtures/launched/dos-lanzamientos.txt");
/// The hour of the call.
const T: i64 = 1_797_969_720_000;
const MIN: i64 = 60_000;

/// `ms` after the call, as transcripts write it.
fn ts(ms: i64) -> String {
    let day = (20 * 60 + 2) * MIN + ms;
    let text = format!("2026-12-22T{:02}:{:02}:{:02}.{:03}Z", day / (60 * MIN), day / MIN % 60, day / 1_000 % 60, day % 1_000);
    assert_eq!(office_core::line::parse_ts(&text), T + ms, "{text}");
    text
}

fn mark_text(ms: i64, n: u32) -> String {
    format!("{}-{:032x}", T + ms, 0xabc0_0000_u128 + u128::from(n))
}

fn mark(ms: i64, n: u32) -> Mark {
    Mark::parse(&mark_text(ms, n)).unwrap()
}

/// The answers of Orca to `agent launch` and to `worktree create`, one after the other.
fn two(first: &str, second: &str) -> String {
    TWO.replace("\r\n", "\n").replace("@UNO@", first).replace("@DOS@", second)
}

fn reply(mark: &str) -> String {
    two(mark, "").split_inclusive("\n}\n").next().unwrap().to_owned()
}

// ---- transcripts ------------------------------------------------------------------------------

fn call(id: &str, tool: &str, command: &str, at: i64) -> Value {
    json!({"type": "assistant", "timestamp": ts(at), "message": {"id": format!("m{id}"), "model": "claude-opus-5-5",
        "stop_reason": "tool_use", "content": [{"type": "tool_use", "id": id, "name": tool, "input": {"command": command}}]}})
}

fn result(id: &str, content: impl Into<Value>, error: Option<bool>, at: i64) -> Value {
    let mut block = json!({"type": "tool_result", "tool_use_id": id, "content": content.into()});
    if let Some(error) = error {
        block["is_error"] = json!(error);
    }
    json!({"type": "user", "timestamp": ts(at), "message": {"role": "user", "content": [block]}, "toolUseResult": {"stdout": "PRIV-SALIDA"}})
}

fn codex_row(at: i64, kind: &str, payload: Value) -> Value {
    json!({"timestamp": ts(at), "type": kind, "payload": payload})
}

fn message(client_id: Value, at: i64) -> Value {
    let item = json!({"type": "UserMessage", "id": "item", "client_id": client_id, "content": [{"type": "text", "text": "PRIV-PEDIDO"}]});
    codex_row(at, "event_msg", json!({"type": "item_completed", "turn_id": "t1", "item": item}))
}

const LAUNCH: &str = "\"$ORCA\" agent launch --agent codex --json --prompt \"PRIV-PEDIDO\"";

/// Everything P1 had: a call, its result and the first message of the new session. Each case spoils one thing.
#[derive(Clone)]
struct Case {
    tool: &'static str,
    command: String,
    output: Value,
    error: Option<bool>,
    answered: i64,
    /// The `client_id` of the messages of the session that was launched.
    messages: Vec<Value>,
    more_claude: Vec<Value>,
    /// Extra fields of its header.
    header: Value,
    /// The id of a second session with the same messages.
    twin: bool,
}

impl Case {
    fn new() -> Case {
        Case {
            tool: "Bash",
            command: LAUNCH.into(),
            output: json!(reply(&mark_text(868, 1))),
            error: Some(false),
            answered: 3_808,
            messages: vec![json!(mark_text(868, 1))],
            more_claude: vec![],
            header: json!({}),
            twin: false,
        }
    }

    fn with(change: impl FnOnce(&mut Case)) -> Case {
        let mut case = Case::new();
        change(&mut case);
        case
    }

    fn claude(&self) -> Vec<Value> {
        let mut rows = vec![call("toolu_1", self.tool, &self.command, 0), result("toolu_1", self.output.clone(), self.error, self.answered)];
        rows.extend(self.more_claude.iter().cloned());
        rows
    }

    fn codex(&self) -> Vec<Value> {
        self.messages.iter().enumerate().map(|(n, id)| message(id.clone(), 5_000 + n as i64)).collect()
    }

    fn see(&self, world: &World) -> Snapshot {
        world.claude(CLAUDE, "wt/una", &self.claude());
        world.codex(CHILD, "wt/hija", &self.header, &self.codex());
        if self.twin {
            world.codex(SAME, "wt/otra", &json!({}), &self.codex());
        }
        world.read(T + 10_000)
    }

    fn links(&self) -> usize {
        self.see(&World::new()).sessions.iter().filter(|s| s.launched_by.is_some()).count()
    }
}

/// Sets when a file was created: the one of the test is made now, and the hours of its lines are invented.
fn born(path: &Path, at: i64) {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTimesExt;
        let at = std::time::UNIX_EPOCH + std::time::Duration::from_millis(at as u64);
        let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_times(std::fs::FileTimes::new().set_created(at)).unwrap();
    }
    #[cfg(not(windows))]
    let _ = (path, at);
}

struct Dead;

impl ProcessProbe for Dead {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

struct Pair<'a>(&'a Office, &'a IncrementalReader);

impl Readers for Pair<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        if id.starts_with("codex:") { self.1.folder(id) } else { self.0.folder(id) }
    }

    fn trace(&self, id: &str) -> Trace {
        if id.starts_with("codex:") { self.1.trace(id) } else { self.0.trace(id) }
    }
}

/// `PRIV-CASA/dev/app` with the worktrees `una`, `hija` and `otra`, and the transcripts of both tools.
struct World {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    cfg: Config,
}

impl World {
    fn new() -> World {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("PRIV-CASA");
        std::fs::create_dir_all(root.join("dev/app/.git")).unwrap();
        for name in ["una", "hija", "otra"] {
            let dir = root.join("wt").join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let git = root.join("dev/app/.git/worktrees").join(name);
            std::fs::write(dir.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        }
        let cfg = Config { claude_dir: root.join("claude"), use_session_registry: false, ..Config::default() };
        World { _tmp: tmp, root, cfg }
    }

    fn write(&self, path: &Path, rows: Vec<Value>) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, rows.iter().map(|row| format!("{row}\n")).collect::<String>()).unwrap();
        born(path, T - 2 * MIN);
        filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(T / 1_000 + 9, 0)).unwrap();
    }

    fn claude(&self, id: &str, folder: &str, rows: &[Value]) {
        let first = json!({"type": "user", "timestamp": ts(-MIN), "cwd": self.root.join(folder), "gitBranch": "alejo/una",
            "message": {"role": "user", "content": "PRIV-PEDIDO"}});
        self.write(&self.root.join(format!("claude/projects/C--x/{id}.jsonl")), [&[first], rows].concat());
    }

    /// A session made at `at` as a copy of another one: its lines are older than its file.
    fn copied(&self, id: &str, folder: &str, rows: &[Value], at: i64) {
        self.claude(id, folder, rows);
        born(&self.root.join(format!("claude/projects/C--x/{id}.jsonl")), T + at);
    }

    fn codex_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("codex/2026/12/22/rollout-2026-12-22T20-02-04-{}.jsonl", id.strip_prefix("codex:").unwrap()))
    }

    fn codex(&self, id: &str, folder: &str, header: &Value, rows: &[Value]) {
        let mut meta = json!({"id": id.strip_prefix("codex:").unwrap(), "cwd": self.root.join(folder)});
        meta.as_object_mut().unwrap().extend(header.as_object().unwrap().clone());
        let first = [
            codex_row(3_738, "session_meta", meta),
            codex_row(4_900, "event_msg", json!({"type": "task_started", "turn_id": "t1"})),
            codex_row(4_950, "turn_context", json!({"model": "gpt-6.2-sol", "turn_id": "t1"})),
        ];
        let used = json!({"input_tokens": 10, "output_tokens": 5, "total_tokens": 15});
        let last = codex_row(9_000, "event_msg", json!({"type": "token_count", "info": {"total_token_usage": used}}));
        self.write(&self.codex_path(id), [&first, rows, &[last]].concat());
    }

    fn readers(&self, now: i64) -> (Office, IncrementalReader) {
        let mut office = Office::new(self.cfg.clone(), Box::new(Dead));
        office.initial_scan(now);
        let mut reader = IncrementalReader::new(self.root.join("codex"));
        reader.rescan(now, &self.cfg).unwrap();
        while reader.has_pending() {
            reader.update(now, UPDATE_BYTES, &self.cfg);
        }
        (office, reader)
    }

    /// What the app shows when it opens.
    fn read(&self, now: i64) -> Snapshot {
        let (office, reader) = self.readers(now);
        let mut all = office.snapshot();
        all.sessions.extend(reader.snapshot(now, &self.cfg).sessions);
        let mut book = Book::new(Box::new(LocalDisk), Some(&self.root));
        book.snapshot(&mut all, &Pair(&office, &reader), &Dismissals::default(), now);
        all
    }
}

fn by(session: &str, agent: &str) -> Option<LaunchedBy> {
    Some(LaunchedBy { session_id: session.into(), agent_id: agent.into() })
}

fn find<'a>(all: &'a Snapshot, id: &str) -> &'a SessionView {
    all.sessions.iter().find(|s| s.id == id).unwrap()
}

// ---- AC44: with the mark ----------------------------------------------------------------------

#[test]
fn ac44_one_result_with_two_launches_joins_both_also_from_a_child_worktree() {
    let world = World::new();
    let (first, second) = (mark_text(868, 1), mark_text(3_417, 2));
    let case = Case::with(|c| {
        c.command = "o=orca; $o agent launch --json && $o worktree create --json".into();
        c.output = json!(two(&first, &second));
    });
    world.claude(CLAUDE, "wt/una", &case.claude());
    world.codex(SAME, "wt/una", &json!({}), &[message(json!(first), 5_000)]);
    world.codex(CHILD, "wt/hija", &json!({}), &[message(json!(second), 7_138), message(json!(mark_text(8_000, 9)), 8_000)]);
    let all = world.read(T + 10_000);

    assert_eq!(all.places.len(), 1, "no task of its own for any of them");
    let place = &all.places[0];
    assert_eq!((place.name.as_deref(), place.holder_id.as_str()), (Some("una"), CLAUDE));
    assert_eq!(place.session_ids, [CLAUDE, SAME, CHILD], "the launched ones at the end");
    assert_eq!(place.legs.iter().map(|leg| leg.session_id.as_str()).collect::<Vec<_>>(), [CLAUDE]);
    assert!(all.sessions.iter().all(|s| s.place_id.as_ref() == Some(&place.id)));
    assert_eq!(find(&all, CLAUDE).launched_by, None);
    // as the contract says it, word by word
    for id in [SAME, CHILD] {
        assert_eq!(serde_json::to_value(find(&all, id)).unwrap()["launchedBy"], json!({"sessionId": CLAUDE, "agentId": "main"}));
    }
    assert!(serde_json::to_value(find(&all, CLAUDE)).unwrap().get("launchedBy").is_none());
}

#[test]
fn ac44_the_shapes_of_a_launch_that_join() {
    assert_eq!(Case::new().links(), 1);
    let id = mark_text(868, 1);
    let cases = [
        ("PowerShell", Case::with(|c| c.tool = "PowerShell")),
        ("a worktree", Case::with(|c| {
            c.command = "& $orca worktree create --json".into();
            c.output = json!(two("", &id));
        })),
        ("text blocks", Case::with(|c| c.output = json!([{"type": "text", "text": reply(&id)}]))),
        ("without `is_error`", Case::with(|c| c.error = None)),
        ("text around", Case::with(|c| c.output = json!(format!("PRIV-AVISO\r\n{}listo\n", reply(&id).replace('\n', "\r\n"))))),
        ("after an object that is not of a launch", Case::with(|c| c.output = json!(format!("{{\"ok\":true}}\n{{x\n{}", reply(&id))))),
        ("after one that failed", Case::with(|c| c.output = json!(two("", &id).replacen("true", "false", 1)))),
        ("2 s before the call", Case::with(|c| {
            c.output = json!(reply(&mark_text(-2_000, 1)));
            c.messages = vec![json!(mark_text(-2_000, 1))];
        })),
        ("2 s after the result", Case::with(|c| {
            c.output = json!(reply(&mark_text(5_808, 1)));
            c.messages = vec![json!(mark_text(5_808, 1))];
        })),
        // a later look at the same id is not a launch: its hour is out of that call
        ("looked at later", Case::with(|c| {
            c.more_claude = vec![call("toolu_2", "Bash", "cat log # agent launch", 9_000), result("toolu_2", reply(&id), Some(false), 9_500)];
        })),
        ("read twice", Case::with(|c| c.more_claude = Case::new().claude())),
    ];
    for (name, case) in cases {
        assert_eq!(case.links(), 1, "{name}");
    }
}

#[test]
fn ac44_a_subagent_is_the_one_that_launched() {
    let world = World::new();
    world.claude(CLAUDE, "wt/una", &[call("toolu_0", "Read", "", -500)]);
    let sub = world.root.join(format!("claude/projects/C--x/{CLAUDE}/subagents/agent-abc.jsonl"));
    world.write(&sub, Case::new().claude());
    world.codex(CHILD, "wt/hija", &json!({}), &Case::new().codex());
    let all = world.read(T + 10_000);
    assert_eq!(find(&all, CHILD).launched_by, by(CLAUDE, "abc"));
    assert!(find(&all, CLAUDE).agents.iter().any(|agent| agent.id == "abc"));

    // the same call in the transcript of two agents: nobody knows which one made it
    world.claude(CLAUDE, "wt/una", &Case::new().claude());
    assert_eq!(find(&world.read(T + 10_000), CHILD).launched_by, None);
}

/// The order P1 had: Orca answers, the session begins, and more than a second later its first message is written.
#[test]
fn ac44_a_launch_as_it_happens() {
    let world = World::new();
    let case = Case::new();
    let rows = case.claude();
    world.claude(CLAUDE, "wt/una", &rows[..1]);
    let (mut office, mut reader) = world.readers(T + 100);
    let mut book = Book::new(Box::new(LocalDisk), Some(&world.root));
    let mut seen = Seen::default();
    let mut all = office.snapshot();
    book.snapshot(&mut all, &Pair(&office, &reader), &Dismissals::default(), T + 100);
    seen.sessions.extend(all.sessions.into_iter().map(|s| (s.id.clone(), s)));
    seen.places.extend(all.places.into_iter().map(|p| (p.id.clone(), p)));

    // Claude goes on reading its answer while Codex writes: each one tells about its own
    let more = [rows.as_slice(), &[call("toolu_2", "Bash", "ls", 5_100)]].concat();
    let steps: [(i64, usize, usize); 4] = [(3_900, 2, 0), (4_920, 2, 2), (5_020, 2, 4), (5_200, 3, 4)];
    let path = world.codex_path(CHILD);
    world.codex(CHILD, "wt/hija", &case.header, &case.codex());
    let text = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(&path).unwrap();
    let mut links = Vec::new();
    for (at, claude, codex) in steps {
        let now = T + at;
        if codex > 0 {
            let part: String = text.split_inclusive('\n').take(codex).collect();
            std::fs::write(&path, part).unwrap();
            reader.queue_paths([path.clone()]);
            reader.update(now, UPDATE_BYTES, &world.cfg);
        }
        world.claude(CLAUDE, "wt/una", &more[..claude]);
        // the host of Codex sends only what changed of its view
        let codex: Vec<_> = reader.snapshot(now, &world.cfg).sessions;
        let known = |s: &SessionView| seen.sessions.get(&s.id).is_some_and(|k| k.last_activity_at == s.last_activity_at);
        let fresh: Vec<_> = codex.into_iter().filter(|s| !known(s)).collect();
        let mut deltas = vec![office.poll(now)];
        for mut s in fresh {
            let agents = std::mem::take(&mut s.agents).into_iter().map(|a| (s.id.clone(), a)).collect();
            deltas.push(Some(Delta { sessions_upserted: vec![s], agents_upserted: agents, ..Delta::default() }));
        }
        for delta in deltas.into_iter().flatten() {
            if let Some(delta) = book.apply(delta, &Pair(&office, &reader), &Dismissals::default(), now) {
                seen.apply(&delta);
            }
        }
        links.push((seen.places.len(), seen.sessions.values().filter(|s| s.launched_by.is_some()).count()));
    }
    // a task of its own only until its message is read
    assert_eq!(links, [(1, 0), (2, 0), (2, 0), (1, 1)]);
}

// ---- AC52: without proof ------------------------------------------------------------------------

#[test]
fn ac52_nothing_is_joined_without_the_whole_proof() {
    let id = mark_text(868, 1);
    let own = |change: &dyn Fn(&str) -> String| Case::with(|c| c.output = json!(change(&reply(&mark_text(868, 1)))));
    let cases = [
        // the call
        ("another tool", Case::with(|c| c.tool = "Read")),
        ("not a launch", Case::with(|c| c.command = "orca agent list --json".into())),
        // the result
        ("in a text", own(&|_| format!("el id es {}\n", mark_text(868, 1)))),
        ("in the middle of a line", own(&|reply| format!("respuesta: {}", reply.replace('\n', "")))),
        ("not at the start of a line", own(&|reply| reply.lines().map(|line| format!("  {line}\n")).collect())),
        ("inside another object", own(&|reply| format!("{{\"log\":{reply}}}"))),
        ("inside a text of another object", own(&|reply| json!({"ok": true, "result": {"log": reply}}).to_string())),
        ("in another field", own(&|reply| reply.replace("messageId", "operationId2").replace("PRIV-RUNTIME", "\\\"messageId\\\""))),
        ("cut", own(&|reply| reply[..reply.len() - 3].to_owned())),
        ("cut before another object", own(&|reply| format!("{}\n{{\"y\":1}}", &reply[..reply.len() - 3]))),
        ("inside one that is cut", own(&|reply| format!("{{\"todos\":[\n{reply}"))),
        ("cut by its size", own(&|reply| format!("{}\n{reply}", "x".repeat(MAX_OUTPUT + 1 - reply.len())))),
        ("not ok", own(&|reply| reply.replace("\"ok\": true", "\"ok\": false"))),
        ("ok as a text", own(&|reply| reply.replace("\"ok\": true", "\"ok\": \"true\""))),
        ("without ok", own(&|reply| reply.replace("\"ok\": true,", ""))),
        ("two ids that do not agree", own(&|_| {
            json!({"ok": true, "result": {"prompt": {"messageId": mark_text(868, 1)}, "launch": {"prompt": {"messageId": mark_text(868, 2)}}}}).to_string()
        })),
        ("an error", Case::with(|c| c.error = Some(true))),
        // the hour
        ("made before the call", Case::with(|c| {
            c.output = json!(reply(&mark_text(-2_001, 1)));
            c.messages = vec![json!(mark_text(-2_001, 1))];
        })),
        ("made after the result", Case::with(|c| {
            c.output = json!(reply(&mark_text(5_809, 1)));
            c.messages = vec![json!(mark_text(5_809, 1))];
        })),
        // the message
        ("another id", Case::with(|c| c.messages = vec![json!(mark_text(868, 2))])),
        ("the second message", Case::with(|c| c.messages = vec![json!(mark_text(9, 9)), json!(id)])),
        ("the second message, after one without id", Case::with(|c| c.messages = vec![Value::Null, json!(id)])),
        ("the second message, after one with another shape", Case::with(|c| c.messages = vec![json!({"x": 1}), json!(id)])),
        // who
        ("two sessions", Case::with(|c| c.twin = true)),
        ("a fork", Case::with(|c| c.header = json!({"forked_from_id": "01a29fe2-9999-4999-8999-999999999999"}))),
        ("two calls", Case::with(|c| {
            c.more_claude = vec![call("toolu_2", "Bash", LAUNCH, 100), result("toolu_2", reply(&id), Some(false), 3_900)];
        })),
    ];
    for (name, case) in cases {
        let all = case.see(&World::new());
        assert!(all.sessions.iter().any(|s| s.id == CHILD), "{name}: it is still seen");
        assert_eq!(all.sessions.iter().filter(|s| s.launched_by.is_some()).count(), 0, "{name}");
        assert!(all.places.iter().any(|p| p.holder_id == CHILD), "{name}: as a task of its own");
    }
}

#[test]
fn ac52_the_same_launch_in_two_sessions_is_of_none() {
    let world = World::new();
    // a session of Claude that was forked keeps the lines of the first one
    world.claude(CLAUDE, "wt/una", &Case::new().claude());
    world.claude(OTHER, "wt/otra", &Case::new().claude());
    world.codex(CHILD, "wt/hija", &json!({}), &Case::new().codex());
    assert_eq!(find(&world.read(T + 10_000), CHILD).launched_by, None);
}

/// A copy of the session that launched has the call and its result, with their hours, in a file made later.
#[test]
fn ac52_a_copied_session_launched_nothing_of_what_it_copied() {
    let world = World::new();
    let case = Case::new();
    world.claude(CLAUDE, "wt/una", &case.claude());
    world.codex(CHILD, "wt/hija", &json!({}), &case.codex());
    // even if it was made right after the call, and with a launch of its own
    let own = [call("toolu_2", "Bash", LAUNCH, 7_000), result("toolu_2", reply(&mark_text(7_100, 2)), Some(false), 7_200)];
    world.copied(OTHER, "wt/otra", &[case.claude(), own.to_vec()].concat(), 1);
    world.codex(SAME, "wt/otra", &json!({}), &[message(json!(mark_text(7_100, 2)), 7_500)]);
    let all = world.read(T + 10_000);
    assert_eq!((find(&all, CHILD).launched_by.clone(), find(&all, SAME).launched_by.clone()), (by(CLAUDE, "main"), by(OTHER, "main")));

    // the app opens again, and only the copy is left
    std::fs::remove_file(world.root.join(format!("claude/projects/C--x/{CLAUDE}.jsonl"))).unwrap();
    let all = world.read(T + 10_000);
    assert_eq!((find(&all, CHILD).launched_by.clone(), find(&all, SAME).launched_by.clone()), (None, by(OTHER, "main")));

    // the copy of a subagent is told by its own file
    let world = World::new();
    world.claude(CLAUDE, "wt/una", &[call("toolu_0", "Read", "", -500)]);
    let sub = world.root.join(format!("claude/projects/C--x/{CLAUDE}/subagents/agent-abc.jsonl"));
    world.write(&sub, case.claude());
    world.codex(CHILD, "wt/hija", &json!({}), &case.codex());
    assert_eq!(find(&world.read(T + 10_000), CHILD).launched_by, by(CLAUDE, "abc"));
    born(&sub, T + 1);
    assert_eq!(find(&world.read(T + 10_000), CHILD).launched_by, None);
}

/// If the hour of a file does not say that it is a copy, a mark that two ever had proves nothing any more.
#[test]
fn ac52_a_mark_that_two_ever_had_joins_nobody_again() {
    // a second launcher, that comes before the first one leaves or after it
    for together in [true, false] {
        let mut bench = Bench::pair("wt/una", "wt/hija");
        if !together {
            bench.dismissals.insert(CLAUDE, T + MIN, T + MIN);
            bench.gone(&[CLAUDE], T + MIN);
        }
        let copy = bench.put(OTHER, "wt/otra", T + MIN);
        bench.launched(OTHER, &[mark(868, 1)]);
        bench.show(vec![copy], T + MIN);
        bench.gone(&[CLAUDE], T + MIN);
        assert_eq!(bench.by(CHILD), None, "{together}");
        // neither when the first one is alone again
        bench.gone(&[OTHER], T + 2 * MIN);
        bench.dismissals.remove(CLAUDE);
        let claude = bench.put(CLAUDE, "wt/una", T);
        bench.show(vec![claude], T + 2 * MIN);
        assert_eq!(bench.by(CHILD), None, "{together}");
    }
    // a second session with the same first message
    for together in [true, false] {
        let mut bench = Bench::pair("wt/una", "wt/hija");
        if !together {
            bench.dismissals.insert(CHILD, T + MIN, T + MIN);
            bench.gone(&[CHILD], T + MIN);
        }
        let twin = bench.put(SAME, "wt/otra", T + MIN);
        bench.trace(SAME).mark = Some(mark(868, 1));
        bench.show(vec![twin], T + MIN);
        bench.dismissals.insert(CHILD, T + MIN, T + MIN);
        bench.gone(&[CHILD], T + MIN);
        assert_eq!(bench.by(SAME), None, "{together}");
    }
}

/// The marks that are remembered have a limit. What was forgotten joins nobody, and new launches still do.
#[test]
fn ac52_a_forgotten_mark_joins_nobody() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    let old = "codex:vieja";
    bench.launched(CLAUDE, &[mark(868, 1), mark(900, 3)]);
    let (claude, view) = (bench.put(CLAUDE, "wt/una", T), bench.put(old, "wt/hija", T));
    bench.trace(old).mark = Some(mark(900, 3));
    bench.show(vec![claude, view], T);
    assert_eq!(bench.by(old), by(CLAUDE, "main"));
    let copy = bench.put(OTHER, "wt/otra", T);
    bench.launched(OTHER, &[mark(868, 1)]);
    bench.show(vec![copy.clone()], T);
    bench.gone(&[OTHER], T);
    for round in 0..17 {
        let marks: Vec<Mark> = (0..256).map(|n| mark(1_000 + round, n)).collect();
        bench.launched(OTHER, &marks);
        bench.show(vec![copy.clone()], T);
    }
    let newer = mark(9_000, 2);
    assert_eq!(bench.by(old), None, "the oldest ones were forgotten");
    bench.launched(CLAUDE, &[mark(868, 1), mark(900, 3), newer]);
    let (claude, twin, new) = (bench.put(CLAUDE, "wt/una", T), bench.put(CHILD, "wt/hija", T), bench.put(SAME, "wt/hija", T));
    bench.trace(SAME).mark = Some(newer);
    // read again from the start: nobody would remember that it was of two
    bench.dismissals.insert(CHILD, T, T);
    bench.gone(&[CHILD], T);
    bench.dismissals.remove(CHILD);
    bench.show(vec![claude, twin, new], T);
    assert_eq!((bench.by(CHILD), bench.by(old), bench.by(SAME)), (None, None, by(CLAUDE, "main")));
}

#[test]
fn ac52_a_subagent_of_codex_has_no_mark() {
    let world = World::new();
    let parent = SAME.strip_prefix("codex:").unwrap();
    let spawn = json!({"source": {"subagent": {"thread_spawn": {"parent_thread_id": parent}}}});
    let own = |row: Value| {
        let mut row = row;
        row["payload"]["thread_id"] = json!(CHILD.strip_prefix("codex:").unwrap());
        row
    };
    world.codex(SAME, "wt/una", &json!({}), &[]);
    world.codex(CHILD, "wt/una", &spawn, &[own(message(json!(mark_text(868, 1)), 5_000))]);
    let (_, reader) = world.readers(T + 10_000);
    assert!(reader.trace(CHILD).turns.is_some(), "it was read");
    assert_eq!((reader.trace(CHILD).mark, reader.trace(SAME).mark), (None, None));
}

#[test]
fn ac52_a_message_that_was_lost_may_have_been_the_first() {
    for lost in ["{\"cortada\":\n".to_owned(), format!("{{\"x\":\"{}\"}}\n", "x".repeat(office_core::tail::MAX_LINE))] {
        let world = World::new();
        world.codex(CHILD, "wt/hija", &json!({}), &Case::new().codex());
        let path = world.codex_path(CHILD);
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(world.readers(T + 10_000).1.trace(CHILD).mark, Some(mark(868, 1)));
        let (head, tail) = text.split_once('\n').unwrap();
        std::fs::write(&path, format!("{head}\n{lost}{tail}")).unwrap();
        assert_eq!(world.readers(T + 10_000).1.trace(CHILD).mark, None);
    }
}

#[test]
fn a_first_message_far_from_the_start_is_found_and_the_file_is_read_once() {
    let world = World::new();
    // P1 had it at 168 KB
    let filler = codex_row(4_960, "response_item", json!({"type": "message", "role": "developer", "content": "x".repeat(200 * 1024)}));
    let rows = [vec![filler.clone()], Case::new().codex(), vec![filler; 12]].concat();
    world.codex(CHILD, "wt/hija", &json!({}), &rows);
    let size = std::fs::metadata(world.codex_path(CHILD)).unwrap().len() as usize;
    let mut reader = IncrementalReader::new(world.root.join("codex"));
    reader.rescan(T + 10_000, &world.cfg).unwrap();
    let mut read = 0;
    while reader.has_pending() {
        let stats = reader.update(T + 10_000, UPDATE_BYTES, &world.cfg);
        assert!(stats.bytes_read <= UPDATE_BYTES, "never more than one turn of the worker");
        read += stats.bytes_read;
    }
    assert_eq!((read, reader.trace(CHILD).mark), (size, Some(mark(868, 1))));
    reader.rescan(T + 11_000, &world.cfg).unwrap();
    assert_eq!(reader.update(T + 11_000, UPDATE_BYTES, &world.cfg).bytes_read, 0);
}

// ---- what comes from outside: bounds and privacy ------------------------------------------------------

#[test]
fn only_the_shape_of_a_mark_is_a_mark() {
    let good = mark_text(0, 1);
    assert!(Mark::parse(&good).is_some_and(|mark| mark.at() == T));
    let bad = [
        String::new(),
        good[1..].into(),
        format!("1{good}"),
        good.replace("abc", "ABC"),
        good.replace("abc", "xyz"),
        good.replace('-', "_"),
        good.replacen('1', "+", 1),
        good[..good.len() - 1].into(),
        format!("{good}0"),
        format!("{good}\n"),
        format!(" {good}"),
        "207bc342-2222-4222-8222-222222222222".into(),
        "٣".repeat(13) + &good[13..],
    ];
    for text in bad {
        assert!(Mark::parse(&text).is_none(), "{text:?}");
    }
}

#[test]
fn only_a_shell_that_names_a_launch_is_one() {
    for command in [LAUNCH, "orca worktree create x", "& $env:O agent launch"] {
        assert!(is_launch("Bash", command) && is_launch("PowerShell", command));
        assert!(!is_launch("Agent", command) && !is_launch("bash", command));
    }
    for command in ["", "orca", "orca agent list", "agent  launch", "worktree list"] {
        assert!(!is_launch("Bash", command), "{command}");
    }
}

#[test]
fn a_result_is_read_up_to_its_bounds() {
    let many: String = (0..40).map(|n| reply(&mark_text(868, n))).collect();
    assert_eq!(marks(&many), (0..MAX_MARKS as u32).map(|n| mark(868, n)).collect::<Vec<_>>());
    assert_eq!(marks(&reply(&mark_text(868, 1)).repeat(20)), [mark(868, 1)], "the same one again is not another");
    // the bound falls in the middle of a letter
    let text = "ñ".repeat(MAX_OUTPUT / 2 - 1);
    assert!(marks(&format!("x{text}\n{}", reply(&mark_text(868, 1)))).is_empty());
    let inside = reply(&mark_text(868, 1));
    assert_eq!(marks(&format!("{}\n{inside}{}", "x".repeat(MAX_OUTPUT - inside.len() - 1), "z".repeat(99))), [mark(868, 1)]);

    // some text that only looks like an object is skipped, and too much of it ends the search
    let after = |broken: usize| marks(&format!("{}{inside}", "{no es json}\n".repeat(broken)));
    assert_eq!((after(3), after(20)), (vec![mark(868, 1)], vec![]));

    // hostile ones: nested without end, and a lot of objects that never close or do not parse
    let started = std::time::Instant::now();
    let id = "\"messageId\"\n";
    for hostile in ["{\"a\":", "{\"a\":[\n", "{\n", "{}\n", "{\"a\":[1,1,1,1,1,1,1,1]x\n", "\n"] {
        assert!(marks(&(id.to_owned() + &hostile.repeat(MAX_OUTPUT / hostile.len()))).is_empty());
    }
    let long = format!("{id}{}", format!("{{\"a\":[{}\n", "1,".repeat(8_000)).repeat(15));
    assert!(marks(&long).is_empty());
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
}

/// Only an object that is alone from the start of its line, and when it is sure that nothing is open before it.
#[test]
fn an_object_inside_another_value_does_not_count() {
    let (one, two) = (mark_text(868, 1), mark_text(868, 2));
    let flat = |mark: &str| json!({"ok": true, "result": {"prompt": {"messageId": mark}}}).to_string();
    for inside in [
        format!("[\n{}]\n", reply(&one)),
        format!("[\n{},\n{}]\n", flat(&one), flat(&two)),
        format!("[[],\n{}\n]", flat(&one)),
        // open and cut, or that breaks later
        format!("[\n{}\n", flat(&one)),
        format!("[\n{}\nno es json\n{}\n", flat(&one), flat(&two)),
        format!("[1\n{}\n", flat(&one)),
        format!("{{\"a\": 1\n{}\n", flat(&one)),
        format!("{{\"a\": 1,\n{}\n", flat(&one)),
        // open in the middle of a line
        format!("log: [\n{}\n]\n", flat(&one)),
        format!("log: [\n{}\n", flat(&one)),
        format!("log: [1,\n{}\n", flat(&one)),
        format!("log: [1\n,2,3\n{}\n]\n", flat(&one)),
        // glued to the one before
        format!("{{}}{}\n", flat(&one)),
        format!("{{}} {}", reply(&one)),
        format!("[]{}\n", flat(&one)),
    ] {
        assert_eq!(marks(&inside), [], "{inside}");
    }
    let both = [mark(868, 1), mark(868, 2)];
    for apart in [
        format!("{}{}", reply(&one), reply(&two)),
        format!("{}\r\n\r\n{}", flat(&one), flat(&two)),
        format!("[1, 2]\n{}\n[12:00] listo\n{}", flat(&one), flat(&two)),
        format!("[1] 4242\n{}[\n1]\n{}", reply(&one), flat(&two)),
        format!("{}{{}}\n{}", reply(&one), flat(&two)),
    ] {
        assert_eq!(marks(&apart), both, "{apart}");
    }
    assert_eq!(marks(&(flat(&one) + &flat(&two))), both[..1], "only the first one begins the line");
}

#[test]
fn what_a_session_remembers_is_bounded() {
    let mut launches = Launches::default();
    for n in 0..1_000 {
        let id = format!("toolu_{n}");
        launches.call("main", &id, T);
        launches.answer("main", &id, T + 10, &[mark(5, n)]);
    }
    assert_eq!(launches.claims().len(), 256);
    assert_eq!(launches.claims()[255].mark, mark(5, 999), "the newest ones stay");
    // calls without a result are forgotten, and so is one with an endless id
    let mut launches = Launches::default();
    for n in 0..100 {
        launches.call("main", &format!("toolu_{n}"), T);
    }
    let long = "x".repeat(201);
    launches.call("main", &long, T);
    for id in ["toolu_0", long.as_str()] {
        launches.answer("main", id, T + 10, &[mark(5, 1)]);
    }
    launches.call("main", "sin-hora", 0);
    launches.answer("main", "sin-hora", T + 10, &[mark(5, 1)]);
    assert!(launches.claims().is_empty());
    launches.answer("otro", "toolu_99", T + 10, &[mark(5, 1)]);
    assert!(launches.claims().is_empty(), "the call was of another agent");
    launches.answer("main", "toolu_99", T + 10, &(0..40).map(|n| mark(5, n)).collect::<Vec<_>>());
    assert_eq!(launches.claims().len(), MAX_MARKS);
}

#[test]
fn nothing_of_a_launch_leaves_the_core_but_who_made_it() {
    let world = World::new();
    let (first, second) = (mark_text(868, 1), mark_text(3_417, 2));
    let case = Case::with(|c| {
        c.output = json!(two(&first, &second));
        c.messages = vec![json!(second)];
    });
    let all = case.see(&world);
    assert_eq!(find(&all, CHILD).launched_by, by(CLAUDE, "main"));
    let events: String = case.claude().iter().map(|row| {
        let events = office_core::line::parse_line(row.to_string().as_bytes()).unwrap();
        format!("{:?}", events.iter().filter(|e| format!("{e:?}").starts_with("Launch")).collect::<Vec<_>>())
    }).collect();
    assert!(events.contains("LaunchCall") && events.contains("LaunchMarks"), "{events}");
    // the command of Main is shown while it waits for a permission, as always: here the call is over
    for text in [serde_json::to_string(&all).unwrap(), format!("{all:?}"), events] {
        for private in ["PRIV-CASA", "PRIV-SES", "PRIV-MANGO", "PRIV-W", "PRIV-RU", "PRIV-RAMA", "PRIV-OP", "PRIV-SALIDA", "PRIV-DETALLE", "PRIV-PEDIDO", "req_inventado", &first, &second, &first[14..], &first[..13]] {
            assert!(!text.contains(private), "{private}");
        }
    }
}

// ---- the book: what comes first, who leaves and who comes back -------------------------------------------

#[derive(Default)]
struct Reads {
    folders: HashMap<String, PathBuf>,
    traces: HashMap<String, Trace>,
}

impl Readers for Reads {
    fn folder(&self, id: &str) -> Option<Folder> {
        Folder::new(self.folders.get(id)?.to_str()?)
    }

    fn trace(&self, id: &str) -> Trace {
        self.traces.get(id).cloned().unwrap_or_default()
    }
}

fn session(id: &str, started: i64, last: i64, status: &str) -> SessionView {
    let codex = id.starts_with("codex:");
    let tool = if codex { ToolView::new("codex", "Codex", &[Informs::Status]) } else { ToolView::new("claude", "Claude", &[]) };
    serde_json::from_value(json!({
        "id": id, "tool": tool, "title": id, "project": "x", "cwd": "", "status": status, "source": "mtime",
        "startedAt": started, "lastActivityAt": last, "archivedDone": 0, "agents": [{
            "id": "main", "role": {"key": "boss", "label": "Main", "color": "#000000", "room": "boss"},
            "activity": if status == "working" { "running" } else { "waiting" }, "toolName": "Bash",
            "activitySince": last, "startedAt": started, "lastActivityAt": last, "spawnDepth": 0, "model": "m",
            "tokens": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "context": 0, "partial": true},
        }],
    }))
    .unwrap()
}

/// What the window does with a delta (`store.ts`).
#[derive(Default, Debug, Clone, PartialEq)]
struct Seen {
    sessions: BTreeMap<String, SessionView>,
    places: BTreeMap<String, PlaceView>,
}

impl Seen {
    fn apply(&mut self, delta: &Delta) {
        for id in &delta.sessions_removed {
            self.sessions.remove(id);
        }
        for head in &delta.sessions_upserted {
            let agents = self.sessions.get(&head.id).map(|s| s.agents.clone()).unwrap_or_default();
            self.sessions.insert(head.id.clone(), SessionView { agents, ..head.clone() });
        }
        for (id, agent) in &delta.agents_upserted {
            self.sessions.get_mut(id).expect("agent of an unknown session").agents = vec![agent.clone()];
        }
        for id in &delta.places_removed {
            assert!(self.places.remove(id).is_some(), "a place that was never sent");
        }
        for place in &delta.places_upserted {
            self.places.insert(place.id.clone(), place.clone());
        }
        self.check();
    }

    fn of(snapshot: &Snapshot) -> Seen {
        let mut seen = Seen::default();
        for s in &snapshot.sessions {
            assert!(seen.sessions.insert(s.id.clone(), s.clone()).is_none(), "repeated session");
        }
        for p in &snapshot.places {
            assert!(seen.places.insert(p.id.clone(), p.clone()).is_none(), "repeated place");
        }
        seen.check();
        seen
    }

    /// Every session is in one task, and a launched one is only an agent of the task of whoever launched it.
    fn check(&self) {
        let mut listed = HashSet::new();
        for place in self.places.values() {
            assert!(place.session_ids.contains(&place.holder_id), "the one that has the task is on screen");
            for id in &place.session_ids {
                assert!(listed.insert(id), "a repeated row");
                assert_eq!(self.sessions[id].place_id.as_ref(), Some(&place.id));
            }
            let launched = |id: &str| self.sessions.get(id).is_some_and(|s| s.launched_by.is_some());
            assert!(!launched(&place.holder_id) && !launched(&place.session_ids[0]), "a launched one has the task");
            assert!(place.legs.iter().all(|leg| !launched(&leg.session_id)), "a launched one has a leg");
        }
        assert_eq!(listed.len(), self.sessions.len(), "a session without a task");
        for s in self.sessions.values() {
            if let Some(by) = &s.launched_by {
                assert_eq!(self.sessions[&by.session_id].place_id, s.place_id);
            }
        }
    }
}

struct Bench {
    world: Rc<World>,
    book: Book,
    reads: Reads,
    dismissals: Dismissals,
    seen: Seen,
}

impl Bench {
    fn new() -> Bench {
        Bench::over(&Rc::new(World::new()))
    }

    fn over(world: &Rc<World>) -> Bench {
        let world = world.clone();
        let book = Book::new(Box::new(LocalDisk), Some(&world.root));
        Bench { world, book, reads: Reads::default(), dismissals: Dismissals::default(), seen: Seen::default() }
    }

    /// A session that works in `folder`, with one turn since `started`.
    fn put(&mut self, id: &str, folder: &str, started: i64) -> SessionView {
        self.reads.folders.insert(id.into(), self.world.root.join(folder));
        let turns = self.trace(id).turns.get_or_insert_with(Turns::default);
        turns.ask(started);
        turns.answer(started + 1, Some("m"));
        session(id, started, started + 1, "working")
    }

    fn trace(&mut self, id: &str) -> &mut Trace {
        self.reads.traces.entry(id.into()).or_default()
    }

    /// `id` launched the sessions with these marks, one call each.
    fn launched(&mut self, id: &str, marks: &[Mark]) {
        let mut launches = Launches::default();
        for mark in marks {
            let call = format!("{id}-{mark:?}-{}", launches.claims().len());
            launches.call("main", &call, mark.at());
            launches.answer("main", &call, mark.at(), &[*mark]);
        }
        self.trace(id).launches = launches.claims();
    }

    fn send(&mut self, mut delta: Delta, now: i64) -> Option<Delta> {
        for mut s in std::mem::take(&mut delta.sessions_upserted) {
            let agents = std::mem::take(&mut s.agents);
            delta.agents_upserted.extend(agents.into_iter().map(|a| (s.id.clone(), a)));
            delta.sessions_upserted.push(s);
        }
        let out = self.book.apply(delta, &self.reads, &self.dismissals, now);
        if let Some(delta) = &out {
            self.seen.apply(delta);
        }
        out
    }

    fn show(&mut self, sessions: Vec<SessionView>, now: i64) -> Option<Delta> {
        self.send(Delta { sessions_upserted: sessions, ..Delta::default() }, now)
    }

    fn gone(&mut self, ids: &[&str], now: i64) -> Option<Delta> {
        self.send(Delta { sessions_removed: ids.iter().map(|id| id.to_string()).collect(), ..Delta::default() }, now)
    }

    /// Claude in `folder` with a Codex launched into `child`, both at work.
    fn pair(folder: &str, child: &str) -> Bench {
        let mut bench = Bench::new();
        let claude = bench.put(CLAUDE, folder, T - MIN);
        let codex = bench.put(CHILD, child, T + 4_000);
        bench.launched(CLAUDE, &[mark(868, 1)]);
        bench.trace(CHILD).mark = Some(mark(868, 1));
        bench.show(vec![claude, codex], T + 5_000);
        assert_eq!(bench.by(CHILD), by(CLAUDE, "main"));
        bench
    }

    fn by(&self, id: &str) -> Option<LaunchedBy> {
        self.seen.sessions[id].launched_by.clone()
    }

    fn place(&self, id: &str) -> &PlaceView {
        &self.seen.places[self.seen.sessions[id].place_id.as_ref().unwrap()]
    }
}

/// Every order of the four things that have to be known ends the same way.
#[test]
fn the_order_in_which_the_proof_arrives_changes_nothing() {
    for (folder, child) in [("wt/una", "wt/una"), ("wt/una", "wt/hija"), ("dev/app", "wt/hija"), ("dev/app", "dev/app"), ("", "")] {
        let world = Rc::new(World::new());
        let mut ends: Vec<Seen> = Vec::new();
        for order in 0..24 {
            let mut left = vec![0, 1, 2, 3];
            let steps: Vec<usize> = [order / 6, order / 2 % 3, order % 2, 0].into_iter().map(|n| left.remove(n)).collect();
            let mut bench = Bench::over(&world);
            let claude = bench.put(CLAUDE, folder, T - MIN);
            let codex = bench.put(CHILD, child, T + 4_000);
            let (mut here, mut before) = ([false; 2], 0);
            for (n, step) in steps.iter().enumerate() {
                match step {
                    0 => bench.launched(CLAUDE, &[mark(868, 1)]),
                    1 => bench.trace(CHILD).mark = Some(mark(868, 1)),
                    other => here[other - 2] = true,
                }
                // each reader tells only about its own
                let news = if matches!(step, 0 | 2) { (here[0], &claude) } else { (here[1], &codex) };
                if news.0 {
                    bench.show(vec![news.1.clone()], T + 5_000 + n as i64);
                }
                let linked = bench.seen.sessions.values().filter(|s| s.launched_by.is_some()).count();
                assert_eq!(linked, usize::from(n == 3), "{folder} {child} {steps:?}");
                assert!(bench.seen.places.len() <= 2 && linked >= before);
                before = linked;
            }
            assert_eq!(bench.seen.places.len(), 1, "no task is left over");
            assert_eq!(bench.place(CHILD).session_ids, [CLAUDE, CHILD]);
            assert_eq!((bench.place(CHILD).legs.len(), bench.place(CHILD).started_at), (1, T - MIN));
            ends.push(bench.seen);
        }
        for end in &ends {
            assert_eq!(*end, ends[0], "{folder} {child}");
        }
    }
}

#[test]
fn a_mark_read_after_its_session_is_found_with_the_news_of_another_one() {
    let mut bench = Bench::new();
    let claude = bench.put(CLAUDE, "wt/una", T - MIN);
    let codex = bench.put(CHILD, "wt/hija", T + 4_000);
    bench.launched(CLAUDE, &[mark(868, 1)]);
    bench.show(vec![claude.clone(), codex], T + 5_000);
    assert_eq!((bench.by(CHILD), bench.seen.places.len()), (None, 2));
    bench.trace(CHILD).mark = Some(mark(868, 1));
    let delta = bench.show(vec![SessionView { last_activity_at: T + 6_000, ..claude }], T + 6_000).unwrap();
    assert_eq!(bench.by(CHILD), by(CLAUDE, "main"));
    // in the same delta: its row goes away and it hangs from Claude
    assert_eq!((delta.places_removed.len(), delta.places_upserted.len(), delta.sessions_upserted.len()), (1, 1, 2));
    assert!(delta.sessions_removed.is_empty());
}

#[test]
fn a_child_worktree_with_a_session_of_the_user_is_a_task_without_the_launched_one() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    let own = bench.put(OTHER, "wt/hija", T + MIN);
    bench.show(vec![own], T + MIN);
    assert_eq!(bench.seen.places.len(), 2);
    assert_eq!((&bench.place(OTHER).session_ids, bench.place(OTHER).name.as_deref()), (&vec![OTHER.to_string()], Some("hija")));
    assert_eq!(bench.place(CHILD).session_ids, [CLAUDE, CHILD]);
}

#[test]
fn a_launched_one_never_has_the_task() {
    // it works and whoever launched it is at rest, was stopped by a limit, went quiet or left
    let mut bench = Bench::pair("wt/una", "wt/una");
    bench.trace(CLAUDE).turns.as_mut().unwrap().end();
    bench.show(vec![session(CLAUDE, T - MIN, T + MIN, "idle")], T + MIN);
    assert_eq!(bench.place(CHILD).holder_id, CLAUDE);
    bench.trace(CLAUDE).blocked = true;
    let late = T + 60 * MIN;
    bench.trace(CHILD).turns.as_mut().unwrap().touch(late);
    bench.show(vec![session(CHILD, T + 4_000, late, "working")], late);
    assert_eq!(bench.place(CHILD).holder_id, CLAUDE);
    bench.gone(&[CLAUDE], late + 1);
    assert_eq!((bench.place(CHILD).holder_id.as_str(), bench.seen.sessions[CLAUDE].status), (CLAUDE, SessionStatus::Closed));
    // a relay does take it
    let relay = bench.put(OTHER, "wt/una", late + MIN);
    bench.show(vec![relay], late + MIN);
    assert_eq!((bench.place(CHILD).holder_id.as_str(), bench.place(CHILD).legs.len()), (OTHER, 2));
    assert_eq!(bench.place(CHILD).session_ids, [CLAUDE, OTHER, CHILD]);
}

#[test]
fn either_one_can_close_and_come_back() {
    for (folder, child) in [("wt/una", "wt/hija"), ("wt/una", "wt/una"), ("dev/app", "wt/hija"), ("", "")] {
        let mut bench = Bench::pair(folder, child);
        let start = bench.seen.clone();
        let (claude, codex) = (session(CLAUDE, T - MIN, T - MIN + 1, "working"), session(CHILD, T + 4_000, T + 4_001, "working"));

        // whoever launched it leaves: the task goes on with what it launched
        assert!(bench.gone(&[CLAUDE], T + MIN).unwrap().sessions_removed.is_empty());
        assert_eq!((bench.seen.places.len(), bench.by(CHILD)), (1, by(CLAUDE, "main")));
        assert_eq!(bench.seen.sessions[CLAUDE].status, SessionStatus::Closed);
        assert_eq!(bench.seen.sessions[CLAUDE].agents[0].activity, Activity::Sleeping);
        bench.show(vec![claude.clone()], T + MIN);
        assert_eq!(bench.seen, start, "back as it was");

        // the launched one leaves and comes back
        bench.gone(&[CHILD], T + 2 * MIN);
        assert_eq!((bench.seen.sessions[CHILD].status, bench.by(CHILD)), (SessionStatus::Closed, by(CLAUDE, "main")));
        assert_eq!(bench.seen.places.len(), 1);
        bench.show(vec![codex.clone()], T + 2 * MIN);
        assert_eq!(bench.seen, start);

        // both leave, in either order: nothing is left, and what comes back first waits for the other
        for (first, second) in [(CLAUDE, CHILD), (CHILD, CLAUDE)] {
            bench.gone(&[first], T + 3 * MIN);
            bench.gone(&[second], T + 3 * MIN);
            assert_eq!(bench.seen, Seen::default());
            bench.show(vec![codex.clone()], T + 4 * MIN);
            assert_eq!((bench.seen.places.len(), bench.by(CHILD)), (1, None), "without whoever launched it there is no proof");
            bench.show(vec![claude.clone()], T + 4 * MIN);
            assert_eq!(bench.seen, start);
        }
        bench.gone(&[CLAUDE, CHILD], T + 5 * MIN);
        assert_eq!(bench.seen, Seen::default());
    }
}

/// Closed and still in the app, as Claude is for a while.
#[test]
fn a_launcher_that_says_it_is_closed_is_shown_so_while_its_agent_works() {
    let mut bench = Bench::pair("dev/app", "wt/hija");
    bench.show(vec![SessionView { agents: vec![], ..session(CLAUDE, T - MIN, T, "closed") }], T + MIN);
    assert_eq!(bench.seen.sessions[CLAUDE].agents[0].activity, Activity::Sleeping);
}

#[test]
fn circles_and_repeated_marks_join_nobody() {
    let (one, two, four) = (mark(100, 1), mark(200, 2), mark(400, 4));
    let mut bench = Bench::new();
    let all: Vec<SessionView> = [(CLAUDE, "wt/una"), (OTHER, "wt/otra"), (SAME, "wt/hija"), (CHILD, "wt/hija")]
        .into_iter()
        .enumerate()
        .map(|(n, (id, folder))| bench.put(id, folder, T + n as i64))
        .collect();
    let joined = |bench: &mut Bench| {
        bench.show(all.clone(), T + MIN);
        bench.seen.sessions.values().filter(|s| s.launched_by.is_some()).map(|s| s.id.clone()).collect::<Vec<_>>()
    };
    // itself
    bench.launched(CLAUDE, &[one]);
    bench.trace(CLAUDE).mark = Some(one);
    assert_eq!(joined(&mut bench), [""; 0]);
    // each other, with a third one that hangs from the circle and does have a launcher
    bench.launched(OTHER, &[two, mark(300, 3)]);
    bench.launched(CLAUDE, &[one, four]);
    bench.trace(CLAUDE).mark = Some(two);
    bench.trace(OTHER).mark = Some(four);
    bench.trace(CHILD).mark = Some(mark(300, 3));
    assert_eq!(joined(&mut bench), [CHILD]);
    assert_eq!(bench.place(CHILD).session_ids, [OTHER, CHILD]);
    // a chain ends in the first of all
    bench.trace(CLAUDE).mark = None;
    assert_eq!(joined(&mut bench), [OTHER, CHILD]);
    assert_eq!((bench.by(CHILD), bench.by(OTHER)), (by(OTHER, "main"), by(CLAUDE, "main")));
    assert_eq!((bench.place(CHILD).name.as_deref(), bench.place(CHILD).session_ids.len()), (Some("una"), 3));
    // a second session with the same mark, and a second call: it proves nothing from then on
    bench.trace(SAME).mark = Some(mark(300, 3));
    assert_eq!(joined(&mut bench), [OTHER]);
    bench.trace(SAME).mark = None;
    assert_eq!(joined(&mut bench), [OTHER]);
    bench.launched(SAME, &[four]);
    assert_eq!(joined(&mut bench), [""; 0]);
    bench.launched(SAME, &[]);
    assert_eq!(joined(&mut bench), [""; 0]);
}

#[test]
fn closed_launched_ones_are_capped_and_never_leave_the_task_without_its_launcher() {
    let mut bench = Bench::new();
    let id = |n: usize| format!("codex:{n:08}-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    let marks: Vec<Mark> = (0..40).map(|n| mark(i64::from(n), n)).collect();
    // two closed sessions before the one that launches, and a relay after it
    for n in 0..3 {
        let view = bench.put(&format!("antes-{n}"), "wt/una", T - 9 * MIN + n);
        bench.show(vec![view], T);
    }
    bench.gone(&["antes-0", "antes-1", "antes-2"], T);
    let first = bench.put("antes-0", "wt/una", T - 9 * MIN);
    let claude = bench.put(CLAUDE, "wt/una", T - MIN);
    bench.launched(CLAUDE, &marks);
    bench.show(vec![first, claude], T);
    let live = bench.put(&id(99), "wt/hija", T);
    bench.trace(&id(99)).mark = Some(marks[39]);
    bench.show(vec![live], T);
    bench.gone(&[CLAUDE], T + 1);
    for n in 0..30 {
        let view = bench.put(&id(n), "wt/hija", T + MIN + n as i64);
        bench.trace(&id(n)).mark = Some(marks[n]);
        bench.show(vec![view], T + MIN);
        bench.gone(&[&id(n)], T + MIN);
        let closed = bench.seen.sessions.values().filter(|s| s.status == SessionStatus::Closed).count();
        assert!(closed <= MAX_COPIES, "{closed}");
        assert_eq!(bench.by(&id(99)), by(CLAUDE, "main"), "the oldest copy stays while something hangs from it");
        assert_eq!((bench.seen.places.len(), bench.place(CLAUDE).legs.len()), (1, 2));
    }
    let known = bench.book.sessions_of(&bench.place(CLAUDE).id).unwrap();
    assert!(known.len() <= MAX_COPIES + 4, "{}", known.len());
}

#[test]
fn nothing_hangs_from_a_session_that_is_not_on_screen_any_more() {
    let mut bench = Bench::new();
    let old: Vec<String> = (0..MAX_COPIES + 3).map(|n| format!("antes-{n}")).collect();
    for (n, id) in old.iter().enumerate() {
        let view = bench.put(id, "wt/una", T - 9 * MIN + n as i64);
        bench.show(vec![view], T);
    }
    bench.launched("antes-1", &[mark(868, 1)]);
    let (view, claude) = (bench.put("antes-1", "wt/una", T - 9 * MIN + 1), bench.put(CLAUDE, "wt/una", T));
    bench.show(vec![view, claude], T);
    bench.gone(&old.iter().map(String::as_str).collect::<Vec<_>>(), T);
    assert!(!bench.seen.sessions.contains_key("antes-1") && bench.place(CLAUDE).legs.iter().any(|leg| leg.session_id == "antes-1"));
    let codex = bench.put(CHILD, "wt/hija", T + 4_000);
    bench.trace(CHILD).mark = Some(mark(868, 1));
    bench.show(vec![codex], T + 5_000);
    assert_eq!((bench.by(CHILD), bench.place(CHILD).name.as_deref()), (None, Some("hija")));
}

#[test]
fn closed_launched_ones_go_before_the_sessions_of_the_task() {
    let mut bench = Bench::new();
    // the one that is the first, one that closes before all of them, and the one that launches
    let own: Vec<SessionView> = (0..2).map(|n| bench.put(&format!("propia-{n}"), "wt/una", T - 9 * MIN + n)).collect();
    let claude = bench.put(CLAUDE, "wt/una", T);
    let marks: Vec<Mark> = (0..MAX_COPIES as u32 + 2).map(|n| mark(i64::from(n), n)).collect();
    bench.launched(CLAUDE, &marks);
    bench.show([own, vec![claude]].concat(), T);
    bench.gone(&["propia-0", "propia-1"], T);
    for (n, mark) in marks.iter().enumerate() {
        let id = format!("codex:lanzada-{n}");
        let view = bench.put(&id, "wt/hija", T + MIN + n as i64);
        bench.trace(&id).mark = Some(*mark);
        bench.show(vec![view], T + MIN);
        bench.gone(&[&id], T + MIN);
    }
    let shown = &bench.place(CLAUDE).session_ids;
    assert_eq!(shown[..3], ["propia-0", "propia-1", CLAUDE]);
    assert_eq!(shown[3..], ["codex:lanzada-4", "codex:lanzada-5", "codex:lanzada-6", "codex:lanzada-7"], "the newest ones");
}

// ---- «Dar por terminada» and notices ---------------------------------------------------------------

#[test]
fn a_task_is_dismissed_with_what_it_launched_and_each_one_comes_back_by_itself() {
    for (folder, child) in [("wt/una", "wt/hija"), ("wt/una", "wt/una"), ("dev/app", "wt/hija")] {
        let mut bench = Bench::pair(folder, child);
        let (claude, codex) = (bench.seen.sessions[CLAUDE].clone(), bench.seen.sessions[CHILD].clone());
        let place = bench.place(CHILD).id.clone();
        let hide = |bench: &mut Bench| {
            // both are listed, so the worker asks both whether they are busy
            assert_eq!(bench.book.sessions_of(&place).unwrap().len(), 2);
            for id in [CLAUDE, CHILD] {
                bench.dismissals.insert(id, T + MIN, T + MIN);
            }
            if place.starts_with("task:") {
                bench.dismissals.insert(&place, T + MIN, T + MIN);
            }
        };
        hide(&mut bench);
        let delta = bench.gone(&[CLAUDE, CHILD], T + MIN).unwrap();
        assert_eq!(bench.seen, Seen::default());
        assert_eq!((delta.sessions_removed.len(), delta.places_removed.len()), (2, 1));

        // the launched one works again on its own: it is not hidden behind a task that is not there
        bench.dismissals.remove(CHILD);
        bench.trace(CHILD).turns.as_mut().unwrap().touch(T + 2 * MIN);
        bench.show(vec![SessionView { last_activity_at: T + 2 * MIN, ..codex.clone() }], T + 2 * MIN);
        assert_eq!((bench.by(CHILD), bench.place(CHILD).holder_id.as_str()), (None, CHILD));
        // and when whoever launched it is back too, it is its agent again
        bench.dismissals.remove(CLAUDE);
        bench.trace(CLAUDE).turns.as_mut().unwrap().touch(T + 3 * MIN);
        bench.show(vec![SessionView { last_activity_at: T + 3 * MIN, ..claude.clone() }], T + 3 * MIN);
        assert_eq!((bench.by(CHILD), bench.seen.places.len()), (by(CLAUDE, "main"), 1));

        // the same with one already closed: its copy does not become a task nor a session of another one
        let own = bench.put(OTHER, "wt/otra", T);
        bench.show(vec![own], T + 3 * MIN);
        for closed in [CHILD, CLAUDE] {
            bench.gone(&[closed], T + 4 * MIN);
            hide(&mut bench);
            let live = if closed == CHILD { CLAUDE } else { CHILD };
            bench.gone(&[live], T + 4 * MIN);
            assert_eq!(bench.seen.sessions.keys().collect::<Vec<_>>(), [OTHER]);
            assert_eq!(bench.seen.places.len(), 1);
            bench.dismissals.remove(CHILD);
            bench.dismissals.remove(CLAUDE);
            bench.show(vec![claude.clone(), codex.clone()], T + 5 * MIN);
            assert_eq!(bench.by(CHILD), by(CLAUDE, "main"));
        }
    }
}

#[test]
fn whoever_launched_dismissed_alone_leaves_the_work_that_goes_on() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    let done = bench.put(SAME, "wt/otra", T + 4_000);
    bench.launched(CLAUDE, &[mark(868, 1), mark(900, 2)]);
    bench.trace(SAME).mark = Some(mark(900, 2));
    let claude = bench.seen.sessions[CLAUDE].clone();
    bench.show(vec![claude, done], T + 5_000);
    bench.gone(&[SAME], T + 6_000);
    // another session works where the closed one was: the copy does not go there
    let own = bench.put(OTHER, "wt/otra", T + 7_000);
    bench.show(vec![own], T + 7_000);
    bench.dismissals.insert(CLAUDE, T + MIN, T + MIN);
    bench.gone(&[CLAUDE], T + MIN);
    assert_eq!(bench.seen.sessions.keys().collect::<Vec<_>>(), [OTHER, CHILD]);
    assert_eq!((bench.by(CHILD), bench.place(CHILD).name.as_deref()), (None, Some("hija")));
    assert_eq!(bench.place(OTHER).session_ids, [OTHER]);
}

#[test]
fn a_notice_names_the_task_that_launched_and_opens_the_session_that_waits() {
    let wait = |id: &str| WaitEntry { session_id: id.into(), title: "como hoy".into(), reason: WaitReason::Permission, since: T, calls: Vec::new(), of_agents: Vec::new() };
    let named = |bench: &Bench, id: &str| {
        let entry = bench.book.name_waits(vec![wait(id)]).remove(0);
        assert_eq!(entry.session_id, id, "the answer goes to the one that asked");
        entry.title
    };
    let bench = Bench::pair("wt/una", "wt/hija");
    assert_eq!((named(&bench, CHILD), named(&bench, CLAUDE)), ("app · una".into(), "app · una".into()));
    // from the main checkout the task has no name, and the one of the child folder is not on screen
    let bench = Bench::pair("dev/app", "wt/hija");
    assert_eq!((named(&bench, CHILD), named(&bench, CLAUDE)), ("como hoy".into(), "como hoy".into()));
}

// ---- whatever happens -------------------------------------------------------------------------------

/// Whoever only follows the deltas ends with what a snapshot says, with launches, repeated marks and dismissals.
#[test]
fn following_the_deltas_is_the_same_as_asking_for_everything() {
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut roll = move |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        ((seed >> 8) % n) as usize
    };
    let folders = ["wt/una", "wt/hija", "wt/otra", "dev/app"];
    let ids: Vec<String> = (0..12).map(|n| if n % 3 == 0 { format!("s{n}") } else { format!("codex:s{n}") }).collect();
    let mut bench = Bench::new();
    for (n, id) in ids.iter().enumerate() {
        bench.put(id, folders[n % 4], T + n as i64);
    }
    let mut live: BTreeMap<String, SessionView> = BTreeMap::new();
    let (mut now, mut most, mut linked, mut closed) = (T, 0, 0, 0);
    for step in 0..8_000 {
        // new launches from time to time: a mark that two had proves nothing any more
        let batch = step / 15;
        now += roll(60_000) as i64;
        let id = ids[roll(12)].clone();
        match roll(10) {
            0..=2 => {
                if roll(3) == 0 {
                    bench.dismissals.insert(&id, now, now);
                }
                live.remove(&id);
                bench.gone(&[&id], now);
            }
            3 => {
                if let Some(delta) = bench.book.tick(&bench.dismissals, now) {
                    bench.seen.apply(&delta);
                }
            }
            4 => {
                // the whole task, copies included
                let Some(place) = bench.seen.sessions.get(&id).and_then(|s| s.place_id.clone()) else { continue };
                let all = bench.book.sessions_of(&place).unwrap();
                all.iter().for_each(|(id, _)| bench.dismissals.insert(id, now, now));
                let ids: Vec<&str> = all.iter().filter(|(_, left)| left.is_none()).map(|(id, _)| id.as_str()).collect();
                ids.iter().for_each(|id| drop(live.remove(*id)));
                bench.gone(&ids, now);
                assert!(all.iter().all(|(id, _)| !bench.seen.sessions.contains_key(id)), "step {step}: a dismissed one is left");
            }
            _ => {
                bench.dismissals.remove(&id);
                // the ones of Claude launch, and any may bring any mark
                if roll(3) == 0 {
                    let marks: Vec<Mark> = (0..8).filter(|_| roll(3) == 0).map(|n| mark(batch, n)).collect();
                    let anyone = roll(6) == 0;
                    bench.launched(&id, if !id.contains(':') || anyone { &marks } else { &[] });
                }
                if roll(3) == 0 {
                    bench.trace(&id).mark = (roll(5) > 0).then(|| mark(batch, roll(8) as u32));
                }
                let status = ["idle", "working", "closed"][roll(3)];
                let started = T + ids.iter().position(|other| *other == id).unwrap() as i64;
                let view = session(&id, started, now, status);
                live.insert(id.clone(), view.clone());
                bench.show(vec![view], now);
            }
        }
        let here = bench.seen.sessions.values().filter(|s| s.launched_by.is_some());
        let copies = here.clone().filter(|s| !live.contains_key(&s.id)).count();
        (most, linked, closed) = (most.max(here.clone().count()), linked + here.count(), closed + copies);
        if step % 5 == 0 {
            if let Some(delta) = bench.book.tick(&bench.dismissals, now) {
                bench.seen.apply(&delta);
            }
            let mut all = Snapshot { sessions: live.values().cloned().collect(), ..Snapshot::default() };
            bench.book.snapshot(&mut all, &bench.reads, &bench.dismissals, now);
            let asked = Seen::of(&all);
            for (id, place) in &asked.places {
                assert_eq!(bench.seen.places.get(id), Some(place), "step {step}");
            }
            for (id, view) in &asked.sessions {
                assert_eq!(bench.seen.sessions.get(id), Some(view), "step {step}");
            }
            assert_eq!((bench.seen.places.len(), bench.seen.sessions.len()), (asked.places.len(), asked.sessions.len()));
            for id in live.keys() {
                assert!(bench.seen.sessions.contains_key(id), "step {step}: a live session is not on screen");
            }
        }
    }
    assert!(most >= 4 && linked > 3_000 && closed > 500, "{most} {linked} {closed}");
}

/// Cost of the launches per delta and per result; run with `--release -- --ignored --nocapture`.
#[test]
#[ignore = "measurement"]
fn cost_of_the_launches() {
    for (claims, linked) in [(0, 0), (1, 1), (20, 5), (256, 8)] {
        let mut bench = Bench::new();
        let marks: Vec<Mark> = (0..claims).map(|n| mark(0, n)).collect();
        for n in 0..12 {
            let id = if n < 3 { format!("s{n}") } else { format!("codex:s{n}") };
            let view = bench.put(&id, "wt/una", T + n);
            if n == 0 {
                bench.launched(&id, &marks);
            }
            if (3..3 + linked).contains(&n) {
                bench.trace(&id).mark = Some(marks[n as usize - 3]);
            }
            bench.show(vec![view], T);
        }
        let deltas: Vec<Delta> = (0..2_000)
            .map(|n| Delta { sessions_upserted: vec![SessionView { agents: vec![], ..session("s0", T, T + n, "working") }], ..Delta::default() })
            .collect();
        let started = std::time::Instant::now();
        for delta in deltas {
            bench.book.apply(delta, &bench.reads, &bench.dismissals, T + MIN);
        }
        println!("delta, 12 sessions, {claims} launches, {linked} joined: {:?}", started.elapsed() / 2_000);
    }
    let text = "una línea cualquiera de un resultado\n".repeat(MAX_OUTPUT / 50);
    for (name, output) in [("without launches", text.clone()), ("with one at the end", text + &reply(&mark_text(0, 1)))] {
        let started = std::time::Instant::now();
        (0..200).for_each(|_| drop(std::hint::black_box(marks(&output))));
        println!("a result of {} KiB {name}: {:?}", output.len() / 1024, started.elapsed() / 200);
    }
}
