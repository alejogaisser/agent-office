//! CPU and private RAM sampling for Agent Office, Claude and Codex (N5). Reads only image
//! name, pid, parent, start time, CPU time and private bytes; never command line, path,
//! environment, cwd or user. Samples every 2 s (full discovery every 10 s) and sleeps on a Condvar while hidden.
use crate::logging;
use office_core::resources::{classify, ProcInfo, ProcStat, ResourceUsage, Sampler};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter, Manager};

pub struct ResourcesHost {
    active: Mutex<bool>,
    cv: Condvar,
}

impl ResourcesHost {
    pub fn new() -> Self {
        Self { active: Mutex::new(true), cv: Condvar::new() }
    }

    pub fn set_active(&self, on: bool) {
        if let Ok(mut a) = self.active.lock() {
            *a = on;
        }
        self.cv.notify_all();
    }
}

/// Ticks (2 s each) between full process-list discoveries.
const DISCOVERY_EVERY: u32 = 5;

fn mb(bytes: u64) -> f64 {
    bytes as f64 / 1_048_576.0
}

pub fn start(app: AppHandle) -> std::io::Result<()> {
    if std::env::var("AGENT_OFFICE_RESOURCES").as_deref() == Ok("off") {
        logging::log("resources off");
        return Ok(());
    }
    let mut sys = match System::new() {
        Ok(s) => s,
        Err(_) => {
            return Err(std::io::Error::new(std::io::ErrorKind::Other, "system unavailable"));
        }
    };
    std::thread::Builder::new().name("office-resources".into()).spawn(move || {
        let own = std::process::id();
        let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
        let mut sampler = Sampler::new();
        let mut groups: Vec<(u32, office_core::resources::Group)> = Vec::new();
        let mut starts: std::collections::HashMap<u32, u64> = std::collections::HashMap::new();
        let mut ticks: u32 = 0;
        let mut force_discovery = true;
        loop {
            // Wait while hidden; a fresh baseline after any pause.
            {
                let host = app.state::<ResourcesHost>();
                let Ok(mut active) = host.active.lock() else { return };
                let mut paused = false;
                while !*active {
                    paused = true;
                    active = match host.cv.wait(active) {
                        Ok(a) => a,
                        Err(_) => return,
                    };
                }
                if paused {
                    sampler.reset();
                    force_discovery = true;
                    ticks = 0;
                }
            }

            let started = Instant::now();
            let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
            // Full process list (names and parents only) is the costly part: do it on the
            // first tick, after a resume and every DISCOVERY_EVERY ticks; in between only
            // the already matched pids are refreshed (dead ones drop out on that refresh).
            let discover = ticks % DISCOVERY_EVERY == 0 || force_discovery;
            let mut discovery_us = 0u128;
            if discover {
                sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
                let procs: Vec<ProcInfo> = sys
                    .processes()
                    .iter()
                    .map(|(pid, p)| ProcInfo {
                        pid: pid.as_u32(),
                        parent: p.parent().map(|x| x.as_u32()),
                        start_s: p.start_time(),
                        name: p.name().to_string_lossy().into_owned(),
                    })
                    .collect();
                groups = classify(&procs, own);
                starts = procs.iter().map(|p| (p.pid, p.start_s)).collect();
                discovery_us = started.elapsed().as_micros();
                force_discovery = false;
            }
            ticks = ticks.wrapping_add(1);
            let stats = read_stats(&groups, &starts, &mut sys);
            let have_prev = match sampler.observe(at_ms, &groups, &stats, cores) {
                Some(u) => {
                    let sample_us = started.elapsed().as_micros();
                    let _ = app.emit("office://resources", &u);
                    log_usage(&u, sample_us, discovery_us);
                    true
                }
                None => false,
            };

            let host = app.state::<ResourcesHost>();
            let Ok(active) = host.active.lock() else { return };
            // Without a baseline (first tick, after a resume) take the next sample soon.
            let wait = if have_prev { 2000 } else { 500 };
            let _ = host.cv.wait_timeout(active, Duration::from_millis(wait));
        }
    })?;
    Ok(())
}

/// CPU time and private bytes of the matched pids. On Windows this opens each pid with the
/// limited-query right (sysinfo would take a whole-system snapshot on every refresh, which
/// costs far more than the handful of reads needed); a pid that exited, or whose start time
/// no longer matches (reused), is left out.
#[cfg(windows)]
fn read_stats(
    groups: &[(u32, office_core::resources::Group)],
    starts: &std::collections::HashMap<u32, u64>,
    _sys: &mut System,
) -> Vec<ProcStat> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let ticks = |f: &FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
    let mut out = Vec::with_capacity(groups.len());
    for (pid, _) in groups {
        let Some(start_s) = starts.get(pid).copied() else { continue };
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid);
            if h.is_null() {
                continue;
            }
            let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let (mut c, mut e, mut k, mut u) = (zero, zero, zero, zero);
            let mut mem: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
            mem.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let times_ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0;
            let mem_ok = K32GetProcessMemoryInfo(h, &mut mem as *mut _ as *mut _, mem.cb) != 0;
            CloseHandle(h);
            // Exit time set: the process ended but a handle elsewhere keeps it listed.
            if !times_ok || !mem_ok || ticks(&e) != 0 {
                continue;
            }
            let created_s = (ticks(&c) / 10_000_000).saturating_sub(11_644_473_600);
            if created_s.abs_diff(start_s) > 1 {
                continue;
            }
            out.push(ProcStat {
                pid: *pid,
                start_s,
                cpu_ms: (ticks(&k) + ticks(&u)) / 10_000,
                private_bytes: mem.PrivateUsage as u64,
            });
        }
    }
    out
}

#[cfg(not(windows))]
fn read_stats(
    groups: &[(u32, office_core::resources::Group)],
    _starts: &std::collections::HashMap<u32, u64>,
    sys: &mut System,
) -> Vec<ProcStat> {
    let pids: Vec<sysinfo::Pid> = groups.iter().map(|(p, _)| sysinfo::Pid::from_u32(*p)).collect();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_cpu().with_memory(),
    );
    pids.iter()
        .filter_map(|pid| {
            sys.process(*pid).map(|p| ProcStat {
                pid: pid.as_u32(),
                start_s: p.start_time(),
                cpu_ms: p.accumulated_cpu_time(),
                private_bytes: p.virtual_memory(),
            })
        })
        .collect()
}

fn log_usage(u: &ResourceUsage, sample_us: u128, discovery_us: u128) {
    let g = |x: &office_core::resources::GroupUsage| (mb(x.private_bytes), x.cpu_percent, x.processes);
    let (am, ac, an) = g(&u.app);
    let (cm, cc, cn) = g(&u.claude);
    let (xm, xc, xn) = g(&u.codex);
    logging::log(&format!(
        "resources app_mb={am:.1} app_cpu={ac:.2} app_n={an} claude_mb={cm:.1} claude_cpu={cc:.2} claude_n={cn} codex_mb={xm:.1} codex_cpu={xc:.2} codex_n={xn} sample_us={sample_us} discovery_us={discovery_us}"
    ));
}

