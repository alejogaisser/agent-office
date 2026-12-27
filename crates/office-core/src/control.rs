//! S13 «control»: the local channel protocol and the hook side of it (ADR 0015).
//!
//! The hook is the app itself in CLI mode (`agent-office.exe --ao-control-hook ask
//! --port-file <path>`). It reads the stdin Claude Code sends to a `PreToolUse` hook, asks the
//! running app over a loopback TCP line protocol and prints the decision. Everything that goes
//! wrong ends in «exit 0 with no output», which means «no decision»: Claude then shows its own
//! dialog. The hook never exits with 2 and never blocks without the app.
//!
//! No LLM tokens, no network beyond 127.0.0.1, no `unsafe`. `nonce` is only a filter against
//! other local users; it is not a credential of any service.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

pub const HOOK_FLAG: &str = "--ao-control-hook";
pub const CLEANUP_FLAG: &str = "--ao-control-cleanup";
pub const PORT_FILE_FLAG: &str = "--port-file";
pub const PROTOCOL_V: u32 = 1;
/// One protocol line never grows past this.
pub const MAX_LINE: usize = 256 * 1024;
/// Connecting to a closed loopback port can take 1 s or more on Windows.
pub const CONNECT_MS: u64 = 300;
/// Max wait for the `hold` acknowledgement.
pub const HOLD_ACK_MS: u64 = 1000;
/// Extra wait on top of the hold's `ms` before the hook gives up on its own.
pub const HOLD_SLACK_MS: u64 = 1500;
/// Max wait for the stdin Claude Code writes.
pub const STDIN_MS: u64 = 5000;
/// Stdin cap (a whole `tool_input` fits comfortably).
const MAX_STDIN: u64 = 1024 * 1024;
/// A hold the core does not show as a pending question after this long is released.
pub const HOLD_UNSEEN_MS: u64 = 5000;
pub const ASK_TOOL: &str = "AskUserQuestion";
/// S14: tools whose `PermissionRequest` the hook lets pass (they are not permissions to decide:
/// the question goes through the S13 hook and a plan is approved in Claude).
pub const PERM_SKIP: [&str; 2] = ["AskUserQuestion", "ExitPlanMode"];
/// S14: a `tool_input` whose JSON is longer than this is not shown in full, so it is not decided here.
pub const MAX_PERM_INPUT: usize = 192 * 1024;
/// S14: what the model reads when the user rejects from Agent Office.
pub const DENY_MESSAGE: &str = "El usuario lo rechazó desde Agent Office.";

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AskOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AskQuestion {
    pub question: String,
    pub header: Option<String>,
    pub multi_select: bool,
    pub options: Vec<AskOption>,
}

/// `%LOCALAPPDATA%\agent-office\control.port`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortFile {
    pub v: u32,
    pub port: u16,
    pub pid: u32,
    pub nonce: String,
}

/// S14: the port file the host writes. `PortFile` (S13) keeps reading it: it ignores `snonce`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortFileExt {
    pub v: u32,
    pub port: u16,
    pub pid: u32,
    pub nonce: String,
    /// A second random value that only lives in the port file; the host returns it as the
    /// `proof` of `held`, which an impostor listening on the port cannot know.
    pub snonce: String,
}

/// The decision of the user for a permission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Behavior {
    Allow,
    Deny,
}

/// Hook -> app, one JSON line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Request {
    #[serde(rename_all = "camelCase")]
    Ask { v: u32, nonce: String, session_id: String, tool_use_id: String, questions: Vec<AskQuestion> },
    Ping { v: u32, nonce: String },
    /// S14: a permission to hold. `tool_input` is `null` when `too_long`.
    #[serde(rename_all = "camelCase")]
    Perm {
        v: u32,
        nonce: String,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_type: Option<String>,
        tool_name: String,
        #[serde(default)]
        tool_input: Value,
        #[serde(default)]
        too_long: bool,
    },
}

