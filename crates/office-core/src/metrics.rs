//! Offline metrics (S8, US7): the three «Success metrics» computed from the transcripts and the
//! usage log, with no tokens and no network, and nothing stored. The output carries only dates,
//! numbers and `null`: never titles, paths or texts.
//!
//! Local days: the core has no time zone and no crate for it, so the caller passes a fixed
//! `--utc-offset ±HH:MM` and a day is `(ts + offset) / 86 400 000`.
use crate::discovery;
use crate::line::{self, LineEvent};
use crate::usage::{self, UsageEvent};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

/// A wait is «long» when it lasts more than this (5 min).
pub const OVER_MS: i64 = 300_000;
/// An alert counts if it came at least this long before the hit (15 min).
pub const ALERT_LEAD_MS: i64 = 900_000;
/// Length of the 5-hour block.
pub const WINDOW_MS: i64 = 18_000_000;
const DAY_MS: i64 = 86_400_000;
const PENDING_CAP: usize = 256;
const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;
const ASK_TOOL: &str = "AskUserQuestion";

// ---- range -----------------------------------------------------------------

/// Days since 1970-01-01 of a civil date (Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

/// `YYYY-MM-DD` to days since the epoch; `None` if it is not a real date.
fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    if !b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit()) {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    let dim = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap(y) => 29,
        2 => 28,
        _ => return None,
    };
    if d < 1 || d > dim {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// `^[+-]\d{2}:\d{2}$` to ms (hours up to 23, minutes up to 59).
fn parse_offset(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 6 || (b[0] != b'+' && b[0] != b'-') || b[3] != b':' {
        return None;
    }
    if ![1, 2, 4, 5].iter().all(|&i| b[i].is_ascii_digit()) {
        return None;
    }
    let h: i64 = s[1..3].parse().ok()?;
    let m: i64 = s[4..6].parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    let ms = (h * 60 + m) * 60_000;
    Some(if b[0] == b'-' { -ms } else { ms })
}

/// The range of local days `[from 00:00, to+1 00:00)` in UTC ms.
#[derive(Debug, Clone)]
pub struct Range {
    pub from_ms: i64,
    /// Exclusive.
    pub to_ms: i64,
    pub offset_ms: i64,
    from: String,
    to: String,
    offset: String,
}

impl Range {
    pub fn new(from: &str, to: &str, offset: &str) -> Result<Range, String> {
        let f = parse_date(from).ok_or_else(|| format!("invalid --from {from:?}: expected YYYY-MM-DD"))?;
        let t = parse_date(to).ok_or_else(|| format!("invalid --to {to:?}: expected YYYY-MM-DD"))?;
        let off = parse_offset(offset).ok_or_else(|| format!("invalid --utc-offset {offset:?}: expected +HH:MM or -HH:MM"))?;
        if f > t {
            return Err(format!("--from {from} is after --to {to}"));
        }
        Ok(Range {
            from_ms: f * DAY_MS - off,
            to_ms: (t + 1) * DAY_MS - off,
            offset_ms: off,
            from: from.to_string(),
            to: to.to_string(),
            offset: offset.to_string(),
        })
    }

    pub fn contains(&self, ts: i64) -> bool {
        ts >= self.from_ms && ts < self.to_ms
    }

    /// Local day number (days since the epoch, in the range's offset).
    pub fn day_of(&self, ts: i64) -> i64 {
        (ts + self.offset_ms).div_euclid(DAY_MS)
    }
}

// ---- user line kind -------------------------------------------------------------

/// What kind of «user» line a `UserPrompt` came from. `line::parse_line` cannot tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoKind {
    /// A real message from the person.
    Typed,
    /// A `<task-notification>`: Main is still working (the AC5 rule).
    TaskNotification,
    /// `isMeta` or `isCompactSummary`: not a message from the person.
    Meta,
}

fn starts_with_notification(s: &str) -> bool {
    s.trim_start().starts_with("<task-notification>")
}

