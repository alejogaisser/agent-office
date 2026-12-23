//! Decode only structural metadata from a Codex rollout.
use super::limits::{self, CodexLimits, RawLimits};
use crate::launch::Mark;
use crate::line::parse_ts;
use crate::model::{Activity, RoleInfo, Tokens};
use crate::place::{clean_branch, Folder};
use crate::tool::{clean_model, clean_model_via};
use serde::de::{value::MapAccessDeserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::marker::PhantomData;

#[derive(Deserialize)]
struct Header<'a> {
    #[serde(borrow)]
    timestamp: &'a str,
    #[serde(rename = "type")]
    kind: String,
    ordinal: Option<u64>,
    #[serde(rename = "payload")]
    _payload: IgnoredAny,
}

#[derive(Deserialize)]
struct Payload<T> {
    payload: T,
}

#[derive(Deserialize)]
struct Source {
    subagent: Option<Subagent>,
}

/// A value read only when it has the expected shape. Any other one is skipped without building it.
trait Loose: Sized {
    fn text(_: &str) -> Option<Self> {
        None
    }

    fn object<'de, M: MapAccess<'de>>(mut map: M) -> Result<Option<Self>, M::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(None)
    }
}

impl Loose for String {
    fn text(value: &str) -> Option<Self> {
        Some(value.to_owned())
    }
}

/// A text that is there. What it says is not read.
struct Said;

impl Loose for Said {
    fn text(value: &str) -> Option<Self> {
        (!value.is_empty()).then_some(Self)
    }
}

impl Loose for Source {
    fn object<'de, M: MapAccess<'de>>(map: M) -> Result<Option<Self>, M::Error> {
        Self::deserialize(MapAccessDeserializer::new(map)).map(Some)
    }
}

impl Loose for Git {
    fn object<'de, M: MapAccess<'de>>(map: M) -> Result<Option<Self>, M::Error> {
        Self::deserialize(MapAccessDeserializer::new(map)).map(Some)
    }
}

impl Loose for RawLimits {
    fn object<'de, M: MapAccess<'de>>(map: M) -> Result<Option<Self>, M::Error> {
        Self::deserialize(MapAccessDeserializer::new(map)).map(Some)
    }
}

fn loose<'de, D: Deserializer<'de>, T: Loose>(d: D) -> Result<Option<T>, D::Error> {
    struct LooseVisitor<T>(PhantomData<T>);

    impl<'de, T: Loose> Visitor<'de> for LooseVisitor<T> {
        type Value = Option<T>;

        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("any value")
        }

        fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
            Ok(T::text(value))
        }

        fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Self::Value, S::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(None)
        }

        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
            T::object(map)
        }
    }

    d.deserialize_any(LooseVisitor(PhantomData))
}

#[derive(Deserialize)]
struct Subagent {
    thread_spawn: Option<Spawn>,
    other: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Spawn {
    parent_thread_id: String,
    agent_role: Option<String>,
    #[serde(default, deserialize_with = "loose")]
    agent_path: Option<String>,
}

/// The arguments of `spawn_agent`, a JSON text. Read only for that call; the message of the task is skipped.
#[derive(Deserialize)]
struct SpawnCall {
    #[serde(default, deserialize_with = "loose")]
    arguments: Option<String>,
}

#[derive(Deserialize)]
struct SpawnArgs {
    #[serde(default, deserialize_with = "loose")]
    task_name: Option<String>,
    #[serde(default, deserialize_with = "loose")]
    model: Option<String>,
}

/// What a launch says about its subagent. No `Debug`: the task name is text the model wrote.
pub(super) struct SpawnAsk {
    pub task: String,
    pub model: Option<String>,
}

const MAX_TASK_NAME: usize = 200;

fn task_name(name: &str) -> Option<String> {
    (1..=MAX_TASK_NAME).contains(&name.len()).then(|| name.to_owned())
}

fn spawn_ask(bytes: &[u8]) -> Option<SpawnAsk> {
    let call: SpawnCall = payload(bytes).ok()?;
    let args: SpawnArgs = serde_json::from_str(&call.arguments?).ok()?;
    Some(SpawnAsk {
        task: task_name(&args.task_name?)?,
        model: args.model.as_deref().and_then(clean_model),
    })
}

#[derive(Deserialize)]
struct Meta {
    id: String,
    parent_thread_id: Option<String>,
    forked_from_id: Option<String>,
    agent_role: Option<String>,
    #[serde(default, deserialize_with = "loose")]
    source: Option<Source>,
    subagent_history_start_ordinal: Option<u64>,
}

/// Read apart from `Meta`: an unexpected shape here must not invalidate the header.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Extras {
    #[serde(deserialize_with = "loose")]
    cwd: Option<String>,
    #[serde(deserialize_with = "loose")]
    model_provider: Option<String>,
    #[serde(deserialize_with = "loose")]
    git: Option<Git>,
}

