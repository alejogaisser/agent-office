//! S13 «control» host: the loopback channel, the held questions and the commands (ADR 0015).
//!
//! The hook (`agent-office.exe --ao-control-hook`, see `office_core::control`) connects here and
//! the question stays held until the user answers in the panel, or until anything else frees it:
//! «Contestar en Claude», the timeout, the channel dying, the app closing, undo, or the question
//! disappearing from the core. Every way out except an answer replies `release` (no decision),
//! and the session never stays blocked. Off by default: with the control off there is no
//! listener, no port file and no hook.
//!
//! The logs carry states and counts only, never a question, an option or a path.
use crate::logging::log;
use office_core::control::{
    self, answers_for, check_answerable, AskQuestion, Behavior, PortFile, PortFileExt, Reply, Request, HOLD_UNSEEN_MS, MAX_LINE,
    PROTOCOL_V,
};
use office_core::optin::{self, ControlState, OptinError, OptinPaths, Preview, UndoOutcome, UndoVariant};
use office_core::usage::{safe_id, Action, UsageEvent};
use office_core::Config;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

/// `serde_json` accepts 128 levels, and reading, cloning, serializing and dropping them recurses: with 64 KB a deep `perm`
/// ended the whole app. It is only reserved: each connection commits what it uses.
const CONN_STACK: usize = 2 * 1024 * 1024;
/// The threads that watch for the end of a hook interpret nothing.
const WATCH_STACK: usize = 64 * 1024;
const MAX_CONNS: usize = 16;
/// How long a client has to send its whole first line, however it sends it.
const FIRST_LINE_MS: u64 = 2000;
/// `control_check` does real work at most this often.
const CHECK_EVERY_MS: u128 = 2000;
/// Read-only reasons are kept this long once the question is gone from the core.
const RO_KEEP_MS: i64 = 60_000;
const RO_MAX: usize = 64;
const SHUTDOWN_WAIT_MS: u64 = 400;
/// The note of a control that waits because `settings.json` could not be read when the app opened.
const UNREADABLE: &str = "unreadable";
/// How often that file is looked at again.
const SETTINGS_RETRY_MS: u128 = 2000;
/// S14: permission holds per host; the ones over the cap are released at once.
const MAX_PERM_HOLDS: usize = 8;
/// S14: the session stopped waiting for this long (against registry flicker): release the hold.
const PERM_GONE_MS: u64 = 1500;
/// S14: a stored read-only reason is dropped after the session has not waited for this long.
const PERM_RO_IDLE_MS: u64 = 5000;
const PERM_RO_MAX: usize = 64;
const MAX_TOOL_NAME: usize = 200;
const MAX_AGENT_TYPE: usize = 100;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What a connection thread is told to do with its hold.
enum Ctl {
    Answer(BTreeMap<String, String>),
    /// S14: the user decided a permission.
    Decide(Behavior),
    /// S14: the state of the hold changed; the wait loop looks at it again.
    Wake,
    Release(Why),
    /// The hook closed its side (killed, interrupted).
    Eof,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Why {
    /// The user tapped «Contestar en Claude».
    Released,
    Timeout,
    /// The question is gone from the core, or the hook died.
    Gone,
    /// Undo, shutdown, or the control being turned off.
    Off,
}

impl Why {
    fn reason(self) -> Option<&'static str> {
        match self {
            Why::Released => Some("released"),
            Why::Timeout => Some("timeout"),
            Why::Gone => Some("gone"),
            Why::Off => None,
        }
    }
}

struct Hold {
    session_id: String,
    tool_use_id: String,
    deadline: i64,
    questions: Vec<AskQuestion>,
    sending: bool,
    /// The core has shown this question as pending.
    seen: bool,
    tx: Sender<Ctl>,
}

/// S14: a permission held for the user (the hook waits on `tx`'s receiver).
struct PermHold {
    session_id: String,
    hold_id: String,
    agent_id: Option<String>,
    agent_type: Option<String>,
    tool_name: String,
    tool_input: Value,
    created_at: i64,
    deadline: i64,
    sending: bool,
    /// The core has shown the session as waiting.
    seen: bool,
    /// Since when the core does not show the session as waiting (after `seen`).
    gone_since: Option<Instant>,
    tx: Sender<Ctl>,
}

/// S14: why the card of a session is read-only after its permission hold ended.
struct PermRo {
    session_id: String,
    hold_id: String,
    reason: &'static str,
    at: i64,
    idle_since: Option<Instant>,
}

struct RoEntry {
    session_id: String,
    tool_use_id: String,
    reason: &'static str,
    at: i64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunState {
    Off,
    Active,
    Down,
}

struct St {
    run: RunState,
    activated_at: i64,
    hook_exe: Option<String>,
    port: Option<u16>,
    stop: Option<Arc<AtomicBool>>,
    holds: Vec<Hold>,
    ro: Vec<RoEntry>,
    pending: Vec<(String, String)>,
    /// S14
    perm_holds: Vec<PermHold>,
    perm_ro: Vec<PermRo>,
    /// Sessions the core shows as waiting for the user (question or permission).
    asking: Vec<String>,
    perm_seq: u64,
    note: Option<String>,
    rev: u64,
    last_check: Option<Instant>,
    /// When `settings.json` was looked at for the last time, while it could not be read.
    last_look: Option<Instant>,
}

struct Inner {
    paths: OptinPaths,
    timeout_s: u32,
    timeout_invalid: bool,
    /// What `hold` tells the hook, in ms (`timeout_s * 1000`; shorter only in tests).
    hold_ms: u64,
    unseen_ms: u64,
    /// S14 (revision): the same rule for permission holds. `None` in production: a permission
    /// hold is not released for not being seen (its dialog in Claude is not stuck).
    perm_unseen_ms: Option<u64>,
    started_at: i64,
    nonce: String,
    /// S14: second random value, only in the port file; the proof the host gives in `held`.
    snonce: String,
    notify: Box<dyn Fn(&ControlStatus) + Send + Sync>,
    conns: AtomicUsize,
    bad_requests: AtomicUsize,
    /// Held by whoever turns the control on or off. Taken before `st`.
    turning: Mutex<()>,
    st: Mutex<St>,
}

pub struct ControlHost {
    inner: Arc<Inner>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HoldView {
    pub session_id: String,
    pub tool_use_id: String,
    /// Epoch ms when the hold expires.
    pub deadline: i64,
    pub questions: Vec<AskQuestion>,
    pub sending: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoView {
    pub session_id: String,
    pub tool_use_id: String,
    /// `timeout`, `released`, `format` or `gone`.
    pub reason: String,
}

/// S14: a permission held for the user, with what the hook sent (the detail that is decided).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PermHoldView {
    pub session_id: String,
    pub hold_id: String,
    pub agent_id: Option<String>,
    pub agent_type: Option<String>,
    pub tool_name: String,
    pub tool_input: Value,
    pub created_at: i64,
    /// Epoch ms when the hold expires.
    pub deadline: i64,
    pub sending: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermRoView {
    pub session_id: String,
    pub hold_id: String,
    /// `timeout`, `released`, `gone` or `toolong`.
    pub reason: String,
    pub at: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ControlStatus {
    pub state: RunState,
    pub timeout_sec: u32,
    pub timeout_invalid: bool,
    pub activated_at: i64,
    pub app_started_at: i64,
    pub settings_path: String,
    pub backup_path: String,
    pub port_file: String,
    pub hook_exe: Option<String>,
    pub hook_exe_missing: bool,
    pub holds: Vec<HoldView>,
    pub read_only: Vec<RoView>,
    /// S14
    pub perm_holds: Vec<PermHoldView>,
    pub perm_read_only: Vec<PermRoView>,
    pub note: Option<String>,
    pub rev: u64,
}

fn valid_ids(s: &str, t: &str) -> bool {
    safe_id(s) && safe_id(t)
}

impl Inner {
    fn status(&self) -> ControlStatus {
        let g = self.st.lock().unwrap_or_else(|e| e.into_inner());
        ControlStatus {
            state: g.run,
            timeout_sec: self.timeout_s,
            timeout_invalid: self.timeout_invalid,
            activated_at: g.activated_at,
            app_started_at: self.started_at,
            settings_path: self.paths.settings.to_string_lossy().into_owned(),
            backup_path: self.paths.backup.to_string_lossy().into_owned(),
            port_file: self.paths.port_file.to_string_lossy().into_owned(),
            hook_exe: g.hook_exe.clone(),
            hook_exe_missing: g.hook_exe.as_deref().map_or(false, |p| !Path::new(p).exists()),
            holds: g
                .holds
                .iter()
                .map(|h| HoldView {
                    session_id: h.session_id.clone(),
                    tool_use_id: h.tool_use_id.clone(),
                    deadline: h.deadline,
                    questions: h.questions.clone(),
                    sending: h.sending,
                })
                .collect(),
            read_only: g
                .ro
                .iter()
                .map(|r| RoView { session_id: r.session_id.clone(), tool_use_id: r.tool_use_id.clone(), reason: r.reason.into() })
                .collect(),
            perm_holds: g
                .perm_holds
                .iter()
                .map(|h| PermHoldView {
                    session_id: h.session_id.clone(),
                    hold_id: h.hold_id.clone(),
                    agent_id: h.agent_id.clone(),
                    agent_type: h.agent_type.clone(),
                    tool_name: h.tool_name.clone(),
                    tool_input: h.tool_input.clone(),
                    created_at: h.created_at,
                    deadline: h.deadline,
                    sending: h.sending,
                })
                .collect(),
            perm_read_only: g
                .perm_ro
                .iter()
                .map(|r| PermRoView {
                    session_id: r.session_id.clone(),
                    hold_id: r.hold_id.clone(),
                    reason: r.reason.into(),
                    at: r.at,
                })
                .collect(),
            note: g.note.clone(),
            rev: g.rev,
        }
    }

    /// Bumps the revision and tells the UI. Never call with the lock held.
    fn changed(&self) {
        if let Ok(mut g) = self.st.lock() {
            g.rev += 1;
        }
        let s = self.status();
        (self.notify)(&s);
    }

    fn bad_request(&self) {
        self.bad_requests.fetch_add(1, Ordering::SeqCst);
        log("control: bad request");
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, St> {
        self.st.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Ends a hold: removes it and, for a reason the card shows, keeps a read-only entry.
    fn finish(&self, session_id: &str, tool_use_id: &str, why: Option<Why>) {
        {
            let mut g = self.lock();
            g.holds.retain(|h| !(h.session_id == session_id && h.tool_use_id == tool_use_id));
            if let Some(reason) = why.and_then(Why::reason) {
                push_ro(&mut g, session_id, tool_use_id, reason);
            }
        }
        self.changed();
    }
}

impl Inner {
    /// S14: ends a permission hold: removes it and, for a reason the card shows, keeps a read-only entry.
    fn finish_perm(&self, session_id: &str, hold_id: &str, why: Option<Why>) {
        {
            let mut g = self.lock();
            g.perm_holds.retain(|h| h.hold_id != hold_id);
            if let Some(reason) = why.and_then(Why::reason) {
                g.perm_ro.retain(|r| r.session_id != session_id);
                g.perm_ro.push(PermRo { session_id: session_id.into(), hold_id: hold_id.into(), reason, at: now_ms(), idle_since: None });
                if g.perm_ro.len() > PERM_RO_MAX {
                    let drop = g.perm_ro.len() - PERM_RO_MAX;
                    g.perm_ro.drain(..drop);
                }
            }
        }
        self.changed();
    }
}

fn push_ro(g: &mut St, session_id: &str, tool_use_id: &str, reason: &'static str) {
    g.ro.retain(|r| r.tool_use_id != tool_use_id);
    g.ro.push(RoEntry { session_id: session_id.into(), tool_use_id: tool_use_id.into(), reason, at: now_ms() });
    if g.ro.len() > RO_MAX {
        let drop = g.ro.len() - RO_MAX;
        g.ro.drain(..drop);
    }
}

// ---------------------------------------------------------------------------------------
// The channel
// ---------------------------------------------------------------------------------------

fn write_port_file(inner: &Inner, port: u16) -> std::io::Result<()> {
    let pf = PortFileExt { v: PROTOCOL_V, port, pid: std::process::id(), nonce: inner.nonce.clone(), snonce: inner.snonce.clone() };
    let path = &inner.paths.port_file;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("port.tmp");
    std::fs::write(&tmp, serde_json::to_vec(&pf).map_err(std::io::Error::other)?)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Removes the port file only when it is ours (another instance may have written it since).
fn remove_port_file(inner: &Inner) {
    let ours: Option<PortFile> = control::read_port_file(&inner.paths.port_file);
    if let Some(pf) = ours {
        if pf.pid == std::process::id() && pf.nonce == inner.nonce {
            let _ = std::fs::remove_file(&inner.paths.port_file);
        }
    }
}

fn start_listener(inner: &Arc<Inner>) -> std::io::Result<()> {
    stop_listener(inner);
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    let port = listener.local_addr()?.port();
    let stop = Arc::new(AtomicBool::new(false));
    let (me, flag) = (inner.clone(), stop.clone());
    std::thread::Builder::new().name("control-accept".into()).spawn(move || accept_loop(me, listener, flag))?;
    if let Err(e) = write_port_file(inner, port) {
        stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(300));
        return Err(e);
    }
    let mut g = inner.lock();
    g.port = Some(port);
    g.stop = Some(stop);
    g.run = RunState::Active;
    Ok(())
}

fn stop_listener(inner: &Inner) {
    let (port, stop) = {
        let mut g = inner.lock();
        (g.port.take(), g.stop.take())
    };
    if let Some(stop) = stop {
        stop.store(true, Ordering::SeqCst);
        if let Some(p) = port {
            // wakes the accept
            let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, p)), Duration::from_millis(300));
        }
    }
}

fn accept_loop(inner: Arc<Inner>, listener: TcpListener, stop: Arc<AtomicBool>) {
    for conn in listener.incoming() {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let Ok(stream) = conn else { continue };
        if inner.conns.fetch_add(1, Ordering::SeqCst) >= MAX_CONNS {
            inner.conns.fetch_sub(1, Ordering::SeqCst);
            continue;
        }
        let me = inner.clone();
        let spawned = std::thread::Builder::new().name("control-conn".into()).stack_size(CONN_STACK).spawn(move || {
            handle(&me, stream);
            me.conns.fetch_sub(1, Ordering::SeqCst);
        });
        if spawned.is_err() {
            inner.conns.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// Reads a connection until an hour: every read waits only for what is left.
struct Until<'a> {
    reader: &'a mut BufReader<TcpStream>,
    until: Instant,
}

impl Read for Until<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let got = self.fill_buf()?.read(buf)?;
        self.consume(got);
        Ok(got)
    }
}

impl BufRead for Until<'_> {
    fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
        if self.reader.buffer().is_empty() {
            let left = self.until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(std::io::ErrorKind::TimedOut.into());
            }
            self.reader.get_ref().set_read_timeout(Some(left))?;
        }
        self.reader.fill_buf()
    }

