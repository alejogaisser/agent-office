//! QA of slice 8 (launched through Orca): cases that `launched.rs` does not have. All data is invented.
#![allow(dead_code)]
use office_core::codex::{IncrementalReader, UPDATE_BYTES};
use office_core::launch::{marks, Launches, Mark};
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace, Turns, MAX_COPIES};
use office_core::{
    Config, Delta, Dismissals, Informs, LaunchedBy, Office, PlaceView, ProcessProbe, SessionStatus, SessionView,
    Snapshot, ToolView,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;

const CLAUDE: &str = "207bc342-2222-4222-8222-222222222222";
const OTHER: &str = "307bc342-3333-4333-8333-333333333333";
const SAME: &str = "codex:01a29fe2-1111-4111-8111-111111111111";
const CHILD: &str = "codex:01a29fe2-2222-4222-8222-222222222222";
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

fn reply(mark: &str) -> String {
    format!("{}\n", serde_json::to_string_pretty(&json!({"ok": true, "result": {"prompt": {"messageId": mark}}})).unwrap())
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
        for (id, agent) in &delta.agents_removed {
            if let Some(s) = self.sessions.get_mut(id) {
                s.agents.retain(|known| known.id != *agent);
            }
        }
        for (id, agent) in &delta.agents_upserted {
            let agents = &mut self.sessions.get_mut(id).expect("agent of an unknown session").agents;
            match agents.iter_mut().find(|known| known.id == agent.id) {
                Some(known) => *known = agent.clone(),
                None => agents.push(agent.clone()),
            }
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


// ================================================================================================
// QA
// ================================================================================================

const A: &str = CLAUDE;
const B: &str = "codex:bbbbbbbb-1111-4111-8111-111111111111";
const C: &str = "codex:cccccccc-1111-4111-8111-111111111111";

struct Rng(u64);

impl Rng {
    fn roll(&mut self, n: u64) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 8) % n) as usize
    }
}

/// A launched B and B launched C. A chain needs a reader that says both: the real ones cannot (see the report).
fn chain(folders: [&str; 3]) -> (Bench, Vec<SessionView>) {
    let mut bench = Bench::new();
    let views: Vec<SessionView> = [A, B, C]
        .iter()
        .enumerate()
        .map(|(n, id)| bench.put(id, folders[n], T + n as i64 * 1_000))
        .collect();
    bench.launched(A, &[mark(100, 1)]);
    bench.launched(B, &[mark(200, 2)]);
    bench.trace(B).mark = Some(mark(100, 1));
    bench.trace(C).mark = Some(mark(200, 2));
    bench.show(views.clone(), T + 5_000);
    assert_eq!((bench.by(B), bench.by(C)), (by(A, "main"), by(B, "main")));
    assert_eq!(bench.seen.places.len(), 1);
    (bench, views)
}

fn asked(bench: &mut Bench, live: &[SessionView], now: i64) -> Seen {
    let mut all = Snapshot { sessions: live.to_vec(), ..Snapshot::default() };
    bench.book.snapshot(&mut all, &bench.reads, &bench.dismissals, now);
    Seen::of(&all)
}

const LAYOUTS: [[&str; 3]; 4] =
    [["wt/una", "wt/hija", "wt/otra"], ["dev/app", "wt/hija", "wt/otra"], ["wt/una", "wt/una", "wt/una"], ["", "", ""]];
const ORDERS: [[usize; 3]; 6] = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

#[test]
fn qa_chain_every_order_of_leaving_and_coming_back() {
    for folders in LAYOUTS {
        for leave in ORDERS {
            for back in ORDERS {
                let (mut bench, views) = chain(folders);
                let start = bench.seen.clone();
                for (step, who) in leave.iter().enumerate() {
                    bench.gone(&[&views[*who].id], T + MIN);
                    if step < 2 {
                        assert_eq!(bench.seen.places.len(), 1, "{folders:?} {leave:?}: no orphan task while one lives");
                        assert_eq!((bench.by(B), bench.by(C)), (by(A, "main"), by(B, "main")));
                    }
                }
                assert_eq!(bench.seen, Seen::default(), "{folders:?} {leave:?}");
                let mut live = Vec::new();
                for who in back {
                    live.push(views[who].clone());
                    bench.show(vec![views[who].clone()], T + 2 * MIN);
                    let now = asked(&mut bench, &live, T + 2 * MIN);
                    assert_eq!(bench.seen, now, "{folders:?} {leave:?} {back:?}");
                }
                assert_eq!(bench.seen, start, "{folders:?} {leave:?} {back:?}");
            }
        }
    }
}