/// Only the branch: the address of the remote can carry credentials.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Git {
    #[serde(deserialize_with = "loose")]
    branch: Option<String>,
}

#[derive(Deserialize)]
struct Compaction {
    thread_id: Option<String>,
    turn_id: Option<String>,
}

#[derive(Deserialize)]
struct TurnContext {
    thread_id: Option<String>,
    turn_id: Option<String>,
    model: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Usage {
    #[serde(deserialize_with = "counter")]
    input_tokens: Counter,
    #[serde(deserialize_with = "counter")]
    cached_input_tokens: Counter,
    #[serde(deserialize_with = "counter")]
    cache_write_input_tokens: Counter,
    #[serde(deserialize_with = "counter")]
    output_tokens: Counter,
    #[serde(deserialize_with = "counter")]
    reasoning_output_tokens: Counter,
    #[serde(deserialize_with = "counter")]
    total_tokens: Counter,
}

#[derive(Default, Clone, Copy)]
enum Counter {
    #[default]
    Missing,
    Invalid,
    Value(u64),
}

fn counter<'de, D: Deserializer<'de>>(d: D) -> Result<Counter, D::Error> {
    struct CounterVisitor;

    impl<'de> Visitor<'de> for CounterVisitor {
        type Value = Counter;

        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("a token counter")
        }

        fn visit_u64<E: serde::de::Error>(self, value: u64) -> Result<Counter, E> {
            Ok(Counter::Value(value))
        }

        fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Counter, E> {
            Ok(Counter::Invalid)
        }

        fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Counter, E> {
            Ok(Counter::Invalid)
        }

        fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Counter, E> {
            Ok(Counter::Invalid)
        }

        fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Counter, E> {
            Ok(Counter::Invalid)
        }

        fn visit_unit<E: serde::de::Error>(self) -> Result<Counter, E> {
            Ok(Counter::Invalid)
        }

        fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Counter, S::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(Counter::Invalid)
        }

        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Counter, M::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(Counter::Invalid)
        }
    }

    d.deserialize_any(CounterVisitor)
}

impl Counter {
    fn get(self) -> Option<u64> {
        match self {
            Self::Value(value) => Some(value),
            _ => None,
        }
    }

    fn or_zero(self) -> Option<u64> {
        match self {
            Self::Missing => Some(0),
            _ => self.get(),
        }
    }
}

impl Usage {
    fn total(&self) -> Option<Tokens> {
        let input = self.input_tokens.get()?;
        let output = self.output_tokens.get()?;
        let cached = self.cached_input_tokens.or_zero()?;
        if self.cache_write_input_tokens.or_zero()? != 0
            || self.reasoning_output_tokens.or_zero()? > output
        {
            return None;
        }
        let sum = input.checked_add(output)?;
        if !matches!(self.total_tokens, Counter::Missing) && self.total_tokens.get()? != sum {
            return None;
        }
        Some(Tokens {
            input: input.checked_sub(cached)?,
            output,
            cache_read: cached,
            ..Tokens::default()
        })
    }
}

#[derive(Deserialize)]
struct TokenInfo {
    total_token_usage: Option<Usage>,
    last_token_usage: Option<Usage>,
}

#[derive(Deserialize)]
struct TokenUsageRecord {
    thread_id: String,
    model: Option<String>,
    thread_token_usage: Option<Usage>,
    usage: Option<Usage>,
}

#[derive(Deserialize)]
struct ChildActivity {
    #[serde(rename = "type")]
    kind: ItemKind,
    agent_thread_id: Option<String>,
    /// The id that whoever sent a message gave to it.
    #[serde(default, deserialize_with = "loose")]
    client_id: Option<String>,
}