    fn consume(&mut self, amount: usize) {
        self.reader.consume(amount);
    }
}

fn reply(w: &mut impl Write, r: &Reply) -> bool {
    control::write_line(w, r).is_ok()
}

fn handle(inner: &Arc<Inner>, stream: TcpStream) {
    let Ok(mut writer) = stream.try_clone() else { return };
    let mut reader = BufReader::new(stream);
    let until = Instant::now() + Duration::from_millis(FIRST_LINE_MS);
    let line = match control::read_line_bounded(&mut Until { reader: &mut reader, until }, MAX_LINE) {
        Ok(Some(l)) => l,
        _ => return inner.bad_request(),
    };
    let Ok(req) = serde_json::from_str::<Request>(&line) else { return inner.bad_request() };
    match req {
        Request::Ping { v, nonce } => {
            if v != PROTOCOL_V || nonce != inner.nonce {
                return inner.bad_request();
            }
            let _ = reply(&mut writer, &Reply::Pong);
        }
        Request::Ask { v, nonce, session_id, tool_use_id, questions } => {
            if v != PROTOCOL_V || nonce != inner.nonce || !valid_ids(&session_id, &tool_use_id) {
                return inner.bad_request();
            }
            hold(inner, reader, writer, session_id, tool_use_id, questions);
        }
        Request::Perm { v, nonce, session_id, agent_id, agent_type, tool_name, tool_input, too_long } => {
            let ids_ok = safe_id(&session_id)
                && agent_id.as_deref().map_or(true, safe_id)
                && agent_type.as_deref().map_or(true, |t| !t.is_empty() && t.len() <= MAX_AGENT_TYPE && !t.chars().any(char::is_control));
            let name_ok = !tool_name.trim().is_empty() && tool_name.chars().count() <= MAX_TOOL_NAME;
            if v != PROTOCOL_V || nonce != inner.nonce || !ids_ok || !name_ok {
                return inner.bad_request();
            }
            let p = PermReq { session_id, agent_id, agent_type, tool_name, tool_input, too_long };
            hold_perm(inner, reader, writer, p);
        }
    }
}

/// What a valid `perm` request carries.
struct PermReq {
    session_id: String,
    agent_id: Option<String>,
    agent_type: Option<String>,
    tool_name: String,
    tool_input: Value,
    too_long: bool,
}

/// What the wait loop reads about its hold, under the lock.
struct Watch {
    seen: bool,
    gone_since: Option<Instant>,
}

/// The wait of a hold: until something tells it what to do, the timeout, the question or
/// session not being seen in the core (`unseen_ms`, `None` = no such limit), or the session
/// not waiting any more.
fn wait_for_end(inner: &Inner, rx: &Receiver<Ctl>, started: Instant, unseen_ms: Option<u64>, probe: &dyn Fn(&St) -> Watch) -> Ctl {
    let hold_end = started + Duration::from_millis(inner.hold_ms);
    let unseen_end = unseen_ms.map(|ms| started + Duration::from_millis(ms));
    let gone_after = Duration::from_millis(PERM_GONE_MS);
    loop {
        let w = probe(&inner.lock());
        let mut next = hold_end;
        if let (false, Some(u)) = (w.seen, unseen_end) {
            next = next.min(u);
        }
        if let Some(g) = w.gone_since {
            next = next.min(g + gone_after);
        }
        let wait = next.saturating_duration_since(Instant::now());
        match rx.recv_timeout(wait) {
            Ok(Ctl::Wake) => continue,
            Ok(c) => break c,
            Err(RecvTimeoutError::Disconnected) => break Ctl::Release(Why::Gone),
            Err(RecvTimeoutError::Timeout) => {
                let now = Instant::now();
                if now >= hold_end {
                    break Ctl::Release(Why::Timeout);
                }
                let w = probe(&inner.lock());
                if !w.seen && unseen_end.map_or(false, |u| now >= u) {
                    log("control: hold without wait");
                    break Ctl::Release(Why::Gone);
                }
                if w.gone_since.map_or(false, |g| now >= g + gone_after) {
                    break Ctl::Release(Why::Gone);
                }
            }
        }
    }
}

/// S14: holds a permission until the user decides in the panel, or anything else frees it
/// (same ways out as a question). Every way out except a decision replies `release`.
fn hold_perm(inner: &Arc<Inner>, reader: BufReader<TcpStream>, mut writer: TcpStream, p: PermReq) {
    let off = inner.lock().run == RunState::Off;
    if off {
        let _ = reply(&mut writer, &Reply::Release);
        return;
    }
    if p.too_long {
        {
            let mut g = inner.lock();
            g.perm_seq += 1;
            let id = format!("perm-{}", g.perm_seq);
            g.perm_ro.retain(|r| r.session_id != p.session_id);
            g.perm_ro.push(PermRo { session_id: p.session_id.clone(), hold_id: id, reason: "toolong", at: now_ms(), idle_since: None });
        }
        inner.changed();
        let _ = reply(&mut writer, &Reply::Release);
        log("control: perm too long released");
        return;
    }
    let (tx, rx) = channel::<Ctl>();
    let started = Instant::now();
    let hold_id = {
        let mut g = inner.lock();
        if g.perm_holds.len() >= MAX_PERM_HOLDS {
            drop(g);
            let _ = reply(&mut writer, &Reply::Release);
            log("control: perm hold cap reached; released");
            return;
        }
        g.perm_seq += 1;
        let hold_id = format!("perm-{}", g.perm_seq);
        let seen = g.asking.iter().any(|s| *s == p.session_id);
        g.perm_ro.retain(|r| r.session_id != p.session_id);
        let now = now_ms();
        g.perm_holds.push(PermHold {
            session_id: p.session_id.clone(),
            hold_id: hold_id.clone(),
            agent_id: p.agent_id,
            agent_type: p.agent_type,
            tool_name: p.tool_name,
            tool_input: p.tool_input,
            created_at: now,
            deadline: now + inner.hold_ms as i64,
            sending: false,
            seen,
            gone_since: None,
            tx: tx.clone(),
        });
        hold_id
    };
    let session_id = p.session_id;
    if !reply(&mut writer, &Reply::Held { ms: inner.hold_ms, proof: inner.snonce.clone() }) {
        inner.finish_perm(&session_id, &hold_id, Some(Why::Gone));
        return;
    }
    inner.changed();
    log("control: perm hold started");

    let _ = reader.get_ref().set_read_timeout(None);
    let eof_tx = tx.clone();
    let mut r = reader;
    let spawned = std::thread::Builder::new().name("control-eof".into()).stack_size(WATCH_STACK).spawn(move || {
        let _ = control::read_line_bounded(&mut r, MAX_LINE);
        let _ = eof_tx.send(Ctl::Eof);
    });
    if spawned.is_err() {
        let _ = reply(&mut writer, &Reply::Release);
        inner.finish_perm(&session_id, &hold_id, Some(Why::Gone));
        log("control: perm hold released (no thread)");
        return;
    }

    let outcome = wait_for_end(inner, &rx, started, inner.perm_unseen_ms, &|g: &St| {
        g.perm_holds
            .iter()
            .find(|h| h.hold_id == hold_id)
            .map_or(Watch { seen: true, gone_since: None }, |h| Watch { seen: h.seen, gone_since: h.gone_since })
    });
    match outcome {
        Ctl::Decide(b) => {
            let _ = reply(&mut writer, &Reply::Decide { behavior: b });
            inner.finish_perm(&session_id, &hold_id, None);
            log(&format!("control: perm decided {}", if b == Behavior::Allow { "allow" } else { "deny" }));
        }
        Ctl::Eof => {
            inner.finish_perm(&session_id, &hold_id, Some(Why::Gone));
            log("control: perm hold ended by the hook");
        }
        Ctl::Release(why) => {
            let _ = reply(&mut writer, &Reply::Release);
            inner.finish_perm(&session_id, &hold_id, Some(why));
            log(&format!("control: perm released {why:?}"));
        }
        Ctl::Answer(_) | Ctl::Wake => {
            let _ = reply(&mut writer, &Reply::Release);
            inner.finish_perm(&session_id, &hold_id, Some(Why::Gone));
        }
    }
    let _ = writer.shutdown(std::net::Shutdown::Both);
}

