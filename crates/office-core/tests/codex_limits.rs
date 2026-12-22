//! N4: Codex rate limit samples through the incremental reader. Every rollout and value is invented.
use office_core::codex::{CodexLimits, IncrementalReader, UpdateStats, UPDATE_BYTES};
use office_core::line::parse_ts;
use office_core::Config;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";
const FORK: &str = "44444444-4444-4444-8444-444444444444";
const ROOT_FIXTURE: &str = include_str!("fixtures/codex/root.jsonl");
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

fn numbered(n: usize) -> String {
    format!("55555555-5555-4555-8555-{n:012}")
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

fn opened(stats: &[UpdateStats]) -> usize {
    stats.iter().map(|s| s.limits_opened).sum()
}

#[test]
fn the_latest_sample_of_each_window_wins() {
    let dir = tempfile::tempdir().unwrap();
    let body = meta(A, &today("10:00"))
        + &pair(&today("11:00"), 10.0)
        + &pair(&today("11:30"), 30.0)
        + &pair(&today("11:10"), 20.0)
        + &pair(&today("11:30"), 30.0)
        // Only the week is newer here.
        + &sample(&today("11:40"), Value::Null, week(&today("11:40"), 50.0));
    put(dir.path(), A, now(), body);
    let (reader, _) = start(dir.path());
    let limits = reader.limits(now());
    assert_eq!(used(limits), (Some(300), Some(500)));
    assert_eq!(
        limits.five_hour.unwrap().sampled_at,
        parse_ts(&today("11:30"))
    );

    // A second file, older for one window and newer for the other, in either reading order.
    for (first, second) in [(A, B), (B, A)] {
        let dir = tempfile::tempdir().unwrap();
        let older_week = sample(
            &today("11:00"),
            five(&today("11:00"), 5.0),
            week(&today("11:00"), 6.0),
        ) + &sample(&today("11:55"), five(&today("11:55"), 7.0), Value::Null);
        let newer_week = pair(&today("11:20"), 40.0);
        put(
            dir.path(),
            first,
            now(),
            meta(first, &today("10:00")) + &older_week,
        );
        put(
            dir.path(),
            second,
            now(),
            meta(second, &today("10:00")) + &newer_week,
        );
        let (reader, _) = start(dir.path());
        assert_eq!(used(reader.limits(now())), (Some(70), Some(410)));
    }
}

#[test]
fn an_invalid_sample_keeps_the_last_valid_one() {
    let dir = tempfile::tempdir().unwrap();
    let at = today("11:50");
    let body = meta(A, &today("10:00"))
        + &pair(&today("11:00"), 10.0)
        + &sample(&at, window(-1.0, 300, parse_ts(&at) + HOUR), Value::Null)
        + &token_count(&at, Value::Null, json!("forma inventada"))
        + &token_count(&at, Value::Null, Value::Null);
    let path = put(dir.path(), A, now(), &body);
    let (mut reader, _) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(100), Some(110)));

    // Appended lines reach the samples too.
    fs::write(&path, body + &pair(&today("11:58"), 60.0)).unwrap();
    reader.queue_paths([path]);
    drain(&mut reader, UPDATE_BYTES);
    assert_eq!(used(reader.limits(now())), (Some(600), Some(610)));
}

#[test]
fn a_window_holds_until_its_reset_and_then_has_no_data() {
    let dir = tempfile::tempdir().unwrap();
    let body = meta(A, &today("10:00")) + &pair(&today("11:00"), 10.0);
    put(dir.path(), A, now(), body);
    let (reader, _) = start(dir.path());
    let reset = parse_ts(&today("11:00")) + 3 * HOUR;
    assert_eq!(reader.limits_deadline(now()), Some(reset));
    assert_eq!(used(reader.limits(reset - 1)), (Some(100), Some(110)));
    assert_eq!(used(reader.limits(reset)), (None, Some(110)));
    let week = parse_ts(&today("11:00")) + 6 * DAY;
    assert_eq!(reader.limits_deadline(reset), Some(week));
    assert_eq!(reader.limits(week), CodexLimits::default());
    assert_eq!(reader.limits_deadline(week), None);
}

