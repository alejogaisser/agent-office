use office_core::resources::*;

fn p(pid: u32, parent: Option<u32>, start_s: u64, name: &str) -> ProcInfo {
    ProcInfo { pid, parent, start_s, name: name.into() }
}

fn st(pid: u32, start_s: u64, cpu_ms: u64, private_bytes: u64) -> ProcStat {
    ProcStat { pid, start_s, cpu_ms, private_bytes }
}

#[test]
fn names() {
    for n in ["claude.exe", "Claude.exe", "CODEX", "Codex.exe"] {
        assert!(tool_group(n).is_some(), "{n}");
    }
    assert_eq!(tool_group("Claude.exe"), Some(Group::Claude));
    assert_eq!(tool_group("CODEX"), Some(Group::Codex));
    for n in ["claude-code.exe", "codexx.exe", "node.exe", "claude.exe.bak", ""] {
        assert!(tool_group(n).is_none(), "{n}");
    }
}

#[test]
fn own_tree() {
    let procs = vec![
        p(10, Some(1), 100, "agent-office.exe"),
        p(11, Some(10), 101, "msedgewebview2.exe"),
        p(12, Some(10), 101, "msedgewebview2.exe"),
        p(13, Some(11), 102, "msedgewebview2.exe"),
        // reused parent pid: started before the host
        p(14, Some(10), 50, "msedgewebview2.exe"),
        p(15, Some(10), 103, "claude.exe"),
        p(20, Some(1), 90, "claude.exe"),
        p(30, Some(1), 90, "explorer.exe"),
    ];
    let g = classify(&procs, 10);
    assert_eq!(
        g,
        vec![
            (10, Group::App),
            (11, Group::App),
            (12, Group::App),
            (13, Group::App),
            (15, Group::App),
            (20, Group::Claude),
        ]
    );
    assert!(classify(&procs, 999).iter().all(|(_, g)| *g != Group::App));
}

#[test]
fn tool_children_not_counted() {
    let procs = vec![p(1, None, 10, "claude.exe"), p(2, Some(1), 11, "node.exe"), p(3, Some(1), 11, "codex.exe")];
    let g = classify(&procs, 999);
    assert_eq!(g, vec![(1, Group::Claude), (3, Group::Codex)]);
}

#[test]
fn cpu_percent_exact() {
    let g = [(1, Group::App)];
    let mut s = Sampler::new();
    assert!(s.observe(10_000, &g, &[st(1, 1, 1000, 5)], 8).is_none());
    let u = s.observe(12_000, &g, &[st(1, 1, 1400, 2_097_152)], 8).unwrap();
    assert_eq!(u.app.cpu_percent, 2.5);
    assert_eq!(u.app.private_bytes, 2_097_152);
    assert_eq!(u.app.processes, 1);
    assert_eq!(u.claude, GroupUsage::default());
}

#[test]
fn new_and_old_process() {
    let mut s = Sampler::new();
    s.observe(10_000, &[(1, Group::App)], &[st(1, 1, 0, 0)], 1);
    // pid 2 born during the window (start 11 s): full CPU. pid 3 old and unseen: 0.
    let g = [(1, Group::App), (2, Group::App), (3, Group::App)];
    let u = s
        .observe(12_000, &g, &[st(1, 1, 0, 0), st(2, 11, 200, 0), st(3, 1, 9000, 0)], 1)
        .unwrap();
    assert_eq!(u.app.cpu_percent, 10.0);
    assert_eq!(u.app.processes, 3);
}

#[test]
fn wall_zero_none() {
    let g = [(1, Group::App)];
    let mut s = Sampler::new();
    s.observe(5000, &g, &[st(1, 1, 0, 0)], 4);
    assert!(s.observe(5000, &g, &[st(1, 1, 10, 0)], 4).is_none());
    assert!(s.observe(6000, &g, &[st(1, 1, 10, 0)], 0).is_none());
}

#[test]
fn clamp_100() {
    let g = [(1, Group::Codex)];
    let mut s = Sampler::new();
    s.observe(0, &g, &[st(1, 0, 0, 0)], 1);
    let u = s.observe(1000, &g, &[st(1, 0, 5000, 0)], 1).unwrap();
    assert_eq!(u.codex.cpu_percent, 100.0);
}

#[test]
fn json_has_only_numbers() {
    let u = ResourceUsage { app: GroupUsage { cpu_percent: 1.5, private_bytes: 10, processes: 2 }, ..Default::default() };
    let v = serde_json::to_value(&u).unwrap();
    let top = v.as_object().unwrap();
    let mut keys: Vec<_> = top.keys().cloned().collect();
    keys.sort();
    assert_eq!(keys, ["app", "claude", "codex"]);
    for (_, g) in top {
        let o = g.as_object().unwrap();
        let mut k: Vec<_> = o.keys().cloned().collect();
        k.sort();
        assert_eq!(k, ["cpuPercent", "privateBytes", "processes"]);
        assert!(o.values().all(|x| x.is_number()));
    }
}