#[test]
fn qa_chain_the_middle_one_is_dismissed_alone() {
    for folders in LAYOUTS {
        for closed_first in [false, true] {
            let (mut bench, views) = chain(folders);
            if closed_first {
                bench.gone(&[B], T + MIN);
            }
            bench.dismissals.insert(B, T + MIN, T + MIN);
            bench.gone(&[B], T + MIN);
            assert!(!bench.seen.sessions.contains_key(B), "{folders:?} {closed_first}");
            assert_eq!(bench.by(C), None, "{folders:?}");
            if folders[0] == folders[2] && folders[0].starts_with("wt/") {
                // same worktree: C stays in the task as a session of its own, and A keeps it
                assert_eq!((bench.place(C).session_ids.clone(), bench.place(C).holder_id.as_str()), (vec![A.into(), C.into()], A));
            } else {
                assert_eq!((bench.place(C).session_ids.clone(), bench.place(A).session_ids.clone()), (vec![C.into()], vec![A.into()]));
            }
            let now = asked(&mut bench, &[views[0].clone(), views[2].clone()], T + MIN);
            assert_eq!(bench.seen, now);
            // it comes back: the chain is whole again
            bench.dismissals.remove(B);
            bench.show(vec![views[1].clone()], T + 2 * MIN);
            assert_eq!((bench.by(B), bench.by(C), bench.seen.places.len()), (by(A, "main"), by(B, "main"), 1));
        }
    }
}

/// The same facts in a random order (fixed seed) end the same way: views, launches and marks of a chain.
#[test]
fn qa_chain_order_of_arrival_does_not_matter() {
    for folders in LAYOUTS {
        let world = Rc::new(World::new());
        let mut rng = Rng(0x5151_7171_abcd_0001);
        let mut first: Option<Seen> = None;
        for round in 0..300 {
            let mut bench = Bench::over(&world);
            let views: Vec<SessionView> = [A, B, C]
                .iter()
                .enumerate()
                .map(|(n, id)| bench.put(id, folders[n], T + n as i64 * 1_000))
                .collect();
            let mut steps: Vec<usize> = (0..7).collect();
            let mut here = [false; 3];
            let mut order = Vec::new();
            while !steps.is_empty() {
                let step = steps.remove(rng.roll(steps.len() as u64));
                order.push(step);
                let who = match step {
                    0..=2 => {
                        here[step] = true;
                        step
                    }
                    3 => (bench.launched(A, &[mark(100, 1)]), 0).1,
                    4 => (bench.launched(B, &[mark(200, 2)]), 1).1,
                    5 => (bench.trace(B).mark = Some(mark(100, 1)), 1).1,
                    _ => (bench.trace(C).mark = Some(mark(200, 2)), 2).1,
                };
                if here[who] {
                    bench.show(vec![views[who].clone()], T + 5_000);
                }
            }
            // the last news of each one, as its reader goes on sending them
            for view in &views {
                bench.show(vec![view.clone()], T + 5_000);
            }
            assert_eq!((bench.by(B), bench.by(C)), (by(A, "main"), by(B, "main")), "{round} {order:?}");
            let end = bench.seen.clone();
            assert_eq!(*first.get_or_insert(end.clone()), end, "{folders:?} {round} {order:?}");
        }
    }
}

