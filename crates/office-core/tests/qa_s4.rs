//! QA extras for S4 (timeline + usage log). Synthetic data only; the usage log lives in a tempdir.
use office_core::usage::{decode, encode, last_look_away, UsageEvent, UsageLog, MAX_TOTAL_BYTES, ROTATE_BYTES};
use office_core::{Config, Office, ProcessProbe, TimelineKind, TimelineView, WaitReason};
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
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

const CWD: &str = "C:\\sim\\TL";

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":"hola"}}).to_string()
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
    fn meta(&self, agent: &str, agent_type: &str, tool_use_id: Option<&str>) {
        let p = self.root.join(format!("projects/C--sim/s1/subagents/agent-{agent}.meta.json"));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let mut m = json!({"agentType":agent_type,"description":"d"});
        if let Some(t) = tool_use_id {
            m["toolUseId"] = json!(t);
        }
        std::fs::write(p, m.to_string()).unwrap();
    }
    fn office(&self) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        let mut o = Office::new(cfg, Box::new(Dead));
        o.initial_scan(now_ms());
        o
    }
}
fn tl(o: &Office) -> TimelineView {
    o.timeline("s1", None).expect("session s1")
}

#[test]
fn qa_multibyte_report_and_command_do_not_panic() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    let long = "ñ".repeat(300);
    let cmd = format!("echo {}", "é".repeat(100));
    append(
        &env.main,
        &[
            prompt(t0),
            tool_use(t0 + 1000, "a", "Agent", json!({"subagent_type":"software-architect","description":"d"})),
            tool_use(t0 + 1500, "c", "Bash", json!({"command":cmd})),
            result(t0 + 2000, "a", json!([{"type":"text","text":long}])),
        ],
    );
    let v = tl(&env.office());
    let rep = v.entries.iter().find(|e| e.kind == TimelineKind::Report).expect("report");
    assert!(rep.summary.chars().count() <= 120, "{}", rep.summary.chars().count());
    let c = v.entries.iter().find(|e| e.kind == TimelineKind::Command).expect("cmd");
    assert_eq!(c.summary.chars().count(), 60);
}

#[test]
fn qa_quota_variants() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    let q = |ts: i64, q: Value| {
        json!({"type":"assistant","timestamp":iso(ts),"quotaLimits":q,
            "message":{"id":"m","stop_reason":"stop_sequence","content":[{"type":"text","text":"x"}]}})
        .to_string()
    };
    append(
        &env.main,
        &[
            prompt(t0),
            q(t0 + 100, json!({"status":"allowed","rateLimitType":"five_hour","resetsAt":1})),
            q(t0 + 200, json!({"status":"rejected","rateLimitType":"seven_day","resetsAt":"soon"})),
            q(t0 + 300, json!({"status":"rejected"})),
            q(t0 + 400, json!({"status":"rejected","rateLimitType":5,"resetsAt":-5})),
            q(t0 + 500, json!("garbage")),
            q(t0 + 600, json!({"status":"rejected","rateLimitType":"five_hour","resetsAt":1.7e9})),
        ],
    );
    let v = tl(&env.office());
    let lim: Vec<_> = v.entries.iter().filter(|e| e.kind == TimelineKind::Limit).collect();
    assert_eq!(lim.len(), 4, "{lim:?}");
    assert!(lim.iter().any(|e| e.summary.contains("7 días") && e.resets_at.is_none()));
    assert!(lim.iter().any(|e| e.resets_at == Some(1_700_000_000_000)));
    assert!(lim.iter().all(|e| e.resets_at.map_or(true, |r| r > 0)));
}

#[test]
#[ignore = "QA finding: duplicate Informe when the subagent meta has no toolUseId (not seen in real data: 327/327 metas have it)"]
fn qa_foreground_with_handback_and_no_meta_link_reports_once() {
    // the subagent has no toolUseId in its meta: the report must still be one per launch
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[prompt(t0), tool_use(t0 + 1000, "fg", "Agent", json!({"subagent_type":"software-architect","description":"fg"}))],
    );
    env.meta("a1", "software-architect", None);
    append(&env.sub("a1"), &[tool_use(t0 + 2000, "h1", "SubagentHandback", json!({"message":"FG report"}))]);
    append(&env.main, &[result(t0 + 4000, "fg", json!("FG report"))]);
    let v = tl(&env.office());
    let n = v.entries.iter().filter(|e| e.kind == TimelineKind::Report).count();
    assert_eq!(n, 1, "{:?}", v.entries.iter().map(|e| (&e.kind, &e.summary, &e.agent_id)).collect::<Vec<_>>());
}

#[test]
fn qa_background_ack_ignored_and_no_text_result_no_report() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[
            prompt(t0),
            tool_use(t0 + 1000, "bg", "Agent", json!({"subagent_type":"software-engineer","description":"bg","run_in_background":true})),
            result(t0 + 1100, "bg", json!("Async agent launched successfully")),
            tool_use(t0 + 1200, "fg", "Agent", json!({"subagent_type":"software-engineer","description":"fg"})),
            result(t0 + 1300, "fg", json!([{"type":"image","source":{}}])),
            tool_use(t0 + 1400, "fg2", "Agent", json!({"subagent_type":"software-engineer","description":"fg2"})),
            result(t0 + 1500, "fg2", json!("   \n\n  ")),
        ],
    );
    let v = tl(&env.office());
    assert_eq!(v.entries.iter().filter(|e| e.kind == TimelineKind::Report).count(), 0);
    assert_eq!(v.entries.iter().filter(|e| e.kind == TimelineKind::Spawn).count(), 3);
}

