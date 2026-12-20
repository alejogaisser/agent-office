//! CPU and private RAM per group (Agent Office tree, Claude, Codex). Pure: the caller
//! supplies process lists and stats; nothing here reads the system or any private data.
use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    App,
    Claude,
    Codex,
}

#[derive(Clone, Debug)]
pub struct ProcInfo {
    pub pid: u32,
    pub parent: Option<u32>,
    pub start_s: u64,
    pub name: String,
}

#[derive(Clone, Debug)]
pub struct ProcStat {
    pub pid: u32,
    pub start_s: u64,
    pub cpu_ms: u64,
    pub private_bytes: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroupUsage {
    pub cpu_percent: f64,
    pub private_bytes: u64,
    pub processes: u32,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceUsage {
    pub app: GroupUsage,
    pub claude: GroupUsage,
    pub codex: GroupUsage,
}

/// Exact image name `claude` or `codex`, case-insensitive, with an optional final `.exe`.
pub fn tool_group(image: &str) -> Option<Group> {
    let lower = image.to_lowercase();
    let base = lower.strip_suffix(".exe").unwrap_or(&lower);
    match base {
        "claude" => Some(Group::Claude),
        "codex" => Some(Group::Codex),
        _ => None,
    }
}

/// Own tree (a child enters when its parent is in the tree and it started no earlier),
/// then the rest by image name. Sorted by pid.
pub fn classify(procs: &[ProcInfo], own_pid: u32) -> Vec<(u32, Group)> {
    let mut tree: HashMap<u32, u64> = HashMap::new();
    if let Some(root) = procs.iter().find(|p| p.pid == own_pid) {
        tree.insert(root.pid, root.start_s);
        loop {
            let mut grew = false;
            for p in procs {
                if tree.contains_key(&p.pid) {
                    continue;
                }
                if let Some(ps) = p.parent.and_then(|pp| tree.get(&pp)) {
                    if p.start_s >= *ps {
                        tree.insert(p.pid, p.start_s);
                        grew = true;
                    }
                }
            }
            if !grew {
                break;
            }
        }
    }
    let mut out: Vec<(u32, Group)> = procs
        .iter()
        .filter_map(|p| {
            if tree.contains_key(&p.pid) {
                Some((p.pid, Group::App))
            } else {
                tool_group(&p.name).map(|g| (p.pid, g))
            }
        })
        .collect();
    out.sort_by_key(|(pid, _)| *pid);
    out
}

#[derive(Default)]
pub struct Sampler {
    prev: Option<(u64, HashMap<(u32, u64), u64>)>,
}

impl Sampler {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        self.prev = None;
    }

    pub fn observe(
        &mut self,
        at_ms: u64,
        groups: &[(u32, Group)],
        stats: &[ProcStat],
        cores: u32,
    ) -> Option<ResourceUsage> {
        let by_pid: HashMap<u32, Group> = groups.iter().copied().collect();
        let mut base: HashMap<(u32, u64), u64> = HashMap::new();
        for s in stats {
            if by_pid.contains_key(&s.pid) {
                base.insert((s.pid, s.start_s), s.cpu_ms);
            }
        }
        let prev = self.prev.take();
        let (prev_at, prev_base) = match prev {
            Some(p) => p,
            None => {
                self.prev = Some((at_ms, base));
                return None;
            }
        };
        if at_ms <= prev_at || cores == 0 {
            self.prev = None;
            return None;
        }
        let wall = (at_ms - prev_at) as f64;
        let mut delta = [0u64; 3];
        let mut usage = ResourceUsage::default();
        for s in stats {
            let Some(g) = by_pid.get(&s.pid) else { continue };
            let idx = match g {
                Group::App => 0,
                Group::Claude => 1,
                Group::Codex => 2,
            };
            let d = match prev_base.get(&(s.pid, s.start_s)) {
                Some(p) => s.cpu_ms.saturating_sub(*p),
                None if s.start_s * 1000 + 1000 > prev_at => s.cpu_ms,
                None => 0,
            };
            delta[idx] += d;
            let u = match g {
                Group::App => &mut usage.app,
                Group::Claude => &mut usage.claude,
                Group::Codex => &mut usage.codex,
            };
            u.private_bytes += s.private_bytes;
            u.processes += 1;
        }
        for (u, d) in [&mut usage.app, &mut usage.claude, &mut usage.codex].into_iter().zip(delta) {
            let pct = d as f64 / (wall * cores as f64) * 100.0;
            u.cpu_percent = ((pct * 100.0).round() / 100.0).clamp(0.0, 100.0);
        }
        self.prev = Some((at_ms, base));
        Some(usage)
    }
}