/// Second, tolerant projection of a line that gave a `UserPrompt`. Anything odd is `Typed`.
pub fn auto_kind(bytes: &[u8]) -> AutoKind {
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else { return AutoKind::Typed };
    let flag = |k: &str| matches!(v.get(k), Some(Value::Bool(true)));
    if flag("isMeta") || flag("isCompactSummary") {
        return AutoKind::Meta;
    }
    match v.get("message").and_then(|m| m.get("content")) {
        Some(Value::String(s)) if starts_with_notification(s) => AutoKind::TaskNotification,
        Some(Value::Array(blocks)) => {
            let first = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("text"));
            match first.and_then(|b| b.get("text")).and_then(Value::as_str) {
                Some(t) if starts_with_notification(t) => AutoKind::TaskNotification,
                _ => AutoKind::Typed,
            }
        }
        _ => AutoKind::Typed,
    }
}

// ---- waits ----------------------------------------------------------------------------

/// Closed waits (ms) of a range, plus the ones that did not close.
#[derive(Debug, Default)]
pub struct WaitSamples {
    pub question: Vec<i64>,
    pub finished: Vec<i64>,
    /// Questions asked in the range that never got an answer.
    pub open: u32,
    /// «Terminó» waits that lasted more than `finished_max_ms`.
    pub expired: u32,
}

/// Replays the Main transcript in order and measures how long it waited for the person.
#[derive(Debug, Default)]
pub struct MainReplay {
    pending_q: HashMap<String, i64>,
    pending_tools: HashSet<String>,
    finished_at: Option<i64>,
}

impl MainReplay {
    /// `evs` are the events of one line; `auto` is the kind of that line if it is a user prompt.
    pub fn feed(&mut self, evs: &[LineEvent], auto: AutoKind, r: &Range, finished_max_ms: i64, out: &mut WaitSamples) {
        for ev in evs {
            match ev {
                LineEvent::ToolUse { id, name, ts, .. } => {
                    self.finished_at = None;
                    if self.pending_tools.len() >= PENDING_CAP {
                        self.pending_tools.clear();
                    }
                    self.pending_tools.insert(id.clone());
                    if name == ASK_TOOL && r.contains(*ts) && self.pending_q.len() < PENDING_CAP {
                        self.pending_q.insert(id.clone(), *ts);
                    }
                }
                LineEvent::AssistantMsg { stop_reason, ts, .. } => {
                    if stop_reason.as_deref() == Some("end_turn") && self.pending_tools.is_empty() {
                        if *ts > 0 && self.finished_at.is_none() {
                            self.finished_at = Some(*ts);
                        }
                    } else {
                        self.finished_at = None;
                    }
                }
                LineEvent::TurnEnd { ts } => {
                    if *ts > 0 && self.finished_at.is_none() {
                        self.finished_at = Some(*ts);
                    }
                }
                LineEvent::ToolResult { tool_use_id, ts, .. } => {
                    self.pending_tools.remove(tool_use_id);
                    if let Some(start) = self.pending_q.remove(tool_use_id) {
                        out.question.push((*ts - start).max(0));
                    }
                }
                LineEvent::UserPrompt { ts } => match auto {
                    AutoKind::Meta => {}
                    AutoKind::TaskNotification => self.finished_at = None,
                    AutoKind::Typed => {
                        if let Some(start) = self.finished_at.take() {
                            if r.contains(start) {
                                let wait = (*ts - start).max(0);
                                if wait > finished_max_ms {
                                    out.expired += 1;
                                } else {
                                    out.finished.push(wait);
                                }
                            }
                        }
                        for (_, start) in self.pending_q.drain() {
                            out.question.push((*ts - start).max(0));
                        }
                        self.pending_tools.clear();
                    }
                },
                _ => {}
            }
        }
    }

    /// End of the file: the questions still waiting are `open`. A «terminó» wait with no next
    /// message has no end, so it is not counted.
    pub fn finish(self, _r: &Range, out: &mut WaitSamples) {
        out.open += self.pending_q.len() as u32;
    }
}

// ---- hits -----------------------------------------------------------------------------