/// Dense chains and circles, subagents that come and go, dismissals: after every step the deltas and a snapshot agree.
#[test]
fn qa_fuzz_deltas_against_snapshot_at_every_step() {
    for seed in [0x1234_5678_9abc_def1_u64, 0x0bad_cafe_dead_beef, 0x7777_1111_3333_5555, 42, 2026] {
        let mut rng = Rng(seed);
        let ids: Vec<String> = (0..12).map(|n| format!("codex:q{n:02}")).collect();
        let folders = ["wt/una", "wt/hija", "wt/otra", "dev/app", "wt/una", "", "wt/una", "wt/una", "wt/una", "wt/hija", "wt/una", "wt/una"];
        let mut bench = Bench::new();
        for (n, id) in ids.iter().enumerate() {
            bench.put(id, folders[n], T + n as i64);
        }
        let mut live: BTreeMap<String, SessionView> = BTreeMap::new();
        let mut now = T;
        let (mut deep, mut copies, mut most_copies) = (0, 0, 0);
        for step in 0..2_500 {
            // new launches from time to time: a mark that two ever had joins nobody again
            let batch = step / 75;
            now += rng.roll(90_000) as i64;
            let n = rng.roll(12);
            let id = ids[n].clone();
            match rng.roll(10) {
                0..=2 => {
                    if rng.roll(4) == 0 {
                        bench.dismissals.insert(&id, now, now);
                    }
                    live.remove(&id);
                    bench.gone(&[&id], now);
                }
                3 => {
                    let Some(place) = bench.seen.sessions.get(&id).and_then(|s| s.place_id.clone()) else { continue };
                    let all = bench.book.sessions_of(&place).unwrap();
                    all.iter().for_each(|(id, _)| bench.dismissals.insert(id, now, now));
                    if place.starts_with("task:") {
                        bench.dismissals.insert(&place, now, now);
                    }
                    let gone: Vec<&str> = all.iter().filter(|(_, left)| left.is_none()).map(|(id, _)| id.as_str()).collect();
                    gone.iter().for_each(|id| drop(live.remove(*id)));
                    bench.gone(&gone, now);
                    assert!(all.iter().all(|(id, _)| !bench.seen.sessions.contains_key(id)), "seed {seed} step {step}");
                }
                _ => {
                    bench.dismissals.remove(&id);
                    if rng.roll(4) == 0 {
                        // mostly the next ones, so that chains are long; sometimes anything
                        let marks: Vec<Mark> = match rng.roll(5) {
                            0 => vec![],
                            1 => vec![mark(batch, rng.roll(12) as u32)],
                            _ => vec![mark(batch, (n as u32 + 1) % 12)],
                        };
                        bench.launched(&id, &marks);
                    }
                    if rng.roll(4) == 0 {
                        bench.trace(&id).mark = match rng.roll(8) {
                            0 => None,
                            1 => Some(mark(batch, rng.roll(12) as u32)),
                            _ => Some(mark(batch, n as u32)),
                        };
                    }
                    let status = ["idle", "working", "closed"][rng.roll(3)];
                    let mut view = session(&id, T + n as i64, now, status);
                    for sub in 0..3 {
                        if rng.roll(3) == 0 {
                            let mut agent = view.agents[0].clone();
                            agent.id = format!("sub{sub}");
                            view.agents.push(agent);
                        }
                    }
                    // a full view: what it no longer has is removed, as the hosts do
                    let removed: Vec<(String, String)> = live
                        .get(&id)
                        .map(|old| {
                            let gone = old.agents.iter().filter(|a| view.agents.iter().all(|b| a.id != b.id));
                            gone.map(|a| (id.clone(), a.id.clone())).collect()
                        })
                        .unwrap_or_default();
                    live.insert(id.clone(), view.clone());
                    bench.send(Delta { sessions_upserted: vec![view], agents_removed: removed, ..Delta::default() }, now);
                }
            }
            if let Some(delta) = bench.book.tick(&bench.dismissals, now) {
                bench.seen.apply(&delta);
            }
            let chained = bench.seen.sessions.values().filter(|s| {
                s.launched_by.as_ref().is_some_and(|by| bench.seen.sessions[&by.session_id].launched_by.is_some())
            });
            deep += chained.count();
            copies += bench.seen.sessions.keys().filter(|id| !live.contains_key(*id)).count();
            for place in bench.seen.places.values() {
                let shut = place.session_ids.iter().filter(|id| !live.contains_key(*id)).count();
                most_copies = most_copies.max(shut);
                assert!(shut <= MAX_COPIES, "seed {seed} step {step}: {shut} copies");
            }
            let listed: Vec<SessionView> = live.values().cloned().collect();
            let now_asked = asked(&mut bench, &listed, now);
            for (id, place) in &now_asked.places {
                assert_eq!(bench.seen.places.get(id), Some(place), "seed {seed} step {step} place");
            }
            for (id, view) in &now_asked.sessions {
                let mut mine = bench.seen.sessions.get(id).cloned().unwrap_or_else(|| panic!("seed {seed} step {step}: {id} missing"));
                let mut theirs = view.clone();
                mine.agents.sort_by(|a, b| a.id.cmp(&b.id));
                theirs.agents.sort_by(|a, b| a.id.cmp(&b.id));
                assert_eq!(mine, theirs, "seed {seed} step {step}");
            }
            assert_eq!(
                (bench.seen.places.len(), bench.seen.sessions.len()),
                (now_asked.places.len(), now_asked.sessions.len()),
                "seed {seed} step {step}: leftovers"
            );
            assert!(live.keys().all(|id| bench.seen.sessions.contains_key(id)), "seed {seed} step {step}");
        }
        assert!(deep > 50 && copies > 100, "seed {seed}: the fuzz did not reach chains: {deep} {copies}");
        println!("seed {seed}: chained {deep}, closed {copies}, most closed in a task {most_copies}");
    }
}

