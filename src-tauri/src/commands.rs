use crate::focus::{self, FocusResult};
use crate::logging;
use crate::worker::WorkerMsg;
use crate::usage::UsageHost;
use office_core::{Catalog, Snapshot, TimelineView};
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;
use tauri::State;

pub struct AppState {
    pub tx: Sender<WorkerMsg>,
    pub ambient_fps: u32,
    /// Effective limit (clamped by the core), so the UI text matches the behaviour.
    pub finished_max_minutes: u32,
    /// Effective «vieja» threshold (clamped by the core), for the button's tooltip.
    pub stale_after_minutes: u32,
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

#[tauri::command]
pub fn get_stale_after_minutes(state: State<'_, AppState>) -> u32 {
    state.stale_after_minutes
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

/// «Qué pasó» of one session, built by the core from memory (never stored). `Ok(None)` for
/// an unknown or malformed id. «nuevo» counts from the usage log's last look-away.
#[tauri::command]
pub async fn get_timeline(
    state: State<'_, AppState>,
    usage: State<'_, UsageHost>,
    session_id: String,
) -> Result<Option<TimelineView>, String> {
    if !office_core::usage::safe_id(&session_id) {
        return Ok(None);
    }
    let (tx, rx) = channel();
    state
        .tx
        .send(WorkerMsg::Timeline { session_id, new_since: usage.new_since(), reply: tx })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
}
