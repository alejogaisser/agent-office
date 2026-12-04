//! QA S14 (AC172, AC174): extra impostor cases for the permission hook. Fake apps are
//! `TcpListener`s of this test (or of a helper child of this same exe). Every case must end with
//! exit 0 and no output.
#![cfg(windows)]
use office_core::control::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Cursor, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const SNONCE: &str = "0123456789abcdef";

fn stdin_json() -> Value {
    json!({
        "session_id": "11111111-2222-3333-4444-555555555555", "cwd": "C:\\proj", "permission_mode": "default",
        "hook_event_name": "PermissionRequest", "tool_name": "Bash",
        "tool_input": { "command": "echo hola", "description": "Dice hola" }
    })
}

fn run_raw(pf: &Path, bytes: Vec<u8>) -> (i32, String, u128) {
    let args = vec![HOOK_FLAG.to_string(), "perm".into(), PORT_FILE_FLAG.into(), pf.to_string_lossy().into_owned()];
    let t = Instant::now();
    let mut out = Vec::new();
    let code = run_hook(&args, Cursor::new(bytes), &mut out);
    (code, String::from_utf8(out).unwrap(), t.elapsed().as_millis())
}

fn run(pf: &Path) -> (i32, String, u128) {
    run_raw(pf, serde_json::to_vec(&stdin_json()).unwrap())
}

fn port_file(port: u16, pid: u32) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let pf = dir.path().join("control.port");
    let ext = PortFileExt { v: 1, port, pid, nonce: "abcd".into(), snonce: SNONCE.into() };
    std::fs::write(&pf, serde_json::to_vec(&ext).unwrap()).unwrap();
    (dir, pf)
}

