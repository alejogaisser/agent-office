//! N3: how much context Main uses, against Claude Code's default auto-compact point.
//! Numbers and a level only; the model id never leaves the core (docs/decisions/0003).
use serde::{Deserialize, Serialize};

pub const WINDOW_200K: u64 = 200_000;
pub const WINDOW_1M: u64 = 1_000_000;
/// Default `auto` window on models with a native 1M window. Source: Claude Code docs,
/// model-config, "Compaction near 400K on a 1M model".
pub const AUTO_1M: u64 = 400_000;
pub const WARN_PERCENT: u32 = 70;
pub const HIGH_PERCENT: u32 = 90;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContextLevel {
    Ok,
    Warn,
    High,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContextView {
    pub used_tokens: u64,
    pub limit_tokens: Option<u64>,
    pub percent: Option<u32>,
    pub level: Option<ContextLevel>,
}

/// Window of the model family, ignoring `[1m]`.
fn family_window(model: &str) -> Option<u64> {
    let lower = model.to_lowercase();
    let at = lower.find("claude-")?;
    let rest = &lower[at + "claude-".len()..];
    let parts: Vec<&str> = rest.split(['-', '@', '[']).collect();
    let first = *parts.first()?;
    if !first.is_empty() && first.chars().all(|c| c.is_ascii_digit()) {
        return Some(WINDOW_200K);
    }
    if !matches!(first, "opus" | "sonnet" | "haiku" | "fable") {
        return None;
    }
    let num = |s: Option<&&str>, max_len: usize| -> Option<u32> {
        let s = *s?;
        if s.is_empty() || s.len() > max_len || !s.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        s.parse().ok()
    };
    let major = num(parts.get(1), 8)?;
    let minor = num(parts.get(2), 2).filter(|m| *m != 0).unwrap_or(0);
    let native = match first {
        "fable" => true,
        "opus" => (major, minor) >= (4, 7),
        "sonnet" => major >= 5,
        _ => (major, minor) >= (5, 5),
    };
    Some(if native { WINDOW_1M } else { WINDOW_200K })
}

fn native_1m(model: &str) -> bool {
    family_window(model) == Some(WINDOW_1M)
}

/// Context window of the model; `[1m]` is assumed to be active, as Claude Code does.
pub fn model_window(model: &str) -> Option<u64> {
    if model.to_lowercase().contains("[1m]") {
        return Some(WINDOW_1M);
    }
    family_window(model)
}

/// Default auto-compact point for the model, raised to 1M when `used` already passes it.
pub fn compact_limit(model: &str, used: u64) -> Option<u64> {
    if native_1m(model) {
        return Some(if used <= AUTO_1M { AUTO_1M } else { WINDOW_1M });
    }
    match model_window(model)? {
        WINDOW_1M => Some(WINDOW_1M),
        WINDOW_200K => Some(if used <= WINDOW_200K { WINDOW_200K } else { WINDOW_1M }),
        _ => None,
    }
}

pub fn context_view(used: u64, model: Option<&str>) -> Option<ContextView> {
    if used == 0 {
        return None;
    }
    let Some(limit) = model.and_then(|m| compact_limit(m, used)) else {
        return Some(ContextView { used_tokens: used, limit_tokens: None, percent: None, level: None });
    };
    let percent = (used as u128 * 100 / limit as u128).min(100) as u32;
    let level = if percent < WARN_PERCENT {
        ContextLevel::Ok
    } else if percent < HIGH_PERCENT {
        ContextLevel::Warn
    } else {
        ContextLevel::High
    };
    Some(ContextView { used_tokens: used, limit_tokens: Some(limit), percent: Some(percent), level: Some(level) })
}
