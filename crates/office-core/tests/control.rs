//! S13 (AC156, AC157, AC162): the control protocol, the answer and the hook, against a fake
//! app that is a `TcpListener` of the test (loopback, ephemeral port).
use office_core::control::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Cursor, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn q(question: &str, multi: bool, labels: &[&str]) -> AskQuestion {
    AskQuestion {
        question: question.into(),
        header: Some("H".into()),
        multi_select: multi,
        options: labels.iter().map(|l| AskOption { label: (*l).into(), description: Some(format!("d {l}")) }).collect(),
    }
}

/// The stdin Claude Code sends to a `PreToolUse` hook for `AskUserQuestion` (shape from Paso 0B).
fn stdin_json(extra: Value) -> Value {
    let mut v = json!({
        "session_id": "11111111-2222-3333-4444-555555555555",
        "transcript_path": "C:\\x\\t.jsonl",
        "cwd": "C:\\proj",
        "permission_mode": "default",
        "hook_event_name": "PreToolUse",
        "tool_name": "AskUserQuestion",
        "tool_use_id": "toolu_01ABC",
        "tool_input": {
            "questions": [
                { "question": "¿Qué color?", "header": "Color", "multiSelect": false,
                  "options": [ { "label": "Rojo", "description": "r" }, { "label": "Verde", "description": "v" }, { "label": "Azul", "description": "a" } ] },
                { "question": "¿Qué frutas?", "header": "Frutas", "multiSelect": true,
                  "options": [ { "label": "Manzana", "description": "m" }, { "label": "Pera", "description": "p" }, { "label": "Uva", "description": "u" } ] }
            ],
            "metadata": { "source": "test" }
        }
    });
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        for (k, val) in e {
            o.insert(k.clone(), val.clone());
        }
    }
    v
}

fn stdin_of(v: &Value) -> Cursor<Vec<u8>> {
    Cursor::new(serde_json::to_vec(v).unwrap())
}

fn args(kind: &str, pf: &std::path::Path) -> Vec<String> {
    vec![HOOK_FLAG.into(), kind.into(), PORT_FILE_FLAG.into(), pf.to_string_lossy().into_owned()]
}

fn hook(kind: &str, pf: &std::path::Path, input: &Value) -> (i32, String, u128) {
    let t = Instant::now();
    let mut out = Vec::new();
    let code = run_hook(&args(kind, pf), stdin_of(input), &mut out);
    (code, String::from_utf8(out).unwrap(), t.elapsed().as_millis())
}

#[derive(Clone, Copy)]
enum Mode {
    /// hold, then this reply
    Reply,
    /// accept, read the request, never answer
    Silent,
    /// hold, then close the socket
    HoldThenClose,
}

struct Fake {
    pf: PathBuf,
    _dir: tempfile::TempDir,
    seen: std::sync::mpsc::Receiver<Request>,
    handle: std::thread::JoinHandle<()>,
}

fn fake_app(mode: Mode, reply: Option<Reply>) -> Fake {
    fake_app_of(std::process::id(), mode, reply)
}

