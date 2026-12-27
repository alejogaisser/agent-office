//! Parser for one transcript JSONL line. Typed structs with only the fields we
//! need, so unknown fields (and huge `content` payloads) are skipped by serde.
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::Value;
use crate::launch::{self, Mark};
use crate::model::{OptionView, QuestionView};
use std::fmt;
use std::marker::PhantomData;

pub const MAX_STR: usize = 200;
/// Model of the messages Claude Code writes by itself: nobody answered.
pub const NO_MODEL: &str = "<synthetic>";
pub const MAX_QUESTIONS: usize = 8;
pub const MAX_OPTIONS: usize = 12;
pub const MAX_QUESTION_CHARS: usize = 1000;
pub const MAX_HEADER_CHARS: usize = 60;
pub const MAX_LABEL_CHARS: usize = 300;
pub const MAX_DESC_CHARS: usize = 600;
pub const MAX_COMMAND_CHARS: usize = 32_768;
/// First line of a subagent report kept for the timeline.
pub const REPORT_MAX: usize = 120;

pub fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnInfo {
    pub subagent_type: String,
    pub description: String,
    pub background: bool,
    /// The model the call names, if it names a valid one.
    pub model: Option<String>,
}

/// Read-only detail of a tool call, emitted right after its `ToolUse`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolDetail {
    Questions(Vec<QuestionView>),
    Command { text: String, truncated: bool },
}

/// Name of the Claude desktop app's step-list tool.
pub const PLAN_TOOL: &str = "mcp__ccd_turn__update_plan";
/// Cap for step and task text.
pub const MAX_STEP_CHARS: usize = 120;

/// One step of a `TodoWrite` or `update_plan` list (text cut to `MAX_STEP_CHARS`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TodoRaw {
    pub content: String,
    pub status: String,
    pub active_form: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LineEvent {
    /// `update_plan` with a full `items` list.
    PlanList {
        items: Vec<TodoRaw>,
        ts: i64,
    },
    /// `update_plan` with `{"advance":true}`.
    PlanAdvance {
        ts: i64,
    },
    /// `update_plan` with `done` (1-based) and/or `start`.
    PlanMark {
        done: Vec<u32>,
        start: Option<u32>,
        ts: i64,
    },
    TodoList {
        items: Vec<TodoRaw>,
        ts: i64,
    },
    TaskCreate {
        tool_use_id: String,
        subject: Option<String>,
        active_form: Option<String>,
        ts: i64,
    },
    TaskUpdate {
        task_id: String,
        status: Option<String>,
        subject: Option<String>,
        active_form: Option<String>,
        ts: i64,
    },
    /// The result of a `TaskCreate` carried the new task id (`toolUseResult.task.id`).
    TaskCreated {
        tool_use_id: String,
        task_id: String,
    },
    ToolDetail {
        id: String,
        detail: ToolDetail,
    },
    ToolUse {
        id: String,
        name: String,
        target: Option<String>,
        msg_id: Option<String>,
        ts: i64,
        spawn: Option<SpawnInfo>,
    },
    AssistantMsg {
        msg_id: Option<String>,
        usage: Option<Usage>,
        stop_reason: Option<String>,
        model: Option<String>,
        attribution_agent: Option<String>,
        ts: i64,
    },
    ToolResult {
        tool_use_id: String,
        is_error: bool,
        ts: i64,
    },
    UserPrompt {
        ts: i64,
    },
    TurnEnd {
        ts: i64,
    },
    ApiError {
        ts: i64,
    },
    Title(String),
    AgentName(String),
    LastPrompt(String),
    Context {
        cwd: Option<String>,
        git_branch: Option<String>,
    },
    /// First line of the text of a `tool_result` (timeline reports).
    ResultText {
        tool_use_id: String,
        first_line: String,
        ts: i64,
    },
    /// A call that may launch an agent through Orca. Nothing of its command is kept.
    LaunchCall {
        tool_use_id: String,
        ts: i64,
    },
    /// A result without error that has marks of launches. It says nothing about the call being one.
    LaunchMarks {
        tool_use_id: String,
        marks: Vec<Mark>,
        ts: i64,
    },
    /// A `SendMessage` and the recipient it names. Nothing of its text is kept.
    MessageCall {
        tool_use_id: String,
        to: String,
        ts: i64,
    },
    /// What Claude Code adds to the result of a call: that it was not delivered, or the agent it woke up. It goes before
    /// the result, and it does not say that the call was a message.
    MessageAnswer {
        tool_use_id: String,
        delivered: bool,
        agent_id: Option<String>,
    },
    /// First line of the `message` a subagent hands back with `SubagentHandback`.
    Handback {
        first_line: String,
        ts: i64,
    },
    /// The API rejected the call because of a usage limit (`quotaLimits.status == "rejected"`).
    QuotaRejected {
        limit_type: String,
        resets_at: Option<i64>,
        ts: i64,
    },
    /// Claude Code wrote, in place of an answer, that a usage limit rejected the call: the turn ends there.
    LimitStop {
        ts: i64,
    },
    /// `system/compact_boundary`.
    Compact {
        ts: i64,
    },
    /// A skill the agent used: a `Skill` call, a `/command` typed by the person or a `Read` of its `SKILL.md`.
    /// Only the validated name is kept (never its arguments nor any other text).
    SkillUsed {
        name: String,
        ts: i64,
    },
}

