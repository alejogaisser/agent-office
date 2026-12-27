//! Windows-notification policy (S3, ADR 0003): which waits notify, grouping into one toast,
//! no repeats, and the texts. Pure: the host feeds waits and the focus, and shows the toast.
use crate::config::NotifyConfig;
use crate::model::WaitReason;
use std::collections::HashMap;

/// A burst of waits within this window becomes a single toast.
pub const BATCH_MS: i64 = 3_500;
/// A wait that vanishes and returns within this window is a flicker, not a new wait.
pub const SEEN_GRACE_MS: i64 = 10_000;
/// Longest title in a toast, in characters.
pub const TITLE_MAX: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitEntry {
    pub session_id: String,
    /// Safe title: never derived from a prompt (see `Session::notify_title`).
    pub title: String,
    pub reason: WaitReason,
    pub since: i64,
    /// What it may be waiting on: the pending calls, or the turn that ended. Empty while it is not known.
    pub calls: Vec<String>,
    /// For a permission, the pending calls of every agent that has not ended: one in the background can be asking too.
    pub of_agents: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastText {
    pub title: String,
    pub body: String,
    /// Session a click should select (the one waiting longest in a group).
    pub launch_session: String,
    pub sessions: Vec<String>,
    /// `None` when the reasons are mixed.
    pub reason: Option<WaitReason>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Flush {
    NotDue,
    /// The window had the focus: `k` waits were dropped (and stay marked as seen).
    Suppressed(usize),
    /// Everything in the batch resolved before the deadline.
    Empty,
    Toast(ToastText),
}

pub fn reason_label(r: WaitReason) -> &'static str {
    match r {
        WaitReason::Question => "Pregunta",
        WaitReason::Permission => "Permiso",
        WaitReason::Finished => "Terminó",
    }
}

/// Title of a wait in a linked worktree: «project · task». The names are the ones of folders, already clean.
pub fn task_title(project: Option<&str>, task: &str) -> String {
    match project {
        Some(project) => format!("{project} · {task}"),
        None => task.to_string(),
    }
}

fn clip_title(t: &str) -> String {
    if t.chars().count() <= TITLE_MAX {
        return t.to_string();
    }
    let mut s: String = t.chars().take(TITLE_MAX - 1).collect();
    s.push('…');
    s
}

/// The last wait of a session.
struct Seen {
    reason: WaitReason,
    /// The ones there were when it was told, or the last ones while nobody was told.
    calls: Vec<String>,
    of_agents: Vec<String>,
    /// When it stopped waiting.
    gone: Option<i64>,
    /// When it is told, while nobody was told of it yet.
    due: Option<i64>,
}

impl Seen {
    fn new(w: &WaitEntry, due: Option<i64>) -> Seen {
        Seen { reason: w.reason, calls: w.calls.clone(), of_agents: w.of_agents.clone(), gone: None, due }
    }

    /// Whether `w` is this same wait: any of its calls is still pending, since nothing says which one asked. It is
    /// another one only when none is left. Calls that are known later do not make it another.
    ///
    /// While it goes on without a break, the call of an agent in the background counts too: Main can go on meanwhile.
    /// After a break it does not, or the long call of an agent would hide every permission of Main.
    fn is(&self, w: &WaitEntry, now: i64) -> bool {
        let left = |before: &[String], now: &[String]| before.iter().any(|call| now.contains(call));
        let same = match self.gone {
            None => left(&self.calls, &w.calls) || left(&self.of_agents, &w.of_agents),
            Some(gone) => now - gone < SEEN_GRACE_MS && left(&self.calls, &w.calls),
        };
        let unknown = self.calls.is_empty() && self.gone.is_none_or(|gone| now - gone < SEEN_GRACE_MS);
        self.reason == w.reason && (same || unknown)
    }

    fn know(&mut self, w: &WaitEntry) {
        self.calls.clone_from(&w.calls);
        self.of_agents.clone_from(&w.of_agents);
    }
}

pub struct Notifier {
    cfg: NotifyConfig,
    seen: HashMap<String, Seen>,
}

impl Notifier {
    pub fn new(cfg: NotifyConfig) -> Notifier {
        Notifier { cfg, seen: HashMap::new() }
    }

    /// Waits that exist at startup count as already seen (no burst on open).
    pub fn seed(&mut self, waits: &[WaitEntry]) {
        for w in waits {
            self.seen.insert(w.session_id.clone(), Seen::new(w, None));
        }
    }

    pub fn observe(&mut self, waits: &[WaitEntry], now: i64) {
        for w in waits {
            // a burst goes in one toast: the notice that is about to go out takes this one too
            let soon = self.deadline().map_or(now + BATCH_MS, |due| due.min(now + BATCH_MS));
            match self.seen.get_mut(&w.session_id) {
                Some(seen) if seen.is(w, now) => {
                    if seen.gone.take().is_some() {
                        seen.due = seen.due.map(|due| if due > now { due } else { now + BATCH_MS });
                    }
                    if seen.due.is_some() || seen.calls.is_empty() {
                        seen.know(w);
                    }
                }
                last => {
                    // right after another one with the same reason, it is told only if it lasts longer than its grace:
                    // the user may be answering them one after the other in the terminal
                    let ended = last.filter(|seen| seen.reason == w.reason).map(|seen| seen.gone.unwrap_or(now));
                    let held = ended.map(|at| at + SEEN_GRACE_MS).filter(|until| *until > now);
                    let due = held.map_or(soon, |until| until.max(now + BATCH_MS));
                    let due = self.cfg.allows(w.reason).then_some(due);
                    self.seen.insert(w.session_id.clone(), Seen::new(w, due));
                }
            }
        }
        // Mark the ones that stopped waiting and forget them once the grace is over.
        self.seen.retain(|id, seen| {
            if waits.iter().any(|w| &w.session_id == id) {
                return true;
            }
            let gone = *seen.gone.get_or_insert(now);
            now - gone < SEEN_GRACE_MS
        });
    }

    /// When the next notice goes out.
    pub fn deadline(&self) -> Option<i64> {
        self.seen.values().filter(|seen| seen.gone.is_none()).filter_map(|seen| seen.due).min()
    }

    pub fn flush(&mut self, waits: &[WaitEntry], now: i64, focused: bool) -> Flush {
        if self.deadline().is_none_or(|due| now < due) {
            return Flush::NotDue;
        }
        let mut entries: Vec<&WaitEntry> = Vec::new();
        for (id, seen) in self.seen.iter_mut().filter(|(_, seen)| seen.gone.is_none() && seen.due.is_some_and(|due| due <= now)) {
            match waits.iter().find(|w| &w.session_id == id && self.cfg.allows(w.reason)) {
                Some(wait) => {
                    seen.due = None;
                    seen.know(wait);
                    entries.push(wait);
                }
                None => seen.gone = Some(now),
            }
        }
        if entries.is_empty() {
            return Flush::Empty;
        }
        if focused {
            return Flush::Suppressed(entries.len());
        }
        entries.sort_by(|a, b| a.since.cmp(&b.since).then_with(|| a.session_id.cmp(&b.session_id)));
        let first = entries[0];
        let sessions: Vec<String> = entries.iter().map(|e| e.session_id.clone()).collect();
        let same = entries.iter().all(|e| e.reason == first.reason);
        let reason = if same { Some(first.reason) } else { None };
        let (title, body) = if entries.len() == 1 {
            (clip_title(&first.title), format!("Te espera · {}", reason_label(first.reason)))
        } else {
            ("Agent Office".to_string(), format!("{} sesiones te esperan", entries.len()))
        };
        Flush::Toast(ToastText { title, body, launch_session: first.session_id.clone(), sessions, reason })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toast(project: Option<&str>, task: &str) -> ToastText {
        let wait = WaitEntry {
            session_id: "codex:quien-espera".into(),
            title: task_title(project, task),
            reason: WaitReason::Permission,
            since: 1,
            calls: Vec::new(),
            of_agents: Vec::new(),
        };
        let mut notifier = Notifier::new(NotifyConfig::default());
        notifier.observe(std::slice::from_ref(&wait), 1);
        match notifier.flush(&[wait], 1 + BATCH_MS, false) {
            Flush::Toast(toast) => toast,
            _ => panic!("no notice"),
        }
    }

    #[test]
    fn a_notice_says_the_project_and_the_task_and_opens_the_session_that_waits() {
        let sent = toast(Some("agent-office"), "quota-relevo");
        assert_eq!(sent.title, "agent-office · quota-relevo");
        assert_eq!(sent.launch_session, "codex:quien-espera");
        assert_eq!(sent.sessions, ["codex:quien-espera"]);
        assert_eq!(toast(None, "quota-relevo").title, "quota-relevo");
    }

    #[test]
    fn long_names_fit_like_any_other_title() {
        assert_eq!(toast(Some(&"p".repeat(80)), &"t".repeat(80)).title.chars().count(), TITLE_MAX);
    }
}
