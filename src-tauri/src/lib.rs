mod commands;
mod control;
mod focus;
mod logging;
mod options;
mod resources;
mod toast;
mod usage;
mod watcher;
mod worker;

use commands::AppState;
use office_core::Config;
use std::path::PathBuf;
use std::sync::mpsc::channel;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

static MINIMIZED: AtomicBool = AtomicBool::new(false);
static RECHECK_PENDING: AtomicBool = AtomicBool::new(false);
static RECHECK_GEN: AtomicUsize = AtomicUsize::new(0);
static WATCH_RUNNING: AtomicBool = AtomicBool::new(false);

pub(crate) enum Via {
    Event,
    Recheck,
    Watch,
    Sync,
    Toast,
}

impl Via {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Event => "event",
            Self::Recheck => "recheck",
            Self::Watch => "watch",
            Self::Sync => "sync",
            Self::Toast => "toast",
        }
    }
}

/// Real minimized state, read without the main thread. None when the window is gone.
fn real_minimized(window: &tauri::Window) -> Option<bool> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindow};

        let hwnd = window.hwnd().ok()?.0 as _;
        unsafe { (IsWindow(hwnd) != 0).then(|| IsIconic(hwnd) != 0) }
    }
    #[cfg(not(windows))]
    {
        window.is_minimized().ok()
    }
}

/// Recheck once the relevant window events have settled.
fn schedule_minimized_recheck(window: &tauri::Window) {
    RECHECK_GEN.fetch_add(1, Ordering::SeqCst);
    if RECHECK_PENDING.swap(true, Ordering::SeqCst) {
        return;
    }

    let window = window.clone();
    std::thread::spawn(move || {
        let mut generation = RECHECK_GEN.load(Ordering::SeqCst);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(150));
            let current = RECHECK_GEN.load(Ordering::SeqCst);
            if current != generation {
                generation = current;
                continue;
            }

            // Check and apply on the same thread as the window events.
            let w = window.clone();
            let _ = window.run_on_main_thread(move || {
                if RECHECK_GEN.load(Ordering::SeqCst) == generation {
                    if let Some(min) = real_minimized(&w) {
                        apply_minimized(&w, min, Via::Recheck);
                    }
                }
            });

            // Catch any event that joined this worker just before it released the slot.
            RECHECK_PENDING.store(false, Ordering::SeqCst);
            let current = RECHECK_GEN.load(Ordering::SeqCst);
            if current == generation || RECHECK_PENDING.swap(true, Ordering::SeqCst) {
                break;
            }
            generation = current;
        }
    });
}

/// Backup while the window is believed minimized: once a second, ask Windows whether it
/// still is. Only ever reports a restore; stops as soon as the window is restored or gone.
fn start_restore_watch(window: &tauri::Window) {
    if WATCH_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    logging::log("restore watch started");
    let w = window.clone();
    let spawned = std::thread::Builder::new().name("restore-watch".into()).spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_millis(1000));
            if !MINIMIZED.load(Ordering::SeqCst) {
                break;
            }
            match real_minimized(&w) {
                None => break,
                Some(false) => {
                    apply_minimized(&w, false, Via::Watch);
                    break;
                }
                Some(true) => {}
            }
        }
        WATCH_RUNNING.store(false, Ordering::SeqCst);
        logging::log("restore watch stopped");
    });
    if spawned.is_err() {
        WATCH_RUNNING.store(false, Ordering::SeqCst);
    }
}

/// Single path for minimize/restore: on a change, tells the UI and the worker.
pub(crate) fn apply_minimized(window: &tauri::Window, min: bool, via: Via) {
    if MINIMIZED.swap(min, Ordering::SeqCst) != min {
        logging::log(&format!("minimized {min} via={}", via.as_str()));
        let _ = window.emit("office://minimized", min);
        if let Some(state) = window.try_state::<AppState>() {
            let _ = state.tx.send(worker::WorkerMsg::Visible(!min));
        }
        if let Some(res) = window.try_state::<resources::ResourcesHost>() {
            res.set_active(!min);
        }
        if min {
            usage::mark(window.app_handle(), office_core::usage::UsageEvent::Minimize);
            start_restore_watch(window);
        }
    }
}

