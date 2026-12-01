//! Offline metrics (S8): range, nearest-rank P75, the Main replay, hits and daily use.
use office_core::line::{parse_line, parse_ts};
use office_core::metrics::{
    auto_kind, compute, daily_use, hit_stats, p75, pct1, AutoKind, Hit, MainReplay, Range, WaitSamples, ALERT_LEAD_MS,
    WINDOW_MS,
};
use office_core::usage::{Action, AlertVia, UsageEvent};
use serde_json::json;
use std::collections::BTreeSet;

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const FOUR_H: i64 = 4 * HOUR;

fn iso(ms: i64) -> String {
    // civil from days (Howard Hinnant)
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem % 3600 / 60, rem % 60, ms.rem_euclid(1000))
}

fn at(s: &str) -> i64 {
    parse_ts(s)
}

fn ask(id: &str, ts: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":format!("m-{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":"AskUserQuestion","input":{"questions":[{"question":"SECRET?","options":[]}]}}]}})
    .to_string()
}

fn tool(id: &str, ts: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":format!("m-{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":"Bash","input":{"command":"echo"}}]}})
    .to_string()
}

fn result(id: &str, ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":id,"content":"ok"}]}})
        .to_string()
}

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user","content":"hola"}}).to_string()
}

fn meta_prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"isMeta":true,"message":{"role":"user","content":"caveat"}}).to_string()
}

fn notification(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user","content":"<task-notification>done</task-notification>"}})
        .to_string()
}

fn end_turn(ts: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":format!("e-{ts}"),"stop_reason":"end_turn","content":[{"type":"text","text":"listo"}]}})
        .to_string()
}

fn hit(ts: i64, kind: &str, resets_secs: i64) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"quotaLimits":{"status":"rejected","rateLimitType":kind,"resetsAt":resets_secs},
        "message":{"id":format!("h-{ts}"),"stop_reason":"stop_sequence","content":[{"type":"text","text":"limit"}]}})
    .to_string()
}

fn range() -> Range {
    Range::new("2026-11-02", "2026-11-04", "-03:00").unwrap()
}

fn replay(lines: &[String], r: &Range) -> WaitSamples {
    let mut out = WaitSamples::default();
    let mut rp = MainReplay::default();
    for l in lines {
        let evs = parse_line(l.as_bytes()).unwrap();
        let auto = if l.contains("\"role\":\"user\"") { auto_kind(l.as_bytes()) } else { AutoKind::Typed };
        rp.feed(&evs, auto, r, FOUR_H, &mut out);
    }
    rp.finish(r, &mut out);
    out
}

#[test]
fn metrics_p75_nearest_rank() {
    assert_eq!(p75(&mut []), None);
    assert_eq!(p75(&mut [7]), Some(7));
    assert_eq!(p75(&mut [4, 1, 3, 2]), Some(3));
    assert_eq!(p75(&mut [1, 2, 3, 4, 5]), Some(4)); // ceil(3.75) = 4
    assert_eq!(p75(&mut [10, 20, 30, 40, 50, 60, 70, 80]), Some(60)); // ceil(6) = 6
    assert_eq!(pct1(0, 0), None);
    assert_eq!(pct1(1, 3), Some(33.3));
    assert_eq!(pct1(2, 3), Some(66.7));
    assert_eq!(pct1(2, 4), Some(50.0));
    assert_eq!(pct1(3, 4), Some(75.0));
}

#[test]
fn metrics_range_parse() {
    let r = range();
    assert_eq!(r.from_ms, at("2026-11-02T03:00:00Z"));
    assert_eq!(r.to_ms, at("2026-11-05T03:00:00Z"));
    assert!(r.contains(r.from_ms) && !r.contains(r.from_ms - 1));
    assert!(r.contains(r.to_ms - 1) && !r.contains(r.to_ms));
    let utc = Range::new("2026-11-02", "2026-11-02", "+00:00").unwrap();
    assert_eq!(utc.from_ms, at("2026-11-02T00:00:00Z"));
    assert_eq!(utc.to_ms, at("2026-11-03T00:00:00Z"));
    assert_eq!(Range::new("2024-02-29", "2024-02-29", "+05:30").unwrap().offset_ms, 330 * MIN);
    for (f, t, o) in [
        ("2026-11-05", "2026-11-02", "+00:00"),
        ("2026-13-01", "2026-11-02", "+00:00"),
        ("2026-02-29", "2026-03-01", "+00:00"),
        ("2026-11-0", "2026-11-02", "+00:00"),
        ("2026/11/01", "2026-11-02", "+00:00"),
        ("2026-11-01", "2026-11-0x", "+00:00"),
        ("2026-11-01", "2026-11-02", "3"),
        ("2026-11-01", "2026-11-02", "+3:00"),
        ("2026-11-01", "2026-11-02", "+24:00"),
        ("2026-11-01", "2026-11-02", "-03:60"),
        ("2026-11-01", "2026-11-02", "03:00"),
    ] {
        assert!(Range::new(f, t, o).is_err(), "{f} {t} {o}");
    }
}

