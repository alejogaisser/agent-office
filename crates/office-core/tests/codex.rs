//! N8A integration tests. Every rollout is hand-written or assembled from synthetic metadata.
use office_core::codex::{read_sessions, IncrementalReader, ReadStats, UPDATE_BYTES};
use office_core::line::parse_ts;
use office_core::{
    Activity, Config, Office, ProcessProbe, SessionStatus, SessionView, Snapshot, WaitReason,
};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const ROOT: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const GRANDCHILD: &str = "33333333-3333-4333-8333-333333333333";
const FORK: &str = "44444444-4444-4444-8444-444444444444";
const ROOT_FIXTURE: &str = include_str!("fixtures/codex/root.jsonl");
const CHILD_FIXTURE: &str = include_str!("fixtures/codex/child.jsonl");

struct Rollouts {
    dir: tempfile::TempDir,
    config: Config,
}

impl Rollouts {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            config: Config {
                finished_max_minutes: 1,
                ..Config::default()
            },
        }
    }

    fn root(&self) -> &Path {
        self.dir.path()
    }

    fn file(&self, day: &str, id: &str) -> PathBuf {
        self.root()
            .join("2026/12")
            .join(day)
            .join(format!("rollout-2026-12-{day}T11-00-00-{id}.jsonl"))
    }

    fn put(&self, day: &str, id: &str, body: impl AsRef<[u8]>) -> PathBuf {
        let file = self.file(day, id);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, body).unwrap();
        file
    }

    fn read_at(&self, now: i64) -> (Snapshot, ReadStats) {
        read_sessions(self.root(), now, &self.config).unwrap()
    }

    fn read(&self) -> (Snapshot, ReadStats) {
        self.read_at(parse_ts("2026-12-01T11:00:59Z"))
    }
}

fn time(sec: u8) -> String {
    format!("2026-12-01T11:00:{sec:02}Z")
}

fn record(sec: u8, kind: &str, payload: Value) -> String {
    json!({"timestamp":time(sec),"type":kind,"payload":payload}).to_string() + "\n"
}

fn meta(id: &str) -> String {
    record(
        0,
        "session_meta",
        json!({"id":id,"session_id":id,"source":"cli"}),
    )
}

fn event(sec: u8, kind: &str, turn: &str) -> String {
    record(sec, "event_msg", json!({"type":kind,"turn_id":turn}))
}

fn tool(sec: u8, kind: &str, id: &str, name: &str) -> String {
    record(
        sec,
        "response_item",
        json!({"type":kind,"call_id":id,"name":name}),
    )
}

fn append(path: &Path, bytes: impl AsRef<[u8]>) {
    fs::OpenOptions::new()
        .append(true)
        .open(path)
        .unwrap()
        .write_all(bytes.as_ref())
        .unwrap();
}

fn session<'a>(snapshot: &'a Snapshot, id: &str) -> &'a SessionView {
    let key = format!("codex:{id}");
    snapshot
        .sessions
        .iter()
        .find(|view| view.id == key)
        .expect("synthetic session")
}

struct NoProbe;

impl ProcessProbe for NoProbe {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

#[test]
fn discovery_returns_existing_contract_without_affecting_claude() {
    let folders = tempfile::tempdir().unwrap();
    let project = folders.path().join("projects").join("C--synthetic");
    fs::create_dir_all(&project).unwrap();
    let clause = project.join(format!("{ROOT}.jsonl"));
    fs::write(
        clause,
        json!({"type":"user","timestamp":time(2),"cwd":"C:\\synthetic","message":{"role":"user","content":"Paper train"}}).to_string() + "\n",
    ).unwrap();
    let now = parse_ts(&time(30));
    let claude = || {
        let cfg = Config {
            claude_dir: folders.path().to_path_buf(),
            use_session_registry: false,
            ..Config::default()
        };
        let mut office = Office::new(cfg, Box::new(NoProbe));
        office.initial_scan(now);
        office.snapshot()
    };

    let before = claude();
    assert_eq!(before.sessions.len(), 1);
    assert_eq!(before.sessions[0].id, ROOT);

    let codex = Rollouts::new();
    codex.put("01", ROOT, ROOT_FIXTURE);
    codex.put("02", FORK, meta(FORK));
    codex.put("03", GRANDCHILD, meta(CHILD));
    let archived = codex.root().join("archived_sessions");
    fs::create_dir(&archived).unwrap();
    fs::write(
        archived.join(format!("rollout-2026-12-01T11-00-00-{GRANDCHILD}.jsonl")),
        meta(GRANDCHILD),
    )
    .unwrap();
    fs::write(
        codex.file("01", ROOT).with_file_name("unrelated.jsonl"),
        meta(GRANDCHILD),
    )
    .unwrap();

    let (snap, _) = codex.read_at(now);
    assert_eq!(snap.sessions.len(), 2);
    assert_eq!(snap.generated_at, now);
    let root = session(&snap, ROOT);
    assert_eq!(root.agents[0].id, "main");
    assert_eq!(root.started_at, parse_ts(&time(0)));
    assert_eq!(root.last_activity_at, parse_ts(&time(12)));
    assert_eq!(root.cwd, "");
    let encoded = serde_json::to_value(&snap).unwrap();
    assert_eq!(serde_json::from_value::<Snapshot>(encoded).unwrap(), snap);
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(claude()).unwrap()
    );
    assert!(
        read_sessions(&codex.root().join("missing"), now, &codex.config)
            .unwrap()
            .0
            .sessions
            .is_empty()
    );
    assert!(Rollouts::new().read().0.sessions.is_empty());
}