fn hold(
    inner: &Arc<Inner>,
    reader: BufReader<TcpStream>,
    mut writer: TcpStream,
    session_id: String,
    tool_use_id: String,
    questions: Vec<AskQuestion>,
) {
    // Off, or a format the app cannot answer: let it go at once.
    let off = inner.lock().run == RunState::Off;
    if off {
        let _ = reply(&mut writer, &Reply::Release);
        return;
    }
    if check_answerable(&questions).is_err() {
        {
            let mut g = inner.lock();
            push_ro(&mut g, &session_id, &tool_use_id, "format");
        }
        inner.changed();
        let _ = reply(&mut writer, &Reply::Release);
        log("control: question with a format that cannot be answered released");
        return;
    }
    let (tx, rx) = channel::<Ctl>();
    let started = Instant::now();
    {
        let mut g = inner.lock();
        if g.holds.iter().any(|h| h.tool_use_id == tool_use_id) {
            drop(g);
            let _ = reply(&mut writer, &Reply::Release);
            log("control: duplicate tool use released");
            return;
        }
        g.ro.retain(|r| r.tool_use_id != tool_use_id);
        let seen = g.pending.iter().any(|(s, t)| *s == session_id && *t == tool_use_id);
        g.holds.push(Hold {
            session_id: session_id.clone(),
            tool_use_id: tool_use_id.clone(),
            deadline: now_ms() + inner.hold_ms as i64,
            questions,
            sending: false,
            seen,
            tx: tx.clone(),
        });
    }
    if !reply(&mut writer, &Reply::Hold { ms: inner.hold_ms }) {
        inner.finish(&session_id, &tool_use_id, Some(Why::Gone));
        return;
    }
    inner.changed();
    log("control: hold started");

    // The hook never writes again: anything that comes back on this socket (EOF, an error)
    // means it is gone.
    let _ = reader.get_ref().set_read_timeout(None);
    let eof_tx = tx.clone();
    let mut r = reader;
    let spawned = std::thread::Builder::new().name("control-eof".into()).stack_size(WATCH_STACK).spawn(move || {
        let _ = control::read_line_bounded(&mut r, MAX_LINE);
        let _ = eof_tx.send(Ctl::Eof);
    });
    if spawned.is_err() {
        // S14: without the thread that watches the hook nobody would notice its death.
        let _ = reply(&mut writer, &Reply::Release);
        inner.finish(&session_id, &tool_use_id, Some(Why::Gone));
        log("control: hold released (no thread)");
        return;
    }

    let outcome = wait_for_end(inner, &rx, started, Some(inner.unseen_ms), &|g: &St| Watch {
        seen: g.holds.iter().find(|h| h.tool_use_id == tool_use_id).map_or(true, |h| h.seen),
        gone_since: None,
    });
    match outcome {
        Ctl::Answer(answers) => {
            let _ = reply(&mut writer, &Reply::Answer { answers });
            inner.finish(&session_id, &tool_use_id, None);
            log("control: hold answered");
        }
        Ctl::Release(why) => {
            let _ = reply(&mut writer, &Reply::Release);
            inner.finish(&session_id, &tool_use_id, Some(why));
            log(&format!("control: hold released {why:?}"));
        }
        Ctl::Eof => {
            inner.finish(&session_id, &tool_use_id, Some(Why::Gone));
            log("control: hold ended by the hook");
        }
        Ctl::Decide(_) | Ctl::Wake => {
            let _ = reply(&mut writer, &Reply::Release);
            inner.finish(&session_id, &tool_use_id, Some(Why::Gone));
        }
    }
    let _ = writer.shutdown(std::net::Shutdown::Both);
}

// ---------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------

/// What `settings.json` says of the control when the app opens.
struct Found {
    run: RunState,
    activated_at: i64,
    hook_exe: Option<String>,
    note: Option<String>,
}

/// Whether the control may be in a `settings.json` that cannot be read: its state says so, or the text has its mark.
fn may_be_on(paths: &OptinPaths, of_another: bool) -> bool {
    let marked = |text: Vec<u8>| text.windows(control::HOOK_FLAG.len()).any(|part| part == control::HOOK_FLAG.as_bytes());
    (paths.state.exists() && !of_another) || std::fs::read(&paths.settings).is_ok_and(marked)
}

/// Never writes in `settings.json`. While it cannot be read nothing else is touched: the hooks may be there.
fn look(paths: &OptinPaths, started_at: i64) -> Found {
    let inst = optin::installed(paths);
    // the state can be of the control in another `settings.json`: this one says nothing of it
    let of_another = inst.state.as_ref().is_some_and(|s| !s.settings_path.is_empty() && Path::new(&s.settings_path) != paths.settings);
    let mut found = Found { run: RunState::Off, activated_at: 0, hook_exe: inst.hook_exe, note: None };
    if inst.note.as_deref() == Some(UNREADABLE) && may_be_on(paths, of_another) {
        found.note = inst.note;
    } else if inst.active {
        found.run = RunState::Active;
        found.activated_at = inst.state.as_ref().map_or(started_at, |s| s.activated_at);
        found.note = inst.note.filter(|note| note == "hooks-without-state");
    } else if of_another {
        log("control: the state is of another settings file, kept");
    } else {
        if inst.state.is_some() {
            // The hooks are gone (removed by hand): the control is off and we say so.
            let _ = std::fs::remove_file(&paths.state);
            found.note = Some("state-without-hooks".into());
            log("control: state without hooks cleared");
        }
        let _ = std::fs::remove_file(&paths.port_file);
    }
    found
}

impl ControlHost {
    /// Reads the settings and, if the control is on, opens the channel. With it off nothing
    /// is created: no listener, no port file.
    pub fn start(app: &AppHandle, cfg: &Config) -> ControlHost {
        let exe = std::env::current_exe().unwrap_or_default();
        let paths = OptinPaths::from_env(&cfg.claude_dir, &exe);
        let (timeout_s, invalid) = cfg.control_timeout_s();
        if invalid {
            log("config: invalid controlTimeoutSeconds; using the clamped value");
        }
        let handle = app.clone();
        let notify: Box<dyn Fn(&ControlStatus) + Send + Sync> = Box::new(move |s| {
            let _ = handle.emit("office://control", s);
        });
        ControlHost::with_perm(paths, timeout_s, invalid, timeout_s as u64 * 1000, HOLD_UNSEEN_MS, None, notify)
    }

    #[cfg(test)]
    fn with(
        paths: OptinPaths,
        timeout_s: u32,
        invalid: bool,
        hold_ms: u64,
        unseen_ms: u64,
        notify: Box<dyn Fn(&ControlStatus) + Send + Sync>,
    ) -> ControlHost {
        ControlHost::with_perm(paths, timeout_s, invalid, hold_ms, unseen_ms, Some(unseen_ms), notify)
    }

    fn with_perm(
        paths: OptinPaths,
        timeout_s: u32,
        invalid: bool,
        hold_ms: u64,
        unseen_ms: u64,
        perm_unseen_ms: Option<u64>,
        notify: Box<dyn Fn(&ControlStatus) + Send + Sync>,
    ) -> ControlHost {
        let started_at = now_ms();
        let found = look(&paths, started_at);
        let on = found.run == RunState::Active;
        let inner = Arc::new(Inner {
            paths,
            timeout_s,
            timeout_invalid: invalid,
            hold_ms,
            unseen_ms,
            perm_unseen_ms,
            started_at,
            nonce: control::new_nonce(),
            snonce: control::new_nonce(),
            notify,
            conns: AtomicUsize::new(0),
            bad_requests: AtomicUsize::new(0),
            turning: Mutex::new(()),
            st: Mutex::new(St {
                run: found.run,
                activated_at: found.activated_at,
                hook_exe: found.hook_exe,
                port: None,
                stop: None,
                holds: Vec::new(),
                ro: Vec::new(),
                pending: Vec::new(),
                perm_holds: Vec::new(),
                perm_ro: Vec::new(),
                asking: Vec::new(),
                perm_seq: 0,
                note: found.note,
                rev: 0,
                last_check: None,
                last_look: None,
            }),
        });
        let host = ControlHost { inner };
        if on {
            host.listen();
        }
        host
    }

    pub fn status(&self) -> ControlStatus {
        self.inner.status()
    }

    /// Called by the worker on every turn: while `settings.json` could not be read, looks at it again now and then.
    pub fn retry_settings(&self) {
        self.retry_settings_at(Instant::now());
    }

    fn retry_settings_at(&self, now: Instant) {
        {
            let mut g = self.inner.lock();
            let early = g.last_look.is_some_and(|at| now.saturating_duration_since(at).as_millis() < SETTINGS_RETRY_MS);
            if g.note.as_deref() != Some(UNREADABLE) || early {
                return;
            }
            g.last_look = Some(now);
        }
        // the user is turning it on or off: that looks at the file too
        if let Ok(_turning) = self.inner.turning.try_lock() {
            self.resume();
        }
    }

    /// Leaves the control as if `settings.json` had been read when the app opened. False if there was nothing to do, or
    /// if it still cannot be read. Call it with `turning` held.
    fn resume(&self) -> bool {
        if self.inner.lock().note.as_deref() != Some(UNREADABLE) {
            return false;
        }
        let found = look(&self.inner.paths, self.inner.started_at);
        if found.note.as_deref() == Some(UNREADABLE) {
            return false;
        }
        let on = found.run == RunState::Active;
        {
            let mut g = self.inner.lock();
            g.run = found.run;
            g.activated_at = found.activated_at;
            g.hook_exe = found.hook_exe;
            g.note = found.note;
        }
        if on {
            self.listen();
        }
        log(&format!("control: settings read again, {}", if on { "on" } else { "off" }));
        self.inner.changed();
        true
    }