#[test]
fn inherited_history_of_a_fork_is_not_a_sample() {
    let header = |start: Option<u64>| {
        json!({"timestamp":today("11:00"),"type":"session_meta","payload":
            {"id":FORK,"forked_from_id":A,"subagent_history_start_ordinal":start}})
        .to_string()
            + "\n"
    };
    // Copied lines carry the time of the copy; only the header of the parent disowns them.
    let copied = header(None) + &pair(&today("11:01"), 10.0) + &meta(A, &today("09:00"));
    // Lines older than the fork are its parent's.
    let before = header(None) + &pair(&today("10:00"), 20.0);
    for body in [copied, before] {
        for budget in [64, UPDATE_BYTES] {
            let dir = tempfile::tempdir().unwrap();
            put(dir.path(), FORK, now(), &body);
            let mut reader = IncrementalReader::new(dir.path().to_owned());
            reader.rescan(now(), &Config::default()).unwrap();
            drain(&mut reader, budget);
            assert_eq!(reader.limits(now()), CodexLimits::default());
        }
    }

    // With an explicit start ordinal, only its own lines count.
    let ordinal = |line: String, n: u64| {
        let mut value: Value = serde_json::from_str(line.trim_end()).unwrap();
        value["ordinal"] = n.into();
        value.to_string() + "\n"
    };
    let body = header(Some(10))
        + &ordinal(pair(&today("11:30"), 70.0), 9)
        + &ordinal(pair(&today("11:01"), 30.0), 10);
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), FORK, now(), body);
    let (reader, _) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(300), Some(310)));

    // A fork that carries on after its header does report its own lines.
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        FORK,
        now(),
        header(None) + &pair(&today("11:02"), 40.0),
    );
    let (reader, _) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(400), Some(410)));
}

/// The root fixture with the `rate_limits` of its line 11 replaced, or removed with `None`.
fn fixture_with(rate_limits: Option<&str>) -> String {
    let original = r#""rate_limits":{"inventado":"PRIV-LIMITE-N"}"#;
    assert!(ROOT_FIXTURE.contains(original));
    match rate_limits {
        Some(value) => ROOT_FIXTURE.replace(original, value),
        None => ROOT_FIXTURE.replace(&format!(",{original}"), ""),
    }
}

/// Tokens and agents as JSON, and the count of malformed lines.
fn reduce(body: &str) -> (String, u64, CodexLimits) {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config::default();
    put(dir.path(), A, parse_ts("2026-12-01T11:00:30Z"), body);
    let at = parse_ts("2026-12-01T11:00:59Z");
    let mut reader = IncrementalReader::new(dir.path().to_owned());
    reader.rescan(at, &cfg).unwrap();
    let mut malformed = 0;
    while reader.has_pending() {
        malformed += reader.update(at, UPDATE_BYTES, &cfg).scan.lines.malformed;
    }
    let snapshot = serde_json::to_string(&reader.snapshot(at, &cfg)).unwrap();
    (snapshot, malformed, reader.limits(at))
}