/// App -> hook, one JSON line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Reply {
    Hold { ms: u64 },
    Answer { answers: BTreeMap<String, String> },
    Release,
    Pong,
    /// S14: the permission is held; `proof` is the `snonce` of the port file.
    Held { ms: u64, proof: String },
    /// S14: the user decided.
    Decide { behavior: Behavior },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormatError {
    NoQuestions,
    EmptyQuestion,
    DuplicateQuestion,
    NoOptions,
    EmptyLabel,
    /// A label with a comma in a `multiSelect` question: the joined answer would be ambiguous.
    CommaLabel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickError {
    Count,
    OutOfRange,
    Duplicate,
    /// A single-choice question needs exactly one option.
    SingleNeedsOne,
    /// A `multiSelect` question needs at least one option.
    MultiNeedsOne,
}

/// The questions of an `AskUserQuestion` input. None when there is no usable list.
pub fn questions_from_input(input: &Value) -> Option<Vec<AskQuestion>> {
    let qs: Vec<AskQuestion> = serde_json::from_value(input.get("questions")?.clone()).ok()?;
    if qs.is_empty() {
        None
    } else {
        Some(qs)
    }
}

/// Whether the app can answer these questions by option (otherwise: read-only, `format`).
pub fn check_answerable(qs: &[AskQuestion]) -> Result<(), FormatError> {
    if qs.is_empty() {
        return Err(FormatError::NoQuestions);
    }
    for (i, q) in qs.iter().enumerate() {
        if q.question.trim().is_empty() {
            return Err(FormatError::EmptyQuestion);
        }
        if qs[..i].iter().any(|p| p.question == q.question) {
            return Err(FormatError::DuplicateQuestion);
        }
        if q.options.is_empty() {
            return Err(FormatError::NoOptions);
        }
        for o in &q.options {
            if o.label.trim().is_empty() {
                return Err(FormatError::EmptyLabel);
            }
            if q.multi_select && o.label.contains(',') {
                return Err(FormatError::CommaLabel);
            }
        }
    }
    Ok(())
}

/// Turns option indexes into the `answers` map (question text -> label). A `multiSelect`
/// answer joins its labels with ", " in the order of the options.
pub fn answers_for(qs: &[AskQuestion], picks: &[Vec<usize>]) -> Result<BTreeMap<String, String>, PickError> {
    if qs.len() != picks.len() {
        return Err(PickError::Count);
    }
    let mut out = BTreeMap::new();
    for (q, p) in qs.iter().zip(picks) {
        if p.iter().any(|&i| i >= q.options.len()) {
            return Err(PickError::OutOfRange);
        }
        let mut idx = p.clone();
        idx.sort_unstable();
        if idx.windows(2).any(|w| w[0] == w[1]) {
            return Err(PickError::Duplicate);
        }
        if q.multi_select {
            if idx.is_empty() {
                return Err(PickError::MultiNeedsOne);
            }
        } else if idx.len() != 1 {
            return Err(PickError::SingleNeedsOne);
        }
        let labels: Vec<&str> = idx.iter().map(|&i| q.options[i].label.as_str()).collect();
        out.insert(q.question.clone(), labels.join(", "));
    }
    Ok(out)
}

/// The hook checks again what the app sent: one answer per question, only labels that exist.
pub fn answers_valid(qs: &[AskQuestion], answers: &BTreeMap<String, String>) -> bool {
    if check_answerable(qs).is_err() || answers.len() != qs.len() {
        return false;
    }
    qs.iter().all(|q| match answers.get(&q.question) {
        None => false,
        Some(a) if q.multi_select => {
            let parts: Vec<&str> = a.split(", ").collect();
            !parts.is_empty() && parts.iter().all(|p| q.options.iter().any(|o| o.label == *p))
        }
        Some(a) => q.options.iter().any(|o| o.label == *a),
    })
}

/// What the hook prints: the whole `tool_input` plus `answers`, as an `allow` decision.
pub fn hook_output(tool_input: &Value, answers: &BTreeMap<String, String>) -> Value {
    let mut input = tool_input.clone();
    if let Some(o) = input.as_object_mut() {
        o.insert("answers".into(), json!(answers));
    }
    json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            "updatedInput": input
        }
    })
}

/// A random 64-bit value as 16 hex digits (`RandomState`, no crates).
pub fn new_nonce() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    format!("{:016x}", RandomState::new().build_hasher().finish())
}

