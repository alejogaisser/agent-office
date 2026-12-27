use crate::model::WaitReason;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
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

// S13: tolerant value so an invalid `controlTimeoutSeconds` does not reset the config.
fn d_control_timeout() -> serde_json::Value {
    serde_json::Value::from(CONTROL_TIMEOUT_DEFAULT_S)
}

/// ADR 0041: most agents of a session that reach the UI. `max_done_shown` is not this limit: it is how many finished
/// ones have their transcript read whole.
pub const PEOPLE_MAX: usize = 200;

pub const CONTROL_TIMEOUT_DEFAULT_S: u32 = 120;
pub const CONTROL_TIMEOUT_MIN_S: u32 = 15;
pub const CONTROL_TIMEOUT_MAX_S: u32 = 600;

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

/// The fields of `object` that `T` can read, each one by itself. The names of the others go to `bad`, never their values.
fn readable<T: DeserializeOwned>(object: Map<String, Value>, prefix: &str, bad: &mut Vec<String>) -> Map<String, Value> {
    let reads = |name: &String, value: &Value| {
        let alone = Map::from_iter([(name.clone(), value.clone())]);
        serde_json::from_value::<T>(Value::Object(alone)).is_ok()
    };
    let (good, wrong): (Map<_, _>, Map<_, _>) = object.into_iter().partition(|(name, value)| reads(name, value));
    bad.extend(wrong.into_iter().map(|(name, _)| format!("{prefix}{name}")));
    good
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
    /// S13: how long the control holds a question before releasing it (15..=600 s).
    #[serde(default = "d_control_timeout")]
    pub control_timeout_seconds: serde_json::Value,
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
            usage_log: true,
            // codex: quota threshold default.
            quota_alert_threshold: d_quota_alert_threshold(),
            stale_after_minutes: d_stale(),
            control_timeout_seconds: d_control_timeout(),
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

    /// S13: effective control timeout in seconds and whether the configured value was invalid.
    /// One function for the host, the hook answer and the UI.
    pub fn control_timeout_s(&self) -> (u32, bool) {
        match self.control_timeout_seconds.as_f64() {
            Some(n) if n.is_finite() => {
                let v = n.round().clamp(CONTROL_TIMEOUT_MIN_S as f64, CONTROL_TIMEOUT_MAX_S as f64) as u32;
                (v, n < CONTROL_TIMEOUT_MIN_S as f64 || n > CONTROL_TIMEOUT_MAX_S as f64)
            }
            _ => (CONTROL_TIMEOUT_DEFAULT_S, true),
        }
    }

    /// «Finished» wait limit in ms, clamped to 1..=10080 minutes.
    pub fn finished_max_ms(&self) -> i64 {
        self.finished_max_minutes.clamp(1, 10_080) as i64 * 60_000
    }

    /// «Vieja» threshold in ms, clamped to 1..=10080 minutes.
    pub fn stale_after_ms(&self) -> i64 {
        self.stale_after_minutes.clamp(1, 10_080) as i64 * 60_000
    }

    /// The config in the bytes of its file, and the names of the fields that use their default because theirs is wrong.
    fn read(bytes: &[u8]) -> Result<(Config, Vec<String>), String> {
        // Windows PowerShell writes the UTF-8 mark
        let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
        let Value::Object(mut fields) = serde_json::from_slice(bytes).map_err(|e| e.to_string())? else {
            return Err("not an object".into());
        };
        let mut bad = Vec::new();
        if let Some(Value::Object(notify)) = fields.get_mut("notify") {
            *notify = readable::<NotifyConfig>(std::mem::take(notify), "notify.", &mut bad);
        }
        let good = readable::<Config>(fields, "", &mut bad);
        let mut cfg: Config = serde_json::from_value(Value::Object(good)).map_err(|e| e.to_string())?;
        // when in doubt, nothing is written down
        cfg.usage_log &= !bad.iter().any(|name| name == "usageLog");
        Ok((cfg, bad))
    }

    /// Loads the config file. Missing -> defaults. A field with a wrong value -> its default. There but impossible to read
    /// or to understand -> defaults with the usage log off: it may say that the user does not want it. Each case but a
    /// good file gives one warning.
    /// `claude_dir` precedence: env AGENT_OFFICE_CLAUDE_DIR > config > default.
    pub fn load(path: &Path) -> (Config, Option<String>) {
        let unknown = |what: &str| {
            let warning = format!("{what} config {}; using defaults, with the usage log off", path.display());
            (Config { usage_log: false, ..Config::default() }, Some(warning))
        };
        let (mut cfg, warning) = match std::fs::read(path) {
            Ok(bytes) => match Config::read(&bytes) {
                Ok((cfg, bad)) if bad.is_empty() => (cfg, None),
                Ok((cfg, bad)) => {
                    let off = if cfg.usage_log { "" } else { " (the usage log is off)" };
                    (cfg, Some(format!("invalid values in {}: {}; using their defaults{off}", path.display(), bad.join(", "))))
                }
                Err(e) => unknown(&format!("invalid ({e})")),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                (Config::default(), Some(format!("cannot read config {}: {e}; using defaults", path.display())))
            }
            Err(e) => unknown(&format!("cannot read ({e})")),
        };
        if let Some(dir) = std::env::var_os(ENV_CLAUDE_DIR) {
            if !dir.is_empty() {
                cfg.claude_dir = PathBuf::from(dir);
            }
        }
        (cfg, warning)
    }
}
