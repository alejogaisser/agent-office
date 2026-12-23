//! Per-session timeline («Qué pasó»): a bounded ring filled while transcripts are
//! read, turned into a view on demand. It lives in memory only (never on disk).
use crate::line::{truncate, MAX_STR};
use crate::model::{TimelineEntry, TimelineKind, TimelineView};
use std::collections::{HashSet, VecDeque};

pub const TIMELINE_CAP: usize = 300;
pub const COMMAND_SHOWN: usize = 60;
const REPORTED_CAP: usize = 2048;

#[derive(Debug, Clone)]
struct Rec {
    seq: u64,
    ts: i64,
    kind: TimelineKind,
    agent_id: String,
    agent_label: String,
    summary: String,
    resets_at: Option<i64>,
}

#[derive(Debug, Default)]
pub struct Timeline {
    recs: VecDeque<Rec>,
    seq: u64,
    /// Bumps with every entry pushed.
    pub rev: u64,
    dropped: bool,
    reported: HashSet<(String, u32)>,
}

impl Timeline {
    pub fn new() -> Timeline {
        Timeline::default()
    }

    pub fn len(&self) -> usize {
        self.recs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.recs.is_empty()
    }

    pub fn push(
        &mut self,
        ts: i64,
        kind: TimelineKind,
        agent_id: &str,
        agent_label: &str,
        summary: &str,
        resets_at: Option<i64>,
    ) {
        self.seq += 1;
        self.rev += 1;
        self.recs.push_back(Rec {
            seq: self.seq,
            ts,
            kind,
            agent_id: truncate(agent_id, MAX_STR),
            agent_label: truncate(agent_label, MAX_STR),
            summary: truncate(summary, MAX_STR),
            resets_at,
        });
        while self.recs.len() > TIMELINE_CAP {
            self.recs.pop_front();
            self.dropped = true;
        }
    }

    /// False when this round of this launch already produced a report.
    pub fn mark_reported(&mut self, key: &str, round: u32) -> bool {
        let key = (truncate(key, MAX_STR), round);
        if self.reported.contains(&key) {
            return false;
        }
        if self.reported.len() >= REPORTED_CAP {
            self.reported.clear();
        }
        self.reported.insert(key)
    }

    /// Builds the view: newest first, file paths relative to `cwd`, labels resolved
    /// by `label_of` (current role of the agent) with the stored label as fallback.
    pub fn view(
        &self,
        session_id: &str,
        cwd: &str,
        label_of: &dyn Fn(&str) -> Option<String>,
        partial_from: Option<i64>,
        new_since: Option<i64>,
    ) -> TimelineView {
        let mut recs: Vec<&Rec> = self.recs.iter().collect();
        recs.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| b.seq.cmp(&a.seq)));
        let entries: Vec<TimelineEntry> = recs
            .iter()
            .map(|r| TimelineEntry {
                ts: r.ts,
                kind: r.kind,
                agent_id: r.agent_id.clone(),
                agent: label_of(&r.agent_id).unwrap_or_else(|| r.agent_label.clone()),
                summary: if r.kind == TimelineKind::File {
                    relative_to(cwd, &r.summary)
                } else {
                    r.summary.clone()
                },
                resets_at: r.resets_at,
                is_new: new_since.map_or(true, |n| r.ts > n),
            })
            .collect();
        let oldest_kept = if self.dropped { self.recs.iter().map(|r| r.ts).min() } else { None };
        let partial_since = match (partial_from, oldest_kept) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
        TimelineView { session_id: session_id.to_string(), entries, partial_since, new_since }
    }
}

fn norm(s: &str) -> String {
    s.replace('/', "\\")
}

/// `path` relative to `cwd` (case and slash style do not matter); unchanged when outside.
pub fn relative_to(cwd: &str, path: &str) -> String {
    let dir = norm(cwd);
    let dir = dir.trim_end_matches('\\');
    let p = norm(path);
    if dir.is_empty() {
        return path.to_string();
    }
    if p.len() > dir.len() + 1
        && p.is_char_boundary(dir.len())
        && p[..dir.len()].eq_ignore_ascii_case(dir)
        && p.as_bytes()[dir.len()] == b'\\'
    {
        return p[dir.len() + 1..].to_string();
    }
    path.to_string()
}

/// Agent type without the plugin prefix: what follows the last `:`.
pub fn strip_plugin(t: &str) -> &str {
    t.rsplit(':').next().unwrap_or(t)
}

/// First `COMMAND_SHOWN` characters of a command, line breaks turned into spaces.
pub fn command_summary(cmd: &str) -> String {
    let flat: String = cmd.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
    flat.chars().take(COMMAND_SHOWN).collect()
}

/// «Choque con el límite de 5 h» and friends; the UI appends the release time.
pub fn limit_summary(limit_type: &str) -> String {
    match limit_type {
        "five_hour" => "Choque con el límite de 5 h".to_string(),
        "seven_day" => "Choque con el límite de 7 días".to_string(),
        "" => "Choque con el límite".to_string(),
        other => format!("Choque con el límite ({other})"),
    }
}