#[test]
fn discovery_does_not_follow_linked_date_directory() {
    let codex = Rollouts::new();
    let outside = Rollouts::new();
    let outside_file = outside.put("01", ROOT, ROOT_FIXTURE);
    let outside_day = outside_file.parent().unwrap();
    let outside_month = outside_day.parent().unwrap();
    let outside_year = outside_month.parent().unwrap();
    for (relative, target) in [
        ("2026", outside_year),
        ("2026/12", outside_month),
        ("2026/12/01", outside_day),
    ] {
        let codex = Rollouts::new();
        let link = codex.root().join(relative);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        link_dir(target, &link);
        assert!(codex.read().0.sessions.is_empty(), "{relative}");
    }

    let link = codex.root().join("linked_root");
    link_dir(outside.root(), &link);
    let (snapshot, stats) = read_sessions(&link, parse_ts(&time(30)), &codex.config).unwrap();
    assert!(snapshot.sessions.is_empty());
    assert!(stats.linked_root);
}

fn link_dir(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        // A directory junction is a reparse point and needs no symlink privilege.
        let target = target.canonicalize().unwrap();
        let parent = link.parent().unwrap().canonicalize().unwrap();
        // cmd's mklink builtin expects native paths without the verbatim prefix.
        let target = target.to_str().unwrap().trim_start_matches(r"\\?\");
        let parent = parent.to_str().unwrap().trim_start_matches(r"\\?\");
        let junction = Path::new(parent).join(link.file_name().unwrap());
        let output = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(junction)
            .arg(target)
            .output()
            .unwrap();
        let reason = String::from_utf8_lossy(&output.stderr);
        let category = if reason.contains("denied") || reason.contains("denegado") {
            "access denied"
        } else if reason.contains("syntax") || reason.contains("sintaxis") {
            "invalid syntax"
        } else if reason.contains("path") || reason.contains("ruta") {
            "path error"
        } else {
            "command failed"
        };
        assert!(output.status.success(), "synthetic junction: {category}");
    }
}

#[test]
fn discovery_does_not_follow_linked_rollout_file() {
    let codex = Rollouts::new();
    let outside = Rollouts::new();
    let target = outside.put("01", ROOT, ROOT_FIXTURE);
    let link = codex.file("01", ROOT);
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    #[cfg(windows)]
    match std::os::windows::fs::symlink_file(&target, &link) {
        Ok(()) => {}
        // Some CI accounts lack Developer Mode and SeCreateSymbolicLinkPrivilege.
        Err(err) if err.raw_os_error() == Some(1314) => return,
        Err(err) => panic!("synthetic file symlink: {:?}", err.kind()),
    }
    assert!(codex.read().0.sessions.is_empty());
}

#[test]
fn unexpected_source_and_crlf_allow_valid_records_after_the_header() {
    for source in [
        json!(true),
        json!(1),
        json!(1.5),
        json!([{"unused": "synthetic"}]),
    ] {
        let codex = Rollouts::new();
        let header = record(0, "session_meta", json!({"id": ROOT, "source": source}));
        let start = event(1, "task_started", "turn").replace('\n', "\r\n");
        let usage = typed_usage(2, ROOT, 10, 0, 2, 10).replace('\n', "\r\n");
        codex.put("01", ROOT, header + &start + &usage);
        let (snapshot, stats) = codex.read();
        let view = session(&snapshot, ROOT);
        assert_eq!(view.status, SessionStatus::Working);
        assert_eq!(view.counted_tenths, 120);
        assert_eq!(view.last_activity_at, parse_ts(&time(1)));
        assert_eq!(stats, ReadStats::default());
    }
}

#[test]
fn turn_and_tool_states_across_appends() {
    let codex = Rollouts::new();
    let file = codex.put("01", ROOT, meta(ROOT));
    let status = || {
        let (snap, _) = codex.read();
        let s = session(&snap, ROOT);
        (
            s.status,
            s.agents[0].activity,
            s.wait.map(|wait| wait.reason),
        )
    };
    assert_eq!(status().0, SessionStatus::Idle);
    append(&file, event(1, "task_started", "uno"));
    assert_eq!(status(), (SessionStatus::Working, Activity::Thinking, None));

    append(&file, tool(2, "function_call", "call_a", "exec_command"));
    assert_eq!(status().1, Activity::Running);
    append(&file, tool(3, "custom_tool_call", "call_b", "apply_patch"));
    assert_eq!(status().1, Activity::Writing);
    append(&file, tool(4, "function_call_output", "call_a", ""));
    assert_eq!(status().1, Activity::Writing);
    append(&file, tool(5, "custom_tool_call_output", "call_b", ""));
    assert_eq!(status().1, Activity::Thinking);
    append(&file, tool(6, "function_call", "call_wait", "wait_agent"));
    assert_eq!(status().2, None);
    append(&file, tool(7, "function_call_output", "call_wait", ""));
    append(
        &file,
        record(
            8,
            "response_item",
            json!({"type":"message","role":"assistant","phase":"final","content":[]}),
        ),
    );
    append(
        &file,
        record(
            9,
            "event_msg",
            json!({"type":"thread_settings_applied","model":"gpt-5"}),
        ),
    );
    assert_eq!(status(), (SessionStatus::Working, Activity::Thinking, None));
    append(&file, event(10, "task_complete", "uno"));
    assert_eq!(
        status(),
        (
            SessionStatus::Waiting,
            Activity::Waiting,
            Some(WaitReason::Finished)
        )
    );
    let expired = codex
        .read_at(parse_ts(&time(10)) + codex.config.finished_max_ms() + 1)
        .0;
    assert_eq!(session(&expired, ROOT).status, SessionStatus::Idle);
    assert!(session(&expired, ROOT).wait.is_none());

    append(&file, event(11, "task_started", "dos"));
    append(&file, event(12, "task_complete", "uno"));
    assert_eq!(status(), (SessionStatus::Working, Activity::Thinking, None));
    append(&file, event(13, "turn_aborted", "dos"));
    assert_eq!(status().0, SessionStatus::Idle);
    assert_eq!(status().2, None);
    append(&file, event(14, "task_started", "tres"));
    assert_eq!(status(), (SessionStatus::Working, Activity::Thinking, None));
}

fn typed_usage(sec: u8, id: &str, input: u64, cached: u64, output: u64, context: u64) -> String {
    record(
        sec,
        "token_usage_record",
        json!({
            "thread_id":id,
            "thread_token_usage":{"input_tokens":input,"cached_input_tokens":cached,"output_tokens":output,"total_tokens":input + output},
            "usage":{"input_tokens":context,"output_tokens":output,"total_tokens":context + output}
        }),
    )
}

#[test]
fn counters_prefer_attributed_accumulators_and_track_compaction() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, ROOT_FIXTURE);
    let (snap, _) = codex.read();
    let s = session(&snap, ROOT);
    let main = &s.agents[0];
    assert_eq!(
        (
            main.tokens.input,
            main.tokens.output,
            main.tokens.cache_read,
            main.tokens.cache_write
        ),
        (60, 30, 40, 0)
    );
    assert_eq!(main.counted_tenths, 940);
    assert!(!main.tokens.partial);
    assert_eq!(main.model.as_deref(), Some("gpt-5-codex"));
    assert_eq!(s.context.as_ref().unwrap().used_tokens, 100);
    assert!(s.context.as_ref().unwrap().limit_tokens.is_none());

    append(&root, typed_usage(13, ROOT, 150, 50, 45, 75));
    append(
        &root,
        record(
            14,
            "event_msg",
            json!({
                "type":"token_count","info":{"total_token_usage":{"input_tokens":1500,"cached_input_tokens":500,"output_tokens":450,"total_tokens":1950}}
            }),
        ),
    );
    append(&root, typed_usage(15, CHILD, 1500, 500, 450, 99));
    append(&root, typed_usage(16, ROOT, 100, 40, 30, 20));
    let after_regression = session(&codex.read().0, ROOT).clone();
    assert_eq!(after_regression.counted_tenths, 1500);
    assert!(after_regression.agents[0].tokens.partial);
    append(
        &root,
        record(
            17,
            "token_usage_record",
            json!({
                "thread_id":ROOT,"thread_token_usage":{"input_tokens":180,"cached_input_tokens":50,"cache_write_input_tokens":5,"output_tokens":50,"total_tokens":230}
            }),
        ),
    );
    append(
        &root,
        record(18, "event_msg", json!({"type":"token_count","info":null})),
    );
    let state = session(&codex.read().0, ROOT).clone();
    let tokens = state.agents[0].tokens;
    assert_eq!(
        (tokens.input, tokens.output, tokens.cache_read),
        (100, 45, 50)
    );
    assert_eq!(state.counted_tenths, 1500);
    assert!(tokens.partial);
    assert_eq!(state.agents[0].model.as_deref(), Some("gpt-5-codex"));

    append(
        &root,
        record(
            19,
            "compacted",
            json!({
                "message":"PRIV-COMPACT-T","replacement_history":[{"type":"message","role":"user","content":[{"text":"PRIV-REPLAY-U"}]}]
            }),
        ),
    );
    let compacted = session(&codex.read().0, ROOT).clone();
    assert!(compacted.context.is_none());
    assert_eq!(compacted.counted_tenths, 1500);
    append(&root, typed_usage(20, ROOT, 180, 60, 55, 20));
    append(
        &root,
        record(
            21,
            "response_item",
            json!({"type":"compaction","encrypted_content":"PRIV-ECO-V"}),
        ),
    );
    append(
        &root,
        record(
            22,
            "event_msg",
            json!({"type":"item_completed","item":{"type":"ContextCompaction","id":"compact-eco"}}),
        ),
    );
    let recovered = session(&codex.read().0, ROOT).clone();
    assert_eq!(recovered.context.unwrap().used_tokens, 20);
    assert_eq!(recovered.counted_tenths, 1810);
    assert!(!recovered.agents[0].tokens.partial);
}