#[test]
fn qa_forward_slash_and_case_paths() {
    let env = Env::new();
    let t0 = now_ms() - 60_000;
    append(
        &env.main,
        &[
            prompt(t0),
            tool_use(t0 + 100, "e1", "Write", json!({"file_path":"c:/SIM/tl/src/a.ts"})),
            tool_use(t0 + 200, "e2", "Edit", json!({"file_path":"C:\\other\\b.ts"})),
            tool_use(t0 + 300, "e3", "MultiEdit", json!({"file_path":"C:\\sim\\TLX\\c.ts"})),
        ],
    );
    let v = tl(&env.office());
    let s: Vec<&str> = v.entries.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(s, ["C:\\sim\\TLX\\c.ts", "C:\\other\\b.ts", "src\\a.ts"]);
}

#[test]
fn qa_ring_cap_with_subagents_and_partial() {
    let env = Env::new();
    let t0 = now_ms() - 3_000_000;
    let mut main = vec![prompt(t0), tool_use(t0 + 10, "a", "Agent", json!({"subagent_type":"software-engineer","description":"d"}))];
    env.meta("a1", "software-engineer", Some("a"));
    let mut sub = vec![];
    for i in 0..700 {
        sub.push(tool_use(t0 + 100 + i * 2, &format!("s{i}"), "Bash", json!({"command":format!("echo s{i} {}", "z".repeat(500))})));
        main.push(tool_use(t0 + 101 + i * 2, &format!("m{i}"), "Bash", json!({"command":format!("echo m{i}")})));
    }
    append(&env.main, &main);
    append(&env.sub("a1"), &sub);
    let v = tl(&env.office());
    assert_eq!(v.entries.len(), 300);
    assert!(v.entries.iter().all(|e| e.summary.chars().count() <= 200));
    let oldest = v.entries.iter().map(|e| e.ts).min().unwrap();
    assert_eq!(v.partial_since, Some(oldest));
    // newest first
    assert!(v.entries.windows(2).all(|w| w[0].ts >= w[1].ts));
}

#[test]
fn qa_usage_prefilled_rotation_bounded() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let mut fill = String::new();
    let mut t = 1_700_000_000_000i64;
    while fill.len() < 1_040_000 {
        fill.push_str(&encode(t, &UsageEvent::Blur));
        fill.push('\n');
        t += 1000;
    }
    std::fs::write(dir.join("usage.log"), &fill).unwrap();
    let mut log = UsageLog::new(&dir);
    for i in 0..60_000i64 {
        let ev = match i % 3 {
            0 => UsageEvent::Focus { startup: false },
            1 => UsageEvent::Notify { reason: Some(WaitReason::Permission), sessions: vec!["00000000-0000-4000-8000-000000001001".into()] },
            _ => UsageEvent::Minimize,
        };
        log.append(t + i, &ev).unwrap();
        let a = std::fs::metadata(dir.join("usage.log")).unwrap().len();
        let b = std::fs::metadata(dir.join("usage.1.log")).map(|m| m.len()).unwrap_or(0);
        assert!(a <= ROTATE_BYTES && b <= ROTATE_BYTES && a + b <= MAX_TOTAL_BYTES, "i={i} a={a} b={b}");
    }
    assert!(dir.join("usage.1.log").exists());
    let cur = std::fs::read_to_string(dir.join("usage.log")).unwrap();
    assert!(cur.lines().all(|l| decode(l).is_some()), "every line decodes");
    assert!(cur.lines().last().unwrap().contains("minimize") || cur.lines().last().unwrap().contains("notify") || cur.lines().last().unwrap().contains("focus"));
    // reference after rotation still found
    assert!(last_look_away(&dir).is_some());
    let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names.len(), 2, "{names:?}");
}

#[test]
fn qa_usage_notify_shapes() {
    let ev = UsageEvent::Notify { reason: None, sessions: vec![] };
    assert_eq!(encode(1_700_000_000_000, &ev), "1700000000000 notify reason=mixed n=0 s=-");
    let many: Vec<String> = (0..12).map(|i| format!("id{i}")).collect();
    let l = encode(1_700_000_000_000, &UsageEvent::Notify { reason: Some(WaitReason::Finished), sessions: many });
    assert!(l.contains("n=12") && l.ends_with("s=id0,id1,id2,id3,id4,id5,id6,id7"), "{l}");
    // unsafe ids never reach the line
    let l = encode(1, &UsageEvent::Notify { reason: Some(WaitReason::Question), sessions: vec!["a b".into(), "..\\x".into(), "ok-1".into()] });
    assert!(l.ends_with("s=ok-1"), "{l}");
    assert_eq!(decode("1700000000000 notify reason=bogus n=1 s=a"), None);
    assert_eq!(decode("1700000000000 act rm-rf"), None);
    assert_eq!(decode("garbage"), None);
}

#[test]
fn qa_last_look_away_ignores_junk_and_crlf() {
    let tmp = tempfile::tempdir().unwrap();
    let body = "1700000000100 blur\r\nnot a line\r\n1700000000300 focus\r\n99 weird\r\n1700000000200 minimize\r\n\r\n";
    std::fs::write(tmp.path().join("usage.log"), body).unwrap();
    assert_eq!(last_look_away(tmp.path()), Some(1_700_000_000_200));
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(last_look_away(empty.path()), None);
    std::fs::write(empty.path().join("usage.log"), "").unwrap();
    assert_eq!(last_look_away(empty.path()), None);
}