    /// Opens the channel, or says that it is down.
    fn listen(&self) {
        if let Err(e) = start_listener(&self.inner) {
            log(&format!("control: channel not started ({:?})", e.kind()));
            self.inner.lock().run = RunState::Down;
        }
    }

    fn turning(&self) -> std::sync::MutexGuard<'_, ()> {
        self.inner.turning.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Called by the worker on every turn with the questions the core shows as pending.
    pub fn reconcile(&self, pending: &[(String, String)]) {
        let mut release: Vec<Sender<Ctl>> = Vec::new();
        let mut changed = false;
        {
            let mut g = self.inner.lock();
            if g.run == RunState::Off && g.holds.is_empty() && g.ro.is_empty() {
                g.pending.clear();
                return;
            }
            g.pending = pending.to_vec();
            let now = now_ms();
            for h in g.holds.iter_mut() {
                let still = pending.iter().any(|(s, t)| *s == h.session_id && *t == h.tool_use_id);
                if still {
                    h.seen = true;
                } else if h.seen {
                    // Claude no longer waits on it (interrupted, answered elsewhere): free the hook.
                    release.push(h.tx.clone());
                }
            }
            let before = g.ro.len();
            let keep: Vec<RoEntry> = std::mem::take(&mut g.ro)
                .into_iter()
                .filter(|r| pending.iter().any(|(_, t)| *t == r.tool_use_id) || now - r.at < RO_KEEP_MS)
                .collect();
            g.ro = keep;
            changed |= g.ro.len() != before;
        }
        for tx in release {
            let _ = tx.send(Ctl::Release(Why::Gone));
        }
        if changed {
            self.inner.changed();
        }
    }

    /// Releases every hold and closes the channel (app exit, undo).
    pub fn shutdown(&self) {
        release_all(&self.inner);
        stop_listener(&self.inner);
        remove_port_file(&self.inner);
        let t = Instant::now();
        while t.elapsed() < Duration::from_millis(SHUTDOWN_WAIT_MS) && {
            let g = self.inner.lock();
            !g.holds.is_empty() || !g.perm_holds.is_empty()
        } {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    pub fn preview(&self) -> Result<Preview, OptinError> {
        let _turning = self.turning();
        self.resume();
        optin::preview(&self.inner.paths, self.inner.timeout_s)
    }

    pub fn enable(&self) -> Result<ControlStatus, OptinError> {
        let _turning = self.turning();
        // it was on, and only its file could not be read
        if self.resume() && self.inner.lock().run != RunState::Off {
            return Ok(self.inner.status());
        }
        let st: ControlState = optin::enable(&self.inner.paths, now_ms())?;
        let hook_exe = optin::installed(&self.inner.paths).hook_exe;
        {
            let mut g = self.inner.lock();
            g.activated_at = st.activated_at;
            g.hook_exe = hook_exe;
            g.run = RunState::Active;
            g.note = None;
        }
        self.listen();
        log("control: enabled");
        self.inner.changed();
        Ok(self.inner.status())
    }

    pub fn undo_preview(&self) -> Result<UndoVariant, OptinError> {
        optin::undo_preview(&self.inner.paths)
    }

    pub fn undo(&self) -> Result<UndoOutcome, OptinError> {
        let _turning = self.turning();
        let out = optin::undo(&self.inner.paths)?;
        {
            let mut g = self.inner.lock();
            g.run = RunState::Off;
            g.hook_exe = None;
            g.note = None;
            g.ro.clear();
            g.perm_ro.clear();
        }
        self.shutdown();
        log(&format!("control: undone {:?}", out.variant));
        self.inner.changed();
        Ok(out)
    }

    /// Validates the picks against the questions of the hook and sends the answer.
    pub fn answer(&self, session_id: &str, tool_use_id: &str, picks: &[Vec<usize>]) -> Result<(), String> {
        let tx = {
            let mut g = self.inner.lock();
            let h = g
                .holds
                .iter_mut()
                .find(|h| h.session_id == session_id && h.tool_use_id == tool_use_id)
                .ok_or_else(|| "gone".to_string())?;
            if h.sending {
                return Err("sending".into());
            }
            let answers = answers_for(&h.questions, picks).map_err(|e| format!("picks: {e:?}"))?;
            h.sending = true;
            (h.tx.clone(), answers)
        };
        self.inner.changed();
        tx.0.send(Ctl::Answer(tx.1)).map_err(|_| "gone".to_string())
    }

    /// S14: applies the decision of the user to one permission hold. `gone` when it does not
    /// exist (any more), `sending` when it was already decided.
    pub fn decide(&self, session_id: &str, hold_id: &str, b: Behavior) -> Result<(), String> {
        let tx = {
            let mut g = self.inner.lock();
            let h = g
                .perm_holds
                .iter_mut()
                .find(|h| h.session_id == session_id && h.hold_id == hold_id)
                .ok_or_else(|| "gone".to_string())?;
            if h.sending {
                return Err("sending".into());
            }
            h.sending = true;
            h.tx.clone()
        };
        self.inner.changed();
        tx.send(Ctl::Decide(b)).map_err(|_| "gone".to_string())
    }

    /// S14: «Decidir en Claude»: frees the permission hook without deciding.
    pub fn release_perm(&self, session_id: &str, hold_id: &str) {
        let tx = self
            .inner
            .lock()
            .perm_holds
            .iter()
            .find(|h| h.session_id == session_id && h.hold_id == hold_id)
            .map(|h| h.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Ctl::Release(Why::Released));
        }
    }

    /// S14: called by the worker on every turn with the sessions the core shows as waiting for
    /// the user. A hold is «seen» once its session is in the list; one the core never shows is
    /// released after `unseen_ms`, and one whose session stops waiting for `PERM_GONE_MS` is too.
    pub fn reconcile_perms(&self, asking: &[String]) {
        let mut wake: Vec<Sender<Ctl>> = Vec::new();
        let mut changed = false;
        {
            let mut g = self.inner.lock();
            if g.run == RunState::Off && g.perm_holds.is_empty() && g.perm_ro.is_empty() {
                g.asking.clear();
                return;
            }
            g.asking = asking.to_vec();
            let now = Instant::now();
            for h in g.perm_holds.iter_mut() {
                if asking.iter().any(|s| *s == h.session_id) {
                    h.seen = true;
                    h.gone_since = None;
                } else if h.seen && h.gone_since.is_none() {
                    h.gone_since = Some(now);
                    wake.push(h.tx.clone());
                }
            }
            let before = g.perm_ro.len();
            for r in g.perm_ro.iter_mut() {
                if asking.iter().any(|s| *s == r.session_id) {
                    r.idle_since = None;
                } else if r.idle_since.is_none() {
                    r.idle_since = Some(now);
                }
            }
            g.perm_ro.retain(|r| r.idle_since.map_or(true, |t| t.elapsed() < Duration::from_millis(PERM_RO_IDLE_MS)));
            changed |= g.perm_ro.len() != before;
        }
        for tx in wake {
            let _ = tx.send(Ctl::Wake);
        }
        if changed {
            self.inner.changed();
        }
    }

    /// «Contestar en Claude»: frees the hook without deciding.
    pub fn release(&self, session_id: &str, tool_use_id: &str) {
        let tx = self
            .inner
            .lock()
            .holds
            .iter()
            .find(|h| h.session_id == session_id && h.tool_use_id == tool_use_id)
            .map(|h| h.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Ctl::Release(Why::Released));
        }
    }

    /// Checks the port file and pings our own listener (at most once every 2 s).
    pub fn check(&self) -> ControlStatus {
        {
            let mut g = self.inner.lock();
            if g.run == RunState::Off || g.last_check.map_or(false, |t| t.elapsed().as_millis() < CHECK_EVERY_MS) {
                drop(g);
                return self.inner.status();
            }
            g.last_check = Some(Instant::now());
        }
        let ok = self.channel_ok();
        let changed = {
            let mut g = self.inner.lock();
            let next = if ok { RunState::Active } else { RunState::Down };
            let changed = g.run != next && g.run != RunState::Off;
            if changed {
                g.run = next;
            }
            changed
        };
        if changed {
            log(&format!("control: channel {}", if ok { "up" } else { "down" }));
            self.inner.changed();
        }
        self.inner.status()
    }

    fn channel_ok(&self) -> bool {
        let Some(pf) = control::read_port_file(&self.inner.paths.port_file) else { return false };
        if pf.pid != std::process::id() || pf.nonce != self.inner.nonce {
            return false;
        }
        let Ok(mut s) = control::connect(pf.port) else { return false };
        let _ = s.set_read_timeout(Some(Duration::from_millis(500)));
        let ping = Request::Ping { v: PROTOCOL_V, nonce: self.inner.nonce.clone() };
        if control::write_line(&mut s, &ping).is_err() {
            return false;
        }
        let mut r = BufReader::new(s);
        matches!(
            control::read_line_bounded(&mut r, MAX_LINE).ok().flatten().and_then(|l| serde_json::from_str::<Reply>(&l).ok()),
            Some(Reply::Pong)
        )
    }

    /// «Reintentar canal»: opens the listener and the port file again.
    pub fn retry(&self) -> ControlStatus {
        if self.inner.lock().run != RunState::Off {
            match start_listener(&self.inner) {
                Ok(()) => log("control: channel restarted"),
                Err(e) => {
                    log(&format!("control: channel not started ({:?})", e.kind()));
                    self.inner.lock().run = RunState::Down;
                }
            }
            self.inner.changed();
        }
        self.inner.status()
    }
}

fn release_all(inner: &Inner) {
    let txs: Vec<Sender<Ctl>> = {
        let g = inner.lock();
        g.holds.iter().map(|h| h.tx.clone()).chain(g.perm_holds.iter().map(|h| h.tx.clone())).collect()
    };
    for tx in txs {
        let _ = tx.send(Ctl::Release(Why::Off));
    }
}

// ---------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------

#[tauri::command]
pub fn get_control_status(host: State<'_, ControlHost>) -> ControlStatus {
    host.status()
}

#[tauri::command]
pub async fn control_preview(host: State<'_, ControlHost>) -> Result<Preview, OptinError> {
    host.preview()
}

#[tauri::command]
pub async fn control_enable(host: State<'_, ControlHost>) -> Result<ControlStatus, OptinError> {
    host.enable()
}

#[tauri::command]
pub async fn control_undo_preview(host: State<'_, ControlHost>) -> Result<UndoVariant, OptinError> {
    host.undo_preview()
}

#[tauri::command]
pub async fn control_undo(host: State<'_, ControlHost>) -> Result<UndoOutcome, OptinError> {
    host.undo()
}

#[tauri::command]
pub fn control_answer(
    app: AppHandle,
    host: State<'_, ControlHost>,
    session_id: String,
    tool_use_id: String,
    picks: Vec<Vec<usize>>,
) -> Result<(), String> {
    host.answer(&session_id, &tool_use_id, &picks)?;
    crate::usage::mark(
        &app,
        UsageEvent::Action { what: Action::Answer, session: Some(session_id).filter(|s| safe_id(s)), tab: None },
    );
    Ok(())
}