#[derive(Debug)]
pub struct ParseError(pub String);

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "parse error: {}", self.0)
    }
}
impl std::error::Error for ParseError {}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ParseStats {
    pub malformed: u64,
    pub oversized: u64,
}

/// Parse and count malformed lines instead of returning the error.
pub fn parse_into(bytes: &[u8], stats: &mut ParseStats) -> Vec<LineEvent> {
    match parse_line(bytes) {
        Ok(v) => v,
        Err(_) => {
            stats.malformed += 1;
            Vec::new()
        }
    }
}

// ---- lenient deserialization helpers -------------------------------------

/// Deserializes a map as `T`; any other JSON shape becomes `None`.
pub(crate) struct Lenient<T>(pub(crate) Option<T>);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Lenient<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for V<T> {
            type Value = Lenient<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any json value")
            }
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(de::value::MapAccessDeserializer::new(map)).map(|t| Lenient(Some(t)))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Lenient(None))
            }
            fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
            fn visit_none<E>(self) -> Result<Self::Value, E> {
                Ok(Lenient(None))
            }
        }
        d.deserialize_any(V(PhantomData))
    }
}

enum Content {
    /// A plain string. The text is dropped; only the skill name of a typed `/command` survives it.
    Text(Option<String>),
    Blocks(Vec<Lenient<Block>>),
    Other,
}

impl<'de> Deserialize<'de> for Content {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Content;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("string or array")
            }
            fn visit_str<E>(self, s: &str) -> Result<Content, E> {
                Ok(Content::Text(slash_skill(s)))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Content, A::Error> {
                let mut v = Vec::new();
                while let Some(b) = seq.next_element::<Lenient<Block>>()? {
                    v.push(b);
                }
                Ok(Content::Blocks(v))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Content, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Content::Other)
            }
            fn visit_unit<E>(self) -> Result<Content, E> {
                Ok(Content::Other)
            }
            fn visit_bool<E>(self, _: bool) -> Result<Content, E> {
                Ok(Content::Other)
            }
            fn visit_u64<E>(self, _: u64) -> Result<Content, E> {
                Ok(Content::Other)
            }
            fn visit_i64<E>(self, _: i64) -> Result<Content, E> {
                Ok(Content::Other)
            }
            fn visit_f64<E>(self, _: f64) -> Result<Content, E> {
                Ok(Content::Other)
            }
        }
        d.deserialize_any(V)
    }
}

/// First non-empty line of a string, cut to `REPORT_MAX` chars. Never fails:
/// any other JSON shape becomes `None`.
#[derive(Default)]
struct FirstLine(Option<String>);

impl FirstLine {
    fn of(s: &str) -> Self {
        Self(first_line_of(s))
    }
}

fn first_line_of(s: &str) -> Option<String> {
    s.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| truncate(l, REPORT_MAX))
}

/// Visitor shared by the texts of a transcript: strings go through `of`, every other shape is consumed and becomes
/// the default.
macro_rules! lenient_text {
    ($name:ident, $on_seq:path) => {
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                struct V;
                impl<'de> Visitor<'de> for V {
                    type Value = $name;
                    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                        f.write_str("any json value")
                    }
                    fn visit_str<E>(self, s: &str) -> Result<$name, E> {
                        Ok($name::of(s))
                    }
                    fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<$name, A::Error> {
                        $on_seq(seq)
                    }
                    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<$name, A::Error> {
                        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                        Ok($name::default())
                    }
                    fn visit_bool<E>(self, _: bool) -> Result<$name, E> {
                        Ok($name::default())
                    }
                    fn visit_i64<E>(self, _: i64) -> Result<$name, E> {
                        Ok($name::default())
                    }
                    fn visit_u64<E>(self, _: u64) -> Result<$name, E> {
                        Ok($name::default())
                    }
                    fn visit_f64<E>(self, _: f64) -> Result<$name, E> {
                        Ok($name::default())
                    }
                    fn visit_unit<E>(self) -> Result<$name, E> {
                        Ok($name::default())
                    }
                    fn visit_none<E>(self) -> Result<$name, E> {
                        Ok($name::default())
                    }
                }
                d.deserialize_any(V)
            }
        }
    };
}

