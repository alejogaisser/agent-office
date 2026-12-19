//! Shared session and quota-window token accounting.
use crate::quota::{Activity, Usage};
use serde::Serialize;
use std::collections::BTreeMap;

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quota::{QuotaSnapshot, QuotaStatus};
    use crate::scan::Scanner;
    use serde_json::{json, Value};
    use std::fs::{self, File};
    use std::path::Path;
    use std::io::Write;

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
    }
}
