//! S14 (AC171, AC172, AC174, AC175): the permission hook against fake apps that are
//! `TcpListener`s of the test (loopback, ephemeral port). The fake lives in this very process, so
//! a port file with `pid = std::process::id()` is «a live Agent Office exe that owns the port».
#![cfg(windows)]
use office_core::control::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Cursor};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const SNONCE: &str = "0123456789abcdef";

fn stdin_json(extra: Value) -> Value {
    let mut v = json!({
        "session_id": "11111111-2222-3333-4444-555555555555",
        "transcript_path": "C:\\x\\t.jsonl",
        "cwd": "C:\\proj",
        "permission_mode": "default",
        "hook_event_name": "PermissionRequest",
        "tool_name": "Bash",
        "tool_input": { "command": "echo hola", "description": "Dice hola" },
        "permission_suggestions": [ { "type": "addRules" } ]
    });
    for (k, val) in extra.as_object().unwrap() {
        v.as_object_mut().unwrap().insert(k.clone(), val.clone());
    }
    v
}

fn args(pf: &Path) -> Vec<String> {
    vec![HOOK_FLAG.into(), "perm".into(), PORT_FILE_FLAG.into(), pf.to_string_lossy().into_owned()]
}

fn run(pf: &Path, input: &Value) -> (i32, String, u128) {
    let t = Instant::now();
    let mut out = Vec::new();
    let code = run_hook(&args(pf), Cursor::new(serde_json::to_vec(input).unwrap()), &mut out);
    (code, String::from_utf8(out).unwrap(), t.elapsed().as_millis())
}

struct Fake {
    pf: PathBuf,
    listener: Option<TcpListener>,
    _dir: tempfile::TempDir,
    seen: std::sync::mpsc::Receiver<Request>,
    _handle: Option<std::thread::JoinHandle<()>>,
}

/// A port file for `pid` pointing at a listener. With `replies`, a thread accepts one
/// connection, reads the request and sends the replies. Without them, the listener is only
/// kept (nonblocking) so the test can check that nobody connected.
fn fake(pid: u32, replies: Option<Vec<Reply>>) -> Fake {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let pf = dir.path().join("control.port");
    let ext = PortFileExt { v: 1, port, pid, nonce: "abcd".into(), snonce: SNONCE.into() };
    std::fs::write(&pf, serde_json::to_vec(&ext).unwrap()).unwrap();
    let (tx, seen) = std::sync::mpsc::channel();
    match replies {
        Some(replies) => {
            let handle = std::thread::spawn(move || {
                let Ok((s, _)) = listener.accept() else { return };
                let mut w = s.try_clone().unwrap();
                let mut r = BufReader::new(s);
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 {
                    return;
                }
                if let Ok(req) = serde_json::from_str::<Request>(&line) {
                    let _ = tx.send(req);
                }
                for rep in replies {
                    std::thread::sleep(Duration::from_millis(60));
                    if write_line(&mut w, &rep).is_err() {
                        return;
                    }
                }
                std::thread::sleep(Duration::from_millis(200));
            });
            Fake { pf, listener: None, _dir: dir, seen, _handle: Some(handle) }
        }
        None => {
            listener.set_nonblocking(true).unwrap();
            Fake { pf, listener: Some(listener), _dir: dir, seen, _handle: None }
        }
    }
}

impl Fake {
    fn nobody_connected(&self) -> bool {
        self.listener.as_ref().expect("a listener-only fake").accept().is_err()
    }
}

fn held(proof: &str) -> Reply {
    Reply::Held { ms: 5000, proof: proof.into() }
}

fn decide(b: Behavior) -> Reply {
    Reply::Decide { behavior: b }
}

fn me() -> u32 {
    std::process::id()
}

// ---- AC171: the decision is exact ----------------------------------------------------------