fn skip_seq<'de, A: SeqAccess<'de>, T: Default>(mut seq: A) -> Result<T, A::Error> {
    while seq.next_element::<IgnoredAny>()?.is_some() {}
    Ok(T::default())
}

lenient_text!(FirstLine, skip_seq);

/// What is kept of the text of a result: its first line and the marks of the agents it launched.
#[derive(Default)]
struct Output {
    first_line: Option<String>,
    marks: Vec<Mark>,
}

impl Output {
    fn of(s: &str) -> Self {
        #[cfg(test)]
        tests::LOOKED.with(|looked| looked.set(looked.get() + 1));
        Self { first_line: first_line_of(s), marks: launch::marks(s) }
    }
}

lenient_text!(Output, skip_seq);

#[derive(Deserialize)]
struct TextBlock {
    #[serde(rename = "type")]
    ty: Option<String>,
    text: Option<Output>,
}

/// `tool_result.content`: a string, or an array of blocks (first text block wins).
#[derive(Default)]
struct ResultFirst(Output);

impl ResultFirst {
    fn of(s: &str) -> Self {
        Self(Output::of(s))
    }
}

fn first_text_block<'de, A: SeqAccess<'de>>(mut seq: A) -> Result<ResultFirst, A::Error> {
    while let Some(b) = seq.next_element::<Lenient<TextBlock>>()? {
        let text = b.0.filter(|b| b.ty.as_deref() == Some("text")).and_then(|b| b.text);
        if let Some(text) = text.filter(|text| text.first_line.is_some()) {
            // the rest is not looked at
            skip_seq::<_, ()>(seq)?;
            return Ok(ResultFirst(text));
        }
    }
    Ok(ResultFirst::default())
}

lenient_text!(ResultFirst, first_text_block);

#[derive(Deserialize)]
struct Block {
    #[serde(rename = "type")]
    ty: Option<String>,
    id: Option<String>,
    name: Option<String>,
    input: Option<Lenient<Input>>,
    tool_use_id: Option<String>,
    is_error: Option<bool>,
    content: Option<ResultFirst>,
}

#[derive(Deserialize, Default)]
struct Input {
    file_path: Option<Value>,
    notebook_path: Option<Value>,
    path: Option<Value>,
    pattern: Option<Value>,
    command: Option<Value>,
    url: Option<Value>,
    query: Option<Value>,
    subagent_type: Option<Value>,
    description: Option<Value>,
    run_in_background: Option<Value>,
    // a launch: the model it asks for
    model: Option<Value>,
    questions: Option<Value>,
    message: Option<FirstLine>,
    // `SendMessage`. Never `summary`: it is text of the message too.
    to: Option<Value>,
    // step lists and task tools
    todos: Option<Value>,
    subject: Option<Value>,
    status: Option<Value>,
    id: Option<Value>,
    #[serde(rename = "taskId", alias = "task_id")]
    task_id: Option<Value>,
    #[serde(rename = "activeForm", alias = "active_form")]
    active_form: Option<Value>,
    // `update_plan`
    items: Option<Value>,
    advance: Option<Value>,
    done: Option<Value>,
    start: Option<Value>,
    // `Skill`: only the name (`command` in older versions). Never `args`.
    skill: Option<Value>,
}

#[derive(Deserialize)]
struct ToolUseResultRaw {
    task: Option<Lenient<TaskRefRaw>>,
    // a message
    success: Option<Value>,
    #[serde(rename = "resumedAgentId")]
    resumed_agent_id: Option<Value>,
    #[serde(rename = "revivedAgentId")]
    revived_agent_id: Option<Value>,
}

#[derive(Deserialize)]
struct TaskRefRaw {
    id: Option<Value>,
}

#[derive(Deserialize)]
struct UsageRaw {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct Msg {
    id: Option<String>,
    model: Option<String>,
    stop_reason: Option<String>,
    usage: Option<Lenient<UsageRaw>>,
    content: Option<Content>,
}

#[derive(Deserialize)]
struct Raw {
    #[serde(rename = "type")]
    ty: Option<String>,
    subtype: Option<String>,
    timestamp: Option<String>,
    message: Option<Lenient<Msg>>,
    cwd: Option<String>,
    #[serde(rename = "gitBranch")]
    git_branch: Option<String>,
    #[serde(rename = "attributionAgent")]
    attribution_agent: Option<String>,
    #[serde(rename = "customTitle")]
    custom_title: Option<String>,
    #[serde(rename = "agentName")]
    agent_name: Option<String>,
    #[serde(rename = "lastPrompt")]
    last_prompt: Option<String>,
    #[serde(rename = "quotaLimits")]
    quota_limits: Option<Lenient<QuotaRaw>>,
    #[serde(rename = "toolUseResult")]
    tool_use_result: Option<Lenient<ToolUseResultRaw>>,
    #[serde(rename = "isApiErrorMessage")]
    is_api_error: Option<Value>,
    error: Option<Value>,
}

#[derive(Deserialize)]
struct QuotaRaw {
    status: Option<Value>,
    #[serde(rename = "rateLimitType")]
    rate_limit_type: Option<Value>,
    #[serde(rename = "resetsAt")]
    resets_at: Option<Value>,
}

fn sv(v: &Option<Value>) -> Option<&str> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(s.as_str()),
        _ => None,
    }
}