fn child_meta(id: &str, parent: &str, role: &str) -> String {
    record(
        16,
        "session_meta",
        json!({
            "id":id,"session_id":ROOT,"subagent_history_start_ordinal":2,
            "source":{"subagent":{"thread_spawn":{"parent_thread_id":parent,"agent_role":role}}}
        }),
    )
}

fn child_event(sec: u8, ordinal: u32, kind: &str, turn: &str) -> String {
    json!({"timestamp":time(sec),"type":"event_msg","ordinal":ordinal,"payload":{"type":kind,"turn_id":turn}}).to_string() + "\n"
}

#[test]
fn subagents_keep_their_tree_and_own_usage_across_finishes() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, ROOT_FIXTURE);
    let child = codex.put("01", CHILD, CHILD_FIXTURE);
    let grandchild = codex.put(
        "01",
        GRANDCHILD,
        child_meta(GRANDCHILD, CHILD, "rol-nuevo") + &child_event(17, 2, "task_started", "nieto"),
    );
    append(
        &root,
        tool(13, "function_call", "call_spawn", "spawn_agent"),
    );
    append(&root, tool(14, "function_call_output", "call_spawn", ""));
    append(
        &root,
        record(
            15,
            "event_msg",
            json!({
                "type":"item_completed","item":{"type":"CollabAgentToolCall","status":"completed","tool":"wait","receiver_thread_ids":[CHILD],"agents_states":{}}
            }),
        ),
    );
    let view = || session(&codex.read().0, ROOT).clone();
    let first = view();
    assert_eq!(first.status, SessionStatus::Working);
    assert!(first.wait.is_none());
    assert_eq!(
        first
            .agents
            .iter()
            .map(|agent| agent.id.as_str())
            .collect::<Vec<_>>(),
        ["main", CHILD, GRANDCHILD]
    );
    assert_eq!(first.agents[1].parent_id.as_deref(), Some("main"));
    assert_eq!(first.agents[1].spawn_depth, 1);
    assert_eq!(first.agents[1].role.key, "software-engineer");
    assert_eq!(first.agents[1].model.as_deref(), Some("gpt-5-mini"));
    assert_eq!(first.agents[1].tokens.input, 15);
    assert_eq!(first.agents[2].parent_id.as_deref(), Some(CHILD));
    assert_eq!(first.agents[2].spawn_depth, 2);
    assert_eq!(first.agents[2].role.key, "rol-nuevo");
    assert_eq!(first.counted_tenths, 1125);

    append(&child, child_event(18, 13, "task_complete", "hijo"));
    append(&child, child_event(19, 13, "task_started", "duplicado"));
    assert_eq!(view().agents[1].activity, Activity::Done);
    assert_eq!(view().status, SessionStatus::Working);
    append(&grandchild, child_event(20, 3, "task_complete", "nieto"));
    let done = view();
    assert_eq!(done.status, SessionStatus::Waiting);
    assert_eq!(done.wait.unwrap().since, parse_ts(&time(20)));
    append(&child, child_event(21, 14, "task_started", "nuevo"));
    append(&child, child_event(22, 15, "task_complete", "hijo"));
    assert!(view().wait.is_none());
    assert_eq!(view().agents[1].activity, Activity::Thinking);
}