#[test]
fn metrics_local_day_of() {
    let r = range();
    // 23:30 at -03:00 on the 3rd is 02:30 UTC on the 4th, but still the local 3rd
    let late = at("2026-11-04T02:30:00Z");
    let noon = at("2026-11-03T15:00:00Z");
    assert_eq!(r.day_of(late), r.day_of(noon));
    let utc = Range::new("2026-11-02", "2026-11-04", "+00:00").unwrap();
    assert_ne!(utc.day_of(late), utc.day_of(noon));
}

#[test]
fn metrics_auto_kind() {
    assert_eq!(auto_kind(prompt(1).as_bytes()), AutoKind::Typed);
    assert_eq!(auto_kind(notification(1).as_bytes()), AutoKind::TaskNotification);
    assert_eq!(auto_kind(meta_prompt(1).as_bytes()), AutoKind::Meta);
    let compact = json!({"type":"user","isCompactSummary":true,"message":{"content":"resumen"}}).to_string();
    assert_eq!(auto_kind(compact.as_bytes()), AutoKind::Meta);
    // blocks: the first text block decides
    let blocks = json!({"type":"user","message":{"content":[{"type":"image"},{"type":"text","text":"  <task-notification>x"}]}});
    assert_eq!(auto_kind(blocks.to_string().as_bytes()), AutoKind::TaskNotification);
    let typed = json!({"type":"user","message":{"content":[{"type":"text","text":"hola <task-notification>"}]}});
    assert_eq!(auto_kind(typed.to_string().as_bytes()), AutoKind::Typed);
    // odd shapes never fail
    for odd in [
        r#"{"type":"user","message":{"content":42}}"#,
        r#"{"type":"user","message":"x"}"#,
        r#"{"type":"user","isMeta":"yes","message":{"content":[1,null]}}"#,
        r#"{"type":"user"}"#,
        "not json",
        "",
    ] {
        assert_eq!(auto_kind(odd.as_bytes()), AutoKind::Typed, "{odd}");
    }
}

#[test]
fn metrics_question_waits() {
    let r = range();
    let t = at("2026-11-03T15:00:00Z");
    let before = at("2026-11-01T15:00:00Z"); // out of range (the 1st)
    let lines = vec![
        prompt(t - 10 * MIN),
        ask("q1", t),
        result("q1", t + 120_000), // answered: 120 s
        ask("q2", t + 10 * MIN),
        prompt(t + 10 * MIN + 30_000), // cut by a real prompt: 30 s
        ask("q3", t + 20 * MIN), // never answered
        ask("q0", before),
        result("q0", before + 500_000), // started out of range: not counted
    ];
    let w = replay(&lines, &r);
    let mut q = w.question.clone();
    q.sort();
    assert_eq!(q, vec![30_000, 120_000]);
    assert_eq!(w.open, 1);
    assert!(w.finished.is_empty() && w.expired == 0);
    // the open one is not an answer: a later prompt closes it
    let mut more = lines.clone();
    more.push(prompt(t + 25 * MIN));
    let w2 = replay(&more, &r);
    assert_eq!(w2.open, 0);
    assert_eq!(w2.question.len(), 3);
}

#[test]
fn metrics_finished_ac5() {
    let r = range();
    let t = at("2026-11-03T12:00:00Z");
    let lines = vec![
        // plain: 400 s
        end_turn(t),
        prompt(t + 400_000),
        // a task notification cancels the wait; the next end_turn starts a new one: 600 s
        end_turn(t + HOUR),
        notification(t + HOUR + 100_000),
        end_turn(t + HOUR + 200_000),
        prompt(t + HOUR + 800_000),
        // isMeta is ignored: 480 s
        end_turn(t + 2 * HOUR),
        meta_prompt(t + 2 * HOUR + 60_000),
        prompt(t + 2 * HOUR + 480_000),
        // more than 4 h: expired, not in the samples
        end_turn(t + 3 * HOUR),
        prompt(t + 3 * HOUR + 5 * HOUR),
        // a tool pending at end_turn does not close the turn
        tool("b1", t + 9 * HOUR),
        end_turn(t + 9 * HOUR + 1000),
        result("b1", t + 9 * HOUR + 2000),
        end_turn(t + 9 * HOUR + 3000),
        prompt(t + 9 * HOUR + 3000 + 240_000),
        // never answered: not counted at all
        end_turn(t + 20 * HOUR),
    ];
    let w = replay(&lines, &r);
    let mut f = w.finished.clone();
    f.sort();
    assert_eq!(f, vec![240_000, 400_000, 480_000, 600_000]);
    assert_eq!(w.expired, 1);
    assert!(w.question.is_empty() && w.open == 0);
}