/// A skill name that is safe to show: `^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$` after trimming.
pub fn skill_name(raw: &str) -> Option<String> {
    let s = raw.trim();
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 80 || !b[0].is_ascii_alphanumeric() {
        return None;
    }
    if !b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b':' | b'-')) {
        return None;
    }
    Some(s.to_string())
}

/// The skill behind a typed `/command`: the content starts with `<command-message>…</command-message>` and goes on
/// with `<command-name>/name</command-name>`. Local built-ins (`/model`) start at `<command-name>` and do not match,
/// and neither do tags quoted in the middle of a message. Built-ins that are a prompt (`/init`, `/security-review`)
/// have the same shape as a skill and count as one on purpose: Claude Code offers them as such, and a list of
/// exceptions would age. `<command-args>` is never looked at.
fn slash_skill(content: &str) -> Option<String> {
    let rest = content.strip_prefix("<command-message>")?;
    let (_, rest) = rest.split_once("</command-message>")?;
    let rest = rest.trim_start().strip_prefix("<command-name>/")?;
    let (name, _) = rest.split_once("</command-name>")?;
    skill_name(name)
}

/// The skill whose definition a path points to: `…/skills/<name>/SKILL.md`, with either separator. Agents get skills
/// as a path in their brief and read them instead of calling `Skill`.
fn skill_of_file(path: &str) -> Option<String> {
    let mut parts = path.rsplit(['/', '\\']);
    if parts.next()? != "SKILL.md" {
        return None;
    }
    let name = parts.next()?;
    if parts.next()? != "skills" {
        return None;
    }
    skill_name(name)
}

fn target_for(name: &str, i: &Input) -> Option<String> {
    let t = match name {
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => sv(&i.file_path)
            .or_else(|| sv(&i.notebook_path))
            .map(str::to_string),
        "Grep" | "Glob" => sv(&i.pattern).map(|p| match sv(&i.path) {
            Some(path) => format!("{p} in {path}"),
            None => p.to_string(),
        }),
        "Bash" | "PowerShell" => sv(&i.command).map(str::to_string),
        "WebFetch" | "WebSearch" => sv(&i.url).or_else(|| sv(&i.query)).map(str::to_string),
        "Agent" | "Task" => {
            let st = sv(&i.subagent_type).unwrap_or("agent");
            let d = sv(&i.description).unwrap_or("");
            Some(format!("{st}: {d}"))
        }
        _ => sv(&i.file_path)
            .or_else(|| sv(&i.path))
            .or_else(|| sv(&i.command))
            .or_else(|| sv(&i.url))
            .or_else(|| sv(&i.query))
            .map(str::to_string),
    };
    t.map(|s| truncate(&s, MAX_STR))
}

fn str_field(v: &Value, key: &str, max: usize) -> Option<String> {
    match v.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(truncate(s, max)),
        _ => None,
    }
}

fn text_of(v: &Option<Value>) -> Option<String> {
    sv(v).map(|s| truncate(s, MAX_STEP_CHARS))
}