/// S14: one tap on «Aprobar» or «Rechazar». An error when the hold is gone or already decided
/// (nothing is sent and nothing is logged as used).
#[tauri::command]
pub fn control_decide(
    app: AppHandle,
    host: State<'_, ControlHost>,
    session_id: String,
    hold_id: String,
    allow: bool,
) -> Result<(), String> {
    let b = if allow { Behavior::Allow } else { Behavior::Deny };
    host.decide(&session_id, &hold_id, b)?;
    crate::usage::mark(
        &app,
        UsageEvent::Action {
            what: if allow { Action::Approve } else { Action::Reject },
            session: Some(session_id).filter(|s| safe_id(s)),
            tab: None,
        },
    );
    Ok(())
}

/// S14: «Decidir en Claude» on a permission.
#[tauri::command]
pub fn control_release_perm(host: State<'_, ControlHost>, session_id: String, hold_id: String) {
    host.release_perm(&session_id, &hold_id);
}

#[tauri::command]
pub fn control_release(host: State<'_, ControlHost>, session_id: String, tool_use_id: String) {
    host.release(&session_id, &tool_use_id);
}

#[tauri::command]
pub async fn control_check(host: State<'_, ControlHost>) -> Result<ControlStatus, String> {
    Ok(host.check())
}

#[tauri::command]
pub async fn control_retry(host: State<'_, ControlHost>) -> Result<ControlStatus, String> {
    Ok(host.retry())
}

/// Removes the managed host on exit (releases the holds and deletes the port file).
pub fn shutdown_on_exit(app: &AppHandle) {
    if let Some(h) = app.try_state::<ControlHost>() {
        h.shutdown();
    }
}

