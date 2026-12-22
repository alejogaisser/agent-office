//! N4 QA: cases the plan suite does not cover. Every rollout and value is invented.
use office_core::codex::{CodexLimits, IncrementalReader, UpdateStats, UPDATE_BYTES};
use office_core::line::parse_ts;
use office_core::Config;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";
const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
const TAIL: usize = 256 * 1024;

fn now() -> i64 {
    parse_ts("2026-12-20T12:00:00Z")
}

/// An invented timestamp on the day of `now()`.
fn today(hm: &str) -> String {
    format!("2026-12-20T{hm}:00Z")
}

fn window(used: f64, minutes: i64, resets_at: i64) -> Value {
    json!({"used_percent":used,"window_minutes":minutes,"resets_at":resets_at / 1000})
}

fn five(at: &str, used: f64) -> Value {
    window(used, 300, parse_ts(at) + 3 * HOUR)
}

fn week(at: &str, used: f64) -> Value {
    window(used, 10_080, parse_ts(at) + 6 * DAY)
}

fn token_count(at: &str, info: Value, rate_limits: Value) -> String {
    json!({"timestamp":at,"type":"event_msg","payload":
        {"type":"token_count","info":info,"rate_limits":rate_limits}})
    .to_string()
        + "\n"
}

fn sample(at: &str, primary: Value, secondary: Value) -> String {
    let limits = json!({"limit_id":"codex","limit_name":"PRIV-NOMBRE","plan_type":"PRIV-PLAN",
        "credits":{"balance":"PRIV-CREDITO"},"primary":primary,"secondary":secondary});
    token_count(at, Value::Null, limits)
}

/// Both windows, `used` and `used + 1`.
fn pair(at: &str, used: f64) -> String {
    sample(at, five(at, used), week(at, used + 1.0))
}

fn meta(id: &str, at: &str) -> String {
    json!({"timestamp":at,"type":"session_meta","payload":{"id":id}}).to_string() + "\n"
}

/// Write `rollout-…-{id}.jsonl` with its modification time at `modified`.
fn put(root: &Path, id: &str, modified: i64, body: impl AsRef<[u8]>) -> PathBuf {
    let dir = root.join("2026/12/01");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("rollout-2026-12-01T11-00-00-{id}.jsonl"));
    fs::write(&path, body).unwrap();
    let time = filetime::FileTime::from_unix_time(modified / 1000, 0);
    filetime::set_file_mtime(&path, time).unwrap();
    path
}

/// Run batches until nothing is left, as the host does.
fn drain(reader: &mut IncrementalReader, budget: usize) -> Vec<UpdateStats> {
    let cfg = Config::default();
    let mut all = Vec::new();
    while reader.has_pending() {
        all.push(reader.update(now(), budget, &cfg));
        assert!(all.len() < 100_000, "the reader never finishes");
    }
    all
}

fn start(root: &Path) -> (IncrementalReader, Vec<UpdateStats>) {
    let mut reader = IncrementalReader::new(root.to_owned());
    reader.rescan(now(), &Config::default()).unwrap();
    let stats = drain(&mut reader, UPDATE_BYTES);
    (reader, stats)
}

fn used(limits: CodexLimits) -> (Option<u32>, Option<u32>) {
    (
        limits.five_hour.map(|w| w.used_tenths),
        limits.week.map(|w| w.used_tenths),
    )
}