#[test]
fn metrics_stop_hook_closes_turn() {
    let r = range();
    let t = at("2026-11-03T12:00:00Z");
    let hook = json!({"type":"system","subtype":"stop_hook_summary","timestamp":iso(t)}).to_string();
    let w = replay(&[hook, prompt(t + 90_000)], &r);
    assert_eq!(w.finished, vec![90_000]);
}

#[test]
fn metrics_hits_dedupe_and_window() {
    let t = at("2026-11-03T15:00:00Z");
    let resets = t + 2 * HOUR;
    let start = resets - WINDOW_MS;
    let usage_from = Some(start - HOUR);
    let h = |at, resets_at| Hit { at, resets_at };
    // a block seen in two transcripts counts once
    let dup = [h(t, Some(resets)), h(t + 5 * MIN, Some(resets))];
    assert_eq!(hit_stats(&dup, &[], usage_from).total, 1);
    // alert 30 min before the hit: covered
    let s = hit_stats(&dup, &[t - 30 * MIN], usage_from);
    assert_eq!((s.total, s.without_alert, s.uncovered), (1, 0, 0));
    // alert 10 min before: too late
    let s = hit_stats(&dup, &[t - 10 * MIN], usage_from);
    assert_eq!((s.total, s.without_alert, s.uncovered), (1, 1, 0));
    // exactly 15 min before still counts
    assert_eq!(hit_stats(&dup, &[t - ALERT_LEAD_MS], usage_from).without_alert, 0);
    // alert before the block started
    let s = hit_stats(&dup, &[start - 1], usage_from);
    assert_eq!(s.without_alert, 1);
    // an alert after the hit is no warning
    assert_eq!(hit_stats(&dup, &[t + MIN], usage_from).without_alert, 1);
    // log started after the window start, or no log: uncovered, never «without alert»
    let s = hit_stats(&dup, &[], Some(start + 1));
    assert_eq!((s.without_alert, s.uncovered), (0, 1));
    let s = hit_stats(&dup, &[], None);
    assert_eq!((s.without_alert, s.uncovered), (0, 1));
    // two blocks
    let two = [h(t, Some(resets)), h(t + 6 * HOUR, Some(resets + 6 * HOUR))];
    assert_eq!(hit_stats(&two, &[], usage_from).total, 2);
    // nothing
    let s = hit_stats(&[], &[], None);
    assert_eq!((s.total, s.without_alert, s.uncovered), (0, 0, 0));
}

fn act(what: Action) -> UsageEvent {
    UsageEvent::Action { what, session: None, tab: None }
}

#[test]
fn metrics_daily_use_local_day() {
    let r = range();
    let d = |s: &str| r.day_of(at(s));
    let days: BTreeSet<i64> = [d("2026-11-02T15:00:00Z"), d("2026-11-03T15:00:00Z"), d("2026-11-04T15:00:00Z")].into();
    let usage = vec![
        (at("2026-11-02T13:00:00Z"), UsageEvent::Focus { startup: true }),
        (at("2026-11-02T13:01:00Z"), act(Action::Card)),
        (at("2026-11-02T13:02:00Z"), act(Action::Pill)),
        (at("2026-11-02T13:03:00Z"), UsageEvent::NotifyClick { session: None }),
        (at("2026-11-03T13:00:00Z"), UsageEvent::Focus { startup: true }),
        (at("2026-11-03T13:01:00Z"), act(Action::Tab)),
        (at("2026-11-03T13:02:00Z"), act(Action::Card)),
        // 23:30 at -03:00 on the 3rd
        (at("2026-11-04T02:30:00Z"), act(Action::Marker)),
        (at("2026-11-04T13:00:00Z"), UsageEvent::Focus { startup: true }),
        (at("2026-11-04T13:01:00Z"), act(Action::Card)),
        // not intentional
        (at("2026-11-04T13:02:00Z"), UsageEvent::Alert { via: AlertVia::Panel }),
        (at("2026-11-04T13:03:00Z"), UsageEvent::Blur),
    ];
    let u = daily_use(&days, &usage, &r);
    assert_eq!((u.active_days, u.days_with3_actions, u.pct), (3, 2, Some(66.7)));
    // the same data counted as UTC days: the late action moves to the 4th
    let ru = Range::new("2026-11-02", "2026-11-04", "+00:00").unwrap();
    let days_u: BTreeSet<i64> = [ru.day_of(at("2026-11-02T15:00:00Z")), ru.day_of(at("2026-11-03T15:00:00Z")), ru.day_of(at("2026-11-04T15:00:00Z"))].into();
    let u = daily_use(&days_u, &usage, &ru);
    assert_eq!((u.active_days, u.days_with3_actions, u.pct), (3, 1, Some(33.3)));
    // no activity: no percentage
    let u = daily_use(&BTreeSet::new(), &usage, &r);
    assert_eq!((u.active_days, u.pct), (0, None));
}

