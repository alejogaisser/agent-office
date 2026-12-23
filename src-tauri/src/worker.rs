//! One thread owns the Office. It blocks on `recv_timeout` until the nearest
//! deadline, so there is no fixed tick. Emits are coalesced to one per 100 ms.
mod codex;
mod host;

use crate::logging::log;
use crate::toast;
use crate::watcher::OfficeWatcher;
use office_core::notify::{Flush, Notifier};
use office_core::story::StoryView;
use office_core::{Config, DismissResult, Dismissals, Delta, Office, Snapshot, SystemProbe};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const DEBOUNCE_MS: i64 = 100;
const IDLE_POLL_MS: i64 = 15_000;

pub enum WorkerMsg {
    Paths(Vec<PathBuf>),
    /// A hint for one source, named by the id of its tool.
    Source { tool: &'static str, change: crate::watcher::codex::Change },
    Visible(bool),
    // codex: the quota worker uses the existing native toast thread.
    QuotaAlert(office_core::quota_alert::QuotaNotice),
    Snapshot(Sender<Snapshot>),
    /// Fase 1: «Dar por terminada». Replies true only when the session was hidden.
    Dismiss { session_id: String, reply: Sender<bool> },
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
}

fn reply_snapshot(mut snapshot: Snapshot, sources: &host::Sources, reply: Sender<Snapshot>) {
    sources.append_to(&mut snapshot);
    let _ = reply.send(snapshot);
}

/// «Dar por terminada». The id says whose session it is: without a prefix it is Claude's.
fn dismiss(office: &mut Office, sources: &mut host::Sources, id: &str, now: i64) -> (DismissResult, Option<Delta>) {
    if office_core::tool::split_session_id(id).is_some() {
        sources.dismiss(id, now, office.config_and_dismissals().1)
    } else {
        office.dismiss(id, now)
    }
}

/// Every tool besides Claude. A new one is a `host::Source` added here.
fn sources(app: &AppHandle) -> host::Sources {
    let mut list = host::Sources::default();
    let tx = tauri::Manager::try_state::<crate::commands::AppState>(app).map(|state| state.tx.clone());
    if let (Some(root), Some(tx)) = (crate::watcher::codex::sessions_root(), tx) {
        let now = now_ms();
        let source = codex::CodexSource::new(root, now, move |change| {
            let _ = tx.send(WorkerMsg::Source { tool: office_core::codex::TOOL_ID, change });
        });
        list.add(source, now);
    }
    list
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
    let mut sources = sources(&app);
    log(&format!("initial scan sessions={}", snap.sessions.len()));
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
            Ok(WorkerMsg::Source { tool, change }) => sources.changed(tool, change, now_ms()),
            Ok(WorkerMsg::Snapshot(reply)) => {
                reply_snapshot(office.snapshot(), &sources, reply);
            }
            Ok(WorkerMsg::Dismiss { session_id, reply }) => {
                let (result, delta) = dismiss(&mut office, &mut sources, &session_id, now_ms());
                log(&format!("dismiss {result:?}"));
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
            emit(Some(delta), visible, &mut dirty);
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
            emit(office.on_paths_changed(&paths, now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        }
        if now >= next_poll {
            let interval = if visible && office.any_working() { poll_working } else { IDLE_POLL_MS };
            next_poll = now + interval;
            emit(office.poll(now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        } else if office.next_deadline_ms().map_or(false, |dl| now >= dl) {
            emit(office.tick(now), visible, &mut dirty);
            notifier.observe(&office.current_waits(), now);
        }
        // Notifications keep working while the window is minimized (no emits, same detection).
        if notifier.deadline().map_or(false, |dl| dl <= now) {
            match notifier.flush(&office.current_waits(), now, toast::app_has_focus(&app)) {
                Flush::Toast(t) => toasts.show(t),
                Flush::Suppressed(k) => log(&format!("notify suppressed focused n={k}")),
                Flush::NotDue | Flush::Empty => {}
            }
        }
        // S13: tell the control which questions the core shows as pending (frees stale holds).
        if let Some(c) = tauri::Manager::try_state::<crate::control::ControlHost>(&app) {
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
