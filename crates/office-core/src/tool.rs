//! Tool and model are two facts (docs/decisions/0039). The tool runs the session and keeps its data, and it
//! declares what it reports; the model is the LLM that answered. What a source does not report is never made up.
use serde::{Deserialize, Serialize};

/// The tool whose session ids go without a prefix.
pub const CLAUDE_ID: &str = "claude";

const MAX_TOOL_ID: usize = 32;
const MAX_NATIVE_ID: usize = 96;
const MAX_MODEL: usize = 64;

/// What a tool can report about its sessions. The UI asks for these, never for the name of the tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Informs {
    /// Without it, `SessionView::status` means nothing: the reader sends `idle`.
    Status,
    Subagents,
    Tokens,
    Model,
    ContextLimit,
    Steps,
    Waits,
    Story,
    Skills,
    AgentDefs,
    /// The app can answer its waits. The opt-in control still decides whether it does.
    Answers,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolView {
    /// `[a-z0-9-]{1,32}`, the prefix of its session ids.
    pub id: String,
    /// Name on screen.
    pub label: String,
    pub informs: Vec<Informs>,
}

impl ToolView {
    /// For the constants of a reader, never for text read from a transcript.
    pub fn new(id: &'static str, label: &'static str, informs: &[Informs]) -> Self {
        Self { id: id.into(), label: label.into(), informs: informs.to_vec() }
    }
}

/// Splits `<tool>:<native id>`. Nothing for a malformed id or for a Claude one, which has no prefix.
pub fn split_session_id(id: &str) -> Option<(&str, &str)> {
    let (tool, native) = id.split_once(':')?;
    let tool_ok = (1..=MAX_TOOL_ID).contains(&tool.len())
        && tool != CLAUDE_ID
        && tool.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    (tool_ok && native.len() <= MAX_NATIVE_ID && crate::usage::safe_id(native)).then_some((tool, native))
}

/// The shape of a session id of any tool. It says nothing about the session being there.
pub fn valid_session_id(id: &str) -> bool {
    crate::usage::safe_id(id) || split_session_id(id).is_some()
}

/// The only rule for a model name: up to 64 of `[A-Za-z0-9._:@+-]`, with one `/` allowed in the middle.
/// Anything else is no data, and so is a short path that would fit (`C:/x.gguf`, `../x.gguf`).
pub fn clean_model(raw: &str) -> Option<String> {
    let chars_ok = raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'@' | b'+' | b'-' | b'/'));
    let ok = (1..=MAX_MODEL).contains(&raw.len())
        && chars_ok
        && match raw.split_once('/') {
            None => true,
            Some((owner, name)) => {
                let drive = matches!(owner.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic());
                !drive && !owner.is_empty() && !name.is_empty() && !name.contains('/') && !matches!(owner, "." | "..")
            }
        };
    ok.then(|| raw.to_owned())
}

/// Who serves the model (`openai`, `ollama`): the rule of the model, without the `/`.
pub fn clean_model_via(raw: &str) -> Option<String> {
    clean_model(raw).filter(|via| !via.contains('/'))
}
