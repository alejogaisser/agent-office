//! The desktop app of Antigravity (docs/plan/mas-ias-antigravity.md). It keeps the list of its talks in one SQLite base
//! and each talk in a file that only grows: the first one says which there are and their folder, the second one the
//! hours, the turns, the model and the tokens. Both have the text of the talks too: only the columns and the fields
//! named here leave them. What a talk does now is not known yet (`state`).
use super::sqlite::{self, Allowed, Files, Row};
use super::{agent, gone_ms, newest, session, Failure, Found, Reader};
use crate::line::parse_ts;
use crate::model::{Activity, SessionStatus, SessionView, Tokens, WaitInfo};
use crate::place::{Folder, Trace, Turns};
use crate::roles::role_for;
use crate::tail::{StartAt, TailReader};
use crate::tool::{clean_model, Informs, ToolView};
use crate::Config;
use serde::Deserialize;
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};

/// Id of the tool, the prefix of its session ids.
pub const TOOL_ID: &str = "antigravity";
const LABEL: &str = "Antigravity";

/// How often its files are looked at. Each one is read only if it changed.
const LOOK_MS: i64 = 2_000;
/// The base is read after this long even if its files look the same.
const AGAIN_MS: i64 = 15_000;
/// The talks that are listed, and the latest ones, whose transcripts are read.
const MAX_LISTED: i64 = 512;
const MAX_SESSIONS: usize = 64;
/// The bytes of a transcript that are read, from its end, and the ones of all of them.
const MAX_FILE: u64 = 4 << 20;
const ROOM: u64 = 64 << 20;
const MAX_LINE: usize = 1 << 20;
/// An hour in milliseconds is between these two: 1973 and 5138.
const HOURS: std::ops::RangeInclusive<i64> = 100_000_000_000..=100_000_000_000_000;

const ALLOWED: Allowed = &[(
    "conversation_summaries",
    &["conversation_id", "last_modified_time", "workspace_uris", "parent_conversation_id", "nesting_depth"],
)];

/// The latest ones, by their own hour. The ones without a right one are at the end, and what is too long is nothing. One
/// that another talk launched is left out: how Antigravity tells them was not seen yet.
const LISTED: &str = "select id, hour, folders from
    (select case when octet_length(conversation_id) = 36 then conversation_id end as id,
        case when octet_length(last_modified_time) <= 40 then last_modified_time end as hour,
        case when octet_length(workspace_uris) <= 16384 then workspace_uris end as folders
        from conversation_summaries where parent_conversation_id is null or octet_length(parent_conversation_id) = 0
            or nesting_depth is null or nesting_depth <= 0)
    order by case when cast(hour as text) between '2000' and '2999' then hour end desc, id limit ?1";

/// A talk of the list. It has no `Debug` on purpose: it has a folder.
struct Talk {
    id: String,
    modified: i64,
    folder: Option<String>,
}

/// What the transcript of a talk says.
#[derive(Default)]
struct Transcript {
    /// In the order they were written.
    steps: Vec<Step>,
    /// Something of it was not read.
    cut: bool,
    /// It has lines, and none is one that this knows.
    odd: bool,
}

struct Step {
    at: i64,
    kind: Kind,
}

enum Kind {
    User,
    Answer(Answer),
    /// Any other thing. Only its hour counts.
    Other,
}

struct Answer {
    /// It has the name of a model, also one that is not kept.
    named: bool,
    model: Option<String>,
    /// What went in without the cache, what came out, and what was read from the cache.
    counts: [Option<u64>; 3],
}

/// The fields of a line that are looked at.
#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: String,
    created_at: String,
    #[serde(default)]
    model: Value,
    #[serde(default)]
    input_tokens: Value,
    #[serde(default)]
    output_tokens: Value,
    #[serde(default)]
    cache_read_tokens: Value,
}

/// Size and hour of a file. Two that are the same had no write in between.
type Stamp = (u64, Option<SystemTime>);

/// What was given the last time, to know if there is something new.
#[derive(PartialEq)]
struct Given {
    sessions: Vec<SessionView>,
    /// In the order of the sessions.
    more: Vec<(Turns, Option<String>)>,
    /// `Found::unread`.
    unread: usize,
}