/// `pid`: the process that the port file names.
fn fake_app_of(pid: u32, mode: Mode, reply: Option<Reply>) -> Fake {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let pf = dir.path().join("control.port");
    std::fs::write(&pf, serde_json::to_vec(&PortFile { v: 1, port, pid, nonce: "abcd".into() }).unwrap()).unwrap();
    let (tx, seen) = std::sync::mpsc::channel();
    let handle = std::thread::spawn(move || {
        listener.set_nonblocking(false).unwrap();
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
        match mode {
            Mode::Silent => std::thread::sleep(Duration::from_millis(3000)),
            Mode::HoldThenClose => {
                write_line(&mut w, &Reply::Hold { ms: 5000 }).unwrap();
                std::thread::sleep(Duration::from_millis(200));
            }
            Mode::Reply => {
                write_line(&mut w, &Reply::Hold { ms: 5000 }).unwrap();
                std::thread::sleep(Duration::from_millis(100));
                if let Some(rep) = reply {
                    write_line(&mut w, &rep).unwrap();
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    });
    Fake { pf, _dir: dir, seen, handle }
}

fn answers(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs.iter().map(|(a, b)| ((*a).to_string(), (*b).to_string())).collect()
}

// ---- AC157: the answer is exact -----------------------------------------------------------

#[test]
fn control_hook_output_keeps_every_field_and_replaces_answers() {
    let mut input = stdin_json(json!({}))["tool_input"].clone();
    input["answers"] = json!({ "viejo": "x" });
    let out = hook_output(&input, &answers(&[("¿Qué color?", "Verde"), ("¿Qué frutas?", "Pera, Uva")]));
    let h = &out["hookSpecificOutput"];
    assert_eq!(h["hookEventName"], "PreToolUse");
    assert_eq!(h["permissionDecision"], "allow");
    let mut expected = input.clone();
    expected["answers"] = json!({ "¿Qué color?": "Verde", "¿Qué frutas?": "Pera, Uva" });
    assert_eq!(h["updatedInput"], expected);
    assert_eq!(h["updatedInput"]["metadata"], json!({ "source": "test" }));
}

#[test]
fn control_answers_for_joins_multi_in_option_order() {
    let qs = vec![q("A", false, &["x", "y", "z"]), q("B", true, &["p", "q", "r"])];
    let a = answers_for(&qs, &[vec![1], vec![2, 0]]).unwrap();
    assert_eq!(a, answers(&[("A", "y"), ("B", "p, r")]));
}

#[test]
fn control_answers_for_rejects_bad_picks() {
    let qs = vec![q("A", false, &["x", "y"]), q("B", true, &["p", "q"])];
    assert_eq!(answers_for(&qs, &[vec![0]]), Err(PickError::Count));
    assert_eq!(answers_for(&qs, &[vec![2], vec![0]]), Err(PickError::OutOfRange));
    assert_eq!(answers_for(&qs, &[vec![0], vec![5]]), Err(PickError::OutOfRange));
    assert_eq!(answers_for(&qs, &[vec![], vec![0]]), Err(PickError::SingleNeedsOne));
    assert_eq!(answers_for(&qs, &[vec![0, 1], vec![0]]), Err(PickError::SingleNeedsOne));
    assert_eq!(answers_for(&qs, &[vec![0], vec![]]), Err(PickError::MultiNeedsOne));
    assert_eq!(answers_for(&qs, &[vec![0], vec![1, 1]]), Err(PickError::Duplicate));
}

#[test]
fn control_check_answerable_finds_formats_it_cannot_answer() {
    let ok = vec![q("A", false, &["x"]), q("B", true, &["p"])];
    assert_eq!(check_answerable(&ok), Ok(()));
    assert_eq!(check_answerable(&[]), Err(FormatError::NoQuestions));
    assert_eq!(check_answerable(&[q("A", false, &["x"]), q("A", false, &["y"])]), Err(FormatError::DuplicateQuestion));
    assert_eq!(check_answerable(&[q("A", false, &[])]), Err(FormatError::NoOptions));
    assert_eq!(check_answerable(&[q("A", true, &["uno, dos", "x"])]), Err(FormatError::CommaLabel));
    // a comma is fine in a single-choice label
    assert_eq!(check_answerable(&[q("A", false, &["uno, dos"])]), Ok(()));
    assert_eq!(check_answerable(&[q("  ", false, &["x"])]), Err(FormatError::EmptyQuestion));
    assert_eq!(check_answerable(&[q("A", false, &[""])]), Err(FormatError::EmptyLabel));
}

#[test]
fn control_questions_from_the_real_stdin_shape() {
    let v = stdin_json(json!({}));
    let qs = questions_from_input(&v["tool_input"]).unwrap();
    assert_eq!(qs.len(), 2);
    assert_eq!(qs[0].question, "¿Qué color?");
    assert!(!qs[0].multi_select && qs[1].multi_select);
    assert_eq!(qs[1].options[1].label, "Pera");
    assert_eq!(qs[1].options[1].description.as_deref(), Some("p"));
    assert_eq!(questions_from_input(&json!({})), None);
    assert_eq!(questions_from_input(&json!({ "questions": [] })), None);
    assert_eq!(questions_from_input(&json!({ "questions": "x" })), None);
}

#[test]
fn control_timeout_clamped() {
    use office_core::Config;
    let t = |v: Value| {
        let mut c = Config::default();
        c.control_timeout_seconds = v;
        c.control_timeout_s()
    };
    assert_eq!(t(json!(5)), (15, true));
    assert_eq!(t(json!(900)), (600, true));
    assert_eq!(t(json!("abc")), (120, true));
    assert_eq!(t(json!(120)), (120, false));
    assert_eq!(t(json!(15)), (15, false));
    assert_eq!(t(json!(600)), (600, false));
    assert_eq!(Config::default().control_timeout_s(), (120, false));
    // without the key
    let c: Config = serde_json::from_str("{}").unwrap();
    assert_eq!(c.control_timeout_s(), (120, false));
    let c: Config = serde_json::from_str(r#"{"controlTimeoutSeconds": 30}"#).unwrap();
    assert_eq!(c.control_timeout_s(), (30, false));
}

#[test]
fn control_read_line_bounded() {
    let mut r = Cursor::new(b"hola\r\nchau\nresto".to_vec());
    assert_eq!(read_line_bounded(&mut r, 100).unwrap().as_deref(), Some("hola"));
    assert_eq!(read_line_bounded(&mut r, 100).unwrap().as_deref(), Some("chau"));
    assert_eq!(read_line_bounded(&mut r, 100).unwrap().as_deref(), Some("resto"));
    assert_eq!(read_line_bounded(&mut r, 100).unwrap(), None);
    let mut long = Cursor::new(vec![b'a'; 50]);
    assert!(read_line_bounded(&mut long, 10).is_err());
    let mut exact = Cursor::new(b"abcde\n".to_vec());
    assert_eq!(read_line_bounded(&mut exact, 5).unwrap().as_deref(), Some("abcde"));
}

// ---- the hook against the fake app ------------------------------------------------------

#[test]
fn control_hook_prints_the_answer_and_sends_the_request() {
    let input = stdin_json(json!({}));
    let ans = answers(&[("¿Qué color?", "Verde"), ("¿Qué frutas?", "Pera, Uva")]);
    let app = fake_app(Mode::Reply, Some(Reply::Answer { answers: ans.clone() }));
    let (code, out, _) = hook("ask", &app.pf, &input);
    assert_eq!(code, 0);
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    let mut expected = input["tool_input"].clone();
    expected["answers"] = json!(ans);
    assert_eq!(v["hookSpecificOutput"]["updatedInput"], expected);
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "allow");
    assert_eq!(out.matches('\n').count(), 1, "one line");
    match app.seen.recv_timeout(Duration::from_secs(2)).unwrap() {
        Request::Ask { v, nonce, session_id, tool_use_id, questions } => {
            assert_eq!((v, nonce.as_str()), (1, "abcd"));
            assert_eq!(session_id, "11111111-2222-3333-4444-555555555555");
            assert_eq!(tool_use_id, "toolu_01ABC");
            assert_eq!(questions.len(), 2);
        }
        other => panic!("{other:?}"),
    }
    app.handle.join().unwrap();
}

struct Kill(Child);
impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn right_answers() -> Option<Reply> {
    Some(Reply::Answer { answers: answers(&[("¿Qué color?", "Verde"), ("¿Qué frutas?", "Pera, Uva")]) })
}

/// The port file names a live program that is not Agent Office: the hook does not connect.
#[cfg(windows)]
#[test]
fn control_hook_other_live_exe_does_not_decide() {
    let other = Kill(Command::new("cmd").stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap());
    let app = fake_app_of(other.0.id(), Mode::Reply, right_answers());
    let (code, out, _) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(app.seen.try_recv().is_err(), "it never sent the question");
}

/// Helper child of this very test binary: it only waits when asked to by the environment.
#[test]
fn zz_control_helper_wait() {
    if std::env::var("AO_CONTROL_HELPER_WAIT").is_ok() {
        std::thread::sleep(Duration::from_secs(20));
    }
}

/// The pid is alive and runs this exe, but another process owns the port.
#[cfg(windows)]
#[test]
fn control_hook_port_of_another_process_does_not_decide() {
    let sibling = Kill(
        Command::new(std::env::current_exe().unwrap())
            .args(["zz_control_helper_wait", "--exact", "--test-threads=1"])
            .env("AO_CONTROL_HELPER_WAIT", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    assert!(office_core::peer::same_exe_alive(sibling.0.id()));
    let app = fake_app_of(sibling.0.id(), Mode::Reply, right_answers());
    let (code, out, _) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    // the connection is closed without a line: the fake app ends and nothing was sent
    app.handle.join().unwrap();
    assert!(app.seen.try_recv().is_err(), "it never sent the question");
}

#[test]
fn control_hook_release_exits_without_a_decision() {
    let app = fake_app(Mode::Reply, Some(Reply::Release));
    let (code, out, _) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
}

#[test]
fn control_hook_app_closing_the_socket_releases() {
    let app = fake_app(Mode::HoldThenClose, None);
    let (code, out, ms) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms < 1500, "EOF is noticed at once, not after the hold: {ms} ms");
}

#[test]
fn control_hook_answer_with_unknown_label_is_not_printed() {
    let bad = answers(&[("¿Qué color?", "Naranja"), ("¿Qué frutas?", "Pera")]);
    let app = fake_app(Mode::Reply, Some(Reply::Answer { answers: bad }));
    let (code, out, _) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    // one answer missing
    let short = answers(&[("¿Qué color?", "Rojo")]);
    let app = fake_app(Mode::Reply, Some(Reply::Answer { answers: short }));
    assert_eq!(hook("ask", &app.pf, &stdin_json(json!({}))).1, "");
}

#[test]
fn control_hook_without_port_file_is_immediate() {
    let dir = tempfile::tempdir().unwrap();
    let (code, out, ms) = hook("ask", &dir.path().join("control.port"), &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 300, "{ms} ms");
}

#[test]
fn control_hook_closed_port_is_fast() {
    let dir = tempfile::tempdir().unwrap();
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let pf = dir.path().join("control.port");
    std::fs::write(&pf, serde_json::to_vec(&PortFile { v: 1, port, pid: std::process::id(), nonce: "n".into() }).unwrap()).unwrap();
    let (code, out, ms) = hook("ask", &pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 800, "{ms} ms");
}

#[test]
fn control_hook_silent_server_is_released_by_the_ack_wait() {
    let app = fake_app(Mode::Silent, None);
    let (code, out, ms) = hook("ask", &app.pf, &stdin_json(json!({})));
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms >= 900 && ms <= 1800, "{ms} ms");
}

#[test]
fn control_hook_garbage_port_file_or_stdin_is_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let pf = dir.path().join("control.port");
    std::fs::write(&pf, b"no es json").unwrap();
    assert_eq!(hook("ask", &pf, &stdin_json(json!({}))).1, "");
    let mut out = Vec::new();
    let code = run_hook(&args("ask", &pf), Cursor::new(b"no es json".to_vec()), &mut out);
    assert_eq!((code, out.len()), (0, 0));
    let mut out = Vec::new();
    assert_eq!(run_hook(&[], Cursor::new(Vec::new()), &mut out), 0);
    assert!(out.is_empty());
}

#[test]
fn control_hook_subagent_and_other_tools_do_not_connect() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let pf = dir.path().join("control.port");
    let port = listener.local_addr().unwrap().port();
    std::fs::write(&pf, serde_json::to_vec(&PortFile { v: 1, port, pid: std::process::id(), nonce: "n".into() }).unwrap()).unwrap();
    assert_eq!(hook("ask", &pf, &stdin_json(json!({ "agent_id": "a1", "agent_type": "x" }))).1, "");
    assert_eq!(hook("ask", &pf, &stdin_json(json!({ "tool_name": "Bash" }))).1, "");
    // AC162: the permission hook only lets it pass, without connecting
    let perm = json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": { "command": "ls" } });
    let (code, out, ms) = hook("perm", &pf, &perm);
    assert_eq!((code, out.as_str()), (0, ""));
    assert!(ms <= 300, "{ms} ms");
    assert!(listener.accept().is_err(), "nobody connected");
}

#[test]
fn control_protocol_lines_round_trip() {
    let r = Request::Ask { v: 1, nonce: "n".into(), session_id: "s".into(), tool_use_id: "t".into(), questions: vec![q("A", false, &["x"])] };
    let mut buf = Vec::new();
    write_line(&mut buf, &r).unwrap();
    let text = String::from_utf8(buf).unwrap();
    assert!(text.ends_with('\n') && text.contains("\"kind\":\"ask\"") && text.contains("\"toolUseId\":\"t\""));
    assert_eq!(serde_json::from_str::<Request>(text.trim()).unwrap(), r);
    for rep in [Reply::Hold { ms: 5 }, Reply::Release, Reply::Pong, Reply::Answer { answers: answers(&[("a", "b")]) }] {
        let s = serde_json::to_string(&rep).unwrap();
        assert_eq!(serde_json::from_str::<Reply>(&s).unwrap(), rep);
    }
    assert!(serde_json::to_string(&Reply::Release).unwrap().contains("\"t\":\"release\""));
    let mut w = Vec::new();
    w.write_all(b"").unwrap();
    assert_eq!(new_nonce().len(), 16);
    assert_ne!(new_nonce(), new_nonce());
}