/// Reads one line (without the line break) of at most `max` bytes. `Ok(None)` at EOF with
/// nothing read; an error when the line is longer than `max` or not UTF-8.
pub fn read_line_bounded<R: BufRead>(r: &mut R, max: usize) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    let n = r.by_ref().take(max as u64 + 1).read_until(b'\n', &mut buf)?;
    if n == 0 {
        return Ok(None);
    }
    if buf.last() == Some(&b'\n') {
        buf.pop();
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
    } else if buf.len() > max {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "line too long"));
    }
    String::from_utf8(buf)
        .map(Some)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "not utf-8"))
}

/// Writes one JSON line.
pub fn write_line<W: Write, T: Serialize>(w: &mut W, v: &T) -> std::io::Result<()> {
    let mut s = serde_json::to_string(v).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    s.push('\n');
    w.write_all(s.as_bytes())?;
    w.flush()
}

/// S14: the port file with the `snonce` (16 hex digits). None when it is missing or has none.
pub fn read_port_file_ext(path: &Path) -> Option<PortFileExt> {
    let p: PortFileExt = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let ok = p.v == PROTOCOL_V && p.port != 0 && p.snonce.len() == 16 && p.snonce.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then_some(p)
}

/// What the permission hook prints: one `PermissionRequest` decision. `allow` goes without
/// `updatedInput`: Claude runs its own input, which is the one the panel showed.
pub fn perm_output(b: Behavior) -> Value {
    let decision = match b {
        Behavior::Allow => json!({ "behavior": "allow" }),
        Behavior::Deny => json!({ "behavior": "deny", "message": DENY_MESSAGE }),
    };
    json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } })
}

pub fn read_port_file(path: &Path) -> Option<PortFile> {
    let p: PortFile = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    (p.v == PROTOCOL_V && p.port != 0).then_some(p)
}

/// Connects to the app on loopback with the short cap.
pub fn connect(port: u16) -> std::io::Result<TcpStream> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(CONNECT_MS))
}

/// The connection of a hook: only to a live Agent Office exe that owns the port. `None` when it
/// is not, or when that cannot be checked.
fn connect_to_app(port: u16, pid: u32) -> Option<TcpStream> {
    if !crate::peer::same_exe_alive(pid) {
        return None;
    }
    let stream = connect(port).ok()?;
    let (SocketAddr::V4(app_end), SocketAddr::V4(own_end)) = (stream.peer_addr().ok()?, stream.local_addr().ok()?) else {
        return None;
    };
    (crate::peer::tcp_owner_pid(app_end, own_end) == Some(pid)).then_some(stream)
}

fn arg_after<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let i = args.iter().position(|a| a == flag)?;
    args.get(i + 1).map(|s| s.as_str())
}

/// The hook. `args` are the process arguments after the program name. Always returns 0.
pub fn run_hook(args: &[String], stdin: impl Read + Send + 'static, out: &mut impl Write) -> i32 {
    let _ = hook(args, stdin, out);
    0
}

fn hook(args: &[String], stdin: impl Read + Send + 'static, out: &mut impl Write) -> Option<()> {
    match arg_after(args, HOOK_FLAG)? {
        "ask" => ask_hook(args, stdin, out),
        "perm" => perm_hook(args, stdin, out),
        _ => None,
    }
}

