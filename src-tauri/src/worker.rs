//! One thread owns the Office. It blocks on `recv_timeout` until the nearest
//! deadline, so there is no fixed tick. Emits are coalesced to one per 100 ms.
mod apart;
mod codex;
mod host;

use crate::logging::log;
use crate::toast;
use crate::watcher::OfficeWatcher;
use office_core::codex::IncrementalReader;
use office_core::notify::{Flush, Notifier};
use office_core::office::ClaudeShelf;
use office_core::place::{Book, Folder, History, Readers, Trace};
use office_core::readers::antigravity::Antigravity;
use office_core::readers::opencode::OpenCode;
use office_core::story::StoryView;
use office_core::{Config, DismissResult, Dismissals, Delta, Office, Snapshot, SystemProbe};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const DEBOUNCE_MS: i64 = 100;
const IDLE_POLL_MS: i64 = 15_000;

/// Why a source calls the worker.
pub enum Hint {
    /// Its files changed.
    Files(crate::watcher::codex::Change),
    /// Its own thread left an answer. It says nothing else: waking up is enough, the source knows it has one.
    Ready,
}

pub enum WorkerMsg {
    Paths(Vec<PathBuf>),
    /// A hint for one source, named by the id of its tool.
    Source { tool: &'static str, hint: Hint },
    Visible(bool),
    // codex: the quota worker uses the existing native toast thread.
    QuotaAlert(office_core::quota_alert::QuotaNotice),
    Snapshot(Sender<Snapshot>),
    /// Fase 1: «Dar por terminada». Replies true only when the session was hidden.
    Dismiss { session_id: String, reply: Sender<bool> },
    /// «Dar por terminada» for a whole task. Replies true only when every session of it was hidden.
    DismissTask { place_id: String, reply: Sender<bool> },
    /// Fase 1: the story of one session (ids and numbers), for the history.
    Story { session_id: String, reply: Sender<Option<StoryView>> },
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn count(d: &Delta) -> usize {
    d.sessions_upserted.len()
        + d.sessions_removed.len()
        + d.agents_upserted.len()
        + d.agents_removed.len()
        + d.spawned.len()
        + d.places_upserted.len()
        + d.places_removed.len()
}

/// Every reader at once. The id says whose session it is.
struct Known<'a> {
    office: &'a Office,
    sources: &'a host::Sources,
}

impl Readers for Known<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        let claude = office_core::tool::split_session_id(id).is_none();
        if claude { self.office.folder(id) } else { self.sources.folder(id) }
    }

    fn trace(&self, id: &str) -> Trace {
        let claude = office_core::tool::split_session_id(id).is_none();
        if claude { self.office.trace(id) } else { self.sources.trace(id) }
    }
}

/// Puts the tasks in a delta of any reader.
fn placed(book: &mut Book, office: &Office, sources: &host::Sources, delta: Option<Delta>, now: i64) -> Option<Delta> {
    book.apply(delta?, &Known { office, sources }, office.dismissals(), now)
}

/// The deltas the sources were holding back. The book has to be up to date before a snapshot or a whole task.
fn flush(book: &mut Book, office: &Office, sources: &mut host::Sources, now: i64) -> Vec<Delta> {
    let held = sources.flush(now);
    held.into_iter().filter_map(|delta| placed(book, office, sources, Some(delta), now)).collect()
}

/// The snapshot of every reader, with its tasks. `flush` goes before.
fn whole(book: &mut Book, office: &Office, sources: &host::Sources, now: i64) -> Snapshot {
    let mut snapshot = office.snapshot();
    sources.append_to(&mut snapshot);
    book.snapshot(&mut snapshot, &Known { office, sources }, office.dismissals(), now);
    snapshot
}