#[test]
fn unverified_relationships_do_not_create_visible_children() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, ROOT_FIXTURE);
    append(
        &root,
        record(
            15,
            "event_msg",
            json!({
                "type":"item_completed","item":{"type":"SubAgentActivity","kind":"started","agent_thread_id":GRANDCHILD,"agent_path":"/PRIV-NOHAY-HIJO"}
            }),
        ),
    );
    codex.put("01", CHILD, child_meta(CHILD, GRANDCHILD, "tester"));
    let fork_top = record(
        16,
        "session_meta",
        json!({
            "id":FORK,"session_id":FORK,"forked_from_id":ROOT,"source":"cli"
        }),
    );
    let fork = codex.put("02", FORK, fork_top);
    append(&fork, typed_usage(17, ROOT, 9900, 0, 99, 99));
    append(&fork, typed_usage(18, FORK, 10, 1, 2, 10));
    let (snap, _) = codex.read();
    assert_eq!(snap.sessions.len(), 2);
    assert_eq!(session(&snap, ROOT).agents.len(), 1);
    assert_eq!(session(&snap, FORK).agents[0].tokens.input, 9);
    assert_eq!(session(&snap, FORK).agents[0].tokens.output, 2);
}

#[test]
fn malformed_unknown_and_partial_lines_are_isolated() {
    let codex = Rollouts::new();
    let path = codex.put("01", ROOT, meta(ROOT).replace('\n', "\r\n"));
    append(&path, b"{bad synthetic json}\n\xff\xfe\n");
    append(
        &path,
        b"{\"timestamp\":\"2026-12-01T11:00:01Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"invalid_text\",\"unused\":\"\xff\"}}\n",
    );
    append(
        &path,
        record(1, "event_msg", json!({"type":"task_started","turn_id":24})),
    );
    append(
        &path,
        record(
            2,
            "future_unknown_format",
            json!({"secret":"PRIV-FUTURO-X"}),
        ),
    );
    let mut oversized = vec![b' '; office_core::tail::MAX_LINE + 1];
    oversized.push(b'\n');
    append(&path, oversized);
    append(&path, event(3, "task_started", "uno"));
    let end = event(4, "task_complete", "uno");
    append(&path, end.trim_end());
    let (a, stats) = codex.read();
    assert_eq!(stats.lines.malformed, 4);
    assert_eq!(stats.lines.oversized, 1);
    assert_eq!(session(&a, ROOT).status, SessionStatus::Working);
    append(&path, "\n");
    let (b, next) = codex.read();
    assert_eq!(next.lines.malformed, 4);
    assert_eq!(next.lines.oversized, 1);
    assert_eq!(session(&b, ROOT).wait.unwrap().since, parse_ts(&time(4)));
    assert_eq!(b, codex.read().0);
}

