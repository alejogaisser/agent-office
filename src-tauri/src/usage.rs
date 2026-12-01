//! Usage log host (S4/US7): window focus, notifications and intentional actions go to a
//! tiny local log without content (`office_core::usage` owns the format and the rotation).
//! The «nuevo» reference of the timeline (last blur, minimize or close) comes from here.
//!
//! Everything that does not need Windows is pure (`UsageHost::record_at`, `resolve_dir`), so
//! the unit tests run it without a window. The debug log never carries ids or texts.
use crate::logging::log;
use office_core::usage::{
    self, is_look_away, safe_id, safe_tab, Action, UsageEvent, UsageLog, ENV_USAGE_DIR, USAGE_FILE,
};
use office_core::Config;
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime, WindowEvent};

/// The first focus within this long of the launch is written as `focus start`.
const STARTUP_MS: i64 = 10_000;
/// A `Focused(false)` is checked again after this long (WebView2 reports false blurs).
const BLUR_CHECK_MS: u64 = 150;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DirProblem {
    InsideClaude,
    NoBase,
}

/// Where the usage log lives: `AGENT_OFFICE_USAGE_DIR` if not empty, else
/// `%LOCALAPPDATA%\agent-office`. Never inside the Claude folder.
pub(crate) fn resolve_dir(
    env: Option<OsString>,
    local_app_data: Option<OsString>,
    claude_dir: &Path,
) -> Result<PathBuf, DirProblem> {
    let dir = match env.filter(|v| !v.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => match local_app_data.filter(|v| !v.is_empty()) {
            Some(b) => PathBuf::from(b).join("agent-office"),
            None => return Err(DirProblem::NoBase),
        },
    };
    if usage::dir_allowed(&dir, claude_dir) {
        Ok(dir)
    } else {
        Err(DirProblem::InsideClaude)
    }
}

pub fn usage_dir(claude_dir: &Path) -> Option<PathBuf> {
    match resolve_dir(std::env::var_os(ENV_USAGE_DIR), std::env::var_os("LOCALAPPDATA"), claude_dir) {
        Ok(d) => Some(d),
        Err(DirProblem::InsideClaude) => {
            log("usage dir inside claude dir; usage log off");
            None
        }
        Err(DirProblem::NoBase) => {
            log("usage dir unknown; usage log off");
            None
        }
    }
}

struct Inner {
    log: Option<UsageLog>,
    /// Highest blur, minimize or close time (epoch ms); the reference for «nuevo».
    last: Option<i64>,
    focused: Option<bool>,
    focus_seen: bool,
    closed: bool,
    warned: bool,
}

pub struct UsageHost {
    enabled: bool,
    dir: Option<PathBuf>,
    launched_at: i64,
    inner: Mutex<Inner>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageStatus {
    pub enabled: bool,
    pub new_since: Option<i64>,
    pub path: Option<String>,
}

impl UsageHost {
    /// Reads the config: off when `usageLog` is false or the folder is not allowed.
    pub fn open(cfg: &Config) -> UsageHost {
        let dir = if cfg.usage_log { usage_dir(&cfg.claude_dir) } else { None };
        UsageHost::at(dir, now_ms())
    }

    /// `dir: None` means off: nothing is written and there is no reference in memory.
    pub(crate) fn at(dir: Option<PathBuf>, launched_at: i64) -> UsageHost {
        let enabled = dir.is_some();
        let last = dir.as_deref().and_then(usage::last_look_away);
        let log = dir.clone().map(UsageLog::new);
        UsageHost {
            enabled,
            dir,
            launched_at,
            inner: Mutex::new(Inner { log, last, focused: None, focus_seen: false, closed: false, warned: false }),
        }
    }

    pub fn new_since(&self) -> Option<i64> {
        if !self.enabled {
            return None;
        }
        self.inner.lock().ok().and_then(|g| g.last)
    }

    /// The log folder, only while the log is on (S8: the Options tab reads marks from here).
    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref().filter(|_| self.enabled)
    }

