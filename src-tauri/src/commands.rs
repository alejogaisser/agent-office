use crate::focus::{self, FocusResult};
use crate::logging;
use crate::worker::WorkerMsg;
use office_core::story::StoryView;
use office_core::Snapshot;
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;
use tauri::State;

pub struct AppState {
    pub tx: Sender<WorkerMsg>,
    pub ambient_fps: u32,
}

#[tauri::command]
pub async fn get_snapshot(state: State<'_, AppState>) -> Result<Snapshot, String> {
    let (tx, rx) = channel();
    state.tx.send(WorkerMsg::Snapshot(tx)).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(30)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_visible(state: State<'_, AppState>, res: State<'_, crate::resources::ResourcesHost>, visible: bool) {
    let _ = state.tx.send(WorkerMsg::Visible(visible));
    res.set_active(visible);
}

#[tauri::command]
pub fn get_ambient_fps(state: State<'_, AppState>) -> u32 {
    state.ambient_fps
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

/// Claude ids pass `safe_id`; a Codex `codex:<uuid>` is checked apart, so `safe_id` stays strict.
fn dismissable_id(id: &str) -> bool {
    office_core::usage::safe_id(id) || office_core::codex::session_uuid(id).is_some()
}

/// Fase 1: «Dar por terminada». True only when the core hid the session; false for an unknown or malformed id,
/// or for a session that works or waits on a question or a permission (the UI says it came back to work).
#[tauri::command]
pub async fn dismiss_session(state: State<'_, AppState>, session_id: String) -> Result<bool, String> {
    if !dismissable_id(&session_id) {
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

/// N2: where agent definitions are read from, and what was already read.
pub struct AgentCards {
    pub claude_dir: std::path::PathBuf,
    pub cache: std::sync::Arc<std::sync::Mutex<office_core::agent_def::DefCache>>,
}

/// N2: the definition of an agent in its installed plugin (description, model, prompt). Read-only and
/// on demand: one call per card opened, on the blocking pool, never in the UI thread, the worker or a delta.
/// The log line has the status, the prompt size and the time, and no names.
#[tauri::command]
pub async fn get_agent_card(
    cards: State<'_, AgentCards>,
    plugin: Option<String>,
    name: String,
) -> Result<office_core::agent_def::AgentCard, String> {
    let claude_dir = cards.claude_dir.clone();
    let cache = cards.cache.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let card = {
            let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
            office_core::agent_def::card(&claude_dir, plugin.as_deref(), &name, &mut cache)
        };
        logging::log(&format!(
            "agent_card status={:?} bytes={} us={}",
            card.status,
            card.prompt_bytes,
            started.elapsed().as_micros()
        ));
        card
    })
    .await
    .map_err(|e| e.to_string())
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
    // N4: what Codex reports about its own limits; absent without any window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex: Option<office_core::codex::CodexLimits>,
}

#[derive(Default)]
pub struct QuotaChanges {
    pub paths: std::collections::BTreeSet<std::path::PathBuf>,
    pub rescan: bool,
}

pub struct QuotaHost {
    current: std::sync::Mutex<QuotaUpdate>,
    changes: std::sync::Mutex<QuotaChanges>,
}

impl QuotaHost {
    pub fn new(threshold: u32) -> Self {
        use office_core::quota::{QuotaSnapshot, QuotaStatus};
        Self {
            current: std::sync::Mutex::new(QuotaUpdate {
                revision: 0,
                snapshot: QuotaSnapshot::empty(QuotaStatus::Scanning),
                rankings: office_core::quota::Rankings::default(),
                threshold,
                costs: None,
                codex: None,
            }),
            changes: std::sync::Mutex::new(QuotaChanges::default()),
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

    /// N4: the Codex half of the update; `update` keeps it, and this one keeps Claude's.
    pub fn update_codex(&self, limits: office_core::codex::CodexLimits) -> Option<QuotaUpdate> {
        let mut state = self.current.lock().ok()?;
        let codex = (limits != Default::default()).then_some(limits);
        if state.codex == codex {
            return None;
        }
        state.revision += 1;
        state.codex = codex;
        Some(state.clone())
    }
}

#[tauri::command]
pub fn get_quota(state: State<'_, QuotaHost>) -> Result<QuotaUpdate, String> {
    state.current.lock().map(|value| value.clone()).map_err(|_| "quota unavailable".into())
}

#[cfg(test)]
mod dismiss_tests {
    use super::dismissable_id;

    #[test]
    fn dismiss_accepts_claude_and_codex_ids() {
        let uuid = "abcdef01-1111-4111-8111-111111111111";
        assert!(dismissable_id(uuid));
        assert!(dismissable_id("sesion_inventada-1"));
        assert!(dismissable_id(&format!("codex:{uuid}")));
        for id in [
            "codex:".to_string(),
            r"codex:..\x".to_string(),
            format!("codex:{uuid}x"),
            format!("codex:{}", uuid.to_uppercase()),
            format!("otro:{uuid}"),
        ] {
            assert!(!dismissable_id(&id), "{id}");
        }
        assert!(!office_core::usage::safe_id(&format!("codex:{uuid}")));
    }
}