pub struct Antigravity {
    root: Option<PathBuf>,
    talks: Vec<Talk>,
    /// How the files of the base were in the last read, and when it was.
    read: Option<(Files, i64)>,
    /// By talk, as its file was, or without that if it has to be tried again. It only spares reading the same twice.
    transcripts: HashMap<String, (Option<Stamp>, Transcript)>,
    given: Option<Given>,
}

impl Antigravity {
    /// The folder of this user. It looks at no disk.
    pub fn local() -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Self::at(home.map(|home| home.join(".gemini").join("antigravity")).filter(|root| root.is_absolute()))
    }

    /// The one at `root`, or none.
    pub fn at(root: Option<PathBuf>) -> Self {
        Self { root, talks: Vec::new(), read: None, transcripts: HashMap::new(), given: None }
    }

    fn advance(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let root = self.root.as_deref().ok_or(Failure::Absent)?;
        let path = root.join("conversation_summaries.db");
        let files = sqlite::look(&path)?;
        let same = self.read.is_some_and(|(before, at)| before == files && (at..at + AGAIN_MS).contains(&now));
        if !same || self.given.is_none() {
            let (rows, files) = sqlite::read(&path, ALLOWED, until, |base| base.scan(LISTED, (MAX_LISTED,), talk))?;
            if !rows.is_empty() && rows.iter().all(Option::is_none) {
                return Err(Failure::Unknown);
            }
            self.talks = rows.into_iter().flatten().collect();
            self.read = Some((files, now));
        }
        // a wrong hour takes the room of nobody
        let mut latest: Vec<&Talk> = self.talks.iter().collect();
        latest.sort_by_key(|talk| Reverse(newest([talk.modified], limit)));
        latest.truncate(MAX_SESSIONS);
        read_changed(&mut self.transcripts, root, &latest, until)?;

        let mut given = Given { sessions: Vec::new(), more: Vec::new(), unread: 0 };
        for talk in latest {
            let Some((_, transcript)) = self.transcripts.get(&talk.id) else {
                let recent = |at: i64| now.saturating_sub(at) < gone_ms(cfg);
                given.unread += usize::from(newest([talk.modified], limit).is_some_and(recent));
                continue;
            };
            if let Some((view, turns)) = view(talk, transcript, now, limit, cfg) {
                given.sessions.push(view);
                given.more.push((turns, talk.folder.clone()));
            }
        }
        if self.given.as_ref() == Some(&given) {
            return Ok(None);
        }
        let mut found = Found { sessions: given.sessions.clone(), unread: given.unread, ..Found::default() };
        for (view, (turns, folder)) in given.sessions.iter().zip(&given.more) {
            found.traces.insert(view.id.clone(), Trace { turns: Some(turns.clone()), ..Trace::default() });
            if let Some(folder) = folder.as_deref().and_then(Folder::new) {
                found.folders.insert(view.id.clone(), folder);
            }
        }
        self.given = Some(given);
        Ok(Some(found))
    }
}

impl Reader for Antigravity {
    fn tool(&self) -> &'static str {
        TOOL_ID
    }

    fn label(&self) -> &'static str {
        LABEL
    }

    fn read(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let found = self.advance(now, until, limit, cfg);
        if found.is_err() {
            // the next one gives everything
            self.given = None;
        }
        found
    }

    fn pause_ms(&self) -> i64 {
        LOOK_MS
    }
}

// ---- what is read ----------------------------------------------------------------

fn talk(row: Row<'_>) -> Option<Talk> {
    let id = row.text(0).filter(|id| is_uuid(id))?.to_owned();
    Some(Talk { id, modified: hour(row.text(1)?)?, folder: row.text(2).and_then(first_folder) })
}

/// A path is made with it, so it has nothing else.
fn is_uuid(id: &str) -> bool {
    let right = |(at, byte): (usize, u8)| if matches!(at, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_hexdigit() };
    id.len() == 36 && id.bytes().enumerate().all(right)
}

