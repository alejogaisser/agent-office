//! Windows toasts for waiting sessions (S3). The policy (what, when, grouping, texts) lives in
//! `office_core::notify`; this file only asks for the focus and shows the toast, straight
//! through the Windows API (no plugin, no network, ADR 0001).
//!
//! Every decision that does not need Windows is pure and lives behind `ToastApi`
//! (`deliver_with`, `parse_launch`), so unit tests run it on a fake.
//! The log never carries titles or texts, only ids, counts and reasons.
use crate::logging::log;
use office_core::notify::ToastText;
use office_core::usage::UsageEvent;
use office_core::WaitReason;
use serde::Serialize;
use std::sync::mpsc::{channel, Sender};
use tauri::{AppHandle, Emitter, Manager};

const LAUNCH_PREFIX: &str = "ao-session=";
const LAUNCH_MAX: usize = 128;

// codex: account-level toast with a distinct destination and no session.
const QUOTA_LAUNCH: &str = "ao-quota";

pub fn quota_toast(body: String) -> ToastText {
    ToastText { title: "Agent Office".into(), body, launch_session: String::new(), sessions: Vec::new(), reason: None }
}

fn notification_launch(t: &ToastText) -> String {
    if is_quota(t) { QUOTA_LAUNCH.into() } else { launch_arg(&t.launch_session) }
}

fn is_quota(t: &ToastText) -> bool {
    t.launch_session.is_empty() && t.sessions.is_empty()
}

/// `ao-session=<id>` -> `<id>`, only for 1..=128 chars of `[A-Za-z0-9_-]`.
pub(crate) fn parse_launch(args: &str) -> Option<String> {
    let id = args.strip_prefix(LAUNCH_PREFIX)?;
    let ok = !id.is_empty()
        && id.len() <= LAUNCH_MAX
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    ok.then(|| id.to_string())
}

pub(crate) fn launch_arg(id: &str) -> String {
    format!("{LAUNCH_PREFIX}{id}")
}

pub(crate) enum Delivery {
    Shown,
    NotDelivered(String),
}

pub(crate) trait ToastApi {
    /// `Some(why)` when Windows will not show toasts for this app.
    fn blocked(&mut self) -> Option<String>;
    fn show(&mut self, t: &ToastText, launch: &str) -> Result<(), String>;
}

/// Asks Windows first and only then shows. A blocked app never reaches `show`.
pub(crate) fn deliver_with(api: &mut impl ToastApi, t: &ToastText) -> Delivery {
    if let Some(why) = api.blocked() {
        return Delivery::NotDelivered(format!("disabled {why}"));
    }
    // codex: route account-level activation separately from session ids.
    let launch = notification_launch(t);
    match api.show(t, &launch) {
        Ok(()) => Delivery::Shown,
        Err(e) => Delivery::NotDelivered(format!("show error {e}")),
    }
}

/// Test hook (S8): `AGENT_OFFICE_TOAST_BLOCKED=1` makes `blocked()` answer «forced», so the
/// «no entregado» path can be tried without touching the user's Windows settings.
pub(crate) const ENV_TOAST_BLOCKED: &str = "AGENT_OFFICE_TOAST_BLOCKED";

pub(crate) fn forced_block(v: Option<std::ffi::OsString>) -> bool {
    v.as_deref() == Some(std::ffi::OsStr::new("1"))
}

pub(crate) fn forced_why(forced: bool) -> Option<String> {
    forced.then(|| "forced".to_string())
}

fn reason_name(r: Option<WaitReason>) -> &'static str {
    match r {
        Some(WaitReason::Permission) => "permission",
        Some(WaitReason::Question) => "question",
        Some(WaitReason::Finished) => "finished",
        None => "mixed",
    }
}

