//! The processes that had a session, to know whether what an agent was doing can still go on. A process can leave a session
//! for another one (`/clear`) with its agents at work, so only its death says that they ended.
use super::BG_EPS_MS;
use crate::discovery::RegistryEntry;
use crate::probe::ProcessProbe;

/// Processes that are remembered by session.
const MAX_PROCS: usize = 8;

#[derive(Debug, Clone)]
pub(super) struct Proc {
    pid: u32,
    proc_start: Option<u64>,
    /// When it began, or 0 if it is not known.
    began_at: i64,
    /// When it was found dead.
    gone: Option<i64>,
}

impl Proc {
    pub(super) fn of(e: &RegistryEntry) -> Proc {
        Proc { pid: e.pid, proc_start: e.proc_start, began_at: e.began_at, gone: None }
    }

    pub(super) fn dead(e: &RegistryEntry, now: i64) -> Proc {
        Proc { gone: Some(now), ..Proc::of(e) }
    }

    /// The same process. Its hour does not say it: one that began before can take the session later (`/resume`).
    pub(super) fn is(&self, other: &Proc) -> bool {
        self.pid == other.pid && self.proc_start == other.proc_start
    }
}

#[derive(Debug, Clone, Default)]
pub(super) struct Procs(Vec<Proc>);

impl Procs {
    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(super) fn meet(&mut self, proc: &Proc) {
        if let Some(known) = self.0.iter_mut().find(|known| known.is(proc)) {
            known.gone = proc.gone;
            return;
        }
        if self.0.len() >= MAX_PROCS {
            // a dead one first: a live one can still have an agent
            let out = self.0.iter().position(|proc| proc.gone.is_some()).unwrap_or(0);
            self.0.remove(out);
        }
        self.0.push(proc.clone());
    }

    /// Looks for the ones that died. True if there is a new one.
    pub(super) fn look(&mut self, probe: &dyn ProcessProbe, now: i64) -> bool {
        let mut died = false;
        for proc in self.0.iter_mut().filter(|proc| proc.gone.is_none()) {
            if !probe.is_alive(proc.pid, proc.proc_start) {
                proc.gone = Some(now);
                died = true;
            }
        }
        died
    }

    /// Whether what gave its last sign at `last` cannot go on: no live process was there then, and one that had the
    /// session died later, or has it since later. Without processes nothing is known.
    pub(super) fn lost(&self, last: i64) -> bool {
        let alive = |proc: &Proc| proc.gone.is_none() && proc.began_at <= last + BG_EPS_MS;
        !self.0.iter().any(alive) && self.0.iter().any(|proc| proc.gone.is_none_or(|at| last <= at))
    }
}

/// What is remembered of a session that left.
#[derive(Clone, Default)]
pub(super) struct Left {
    /// What it had written when its process was seen gone, and which one was it. Until it shows new activity.
    pub(super) closed: Option<(i64, Option<Proc>)>,
    pub(super) procs: Procs,
}

impl Left {
    /// The older goes first when there is no room.
    pub(super) fn at(&self) -> i64 {
        let procs = self.procs.0.iter().map(|proc| proc.gone.unwrap_or(proc.began_at)).max();
        self.closed.as_ref().map(|(mark, _)| *mark).max(procs).unwrap_or(0)
    }
}
