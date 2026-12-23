//! Agents that a session launched through Orca (docs/decisions/0038). Orca answers a launch with the id it gives to the
//! first message of the new session, and that id proves who launched it. Transcripts come from outside: of a result
//! only that id is kept, and only when its hour falls within the call. Everything else is dropped here.
use crate::line::Lenient;
use serde::de::IgnoredAny;
use serde::Deserialize;
use std::collections::VecDeque;
use std::fmt;
use std::sync::Arc;

/// Bytes of a result that are looked at.
pub const MAX_OUTPUT: usize = 256 * 1024;
/// Launches read of one call.
pub const MAX_MARKS: usize = 16;
/// Objects that do not parse before giving up on a result: it bounds the work on a hostile one.
const MAX_BROKEN: usize = 16;
/// Difference allowed between the clock of Orca and the hours of the transcript.
const MARGIN_MS: i64 = 2_000;
/// Calls of a session that may still get their result.
const MAX_CALLS: usize = 64;
/// Launches remembered of a session. Past it the oldest one goes, and its agent is seen on its own.
const MAX_CLAIMS: usize = 256;
const MAX_CALL_ID: usize = 200;

/// The id Orca gave to a message: 13 digits with its hour and 32 hexadecimal ones. Its `Debug` does not say it.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Mark {
    at: i64,
    rest: u128,
}

impl Mark {
    pub fn parse(text: &str) -> Option<Self> {
        let (at, rest) = text.split_once('-')?;
        let digits = at.len() == 13 && at.bytes().all(|b| b.is_ascii_digit());
        // in capitals it would be another text, and here both would be equal
        let hex = rest.len() == 32 && rest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if !digits || !hex {
            return None;
        }
        Some(Self { at: at.parse().ok()?, rest: u128::from_str_radix(rest, 16).ok()? })
    }

    /// As Orca writes it: `parse` reads it back.
    pub(crate) fn text(self) -> String {
        format!("{:013}-{:032x}", self.at, self.rest)
    }

    /// When Orca made it.
    pub fn at(self) -> i64 {
        self.at
    }

    /// Whoever looks at an id later does it in another call.
    fn made_between(self, called: i64, answered: i64) -> bool {
        (called - MARGIN_MS..=answered.saturating_add(MARGIN_MS)).contains(&self.at)
    }
}

impl fmt::Debug for Mark {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Mark")
    }
}

/// Whether a call may launch an agent. The name of the program is not looked for: it can come in a variable.
pub fn is_launch(tool: &str, command: &str) -> bool {
    matches!(tool, "Bash" | "PowerShell") && (command.contains("agent launch") || command.contains("worktree create"))
}

#[derive(Deserialize)]
struct Reply {
    ok: bool,
    result: Answer,
}

#[derive(Deserialize)]
struct Answer {
    prompt: Option<Lenient<Prompt>>,
    launch: Option<Lenient<Launch>>,
}

#[derive(Deserialize)]
struct Launch {
    prompt: Option<Lenient<Prompt>>,
}

#[derive(Deserialize)]
struct Prompt {
    #[serde(rename = "messageId")]
    message_id: Option<String>,
}

fn mark_of(object: &str) -> Option<Mark> {
    let Reply { ok: true, result } = serde_json::from_str(object).ok()? else { return None };
    let launch = result.launch.and_then(|launch| launch.0?.prompt);
    let id = |prompt: Option<Lenient<Prompt>>| prompt?.0?.message_id;
    match (id(result.prompt), id(launch)) {
        // two answers that do not agree say nothing
        (Some(a), Some(b)) if a != b => None,
        (a, b) => Mark::parse(&a.or(b)?),
    }
}

