//! Session timeline («Qué pasó», S4). Synthetic data only.
use office_core::line::{parse_line, LineEvent};
use office_core::timeline::{relative_to, strip_plugin, TIMELINE_CAP};
use office_core::{Config, Office, ProcessProbe, TimelineKind, TimelineView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

struct Dead;
impl ProcessProbe for Dead {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

/// Epoch ms to `2026-11-17T10:00:00.000Z`.
fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    )
}

const CWD: &str = "C:\\sim\\TL";

fn prompt(ts: i64, text: &str) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":text}}).to_string()
}

fn tool_use(ts: i64, id: &str, name: &str, input: Value) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":{"id":format!("m_{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
    .to_string()
}

fn result(ts: i64, id: &str, content: Value) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":id,"content":content}]}})
    .to_string()
}

fn api_error(ts: i64) -> String {
    json!({"type":"system","subtype":"api_error","timestamp":iso(ts)}).to_string()
}

fn compact(ts: i64) -> String {
    json!({"type":"system","subtype":"compact_boundary","timestamp":iso(ts)}).to_string()
}

fn rejected(ts: i64, resets_at_s: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"error":"rate_limit","isApiErrorMessage":true,
        "quotaLimits":{"status":"rejected","rateLimitType":"five_hour","resetsAt":resets_at_s},
        "message":{"id":"m_rej","stop_reason":"stop_sequence","content":[{"type":"text","text":"limit"}]}})
    .to_string()
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--sim/s1.jsonl");
        Env { _tmp: tmp, root, main }
    }

    fn sub(&self, agent: &str) -> PathBuf {
        self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.jsonl"))
    }

    fn meta(&self, agent: &str, agent_type: &str, tool_use_id: &str) {
        let p = self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.meta.json"));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(
            p,
            json!({"agentType":agent_type,"description":"d","toolUseId":tool_use_id}).to_string(),
        )
        .unwrap();
    }

    fn office_with(&self, f: impl FnOnce(&mut Config)) -> Office {
        let mut cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        f(&mut cfg);
        let mut o = Office::new(cfg, Box::new(Dead));
        o.initial_scan(now_ms());
        o
    }

    fn office(&self) -> Office {
        self.office_with(|_| {})
    }
}

fn tl(o: &Office, new_since: Option<i64>) -> TimelineView {
    o.timeline("s1", new_since).expect("session s1")
}

fn kinds(v: &TimelineView) -> Vec<TimelineKind> {
    v.entries.iter().map(|e| e.kind).collect()
}

/// Main spawns the architect (foreground); the architect edits, runs a command and
/// reports; then Main gets an API error, a limit rejection and a compaction.
fn seven(env: &Env, t0: i64) {
    append(
        &env.main,
        &[
            prompt(t0, "hola"),
            tool_use(
                t0 + 1000,
                "tu_a",
                "Agent",
                json!({"subagent_type":"gaisser-agents:software-architect","description":"Plan the change"}),
            ),
        ],
    );
    env.meta("a1", "software-architect", "tu_a");
    append(
        &env.sub("a1"),
        &[
            tool_use(t0 + 2000, "tu_e", "Edit", json!({"file_path":"C:\\sim\\TL\\src\\app.ts"})),
            tool_use(t0 + 3000, "tu_b", "Bash", json!({"command":"echo hi\nnpm test"})),
        ],
    );
    append(
        &env.main,
        &[
            result(t0 + 4000, "tu_a", json!([{"type":"text","text":"\n  Plan ready\nsecond line"}])),
            api_error(t0 + 5000),
            rejected(t0 + 6000, (t0 + 7_200_000) / 1000),
            compact(t0 + 7000),
        ],
    );
}

#[test]
fn timeline_seven_kinds() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    seven(&env, t0);
    let o = env.office();
    let v = tl(&o, None);
    use TimelineKind::*;
    assert_eq!(kinds(&v), vec![Compact, Limit, Error, Report, Command, File, Spawn]);
    let agents: Vec<&str> = v.entries.iter().map(|e| e.agent.as_str()).collect();
    assert_eq!(agents, ["Main", "Main", "Main", "Architect", "Architect", "Architect", "Main"]);
    let sums: Vec<&str> = v.entries.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(sums[0], "Compactó el contexto");
    assert_eq!(sums[1], "Choque con el límite de 5 h");
    assert_eq!(sums[2], "Error de API");
    assert_eq!(sums[3], "Plan ready");
    assert_eq!(sums[4], "echo hi npm test");
    assert_eq!(sums[5], "src\\app.ts");
    assert_eq!(sums[6], "software-architect · Plan the change");
    assert_eq!(v.entries[1].resets_at, Some((t0 + 7_200_000) / 1000 * 1000));
    assert!(v.entries.iter().all(|e| e.is_new), "no reference: everything is new");
    assert_eq!(v.partial_since, None);
    assert_eq!(v.new_since, None);
}