#[test]
fn privacy_discards_transcript_values_and_preserves_input_bytes() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, ROOT_FIXTURE);
    let child = codex.put("01", CHILD, CHILD_FIXTURE);
    append(
        &root,
        record(
            13,
            "turn_context",
            json!({"turn_id":"uno","model":"PRIV-A/PRIV-B/PRIV-MODELO-Y"}),
        ),
    );
    append(
        &root,
        record(
            14,
            "response_item",
            json!({"type":"function_call","call_id":"foo","name":"PRIV-HERRAMIENTA-Z","arguments":"PRIV-ARGS-ZZ"}),
        ),
    );
    append(
        &child,
        record(
            15,
            "compacted",
            json!({"message":"PRIV-MSG","replacement_history":[{"kind":"PRIV-HISTORY"}]}),
        ),
    );
    append(&root, "{\"PRIV-ERROR\":bad}\n");
    let before = (fs::read(&root).unwrap(), fs::read(&child).unwrap());
    let (snapshot, stats) = codex.read();
    let output = serde_json::to_string(&snapshot).unwrap();
    assert!(!output.contains("PRIV-"));
    assert!(!format!("{stats:?}").contains("PRIV-"));
    let s = session(&snapshot, ROOT);
    assert_eq!(s.project, "proyecto-inventado");
    assert_eq!(s.cwd, "");
    assert!(s.git_branch.is_none());
    assert!(s.display_name.is_none());
    assert!(s.wait_detail.is_none());
    // the last model reported cannot be shown, and the one before is no longer true
    assert!(s.agents[0].model.is_none());
    assert!(s.agents.iter().all(|agent| agent.target.is_none()));
    // the plain name of the work of a subagent, and never its path (`/PRIV-PATH-S`)
    let named = |agent: &office_core::model::AgentView| agent.description.clone();
    let names: Vec<_> = s.agents.iter().filter_map(named).collect();
    assert_eq!(names, ["PRIV PATH S"]);
    assert_eq!(before, (fs::read(root).unwrap(), fs::read(child).unwrap()));
}

#[test]
fn legacy_usage_uses_absolute_totals_and_can_resume_the_same_thread() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, meta(ROOT));
    append(&root, event(1, "task_started", "uno"));
    let usage = record(
        2,
        "event_msg",
        json!({
            "type":"token_count",
            "info":{
                "total_token_usage":{"input_tokens":120,"cached_input_tokens":20,"output_tokens":40,"reasoning_output_tokens":10,"total_tokens":160},
                "last_token_usage":{"input_tokens":60,"cached_input_tokens":10,"output_tokens":15,"total_tokens":75}
            }
        }),
    );
    append(&root, &usage);
    append(&root, &usage);
    append(&root, event(3, "task_complete", "uno"));
    append(&root, meta(ROOT));
    append(&root, event(4, "task_started", "dos"));
    append(
        &root,
        record(
            5,
            "event_msg",
            json!({
                "type":"token_count","info":{"total_token_usage":{"input_tokens":null,"output_tokens":999}}
            }),
        ),
    );
    let (snapshot, _) = codex.read();
    assert_eq!(snapshot.sessions.len(), 1);
    let session = session(&snapshot, ROOT);
    let main = &session.agents[0];
    assert_eq!(session.status, SessionStatus::Working);
    assert_eq!(
        (
            main.tokens.input,
            main.tokens.output,
            main.tokens.cache_read
        ),
        (100, 40, 20)
    );
    assert_eq!(main.counted_tenths, 1420);
    assert_eq!(main.tokens.context, 60);
    assert!(main.model.is_none());
}

fn child_notice(sec: u8, kind: &str, turn: &str) -> String {
    record(
        sec,
        "event_msg",
        json!({
            "type": "item_completed",
            "turn_id": turn,
            "item": {"type": "SubAgentActivity", "agent_thread_id": CHILD, "kind": kind}
        }),
    )
}