/// `%APPDATA%\agent-office\config.json` (the only file the app may write is
/// inside this folder, and v1 never writes it).
fn config_path() -> PathBuf {
    let base = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_default();
    base.join("agent-office").join("config.json")
}

/// S13: the app as the hook of the control, or as its cleanup, without a window. `main` calls
/// this before Tauri starts; `Some(code)` is the exit code. The hook always exits 0.
pub fn cli_mode() -> Option<i32> {
    use office_core::control::{CLEANUP_FLAG, HOOK_FLAG};
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == HOOK_FLAG) {
        return Some(office_core::control::run_hook(&args, std::io::stdin(), &mut std::io::stdout()));
    }
    if args.iter().any(|a| a == CLEANUP_FLAG) {
        let (cfg, _) = Config::load(&config_path());
        return Some(control::cleanup_cli(&cfg.claude_dir));
    }
    None
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![commands::get_snapshot, commands::set_visible, commands::get_ambient_fps, commands::focus_claude, commands::sync_window_state, commands::dismiss_session, commands::dismiss_task, commands::get_story, commands::get_agent_card, usage::usage_mark,
            options::get_options_status,
            // codex: consumption summary for the initial view.
            commands::get_quota,
            // codex: bounded detail for the selected session.
            // S13: opt-in control (open channel, hold and answer questions).
            control::get_control_status, control::control_preview, control::control_enable,
            control::control_undo_preview, control::control_undo, control::control_answer,
            // S14: decide permissions from the app.
            control::control_decide, control::control_release_perm,
            control::control_release, control::control_check, control::control_retry])
        .on_window_event(|window, event| {
            usage::on_window_event(window, event);
            // WebView2 never reports minimize as page-hidden, so detect it here and tell the
            // UI and worker to pause. Recheck after the window events settle.
            if matches!(event, WindowEvent::Focused(_) | WindowEvent::Resized(_) | WindowEvent::Moved(_)) {
                schedule_minimized_recheck(window);
                if let Some(min) = real_minimized(window) {
                    apply_minimized(window, min, Via::Event);
                }
            }
        })
        .setup(|app| {
            let (cfg, warning) = Config::load(&config_path());
            if let Some(w) = warning {
                logging::log(&format!("config: {w}"));
            }
            app.manage(usage::UsageHost::open(&cfg));
            app.manage(resources::ResourcesHost::new());
            if resources::start(app.handle().clone()).is_err() {
                logging::log("resources unavailable");
            }
            app.manage(options::OptionsState::new(&cfg));
            // S13: off unless `settings.json` has the control's hooks; then it opens the channel.
            app.manage(control::ControlHost::start(app.handle(), &cfg));
            // codex: this state is independent of the office snapshot.
            let threshold = u32::from(cfg.quota_alert_threshold_pct());
            if cfg.quota_alert_threshold_invalid() {
                logging::log("config: invalid quotaAlertThreshold; using 80");
            }
            // codex: the quota worker and detail lookup share the configured transcript root.
            let projects = cfg.claude_dir.join("projects");
            app.manage(commands::QuotaHost::new(threshold));
            // N2: agent definitions are read on demand from `<claude_dir>/plugins`, off the worker.
            app.manage(commands::AgentCards { claude_dir: cfg.claude_dir.clone(), cache: Default::default() });
            let (tx, rx) = channel();
            if worker::start_quota(app.handle().clone(), projects, threshold, tx.clone()).is_err() {
                use office_core::quota::{QuotaSnapshot, QuotaStatus};
                app.state::<commands::QuotaHost>()
                    .update(QuotaSnapshot::empty(QuotaStatus::Unavailable), Default::default(), None);
                logging::log("quota worker unavailable");
            }

            let watcher = match watcher::OfficeWatcher::start(&cfg.claude_dir, tx.clone()) {
                Ok(w) => Some(w),
                Err(e) => {
                    logging::log(&format!("watcher failed: {e}; polling only"));
                    None
                }
            };
            // graphics: opt-in test clock only reads the existing local config.
            app.manage(AppState { tx, ambient_fps: cfg.ambient_fps });
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("office-worker".into())
                .spawn(move || worker::run(handle, cfg, rx, watcher))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Agent Office")
        .run(|handle, event| {
            // S13: free every held hook and delete the port file before leaving.
            if let RunEvent::Exit = event {
                control::shutdown_on_exit(handle);
            }
        });
}