#[test]
fn timeline_report_once_per_spawn() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    // foreground: the architect hands back and Main gets the result -> one report
    append(
        &env.main,
        &[
            prompt(t0, "go"),
            tool_use(t0 + 1000, "fg", "Agent", json!({"subagent_type":"software-architect","description":"fg"})),
            tool_use(t0 + 1500, "bg", "Agent", json!({"subagent_type":"software-engineer","description":"bg","run_in_background":true})),
            result(t0 + 1600, "bg", json!("Async agent launched successfully")),
        ],
    );
    env.meta("a1", "software-architect", "fg");
    env.meta("a2", "software-engineer", "bg");
    append(
        &env.sub("a1"),
        &[tool_use(t0 + 2000, "h1", "SubagentHandback", json!({"message":"FG report\nmore"}))],
    );
    append(
        &env.sub("a2"),
        &[tool_use(t0 + 3000, "h2", "SubagentHandback", json!({"message":"BG report"}))],
    );
    append(&env.main, &[result(t0 + 4000, "fg", json!("FG report\nmore"))]);
    let o = env.office();
    let v = tl(&o, None);
    let reports: Vec<&str> = v
        .entries
        .iter()
        .filter(|e| e.kind == TimelineKind::Report)
        .map(|e| e.summary.as_str())
        .collect();
    assert_eq!(reports.len(), 2, "{reports:?}");
    assert!(reports.contains(&"FG report"));
    assert!(reports.contains(&"BG report"));
    let launched = v.entries.iter().filter(|e| e.kind == TimelineKind::Spawn).count();
    assert_eq!(launched, 2);
}

#[test]
fn timeline_new_since() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    seven(&env, t0);
    let o = env.office();
    // reference right after the Edit: the 5 newest are new
    let v = tl(&o, Some(t0 + 2000));
    let flags: Vec<bool> = v.entries.iter().map(|e| e.is_new).collect();
    assert_eq!(flags, [true, true, true, true, true, false, false]);
    assert_eq!(v.new_since, Some(t0 + 2000));
    // exactly equal is not new
    let v = tl(&o, Some(t0 + 7000));
    assert!(v.entries.iter().all(|e| !e.is_new));
}

#[test]
fn timeline_partial_when_truncated() {
    let env = Env::new();
    let t0 = now_ms() - 600_000;
    let mut lines = Vec::new();
    for i in 0..80 {
        lines.push(prompt(t0 + i * 1000, &"x".repeat(100)));
    }
    lines.push(tool_use(t0 + 90_000, "c1", "Bash", json!({"command":"echo despues"})));
    append(&env.main, &lines);
    let size = std::fs::metadata(&env.main).unwrap().len();
    assert!(size > 4096);
    let o = env.office_with(|c| c.max_initial_read_bytes = 4096);
    let v = tl(&o, None);
    assert_eq!(v.entries.len(), 1);
    let ps = v.partial_since.expect("partial");
    assert!(ps > t0 && ps <= t0 + 80_000, "partial_since {ps}");
    // the whole file fits: nothing is partial
    let o = env.office();
    assert_eq!(tl(&o, None).partial_since, None);
}

#[test]
fn timeline_ignores_unknown_and_broken() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[
            prompt(t0, "go"),
            "{\"type\":\"mystery\",\"x\":1}".to_string(),
            "{this is not json".to_string(),
            json!({"type":"assistant","timestamp":iso(t0 + 500),"quotaLimits":"weird","message":{"id":"w","content":[]}}).to_string(),
            tool_use(t0 + 1000, "c1", "Bash", json!({"command":"echo despues-1"})),
            tool_use(t0 + 2000, "e1", "Edit", json!({"file_path":"C:\\sim\\TL\\src\\big.ts"})),
        ],
    );
    let o = env.office();
    let v = tl(&o, None);
    assert_eq!(kinds(&v), vec![TimelineKind::File, TimelineKind::Command]);
    assert_eq!(v.entries[0].summary, "src\\big.ts");
}

#[test]
fn timeline_bounded() {
    let env = Env::new();
    let t0 = now_ms() - 600_000;
    let mut lines = Vec::new();
    for i in 0..1000 {
        let cmd = format!("cmd-{i} {}", "y".repeat(500));
        lines.push(tool_use(t0 + i * 10, &format!("c{i}"), "Bash", json!({"command":cmd})));
    }
    append(&env.main, &lines);
    let o = env.office();
    let v = tl(&o, None);
    assert_eq!(v.entries.len(), TIMELINE_CAP);
    assert!(v.entries.iter().all(|e| e.summary.chars().count() <= 200));
    assert!(v.entries[0].summary.starts_with("cmd-999 "));
    let oldest = v.entries.last().unwrap().ts;
    assert_eq!(v.partial_since, Some(oldest));
}

#[test]
fn timeline_rev_bumps_on_compact() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(&env.main, &[prompt(t0, "go")]);
    let mut o = env.office();
    let before = o.snapshot().sessions[0].timeline_rev;
    append(&env.main, &[compact(t0 + 1000)]);
    let d = o.on_paths_changed(&[env.main.clone()], now_ms()).expect("delta");
    let h = d.sessions_upserted.iter().find(|s| s.id == "s1").expect("header");
    assert_eq!(h.timeline_rev, before + 1);
    assert!(h.agents.is_empty());
    assert_eq!(kinds(&tl(&o, None)), vec![TimelineKind::Compact]);
}

