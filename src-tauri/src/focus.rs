//! "Ir a Claude": brings the already-open Claude desktop window to the front.
//! It only lists top-level windows and activates one. It never launches anything,
//! never touches files and never opens a connection.
//!
//! The decision (which window, restore or not, focused or refused) is pure and lives
//! in `matches` and `focus_with`, behind `WindowApi`, so unit tests can run it on a fake.
use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FocusResult {
    Focused,
    Refused,
    NotFound,
}

const ELECTRON_CLASS: &str = "Chrome_WidgetWin_1";
const EXE_NAME: &str = "claude.exe";

/// What the filter needs to know about one top-level window.
#[derive(Clone, Debug)]
pub(crate) struct WindowInfo {
    pub visible: bool,
    pub owned: bool,
    pub tool_window: bool,
    pub title_len: i32,
    pub class: String,
    pub pid: u32,
    pub exe: Option<String>,
}

/// True for the Claude desktop window: visible, ownerless, not a tool window, titled,
/// Electron class, another process, and a `claude.exe` image (the CLI lives in a terminal window).
pub(crate) fn matches(w: &WindowInfo, own_pid: u32) -> bool {
    w.visible
        && !w.owned
        && !w.tool_window
        && w.title_len > 0
        && w.class == ELECTRON_CLASS
        && w.pid != 0
        && w.pid != own_pid
        && w.exe.as_deref().map_or(false, |e| e.eq_ignore_ascii_case(EXE_NAME))
}

pub(crate) trait WindowApi {
    type H: Copy + PartialEq;
    fn find_claude(&mut self) -> Option<Self::H>;
    fn is_iconic(&mut self, h: Self::H) -> bool;
    fn restore(&mut self, h: Self::H);
    fn set_foreground(&mut self, h: Self::H);
    fn foreground(&mut self) -> Option<Self::H>;
    fn sleep_ms(&mut self, ms: u64);
}

/// Finds the window, restores it if minimized, activates it and checks up to 6 times (5 waits of 20 ms).
pub(crate) fn focus_with<A: WindowApi>(api: &mut A) -> FocusResult {
    let Some(h) = api.find_claude() else { return FocusResult::NotFound };
    if api.is_iconic(h) {
        api.restore(h);
    }
    api.set_foreground(h);
    for i in 0..6 {
        if api.foreground() == Some(h) {
            return FocusResult::Focused;
        }
        if i < 5 {
            api.sleep_ms(20);
        }
    }
    FocusResult::Refused
}

#[cfg(windows)]
pub fn focus_claude() -> FocusResult {
    focus_with(&mut imp::Win32Api::new())
}

#[cfg(not(windows))]
pub fn focus_claude() -> FocusResult {
    FocusResult::NotFound
}