#[test]
fn child_completion_after_main_ends_and_stale_notice_after_resume() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, meta(ROOT));
    let child = codex.put("01", CHILD, CHILD_FIXTURE);
    let view = || session(&codex.read().0, ROOT).clone();

    append(&root, event(5, "task_started", "main-turn"));
    append(&root, child_notice(6, "started", "main-turn"));
    append(&root, event(12, "task_complete", "main-turn"));
    assert_eq!(view().status, SessionStatus::Working);

    append(&root, child_notice(15, "completed", "main-turn"));
    assert_eq!(view().agents[1].activity, Activity::Done);
    assert_eq!(view().wait.unwrap().since, parse_ts(&time(15)));

    append(&child, child_event(16, 13, "task_complete", "hijo"));
    append(&child, child_event(17, 14, "task_started", "retomado"));
    append(&root, child_notice(18, "started", "main-turn"));
    append(&root, child_notice(19, "completed", "main-turn"));
    assert_eq!(view().agents[1].activity, Activity::Thinking);
    assert_eq!(view().status, SessionStatus::Working);
}

#[test]
fn child_without_history_boundary_uses_only_own_attribution() {
    let codex = Rollouts::new();
    codex.put("01", ROOT, ROOT_FIXTURE);
    let child = codex.put(
        "01",
        CHILD,
        record(
            0,
            "session_meta",
            json!({
                "id": CHILD,
                "source": {"subagent": {"thread_spawn": {"parent_thread_id": ROOT}}}
            }),
        ),
    );
    append(&child, event(1, "task_started", "inherited"));
    append(
        &child,
        record(
            2,
            "turn_context",
            json!({"turn_id": "inherited", "model": "gpt-5"}),
        ),
    );
    let view = || session(&codex.read().0, ROOT).agents[1].clone();
    assert_eq!(view().activity, Activity::Waiting);
    assert!(view().model.is_none());
    assert!(view().tokens.partial);

    append(
        &child,
        record(
            3,
            "event_msg",
            json!({
                "type": "task_started", "turn_id": "local", "thread_id": CHILD
            }),
        ),
    );
    append(
        &child,
        record(
            4,
            "turn_context",
            json!({"turn_id": "local", "model": "gpt-5-mini"}),
        ),
    );
    assert_eq!(view().activity, Activity::Thinking);
    assert_eq!(view().model.as_deref(), Some("gpt-5-mini"));
}

#[test]
fn fork_projects_fresh_events_after_its_own_header() {
    let codex = Rollouts::new();
    let own_meta = record(
        4,
        "session_meta",
        json!({"id":FORK, "source":"cli", "forked_from_id":ROOT}),
    );
    let copied =
        meta(ROOT) + &event(1, "task_started", "historic") + &typed_usage(2, ROOT, 99, 11, 23, 50);
    for prefix in ["", copied.as_str()] {
        let fork = codex.put("01", FORK, prefix.to_owned() + &own_meta);
        let view = || session(&codex.read().0, FORK).clone();
        assert_eq!(view().status, SessionStatus::Idle);
        assert_eq!(view().counted_tenths, 0);

        append(&fork, event(5, "task_started", "fork-turn"));
        append(
            &fork,
            record(
                6,
                "turn_context",
                json!({"turn_id":"fork-turn", "model":"gpt-5-mini"}),
            ),
        );
        append(
            &fork,
            record(
                7,
                "event_msg",
                json!({"type":"token_count", "info":{
                    "total_token_usage":{"input_tokens":10, "output_tokens":2, "total_tokens":12}
                }}),
            ),
        );
        assert_eq!(view().status, SessionStatus::Working);
        assert_eq!(view().agents[0].model.as_deref(), Some("gpt-5-mini"));
        assert_eq!(view().counted_tenths, 120);

        // A later foreign header invalidates positional attribution of the
        // untyped events, while explicitly local usage can still be applied.
        append(&fork, meta(ROOT));
        append(&fork, typed_usage(8, FORK, 5, 0, 1, 5));
        let conservative = view();
        assert_eq!(conservative.status, SessionStatus::Idle);
        assert!(conservative.agents[0].model.is_none());
        assert_eq!(conservative.counted_tenths, 60);
    }
}

#[test]
fn fork_rejects_copied_unowned_history_after_its_own_header() {
    let codex = Rollouts::new();
    let fork = codex.put(
        "01",
        FORK,
        record(
            4,
            "session_meta",
            json!({"id": FORK, "forked_from_id": ROOT}),
        ),
    );
    append(&fork, event(1, "task_started", "historic"));
    append(
        &fork,
        record(
            2,
            "event_msg",
            json!({"type":"token_count", "info":{
                "total_token_usage":{"input_tokens":99, "output_tokens":23, "total_tokens":122}
            }}),
        ),
    );
    append(
        &fork,
        record(
            3,
            "turn_context",
            json!({"turn_id":"historic", "model":"gpt-5"}),
        ),
    );
    let view = || session(&codex.read().0, FORK).clone();
    assert_eq!(view().status, SessionStatus::Idle);
    assert_eq!(view().counted_tenths, 0);
    assert!(view().agents[0].model.is_none());

    append(&fork, event(5, "task_started", "fresh"));
    append(&fork, typed_usage(6, FORK, 5, 0, 1, 5));
    assert_eq!(view().status, SessionStatus::Working);
    assert_eq!(view().counted_tenths, 60);
}

