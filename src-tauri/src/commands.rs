use crate::focus::{self, FocusResult};
use crate::logging;
use crate::worker::WorkerMsg;
use crate::usage::UsageHost;
use office_core::story::StoryView;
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
    crate::apply_minimized(&window, crate::real_minimized(&window).unwrap_or(false), crate::Via::Sync);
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

/// Fase 1: «Dar por terminada». True only when the core hid the session; false for an unknown or malformed id,
/// or for a session that works or waits on a question or a permission (the UI says it came back to work).
#[tauri::command]
pub async fn dismiss_session(state: State<'_, AppState>, session_id: String) -> Result<bool, String> {
    if !office_core::usage::safe_id(&session_id) {
        return Ok(false);
    }
    let (tx, rx) = channel();
    state.tx.send(WorkerMsg::Dismiss { session_id, reply: tx }).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
}

/// Fase 1: the story of one session, built by the core (ids and numbers, no text). `Ok(None)` for an unknown id.
#[tauri::command]
pub async fn get_story(state: State<'_, AppState>, session_id: String) -> Result<Option<StoryView>, String> {
    if !office_core::usage::safe_id(&session_id) {
        return Ok(None);
    }
    let (tx, rx) = channel();
    state.tx.send(WorkerMsg::Story { session_id, reply: tx }).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
}

// codex: the quota thread publishes only a changed summary and a revision.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaUpdate {
    pub revision: u64,
    pub snapshot: office_core::quota::QuotaSnapshot,
    // codex: rankings and threshold are delivered with the same revision.
    pub rankings: office_core::quota::Rankings,
    pub threshold: u32,
    // codex: totals use the same block and revision as the gauge.
    pub costs: Option<office_core::flow::CostSummary>,
}

#[derive(Default)]
pub struct QuotaChanges {
    pub paths: std::collections::BTreeSet<std::path::PathBuf>,
    pub rescan: bool,
}

pub struct QuotaHost {
    current: std::sync::Mutex<QuotaUpdate>,
    changes: std::sync::Mutex<QuotaChanges>,
    // codex: the UI supplies a session ID only.
    projects: std::path::PathBuf,
}

impl QuotaHost {
    pub fn new(threshold: u32, projects: std::path::PathBuf) -> Self {
        use office_core::quota::{QuotaSnapshot, QuotaStatus};
        Self {
            current: std::sync::Mutex::new(QuotaUpdate {
                revision: 0,
                snapshot: QuotaSnapshot::empty(QuotaStatus::Scanning),
                rankings: office_core::quota::Rankings::default(),
                threshold,
                costs: None,
            }),
            changes: std::sync::Mutex::new(QuotaChanges::default()),
            projects,
        }
    }

    // codex: coalesce path reports without blocking the office worker on disk.
    pub fn changed(&self, paths: &[std::path::PathBuf]) {
        if let Ok(mut changes) = self.changes.lock() {
            for path in paths.iter().filter(|path| path.extension().is_some_and(|ext| ext == "jsonl")) {
                if changes.paths.len() >= 1024 {
                    changes.rescan = true;
                    break;
                }
                changes.paths.insert(path.clone());
            }
        }
    }

    pub fn take_changes(&self) -> QuotaChanges {
        self.changes.lock().map(|mut changes| std::mem::take(&mut *changes)).unwrap_or_default()
    }


    pub fn update(
        &self,
        snapshot: office_core::quota::QuotaSnapshot,
        rankings: office_core::quota::Rankings,
        costs: Option<office_core::flow::CostSummary>,
    ) -> Option<QuotaUpdate> {
        let mut state = self.current.lock().ok()?;
        if state.snapshot == snapshot && state.rankings == rankings && state.costs == costs {
            return None;
        }
        state.revision += 1;
        state.snapshot = snapshot;
        state.rankings = rankings;
        state.costs = costs;
        Some(state.clone())
    }
}

#[tauri::command]
pub fn get_quota(state: State<'_, QuotaHost>) -> Result<QuotaUpdate, String> {
    state.current.lock().map(|value| value.clone()).map_err(|_| "quota unavailable".into())
}

// codex: selected-session transcripts are read off the office and quota workers.
#[tauri::command]
pub async fn get_session_flow(
    state: State<'_, QuotaHost>,
    session_id: String,
) -> Result<Option<office_core::flow::SessionFlow>, String> {
    let projects = state.projects.clone();
    tauri::async_runtime::spawn_blocking(move || office_core::flow::load(&projects, &session_id))
        .await
        .map_err(|_| "flow unavailable".to_string())?
        .map_err(|_| "flow unavailable".to_string())
}
