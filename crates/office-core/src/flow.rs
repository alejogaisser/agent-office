//! Read-only projection of agent interactions and token costs.
use crate::line::{parse_quota_line, parse_ts, QuotaEvent};
use crate::quota::{Activity, Usage};
use crate::roles::role_for;
use crate::usage::safe_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_AGENTS: usize = 128;
const MAX_RECORDS: usize = 16_000;
const MAIN_TTL: i64 = 60 * 60 * 1000;
const AGENT_TTL: i64 = 5 * 60 * 1000;
pub(crate) const UNKNOWN_MODEL: &str = "Modelo desconocido";

pub(crate) fn model_name(value: &str) -> Option<&str> {
    (!value.is_empty()
        && value.len() <= 96
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')))
    .then_some(value)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CostSummary {
    pub launched: usize,
    pub startup_tenths: u128,
    pub by_model: BTreeMap<String, u128>,
}

impl CostSummary {
    pub(crate) fn add_call(&mut self, model: Option<&str>, usage: Usage) {
        *self
            .by_model
            .entry(model.unwrap_or(UNKNOWN_MODEL).to_owned())
            .or_default() += usage.counted_tenths();
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rewrite {
    at: i64,
    pause_ms: i64,
    tokens: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Causes {
    startup_tenths: u128,
    rewrite_tenths: u128,
    growth_tenths: u128,
    cache_read_tenths: u128,
    output_tenths: u128,
    counted_tenths: u128,
    by_model: BTreeMap<String, u128>,
    rewrites: Vec<Rewrite>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFlow {
    role: String,
    causes: Option<Causes>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EdgeKind {
    Launch,
    Message,
    Report,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    kind: EdgeKind,
    from: usize,
    to: Option<usize>,
    at: i64,
    // A9 sizes are in quarters of a token. Reports use the last output count.
    token_quarters: Option<u128>,
    pending: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFlow {
    summary: CostSummary,
    counted_tenths: u128,
    message_quarters: u128,
    agents: Vec<AgentFlow>,
    edges: Vec<Edge>,
    partial: bool,
}

#[derive(Debug)]
pub(crate) struct Call {
    pub activity: Activity,
    pub model: Option<String>,
}

impl Call {
    pub(crate) fn merge(&mut self, other: Self) {
        self.activity.at = self.activity.at.min(other.activity.at);
        if other.activity.usage.is_some() {
            self.activity.usage = other.activity.usage;
            if other.model.is_some() {
                self.model = other.model;
            }
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentMeta {
    agent_type: Option<String>,
    tool_use_id: Option<String>,
}

#[derive(Default)]
struct Transcript {
    meta: AgentMeta,
    calls: BTreeMap<String, Call>,
    anonymous: Vec<Call>,
    tools: BTreeMap<String, (i64, Tool)>,
    results: BTreeMap<String, (i64, Option<String>)>,
}

enum Tool {
    Launch {
        role: String,
        chars: Option<u128>,
        background: bool,
    },
    Send {
        recipient: String,
        chars: u128,
    },
    Handback,
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn id(value: Option<&str>) -> Option<String> {
    value.filter(|value| safe_id(value)).map(str::to_owned)
}

fn chars(value: Option<&str>) -> Option<u128> {
    value.map(|value| value.chars().count() as u128)
}

impl Transcript {
    fn records(&self) -> usize {
        self.calls.len() + self.anonymous.len() + self.tools.len() + self.results.len()
    }

    fn parse(&mut self, line: &[u8]) {
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let Some(at) = string(&row, "timestamp").map(parse_ts).filter(|at| *at > 0) else {
            return;
        };
        let Some(message) = row.get("message") else {
            return;
        };
        let blocks = message
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        match string(&row, "type") {
            Some("assistant") => {
                let Some(QuotaEvent::Activity {
                    id: call_id,
                    sample,
                    model,
                    ..
                }) = parse_quota_line(line)
                else {
                    return;
                };
                if sample.usage.is_some() {
                    let call = Call {
                        activity: sample,
                        model,
                    };
                    if let Some(call_id) = call_id {
                        if let Some(existing) = self.calls.get_mut(&call_id) {
                            existing.merge(call);
                        } else {
                            self.calls.insert(call_id, call);
                        }
                    } else {
                        self.anonymous.push(call);
                    }
                }
                for block in blocks {
                    if string(block, "type") != Some("tool_use") {
                        continue;
                    }
                    let Some(tool_id) = id(string(block, "id")) else {
                        continue;
                    };
                    let input = &block["input"];
                    let tool = match string(block, "name") {
                        Some("Agent" | "Task") => Tool::Launch {
                            role: role_for(string(input, "subagent_type"), false).label,
                            chars: chars(string(input, "prompt")),
                            background: input["run_in_background"].as_bool().unwrap_or(false),
                        },
                        Some("SendMessage") => {
                            let recipient =
                                string(input, "recipient").or_else(|| string(input, "to"));
                            let Some(recipient) = id(recipient) else {
                                continue;
                            };
                            let text =
                                string(input, "content").or_else(|| string(input, "message"));
                            let Some(chars) = chars(text) else { continue };
                            Tool::Send { recipient, chars }
                        }
                        Some("SubagentHandback") => Tool::Handback,
                        _ => continue,
                    };
                    self.tools.entry(tool_id).or_insert((at, tool));
                }
            }
            Some("user") => {
                let result = &row["toolUseResult"];
                let target = id(string(result, "agentId"));
                let outstanding = string(result, "status").is_some_and(|status| {
                    matches!(status, "async_launched" | "running" | "pending")
                });
                if outstanding {
                    // A background acknowledgement may link an ID without completing the agent.
                    for block in blocks {
                        if let Some(key) =
                            id(string(block, "tool_use_id")).filter(|_| target.is_some())
                        {
                            self.results.entry(key).or_insert((0, target.clone()));
                        }
                    }
                    return;
                }
                for block in blocks {
                    if string(block, "type") != Some("tool_result")
                        || block["is_error"].as_bool().unwrap_or(false)
                    {
                        continue;
                    }
                    if let Some(key) = id(string(block, "tool_use_id")) {
                        let existing = self.results.entry(key).or_insert((at, target.clone()));
                        if existing.0 == 0 {
                            existing.0 = at;
                        }
                        if existing.1.is_none() {
                            existing.1 = target.clone();
                        }
                    }
                }
            }
            _ => {}
        }
    }

    fn usage(
        &self,
        is_main: bool,
        summary: &mut CostSummary,
    ) -> (Option<Causes>, Option<(i64, u64)>) {
        let mut calls: Vec<_> = self.calls.values().chain(&self.anonymous).collect();
        calls.sort_by_key(|call| call.activity.at);
        if calls.is_empty() {
            return (None, None);
        }
        let ttl = if is_main { MAIN_TTL } else { AGENT_TTL };
        let mut result = Causes::default();
        let mut previous: Option<i64> = None;
        let mut last = None;
        for call in calls {
            let at = call.activity.at;
            let Some(usage) = call.activity.usage else {
                continue;
            };
            let input = u128::from(usage.input) * 10;
            let write = u128::from(usage.cache_write) * 10;
            match previous {
                None => result.startup_tenths += input + write,
                Some(previous)
                    if at - previous > ttl && usage.cache_read == 0 && usage.cache_write > 0 =>
                {
                    result.rewrite_tenths += write;
                    result.growth_tenths += input;
                    result.rewrites.push(Rewrite {
                        at,
                        pause_ms: at - previous,
                        tokens: usage.cache_write,
                    });
                }
                Some(_) => result.growth_tenths += input + write,
            }
            result.cache_read_tenths += u128::from(usage.cache_read);
            result.output_tenths += u128::from(usage.output) * 10;
            let counted = usage.counted_tenths();
            result.counted_tenths += counted;
            summary.add_call(call.model.as_deref(), usage);
            *result
                .by_model
                .entry(call.model.as_deref().unwrap_or(UNKNOWN_MODEL).to_owned())
                .or_default() += counted;
            previous = Some(at);
            last = Some((at, usage.output));
        }
        if !is_main {
            summary.startup_tenths += result.startup_tenths;
        }
        (Some(result), last)
    }
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_dir())
}

fn find_main(projects: &Path, session_id: &str) -> io::Result<Option<PathBuf>> {
    if !safe_id(session_id) || !directory(projects) {
        return Ok(None);
    }
    let name = format!("{session_id}.jsonl");
    Ok(fs::read_dir(projects)?
        .take(4096)
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path().join(&name))
        .filter(|path| regular(path))
        .max_by_key(|path| crate::discovery::mtime_ms(path)))
}

fn read_transcript(
    path: &Path,
    transcript: &mut Transcript,
    remaining: &mut u64,
    records: &mut usize,
) -> io::Result<bool> {
    let file = File::open(path)?;
    let limit = file.metadata()?.len().min(*remaining);
    let mut reader = BufReader::with_capacity(64 * 1024, file.take(limit));
    let mut line = Vec::new();
    let mut skipped = false;
    let mut discarding = false;
    loop {
        line.clear();
        let bytes = (&mut reader)
            .take(MAX_LINE_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if bytes == 0 {
            break;
        }
        *remaining -= bytes as u64;
        discarding |= bytes as u64 > MAX_LINE_BYTES;
        if line.ends_with(b"\n") {
            if discarding {
                skipped = true;
            } else {
                let before = transcript.records();
                transcript.parse(&line);
                *records += transcript.records() - before;
                if *records >= MAX_RECORDS {
                    return Ok(true);
                }
            }
            discarding = false;
        }
    }
    Ok(skipped || *remaining == 0)
}

/// Read the selected session only. The result contains counts and role labels.
pub fn load(projects: &Path, session_id: &str) -> io::Result<Option<SessionFlow>> {
    let Some(main) = find_main(projects, session_id)? else {
        return Ok(None);
    };
    let mut primary = Transcript::default();
    let mut remaining = MAX_BYTES;
    let mut records = 0;
    let mut partial = read_transcript(&main, &mut primary, &mut remaining, &mut records)?;
    let mut subs = BTreeMap::new();
    let subdir = main.with_extension("").join("subagents");
    if directory(&subdir) {
        for entry in fs::read_dir(subdir)?.flatten() {
            let name = entry.file_name();
            let Some(agent) = name
                .to_str()
                .and_then(|name| name.strip_prefix("agent-"))
                .and_then(|name| name.strip_suffix(".jsonl"))
                .filter(|agent| safe_id(agent))
            else {
                continue;
            };
            if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            if subs.len() >= MAX_AGENTS || remaining == 0 || records >= MAX_RECORDS {
                partial = true;
                break;
            }
            let mut transcript = Transcript::default();
            let path = entry.path();
            let metadata = path.with_extension("meta.json");
            if regular(&metadata) {
                let mut data = Vec::new();
                if File::open(metadata)
                    .and_then(|file| file.take(8192).read_to_end(&mut data))
                    .is_ok()
                {
                    transcript.meta = serde_json::from_slice(&data).unwrap_or_default();
                }
            }
            partial |= read_transcript(&path, &mut transcript, &mut remaining, &mut records)?;
            subs.insert(agent.to_string(), transcript);
        }
    }
    Ok(Some(assemble(primary, subs, partial)))
}

fn assemble(primary: Transcript, subs: BTreeMap<String, Transcript>, partial: bool) -> SessionFlow {
    let mut summary = CostSummary::default();
    let mut agents = Vec::new();
    let mut last = Vec::new();
    let mut indexes = BTreeMap::new();
    let mut tool_owners = BTreeMap::new();
    for (index, (key, transcript)) in subs.iter().enumerate() {
        let index = index + 1;
        indexes.insert(key.as_str(), index);
        if let Some(tool) = transcript
            .meta
            .tool_use_id
            .as_deref()
            .filter(|tool| safe_id(tool))
        {
            tool_owners.insert(tool, index);
        }
    }
    let transcripts = std::iter::once(&primary)
        .chain(subs.values())
        .collect::<Vec<_>>();
    for (index, transcript) in transcripts.iter().enumerate() {
        let (causes, final_call) = transcript.usage(index == 0, &mut summary);
        let role = role_for(transcript.meta.agent_type.as_deref(), index == 0).label;
        agents.push(AgentFlow { role, causes });
        last.push(final_call);
    }

    let mut edges = Vec::new();
    let mut launched = BTreeSet::new();
    for (from, transcript) in transcripts.iter().enumerate() {
        for (key, (at, tool)) in &transcript.tools {
            match tool {
                Tool::Launch {
                    role,
                    chars,
                    background,
                } => {
                    summary.launched += 1;
                    let result = transcript.results.get(key);
                    let target = tool_owners
                        .get(key.as_str())
                        .copied()
                        .or_else(|| result.and_then(|(_, id)| indexes.get(id.as_deref()?).copied()))
                        .filter(|target| *target != from);
                    let to = target.unwrap_or_else(|| {
                        agents.push(AgentFlow {
                            role: role.clone(),
                            causes: None,
                        });
                        last.push(None);
                        agents.len() - 1
                    });
                    if target.is_some() && transcripts[to].meta.agent_type.is_none() {
                        agents[to].role = role.clone();
                    }
                    let handback = target.and_then(|to| {
                        transcripts[to]
                            .tools
                            .values()
                            .filter_map(|(at, tool)| matches!(tool, Tool::Handback).then_some(*at))
                            .min()
                    });
                    let report_at = if *background {
                        handback
                    } else {
                        result.map(|(at, _)| *at).filter(|at| *at > 0).or(handback)
                    };
                    edges.push(Edge {
                        kind: EdgeKind::Launch,
                        from,
                        to: Some(to),
                        at: *at,
                        token_quarters: *chars,
                        pending: false,
                    });
                    if launched.insert(to) {
                        let tokens = last[to].map(|(_, output)| u128::from(output) * 4);
                        edges.push(Edge {
                            kind: EdgeKind::Report,
                            from: to,
                            to: Some(from),
                            at: report_at.unwrap_or(*at),
                            token_quarters: report_at.and(tokens),
                            pending: report_at.is_none(),
                        });
                    }
                }
                Tool::Send { recipient, chars } => {
                    let to = if recipient == "main" {
                        Some(0)
                    } else {
                        indexes.get(recipient.as_str()).copied()
                    };
                    edges.push(Edge {
                        kind: EdgeKind::Message,
                        from,
                        to,
                        at: *at,
                        token_quarters: Some(*chars),
                        pending: false,
                    });
                }
                Tool::Handback => {}
            }
        }
    }
    edges.sort_by_key(|edge| edge.at);
    let counted_tenths = summary.by_model.values().sum();
    let message_quarters = edges.iter().filter_map(|edge| edge.token_quarters).sum();
    SessionFlow {
        summary,
        counted_tenths,
        message_quarters,
        agents,
        edges,
        partial,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quota::{QuotaSnapshot, QuotaStatus};
    use crate::scan::Scanner;
    use serde_json::json;
    use std::io::Write;

    const MINUTE: i64 = 60_000;
    const NOW: i64 = 1_800_000_000_000;

    fn call(transcript: &mut Transcript, key: &str, at: i64, model: &str, usage: Usage) {
        let sample = Call {
            activity: Activity {
                at,
                usage: Some(usage),
            },
            model: Some(model.into()),
        };
        if let Some(previous) = transcript.calls.get_mut(key) {
            previous.merge(sample);
        } else {
            transcript.calls.insert(key.into(), sample);
        }
    }

    #[test]
    fn flow_costs_reconcile_with_a2_after_duplicates_and_a_model_change() {
        let mut sub = Transcript::default();
        call(
            &mut sub,
            "one",
            NOW,
            "a",
            Usage {
                cache_write: 12_000,
                ..Usage::default()
            },
        );
        let growth = Usage {
            input: 302_000,
            cache_read: 12_000,
            ..Usage::default()
        };
        call(&mut sub, "two", NOW + 4 * MINUTE, "a", growth);
        call(&mut sub, "two", NOW + 5 * MINUTE, "a", growth);
        call(
            &mut sub,
            "three",
            NOW + 184 * MINUTE,
            "b",
            Usage {
                cache_write: 313_639,
                ..Usage::default()
            },
        );
        call(
            &mut sub,
            "four",
            NOW + 188 * MINUTE,
            "b",
            Usage {
                cache_read: 313_639,
                output: 1480,
                ..Usage::default()
            },
        );
        let mut summary = CostSummary::default();
        let (causes, last) = sub.usage(false, &mut summary);
        let causes = causes.unwrap();
        assert_eq!(causes.startup_tenths, 120_000);
        assert_eq!(causes.rewrite_tenths, 3_136_390);
        assert_eq!(causes.growth_tenths, 3_020_000);
        assert_eq!(causes.cache_read_tenths, 325_639);
        assert_eq!(causes.output_tenths, 14_800);
        assert_eq!(causes.counted_tenths, 6_616_829);
        assert_eq!(
            causes.counted_tenths,
            causes.startup_tenths
                + causes.rewrite_tenths
                + causes.growth_tenths
                + causes.cache_read_tenths
                + causes.output_tenths
        );
        assert_eq!(
            summary.by_model.values().sum::<u128>(),
            causes.counted_tenths
        );
        assert_eq!(summary.by_model, causes.by_model);
        assert_eq!(last, Some((NOW + 188 * MINUTE, 1480)));
        assert_eq!(
            causes.rewrites,
            vec![Rewrite {
                at: NOW + 184 * MINUTE,
                pause_ms: 180 * MINUTE,
                tokens: 313_639
            }]
        );
    }

    #[test]
    fn flow_links_launch_parents_and_counts_report_output_once() {
        let mut main = Transcript::default();
        main.tools.insert(
            "launch_a".into(),
            (
                NOW,
                Tool::Launch {
                    role: "Architect".into(),
                    chars: Some(4000),
                    background: false,
                },
            ),
        );
        main.results
            .insert("launch_a".into(), (NOW + 1000, Some("a".into())));
        let mut a = Transcript::default();
        a.tools.insert(
            "launch_b".into(),
            (
                NOW + 10,
                Tool::Launch {
                    role: "Coder".into(),
                    chars: Some(800),
                    background: true,
                },
            ),
        );
        a.tools.insert(
            "send_b".into(),
            (
                NOW + 50,
                Tool::Send {
                    recipient: "b".into(),
                    chars: 1000,
                },
            ),
        );
        call(
            &mut a,
            "report",
            NOW + 990,
            "a",
            Usage {
                output: 1500,
                ..Usage::default()
            },
        );
        let mut b = Transcript::default();
        b.meta.tool_use_id = Some("launch_b".into());
        let flow = assemble(
            main,
            BTreeMap::from([("a".into(), a), ("b".into(), b)]),
            false,
        );
        assert_eq!(flow.summary.launched, 2);
        assert_eq!(flow.counted_tenths, 15_000);
        assert_eq!(flow.message_quarters, 11_800);
        let child = flow
            .edges
            .iter()
            .find(|edge| edge.kind == EdgeKind::Launch && edge.from == 1)
            .unwrap();
        assert_eq!(child.to, Some(2));
        let pending = flow
            .edges
            .iter()
            .find(|edge| edge.kind == EdgeKind::Report && edge.from == 2)
            .unwrap();
        assert!(pending.pending);
        assert!(flow.agents[2].causes.is_none());
    }

    #[test]
    fn flow_scan_models_and_startup_share_quota_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("sim-project");
        let subdir = project.join("session").join("subagents");
        fs::create_dir_all(&subdir).unwrap();
        let now = crate::line::parse_ts("2026-12-01T12:00:00Z");
        let first = "2026-12-01T08:21:00Z";
        let old = "2026-12-01T07:00:00Z";
        let last = "2026-12-01T09:30:00Z";
        let write = |path: &Path, rows: &[Value]| {
            let mut out = File::create(path).unwrap();
            for row in rows {
                writeln!(out, "{row}").unwrap();
            }
            filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(now / 1000, 0))
                .unwrap();
        };
        let row = |id: &str, at: &str, model: &str, input: u64, content: Value| {
            json!({
                "type": "assistant", "timestamp": at,
                "message": { "id": id, "model": model, "content": content, "usage": { "input_tokens": input } }
            })
        };
        let tool = json!([{"type":"tool_use","id":"spawn","name":"Agent","input":{"prompt":"abcñ","subagent_type":"coder"}}]);
        write(
            &project.join("session.jsonl"),
            &[
                row("main", first, "model-a", 11, tool.clone()),
                row("main", first, "model-a", 11, tool),
                row("main-more", last, "model-a", 5, json!("legacy content")),
            ],
        );
        write(
            &subdir.join("agent-b.jsonl"),
            &[
                row("old", old, "model-b", 120, json!([])),
                row("new", last, "model-b", 20, json!([])),
            ],
        );
        fs::write(
            subdir.join("agent-b.meta.json"),
            r#"{"agentType":"coder","toolUseId":"spawn"}"#,
        )
        .unwrap();
        let snapshot = QuotaSnapshot {
            start: Some(crate::line::parse_ts(first)),
            ..QuotaSnapshot::empty(QuotaStatus::NoHits)
        };
        let mut scan = Scanner::new(dir.path().to_path_buf());
        scan.initialize(now);
        let costs = scan.costs(snapshot, now).unwrap();
        assert_eq!(costs.launched, 1);
        assert_eq!(costs.startup_tenths, 0);
        assert_eq!(
            costs.by_model,
            BTreeMap::from([("model-a".into(), 160), ("model-b".into(), 200)])
        );
        let flow = load(dir.path(), "session").unwrap().unwrap();
        assert_eq!(flow.summary.launched, 1);
        assert_eq!(flow.message_quarters, 4);
        assert_eq!(flow.summary.startup_tenths, 1200);
        assert_eq!(flow.counted_tenths, 1560);
        assert!(load(dir.path(), "../session").unwrap().is_none());
    }
}