#[cfg(windows)]
mod imp {
    use super::{matches, WindowApi, WindowInfo};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowTextLengthW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow, GWL_EXSTYLE,
        GW_OWNER, SW_RESTORE, WS_EX_TOOLWINDOW,
    };

    pub struct Win32Api {
        own_pid: u32,
    }

    impl Win32Api {
        pub fn new() -> Win32Api {
            Win32Api { own_pid: unsafe { GetCurrentProcessId() } }
        }

        /// Name of the window's exe, for the listing test.
        #[cfg(test)]
        pub fn exe_of(&self, hwnd: HWND) -> Option<String> {
            unsafe {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, &mut pid);
                exe_name_of(pid)
            }
        }
    }

    fn exe_name_of(pid: u32) -> Option<String> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(h);
            if ok == 0 {
                return None;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(|c: char| c == std::path::MAIN_SEPARATOR || c == '/').next().map(str::to_string)
        }
    }

    unsafe fn info_of(hwnd: HWND) -> WindowInfo {
        let mut cls = [0u16; 64];
        let n = GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
        let class = if n > 0 { String::from_utf16_lossy(&cls[..n as usize]) } else { String::new() };
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        WindowInfo {
            visible: IsWindowVisible(hwnd) != 0,
            owned: !GetWindow(hwnd, GW_OWNER).is_null(),
            tool_window: (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW != 0,
            title_len: GetWindowTextLengthW(hwnd),
            class,
            pid,
            exe: None,
        }
    }

    struct Search {
        own_pid: u32,
        found: HWND,
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> i32 {
        let search = &mut *(lparam as *mut Search);
        let mut w = info_of(hwnd);
        // cheap checks first: only look up the exe for plausible windows
        if w.visible && !w.owned && !w.tool_window && w.title_len > 0 && w.pid != search.own_pid {
            w.exe = exe_name_of(w.pid);
            if matches(&w, search.own_pid) {
                search.found = hwnd;
                return 0;
            }
        }
        1
    }

    impl WindowApi for Win32Api {
        type H = HWND;

        fn find_claude(&mut self) -> Option<HWND> {
            let mut search = Search { own_pid: self.own_pid, found: std::ptr::null_mut() };
            unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
            if search.found.is_null() {
                None
            } else {
                Some(search.found)
            }
        }

        fn is_iconic(&mut self, h: HWND) -> bool {
            unsafe { IsIconic(h) != 0 }
        }

        fn restore(&mut self, h: HWND) {
            unsafe { ShowWindow(h, SW_RESTORE) };
        }

        fn set_foreground(&mut self, h: HWND) {
            unsafe { SetForegroundWindow(h) };
        }

        fn foreground(&mut self) -> Option<HWND> {
            let h = unsafe { GetForegroundWindow() };
            if h.is_null() {
                None
            } else {
                Some(h)
            }
        }

        fn sleep_ms(&mut self, ms: u64) {
            std::thread::sleep(Duration::from_millis(ms));
        }
    }

    #[cfg(test)]
    pub use self::Win32Api as RealApi;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeApi {
        found: bool,
        iconic: bool,
        /// 0-based probe index at which `foreground()` starts returning the window.
        fg_after: Option<usize>,
        probes: usize,
        calls: Vec<&'static str>,
    }

    impl WindowApi for FakeApi {
        type H = u32;
        fn find_claude(&mut self) -> Option<u32> {
            self.calls.push("find");
            self.found.then_some(7)
        }
        fn is_iconic(&mut self, _: u32) -> bool {
            self.iconic
        }
        fn restore(&mut self, _: u32) {
            self.calls.push("restore");
        }
        fn set_foreground(&mut self, _: u32) {
            self.calls.push("set_foreground");
        }
        fn foreground(&mut self) -> Option<u32> {
            let i = self.probes;
            self.probes += 1;
            self.calls.push("foreground");
            match self.fg_after {
                Some(n) if i >= n => Some(7),
                _ => Some(1),
            }
        }
        fn sleep_ms(&mut self, _: u64) {
            self.calls.push("sleep");
        }
    }

    #[test]
    fn not_found_makes_no_other_call() {
        let mut api = FakeApi::default();
        assert_eq!(focus_with(&mut api), FocusResult::NotFound);
        assert_eq!(api.calls, vec!["find"]);
    }

    #[test]
    fn minimized_is_restored_before_set_foreground() {
        let mut api = FakeApi { found: true, iconic: true, fg_after: Some(0), ..Default::default() };
        assert_eq!(focus_with(&mut api), FocusResult::Focused);
        let r = api.calls.iter().position(|c| *c == "restore").unwrap();
        let s = api.calls.iter().position(|c| *c == "set_foreground").unwrap();
        assert!(r < s);
    }

    #[test]
    fn not_minimized_is_not_restored() {
        let mut api = FakeApi { found: true, fg_after: Some(0), ..Default::default() };
        assert_eq!(focus_with(&mut api), FocusResult::Focused);
        assert!(!api.calls.contains(&"restore"));
    }

    #[test]
    fn focused_on_third_probe() {
        let mut api = FakeApi { found: true, fg_after: Some(2), ..Default::default() };
        assert_eq!(focus_with(&mut api), FocusResult::Focused);
        assert_eq!(api.probes, 3);
    }

    #[test]
    fn never_focused_is_refused_after_six_probes() {
        let mut api = FakeApi { found: true, fg_after: None, ..Default::default() };
        assert_eq!(focus_with(&mut api), FocusResult::Refused);
        assert_eq!(api.probes, 6);
        assert_eq!(api.calls.iter().filter(|c| **c == "sleep").count(), 5);
    }

    fn base() -> WindowInfo {
        WindowInfo {
            visible: true,
            owned: false,
            tool_window: false,
            title_len: 6,
            class: "Chrome_WidgetWin_1".into(),
            pid: 100,
            exe: Some("Claude.exe".into()),
        }
    }

    #[test]
    fn filter_accepts_claude_in_both_cases() {
        assert!(matches(&base(), 1));
        let mut w = base();
        w.exe = Some("claude.exe".into());
        assert!(matches(&w, 1));
    }

    #[test]
    fn filter_rejects_everything_else() {
        let cases: Vec<Box<dyn Fn(&mut WindowInfo)>> = vec![
            Box::new(|w| w.visible = false),
            Box::new(|w| w.owned = true),
            Box::new(|w| w.tool_window = true),
            Box::new(|w| w.title_len = 0),
            Box::new(|w| w.class = "ConsoleWindowClass".into()),
            Box::new(|w| w.class = "CASCADIA_HOSTING_WINDOW_CLASS".into()),
            Box::new(|w| w.exe = Some("msedgewebview2.exe".into())),
            Box::new(|w| w.exe = None),
            Box::new(|w| w.pid = 1),
        ];
        for (i, f) in cases.iter().enumerate() {
            let mut w = base();
            f(&mut w);
            assert!(!matches(&w, 1), "case {i}");
        }
    }

    /// Lists only: finds the window and prints its exe. Never restores or activates anything.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn enumerate_only() {
        let mut api = imp::RealApi::new();
        let h = api.find_claude();
        println!("found: {}", h.is_some());
        if let Some(h) = h {
            println!("exe: {:?}", api.exe_of(h));
        }
    }
}
