//! The notices Claude Code writes in a transcript when a task in the background stops without finishing. When a session is
//! opened again, it says so of the agents that were cut with the process before.
use super::make_room;
use crate::line::parse_ts;
use serde_json::Value;
use std::collections::HashMap;

const MARK: &str = "<task-notification>";
/// Notices that are remembered by session. Any task has them, not only an agent.
const MAX_NOTICES: usize = 1024;
/// The states that end a task. `completed` is not one: that agent says its end in its own transcript, with its hour.
const ENDS: [&str; 3] = ["stopped", "killed", "failed"];

#[derive(Default)]
pub(super) struct Notices {
    /// By task, the last time that one was queued. Its line comes later, when Main can read it.
    queued: HashMap<String, i64>,
    /// By task, when it ended.
    ended: HashMap<String, i64>,
}

impl Notices {
    pub(super) fn read(&mut self, line: &[u8], now: i64) {
        if !std::str::from_utf8(line).is_ok_and(|line| line.contains(MARK)) {
            return;
        }
        let Ok(line) = serde_json::from_slice::<Value>(line) else { return };
        let at = line["timestamp"].as_str().map_or(0, parse_ts).min(now);
        let Some((text, queued)) = text_of(&line).filter(|_| at > 0) else { return };
        for id in ended_ids(text).unwrap_or_default() {
            if queued {
                make_room(&mut self.queued, id, MAX_NOTICES, |at| *at);
                self.queued.insert(id.to_string(), at);
                continue;
            }
            // what the agent did after the notice was queued is of another round
            let at = self.queued.remove(id).map_or(at, |queued| queued.min(at));
            make_room(&mut self.ended, id, MAX_NOTICES, |at| *at);
            self.ended.entry(id.to_string()).and_modify(|last| *last = at.max(*last)).or_insert(at);
        }
    }

    pub(super) fn ended_at(&self, task: &str) -> Option<i64> {
        self.ended.get(task).copied()
    }
}

/// The text of a notice, and whether it is only queued. What says that Claude Code wrote it is a field of its own: a
/// person can write the same text. A queued one does not have it, so by itself it ends nothing.
fn text_of(line: &Value) -> Option<(&str, bool)> {
    const KIND: &str = "task-notification";
    match line["type"].as_str()? {
        "queue-operation" if line["operation"] == "enqueue" => Some((line["content"].as_str()?, true)),
        "user" if line["origin"]["kind"] == KIND => {
            let content = &line["message"]["content"];
            let first = || content.as_array()?.iter().find_map(|block| block["text"].as_str());
            Some((content.as_str().or_else(first)?, false))
        }
        "attachment" if line["attachment"]["commandMode"] == KIND => Some((line["attachment"]["prompt"].as_str()?, false)),
        _ => None,
    }
}

/// The tasks that a notice says that ended. Its state goes before any free text, which can bring the same marks.
fn ended_ids(text: &str) -> Option<Vec<&str>> {
    let mut rest = text.trim_start().strip_prefix(MARK)?;
    let mut ids = Vec::new();
    loop {
        let (name, after) = rest.trim_start().strip_prefix('<')?.split_once('>')?;
        let (value, after) = after.split_once(&format!("</{name}>"))?;
        match name {
            "task-id" => ids.push(value.trim()),
            "status" => return ENDS.contains(&value.trim()).then_some(ids),
            "tool-use-id" | "output-file" => {}
            _ => return None,
        }
        rest = after;
    }
}