#[test]
fn rate_limits_never_change_usage_or_malformed_lines() {
    let base = reduce(&fixture_with(None));
    assert!(base.0.contains("\"countedTenths\":"));
    let shapes = [
        r#""rate_limits":{"inventado":"PRIV-LIMITE-N"}"#,
        r#""rate_limits":"PRIV-LIMITE-N""#,
        r#""rate_limits":7"#,
        r#""rate_limits":["codex",{"used_percent":1}]"#,
        r#""rate_limits":{"limit_id":"codex","primary":"PRIV-LIMITE-N","secondary":[1]}"#,
        r#""rate_limits":{"limit_id":"codex","limit_id":"codex"}"#,
        r#""rate_limits":{"limit_id":"codex","primary":{"used_percent":1e999}}"#,
        r#""rate_limits":null"#,
    ];
    for shape in shapes {
        let (snapshot, malformed, limits) = reduce(&fixture_with(Some(shape)));
        assert_eq!((&snapshot, malformed), (&base.0, base.1), "{shape}");
        assert_eq!(limits, CodexLimits::default(), "{shape}");
    }

    // `info: null` with valid limits: a sample, and the same tokens.
    let at = "2026-12-01T11:00:10Z";
    let extra = fixture_with(None) + &pair(at, 30.0);
    let (snapshot, malformed, limits) = reduce(&extra);
    assert_eq!((snapshot, malformed), (base.0, base.1));
    assert_eq!(used(limits), (Some(300), Some(310)));
    let json = serde_json::to_string(&limits).unwrap();
    assert!(!json.contains("PRIV-") && !format!("{limits:?}").contains("PRIV-"));
    assert!(json.starts_with(r#"{"fiveHour":{"usedTenths":300,"sampledAt":"#));
    assert_eq!(
        serde_json::to_string(&CodexLimits::default()).unwrap(),
        "{}"
    );
}

#[test]
fn limits_cold_start_shows_the_week_and_not_an_old_five_hour_window() {
    let dir = tempfile::tempdir().unwrap();
    let three_days = "2026-12-17T12:00:00Z";
    let five_hours = today("06:50");
    put(dir.path(), A, parse_ts(three_days), pair(three_days, 10.0));
    put(
        dir.path(),
        B,
        parse_ts(&five_hours),
        pair(&five_hours, 20.0),
    );
    let (reader, stats) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (None, Some(210)));
    // The older file is older than the sample already found.
    assert_eq!(opened(&stats), 1);
}

#[test]
fn limits_cold_start_takes_the_five_hour_window_of_a_recent_enough_rollout() {
    let dir = tempfile::tempdir().unwrap();
    let at = today("10:00");
    // A line cut by the tail is dropped; the sample at the end is found.
    let body = "x".repeat(TAIL) + "\n" + &pair(&at, 20.0) + "{\"sin terminar\":";
    put(dir.path(), A, parse_ts(&at), body);
    let (reader, stats) = start(dir.path());
    assert_eq!(used(reader.limits(now())), (Some(200), Some(210)));
    assert_eq!(opened(&stats), 1);
    assert_eq!(stats.iter().map(|s| s.limits_bytes).sum::<usize>(), TAIL);
    assert!(stats
        .iter()
        .all(|s| s.files_opened == 0 && s.bytes_read == 0));
}

#[test]
fn limits_cold_start_does_not_open_a_rollout_older_than_a_week() {
    let dir = tempfile::tempdir().unwrap();
    let at = "2026-12-12T12:00:00Z";
    put(dir.path(), A, parse_ts(at), pair(at, 10.0));
    let (reader, stats) = start(dir.path());
    assert_eq!(opened(&stats), 0);
    assert!(!reader.has_pending());
}

#[test]
fn limits_cold_start_is_bounded_and_runs_once() {
    let dir = tempfile::tempdir().unwrap();
    let filler = "y".repeat(1000) + "\n";
    let body = filler.repeat(300);
    for n in 0..40 {
        put(
            dir.path(),
            &numbered(n),
            now() - DAY - n as i64 * 1000,
            &body,
        );
    }
    let cfg = Config::default();
    let (mut reader, stats) = start(dir.path());
    assert_eq!(opened(&stats), 32);
    for batch in &stats {
        assert!(batch.limits_bytes <= batch.limits_opened * TAIL);
        assert!(batch.limits_bytes <= UPDATE_BYTES);
    }
    assert_eq!(reader.limits(now()), CodexLimits::default());

    reader.rescan(now(), &cfg).unwrap();
    assert!(!reader.has_pending());
    assert_eq!(
        reader.update(now(), UPDATE_BYTES, &cfg),
        UpdateStats::default()
    );
    reader.request_history_scan();
    reader.rescan(now(), &cfg).unwrap();
    assert!(!reader.has_pending());

    // A budget smaller than the tail still ends.
    let mut small = IncrementalReader::new(dir.path().to_owned());
    small.rescan(now(), &cfg).unwrap();
    assert_eq!(opened(&drain(&mut small, 100)), 32);
}

#[test]
fn limits_cold_start_is_skipped_when_both_windows_have_data() {
    let dir = tempfile::tempdir().unwrap();
    let old = "2026-12-18T12:00:00Z";
    put(dir.path(), A, parse_ts(old), pair(old, 10.0));
    put(
        dir.path(),
        B,
        now(),
        meta(B, &today("10:00")) + &pair(&today("11:00"), 20.0),
    );
    let (reader, stats) = start(dir.path());
    assert_eq!(opened(&stats), 0);
    assert_eq!(used(reader.limits(now())), (Some(200), Some(210)));
}

#[test]
fn limits_cold_start_runs_without_recent_rollouts_and_adds_no_session() {
    let dir = tempfile::tempdir().unwrap();
    let at = today("08:00");
    put(
        dir.path(),
        A,
        parse_ts(&at),
        meta(A, &at) + &pair(&at, 10.0),
    );
    let cfg = Config::default();
    let mut reader = IncrementalReader::new(dir.path().to_owned());
    reader.rescan(now(), &cfg).unwrap();
    assert!(
        reader.has_pending(),
        "the host only calls update when there is work"
    );
    drain(&mut reader, UPDATE_BYTES);
    assert!(!reader.has_pending());
    assert!(reader.snapshot(now(), &cfg).sessions.is_empty());
    assert_eq!(used(reader.limits(now())), (None, Some(110)));
    reader.prune(now(), &cfg, &reader.snapshot(now(), &cfg));
    assert_eq!(used(reader.limits(now())), (None, Some(110)));

    // A missing root forgets what was read.
    fs::remove_dir_all(dir.path().join("2026")).unwrap();
    let root = dir.path().to_owned();
    drop(dir);
    assert!(!root.exists());
    reader.rescan(now(), &cfg).unwrap();
    assert_eq!(reader.limits(now()), CodexLimits::default());
}

/// Cost of reading a 20 MiB rollout; run with `--release -- --ignored --nocapture`. It uses no N4 API,
/// so the same function measures the base.
#[test]
#[ignore = "measurement"]
fn limits_parse_cost() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config::default();
    let at = today("11:00");
    let other = json!({"timestamp":at,"type":"response_item","payload":
        {"type":"message","content":"z".repeat(400)}})
    .to_string()
        + "\n";
    let usage = json!({"total_token_usage":{"input_tokens":100,"output_tokens":30},
        "last_token_usage":{"input_tokens":100,"output_tokens":30}});
    let limited = token_count(
        &at,
        usage,
        json!({"limit_id":"codex","primary":five(&at, 41.0),"secondary":week(&at, 12.5)}),
    );
    let block = other.repeat(4) + &limited;
    let body = meta(A, &today("10:00")) + &block.repeat(20 * 1024 * 1024 / block.len());
    put(dir.path(), A, now(), body);
    for _ in 0..3 {
        let mut reader = IncrementalReader::new(dir.path().to_owned());
        reader.rescan(now(), &cfg).unwrap();
        let mut slowest = std::time::Duration::ZERO;
        while reader.has_pending() {
            let started = std::time::Instant::now();
            reader.update(now(), UPDATE_BYTES, &cfg);
            slowest = slowest.max(started.elapsed());
        }
        println!(
            "slowest batch of 20 MiB: {:.2} ms",
            slowest.as_secs_f64() * 1e3
        );
    }
}