/// The marks in the output of a command: the ones of the JSON objects that begin a line. An object inside another
/// value or in the middle of a text does not count, and neither does one that was cut. If it is not clear whether
/// something is still open, nothing else is read.
pub fn marks(output: &str) -> Vec<Mark> {
    let mut end = output.len().min(MAX_OUTPUT);
    while !output.is_char_boundary(end) {
        end -= 1;
    }
    let mut rest = &output[..end];
    let mut found = Vec::new();
    if !rest.contains("\"messageId\"") {
        return found;
    }
    let mut broken = 0;
    while found.len() < MAX_MARKS && broken < MAX_BROKEN {
        if rest.starts_with(['{', '[']) {
            let mut values = serde_json::Deserializer::from_str(rest).into_iter::<IgnoredAny>();
            match values.next() {
                Some(Ok(_)) => {
                    let (value, after) = rest.split_at(values.byte_offset());
                    // what follows says that it was a part of something that began in the middle of a line
                    let alone = !after.trim_start().starts_with([',', ']', '}']);
                    if alone && value.starts_with('{') {
                        found.extend(mark_of(value).filter(|mark| !found.contains(mark)));
                    }
                    rest = after;
                }
                // it never ends, or it breaks further down: whatever follows can be a part of it
                Some(Err(err)) if err.is_eof() || err.line() > 1 => break,
                _ if rest.starts_with('{') => broken += 1,
                // a text such as `[12:00] …`
                _ => {}
            }
        }
        let Some((line, next)) = rest.split_once('\n') else { break };
        if line.trim_end().ends_with(['{', '[', ',']) {
            break;
        }
        rest = next;
    }
    found
}

/// A launch that Orca answered.
#[derive(Clone, PartialEq, Eq)]
pub struct Claim {
    pub mark: Mark,
    /// The agent that made the call: `main` or a subagent.
    pub agent: String,
    call: String,
}

impl Claim {
    pub(crate) fn call(&self) -> &str {
        &self.call
    }
}

/// The launches of a session. Reading a line again changes nothing.
#[derive(Default)]
pub struct Launches {
    calls: VecDeque<(String, String, i64)>,
    claims: Arc<Vec<Claim>>,
    /// The ones that were saved by another run and that the transcript has not said yet (ADR 0045).
    recalled: Vec<Claim>,
}

impl Launches {
    /// A launch that another run saved. Whatever the transcript says of it goes first.
    pub(crate) fn recall(&mut self, mark: Mark, agent: &str, call: &str) {
        let claim = Claim { mark, agent: agent.to_owned(), call: call.to_owned() };
        if self.claims.len() < MAX_CLAIMS && !self.claims.contains(&claim) {
            Arc::make_mut(&mut self.claims).push(claim.clone());
            self.recalled.push(claim);
        }
    }

    /// The transcript has this call, so it says by itself what it launched.
    pub(crate) fn reread(&mut self, agent: &str, call: &str) {
        self.forget_recalled(|claim| claim.agent == agent && claim.call == call);
    }

    fn forget_recalled(&mut self, wrong: impl Fn(&Claim) -> bool) {
        if self.recalled.iter().any(&wrong) {
            let recalled = &self.recalled;
            Arc::make_mut(&mut self.claims).retain(|claim| !wrong(claim) || !recalled.contains(claim));
            self.recalled.retain(|claim| !wrong(claim));
        }
    }

    /// `agent` made a call that is a launch (`is_launch`).
    pub fn call(&mut self, agent: &str, id: &str, at: i64) {
        if at <= 0 || id.len() > MAX_CALL_ID || self.calls.iter().any(|(who, call, _)| who == agent && call == id) {
            return;
        }
        if self.calls.len() >= MAX_CALLS {
            self.calls.pop_front();
        }
        self.calls.push_back((agent.to_owned(), id.to_owned(), at));
    }

    /// The result of a call, without error. Only the marks made during that call are its own.
    pub fn answer(&mut self, agent: &str, id: &str, at: i64, marks: &[Mark]) {
        let Some((_, _, called)) = self.calls.iter().find(|(who, call, _)| who == agent && call == id) else { return };
        let called = *called;
        for mark in marks.iter().take(MAX_MARKS).filter(|mark| mark.made_between(called, at)) {
            let claim = Claim { mark: *mark, agent: agent.to_owned(), call: id.to_owned() };
            if self.claims.contains(&claim) {
                continue;
            }
            // another call got it
            self.forget_recalled(|other| other.mark == claim.mark);
            let claims = Arc::make_mut(&mut self.claims);
            if claims.len() >= MAX_CLAIMS {
                claims.remove(0);
            }
            claims.push(claim);
        }
    }

    pub fn claims(&self) -> Arc<Vec<Claim>> {
        self.claims.clone()
    }
}