/// A five-hour limit rejection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hit {
    pub at: i64,
    pub resets_at: Option<i64>,
}

/// Hits of the range, deduplicated by block.
pub fn hit_stats(hits: &[Hit], alerts: &[i64], usage_from: Option<i64>) -> HitStats {
    // The same block shows up in several transcripts: keep the earliest rejection of each.
    let mut by_block: HashMap<i64, Hit> = HashMap::new();
    for h in hits {
        let key = h.resets_at.unwrap_or(h.at);
        by_block.entry(key).and_modify(|e| e.at = e.at.min(h.at)).or_insert(*h);
    }
    let mut stats = HitStats { total: by_block.len() as u32, without_alert: 0, uncovered: 0 };
    for h in by_block.values() {
        let start = h.resets_at.map_or(h.at, |r| r) - WINDOW_MS;
        let end = h.at - ALERT_LEAD_MS;
        if alerts.iter().any(|&a| a >= start && a <= end) {
            continue;
        }
        match usage_from {
            Some(from) if from <= start => stats.without_alert += 1,
            _ => stats.uncovered += 1,
        }
    }
    stats
}

// ---- daily use ------------------------------------------------------------------------

/// `days` are the local days with activity (already inside the range).
pub fn daily_use(days: &BTreeSet<i64>, usage: &[(i64, UsageEvent)], r: &Range) -> DailyUse {
    let mut per_day: HashMap<i64, u32> = HashMap::new();
    for (at, ev) in usage {
        if usage::is_intentional(ev) && r.contains(*at) {
            *per_day.entry(r.day_of(*at)).or_insert(0) += 1;
        }
    }
    let active = days.len() as u32;
    let with3 = days.iter().filter(|d| per_day.get(d).copied().unwrap_or(0) >= 3).count() as u32;
    DailyUse { active_days: active, days_with3_actions: with3, pct: pct1(with3, active) }
}

// ---- numbers --------------------------------------------------------------------------

/// Nearest-rank 75th percentile: the value at `ceil(0.75 n)`. `None` if empty.
pub fn p75(v: &mut [i64]) -> Option<i64> {
    if v.is_empty() {
        return None;
    }
    v.sort_unstable();
    let rank = (3 * v.len() + 3) / 4;
    Some(v[rank - 1])
}

/// `num / den` as a percentage with 1 decimal; `None` if `den` is 0.
pub fn pct1(num: u32, den: u32) -> Option<f64> {
    if den == 0 {
        return None;
    }
    Some((num as f64 * 1000.0 / den as f64).round() / 10.0)
}

