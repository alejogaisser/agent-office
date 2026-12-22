//! What Codex wrote about its own rate limits in a rollout: percentage, window, reset and sample time.
//! Nothing else is read from `rate_limits` (no plan, credits or names).
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FIVE_HOUR_MINUTES: i64 = 300;
const WEEK_MINUTES: i64 = 10_080;
/// Tolerance between the clock of a sample and this one.
const SKEW_MS: i64 = 5 * 60_000;

/// One window of the general limit. Times are in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexWindow {
    /// Percent used, in tenths. It may pass 1000.
    pub used_tenths: u32,
    pub sampled_at: i64,
    pub resets_at: i64,
}

/// The last valid sample of each window; a window without one is absent.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexLimits {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub five_hour: Option<CodexWindow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub week: Option<CodexWindow>,
}

/// The `rate_limits` object of a `token_count` event. Each window is decoded on its own.
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct RawLimits {
    limit_id: Value,
    primary: Value,
    secondary: Value,
}

/// The windows of one record written at `at`. A window is known by its length, not by its place,
/// and anything doubtful leaves it absent.
pub(super) fn sample(raw: &RawLimits, at: i64) -> CodexLimits {
    let mut limits = CodexLimits::default();
    if raw.limit_id.as_str() != Some("codex") {
        return limits;
    }
    for window in [&raw.primary, &raw.secondary] {
        let Some(minutes) = window.get("window_minutes").and_then(Value::as_i64) else {
            continue;
        };
        let slot = match minutes {
            FIVE_HOUR_MINUTES => &mut limits.five_hour,
            WEEK_MINUTES => &mut limits.week,
            _ => continue,
        };
        if slot.is_none() {
            *slot = read_window(window, minutes, at);
        }
    }
    limits
}

fn read_window(window: &Value, minutes: i64, at: i64) -> Option<CodexWindow> {
    let used = window
        .get("used_percent")?
        .as_f64()
        .filter(|used| used.is_finite() && *used >= 0.0)?;
    // Codex writes the reset in seconds.
    let resets_at = window.get("resets_at")?.as_i64()?.checked_mul(1000)?;
    let latest = at.saturating_add(minutes * 60_000 + SKEW_MS);
    (resets_at > at && resets_at <= latest).then(|| CodexWindow {
        used_tenths: (used * 10.0).round() as u32,
        sampled_at: at,
        resets_at,
    })
}

fn newer(slot: &mut Option<CodexWindow>, other: Option<CodexWindow>, now: i64) {
    let Some(other) = other.filter(|window| window.sampled_at <= now.saturating_add(SKEW_MS))
    else {
        return;
    };
    // A stored sample from the future means the clock went back: it must not block fresh ones.
    let kept = slot.filter(|old| old.sampled_at <= now.saturating_add(SKEW_MS));
    if kept.map_or(true, |old| other.sampled_at > old.sampled_at) {
        *slot = Some(other);
    }
}

impl CodexLimits {
    fn windows(&self) -> impl Iterator<Item = CodexWindow> {
        [self.five_hour, self.week].into_iter().flatten()
    }

    /// Keep, per window, the latest sample. A sample from the future is ignored.
    pub fn merge(&mut self, other: CodexLimits, now: i64) {
        newer(&mut self.five_hour, other.five_hour, now);
        newer(&mut self.week, other.week, now);
    }

    /// The windows that still hold at `now`: a reset or a future sample leaves no data.
    pub fn valid_at(&self, now: i64) -> CodexLimits {
        let holds = |window: &CodexWindow| {
            window.resets_at > now && window.sampled_at <= now.saturating_add(SKEW_MS)
        };
        CodexLimits {
            five_hour: self.five_hour.filter(holds),
            week: self.week.filter(holds),
        }
    }

    /// The next reset after `now`.
    pub fn next_expiry(&self, now: i64) -> Option<i64> {
        self.windows()
            .map(|window| window.resets_at)
            .filter(|&at| at > now)
            .min()
    }