/// `2026-08-15 00:37:12.1937618+00:00`, also with `T` and with `Z`. In any other zone it is no data: `parse_ts` does not
/// look at it.
fn hour(text: &str) -> Option<i64> {
    let zoned = text.strip_suffix('Z').or_else(|| text.strip_suffix("+00:00"))?;
    let (whole, fraction) = zoned.split_once('.').unwrap_or((zoned, "0"));
    let shape = whole.bytes().zip(*b"0000-00-00 00:00:00").all(|(byte, like)| match like {
        b'0' => byte.is_ascii_digit(),
        b' ' => matches!(byte, b' ' | b'T'),
        _ => byte == like,
    });
    if whole.len() != 19 || !shape || fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let parts = [(5, "01", "12"), (8, "01", "31"), (11, "00", "23"), (14, "00", "59"), (17, "00", "59")];
    let right = parts.into_iter().all(|(at, least, most)| (least..=most).contains(&&whole[at..at + 2]));
    right.then(|| parse_ts(text)).filter(|at| HOURS.contains(at))
}

/// The first folder of a list of URIs, only when it is on a drive of this computer.
fn first_folder(uris: &str) -> Option<String> {
    let list: Option<Vec<String>> = serde_json::from_str(uris).ok();
    let first = list.as_ref().map_or(Some(uris), |list| list.first().map(String::as_str))?;
    let path = decoded(first.strip_prefix("file:///")?)?;
    let on_drive = matches!(path.as_bytes(), [letter, b':', b'/', ..] if letter.is_ascii_alphabetic());
    let plain = !path.chars().any(char::is_control) && path.split(['/', '\\']).all(|part| part != "..");
    (on_drive && plain).then_some(path)
}

/// Without its `%XX`.
fn decoded(text: &str) -> Option<String> {
    let mut rest = text.bytes();
    let mut bytes = Vec::with_capacity(text.len());
    while let Some(byte) = rest.next() {
        let mut digit = || char::from(rest.next()?).to_digit(16);
        bytes.push(if byte == b'%' { u8::try_from(digit()? * 16 + digit()?).ok()? } else { byte });
    }
    String::from_utf8(bytes).ok()
}

/// Brings the transcripts of these talks up to date. Which ones fit goes by their sizes and never by what was read
/// before, so the same files always say the same.
fn read_changed(
    transcripts: &mut HashMap<String, (Option<Stamp>, Transcript)>,
    root: &Path,
    talks: &[&Talk],
    until: Instant,
) -> Result<(), Failure> {
    transcripts.retain(|id, _| talks.iter().any(|talk| talk.id == *id));
    let mut room = ROOM;
    for talk in talks {
        if Instant::now() >= until {
            return Err(Failure::Slow);
        }
        let path = root.join("brain").join(&talk.id).join(".system_generated").join("logs").join("transcript.jsonl");
        let Some(stamp) = stamp(&path) else {
            transcripts.remove(&talk.id);
            continue;
        };
        let left = room.checked_sub(stamp.0.min(MAX_FILE));
        room = left.unwrap_or(room);
        if left.is_some() && transcripts.get(&talk.id).is_some_and(|(known, _)| *known == Some(stamp)) {
            continue;
        }
        let read = if left.is_some() { transcript(&path, until)? } else { None };
        let kept = match read {
            Some(read) => (Some(stamp), read),
            None => (None, Transcript { cut: true, ..Transcript::default() }),
        };
        transcripts.insert(talk.id.clone(), kept);
    }
    let read = || transcripts.values().map(|(_, transcript)| transcript);
    if read().any(|one| one.odd) && !read().any(Transcript::known) {
        return Err(Failure::Unknown);
    }
    Ok(())
}

/// How a file is now. It has to be a plain one on a disk of this computer, with no link on its way.
fn stamp(path: &Path) -> Option<Stamp> {
    sqlite::local(path).ok()?;
    let meta = std::fs::symlink_metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()))
}

/// The whole of it, or its end. Nothing if it cannot be read now.
fn transcript(path: &Path, until: Instant) -> Result<Option<Transcript>, Failure> {
    let mut tail = TailReader::new(path, StartAt::LastBytes(MAX_FILE));
    let Some(lines) = tail.read_new().ok().filter(|_| !tail.gone) else { return Ok(None) };
    let mut all = Transcript { cut: tail.truncated_start, ..Transcript::default() };
    for line in lines {
        if Instant::now() >= until {
            return Err(Failure::Slow);
        }
        let long = line.len() > MAX_LINE;
        let read = if long { None } else { step(&line) };
        all.cut |= read.is_none();
        all.odd |= !long;
        all.steps.extend(read);
    }
    all.odd &= !all.known();
    Ok(Some(all))
}

