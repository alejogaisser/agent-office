use crate::model::WaitReason;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const ENV_CLAUDE_DIR: &str = "AGENT_OFFICE_CLAUDE_DIR";

fn default_claude_dir() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default();
    home.join(".claude")
}

fn d_claude_dir() -> PathBuf {
    default_claude_dir()
}
fn d_active() -> u32 {
    30
}
fn d_sleep() -> u32 {
    300
}
fn d_grace() -> u32 {
    30
}
fn d_done() -> u32 {
    8
}
fn d_fps() -> u32 {
    24
}
fn d_poll() -> u32 {
    3000
}
fn d_initial() -> u64 {
    8_388_608
}
fn d_relay() -> u32 {
    600
}
fn d_finished() -> u32 {
    240
}
fn d_stale() -> u32 {
    60
}
fn d_true() -> bool {
    true
}

// codex: represent an invalid quota threshold without resetting the rest of config.
fn d_quota_alert_threshold() -> serde_json::Value {
    serde_json::Value::from(crate::quota_alert::DEFAULT_THRESHOLD)
}

/// Which waits raise a Windows notification (A4: only «Permiso» is on by default).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotifyConfig {
    pub permission: bool,
    pub question: bool,
    pub finished: bool,
}

impl Default for NotifyConfig {
    fn default() -> Self {
        NotifyConfig { permission: true, question: false, finished: false }
    }
}

impl NotifyConfig {
    pub fn allows(&self, r: WaitReason) -> bool {
        match r {
            WaitReason::Permission => self.permission,
            WaitReason::Question => self.question,
            WaitReason::Finished => self.finished,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default = "d_claude_dir")]
    pub claude_dir: PathBuf,
    #[serde(default = "d_active")]
    pub active_window_minutes: u32,
    #[serde(default = "d_sleep")]
    pub sleep_after_seconds: u32,
    #[serde(default = "d_grace")]
    pub closed_grace_seconds: u32,
    #[serde(default = "d_done")]
    pub max_done_shown: u32,
    #[serde(default = "d_fps")]
    pub ambient_fps: u32,
    #[serde(default = "d_poll")]
    pub poll_fallback_ms: u32,
    #[serde(default = "d_initial")]
    pub max_initial_read_bytes: u64,
    #[serde(default = "d_true")]
    pub use_session_registry: bool,
    #[serde(default = "d_relay")]
    pub relay_window_seconds: u32,
    /// A «finished» wait leaves the list after this long (minutes).
    #[serde(default = "d_finished")]
    pub finished_max_minutes: u32,
    #[serde(default)]
    pub notify: NotifyConfig,
    // graphics: optional clock override in HH:MM.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub test_hour: Option<String>,
    /// Local usage log (no content). On by default; `usageLog: false` turns it off.
    #[serde(default = "d_true")]
    pub usage_log: bool,
    // codex: validated at quota startup so malformed values leave other settings active.
    #[serde(default = "d_quota_alert_threshold")]
    pub quota_alert_threshold: serde_json::Value,
    /// A session with no activity for this long (minutes) is «vieja» and hidden
    /// from the building list by default (S4b).
    #[serde(default = "d_stale")]
    pub stale_after_minutes: u32,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            claude_dir: d_claude_dir(),
            active_window_minutes: d_active(),
            sleep_after_seconds: d_sleep(),
            closed_grace_seconds: d_grace(),
            max_done_shown: d_done(),
            ambient_fps: d_fps(),
            poll_fallback_ms: d_poll(),
            max_initial_read_bytes: d_initial(),
            use_session_registry: true,
            relay_window_seconds: d_relay(),
            finished_max_minutes: d_finished(),
            notify: NotifyConfig::default(),
            test_hour: None,
            usage_log: true,
            // codex: quota threshold default.
            quota_alert_threshold: d_quota_alert_threshold(),
            stale_after_minutes: d_stale(),
        }
    }
}

impl Config {
    // codex: effective S6 threshold shared with S8 Options.
    pub fn quota_alert_threshold_pct(&self) -> u8 {
        crate::quota_alert::threshold(&self.quota_alert_threshold).0 as u8
    }

    pub fn quota_alert_threshold_invalid(&self) -> bool {
        crate::quota_alert::threshold(&self.quota_alert_threshold).1
    }

    /// «Finished» wait limit in ms, clamped to 1..=10080 minutes.
    pub fn finished_max_ms(&self) -> i64 {
        self.finished_max_minutes.clamp(1, 10_080) as i64 * 60_000
    }

    /// «Vieja» threshold in ms, clamped to 1..=10080 minutes.
    pub fn stale_after_ms(&self) -> i64 {
        self.stale_after_minutes.clamp(1, 10_080) as i64 * 60_000
    }

    /// Loads the config file. Missing or invalid -> defaults plus one warning.
    /// `claude_dir` precedence: env AGENT_OFFICE_CLAUDE_DIR > config > default.
    pub fn load(path: &Path) -> (Config, Option<String>) {
        let (mut cfg, warning) = match std::fs::read(path) {
            Ok(bytes) => match serde_json::from_slice::<Config>(&bytes) {
                Ok(c) => (c, None),
                Err(e) => (
                    Config::default(),
                    Some(format!("invalid config {}: {e}; using defaults", path.display())),
                ),
            },
            Err(e) => (
                Config::default(),
                Some(format!("cannot read config {}: {e}; using defaults", path.display())),
            ),
        };
        if let Some(dir) = std::env::var_os(ENV_CLAUDE_DIR) {
            if !dir.is_empty() {
                cfg.claude_dir = PathBuf::from(dir);
            }
        }
        (cfg, warning)
    }
}
