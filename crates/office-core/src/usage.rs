//! Usage log (US7): a tiny local log of window focus, notifications and intentional
//! actions. Closed vocabulary, ASCII, no content (no titles, paths, commands, texts).
//! Format: `<epoch_ms> <kind> [key=value ...]`, one line per event.
use crate::model::WaitReason;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

pub const USAGE_FILE: &str = "usage.log";
pub const USAGE_ROTATED: &str = "usage.1.log";
/// One file never grows past this; two files make the total cap below.
pub const ROTATE_BYTES: u64 = 1_048_576;
pub const MAX_TOTAL_BYTES: u64 = 2_097_152;
pub const ENV_USAGE_DIR: &str = "AGENT_OFFICE_USAGE_DIR";
/// Max session ids written on one `notify` line.
pub const MAX_NOTIFY_IDS: usize = 8;
const MAX_ID: usize = 128;
const TAIL_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Card,
    Pill,
    Marker,
    Tab,
    GotoClaude,
    Answer,
    Approve,
    Reject,
}

impl Action {
    pub fn parse(s: &str) -> Option<Action> {
        Some(match s {
            "card" => Action::Card,
            "pill" => Action::Pill,
            "marker" => Action::Marker,
            "tab" => Action::Tab,
            "goto-claude" => Action::GotoClaude,
            "answer" => Action::Answer,
            "approve" => Action::Approve,
            "reject" => Action::Reject,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Action::Card => "card",
            Action::Pill => "pill",
            Action::Marker => "marker",
            Action::Tab => "tab",
            Action::GotoClaude => "goto-claude",
            Action::Answer => "answer",
            Action::Approve => "approve",
            Action::Reject => "reject",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageEvent {
    Focus { startup: bool },
    Blur,
    Minimize,
    Close,
    Notify { reason: Option<WaitReason>, sessions: Vec<String> },
    NotifyClick { session: Option<String> },
    Action { what: Action, session: Option<String>, tab: Option<String> },
}

/// `[A-Za-z0-9_-]{1,128}`: the only ids that may be written.
pub fn safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_ID
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn safe_tab(s: &str) -> bool {
    matches!(s, "ahora" | "consumo" | "sesion" | "opciones")
}

fn reason_str(r: Option<WaitReason>) -> &'static str {
    match r {
        Some(WaitReason::Permission) => "permission",
        Some(WaitReason::Question) => "question",
        Some(WaitReason::Finished) => "finished",
        None => "mixed",
    }
}

fn reason_parse(s: &str) -> Option<Option<WaitReason>> {
    Some(match s {
        "permission" => Some(WaitReason::Permission),
        "question" => Some(WaitReason::Question),
        "finished" => Some(WaitReason::Finished),
        "mixed" => None,
        _ => return None,
    })
}

/// One log line, without the trailing newline. Unsafe ids and tabs are omitted.
pub fn encode(at_ms: i64, ev: &UsageEvent) -> String {
    let mut s = format!("{at_ms} ");
    match ev {
        UsageEvent::Focus { startup: true } => s.push_str("focus start"),
        UsageEvent::Focus { startup: false } => s.push_str("focus"),
        UsageEvent::Blur => s.push_str("blur"),
        UsageEvent::Minimize => s.push_str("minimize"),
        UsageEvent::Close => s.push_str("close"),
        UsageEvent::Notify { reason, sessions } => {
            let ids: Vec<&str> =
                sessions.iter().map(String::as_str).filter(|i| safe_id(i)).take(MAX_NOTIFY_IDS).collect();
            let ids = if ids.is_empty() { "-".to_string() } else { ids.join(",") };
            s.push_str(&format!("notify reason={} n={} s={}", reason_str(*reason), sessions.len(), ids));
        }
        UsageEvent::NotifyClick { session } => {
            s.push_str("notify-click");
            if let Some(id) = session.as_deref().filter(|i| safe_id(i)) {
                s.push_str(&format!(" s={id}"));
            }
        }
        UsageEvent::Action { what, session, tab } => {
            s.push_str("act ");
            s.push_str(what.as_str());
            if let Some(id) = session.as_deref().filter(|i| safe_id(i)) {
                s.push_str(&format!(" s={id}"));
            }
            if let Some(t) = tab.as_deref().filter(|t| safe_tab(t)) {
                s.push_str(&format!(" tab={t}"));
            }
        }
    }
    s
}

/// Parses one line. Unknown kinds and broken lines give `None`.
pub fn decode(line: &str) -> Option<(i64, UsageEvent)> {
    let mut parts = line.trim().split(' ');
    let at: i64 = parts.next()?.parse().ok()?;
    let kind = parts.next()?;
    let rest: Vec<&str> = parts.collect();
    let kv = |key: &str| -> Option<&str> {
        rest.iter().find_map(|p| p.strip_prefix(key).and_then(|v| v.strip_prefix('=')))
    };
    let ev = match kind {
        "focus" => UsageEvent::Focus { startup: rest.first() == Some(&"start") },
        "blur" => UsageEvent::Blur,
        "minimize" => UsageEvent::Minimize,
        "close" => UsageEvent::Close,
        "notify" => {
            let reason = reason_parse(kv("reason")?)?;
            let n: usize = kv("n")?.parse().ok()?;
            let mut sessions: Vec<String> = kv("s")?
                .split(',')
                .filter(|i| *i != "-" && safe_id(i))
                .map(str::to_string)
                .collect();
            sessions.truncate(n.min(MAX_NOTIFY_IDS));
            UsageEvent::Notify { reason, sessions }
        }
        "notify-click" => UsageEvent::NotifyClick {
            session: kv("s").filter(|i| safe_id(i)).map(str::to_string),
        },
        "act" => {
            let what = Action::parse(rest.first()?)?;
            UsageEvent::Action {
                what,
                session: kv("s").filter(|i| safe_id(i)).map(str::to_string),
                tab: kv("tab").filter(|t| safe_tab(t)).map(str::to_string),
            }
        }
        _ => return None,
    };
    Some((at, ev))
}

/// Events that mean «the user stopped looking» (reference for «nuevo»).
pub fn is_look_away(ev: &UsageEvent) -> bool {
    matches!(ev, UsageEvent::Blur | UsageEvent::Minimize | UsageEvent::Close)
}

/// Append-only log with two files of at most `ROTATE_BYTES` each.
pub struct UsageLog {
    dir: PathBuf,
    file: Option<File>,
    size: u64,
}

impl UsageLog {
    pub fn new(dir: impl Into<PathBuf>) -> UsageLog {
        UsageLog { dir: dir.into(), file: None, size: 0 }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn open_current(&mut self) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let f = OpenOptions::new().create(true).append(true).open(self.dir.join(USAGE_FILE))?;
        self.size = f.metadata()?.len();
        self.file = Some(f);
        Ok(())
    }

    /// Writes one line (no buffer). Rotates when the line would pass `ROTATE_BYTES`;
    /// if the rotation fails nothing is written.
    pub fn append(&mut self, at_ms: i64, ev: &UsageEvent) -> io::Result<()> {
        let mut line = encode(at_ms, ev);
        line.push('\n');
        let len = line.len() as u64;
        if self.file.is_none() {
            self.open_current()?;
        }
        if self.size > 0 && self.size + len > ROTATE_BYTES {
            self.file = None;
            let cur = self.dir.join(USAGE_FILE);
            let old = self.dir.join(USAGE_ROTATED);
            match std::fs::remove_file(&old) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
            std::fs::rename(&cur, &old)?;
            self.open_current()?;
        }
        let f = self.file.as_mut().ok_or_else(|| io::Error::new(io::ErrorKind::Other, "usage log closed"))?;
        match f.write_all(line.as_bytes()) {
            Ok(()) => {
                self.size += len;
                Ok(())
            }
            Err(e) => {
                self.file = None;
                Err(e)
            }
        }
    }
}

fn max_look_away_in(path: &Path) -> Option<i64> {
    let mut f = File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let from = len.saturating_sub(TAIL_BYTES);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut buf = Vec::new();
    f.take(TAIL_BYTES).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.lines();
    if from > 0 {
        lines.next(); // probably cut in the middle
    }
    lines
        .filter_map(decode)
        .filter(|(_, ev)| is_look_away(ev))
        .map(|(t, _)| t)
        .max()
}

/// Highest time of a blur, minimize or close in the last 64 KiB of `usage.log`
/// and, if there is none, of `usage.1.log`. Broken lines are skipped.
pub fn last_look_away(dir: &Path) -> Option<i64> {
    max_look_away_in(&dir.join(USAGE_FILE)).or_else(|| max_look_away_in(&dir.join(USAGE_ROTATED)))
}

fn norm_dir(p: &Path) -> String {
    let s = p.to_string_lossy().replace('/', "\\");
    let s = s.strip_prefix("\\\\?\\").unwrap_or(&s);
    s.trim_end_matches('\\').to_lowercase()
}

fn inside(dir: &str, parent: &str) -> bool {
    !parent.is_empty() && (dir == parent || dir.starts_with(&format!("{parent}\\")))
}

/// The usage log must never live inside Claude's folder (`claude_dir` or `~/.claude`).
pub fn dir_allowed(dir: &Path, claude_dir: &Path) -> bool {
    let d = norm_dir(dir);
    if d.is_empty() || inside(&d, &norm_dir(claude_dir)) {
        return false;
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    match home {
        Some(h) => !inside(&d, &norm_dir(&h.join(".claude"))),
        None => true,
    }
}