fn log_delivery(t: &ToastText, d: &Delivery) {
    // codex: preserve the original log format for session notifications.
    if is_quota(t) {
        match d {
            Delivery::Shown => log("quota notify shown"),
            Delivery::NotDelivered(why) => log(&format!("quota notify not delivered: {why}")),
        }
        return;
    }
    match d {
        Delivery::Shown => log(&format!(
            "notify shown n={} reason={} sessions={}",
            t.sessions.len(),
            reason_name(t.reason),
            t.sessions.join(",")
        )),
        Delivery::NotDelivered(why) => log(&format!("notify not delivered: {why}")),
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct NotifyClick {
    session_id: Option<String>,
}

// codex: both destinations restore the main window through the same path.
fn restore_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        crate::apply_minimized(&w.as_ref().window(), false, crate::Via::Toast);
    }
}

/// A click on a toast: restore the window, then tell the UI which session to select.
/// Runs on a Windows thread-pool thread.
fn on_click(app: &AppHandle, session: Option<String>) {
    log(&format!("notify click session={}", session.as_deref().unwrap_or("none")));
    crate::usage::mark(app, UsageEvent::NotifyClick { session: session.clone() });
    restore_main_window(app);
    let _ = app.emit("office://notify-click", NotifyClick { session_id: session });
}

/// True when the main window is the foreground window and not minimized.
/// Any error answers `false` (better a notice too many than none).
pub fn app_has_focus(app: &AppHandle) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsIconic};
        let Some(w) = app.get_webview_window("main") else { return false };
        let Ok(hwnd) = w.hwnd() else { return false };
        unsafe {
            let fg = GetForegroundWindow();
            !fg.is_null() && fg as usize == hwnd.0 as usize && IsIconic(hwnd.0 as _) == 0
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        false
    }
}

/// Handle to the toast thread. The worker never blocks on Windows: it only sends.
pub struct Toasts {
    tx: Option<Sender<ToastText>>,
}

impl Toasts {
    pub fn start(app: AppHandle) -> Toasts {
        Toasts { tx: imp::spawn(app) }
    }

    pub fn show(&self, t: ToastText) {
        if let Some(tx) = &self.tx {
            let _ = tx.send(t);
        } else {
            log("notify not delivered: no toast thread");
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::collections::VecDeque;
    use windows::core::{Interface, HSTRING};
    use windows::Data::Xml::Dom::{XmlDocument, XmlElement};
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{
        NotificationSetting, ToastActivatedEventArgs, ToastFailedEventArgs, ToastNotification,
        ToastNotificationManager, ToastNotifier,
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    const POWERSHELL_AUMID: &str =
        "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";
    const KEEP: usize = 16;

    /// Fixed template; titles and texts go in as text nodes and the launch string as an
    /// attribute, never concatenated into the XML.
    pub(super) fn build_doc(t: &ToastText, launch: &str) -> windows::core::Result<XmlDocument> {
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(
            "<toast><visual><binding template=\"ToastGeneric\"><text/><text/></binding></visual></toast>",
        ))?;
        let root = doc.GetElementsByTagName(&HSTRING::from("toast"))?.Item(0)?;
        root.cast::<XmlElement>()?.SetAttribute(&HSTRING::from("launch"), &HSTRING::from(launch))?;
        let texts = doc.GetElementsByTagName(&HSTRING::from("text"))?;
        for (i, s) in [&t.title, &t.body].into_iter().enumerate() {
            let node = texts.Item(i as u32)?;
            node.AppendChild(&doc.CreateTextNode(&HSTRING::from(s.as_str()))?)?;
        }
        Ok(doc)
    }

    struct WinRtApi {
        app: AppHandle,
        notifier: ToastNotifier,
        /// Keeps the last toasts alive so `Activated` still fires.
        kept: VecDeque<ToastNotification>,
        /// `AGENT_OFFICE_TOAST_BLOCKED=1`, read once.
        forced: bool,
    }

    fn setting_name(s: NotificationSetting) -> String {
        match s.0 {
            1 => "DisabledForApplication".into(),
            2 => "DisabledForUser".into(),
            3 => "DisabledByGroupPolicy".into(),
            4 => "DisabledByManifest".into(),
            n => format!("Setting({n})"),
        }
    }

    impl ToastApi for WinRtApi {
        fn blocked(&mut self) -> Option<String> {
            if let Some(why) = forced_why(self.forced) {
                return Some(why);
            }
            match self.notifier.Setting() {
                Ok(s) if s == NotificationSetting::Enabled => None,
                Ok(s) => Some(setting_name(s)),
                Err(e) => {
                    // The first call for a freshly installed AUMID can fail (0x80070490):
                    // unknown, so try to show anyway.
                    log(&format!("notify setting unknown {}", e.code()));
                    None
                }
            }
        }

        fn show(&mut self, t: &ToastText, launch: &str) -> Result<(), String> {
            let doc = build_doc(t, launch).map_err(|e| e.code().to_string())?;
            let toast = ToastNotification::CreateToastNotification(&doc).map_err(|e| e.code().to_string())?;
            let app = self.app.clone();
            let app_failed = self.app.clone();
            // codex: this handler belongs to the account-level destination.
            let quota = launch == QUOTA_LAUNCH;
            toast
                .Activated(&TypedEventHandler::new(move |_, args: windows::core::Ref<'_, windows::core::IInspectable>| {
                    // codex: quota opens its section without dispatching a session notification.
                    if quota {
                        restore_main_window(&app);
                        let _ = app.emit("office://quota-click", ());
                        return Ok(());
                    }
                    let session = args
                        .as_ref()
                        .and_then(|a| a.cast::<ToastActivatedEventArgs>().ok())
                        .and_then(|a| a.Arguments().ok())
                        .and_then(|h| parse_launch(&h.to_string()));
                    on_click(&app, session);
                    Ok(())
                }))
                .map_err(|e| e.code().to_string())?;
            toast
                .Failed(&TypedEventHandler::new(move |_, args: windows::core::Ref<'_, ToastFailedEventArgs>| {
                    let hr = args.as_ref().and_then(|a| a.ErrorCode().ok()).map(|c| c.to_string());
                    log(&format!("notify not delivered: failed {}", hr.unwrap_or_default()));
                    crate::options::note_delivery(&app_failed, false);
                    Ok(())
                }))
                .map_err(|e| e.code().to_string())?;
            self.notifier.Show(&toast).map_err(|e| e.code().to_string())?;
            self.kept.push_back(toast);
            while self.kept.len() > KEEP {
                self.kept.pop_front();
            }
            Ok(())
        }
    }

