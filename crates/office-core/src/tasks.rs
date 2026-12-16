//! Step list of a session, as the dashboard shows it. Pure state fed by parsed
//! transcript events (ADR 0019). Sources, first one with data wins:
//! (a) the desktop app's `update_plan`, (b) `TodoWrite` / Task tools,
//! (c) the subagents of the session as steps. Step text never leaves the UI.
use crate::line::{truncate, TodoRaw, MAX_STEP_CHARS};
use crate::model::{TaskItemView, TaskListView, TaskSource, TaskStatus};
use std::cmp::Ordering;
use std::collections::VecDeque;

/// Items kept in the view; the rest is counted in `more`.
pub const MAX_VIEW_ITEMS: usize = 50;
/// Tasks tracked per session.
pub const MAX_TASKS: usize = 200;
/// `TaskCreate` calls waiting for their result.
pub const MAX_PENDING_CREATES: usize = 64;

/// A subagent seen as a step (built by the office from its subagents).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubStep {
    pub id: String,
    pub label: Option<String>,
    pub done: bool,
    /// Fase 1: when the subagent started and, if finished, when it finished (epoch ms).
    pub started_at: Option<i64>,
    pub done_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Step {
    subject: Option<String>,
    active_form: Option<String>,
    status: TaskStatus,
    /// Fase 1: when the transition was seen; `None` when the step arrived already in that state.
    started_at: Option<i64>,
    completed_at: Option<i64>,
}

impl Step {
    fn new(subject: Option<String>, active_form: Option<String>, status: TaskStatus) -> Step {
        Step { subject, active_form, status, started_at: None, completed_at: None }
    }