fn step(line: &[u8]) -> Option<Step> {
    let line: Line = serde_json::from_slice(line).ok()?;
    let kind = match line.kind.as_str() {
        "USER_INPUT" => Kind::User,
        "PLANNER_RESPONSE" => Kind::Answer(Answer {
            named: !line.model.is_null(),
            model: line.model.as_str().and_then(clean_model),
            counts: [&line.input_tokens, &line.output_tokens, &line.cache_read_tokens].map(Value::as_u64),
        }),
        _ => Kind::Other,
    };
    Some(Step { at: hour(&line.created_at)?, kind })
}

// ---- what it means ---------------------------------------------------------------

impl Transcript {
    fn known(&self) -> bool {
        self.steps.iter().any(|step| !matches!(step.kind, Kind::Other))
    }

    fn answers(&self) -> impl DoubleEndedIterator<Item = &Answer> {
        self.steps.iter().filter_map(|step| match &step.kind {
            Kind::Answer(answer) => Some(answer),
            _ => None,
        })
    }

    fn tokens(&self) -> Tokens {
        let mut total = Tokens { partial: self.cut, ..Tokens::default() };
        for answer in self.answers() {
            let [input, output, cache_read] = answer.counts.map(Option::unwrap_or_default);
            total.input = total.input.saturating_add(input);
            total.output = total.output.saturating_add(output);
            total.cache_read = total.cache_read.saturating_add(cache_read);
            total.partial |= answer.counts.contains(&None);
            let asked = input.saturating_add(cache_read);
            total.context = if asked > 0 { asked } else { total.context };
        }
        // nothing counted is no data and not a whole zero
        total.partial |= total.counted_tenths() == 0;
        total
    }

    /// Each request begins a turn. That the one before goes on is not known.
    fn turns(&self, limit: i64) -> Turns {
        let mut turns = Turns::default();
        if self.cut {
            turns.set_partial();
        }
        let mut before = None;
        for step in self.steps.iter().filter(|step| !matches!(step.kind, Kind::Other)) {
            let Some(at) = newest([step.at].into_iter().chain(before), limit) else { continue };
            before = Some(at);
            if let Kind::Answer(answer) = &step.kind {
                turns.answer(at, answer.model.as_deref());
            } else {
                turns.cut();
                turns.ask(at);
            }
        }
        turns
    }
}

/// Nothing for a talk that is not shown.
fn view(talk: &Talk, transcript: &Transcript, now: i64, limit: i64, cfg: &Config) -> Option<(SessionView, Turns)> {
    // a talk begins with a message of the user, which may be before what was read
    let begun = transcript.cut || transcript.steps.iter().any(|step| matches!(step.kind, Kind::User));
    if !begun || transcript.odd {
        return None;
    }
    let hours = || transcript.steps.iter().map(|step| step.at).chain([talk.modified]);
    let (started, active) = (hours().min()?, newest(hours(), limit)?);
    if now.saturating_sub(active) >= gone_ms(cfg) {
        return None;
    }
    let state = state(active);
    let mut main = agent("main", role_for(None, true), started, active);
    (main.activity, main.activity_since) = (state.activity, state.since);
    main.tokens = transcript.tokens();
    main.counted_tenths = main.tokens.counted_tenths();
    main.model = transcript.answers().rfind(|answer| answer.named).and_then(|last| last.model.clone());
    let mut view = session(ToolView::new(TOOL_ID, LABEL, INFORMS), &talk.id, vec![main]);
    (view.status, view.wait) = (state.status, state.wait);
    let mut turns = transcript.turns(limit);
    if !state.open {
        turns.cut();
    }
    Some((view, turns))
}

// ---- what it does now ------------------------------------------------------------

const INFORMS: &[Informs] = &[Informs::Tokens, Informs::Model];

struct State {
    status: SessionStatus,
    activity: Activity,
    since: i64,
    wait: Option<WaitInfo>,
    /// Its last turn goes on. That keeps the task from another session.
    open: bool,
}