#[test]
fn qa_more_than_six_closed_launched_ones_and_more_than_256_launches() {
    let mut bench = Bench::new();
    let id = |n: u32| format!("codex:{n:08}-dddd-4ddd-8ddd-dddddddddddd");
    let marks: Vec<Mark> = (0..300).map(|n| mark(0, n)).collect();
    let claude = bench.put(A, "wt/una", T - MIN);
    bench.launched(A, &marks[..20]);
    bench.show(vec![claude.clone()], T);
    let views: Vec<SessionView> = (0..20)
        .map(|n| {
            let view = bench.put(&id(n), "wt/hija", T + i64::from(n));
            bench.trace(&id(n)).mark = Some(marks[n as usize]);
            view
        })
        .collect();
    bench.show(views.clone(), T + MIN);
    for n in 0..20 {
        bench.gone(&[&id(n)], T + MIN + i64::from(n));
    }
    let closed = bench.seen.sessions.values().filter(|s| s.status == SessionStatus::Closed).count();
    assert_eq!((closed, bench.seen.places.len(), bench.place(A).more_legs, bench.place(A).legs.len()), (MAX_COPIES, 1, 0, 1));
    bench.show(views.clone(), T + 2 * MIN);
    assert_eq!((bench.seen.sessions.len(), bench.seen.places.len()), (21, 1));
    assert!(views.iter().all(|v| bench.by(&v.id) == by(A, "main")));
    // 300 launches: only the 256 newest are remembered, and the older agents go out on their own without repeats
    bench.launched(A, &marks);
    bench.show(vec![claude.clone()], T + 3 * MIN);
    assert!(views.iter().all(|v| bench.by(&v.id).is_none()), "the oldest claims are gone");
    let mut live = vec![claude];
    live.extend(views);
    let now = asked(&mut bench, &live, T + 3 * MIN);
    assert_eq!(bench.seen, now);
}

/// Many launches whose session never shows up join nobody, and do not disturb a plain relay.
#[test]
fn qa_launches_without_a_session_leave_a_relay_as_it_was() {
    let world = Rc::new(World::new());
    let relay = |launches: u32| {
        let mut bench = Bench::over(&world);
        let codex = bench.put(B, "wt/una", T - 5 * MIN);
        bench.trace(B).turns.as_mut().unwrap().end();
        bench.show(vec![SessionView { status: SessionStatus::Idle, ..codex }], T - 4 * MIN);
        let claude = bench.put(A, "wt/una", T);
        if launches > 0 {
            bench.launched(A, &(0..launches).map(|n| mark(0, n)).collect::<Vec<_>>());
        }
        // Codex has a mark of Orca that no call of these got
        bench.trace(B).mark = Some(mark(1, 9_999));
        bench.show(vec![claude], T + 1_000);
        bench.gone(&[B], T + 2_000);
        bench.seen
    };
    let plain = relay(0);
    let place = plain.places.values().next().unwrap();
    assert_eq!(place.legs.iter().map(|l| l.session_id.as_str()).collect::<Vec<_>>(), [B, A]);
    assert_eq!(place.holder_id, A);
    for n in [1, 70, 300] {
        assert_eq!(relay(n), plain, "{n} launches");
    }
}