    /// Time of the newest stored sample, whether or not it still holds.
    pub(super) fn latest_sample(&self) -> Option<i64> {
        self.windows().map(|window| window.sampled_at).max()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const AT: i64 = 1_800_000_000_000;
    const RESET: i64 = AT / 1000 + 3600;

    fn window(used: impl Into<Value>, minutes: i64, resets_at: i64) -> Value {
        json!({"used_percent": used.into(), "window_minutes": minutes, "resets_at": resets_at})
    }

    fn five() -> Value {
        window(41.0, 300, RESET)
    }

    fn week() -> Value {
        window(12.5, 10_080, RESET + 86_400)
    }

    fn read(rate_limits: Value) -> CodexLimits {
        sample(&RawLimits::deserialize(rate_limits).unwrap(), AT)
    }

    fn both(primary: Value, secondary: Value) -> CodexLimits {
        read(json!({"limit_id":"codex","primary":primary,"secondary":secondary}))
    }

    #[test]
    fn a_window_is_known_by_its_length_in_either_place() {
        let expected = both(five(), week());
        assert_eq!(
            expected.five_hour,
            Some(CodexWindow {
                used_tenths: 410,
                sampled_at: AT,
                resets_at: RESET * 1000
            })
        );
        assert_eq!(expected.week.map(|w| w.used_tenths), Some(125));
        assert_eq!(both(week(), five()), expected);
        assert_eq!(
            both(window(0, 300, RESET), week())
                .five_hour
                .map(|w| w.used_tenths),
            Some(0)
        );
    }

    #[test]
    fn a_percentage_over_one_hundred_is_kept() {
        let limits = both(window(104.5, 300, RESET), week());
        assert_eq!(limits.five_hour.map(|w| w.used_tenths), Some(1045));
    }

    #[test]
    fn a_doubtful_window_is_absent_and_leaves_the_other() {
        let good = both(five(), week());
        let bad = [
            Value::Null,
            json!("forma inventada"),
            json!([41.0, 300, RESET]),
            window(41.0, 60, RESET),
            json!({"used_percent":41.0,"resets_at":RESET}),
            window(-1.0, 300, RESET),
            window("41", 300, RESET),
            window(Value::Null, 300, RESET),
            json!({"used_percent":41.0,"window_minutes":300}),
            window(41.0, 300, AT / 1000),
            window(41.0, 300, AT / 1000 - 1),
            window(41.0, 300, AT / 1000 + 300 * 60 + 301),
            json!({"used_percent":41.0,"window_minutes":300,"resets_at":"pronto"}),
            window(41.0, 300, i64::MAX),
        ];
        for value in bad {
            let limits = both(value.clone(), week());
            assert_eq!(limits.five_hour, None, "{value}");
            assert_eq!(limits.week, good.week, "{value}");
        }
        // The last instant the rule allows: sample + window + 5 minutes.
        let edge = window(41.0, 300, AT / 1000 + 300 * 60 + 300);
        assert!(both(edge, week()).five_hour.is_some());
        assert_eq!(
            read(json!({"limit_id":"codex","secondary":week()})).five_hour,
            None
        );
    }

    #[test]
    fn a_sample_from_the_future_is_not_merged() {
        let found = both(five(), week());
        let mut limits = CodexLimits::default();
        limits.merge(found, AT - SKEW_MS - 1);
        assert_eq!(limits, CodexLimits::default());
        limits.merge(found, AT - SKEW_MS);
        assert_eq!(limits, found);
        // A clock that goes back further than the tolerance shows no data.
        assert_eq!(limits.valid_at(AT - SKEW_MS - 1), CodexLimits::default());
    }

    #[test]
    fn another_bucket_or_none_gives_nothing() {
        for limit_id in [json!("otro_inventado"), Value::Null, json!(7)] {
            let limits = read(json!({"limit_id":limit_id,"primary":five(),"secondary":week()}));
            assert_eq!(limits, CodexLimits::default());
        }
        let limits = read(json!({"primary":five(),"secondary":week()}));
        assert_eq!(limits, CodexLimits::default());
    }
}