#[test]
fn perm_output_is_exact() {
    assert_eq!(
        perm_output(Behavior::Allow),
        json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}})
    );
    let deny = perm_output(Behavior::Deny);
    assert_eq!(deny["hookSpecificOutput"]["decision"]["behavior"], "deny");
    assert_eq!(deny["hookSpecificOutput"]["decision"]["message"], "El usuario lo rechazó desde Agent Office.");
    assert!(deny["hookSpecificOutput"]["decision"].get("interrupt").is_none());
    let allow = serde_json::to_string(&perm_output(Behavior::Allow)).unwrap();
    assert!(!allow.contains("updatedInput") && !allow.contains("updatedPermissions") && !allow.contains('\n'));
}

#[test]
fn perm_hook_prints_one_line_and_sends_what_the_docs_stdin_has() {
    for (b, want) in [(Behavior::Allow, perm_output(Behavior::Allow)), (Behavior::Deny, perm_output(Behavior::Deny))] {
        let app = fake(me(), Some(vec![held(SNONCE), decide(b)]));
        let (code, out, _) = run(&app.pf, &stdin_json(json!({})));
        assert_eq!(code, 0);
        assert_eq!(out.matches('\n').count(), 1, "one line");
        assert_eq!(serde_json::from_str::<Value>(out.trim()).unwrap(), want);
        match app.seen.recv_timeout(Duration::from_secs(2)).unwrap() {
            Request::Perm { v, nonce, session_id, agent_id, agent_type, tool_name, tool_input, too_long } => {
                assert_eq!((v, nonce.as_str(), too_long), (1, "abcd", false));
                assert_eq!(session_id, "11111111-2222-3333-4444-555555555555");
                assert_eq!((agent_id, agent_type), (None, None));
                assert_eq!(tool_name, "Bash");
                assert_eq!(tool_input, json!({ "command": "echo hola", "description": "Dice hola" }));
            }
            other => panic!("{other:?}"),
        }
    }
}