// ---- forks ---------------------------------------------------------------------------------------

/// A fork copies the call and the result. While both are here nobody is joined, as the plan says. These two cases
/// ask what «a false link is worse than a missing one» asks: a copy of the call is not a proof of who launched.
#[test]
fn qa_fork_dismissing_the_original_does_not_hand_the_agent_to_the_fork() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    let fork = bench.put(OTHER, "wt/otra", T + MIN);
    bench.launched(OTHER, &[mark(868, 1)]);
    bench.show(vec![fork], T + MIN);
    assert_eq!(bench.by(CHILD), None, "two claim it");
    bench.dismissals.insert(CLAUDE, T + 2 * MIN, T + 2 * MIN);
    bench.gone(&[CLAUDE], T + 2 * MIN);
    assert_eq!(bench.by(CHILD), None, "the fork did not launch it");
}

#[test]
fn qa_fork_alone_on_disk_does_not_claim_what_the_original_launched() {
    let world = World::new();
    let case = Case::new();
    // the fork: the history of the original, with its old hours, in a file made later. The original is not loaded
    world.copied(OTHER, "wt/una", &case.claude(), 6_000);
    world.codex(CHILD, "wt/hija", &case.header, &case.codex());
    let all = world.read(T + 10_000);
    assert_eq!(find(&all, CHILD).launched_by, None, "nothing in a copied history says who launched");
}

/// With the original and the fork both read, the real readers join nobody, and the same after reading again.
#[test]
fn qa_fork_beside_the_original_joins_nobody() {
    let world = World::new();
    let case = Case::new();
    world.claude(CLAUDE, "wt/una", &case.claude());
    world.claude(OTHER, "wt/una", &case.claude());
    world.codex(CHILD, "wt/hija", &case.header, &case.codex());
    for _ in 0..2 {
        assert!(world.read(T + 10_000).sessions.iter().all(|s| s.launched_by.is_none()));
    }
}

// ---- hostile results -------------------------------------------------------------------------------