// Inspect the item discriminator before decoding its small typed variant.
#[derive(Deserialize)]
enum ItemKind {
    SubAgentActivity,
    UserMessage,
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct ChildKind {
    kind: Action,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Started,
    Completed,
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct EventFields {
    #[serde(rename = "type")]
    kind: EventKind,
    thread_id: Option<String>,
    turn_id: Option<String>,
    #[serde(default, deserialize_with = "loose")]
    last_agent_message: Option<Said>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum EventKind {
    TaskStarted,
    TaskComplete,
    TurnAborted,
    TokenCount,
    ItemCompleted,
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct UsageEvent {
    info: Option<TokenInfo>,
}

#[derive(Deserialize)]
struct LimitsEvent {
    #[serde(default, deserialize_with = "loose")]
    rate_limits: Option<RawLimits>,
}

#[derive(Deserialize)]
struct Item<T> {
    item: T,
}

#[derive(Deserialize)]
struct ToolFields {
    #[serde(rename = "type")]
    kind: ToolKind,
    call_id: Option<String>,
    name: Option<String>,
    thread_id: Option<String>,
    turn_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ToolKind {
    FunctionCall,
    CustomToolCall,
    FunctionCallOutput,
    CustomToolCallOutput,
    #[serde(other)]
    Other,
}

#[derive(Clone)]
pub(super) struct Identity {
    pub id: String,
    pub parent: Option<String>,
    pub inconsistent: bool,
    pub needs_attribution: bool,
    pub forked: bool,
    pub history_start: Option<u64>,
    pub role: Option<RoleInfo>,
    /// End of `agent_path`: the task name its parent launched it with. Only joins the two, in memory.
    pub task: Option<String>,
    /// Name of the working folder.
    pub project: Option<String>,
    /// The working folder itself, only to find its task. `Folder` cannot be shown nor sent.
    pub folder: Option<Folder>,
    /// The branch when the session began, already checked.
    pub branch: Option<String>,
    /// Who serves the model, as the header says.
    pub model_via: Option<String>,
}

pub(super) struct Record {
    pub at: i64,
    pub ordinal: Option<u64>,
    pub owner: Option<String>,
    pub event: Event,
    /// N4: the rate limit sample of a token count, when it holds a valid window.
    pub limits: Option<CodexLimits>,
}

pub(super) enum Event {
    Identity(Identity),
    Model {
        /// Nothing when the reported name is not a valid one.
        name: Option<String>,
        turn: Option<String>,
    },
    Start(String),
    End {
        turn: String,
        finished: bool,
        /// It brings the last message of the model.
        answered: bool,
    },
    Call {
        id: String,
        turn: Option<String>,
        tool: Tool,
        /// Only for `spawn_agent`.
        spawn: Option<SpawnAsk>,
    },
    Output {
        id: String,
        turn: Option<String>,
    },
    Child {
        id: String,
        turn: Option<String>,
        started: bool,
    },
    /// A message of the user, with its mark if Orca sent it. Its text is not read.
    Message(Option<Mark>),
    Usage {
        typed: bool,
        total: Option<Tokens>,
        invalid_total: bool,
        context: Option<u64>,
        /// The outer `None`: the record names no model.
        model: Option<Option<String>>,
    },
    Compacted {
        turn: Option<String>,
    },
    /// A token count that carries rate limits and no usage.
    Limits,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Tool {
    pub activity: Activity,
    pub name: Option<&'static str>,
}

impl Tool {
    fn from_name(name: Option<&str>) -> Self {
        let (activity, name) = match name {
            Some("exec_command" | "shell" | "shell_command" | "local_shell" | "write_stdin") => {
                (Activity::Running, name)
            }
            Some("apply_patch" | "write_file" | "edit_file") => (Activity::Writing, name),
            Some("read_file" | "list_files" | "list_directory") => (Activity::Reading, name),
            Some("web_search" | "web_search_call") => (Activity::Browsing, name),
            Some(
                "spawn_agent" | "send_input" | "send_message" | "wait" | "wait_agent"
                | "close_agent" | "resume_agent" | "list_agents",
            ) => (Activity::Delegating, name),
            Some("update_plan") => (Activity::Planning, name),
            _ => (Activity::Tool, None),
        };
        // Map names to constants so the projection never carries a raw tool string.
        let label = match activity {
            Activity::Running => "Shell",
            Activity::Writing => "Edit",
            Activity::Reading => "Read",
            Activity::Browsing => "Browse",
            Activity::Delegating => "Agent",
            Activity::Planning => "Plan",
            _ => "",
        };
        Self {
            activity,
            name: name.map(|_| label),
        }
    }
}

pub(super) fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, b)| match index {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || matches!(b, b'a'..=b'f'),
        })
}

pub(super) fn utc_timestamp(value: &str) -> Option<i64> {
    let timestamp = value
        .strip_suffix('Z')
        .or_else(|| value.strip_suffix("+00:00"))?;
    let (whole, fraction) = timestamp.split_once('.').unwrap_or((timestamp, ""));
    if whole.len() != 19
        || timestamp.ends_with('.')
        || fraction.len() > 9
        || !fraction.bytes().all(|b| b.is_ascii_digit())
        || !whole.bytes().enumerate().all(|(index, b)| match index {
            4 | 7 => b == b'-',
            10 => b == b'T',
            13 | 16 => b == b':',
            _ => b.is_ascii_digit(),
        })
    {
        return None;
    }
    let year = whole[0..4].parse().ok()?;
    let month = whole[5..7].parse().ok()?;
    let day = whole[8..10].parse().ok()?;
    if !valid_date(year, month, day)
        || &whole[11..13] > "23"
        || &whole[14..16] > "59"
        || &whole[17..19] > "59"
    {
        return None;
    }
    Some(parse_ts(value))
}

pub(super) fn valid_date(year: u32, month: u32, day: u32) -> bool {
    let max_day = match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    year > 0 && day > 0 && day <= max_day
}

fn opaque(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn payload<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, ()> {
    serde_json::from_slice::<Payload<T>>(bytes)
        .map(|value| value.payload)
        .map_err(|_| ())
}

pub(super) fn parse(bytes: &[u8]) -> Result<Option<Record>, ()> {
    // serde skips unconsumed strings, so validate their byte encoding up front.
    std::str::from_utf8(bytes).map_err(|_| ())?;
    let header: Header<'_> = serde_json::from_slice(bytes).map_err(|_| ())?;
    let at = utc_timestamp(header.timestamp).ok_or(())?;
    let mut owner = None;
    let mut limits = None;
    let event = match header.kind.as_str() {
        "session_meta" => {
            let meta: Meta = payload(bytes)?;
            if !uuid(&meta.id) {
                return Err(());
            }
            let mut parent = None;
            let mut role = None;
            let mut task = None;
            let mut inconsistent = false;
            if let Some(Source {
                subagent: Some(sub),
            }) = meta.source
            {
                if let Some(spawn) = sub.thread_spawn {
                    inconsistent = !uuid(&spawn.parent_thread_id)
                        || meta
                            .parent_thread_id
                            .is_some_and(|parent| parent != spawn.parent_thread_id);
                    parent = Some(spawn.parent_thread_id);
                    role = spawn
                        .agent_role
                        .or(meta.agent_role)
                        .as_deref()
                        .and_then(super::safe_role);
                    task = spawn
                        .agent_path
                        .as_deref()
                        .and_then(|path| path.rsplit('/').next())
                        .and_then(task_name);
                } else {
                    inconsistent = sub.other.is_some();
                }
            }
            let extras: Extras = payload(bytes).unwrap_or_default();
            Some(Event::Identity(Identity {
                id: meta.id,
                needs_attribution: parent.is_some() || meta.forked_from_id.is_some(),
                forked: parent.is_none() && meta.forked_from_id.is_some(),
                parent,
                inconsistent,
                history_start: meta.subagent_history_start_ordinal,
                role,
                task,
                project: extras.cwd.as_deref().and_then(super::project::project_leaf),
                folder: extras.cwd.as_deref().and_then(Folder::new),
                branch: extras.git.and_then(|git| git.branch).as_deref().and_then(clean_branch),
                model_via: extras.model_provider.as_deref().and_then(clean_model_via),
            }))
        }
        "turn_context" => {
            let fields: TurnContext = payload(bytes)?;
            owner = fields.thread_id;
            fields.model.map(|name| Event::Model {
                name: clean_model(&name),
                turn: fields.turn_id.filter(|id| opaque(id)),
            })
        }
        "event_msg" => {
            let fields: EventFields = payload(bytes)?;
            owner = fields.thread_id;
            let turn = fields.turn_id.filter(|id| opaque(id));
            match fields.kind {
                EventKind::TaskStarted => turn.map(Event::Start),
                EventKind::TaskComplete | EventKind::TurnAborted => turn.map(|turn| Event::End {
                    turn,
                    finished: matches!(fields.kind, EventKind::TaskComplete),
                    answered: fields.last_agent_message.is_some(),
                }),
                EventKind::TokenCount => {
                    let usage: UsageEvent = payload(bytes)?;
                    limits = rate_limits(bytes, at);
                    match usage.info {
                        Some(info) => Some(usage_event(
                            false,
                            info.total_token_usage,
                            info.last_token_usage,
                            None,
                        )),
                        None => limits.is_some().then_some(Event::Limits),
                    }
                }
                EventKind::ItemCompleted => {
                    let item: Item<ChildActivity> = payload(bytes)?;
                    if matches!(item.item.kind, ItemKind::UserMessage) {
                        Some(Event::Message(item.item.client_id.as_deref().and_then(Mark::parse)))
                    } else if let (ItemKind::SubAgentActivity, Some(id)) = (
                        item.item.kind,
                        item.item.agent_thread_id.filter(|id| uuid(id)),
                    ) {
                        let item: Item<ChildKind> = payload(bytes)?;
                        match item.item.kind {
                            Action::Started => Some(Event::Child {
                                id,
                                turn,
                                started: true,
                            }),
                            Action::Completed => Some(Event::Child {
                                id,
                                turn,
                                started: false,
                            }),
                            Action::Other => None,
                        }
                    } else {
                        None
                    }
                }
                EventKind::Other => None,
            }
        }
        "token_usage_record" => {
            let usage: TokenUsageRecord = payload(bytes)?;
            if !uuid(&usage.thread_id) {
                return Err(());
            }
            owner = Some(usage.thread_id);
            Some(usage_event(
                true,
                usage.thread_token_usage,
                usage.usage,
                usage.model.map(|name| clean_model(&name)),
            ))
        }
        "response_item" => {
            let fields: ToolFields = payload(bytes)?;
            owner = fields.thread_id;
            let turn = fields.turn_id.filter(|id| opaque(id));
            let id = fields.call_id.filter(|id| opaque(id));
            match fields.kind {
                ToolKind::FunctionCall | ToolKind::CustomToolCall => id.map(|id| Event::Call {
                    id,
                    turn,
                    tool: Tool::from_name(fields.name.as_deref()),
                    spawn: (fields.name.as_deref() == Some("spawn_agent"))
                        .then(|| spawn_ask(bytes))
                        .flatten(),
                }),
                ToolKind::FunctionCallOutput | ToolKind::CustomToolCallOutput => {
                    id.map(|id| Event::Output { id, turn })
                }
                ToolKind::Other => None,
            }
        }
        "compacted" => {
            let fields: Compaction = payload(bytes)?;
            if fields.turn_id.as_deref().is_some_and(|id| !opaque(id)) {
                return Err(());
            }
            owner = fields.thread_id;
            Some(Event::Compacted {
                turn: fields.turn_id,
            })
        }
        _ => None,
    };
    Ok(event.map(|event| Record {
        at,
        ordinal: header.ordinal,
        owner,
        event,
        limits,
    }))
}

/// A second, separate read: an unexpected shape is no sample, never a malformed line.
fn rate_limits(bytes: &[u8], at: i64) -> Option<CodexLimits> {
    let event: LimitsEvent = payload(bytes).ok()?;
    let sample = limits::sample(&event.rate_limits?, at);
    (sample != CodexLimits::default()).then_some(sample)
}

/// The sample of a line read on its own, without the thread it belongs to.
pub(super) fn limits_of(bytes: &[u8]) -> Option<CodexLimits> {
    parse(bytes).ok().flatten()?.limits
}

fn usage_event(
    typed: bool,
    totals: Option<Usage>,
    context: Option<Usage>,
    model: Option<Option<String>>,
) -> Event {
    let total = totals.as_ref().and_then(Usage::total);
    Event::Usage {
        typed,
        total,
        invalid_total: totals.is_some() && total.is_none(),
        context: context.and_then(|usage| usage.input_tokens.get()),
        model,
    }
}