#[test]
fn metrics_compute_tempdir() {
    let claude = tempfile::tempdir().unwrap();
    let usage = tempfile::tempdir().unwrap();
    let proj = claude.path().join("projects").join("C--sim-m");
    let sid = "00000000-0000-4000-8000-000000000001";
    std::fs::create_dir_all(proj.join(sid).join("subagents")).unwrap();
    let t = at("2026-11-03T15:00:00Z");
    let resets_secs = (t + 2 * HOUR) / 1000;
    let main = [
        prompt(t - 3 * HOUR),
        ask("q1", t - 2 * HOUR),
        result("q1", t - 2 * HOUR + 360_000),
        end_turn(t - HOUR),
        prompt(t - HOUR + 400_000),
        hit(t, "five_hour", resets_secs),
        hit(t + 1000, "seven_day", resets_secs + 100_000),
    ];
    // the last line has no newline
    std::fs::write(proj.join(format!("{sid}.jsonl")), main.join("\n")).unwrap();
    // the same block in a subagent: one hit
    std::fs::write(proj.join(sid).join("subagents").join("agent-a1.jsonl"), hit(t + 2000, "five_hour", resets_secs)).unwrap();
    let mtime = filetime::FileTime::from_unix_time(t / 1000, 0);
    filetime::set_file_mtime(proj.join(format!("{sid}.jsonl")), mtime).unwrap();
    std::fs::write(
        usage.path().join("usage.log"),
        format!(
            "{} focus start\n{} alert via=toast\n{} act card s=b\n{} act pill s=c\n{} act tab tab=ahora\n",
            t - 6 * HOUR,
            t - 30 * MIN,
            t - 20 * MIN,
            t - 19 * MIN,
            t - 18 * MIN
        ),
    )
    .unwrap();
    let r = range();
    let rep = compute(claude.path(), Some(usage.path()), &r, FOUR_H);
    let v = serde_json::to_value(&rep).unwrap();
    assert_eq!(
        v,
        json!({
            "from": "2026-11-02", "to": "2026-11-04", "utcOffset": "-03:00",
            "waits": {
                "question": {"count": 1, "p75Ms": 360000, "over5MinPct": 100.0, "open": 0},
                "finished": {"count": 1, "p75Ms": 400000, "over5MinPct": 100.0, "expired": 0}
            },
            "hits": {"total": 1, "withoutAlert": 0, "uncovered": 0},
            "dailyUse": {"activeDays": 1, "daysWith3Actions": 1, "pct": 100.0},
            "usageLogFrom": t - 6 * HOUR
        })
    );
    // no content in the output
    let text = serde_json::to_string(&rep).unwrap();
    assert!(!text.contains("SECRET") && !text.contains("sim"), "{text}");
    // no log: hits are uncovered and the log start is null
    let none = compute(claude.path(), None, &r, FOUR_H);
    assert_eq!((none.hits.total, none.hits.without_alert, none.hits.uncovered), (1, 0, 1));
    assert_eq!(none.usage_log_from, None);
    assert_eq!(none.daily_use.days_with3_actions, 0);
    // an old Main (mtime before the range) is not read
    filetime::set_file_mtime(
        proj.join(format!("{sid}.jsonl")),
        filetime::FileTime::from_unix_time(at("2026-10-01T00:00:00Z") / 1000, 0),
    )
    .unwrap();
    let old = compute(claude.path(), Some(usage.path()), &r, FOUR_H);
    assert_eq!(old.waits.question.count, 0);
    // an empty folder: zeros and nulls
    let empty = tempfile::tempdir().unwrap();
    let e = compute(empty.path(), Some(&empty.path().join("nope")), &r, FOUR_H);
    assert_eq!((e.waits.question.count, e.waits.question.p75_ms, e.waits.question.over5_min_pct), (0, None, None));
    assert_eq!((e.hits.total, e.daily_use.active_days, e.daily_use.pct, e.usage_log_from), (0, 0, None, None));
}