#[test]
fn qa_extreme_and_odd_values() {
    for (used_value, expected) in [(json!(1e300), Some(u32::MAX)), (json!(-0.0), Some(0)), (json!(0), Some(0)),
        (json!(100.04), Some(1000)), (json!(true), None), (json!("NaN"), None), (json!("Infinity"), None)] {
        let dir = tempfile::tempdir().unwrap();
        let at = today("11:00");
        let w = json!({"used_percent":used_value,"window_minutes":300,"resets_at":parse_ts(&at)/1000 + 7200});
        put(dir.path(), A, now(), meta(A, &today("10:00")) + &sample(&at, w, Value::Null));
        let (reader, _) = start(dir.path());
        assert_eq!(used(reader.limits(now())).0, expected, "{used_value}");
    }
    // reset written in milliseconds, or as a float: no data
    for reset in [json!(parse_ts(&today("13:00"))), json!((parse_ts(&today("13:00"))/1000) as f64), json!(-1), json!(i64::MIN)] {
        let dir = tempfile::tempdir().unwrap();
        let w = json!({"used_percent":1,"window_minutes":300,"resets_at":reset});
        put(dir.path(), A, now(), meta(A, &today("10:00")) + &sample(&today("11:00"), w, Value::Null));
        let (reader, _) = start(dir.path());
        assert_eq!(used(reader.limits(now())).0, None, "{reset}");
    }
    // A literal NaN is not JSON: the line is dropped, the previous sample stays.
    let dir = tempfile::tempdir().unwrap();
    let bad = pair(&today("11:30"), 90.0).replace("90.0", "NaN");
    assert!(bad.contains("NaN"));
    put(dir.path(), A, now(), meta(A, &today("10:00")) + &pair(&today("11:00"), 10.0) + &bad);
    let (reader, _) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(100), Some(110)));
}

#[test]
fn qa_other_bucket_after_a_valid_one_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let other = token_count(&today("11:30"), Value::Null,
        json!({"limit_id":"otro","primary":five(&today("11:30"), 99.0),"secondary":week(&today("11:30"), 99.0)}));
    let empty = token_count(&today("11:31"), Value::Null, json!({"limit_id":"codex","primary":null,"secondary":null}));
    put(dir.path(), A, now(), meta(A, &today("10:00")) + &pair(&today("11:00"), 10.0) + &other + &empty);
    let (reader, _) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(100), Some(110)));
}

#[test]
fn qa_truncated_or_removed_file_keeps_limits() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(dir.path(), A, now(), meta(A, &today("10:00")) + &pair(&today("11:00"), 10.0));
    let (mut reader, _) = start(dir.path());
    fs::write(&path, "").unwrap();
    reader.queue_paths([path.clone()]);
    drain(&mut reader, UPDATE_BYTES);
    assert_eq!(used(reader.limits(now())), (Some(100), Some(110)));
    fs::remove_file(&path).unwrap();
    reader.queue_paths([path]);
    drain(&mut reader, UPDATE_BYTES);
    assert_eq!(used(reader.limits(now())), (Some(100), Some(110)));
}

#[cfg(windows)]
#[test]
fn qa_locked_files_never_stall_the_cold_start() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let t = today("10:00");
    let newest = put(dir.path(), A, parse_ts(&t), pair(&t, 50.0));
    put(dir.path(), B, parse_ts(&t) - HOUR / 4, pair(&today("09:45"), 20.0));
    let _lock = fs::OpenOptions::new().read(true).share_mode(0).open(newest).unwrap();
    let (reader, stats) = start(dir.path());
    assert!(stats.len() < 5);
    assert_eq!(used(reader.limits(now())), (Some(200), Some(210)));
}

#[test]
fn qa_cold_huge_files_and_one_giant_line() {
    let dir = tempfile::tempdir().unwrap();
    let t = today("10:00");
    put(dir.path(), A, parse_ts(&t), "x".repeat(8 * TAIL));
    put(dir.path(), B, parse_ts(&t) - 1000, pair(&t, 20.0) + &"x".repeat(100 * 1024 * 1024) + "\n" + &pair(&t, 30.0));
    let (reader, stats) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(300), Some(310)));
    assert!(stats.iter().all(|s| s.limits_bytes <= UPDATE_BYTES));
}

#[test]
fn qa_clock_going_back_does_not_block_fresh_samples() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config::default();
    let path = put(dir.path(), A, now(), meta(A, &today("09:00")) + &pair(&today("11:59"), 10.0));
    let (mut reader, _) = start(dir.path());
    let back = now() - HOUR;
    assert_eq!(used(reader.limits(back)), (None, None));
    let mut body = fs::read_to_string(&path).unwrap();
    body += &pair(&today("11:00"), 60.0);
    fs::write(&path, body).unwrap();
    reader.queue_paths([path]);
    while reader.has_pending() {
        reader.update(back, UPDATE_BYTES, &cfg);
    }
    assert_eq!(used(reader.limits(back)), (Some(600), Some(610)));
}
