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

pub struct Notifier {
    cfg: NotifyConfig,
    /// session id -> (reason last seen, when it stopped waiting)
    seen: HashMap<String, (WaitReason, Option<i64>)>,
    batch: Vec<String>,
    deadline: Option<i64>,
}

impl Notifier {
    pub fn new(cfg: NotifyConfig) -> Notifier {
        Notifier { cfg, seen: HashMap::new(), batch: Vec::new(), deadline: None }
    }

    /// Waits that exist at startup count as already seen (no burst on open).
    pub fn seed(&mut self, waits: &[WaitEntry]) {
        for w in waits {
            self.seen.insert(w.session_id.clone(), (w.reason, None));
        }
    }

    pub fn observe(&mut self, waits: &[WaitEntry], now: i64) {
        for w in waits {
            let is_new = match self.seen.get(&w.session_id) {
                Some((r, gone)) if *r == w.reason => gone.map_or(false, |g| now - g >= SEEN_GRACE_MS),
                _ => true,
            };
            self.seen.insert(w.session_id.clone(), (w.reason, None));
            if is_new && self.cfg.allows(w.reason) && !self.batch.contains(&w.session_id) {
                self.batch.push(w.session_id.clone());
            }
        }
        // Mark the ones that stopped waiting and forget them once the grace is over.
        self.seen.retain(|id, (_, gone)| {
            if waits.iter().any(|w| &w.session_id == id) {
                return true;
            }
            let g = *gone.get_or_insert(now);
            now - g < SEEN_GRACE_MS
        });
        // Drop from the batch what no longer waits or is no longer notifiable.
        self.batch.retain(|id| waits.iter().any(|w| &w.session_id == id && self.cfg.allows(w.reason)));
        if self.batch.is_empty() {
            self.deadline = None;
        } else if self.deadline.is_none() {
            self.deadline = Some(now + BATCH_MS);
        }
    }

    pub fn deadline(&self) -> Option<i64> {
        self.deadline
    }

    pub fn flush(&mut self, waits: &[WaitEntry], now: i64, focused: bool) -> Flush {
        match self.deadline {
            Some(d) if now >= d => {}
            _ => return Flush::NotDue,
        }
        self.deadline = None;
        let ids = std::mem::take(&mut self.batch);
        let mut entries: Vec<&WaitEntry> = ids
            .iter()
            .filter_map(|id| waits.iter().find(|w| &w.session_id == id && self.cfg.allows(w.reason)))
            .collect();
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