/// A task id as text: a string, or a number in decimal.
fn id_text(v: &Option<Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(truncate(s, MAX_STEP_CHARS)),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

/// Steps of a `todos`/`items` array; anything that is not an object is skipped.
fn parse_steps(v: &Option<Value>) -> Option<Vec<TodoRaw>> {
    let Some(Value::Array(items)) = v else { return None };
    let mut out = Vec::new();
    for it in items {
        if !it.is_object() {
            continue;
        }
        out.push(TodoRaw {
            content: str_field(it, "content", MAX_STEP_CHARS).unwrap_or_default(),
            status: str_field(it, "status", 40).unwrap_or_default(),
            active_form: str_field(it, "activeForm", MAX_STEP_CHARS)
                .or_else(|| str_field(it, "active_form", MAX_STEP_CHARS)),
        });
    }
    Some(out)
}

/// 1-based, non-zero step numbers; anything else is dropped.
fn step_number(v: &Value) -> Option<u32> {
    v.as_u64().filter(|n| *n > 0).and_then(|n| u32::try_from(n).ok())
}

/// Events of the step-list and task tools, in the order they must be applied.
fn plan_events(name: &str, input: &Input, id: &str, ts: i64, out: &mut Vec<LineEvent>) {
    match name {
        PLAN_TOOL => {
            if let Some(items) = parse_steps(&input.items) {
                out.push(LineEvent::PlanList { items, ts });
            }
            if matches!(input.advance, Some(Value::Bool(true))) {
                out.push(LineEvent::PlanAdvance { ts });
            }
            let done: Vec<u32> = match &input.done {
                Some(Value::Array(a)) => a.iter().filter_map(step_number).collect(),
                _ => Vec::new(),
            };
            let start = input.start.as_ref().and_then(step_number);
            if !done.is_empty() || start.is_some() {
                out.push(LineEvent::PlanMark { done, start, ts });
            }
        }
        "TodoWrite" => {
            if let Some(items) = parse_steps(&input.todos) {
                out.push(LineEvent::TodoList { items, ts });
            }
        }
        "TaskCreate" => out.push(LineEvent::TaskCreate {
            tool_use_id: truncate(id, MAX_STR),
            subject: text_of(&input.subject),
            active_form: text_of(&input.active_form),
            ts,
        }),
        "TaskUpdate" => {
            let task_id = id_text(&input.task_id).or_else(|| id_text(&input.id));
            if let Some(task_id) = task_id {
                out.push(LineEvent::TaskUpdate {
                    task_id,
                    status: text_of(&input.status),
                    subject: text_of(&input.subject),
                    active_form: text_of(&input.active_form),
                    ts,
                });
            }
        }
        _ => {}
    }
}

/// Questions of an `AskUserQuestion` input; malformed items are skipped.
fn parse_questions(v: &Value) -> Vec<QuestionView> {
    let Value::Array(items) = v else { return Vec::new() };
    let mut out = Vec::new();
    for q in items {
        let Some(question) = str_field(q, "question", MAX_QUESTION_CHARS) else { continue };
        let mut options = Vec::new();
        if let Some(Value::Array(opts)) = q.get("options") {
            for o in opts {
                let Some(label) = str_field(o, "label", MAX_LABEL_CHARS) else { continue };
                options.push(OptionView { label, description: str_field(o, "description", MAX_DESC_CHARS) });
                if options.len() >= MAX_OPTIONS {
                    break;
                }
            }
        }
        out.push(QuestionView {
            question,
            header: str_field(q, "header", MAX_HEADER_CHARS),
            multi_select: matches!(q.get("multiSelect"), Some(Value::Bool(true))),
            options,
        });
        if out.len() >= MAX_QUESTIONS {
            break;
        }
    }
    out
}

/// ISO-8601 UTC ("2026-11-18T12:34:56.789Z") to epoch ms. 0 when unparsable.
pub fn parse_ts(s: &str) -> i64 {
    let b = s.as_bytes();
    if b.len() < 19 {
        return 0;
    }
    let num = |a: usize, z: usize| -> Option<i64> { s.get(a..z)?.parse::<i64>().ok() };
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(se)) = (
        num(0, 4),
        num(5, 7),
        num(8, 10),
        num(11, 13),
        num(14, 16),
        num(17, 19),
    ) else {
        return 0;
    };
    let mut ms = 0i64;
    if b.len() > 20 && b[19] == b'.' {
        let mut digits = 0;
        let mut frac = 0i64;
        for &c in &b[20..] {
            if !c.is_ascii_digit() || digits == 3 {
                break;
            }
            frac = frac * 10 + (c - b'0') as i64;
            digits += 1;
        }
        while digits < 3 {
            frac *= 10;
            digits += 1;
        }
        ms = frac;
    }
    // days from civil (Howard Hinnant)
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    ((days * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms
}

pub fn parse_line(bytes: &[u8]) -> Result<Vec<LineEvent>, ParseError> {
    let mut raw: Raw = serde_json::from_slice(bytes).map_err(|e| ParseError(e.to_string()))?;
    let ts = raw.timestamp.as_deref().map(parse_ts).unwrap_or(0);
    let mut out = Vec::new();
    let ty = raw.ty.as_deref().unwrap_or("");
    match ty {
        "assistant" | "user" => {
            if ty == "assistant" {
                if let Some(Lenient(Some(q))) = raw.quota_limits.take() {
                    if matches!(&q.status, Some(Value::String(st)) if st == "rejected") {
                        let limit_type = match &q.rate_limit_type {
                            Some(Value::String(t)) => truncate(t, 40),
                            _ => String::new(),
                        };
                        let resets_at = match &q.resets_at {
                            Some(Value::Number(n)) => n
                                .as_i64()
                                .or_else(|| n.as_f64().map(|f| f as i64))
                                .and_then(|secs| secs.checked_mul(1000))
                                .filter(|ms| *ms > 0),
                            _ => None,
                        };
                        out.push(LineEvent::QuotaRejected { limit_type, resets_at, ts });
                    }
                }
            }
            let Some(Lenient(Some(msg))) = raw.message else {
                return Ok(out);
            };
            if raw.cwd.is_some() || raw.git_branch.is_some() {
                out.push(LineEvent::Context {
                    cwd: raw.cwd.clone(),
                    git_branch: raw.git_branch.clone(),
                });
            }
            if ty == "assistant" {
                let usage = match msg.usage {
                    Some(Lenient(Some(u))) => Some(Usage {
                        input: u.input_tokens.unwrap_or(0),
                        output: u.output_tokens.unwrap_or(0),
                        cache_read: u.cache_read_input_tokens.unwrap_or(0),
                        cache_write: u.cache_creation_input_tokens.unwrap_or(0),
                    }),
                    _ => None,
                };
                out.push(LineEvent::AssistantMsg {
                    msg_id: msg.id.clone(),
                    usage,
                    stop_reason: msg.stop_reason.clone(),
                    model: msg.model.clone(),
                    attribution_agent: raw.attribution_agent.clone(),
                    ts,
                });
                let limit = raw.is_api_error == Some(Value::Bool(true)) && raw.error.as_ref().is_some_and(|e| e == "rate_limit");
                if limit && msg.model.as_deref() == Some(NO_MODEL) {
                    out.push(LineEvent::LimitStop { ts });
                }
                if let Some(Content::Blocks(blocks)) = msg.content {
                    for b in blocks.into_iter().filter_map(|b| b.0) {
                        if b.ty.as_deref() != Some("tool_use") {
                            continue;
                        }
                        let (Some(id), Some(name)) = (b.id, b.name) else {
                            continue;
                        };
                        let input = b.input.and_then(|i| i.0).unwrap_or_default();
                        let target = target_for(&name, &input);
                        let spawn = if name == "Agent" || name == "Task" {
                            Some(SpawnInfo {
                                subagent_type: truncate(sv(&input.subagent_type).unwrap_or(""), MAX_STR),
                                description: truncate(sv(&input.description).unwrap_or(""), MAX_STR),
                                background: matches!(input.run_in_background, Some(Value::Bool(true))),
                                model: sv(&input.model).and_then(crate::tool::clean_model),
                            })
                        } else {
                            None
                        };
                        let detail = match name.as_str() {
                            "AskUserQuestion" => input
                                .questions
                                .as_ref()
                                .map(parse_questions)
                                .filter(|q| !q.is_empty())
                                .map(ToolDetail::Questions),
                            "Bash" | "PowerShell" => sv(&input.command).map(|c| ToolDetail::Command {
                                truncated: c.chars().count() > MAX_COMMAND_CHARS,
                                text: truncate(c, MAX_COMMAND_CHARS),
                            }),
                            _ => None,
                        };
                        let detail_id = id.clone();
                        let launches = sv(&input.command).is_some_and(|command| launch::is_launch(&name, command));
                        let mut plan_evs = Vec::new();
                        plan_events(&name, &input, &id, ts, &mut plan_evs);
                        let skill = match name.as_str() {
                            "Skill" => sv(&input.skill).or_else(|| sv(&input.command)).and_then(skill_name),
                            "Read" => sv(&input.file_path).and_then(skill_of_file),
                            _ => None,
                        };
                        let handback = if name == "SubagentHandback" {
                            input.message.as_ref().and_then(|m| m.0.clone())
                        } else {
                            None
                        };
                        let to = (name == "SendMessage").then(|| truncate(sv(&input.to).unwrap_or(""), MAX_STR));
                        out.push(LineEvent::ToolUse {
                            id,
                            name,
                            target,
                            msg_id: msg.id.clone(),
                            ts,
                            spawn,
                        });
                        if let Some(detail) = detail {
                            out.push(LineEvent::ToolDetail { id: detail_id.clone(), detail });
                        }
                        if let Some(to) = to {
                            out.push(LineEvent::MessageCall { tool_use_id: detail_id.clone(), to, ts });
                        }
                        if launches {
                            out.push(LineEvent::LaunchCall { tool_use_id: detail_id, ts });
                        }
                        if let Some(first_line) = handback {
                            out.push(LineEvent::Handback { first_line, ts });
                        }
                        out.append(&mut plan_evs);
                        if let Some(name) = skill {
                            out.push(LineEvent::SkillUsed { name, ts });
                        }
                    }
                }
            } else {
                match msg.content {
                    Some(Content::Text(skill)) => {
                        out.push(LineEvent::UserPrompt { ts });
                        if let Some(name) = skill {
                            out.push(LineEvent::SkillUsed { name, ts });
                        }
                    }
                    Some(Content::Blocks(blocks)) => {
                        // a create's result carries the new task id, and the one of a message whom it woke up;
                        // only trusted when it is the only result
                        let results: Vec<&str> = blocks
                            .iter()
                            .filter_map(|b| b.0.as_ref())
                            .filter(|b| b.ty.as_deref() == Some("tool_result"))
                            .filter_map(|b| b.tool_use_id.as_deref())
                            .collect();
                        if let [only] = results.as_slice() {
                            let more = raw.tool_use_result.take().and_then(|more| more.0);
                            if let Some(more) = &more {
                                let delivered = more.success != Some(Value::Bool(false));
                                let agent_id = sv(&more.resumed_agent_id).or_else(|| sv(&more.revived_agent_id));
                                if !delivered || agent_id.is_some() {
                                    out.push(LineEvent::MessageAnswer {
                                        tool_use_id: only.to_string(),
                                        delivered,
                                        agent_id: agent_id.map(|id| truncate(id, MAX_STR)),
                                    });
                                }
                            }
                            let task = more.and_then(|more| more.task).and_then(|task| task.0);
                            if let Some(task_id) = task.and_then(|task| id_text(&task.id)) {
                                out.push(LineEvent::TaskCreated {
                                    tool_use_id: truncate(only, MAX_STR),
                                    task_id,
                                });
                            }
                        }
                        let mut has_text = false;
                        let mut has_result = false;
                        for b in blocks.into_iter().filter_map(|b| b.0) {
                            match b.ty.as_deref() {
                                Some("tool_result") => {
                                    if let Some(id) = b.tool_use_id {
                                        has_result = true;
                                        let is_error = b.is_error.unwrap_or(false);
                                        let Output { first_line, marks } = b.content.unwrap_or_default().0;
                                        out.push(LineEvent::ToolResult { tool_use_id: id.clone(), is_error, ts });
                                        if !is_error && !marks.is_empty() {
                                            out.push(LineEvent::LaunchMarks { tool_use_id: id.clone(), marks, ts });
                                        }
                                        if let Some(first_line) = first_line {
                                            out.push(LineEvent::ResultText { tool_use_id: id, first_line, ts });
                                        }
                                    }
                                }
                                Some("text") => has_text = true,
                                _ => {}
                            }
                        }
                        if has_text && !has_result {
                            out.push(LineEvent::UserPrompt { ts });
                        }
                    }
                    _ => {}
                }
            }
        }
        "system" => match raw.subtype.as_deref() {
            Some("stop_hook_summary") => out.push(LineEvent::TurnEnd { ts }),
            Some("api_error") => out.push(LineEvent::ApiError { ts }),
            Some("compact_boundary") => out.push(LineEvent::Compact { ts }),
            _ => {}
        },
        "custom-title" => {
            if let Some(t) = raw.custom_title {
                out.push(LineEvent::Title(truncate(&t, MAX_STR)));
            }
        }
        "agent-name" => {
            if let Some(t) = raw.agent_name {
                out.push(LineEvent::AgentName(truncate(&t, MAX_STR)));
            }
        }
        "last-prompt" => {
            if let Some(t) = raw.last_prompt {
                out.push(LineEvent::LastPrompt(truncate(&t, MAX_STR)));
            }
        }
        _ => {}
    }
    Ok(out)
}


// codex: project only the fields needed by the quota scan. Serde skips the
// message content, tool payloads and user prompts without materializing them.
#[derive(Deserialize)]
struct QuotaLine<'a> {
    #[serde(rename = "type", borrow)]
    kind: Option<std::borrow::Cow<'a, str>>,
    #[serde(borrow)]
    timestamp: Option<std::borrow::Cow<'a, str>>,
    #[serde(borrow)]
    message: Option<QuotaMessage<'a>>,
    #[serde(rename = "quotaLimits")]
    limits: Option<Lenient<QuotaRaw>>,
    // codex: name for sessions whose live view has already been closed.
    #[serde(rename = "customTitle", borrow)]
    title: Option<std::borrow::Cow<'a, str>>,
}

#[derive(Deserialize)]
struct QuotaMessage<'a> {
    #[serde(borrow)]
    id: Option<std::borrow::Cow<'a, str>>,
    usage: Option<Lenient<UsageRaw>>,
    // codex: only identifiers and kinds are read for window attribution.
    model: Option<Value>,
    #[serde(default, deserialize_with = "quota_launches")]
    content: Vec<String>,
}