/// `agent-office.exe --ao-control-cleanup` (AC163): undoes the control without a window.
/// 0 when done or when there was nothing to undo; 1 when the file is locked or broken
/// (nothing is written then).
pub fn cleanup_cli(claude_dir: &Path) -> i32 {
    let exe = std::env::current_exe().unwrap_or_default();
    let paths = OptinPaths::from_env(claude_dir, &exe);
    match optin::undo(&paths) {
        Ok(out) => {
            let _ = std::fs::remove_file(&paths.port_file);
            log(&format!("control: cleanup {:?}", out.variant));
            0
        }
        Err(e) => {
            log(&format!("control: cleanup failed ({})", match e {
                OptinError::Broken { .. } => "broken",
                OptinError::Locked => "locked",
                OptinError::Shape { .. } => "shape",
                OptinError::Io { .. } => "io",
            }));
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_core::control::{read_line_bounded, write_line, AskOption};

    fn q(question: &str, multi: bool, labels: &[&str]) -> AskQuestion {
        AskQuestion {
            question: question.into(),
            header: None,
            multi_select: multi,
            options: labels.iter().map(|l| AskOption { label: (*l).into(), description: None }).collect(),
        }
    }

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    /// A temporary folder removed on drop (no extra crates).
    struct Tmp(std::path::PathBuf);

    impl Tmp {
        fn new() -> Tmp {
            let p = std::env::temp_dir().join(format!("ao-control-test-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct T {
        host: ControlHost,
        _dir: Tmp,
        events: Arc<AtomicUsize>,
    }

    /// An active host with the real listener on an ephemeral loopback port.
    fn host(hold_ms: u64, unseen_ms: u64) -> T {
        host_told(hold_ms, unseen_ms, |_| {})
    }

    /// The same, with what the window does with each change.
    fn host_told(hold_ms: u64, unseen_ms: u64, tell: fn(&ControlStatus)) -> T {
        let dir = Tmp::new();
        let claude = dir.path().join("claude");
        std::fs::create_dir_all(&claude).unwrap();
        let paths = OptinPaths::resolve(&claude, None, Some(&dir.path().join("local")), Path::new("C:\\fake\\agent-office.exe"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        optin::enable(&paths, 1).unwrap();
        let events = Arc::new(AtomicUsize::new(0));
        let ev = events.clone();
        let host = ControlHost::with(paths, 120, false, hold_ms, unseen_ms, Box::new(move |s| {
            tell(s);
            ev.fetch_add(1, Ordering::SeqCst);
        }));
        T { host, _dir: dir, events }
    }

    fn port(t: &T) -> PortFile {
        control::read_port_file(&t.host.inner.paths.port_file).expect("port file")
    }

    fn ask(pf: &PortFile, nonce: &str, session: &str, tool: &str, qs: Vec<AskQuestion>) -> (TcpStream, BufReader<TcpStream>) {
        let s = control::connect(pf.port).unwrap();
        let mut w = s.try_clone().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let req = Request::Ask { v: 1, nonce: nonce.into(), session_id: session.into(), tool_use_id: tool.into(), questions: qs };
        write_line(&mut w, &req).unwrap();
        (w, BufReader::new(s))
    }

    fn next(r: &mut BufReader<TcpStream>) -> Option<Reply> {
        read_line_bounded(r, MAX_LINE).ok().flatten().and_then(|l| serde_json::from_str(&l).ok())
    }

    fn wait_for(mut f: impl FnMut() -> bool) -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(10) {
            if f() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    #[test]
    fn control_timeout_clamped() {
        for (v, want, bad) in [(5, 15, true), (900, 600, true), (120, 120, false)] {
            let mut cfg = Config::default();
            cfg.control_timeout_seconds = serde_json::json!(v);
            let (s, invalid) = cfg.control_timeout_s();
            assert_eq!((s, invalid), (want, bad));
            let h = ControlHost::with(
                OptinPaths::resolve(Path::new("C:\\nope"), None, Some(Path::new("C:\\nope")), Path::new("x")),
                s,
                invalid,
                s as u64 * 1000,
                1,
                Box::new(|_| {}),
            );
            assert_eq!(h.status().timeout_sec, want, "the UI shows the same value the Hold carries");
        }
        let mut cfg = Config::default();
        cfg.control_timeout_seconds = serde_json::json!("abc");
        assert_eq!(cfg.control_timeout_s(), (120, true));
    }

    #[test]
    fn control_off_has_no_listener_and_no_port_file() {
        let dir = Tmp::new();
        let paths = OptinPaths::resolve(&dir.path().join("c"), None, Some(&dir.path().join("l")), Path::new("x"));
        let h = ControlHost::with(paths.clone(), 120, false, 120_000, 5000, Box::new(|_| {}));
        assert_eq!(h.status().state, RunState::Off);
        assert!(!paths.port_file.exists() && !paths.state.exists());
        assert!(h.inner.lock().port.is_none());
    }

    /// The control was on, and `settings.json` cannot be read when the app opens.
    fn unreadable(broken: &[u8]) -> (Tmp, OptinPaths, Vec<u8>, ControlHost) {
        let dir = Tmp::new();
        let claude = dir.path().join("claude");
        std::fs::create_dir_all(&claude).unwrap();
        let paths = OptinPaths::resolve(&claude, None, Some(&dir.path().join("local")), Path::new("C:\\fake\\agent-office.exe"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        optin::enable(&paths, 7).unwrap();
        let good = std::fs::read(&paths.settings).unwrap();
        std::fs::write(&paths.settings, broken).unwrap();
        let host = ControlHost::with(paths.clone(), 120, false, 10_000, 5000, Box::new(|_| {}));
        (dir, paths, good, host)
    }

    #[test]
    fn control_unreadable_settings_wait_and_come_back() {
        let half = br#"{"hooks": {"#;
        let (_dir, paths, good, h) = unreadable(half);
        let st = h.status();
        assert_eq!((st.state, st.note.as_deref()), (RunState::Off, Some("unreadable")));
        assert!(paths.state.exists(), "the state is kept");
        assert!(!h.resume(), "still broken");
        assert_eq!(h.status().note.as_deref(), Some("unreadable"));
        assert_eq!(std::fs::read(&paths.settings).unwrap(), half, "nothing is written");
        std::fs::write(&paths.settings, &good).unwrap();
        assert!(h.resume());
        let st = h.status();
        assert_eq!((st.state, st.note, st.activated_at), (RunState::Active, None, 7));
        assert_eq!(st.hook_exe.as_deref(), Some("C:\\fake\\agent-office.exe"));
        assert!(h.channel_ok(), "it listens");
        assert!(!h.resume(), "only once");
        assert_eq!(std::fs::read(&paths.settings).unwrap(), good, "nothing is written");
        h.shutdown();
    }

    #[test]
    fn control_unreadable_settings_without_hooks_in_the_end() {
        let (_dir, paths, _, h) = unreadable(b"");
        assert_eq!(h.status().note.as_deref(), Some("unreadable"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        assert!(h.resume());
        assert_eq!((h.status().state, h.status().note.as_deref()), (RunState::Off, Some("state-without-hooks")));
        assert!(!paths.state.exists() && !paths.port_file.exists());
    }

    /// The worker calls it on every turn.
    #[test]
    fn control_retry_reads_a_good_file_again() {
        let (_dir, paths, good, h) = unreadable(b"{");
        std::fs::write(&paths.settings, &good).unwrap();
        h.retry_settings();
        assert_eq!((h.status().state, h.status().note), (RunState::Active, None));
        h.shutdown();
    }

    #[test]
    fn control_retry_waits_for_its_time() {
        let (_dir, paths, good, h) = unreadable(b"{");
        let first = Instant::now();
        let at = |ms: u128| first + Duration::from_millis(ms as u64);
        h.retry_settings_at(first);
        std::fs::write(&paths.settings, &good).unwrap();
        h.retry_settings_at(at(SETTINGS_RETRY_MS - 1));
        assert_eq!(h.status().note.as_deref(), Some("unreadable"), "too early to read it again");
        h.retry_settings_at(at(SETTINGS_RETRY_MS));
        assert_eq!((h.status().state, h.status().note), (RunState::Active, None));
        h.shutdown();
    }

    /// Who never turned the control on is not told of a pause.
    #[test]
    fn control_unreadable_settings_without_a_trace_of_ours_say_nothing() {
        let (_dir, paths, good, first) = unreadable(b"{");
        drop(first);
        let open = || ControlHost::with(paths.clone(), 120, false, 10_000, 5000, Box::new(|_| {}));
        std::fs::remove_file(&paths.state).unwrap();
        let h = open();
        assert_eq!((h.status().state, h.status().note), (RunState::Off, None));
        std::fs::write(&paths.settings, &good).unwrap();
        h.retry_settings();
        assert_eq!(h.status().state, RunState::Off, "it does not look again");
        // half of the file, with the mark of our hooks
        std::fs::write(&paths.settings, &good[..good.len() - 4]).unwrap();
        assert_eq!(open().status().note.as_deref(), Some("unreadable"));
    }

    /// The state names the `settings.json` of another folder: nothing of that control is deleted.
    #[test]
    fn control_state_of_another_file_is_kept() {
        for here in [&b"{}\n"[..], b"{"] {
            let (dir, paths, good, first) = unreadable(b"{");
            drop(first);
            std::fs::write(&paths.settings, &good).unwrap();
            std::fs::write(&paths.port_file, b"{}").unwrap();
            let state = std::fs::read(&paths.state).unwrap();
            let other = dir.path().join("other");
            std::fs::create_dir_all(&other).unwrap();
            let looked = OptinPaths::resolve(&other, None, Some(&dir.path().join("local")), Path::new("C:\\fake\\agent-office.exe"));
            assert_eq!(looked.state, paths.state);
            std::fs::write(&looked.settings, here).unwrap();
            let h = ControlHost::with(looked, 120, false, 10_000, 5000, Box::new(|_| {}));
            assert_eq!((h.status().state, h.status().note), (RunState::Off, None));
            assert_eq!(std::fs::read(&paths.state).unwrap(), state);
            assert!(paths.port_file.exists());
            assert_eq!(optin::undo(&paths).unwrap().variant, UndoVariant::Exact, "it can still be undone");
        }
    }

    /// «Activar» while it waits does not fail with «ya tiene hooks».
    #[test]
    fn control_enable_while_it_waits() {
        let (_dir, paths, good, h) = unreadable(b"{");
        assert!(matches!(h.enable(), Err(OptinError::Broken { .. })));
        assert!(paths.state.exists());
        std::fs::write(&paths.settings, &good).unwrap();
        assert_eq!(h.enable().unwrap().state, RunState::Active);
        assert_eq!(std::fs::read(&paths.settings).unwrap(), good);
        h.shutdown();
    }

    #[cfg(windows)]
    #[test]
    fn control_locked_settings_are_unreadable() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_dir, paths, good, first) = unreadable(b"{");
        drop(first);
        std::fs::write(&paths.settings, &good).unwrap();
        let lock = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&paths.settings).unwrap();
        let h = ControlHost::with(paths.clone(), 120, false, 10_000, 5000, Box::new(|_| {}));
        assert_eq!((h.status().state, h.status().note.as_deref()), (RunState::Off, Some("unreadable")));
        assert!(paths.state.exists());
        drop(lock);
        assert!(h.resume());
        assert_eq!(h.status().state, RunState::Active);
        h.shutdown();
    }

    #[test]
    fn control_hold_answer_and_release() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        assert_eq!(t.host.status().state, RunState::Active);
        let qs = vec![q("A", false, &["x", "y", "z"]), q("B", true, &["p", "q"])];
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_1", qs);
        assert_eq!(next(&mut r), Some(Reply::Hold { ms: 10_000 }));
        assert!(wait_for(|| t.host.status().holds.len() == 1));
        let st = t.host.status();
        assert_eq!((st.holds[0].session_id.as_str(), st.holds[0].questions.len()), ("s-1", 2));
        // bad picks are refused by the host and keep the hold
        assert!(t.host.answer("s-1", "toolu_1", &[vec![1]]).is_err());
        assert!(t.host.answer("s-1", "toolu_1", &[vec![9], vec![0]]).is_err());
        assert!(t.host.answer("s-1", "nope", &[vec![1], vec![0]]).is_err());
        t.host.answer("s-1", "toolu_1", &[vec![1], vec![1, 0]]).unwrap();
        match next(&mut r) {
            Some(Reply::Answer { answers }) => {
                assert_eq!(answers.get("A").map(String::as_str), Some("y"));
                assert_eq!(answers.get("B").map(String::as_str), Some("p, q"));
            }
            other => panic!("{other:?}"),
        }
        assert!(wait_for(|| t.host.status().holds.is_empty()));
        assert!(t.host.status().read_only.is_empty());
        // «Contestar en Claude»
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_2", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r), Some(Reply::Hold { .. })));
        assert!(wait_for(|| t.host.status().holds.len() == 1));
        t.host.release("s-1", "toolu_2");
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().holds.is_empty()));
        assert_eq!(t.host.status().read_only, vec![RoView { session_id: "s-1".into(), tool_use_id: "toolu_2".into(), reason: "released".into() }]);
        assert!(t.events.load(Ordering::SeqCst) > 0);
    }

    /// A `perm` line whose input has `levels` levels of `open`…`close` around a null.
    fn deep_perm(nonce: &str, levels: usize, open: &str, close: &str) -> String {
        let input = format!("{}null{}", open.repeat(levels), close.repeat(levels));
        format!(r#"{{"kind":"perm","v":1,"nonce":"{nonce}","sessionId":"s-1","toolName":"mcp__x__y","toolInput":{input}}}"#)
    }

    /// The part of the next test that runs in its own process: a stack overflow ends the whole process.
    #[test]
    fn control_deep_perm_child() {
        if std::env::var_os("AO_DEEP_PERM").is_none() {
            return;
        }
        // what the window gets is serialized in the same thread
        let t = host_told(60_000, 60_000, |s| assert!(serde_json::to_string(s).is_ok()));
        let pf = port(&t);
        for (open, close) in [("[", "]"), (r#"{"a":"#, "}")] {
            let parses = |levels: &usize| serde_json::from_str::<Request>(&deep_perm(&pf.nonce, *levels, open, close)).is_ok();
            let most = (1..200).take_while(parses).last().unwrap();
            assert!(most > 100, "{most}");
            // not ours: it is read before the nonce is looked at
            let mut s = control::connect(pf.port).unwrap();
            s.write_all(format!("{}\n", deep_perm("nope", most, open, close)).as_bytes()).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
            assert_eq!(next(&mut BufReader::new(s)), None);
            // ours: held, shown, decided and dropped
            let mut s = control::connect(pf.port).unwrap();
            s.write_all(format!("{}\n", deep_perm(&pf.nonce, most, open, close)).as_bytes()).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
            let mut r = BufReader::new(s);
            assert!(matches!(next(&mut r), Some(Reply::Held { .. })));
            assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
            let id = t.host.status().perm_holds[0].hold_id.clone();
            t.host.decide("s-1", &id, Behavior::Allow).unwrap();
            assert_eq!(next(&mut r), Some(Reply::Decide { behavior: Behavior::Allow }));
            assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        }
        println!("deep perm survived");
    }

    #[test]
    fn control_deepest_perm_does_not_end_the_app() {
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "control::tests::control_deep_perm_child", "--nocapture"])
            .env("AO_DEEP_PERM", "1")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("deep perm survived"), "{:?}\n{said}\n{}", out.status, String::from_utf8_lossy(&out.stderr));
    }

    /// One byte now and then does not keep a connection: the limit is for the whole first line.
    #[test]
    fn control_first_line_has_one_limit() {
        let t = host(10_000, 5000);
        let mut s = control::connect(port(&t).port).unwrap();
        s.set_read_timeout(Some(Duration::from_millis(FIRST_LINE_MS / 10))).unwrap();
        let started = Instant::now();
        let closed = loop {
            let sent = s.write_all(b" ");
            let got = s.read(&mut [0u8; 1]);
            let waits = |e: &std::io::Error| matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut);
            if sent.is_err() || !got.as_ref().is_err_and(waits) {
                break true;
            }
            if started.elapsed() > Duration::from_millis(FIRST_LINE_MS * 5) {
                break false;
            }
        };
        assert!(closed, "still open after {:?}", started.elapsed());
        assert!(wait_for(|| t.host.inner.conns.load(Ordering::SeqCst) == 0));
    }

    #[test]
    fn control_hold_release_on_timeout() {
        let t = host(300, 5000);
        let pf = port(&t);
        let started = Instant::now();
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert_eq!(next(&mut r), Some(Reply::Hold { ms: 300 }));
        assert_eq!(next(&mut r), Some(Reply::Release));
        let ms = started.elapsed().as_millis();
        assert!((250..1500).contains(&ms), "{ms}");
        assert!(wait_for(|| t.host.status().holds.is_empty()));
        assert_eq!(t.host.status().read_only[0].reason, "timeout");
    }

    #[test]
    fn control_duplicate_tool_use_released() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w1, mut r1) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r1), Some(Reply::Hold { .. })));
        assert!(wait_for(|| t.host.status().holds.len() == 1));
        let (_w2, mut r2) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert_eq!(next(&mut r2), Some(Reply::Release), "the second one is freed at once");
        assert_eq!(t.host.status().holds.len(), 1, "the first one stays");
    }

    #[test]
    fn control_unmatched_hold_released() {
        let t = host(10_000, 200);
        let pf = port(&t);
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r), Some(Reply::Hold { .. })));
        // the core never shows it: released after the unseen wait
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().holds.is_empty()));
        // one that the core does show stays, and is freed when it stops being pending
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_2", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r), Some(Reply::Hold { .. })));
        t.host.reconcile(&[("s-1".into(), "toolu_2".into())]);
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(t.host.status().holds.len(), 1);
        t.host.reconcile(&[]);
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().holds.is_empty()));
    }

    #[test]
    fn control_hook_death_frees_the_hold() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r), Some(Reply::Hold { .. })));
        assert!(wait_for(|| t.host.status().holds.len() == 1));
        drop(r);
        // The peer may already be torn down after `drop(r)` (NotConnected, os error 10057).
        let _ = w.shutdown(std::net::Shutdown::Both);
        drop(w);
        assert!(wait_for(|| t.host.status().holds.is_empty()), "EOF is noticed at once");
        assert_eq!(t.host.status().read_only[0].reason, "gone");
    }

    #[test]
    fn control_unanswerable_format_is_released_with_its_reason() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w, mut r) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"]), q("A", false, &["y"])]);
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(t.host.status().holds.is_empty());
        assert_eq!(t.host.status().read_only[0].reason, "format");
    }

    #[test]
    fn control_bad_request_logged() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let mut s = control::connect(pf.port).unwrap();
        s.write_all(b"hola\n").unwrap();
        assert!(wait_for(|| t.host.inner.bad_requests.load(Ordering::SeqCst) == 1));
        // no newline, then closed
        let mut s2 = control::connect(pf.port).unwrap();
        s2.write_all(b"hola").unwrap();
        drop(s2);
        assert!(wait_for(|| t.host.inner.bad_requests.load(Ordering::SeqCst) == 2));
        let _ = s.flush();
        assert!(t.host.status().holds.is_empty());
    }

    #[test]
    fn control_nonce_mismatch_ignored() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w1, mut r1) = ask(&pf, &pf.nonce, "s-1", "toolu_1", vec![q("A", false, &["x"])]);
        assert!(matches!(next(&mut r1), Some(Reply::Hold { .. })));
        assert!(wait_for(|| t.host.status().holds.len() == 1));
        let (_w2, mut r2) = ask(&pf, "equivocado", "s-2", "toolu_9", vec![q("A", false, &["x"])]);
        assert_eq!(next(&mut r2), None, "closed without a reply");
        assert!(wait_for(|| t.host.inner.bad_requests.load(Ordering::SeqCst) == 1));
        let st = t.host.status();
        assert_eq!(st.holds.len(), 1, "no new hold and the other one is intact");
        assert_eq!(st.holds[0].tool_use_id, "toolu_1");
        // bad ids are refused the same way
        let (_w3, mut r3) = ask(&pf, &pf.nonce, "s 3", "toolu_8", vec![q("A", false, &["x"])]);
        assert_eq!(next(&mut r3), None);
        assert_eq!(t.host.status().holds.len(), 1);
    }

    #[test]
    fn control_shutdown_releases_all() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let mut reads = Vec::new();
        for i in 0..2 {
            let (w, mut r) = ask(&pf, &pf.nonce, "s-1", &format!("toolu_{i}"), vec![q("A", false, &["x"])]);
            assert!(matches!(next(&mut r), Some(Reply::Hold { .. })));
            reads.push((w, r));
        }
        assert!(wait_for(|| t.host.status().holds.len() == 2));
        t.host.shutdown();
        for (_w, r) in reads.iter_mut() {
            assert_eq!(next(r), Some(Reply::Release));
        }
        assert!(t.host.status().holds.is_empty());
        assert!(!t.host.inner.paths.port_file.exists(), "the port file goes away");
        assert!(control::connect(pf.port).is_err(), "nobody listens any more");
    }

    #[test]
    fn control_check_and_retry_follow_the_port_file() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        assert_eq!(t.host.check().state, RunState::Active);
        std::fs::remove_file(&t.host.inner.paths.port_file).unwrap();
        // rate limit: the answer is cached for 2 s
        assert_eq!(t.host.check().state, RunState::Active);
        t.host.inner.lock().last_check = None;
        assert_eq!(t.host.check().state, RunState::Down);
        let st = t.host.retry();
        assert_eq!(st.state, RunState::Active);
        let pf2 = port(&t);
        assert_ne!(pf2.port, 0);
        let _ = pf;
        t.host.inner.lock().last_check = None;
        assert_eq!(t.host.check().state, RunState::Active);
    }

    #[test]
    fn control_pong_for_the_ping_of_our_own() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let mut s = control::connect(pf.port).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        write_line(&mut s, &Request::Ping { v: 1, nonce: pf.nonce.clone() }).unwrap();
        let mut line = String::new();
        BufReader::new(s).read_line(&mut line).unwrap();
        assert_eq!(serde_json::from_str::<Reply>(line.trim()).unwrap(), Reply::Pong);
    }

    #[test]
    fn control_listens_on_loopback_only() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let port = pf.port;
        // reachable on 127.0.0.1
        assert!(control::connect(port).is_ok());
        let g = t.host.inner.lock();
        assert!(g.port == Some(port));
    }
}

