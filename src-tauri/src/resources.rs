//! CPU and private RAM sampling for Agent Office, Claude and Codex (N5). Reads only image
//! name, pid, parent, start time, CPU time and private bytes; never command line, path,
//! environment, cwd or user. Samples every 2 s and sleeps on a Condvar while hidden.
use crate::logging;
use office_core::resources::{classify, ProcInfo, ProcStat, ResourceUsage, Sampler};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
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
                }
            }

            let started = Instant::now();
            let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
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
            let groups = classify(&procs, own);
            let pids: Vec<Pid> = groups.iter().map(|(p, _)| Pid::from_u32(*p)).collect();
            sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&pids),
                true,
                ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            let stats: Vec<ProcStat> = pids
                .iter()
                .filter_map(|pid| {
                    sys.process(*pid).map(|p| ProcStat {
                        pid: pid.as_u32(),
                        start_s: p.start_time(),
                        cpu_ms: p.accumulated_cpu_time(),
                        private_bytes: p.virtual_memory(),
                    })
                })
                .collect();
            if let Some(u) = sampler.observe(at_ms, &groups, &stats, cores) {
                let sample_us = started.elapsed().as_micros();
                let _ = app.emit("office://resources", &u);
                log_usage(&u, sample_us);
            }

            let host = app.state::<ResourcesHost>();
            let Ok(active) = host.active.lock() else { return };
            let _ = host.cv.wait_timeout(active, Duration::from_millis(2000));
        }
    })?;
    Ok(())
}

fn log_usage(u: &ResourceUsage, sample_us: u128) {
    let g = |x: &office_core::resources::GroupUsage| (mb(x.private_bytes), x.cpu_percent, x.processes);
    let (am, ac, an) = g(&u.app);
    let (cm, cc, cn) = g(&u.claude);
    let (xm, xc, xn) = g(&u.codex);
    logging::log(&format!(
        "resources app_mb={am:.1} app_cpu={ac:.2} app_n={an} claude_mb={cm:.1} claude_cpu={cc:.2} claude_n={cn} codex_mb={xm:.1} codex_cpu={xc:.2} codex_n={xn} sample_us={sample_us}"
    ));
}

