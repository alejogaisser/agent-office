use crate::focus::{self, FocusResult};
use crate::logging;
use crate::worker::WorkerMsg;
use office_core::{Catalog, Snapshot};
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;
use tauri::State;

pub struct AppState {
    pub tx: Sender<WorkerMsg>,
    pub ambient_fps: u32,
    /// Effective limit (clamped by the core), so the UI text matches the behaviour.
    pub finished_max_minutes: u32,
    // graphics: present if a test clock was configured at startup.
    pub test_hour_path: Option<std::path::PathBuf>,
}

#[tauri::command]
pub async fn get_snapshot(state: State<'_, AppState>) -> Result<Snapshot, String> {
    let (tx, rx) = channel();
    state.tx.send(WorkerMsg::Snapshot(tx)).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(30)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_visible(state: State<'_, AppState>, visible: bool) {
    let _ = state.tx.send(WorkerMsg::Visible(visible));
}

#[tauri::command]
pub fn get_ambient_fps(state: State<'_, AppState>) -> u32 {
    state.ambient_fps
}

#[tauri::command]
pub fn get_catalog() -> Catalog {
    office_core::roles::catalog()
}

#[tauri::command]
pub fn get_finished_max_minutes(state: State<'_, AppState>) -> u32 {
    state.finished_max_minutes
}

/// Brings the open Claude desktop window to the front. Logs only the result.
#[tauri::command]
pub fn focus_claude() -> FocusResult {
    let r = focus::focus_claude();
    logging::log(&format!("focus_claude {r:?}"));
    r
}

/// Re-reads the real minimized state (the UI calls this on its first interaction while it thinks it is minimized).
#[tauri::command]
pub fn sync_window_state(window: tauri::Window) {
    crate::apply_minimized(&window, window.is_minimized().unwrap_or(false));
}

// graphics: test data is only re-read when explicitly enabled at startup.
#[tauri::command]
pub fn get_graphics_test_hour(state: State<'_, AppState>) -> Option<String> {
    let path = state.test_hour_path.as_ref()?;
    office_core::Config::load(path).0.test_hour
}
