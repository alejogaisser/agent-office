//! «Opciones» (S8, US2/US7/US17): one read-only query and one event. Nothing here changes a
//! setting or writes a file. The delivery state of the Windows notices lives only in memory.
use office_core::config::NotifyConfig;
use office_core::usage::{self, UsageEvent};
use office_core::Config;
use serde::Serialize;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

use crate::usage::{UsageHost, UsageStatus};

/// How many marks the card shows.
const RECENT_MARKS: usize = 10;
/// The same bound `setAmbient` applies in the scene (`scene/renderer.ts`).
const MAX_AMBIENT_FPS: u32 = 30;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What the app started with (the config is read once) plus the last delivery.
pub struct OptionsState {
    notify: NotifyConfig,
    ambient_fps: u32,
    /// Effective limit-alert threshold (S6 `quotaAlertThreshold`, validated at load).
    alert_threshold_pct: Option<u8>,
    /// `(delivered, when)` of the last Windows notice.
    last: Mutex<Option<(bool, i64)>>,
}

impl OptionsState {
    pub fn new(cfg: &Config) -> OptionsState {
        OptionsState {
            notify: cfg.notify,
            ambient_fps: cfg.ambient_fps.min(MAX_AMBIENT_FPS),
            alert_threshold_pct: Some(cfg.quota_alert_threshold_pct()),
            last: Mutex::new(None),
        }
    }

    /// Notes one delivery. `true` when the shown state changed (first one, or delivered flipped).
    pub(crate) fn note(&self, ok: bool, at: i64) -> bool {
        let Ok(mut g) = self.last.lock() else { return false };
        let changed = g.map(|(o, _)| o) != Some(ok);
        *g = Some((ok, at));
        changed
    }
}

/// Tells the UI when the delivery state changed. Called by the toast thread.
pub fn note_delivery(app: &AppHandle, ok: bool) {
    let Some(st) = app.try_state::<OptionsState>() else { return };
    if st.note(ok, now_ms()) {
        let _ = app.emit("office://options-changed", ());
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
struct LastDelivery {
    ok: bool,
    at: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OptionsStatus {
    notify: NotifyConfig,
    alert_threshold_pct: Option<u8>,
    last_delivery: Option<LastDelivery>,
    usage: UsageStatus,
    usage_first_at: Option<i64>,
    /// Up to 10 lines, newest first, written again by `usage::encode` (no content).
    usage_recent: Vec<String>,
    ambient_fps: u32,
}

fn build(state: &OptionsState, usage_host: &UsageHost) -> OptionsStatus {
    let dir = usage_host.dir();
    OptionsStatus {
        notify: state.notify,
        alert_threshold_pct: state.alert_threshold_pct,
        last_delivery: state.last.lock().ok().and_then(|g| *g).map(|(ok, at)| LastDelivery { ok, at }),
        usage: usage_host.status(),
        usage_first_at: dir.and_then(usage::first_at),
        usage_recent: dir
            .map(|d| usage::recent(d, RECENT_MARKS).iter().map(|(at, ev): &(i64, UsageEvent)| usage::encode(*at, ev)).collect())
            .unwrap_or_default(),
        ambient_fps: state.ambient_fps,
    }
}

#[tauri::command]
pub fn get_options_status(state: tauri::State<'_, OptionsState>, usage: tauri::State<'_, UsageHost>) -> OptionsStatus {
    build(&state, &usage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_core::usage::{Action, UsageLog};

    #[test]
    fn options_note_delivery_flips() {
        let st = OptionsState::new(&Config::default());
        assert!(st.note(true, 1), "the first one is a change");
        assert!(!st.note(true, 2), "same state, no event");
        assert!(st.note(false, 3), "delivered -> not delivered");
        assert!(!st.note(false, 4));
        assert!(st.note(true, 5), "not delivered -> delivered clears the note");
        assert_eq!(*st.last.lock().unwrap(), Some((true, 5)));
        let fresh = OptionsState::new(&Config::default());
        assert!(fresh.note(false, 1));
    }

    #[test]
    fn options_status_ambient_clamped() {
        let mut cfg = Config::default();
        cfg.ambient_fps = 99;
        let host = UsageHost::at(None, 0);
        assert_eq!(build(&OptionsState::new(&cfg), &host).ambient_fps, 30);
        cfg.ambient_fps = 0;
        assert_eq!(build(&OptionsState::new(&cfg), &host).ambient_fps, 0);
        cfg.ambient_fps = 24;
        assert_eq!(build(&OptionsState::new(&cfg), &host).ambient_fps, 24);
    }

    #[test]
    fn options_threshold_from_config() {
        let st = OptionsState::new(&Config::default());
        let s = build(&st, &UsageHost::at(None, 0));
        assert_eq!(s.alert_threshold_pct, Some(80));
        let mut cfg = Config::default();
        cfg.quota_alert_threshold = serde_json::json!(65);
        assert_eq!(build(&OptionsState::new(&cfg), &UsageHost::at(None, 0)).alert_threshold_pct, Some(65));
        cfg.quota_alert_threshold = serde_json::json!("x");
        assert_eq!(build(&OptionsState::new(&cfg), &UsageHost::at(None, 0)).alert_threshold_pct, Some(80));
        assert_eq!(s.last_delivery, None);
        assert!(!s.usage.enabled && s.usage_first_at.is_none() && s.usage_recent.is_empty());
        let v = serde_json::to_value(&s).unwrap();
        assert!(v["lastDelivery"].is_null());
        assert_eq!(v["alertThresholdPct"], 80);
        assert_eq!(v["notify"]["permission"], true);
        assert_eq!(v["notify"]["question"], false);
    }

    #[test]
    fn options_status_reads_marks_without_content() {
        let dir = std::env::temp_dir().join(format!("ao-options-test-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut log = UsageLog::new(&dir);
        log.append(100, &UsageEvent::Focus { startup: true }).unwrap();
        for i in 0..12 {
            log.append(200 + i, &UsageEvent::Action { what: Action::Card, session: Some("s-1".into()), tab: None }).unwrap();
        }
        let host = UsageHost::at(Some(dir.clone()), 0);
        let s = build(&OptionsState::new(&Config::default()), &host);
        assert!(s.usage.enabled);
        assert_eq!(s.usage_first_at, Some(100));
        assert_eq!(s.usage_recent.len(), 10);
        assert_eq!(s.usage_recent[0], "211 act card s=s-1");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