/// Cost of the cold start over 2000 rollouts; run with `--release -- --ignored --nocapture`.
#[test]
#[ignore = "measurement"]
fn limits_cold_cost() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config::default();
    let line = json!({"timestamp":today("08:00"),"type":"response_item","payload":
        {"type":"message","content":"z".repeat(400)}})
    .to_string()
        + "\n";
    let tail = line.repeat(TAIL / line.len() + 1);
    for n in 0..2000 {
        // The 32 newest, the only ones opened, fill a whole tail each.
        let body = if n < 32 { &tail } else { &line };
        put(
            dir.path(),
            &numbered(n),
            now() - DAY - n as i64 * 1000,
            body,
        );
    }
    for _ in 0..3 {
        let mut reader = IncrementalReader::new(dir.path().to_owned());
        let started = std::time::Instant::now();
        reader.rescan(now(), &cfg).unwrap();
        let scan = started.elapsed();
        let mut slowest = std::time::Duration::ZERO;
        let mut files = 0;
        while reader.has_pending() {
            let started = std::time::Instant::now();
            files += reader.update(now(), UPDATE_BYTES, &cfg).limits_opened;
            slowest = slowest.max(started.elapsed());
        }
        println!(
            "cold start of 2000: rescan {:.1} ms, slowest batch {:.2} ms, opened {files}",
            scan.as_secs_f64() * 1e3,
            slowest.as_secs_f64() * 1e3
        );
    }
}