#[test]
fn qa_hostile_results_neither_panic_nor_join() {
    let id = mark_text(868, 1);
    let ok = format!(r#"{{"ok":true,"result":{{"prompt":{{"messageId":"{id}"}}}}}}"#);
    assert_eq!(marks(&ok).len(), 1);
    let deep = format!("{{\"a\":{}{}}}\n{ok}", "[".repeat(100_000), "]".repeat(100_000));
    assert!(marks(&deep).len() <= 1);
    let none = [
        format!(r#"{{"ok":true,"ok":true,"result":{{"prompt":{{"messageId":"{id}"}}}}}}"#),
        format!(r#"{{"ok":true,"result":{{"prompt":{{"messageId":"{id}","messageId":"{id}"}}}}}}"#),
        format!(r#"{{"ok":1,"result":{{"prompt":{{"messageId":"{id}"}}}}}}"#),
        format!(r#"{{"ok":true,"result":[{{"prompt":{{"messageId":"{id}"}}}}]}}"#),
        format!(r#"{{"ok":true,"result":{{"prompt":[{{"messageId":"{id}"}}]}}}}"#),
        format!(r#"{{"ok":true,"result":{{"messageId":"{id}"}}}}"#),
        format!(r#"[{ok}]"#),
        format!(r#"{{"ok":true,"result":{{"prompt":{{"messageId":"{id}x"}}}}}}"#),
        format!(r#"{{"ok":true,"result":{{"prompt":{{"messageId":" {id}"}}}}}}"#),
        format!("{}{ok}", "{x\n".repeat(16)),
    ];
    for (n, text) in none.iter().enumerate() {
        assert!(marks(text).is_empty(), "case {n}");
    }
    // random cuts and random bytes changed (fixed seed): never a panic, never an id that was not there
    let mut rng = Rng(99);
    let pretty = format!("aviso ñ\n{}", reply(&id).repeat(3));
    for _ in 0..20_000 {
        let mut chars: Vec<char> = pretty.chars().collect();
        for _ in 0..1 + rng.roll(4) {
            if chars.is_empty() {
                break;
            }
            let at = rng.roll(chars.len() as u64);
            match rng.roll(4) {
                0 => chars.truncate(at.max(1)),
                1 => {
                    chars.remove(at);
                }
                2 => chars.insert(at, ['{', '}', '"', '\\', '\n', 'é', '['][rng.roll(7)]),
                _ => chars[at] = ['{', '}', '"', ':', '\n', '0'][rng.roll(6)],
            }
        }
        let found = marks(&chars.into_iter().collect::<String>());
        assert!(found.len() <= 3, "more marks than objects");
    }
}

/// An array, or a log, written with each element from the start of a line: they are inside another value.
#[test]
fn qa_objects_inside_an_array_do_not_count() {
    let text = format!("[\n{}]\n", reply(&mark_text(868, 1)));
    assert!(marks(&text).is_empty(), "an object inside an array was read as a result of its own");
}

#[test]
fn qa_a_closed_launched_one_leaves_when_its_proof_does() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    bench.gone(&[CHILD], T + MIN);
    assert_eq!(bench.by(CHILD), by(CLAUDE, "main"));
    let second = bench.put(OTHER, "wt/hija", T + 2 * MIN);
    bench.launched(OTHER, &[mark(868, 1)]);
    let delta = bench.show(vec![second], T + 2 * MIN).unwrap();
    assert_eq!(delta.sessions_removed, [CHILD]);
    assert!(!bench.seen.sessions.contains_key(CHILD));
}

/// A chain whose middle ones close: more than six closed, and nothing is left hanging from one that went away.
#[test]
fn qa_a_long_closed_chain_keeps_every_link_it_needs() {
    let mut bench = Bench::new();
    let id = |n: u32| format!("codex:{n:08}-eeee-4eee-8eee-eeeeeeeeeeee");
    let views: Vec<SessionView> = (0..12)
        .map(|n| {
            let view = bench.put(&id(n), "wt/una", T + i64::from(n));
            bench.launched(&id(n), &[mark(0, n + 1)]);
            bench.trace(&id(n)).mark = Some(mark(0, n));
            view
        })
        .collect();
    bench.show(views.clone(), T + MIN);
    for n in 0..11 {
        bench.gone(&[&id(n)], T + MIN + i64::from(n));
        assert_eq!(bench.seen.places.len(), 1);
    }
    assert!((1..12).all(|n| bench.by(&id(n)) == by(&id(n - 1), "main")));
    // past the cap on purpose: each one holds the next, so none of them can go
    let shut = bench.seen.sessions.values().filter(|s| s.status == SessionStatus::Closed).count();
    println!("closed on screen in a chain: {shut}");
    let now = asked(&mut bench, &views[11..], T + 2 * MIN);
    assert_eq!(bench.seen, now);
    bench.gone(&[&id(11)], T + 3 * MIN);
    assert_eq!(bench.seen, Seen::default());
}

/// The same without any dismissal: the original only finishes and leaves the app, and the fork works elsewhere.
#[test]
fn qa_fork_the_original_leaving_does_not_hand_the_agent_to_the_fork() {
    let mut bench = Bench::pair("wt/una", "wt/hija");
    let fork = bench.put(OTHER, "wt/otra", T + MIN);
    bench.launched(OTHER, &[mark(868, 1)]);
    bench.show(vec![fork], T + MIN);
    bench.gone(&[CLAUDE], T + 2 * MIN);
    assert_eq!(bench.by(CHILD), None, "the fork did not launch it");
}
