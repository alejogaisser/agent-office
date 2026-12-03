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
    self, answers_for, check_answerable, AskQuestion, PortFile, Reply, Request, HOLD_UNSEEN_MS, MAX_LINE, PROTOCOL_V,
};
use office_core::optin::{self, ControlState, OptinError, OptinPaths, Preview, UndoOutcome, UndoVariant};
use office_core::usage::{safe_id, Action, UsageEvent};
use office_core::Config;
use serde::Serialize;
use std::collections::BTreeMap;
use std::io::{BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const CONN_STACK: usize = 64 * 1024;
const MAX_CONNS: usize = 16;
/// How long a client has to send its first line.
const FIRST_LINE_MS: u64 = 2000;
/// `control_check` does real work at most this often.
const CHECK_EVERY_MS: u128 = 2000;
/// Read-only reasons are kept this long once the question is gone from the core.
const RO_KEEP_MS: i64 = 60_000;
const RO_MAX: usize = 64;
const SHUTDOWN_WAIT_MS: u64 = 400;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What a connection thread is told to do with its hold.
enum Ctl {
    Answer(BTreeMap<String, String>),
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
    note: Option<String>,
    rev: u64,
    last_check: Option<Instant>,
}

struct Inner {
    paths: OptinPaths,
    timeout_s: u32,
    timeout_invalid: bool,
    /// What `hold` tells the hook, in ms (`timeout_s * 1000`; shorter only in tests).
    hold_ms: u64,
    unseen_ms: u64,
    started_at: i64,
    nonce: String,
    notify: Box<dyn Fn(&ControlStatus) + Send + Sync>,
    conns: AtomicUsize,
    bad_requests: AtomicUsize,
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
    let pf = PortFile { v: PROTOCOL_V, port, pid: std::process::id(), nonce: inner.nonce.clone() };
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
    if let Some(pf) = control::read_port_file(&inner.paths.port_file) {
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

fn reply(w: &mut impl Write, r: &Reply) -> bool {
    control::write_line(w, r).is_ok()
}

fn handle(inner: &Arc<Inner>, stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(FIRST_LINE_MS)));
    let Ok(mut writer) = stream.try_clone() else { return };
    let mut reader = BufReader::new(stream);
    let line = match control::read_line_bounded(&mut reader, MAX_LINE) {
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
    }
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
    let _ = std::thread::Builder::new().name("control-eof".into()).stack_size(CONN_STACK).spawn(move || {
        let _ = control::read_line_bounded(&mut r, MAX_LINE);
        let _ = eof_tx.send(Ctl::Eof);
    });

    let hold_end = started + Duration::from_millis(inner.hold_ms);
    let unseen_end = started + Duration::from_millis(inner.unseen_ms);
    let outcome = loop {
        let seen = inner.lock().holds.iter().find(|h| h.tool_use_id == tool_use_id).map_or(true, |h| h.seen);
        let next = if seen { hold_end } else { hold_end.min(unseen_end) };
        let wait = next.saturating_duration_since(Instant::now());
        match rx.recv_timeout(wait) {
            Ok(c) => break c,
            Err(RecvTimeoutError::Disconnected) => break Ctl::Release(Why::Gone),
            Err(RecvTimeoutError::Timeout) => {
                let now = Instant::now();
                if now >= hold_end {
                    break Ctl::Release(Why::Timeout);
                }
                let seen = inner.lock().holds.iter().find(|h| h.tool_use_id == tool_use_id).map_or(true, |h| h.seen);
                if !seen && now >= unseen_end {
                    log("control: hold without wait");
                    break Ctl::Release(Why::Gone);
                }
            }
        }
    };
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
    }
    let _ = writer.shutdown(std::net::Shutdown::Both);
}

