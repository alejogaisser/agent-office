//! Threshold alert policy for a reconstructed five-hour block.
use crate::quota::{QuotaSnapshot, QuotaStatus};

pub const DEFAULT_THRESHOLD: u32 = 80;

pub fn threshold(value: &serde_json::Value) -> (u32, bool) {
    match value.as_u64().filter(|value| (1..=100).contains(value)) {
        Some(value) => (value as u32, false),
        None => (DEFAULT_THRESHOLD, true),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct QuotaNotice {
    pub threshold: u32,
    pub resets_at: i64,
}

#[derive(Clone, Copy)]
struct Window {
    start: i64,
    reset: i64,
    below_observed: bool,
    sent: bool,
}

pub struct AlertTracker {
    threshold: u32,
    window: Option<Window>,
}

impl AlertTracker {
    pub fn new(threshold: u32) -> Self {
        Self {
            threshold,
            window: None,
        }
    }

    pub fn observe(&mut self, view: QuotaSnapshot, now: i64) -> Option<QuotaNotice> {
        if self.window.is_some_and(|window| now >= window.reset) {
            self.window = None;
        }
        if !matches!(view.status, QuotaStatus::Estimated | QuotaStatus::Reached) {
            return None;
        }
        let (start, reset) = (view.start?, view.resets_at?);
        if reset <= now {
            return None;
        }

        let mut window = self
            .window
            .filter(|prior| prior.start < reset && start < prior.reset)
            .unwrap_or(Window {
                start,
                reset,
                below_observed: false,
                sent: false,
            });
        window.start = start;
        window.reset = reset;
        let notice = match view.estimated_percent {
            Some(percent) if percent < u64::from(self.threshold) => {
                window.below_observed = true;
                None
            }
            Some(_) if window.below_observed && !window.sent => {
                window.sent = true;
                Some(QuotaNotice {
                    threshold: self.threshold,
                    resets_at: reset,
                })
            }
            _ => None,
        };
        self.window = Some(window);
        notice
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(start: i64, reset: i64, percent: u64) -> QuotaSnapshot {
        let mut view = QuotaSnapshot::empty(QuotaStatus::Estimated);
        view.start = Some(start);
        view.resets_at = Some(reset);
        view.estimated_percent = Some(percent);
        view
    }

    #[test]
    fn quota_alert_does_not_repeat_after_a_crossing_or_a_corrected_reset() {
        let mut alert = AlertTracker::new(80);
        assert_eq!(alert.observe(sample(5, 100, 85), 10), None);
        assert_eq!(alert.observe(sample(5, 100, 70), 11), None);
        assert_eq!(
            alert.observe(sample(5, 100, 85), 12),
            Some(QuotaNotice {
                threshold: 80,
                resets_at: 100
            })
        );
        assert_eq!(alert.observe(sample(5, 100, 90), 13), None);
        assert_eq!(alert.observe(sample(5, 100, 76), 14), None);

        let mut real = sample(3, 98, 85);
        real.status = QuotaStatus::Reached;
        real.estimated_percent = None;
        assert_eq!(alert.observe(real, 15), None);
        assert_eq!(alert.observe(sample(3, 98, 86), 16), None);

        assert_eq!(alert.observe(sample(98, 200, 70), 99), None);
        assert_eq!(
            alert.observe(sample(98, 200, 80), 100),
            Some(QuotaNotice {
                threshold: 80,
                resets_at: 200
            })
        );
    }

    #[test]
    fn quota_alert_waits_for_a_real_estimate_and_validates_configuration() {
        let mut alert = AlertTracker::new(60);
        assert_eq!(
            alert.observe(QuotaSnapshot::empty(QuotaStatus::Scanning), 1),
            None
        );
        assert_eq!(
            alert.observe(QuotaSnapshot::empty(QuotaStatus::NoHits), 2),
            None
        );
        assert_eq!(alert.observe(sample(0, 200, 50), 3), None);
        assert_eq!(
            alert.observe(sample(0, 200, 60), 4),
            Some(QuotaNotice {
                threshold: 60,
                resets_at: 200
            })
        );
        assert_eq!(threshold(&serde_json::json!(60)), (60, false));
        for value in [
            serde_json::json!(150),
            serde_json::json!("texto"),
            serde_json::Value::Null,
        ] {
            assert_eq!(threshold(&value), (80, true));
        }
    }
}