    pub(super) fn spawn(app: AppHandle) -> Option<Sender<ToastText>> {
        let (tx, rx) = channel::<ToastText>();
        let spawned = std::thread::Builder::new().name("toasts".into()).spawn(move || {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let aumid = if cfg!(debug_assertions) {
                POWERSHELL_AUMID.to_string()
            } else {
                app.config().identifier.clone()
            };
            log(&format!("notify aumid={aumid}"));
            let notifier = match ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(aumid.as_str())) {
                Ok(n) => n,
                Err(e) => {
                    log(&format!("notify not delivered: notifier error {}", e.code()));
                    // Keep draining so every toast still leaves one line.
                    while let Ok(t) = rx.recv() {
                        log_delivery(&t, &Delivery::NotDelivered(format!("notifier error {}", e.code())));
                        crate::options::note_delivery(&app, false);
                    }
                    return;
                }
            };
            let forced = forced_block(std::env::var_os(ENV_TOAST_BLOCKED));
            let mut api = WinRtApi { app, notifier, kept: VecDeque::new(), forced };
            while let Ok(t) = rx.recv() {
                let d = deliver_with(&mut api, &t);
                log_delivery(&t, &d);
                crate::options::note_delivery(&api.app, matches!(d, Delivery::Shown));
                // codex: account alerts have no session reason in the old usage log.
                if matches!(d, Delivery::Shown) && !is_quota(&t) {
                    crate::usage::mark(
                        &api.app,
                        UsageEvent::Notify { reason: t.reason, sessions: t.sessions.clone() },
                    );
                }
            }
        });
        spawned.ok().map(|_| tx)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub(super) fn spawn(_app: AppHandle) -> Option<Sender<ToastText>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeApi {
        blocked: Option<String>,
        fail: bool,
        calls: Vec<&'static str>,
    }