// ---------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------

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
        ControlHost::with(paths, timeout_s, invalid, timeout_s as u64 * 1000, HOLD_UNSEEN_MS, notify)
    }

    fn with(
        paths: OptinPaths,
        timeout_s: u32,
        invalid: bool,
        hold_ms: u64,
        unseen_ms: u64,
        notify: Box<dyn Fn(&ControlStatus) + Send + Sync>,
    ) -> ControlHost {
        let started_at = now_ms();
        let inst = optin::installed(&paths);
        let mut note = None;
        let mut run = RunState::Off;
        let mut activated_at = 0;
        if inst.active {
            run = RunState::Active;
            activated_at = inst.state.as_ref().map_or(started_at, |s| s.activated_at);
            if inst.note.as_deref() == Some("hooks-without-state") {
                note = Some("hooks-without-state".into());
            }
        } else {
            if inst.state.is_some() {
                // The hooks are gone (removed by hand): the control is off and we say so.
                let _ = std::fs::remove_file(&paths.state);
                note = Some("state-without-hooks".into());
                log("control: state without hooks cleared");
            }
            let _ = std::fs::remove_file(&paths.port_file);
        }
        let inner = Arc::new(Inner {
            paths,
            timeout_s,
            timeout_invalid: invalid,
            hold_ms,
            unseen_ms,
            started_at,
            nonce: control::new_nonce(),
            notify,
            conns: AtomicUsize::new(0),
            bad_requests: AtomicUsize::new(0),
            st: Mutex::new(St {
                run,
                activated_at,
                hook_exe: inst.hook_exe,
                port: None,
                stop: None,
                holds: Vec::new(),
                ro: Vec::new(),
                pending: Vec::new(),
                note,
                rev: 0,
                last_check: None,
            }),
        });
        if run == RunState::Active {
            if let Err(e) = start_listener(&inner) {
                log(&format!("control: channel not started ({:?})", e.kind()));
                inner.lock().run = RunState::Down;
            }
        }
        ControlHost { inner }
    }

    pub fn status(&self) -> ControlStatus {
        self.inner.status()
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
        while t.elapsed() < Duration::from_millis(SHUTDOWN_WAIT_MS) && !self.inner.lock().holds.is_empty() {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    pub fn preview(&self) -> Result<Preview, OptinError> {
        optin::preview(&self.inner.paths, self.inner.timeout_s)
    }

    pub fn enable(&self) -> Result<ControlStatus, OptinError> {
        let st: ControlState = optin::enable(&self.inner.paths, now_ms())?;
        let hook_exe = optin::installed(&self.inner.paths).hook_exe;
        {
            let mut g = self.inner.lock();
            g.activated_at = st.activated_at;
            g.hook_exe = hook_exe;
            g.run = RunState::Active;
            g.note = None;
        }
        if let Err(e) = start_listener(&self.inner) {
            log(&format!("control: channel not started ({:?})", e.kind()));
            self.inner.lock().run = RunState::Down;
        }
        log("control: enabled");
        self.inner.changed();
        Ok(self.inner.status())
    }

    pub fn undo_preview(&self) -> Result<UndoVariant, OptinError> {
        optin::undo_preview(&self.inner.paths)
    }

    pub fn undo(&self) -> Result<UndoOutcome, OptinError> {
        let out = optin::undo(&self.inner.paths)?;
        {
            let mut g = self.inner.lock();
            g.run = RunState::Off;
            g.hook_exe = None;
            g.note = None;
            g.ro.clear();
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
    let txs: Vec<Sender<Ctl>> = inner.lock().holds.iter().map(|h| h.tx.clone()).collect();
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
    use std::io::BufRead;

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
        let dir = Tmp::new();
        let claude = dir.path().join("claude");
        std::fs::create_dir_all(&claude).unwrap();
        let paths = OptinPaths::resolve(&claude, None, Some(&dir.path().join("local")), Path::new("C:\\fake\\agent-office.exe"));
        std::fs::write(&paths.settings, b"{}\n").unwrap();
        optin::enable(&paths, 1).unwrap();
        let events = Arc::new(AtomicUsize::new(0));
        let ev = events.clone();
        let host = ControlHost::with(paths, 120, false, hold_ms, unseen_ms, Box::new(move |_| {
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
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let req = Request::Ask { v: 1, nonce: nonce.into(), session_id: session.into(), tool_use_id: tool.into(), questions: qs };
        write_line(&mut w, &req).unwrap();
        (w, BufReader::new(s))
    }

    fn next(r: &mut BufReader<TcpStream>) -> Option<Reply> {
        read_line_bounded(r, MAX_LINE).ok().flatten().and_then(|l| serde_json::from_str(&l).ok())
    }

    fn wait_for(mut f: impl FnMut() -> bool) -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(3) {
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
        w.shutdown(std::net::Shutdown::Both).unwrap();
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