#[derive(Deserialize)]
struct QuotaTool {
    #[serde(rename = "type")]
    kind: Option<Value>,
    id: Option<Value>,
    name: Option<Value>,
}

fn quota_launches<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    struct Launches;
    impl<'de> Visitor<'de> for Launches {
        type Value = Vec<String>;

        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("tool content")
        }

        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            let mut launches = Vec::new();
            while let Some(Lenient(block)) = seq.next_element::<Lenient<QuotaTool>>()? {
                let Some(tool) = block else { continue };
                if tool.kind.as_ref().and_then(Value::as_str) == Some("tool_use")
                    && matches!(tool.name.as_ref().and_then(Value::as_str), Some("Agent" | "Task"))
                {
                    if let Some(Value::String(id)) = tool.id.filter(|id| {
                        id.as_str().is_some_and(crate::usage::safe_id)
                    }) {
                        launches.push(id);
                    }
                }
            }
            Ok(launches)
        }

        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(Vec::new())
        }

        fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> { Ok(Vec::new()) }
        fn visit_unit<E>(self) -> Result<Self::Value, E> { Ok(Vec::new()) }
        fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> { Ok(Vec::new()) }
        fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> { Ok(Vec::new()) }
        fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> { Ok(Vec::new()) }
        fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> { Ok(Vec::new()) }
    }
    deserializer.deserialize_any(Launches)
}