    impl ToastApi for FakeApi {
        fn blocked(&mut self) -> Option<String> {
            self.calls.push("blocked");
            self.blocked.clone()
        }
        fn show(&mut self, _t: &ToastText, _launch: &str) -> Result<(), String> {
            self.calls.push("show");
            if self.fail {
                Err("0x80004005".into())
            } else {
                Ok(())
            }
        }
    }

    // codex: account toasts use the same sender with a distinct activation.
    #[test]
    fn quota_toast_routes_to_limit_without_a_session() {
        let body = "Llevás ~80 % del límite de 5 h (estimado) · se libera ~16:00";
        let t = quota_toast(body.into());
        assert!(is_quota(&t));
        assert_eq!(t.body, body);
        assert_eq!(notification_launch(&t), "ao-quota");
        assert_eq!(notification_launch(&text()), launch_arg(&text().launch_session));
    }

    fn text() -> ToastText {
        ToastText {
            title: "Sim B".into(),
            body: "Te espera · Permiso".into(),
            launch_session: "00000000-0000-4000-8000-000000001001".into(),
            sessions: vec!["00000000-0000-4000-8000-000000001001".into()],
            reason: Some(WaitReason::Permission),
        }
    }

    #[test]
    fn toast_blocked_does_not_show() {
        let mut api = FakeApi { blocked: Some("DisabledForUser".into()), fail: false, calls: vec![] };
        match deliver_with(&mut api, &text()) {
            Delivery::NotDelivered(m) => assert_eq!(m, "disabled DisabledForUser"),
            Delivery::Shown => panic!("must not show"),
        }
        assert_eq!(api.calls, vec!["blocked"]);
    }

    #[test]
    fn toast_show_error_is_not_delivered() {
        let mut api = FakeApi { blocked: None, fail: true, calls: vec![] };
        match deliver_with(&mut api, &text()) {
            Delivery::NotDelivered(m) => assert!(m.starts_with("show error "), "{m}"),
            Delivery::Shown => panic!("show failed"),
        }
        assert_eq!(api.calls, vec!["blocked", "show"]);
    }

    #[test]
    fn toast_ok_is_shown() {
        let mut api = FakeApi { blocked: None, fail: false, calls: vec![] };
        assert!(matches!(deliver_with(&mut api, &text()), Delivery::Shown));
    }

    #[test]
    fn toast_forced_block() {
        use std::ffi::OsString;
        assert!(forced_block(Some(OsString::from("1"))));
        for no in [None, Some(OsString::new()), Some(OsString::from("0")), Some(OsString::from("true"))] {
            assert!(!forced_block(no));
        }
        assert_eq!(forced_why(false), None);
        // a forced block never reaches `show`, and it leaves the same line as a real block
        let mut api = FakeApi { blocked: forced_why(true), fail: false, calls: vec![] };
        match deliver_with(&mut api, &text()) {
            Delivery::NotDelivered(m) => assert_eq!(m, "disabled forced"),
            Delivery::Shown => panic!("must not show"),
        }
        assert_eq!(api.calls, vec!["blocked"]);
    }

    #[test]
    fn toast_parse_launch() {
        let id = "00000000-0000-4000-8000-000000001001";
        assert_eq!(parse_launch(&format!("ao-session={id}")), Some(id.to_string()));
        assert_eq!(parse_launch(&launch_arg(id)), Some(id.to_string()));
        for bad in ["", "ao-session=", "x=1", "ao-session=a\"b", "ao-session=a<b", "ao-session=a b"] {
            assert_eq!(parse_launch(bad), None, "{bad:?}");
        }
        assert_eq!(parse_launch(&format!("ao-session={}", "a".repeat(128))).map(|s| s.len()), Some(128));
        assert_eq!(parse_launch(&format!("ao-session={}", "a".repeat(129))), None);
    }

    #[cfg(windows)]
    #[test]
    fn toast_xml_escapes_text() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let mut t = text();
        t.title = "<b>&\"x\"".into();
        let doc = imp::build_doc(&t, "ao-session=abc").unwrap();
        let xml = doc.GetXml().unwrap().to_string();
        assert!(xml.contains("&lt;b&gt;&amp;"), "{xml}");
        assert!(xml.contains("launch=\"ao-session=abc\""), "{xml}");
    }
}
