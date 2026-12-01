//! Consumption windows reconstructed from on-disk activity and reported resets.
use serde::Serialize;

pub const WINDOW_MS: i64 = 5 * 60 * 60 * 1000;
pub const HISTORY_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input: u64,
    pub cache_write: u64,
    pub cache_read: u64,
    pub output: u64,
}

impl Usage {
    /// A2 uses tenths of a token to preserve the weighted cache contribution.
    pub fn counted_tenths(self) -> u128 {
        (u128::from(self.input) + u128::from(self.cache_write) + u128::from(self.output)) * 10
            + u128::from(self.cache_read)
    }

    fn add(&mut self, value: Self) {
        self.input = self.input.saturating_add(value.input);
        self.cache_write = self.cache_write.saturating_add(value.cache_write);
        self.cache_read = self.cache_read.saturating_add(value.cache_read);
        self.output = self.output.saturating_add(value.output);
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Activity {
    pub at: i64,
    pub usage: Option<Usage>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct RateHit {
    pub at: i64,
    pub resets_at: i64,
}

impl RateHit {
    pub fn valid(self) -> bool {
        self.at >= self.resets_at.saturating_sub(WINDOW_MS) && self.at < self.resets_at
    }

    fn block(self) -> Block {
        Block {
            start: self.resets_at - WINDOW_MS,
            reset: self.resets_at,
            exact: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Block {
    start: i64,
    reset: i64,
    exact: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QuotaStatus {
    Scanning,
    Unavailable,
    NoHits,
    NoActivity,
    Estimated,
    Reached,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub status: QuotaStatus,
    pub start: Option<i64>,
    pub resets_at: Option<i64>,
    pub usage: Usage,
    pub counted_tenths: u64,
    pub estimated_percent: Option<u64>,
    pub calibration_samples: usize,
}

impl QuotaSnapshot {
    pub fn empty(status: QuotaStatus) -> Self {
        Self {
            status,
            start: None,
            resets_at: None,
            usage: Usage::default(),
            counted_tenths: 0,
            estimated_percent: None,
            calibration_samples: 0,
        }
    }
}

/// A3 block reconstruction. Reset events can move the block's start backward.
/// Equal timestamps are processed as activity followed by the reported reset.
fn last_block(
    activity: &[Activity],
    hits: &[RateHit],
    lower_bound: i64,
    now: i64,
) -> Option<Block> {
    let mut block: Option<Block> = None;
    let mut next_hit = hits.iter().copied().filter(|hit| hit.valid()).peekable();
    for event in activity
        .iter()
        .filter(|event| event.at >= lower_bound && event.at <= now)
    {
        while let Some(hit) = next_hit.next_if(|hit| hit.at < event.at) {
            if hit.at >= lower_bound {
                block = Some(hit.block());
            }
        }
        if block.map_or(true, |b| event.at >= b.reset) {
            block = Some(Block {
                start: event.at,
                reset: event.at.saturating_add(WINDOW_MS),
                exact: false,
            });
        }
    }
    for hit in next_hit
        .take_while(|hit| hit.at <= now)
        .filter(|hit| hit.at >= lower_bound)
    {
        block = Some(hit.block());
    }
    block
}

pub(crate) fn next_retention_bound(
    activity: &[Activity],
    hits: &[RateHit],
    lower_bound: i64,
    now: i64,
) -> i64 {
    let cut = now.saturating_sub(WINDOW_MS);
    last_block(activity, hits, lower_bound, cut)
        .map_or(cut, |block| {
            if block.reset <= cut {
                block.reset
            } else {
                block.start
            }
        })
        .max(lower_bound)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Calibration {
    pub ceiling_tenths: u128,
    pub samples: usize,
}

pub(crate) fn calibration_samples(
    activity: &[Activity],
    hits: &[RateHit],
    horizon: i64,
) -> Vec<(i64, u128)> {
    let mut hits: Vec<_> = hits.iter().copied().filter(|hit| hit.valid()).collect();
    hits.sort_unstable_by_key(|hit| (hit.resets_at, hit.at));
    hits.dedup_by_key(|hit| hit.resets_at);
    let mut previous_reset = horizon;
    let mut samples = Vec::new();
    for hit in hits {
        let block = hit.block();
        let start = block.start.max(previous_reset);
        previous_reset = block.reset.max(previous_reset);
        if block.start < horizon || start > hit.at {
            continue;
        }
        let lower = activity.partition_point(|row| row.at < start);
        let upper = activity.partition_point(|row| row.at <= hit.at);
        let total: u128 = activity[lower..upper]
            .iter()
            .filter_map(|row| row.usage)
            .map(Usage::counted_tenths)
            .sum();
        if total > 0 {
            samples.push((block.reset, total));
        }
    }
    samples
}

pub(crate) fn median(mut samples: Vec<u128>) -> Calibration {
    samples.sort_unstable();
    let n = samples.len();
    if n == 0 {
        return Calibration::default();
    }
    Calibration {
        ceiling_tenths: (samples[(n - 1) / 2] + samples[n / 2]) / 2,
        samples: n,
    }
}

pub(crate) fn snapshot(
    activity: &[Activity],
    hits: &[RateHit],
    lower_bound: i64,
    now: i64,
    calibration: Calibration,
    pending: Option<QuotaStatus>,
) -> QuotaSnapshot {
    let mut result = QuotaSnapshot::empty(pending.unwrap_or(if calibration.samples == 0 {
        QuotaStatus::NoHits
    } else {
        QuotaStatus::NoActivity
    }));
    result.calibration_samples = calibration.samples;
    let Some(block) = last_block(activity, hits, lower_bound, now).filter(|b| now < b.reset) else {
        return result;
    };
    result.start = Some(block.start);
    result.resets_at = Some(block.reset);
    let lower = activity.partition_point(|row| row.at < block.start);
    let upper = activity.partition_point(|row| row.at <= now);
    for usage in activity[lower..upper].iter().filter_map(|row| row.usage) {
        result.usage.add(usage);
    }
    let counted = result.usage.counted_tenths();
    result.counted_tenths = counted.min(u128::from(u64::MAX)) as u64;
    if block.exact {
        result.status = QuotaStatus::Reached;
    } else if pending.is_none() && calibration.ceiling_tenths > 0 {
        let ceiling = calibration.ceiling_tenths;
        result.status = QuotaStatus::Estimated;
        result.estimated_percent =
            Some(((counted * 100 + ceiling / 2) / ceiling).min(u128::from(u64::MAX)) as u64);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: i64 = 60 * 60 * 1000;
    const NOW: i64 = 80 * H;

    fn tokens(at: i64, input: u64) -> Activity {
        Activity {
            at,
            usage: Some(Usage {
                input,
                ..Usage::default()
            }),
        }
    }

    fn calibrate(activity: &[Activity], hits: &[RateHit], horizon: i64) -> Calibration {
        median(
            calibration_samples(activity, hits, horizon)
                .into_iter()
                .map(|(_, total)| total)
                .collect(),
        )
    }

    fn hit(start: i64) -> RateHit {
        RateHit {
            at: start + 4 * H,
            resets_at: start + WINDOW_MS,
        }
    }

    #[test]
    fn usage_estimate_calibrates_median_and_keeps_weighted_categories() {
        let mut events = vec![
            tokens(20 * H, 1_000_000),
            tokens(29 * H - 1, 999_000),
            tokens(29 * H, 1_200_000),
            tokens(50 * H, 1_400_000),
            tokens(79 * H, 200_000),
            tokens(79 * H + 1, 270_000),
        ];
        events[4].usage = Some(Usage {
            input: 200_000,
            cache_write: 50_000,
            cache_read: 300_000,
            output: 20_000,
        });
        events[5].usage = Some(Usage {
            input: 270_000,
            cache_write: 10_000,
            cache_read: 100_000,
            output: 10_000,
        });
        let hits = [hit(20 * H), hit(29 * H), hit(50 * H)];
        let calibration = calibrate(&events, &hits, 0);
        let view = snapshot(&events, &hits, 0, NOW, calibration, None);
        assert_eq!(
            calibration,
            Calibration {
                ceiling_tenths: 12_000_000,
                samples: 3
            }
        );
        assert_eq!(
            view.usage,
            Usage {
                input: 470_000,
                cache_write: 60_000,
                cache_read: 400_000,
                output: 30_000
            }
        );
        assert_eq!(view.counted_tenths, 6_000_000);
        assert_eq!(view.estimated_percent, Some(50));
        assert_eq!(view.start, Some(79 * H));
        assert_eq!(view.resets_at, Some(84 * H));
    }

    #[test]
    fn usage_estimate_uses_latest_activity_block_after_expired_hit() {
        let events = [
            tokens(28 * H, 1_200_000),
            tokens(50 * H, 200_000),
            tokens(68 * H, 300_000),
            tokens(NOW - H / 2, 400_000),
        ];
        let hits = [hit(28 * H)];
        let calibration = calibrate(&events, &hits, 0);
        let view = snapshot(&events, &hits, 0, NOW, calibration, None);
        assert_eq!(view.start, Some(NOW - H / 2));
        assert_eq!(view.resets_at, Some(NOW + 9 * H / 2));
        assert_eq!(view.estimated_percent, Some(33));
        assert_eq!(
            snapshot(&events, &[], 0, NOW, Calibration::default(), None).status,
            QuotaStatus::NoHits
        );
    }

    #[test]
    fn usage_estimate_pins_valid_reset_and_expires_at_the_boundary() {
        let start = NOW - H;
        let reset = start + 5 * H;
        let events = [tokens(start - 1, 99), tokens(start, 12), tokens(reset, 4)];
        let hits = [
            RateHit {
                at: NOW - 2,
                resets_at: reset,
            },
            RateHit {
                at: NOW - 1,
                resets_at: reset,
            },
            RateHit {
                at: NOW - 1,
                resets_at: NOW - 2,
            },
        ];
        let calibration = calibrate(&events, &hits, 0);
        assert_eq!(calibration.samples, 1);
        let current = snapshot(&events, &hits, 0, NOW, calibration, None);
        assert_eq!(current.status, QuotaStatus::Reached);
        assert_eq!(current.resets_at, Some(reset));
        assert_eq!(current.usage.input, 12);
        let next = snapshot(&events, &hits, 0, reset, calibration, None);
        assert_eq!(next.start, Some(reset));
        assert_eq!(next.usage.input, 4);
    }

    #[test]
    fn usage_estimate_prune_preserves_phase_in_continuous_activity() {
        let events: Vec<_> = (0..28).map(|h| tokens(h * H, 1)).collect();
        let now = 27 * H;
        let retained = next_retention_bound(&events, &[], 0, now);
        let a = snapshot(&events, &[], 0, now, Calibration::default(), None);
        let b = snapshot(&events, &[], retained, now, Calibration::default(), None);
        assert_eq!(a, b);
        assert_eq!(a.start, Some(25 * H));
    }
}

// Rankings use the same decimal token unit as the account window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingRow {
    pub session_id: String,
    pub session_title: String,
    pub role: Option<String>,
    pub counted_tenths: u64,
    pub percent_tenths: u16,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rankings {
    pub sessions: Vec<RankingRow>,
    pub agents: Vec<RankingRow>,
    pub more_sessions: usize,
    pub more_agents: usize,
}

impl Rankings {
    pub(crate) fn take_top(mut sessions: Vec<RankingRow>, mut agents: Vec<RankingRow>) -> Self {
        let by_tokens = |row: &RankingRow| std::cmp::Reverse(row.counted_tenths);
        sessions.sort_by_key(by_tokens);
        agents.sort_by_key(by_tokens);
        let more_sessions = sessions.len().saturating_sub(5);
        let more_agents = agents.len().saturating_sub(5);
        sessions.truncate(5);
        agents.truncate(5);
        Self {
            sessions,
            agents,
            more_sessions,
            more_agents,
        }
    }
}
