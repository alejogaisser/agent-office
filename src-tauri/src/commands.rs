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

/// An id without the shape of a session id of any tool never reaches the worker.
fn ask_dismiss(tx: &Sender<WorkerMsg>, session_id: String) -> Result<bool, String> {
    if !office_core::tool::valid_session_id(&session_id) {
        return Ok(false);
    }
    let (reply, rx) = channel();
    tx.send(WorkerMsg::Dismiss { session_id, reply }).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
}

/// Fase 1: «Dar por terminada». True only when the core hid the session; false for an unknown or malformed id,
/// or for a session that works or waits on a question or a permission (the UI says it came back to work).
#[tauri::command]
pub async fn dismiss_session(state: State<'_, AppState>, session_id: String) -> Result<bool, String> {
    ask_dismiss(&state.tx, session_id)
}

/// An id without the shape of the id of a place never reaches the worker.
fn ask_dismiss_task(tx: &Sender<WorkerMsg>, place_id: String) -> Result<bool, String> {
    if !office_core::place::valid_place_id(&place_id) {
        return Ok(false);
    }
    let (reply, rx) = channel();
    tx.send(WorkerMsg::DismissTask { place_id, reply }).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())
}

/// «Dar por terminada» for a task (`PlaceView.id`). True only when the core hid all of its sessions; if one works or
/// waits on a question or a permission, it hides none.
#[tauri::command]
pub async fn dismiss_task(state: State<'_, AppState>, place_id: String) -> Result<bool, String> {
    ask_dismiss_task(&state.tx, place_id)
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
    use super::*;

    const UUID: &str = "abcdef01-1111-4111-8111-111111111111";

    #[test]
    fn a_malformed_id_is_refused_without_a_message() {
        let (tx, inbox) = channel();
        for id in [
            String::new(),
            "../x".into(),
            "codex:".into(),
            r"codex:..\x".into(),
            ":x".into(),
            "a b:1".into(),
            "a".repeat(300),
            format!("codex:{}", "a".repeat(300)),
            format!("{}:x", "a".repeat(33)),
            format!("{UUID}\n"),
            format!("codex:{UUID}\n"),
            "codex:x:y".into(),
            "Codex:x".into(),
            format!("claude:{UUID}"),
        ] {
            assert_eq!(ask_dismiss(&tx, id.clone()), Ok(false), "{id:?}");
            assert_eq!(ask_dismiss_task(&tx, id.clone()), Ok(false), "{id:?}");
            assert!(inbox.try_recv().is_err(), "{id:?}");
        }
    }

    #[test]
    fn only_the_shape_of_a_place_reaches_the_worker() {
        let (tx, inbox) = channel();
        for id in ["task:", "task:0123456789ABCDEF", "task:0123456789abcde", "task:0123456789abcdef0", r"task:..\..\..\windows", "proj:0123456789abcdef/"] {
            assert_eq!(ask_dismiss_task(&tx, id.into()), Ok(false), "{id:?}");
        }
        assert!(inbox.try_recv().is_err());
        let ids = ["task:0123456789abcdef".to_string(), UUID.into(), format!("codex:{UUID}")];
        let worker = std::thread::spawn(move || {
            let mut seen = Vec::new();
            while let Ok(WorkerMsg::DismissTask { place_id, reply }) = inbox.recv() {
                let _ = reply.send(seen.is_empty());
                seen.push(place_id);
            }
            seen
        });
        let answers = ids.clone().map(|id| ask_dismiss_task(&tx, id).unwrap());
        assert_eq!(answers, [true, false, false], "the answer is the one of the worker");
        drop(tx);
        assert_eq!(worker.join().unwrap(), ids);
    }

    #[test]
    fn the_ids_of_every_tool_reach_the_worker_as_they_came() {
        let ids = [UUID.to_string(), "sesion_inventada-1".into(), format!("codex:{UUID}"), "otra-ia:ses_01".into()];
        let (tx, inbox) = channel();
        let worker = std::thread::spawn(move || {
            let mut seen = Vec::new();
            while let Ok(WorkerMsg::Dismiss { session_id, reply }) = inbox.recv() {
                seen.push(session_id);
                let _ = reply.send(true);
            }
            seen
        });
        for id in &ids {
            assert_eq!(ask_dismiss(&tx, id.clone()), Ok(true), "{id}");
        }
        drop(tx);
        assert_eq!(worker.join().unwrap(), ids);
        assert!(!office_core::usage::safe_id(&ids[2]), "`safe_id` stays strict");
    }
}
