//! Tool and model are two facts (docs/decisions/0039). The tool runs the session and keeps its data, and it
//! declares what it reports; the model is the LLM that answered. What a source does not report is never made up.
use serde::{Deserialize, Serialize};

/// The tool whose session ids go without a prefix.
pub const CLAUDE_ID: &str = "claude";

const MAX_TOOL_ID: usize = 32;
const MAX_NATIVE_ID: usize = 96;
const MAX_MODEL: usize = 64;
const MAX_MODEL_VIA: usize = 32;
const MODEL_FILES: [&str; 2] = [".gguf", ".safetensors"];
/// The families whose name alone works as an alias when an agent is launched.
const MODEL_FAMILIES: [&str; 4] = ["opus", "sonnet", "haiku", "fable"];

/// What a tool can report about its sessions. The UI asks for these, never for the name of the tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Informs {
    /// Without it, `SessionView::status` means nothing: the reader sends `idle`.
    Status,
    Subagents,
    Tokens,
    Model,
    /// Who serves the model (`AgentView::model_via`), to be shown. Codex sends it and does not declare it.
    ModelVia,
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
/// Anything else is no data, and so is what has the shape of a path or a URL and would fit: a drive, a scheme,
/// a `.` or `..` segment, a model file inside a folder. A relative path of two plain names (`Users/nombre`)
/// looks the same as `org/modelo` and passes.
pub fn clean_model(raw: &str) -> Option<String> {
    let chars_ok = raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'@' | b'+' | b'-' | b'/'));
    let drive = matches!(raw.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic());
    let segments_ok = raw.split('/').all(|segment| !matches!(segment, "" | "." | ".."));
    let ok = raw.len() <= MAX_MODEL
        && chars_ok
        && !drive
        && segments_ok
        && raw.split_once('/').map_or(true, |(owner, name)| {
            let file = name.to_ascii_lowercase();
            !name.contains('/') && !owner.contains(':') && !MODEL_FILES.iter().any(|ext| file.ends_with(ext))
        });
    ok.then(|| raw.to_owned())
}

/// Whether the model that answered is not the one the launch asked for (docs/decisions/0040). Both come through
/// `clean_model`. An alias is its family whatever the version, a full name differs by more than its provider and
/// release (`release`), and a plain word (`inherit`, `default`) names no model. In doubt it says no.
pub fn model_differs(asked: &str, used: &str) -> bool {
    let of_family = |family: &str| used.split(|c: char| !c.is_ascii_alphanumeric()).any(|part| part.eq_ignore_ascii_case(family));
    if let Some(family) = MODEL_FAMILIES.iter().find(|family| asked.eq_ignore_ascii_case(family)) {
        // only another known family proves it: a model of unknown family may be what the alias stands for
        return !of_family(family) && MODEL_FAMILIES.iter().any(|other| of_family(other));
    }
    let plain_word = asked.bytes().all(|b| b.is_ascii_alphabetic());
    !plain_word && release(asked) != release(used)
}

/// A full model name without what only says who serves it or which release it is: an `owner/`, Bedrock's
/// `anthropic.` prefix and `-v1:0`, `-latest`, the date and a `-0` minor version.
fn release(model: &str) -> String {
    let lower = model.to_ascii_lowercase();
    let mut name = lower.rsplit('/').next().unwrap_or_default();
    name = name.rsplit_once("anthropic.").map_or(name, |(_, rest)| rest);
    let number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if let Some((base, version)) = name.rsplit_once("-v") {
        if version.split_once(':').is_some_and(|(major, minor)| number(major) && number(minor)) {
            name = base;
        }
    }
    name = undated(name.strip_suffix("-latest").unwrap_or(name));
    name.strip_suffix("-0").unwrap_or(name).to_owned()
}

/// A model name without a release date at its end.
fn undated(model: &str) -> &str {
    // `0` stands for any digit
    let without = |shape: &str| {
        let at = model.len().checked_sub(shape.len())?;
        let tail = model.get(at..)?;
        let same = |(c, s): (u8, u8)| if s == b'0' { c.is_ascii_digit() } else { c == s };
        tail.bytes().zip(shape.bytes()).all(same).then(|| &model[..at])
    };
    ["-00000000", "@00000000", "-0000-00-00"].into_iter().find_map(without).unwrap_or(model)
}

/// Who serves the model (`openai`, `ollama`): up to 32 of `[A-Za-z0-9._-]` with some letter, so a bare IP is no data.
pub fn clean_model_via(raw: &str) -> Option<String> {
    let ok = raw.len() <= MAX_MODEL_VIA
        && raw.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && raw.bytes().any(|b| b.is_ascii_alphabetic());
    ok.then(|| raw.to_owned())
}