/// S14: permission holds (the `perm` / `held` / `decide` lines), with the real listener.
#[cfg(test)]
mod perm_tests {
    use super::*;
    use office_core::control::{read_line_bounded, write_line};
    use serde_json::json;

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    struct Tmp(std::path::PathBuf);

    impl Tmp {
        fn new() -> Tmp {
            let p = std::env::temp_dir().join(format!("ao-perm-test-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct T {
        host: ControlHost,
        _dir: Tmp,
    }

    fn host(hold_ms: u64, unseen_ms: u64) -> T {
        let dir = Tmp::new();
        let claude = dir.0.join("claude");
        std::fs::create_dir_all(&claude).unwrap();
        let paths = OptinPaths::resolve(&claude, None, Some(&dir.0.join("local")), Path::new("C:\\fake\\agent-office.exe"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        optin::enable(&paths, 1).unwrap();
        let host = ControlHost::with(paths, 120, false, hold_ms, unseen_ms, Box::new(|_| {}));
        T { host, _dir: dir }
    }

    fn port(t: &T) -> PortFileExt {
        control::read_port_file_ext(&t.host.inner.paths.port_file).expect("port file with snonce")
    }

    fn perm_req(nonce: &str, session: &str, tool: &str, input: Value, too_long: bool) -> Request {
        Request::Perm {
            v: 1,
            nonce: nonce.into(),
            session_id: session.into(),
            agent_id: None,
            agent_type: None,
            tool_name: tool.into(),
            tool_input: input,
            too_long,
        }
    }

    fn send(pf: &PortFileExt, req: &Request) -> (TcpStream, BufReader<TcpStream>) {
        let s = control::connect(pf.port).unwrap();
        let mut w = s.try_clone().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write_line(&mut w, req).unwrap();
        (w, BufReader::new(s))
    }

    fn perm(pf: &PortFileExt, session: &str, tool: &str, input: Value) -> (TcpStream, BufReader<TcpStream>) {
        send(pf, &perm_req(&pf.nonce, session, tool, input, false))
    }

    fn next(r: &mut BufReader<TcpStream>) -> Option<Reply> {
        read_line_bounded(r, MAX_LINE).ok().flatten().and_then(|l| serde_json::from_str(&l).ok())
    }

    fn wait_for(mut f: impl FnMut() -> bool) -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(10) {
            if f() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    fn held(r: &mut BufReader<TcpStream>) {
        assert!(matches!(next(r), Some(Reply::Held { .. })));
    }

    fn hold_id(t: &T, i: usize) -> String {
        t.host.status().perm_holds[i].hold_id.clone()
    }

    #[test]
    fn perm_hold_allow_and_deny() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let input = json!({ "command": "echo hola", "description": "d" });
        let (_w, mut r) = perm(&pf, "s-1", "Bash", input.clone());
        match next(&mut r) {
            Some(Reply::Held { ms, proof }) => assert_eq!((ms, proof), (10_000, pf.snonce.clone())),
            other => panic!("{other:?}"),
        }
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        let st = t.host.status();
        let h = &st.perm_holds[0];
        assert_eq!((h.session_id.as_str(), h.tool_name.as_str(), h.sending), ("s-1", "Bash", false));
        assert_eq!(h.tool_input, input);
        assert!(h.hold_id.starts_with("perm-") && h.deadline > h.created_at);
        assert!(st.holds.is_empty(), "questions and permissions are apart");
        // wrong session or hold id: nothing happens and the hold stays
        assert!(t.host.decide("s-2", &h.hold_id, Behavior::Allow).is_err());
        assert!(t.host.decide("s-1", "perm-999", Behavior::Allow).is_err());
        assert_eq!(t.host.status().perm_holds.len(), 1);
        t.host.decide("s-1", &h.hold_id, Behavior::Allow).unwrap();
        assert_eq!(next(&mut r), Some(Reply::Decide { behavior: Behavior::Allow }));
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert!(t.host.status().perm_read_only.is_empty(), "a decision leaves no read-only reason");
        // reject
        let (_w, mut r) = perm(&pf, "s-1", "Bash", input);
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        let id = hold_id(&t, 0);
        t.host.decide("s-1", &id, Behavior::Deny).unwrap();
        assert_eq!(next(&mut r), Some(Reply::Decide { behavior: Behavior::Deny }));
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
    }

    #[test]
    fn perm_held_carries_the_proof() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        assert_ne!(pf.snonce, pf.nonce);
        assert_eq!(pf.snonce.len(), 16);
        let (_w, mut r) = perm(&pf, "s-1", "Write", json!({}));
        match next(&mut r) {
            Some(Reply::Held { proof, .. }) => assert_eq!(proof, pf.snonce),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn perm_port_file_has_snonce() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        assert_eq!(pf.pid, std::process::id());
        // the reader of S13 still reads the same file
        let old: Option<PortFile> = control::read_port_file(&t.host.inner.paths.port_file);
        assert_eq!(old, Some(PortFile { v: 1, port: pf.port, pid: pf.pid, nonce: pf.nonce.clone() }));
        t.host.shutdown();
        assert!(!t.host.inner.paths.port_file.exists());
    }

    #[test]
    fn perm_release_timeout_and_reasons() {
        // timeout
        let t = host(300, 5000);
        let pf = port(&t);
        let started = Instant::now();
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        assert!(matches!(next(&mut r), Some(Reply::Held { ms: 300, .. })));
        assert_eq!(next(&mut r), Some(Reply::Release));
        let ms = started.elapsed().as_millis();
        assert!((250..1500).contains(&ms), "{ms}");
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert_eq!(t.host.status().perm_read_only[0].reason, "timeout");
        // «Decidir en Claude»
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        let id = hold_id(&t, 0);
        t.host.release_perm("s-1", &id);
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        let ro = t.host.status().perm_read_only;
        assert_eq!((ro[0].session_id.as_str(), ro[0].reason.as_str(), ro[0].hold_id.as_str()), ("s-1", "released", id.as_str()));
        // the hook dies (Claude killed it because the user decided there)
        let (w, mut r) = perm(&pf, "s-2", "Bash", json!({}));
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        drop(r);
        // closing the first handle may already tear the connection down: NotConnected is fine here
        let _ = w.shutdown(std::net::Shutdown::Both);
        drop(w);
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert!(t.host.status().perm_read_only.iter().any(|r| r.session_id == "s-2" && r.reason == "gone"));
    }

    #[test]
    fn perm_unseen_released() {
        let t = host(10_000, 200);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r);
        assert_eq!(next(&mut r), Some(Reply::Release), "the core never shows it waiting");
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert_eq!(t.host.status().perm_read_only[0].reason, "gone");
        // one the core shows waiting stays
        t.host.reconcile_perms(&["s-2".to_string()]);
        let (_w, mut r) = perm(&pf, "s-2", "Bash", json!({}));
        held(&mut r);
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(t.host.status().perm_holds.len(), 1);
    }

    #[test]
    fn perm_gone_is_debounced() {
        let t = host(30_000, 5000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        t.host.reconcile_perms(&["s-1".to_string()]);
        // a flicker of the registry does not release
        t.host.reconcile_perms(&[]);
        std::thread::sleep(Duration::from_millis(400));
        t.host.reconcile_perms(&["s-1".to_string()]);
        std::thread::sleep(Duration::from_millis(1400));
        assert_eq!(t.host.status().perm_holds.len(), 1, "it came back in time");
        // really gone: released 1.5 s after the session stopped waiting, without more calls
        let t0 = Instant::now();
        t.host.reconcile_perms(&[]);
        assert_eq!(next(&mut r), Some(Reply::Release));
        let ms = t0.elapsed().as_millis();
        assert!((1400..3000).contains(&ms), "{ms}");
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert_eq!(t.host.status().perm_read_only[0].reason, "gone");
    }

    #[test]
    fn perm_too_long_released_with_reason() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w, mut r) = send(&pf, &perm_req(&pf.nonce, "s-1", "Write", Value::Null, true));
        assert_eq!(next(&mut r), Some(Reply::Release));
        let st = t.host.status();
        assert!(st.perm_holds.is_empty());
        assert_eq!((st.perm_read_only[0].session_id.as_str(), st.perm_read_only[0].reason.as_str()), ("s-1", "toolong"));
    }

    #[test]
    fn perm_bad_requests_logged() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w1, mut r1) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r1);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        let bad = |t: &T, n: usize| assert!(wait_for(|| t.host.inner.bad_requests.load(Ordering::SeqCst) == n));
        // (2) a wrong nonce
        let (_w, mut r) = send(&pf, &perm_req("equivocado", "s-2", "Bash", json!({}), false));
        assert_eq!(next(&mut r), None);
        bad(&t, 1);
        // (3) no toolName
        let mut s = control::connect(pf.port).unwrap();
        s.write_all(format!("{{\"kind\":\"perm\",\"v\":1,\"nonce\":\"{}\",\"sessionId\":\"s-3\",\"toolInput\":{{}}}}\n", pf.nonce).as_bytes()).unwrap();
        bad(&t, 2);
        // an empty tool name, a name that is too long
        let (_w, mut r) = perm(&pf, "s-3", "  ", json!({}));
        assert_eq!(next(&mut r), None);
        bad(&t, 3);
        let (_w, mut r) = perm(&pf, "s-3", &"x".repeat(201), json!({}));
        assert_eq!(next(&mut r), None);
        bad(&t, 4);
        // (4) a sessionId of 300 characters, a bad agent id
        let (_w, mut r) = perm(&pf, &"a".repeat(300), "Bash", json!({}));
        assert_eq!(next(&mut r), None);
        bad(&t, 5);
        let mut req = perm_req(&pf.nonce, "s-4", "Bash", json!({}), false);
        if let Request::Perm { agent_id, .. } = &mut req {
            *agent_id = Some("a b".into());
        }
        let (_w, mut r) = send(&pf, &req);
        assert_eq!(next(&mut r), None);
        bad(&t, 6);
        // hola
        let mut s2 = control::connect(pf.port).unwrap();
        s2.write_all(b"hola\n").unwrap();
        bad(&t, 7);
        let _ = s.flush();
        let st = t.host.status();
        assert_eq!(st.perm_holds.len(), 1, "no new hold and the other one is intact");
        assert_eq!(st.perm_holds[0].session_id, "s-1");
    }

