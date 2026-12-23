//! Story events (Fase 1): what happened in a session, as small records the voxel world and the chat turn into
//! relays and template lines. No text is ever stored here: ids, roles and numbers only (ADR 0025).
//! The log is fed from `Office`'s event handler, so after a restart it is rebuilt from the transcripts.
pub(crate) mod relay;

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

/// Events kept per session.
pub const MAX_ENTRIES: usize = 200;
/// Events waiting for the next `commit`.
const MAX_STAGED: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StoryKind {
    /// A launch (`Agent`/`Task` tool use). `to_agent_id` is known once the subagent's transcript is tied to it.
    #[serde(rename_all = "camelCase")]
    Delegated { from_agent_id: String, to_agent_id: Option<String>, to_role: String },
    /// A report reached whoever launched the subagent (foreground result or `SubagentHandback`).
    #[serde(rename_all = "camelCase")]
    Handback { from_agent_id: String, to_agent_id: String, worked_ms: Option<i64> },
    /// ADR 0042: a message to an agent already launched; ids only, never its text. `after_agent_ids` (0 to 3) are
    /// the agents whose report it is deduced to carry (ADR 0043).
    #[serde(rename_all = "camelCase")]
    Messaged { from_agent_id: String, to_agent_id: String, after_agent_ids: Vec<String> },
    /// An agent crossed a counted-token threshold.
    #[serde(rename_all = "camelCase")]
    Milestone { agent_id: String, counted_tokens: u64, elapsed_ms: i64 },
    /// Main closed its turn.
    #[serde(rename_all = "camelCase")]
    TurnEnded { session_elapsed_ms: i64 },
    #[serde(rename_all = "camelCase")]
    Question { agent_id: String },
    #[serde(rename_all = "camelCase")]
    Limit { agent_id: String, resets_at: Option<i64> },
    #[serde(rename_all = "camelCase")]
    Error { agent_id: String },
    #[serde(rename_all = "camelCase")]
    Compact { agent_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryEvent {
    pub session_id: String,
    /// Per session, starts at 1, never repeats in a run.
    pub seq: u64,
    pub at_ms: i64,
    #[serde(flatten)]
    pub kind: StoryKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryView {
    /// Oldest first.
    pub entries: Vec<StoryEvent>,
    /// The history does not reach back to the start (truncated read or ring overflow).
    pub partial: bool,
}

struct Staged {
    kind: StoryKind,
    at: i64,
    tool: Option<String>,
}

struct Slot {
    ev: StoryEvent,
    tool: Option<String>,
}

/// A launched subagent: its id, and its start when how long it worked is known.
pub type Launched = (String, Option<i64>);

pub struct StoryLog {
    session_id: String,
    entries: VecDeque<Slot>,
    staged: Vec<Staged>,
    seq: u64,
    emitted: u64,
    partial: bool,
}

/// Highest threshold at or below `n` counted tokens: 50k, 100k, 250k, 500k, 1M and then every 1M. 0 when none.
pub fn milestone_at(n: u64) -> u64 {
    if n >= 1_000_000 {
        return n / 1_000_000 * 1_000_000;
    }
    [500_000, 250_000, 100_000, 50_000].into_iter().find(|t| n >= *t).unwrap_or(0)
}

impl StoryLog {
    pub fn new(session_id: &str) -> StoryLog {
        StoryLog {
            session_id: session_id.to_string(),
            entries: VecDeque::new(),
            staged: Vec::new(),
            seq: 0,
            emitted: 0,
            partial: false,
        }
    }

    pub fn push(&mut self, kind: StoryKind, at: i64) {
        self.push_tool(kind, at, None);
    }

    /// `tool` is the launching `tool_use_id`: it lets `commit` and `resolve_target` fill the subagent in later.
    pub fn push_tool(&mut self, kind: StoryKind, at: i64, tool: Option<String>) {
        if self.staged.len() < MAX_STAGED {
            self.staged.push(Staged { kind, at, tool });
        }
    }

    pub fn set_partial(&mut self) {
        self.partial = true;
    }

    /// The subagent launched by `tool` is `agent`: fills the `delegated` event that was waiting for it.
    pub fn resolve_target(&mut self, tool: &str, agent: &str) {
        let fill = |k: &mut StoryKind| {
            if let StoryKind::Delegated { to_agent_id, .. } = k {
                if to_agent_id.is_none() {
                    *to_agent_id = Some(agent.to_string());
                }
            }
        };
        for s in self.staged.iter_mut().filter(|s| s.tool.as_deref() == Some(tool)) {
            fill(&mut s.kind);
        }
        for s in self.entries.iter_mut().filter(|s| s.tool.as_deref() == Some(tool)) {
            fill(&mut s.ev.kind);
        }
    }

    /// Turns the staged events into entries: sorted by time (ties keep arrival order), numbered, bounded.
    /// `resolve` maps a launching `tool_use_id` to its subagent, to fix reports that arrived
    /// before their subagent's transcript was known.
    pub fn commit(&mut self, resolve: &dyn Fn(&str) -> Option<Launched>) {
        if self.staged.is_empty() {
            return;
        }
        let mut staged = std::mem::take(&mut self.staged);
        staged.sort_by_key(|s| s.at);
        for mut s in staged {
            if let Some(tool) = s.tool.as_deref() {
                if let Some((agent, started)) = resolve(tool) {
                    match &mut s.kind {
                        StoryKind::Delegated { to_agent_id, .. } if to_agent_id.is_none() => {
                            *to_agent_id = Some(agent);
                        }
                        StoryKind::Handback { from_agent_id, worked_ms, .. } => {
                            if from_agent_id.starts_with("spawn:") {
                                *from_agent_id = agent;
                            }
                            if worked_ms.is_none() {
                                *worked_ms = started.map(|started| (s.at - started).max(0));
                            }
                        }
                        _ => {}
                    }
                }
            }
            self.seq += 1;
            self.entries.push_back(Slot {
                ev: StoryEvent { session_id: self.session_id.clone(), seq: self.seq, at_ms: s.at, kind: s.kind },
                tool: s.tool,
            });
            while self.entries.len() > MAX_ENTRIES {
                self.entries.pop_front();
                self.partial = true;
            }
        }
    }

    /// Entries not handed out yet; marks them handed out.
    pub fn take_new(&mut self) -> Vec<StoryEvent> {
        let from = self.emitted;
        self.emitted = self.seq;
        self.entries.iter().filter(|s| s.ev.seq > from).map(|s| s.ev.clone()).collect()
    }

    /// The first look at a session: everything so far is history, not news.
    pub fn skip_emitted(&mut self) {
        self.emitted = self.seq;
    }

    /// Bumps with every committed event (the session's `storyRev`).
    pub fn rev(&self) -> u64 {
        self.seq
    }

    pub fn view(&self) -> StoryView {
        StoryView { entries: self.entries.iter().map(|s| s.ev.clone()).collect(), partial: self.partial }
    }
}