#[test]
fn perm_hook_carries_the_agent_and_mcp_names() {
    let app = fake(me(), Some(vec![held(SNONCE), decide(Behavior::Allow)]));
    let input = stdin_json(json!({
        "agent_id": "a1b2", "agent_type": "general-purpose",
        "tool_name": "mcp__srv__do", "tool_input": { "x": [1, 2] }, "mcp_server": "srv"
    }));
    let (_, out, _) = run(&app.pf, &input);
    assert!(out.contains("\"allow\""));
    match app.seen.recv_timeout(Duration::from_secs(2)).unwrap() {
        Request::Perm { agent_id, agent_type, tool_name, tool_input, .. } => {
            assert_eq!(agent_id.as_deref(), Some("a1b2"));
            assert_eq!(agent_type.as_deref(), Some("general-purpose"));
            assert_eq!(tool_name, "mcp__srv__do");
            assert_eq!(tool_input, json!({ "x": [1, 2] }));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn perm_hook_release_or_close_is_no_decision() {
    let app = fake(me(), Some(vec![held(SNONCE), Reply::Release]));
    assert_eq!(run(&app.pf, &stdin_json(json!({}))).1, "");
    let app = fake(me(), Some(vec![held(SNONCE)]));
    let (code, out, ms) = run(&app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms < 1500, "EOF is noticed at once: {ms} ms");
}

// ---- AC172: an impostor never makes the hook decide ------------------------------------------

#[test]
fn perm_impostor_with_the_wrong_proof_does_not_decide() {
    let app = fake(me(), Some(vec![held("ffffffffffffffff"), decide(Behavior::Allow)]));
    let (code, out, _) = run(&app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
}

#[test]
fn perm_hold_of_s13_without_proof_does_not_decide() {
    let app = fake(me(), Some(vec![Reply::Hold { ms: 5000 }, decide(Behavior::Allow)]));
    assert_eq!(run(&app.pf, &stdin_json(json!({}))).1, "");
}

#[test]
fn perm_decide_without_held_does_not_decide() {
    let app = fake(me(), Some(vec![decide(Behavior::Allow)]));
    assert_eq!(run(&app.pf, &stdin_json(json!({}))).1, "");
}

#[test]
fn perm_dead_pid_does_not_connect_and_is_fast() {
    let mut c = Command::new("cmd").args(["/C", "exit"]).spawn().unwrap();
    let dead = c.id();
    c.wait().unwrap();
    let app = fake(dead, None);
    let (code, out, ms) = run(&app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 300, "{ms} ms");
    assert!(app.nobody_connected());
}

struct Kill(Child);
impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn perm_other_live_exe_does_not_connect() {
    let other = Kill(Command::new("cmd").stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap());
    let app = fake(other.0.id(), None);
    assert_eq!(run(&app.pf, &stdin_json(json!({}))).1, "");
    assert!(app.nobody_connected());
}

/// Helper child of this very test binary: it only sleeps when asked to by the environment.
#[test]
fn zz_perm_helper_sleep() {
    if std::env::var("AO_PERM_HELPER_SLEEP").is_ok() {
        std::thread::sleep(Duration::from_secs(20));
    }
}

#[test]
fn perm_port_owned_by_another_process_does_not_decide() {
    // the pid of the port file is a live process of the same exe, but it does not own the port
    let exe = std::env::current_exe().unwrap();
    let sibling = Kill(
        Command::new(exe)
            .args(["zz_perm_helper_sleep", "--exact", "--test-threads=1"])
            .env("AO_PERM_HELPER_SLEEP", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    assert!(office_core::peer::same_exe_alive(sibling.0.id()), "the sibling is alive and runs this exe");
    let app = fake(sibling.0.id(), Some(vec![held(SNONCE), decide(Behavior::Allow)]));
    let (code, out, _) = run(&app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(app.seen.recv_timeout(Duration::from_millis(300)).is_err(), "it never even sent the request");
}

// ---- AC174 and AC175 -------------------------------------------------------------------------

#[test]
fn perm_input_too_long_is_sent_as_such() {
    let app = fake(me(), Some(vec![Reply::Release]));
    let big = "x".repeat(300 * 1024);
    let (code, out, ms) = run(&app.pf, &stdin_json(json!({ "tool_name": "Write", "tool_input": { "file_path": "C:\\a", "content": big } })));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 1000, "{ms} ms");
    match app.seen.recv_timeout(Duration::from_secs(2)).unwrap() {
        Request::Perm { too_long, tool_input, tool_name, .. } => {
            assert!(too_long);
            assert_eq!(tool_input, Value::Null);
            assert_eq!(tool_name, "Write");
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn perm_input_whose_line_would_not_fit_is_too_long_too() {
    // control characters grow six times when escaped: under 192 KiB of JSON is not enough
    let app = fake(me(), Some(vec![Reply::Release]));
    let nasty = "\u{1}".repeat(60 * 1024);
    run(&app.pf, &stdin_json(json!({ "tool_input": { "command": nasty } })));
    match app.seen.recv_timeout(Duration::from_secs(2)).unwrap() {
        Request::Perm { too_long, .. } => assert!(too_long),
        other => panic!("{other:?}"),
    }
}

#[test]
fn perm_tools_that_are_not_permissions_pass_without_connecting() {
    let app = fake(me(), None);
    for tool in ["AskUserQuestion", "ExitPlanMode"] {
        let (code, out, ms) = run(&app.pf, &stdin_json(json!({ "tool_name": tool, "tool_input": { "plan": "x" } })));
        assert_eq!((code, out.as_str()), (0, ""));
        assert!(ms <= 300, "{ms} ms");
    }
    // not a PermissionRequest, no session, no tool, subagent-free garbage
    assert_eq!(run(&app.pf, &stdin_json(json!({ "hook_event_name": "PreToolUse" }))).1, "");
    let mut no_session = stdin_json(json!({}));
    no_session.as_object_mut().unwrap().remove("session_id");
    assert_eq!(run(&app.pf, &no_session).1, "");
    assert_eq!(run(&app.pf, &stdin_json(json!({ "tool_name": "" }))).1, "");
    assert!(app.nobody_connected());
}

#[test]
fn perm_without_port_file_or_snonce_is_immediate() {
    let dir = tempfile::tempdir().unwrap();
    let (code, out, ms) = run(&dir.path().join("control.port"), &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 300, "{ms} ms");
    // a port file of S13 (no snonce) or a bad one
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let pf = dir.path().join("old.port");
    std::fs::write(&pf, serde_json::to_vec(&PortFile { v: 1, port, pid: me(), nonce: "n".into() }).unwrap()).unwrap();
    assert_eq!(run(&pf, &stdin_json(json!({}))).1, "");
    for bad in ["zzzzzzzzzzzzzzzz", "abc", ""] {
        let ext = PortFileExt { v: 1, port, pid: me(), nonce: "n".into(), snonce: bad.into() };
        std::fs::write(&pf, serde_json::to_vec(&ext).unwrap()).unwrap();
        assert!(read_port_file_ext(&pf).is_none(), "{bad:?}");
        assert_eq!(run(&pf, &stdin_json(json!({}))).1, "");
    }
    assert!(listener.accept().is_err(), "nobody connected");
}

// ---- the new lines round trip, and the S13 reader still reads the new port file ---------------

#[test]
fn perm_protocol_lines_round_trip() {
    let reqs = [
        Request::Perm {
            v: 1,
            nonce: "n".into(),
            session_id: "s".into(),
            agent_id: Some("a".into()),
            agent_type: Some("t".into()),
            tool_name: "Bash".into(),
            tool_input: json!({ "command": "ls" }),
            too_long: false,
        },
        Request::Perm {
            v: 1,
            nonce: "n".into(),
            session_id: "s".into(),
            agent_id: None,
            agent_type: None,
            tool_name: "Write".into(),
            tool_input: Value::Null,
            too_long: true,
        },
    ];
    for r in reqs {
        let mut buf = Vec::new();
        write_line(&mut buf, &r).unwrap();
        let text = String::from_utf8(buf).unwrap();
        assert!(text.contains("\"kind\":\"perm\"") && text.contains("\"toolName\"") && text.contains("\"sessionId\""));
        assert_eq!(serde_json::from_str::<Request>(text.trim()).unwrap(), r);
    }
    // a perm without the optional fields still parses
    let r: Request = serde_json::from_str(r#"{"kind":"perm","v":1,"nonce":"n","sessionId":"s","toolName":"Bash","toolInput":{}}"#).unwrap();
    assert!(matches!(r, Request::Perm { too_long: false, agent_id: None, .. }));
    for rep in [held("p"), decide(Behavior::Allow), decide(Behavior::Deny)] {
        let s = serde_json::to_string(&rep).unwrap();
        assert_eq!(serde_json::from_str::<Reply>(&s).unwrap(), rep);
    }
    assert!(serde_json::to_string(&decide(Behavior::Deny)).unwrap().contains("\"behavior\":\"deny\""));
    assert!(serde_json::to_string(&held("p")).unwrap().contains("\"t\":\"held\""));
}

#[test]
fn perm_port_file_ext_is_read_by_the_s13_reader() {
    let dir = tempfile::tempdir().unwrap();
    let pf = dir.path().join("control.port");
    let ext = PortFileExt { v: 1, port: 4321, pid: 7, nonce: "abcd".into(), snonce: SNONCE.into() };
    std::fs::write(&pf, serde_json::to_vec(&ext).unwrap()).unwrap();
    assert_eq!(read_port_file(&pf), Some(PortFile { v: 1, port: 4321, pid: 7, nonce: "abcd".into() }));
    assert_eq!(read_port_file_ext(&pf), Some(ext));
}