    #[test]
    fn perm_many_holds_and_double_decide() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let mut keep = Vec::new();
        for i in 0..2 {
            let (w, mut r) = perm(&pf, "s-1", "Bash", json!({ "i": i }));
            held(&mut r);
            keep.push((w, r));
        }
        assert!(wait_for(|| t.host.status().perm_holds.len() == 2));
        let (a, b) = (hold_id(&t, 0), hold_id(&t, 1));
        assert_ne!(a, b);
        // only the one that was named is decided; the second tap on it is refused
        t.host.decide("s-1", &a, Behavior::Allow).unwrap();
        assert!(t.host.decide("s-1", &a, Behavior::Allow).is_err());
        assert_eq!(next(&mut keep[0].1), Some(Reply::Decide { behavior: Behavior::Allow }));
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        assert!(t.host.decide("s-1", &a, Behavior::Deny).is_err(), "an already decided hold gives an error");
        let st = t.host.status();
        assert_eq!((st.perm_holds[0].hold_id.as_str(), st.perm_holds[0].tool_input.clone()), (b.as_str(), json!({ "i": 1 })));
        t.host.decide("s-1", &b, Behavior::Deny).unwrap();
        assert_eq!(next(&mut keep[1].1), Some(Reply::Decide { behavior: Behavior::Deny }));
        // the cap: the ninth is released at once
        let mut held_all = Vec::new();
        for i in 0..MAX_PERM_HOLDS {
            let (w, mut r) = perm(&pf, &format!("s-{i}"), "Bash", json!({}));
            held(&mut r);
            held_all.push((w, r));
        }
        assert!(wait_for(|| t.host.status().perm_holds.len() == MAX_PERM_HOLDS));
        let (_w, mut r) = perm(&pf, "s-extra", "Bash", json!({}));
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert_eq!(t.host.status().perm_holds.len(), MAX_PERM_HOLDS);
    }

    #[test]
    fn perm_shutdown_and_undo_release() {
        let t = host(10_000, 5000);
        let pf = port(&t);
        let mut reads = Vec::new();
        for i in 0..2 {
            let (w, mut r) = perm(&pf, &format!("s-{i}"), "Bash", json!({}));
            held(&mut r);
            reads.push((w, r));
        }
        assert!(wait_for(|| t.host.status().perm_holds.len() == 2));
        t.host.shutdown();
        for (_w, r) in reads.iter_mut() {
            assert_eq!(next(r), Some(Reply::Release));
        }
        assert!(t.host.status().perm_holds.is_empty());
        assert!(t.host.status().perm_read_only.is_empty(), "shutdown is not a reason the card shows");
        // (no connect check: another test may own that ephemeral port by now)
        assert!(!t.host.inner.paths.port_file.exists(), "the port file goes away");
        // undo with a hold open
        let t = host(10_000, 5000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        t.host.undo().unwrap();
        assert_eq!(next(&mut r), Some(Reply::Release));
        let st = t.host.status();
        assert_eq!(st.state, RunState::Off);
        assert!(st.perm_holds.is_empty() && st.perm_read_only.is_empty());
    }

    #[test]
    fn perm_ro_reasons_expire_when_the_session_stops_waiting() {
        let t = host(300, 5000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-1", "Bash", json!({}));
        held(&mut r);
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().perm_read_only.len() == 1));
        t.host.reconcile_perms(&["s-1".to_string()]);
        assert_eq!(t.host.status().perm_read_only.len(), 1, "kept while the session waits");
        // the session stops waiting: still there until it has been idle for a while
        t.host.reconcile_perms(&[]);
        assert_eq!(t.host.status().perm_read_only.len(), 1);
        {
            let mut g = t.host.inner.lock();
            g.perm_ro[0].idle_since = Some(Instant::now() - Duration::from_millis(PERM_RO_IDLE_MS + 100));
        }
        t.host.reconcile_perms(&[]);
        assert!(t.host.status().perm_read_only.is_empty());
    }
}

/// S14 (revision, AC183): permission holds of sessions the core never shows waiting (a
/// background subagent) are not released for being unseen.
#[cfg(test)]
mod perm_bg_tests {
    use super::*;
    use office_core::control::{read_line_bounded, write_line};
    use serde_json::json;

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    struct Tmp(std::path::PathBuf);

    impl Tmp {
        fn new() -> Tmp {
            let p = std::env::temp_dir().join(format!("ao-permbg-test-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct T {
        host: ControlHost,
        _dir: Tmp,
    }

    /// `unseen_ms` is 200 for the questions side; permissions get `None`, as in production.
    fn host(hold_ms: u64) -> T {
        let dir = Tmp::new();
        let claude = dir.0.join("claude");
        std::fs::create_dir_all(&claude).unwrap();
        let paths = OptinPaths::resolve(&claude, None, Some(&dir.0.join("local")), Path::new("C:\\fake\\agent-office.exe"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        optin::enable(&paths, 1).unwrap();
        let host = ControlHost::with_perm(paths, 120, false, hold_ms, 200, None, Box::new(|_| {}));
        T { host, _dir: dir }
    }

    fn port(t: &T) -> PortFileExt {
        control::read_port_file_ext(&t.host.inner.paths.port_file).expect("port file with snonce")
    }

    fn perm(pf: &PortFileExt, session: &str) -> (TcpStream, BufReader<TcpStream>) {
        let req = Request::Perm {
            v: 1,
            nonce: pf.nonce.clone(),
            session_id: session.into(),
            agent_id: Some("agent-1".into()),
            agent_type: Some("general-purpose".into()),
            tool_name: "Bash".into(),
            tool_input: json!({ "command": "echo bg" }),
            too_long: false,
        };
        let s = control::connect(pf.port).unwrap();
        let mut w = s.try_clone().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write_line(&mut w, &req).unwrap();
        (w, BufReader::new(s))
    }

    fn next(r: &mut BufReader<TcpStream>) -> Option<Reply> {
        read_line_bounded(r, MAX_LINE).ok().flatten().and_then(|l| serde_json::from_str(&l).ok())
    }

    fn held(r: &mut BufReader<TcpStream>) {
        assert!(matches!(next(r), Some(Reply::Held { .. })));
    }

    fn wait_for(mut f: impl FnMut() -> bool) -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(10) {
            if f() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    #[test]
    fn perm_bg_unseen_stays_held() {
        let t = host(30_000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-bg");
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        // more than 7 times `unseen_ms`, and the core never showed the session waiting
        std::thread::sleep(Duration::from_millis(1500));
        let st = t.host.status();
        assert_eq!(st.perm_holds.len(), 1, "an unseen permission hold is not released");
        assert!(st.perm_read_only.is_empty(), "and no reason is kept");
        let id = st.perm_holds[0].hold_id.clone();
        t.host.decide("s-bg", &id, Behavior::Allow).unwrap();
        assert_eq!(next(&mut r), Some(Reply::Decide { behavior: Behavior::Allow }));
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
    }

    #[test]
    fn perm_bg_ends_by_eof_timeout_release_and_shutdown() {
        // the hook dies
        let t = host(30_000);
        let pf = port(&t);
        let (w, mut r) = perm(&pf, "s-eof");
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        drop(r);
        let _ = w.shutdown(std::net::Shutdown::Both);
        drop(w);
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        // «Decidir en Claude»
        let (_w, mut r) = perm(&pf, "s-rel");
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        let id = t.host.status().perm_holds[0].hold_id.clone();
        t.host.release_perm("s-rel", &id);
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert!(t.host.status().perm_read_only.iter().any(|r| r.session_id == "s-rel" && r.reason == "released"));
        // shutdown with a hold open
        let (_w, mut r) = perm(&pf, "s-down");
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        t.host.shutdown();
        assert_eq!(next(&mut r), Some(Reply::Release));
        assert!(t.host.status().perm_holds.is_empty());
        assert!(!t.host.inner.paths.port_file.exists(), "the port file goes away");
        // the timeout
        let t = host(300);
        let pf = port(&t);
        let started = Instant::now();
        let (_w, mut r) = perm(&pf, "s-to");
        assert!(matches!(next(&mut r), Some(Reply::Held { ms: 300, .. })));
        assert_eq!(next(&mut r), Some(Reply::Release));
        let ms = started.elapsed().as_millis();
        assert!((250..=1500).contains(&ms), "{ms}");
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert_eq!(t.host.status().perm_read_only[0].reason, "timeout");
    }

    #[test]
    fn perm_bg_seen_main_still_goes_gone() {
        let t = host(30_000);
        let pf = port(&t);
        let (_w, mut r) = perm(&pf, "s-main");
        held(&mut r);
        assert!(wait_for(|| t.host.status().perm_holds.len() == 1));
        t.host.reconcile_perms(&["s-main".to_string()]);
        let t0 = Instant::now();
        t.host.reconcile_perms(&[]);
        assert_eq!(next(&mut r), Some(Reply::Release));
        let ms = t0.elapsed().as_millis();
        assert!((1400..=3000).contains(&ms), "{ms}");
        assert!(wait_for(|| t.host.status().perm_holds.is_empty()));
        assert_eq!(t.host.status().perm_read_only[0].reason, "gone");
    }
}
