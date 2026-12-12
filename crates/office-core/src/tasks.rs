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
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Step {
    subject: Option<String>,
    active_form: Option<String>,
    status: TaskStatus,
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
        .map(|i| Step {
            subject: opt_text(&i.content),
            active_form: i.active_form.as_deref().and_then(opt_text),
            status: status_of(&i.status).unwrap_or(TaskStatus::Pending),
        })
        .collect()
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

fn view_of(source: TaskSource, all: Vec<TaskItemView>, partial: bool, updated_at: i64) -> Option<TaskListView> {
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
    Some(TaskListView { source, items, total, completed, in_progress, percent, more, partial, updated_at })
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
        self.plan = Some(steps_of(items));
        self.plan_ts = ts;
    }

    /// Completes the step in progress and starts the next pending one (else the first pending).
    /// Ignored before any list.
    pub fn plan_advance(&mut self, ts: i64) {
        let Some(plan) = self.plan.as_mut() else { return };
        let cur = plan.iter().position(|s| s.status == TaskStatus::InProgress);
        if let Some(i) = cur {
            plan[i].status = TaskStatus::Completed;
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
            plan[n].status = TaskStatus::InProgress;
        }
        self.plan_ts = ts;
    }

    /// `done` completes those steps, then `start` puts one in progress (1-based; out of range is ignored).
    pub fn plan_mark(&mut self, done: &[u32], start: Option<u32>, ts: i64) {
        let Some(plan) = self.plan.as_mut() else { return };
        for d in done {
            if let Some(s) = (*d as usize).checked_sub(1).and_then(|i| plan.get_mut(i)) {
                s.status = TaskStatus::Completed;
            }
        }
        if let Some(s) = start.and_then(|m| (m as usize).checked_sub(1)).and_then(|i| plan.get_mut(i)) {
            s.status = TaskStatus::InProgress;
        }
        self.plan_ts = ts;
    }

    // ---- TodoWrite ----

    /// `TodoWrite` replaces the whole list.
    pub fn todo_write(&mut self, items: &[TodoRaw], ts: i64) {
        self.todo = steps_of(items);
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
            self.insert_task(
                task_id,
                Step { subject: p.subject, active_form: p.active_form, status: TaskStatus::Pending },
            );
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
            self.insert_task(task_id, Step { subject: None, active_form: None, status: TaskStatus::Pending });
            self.partial = true;
        }
        if let Some((_, s)) = self.tasks.iter_mut().find(|(id, _)| id == task_id) {
            if let Some(st) = status.and_then(status_of) {
                s.status = st;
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
        self.tasks_ts = ts;
        self.tasks_seq = self.bump();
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
            })
            .collect()
    }

    /// The step list to show: the first source with items.
    pub fn view(&self, subs: &[SubStep]) -> Option<TaskListView> {
        if let Some(plan) = self.plan.as_ref().filter(|p| !p.is_empty()) {
            return view_of(TaskSource::Plan, numbered(plan), false, self.plan_ts);
        }
        let todo_on = !self.todo.is_empty();
        let tasks_on = !self.tasks.is_empty();
        if todo_on || tasks_on {
            if tasks_on && (!todo_on || self.tasks_seq > self.todo_seq) {
                return view_of(TaskSource::Tasks, self.tasks_items(), self.partial, self.tasks_ts);
            }
            return view_of(TaskSource::Todo, numbered(&self.todo), false, self.todo_ts);
        }
        let items: Vec<TaskItemView> = subs
            .iter()
            .map(|s| TaskItemView {
                id: s.id.clone(),
                subject: s.label.as_deref().and_then(opt_text),
                active_form: None,
                status: if s.done { TaskStatus::Completed } else { TaskStatus::InProgress },
            })
            .collect();
        view_of(TaskSource::Subagents, items, false, 0)
    }
}
