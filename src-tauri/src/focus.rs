//! "Ir a Claude": brings the already-open Claude desktop window to the front.
//! It only lists top-level windows and activates one. It never launches anything,
//! never touches files and never opens a connection.
use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FocusResult {
    Focused,
    Refused,
    NotFound,
}

#[cfg(windows)]
pub fn focus_claude() -> FocusResult {
    imp::focus()
}

#[cfg(not(windows))]
pub fn focus_claude() -> FocusResult {
    FocusResult::NotFound
}

#[cfg(windows)]
mod imp {
    use super::FocusResult;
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

    const ELECTRON_CLASS: &str = "Chrome_WidgetWin_1";
    const EXE_NAME: &str = "claude.exe";

    struct Search {
        own_pid: u32,
        found: HWND,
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

    unsafe fn is_claude_window(hwnd: HWND, own_pid: u32) -> bool {
        if IsWindowVisible(hwnd) == 0 || !GetWindow(hwnd, GW_OWNER).is_null() {
            return false;
        }
        if (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW != 0 {
            return false;
        }
        if GetWindowTextLengthW(hwnd) <= 0 {
            return false;
        }
        let mut cls = [0u16; 64];
        let n = GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
        if n <= 0 || String::from_utf16_lossy(&cls[..n as usize]) != ELECTRON_CLASS {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == own_pid {
            return false;
        }
        exe_name_of(pid).map_or(false, |n| n.eq_ignore_ascii_case(EXE_NAME))
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> i32 {
        let search = &mut *(lparam as *mut Search);
        if is_claude_window(hwnd, search.own_pid) {
            search.found = hwnd;
            return 0;
        }
        1
    }

    pub fn focus() -> FocusResult {
        unsafe {
            let mut search = Search { own_pid: GetCurrentProcessId(), found: std::ptr::null_mut() };
            EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
            let hwnd = search.found;
            if hwnd.is_null() {
                return FocusResult::NotFound;
            }
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd);
            for _ in 0..5 {
                if GetForegroundWindow() == hwnd {
                    return FocusResult::Focused;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            if GetForegroundWindow() == hwnd {
                FocusResult::Focused
            } else {
                FocusResult::Refused
            }
        }
    }
}