    /// Moves to `status` and stamps the transition. A step that is already there keeps its times.
    fn set_status(&mut self, status: TaskStatus, ts: i64) {
        if self.status == status {
            return;
        }
        match status {
            TaskStatus::InProgress => {
                self.started_at = Some(ts);
                self.completed_at = None;
            }
            TaskStatus::Completed => self.completed_at = Some(ts),
            TaskStatus::Pending => {
                self.started_at = None;
                self.completed_at = None;
            }
        }
        self.status = status;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingCreate {
    tool_use_id: String,
    subject: Option<String>,
    active_form: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct TaskBoard {
    /// Desktop step list; `None` until the first `items` list is seen.
    plan: Option<Vec<Step>>,
    plan_ts: i64,
    todo: Vec<Step>,
    todo_ts: i64,
    todo_seq: u64,
    /// Task tools, in creation order.
    tasks: Vec<(String, Step)>,
    tasks_ts: i64,
    tasks_seq: u64,
    pending: VecDeque<PendingCreate>,
    partial: bool,
    seq: u64,
    /// Fase 1: the epoch of the list(s): when it began, its last change, and when the turn that owned it ended.
    epoch_started: Option<i64>,
    last_change: i64,
    closed_at: Option<i64>,
}

fn status_of(s: &str) -> Option<TaskStatus> {
    match s {
        "pending" => Some(TaskStatus::Pending),
        "in_progress" => Some(TaskStatus::InProgress),
        "completed" => Some(TaskStatus::Completed),
        _ => None,
    }
}

fn opt_text(s: &str) -> Option<String> {
    if s.is_empty() {
        None
    } else {
        Some(truncate(s, MAX_STEP_CHARS))
    }
}

fn steps_of(items: &[TodoRaw]) -> Vec<Step> {
    items
        .iter()
        .map(|i| {
            Step::new(
                opt_text(&i.content),
                i.active_form.as_deref().and_then(opt_text),
                status_of(&i.status).unwrap_or(TaskStatus::Pending),
            )
        })
        .collect()
}

/// Times for a replacement list. Within an epoch, each new step takes the times of the old step with the
/// same subject and stamps the transition it shows; with `old` empty (first list, or a new epoch) a step
/// already in progress starts at `ts` and a step that arrived completed keeps no times (nothing is invented).
fn stamp(old: &[Step], new: &mut [Step], ts: i64) {
    let mut used = vec![false; old.len()];
    for n in new.iter_mut() {
        let hit = n.subject.as_ref().and_then(|sub| {
            old.iter().enumerate().position(|(i, o)| !used[i] && o.subject.as_ref() == Some(sub))
        });
        let want = n.status;
        match hit {
            Some(i) => {
                used[i] = true;
                let o = &old[i];
                n.started_at = o.started_at;
                n.completed_at = o.completed_at;
                n.status = o.status;
                n.set_status(want, ts);
            }
            None => {
                n.status = TaskStatus::Pending;
                if want == TaskStatus::InProgress {
                    n.set_status(want, ts);
                } else {
                    n.status = want;
                }
            }
        }
    }
}

/// Numeric ids first, by value; then the rest, by text.
fn id_order(a: &str, b: &str) -> Ordering {
    match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(x), Ok(y)) => x.cmp(&y).then_with(|| a.cmp(b)),
        (Ok(_), Err(_)) => Ordering::Less,
        (Err(_), Ok(_)) => Ordering::Greater,
        (Err(_), Err(_)) => a.cmp(b),
    }
}

/// First `#<digits>` of a result's first line.
fn hash_id(line: &str) -> Option<String> {
    let at = line.find('#')?;
    let digits: String = line[at + 1..].chars().take_while(char::is_ascii_digit).take(18).collect();
    if digits.is_empty() {
        None
    } else {
        Some(digits)
    }
}

fn view_of(
    source: TaskSource,
    all: Vec<TaskItemView>,
    partial: bool,
    updated_at: i64,
    started_at: Option<i64>,
    closed_at: Option<i64>,
) -> Option<TaskListView> {
    if all.is_empty() {
        return None;
    }
    let total = all.len() as u32;
    let completed = all.iter().filter(|i| i.status == TaskStatus::Completed).count() as u32;
    let in_progress = all.iter().filter(|i| i.status == TaskStatus::InProgress).count() as u32;
    let percent = (completed as u64 * 100 / total as u64) as u8;
    let more = all.len().saturating_sub(MAX_VIEW_ITEMS) as u32;
    let mut items = all;
    items.truncate(MAX_VIEW_ITEMS);
    Some(TaskListView {
        source,
        items,
        total,
        completed,
        in_progress,
        percent,
        more,
        partial,
        updated_at,
        started_at,
        closed_at,
    })
}

fn numbered(steps: &[Step]) -> Vec<TaskItemView> {
    steps
        .iter()
        .enumerate()
        .map(|(i, s)| TaskItemView {
            id: (i + 1).to_string(),
            subject: s.subject.clone(),
            active_form: s.active_form.clone(),
            status: s.status,
            started_at: s.started_at,
            completed_at: s.completed_at,
        })
        .collect()
}

impl TaskBoard {
    pub fn new() -> TaskBoard {
        TaskBoard::default()
    }