// ---- report ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionStats {
    pub count: u32,
    pub p75_ms: Option<i64>,
    #[serde(rename = "over5MinPct")]
    pub over5_min_pct: Option<f64>,
    pub open: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedStats {
    pub count: u32,
    pub p75_ms: Option<i64>,
    #[serde(rename = "over5MinPct")]
    pub over5_min_pct: Option<f64>,
    pub expired: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitStats {
    pub total: u32,
    pub without_alert: u32,
    pub uncovered: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUse {
    pub active_days: u32,
    #[serde(rename = "daysWith3Actions")]
    pub days_with3_actions: u32,
    pub pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Waits {
    pub question: QuestionStats,
    pub finished: FinishedStats,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsReport {
    pub from: String,
    pub to: String,
    pub utc_offset: String,
    pub waits: Waits,
    pub hits: HitStats,
    pub daily_use: DailyUse,
    /// First moment the usage log has data (epoch ms), or `null` if there is no log.
    pub usage_log_from: Option<i64>,
}

fn over_pct(v: &[i64]) -> Option<f64> {
    pct1(v.iter().filter(|&&m| m > OVER_MS).count() as u32, v.len() as u32)
}

/// Reads one transcript line by line (lines over 2 MiB are skipped; the last line may have no `\n`).
fn for_each_line(path: &Path, mut f: impl FnMut(&[u8])) {
    let Ok(file) = File::open(path) else { return };
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let Ok(n) = (&mut reader).take(MAX_LINE_BYTES + 1).read_until(b'\n', &mut buf) else { return };
        if n == 0 {
            return;
        }
        if buf.len() as u64 > MAX_LINE_BYTES {
            // too long to be a line we care about: drop the rest of it
            let mut sink = Vec::new();
            loop {
                sink.clear();
                match (&mut reader).take(64 * 1024).read_until(b'\n', &mut sink) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if sink.ends_with(b"\n") => break,
                    Ok(_) => {}
                }
            }
            continue;
        }
        let line = buf.strip_suffix(b"\n").unwrap_or(&buf);
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if !line.is_empty() {
            f(line);
        }
    }
}

/// Computes the three metrics. Reads `claude_dir/projects` (only sessions whose Main changed
/// after the start of the range) and, if given, the usage log. Never writes anything.
pub fn compute(claude_dir: &Path, usage_dir: Option<&Path>, r: &Range, finished_max_ms: i64) -> MetricsReport {
    let usage_events = usage_dir.map(usage::read_all).unwrap_or_default();
    let usage_from = usage_dir.and_then(usage::first_at);
    let alerts: Vec<i64> =
        usage_events.iter().filter(|(_, e)| matches!(e, UsageEvent::Alert { .. })).map(|(t, _)| *t).collect();

    let mut waits = WaitSamples::default();
    let mut hits: Vec<Hit> = Vec::new();
    let mut days: BTreeSet<i64> = BTreeSet::new();

    for s in discovery::scan_recent(&claude_dir.join("projects"), r.from_ms) {
        let mut replay = MainReplay::default();
        for_each_line(&s.main_path, |bytes| {
            scan_line(bytes, Some(&mut replay), r, finished_max_ms, &mut waits, &mut hits, &mut days);
        });
        replay.finish(r, &mut waits);
        for sub in &s.subagents {
            for_each_line(&sub.path, |bytes| {
                scan_line(bytes, None, r, finished_max_ms, &mut waits, &mut hits, &mut days);
            });
        }
    }

    let mut q = std::mem::take(&mut waits.question);
    let mut f = std::mem::take(&mut waits.finished);
    let question = QuestionStats {
        count: q.len() as u32,
        over5_min_pct: over_pct(&q),
        p75_ms: p75(&mut q),
        open: waits.open,
    };
    let finished = FinishedStats {
        count: f.len() as u32,
        over5_min_pct: over_pct(&f),
        p75_ms: p75(&mut f),
        expired: waits.expired,
    };
    MetricsReport {
        from: r.from.clone(),
        to: r.to.clone(),
        utc_offset: r.offset.clone(),
        waits: Waits { question, finished },
        hits: hit_stats(&hits, &alerts, usage_from),
        daily_use: daily_use(&days, &usage_events, r),
        usage_log_from: usage_from,
    }
}

fn scan_line(
    bytes: &[u8],
    replay: Option<&mut MainReplay>,
    r: &Range,
    finished_max_ms: i64,
    waits: &mut WaitSamples,
    hits: &mut Vec<Hit>,
    days: &mut BTreeSet<i64>,
) {
    let Ok(evs) = line::parse_line(bytes) else { return };
    for ev in &evs {
        match ev {
            LineEvent::QuotaRejected { limit_type, resets_at, ts } => {
                if limit_type == "five_hour" && r.contains(*ts) {
                    hits.push(Hit { at: *ts, resets_at: *resets_at });
                }
            }
            LineEvent::AssistantMsg { ts, .. } | LineEvent::UserPrompt { ts } => {
                if *ts > 0 && r.contains(*ts) {
                    days.insert(r.day_of(*ts));
                }
            }
            _ => {}
        }
    }
    if let Some(replay) = replay {
        let auto = if evs.iter().any(|e| matches!(e, LineEvent::UserPrompt { .. })) {
            auto_kind(bytes)
        } else {
            AutoKind::Typed
        };
        replay.feed(&evs, auto, r, finished_max_ms, waits);
    }
}
