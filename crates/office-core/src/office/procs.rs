//! The processes that had a session, to know whether what an agent was doing can still go on. A process can leave a session
//! for another one (`/clear`) with its agents at work, so only its death says that they ended.
use super::BG_EPS_MS;
use crate::discovery::RegistryEntry;
use crate::probe::ProcessProbe;

/// Processes that are remembered by session.
const MAX_PROCS: usize = 16;

#[derive(Debug, Clone)]
pub(super) struct Proc {
    pid: u32,
    proc_start: Option<u64>,
    /// When it began, or 0 if it is not known.
    began_at: i64,
    /// When it was found dead.
    gone: Option<i64>,
    /// Its folder, to compare.
    folder: String,
}

impl Proc {
    pub(super) fn of(e: &RegistryEntry) -> Proc {
        let folder = e.cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        Proc { pid: e.pid, proc_start: e.proc_start, began_at: e.began_at, gone: None, folder }
    }

    pub(super) fn dead(e: &RegistryEntry, now: i64) -> Proc {
        Proc { gone: Some(now), ..Proc::of(e) }
    }

    /// The same process. Its hour does not say it: one that began before can take the session later (`/resume`).
    pub(super) fn is(&self, other: &Proc) -> bool {
        self.pid == other.pid && self.proc_start == other.proc_start
    }

    fn shares_folder(&self, other: &Proc) -> bool {
        self.folder == other.folder || self.folder.is_empty() || other.folder.is_empty()
    }

    fn was_there(&self, at: i64) -> bool {
        self.began_at <= at + BG_EPS_MS
    }
}

#[derive(Debug, Clone, Default)]
pub(super) struct Procs {
    /// The ones that were seen with the session.
    had: Vec<Proc>,
    /// Others of the same folder: any could have had it before the app opened, and gone on with another one.
    beside: Vec<Proc>,
}

fn meet(procs: &mut Vec<Proc>, proc: &Proc) {
    if let Some(known) = procs.iter_mut().find(|known| known.is(proc)) {
        known.gone = proc.gone;
        return;
    }
    if procs.len() >= MAX_PROCS {
        // a dead one first: a live one can still have an agent
        let out = procs.iter().position(|proc| proc.gone.is_some()).unwrap_or(0);
        procs.remove(out);
    }
    procs.push(proc.clone());
}

impl Procs {
    pub(super) fn is_empty(&self) -> bool {
        self.had.is_empty()
    }

    pub(super) fn meet(&mut self, proc: &Proc) {
        meet(&mut self.had, proc);
    }

    /// Whether any of them had the session before.
    pub(super) fn knows(&self, any: &[Proc]) -> bool {
        any.iter().any(|proc| self.had.iter().any(|had| had.is(proc)))
    }

    /// Takes the ones of `all` that work in the same folder. Only their death takes them out: their file can be in the
    /// middle of a write.
    pub(super) fn meet_beside(&mut self, all: &[Proc]) {
        for proc in all {
            if self.had.iter().any(|had| had.shares_folder(proc)) && !self.had.iter().any(|had| had.is(proc)) {
                meet(&mut self.beside, proc);
            }
        }
    }

    /// Looks for the ones that died. True if there is a new one.
    pub(super) fn look(&mut self, probe: &dyn ProcessProbe, now: i64) -> bool {
        let mut died = false;
        for proc in self.had.iter_mut().chain(&mut self.beside).filter(|proc| proc.gone.is_none()) {
            if !probe.is_alive(proc.pid, proc.proc_start) {
                proc.gone = Some(now);
                died = true;
            }
        }
        self.beside.retain(|proc| proc.gone.is_none());
        died
    }

    /// Whether what gave its last sign at `last` cannot go on. Without processes nothing is known.
    pub(super) fn lost(&self, last: i64) -> bool {
        let there = |proc: &&Proc| proc.was_there(last);
        if self.had.iter().filter(there).any(|proc| proc.gone.is_none()) {
            return false;
        }
        let died_later = |proc: &Proc| proc.gone.is_some_and(|at| last <= at);
        if self.had.iter().filter(there).any(died_later) {
            return true;
        }
        // the session is in a later process, and nobody saw the one before: it may be any of the folder that is alive
        let later = self.had.iter().any(|proc| proc.gone.is_none() || died_later(proc));
        later && !self.beside.iter().any(|proc| proc.was_there(last))
    }
}

/// What is remembered of a session that left.
#[derive(Clone, Default)]
pub(super) struct Left {
    /// What it had written when its process was seen gone. Until it shows new activity.
    pub(super) closed: Option<i64>,
    pub(super) procs: Procs,
}

impl Left {
    /// The older goes first when there is no room.
    pub(super) fn at(&self) -> i64 {
        let procs = self.procs.had.iter().map(|proc| proc.gone.unwrap_or(proc.began_at)).max();
        self.closed.max(procs).unwrap_or(0)
    }
}