    fn bump(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    // ---- desktop step list (`update_plan`) ----

    /// `items` replaces the whole list.
    pub fn plan_list(&mut self, items: &[TodoRaw], ts: i64) {
        let carry = self.replace_epoch(ts);
        let mut new = steps_of(items);
        let empty = Vec::new();
        stamp(if carry { self.plan.as_ref().unwrap_or(&empty) } else { &empty }, &mut new, ts);
        self.plan = Some(new);
        self.plan_ts = ts;
    }

    /// Completes the step in progress and starts the next pending one (else the first pending).
    /// Ignored before any list.
    pub fn plan_advance(&mut self, ts: i64) {
        if self.plan.is_none() {
            return;
        }
        self.update_epoch(ts);
        let Some(plan) = self.plan.as_mut() else { return };
        let cur = plan.iter().position(|s| s.status == TaskStatus::InProgress);
        if let Some(i) = cur {
            plan[i].set_status(TaskStatus::Completed, ts);
        }
        let from = cur.map_or(0, |i| i + 1);
        let next = plan
            .iter()
            .enumerate()
            .skip(from)
            .find(|(_, s)| s.status == TaskStatus::Pending)
            .map(|(i, _)| i)
            .or_else(|| plan.iter().position(|s| s.status == TaskStatus::Pending));
        if let Some(n) = next {
            plan[n].set_status(TaskStatus::InProgress, ts);
        }
        self.plan_ts = ts;
    }

    /// `done` completes those steps, then `start` puts one in progress (1-based; out of range is ignored).
    pub fn plan_mark(&mut self, done: &[u32], start: Option<u32>, ts: i64) {
        if self.plan.is_none() {
            return;
        }
        self.update_epoch(ts);
        let Some(plan) = self.plan.as_mut() else { return };
        for d in done {
            if let Some(s) = (*d as usize).checked_sub(1).and_then(|i| plan.get_mut(i)) {
                s.set_status(TaskStatus::Completed, ts);
            }
        }
        if let Some(s) = start.and_then(|m| (m as usize).checked_sub(1)).and_then(|i| plan.get_mut(i)) {
            s.set_status(TaskStatus::InProgress, ts);
        }
        self.plan_ts = ts;
    }

    // ---- TodoWrite ----

    /// `TodoWrite` replaces the whole list.
    pub fn todo_write(&mut self, items: &[TodoRaw], ts: i64) {
        let carry = self.replace_epoch(ts);
        let mut new = steps_of(items);
        stamp(if carry { &self.todo } else { &[] }, &mut new, ts);
        self.todo = new;
        self.todo_ts = ts;
        self.todo_seq = self.bump();
    }

    // ---- Task tools ----

    pub fn create_pending(&mut self, tool_use_id: &str, subject: Option<&str>, active_form: Option<&str>, _ts: i64) {
        self.pending.retain(|p| p.tool_use_id != tool_use_id);
        self.pending.push_back(PendingCreate {
            tool_use_id: tool_use_id.to_string(),
            subject: subject.and_then(opt_text),
            active_form: active_form.and_then(opt_text),
        });
        while self.pending.len() > MAX_PENDING_CREATES {
            self.pending.pop_front();
        }
    }

    /// The create's result gave the task id. A result without its pending create is ignored.
    pub fn created(&mut self, tool_use_id: &str, task_id: &str, ts: i64) {
        let Some(p) = self.pending.iter().position(|p| p.tool_use_id == tool_use_id).and_then(|i| self.pending.remove(i))
        else {
            return;
        };
        if let Some((_, s)) = self.tasks.iter_mut().find(|(id, _)| id == task_id) {
            s.subject = p.subject.or_else(|| s.subject.take());
            s.active_form = p.active_form.or_else(|| s.active_form.take());
        } else {
            self.insert_task(task_id, Step::new(p.subject, p.active_form, TaskStatus::Pending));
        }
        self.touch_tasks(ts);
    }

    /// The create failed: forget it.
    pub fn create_failed(&mut self, tool_use_id: &str) {
        self.pending.retain(|p| p.tool_use_id != tool_use_id);
    }

    /// Text fallback for the id: `#<digits>` in the first line of the result.
    pub fn result_text(&mut self, tool_use_id: &str, first_line: &str, ts: i64) {
        if !self.pending.iter().any(|p| p.tool_use_id == tool_use_id) {
            return;
        }
        if let Some(id) = hash_id(first_line) {
            self.created(tool_use_id, &id, ts);
        }
    }

    pub fn update(
        &mut self,
        task_id: &str,
        status: Option<&str>,
        subject: Option<&str>,
        active_form: Option<&str>,
        ts: i64,
    ) {
        if status == Some("deleted") {
            let before = self.tasks.len();
            self.tasks.retain(|(id, _)| id != task_id);
            if self.tasks.len() != before {
                self.touch_tasks(ts);
            }
            return;
        }
        if !self.tasks.iter().any(|(id, _)| id == task_id) {
            self.insert_task(task_id, Step::new(None, None, TaskStatus::Pending));
            self.partial = true;
        }
        if let Some((_, s)) = self.tasks.iter_mut().find(|(id, _)| id == task_id) {
            if let Some(st) = status.and_then(status_of) {
                s.set_status(st, ts);
            }
            if let Some(t) = subject.and_then(opt_text) {
                s.subject = Some(t);
            }
            if let Some(t) = active_form.and_then(opt_text) {
                s.active_form = Some(t);
            }
        }
        self.touch_tasks(ts);
    }

    /// Part of the history was not read (truncated window): task creates may be missing.
    pub fn set_partial(&mut self) {
        self.partial = true;
    }

    fn insert_task(&mut self, id: &str, step: Step) {
        if self.tasks.len() >= MAX_TASKS {
            self.tasks.remove(0);
        }
        self.tasks.push((id.to_string(), step));
    }

    fn touch_tasks(&mut self, ts: i64) {
        self.update_epoch(ts);
        self.tasks_ts = ts;
        self.tasks_seq = self.bump();
    }

    // ---- epochs (Fase 1) ----

    /// A change inside the current epoch: reopens a closed list.
    fn update_epoch(&mut self, ts: i64) {
        self.epoch_started.get_or_insert(ts);
        self.closed_at = None;
        self.last_change = self.last_change.max(ts);
    }

    /// A whole new list. Returns true when it replaces one of the same epoch (times carry over by subject);
    /// after the turn closed the old one, it starts a new epoch and nothing carries.
    fn replace_epoch(&mut self, ts: i64) -> bool {
        let carry = self.closed_at.is_none() && self.epoch_started.is_some();
        if !carry {
            self.epoch_started = Some(ts);
        }
        self.closed_at = None;
        self.last_change = self.last_change.max(ts);
        carry
    }

    fn has_list(&self) -> bool {
        self.plan.as_ref().map_or(false, |p| !p.is_empty()) || !self.todo.is_empty() || !self.tasks.is_empty()
    }

    /// The turn that owned the list ended at `ts`: the list is «closed» (its steps stay as they were).
    /// Ignored when there is no list, when it already closed, or when the list changed after `ts`.
    pub fn turn_ended(&mut self, ts: i64) {
        if self.has_list() && self.closed_at.is_none() && self.last_change <= ts {
            self.closed_at = Some(ts);
        }
    }

    // ---- view ----

    fn tasks_items(&self) -> Vec<TaskItemView> {
        let mut v: Vec<&(String, Step)> = self.tasks.iter().collect();
        v.sort_by(|a, b| id_order(&a.0, &b.0));
        v.into_iter()
            .map(|(id, s)| TaskItemView {
                id: id.clone(),
                subject: s.subject.clone(),
                active_form: s.active_form.clone(),
                status: s.status,
                started_at: s.started_at,
                completed_at: s.completed_at,
            })
            .collect()
    }

    /// The step list to show: the first source with items.
    pub fn view(&self, subs: &[SubStep]) -> Option<TaskListView> {
        if let Some(plan) = self.plan.as_ref().filter(|p| !p.is_empty()) {
            return view_of(TaskSource::Plan, numbered(plan), false, self.plan_ts, self.epoch_started, self.closed_at);
        }
        let todo_on = !self.todo.is_empty();
        let tasks_on = !self.tasks.is_empty();
        if todo_on || tasks_on {
            if tasks_on && (!todo_on || self.tasks_seq > self.todo_seq) {
                return view_of(
                    TaskSource::Tasks,
                    self.tasks_items(),
                    self.partial,
                    self.tasks_ts,
                    self.epoch_started,
                    self.closed_at,
                );
            }
            return view_of(TaskSource::Todo, numbered(&self.todo), false, self.todo_ts, self.epoch_started, self.closed_at);
        }
        let items: Vec<TaskItemView> = subs
            .iter()
            .map(|s| TaskItemView {
                id: s.id.clone(),
                subject: s.label.as_deref().and_then(opt_text),
                active_form: None,
                status: if s.done { TaskStatus::Completed } else { TaskStatus::InProgress },
                started_at: s.started_at,
                completed_at: if s.done { s.done_at } else { None },
            })
            .collect();
        let started = subs.iter().filter_map(|s| s.started_at).min();
        view_of(TaskSource::Subagents, items, false, 0, started, None)
    }
}