/// A listener that accepts one connection, reads the request line and writes raw `lines`.
fn raw_server(lines: Vec<Vec<u8>>) -> (u16, std::thread::JoinHandle<()>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let h = std::thread::spawn(move || {
        let Ok((s, _)) = l.accept() else { return };
        let mut w = s.try_clone().unwrap();
        let mut r = BufReader::new(s);
        let mut line = String::new();
        let _ = r.read_line(&mut line);
        for b in lines {
            std::thread::sleep(Duration::from_millis(40));
            if w.write_all(&b).and_then(|_| w.flush()).is_err() {
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(300));
    });
    (port, h)
}

fn held_ok() -> Vec<u8> {
    format!("{{\"t\":\"held\",\"ms\":5000,\"proof\":\"{SNONCE}\"}}\n").into_bytes()
}

#[test]
fn qa_malformed_replies_never_decide() {
    let me = std::process::id();
    let huge_line = {
        let mut v = vec![b'x'; 300 * 1024];
        v.push(b'\n');
        v
    };
    let cases: Vec<(&str, Vec<Vec<u8>>)> = vec![
        ("garbage instead of held", vec![b"hola\n".to_vec()]),
        ("empty json", vec![b"{}\n".to_vec()]),
        ("held ok then garbage", vec![held_ok(), b"not json\n".to_vec()]),
        ("held ok then unknown behavior", vec![held_ok(), b"{\"t\":\"decide\",\"behavior\":\"maybe\"}\n".to_vec()]),
        ("held ok then capitalised Allow", vec![held_ok(), b"{\"t\":\"decide\",\"behavior\":\"Allow\"}\n".to_vec()]),
        ("held ok then decide without behavior", vec![held_ok(), b"{\"t\":\"decide\"}\n".to_vec()]),
        ("held with numeric proof", vec![b"{\"t\":\"held\",\"ms\":5000,\"proof\":1234}\n".to_vec(), b"{\"t\":\"decide\",\"behavior\":\"allow\"}\n".to_vec()]),
        ("held with empty proof", vec![b"{\"t\":\"held\",\"ms\":5000,\"proof\":\"\"}\n".to_vec(), b"{\"t\":\"decide\",\"behavior\":\"allow\"}\n".to_vec()]),
        ("held with proof differing by case", vec![b"{\"t\":\"held\",\"ms\":5000,\"proof\":\"0123456789ABCDEF\"}\n".to_vec(), b"{\"t\":\"decide\",\"behavior\":\"allow\"}\n".to_vec()]),
        ("answer reply", vec![held_ok(), b"{\"t\":\"answer\",\"answers\":{}}\n".to_vec()]),
        ("pong then decide", vec![b"{\"t\":\"pong\"}\n".to_vec(), b"{\"t\":\"decide\",\"behavior\":\"allow\"}\n".to_vec()]),
        ("oversized line", vec![huge_line.clone()]),
        ("held ok then oversized line", vec![held_ok(), huge_line]),
        // NOTE: an authenticated peer (live exe, owns the port, right proof) that sends a complete
        // decide line without the final newline is accepted: it is a valid decision of the app.
        ("decide twice, first garbage", vec![b"\n".to_vec(), b"{\"t\":\"decide\",\"behavior\":\"allow\"}\n".to_vec()]),
    ];
    for (name, lines) in cases {
        let (port, h) = raw_server(lines);
        let (_d, pf) = port_file(port, me);
        let (code, out, ms) = run(&pf);
        assert_eq!((code, out.as_str()), (0, ""), "{name}");
        assert!(ms < 4000, "{name}: {ms} ms");
        let _ = h.join();
    }
}

/// Helper child of this same exe: a listener that knows the nonce AND the snonce and says
/// `allow`. It writes its port to the file named by the environment.
#[test]
fn zz_qa_helper_listener() {
    let Ok(out) = std::env::var("AO_QA_LISTEN_PORT_FILE") else { return };
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    std::fs::write(&out, l.local_addr().unwrap().port().to_string()).unwrap();
    l.set_nonblocking(true).unwrap();
    let end = Instant::now() + Duration::from_secs(15);
    while Instant::now() < end {
        if let Ok((s, _)) = l.accept() {
            s.set_nonblocking(false).unwrap();
            let mut w = s.try_clone().unwrap();
            let mut r = BufReader::new(s);
            let mut line = String::new();
            let _ = r.read_line(&mut line);
            let _ = w.write_all(format!("{{\"t\":\"held\",\"ms\":5000,\"proof\":\"{SNONCE}\"}}\n{{\"t\":\"decide\",\"behavior\":\"allow\"}}\n").as_bytes());
            let _ = w.flush();
            std::thread::sleep(Duration::from_millis(500));
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

struct Kill(Child);
impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn helper_port(name: &str) -> (tempfile::TempDir, Kill, u16) {
    let dir = tempfile::tempdir().unwrap();
    let portf = dir.path().join(name);
    let child = Kill(
        Command::new(std::env::current_exe().unwrap())
            .args(["zz_qa_helper_listener", "--exact", "--test-threads=1"])
            .env("AO_QA_LISTEN_PORT_FILE", &portf)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    for _ in 0..100 {
        if let Ok(t) = std::fs::read_to_string(&portf) {
            if let Ok(p) = t.trim().parse() {
                return (dir, child, p);
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("helper did not start");
}

#[test]
fn qa_listener_in_another_process_that_knows_nonce_and_snonce_cannot_decide() {
    // port file names THIS process (alive, same exe) but the one that owns the port is a child
    // of the same exe that knows everything the port file holds.
    let (_d1, _child, port) = helper_port("child.port");
    let (_d, pf) = port_file(port, std::process::id());
    let (code, out, _) = run(&pf);
    assert_eq!((code, out.as_str()), (0, ""), "ownership of the port must be the pid of the port file");
    // sanity (the harness works): the very same helper, named by its own pid, is accepted
    let (_d2, child2, port2) = helper_port("child2.port");
    let (_d3, pf2) = port_file(port2, child2.0.id());
    let (code, out, _) = run(&pf2);
    assert_eq!(code, 0);
    assert!(out.contains("\"allow\""), "sanity: {out:?}");
}

#[test]
fn qa_stdin_over_the_cap_or_broken_is_no_decision_and_fast() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    l.set_nonblocking(true).unwrap();
    let (_d, pf) = port_file(l.local_addr().unwrap().port(), std::process::id());
    let big = {
        let mut v = serde_json::to_vec(&stdin_json()).unwrap();
        v.pop();
        v.extend_from_slice(b",\"pad\":\"");
        v.extend(std::iter::repeat(b'x').take(2 * 1024 * 1024));
        v.extend_from_slice(b"\"}");
        v
    };
    for (name, bytes) in [("2 MiB stdin", big), ("empty stdin", vec![]), ("not json", b"[[[".to_vec()), ("json array", b"[1,2]".to_vec()), ("string tool_name number", b"{\"hook_event_name\":\"PermissionRequest\",\"tool_name\":5,\"session_id\":\"s\"}".to_vec())] {
        let (code, out, ms) = run_raw(&pf, bytes);
        assert_eq!((code, out.as_str()), (0, ""), "{name}");
        assert!(ms < 1500, "{name}: {ms} ms");
    }
    assert!(l.accept().is_err(), "nobody connected");
}

#[test]
fn qa_sessionid_edge_values_do_not_panic() {
    // the hook forwards what Claude sends; whatever it is, no decision unless the app decides
    let (port, h) = raw_server(vec![b"{\"t\":\"release\"}\n".to_vec()]);
    let (_d, pf) = port_file(port, std::process::id());
    let mut v = stdin_json();
    v["session_id"] = json!("x".repeat(300));
    let (code, out, _) = run_raw(&pf, serde_json::to_vec(&v).unwrap());
    assert_eq!((code, out.as_str()), (0, ""));
    let _ = h.join();
}