    pub fn status(&self) -> UsageStatus {
        UsageStatus {
            enabled: self.enabled,
            new_since: self.new_since(),
            path: self.dir.as_ref().filter(|_| self.enabled).map(|d| d.join(USAGE_FILE).to_string_lossy().into_owned()),
        }
    }

    /// Writes one event (when on): drops repeated focus/blur, marks the startup focus and
    /// moves the reference on blur, minimize and close.
    pub(crate) fn record_at(&self, at: i64, ev: UsageEvent) {
        if !self.enabled {
            return;
        }
        let Ok(mut g) = self.inner.lock() else { return };
        let ev = match ev {
            UsageEvent::Focus { .. } | UsageEvent::Blur if g.closed => return,
            UsageEvent::Focus { .. } => {
                if g.focused == Some(true) {
                    return;
                }
                g.focused = Some(true);
                let startup = !g.focus_seen && at - self.launched_at <= STARTUP_MS;
                g.focus_seen = true;
                UsageEvent::Focus { startup }
            }
            UsageEvent::Blur => {
                if g.focused == Some(false) {
                    return;
                }
                g.focused = Some(false);
                UsageEvent::Blur
            }
            UsageEvent::Close => {
                g.closed = true;
                UsageEvent::Close
            }
            other => other,
        };
        if is_look_away(&ev) {
            g.last = Some(g.last.map_or(at, |l| l.max(at)));
        }
        let failed = match g.log.as_mut() {
            Some(l) => l.append(at, &ev).is_err(),
            None => false,
        };
        if failed && !g.warned {
            g.warned = true;
            log("usage write failed");
        }
    }
}

/// Records an event through the managed host (no-op before setup or when off).
pub fn mark<R: Runtime, M: Manager<R>>(m: &M, ev: UsageEvent) {
    if let Some(h) = m.try_state::<UsageHost>() {
        h.record_at(now_ms(), ev);
    }
}

/// Focus, blur and close of the main window. A blur is checked again after 150 ms.
pub fn on_window_event(window: &tauri::Window, ev: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    match ev {
        WindowEvent::Focused(true) => mark(window, UsageEvent::Focus { startup: false }),
        WindowEvent::Focused(false) => {
            let at = now_ms();
            let app: AppHandle = window.app_handle().clone();
            let _ = std::thread::Builder::new().name("usage-blur".into()).spawn(move || {
                std::thread::sleep(Duration::from_millis(BLUR_CHECK_MS));
                if !crate::toast::app_has_focus(&app) {
                    if let Some(h) = app.try_state::<UsageHost>() {
                        h.record_at(at, UsageEvent::Blur);
                    }
                }
            });
        }
        WindowEvent::CloseRequested { .. } => mark(window, UsageEvent::Close),
        _ => {}
    }
}

/// Intentional actions from the UI. Only a closed vocabulary gets through; ids and tabs
/// that do not match are left out of the line.
#[tauri::command]
pub fn usage_mark(app: AppHandle, what: String, session_id: Option<String>, tab: Option<String>) {
    let Some(what) = Action::parse(&what) else {
        log("usage mark rejected");
        return;
    };
    let session = session_id.filter(|s| safe_id(s));
    let tab = tab.filter(|t| safe_tab(t));
    mark(&app, UsageEvent::Action { what, session, tab });
}

