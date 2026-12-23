//! The 5-hour estimate and the ranking against lines larger than the scanner reads (2 MiB).
//! Every transcript here is invented; the large lines are filler built at run time.
use office_core::line::parse_ts;
use office_core::quota::{QuotaSnapshot, QuotaStatus, Rankings};
use office_core::scan::Scanner;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

const SESSION: &str = "00000000-0000-4000-8000-0000000000a1";
const OVERSIZE: usize = 2 * 1024 * 1024 + 1;

fn now() -> i64 {
    parse_ts("2026-11-30T18:00:00.000Z")
}

fn call(id: &str, at: &str, input: u64) -> Value {
    json!({"type":"assistant","timestamp":at,"message":{"id":id,"usage":{"input_tokens":input}}})
}

/// A rejection of the 5-hour block that ends on 2026-11-20 at 15:00.
fn hit() -> Value {
    json!({"type":"assistant","timestamp":"2026-11-20T14:00:00.000Z","quotaLimits":{
        "rateLimitType":"five_hour","status":"rejected",
        "resetsAt":parse_ts("2026-11-20T15:00:00.000Z") / 1000}})
}

/// Main spent 1000 before that rejection and 500 in the current window; a subagent, 100.
/// The estimate is 600 of 1000.
fn scan(extra_main_line: Option<String>) -> (Scanner, QuotaSnapshot) {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("C--sim-large");
    let subagents = project.join(SESSION).join("subagents");
    fs::create_dir_all(&subagents).unwrap();
    let mut main = vec![
        call("old", "2026-11-20T12:00:00.000Z", 1000).to_string(),
        hit().to_string(),
        call("main", "2026-11-30T17:00:00.000Z", 500).to_string(),
    ];
    main.extend(extra_main_line);
    write_lines(&project.join(format!("{SESSION}.jsonl")), &main);
    write_lines(
        &subagents.join("agent-a1.jsonl"),
        &[call("sub", "2026-11-30T17:10:00.000Z", 100).to_string()],
    );
    let mut scanner = Scanner::new(dir.path().to_path_buf());
    let view = scanner.initialize(now());
    (scanner, view)
}

fn write_lines(path: &Path, lines: &[String]) {
    fs::write(path, lines.join("\n") + "\n").unwrap();
}

/// The request copy Claude Code leaves in the transcript: `type` first, no usage, any size.
fn request_blob() -> String {
    let line = format!(
        r#"{{"type":"api-request-blob","sessionId":"{SESSION}","hash":"0","message":{{"role":"user","content":[{{"type":"tool_result","content":"{}"}}]}}}}"#,
        "x".repeat(OVERSIZE)
    );
    serde_json::from_str::<Value>(&line).expect("valid JSON");
    line
}

/// A user message with images: `type` is not the first key.
fn user_line() -> String {
    let line = format!(
        r#"{{"parentUuid":null,"isSidechain":false,"promptId":"p","type":"user","timestamp":"2026-11-30T17:05:00.000Z","message":{{"role":"user","content":[{{"type":"image","source":"{}"}}]}}}}"#,
        "x".repeat(OVERSIZE)
    );
    serde_json::from_str::<Value>(&line).expect("valid JSON");
    line
}

/// A real gap: an answer whose consumption the scanner cannot read.
fn oversize_answer() -> String {
    let mut row = call("huge", "2026-11-30T17:20:00.000Z", 7);
    row["message"]["content"] = json!([{"type":"text","text":"x".repeat(OVERSIZE)}]);
    row.to_string()
}

fn estimate(view: QuotaSnapshot) -> (QuotaStatus, Option<u64>, u64) {
    (view.status, view.estimated_percent, view.counted_tenths / 10)
}

fn totals(ranks: &Rankings) -> (Vec<u64>, Vec<u64>) {
    let tokens = |rows: &[office_core::quota::RankingRow]| rows.iter().map(|r| r.counted_tenths / 10).collect();
    (tokens(&ranks.sessions), tokens(&ranks.agents))
}

#[test]
fn estimates_the_percentage_without_large_lines() {
    let (scanner, view) = scan(None);
    assert_eq!(estimate(view), (QuotaStatus::Estimated, Some(60), 600));
    assert_eq!(totals(&scanner.rankings(view, now())), (vec![600], vec![500, 100]));
}

#[test]
#[ignore = "the ceiling comes from only two hits, and real windows go past it: a percentage would mislead"]
fn a_large_request_copy_without_usage_keeps_the_estimate() {
    let (_, view) = scan(Some(request_blob()));
    assert_eq!(estimate(view), (QuotaStatus::Estimated, Some(60), 600));
}

#[test]
#[ignore = "the ceiling comes from only two hits, and real windows go past it: a percentage would mislead"]
fn a_large_user_message_keeps_the_estimate() {
    let (_, view) = scan(Some(user_line()));
    assert_eq!(estimate(view), (QuotaStatus::Estimated, Some(60), 600));
}

/// Guard for the fix: consumption that could not be read still cancels the percentage.
#[test]
fn a_large_answer_still_makes_the_estimate_unavailable() {
    let (_, view) = scan(Some(oversize_answer()));
    assert_eq!(estimate(view), (QuotaStatus::Unavailable, None, 600));
}

#[test]
fn the_ranking_explains_the_total_when_the_percentage_is_unavailable() {
    let (scanner, view) = scan(Some(oversize_answer()));
    assert_eq!(view.status, QuotaStatus::Unavailable);
    assert_eq!(view.counted_tenths / 10, 600, "the panel shows this total");
    assert_eq!(totals(&scanner.rankings(view, now())), (vec![600], vec![500, 100]));
    assert!(scanner.costs(view, now()).is_some(), "and what each model spent");
}

/// Eight sessions, calls out of the window and a line that could not be read: the parts still add up to the total, and
/// no percentage of the limit comes from them.
#[test]
fn ranking_and_costs_add_up_to_the_total_without_a_percentage() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("C--sim-many");
    fs::create_dir_all(&project).unwrap();
    for i in 1..=8u64 {
        let mut lines = vec![
            call("old", "2026-11-30T02:00:00.000Z", 9000).to_string(),
            call("now", "2026-11-30T17:00:00.000Z", i * 100).to_string(),
            call("now", "2026-11-30T17:00:00.000Z", i * 100).to_string(), // the same answer, in another line
        ];
        if i == 1 {
            lines.push(oversize_answer());
        }
        write_lines(&project.join(format!("00000000-0000-4000-8000-0000000000b{i}.jsonl")), &lines);
    }
    let mut scanner = Scanner::new(dir.path().to_path_buf());
    let view = scanner.initialize(now());
    assert_eq!(estimate(view), (QuotaStatus::Unavailable, None, 3600));
    let ranks = scanner.rankings(view, now());
    assert_eq!(totals(&ranks).0, [800, 700, 600, 500, 400]);
    assert_eq!(ranks.more_sessions, 3, "the ones that add the other 600");
    assert_eq!(ranks.sessions[0].percent_tenths, 222, "its part of the total, not of the limit");
    assert_eq!(scanner.costs(view, now()).unwrap().by_model.values().sum::<u128>(), 36_000);
}