#[test]
fn compaction_uses_thread_and_current_turn_when_identified() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, ROOT_FIXTURE);
    let child = codex.put(
        "01",
        CHILD,
        record(
            0,
            "session_meta",
            json!({
                "id": CHILD,
                "source": {"subagent": {"thread_spawn": {"parent_thread_id": ROOT}}}
            }),
        ),
    );
    let view = || session(&codex.read().0, ROOT).clone();
    append(
        &child,
        record(
            5,
            "event_msg",
            json!({
                "type": "task_started", "turn_id": "local", "thread_id": CHILD
            }),
        ),
    );
    append(&child, typed_usage(6, CHILD, 10, 2, 3, 8));
    let tokens = view().agents[1].tokens;
    assert_eq!(tokens.context, 8);

    append(
        &child,
        record(7, "compacted", json!({"thread_id":ROOT, "turn_id":"local"})),
    );
    append(
        &child,
        record(
            8,
            "compacted",
            json!({"thread_id":CHILD, "turn_id":"stale"}),
        ),
    );
    append(&root, record(13, "compacted", json!({"thread_id":CHILD})));
    assert_eq!(view().agents[1].tokens, tokens);
    assert_eq!(view().context.unwrap().used_tokens, 100);

    append(
        &child,
        record(
            9,
            "compacted",
            json!({"thread_id":CHILD, "turn_id":"local"}),
        ),
    );
    assert_eq!(view().agents[1].tokens.context, 0);
    assert_eq!(view().agents[1].counted_tenths, tokens.counted_tenths());
    append(&child, typed_usage(10, CHILD, 11, 2, 3, 4));
    assert_eq!(view().agents[1].tokens.context, 4);
    append(&child, record(11, "compacted", json!({"thread_id":CHILD})));
    assert_eq!(view().agents[1].tokens.context, 0);
}

#[test]
fn a_model_of_any_family_is_shown() {
    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, meta(ROOT));
    let model = || session(&codex.read().0, ROOT).agents[0].model.clone();
    assert!(model().is_none());
    for (sec, name) in ["o3", "deepseek-chat", "qwen/qwen3-coder"].into_iter().enumerate() {
        append(&root, record(1 + sec as u8, "turn_context", json!({"model":name})));
        assert_eq!(model().as_deref(), Some(name));
    }
}

fn folder_meta(id: &str, cwd: Value) -> String {
    record(0, "session_meta", json!({"id":id,"source":"cli","cwd":cwd}))
}

#[test]
fn project_never_carries_a_path() {
    for cwd in [
        r"C:\PRIV-A\PRIV-B\proyecto",
        r"\\PRIV-SRV\PRIV-SHARE\PRIV-DIR\proyecto",
        r"\\?\UNC\PRIV-SRV\PRIV-SHARE\proyecto",
        "/PRIV-A/PRIV-B/proyecto",
    ] {
        let codex = Rollouts::new();
        codex.put("01", ROOT, folder_meta(ROOT, json!(cwd)));
        let now = parse_ts(&time(30));
        let (scanned, stats) = codex.read_at(now);

        let mut reader = IncrementalReader::new(codex.root().to_owned());
        let found = reader.rescan(now, &codex.config).unwrap();
        let update = reader.update(now, UPDATE_BYTES, &codex.config);
        let cached = reader.snapshot(now, &codex.config);

        assert!(!format!("{stats:?}{found:?}{update:?}").contains("PRIV-"));
        for snapshot in [scanned, cached] {
            let view = session(&snapshot, ROOT);
            assert_eq!(view.project, "proyecto", "{cwd}");
            assert_eq!(view.cwd, "");
            let output = serde_json::to_string(&snapshot).unwrap();
            for part in ["PRIV-", "/", "\\"] {
                assert!(!output.contains(part), "{cwd}: {part}");
                assert!(!view.project.contains(part), "{cwd}: {part}");
            }
        }
    }
}

#[test]
fn unusable_cwd_keeps_the_session() {
    let codex = Rollouts::new();
    codex.put("01", ROOT, meta(ROOT));
    let (without, base) = codex.read();
    assert_eq!(session(&without, ROOT).project, "Codex");
    for cwd in [
        Value::Null,
        json!(7),
        json!(true),
        json!(["PRIV-A"]),
        json!({"path":"PRIV-A"}),
        json!(r"\\PRIV-SRV"),
    ] {
        codex.put("01", ROOT, folder_meta(ROOT, cwd.clone()));
        let (snapshot, stats) = codex.read();
        assert_eq!(session(&snapshot, ROOT).project, "Codex", "{cwd}");
        assert_eq!(stats.lines.malformed, base.lines.malformed, "{cwd}");
    }
}

#[test]
fn project_comes_from_the_first_own_header() {
    let codex = Rollouts::new();
    let parent = folder_meta(ROOT, json!("/inventado/del-padre"));
    let own = record(
        4,
        "session_meta",
        json!({"id":FORK,"forked_from_id":ROOT,"cwd":"/inventado/del-fork"}),
    );
    for body in [own.clone() + &parent, parent.clone() + &own] {
        codex.put("01", FORK, body);
        assert_eq!(session(&codex.read().0, FORK).project, "del-fork");
    }

    let codex = Rollouts::new();
    let root = codex.put("01", ROOT, parent);
    codex.put(
        "01",
        CHILD,
        record(
            0,
            "session_meta",
            json!({
                "id":CHILD,"cwd":"/inventado/del-hijo",
                "source":{"subagent":{"thread_spawn":{"parent_thread_id":ROOT}}}
            }),
        ),
    );
    append(&root, folder_meta(ROOT, json!("/inventado/repetido")));
    append(
        &root,
        record(1, "turn_context", json!({"cwd":"/inventado/del-turno"})),
    );
    let (snapshot, _) = codex.read();
    let view = session(&snapshot, ROOT);
    assert_eq!(view.agents.len(), 2);
    assert_eq!(view.project, "del-padre");
}