#[tauri::command]
pub fn get_usage_status(state: tauri::State<'_, UsageHost>) -> UsageStatus {
    state.status()
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_core::usage::decode;

    /// Scratch folder under the system temp dir, removed on drop (no extra crate needed).
    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Tmp {
            let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let p = std::env::temp_dir().join(format!("ao-usage-test-{}-{n}", std::process::id()));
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

    fn lines(dir: &Path) -> Vec<String> {
        std::fs::read_to_string(dir.join(USAGE_FILE))
            .map(|t| t.lines().map(str::to_string).collect())
            .unwrap_or_default()
    }

    fn host(dir: &Path) -> UsageHost {
        UsageHost::at(Some(dir.to_path_buf()), 1_000)
    }

    #[test]
    fn focus_dedupe_and_start() {
        let d = Tmp::new();
        let h = host(d.path());
        h.record_at(5_000, UsageEvent::Focus { startup: false });
        h.record_at(6_000, UsageEvent::Focus { startup: false });
        h.record_at(7_000, UsageEvent::Blur);
        h.record_at(8_000, UsageEvent::Blur);
        let l = lines(d.path());
        assert_eq!(l, vec!["5000 focus start".to_string(), "7000 blur".to_string()]);
        // a later focus is never a start
        h.record_at(9_000, UsageEvent::Focus { startup: false });
        assert_eq!(lines(d.path()).last().unwrap(), "9000 focus");
        // a first focus long after the launch is not a start either
        let d2 = Tmp::new();
        let h2 = host(d2.path());
        h2.record_at(1_000 + STARTUP_MS + 1, UsageEvent::Focus { startup: false });
        assert!(lines(d2.path())[0].ends_with(" focus"));
    }

    #[test]
    fn look_away_sets_new_since() {
        let d = Tmp::new();
        let h = host(d.path());
        assert_eq!(h.new_since(), None);
        h.record_at(100, UsageEvent::Focus { startup: false });
        h.record_at(300, UsageEvent::Blur);
        assert_eq!(h.new_since(), Some(300));
        h.record_at(310, UsageEvent::Focus { startup: false });
        h.record_at(250, UsageEvent::Blur); // late blur: never moves it back
        assert_eq!(h.new_since(), Some(300));
        h.record_at(400, UsageEvent::Minimize);
        assert_eq!(h.new_since(), Some(400));
        h.record_at(500, UsageEvent::Close);
        assert_eq!(h.new_since(), Some(500));
        h.record_at(600, UsageEvent::Action { what: Action::Card, session: None, tab: None });
        assert_eq!(h.new_since(), Some(500), "actions are not look-aways");
        // nothing is written after close, and the last line is the close
        h.record_at(700, UsageEvent::Blur);
        let l = lines(d.path());
        assert!(l.last().unwrap().ends_with(" act card"));
        assert!(l.iter().all(|x| decode(x).is_some()));
        assert!(!l.iter().any(|x| x.starts_with("700 ")));
    }

    #[test]
    fn disabled_writes_nothing() {
        let d = Tmp::new();
        let dir = d.path().join("never");
        let mut h = UsageHost::at(None, 0);
        h.dir = Some(dir.clone()); // even if a folder were known, off writes nothing
        for ev in [UsageEvent::Focus { startup: false }, UsageEvent::Blur, UsageEvent::Minimize, UsageEvent::Close] {
            h.record_at(100, ev);
        }
        assert!(!dir.exists());
        assert_eq!(h.new_since(), None);
        let st = h.status();
        assert!(!st.enabled && st.path.is_none());
    }

    #[test]
    fn reference_survives_restart() {
        let d = Tmp::new();
        {
            let h = host(d.path());
            h.record_at(2_000, UsageEvent::Focus { startup: false });
            h.record_at(3_000, UsageEvent::Blur);
            h.record_at(4_000, UsageEvent::Close);
        }
        let h = host(d.path());
        assert_eq!(h.new_since(), Some(4_000));
        assert_eq!(h.status().path.as_deref().map(|p| p.ends_with("usage.log")), Some(true));
    }

    #[test]
    fn usage_dir_inside_claude_rejected() {
        let claude = Path::new("C:\\t\\claude");
        let inside = Some(OsString::from("C:\\t\\claude\\projects\\u"));
        assert_eq!(resolve_dir(inside, None, claude), Err(DirProblem::InsideClaude));
        let ok = resolve_dir(Some(OsString::from("C:\\t\\usage")), None, claude);
        assert_eq!(ok, Ok(PathBuf::from("C:\\t\\usage")));
        let dflt = resolve_dir(Some(OsString::new()), Some(OsString::from("C:\\L")), claude);
        assert_eq!(dflt, Ok(PathBuf::from("C:\\L").join("agent-office")));
        assert_eq!(resolve_dir(None, None, claude), Err(DirProblem::NoBase));
        // the default folder cannot be inside claude either
        assert_eq!(resolve_dir(None, Some(OsString::from("C:\\t\\claude")), claude), Err(DirProblem::InsideClaude));
    }
}