#[test]
fn timeline_relative_paths() {
    assert_eq!(relative_to("C:\\sim\\TL", "C:\\sim\\TL\\src\\app.ts"), "src\\app.ts");
    assert_eq!(relative_to("C:\\sim\\TL\\", "c:/SIM/tl/src/app.ts"), "src\\app.ts");
    assert_eq!(relative_to("C:\\sim\\TL", "C:\\sim\\TL2\\x.ts"), "C:\\sim\\TL2\\x.ts");
    assert_eq!(relative_to("C:\\sim\\TL", "D:\\other\\x.ts"), "D:\\other\\x.ts");
    assert_eq!(relative_to("", "C:\\a\\b"), "C:\\a\\b");
    assert_eq!(relative_to("C:\\sim\\TL", "C:\\sim\\TL"), "C:\\sim\\TL");
    assert_eq!(strip_plugin("gaisser-agents:software-architect"), "software-architect");
    assert_eq!(strip_plugin("plain"), "plain");
}

#[test]
fn timeline_rebuilds_identically() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    seven(&env, t0);
    let a = tl(&env.office(), Some(t0 + 3000));
    let b = tl(&env.office(), Some(t0 + 3000));
    assert_eq!(a, b);
    assert_eq!(a.entries.len(), 7);
}

#[test]
fn timeline_unknown_session_none() {
    let env = Env::new();
    append(&env.main, &[prompt(now_ms() - 1000, "go")]);
    let o = env.office();
    assert!(o.timeline("nope", None).is_none());
    assert!(o.timeline("s1", None).is_some());
}

#[test]
fn parse_new_events() {
    // resetsAt as a string must not break the line
    let l = json!({"type":"assistant","timestamp":iso(1_800_000_000_000),
        "quotaLimits":{"status":"rejected","rateLimitType":"five_hour","resetsAt":"soon"},
        "message":{"id":"m","content":[{"type":"text","text":"x"}]}})
    .to_string();
    let evs = parse_line(l.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::QuotaRejected { limit_type, resets_at: None, .. } if limit_type == "five_hour")));
    assert!(evs.iter().any(|e| matches!(e, LineEvent::AssistantMsg { .. })));
    // a status that is not "rejected" is not a limit hit
    let l = json!({"type":"assistant","quotaLimits":{"status":"allowed"},"message":{"id":"m"}}).to_string();
    assert!(!parse_line(l.as_bytes()).unwrap().iter().any(|e| matches!(e, LineEvent::QuotaRejected { .. })));
    // resetsAt as epoch seconds becomes ms
    let l = json!({"type":"assistant","quotaLimits":{"status":"rejected","rateLimitType":"seven_day","resetsAt":1_800_000_000},"message":{"id":"m"}}).to_string();
    let evs = parse_line(l.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::QuotaRejected { resets_at: Some(1_800_000_000_000), .. })));

    // tool_result content as string and as array
    for content in [json!("\n\nFirst line\nsecond"), json!([{"type":"text","text":"First line\nsecond"}])] {
        let l = result(1_800_000_000_000, "t1", content);
        let evs = parse_line(l.as_bytes()).unwrap();
        assert!(evs.iter().any(|e| matches!(e, LineEvent::ToolResult { tool_use_id, .. } if tool_use_id == "t1")));
        assert!(evs.iter().any(|e| matches!(e, LineEvent::ResultText { first_line, .. } if first_line == "First line")));
    }
    // unexpected content shapes keep the ToolResult and drop only the text
    for content in [json!({"a":1}), json!(5), json!(null), json!([1, {"type":"image"}])] {
        let l = result(1_800_000_000_000, "t2", content);
        let evs = parse_line(l.as_bytes()).unwrap();
        assert!(evs.iter().any(|e| matches!(e, LineEvent::ToolResult { .. })));
        assert!(!evs.iter().any(|e| matches!(e, LineEvent::ResultText { .. })));
    }
    // report text is cut to 120 chars
    let l = result(1_800_000_000_000, "t3", json!("z".repeat(300)));
    let evs = parse_line(l.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::ResultText { first_line, .. } if first_line.chars().count() == 120)));

    // SubagentHandback message, and a message that is not a string
    let l = tool_use(1_800_000_000_000, "h", "SubagentHandback", json!({"message":"Done\nrest"}));
    let evs = parse_line(l.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::Handback { first_line, .. } if first_line == "Done")));
    let l = tool_use(1_800_000_000_000, "h", "SubagentHandback", json!({"message":{"x":1}}));
    let evs = parse_line(l.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::ToolUse { .. })));
    assert!(!evs.iter().any(|e| matches!(e, LineEvent::Handback { .. })));

    // compaction
    let evs = parse_line(compact(1_800_000_000_000).as_bytes()).unwrap();
    assert_eq!(evs, vec![LineEvent::Compact { ts: 1_800_000_000_000 }]);
}