/// «Dar por terminada» for a whole task: every session of it, or none. `flush` goes before.
fn dismiss_task(
    office: &mut Office,
    sources: &mut host::Sources,
    book: &mut Book,
    place: &str,
    now: i64,
) -> (DismissResult, Option<Delta>) {
    let Some(sessions) = book.sessions_of(place) else { return (DismissResult::NotFound, None) };
    let live = || sessions.iter().filter(|(_, left)| left.is_none()).map(|(id, _)| id.as_str());
    let answer = |id: &str| match office_core::tool::split_session_id(id) {
        Some(_) => sources.can_dismiss(id),
        None => office.can_dismiss(id, now),
    };
    if let Some(refusal) = live().map(answer).find(|answer| *answer != DismissResult::Dismissed) {
        return (refusal, None);
    }
    // Nothing runs between the check and this: the readers live in this thread. The file is written once, at the end.
    office.config_and_dismissals().1.hold();
    let mut all = Delta::default();
    for id in live() {
        let Some(mut delta) = dismiss(office, sources, id, now).1 else { continue };
        // these sessions leave, so what a reader adds besides belongs to others
        all.sessions_removed.append(&mut delta.sessions_removed);
        all.sessions_upserted.append(&mut delta.sessions_upserted);
        all.agents_upserted.append(&mut delta.agents_upserted);
        all.agents_removed.append(&mut delta.agents_removed);
        all.spawned.append(&mut delta.spawned);
        all.handoffs.append(&mut delta.handoffs);
        all.reports.append(&mut delta.reports);
        all.story.append(&mut delta.story);
    }
    let dismissals = office.config_and_dismissals().1;
    for (id, left) in &sessions {
        // up to its last sign: it may be working again and nobody read it yet
        if let Some(left) = left {
            dismissals.insert(id, now, *left);
        }
    }
    if office_core::place::is_task_id(place) {
        dismissals.insert(place, now, now);
    }
    dismissals.release();
    (DismissResult::Dismissed, placed(book, office, sources, Some(all), now))
}

/// A closed copy is known only to the book: hiding it is writing it down and taking it off the task.
fn dismiss_copy(office: &mut Office, sources: &host::Sources, book: &mut Book, id: &str, now: i64) -> Option<Delta> {
    let left = book.copy_left_at(id)?;
    office.config_and_dismissals().1.insert(id, now, left);
    let gone = Delta { sessions_removed: vec![id.to_owned()], ..Delta::default() };
    placed(book, office, sources, Some(gone), now)
}

/// «Dar por terminada». The id says whose session it is: without a prefix it is Claude's.
fn dismiss(office: &mut Office, sources: &mut host::Sources, id: &str, now: i64) -> (DismissResult, Option<Delta>) {
    if office_core::tool::split_session_id(id).is_some() {
        sources.dismiss(id, now, office.config_and_dismissals().1)
    } else {
        office.dismiss(id, now)
    }
}

/// Every tool besides Claude, each one whether the others are here or not.
fn sources(app: &AppHandle, cfg: &Config, history: &mut History) -> host::Sources {
    let state = tauri::Manager::try_state::<crate::commands::AppState>(app);
    let Some(tx) = state.map(|state| state.tx.clone()) else { return host::Sources::default() };
    tools(tx, crate::watcher::codex::sessions_root(), OpenCode::local, Antigravity::local, cfg, now_ms(), history)
}

/// A new tool is a `Reader` added here with `apart::Apart::start`.
fn tools(
    tx: Sender<WorkerMsg>,
    codex_root: Option<PathBuf>,
    opencode: impl Fn() -> OpenCode + Send + 'static,
    antigravity: impl Fn() -> Antigravity + Send + 'static,
    cfg: &Config,
    now: i64,
    history: &mut History,
) -> host::Sources {
    let mut list = host::Sources::default();
    if let Some(root) = codex_root {
        let tx = tx.clone();
        let source = codex::CodexSource::new(root, now, move |change| {
            let _ = tx.send(WorkerMsg::Source { tool: office_core::codex::TOOL_ID, hint: Hint::Files(change) });
        });
        list.add(source, now);
    }
    add_apart(&mut list, history, apart::Apart::start(opencode, cfg.clone(), tx.clone()), now);
    add_apart(&mut list, history, apart::Apart::start(antigravity, cfg.clone(), tx), now);
    list
}

/// Its sessions, and the ones of before for the tasks.
fn add_apart(list: &mut host::Sources, history: &mut History, source: apart::Apart, now: i64) {
    history.add(source.shelf());
    list.add(source, now);
}

/// Where the sessions of before of Claude and Codex are looked for. The others go with their readers (`add_apart`).
fn history(claude_dir: &std::path::Path) -> History {
    let mut history = History::default();
    history.add(ClaudeShelf::new(claude_dir.join("projects")));
    if let Some(root) = crate::watcher::codex::sessions_root() {
        history.add(IncrementalReader::new(root));
    }
    history
}