#[test]
fn retired_agents_keep_their_role_in_every_spelling() {
    const RETIRED: [&str; 12] = [
        "software-performance-reviewer",
        "software-db-engineer",
        "software-devops",
        "software-diagrammer",
        "software-docs-writer",
        "product-spec",
        "content-brand",
        "content-writer",
        "game-designer",
        "game-network-engineer",
        "game-programmer",
        "game-technical-artist",
    ];
    // (the role of the rollout, the key it must show)
    let mut cases: Vec<(String, &str)> = RETIRED
        .iter()
        .flat_map(|name| {
            [name.to_string(), format!("gaisser-agents:{name}"), name.replace('-', "_")].map(|role| (role, *name))
        })
        .collect();
    // docs/decisions/0040 changed this: a name outside the catalog is kept, in the general team.
    let invented = [
        ("software-inventado", "software-inventado"),
        ("gaisser-agents:content-inventado", "content-inventado"),
        ("game_inventado", "game_inventado"),
        ("content-other", "content-other"),
    ];
    cases.extend(invented.map(|(role, key)| (role.to_string(), key)));

    for (role, key) in cases {
        let codex = Rollouts::new();
        codex.put("01", ROOT, meta(ROOT));
        codex.put("01", CHILD, child_meta(CHILD, ROOT, &role) + &child_event(17, 2, "task_started", "hijo"));
        let (snapshot, _) = codex.read();
        let agent = &session(&snapshot, ROOT).agents[1];
        assert_eq!(agent.role.key, key, "{role}");
        if RETIRED.contains(&key) {
            let team = key.split('-').next().unwrap();
            assert_eq!(agent.role.team.as_deref(), Some(team), "{role}");
            assert_eq!(agent.role.room, format!("{team}-other"), "{role}");
        } else {
            assert_eq!(agent.role.team.as_deref(), Some("general"), "{role}");
        }
    }
}

#[test]
fn a_role_outside_the_catalog_keeps_its_name() {
    let longest = "a".repeat(64);
    let too_long = "a".repeat(65);
    // (the role of the rollout, the key and the label it shows)
    let cases = [
        ("frontend", "frontend", "Frontend"),
        ("my_Agent-2", "my_Agent-2", "My Agent 2"),
        (longest.as_str(), longest.as_str(), ""),
        ("otro-plugin:tester", "otro-plugin:tester", "Tester (otro-plugin)"),
        ("otro-plugin:software_engineer", "otro-plugin:software_engineer", "Software Engineer (otro-plugin)"),
        ("dev-team:tester", "tester", "Test engineer"),
        (too_long.as_str(), "subagent", "Subagent"),
        ("con espacios", "subagent", "Subagent"),
        ("../x", "subagent", "Subagent"),
        ("C:\\x", "subagent", "Subagent"),
        ("otro/x:tester", "subagent", "Subagent"),
        ("otro:con espacios", "subagent", "Subagent"),
        ("tester\n", "subagent", "Subagent"),
        ("", "subagent", "Subagent"),
        ("_", "subagent", "Subagent"),
        ("---", "subagent", "Subagent"),
        ("Test-Engineer", "Test-Engineer", "Test Engineer (rol externo)"),
        ("explorer", "explorer", "Explorer"),
        ("main", "main/externo", "Main (rol externo)"),
    ];
    for (role, key, label) in cases {
        let codex = Rollouts::new();
        codex.put("01", ROOT, meta(ROOT));
        codex.put("01", CHILD, child_meta(CHILD, ROOT, role) + &child_event(17, 2, "task_started", "hijo"));
        let (snapshot, _) = codex.read();
        let agent = &session(&snapshot, ROOT).agents[1];
        assert_eq!(agent.role.key, key, "{role:?}");
        if !label.is_empty() {
            assert_eq!(agent.role.label, label, "{role:?}");
        }
        if key != "tester" {
            assert_eq!(agent.role.team.as_deref(), Some("general"), "{role:?}");
            assert_eq!(agent.role.room, "general-other", "{role:?}");
        }
    }
}

#[test]
fn automatic_reviews_stay_hidden() {
    let codex = Rollouts::new();
    codex.put("01", ROOT, meta(ROOT));
    codex.put(
        "01",
        CHILD,
        record(1, "session_meta", json!({"id":CHILD,"parent_thread_id":ROOT,"source":{"subagent":{"other":"guardian"}}})),
    );
    let (snapshot, _) = codex.read();
    assert_eq!(snapshot.sessions.len(), 1);
    assert_eq!(session(&snapshot, ROOT).agents.len(), 1);
}