/// The only place that says what a talk does. How Antigravity writes while it works, waits or closes was not seen yet, so
/// the answer is always that nobody knows: it is at rest and asks for nobody. `INFORMS` has to say the same as this.
fn state(active: i64) -> State {
    State { status: SessionStatus::Idle, activity: Activity::Sleeping, since: active, wait: None, open: false }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// SQLite refuses by itself what is not listed. The query is right: without the list it works.
    #[test]
    fn ac26_only_what_is_listed_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invented.db");
        let free = rusqlite::Connection::open(&path).unwrap();
        free.execute_batch(
            "create table conversation_summaries (conversation_id text, last_modified_time datetime, workspace_uris text,
                status text, not_fully_idle integer, killed integer, parent_conversation_id text, nesting_depth integer,
                last_user_input_time datetime, title text, preview text, raw_summary blob, agent_name text);
             create table conversation_search (content text);
             insert into conversation_summaries (conversation_id, title) values ('one', 'PRIV_title')",
        )
        .unwrap();
        let ask = |sql: &'static str| {
            let until = Instant::now() + Duration::from_secs(5);
            sqlite::read(&path, ALLOWED, until, |base| base.rows(sql, (), |row| row.text(0).map(str::to_owned))).map(|(rows, _)| rows)
        };
        for sql in [
            "select title from conversation_summaries",
            "select preview from conversation_summaries",
            "select raw_summary from conversation_summaries",
            "select agent_name from conversation_summaries",
            "select status from conversation_summaries",
            "select not_fully_idle from conversation_summaries",
            "select killed from conversation_summaries",
            "select last_user_input_time from conversation_summaries",
            "select conversation_id from conversation_summaries order by title",
            "select * from conversation_summaries",
            "select content from conversation_search",
        ] {
            assert_eq!(ask(sql), Err(Failure::Unknown), "{sql}");
            assert!(free.prepare(sql).is_ok(), "{sql}");
        }
        assert_eq!(ask("select conversation_id from conversation_summaries"), Ok(vec![Some("one".into())]));
    }

    #[test]
    fn an_hour_is_in_utc_or_it_is_none() {
        let at = parse_ts("2026-08-15T00:37:12.193Z");
        for text in ["2026-08-15 00:37:12.1937618+00:00", "2026-08-15 00:37:12.193761+00:00", "2026-08-15T00:37:12.193Z"] {
            assert_eq!(hour(text), Some(at), "{text}");
        }
        assert_eq!(hour("2026-08-15 00:37:12+00:00"), Some(at - 193));
        for text in [
            "", "Z", "2026-08-15", "2026-08-15 00:37:12.1937618", "2026-08-15 00:37:12.1937618-03:00", "2026-08-15 00:37:12.1937618+02:00",
            "2026-08-15 00:37:12.+00:00", "2026-08-15 00:37:12.19x+00:00", "2026-08-15 00:37+00:00", "2026-13-15 00:37:12Z",
            "2026-08-00 00:37:12Z", "2026-08-15 24:37:12Z", "2026/08/15 00:37:12Z", "0000-08-15 00:37:12Z", "2026-08-15 00:37:1ñZ", "1797978753000",
        ] {
            assert_eq!(hour(text), None, "{text}");
        }
    }

    #[test]
    fn a_folder_is_one_of_a_drive() {
        let of = |uri: &str| first_folder(&serde_json::json!([uri, "file:///D:/otra"]).to_string());
        for (uri, folder) in [
            ("file:///C:/inventado/demo", "C:/inventado/demo"),
            ("file:///c%3A/inventado/mi%20demo", "c:/inventado/mi demo"),
            ("file:///C:/a%C3%B1o/100%25", "C:/año/100%"),
        ] {
            assert_eq!(of(uri).as_deref(), Some(folder), "{uri}");
            assert_eq!(first_folder(uri).as_deref(), Some(folder), "{uri} without a list");
        }
        for uri in [
            "", "C:/demo", "file://server/share/demo", "file:////server/share/demo", "file:///%2Fserver/demo", "file:///home/demo",
            "file:///C:demo", "file:///C:/demo/../otra", "file:///C:/demo/%2e%2e/otra", "file:///C:/demo%5C%2E.%5Cotra", "file:///C:/a%00b",
            "file:///C:/a%0Ab", "file:///C:/a\u{85}b", "file:///C:/%ff", "file:///C:/%zz", "file:///C:/%+1", "file:///C:/a%2", "vscode-remote://C:/demo",
        ] {
            assert_eq!(of(uri), None, "{uri}");
        }
        for uris in ["[]", "[7]", "{}", "null", "file:///C:/uno\nfile:///C:/dos"] {
            assert_eq!(first_folder(uris), None, "{uris}");
        }
    }
}