pub fn run(app: AppHandle, cfg: Config, rx: Receiver<WorkerMsg>, mut watcher: Option<OfficeWatcher>) {
    let poll_working = cfg.poll_fallback_ms.max(250) as i64;
    // Fase 1: the sessions dismissed by hand live in the usage folder (ids and numbers only); loaded before the scan.
    let dismissed_path = crate::usage::usage_dir(&cfg.claude_dir).map(|d| d.join(office_core::dismiss::FILE_NAME));
    let mut office = Office::new(cfg, Box::new(SystemProbe));
    if let Some(p) = dismissed_path {
        office.set_dismissals(Dismissals::load(&p, now_ms(), true));
    }
    let snap = office.initial_scan(now_ms());
    let mut history = history(&office.config().claude_dir);
    let mut sources = sources(&app, office.config(), &mut history);
    log(&format!("initial scan sessions={}", snap.sessions.len()));
    let mut book = Book::local();
    whole(&mut book, &office, &sources, now_ms());
    let mut notifier = Notifier::new(office.config().notify);
    notifier.seed(&office.current_waits());
    let toasts = toast::Toasts::start(app.clone());
    let mut visible = true;
    let mut dirty = false;
    let mut pending: HashSet<PathBuf> = HashSet::new();
    let mut first_pending: i64 = 0;
    let mut next_poll = now_ms() + poll_working;

    let emit = |d: Option<Delta>, visible: bool, dirty: &mut bool| {
        let Some(d) = d else { return };
        if !visible {
            *dirty = true;
            return;
        }
        log(&format!("emit delta n={}", count(&d)));
        let _ = app.emit("office://delta", &d);
    };

    loop {
        let now = now_ms();
        let mut wake = next_poll;
        if let Some(dl) = sources.deadline() {
            wake = wake.min(dl);
        }
        if let Some(dl) = office.next_deadline_ms() {
            wake = wake.min(dl);
        }
        if let Some(dl) = notifier.deadline() {
            wake = wake.min(dl);
        }
        if let Some(dl) = book.deadline() {
            wake = wake.min(dl);
        }
        if let Some(dl) = history.deadline(&book) {
            wake = wake.min(dl);
        }
        if !pending.is_empty() {
            wake = wake.min(first_pending + DEBOUNCE_MS);
        }
        let timeout = Duration::from_millis((wake - now).clamp(1, IDLE_POLL_MS) as u64);
        match rx.recv_timeout(timeout) {
            Ok(WorkerMsg::Paths(p)) => {
                // codex: forward transcript paths to the separate quota worker.
                tauri::Manager::state::<crate::commands::QuotaHost>(&app).changed(&p);
                // projects/ or sessions/ may have just been created: watch them and rescan.
                if let Some(w) = watcher.as_mut().filter(|w| !w.complete()) {
                    if w.ensure() {
                        office.request_rescan();
                        next_poll = now_ms();
                    }
                }
                if pending.is_empty() {
                    first_pending = now_ms();
                }
                pending.extend(p);
            }
            // codex: only an observed threshold crossing can reach this branch.
            Ok(WorkerMsg::QuotaAlert(notice)) => {
                let focused = toast::app_has_focus(&app);
                // codex: log one alert for the crossing through the route selected by focus.
                use office_core::usage::{AlertVia, UsageEvent};
                let via = if focused { AlertVia::Panel } else { AlertVia::Toast };
                crate::usage::mark(&app, UsageEvent::Alert { via });
                if focused {
                    log("quota notify suppressed focused");
                } else if let Some(reset) = quota_local_hour(notice.resets_at) {
                    toasts.show(toast::quota_toast(format!(
                        "Llevás ~{} % del límite de 5 h (estimado) · se libera ~{}",
                        notice.threshold, reset
                    )));
                }
            }
            Ok(WorkerMsg::Visible(v)) => {
                visible = v;
                if v {
                    dirty = false;
                }
            }
            Ok(WorkerMsg::Source { tool, hint: Hint::Files(change) }) => sources.changed(tool, change, now_ms()),
            Ok(WorkerMsg::Source { hint: Hint::Ready, .. }) => {}
            Ok(WorkerMsg::Snapshot(reply)) => {
                let now = now_ms();
                for delta in flush(&mut book, &office, &mut sources, now) {
                    emit(Some(delta), visible, &mut dirty);
                }
                let _ = reply.send(whole(&mut book, &office, &sources, now));
            }
            Ok(WorkerMsg::Dismiss { session_id, reply }) => {
                let now = now_ms();
                let (mut result, delta) = dismiss(&mut office, &mut sources, &session_id, now);
                let mut delta = placed(&mut book, &office, &sources, delta, now);
                if result == DismissResult::NotFound {
                    delta = dismiss_copy(&mut office, &sources, &mut book, &session_id, now);
                    result = if delta.is_some() { DismissResult::Dismissed } else { result };
                }
                log(&format!("dismiss {result:?}"));
                emit(delta, visible, &mut dirty);
                notifier.observe(&office.current_waits(), now_ms());
                let _ = reply.send(result == DismissResult::Dismissed);
            }
            Ok(WorkerMsg::DismissTask { place_id, reply }) => {
                let now = now_ms();
                for delta in flush(&mut book, &office, &mut sources, now) {
                    emit(Some(delta), visible, &mut dirty);
                }
                let (result, delta) = dismiss_task(&mut office, &mut sources, &mut book, &place_id, now);
                log(&format!("dismiss task {result:?}"));
                emit(delta, visible, &mut dirty);
                notifier.observe(&office.current_waits(), now_ms());
                let _ = reply.send(result == DismissResult::Dismissed);
            }
            Ok(WorkerMsg::Story { session_id, reply }) => {
                let _ = reply.send(office.story(&session_id));
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let now = now_ms();
        let (cfg, dismissals) = office.config_and_dismissals();
        for delta in sources.advance(now, cfg, dismissals) {
            emit(placed(&mut book, &office, &sources, Some(delta), now), visible, &mut dirty);
        }
        // N4: Codex rate limits go out with the quota, on the same revision and event.
        for limits in sources.take_limits(now) {
            let host = tauri::Manager::state::<crate::commands::QuotaHost>(&app);
            if let Some(update) = host.update_codex(limits) {
                let _ = app.emit("office://quota", update);
            }
        }
        if !pending.is_empty() && now - first_pending >= DEBOUNCE_MS {
            let paths: Vec<PathBuf> = pending.drain().collect();
            let delta = office.on_paths_changed(&paths, now);
            emit(placed(&mut book, &office, &sources, delta, now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        }
        if now >= next_poll {
            let interval = if visible && office.any_working() { poll_working } else { IDLE_POLL_MS };
            next_poll = now + interval;
            let delta = office.poll(now);
            emit(placed(&mut book, &office, &sources, delta, now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        } else if office.next_deadline_ms().map_or(false, |dl| now >= dl) {
            let delta = office.tick(now);
            emit(placed(&mut book, &office, &sources, delta, now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        }
        if book.deadline().is_some_and(|dl| now >= dl) {
            emit(book.tick(office.dismissals(), now), visible, &mut dirty);
        }
        // The sessions of before, a part in each turn so nothing waits for them.
        if history.deadline(&book).is_some_and(|dl| now >= dl) {
            emit(history.step(&mut book, office.dismissals(), now), visible, &mut dirty);
        }
        // Notifications keep working while the window is minimized (no emits, same detection).
        if notifier.deadline().map_or(false, |dl| dl <= now) {
            match notifier.flush(&book.name_waits(office.current_waits()), now, toast::app_has_focus(&app)) {
                Flush::Toast(t) => toasts.show(t),
                Flush::Suppressed(k) => log(&format!("notify suppressed focused n={k}")),
                Flush::NotDue | Flush::Empty => {}
            }
        }
        // S13: tell the control which questions the core shows as pending (frees stale holds).
        if let Some(c) = tauri::Manager::try_state::<crate::control::ControlHost>(&app) {
            c.retry_settings();
            c.reconcile(&office.pending_questions());
            // S14: and which sessions still wait on the user (frees stale permission holds).
            c.reconcile_perms(&office.waiting_for_user());
        }
    }
}

// codex: consumption has its own local worker so the scene and waits can load first.
pub fn start_quota(
    app: AppHandle,
    projects: PathBuf,
    threshold: u32,
    notify: Sender<WorkerMsg>,
) -> std::io::Result<()> {
    use crate::commands::QuotaHost;
    use tauri::Manager;

    std::thread::Builder::new().name("office-quota".into()).spawn(move || {
        use office_core::scan::Scanner;
        let mut scanner = Scanner::new(projects);
        let mut alerts = office_core::quota_alert::AlertTracker::new(threshold);
        let mut publish = |view, scanner: &Scanner, now| {
            if let Some(notice) = alerts.observe(view, now) {
                let _ = notify.send(WorkerMsg::QuotaAlert(notice));
            }
            // codex: publish window costs with the same revision and timestamps as quota.
            if let Some(update) = app.state::<QuotaHost>().update(view, scanner.rankings(view, now), scanner.costs(view, now)) {
                let _ = app.emit("office://quota", update);
            }
        };
        let now = now_ms();
        publish(scanner.provisional(now), &scanner, now);
        let startup = now_ms();
        publish(scanner.initialize(startup), &scanner, startup);
        let mut last_discovery = std::time::Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(850));
            let now = now_ms();
            let updates = app.state::<QuotaHost>().take_changes();
            let view = if updates.rescan || last_discovery.elapsed() >= Duration::from_secs(15) {
                last_discovery = std::time::Instant::now();
                scanner.poll(now)
            } else {
                scanner.poll_paths(now, updates.paths)
            };
            publish(view, &scanner, now);
        }
    })?;
    Ok(())
}

// codex: format the reset in the desktop's local timezone even while the page is minimized.
#[cfg(windows)]
fn quota_local_hour(ms: i64) -> Option<String> {
    #[repr(C)]
    struct CalendarTime {
        second: i32,
        minute: i32,
        hour: i32,
        day: i32,
        month: i32,
        year: i32,
        weekday: i32,
        year_day: i32,
        dst: i32,
    }
    #[link(name = "ucrt")]
    extern "C" {
        fn _localtime64_s(result: *mut CalendarTime, time: *const i64) -> i32;
    }
    let seconds = ms.div_euclid(1000);
    let mut time = std::mem::MaybeUninit::<CalendarTime>::uninit();
    // The CRT accepts a pointer to an epoch second count and writes a C tm on success.
    if unsafe { _localtime64_s(time.as_mut_ptr(), &seconds) } != 0 {
        return None;
    }
    let time = unsafe { time.assume_init() };
    Some(format!("{:02}:{:02}", time.hour, time.minute))
}

#[cfg(not(windows))]
fn quota_local_hour(ms: i64) -> Option<String> {
    let minutes = ms.div_euclid(60_000).rem_euclid(24 * 60);
    Some(format!("{:02}:{:02}", minutes / 60, minutes % 60))
}

/// A task with an agent launched through Orca, as the commands of the window reach it.
#[cfg(test)]
mod tests {
    use super::*;
    use office_core::launch::Mark;
    use office_core::{Informs, SessionStatus, SessionView, ToolView};
    use serde_json::json;
    use std::cell::RefCell;
    use std::rc::Rc;

    const NOW: i64 = 1_796_122_800_000;
    const CLAUDE: &str = "33333333-3333-4333-8333-333333333333";
    const LAUNCHED: &str = "inventada:ses_01";

    /// A tool that says the mark of its only session.
    struct Fake(Rc<RefCell<Option<Vec<SessionView>>>>, Mark);

    impl host::Source for Fake {
        fn tool(&self) -> &'static str {
            "inventada"
        }

        fn deadline(&self) -> i64 {
            if self.0.borrow().is_some() { 0 } else { i64::MAX }
        }

        fn advance(&mut self, _: i64, _: &Config) -> Option<Vec<SessionView>> {
            self.0.borrow_mut().take()
        }

        fn trace(&self, _: &str) -> Trace {
            Trace { mark: Some(self.1), ..Trace::default() }
        }
    }

    fn launched(last: i64, status: SessionStatus) -> SessionView {
        let mut view: SessionView = serde_json::from_value(json!({
            "id": LAUNCHED, "tool": ToolView::new("inventada", "Inventada", &[Informs::Status]), "title": "x",
            "project": "x", "cwd": "", "status": "idle", "source": "mtime", "startedAt": NOW, "lastActivityAt": last,
            "agents": [], "archivedDone": 0,
        }))
        .unwrap();
        view.status = status;
        view
    }

    /// Asks every tool for the first time, and waits until the ones with a thread of their own answer. That wakes the
    /// worker up.
    fn asked(sources: &mut host::Sources, rx: &Receiver<WorkerMsg>, cfg: &Config) {
        sources.advance(NOW, cfg, &mut Dismissals::default());
        let mut missing = HashSet::from(["opencode", "antigravity"]);
        while !missing.is_empty() {
            if let WorkerMsg::Source { tool, hint: Hint::Ready } = rx.recv_timeout(Duration::from_secs(60)).expect("an answer") {
                missing.remove(tool);
            }
        }
    }

    /// Neither base nor folder is there: what counts is who is asked.
    #[test]
    fn every_tool_is_listed_with_codex_or_without_it() {
        let nowhere = std::env::temp_dir().join(format!("agent-office-nowhere-{}", std::process::id()));
        let all = vec!["codex", "opencode", "antigravity"];
        for (root, tools_there) in [(None, all[1..].to_vec()), (Some(nowhere.join("codex")), all)] {
            let (tx, rx) = std::sync::mpsc::channel();
            let (base, folder) = (nowhere.join("opencode.db"), nowhere.join("antigravity"));
            let cfg = Config::default();
            let opencode = move || OpenCode::at(Some(base.clone()));
            let mut history = History::default();
            let mut sources = tools(tx, root, opencode, move || Antigravity::at(Some(folder.clone())), &cfg, NOW, &mut history);
            assert_eq!(sources.tools(), tools_there);
            // the ones of before of each one, but for Codex, that has them in `history()`
            assert_eq!(history.shelves(), 2);
            asked(&mut sources, &rx, &cfg);
            assert!(!nowhere.exists());
        }
    }

    /// Absent, unknown (a base with no tables) and damaged: the others say the same with each one.
    #[test]
    fn ac38_what_happens_to_antigravity_changes_no_other_tool() {
        let native = "11111111-1111-4111-8111-111111111111";
        let tmp = std::env::temp_dir().join(format!("agent-office-antigravity-{}", std::process::id()));
        let day = tmp.join("codex/2026/12/01");
        std::fs::create_dir_all(&day).unwrap();
        let meta = json!({"timestamp": "2026-12-01T11:00:00Z", "type": "session_meta", "payload": {"id": native}});
        std::fs::write(day.join(format!("rollout-2026-12-01T11-00-00-{native}.jsonl")), format!("{meta}\n")).unwrap();
        let shown = |name: &str, base: Option<&str>| {
            let root = tmp.join(name);
            if let Some(base) = base {
                std::fs::create_dir(&root).unwrap();
                std::fs::write(root.join("conversation_summaries.db"), base).unwrap();
            }
            let (tx, rx) = std::sync::mpsc::channel();
            let nobody = tmp.join("opencode.db");
            let cfg = Config::default();
            let opencode = move || OpenCode::at(Some(nobody.clone()));
            let mut sources = tools(tx, Some(tmp.join("codex")), opencode, move || Antigravity::at(Some(root.clone())), &cfg, NOW, &mut History::default());
            asked(&mut sources, &rx, &cfg);
            // Codex reads in parts, one in each cycle
            for n in 1..=20 {
                sources.advance(NOW + n * 100, &cfg, &mut Dismissals::default());
            }
            let mut snapshot = Snapshot::default();
            sources.append_to(&mut snapshot);
            snapshot.sessions
        };
        let absent = shown("absent", None);
        assert_eq!(absent.iter().map(|view| view.id.clone()).collect::<Vec<_>>(), [format!("codex:{native}")]);
        assert_eq!(shown("unknown", Some("")), absent);
        assert_eq!(shown("damaged", Some(&"this is no base".repeat(1_000))), absent);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_task_is_dismissed_with_what_it_launched_or_not_at_all() {
        let tmp = std::env::temp_dir().join(format!("agent-office-launched-{}", std::process::id()));
        let project = tmp.join("claude/projects/C--inventado");
        std::fs::create_dir_all(&project).unwrap();
        let id = format!("{NOW}-{:032x}", 1);
        let answer = json!({"ok": true, "result": {"prompt": {"messageId": id}}}).to_string();
        let ts = "2026-12-01T11:00:00Z";
        let said = |stop: &str, content: serde_json::Value| {
            json!({"type": "assistant", "timestamp": ts,
                "message": {"id": stop, "model": "claude-opus-5-5", "stop_reason": stop, "content": content}})
        };
        let rows = [
            json!({"type": "user", "timestamp": ts, "message": {"role": "user", "content": "x"}}),
            said("tool_use", json!([{"type": "tool_use", "id": "toolu_1", "name": "Bash", "input": {"command": "orca agent launch"}}])),
            json!({"type": "user", "timestamp": ts, "message": {"role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": answer}]}}),
            said("end_turn", json!([])),
        ];
        let transcript = project.join(format!("{CLAUDE}.jsonl"));
        std::fs::write(&transcript, rows.map(|row| format!("{row}\n")).concat()).unwrap();
        // its lines have an invented hour, and a file made after them is a copy
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileTimesExt;
            let at = std::time::UNIX_EPOCH + std::time::Duration::from_millis(NOW as u64);
            let file = std::fs::OpenOptions::new().write(true).open(&transcript).unwrap();
            file.set_times(std::fs::FileTimes::new().set_created(at)).unwrap();
        }
        let cfg = Config { claude_dir: tmp.join("claude"), use_session_registry: false, ..Config::default() };
        let mut office = Office::new(cfg, Box::new(SystemProbe));
        office.initial_scan(NOW + 1_000);
        let news = Rc::new(RefCell::new(None));
        let mut sources = host::Sources::default();
        sources.add(Fake(news.clone(), Mark::parse(&id).unwrap()), NOW);
        let mut book = Book::local();
        let show = |view: SessionView, office: &mut Office, sources: &mut host::Sources, book: &mut Book, now: i64| {
            *news.borrow_mut() = Some(vec![view]);
            let (cfg, dismissals) = office.config_and_dismissals();
            let found = sources.advance(now, cfg, dismissals);
            found.into_iter().filter_map(|delta| placed(book, office, sources, Some(delta), now)).count()
        };

        show(launched(NOW + 500, SessionStatus::Working), &mut office, &mut sources, &mut book, NOW + 1_000);
        let all = whole(&mut book, &office, &sources, NOW + 1_000);
        assert_eq!((all.places.len(), all.places[0].id.as_str(), all.sessions.len()), (1, CLAUDE, 2));
        let by = all.sessions.iter().find(|s| s.id == LAUNCHED).unwrap().launched_by.clone().unwrap();
        assert_eq!((by.session_id.as_str(), by.agent_id.as_str()), (CLAUDE, "main"));

        // Claude finished, and what it launched did not: nothing is hidden
        let busy = dismiss_task(&mut office, &mut sources, &mut book, CLAUDE, NOW + 2_000);
        assert_eq!(busy, (DismissResult::Busy, None));
        assert!(office.dismissals().is_empty());

        show(launched(NOW + 600, SessionStatus::Idle), &mut office, &mut sources, &mut book, NOW + 3_000);
        let (result, delta) = dismiss_task(&mut office, &mut sources, &mut book, CLAUDE, NOW + 4_000);
        let delta = delta.unwrap();
        assert_eq!((result, delta.sessions_removed.len(), delta.places_removed.len()), (DismissResult::Dismissed, 2, 1));
        assert!(delta.sessions_upserted.is_empty() && delta.places_upserted.is_empty());
        assert_eq!(office.dismissals().ids(), [CLAUDE, LAUNCHED]);
        assert!(whole(&mut book, &office, &sources, NOW + 4_000).sessions.is_empty());

        // it works again: it is seen, with a task of its own while Claude is hidden
        show(launched(NOW + 5_000, SessionStatus::Working), &mut office, &mut sources, &mut book, NOW + 5_000);
        let all = whole(&mut book, &office, &sources, NOW + 5_000);
        assert_eq!((all.sessions.len(), &all.sessions[0].launched_by, all.places[0].id.as_str()), (1, &None, LAUNCHED));
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