fn ask_hook(args: &[String], stdin: impl Read + Send + 'static, out: &mut impl Write) -> Option<()> {
    let port_file = arg_after(args, PORT_FILE_FLAG)?;
    let raw = read_stdin(stdin)?;
    let input: Value = serde_json::from_slice(&raw).ok()?;
    // Subagent calls are not held: nobody sees them in the panel.
    if input.get("agent_id").is_some() {
        return None;
    }
    if input.get("tool_name").and_then(Value::as_str) != Some(ASK_TOOL) {
        return None;
    }
    let session_id = input.get("session_id")?.as_str()?.to_string();
    let tool_use_id = input.get("tool_use_id")?.as_str()?.to_string();
    let tool_input = input.get("tool_input")?;
    let questions = questions_from_input(tool_input)?;
    let pf = read_port_file(Path::new(port_file))?;
    let stream = connect_to_app(pf.port, pf.pid)?;
    let mut writer = stream.try_clone().ok()?;
    let mut reader = BufReader::new(stream);
    let req = Request::Ask { v: PROTOCOL_V, nonce: pf.nonce, session_id, tool_use_id, questions: questions.clone() };
    write_line(&mut writer, &req).ok()?;
    reader.get_ref().set_read_timeout(Some(Duration::from_millis(HOLD_ACK_MS))).ok()?;
    let ms = match serde_json::from_str::<Reply>(&read_line_bounded(&mut reader, MAX_LINE).ok()??).ok()? {
        Reply::Hold { ms } => ms,
        _ => return None,
    };
    reader.get_ref().set_read_timeout(Some(Duration::from_millis(ms.saturating_add(HOLD_SLACK_MS)))).ok()?;
    match serde_json::from_str::<Reply>(&read_line_bounded(&mut reader, MAX_LINE).ok()??).ok()? {
        Reply::Answer { answers } if answers_valid(&questions, &answers) => {
            write_line(out, &hook_output(tool_input, &answers)).ok()?;
            Some(())
        }
        _ => None,
    }
}

/// S14: the permission hook. Order: stdin, the cheap exits (not a `PermissionRequest`, a tool
/// that passes, no session), the port file, who listens (live Agent Office exe, then the owner of
/// the connection), `perm`, `held` with the proof, `decide`. Anything else: no decision.
fn perm_hook(args: &[String], stdin: impl Read + Send + 'static, out: &mut impl Write) -> Option<()> {
    let port_file = arg_after(args, PORT_FILE_FLAG)?;
    let raw = read_stdin(stdin)?;
    let input: Value = serde_json::from_slice(&raw).ok()?;
    if input.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    let tool_name = input.get("tool_name")?.as_str()?.to_string();
    if tool_name.is_empty() || PERM_SKIP.contains(&tool_name.as_str()) {
        return None;
    }
    let session_id = input.get("session_id")?.as_str()?.to_string();
    let text = |k: &str| input.get(k).and_then(Value::as_str).map(str::to_string);
    let (agent_id, agent_type) = (text("agent_id"), text("agent_type"));
    let tool_input = input.get("tool_input").cloned().unwrap_or(Value::Null);
    let pf = read_port_file_ext(Path::new(port_file))?;
    let stream = connect_to_app(pf.port, pf.pid)?;
    let mut req = Request::Perm {
        v: PROTOCOL_V,
        nonce: pf.nonce.clone(),
        session_id,
        agent_id,
        agent_type,
        tool_name,
        tool_input: tool_input.clone(),
        too_long: false,
    };
    let too_long = serde_json::to_string(&tool_input).ok()?.len() > MAX_PERM_INPUT
        || serde_json::to_string(&req).ok()?.len() + 1 > MAX_LINE;
    if too_long {
        if let Request::Perm { tool_input, too_long, .. } = &mut req {
            *tool_input = Value::Null;
            *too_long = true;
        }
    }
    let mut writer = stream.try_clone().ok()?;
    let mut reader = BufReader::new(stream);
    write_line(&mut writer, &req).ok()?;
    reader.get_ref().set_read_timeout(Some(Duration::from_millis(HOLD_ACK_MS))).ok()?;
    let ms = match serde_json::from_str::<Reply>(&read_line_bounded(&mut reader, MAX_LINE).ok()??).ok()? {
        Reply::Held { ms, proof } if proof == pf.snonce => ms,
        _ => return None,
    };
    reader.get_ref().set_read_timeout(Some(Duration::from_millis(ms.saturating_add(HOLD_SLACK_MS)))).ok()?;
    match serde_json::from_str::<Reply>(&read_line_bounded(&mut reader, MAX_LINE).ok()??).ok()? {
        Reply::Decide { behavior } => {
            write_line(out, &perm_output(behavior)).ok()?;
            Some(())
        }
        _ => None,
    }
}

fn read_stdin(stdin: impl Read + Send + 'static) -> Option<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("hook-stdin".into())
        .spawn(move || {
            let mut buf = Vec::new();
            let r = stdin.take(MAX_STDIN).read_to_end(&mut buf);
            let _ = tx.send(r.ok().map(|_| buf));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_millis(STDIN_MS)).ok()?
}