pub(crate) enum QuotaEvent {
    Activity {
        id: Option<String>,
        sample: crate::quota::Activity,
        model: Option<String>,
        launches: Vec<String>,
    },
    Hit(crate::quota::RateHit),
    Title(String),
}

pub(crate) fn parse_quota_line(bytes: &[u8]) -> Option<QuotaEvent> {
    let row: QuotaLine<'_> = serde_json::from_slice(bytes).ok()?;
    if row.kind.as_deref() == Some("custom-title") {
        return row.title.as_deref().filter(|title| !title.trim().is_empty())
            .map(|title| QuotaEvent::Title(truncate(title, MAX_STR)));
    }
    if row.kind.as_deref() != Some("assistant") {
        return None;
    }
    let at = parse_ts(row.timestamp.as_deref()?);
    if at <= 0 {
        return None;
    }
    if let Some(Lenient(Some(limits))) = row.limits {
        if limits.status.as_ref().and_then(Value::as_str) == Some("rejected") {
            let kind = limits.rate_limit_type.as_ref().and_then(Value::as_str);
            if kind != Some("five_hour") {
                return None;
            }
            let seconds = limits.resets_at.as_ref()?.as_f64()?;
            if !seconds.is_finite() || seconds <= 0.0 || seconds.fract() != 0.0 {
                return None;
            }
            let hit = crate::quota::RateHit { at, resets_at: (seconds as i64).checked_mul(1000)? };
            return hit.valid().then_some(QuotaEvent::Hit(hit));
        }
    }
    let message = row.message?;
    let id = message.id.filter(|id| !id.is_empty() && id.len() <= 160).map(|id| id.into_owned());
    let usage = match message.usage {
        Some(Lenient(Some(u))) => Some(crate::quota::Usage {
            input: u.input_tokens.unwrap_or(0),
            cache_write: u.cache_creation_input_tokens.unwrap_or(0),
            cache_read: u.cache_read_input_tokens.unwrap_or(0),
            output: u.output_tokens.unwrap_or(0),
        }),
        _ => None,
    };
    // codex: count actual launches, including those whose transcript has not appeared.
    let model = message.model.as_ref().and_then(Value::as_str)
        .and_then(crate::flow::model_name).map(str::to_owned);
    let launches = message.content;
    Some(QuotaEvent::Activity { id, sample: crate::quota::Activity { at, usage }, model, launches })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    thread_local! {
        /// Texts of results that were looked at.
        pub(super) static LOOKED: Cell<usize> = const { Cell::new(0) };
    }

    #[test]
    fn a_result_is_looked_at_up_to_its_first_text() {
        let text = |text: &str| serde_json::json!({"type": "text", "text": text});
        let blocks = [vec![text(" "), text("el primero")], vec![text("otro"); 50]].concat();
        let row = serde_json::json!({"type": "user", "timestamp": "2026-12-22T20:02:00Z",
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": blocks}]}});
        let events = parse_line(row.to_string().as_bytes()).unwrap();
        assert!(events.iter().any(|event| matches!(event, LineEvent::ResultText { first_line, .. } if first_line == "el primero")));
        assert_eq!(LOOKED.with(Cell::get), 2);
    }
}
